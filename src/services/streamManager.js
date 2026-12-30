const { spawn, exec, execSync, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const {
  DATA_DIR,
  PREVIEW_DIR,
  PREVIEW_REL_PREFIX,
  UPLOADS_DIR,
  RECORDINGS_DIR,
  cleanPreviewFiles,
  findFFmpegPath
} = require('../config/paths');
const { appendLog, appendRawDivider, getRecentLogs } = require('./logger');
const { createRtmpProxyBridge, detectSystemProxy } = require('./proxyTunnel');
const {
  resolveTelewebionStream,
  TELEWEBION_FFMPEG_HEADERS,
  TELEWEBION_USER_AGENT
} = require('./telewebion');
const {
  detectHardwareEncoders,
  resolveBestEncoder,
  buildVideoCodecArgs,
  listCaptureDevices
} = require('./hwEncoders');
const { RelayHub } = require('./relayHub');

let cachedInputThreadQueueSupport = { bin: null, supported: true };

function supportsInputThreadQueueSize(ffmpegBin) {
  if (cachedInputThreadQueueSupport.bin === ffmpegBin) {
    return cachedInputThreadQueueSupport.supported;
  }
  let supported = true;
  try {
    execFileSync(
      ffmpegBin,
      ['-v', 'error', '-thread_queue_size', '16', '-f', 'lavfi', '-i', 'nullsrc=s=2x2:d=0.01', '-f', 'null', '-'],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 5000, windowsHide: true }
    );
  } catch (err) {
    const stderrText = err && err.stderr ? err.stderr.toString('utf8') : '';
    if (stderrText.includes('thread_queue_size')) {
      supported = false;
    }
  }
  cachedInputThreadQueueSupport = { bin: ffmpegBin, supported };
  return supported;
}

const ANIMATED_EXTS = new Set(['.gif', '.webm', '.mp4', '.mov', '.mkv']);
const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.webm', '.avi', '.flv', '.ts']);

// Broadcast Hub (decouples encoder from RTMP destinations & MKV recorder)
const relayHub = new RelayHub({ maxReplaySeconds: 120, maxReplayBytes: 96 * 1024 * 1024 });

// Session State
let encoderProcess = null; // Active ingest encoder OR standby slate producer
let previewProcess = null; // Standalone Telewebion preview-only process
let isStartingPreview = false;
let isStarting = false;
let isSessionActive = false;
let isStoppingManually = false;
let isFailoverActive = false;
let isSwappingProducer = false;
let failoverRetryTimer = null;
let autoReconnectTimer = null;
let streamState = 'idle'; // 'idle' | 'connecting' | 'live' | 'failover' | 'error' | 'stopping'
let statusText = 'آماده برای اتصال';
let startTime = null;
let activeConfig = null;
let activeEncoderId = 'libx264';
let activeEncoderLabel = 'CPU (x264)';
let currentSceneName = 'scene_live';

// Live Audio State & VU Meter
const audioState = {
  muted: false,
  gain: '100%',
  delayMs: 0,
  loudnorm: false,
  limiter: true
};

const audioMeter = {
  rmsDb: -60,
  peakDb: -60,
  levelPct: 0,
  peakPct: 0,
  clipping: false,
  updatedAt: 0
};

// Independent Destination Relay Workers: key -> { key, name, url, originalUrl, proc, bridge, status, lastErrorAt, retryTimer, config, isCustom }
const relayWorkers = new Map();
const destinationsLiveStatus = {
  rubika: 'disabled',
  youtube: 'disabled',
  instagram: 'disabled'
};

// Crash-safe MKV Recorder Worker
let recorderProc = null;
let recorderActive = false;
let recorderFinalizing = false;
let recorderStartTime = null;
let recorderFiles = []; // { mkvPath, mp4Name }
let recorderPrefix = '';
let recorderSplitMinutes = 0;

let currentStats = {
  frame: 0,
  fps: 0,
  q: 0,
  size: '0kB',
  time: '00:00:00',
  bitrate: '0kbits/s',
  speed: '0x',
  drop: 0
};

function dbToPercent(db) {
  if (!Number.isFinite(db) || db <= -60) return 0;
  if (db >= 0) return 100;
  return Math.max(0, Math.min(100, Math.round(((db + 60) / 60) * 100)));
}

function gainToMultiplier(gain, muted) {
  if (muted) return 0.0;
  if (typeof gain === 'number' && Number.isFinite(gain)) {
    return Math.max(0, Math.min(3, gain));
  }
  const s = String(gain || '100%').trim();
  if (s === '0%') return 0.0;
  if (s === '125%') return 1.25;
  if (s === '150%') return 1.5;
  if (s === '200%') return 2.0;
  const pct = parseFloat(s.replace('%', ''));
  if (Number.isFinite(pct) && pct >= 0) return Math.max(0, Math.min(3, pct / 100));
  return 1.0;
}

function buildAudioFilterChain(audioLayout) {
  const parts = ['aresample=async=1000:first_pts=0'];
  const delay = Math.max(0, Math.min(5000, parseInt(audioState.delayMs, 10) || 0));
  if (delay > 0) {
    parts.push(audioLayout === 'mono' ? `adelay=${delay}` : `adelay=${delay}|${delay}`);
  }
  if (audioState.loudnorm && !audioState.muted) {
    parts.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  }
  const mult = gainToMultiplier(audioState.gain, audioState.muted);
  parts.push(`volume=${mult.toFixed(2)}`);
  if (audioState.limiter && !audioState.muted) {
    parts.push('alimiter=limit=0.95:attack=5:release=50');
  }
  parts.push(`aformat=channel_layouts=${audioLayout}:sample_rates=44100`);
  // Real-time VU metering printed ~5 times/sec and filtered out of visible logs
  parts.push('asetnsamples=n=8820,astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level,ametadata=mode=print:key=lavfi.astats.Overall.Peak_level');
  return parts.join(',');
}

function killProcHard(proc) {
  if (!proc) return;
  const pid = proc.pid;
  try {
    if (process.platform === 'win32') {
      try { if (proc.stdin && !proc.stdin.destroyed) { proc.stdin.write('q'); proc.stdin.end(); } } catch (_) {}
      exec(`taskkill /pid ${pid} /T /F`, () => {});
    } else {
      proc.kill('SIGKILL');
    }
  } catch (_) {}
}

function killProcSync(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGKILL');
    }
  } catch (_) {}
}

function parseMeterAndStats(chunkStr) {
  const lines = chunkStr.split(/\r?\n/);
  const visibleLines = [];

  for (const rawLine of lines) {
    if (!rawLine || !rawLine.trim()) continue;

    // Parse live VU metadata silently (keep console log clean)
    if (rawLine.includes('lavfi.astats.Overall.RMS_level=')) {
      const m = rawLine.match(/RMS_level=(-?[\d.]+|-inf|inf)/i);
      if (m) {
        const val = m[1].toLowerCase().includes('inf') ? -60 : parseFloat(m[1]);
        audioMeter.rmsDb = Number.isFinite(val) ? Math.max(-60, Math.min(0, val)) : -60;
        audioMeter.levelPct = audioState.muted ? 0 : dbToPercent(audioMeter.rmsDb);
        audioMeter.updatedAt = Date.now();
      }
      continue;
    }
    if (rawLine.includes('lavfi.astats.Overall.Peak_level=')) {
      const m = rawLine.match(/Peak_level=(-?[\d.]+|-inf|inf)/i);
      if (m) {
        const val = m[1].toLowerCase().includes('inf') ? -60 : parseFloat(m[1]);
        audioMeter.peakDb = Number.isFinite(val) ? Math.max(-60, Math.min(0, val)) : -60;
        audioMeter.peakPct = audioState.muted ? 0 : dbToPercent(audioMeter.peakDb);
        audioMeter.clipping = !audioState.muted && audioMeter.peakDb >= -0.8;
        audioMeter.updatedAt = Date.now();
      }
      continue;
    }
    if (rawLine.includes('[Parsed_ametadata_') && rawLine.includes('frame:')) {
      continue;
    }

    const frameMatch = rawLine.match(/frame=\s*(\d+)/);
    const fpsMatch = rawLine.match(/fps=\s*([\d.]+)/);
    const qMatch = rawLine.match(/q=\s*([\d.-]+)/);
    const sizeMatch = rawLine.match(/size=\s*(\S+)/);
    const timeMatch = rawLine.match(/time=\s*([\d:.]+)/);
    const bitrateMatch = rawLine.match(/bitrate=\s*(\S+)/);
    const speedMatch = rawLine.match(/speed=\s*([\d.x]+)/);
    const dropMatch = rawLine.match(/drop=\s*(\d+)/i);

    if (frameMatch || timeMatch || speedMatch || fpsMatch) {
      if (frameMatch) currentStats.frame = parseInt(frameMatch[1], 10);
      if (fpsMatch) currentStats.fps = parseFloat(fpsMatch[1]);
      if (qMatch) currentStats.q = parseFloat(qMatch[1]);
      if (sizeMatch) currentStats.size = sizeMatch[1];
      if (timeMatch) currentStats.time = timeMatch[1];
      if (bitrateMatch && bitrateMatch[1] !== 'N/A') currentStats.bitrate = bitrateMatch[1];
      if (speedMatch) currentStats.speed = speedMatch[1];
      if (dropMatch) currentStats.drop = parseInt(dropMatch[1], 10);

      if (streamState === 'connecting' && currentStats.frame >= 2) {
        streamState = 'live';
        statusText = isFailoverActive
          ? 'ورودی اصلی قطع شده — در حال پخش پرده پشتیبان و تلاش برای اتصال مجدد...'
          : `در حال پخش زنده با ${activeEncoderLabel}`;
      }
    }

    visibleLines.push(rawLine);
  }

  for (const line of visibleLines) {
    appendLog(line);
  }
}

function buildLogoRemovalStages({
  isTelewebion,
  telewebionRemoveLogo,
  telewebionLogoRect,
  delogoZones,
  srcW,
  srcH,
  inputLabel = '[0:v]',
  tagPrefix = 'lr'
}) {
  const stages = [];
  let cur = inputLabel;
  let stepIdx = 0;

  if (srcW < 64 || srcH < 64) {
    return { stages, outputLabel: cur };
  }

  if (isTelewebion && telewebionRemoveLogo) {
    const outTag = `[${tagPrefix}_tw]`;
    const maskRelPath = `src/assets/tw_masks/tw_mask_${srcW}x${srcH}.png`;
    const maskAbsPath = path.join(__dirname, '..', 'assets', 'tw_masks', `tw_mask_${srcW}x${srcH}.png`);
    if (fs.existsSync(maskAbsPath)) {
      stages.push(`${cur}removelogo=filename=${maskRelPath}${outTag}`);
      cur = outTag;
    } else {
      const rect = telewebionLogoRect && typeof telewebionLogoRect === 'object' ? telewebionLogoRect : {};
      const rightPct = Math.max(0.002, Math.min(0.4, (parseFloat(rect.rightPct ?? 1.5) || 0) / 100));
      const bottomPct = Math.max(0.002, Math.min(0.4, (parseFloat(rect.bottomPct ?? 2.4) || 0) / 100));
      const wPct = Math.max(0.01, Math.min(0.3, (parseFloat(rect.wPct ?? 4.4) || 0) / 100));
      const hPct = Math.max(0.01, Math.min(0.3, (parseFloat(rect.hPct ?? 5.0) || 0) / 100));

      const dlW = Math.max(4, Math.min(srcW - 4, Math.round(srcW * wPct)));
      const dlH = Math.max(4, Math.min(srcH - 4, Math.round(srcH * hPct)));
      const dlX = Math.max(1, Math.min(srcW - dlW - 2, Math.round(srcW * (1 - rightPct - wPct))));
      const dlY = Math.max(1, Math.min(srcH - dlH - 2, Math.round(srcH * (1 - bottomPct - hPct))));

      stages.push(`${cur}delogo=x=${dlX}:y=${dlY}:w=${dlW}:h=${dlH}${outTag}`);
      cur = outTag;
    }
  }

  if (Array.isArray(delogoZones) && delogoZones.length > 0) {
    for (const z of delogoZones) {
      if (!z || !z.enabled) continue;
      const xPct = Math.max(0.002, Math.min(0.95, (parseFloat(z.xPct ?? 2) || 0) / 100));
      const yPct = Math.max(0.002, Math.min(0.95, (parseFloat(z.yPct ?? 3) || 0) / 100));
      const wPct = Math.max(0.02, Math.min(0.99, (parseFloat(z.wPct ?? 12) || 0) / 100));
      const hPct = Math.max(0.02, Math.min(0.6, (parseFloat(z.hPct ?? 12) || 0) / 100));

      let zw = Math.max(8, Math.min(srcW - 4, Math.round(srcW * wPct)));
      let zh = Math.max(8, Math.min(srcH - 4, Math.round(srcH * hPct)));
      if (zw % 2 !== 0) zw = Math.max(8, zw - 1);
      if (zh % 2 !== 0) zh = Math.max(8, zh - 1);

      const zx = Math.max(1, Math.min(srcW - zw - 2, Math.round(srcW * xPct)));
      const zy = Math.max(1, Math.min(srcH - zh - 2, Math.round(srcH * yPct)));
      const mode = z.mode === 'blur' ? 'blur' : z.mode === 'mask' ? 'mask' : 'delogo';
      const outTag = `[${tagPrefix}_z${stepIdx}]`;

      if (mode === 'mask' && z.id) {
        const safeId = String(z.id).replace(/[^a-zA-Z0-9_-]/g, '');
        const maskFileName = `zone_${safeId}_${srcW}x${srcH}.png`;
        const maskRelPath = `src/assets/custom_masks/${maskFileName}`;
        const maskAbsPath = path.join(__dirname, '..', 'assets', 'custom_masks', maskFileName);
        if (safeId && fs.existsSync(maskAbsPath)) {
          stages.push(`${cur}removelogo=filename=${maskRelPath}${outTag}`);
          cur = outTag;
          stepIdx++;
          continue;
        }
      }

      if (mode === 'blur') {
        const bMain = `[${tagPrefix}_zb_m${stepIdx}]`;
        const bSrc = `[${tagPrefix}_zb_s${stepIdx}]`;
        const bPatch = `[${tagPrefix}_zb_p${stepIdx}]`;
        const blurRadius = Math.max(4, Math.min(18, Math.round(Math.min(zw, zh) / 4)));
        stages.push(`${cur}split=2${bMain}${bSrc}`);
        stages.push(`${bSrc}crop=${zw}:${zh}:${zx}:${zy},boxblur=${blurRadius}:3${bPatch}`);
        stages.push(`${bMain}${bPatch}overlay=${zx}:${zy}${outTag}`);
      } else {
        stages.push(`${cur}delogo=x=${zx}:y=${zy}:w=${zw}:h=${zh}${outTag}`);
      }
      cur = outTag;
      stepIdx++;
    }
  }

  return { stages, outputLabel: cur };
}

function getNormalizedDimensions(config) {
  let w = parseInt(config?.width, 10) || 720;
  let h = parseInt(config?.height, 10) || 1280;
  if (w % 2 !== 0) w += 1;
  if (h % 2 !== 0) h += 1;
  const fps = Math.max(15, Math.min(60, parseInt(config?.fps, 10) || 25));
  const bitrate = Math.max(250, parseInt(config?.bitrate, 10) || 950);
  const allowedAudio = [48, 64, 96, 128, 160];
  const parsedA = parseInt(config?.audioBitrate, 10) || 64;
  const audioBitrate = allowedAudio.includes(parsedA) ? parsedA : 64;
  const audioChannels = audioBitrate <= 48 ? 1 : 2;
  const audioLayout = audioChannels === 1 ? 'mono' : 'stereo';
  const preset = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'].includes(
    String(config?.encoderPreset || '').toLowerCase()
  )
    ? String(config.encoderPreset).toLowerCase()
    : 'fast';
  const crf = Math.max(18, Math.min(34, parseInt(config?.crf, 10) || 26));
  return { safeWidth: w, safeHeight: h, finalFps: fps, finalBitrate: bitrate, finalAudioBitrate: audioBitrate, finalAudioChannels: audioChannels, audioLayout, finalPreset: preset, finalCrf: crf };
}

function classifyDestinationKey(dest) {
  if (dest.key) return String(dest.key);
  if (dest.id) return String(dest.id);
  const n = (dest.name || '').trim().toLowerCase();
  if (n.includes('روبیکا') || n.includes('rubika')) return 'rubika';
  if (n.includes('اینستاگرام') || n.includes('insta')) return 'instagram';
  if (n.includes('یوتیوب') || n.includes('youtube') || n === 'yt') return 'youtube';
  return `custom_${String(dest.name || 'rtmp').replace(/[^a-zA-Z0-9\u0600-\u06FF_-]/g, '').slice(0, 18) || Date.now()}`;
}

function syncDestStatusSnapshot(key, status) {
  if (key === 'rubika' || key === 'instagram' || key === 'youtube') {
    destinationsLiveStatus[key] = status;
  }
  const w = relayWorkers.get(key);
  if (w) w.status = status;
}

async function resolveProxyForDestination(config, key, isCustom) {
  const proxyCfg = config.proxy && typeof config.proxy === 'object' ? config.proxy : {};
  const proxyMode = proxyCfg.mode || (proxyCfg.enabled ? 'manual' : 'auto');
  if (proxyMode === 'off') return '';

  const applyTo = proxyCfg.applyTo && typeof proxyCfg.applyTo === 'object'
    ? proxyCfg.applyTo
    : { instagram: true, youtube: true, rubika: false, other: false };

  const shouldApply = isCustom
    ? Boolean(proxyCfg.customOverride !== undefined ? proxyCfg.customOverride : applyTo.other)
    : applyTo[key] !== undefined
      ? Boolean(applyTo[key])
      : (key === 'instagram' || key === 'youtube');

  if (!shouldApply) return '';

  if (proxyMode === 'manual') {
    return String(proxyCfg.url || '').trim();
  }

  const detected = await detectSystemProxy();
  if (detected.found && detected.url) {
    return detected.url;
  }
  return '';
}

function stopRelayWorker(key) {
  const existing = relayWorkers.get(key);
  if (!existing) {
    if (key === 'rubika' || key === 'instagram' || key === 'youtube') {
      destinationsLiveStatus[key] = 'disabled';
    }
    return;
  }
  existing.stopping = true;
  if (existing.retryTimer) {
    clearTimeout(existing.retryTimer);
    existing.retryTimer = null;
  }
  relayHub.removeSubscriber(key);
  if (existing.proc) {
    killProcHard(existing.proc);
    existing.proc = null;
  }
  if (existing.bridge) {
    try { existing.bridge.close(); } catch (_) {}
    existing.bridge = null;
  }
  relayWorkers.delete(key);
  if (key === 'rubika' || key === 'instagram' || key === 'youtube') {
    destinationsLiveStatus[key] = 'disabled';
  }
}

function stopAllRelayWorkers() {
  for (const key of Array.from(relayWorkers.keys())) {
    stopRelayWorker(key);
  }
}

async function startRelayWorker(dest, masterConfig) {
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) return { ok: false, message: 'FFmpeg یافت نشد.' };

  const key = classifyDestinationKey(dest);
  stopRelayWorker(key);

  const cleanBase = String(dest.streamUrl || '').trim().replace(/\/+$/, '');
  const cleanKey = String(dest.streamKey || '').trim().replace(/^\/+/, '');
  if (!cleanBase || !cleanKey) {
    return { ok: false, message: `آدرس یا کلید مقصد «${dest.name || key}» ناقص است.` };
  }

  const originalUrl = `${cleanBase}/${cleanKey}`;
  const isCustom = !['rubika', 'instagram', 'youtube'].includes(key);
  let targetUrl = originalUrl;
  let bridge = null;

  const proxyUrl = dest.useProxy !== undefined
    ? (dest.useProxy ? await resolveProxyForDestination({ ...masterConfig, proxy: { ...(masterConfig.proxy || {}), customOverride: true } }, key, true) : '')
    : await resolveProxyForDestination(masterConfig, key, isCustom);

  if (proxyUrl) {
    try {
      bridge = await createRtmpProxyBridge(originalUrl, proxyUrl, dest.name || key);
      targetUrl = bridge.localUrl;
      appendLog(`[تونل پروکسی] ${dest.name || key} → ${proxyUrl} (${bridge.targetHost}:${bridge.targetPort}${bridge.useTls ? ' TLS' : ''})`);
    } catch (err) {
      appendLog(`[هشدار پروکسی] ${dest.name || key}: ${err.message} — اتصال مستقیم امتحان می‌شود.`);
    }
  }

  const worker = {
    key,
    name: dest.name || key,
    originalUrl,
    url: targetUrl,
    isCustom,
    bridge,
    proc: null,
    status: 'connecting',
    lastErrorAt: 0,
    retryTimer: null,
    stopping: false,
    destConfig: { ...dest }
  };
  relayWorkers.set(key, worker);
  syncDestStatusSnapshot(key, 'connecting');

  const { safeWidth, safeHeight, finalFps, finalBitrate, finalAudioBitrate, finalPreset } = getNormalizedDimensions(masterConfig);
  const useTransformIg = key === 'instagram' && dest.instaAntiCrop !== false;
  const useTransformYt = key === 'youtube' && dest.aspect === 'horizontal' && safeWidth < safeHeight;

  const args = [
    '-hide_banner', '-y', '-loglevel', 'warning',
    '-fflags', '+genpts+discardcorrupt',
    '-err_detect', 'ignore_err',
    '-f', 'mpegts', '-i', 'pipe:0'
  ];

  if (useTransformIg) {
    const marginPct = Math.max(5, Math.min(35, parseInt(dest.instaAntiCropMargin || masterConfig.instaAntiCropMargin, 10) || 15));
    const scaleFactor = (100 - marginPct) / 100;
    let innerW = Math.round(safeWidth * scaleFactor);
    let innerH = Math.round(safeHeight * scaleFactor);
    if (innerW % 2 !== 0) innerW -= 1;
    if (innerH % 2 !== 0) innerH -= 1;
    const blurW = Math.max(64, Math.round(safeWidth / 4 / 2) * 2);
    const blurH = Math.max(64, Math.round(safeHeight / 4 / 2) * 2);
    const igBit = Math.max(400, Math.min(2800, finalBitrate));
    const igAudioBit = Math.max(64, Math.min(128, finalAudioBitrate));

    args.push(
      '-filter_complex',
      `[0:v]split=2[ibg][ifg];[ibg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=8:2,scale=${safeWidth}:${safeHeight}[ibg_b];[ifg]scale=${innerW}:${innerH}[ifg_s];[ibg_b][ifg_s]overlay=(W-w)/2:(H-h)/2,setsar=1[v_out]`,
      '-map', '[v_out]', '-map', '0:a?',
      ...buildVideoCodecArgs({
        encoder: activeEncoderId,
        bitrate: igBit,
        fps: finalFps,
        lowBandwidthMode: false,
        preset: finalPreset,
        width: safeWidth,
        height: safeHeight,
        strictInstagram: true
      }),
      '-c:a', 'aac', '-b:a', `${igAudioBit}k`, '-ar', '44100', '-ac', '2'
    );
  } else if (useTransformYt) {
    const ytW = masterConfig.lowBandwidthMode && finalBitrate <= 1000 ? 960 : 1280;
    const ytH = masterConfig.lowBandwidthMode && finalBitrate <= 1000 ? 540 : 720;
    const ytBit = parseInt(dest.bitrate, 10) || Math.min(3500, finalBitrate);
    const fitMode = dest.ytFitMode || 'blur';
    const blurW = Math.max(64, Math.round(ytW / 4 / 2) * 2);
    const blurH = Math.max(64, Math.round(ytH / 4 / 2) * 2);

    const vf = fitMode === 'blur'
      ? `[0:v]split=2[ybg][yfg];[ybg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=8:2,scale=${ytW}:${ytH}[ybg_b];[yfg]scale=-2:${ytH}[yfg_s];[ybg_b][yfg_s]overlay=(W-w)/2:0,setsar=1[v_out]`
      : fitMode === 'fit'
        ? `[0:v]scale=${ytW}:${ytH}:force_original_aspect_ratio=decrease,pad=${ytW}:${ytH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_out]`
        : `[0:v]scale=${ytW}:${ytH}:force_original_aspect_ratio=increase,crop=${ytW}:${ytH},setsar=1[v_out]`;

    args.push(
      '-filter_complex', vf,
      '-map', '[v_out]', '-map', '0:a?',
      ...buildVideoCodecArgs({
        encoder: activeEncoderId,
        bitrate: ytBit,
        fps: finalFps,
        lowBandwidthMode: Boolean(masterConfig.lowBandwidthMode),
        crf: parseInt(masterConfig.crf, 10) || 26,
        preset: finalPreset,
        width: ytW,
        height: ytH
      }),
      '-c:a', 'copy'
    );
  } else {
    // Pure zero-CPU stream copy for Rubika, Custom RTMP (Aparat/Twitch/etc.), or non-transformed IG/YT
    args.push(
      '-map', '0:v', '-map', '0:a?',
      '-c:v', 'copy',
      '-c:a', 'copy',
      '-bsf:a', 'aac_adtstoasc'
    );
  }

  args.push(
    '-tcp_nodelay', '1',
    '-rtmp_buffer', '5000',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    targetUrl
  );

  const proc = spawn(ffmpegBin, args, { cwd: DATA_DIR, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  worker.proc = proc;

  let promotedAt = 0;
  const connectPromoteTimer = setTimeout(() => {
    if (worker.proc === proc && !worker.stopping && worker.status === 'connecting') {
      syncDestStatusSnapshot(key, 'live');
      promotedAt = Date.now();
    }
  }, 3500);

  if (proc.stdin) {
    proc.stdin.on('error', () => {});
  }

  relayHub.addSubscriber(key, (buf) => {
    if (worker.stopping || !proc.stdin || proc.stdin.destroyed) return;
    if (proc.stdin.writableLength > 6 * 1024 * 1024) return; // Prevent runaway backpressure memory growth
    proc.stdin.write(buf);
    if (!promotedAt && Date.now() - worker.lastErrorAt > 6000 && worker.status === 'error') {
      syncDestStatusSnapshot(key, 'live');
    }
  });

  proc.stderr.on('data', (d) => {
    if (worker.proc !== proc) return;
    const text = d.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      appendLog(`[${worker.name}] ${line}`);
      const low = line.toLowerCase();
      if (
        low.includes('error') ||
        low.includes('failed') ||
        low.includes('refused') ||
        low.includes('cannot read rtmp handshake') ||
        low.includes('broken pipe') ||
        low.includes('connection reset') ||
        low.includes('end of file')
      ) {
        worker.lastErrorAt = Date.now();
        syncDestStatusSnapshot(key, 'error');
      }
    }
  });

  proc.on('close', (code) => {
    clearTimeout(connectPromoteTimer);
    relayHub.removeSubscriber(key);
    if (worker.proc !== proc) return;
    worker.proc = null;

    if (worker.stopping || !isSessionActive || isStoppingManually) {
      if (worker.bridge) {
        try { worker.bridge.close(); } catch (_) {}
        worker.bridge = null;
      }
      return;
    }

    syncDestStatusSnapshot(key, 'error');
    worker.lastErrorAt = Date.now();
    appendLog(`[${worker.name}] اتصال قطع شد (کد: ${code}) — تلاش مجدد طی ۳ ثانیه...`);

    worker.retryTimer = setTimeout(() => {
      worker.retryTimer = null;
      if (worker.stopping || !isSessionActive || isStoppingManually || !activeConfig) return;
      startRelayWorker(worker.destConfig, activeConfig).catch(() => {});
    }, 3000);
  });

  appendLog(`[سیستم] خروجی مستقل «${worker.name}» راه‌اندازی شد (${useTransformIg ? 'اینستاگرام حاشیه امن' : useTransformYt ? 'یوتیوب ۱۶:۹' : 'کپی مستقیم بدون فشار CPU'}).`);
  return { ok: true, key, name: worker.name };
}

function finalizeMkvListToMp4(items) {
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin || !Array.isArray(items) || items.length === 0) return Promise.resolve([]);

  const tasks = items.map(({ mkvPath, mp4Name }) => new Promise((resolve) => {
    if (!mkvPath || !fs.existsSync(mkvPath)) return resolve(null);
    try {
      const st = fs.statSync(mkvPath);
      if (st.size < 1024) {
        try { fs.unlinkSync(mkvPath); } catch (_) {}
        return resolve(null);
      }
    } catch (_) {
      return resolve(null);
    }

    const outMp4 = path.join(RECORDINGS_DIR, mp4Name);
    const remux = spawn(ffmpegBin, [
      '-hide_banner', '-y', '-loglevel', 'error',
      '-fflags', '+genpts+discardcorrupt',
      '-i', mkvPath,
      '-map', '0:v?', '-map', '0:a?',
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-movflags', '+faststart',
      outMp4
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

    let errBuf = '';
    remux.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    remux.on('close', (code) => {
      if (code === 0 && fs.existsSync(outMp4)) {
        try {
          const outStat = fs.statSync(outMp4);
          if (outStat.size > 0) {
            try { fs.unlinkSync(mkvPath); } catch (_) {}
            const sizeMb = (outStat.size / (1024 * 1024)).toFixed(2);
            appendLog(`[ضبط ایمن] تبدیل MKV → MP4 کامل شد: ${mp4Name} (${sizeMb} MB)`);
            return resolve(mp4Name);
          }
        } catch (_) {}
      }
      appendLog(`[هشدار ضبط] تبدیل ${path.basename(mkvPath)} ناموفق بود (کد ${code}) — نسخه ایمن MKV حفظ شد.${errBuf.trim() ? ' ' + errBuf.trim() : ''}`);
      resolve(path.basename(mkvPath));
    });
    remux.on('error', () => resolve(path.basename(mkvPath)));
  }));

  return Promise.all(tasks);
}

function collectSplitMkvFiles(prefix) {
  if (!prefix || !fs.existsSync(RECORDINGS_DIR)) return [];
  const results = [];
  for (const f of fs.readdirSync(RECORDINGS_DIR)) {
    if (f.startsWith(`.tmp_${prefix}`) && f.endsWith('.mkv')) {
      const mp4Name = f.replace(/^\.tmp_/, '').replace(/\.mkv$/i, '.mp4');
      results.push({ mkvPath: path.join(RECORDINGS_DIR, f), mp4Name });
    }
  }
  return results;
}

function startSafeMkvRecorder({ autoSplitMinutes = 0, label = 'record' } = {}) {
  if (recorderActive || recorderFinalizing) {
    return { ok: false, status: 400, message: 'ضبط در حال حاضر فعال یا در حال ذخیره‌سازی است.' };
  }
  if (!isSessionActive) {
    return { ok: false, status: 400, message: 'استریم لایو فعال نیست.' };
  }
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) {
    return { ok: false, status: 500, message: 'FFmpeg یافت نشد.' };
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  recorderPrefix = `${label}_${timestamp}`;
  recorderSplitMinutes = Math.max(0, Math.min(240, parseInt(autoSplitMinutes, 10) || 0));
  const splitEnabled = recorderSplitMinutes > 0;
  const singleFilename = `${recorderPrefix}.mp4`;
  const tempMkvPath = path.join(RECORDINGS_DIR, `.tmp_${recorderPrefix}.mkv`);

  const args = [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-fflags', '+genpts+discardcorrupt',
    '-f', 'mpegts', '-i', 'pipe:0',
    '-map', '0:v?', '-map', '0:a?',
    '-c', 'copy'
  ];

  if (splitEnabled) {
    const outPattern = path.join(RECORDINGS_DIR, `.tmp_${recorderPrefix}_part%03d.mkv`);
    args.push(
      '-f', 'segment',
      '-segment_format', 'matroska',
      '-segment_time', String(recorderSplitMinutes * 60),
      '-reset_timestamps', '1',
      outPattern
    );
  } else {
    args.push('-f', 'matroska', tempMkvPath);
  }

  const proc = spawn(ffmpegBin, args, { cwd: DATA_DIR, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  recorderProc = proc;
  recorderActive = true;
  recorderStartTime = Date.now();
  recorderFiles = splitEnabled ? [] : [{ mkvPath: tempMkvPath, mp4Name: singleFilename }];

  if (proc.stdin) proc.stdin.on('error', () => {});
  relayHub.addSubscriber('__recorder__', (buf) => {
    if (!recorderActive || !proc.stdin || proc.stdin.destroyed) return;
    proc.stdin.write(buf);
  });

  proc.stderr.on('data', (d) => {
    const txt = d.toString('utf8').trim();
    if (txt) appendLog(`[ضبط MKV] ${txt}`);
  });

  proc.on('close', () => {
    relayHub.removeSubscriber('__recorder__');
    if (recorderProc === proc) {
      recorderProc = null;
    }
  });

  appendLog(
    splitEnabled
      ? `[ضبط ایمن] ضبط MKV آغاز شد (تقسیم خودکار هر ${recorderSplitMinutes} دقیقه → تبدیل خودکار به MP4).`
      : `[ضبط ایمن] ضبط MKV آغاز شد (ضد خرابی برق/کرش → تبدیل خودکار به MP4): ${singleFilename}`
  );
  return { ok: true, filename: singleFilename, message: 'ضبط ایمن MKV آغاز شد.' };
}

async function stopSafeMkvRecorder() {
  if (!recorderActive) {
    return { ok: false, status: 400, message: 'هیچ ضبط فعالی وجود ندارد.' };
  }

  recorderActive = false;
  recorderFinalizing = true;
  const proc = recorderProc;
  const savedPrefix = recorderPrefix;
  const knownFiles = [...recorderFiles];
  recorderStartTime = null;
  relayHub.removeSubscriber('__recorder__');

  try {
    if (proc) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        proc.once('close', finish);
        try { if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end(); } catch (_) {}
        setTimeout(() => {
          killProcHard(proc);
          finish();
        }, 3500);
      });
    }
    recorderProc = null;

    const toConvert = knownFiles.length > 0 ? knownFiles : collectSplitMkvFiles(savedPrefix);
    const converted = (await finalizeMkvListToMp4(toConvert)).filter(Boolean);
    if (converted.length === 0) {
      return { ok: false, status: 500, message: 'حجم ضبط بسیار کوتاه بود و فایلی ذخیره نشد.' };
    }
    return {
      ok: true,
      filename: converted[0],
      files: converted,
      message: converted.length > 1
        ? `${converted.length} فایل ضبط‌شده نهایی و آماده پخش شد.`
        : 'ضبط ایمن نهایی و به MP4 تبدیل شد.'
    };
  } finally {
    recorderFinalizing = false;
    recorderFiles = [];
    recorderPrefix = '';
  }
}

function buildInputArgs(config, useInputThreadQueue) {
  const sourceType = config.sourceType || 'srt';
  const args = [];
  let inputLabel = '';

  if (sourceType === 'telewebion') {
    const url = (config.resolvedInputUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new Error('آدرس جریان زنده تلوبیون نامعتبر است.');
    }
    inputLabel = `تلوبیون (${config.telewebionChannelName || 'شبکه زنده'}${config.telewebionResolution ? ' • ' + config.telewebionResolution : ''})`;
    args.push(
      '-readrate', '1.0', '-readrate_initial_burst', '0.5', '-readrate_catchup', '1.05',
      '-user_agent', TELEWEBION_USER_AGENT,
      '-headers', TELEWEBION_FFMPEG_HEADERS,
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      '-rw_timeout', '15000000', '-http_persistent', '0',
      '-live_start_index', '-4', '-allowed_extensions', 'ALL',
      '-analyzeduration', '10000000', '-probesize', '10000000',
      '-fflags', '+genpts+discardcorrupt', '-err_detect', 'ignore_err'
    );
    if (useInputThreadQueue) args.push('-thread_queue_size', '8192');
    args.push('-i', url);
    return { args, inputLabel, hasAudio: true, isTelewebion: true };
  }

  if (sourceType === 'local_media') {
    const rawName = path.basename(String(config.localMediaFile || '').trim());
    const fullPath = path.join(UPLOADS_DIR, rawName);
    if (!rawName || !fs.existsSync(fullPath)) {
      throw new Error('فایل ویدیوی محلی انتخاب‌شده روی سرور یافت نشد.');
    }
    const loop = config.localMediaLoop !== false;
    inputLabel = `ویدیوی محلی (${rawName}${loop ? ' • حلقه' : ''})`;
    if (loop) args.push('-stream_loop', '-1');
    args.push('-re', '-fflags', '+genpts', '-i', fullPath);
    return { args, inputLabel, hasAudio: true, isTelewebion: false };
  }

  if (sourceType === 'capture') {
    const capMode = config.captureMode || 'desktop';
    const capVideo = String(config.captureVideoDevice || '').trim();
    const capAudio = String(config.captureAudioDevice || '').trim();
    if (capMode === 'webcam' && capVideo) {
      inputLabel = `وب‌کم (${capVideo}${capAudio ? ' + ' + capAudio : ''})`;
      const inputStr = capAudio ? `video=${capVideo}:audio=${capAudio}` : `video=${capVideo}`;
      args.push('-f', 'dshow', '-rtbufsize', '128M', '-i', inputStr);
      return { args, inputLabel, hasAudio: Boolean(capAudio), isTelewebion: false };
    }
    inputLabel = `کپچر صفحه‌نمایش${capAudio ? ' + میکروفون' : ''}`;
    args.push('-f', 'gdigrab', '-framerate', String(Math.max(15, Math.min(60, parseInt(config.fps, 10) || 25))), '-i', 'desktop');
    if (capAudio) {
      args.push('-f', 'dshow', '-i', `audio=${capAudio}`);
    }
    return { args, inputLabel, hasAudio: Boolean(capAudio), isTelewebion: false, extraAudioInputIdx: capAudio ? 1 : -1 };
  }

  // Default: SRT Caller
  let cleanSrtUrl = (config.srtUrl || '').trim();
  const sep = cleanSrtUrl.includes('?') ? '&' : '?';
  const queryParams = [];
  if (!cleanSrtUrl.includes('rcvbuf=')) queryParams.push('rcvbuf=67108864');
  if (!cleanSrtUrl.includes('latency=')) queryParams.push('latency=2000000');
  if (!cleanSrtUrl.includes('lossmaxttl=')) queryParams.push('lossmaxttl=100');
  if (!cleanSrtUrl.includes('mode=')) queryParams.push('mode=caller');
  if (queryParams.length > 0) cleanSrtUrl += `${sep}${queryParams.join('&')}`;
  inputLabel = `SRT (${cleanSrtUrl})`;

  args.push(
    '-analyzeduration', '10000000', '-probesize', '10000000',
    '-fflags', '+genpts+discardcorrupt', '-err_detect', 'ignore_err'
  );
  if (useInputThreadQueue) args.push('-thread_queue_size', '8192');
  args.push('-i', cleanSrtUrl);
  return { args, inputLabel, hasAudio: true, isTelewebion: false };
}

function spawnStandbySlateProducer(config) {
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) return;

  const { safeWidth, safeHeight, finalFps, finalBitrate, finalAudioBitrate, finalAudioChannels, audioLayout } = getNormalizedDimensions(config);
  const slateColor = /^#[0-9a-fA-F]{6}$/.test(String(config.failoverBgColor || '')) ? config.failoverBgColor : '#15191f';
  const slateImgName = config.failoverImage ? path.basename(String(config.failoverImage)) : '';
  const slateImgPath = slateImgName ? path.join(UPLOADS_DIR, slateImgName) : '';
  const hasSlateImg = slateImgName && fs.existsSync(slateImgPath);

  const slimArgs = [
    '-hide_banner', '-y', '-loglevel', 'warning',
    ...(hasSlateImg
      ? ['-re', '-loop', '1', '-framerate', String(finalFps), '-i', slateImgPath]
      : ['-re', '-f', 'lavfi', '-i', `color=c=${slateColor}:s=${safeWidth}x${safeHeight}:r=${finalFps}`]),
    '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=${audioLayout}`,
    '-vf', `scale=${safeWidth}:${safeHeight}:force_original_aspect_ratio=decrease,pad=${safeWidth}:${safeHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
    '-map', '0:v', '-map', '1:a',
    ...buildVideoCodecArgs({
      encoder: activeEncoderId,
      bitrate: Math.min(800, finalBitrate),
      fps: finalFps,
      lowBandwidthMode: false,
      preset: 'veryfast',
      width: safeWidth,
      height: safeHeight
    }),
    '-c:a', 'aac', '-b:a', `${finalAudioBitrate}k`, '-ar', '44100', '-ac', String(finalAudioChannels),
    '-f', 'mpegts', 'pipe:1'
  ];

  relayHub.beginNewProducer();
  const proc = spawn(ffmpegBin, slimArgs, { cwd: DATA_DIR, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  encoderProcess = proc;
  isFailoverActive = true;
  streamState = 'failover';
  statusText = 'ورودی قطع شد — پرده پشتیبان فعال است تا اتصال RTMP قطع نشود (در حال تلاش مجدد)...';
  audioMeter.levelPct = 0;
  audioMeter.peakPct = 0;
  audioMeter.rmsDb = -60;
  audioMeter.peakDb = -60;

  appendLog('[پشتیبان خودکار] فید اصلی قطع شد؛ پرده استندبای فعال شد و اتصال مقصدها باز ماند.');

  proc.stdout.on('data', (chunk) => {
    if (encoderProcess !== proc) return;
    relayHub.pushData(chunk);
  });
  proc.stderr.on('data', (d) => {
    const txt = d.toString('utf8').trim();
    if (txt) appendLog(`[استندبای] ${txt}`);
  });
  proc.on('close', () => {
    if (encoderProcess === proc) encoderProcess = null;
  });

  scheduleFailoverProbe();
}

function scheduleFailoverProbe() {
  if (failoverRetryTimer) clearTimeout(failoverRetryTimer);
  failoverRetryTimer = setTimeout(async () => {
    failoverRetryTimer = null;
    if (!isSessionActive || isStoppingManually || !isFailoverActive || !activeConfig) return;

    try {
      let nextCfg = { ...activeConfig };
      if (nextCfg.sourceType === 'telewebion' && nextCfg.telewebionInput) {
        const resolved = await resolveTelewebionStream(nextCfg.telewebionInput, nextCfg.telewebionQuality || '720p');
        if (!resolved.ok) throw new Error(resolved.message);
        nextCfg = {
          ...nextCfg,
          resolvedInputUrl: resolved.selectedVariant.url,
          telewebionChannelName: resolved.channelName,
          telewebionResolution: resolved.selectedVariant.resolution || resolved.selectedVariant.key,
          telewebionSourceWidth: resolved.selectedVariant.width || 0,
          telewebionSourceHeight: resolved.selectedVariant.height || 0
        };
      }
      if (!isSessionActive || isStoppingManually) return;
      activeConfig = nextCfg;
      appendLog('[پشتیبان خودکار] تلاش برای بازگشت به فید اصلی...');
      await spawnLiveEncoderProducer(activeConfig, { fadeIn: true });
    } catch (_) {
      if (isSessionActive && !isStoppingManually && isFailoverActive) {
        scheduleFailoverProbe();
      }
    }
  }, 4000);
}

async function spawnLiveEncoderProducer(config, { fadeIn = false } = {}) {
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) {
    throw new Error('نرم‌افزار FFmpeg در سیستم یافت نشد.');
  }

  const useInputThreadQueue = supportsInputThreadQueueSize(ffmpegBin);
  const { safeWidth, safeHeight, finalFps, finalBitrate, finalAudioBitrate, finalAudioChannels, audioLayout, finalPreset, finalCrf } = getNormalizedDimensions(config);

  const encChoice = resolveBestEncoder(ffmpegBin, config.encoder || 'auto');
  activeEncoderId = encChoice.id;
  activeEncoderLabel = encChoice.label;
  if (encChoice.fallbackFrom) {
    appendLog(`[هشدار انکودر] انکودر ${encChoice.fallbackFrom} در دسترس نبود؛ خودکار به ${encChoice.label} منتقل شد.`);
  }

  const inputInfo = buildInputArgs(config, useInputThreadQueue);
  const ffmpegArgs = ['-hide_banner', '-y', '-threads', '0', ...inputInfo.args];

  // Add silent fallback audio stream when capture source has no mic (e.g. desktop only)
  let silentAudioIdx = -1;
  let nextInputIdx = inputInfo.extraAudioInputIdx !== undefined && inputInfo.extraAudioInputIdx >= 0 ? 2 : 1;
  if (!inputInfo.hasAudio) {
    ffmpegArgs.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=${audioLayout}`);
    silentAudioIdx = nextInputIdx++;
  }

  // Overlays (static PNG/JPG/WEBP or animated GIF/WebM/MP4!)
  const validOverlays = [];
  if (Array.isArray(config.overlays)) {
    for (const ov of config.overlays) {
      if (ov && ov.enabled && ov.path) {
        const filename = path.basename(ov.path);
        const fullPath = path.join(UPLOADS_DIR, filename);
        if (fs.existsSync(fullPath)) {
          const ext = path.extname(filename).toLowerCase();
          validOverlays.push({ ...ov, fullPath, filename, isAnimated: ANIMATED_EXTS.has(ext) });
        }
      }
    }
  }

  validOverlays.forEach((ov) => {
    if (useInputThreadQueue) ffmpegArgs.push('-thread_queue_size', '1024');
    if (ov.isAnimated) {
      ffmpegArgs.push('-stream_loop', '-1', '-i', ov.fullPath);
    } else {
      ffmpegArgs.push('-loop', '1', '-i', ov.fullPath);
    }
  });

  // Video Filter Graph
  const filterParts = [];
  let currentV = '[0:v]';

  let srcW = parseInt(config.telewebionSourceWidth, 10) || 0;
  let srcH = parseInt(config.telewebionSourceHeight, 10) || 0;
  if ((!srcW || !srcH) && config.telewebionResolution) {
    const resM = String(config.telewebionResolution).match(/(\d+)\s*x\s*(\d+)/i);
    if (resM) {
      srcW = parseInt(resM[1], 10);
      srcH = parseInt(resM[2], 10);
    }
  }

  const { stages: logoStages, outputLabel: logoOut } = buildLogoRemovalStages({
    isTelewebion: inputInfo.isTelewebion,
    telewebionRemoveLogo: config.telewebionRemoveLogo !== false,
    telewebionLogoRect: config.telewebionLogoRect || null,
    delogoZones: config.delogoZones || [],
    srcW,
    srcH,
    inputLabel: currentV,
    tagPrefix: 'lr'
  });
  if (logoStages.length > 0) {
    filterParts.push(...logoStages);
    currentV = logoOut;
  }

  const rotation = String(config.rotation || '0');
  if (rotation === '90' || rotation === '90_cw') {
    filterParts.push(`${currentV}transpose=1[v_rot]`);
    currentV = '[v_rot]';
  } else if (rotation === '270' || rotation === '90_ccw') {
    filterParts.push(`${currentV}transpose=2[v_rot]`);
    currentV = '[v_rot]';
  } else if (rotation === '180') {
    filterParts.push(`${currentV}transpose=2,transpose=2[v_rot]`);
    currentV = '[v_rot]';
  }

  const scalingMode = config.scalingMode || 'crop';
  if (scalingMode === 'crop') {
    filterParts.push(`${currentV}scale=${safeWidth}:${safeHeight}:force_original_aspect_ratio=increase,crop=${safeWidth}:${safeHeight},setsar=1[v_base]`);
  } else if (scalingMode === 'fit') {
    filterParts.push(`${currentV}scale=${safeWidth}:${safeHeight}:force_original_aspect_ratio=decrease,pad=${safeWidth}:${safeHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1[v_base]`);
  } else {
    filterParts.push(`${currentV}scale=${safeWidth}:${safeHeight},setsar=1[v_base]`);
  }

  if (validOverlays.length === 0) {
    filterParts.push(`[v_base]null[v_comp_end]`);
  } else {
    let currentBase = '[v_base]';
    validOverlays.forEach((ov, idx) => {
      const inputIdx = nextInputIdx + idx;
      let curOv = `[${inputIdx}:v]`;

      if (ov.rotation === '90' || ov.rotation === '90_cw') {
        filterParts.push(`${curOv}transpose=1[ov_rot_${idx}]`);
        curOv = `[ov_rot_${idx}]`;
      } else if (ov.rotation === '270' || ov.rotation === '90_ccw') {
        filterParts.push(`${curOv}transpose=2[ov_rot_${idx}]`);
        curOv = `[ov_rot_${idx}]`;
      } else if (ov.rotation === '180') {
        filterParts.push(`${curOv}transpose=2,transpose=2[ov_rot_${idx}]`);
        curOv = `[ov_rot_${idx}]`;
      }

      const alphaVal = Math.max(0.1, Math.min(1.0, (parseInt(ov.opacity, 10) || 100) / 100)).toFixed(2);
      const mX = Math.max(0, Math.min(safeWidth, parseInt(ov.marginX, 10) || 25));
      const mY = Math.max(0, Math.min(safeHeight, parseInt(ov.marginY, 10) || 25));
      let posExpr = `W-w-${mX}:${mY}`;
      if (ov.position === 'top_left') posExpr = `${mX}:${mY}`;
      else if (ov.position === 'bottom_right') posExpr = `W-w-${mX}:H-h-${mY}`;
      else if (ov.position === 'bottom_left') posExpr = `${mX}:H-h-${mY}`;
      else if (ov.position === 'center') posExpr = `(W-w)/2:(H-h)/2`;
      else if (ov.position === 'full_frame') posExpr = `0:0`;
      else if (ov.position === 'custom') {
        const xRatio = (Math.max(0, Math.min(100, parseFloat(ov.xPct ?? 50))) / 100).toFixed(4);
        const yRatio = (Math.max(0, Math.min(100, parseFloat(ov.yPct ?? 50))) / 100).toFixed(4);
        posExpr = `W*${xRatio}-w/2:H*${yRatio}-h/2`;
      }

      const scalePct = Math.max(5, Math.min(100, parseInt(ov.scale, 10) || 20));
      let targetW = Math.round(safeWidth * (scalePct / 100));
      if (targetW % 2 !== 0) targetW += 1;

      if (ov.position === 'full_frame') {
        filterParts.push(`${curOv}scale=${safeWidth}:${safeHeight},format=rgba,colorchannelmixer=aa=${alphaVal}[ov_f_${idx}]`);
        posExpr = '0:0';
      } else {
        filterParts.push(`${curOv}scale=${targetW}:-2,format=rgba,colorchannelmixer=aa=${alphaVal}[ov_f_${idx}]`);
      }

      const nextBase = idx === validOverlays.length - 1 ? '[v_comp_end]' : `[v_comp_${idx}]`;
      filterParts.push(`${currentBase}[ov_f_${idx}]overlay=${posExpr}:shortest=1${nextBase}`);
      currentBase = nextBase;
    });
  }

  // Smooth Fade-In transition on scene switch / failover recovery
  if (fadeIn) {
    filterParts.push(`[v_comp_end]fade=t=in:st=0:d=0.45[v_master]`);
  } else {
    filterParts.push(`[v_comp_end]null[v_master]`);
  }

  const audioMapSpec = silentAudioIdx >= 0
    ? `${silentAudioIdx}:a`
    : (inputInfo.extraAudioInputIdx !== undefined && inputInfo.extraAudioInputIdx >= 0 ? `${inputInfo.extraAudioInputIdx}:a?` : '0:a?');

  let audioFilterStr = buildAudioFilterChain(audioLayout);
  if (fadeIn) {
    audioFilterStr = `afade=t=in:st=0:d=0.35,${audioFilterStr}`;
  }

  const videoCodecArgs = buildVideoCodecArgs({
    encoder: activeEncoderId,
    bitrate: finalBitrate,
    fps: finalFps,
    lowBandwidthMode: Boolean(config.lowBandwidthMode),
    crf: finalCrf,
    preset: finalPreset,
    width: safeWidth,
    height: safeHeight,
    strictInstagram: false
  });

  // Output ONCE via tee: (1) local HLS low-latency preview, (2) MPEG-TS pipe:1 -> RelayHub!
  const teeOut = `[f=hls:onfail=ignore:hls_time=2:hls_list_size=10:hls_flags=delete_segments+temp_file:hls_segment_filename=${PREVIEW_REL_PREFIX}/stream%03d.ts]${PREVIEW_REL_PREFIX}/stream.m3u8|[f=mpegts]pipe:1`;

  ffmpegArgs.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[v_master]', '-map', audioMapSpec,
    ...videoCodecArgs,
    '-af', audioFilterStr,
    '-c:a', 'aac', '-b:a', `${finalAudioBitrate}k`, '-ar', '44100', '-ac', String(finalAudioChannels),
    '-f', 'tee',
    '-flags', '+global_header',
    teeOut
  );

  // Stop previous producer cleanly before attaching new one (RelayHub keeps RTMP destinations alive!)
  const oldProc = encoderProcess;
  if (oldProc) {
    isSwappingProducer = true;
    encoderProcess = null;
    killProcHard(oldProc);
    await new Promise((r) => setTimeout(r, 220));
    isSwappingProducer = false;
  }

  relayHub.beginNewProducer();
  appendRawDivider();
  appendLog(`[سیستم] آغاز انکودر اصلی: ${inputInfo.inputLabel} | انکودر: ${activeEncoderLabel}`);
  appendLog(`[سیستم] مشخصات ویدیو: ${safeWidth}x${safeHeight} @ ${finalFps}fps • سقف ${finalBitrate}k | صدا: ${finalAudioBitrate}k ${audioLayout}${audioState.muted ? ' (بی‌صدا)' : ''}${audioState.delayMs ? ` • تأخیر ${audioState.delayMs}ms` : ''}${audioState.loudnorm ? ' • Loudnorm' : ''}`);
  if (validOverlays.length > 0) {
    appendLog(`[سیستم] لایه‌های تصویری/متحرک فعال: ${validOverlays.length}`);
  }

  const proc = spawn(ffmpegBin, ffmpegArgs, { cwd: DATA_DIR, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  encoderProcess = proc;
  isFailoverActive = false;

  proc.stdout.on('data', (chunk) => {
    if (encoderProcess !== proc) return;
    relayHub.pushData(chunk);
  });

  proc.stderr.on('data', (data) => {
    if (encoderProcess !== proc) return;
    parseMeterAndStats(data.toString('utf8'));
  });

  proc.on('error', (err) => {
    if (encoderProcess !== proc) return;
    appendLog(`[خطای انکودر]: ${err.message}`);
    encoderProcess = null;
  });

  proc.on('close', (code) => {
    if (encoderProcess !== proc) return;
    encoderProcess = null;
    appendLog(`[سیستم] انکودر متوقف شد (کد: ${code})`);

    if (isSwappingProducer || isStoppingManually || !isSessionActive) {
      return;
    }

    // Failover: if input drops unexpectedly, keep RTMP destinations & MKV recording alive via Standby Slate!
    const failoverAllowed = activeConfig && activeConfig.failoverEnabled !== false;
    if (failoverAllowed && code !== 0 && !isFailoverActive) {
      spawnStandbySlateProducer(activeConfig);
      return;
    }

    // Otherwise gracefully end session if normal EOF on non-looping local media
    if (code === 0 && activeConfig && activeConfig.sourceType === 'local_media' && activeConfig.localMediaLoop === false) {
      stopStream();
    } else if (failoverAllowed && !isFailoverActive) {
      spawnStandbySlateProducer(activeConfig);
    }
  });
}

async function prepareInputConfig(config) {
  const sourceType = ['telewebion', 'local_media', 'capture', 'srt'].includes(config.sourceType)
    ? config.sourceType
    : 'srt';

  if (sourceType === 'telewebion') {
    const rawInput = config.telewebionInput || config.telewebionUrl || '';
    const quality = config.telewebionQuality || '720p';
    const resolved = await resolveTelewebionStream(rawInput, quality);
    if (!resolved.ok) {
      return { ok: false, status: resolved.status || 400, message: resolved.message };
    }
    return {
      ok: true,
      config: {
        ...config,
        sourceType: 'telewebion',
        telewebionInput: rawInput,
        telewebionQuality: quality,
        resolvedInputUrl: resolved.selectedVariant.url,
        telewebionChannelName: resolved.channelName,
        telewebionResolution: resolved.selectedVariant.resolution || resolved.selectedVariant.label || resolved.selectedVariant.key,
        telewebionSourceWidth: resolved.selectedVariant.width || 0,
        telewebionSourceHeight: resolved.selectedVariant.height || 0,
        telewebionRemoveLogo: config.telewebionRemoveLogo !== false,
        telewebionLogoRect: config.telewebionLogoRect || null
      }
    };
  }

  if (sourceType === 'local_media') {
    const file = path.basename(String(config.localMediaFile || '').trim());
    if (!file || !fs.existsSync(path.join(UPLOADS_DIR, file))) {
      return { ok: false, status: 400, message: 'فایل ویدیوی محلی معتبر انتخاب نشده است.' };
    }
    return { ok: true, config: { ...config, sourceType: 'local_media', localMediaFile: file } };
  }

  if (sourceType === 'capture') {
    return { ok: true, config: { ...config, sourceType: 'capture' } };
  }

  const { srtUrl } = config;
  if (!srtUrl || typeof srtUrl !== 'string' || !srtUrl.trim().toLowerCase().startsWith('srt://')) {
    return { ok: false, status: 400, message: 'آدرس ورودی SRT معتبر الزامی است (srt://).' };
  }
  return { ok: true, config: { ...config, sourceType: 'srt' } };
}

function hydrateAudioStateFromConfig(config) {
  if (!config) return;
  if (config.audioMuted !== undefined) audioState.muted = Boolean(config.audioMuted);
  if (config.audioGain !== undefined) audioState.gain = String(config.audioGain);
  if (config.audioDelayMs !== undefined) audioState.delayMs = Math.max(0, Math.min(5000, parseInt(config.audioDelayMs, 10) || 0));
  if (config.audioLoudnorm !== undefined) audioState.loudnorm = Boolean(config.audioLoudnorm);
  if (config.audioLimiter !== undefined) audioState.limiter = Boolean(config.audioLimiter);
}

async function startStream(config) {
  if (isSessionActive || isStarting) {
    return { ok: false, status: 400, message: 'یک استریم در حال حاضر فعال یا در حال اتصال است. ابتدا آن را متوقف کنید.' };
  }

  if (previewProcess) {
    stopTelewebionPreview();
    await new Promise((r) => setTimeout(r, 250));
  }

  if (autoReconnectTimer) { clearTimeout(autoReconnectTimer); autoReconnectTimer = null; }
  if (failoverRetryTimer) { clearTimeout(failoverRetryTimer); failoverRetryTimer = null; }

  const enabledDests = Array.isArray(config.destinations)
    ? config.destinations.filter((d) => d && d.enabled && d.streamUrl && d.streamKey)
    : [];
  if (enabledDests.length === 0) {
    return { ok: false, status: 400, message: 'حداقل یک مقصد فعال دارای آدرس و کلید پخش الزامی است.' };
  }

  isStoppingManually = false;
  isStarting = true;

  try {
    streamState = 'connecting';
    statusText = 'در حال آماده‌سازی منبع ورودی و موتور پخش...';

    const prepared = await prepareInputConfig(config);
    if (!prepared.ok) {
      streamState = 'idle';
      statusText = prepared.message;
      return prepared;
    }

    if (isStoppingManually) {
      streamState = 'idle';
      statusText = 'استریم توسط کاربر متوقف شد.';
      return { ok: false, status: 409, message: 'شروع استریم لغو شد.' };
    }

    cleanPreviewFiles();
    relayHub.reset();
    activeConfig = prepared.config;
    hydrateAudioStateFromConfig(activeConfig);

    currentStats = {
      frame: 0,
      fps: 0,
      q: 0,
      size: '0kB',
      time: '00:00:00',
      bitrate: `${activeConfig.bitrate || 950}kbits/s`,
      speed: '0x',
      drop: 0
    };

    isSessionActive = true;
    startTime = Date.now();
    await spawnLiveEncoderProducer(activeConfig, { fadeIn: false });

    // Start independent per-destination relay workers
    for (const dest of enabledDests) {
      await startRelayWorker(dest, activeConfig);
    }

    // Start crash-safe MKV auto-recording if requested
    if (activeConfig.autoRecordOnStart) {
      startSafeMkvRecorder({
        autoSplitMinutes: activeConfig.autoSplitMinutes || 0,
        label: 'live'
      });
    }

    return {
      ok: true,
      encoder: activeEncoderId,
      encoderLabel: activeEncoderLabel,
      message: `پخش زنده با «${activeEncoderLabel}» روی ${enabledDests.length} مقصد مستقل آغاز شد.`
    };
  } catch (err) {
    stopStream();
    streamState = 'error';
    statusText = `خطا: ${err.message}`;
    return { ok: false, status: 500, message: err.message };
  } finally {
    isStarting = false;
  }
}

async function restartStreamDeliberately(partialConfig = {}) {
  if (!isSessionActive && !activeConfig) {
    return { ok: false, status: 400, message: 'استریم فعالی وجود ندارد.' };
  }

  const mergedConfig = { ...(activeConfig || {}), ...partialConfig };
  const prepared = await prepareInputConfig(mergedConfig);
  if (!prepared.ok) return prepared;

  activeConfig = prepared.config;
  hydrateAudioStateFromConfig(activeConfig);

  // Hot-swap ONLY the encoder on RelayHub (destinations stay connected!)
  await spawnLiveEncoderProducer(activeConfig, { fadeIn: partialConfig.transition === 'fade' });

  // Sync enabled destinations cleanly
  if (Array.isArray(partialConfig.destinations)) {
    const desiredKeys = new Set();
    for (const dest of partialConfig.destinations) {
      if (dest && dest.enabled && dest.streamUrl && dest.streamKey) {
        const key = classifyDestinationKey(dest);
        desiredKeys.add(key);
        const existing = relayWorkers.get(key);
        const urlChanged = existing && existing.originalUrl !== `${dest.streamUrl.trim().replace(/\/+$/, '')}/${dest.streamKey.trim().replace(/^\/+/, '')}`;
        if (!existing || urlChanged) {
          await startRelayWorker(dest, activeConfig);
        }
      }
    }
    for (const key of Array.from(relayWorkers.keys())) {
      if (!desiredKeys.has(key)) stopRelayWorker(key);
    }
  }

  return { ok: true, message: 'انکودر با تنظیمات جدید بدون قطع مقصدها بازنشانی شد.' };
}

function stopStream() {
  isStoppingManually = true;
  isStarting = false;
  isSessionActive = false;
  isFailoverActive = false;

  if (autoReconnectTimer) { clearTimeout(autoReconnectTimer); autoReconnectTimer = null; }
  if (failoverRetryTimer) { clearTimeout(failoverRetryTimer); failoverRetryTimer = null; }

  if (recorderActive) {
    stopSafeMkvRecorder().catch(() => {});
  }

  stopAllRelayWorkers();

  if (encoderProcess) {
    const p = encoderProcess;
    encoderProcess = null;
    killProcHard(p);
  }

  streamState = 'idle';
  statusText = 'استریم متوقف شد.';
  startTime = null;
  audioMeter.levelPct = 0;
  audioMeter.peakPct = 0;
  audioMeter.rmsDb = -60;
  audioMeter.peakDb = -60;
  relayHub.reset();
  cleanPreviewFiles();
  appendLog('[سیستم] استریم و تمام مقصدهای مستقل متوقف شدند.');
  return { ok: true, message: 'دستور توقف ارسال شد.' };
}

/**
 * Dynamically enables/disables or updates ONE RTMP destination mid-stream without interrupting other platforms!
 */
async function toggleDestinationLive(dest) {
  if (!dest || typeof dest !== 'object') {
    return { ok: false, status: 400, message: 'مشخصات مقصد نامعتبر است.' };
  }
  const key = classifyDestinationKey(dest);
  if (!isSessionActive || !activeConfig) {
    return { ok: true, appliedLive: false, key, message: 'تنظیمات مقصد ذخیره شد (در شروع بعدی لایو اعمال می‌شود).' };
  }

  if (dest.enabled && dest.streamUrl && dest.streamKey) {
    const res = await startRelayWorker(dest, activeConfig);
    if (!res.ok) return { ok: false, status: 400, message: res.message };
    return { ok: true, appliedLive: true, key, message: `مقصد «${dest.name || key}» بدون وقفه به پخش زنده اضافه شد.` };
  } else {
    stopRelayWorker(key);
    appendLog(`[سیستم] مقصد «${dest.name || key}» از پخش زنده جدا شد (بقیه شبکه‌ها بدون وقفه ادامه دارند).`);
    return { ok: true, appliedLive: true, key, message: `مقصد «${dest.name || key}» بدون قطع بقیه شبکه‌ها متوقف شد.` };
  }
}

/**
 * Live audio controls (instant Mute, Gain, Delay ms, Loudnorm, Limiter).
 */
async function setLiveAudioState(patch = {}) {
  if (patch.muted !== undefined) audioState.muted = Boolean(patch.muted);
  if (patch.gain !== undefined) audioState.gain = String(patch.gain);
  if (patch.delayMs !== undefined) audioState.delayMs = Math.max(0, Math.min(5000, parseInt(patch.delayMs, 10) || 0));
  if (patch.loudnorm !== undefined) audioState.loudnorm = Boolean(patch.loudnorm);
  if (patch.limiter !== undefined) audioState.limiter = Boolean(patch.limiter);

  if (audioState.muted) {
    audioMeter.levelPct = 0;
    audioMeter.peakPct = 0;
    audioMeter.rmsDb = -60;
    audioMeter.peakDb = -60;
    audioMeter.clipping = false;
  }

  if (isSessionActive && activeConfig) {
    activeConfig = {
      ...activeConfig,
      audioMuted: audioState.muted,
      audioGain: audioState.gain,
      audioDelayMs: audioState.delayMs,
      audioLoudnorm: audioState.loudnorm,
      audioLimiter: audioState.limiter
    };
    await spawnLiveEncoderProducer(activeConfig, { fadeIn: false });
    return { ok: true, appliedLive: true, audioState: { ...audioState }, message: 'تنظیمات صدا بدون قطع RTMP اعمال شد.' };
  }
  return { ok: true, appliedLive: false, audioState: { ...audioState }, message: 'تنظیمات صدا ثبت شد.' };
}

function startManualRecording(options = {}) {
  return startSafeMkvRecorder({
    autoSplitMinutes: options.autoSplitMinutes !== undefined ? options.autoSplitMinutes : (activeConfig?.autoSplitMinutes || 0),
    label: 'record'
  });
}

async function stopManualRecording() {
  return stopSafeMkvRecorder();
}

async function saveReplayBuffer(seconds = 30) {
  const ffmpegBin = findFFmpegPath();
  const res = await relayHub.saveReplayToMp4(seconds, RECORDINGS_DIR, ffmpegBin);
  if (res.ok) {
    appendLog(`[Replay] کلیپ ${seconds} ثانیه اخیر ذخیره شد: ${res.filename} (${res.sizeMb} MB)`);
  }
  return res;
}

async function switchScene(sceneName, config = null, options = {}) {
  currentSceneName = sceneName;
  appendLog(`[سیستم] سوییچ به سکانس: ${sceneName}${options.transition === 'fade' ? ' (ترنزیشن نرم Fade)' : ''}`);

  if (isSessionActive && config && typeof config === 'object') {
    const merged = { ...(activeConfig || {}), ...config, transition: options.transition || 'cut' };
    const prepared = await prepareInputConfig(merged);
    if (!prepared.ok) {
      return { currentScene: currentSceneName, appliedLive: false, message: prepared.message };
    }
    activeConfig = prepared.config;
    hydrateAudioStateFromConfig(activeConfig);
    await spawnLiveEncoderProducer(activeConfig, { fadeIn: options.transition === 'fade' });
    return {
      currentScene: currentSceneName,
      appliedLive: true,
      message: options.transition === 'fade'
        ? `سکانس «${sceneName}» با ترنزیشن نرم Fade روی آنتن رفت (بدون قطع شبکه‌ها).`
        : `سکانس «${sceneName}» روی پخش زنده اعمال شد (بدون قطع شبکه‌ها).`
    };
  }

  return {
    currentScene: currentSceneName,
    appliedLive: false,
    message: `سکانس فعال به «${sceneName}» تغییر یافت.`
  };
}

function updateActiveOverlays(overlays) {
  if (activeConfig && overlays) activeConfig.overlays = overlays;
  appendLog(`[سیستم] تنظیمات لایه‌های گرافیکی به‌روزرسانی شد.`);
}

function getEncodersInfo() {
  const ffmpegBin = findFFmpegPath();
  const encoders = detectHardwareEncoders(ffmpegBin);
  return {
    encoders,
    recommended: resolveBestEncoder(ffmpegBin, 'auto').id,
    active: activeEncoderId,
    activeLabel: activeEncoderLabel
  };
}

function getCaptureDevicesInfo() {
  const ffmpegBin = findFFmpegPath();
  return listCaptureDevices(ffmpegBin);
}

function getStatusSnapshot() {
  const detectedFFmpeg = findFFmpegPath();
  const uptime = isSessionActive && startTime ? Math.floor((Date.now() - startTime) / 1000) : 0;
  const previewActive = fs.existsSync(path.join(PREVIEW_DIR, 'stream.m3u8'));
  const manualRecordUptime = recorderActive && recorderStartTime ? Math.floor((Date.now() - recorderStartTime) / 1000) : 0;

  const customDestinationsStatus = {};
  for (const [k, w] of relayWorkers.entries()) {
    if (w.isCustom) customDestinationsStatus[k] = w.status;
  }

  return {
    running: isSessionActive,
    state: streamState,
    statusText,
    uptime,
    stats: currentStats,
    encoder: activeEncoderId,
    encoderLabel: activeEncoderLabel,
    isFailoverActive,
    audioState: { ...audioState },
    audioMeter: { ...audioMeter },
    replayBuffer: relayHub.getReplayStatus(),
    logs: getRecentLogs(60),
    ffmpegInstalled: Boolean(detectedFFmpeg),
    ffmpegPath: detectedFFmpeg || null,
    previewActive,
    destinationsStatus: destinationsLiveStatus,
    customDestinationsStatus,
    currentScene: currentSceneName,
    isManualRecording: recorderActive,
    manualRecordUptime,
    manualRecordFile: recorderFiles[0]?.mp4Name || null,
    autoSplitMinutes: recorderSplitMinutes,
    activeConfig: activeConfig
      ? {
          sourceType: activeConfig.sourceType || 'srt',
          srtUrl: activeConfig.srtUrl,
          telewebionInput: activeConfig.telewebionInput || '',
          telewebionQuality: activeConfig.telewebionQuality || '720p',
          telewebionChannelName: activeConfig.telewebionChannelName || '',
          telewebionResolution: activeConfig.telewebionResolution || '',
          telewebionRemoveLogo: activeConfig.telewebionRemoveLogo !== false,
          width: activeConfig.width,
          height: activeConfig.height,
          bitrate: activeConfig.bitrate,
          fps: activeConfig.fps,
          encoder: activeEncoderId,
          rotation: activeConfig.rotation,
          scalingMode: activeConfig.scalingMode,
          autoRecordOnStart: activeConfig.autoRecordOnStart,
          autoSplitMinutes: activeConfig.autoSplitMinutes || 0,
          failoverEnabled: activeConfig.failoverEnabled !== false
        }
      : null
  };
}

function stopTelewebionPreview() {
  isStartingPreview = false;
  if (!previewProcess) return { ok: true, message: 'پیش‌نمایش فعالی وجود نداشت.' };
  const proc = previewProcess;
  previewProcess = null;
  killProcSync(proc);
  if (!isSessionActive) cleanPreviewFiles();
  appendLog('[سیستم] پیش‌نمایش نهایی تلوبیون متوقف شد.');
  return { ok: true, message: 'پیش‌نمایش متوقف شد.' };
}

async function startTelewebionPreview(config = {}) {
  if (isSessionActive) {
    return { ok: false, status: 400, message: 'استریم لایو در حال پخش است؛ خروجی نهایی هم‌اکنون در مانیتور نمایش داده می‌شود.' };
  }
  if (isStartingPreview) {
    return { ok: false, status: 409, message: 'پیش‌نمایش در حال راه‌اندازی است.' };
  }
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) {
    return { ok: false, status: 500, message: 'نرم‌افزار FFmpeg در سیستم یافت نشد.' };
  }

  stopTelewebionPreview();
  isStartingPreview = true;
  try {
    const rawInput = config.input || config.telewebionInput || '';
    const quality = config.quality || config.telewebionQuality || '720p';
    const removeLogo = config.removeLogo !== false && config.telewebionRemoveLogo !== false;

    const resolved = await resolveTelewebionStream(rawInput, quality);
    if (!resolved.ok) return { ok: false, status: resolved.status || 400, message: resolved.message };
    if (!isStartingPreview || isSessionActive) return { ok: false, status: 409, message: 'پیش‌نمایش لغو شد.' };

    cleanPreviewFiles();
    const srcW = resolved.selectedVariant.width || 0;
    const srcH = resolved.selectedVariant.height || 0;
    const { stages, outputLabel } = buildLogoRemovalStages({
      isTelewebion: true,
      telewebionRemoveLogo: removeLogo,
      telewebionLogoRect: config.logoRect || null,
      delogoZones: Array.isArray(config.delogoZones) ? config.delogoZones : [],
      srcW, srcH, inputLabel: '[0:v]', tagPrefix: 'pv'
    });

    const args = [
      '-hide_banner', '-y', '-loglevel', 'error',
      '-readrate', '1.0', '-readrate_initial_burst', '1.0', '-readrate_catchup', '1.05',
      '-user_agent', TELEWEBION_USER_AGENT,
      '-headers', TELEWEBION_FFMPEG_HEADERS,
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      '-rw_timeout', '15000000', '-http_persistent', '0',
      '-live_start_index', '-3', '-allowed_extensions', 'ALL',
      '-fflags', '+genpts+discardcorrupt', '-err_detect', 'ignore_err',
      '-i', resolved.selectedVariant.url,
      '-filter_complex', [...stages, `${outputLabel}setsar=1[pv_out]`].join(';'),
      '-map', '[pv_out]', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
      '-r', '25', '-crf', '24', '-maxrate', '2000k', '-bufsize', '4000k', '-g', '25',
      '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '2',
      '-f', 'hls', '-hls_time', '1', '-hls_list_size', '6',
      '-hls_flags', 'delete_segments+temp_file',
      '-hls_segment_filename', `${PREVIEW_REL_PREFIX}/stream%03d.ts`,
      `${PREVIEW_REL_PREFIX}/stream.m3u8`
    ];

    const proc = spawn(ffmpegBin, args, { cwd: DATA_DIR, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    previewProcess = proc;
    proc.stderr.on('data', (d) => {
      if (previewProcess !== proc) return;
      const txt = d.toString('utf8').trim();
      if (txt) appendLog(`[پیش‌نمایش تلوبیون] ${txt}`);
    });
    proc.on('close', () => {
      if (previewProcess === proc) previewProcess = null;
    });

    const manifestPath = path.join(PREVIEW_DIR, 'stream.m3u8');
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline && previewProcess === proc) {
      if (fs.existsSync(manifestPath)) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    if (previewProcess !== proc) {
      return { ok: false, status: 500, message: 'پیش‌نمایش تلوبیون متوقف شد.' };
    }

    return {
      ok: true,
      previewUrl: '/preview/stream.m3u8',
      channelName: resolved.channelName,
      quality: resolved.selectedVariant.key,
      resolution: resolved.selectedVariant.resolution || resolved.selectedVariant.key,
      removeLogo
    };
  } catch (err) {
    return { ok: false, status: 500, message: `خطا در شروع پیش‌نمایش: ${err.message}` };
  } finally {
    isStartingPreview = false;
  }
}

async function buildCustomZoneMask({ zoneId, input, quality = '720p', xPct = 2, yPct = 3, wPct = 12, hPct = 12, threshold = 185 } = {}) {
  const safeId = String(zoneId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return { ok: false, status: 400, message: 'شناسه ناحیه نامعتبر است.' };
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) return { ok: false, status: 500, message: 'نرم‌افزار FFmpeg در سیستم یافت نشد.' };

  const resolved = await resolveTelewebionStream(input, quality);
  if (!resolved.ok) return { ok: false, status: resolved.status || 400, message: resolved.message };

  const srcW = resolved.selectedVariant.width || 0;
  const srcH = resolved.selectedVariant.height || 0;
  if (srcW < 64 || srcH < 64) return { ok: false, status: 400, message: 'ابعاد ویدیو برای ساخت ماسک نامشخص است.' };

  const customMaskDir = path.join(__dirname, '..', 'assets', 'custom_masks');
  if (!fs.existsSync(customMaskDir)) fs.mkdirSync(customMaskDir, { recursive: true });

  const xp = Math.max(0.002, Math.min(0.95, (parseFloat(xPct) || 0) / 100));
  const yp = Math.max(0.002, Math.min(0.95, (parseFloat(yPct) || 0) / 100));
  const wp = Math.max(0.02, Math.min(0.99, (parseFloat(wPct) || 0) / 100));
  const hp = Math.max(0.02, Math.min(0.6, (parseFloat(hPct) || 0) / 100));
  const thresh = Math.max(60, Math.min(245, parseInt(threshold, 10) || 185));

  const x1 = Math.max(1, Math.round(srcW * xp));
  const y1 = Math.max(1, Math.round(srcH * yp));
  const x2 = Math.min(srcW - 2, Math.round(srcW * (xp + wp)));
  const y2 = Math.min(srcH - 2, Math.round(srcH * (yp + hp)));

  const maskFileName = `zone_${safeId}_${srcW}x${srcH}.png`;
  const maskAbsPath = path.join(customMaskDir, maskFileName);
  const filterExpr = `format=gray,geq=lum='if(between(X,${x1},${x2})*between(Y,${y1},${y2})*gt(lum(X,Y),${thresh}),255,0)',dilation`;

  const res = await new Promise((resolve) => {
    const p = spawn(ffmpegBin, [
      '-hide_banner', '-y', '-loglevel', 'error',
      '-user_agent', TELEWEBION_USER_AGENT,
      '-headers', TELEWEBION_FFMPEG_HEADERS,
      '-live_start_index', '-1',
      '-i', resolved.selectedVariant.url,
      '-vf', filterExpr, '-frames:v', '1',
      maskAbsPath
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let errBuf = '';
    p.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    const timer = setTimeout(() => { killProcHard(p); resolve({ exit: -1, err: 'timeout' }); }, 15000);
    p.on('close', (c) => { clearTimeout(timer); resolve({ exit: c, err: errBuf.trim() }); });
  });

  if (res.exit !== 0 || !fs.existsSync(maskAbsPath)) {
    return { ok: false, status: 500, message: `خطا در اسکن ماسک لوگو${res.err ? ': ' + res.err : '.'}` };
  }
  return { ok: true, zoneId: safeId, maskFile: maskFileName, width: srcW, height: srcH, resolution: `${srcW}x${srcH}`, message: `ماسک دقیق ناحیه با موفقیت ساخته شد (${srcW}x${srcH}).` };
}

function cleanupOnExit() {
  isStoppingManually = true;
  isSessionActive = false;
  if (autoReconnectTimer) clearTimeout(autoReconnectTimer);
  if (failoverRetryTimer) clearTimeout(failoverRetryTimer);
  if (previewProcess) { killProcSync(previewProcess); previewProcess = null; }
  if (recorderProc) { killProcSync(recorderProc); recorderProc = null; }
  for (const [, w] of relayWorkers.entries()) {
    w.stopping = true;
    if (w.retryTimer) clearTimeout(w.retryTimer);
    if (w.proc) killProcSync(w.proc);
    if (w.bridge) { try { w.bridge.close(); } catch (_) {} }
  }
  relayWorkers.clear();
  if (encoderProcess) { killProcSync(encoderProcess); encoderProcess = null; }
  relayHub.reset();
  cleanPreviewFiles();
}

module.exports = {
  startStream,
  stopStream,
  restartStreamDeliberately,
  toggleDestinationLive,
  setLiveAudioState,
  startManualRecording,
  stopManualRecording,
  saveReplayBuffer,
  startTelewebionPreview,
  stopTelewebionPreview,
  buildCustomZoneMask,
  switchScene,
  updateActiveOverlays,
  getEncodersInfo,
  getCaptureDevicesInfo,
  getStatusSnapshot,
  cleanupOnExit,
  VIDEO_EXTS
};
