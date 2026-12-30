const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const TS_PACKET_SIZE = 188;
const TS_SYNC_BYTE = 0x47;
const PTS_MOD = 0x200000000; // 2^33 (90 kHz MPEG-TS clock)

function readTimestamp33(buf, offset) {
  const b0 = buf[offset];
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  const b3 = buf[offset + 3];
  const b4 = buf[offset + 4];
  return (
    ((b0 & 0x0e) * 536870912) + // << 29
    (b1 * 4194304) +            // << 22
    ((b2 & 0xfe) * 16384) +     // << 14
    (b3 * 128) +                // << 7
    ((b4 & 0xfe) >>> 1)
  );
}

function writeTimestamp33(buf, offset, val) {
  let v = Math.floor(val) % PTS_MOD;
  if (v < 0) v += PTS_MOD;
  const prefix = buf[offset] & 0xf0;
  const hi3 = Math.floor(v / 1073741824) & 0x07; // bits 32..30
  const mid = Math.floor(v / 32768) & 0x7fff;    // bits 29..15
  const lo = v & 0x7fff;                         // bits 14..0

  buf[offset] = prefix | (hi3 << 1) | 0x01;
  buf[offset + 1] = (mid >>> 7) & 0xff;
  buf[offset + 2] = ((mid & 0x7f) << 1) | 0x01;
  buf[offset + 3] = (lo >>> 7) & 0xff;
  buf[offset + 4] = ((lo & 0x7f) << 1) | 0x01;
}

function readPcrBase33(buf, offset) {
  const b0 = buf[offset];
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  const b3 = buf[offset + 3];
  const b4 = buf[offset + 4];
  return (b0 * 33554432) + (b1 * 131072) + (b2 * 512) + (b3 * 2) + ((b4 & 0x80) >>> 7);
}

function writePcrBase33(buf, offset, val) {
  let v = Math.floor(val) % PTS_MOD;
  if (v < 0) v += PTS_MOD;
  buf[offset] = Math.floor(v / 33554432) & 0xff;
  buf[offset + 1] = Math.floor(v / 131072) & 0xff;
  buf[offset + 2] = Math.floor(v / 512) & 0xff;
  buf[offset + 3] = Math.floor(v / 2) & 0xff;
  buf[offset + 4] = ((v & 1) << 7) | (buf[offset + 4] & 0x7f);
}

/**
 * Decoupled MPEG-TS Broadcast Hub with:
 *  - 188-byte sync framing & PAT/PMT header caching for mid-stream attach
 *  - Monotonic PTS/DTS/PCR timestamp rebasing across encoder swaps (Standby Slate <-> Live <-> Scene Switch)
 *  - Dynamic fan-out subscribers (independent RTMP relay workers, MKV recorder)
 *  - Lightweight rolling Replay Buffer (last N seconds in memory)
 */
class RelayHub {
  constructor({ maxReplaySeconds = 120, maxReplayBytes = 96 * 1024 * 1024 } = {}) {
    this.subscribers = new Map(); // id -> { write: fn(Buffer), onDetach?: fn }
    this.remainder = Buffer.alloc(0);

    // Continuity rebasing state
    this.producerActive = false;
    this.producerBasePts = null;
    this.producerOffset = 0;
    this.maxOutputPts = 0;
    this.lastPacketAt = 0;
    this.totalBytesIn = 0;
    this.epochCount = 0;

    // PAT / PMT cache (needed so late-joining workers or replay slices decode immediately)
    this.patPacket = null;
    this.pmtPid = -1;
    this.pmtPacket = null;
    this.keyframeHeader = null; // PAT + PMT concat

    // Rolling replay buffer: array of { tsMs: number, data: Buffer }
    this.maxReplaySeconds = Math.max(15, Math.min(300, maxReplaySeconds));
    this.maxReplayBytes = maxReplayBytes;
    this.replayChunks = [];
    this.replayBytes = 0;
    this.lastFlushBuf = [];
    this.lastFlushBytes = 0;
    this.lastFlushTime = 0;
  }

  reset() {
    this.remainder = Buffer.alloc(0);
    this.producerActive = false;
    this.producerBasePts = null;
    this.producerOffset = 0;
    this.maxOutputPts = 0;
    this.lastPacketAt = 0;
    this.totalBytesIn = 0;
    this.epochCount = 0;
    this.patPacket = null;
    this.pmtPid = -1;
    this.pmtPacket = null;
    this.keyframeHeader = null;
    this.replayChunks = [];
    this.replayBytes = 0;
    this.lastFlushBuf = [];
    this.lastFlushBytes = 0;
    this.lastFlushTime = 0;
  }

  beginNewProducer() {
    this.remainder = Buffer.alloc(0);
    this.producerBasePts = null;
    this.producerActive = true;
    this.epochCount++;
    // Advance output clock by ~100ms (9000 ticks @ 90kHz) beyond previous producer to prevent non-monotonic DTS
    if (this.maxOutputPts > 0) {
      this.producerOffset = (this.maxOutputPts + 9000) % PTS_MOD;
    } else {
      this.producerOffset = 0;
    }
  }

  addSubscriber(id, writeFn, { sendHeader = true } = {}) {
    this.subscribers.set(id, { write: writeFn });
    if (sendHeader && this.keyframeHeader) {
      try {
        writeFn(this.keyframeHeader);
      } catch (_) {}
    }
  }

  removeSubscriber(id) {
    this.subscribers.delete(id);
  }

  clearSubscribers() {
    this.subscribers.clear();
  }

  _processPacket(pkt) {
    const pid = ((pkt[1] & 0x1f) << 8) | pkt[2];
    const pusi = (pkt[1] & 0x40) !== 0;
    const afc = (pkt[3] & 0x30) >>> 4;

    let payloadOffset = 4;
    if (afc === 2 || afc === 3) {
      const afLen = pkt[4];
      // Rebase PCR if present
      if (afLen >= 7 && (pkt[5] & 0x10) !== 0 && this.producerOffset !== 0) {
        const origPcr = readPcrBase33(pkt, 6);
        writePcrBase33(pkt, 6, origPcr + this.producerOffset);
      }
      payloadOffset = 5 + afLen;
    }

    // Cache PAT (PID 0) & PMT so late-joining destinations/recorders decode immediately
    if (pid === 0 && pusi && payloadOffset < TS_PACKET_SIZE) {
      this.patPacket = Buffer.from(pkt);
      const pointer = pkt[payloadOffset];
      const secStart = payloadOffset + 1 + pointer;
      if (secStart + 12 <= TS_PACKET_SIZE && pkt[secStart] === 0x00) {
        // Parse first non-zero program map PID in PAT
        const secLen = ((pkt[secStart + 1] & 0x0f) << 8) | pkt[secStart + 2];
        const progEnd = Math.min(TS_PACKET_SIZE - 4, secStart + 3 + secLen - 4);
        for (let p = secStart + 8; p + 3 < progEnd; p += 4) {
          const progNum = (pkt[p] << 8) | pkt[p + 1];
          const mapPid = ((pkt[p + 2] & 0x1f) << 8) | pkt[p + 3];
          if (progNum !== 0 && mapPid > 0) {
            this.pmtPid = mapPid;
            break;
          }
        }
      }
      this._refreshHeader();
    } else if (this.pmtPid > 0 && pid === this.pmtPid && pusi) {
      this.pmtPacket = Buffer.from(pkt);
      this._refreshHeader();
    }

    // Rebase PES PTS/DTS for monotonic timeline across encoder swaps
    if (pusi && (afc === 1 || afc === 3) && payloadOffset + 14 <= TS_PACKET_SIZE) {
      if (pkt[payloadOffset] === 0x00 && pkt[payloadOffset + 1] === 0x00 && pkt[payloadOffset + 2] === 0x01) {
        const flags = pkt[payloadOffset + 7];
        const ptsDts = (flags & 0xc0) >>> 6;
        if (ptsDts === 2 || ptsDts === 3) {
          const rawPts = readTimestamp33(pkt, payloadOffset + 9);
          if (this.producerBasePts === null) {
            this.producerBasePts = rawPts;
            // Align first packet of new producer precisely to producerOffset
            if (this.epochCount > 1 || this.maxOutputPts > 0) {
              this.producerOffset = (this.maxOutputPts + 9000 - rawPts) % PTS_MOD;
              if (this.producerOffset < 0) this.producerOffset += PTS_MOD;
            } else {
              this.producerOffset = 0;
            }
          }
          const outPts = (rawPts + this.producerOffset) % PTS_MOD;
          if (this.producerOffset !== 0) {
            writeTimestamp33(pkt, payloadOffset + 9, outPts);
          }
          if (outPts > this.maxOutputPts || (this.maxOutputPts - outPts) > (PTS_MOD / 2)) {
            this.maxOutputPts = outPts;
          }
          if (ptsDts === 3 && payloadOffset + 19 <= TS_PACKET_SIZE && this.producerOffset !== 0) {
            const rawDts = readTimestamp33(pkt, payloadOffset + 14);
            writeTimestamp33(pkt, payloadOffset + 14, (rawDts + this.producerOffset) % PTS_MOD);
          }
        }
      }
    }
  }

  _refreshHeader() {
    if (this.patPacket && this.pmtPacket) {
      this.keyframeHeader = Buffer.concat([this.patPacket, this.pmtPacket]);
    }
  }

  pushData(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.lastPacketAt = Date.now();
    this.totalBytesIn += chunk.length;

    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;
    let offset = 0;
    const alignedParts = [];

    while (offset + TS_PACKET_SIZE <= combined.length) {
      if (combined[offset] !== TS_SYNC_BYTE) {
        const nextSync = combined.indexOf(TS_SYNC_BYTE, offset + 1);
        if (nextSync === -1) {
          offset = combined.length;
          break;
        }
        offset = nextSync;
        continue;
      }
      const pkt = Buffer.from(combined.subarray(offset, offset + TS_PACKET_SIZE));
      this._processPacket(pkt);
      alignedParts.push(pkt);
      offset += TS_PACKET_SIZE;
    }

    this.remainder = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
    if (alignedParts.length === 0) return;

    const outBuf = alignedParts.length === 1 ? alignedParts[0] : Buffer.concat(alignedParts);

    // Fan-out to all live subscribers
    for (const [id, sub] of this.subscribers.entries()) {
      try {
        sub.write(outBuf);
      } catch (_) {
        this.subscribers.delete(id);
      }
    }

    // Batch into ~0.5s replay ring entries to keep GC tiny
    const now = Date.now();
    this.lastFlushBuf.push(outBuf);
    this.lastFlushBytes += outBuf.length;
    if (now - this.lastFlushTime >= 500 || this.lastFlushBytes >= 256 * 1024) {
      const merged = Buffer.concat(this.lastFlushBuf);
      this.replayChunks.push({ tsMs: now, data: merged });
      this.replayBytes += merged.length;
      this.lastFlushBuf = [];
      this.lastFlushBytes = 0;
      this.lastFlushTime = now;
      this._pruneReplay(now);
    }
  }

  _pruneReplay(now = Date.now()) {
    const cutoff = now - this.maxReplaySeconds * 1000;
    while (
      this.replayChunks.length > 1 &&
      (this.replayChunks[0].tsMs < cutoff || this.replayBytes > this.maxReplayBytes)
    ) {
      const removed = this.replayChunks.shift();
      this.replayBytes -= removed.data.length;
    }
  }

  getReplayStatus() {
    if (this.replayChunks.length === 0) {
      return { bufferedSeconds: 0, maxSeconds: this.maxReplaySeconds, bytesMb: 0 };
    }
    const oldest = this.replayChunks[0].tsMs;
    const newest = this.replayChunks[this.replayChunks.length - 1].tsMs;
    return {
      bufferedSeconds: Math.max(0, Math.round((newest - oldest) / 1000)),
      maxSeconds: this.maxReplaySeconds,
      bytesMb: Number((this.replayBytes / (1024 * 1024)).toFixed(1))
    };
  }

  /**
   * Saves the last `seconds` of the rolling TS buffer into a faststart MP4 file.
   */
  saveReplayToMp4(seconds, recordingsDir, ffmpegBin) {
    return new Promise((resolve) => {
      if (!ffmpegBin) {
        return resolve({ ok: false, status: 500, message: 'FFmpeg یافت نشد.' });
      }
      const reqSec = Math.max(5, Math.min(this.maxReplaySeconds, parseInt(seconds, 10) || 30));
      const now = Date.now();
      const cutoff = now - reqSec * 1000;

      const selected = [];
      if (this.keyframeHeader) selected.push(this.keyframeHeader);
      for (const ch of this.replayChunks) {
        if (ch.tsMs >= cutoff) selected.push(ch.data);
      }
      if (this.lastFlushBuf.length > 0) {
        selected.push(...this.lastFlushBuf);
      }

      if (selected.length <= (this.keyframeHeader ? 1 : 0)) {
        return resolve({ ok: false, status: 400, message: 'هنوز محتوای کافی در بافر Replay ذخیره نشده است.' });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `replay_${reqSec}s_${timestamp}.mp4`;
      const tempTs = path.join(recordingsDir, `.tmp_replay_${timestamp}.ts`);
      const outMp4 = path.join(recordingsDir, filename);

      try {
        fs.writeFileSync(tempTs, Buffer.concat(selected));
      } catch (err) {
        return resolve({ ok: false, status: 500, message: `خطا در نوشتن بافر Replay: ${err.message}` });
      }

      const remuxArgs = [
        '-hide_banner', '-y', '-loglevel', 'error',
        '-fflags', '+genpts+discardcorrupt',
        '-err_detect', 'ignore_err',
        '-i', tempTs,
        '-map', '0:v?', '-map', '0:a?',
        '-c', 'copy',
        '-bsf:a', 'aac_adtstoasc',
        '-avoid_negative_ts', 'make_zero',
        '-movflags', '+faststart',
        outMp4
      ];

      let errBuf = '';
      const proc = spawn(ffmpegBin, remuxArgs, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      proc.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
      proc.on('error', (err) => {
        try { fs.unlinkSync(tempTs); } catch (_) {}
        resolve({ ok: false, status: 500, message: err.message });
      });
      proc.on('close', (code) => {
        try { fs.unlinkSync(tempTs); } catch (_) {}
        if (code === 0 && fs.existsSync(outMp4)) {
          try {
            const st = fs.statSync(outMp4);
            if (st.size > 1024) {
              return resolve({
                ok: true,
                filename,
                sizeMb: (st.size / (1024 * 1024)).toFixed(2),
                message: `کلیپ Replay (${reqSec} ثانیه اخیر) ذخیره شد.`
              });
            }
          } catch (_) {}
        }
        resolve({ ok: false, status: 500, message: `خطا در تبدیل Replay: ${errBuf.trim() || code}` });
      });
    });
  }
}

module.exports = { RelayHub };
