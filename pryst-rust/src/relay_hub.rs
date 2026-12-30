use chrono::Utc;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::{Duration, Instant};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const TS_PACKET_SIZE: usize = 188;
const TS_SYNC_BYTE: u8 = 0x47;
const PTS_MOD: i64 = 0x2_0000_0000; // 2^33

fn read_ts33(buf: &[u8]) -> i64 {
    (((buf[0] & 0x0e) as i64) << 29)
        | ((buf[1] as i64) << 22)
        | (((buf[2] & 0xfe) as i64) << 14)
        | ((buf[3] as i64) << 7)
        | (((buf[4] & 0xfe) as i64) >> 1)
}

fn write_ts33(buf: &mut [u8], val: i64) {
    let v = val.rem_euclid(PTS_MOD);
    let prefix = buf[0] & 0xf0;
    let hi3 = ((v >> 30) & 0x07) as u8;
    let mid = ((v >> 15) & 0x7fff) as u16;
    let lo = (v & 0x7fff) as u16;

    buf[0] = prefix | (hi3 << 1) | 0x01;
    buf[1] = ((mid >> 7) & 0xff) as u8;
    buf[2] = (((mid & 0x7f) as u8) << 1) | 0x01;
    buf[3] = ((lo >> 7) & 0xff) as u8;
    buf[4] = (((lo & 0x7f) as u8) << 1) | 0x01;
}

fn read_pcr33(buf: &[u8]) -> i64 {
    ((buf[0] as i64) << 25)
        | ((buf[1] as i64) << 17)
        | ((buf[2] as i64) << 9)
        | ((buf[3] as i64) << 1)
        | (((buf[4] & 0x80) as i64) >> 7)
}

fn write_pcr33(buf: &mut [u8], val: i64) {
    let v = val.rem_euclid(PTS_MOD);
    buf[0] = ((v >> 25) & 0xff) as u8;
    buf[1] = ((v >> 17) & 0xff) as u8;
    buf[2] = ((v >> 9) & 0xff) as u8;
    buf[3] = ((v >> 1) & 0xff) as u8;
    buf[4] = (((v & 1) as u8) << 7) | (buf[4] & 0x7f);
}

pub struct RelayHub {
    subscribers: HashMap<String, SyncSender<Arc<Vec<u8>>>>,
    remainder: Vec<u8>,
    producer_base_pts: Option<i64>,
    producer_offset: i64,
    max_output_pts: i64,
    epoch_count: u64,
    pat_packet: Option<[u8; TS_PACKET_SIZE]>,
    pmt_pid: i32,
    pmt_packet: Option<[u8; TS_PACKET_SIZE]>,
    keyframe_header: Option<Arc<Vec<u8>>>,
    max_replay_secs: u64,
    max_replay_bytes: usize,
    replay_chunks: VecDeque<(Instant, Arc<Vec<u8>>)>,
    replay_bytes: usize,
    flush_buf: Vec<u8>,
    flush_time: Instant,
}

impl RelayHub {
    pub fn new(max_replay_secs: u64, max_replay_bytes: usize) -> Self {
        Self {
            subscribers: HashMap::new(),
            remainder: Vec::new(),
            producer_base_pts: None,
            producer_offset: 0,
            max_output_pts: 0,
            epoch_count: 0,
            pat_packet: None,
            pmt_pid: -1,
            pmt_packet: None,
            keyframe_header: None,
            max_replay_secs: max_replay_secs.clamp(15, 300),
            max_replay_bytes,
            replay_chunks: VecDeque::new(),
            replay_bytes: 0,
            flush_buf: Vec::new(),
            flush_time: Instant::now(),
        }
    }

    pub fn reset(&mut self) {
        self.subscribers.clear();
        self.remainder.clear();
        self.producer_base_pts = None;
        self.producer_offset = 0;
        self.max_output_pts = 0;
        self.epoch_count = 0;
        self.pat_packet = None;
        self.pmt_pid = -1;
        self.pmt_packet = None;
        self.keyframe_header = None;
        self.replay_chunks.clear();
        self.replay_bytes = 0;
        self.flush_buf.clear();
        self.flush_time = Instant::now();
    }

    pub fn begin_new_producer(&mut self) {
        self.remainder.clear();
        self.producer_base_pts = None;
        self.epoch_count += 1;
        if self.max_output_pts > 0 {
            self.producer_offset = (self.max_output_pts + 9000).rem_euclid(PTS_MOD);
        } else {
            self.producer_offset = 0;
        }
    }

    pub fn add_subscriber(&mut self, id: String, tx: SyncSender<Arc<Vec<u8>>>) {
        if let Some(ref hdr) = self.keyframe_header {
            let _ = tx.try_send(Arc::clone(hdr));
        }
        self.subscribers.insert(id, tx);
    }

    pub fn remove_subscriber(&mut self, id: &str) {
        self.subscribers.remove(id);
    }

    fn refresh_header(&mut self) {
        if let (Some(pat), Some(pmt)) = (&self.pat_packet, &self.pmt_packet) {
            let mut v = Vec::with_capacity(TS_PACKET_SIZE * 2);
            v.extend_from_slice(pat);
            v.extend_from_slice(pmt);
            self.keyframe_header = Some(Arc::new(v));
        }
    }

    fn process_packet(&mut self, pkt: &mut [u8; TS_PACKET_SIZE]) {
        let pid = (((pkt[1] & 0x1f) as i32) << 8) | (pkt[2] as i32);
        let pusi = (pkt[1] & 0x40) != 0;
        let afc = (pkt[3] & 0x30) >> 4;

        let mut payload_offset = 4usize;
        if afc == 2 || afc == 3 {
            let af_len = pkt[4] as usize;
            if af_len >= 7 && (pkt[5] & 0x10) != 0 && self.producer_offset != 0 {
                let orig_pcr = read_pcr33(&pkt[6..11]);
                write_pcr33(&mut pkt[6..11], orig_pcr + self.producer_offset);
            }
            payload_offset = 5 + af_len;
        }

        if pid == 0 && pusi && payload_offset < TS_PACKET_SIZE {
            self.pat_packet = Some(*pkt);
            let ptr = pkt[payload_offset] as usize;
            let sec_start = payload_offset + 1 + ptr;
            if sec_start + 12 <= TS_PACKET_SIZE && pkt[sec_start] == 0x00 {
                let sec_len = (((pkt[sec_start + 1] & 0x0f) as usize) << 8) | (pkt[sec_start + 2] as usize);
                let prog_end = (TS_PACKET_SIZE - 4).min(sec_start + 3 + sec_len.saturating_sub(4));
                let mut p = sec_start + 8;
                while p + 3 < prog_end {
                    let prog_num = ((pkt[p] as u16) << 8) | (pkt[p + 1] as u16);
                    let map_pid = (((pkt[p + 2] & 0x1f) as i32) << 8) | (pkt[p + 3] as i32);
                    if prog_num != 0 && map_pid > 0 {
                        self.pmt_pid = map_pid;
                        break;
                    }
                    p += 4;
                }
            }
            self.refresh_header();
        } else if self.pmt_pid > 0 && pid == self.pmt_pid && pusi {
            self.pmt_packet = Some(*pkt);
            self.refresh_header();
        }

        if pusi && (afc == 1 || afc == 3) && payload_offset + 14 <= TS_PACKET_SIZE {
            if pkt[payload_offset] == 0x00 && pkt[payload_offset + 1] == 0x00 && pkt[payload_offset + 2] == 0x01 {
                let flags = pkt[payload_offset + 7];
                let pts_dts = (flags & 0xc0) >> 6;
                if pts_dts == 2 || pts_dts == 3 {
                    let raw_pts = read_ts33(&pkt[payload_offset + 9..payload_offset + 14]);
                    if self.producer_base_pts.is_none() {
                        self.producer_base_pts = Some(raw_pts);
                        if self.epoch_count > 1 || self.max_output_pts > 0 {
                            self.producer_offset = (self.max_output_pts + 9000 - raw_pts).rem_euclid(PTS_MOD);
                        } else {
                            self.producer_offset = 0;
                        }
                    }
                    let out_pts = (raw_pts + self.producer_offset).rem_euclid(PTS_MOD);
                    if self.producer_offset != 0 {
                        write_ts33(&mut pkt[payload_offset + 9..payload_offset + 14], out_pts);
                    }
                    if out_pts > self.max_output_pts || (self.max_output_pts - out_pts) > (PTS_MOD / 2) {
                        self.max_output_pts = out_pts;
                    }
                    if pts_dts == 3 && payload_offset + 19 <= TS_PACKET_SIZE && self.producer_offset != 0 {
                        let raw_dts = read_ts33(&pkt[payload_offset + 14..payload_offset + 19]);
                        write_ts33(
                            &mut pkt[payload_offset + 14..payload_offset + 19],
                            (raw_dts + self.producer_offset).rem_euclid(PTS_MOD),
                        );
                    }
                }
            }
        }
    }

    pub fn push_data(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        let mut combined = Vec::with_capacity(self.remainder.len() + chunk.len());
        combined.extend_from_slice(&self.remainder);
        combined.extend_from_slice(chunk);

        let mut offset = 0usize;
        let mut out = Vec::with_capacity(combined.len());

        while offset + TS_PACKET_SIZE <= combined.len() {
            if combined[offset] != TS_SYNC_BYTE {
                if let Some(pos) = combined[offset + 1..].iter().position(|&b| b == TS_SYNC_BYTE) {
                    offset += 1 + pos;
                    continue;
                } else {
                    offset = combined.len();
                    break;
                }
            }
            let mut pkt = [0u8; TS_PACKET_SIZE];
            pkt.copy_from_slice(&combined[offset..offset + TS_PACKET_SIZE]);
            self.process_packet(&mut pkt);
            out.extend_from_slice(&pkt);
            offset += TS_PACKET_SIZE;
        }

        self.remainder.clear();
        if offset < combined.len() {
            self.remainder.extend_from_slice(&combined[offset..]);
        }
        if out.is_empty() {
            return;
        }

        let shared = Arc::new(out);
        let mut dead = Vec::new();
        for (id, tx) in &self.subscribers {
            match tx.try_send(Arc::clone(&shared)) {
                Ok(_) => {}
                Err(std::sync::mpsc::TrySendError::Disconnected(_)) => dead.push(id.clone()),
                Err(std::sync::mpsc::TrySendError::Full(_)) => {}
            }
        }
        for id in dead {
            self.subscribers.remove(&id);
        }

        let now = Instant::now();
        self.flush_buf.extend_from_slice(&shared);
        if now.duration_since(self.flush_time) >= Duration::from_millis(500) || self.flush_buf.len() >= 256 * 1024 {
            let chunk_arc = Arc::new(std::mem::take(&mut self.flush_buf));
            self.replay_bytes += chunk_arc.len();
            self.replay_chunks.push_back((now, chunk_arc));
            self.flush_time = now;
            self.prune_replay(now);
        }
    }

    fn prune_replay(&mut self, now: Instant) {
        let max_age = Duration::from_secs(self.max_replay_secs);
        while self.replay_chunks.len() > 1 {
            let expired = now.duration_since(self.replay_chunks[0].0) > max_age;
            let over_bytes = self.replay_bytes > self.max_replay_bytes;
            if expired || over_bytes {
                if let Some((_, removed)) = self.replay_chunks.pop_front() {
                    self.replay_bytes = self.replay_bytes.saturating_sub(removed.len());
                }
            } else {
                break;
            }
        }
    }

    pub fn get_replay_status(&self) -> Value {
        if self.replay_chunks.is_empty() {
            return json!({
                "bufferedSeconds": 0,
                "maxSeconds": self.max_replay_secs,
                "bytesMb": 0.0
            });
        }
        let oldest = self.replay_chunks.front().unwrap().0;
        let newest = self.replay_chunks.back().unwrap().0;
        let secs = newest.saturating_duration_since(oldest).as_secs();
        let mb = ((self.replay_bytes as f64) / 1_048_576.0 * 10.0).round() / 10.0;
        json!({
            "bufferedSeconds": secs,
            "maxSeconds": self.max_replay_secs,
            "bytesMb": mb
        })
    }

    pub fn collect_replay_bytes(&self, seconds: u64) -> Option<Vec<u8>> {
        let req_secs = seconds.clamp(5, self.max_replay_secs);
        let now = Instant::now();
        let cutoff = Duration::from_secs(req_secs);
        let mut out = Vec::new();
        let hdr_len = if let Some(ref hdr) = self.keyframe_header {
            out.extend_from_slice(hdr);
            hdr.len()
        } else {
            0
        };
        for (ts, buf) in &self.replay_chunks {
            if now.duration_since(*ts) <= cutoff {
                out.extend_from_slice(buf);
            }
        }
        if !self.flush_buf.is_empty() {
            out.extend_from_slice(&self.flush_buf);
        }
        if out.len() <= hdr_len {
            None
        } else {
            Some(out)
        }
    }
}

pub fn save_replay_bytes_to_mp4(
    data: &[u8],
    seconds: u64,
    recordings_dir: &Path,
    ffmpeg: &Path,
) -> Value {
    let ts_str = Utc::now().format("%Y-%m-%dT%H-%M-%S-%3fZ").to_string();
    let filename = format!("replay_{}s_{}.mp4", seconds, ts_str);
    let temp_ts = recordings_dir.join(format!(".tmp_replay_{}.ts", ts_str));
    let out_mp4 = recordings_dir.join(&filename);

    if let Err(e) = fs::write(&temp_ts, data) {
        return json!({ "ok": false, "status": 500, "message": format!("خطا در نوشتن بافر Replay: {}", e) });
    }

    let status = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-y",
            "-loglevel",
            "error",
            "-fflags",
            "+genpts+discardcorrupt",
            "-err_detect",
            "ignore_err",
            "-i",
            &temp_ts.to_string_lossy(),
            "-map",
            "0:v?",
            "-map",
            "0:a?",
            "-c",
            "copy",
            "-bsf:a",
            "aac_adtstoasc",
            "-avoid_negative_ts",
            "make_zero",
            "-movflags",
            "+faststart",
            &out_mp4.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    let _ = fs::remove_file(&temp_ts);

    if matches!(status, Ok(st) if st.success()) {
        if let Ok(meta) = fs::metadata(&out_mp4) {
            if meta.len() > 1024 {
                let size_mb = format!("{:.2}", (meta.len() as f64) / 1_048_576.0);
                return json!({
                    "ok": true,
                    "filename": filename,
                    "sizeMb": size_mb,
                    "message": format!("کلیپ Replay ({} ثانیه اخیر) ذخیره شد.", seconds)
                });
            }
        }
    }

    json!({ "ok": false, "status": 500, "message": "خطا در تبدیل کلیپ Replay به MP4." })
}
