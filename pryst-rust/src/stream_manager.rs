use crate::hw_encoders::{
    build_video_codec_args, detect_hardware_encoders, list_capture_devices, resolve_best_encoder,
};
use crate::logger::{append_log, append_raw_divider, get_recent_logs};
use crate::paths::AppPaths;
use crate::proxy_tunnel::{create_rtmp_proxy_bridge, detect_system_proxy, ProxyBridge};
use crate::relay_hub::{save_replay_bytes_to_mp4, RelayHub};
use crate::telewebion::{resolve_telewebion_stream, TELEWEBION_FFMPEG_HEADERS, TELEWEBION_USER_AGENT};
use chrono::Utc;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Deserialize)]
pub struct ProxyTestReq {
    pub url: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct StreamStats {
    pub frame: u64,
    pub fps: f64,
    pub q: f64,
    pub size: String,
    pub time: String,
    pub bitrate: String,
    pub speed: String,
    pub drop: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct AudioState {
    pub muted: bool,
    pub gain: String,
    #[serde(rename = "delayMs")]
    pub delay_ms: i64,
    pub loudnorm: bool,
    pub limiter: bool,
}

impl Default for AudioState {
    fn default() -> Self {
        Self {
            muted: false,
            gain: "100%".to_string(),
            delay_ms: 0,
            loudnorm: false,
            limiter: true,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct AudioMeter {
    #[serde(rename = "rmsDb")]
    pub rms_db: f64,
    #[serde(rename = "peakDb")]
    pub peak_db: f64,
    #[serde(rename = "levelPct")]
    pub level_pct: i64,
    #[serde(rename = "peakPct")]
    pub peak_pct: i64,
    pub clipping: bool,
    #[serde(rename = "updatedAt")]
    pub updated_at: u128,
}

impl Default for AudioMeter {
    fn default() -> Self {
        Self {
            rms_db: -60.0,
            peak_db: -60.0,
            level_pct: 0,
            peak_pct: 0,
            clipping: false,
            updated_at: 0,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DestStatus {
    pub rubika: String,
    pub youtube: String,
    pub instagram: String,
}

impl Default for DestStatus {
    fn default() -> Self {
        Self {
            rubika: "disabled".to_string(),
            youtube: "disabled".to_string(),
            instagram: "disabled".to_string(),
        }
    }
}

struct RelayWorkerHandle {
    key: String,
    name: String,
    original_url: String,
    is_custom: bool,
    pid: Option<u32>,
    bridge: Option<ProxyBridge>,
    status: String,
    last_error_at: Option<Instant>,
    stopping: Arc<Mutex<bool>>,
    dest_config: Value,
}

struct InnerState {
    session_active: bool,
    session_gen: u64,
    encoder_pid: Option<u32>,
    encoder_gen: u64,
    swapping_producer: bool,
    is_failover_active: bool,
    preview_pid: Option<u32>,
    is_starting: bool,
    stopping_manually: bool,
    stream_state: String,
    status_text: String,
    start_time: Option<Instant>,
    active_config: Option<Value>,
    active_encoder_id: String,
    active_encoder_label: String,
    current_scene: String,
    stats: StreamStats,
    audio_state: AudioState,
    audio_meter: AudioMeter,
    dest_status: DestStatus,
    workers: HashMap<String, RelayWorkerHandle>,
    recorder_pid: Option<u32>,
    recorder_active: bool,
    recorder_finalizing: bool,
    recorder_start: Option<Instant>,
    recorder_prefix: String,
    recorder_split_minutes: i64,
    recorder_files: Vec<(PathBuf, String)>,
    cached_tqs: Option<(PathBuf, bool)>,
}

impl InnerState {
    fn new() -> Self {
        Self {
            session_active: false,
            session_gen: 0,
            encoder_pid: None,
            encoder_gen: 0,
            swapping_producer: false,
            is_failover_active: false,
            preview_pid: None,
            is_starting: false,
            stopping_manually: false,
            stream_state: "idle".to_string(),
            status_text: "آماده برای اتصال".to_string(),
            start_time: None,
            active_config: None,
            active_encoder_id: "libx264".to_string(),
            active_encoder_label: "CPU (x264)".to_string(),
            current_scene: "scene_live".to_string(),
            stats: StreamStats {
                size: "0kB".to_string(),
                time: "00:00:00".to_string(),
                bitrate: "0kbits/s".to_string(),
                speed: "0x".to_string(),
                ..Default::default()
            },
            audio_state: AudioState::default(),
            audio_meter: AudioMeter::default(),
            dest_status: DestStatus::default(),
            workers: HashMap::new(),
            recorder_pid: None,
            recorder_active: false,
            recorder_finalizing: false,
            recorder_start: None,
            recorder_prefix: String::new(),
            recorder_split_minutes: 0,
            recorder_files: Vec::new(),
            cached_tqs: None,
        }
    }
}

pub struct StreamManager {
    pub paths: AppPaths,
    state: Arc<Mutex<InnerState>>,
    hub: Arc<Mutex<RelayHub>>,
    start_lock: Arc<AsyncMutex<()>>,
}

fn kill_tree(pid: u32) {
    let _ = Command::new("taskkill")
        .args(["/pid", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn db_to_percent(db: f64) -> i64 {
    if !db.is_finite() || db <= -60.0 {
        return 0;
    }
    if db >= 0.0 {
        return 100;
    }
    (((db + 60.0) / 60.0) * 100.0).round().clamp(0.0, 100.0) as i64
}

fn gain_to_multiplier(gain: &str, muted: bool) -> f64 {
    if muted {
        return 0.0;
    }
    let s = gain.trim();
    if s == "0%" {
        return 0.0;
    }
    if s == "125%" {
        return 1.25;
    }
    if s == "150%" {
        return 1.5;
    }
    if s == "200%" {
        return 2.0;
    }
    if let Ok(pct) = s.trim_end_matches('%').parse::<f64>() {
        if pct.is_finite() && pct >= 0.0 {
            return (pct / 100.0).clamp(0.0, 3.0);
        }
    }
    1.0
}

fn build_audio_filter_chain(audio_state: &AudioState, layout: &str) -> String {
    let mut parts = vec!["aresample=async=1000:first_pts=0".to_string()];
    let delay = audio_state.delay_ms.clamp(0, 5000);
    if delay > 0 {
        if layout == "mono" {
            parts.push(format!("adelay={}", delay));
        } else {
            parts.push(format!("adelay={}|{}", delay, delay));
        }
    }
    if audio_state.loudnorm && !audio_state.muted {
        parts.push("loudnorm=I=-16:TP=-1.5:LRA=11".to_string());
    }
    let mult = gain_to_multiplier(&audio_state.gain, audio_state.muted);
    parts.push(format!("volume={:.2}", mult));
    if audio_state.limiter && !audio_state.muted {
        parts.push("alimiter=limit=0.95:attack=5:release=50".to_string());
    }
    parts.push(format!("aformat=channel_layouts={}:sample_rates=44100", layout));
    parts.push(
        "asetnsamples=n=8820,astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level,ametadata=mode=print:key=lavfi.astats.Overall.Peak_level".to_string(),
    );
    parts.join(",")
}

fn val_str(v: &Value, key: &str, default: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| default.to_string())
}

fn val_i64(v: &Value, key: &str, default: i64) -> i64 {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).unwrap_or(default),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(default),
        _ => default,
    }
}

fn val_f64(v: &Value, key: &str, default: f64) -> f64 {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(default),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(default),
        _ => default,
    }
}

fn val_bool(v: &Value, key: &str, default: bool) -> bool {
    v.get(key).and_then(|x| x.as_bool()).unwrap_or(default)
}

fn supports_input_tqs(ffmpeg: &Path, state: &Arc<Mutex<InnerState>>) -> bool {
    if let Ok(s) = state.lock() {
        if let Some((ref p, ok)) = s.cached_tqs {
            if p == ffmpeg {
                return ok;
            }
        }
    }
    let out = Command::new(ffmpeg)
        .args([
            "-v", "error", "-thread_queue_size", "16", "-f", "lavfi", "-i",
            "nullsrc=s=2x2:d=0.01", "-f", "null", "-",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let ok = match out {
        Ok(o) if o.status.success() => true,
        Ok(o) => !String::from_utf8_lossy(&o.stderr).contains("thread_queue_size"),
        Err(_) => true,
    };
    if let Ok(mut s) = state.lock() {
        s.cached_tqs = Some((ffmpeg.to_path_buf(), ok));
    }
    ok
}

fn classify_dest_key(dest: &Value) -> String {
    if let Some(k) = dest.get("key").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        return k.to_string();
    }
    if let Some(id) = dest.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    let n = val_str(dest, "name", "").trim().to_lowercase();
    if n.contains("روبیکا") || n.contains("rubika") {
        return "rubika".to_string();
    }
    if n.contains("اینستاگرام") || n.contains("insta") {
        return "instagram".to_string();
    }
    if n.contains("یوتیوب") || n.contains("youtube") || n == "yt" {
        return "youtube".to_string();
    }
    format!("custom_{}", now_millis())
}

fn normalized_dims(cfg: &Value) -> (i64, i64, i64, i64, i64, i64, &'static str, String, i64) {
    let mut w = val_i64(cfg, "width", 720);
    let mut h = val_i64(cfg, "height", 1280);
    if w % 2 != 0 {
        w += 1;
    }
    if h % 2 != 0 {
        h += 1;
    }
    let fps = val_i64(cfg, "fps", 25).clamp(15, 60);
    let bitrate = val_i64(cfg, "bitrate", 950).max(250);
    let parsed_a = val_i64(cfg, "audioBitrate", 64);
    let audio_bit = if [48, 64, 96, 128, 160].contains(&parsed_a) {
        parsed_a
    } else {
        64
    };
    let channels = if audio_bit <= 48 { 1 } else { 2 };
    let layout = if channels == 1 { "mono" } else { "stereo" };
    let preset_raw = val_str(cfg, "encoderPreset", "fast").to_lowercase();
    let preset = if ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"].contains(&preset_raw.as_str()) {
        preset_raw
    } else {
        "fast".to_string()
    };
    let crf = val_i64(cfg, "crf", 26).clamp(18, 34);
    (w, h, fps, bitrate, audio_bit, channels, layout, preset, crf)
}

fn build_logo_removal_stages(
    paths: &AppPaths,
    is_tw: bool,
    remove_logo: bool,
    logo_rect: Option<&Value>,
    delogo_zones: Option<&Value>,
    src_w: i64,
    src_h: i64,
    input_label: &str,
    tag_prefix: &str,
) -> (Vec<String>, String) {
    let mut stages = Vec::new();
    let mut cur = input_label.to_string();
    let mut step_idx = 0usize;

    if src_w < 64 || src_h < 64 {
        return (stages, cur);
    }

    if is_tw && remove_logo {
        let out_tag = format!("[{}_tw]", tag_prefix);
        let mask_name = format!("tw_mask_{}x{}.png", src_w, src_h);
        let mask_abs = paths.data_dir.join("assets").join("tw_masks").join(&mask_name);
        if mask_abs.exists() {
            stages.push(format!(
                "{}removelogo=filename={}{}",
                cur,
                mask_abs.to_string_lossy().replace('\\', "/").replace(':', "\\:"),
                out_tag
            ));
            cur = out_tag;
        } else {
            let rp = logo_rect.map(|r| val_f64(r, "rightPct", 1.5)).unwrap_or(1.5) / 100.0;
            let bp = logo_rect.map(|r| val_f64(r, "bottomPct", 2.4)).unwrap_or(2.4) / 100.0;
            let wp = logo_rect.map(|r| val_f64(r, "wPct", 4.4)).unwrap_or(4.4) / 100.0;
            let hp = logo_rect.map(|r| val_f64(r, "hPct", 5.0)).unwrap_or(5.0) / 100.0;

            let dl_w = ((src_w as f64) * wp.clamp(0.01, 0.3)).round().clamp(4.0, (src_w - 4) as f64) as i64;
            let dl_h = ((src_h as f64) * hp.clamp(0.01, 0.3)).round().clamp(4.0, (src_h - 4) as f64) as i64;
            let dl_x = ((src_w as f64) * (1.0 - rp.clamp(0.002, 0.4) - wp))
                .round()
                .clamp(1.0, (src_w - dl_w - 2) as f64) as i64;
            let dl_y = ((src_h as f64) * (1.0 - bp.clamp(0.002, 0.4) - hp))
                .round()
                .clamp(1.0, (src_h - dl_h - 2) as f64) as i64;

            stages.push(format!("{}delogo=x={}:y={}:w={}:h={}{}", cur, dl_x, dl_y, dl_w, dl_h, out_tag));
            cur = out_tag;
        }
    }

    if let Some(Value::Array(zones)) = delogo_zones {
        for z in zones {
            if !val_bool(z, "enabled", false) {
                continue;
            }
            let xp = (val_f64(z, "xPct", 2.0) / 100.0).clamp(0.002, 0.95);
            let yp = (val_f64(z, "yPct", 3.0) / 100.0).clamp(0.002, 0.95);
            let wp = (val_f64(z, "wPct", 12.0) / 100.0).clamp(0.02, 0.99);
            let hp = (val_f64(z, "hPct", 12.0) / 100.0).clamp(0.02, 0.6);

            let mut zw = ((src_w as f64) * wp).round().clamp(8.0, (src_w - 4) as f64) as i64;
            let mut zh = ((src_h as f64) * hp).round().clamp(8.0, (src_h - 4) as f64) as i64;
            if zw % 2 != 0 { zw = (zw - 1).max(8); }
            if zh % 2 != 0 { zh = (zh - 1).max(8); }

            let zx = ((src_w as f64) * xp).round().clamp(1.0, (src_w - zw - 2) as f64) as i64;
            let zy = ((src_h as f64) * yp).round().clamp(1.0, (src_h - zh - 2) as f64) as i64;
            let mode = val_str(z, "mode", "delogo");
            let out_tag = format!("[{}_z{}]", tag_prefix, step_idx);

            if mode == "mask" {
                let raw_id = val_str(z, "id", "");
                let safe_id: String = raw_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
                if !safe_id.is_empty() {
                    let mask_abs = paths.data_dir.join("assets").join("custom_masks").join(format!("zone_{}_{}x{}.png", safe_id, src_w, src_h));
                    if mask_abs.exists() {
                        stages.push(format!(
                            "{}removelogo=filename={}{}",
                            cur,
                            mask_abs.to_string_lossy().replace('\\', "/").replace(':', "\\:"),
                            out_tag
                        ));
                        cur = out_tag;
                        step_idx += 1;
                        continue;
                    }
                }
            }

            if mode == "blur" {
                let bm = format!("[{}_zb_m{}]", tag_prefix, step_idx);
                let bs = format!("[{}_zb_s{}]", tag_prefix, step_idx);
                let bp = format!("[{}_zb_p{}]", tag_prefix, step_idx);
                let radius = (zw.min(zh) / 4).clamp(4, 18);
                stages.push(format!("{}split=2{}{}", cur, bm, bs));
                stages.push(format!("{}crop={}:{}:{}:{},boxblur={}:3{}", bs, zw, zh, zx, zy, radius, bp));
                stages.push(format!("{}{}overlay={}:{}{}", bm, bp, zx, zy, out_tag));
            } else {
                stages.push(format!("{}delogo=x={}:y={}:w={}:h={}{}", cur, zx, zy, zw, zh, out_tag));
            }
            cur = out_tag;
            step_idx += 1;
        }
    }

    (stages, cur)
}

fn parse_meter_and_stats_line(state: &Arc<Mutex<InnerState>>, line: &str) {
    static RE_RMS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)RMS_level=(-?[\d.]+|-inf|inf)").unwrap());
    static RE_PEAK: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)Peak_level=(-?[\d.]+|-inf|inf)").unwrap());
    static RE_FRAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"frame=\s*(\d+)").unwrap());
    static RE_FPS: Lazy<Regex> = Lazy::new(|| Regex::new(r"fps=\s*([\d.]+)").unwrap());
    static RE_Q: Lazy<Regex> = Lazy::new(|| Regex::new(r"q=\s*([\d.-]+)").unwrap());
    static RE_SIZE: Lazy<Regex> = Lazy::new(|| Regex::new(r"size=\s*(\S+)").unwrap());
    static RE_TIME: Lazy<Regex> = Lazy::new(|| Regex::new(r"time=\s*([\d:.]+)").unwrap());
    static RE_BR: Lazy<Regex> = Lazy::new(|| Regex::new(r"bitrate=\s*(\S+)").unwrap());
    static RE_SPD: Lazy<Regex> = Lazy::new(|| Regex::new(r"speed=\s*([\d.x]+)").unwrap());
    static RE_DROP: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)drop=\s*(\d+)").unwrap());

    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }

    if trimmed.contains("lavfi.astats.Overall.RMS_level=") {
        if let Some(c) = RE_RMS.captures(trimmed) {
            let val = if c[1].to_lowercase().contains("inf") {
                -60.0
            } else {
                c[1].parse::<f64>().unwrap_or(-60.0).clamp(-60.0, 0.0)
            };
            if let Ok(mut s) = state.lock() {
                s.audio_meter.rms_db = val;
                s.audio_meter.level_pct = if s.audio_state.muted { 0 } else { db_to_percent(val) };
                s.audio_meter.updated_at = now_millis();
            }
        }
        return;
    }

    if trimmed.contains("lavfi.astats.Overall.Peak_level=") {
        if let Some(c) = RE_PEAK.captures(trimmed) {
            let val = if c[1].to_lowercase().contains("inf") {
                -60.0
            } else {
                c[1].parse::<f64>().unwrap_or(-60.0).clamp(-60.0, 0.0)
            };
            if let Ok(mut s) = state.lock() {
                s.audio_meter.peak_db = val;
                s.audio_meter.peak_pct = if s.audio_state.muted { 0 } else { db_to_percent(val) };
                s.audio_meter.clipping = !s.audio_state.muted && val >= -0.8;
                s.audio_meter.updated_at = now_millis();
            }
        }
        return;
    }

    if trimmed.contains("[Parsed_ametadata_") && trimmed.contains("frame:") {
        return;
    }

    if let Ok(mut s) = state.lock() {
        if RE_FRAME.is_match(trimmed) || RE_TIME.is_match(trimmed) || RE_SPD.is_match(trimmed) || RE_FPS.is_match(trimmed) {
            if let Some(c) = RE_FRAME.captures(trimmed) { if let Ok(v) = c[1].parse() { s.stats.frame = v; } }
            if let Some(c) = RE_FPS.captures(trimmed) { if let Ok(v) = c[1].parse() { s.stats.fps = v; } }
            if let Some(c) = RE_Q.captures(trimmed) { if let Ok(v) = c[1].parse() { s.stats.q = v; } }
            if let Some(c) = RE_SIZE.captures(trimmed) { s.stats.size = c[1].to_string(); }
            if let Some(c) = RE_TIME.captures(trimmed) { s.stats.time = c[1].to_string(); }
            if let Some(c) = RE_BR.captures(trimmed) { if &c[1] != "N/A" { s.stats.bitrate = c[1].to_string(); } }
            if let Some(c) = RE_SPD.captures(trimmed) { s.stats.speed = c[1].to_string(); }
            if let Some(c) = RE_DROP.captures(trimmed) { if let Ok(v) = c[1].parse() { s.stats.drop = v; } }

            if s.stream_state == "connecting" && s.stats.frame >= 2 {
                s.stream_state = "live".to_string();
                s.status_text = if s.is_failover_active {
                    "ورودی اصلی قطع شده — در حال پخش پرده پشتیبان...".to_string()
                } else {
                    format!("در حال پخش زنده با {}", s.active_encoder_label)
                };
            }
        }
    }

    append_log(trimmed);
}

fn finalize_mkv_list_to_mp4(ffmpeg: &Path, recordings_dir: &Path, items: Vec<(PathBuf, String)>) -> Vec<String> {
    let mut out = Vec::new();
    for (mkv_path, mp4_name) in items {
        if !mkv_path.exists() {
            continue;
        }
        let ok_size = fs::metadata(&mkv_path).map(|m| m.len() >= 1024).unwrap_or(false);
        if !ok_size {
            let _ = fs::remove_file(&mkv_path);
            continue;
        }
        let out_mp4 = recordings_dir.join(&mp4_name);
        let status = Command::new(ffmpeg)
            .args([
                "-hide_banner", "-y", "-loglevel", "error",
                "-fflags", "+genpts+discardcorrupt",
                "-i", &mkv_path.to_string_lossy(),
                "-map", "0:v?", "-map", "0:a?",
                "-c", "copy", "-bsf:a", "aac_adtstoasc",
                "-movflags", "+faststart",
                &out_mp4.to_string_lossy(),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        if matches!(status, Ok(st) if st.success()) && fs::metadata(&out_mp4).map(|m| m.len() > 0).unwrap_or(false) {
            let _ = fs::remove_file(&mkv_path);
            append_log(&format!("[ضبط ایمن] تبدیل MKV → MP4 کامل شد: {}", mp4_name));
            out.push(mp4_name);
        } else {
            let mkv_name = mkv_path.file_name().and_then(|n| n.to_str()).unwrap_or("record.mkv").to_string();
            append_log(&format!("[هشدار ضبط] تبدیل ناموفق بود — نسخه ایمن MKV حفظ شد: {}", mkv_name));
            out.push(mkv_name);
        }
    }
    out
}

fn collect_split_mkv_files(recordings_dir: &Path, prefix: &str) -> Vec<(PathBuf, String)> {
    let mut res = Vec::new();
    let tag = format!(".tmp_{}", prefix);
    if let Ok(entries) = fs::read_dir(recordings_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(&tag) && name.to_lowercase().ends_with(".mkv") {
                let mp4_name = name.trim_start_matches(".tmp_").replace(".mkv", ".mp4");
                res.push((entry.path(), mp4_name));
            }
        }
    }
    res
}

impl StreamManager {
    pub fn new(paths: AppPaths) -> Self {
        Self {
            paths,
            state: Arc::new(Mutex::new(InnerState::new())),
            hub: Arc::new(Mutex::new(RelayHub::new(120, 96 * 1024 * 1024))),
            start_lock: Arc::new(AsyncMutex::new(())),
        }
    }

    pub fn get_encoders_info(&self) -> Value {
        let ff = self.paths.find_ffmpeg();
        let encoders = detect_hardware_encoders(ff.as_deref());
        let (rec_id, _, _) = resolve_best_encoder(ff.as_deref(), "auto");
        let (active_id, active_label) = {
            let s = self.state.lock().unwrap();
            (s.active_encoder_id.clone(), s.active_encoder_label.clone())
        };
        json!({
            "encoders": encoders,
            "recommended": rec_id,
            "active": active_id,
            "activeLabel": active_label
        })
    }

    pub fn get_capture_devices_info(&self) -> Value {
        let ff = self.paths.find_ffmpeg();
        serde_json::to_value(list_capture_devices(ff.as_deref())).unwrap_or(json!({ "video": [], "audio": [], "hasDesktop": true }))
    }

    pub fn get_status_snapshot(&self) -> Value {
        let ff = self.paths.find_ffmpeg();
        let replay = self.hub.lock().map(|h| h.get_replay_status()).unwrap_or(json!({ "bufferedSeconds": 0, "maxSeconds": 120, "bytesMb": 0.0 }));
        let s = self.state.lock().unwrap();
        let uptime = if s.session_active { s.start_time.map(|t| t.elapsed().as_secs()).unwrap_or(0) } else { 0 };
        let rec_uptime = if s.recorder_active { s.recorder_start.map(|t| t.elapsed().as_secs()).unwrap_or(0) } else { 0 };
        let preview_active = self.paths.preview_dir.join("stream.m3u8").exists();

        let mut custom_status = serde_json::Map::new();
        for (k, w) in &s.workers {
            if w.is_custom {
                custom_status.insert(k.clone(), Value::String(w.status.clone()));
            }
        }

        json!({
            "running": s.session_active,
            "state": s.stream_state,
            "statusText": s.status_text,
            "uptime": uptime,
            "stats": s.stats,
            "encoder": s.active_encoder_id,
            "encoderLabel": s.active_encoder_label,
            "isFailoverActive": s.is_failover_active,
            "audioState": s.audio_state,
            "audioMeter": s.audio_meter,
            "replayBuffer": replay,
            "logs": get_recent_logs(60),
            "ffmpegInstalled": ff.is_some(),
            "ffmpegPath": ff.map(|p| p.to_string_lossy().to_string()),
            "previewActive": preview_active,
            "destinationsStatus": s.dest_status,
            "customDestinationsStatus": custom_status,
            "currentScene": s.current_scene,
            "isManualRecording": s.recorder_active,
            "manualRecordUptime": rec_uptime,
            "manualRecordFile": s.recorder_files.first().map(|(_, n)| n.clone()),
            "autoSplitMinutes": s.recorder_split_minutes,
            "activeConfig": s.active_config
        })
    }

    pub fn update_active_overlays(&self, overlays: Option<Value>) {
        if let Ok(mut s) = self.state.lock() {
            if let Some(ref mut cfg) = s.active_config {
                if let Some(obj) = cfg.as_object_mut() {
                    if let Some(ov) = overlays {
                        obj.insert("overlays".to_string(), ov);
                    }
                }
            }
        }
    }

    async fn prepare_input_config(&self, cfg: &Value) -> Result<Value, (u16, String)> {
        let raw_st = val_str(cfg, "sourceType", "srt");
        let st = match raw_st.as_str() {
            "telewebion" | "local_media" | "capture" | "srt" => raw_st,
            _ => "srt".to_string(),
        };

        let mut next = cfg.clone();
        if st == "telewebion" {
            let input = val_str(cfg, "telewebionInput", "");
            let quality = val_str(cfg, "telewebionQuality", "720p");
            let res = resolve_telewebion_stream(&input, &quality).await;
            if !val_bool(&res, "ok", false) {
                let status = val_i64(&res, "status", 400) as u16;
                return Err((status, val_str(&res, "message", "خطا در واکشی تلوبیون")));
            }
            if let Some(obj) = next.as_object_mut() {
                obj.insert("sourceType".into(), json!("telewebion"));
                obj.insert("resolvedInputUrl".into(), res["selectedVariant"]["url"].clone());
                obj.insert("telewebionChannelName".into(), res["channelName"].clone());
                let reso = res["selectedVariant"]["resolution"]
                    .as_str()
                    .or_else(|| res["selectedVariant"]["key"].as_str())
                    .unwrap_or("");
                obj.insert("telewebionResolution".into(), json!(reso));
                obj.insert("telewebionSourceWidth".into(), json!(val_i64(&res["selectedVariant"], "width", 0)));
                obj.insert("telewebionSourceHeight".into(), json!(val_i64(&res["selectedVariant"], "height", 0)));
            }
            return Ok(next);
        }

        if st == "local_media" {
            let fname = val_str(cfg, "localMediaFile", "");
            let safe = Path::new(&fname).file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
            if safe.is_empty() || !self.paths.uploads_dir.join(&safe).exists() {
                return Err((400, "فایل ویدیوی محلی معتبر انتخاب نشده است.".to_string()));
            }
            if let Some(obj) = next.as_object_mut() {
                obj.insert("sourceType".into(), json!("local_media"));
                obj.insert("localMediaFile".into(), json!(safe));
            }
            return Ok(next);
        }

        if st == "capture" {
            if let Some(obj) = next.as_object_mut() {
                obj.insert("sourceType".into(), json!("capture"));
            }
            return Ok(next);
        }

        let srt = val_str(cfg, "srtUrl", "");
        if !srt.trim().to_lowercase().starts_with("srt://") {
            return Err((400, "آدرس ورودی SRT معتبر الزامی است (srt://).".to_string()));
        }
        Ok(next)
    }

    fn hydrate_audio_state(&self, cfg: &Value) {
        let mut s = self.state.lock().unwrap();
        if let Some(m) = cfg.get("audioMuted").and_then(|v| v.as_bool()) {
            s.audio_state.muted = m;
        }
        if let Some(g) = cfg.get("audioGain").and_then(|v| v.as_str()) {
            s.audio_state.gain = g.to_string();
        }
        if cfg.get("audioDelayMs").is_some() {
            s.audio_state.delay_ms = val_i64(cfg, "audioDelayMs", 0).clamp(0, 5000);
        }
        if let Some(ln) = cfg.get("audioLoudnorm").and_then(|v| v.as_bool()) {
            s.audio_state.loudnorm = ln;
        }
        if let Some(lm) = cfg.get("audioLimiter").and_then(|v| v.as_bool()) {
            s.audio_state.limiter = lm;
        }
    }

    async fn resolve_proxy_for_dest(&self, cfg: &Value, key: &str, is_custom: bool) -> String {
        let Some(proxy_cfg) = cfg.get("proxy") else { return String::new(); };
        let mode = val_str(proxy_cfg, "mode", "auto");
        if mode == "off" {
            return String::new();
        }

        let should_apply = if is_custom {
            proxy_cfg.get("customOverride").and_then(|v| v.as_bool()).unwrap_or_else(|| {
                proxy_cfg.get("applyTo").and_then(|a| a.get("other")).and_then(|v| v.as_bool()).unwrap_or(false)
            })
        } else {
            let def = matches!(key, "instagram" | "youtube");
            proxy_cfg.get("applyTo").and_then(|a| a.get(key)).and_then(|v| v.as_bool()).unwrap_or(def)
        };

        if !should_apply {
            return String::new();
        }
        if mode == "manual" {
            return val_str(proxy_cfg, "url", "").trim().to_string();
        }

        let det = detect_system_proxy("www.instagram.com", 443).await;
        if det.found {
            det.url.unwrap_or_default()
        } else {
            String::new()
        }
    }

    fn stop_relay_worker_locked(s: &mut InnerState, hub: &Arc<Mutex<RelayHub>>, key: &str) {
        if let Some(mut w) = s.workers.remove(key) {
            if let Ok(mut f) = w.stopping.lock() {
                *f = true;
            }
            if let Ok(mut h) = hub.lock() {
                h.remove_subscriber(key);
            }
            if let Some(pid) = w.pid.take() {
                kill_tree(pid);
            }
            if let Some(mut b) = w.bridge.take() {
                b.close();
            }
        }
        match key {
            "rubika" => s.dest_status.rubika = "disabled".to_string(),
            "youtube" => s.dest_status.youtube = "disabled".to_string(),
            "instagram" => s.dest_status.instagram = "disabled".to_string(),
            _ => {}
        }
    }

    fn start_relay_worker(
        self: &Arc<Self>,
        dest: Value,
        master_cfg: Value,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(String, String), String>> + Send>> {
        let this = Arc::clone(self);
        Box::pin(async move {
        let Some(ffmpeg) = this.paths.find_ffmpeg() else {
            return Err("FFmpeg یافت نشد.".to_string());
        };
        let key = classify_dest_key(&dest);
        {
            let mut s = this.state.lock().unwrap();
            Self::stop_relay_worker_locked(&mut s, &this.hub, &key);
        }

        let base = val_str(&dest, "streamUrl", "").trim().trim_end_matches('/').to_string();
        let skey = val_str(&dest, "streamKey", "").trim().trim_start_matches('/').to_string();
        if base.is_empty() || skey.is_empty() {
            return Err("آدرس یا کلید مقصد ناقص است.".to_string());
        }
        let original_url = format!("{}/{}", base, skey);
        let is_custom = !matches!(key.as_str(), "rubika" | "instagram" | "youtube");
        let name = val_str(&dest, "name", &key);

        let proxy_url = if let Some(up) = dest.get("useProxy").and_then(|v| v.as_bool()) {
            if up {
                let mut tmp = master_cfg.clone();
                if let Some(p) = tmp.get_mut("proxy").and_then(|v| v.as_object_mut()) {
                    p.insert("customOverride".into(), json!(true));
                }
                this.resolve_proxy_for_dest(&tmp, &key, true).await
            } else {
                String::new()
            }
        } else {
            this.resolve_proxy_for_dest(&master_cfg, &key, is_custom).await
        };

        let mut target_url = original_url.clone();
        let mut bridge: Option<ProxyBridge> = None;
        if !proxy_url.is_empty() {
            match create_rtmp_proxy_bridge(&original_url, &proxy_url, &name).await {
                Ok(b) => {
                    append_log(&format!("[تونل پروکسی] {} → {} ({}:{})", name, proxy_url, b.target_host, b.target_port));
                    target_url = b.local_url.clone();
                    bridge = Some(b);
                }
                Err(e) => {
                    append_log(&format!("[هشدار پروکسی] {}: {} — اتصال مستقیم امتحان می‌شود.", name, e));
                }
            }
        }

        let (safe_w, safe_h, fps, bitrate, audio_bit, _, _, preset, crf) = normalized_dims(&master_cfg);
        let active_enc = this.state.lock().unwrap().active_encoder_id.clone();
        let low_bw = val_bool(&master_cfg, "lowBandwidthMode", true);

        let use_ig = key == "instagram" && val_bool(&dest, "instaAntiCrop", true);
        let use_yt = key == "youtube" && val_str(&dest, "aspect", "horizontal") == "horizontal" && safe_w < safe_h;

        let mut args: Vec<String> = vec![
            "-hide_banner".into(), "-y".into(), "-loglevel".into(), "warning".into(),
            "-fflags".into(), "+genpts+discardcorrupt".into(),
            "-err_detect".into(), "ignore_err".into(),
            "-f".into(), "mpegts".into(), "-i".into(), "pipe:0".into(),
        ];

        if use_ig {
            let margin_pct = val_i64(&dest, "instaAntiCropMargin", val_i64(&master_cfg, "instaAntiCropMargin", 15)).clamp(5, 35);
            let scale_f = (100 - margin_pct) as f64 / 100.0;
            let mut inner_w = ((safe_w as f64) * scale_f).round() as i64;
            let mut inner_h = ((safe_h as f64) * scale_f).round() as i64;
            if inner_w % 2 != 0 { inner_w -= 1; }
            if inner_h % 2 != 0 { inner_h -= 1; }
            let bw = ((safe_w / 4 / 2) * 2).max(64);
            let bh = ((safe_h / 4 / 2) * 2).max(64);
            let ig_bit = bitrate.clamp(400, 2800);
            let ig_audio = audio_bit.clamp(64, 128);

            args.extend([
                "-filter_complex".into(),
                format!("[0:v]split=2[ibg][ifg];[ibg]scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},boxblur=8:2,scale={}:{}[ibg_b];[ifg]scale={}:{}[ifg_s];[ibg_b][ifg_s]overlay=(W-w)/2:(H-h)/2,setsar=1[v_out]", bw, bh, bw, bh, safe_w, safe_h, inner_w, inner_h),
                "-map".into(), "[v_out]".into(), "-map".into(), "0:a?".into(),
            ]);
            args.extend(build_video_codec_args(&active_enc, ig_bit, fps, false, crf, &preset, safe_w, safe_h, true));
            args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), format!("{}k", ig_audio), "-ar".into(), "44100".into(), "-ac".into(), "2".into()]);
        } else if use_yt {
            let yt_w = if low_bw && bitrate <= 1000 { 960 } else { 1280 };
            let yt_h = if low_bw && bitrate <= 1000 { 540 } else { 720 };
            let yt_bit = val_i64(&dest, "bitrate", bitrate.min(3500));
            let fit = val_str(&dest, "ytFitMode", "blur");
            let bw = ((yt_w / 4 / 2) * 2).max(64);
            let bh = ((yt_h / 4 / 2) * 2).max(64);
            let vf = if fit == "blur" {
                format!("[0:v]split=2[ybg][yfg];[ybg]scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},boxblur=8:2,scale={}:{}[ybg_b];[yfg]scale=-2:{}[yfg_s];[ybg_b][yfg_s]overlay=(W-w)/2:0,setsar=1[v_out]", bw, bh, bw, bh, yt_w, yt_h, yt_h)
            } else if fit == "fit" {
                format!("[0:v]scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_out]", yt_w, yt_h, yt_w, yt_h)
            } else {
                format!("[0:v]scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1[v_out]", yt_w, yt_h, yt_w, yt_h)
            };
            args.extend(["-filter_complex".into(), vf, "-map".into(), "[v_out]".into(), "-map".into(), "0:a?".into()]);
            args.extend(build_video_codec_args(&active_enc, yt_bit, fps, low_bw, crf, &preset, yt_w, yt_h, false));
            args.extend(["-c:a".into(), "copy".into()]);
        } else {
            args.extend([
                "-map".into(), "0:v".into(), "-map".into(), "0:a?".into(),
                "-c:v".into(), "copy".into(), "-c:a".into(), "copy".into(),
                "-bsf:a".into(), "aac_adtstoasc".into(),
            ]);
        }

        args.extend([
            "-tcp_nodelay".into(), "1".into(),
            "-rtmp_buffer".into(), "5000".into(),
            "-f".into(), "flv".into(),
            "-flvflags".into(), "no_duration_filesize".into(),
            target_url.clone(),
        ]);

        let mut child = Command::new(&ffmpeg)
            .args(&args)
            .current_dir(&this.paths.data_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("خطا در اجرای خروجی {}: {}", name, e))?;

        let pid = child.id();
        let stdin = child.stdin.take();
        let stderr = child.stderr.take();
        let stopping_flag = Arc::new(Mutex::new(false));

        let (tx, rx) = mpsc::sync_channel::<Arc<Vec<u8>>>(96);
        if let Ok(mut h) = this.hub.lock() {
            h.add_subscriber(key.clone(), tx);
        }

        // Pipe writer thread
        std::thread::spawn(move || {
            let Some(mut w_in) = stdin else { return; };
            while let Ok(buf) = rx.recv() {
                if w_in.write_all(&buf).is_err() {
                    break;
                }
            }
        });

        let session_gen = {
            let mut s = this.state.lock().unwrap();
            match key.as_str() {
                "rubika" => s.dest_status.rubika = "connecting".to_string(),
                "youtube" => s.dest_status.youtube = "connecting".to_string(),
                "instagram" => s.dest_status.instagram = "connecting".to_string(),
                _ => {}
            }
            s.workers.insert(
                key.clone(),
                RelayWorkerHandle {
                    key: key.clone(),
                    name: name.clone(),
                    original_url,
                    is_custom,
                    pid: Some(pid),
                    bridge,
                    status: "connecting".to_string(),
                    last_error_at: None,
                    stopping: Arc::clone(&stopping_flag),
                    dest_config: dest.clone(),
                },
            );
            s.session_gen
        };

        // Promote to 'live' after 3.5s if no error
        let sm_promote = Arc::clone(&this);
        let key_promote = key.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(3500)).await;
            let mut s = sm_promote.state.lock().unwrap();
            if s.session_gen == session_gen {
                if let Some(w) = s.workers.get_mut(&key_promote) {
                    if w.pid == Some(pid) && w.status == "connecting" {
                        w.status = "live".to_string();
                        match key_promote.as_str() {
                            "rubika" => s.dest_status.rubika = "live".to_string(),
                            "youtube" => s.dest_status.youtube = "live".to_string(),
                            "instagram" => s.dest_status.instagram = "live".to_string(),
                            _ => {}
                        }
                    }
                }
            }
        });

        // Stderr monitor
        let sm_err = Arc::clone(&this);
        let key_err = key.clone();
        let name_err = name.clone();
        if let Some(se) = stderr {
            std::thread::spawn(move || {
                let reader = BufReader::new(se);
                for line in reader.lines().flatten() {
                    if line.trim().is_empty() { continue; }
                    append_log(&format!("[{}] {}", name_err, line));
                    let low = line.to_lowercase();
                    if low.contains("error") || low.contains("failed") || low.contains("refused")
                        || low.contains("cannot read rtmp handshake") || low.contains("broken pipe")
                        || low.contains("connection reset") || low.contains("end of file")
                    {
                        if let Ok(mut s) = sm_err.state.lock() {
                            if let Some(w) = s.workers.get_mut(&key_err) {
                                w.status = "error".to_string();
                                w.last_error_at = Some(Instant::now());
                            }
                            match key_err.as_str() {
                                "rubika" => s.dest_status.rubika = "error".to_string(),
                                "youtube" => s.dest_status.youtube = "error".to_string(),
                                "instagram" => s.dest_status.instagram = "error".to_string(),
                                _ => {}
                            }
                        }
                    }
                }
            });
        }

        // Exit & independent auto-retry
        let sm_wait = Arc::clone(&this);
        let key_wait = key.clone();
        let name_wait = name.clone();
        let dest_retry = dest.clone();
        let master_retry = master_cfg.clone();
        let stop_chk = Arc::clone(&stopping_flag);
        tokio::spawn(async move {
            let status = tokio::task::spawn_blocking(move || child.wait()).await.ok().and_then(|r| r.ok());
            if let Ok(mut h) = sm_wait.hub.lock() {
                h.remove_subscriber(&key_wait);
            }
            let stopped = *stop_chk.lock().unwrap();
            let should_retry = {
                let mut s = sm_wait.state.lock().unwrap();
                if let Some(w) = s.workers.get_mut(&key_wait) {
                    if w.pid == Some(pid) {
                        w.pid = None;
                        w.status = "error".to_string();
                    }
                }
                match key_wait.as_str() {
                    "rubika" => s.dest_status.rubika = "error".to_string(),
                    "youtube" => s.dest_status.youtube = "error".to_string(),
                    "instagram" => s.dest_status.instagram = "error".to_string(),
                    _ => {}
                }
                !stopped && s.session_active && !s.stopping_manually && s.session_gen == session_gen
            };
            if should_retry {
                let code = status.and_then(|st| st.code()).unwrap_or(-1);
                append_log(&format!("[{}] اتصال قطع شد (کد: {}) — تلاش مجدد طی ۳ ثانیه...", name_wait, code));
                tokio::time::sleep(Duration::from_secs(3)).await;
                let still_ok = {
                    let s = sm_wait.state.lock().unwrap();
                    !*stop_chk.lock().unwrap() && s.session_active && !s.stopping_manually && s.session_gen == session_gen
                };
                if still_ok {
                    let _ = sm_wait.start_relay_worker(dest_retry, master_retry).await;
                }
            }
        });

        append_log(&format!("[سیستم] خروجی مستقل «{}» راه‌اندازی شد.", name));
        Ok((key, name))
        })
    }

    fn spawn_standby_slate_producer(self: &Arc<Self>, cfg: Value) {
        let Some(ffmpeg) = self.paths.find_ffmpeg() else { return; };
        let (safe_w, safe_h, fps, bitrate, audio_bit, channels, layout, _, _) = normalized_dims(&cfg);
        let slate_color = {
            let c = val_str(&cfg, "failoverBgColor", "#15191f");
            if c.starts_with('#') && c.len() == 7 { c } else { "#15191f".to_string() }
        };
        let img_name = val_str(&cfg, "failoverImage", "");
        let safe_img = Path::new(&img_name).file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let img_path = self.paths.uploads_dir.join(&safe_img);
        let has_img = !safe_img.is_empty() && img_path.exists();

        let (active_enc, session_gen, enc_gen) = {
            let mut s = self.state.lock().unwrap();
            s.encoder_gen += 1;
            s.is_failover_active = true;
            s.stream_state = "failover".to_string();
            s.status_text = "ورودی قطع شد — پرده پشتیبان فعال است تا اتصال RTMP قطع نشود...".to_string();
            s.audio_meter = AudioMeter::default();
            (s.active_encoder_id.clone(), s.session_gen, s.encoder_gen)
        };

        let mut args: Vec<String> = vec!["-hide_banner".into(), "-y".into(), "-loglevel".into(), "warning".into()];
        if has_img {
            args.extend(["-re".into(), "-loop".into(), "1".into(), "-framerate".into(), fps.to_string(), "-i".into(), img_path.to_string_lossy().to_string()]);
        } else {
            args.extend(["-re".into(), "-f".into(), "lavfi".into(), "-i".into(), format!("color=c={}:s={}x{}:r={}", slate_color, safe_w, safe_h, fps)]);
        }
        args.extend([
            "-f".into(), "lavfi".into(), "-i".into(), format!("anullsrc=r=44100:cl={}", layout),
            "-vf".into(), format!("scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2,setsar=1", safe_w, safe_h, safe_w, safe_h),
            "-map".into(), "0:v".into(), "-map".into(), "1:a".into(),
        ]);
        args.extend(build_video_codec_args(&active_enc, bitrate.min(800), fps, false, 26, "veryfast", safe_w, safe_h, false));
        args.extend([
            "-c:a".into(), "aac".into(), "-b:a".into(), format!("{}k", audio_bit), "-ar".into(), "44100".into(), "-ac".into(), channels.to_string(),
            "-f".into(), "mpegts".into(), "pipe:1".into(),
        ]);

        if let Ok(mut h) = self.hub.lock() {
            h.begin_new_producer();
        }
        let Ok(mut child) = Command::new(&ffmpeg)
            .args(&args)
            .current_dir(&self.paths.data_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        else { return; };

        let pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        {
            let mut s = self.state.lock().unwrap();
            s.encoder_pid = Some(pid);
        }
        append_log("[پشتیبان خودکار] فید اصلی قطع شد؛ پرده استندبای فعال شد و اتصال مقصدها باز ماند.");

        if let Some(mut so) = stdout {
            let hub_c = Arc::clone(&self.hub);
            let st_c = Arc::clone(&self.state);
            std::thread::spawn(move || {
                let mut buf = [0u8; 32 * 1024];
                loop {
                    match so.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let is_cur = st_c.lock().map(|s| s.encoder_gen == enc_gen).unwrap_or(false);
                            if !is_cur { break; }
                            if let Ok(mut h) = hub_c.lock() {
                                h.push_data(&buf[..n]);
                            }
                        }
                    }
                }
            });
        }
        if let Some(se) = stderr {
            std::thread::spawn(move || {
                let reader = BufReader::new(se);
                for l in reader.lines().flatten() {
                    if !l.trim().is_empty() { append_log(&format!("[استندبای] {}", l)); }
                }
            });
        }
        std::thread::spawn(move || { let _ = child.wait(); });

        // Probe recovery loop
        let sm_probe = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(4)).await;
                let (should_try, cfg_opt) = {
                    let s = sm_probe.state.lock().unwrap();
                    (
                        s.session_active && !s.stopping_manually && s.is_failover_active && s.session_gen == session_gen,
                        s.active_config.clone(),
                    )
                };
                if !should_try { break; }
                let Some(cfg_now) = cfg_opt else { break; };
                if let Ok(prepared) = sm_probe.prepare_input_config(&cfg_now).await {
                    append_log("[پشتیبان خودکار] تلاش برای بازگشت به فید اصلی...");
                    if sm_probe.spawn_live_encoder_producer(prepared, true).await.is_ok() {
                        break;
                    }
                }
            }
        });
    }

    async fn spawn_live_encoder_producer(self: &Arc<Self>, cfg: Value, fade_in: bool) -> Result<(), String> {
        let Some(ffmpeg) = self.paths.find_ffmpeg() else {
            return Err("نرم‌افزار FFmpeg در سیستم یافت نشد.".to_string());
        };
        let use_tqs = supports_input_tqs(&ffmpeg, &self.state);
        let (safe_w, safe_h, fps, bitrate, audio_bit, channels, layout, preset, crf) = normalized_dims(&cfg);
        let req_enc = val_str(&cfg, "encoder", "auto");
        let (enc_id, enc_label, fallback_from) = resolve_best_encoder(Some(&ffmpeg), &req_enc);
        if let Some(fb) = fallback_from {
            append_log(&format!("[هشدار انکودر] انکودر {} در دسترس نبود؛ خودکار به {} منتقل شد.", fb, enc_label));
        }

        let source_type = val_str(&cfg, "sourceType", "srt");
        let mut args: Vec<String> = vec!["-hide_banner".into(), "-y".into(), "-threads".into(), "0".into()];
        let mut has_audio = true;
        let mut extra_audio_idx: i32 = -1;
        let mut next_input_idx: usize = 1;
        let is_tw = source_type == "telewebion";

        let input_label: String;
        if is_tw {
            let url = val_str(&cfg, "resolvedInputUrl", "");
            input_label = format!("تلوبیون ({})", val_str(&cfg, "telewebionChannelName", "شبکه زنده"));
            args.extend([
                "-readrate".into(), "1.0".into(), "-readrate_initial_burst".into(), "0.5".into(), "-readrate_catchup".into(), "1.05".into(),
                "-user_agent".into(), TELEWEBION_USER_AGENT.into(),
                "-headers".into(), TELEWEBION_FFMPEG_HEADERS.into(),
                "-reconnect".into(), "1".into(), "-reconnect_streamed".into(), "1".into(), "-reconnect_delay_max".into(), "5".into(),
                "-rw_timeout".into(), "15000000".into(), "-http_persistent".into(), "0".into(),
                "-live_start_index".into(), "-4".into(), "-allowed_extensions".into(), "ALL".into(),
                "-analyzeduration".into(), "10000000".into(), "-probesize".into(), "10000000".into(),
                "-fflags".into(), "+genpts+discardcorrupt".into(), "-err_detect".into(), "ignore_err".into(),
            ]);
            if use_tqs { args.extend(["-thread_queue_size".into(), "8192".into()]); }
            args.extend(["-i".into(), url]);
        } else if source_type == "local_media" {
            let fname = val_str(&cfg, "localMediaFile", "");
            let safe = Path::new(&fname).file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
            let full = self.paths.uploads_dir.join(&safe);
            let do_loop = val_bool(&cfg, "localMediaLoop", true);
            input_label = format!("ویدیوی محلی ({})", safe);
            if do_loop { args.extend(["-stream_loop".into(), "-1".into()]); }
            args.extend(["-re".into(), "-fflags".into(), "+genpts".into(), "-i".into(), full.to_string_lossy().to_string()]);
        } else if source_type == "capture" {
            let mode = val_str(&cfg, "captureMode", "desktop");
            let vdev = val_str(&cfg, "captureVideoDevice", "");
            let adev = val_str(&cfg, "captureAudioDevice", "");
            has_audio = !adev.is_empty();
            if mode == "webcam" && !vdev.is_empty() {
                input_label = format!("وب‌کم ({})", vdev);
                let in_str = if !adev.is_empty() { format!("video={}:audio={}", vdev, adev) } else { format!("video={}", vdev) };
                args.extend(["-f".into(), "dshow".into(), "-rtbufsize".into(), "128M".into(), "-i".into(), in_str]);
            } else {
                input_label = "کپچر صفحه‌نمایش".to_string();
                args.extend(["-f".into(), "gdigrab".into(), "-framerate".into(), fps.to_string(), "-i".into(), "desktop".into()]);
                if !adev.is_empty() {
                    args.extend(["-f".into(), "dshow".into(), "-i".into(), format!("audio={}", adev)]);
                    extra_audio_idx = 1;
                    next_input_idx = 2;
                }
            }
        } else {
            let mut srt = val_str(&cfg, "srtUrl", "");
            let sep = if srt.contains('?') { "&" } else { "?" };
            let mut qp = Vec::new();
            if !srt.contains("rcvbuf=") { qp.push("rcvbuf=67108864"); }
            if !srt.contains("latency=") { qp.push("latency=2000000"); }
            if !srt.contains("lossmaxttl=") { qp.push("lossmaxttl=100"); }
            if !srt.contains("mode=") { qp.push("mode=caller"); }
            if !qp.is_empty() { srt = format!("{}{}{}", srt, sep, qp.join("&")); }
            input_label = format!("SRT ({})", srt);
            args.extend([
                "-analyzeduration".into(), "10000000".into(), "-probesize".into(), "10000000".into(),
                "-fflags".into(), "+genpts+discardcorrupt".into(), "-err_detect".into(), "ignore_err".into(),
            ]);
            if use_tqs { args.extend(["-thread_queue_size".into(), "8192".into()]); }
            args.extend(["-i".into(), srt]);
        }

        let mut silent_audio_idx: i32 = -1;
        if !has_audio {
            args.extend(["-f".into(), "lavfi".into(), "-i".into(), format!("anullsrc=r=44100:cl={}", layout)]);
            silent_audio_idx = next_input_idx as i32;
            next_input_idx += 1;
        }

        // Overlays (static + animated GIF/WebM/MP4)
        let mut valid_overlays: Vec<(Value, PathBuf, bool)> = Vec::new();
        if let Some(Value::Array(ovs)) = cfg.get("overlays") {
            for ov in ovs {
                if !val_bool(ov, "enabled", false) { continue; }
                let p = val_str(ov, "path", "");
                if let Some(fname) = Path::new(&p).file_name().and_then(|n| n.to_str()) {
                    let full = self.paths.uploads_dir.join(fname);
                    if full.exists() {
                        let ext = Path::new(fname).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                        let anim = matches!(ext.as_str(), "gif" | "webm" | "mp4" | "mov" | "mkv");
                        valid_overlays.push((ov.clone(), full, anim));
                    }
                }
            }
        }

        for (_, full, anim) in &valid_overlays {
            if use_tqs { args.extend(["-thread_queue_size".into(), "1024".into()]); }
            if *anim {
                args.extend(["-stream_loop".into(), "-1".into(), "-i".into(), full.to_string_lossy().to_string()]);
            } else {
                args.extend(["-loop".into(), "1".into(), "-i".into(), full.to_string_lossy().to_string()]);
            }
        }

        // Filter graph
        let mut fparts = Vec::new();
        let mut cur_v = "[0:v]".to_string();
        let src_w = val_i64(&cfg, "telewebionSourceWidth", 0);
        let src_h = val_i64(&cfg, "telewebionSourceHeight", 0);
        let (logo_stages, logo_out) = build_logo_removal_stages(
            &self.paths,
            is_tw,
            val_bool(&cfg, "telewebionRemoveLogo", true),
            cfg.get("telewebionLogoRect"),
            cfg.get("delogoZones"),
            src_w,
            src_h,
            &cur_v,
            "lr",
        );
        if !logo_stages.is_empty() {
            fparts.extend(logo_stages);
            cur_v = logo_out;
        }

        let rot = val_str(&cfg, "rotation", "0");
        if rot == "90" || rot == "90_cw" {
            fparts.push(format!("{}transpose=1[v_rot]", cur_v));
            cur_v = "[v_rot]".to_string();
        } else if rot == "270" || rot == "90_ccw" {
            fparts.push(format!("{}transpose=2[v_rot]", cur_v));
            cur_v = "[v_rot]".to_string();
        } else if rot == "180" {
            fparts.push(format!("{}transpose=2,transpose=2[v_rot]", cur_v));
            cur_v = "[v_rot]".to_string();
        }

        let scale_mode = val_str(&cfg, "scalingMode", "crop");
        if scale_mode == "crop" {
            fparts.push(format!("{}scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1[v_base]", cur_v, safe_w, safe_h, safe_w, safe_h));
        } else if scale_mode == "fit" {
            fparts.push(format!("{}scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2,setsar=1[v_base]", cur_v, safe_w, safe_h, safe_w, safe_h));
        } else {
            fparts.push(format!("{}scale={}:{},setsar=1[v_base]", cur_v, safe_w, safe_h));
        }

        if valid_overlays.is_empty() {
            fparts.push("[v_base]null[v_comp_end]".to_string());
        } else {
            let mut cur_base = "[v_base]".to_string();
            for (idx, (ov, _, _)) in valid_overlays.iter().enumerate() {
                let in_idx = next_input_idx + idx;
                let mut cur_ov = format!("[{}:v]", in_idx);
                let orot = val_str(ov, "rotation", "0");
                if orot == "90" || orot == "90_cw" {
                    fparts.push(format!("{}transpose=1[ov_rot_{}]", cur_ov, idx));
                    cur_ov = format!("[ov_rot_{}]", idx);
                } else if orot == "270" || orot == "90_ccw" {
                    fparts.push(format!("{}transpose=2[ov_rot_{}]", cur_ov, idx));
                    cur_ov = format!("[ov_rot_{}]", idx);
                } else if orot == "180" {
                    fparts.push(format!("{}transpose=2,transpose=2[ov_rot_{}]", cur_ov, idx));
                    cur_ov = format!("[ov_rot_{}]", idx);
                }
                let alpha = (val_i64(ov, "opacity", 100).clamp(10, 100) as f64) / 100.0;
                let mx = val_i64(ov, "marginX", 25).clamp(0, safe_w);
                let my = val_i64(ov, "marginY", 25).clamp(0, safe_h);
                let pos = val_str(ov, "position", "top_right");
                let pos_expr = match pos.as_str() {
                    "top_left" => format!("{}:{}", mx, my),
                    "bottom_right" => format!("W-w-{}:H-h-{}", mx, my),
                    "bottom_left" => format!("{}:H-h-{}", mx, my),
                    "center" => "(W-w)/2:(H-h)/2".to_string(),
                    "full_frame" => "0:0".to_string(),
                    "custom" => {
                        let xr = val_f64(ov, "xPct", 50.0).clamp(0.0, 100.0) / 100.0;
                        let yr = val_f64(ov, "yPct", 50.0).clamp(0.0, 100.0) / 100.0;
                        format!("W*{:.4}-w/2:H*{:.4}-h/2", xr, yr)
                    }
                    _ => format!("W-w-{}:{}", mx, my),
                };
                if pos == "full_frame" {
                    fparts.push(format!("{}scale={}:{},format=rgba,colorchannelmixer=aa={:.2}[ov_f_{}]", cur_ov, safe_w, safe_h, alpha, idx));
                } else {
                    let sp = val_i64(ov, "scale", 20).clamp(5, 100);
                    let mut tw = ((safe_w as f64) * (sp as f64 / 100.0)).round() as i64;
                    if tw % 2 != 0 { tw += 1; }
                    fparts.push(format!("{}scale={}:-2,format=rgba,colorchannelmixer=aa={:.2}[ov_f_{}]", cur_ov, tw, alpha, idx));
                }
                let next_b = if idx == valid_overlays.len() - 1 { "[v_comp_end]".to_string() } else { format!("[v_comp_{}]", idx) };
                fparts.push(format!("{}[ov_f_{}]overlay={}:shortest=1{}", cur_base, idx, pos_expr, next_b));
                cur_base = next_b;
            }
        }

        if fade_in {
            fparts.push("[v_comp_end]fade=t=in:st=0:d=0.45[v_master]".to_string());
        } else {
            fparts.push("[v_comp_end]null[v_master]".to_string());
        }

        let audio_map = if silent_audio_idx >= 0 {
            format!("{}:a", silent_audio_idx)
        } else if extra_audio_idx >= 0 {
            format!("{}:a?", extra_audio_idx)
        } else {
            "0:a?".to_string()
        };

        let audio_state_snap = {
            let mut s = self.state.lock().unwrap();
            s.active_encoder_id = enc_id.clone();
            s.active_encoder_label = enc_label.clone();
            s.audio_state.clone()
        };
        let mut af = build_audio_filter_chain(&audio_state_snap, layout);
        if fade_in {
            af = format!("afade=t=in:st=0:d=0.35,{}", af);
        }

        let vcodec = build_video_codec_args(&enc_id, bitrate, fps, val_bool(&cfg, "lowBandwidthMode", true), crf, &preset, safe_w, safe_h, false);
        let tee_out = "[f=hls:onfail=ignore:hls_time=2:hls_list_size=10:hls_flags=delete_segments+temp_file:hls_segment_filename=preview/stream%03d.ts]preview/stream.m3u8|[f=mpegts]pipe:1".to_string();

        args.extend(["-filter_complex".into(), fparts.join(";"), "-map".into(), "[v_master]".into(), "-map".into(), audio_map]);
        args.extend(vcodec);
        args.extend([
            "-af".into(), af,
            "-c:a".into(), "aac".into(), "-b:a".into(), format!("{}k", audio_bit), "-ar".into(), "44100".into(), "-ac".into(), channels.to_string(),
            "-f".into(), "tee".into(), "-flags".into(), "+global_header".into(), tee_out,
        ]);

        // Hot-swap previous encoder cleanly without touching RTMP destinations
        let old_pid = {
            let mut s = self.state.lock().unwrap();
            s.swapping_producer = true;
            s.encoder_pid.take()
        };
        if let Some(opid) = old_pid {
            kill_tree(opid);
            tokio::time::sleep(Duration::from_millis(220)).await;
        }
        {
            let mut s = self.state.lock().unwrap();
            s.swapping_producer = false;
        }

        if let Ok(mut h) = self.hub.lock() {
            h.begin_new_producer();
        }
        append_raw_divider();
        append_log(&format!("[سیستم] آغاز انکودر اصلی: {} | انکودر: {}", input_label, enc_label));

        let mut child = Command::new(&ffmpeg)
            .args(&args)
            .current_dir(&self.paths.data_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("خطا در اجرای FFmpeg: {}", e))?;

        let pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let (session_gen, enc_gen) = {
            let mut s = self.state.lock().unwrap();
            s.encoder_gen += 1;
            s.encoder_pid = Some(pid);
            s.is_failover_active = false;
            (s.session_gen, s.encoder_gen)
        };

        if let Some(mut so) = stdout {
            let hub_c = Arc::clone(&self.hub);
            let st_c = Arc::clone(&self.state);
            std::thread::spawn(move || {
                let mut buf = [0u8; 32 * 1024];
                loop {
                    match so.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let is_cur = st_c.lock().map(|s| s.encoder_gen == enc_gen).unwrap_or(false);
                            if !is_cur { break; }
                            if let Ok(mut h) = hub_c.lock() {
                                h.push_data(&buf[..n]);
                            }
                        }
                    }
                }
            });
        }

        if let Some(se) = stderr {
            let st_c = Arc::clone(&self.state);
            std::thread::spawn(move || {
                let reader = BufReader::new(se);
                for line in reader.lines().flatten() {
                    let is_cur = st_c.lock().map(|s| s.encoder_gen == enc_gen).unwrap_or(false);
                    if !is_cur { break; }
                    parse_meter_and_stats_line(&st_c, &line);
                }
            });
        }

        let sm_wait = Arc::clone(self);
        tokio::spawn(async move {
            let status = tokio::task::spawn_blocking(move || child.wait()).await.ok().and_then(|r| r.ok());
            let code = status.and_then(|st| st.code()).unwrap_or(-1);
            let (trigger_failover, cfg_opt) = {
                let mut s = sm_wait.state.lock().unwrap();
                if s.encoder_gen != enc_gen {
                    return;
                }
                s.encoder_pid = None;
                append_log(&format!("[سیستم] انکودر متوقف شد (کد: {})", code));
                if s.swapping_producer || s.stopping_manually || !s.session_active || s.session_gen != session_gen {
                    return;
                }
                let fo = s.active_config.as_ref().map(|c| val_bool(c, "failoverEnabled", true)).unwrap_or(true);
                (fo && !s.is_failover_active, s.active_config.clone())
            };
            if trigger_failover {
                if let Some(c) = cfg_opt {
                    sm_wait.spawn_standby_slate_producer(c);
                }
            }
        });

        Ok(())
    }

    pub async fn start_stream(self: &Arc<Self>, cfg: Value) -> Value {
        let _guard = self.start_lock.lock().await;
        {
            let s = self.state.lock().unwrap();
            if s.session_active || s.is_starting {
                return json!({ "ok": false, "status": 400, "message": "یک استریم در حال حاضر فعال یا در حال اتصال است." });
            }
        }
        self.stop_telewebion_preview();

        let enabled_dests: Vec<Value> = cfg
            .get("destinations")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|d| val_bool(d, "enabled", false) && !val_str(d, "streamUrl", "").is_empty() && !val_str(d, "streamKey", "").is_empty())
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();

        if enabled_dests.is_empty() {
            return json!({ "ok": false, "status": 400, "message": "حداقل یک مقصد فعال دارای آدرس و کلید پخش الزامی است." });
        }

        {
            let mut s = self.state.lock().unwrap();
            s.stopping_manually = false;
            s.is_starting = true;
            s.stream_state = "connecting".to_string();
            s.status_text = "در حال آماده‌سازی منبع ورودی و موتور پخش...".to_string();
        }

        let prepared = match self.prepare_input_config(&cfg).await {
            Ok(c) => c,
            Err((status, msg)) => {
                let mut s = self.state.lock().unwrap();
                s.is_starting = false;
                s.stream_state = "idle".to_string();
                s.status_text = msg.clone();
                return json!({ "ok": false, "status": status, "message": msg });
            }
        };

        self.paths.clean_preview_files();
        if let Ok(mut h) = self.hub.lock() {
            h.reset();
        }
        self.hydrate_audio_state(&prepared);

        {
            let mut s = self.state.lock().unwrap();
            s.session_gen += 1;
            s.session_active = true;
            s.start_time = Some(Instant::now());
            s.active_config = Some(prepared.clone());
            s.is_starting = false;
            s.stats = StreamStats {
                bitrate: format!("{}kbits/s", val_i64(&prepared, "bitrate", 950)),
                size: "0kB".to_string(),
                time: "00:00:00".to_string(),
                speed: "0x".to_string(),
                ..Default::default()
            };
        }

        if let Err(e) = self.spawn_live_encoder_producer(prepared.clone(), false).await {
            self.stop_stream();
            return json!({ "ok": false, "status": 500, "message": e });
        }

        for d in &enabled_dests {
            let _ = self.start_relay_worker(d.clone(), prepared.clone()).await;
        }

        if val_bool(&prepared, "autoRecordOnStart", false) {
            let split = val_i64(&prepared, "autoSplitMinutes", 0);
            let _ = self.start_manual_recording_with_opts(split, "live");
        }

        let (enc_id, enc_label) = {
            let s = self.state.lock().unwrap();
            (s.active_encoder_id.clone(), s.active_encoder_label.clone())
        };
        json!({
            "ok": true,
            "encoder": enc_id,
            "encoderLabel": enc_label,
            "message": format!("پخش زنده با «{}» روی {} مقصد مستقل آغاز شد.", enc_label, enabled_dests.len())
        })
    }

    pub async fn restart_stream(self: &Arc<Self>, partial: Option<Value>) -> Value {
        let merged = {
            let s = self.state.lock().unwrap();
            let mut base = s.active_config.clone().unwrap_or(json!({}));
            if let Some(Value::Object(map)) = partial {
                if let Some(obj) = base.as_object_mut() {
                    for (k, v) in map {
                        obj.insert(k, v);
                    }
                }
            }
            base
        };

        let prepared = match self.prepare_input_config(&merged).await {
            Ok(c) => c,
            Err((status, msg)) => return json!({ "ok": false, "status": status, "message": msg }),
        };
        self.hydrate_audio_state(&prepared);
        {
            let mut s = self.state.lock().unwrap();
            s.active_config = Some(prepared.clone());
        }
        let fade = val_str(&prepared, "transition", "cut") == "fade";
        if let Err(e) = self.spawn_live_encoder_producer(prepared.clone(), fade).await {
            return json!({ "ok": false, "status": 500, "message": e });
        }
        json!({ "ok": true, "message": "انکودر با تنظیمات جدید بدون قطع مقصدها بازنشانی شد." })
    }

    pub fn stop_stream(&self) -> Value {
        if self.state.lock().unwrap().recorder_active {
            let _ = self.stop_manual_recording();
        }
        let (enc_pid, worker_pids, bridges) = {
            let mut s = self.state.lock().unwrap();
            s.stopping_manually = true;
            s.is_starting = false;
            s.session_active = false;
            s.is_failover_active = false;
            s.session_gen += 1;
            s.encoder_gen += 1;
            s.stream_state = "idle".to_string();
            s.status_text = "استریم متوقف شد.".to_string();
            s.start_time = None;
            s.audio_meter = AudioMeter::default();
            s.dest_status = DestStatus::default();
            let ep = s.encoder_pid.take();
            let mut wpids = Vec::new();
            let mut brs = Vec::new();
            for (_, mut w) in s.workers.drain() {
                if let Ok(mut f) = w.stopping.lock() { *f = true; }
                if let Some(p) = w.pid.take() { wpids.push(p); }
                if let Some(b) = w.bridge.take() { brs.push(b); }
            }
            (ep, wpids, brs)
        };

        if let Ok(mut h) = self.hub.lock() {
            h.reset();
        }
        for mut b in bridges {
            b.close();
        }
        for pid in worker_pids {
            kill_tree(pid);
        }
        if let Some(pid) = enc_pid {
            kill_tree(pid);
        }
        self.paths.clean_preview_files();
        append_log("[سیستم] استریم و تمام مقصدهای مستقل متوقف شدند.");
        json!({ "ok": true, "message": "دستور توقف ارسال شد." })
    }

    pub async fn toggle_destination_live(self: &Arc<Self>, dest: Value) -> Value {
        let key = classify_dest_key(&dest);
        let name = val_str(&dest, "name", &key);
        let (active, master_cfg) = {
            let s = self.state.lock().unwrap();
            (s.session_active, s.active_config.clone())
        };
        if !active || master_cfg.is_none() {
            return json!({ "ok": true, "appliedLive": false, "key": key, "message": "تنظیمات مقصد ذخیره شد." });
        }

        if val_bool(&dest, "enabled", false) && !val_str(&dest, "streamUrl", "").is_empty() && !val_str(&dest, "streamKey", "").is_empty() {
            match self.start_relay_worker(dest, master_cfg.unwrap()).await {
                Ok(_) => json!({ "ok": true, "appliedLive": true, "key": key, "message": format!("مقصد «{}» بدون وقفه به پخش زنده اضافه شد.", name) }),
                Err(e) => json!({ "ok": false, "status": 400, "message": e }),
            }
        } else {
            {
                let mut s = self.state.lock().unwrap();
                Self::stop_relay_worker_locked(&mut s, &self.hub, &key);
            }
            append_log(&format!("[سیستم] مقصد «{}» از پخش زنده جدا شد.", name));
            json!({ "ok": true, "appliedLive": true, "key": key, "message": format!("مقصد «{}» بدون قطع بقیه شبکه‌ها متوقف شد.", name) })
        }
    }

    pub async fn set_live_audio_state(self: &Arc<Self>, patch: Value) -> Value {
        let (active, cfg_opt, audio_snap) = {
            let mut s = self.state.lock().unwrap();
            if let Some(m) = patch.get("muted").and_then(|v| v.as_bool()) { s.audio_state.muted = m; }
            if let Some(g) = patch.get("gain").and_then(|v| v.as_str()) { s.audio_state.gain = g.to_string(); }
            if patch.get("delayMs").is_some() { s.audio_state.delay_ms = val_i64(&patch, "delayMs", s.audio_state.delay_ms).clamp(0, 5000); }
            if let Some(ln) = patch.get("loudnorm").and_then(|v| v.as_bool()) { s.audio_state.loudnorm = ln; }
            if let Some(lm) = patch.get("limiter").and_then(|v| v.as_bool()) { s.audio_state.limiter = lm; }
            if s.audio_state.muted {
                s.audio_meter = AudioMeter::default();
            }
            let a_snap = s.audio_state.clone();
            if let Some(ref mut c) = s.active_config {
                if let Some(obj) = c.as_object_mut() {
                    obj.insert("audioMuted".into(), json!(a_snap.muted));
                    obj.insert("audioGain".into(), json!(a_snap.gain));
                    obj.insert("audioDelayMs".into(), json!(a_snap.delay_ms));
                    obj.insert("audioLoudnorm".into(), json!(a_snap.loudnorm));
                    obj.insert("audioLimiter".into(), json!(a_snap.limiter));
                }
            }
            (s.session_active, s.active_config.clone(), a_snap)
        };

        if active {
            if let Some(c) = cfg_opt {
                let _ = self.spawn_live_encoder_producer(c, false).await;
                return json!({ "ok": true, "appliedLive": true, "audioState": audio_snap, "message": "تنظیمات صدا بدون قطع RTMP اعمال شد." });
            }
        }
        json!({ "ok": true, "appliedLive": false, "audioState": audio_snap, "message": "تنظیمات صدا ثبت شد." })
    }

    pub fn start_manual_recording_with_opts(&self, auto_split_minutes: i64, label: &str) -> Value {
        let Some(ffmpeg) = self.paths.find_ffmpeg() else {
            return json!({ "ok": false, "status": 500, "message": "FFmpeg یافت نشد." });
        };
        {
            let s = self.state.lock().unwrap();
            if s.recorder_active || s.recorder_finalizing {
                return json!({ "ok": false, "status": 400, "message": "ضبط در حال حاضر فعال یا در حال ذخیره‌سازی است." });
            }
            if !s.session_active {
                return json!({ "ok": false, "status": 400, "message": "استریم لایو فعال نیست." });
            }
        }

        let ts_str = Utc::now().format("%Y-%m-%dT%H-%M-%S-%3fZ").to_string();
        let prefix = format!("{}_{}", label, ts_str);
        let split = auto_split_minutes.clamp(0, 240);
        let single_name = format!("{}.mp4", prefix);
        let temp_mkv = self.paths.recordings_dir.join(format!(".tmp_{}.mkv", prefix));

        let mut args = vec![
            "-hide_banner".into(), "-y".into(), "-loglevel".into(), "error".into(),
            "-fflags".into(), "+genpts+discardcorrupt".into(),
            "-f".into(), "mpegts".into(), "-i".into(), "pipe:0".into(),
            "-map".into(), "0:v?".into(), "-map".into(), "0:a?".into(),
            "-c".into(), "copy".into(),
        ];
        if split > 0 {
            let pattern = self.paths.recordings_dir.join(format!(".tmp_{}_part%03d.mkv", prefix));
            args.extend([
                "-f".into(), "segment".into(),
                "-segment_format".into(), "matroska".into(),
                "-segment_time".into(), (split * 60).to_string(),
                "-reset_timestamps".into(), "1".into(),
                pattern.to_string_lossy().to_string(),
            ]);
        } else {
            args.extend(["-f".into(), "matroska".into(), temp_mkv.to_string_lossy().to_string()]);
        }

        let Ok(mut child) = Command::new(&ffmpeg)
            .args(&args)
            .current_dir(&self.paths.data_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
        else {
            return json!({ "ok": false, "status": 500, "message": "خطا در شروع فرآیند ضبط." });
        };

        let pid = child.id();
        let stdin = child.stdin.take();
        let (tx, rx) = mpsc::sync_channel::<Arc<Vec<u8>>>(128);
        if let Ok(mut h) = self.hub.lock() {
            h.add_subscriber("__recorder__".to_string(), tx);
        }
        std::thread::spawn(move || {
            let Some(mut w) = stdin else { return; };
            while let Ok(buf) = rx.recv() {
                if w.write_all(&buf).is_err() { break; }
            }
        });
        std::thread::spawn(move || { let _ = child.wait(); });

        {
            let mut s = self.state.lock().unwrap();
            s.recorder_pid = Some(pid);
            s.recorder_active = true;
            s.recorder_start = Some(Instant::now());
            s.recorder_prefix = prefix;
            s.recorder_split_minutes = split;
            s.recorder_files = if split > 0 { Vec::new() } else { vec![(temp_mkv, single_name.clone())] };
        }
        append_log(&format!("[ضبط ایمن] ضبط MKV آغاز شد: {}", single_name));
        json!({ "ok": true, "filename": single_name, "message": "ضبط ایمن MKV آغاز شد." })
    }

    pub fn stop_manual_recording(&self) -> Value {
        let (pid_opt, prefix, known_files) = {
            let mut s = self.state.lock().unwrap();
            if !s.recorder_active {
                return json!({ "ok": false, "status": 400, "message": "هیچ ضبط فعالی وجود ندارد." });
            }
            s.recorder_active = false;
            s.recorder_finalizing = true;
            s.recorder_start = None;
            (s.recorder_pid.take(), std::mem::take(&mut s.recorder_prefix), std::mem::take(&mut s.recorder_files))
        };

        if let Ok(mut h) = self.hub.lock() {
            h.remove_subscriber("__recorder__");
        }
        if let Some(pid) = pid_opt {
            std::thread::sleep(Duration::from_millis(350));
            kill_tree(pid);
        }

        let to_convert = if known_files.is_empty() {
            collect_split_mkv_files(&self.paths.recordings_dir, &prefix)
        } else {
            known_files
        };

        let converted = if let Some(ff) = self.paths.find_ffmpeg() {
            finalize_mkv_list_to_mp4(&ff, &self.paths.recordings_dir, to_convert)
        } else {
            Vec::new()
        };

        {
            let mut s = self.state.lock().unwrap();
            s.recorder_finalizing = false;
        }

        if converted.is_empty() {
            return json!({ "ok": false, "status": 500, "message": "حجم ضبط بسیار کوتاه بود و فایلی ذخیره نشد." });
        }
        json!({ "ok": true, "filename": converted[0], "files": converted, "message": "ضبط ایمن نهایی و به MP4 تبدیل شد." })
    }

    pub fn save_replay_buffer(&self, seconds: u64) -> Value {
        let Some(ff) = self.paths.find_ffmpeg() else {
            return json!({ "ok": false, "status": 500, "message": "FFmpeg یافت نشد." });
        };
        let bytes_opt = {
            let Ok(h) = self.hub.lock() else {
                return json!({ "ok": false, "status": 500, "message": "خطا در دسترسی به بافر Replay." });
            };
            h.collect_replay_bytes(seconds)
        };
        let Some(bytes) = bytes_opt else {
            return json!({ "ok": false, "status": 400, "message": "هنوز محتوای کافی در بافر Replay ذخیره نشده است." });
        };
        let res = save_replay_bytes_to_mp4(&bytes, seconds, &self.paths.recordings_dir, &ff);
        if val_bool(&res, "ok", false) {
            append_log(&format!("[Replay] کلیپ {} ثانیه اخیر ذخیره شد: {}", seconds, val_str(&res, "filename", "")));
        }
        res
    }

    pub async fn switch_scene(self: &Arc<Self>, scene: String, cfg: Option<Value>, transition: &str) -> Value {
        let (active, merged_opt) = {
            let mut s = self.state.lock().unwrap();
            s.current_scene = scene.clone();
            if s.session_active {
                let mut base = s.active_config.clone().unwrap_or(json!({}));
                if let Some(Value::Object(map)) = cfg {
                    if let Some(obj) = base.as_object_mut() {
                        for (k, v) in map { obj.insert(k, v); }
                    }
                }
                (true, Some(base))
            } else {
                (false, None)
            }
        };

        append_log(&format!("[سیستم] سوییچ به سکانس: {}", scene));
        if active {
            if let Some(merged) = merged_opt {
                if let Ok(prepared) = self.prepare_input_config(&merged).await {
                    self.hydrate_audio_state(&prepared);
                    {
                        let mut s = self.state.lock().unwrap();
                        s.active_config = Some(prepared.clone());
                    }
                    let fade = transition == "fade";
                    if self.spawn_live_encoder_producer(prepared, fade).await.is_ok() {
                        return json!({
                            "currentScene": scene,
                            "appliedLive": true,
                            "message": if fade {
                                format!("سکانس «{}» با ترنزیشن نرم Fade روی آنتن رفت.", scene)
                            } else {
                                format!("سکانس «{}» روی پخش زنده اعمال شد.", scene)
                            }
                        });
                    }
                }
            }
        }
        json!({ "currentScene": scene, "appliedLive": false, "message": format!("سکانس فعال به «{}» تغییر یافت.", scene) })
    }

    pub fn stop_telewebion_preview(&self) -> Value {
        let pid_opt = self.state.lock().unwrap().preview_pid.take();
        if let Some(pid) = pid_opt {
            kill_tree(pid);
        }
        if !self.state.lock().unwrap().session_active {
            self.paths.clean_preview_files();
        }
        json!({ "ok": true, "message": "پیش‌نمایش تلوبیون متوقف شد." })
    }

    pub async fn start_telewebion_preview(&self, body: Value) -> Value {
        if self.state.lock().unwrap().session_active {
            return json!({ "ok": false, "status": 400, "message": "استریم لایو در حال پخش است؛ خروجی نهایی هم‌اکنون در مانیتور نمایش داده می‌شود." });
        }
        let Some(ffmpeg) = self.paths.find_ffmpeg() else {
            return json!({ "ok": false, "status": 500, "message": "FFmpeg یافت نشد." });
        };
        self.stop_telewebion_preview();

        let input = val_str(&body, "input", "");
        let quality = val_str(&body, "quality", "720p");
        let remove_logo = val_bool(&body, "removeLogo", true);
        let resolved = resolve_telewebion_stream(&input, &quality).await;
        if !val_bool(&resolved, "ok", false) {
            return resolved;
        }

        self.paths.clean_preview_files();
        let src_w = val_i64(&resolved["selectedVariant"], "width", 0);
        let src_h = val_i64(&resolved["selectedVariant"], "height", 0);
        let (stages, out_lbl) = build_logo_removal_stages(
            &self.paths, true, remove_logo, body.get("logoRect"), body.get("delogoZones"),
            src_w, src_h, "[0:v]", "pv",
        );
        let mut fparts = stages;
        fparts.push(format!("{}setsar=1[pv_out]", out_lbl));

        let url = val_str(&resolved["selectedVariant"], "url", "");
        let Ok(mut child) = Command::new(&ffmpeg)
            .args([
                "-hide_banner", "-y", "-loglevel", "error",
                "-readrate", "1.0", "-readrate_initial_burst", "1.0", "-readrate_catchup", "1.05",
                "-user_agent", TELEWEBION_USER_AGENT,
                "-headers", TELEWEBION_FFMPEG_HEADERS,
                "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5",
                "-rw_timeout", "15000000", "-http_persistent", "0",
                "-live_start_index", "-3", "-allowed_extensions", "ALL",
                "-fflags", "+genpts+discardcorrupt", "-err_detect", "ignore_err",
                "-i", &url,
                "-filter_complex", &fparts.join(";"),
                "-map", "[pv_out]", "-map", "0:a?",
                "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p",
                "-r", "25", "-crf", "24", "-maxrate", "2000k", "-bufsize", "4000k", "-g", "25",
                "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-ac", "2",
                "-f", "hls", "-hls_time", "1", "-hls_list_size", "6",
                "-hls_flags", "delete_segments+temp_file",
                "-hls_segment_filename", "preview/stream%03d.ts", "preview/stream.m3u8",
            ])
            .current_dir(&self.paths.data_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return json!({ "ok": false, "status": 500, "message": "خطا در اجرای پیش‌نمایش تلوبیون." });
        };

        let pid = child.id();
        self.state.lock().unwrap().preview_pid = Some(pid);
        std::thread::spawn(move || { let _ = child.wait(); });

        let manifest = self.paths.preview_dir.join("stream.m3u8");
        for _ in 0..45 {
            if manifest.exists() { break; }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }

        json!({
            "ok": true,
            "previewUrl": "/preview/stream.m3u8",
            "channelName": resolved["channelName"],
            "quality": resolved["selectedVariant"]["key"],
            "resolution": resolved["selectedVariant"]["resolution"],
            "removeLogo": remove_logo
        })
    }

    pub async fn build_custom_zone_mask(&self, body: Value) -> Value {
        let raw_id = val_str(&body, "zoneId", "");
        let safe_id: String = raw_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
        if safe_id.is_empty() {
            return json!({ "ok": false, "status": 400, "message": "شناسه ناحیه نامعتبر است." });
        }
        let Some(ffmpeg) = self.paths.find_ffmpeg() else {
            return json!({ "ok": false, "status": 500, "message": "FFmpeg یافت نشد." });
        };
        let input = val_str(&body, "input", "");
        let quality = val_str(&body, "quality", "720p");
        let resolved = resolve_telewebion_stream(&input, &quality).await;
        if !val_bool(&resolved, "ok", false) {
            return resolved;
        }

        let src_w = val_i64(&resolved["selectedVariant"], "width", 0);
        let src_h = val_i64(&resolved["selectedVariant"], "height", 0);
        if src_w < 64 || src_h < 64 {
            return json!({ "ok": false, "status": 400, "message": "ابعاد ویدیو برای ساخت ماسک نامشخص است." });
        }

        let custom_dir = self.paths.data_dir.join("assets").join("custom_masks");
        let _ = fs::create_dir_all(&custom_dir);

        let xp = (val_f64(&body, "xPct", 2.0) / 100.0).clamp(0.002, 0.95);
        let yp = (val_f64(&body, "yPct", 3.0) / 100.0).clamp(0.002, 0.95);
        let wp = (val_f64(&body, "wPct", 12.0) / 100.0).clamp(0.02, 0.99);
        let hp = (val_f64(&body, "hPct", 12.0) / 100.0).clamp(0.02, 0.6);
        let thresh = val_i64(&body, "threshold", 185).clamp(60, 245);

        let x1 = ((src_w as f64) * xp).round().max(1.0) as i64;
        let y1 = ((src_h as f64) * yp).round().max(1.0) as i64;
        let x2 = ((src_w as f64) * (xp + wp)).round().min((src_w - 2) as f64) as i64;
        let y2 = ((src_h as f64) * (yp + hp)).round().min((src_h - 2) as f64) as i64;

        let mask_name = format!("zone_{}_{}x{}.png", safe_id, src_w, src_h);
        let mask_abs = custom_dir.join(&mask_name);
        let filter_expr = format!(
            "format=gray,geq=lum='if(between(X,{},{})*between(Y,{},{})*gt(lum(X,Y),{}),255,0)',dilation",
            x1, x2, y1, y2, thresh
        );
        let url = val_str(&resolved["selectedVariant"], "url", "");

        let out = tokio::task::spawn_blocking(move || {
            Command::new(&ffmpeg)
                .args([
                    "-hide_banner", "-y", "-loglevel", "error",
                    "-user_agent", TELEWEBION_USER_AGENT,
                    "-headers", TELEWEBION_FFMPEG_HEADERS,
                    "-live_start_index", "-1",
                    "-i", &url,
                    "-vf", &filter_expr,
                    "-frames:v", "1",
                    &mask_abs.to_string_lossy(),
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
        })
        .await;

        let ok = matches!(out, Ok(Ok(o)) if o.status.success()) && custom_dir.join(&mask_name).exists();
        if !ok {
            return json!({ "ok": false, "status": 500, "message": "خطا در اسکن ماسک لوگو." });
        }

        json!({
            "ok": true,
            "zoneId": safe_id,
            "maskFile": mask_name,
            "width": src_w,
            "height": src_h,
            "resolution": format!("{}x{}", src_w, src_h),
            "message": format!("ماسک دقیق ناحیه با موفقیت ساخته شد ({}x{}).", src_w, src_h)
        })
    }

    pub fn cleanup_on_exit(&self) {
        self.stop_telewebion_preview();
        let _ = self.stop_stream();
    }
}
