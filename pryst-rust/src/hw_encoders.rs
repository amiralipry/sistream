use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug, Serialize)]
pub struct EncoderInfo {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub vendor: String,
    pub available: bool,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct CaptureDevices {
    pub video: Vec<String>,
    pub audio: Vec<String>,
    #[serde(rename = "hasDesktop")]
    pub has_desktop: bool,
}

static CACHED_ENCODERS: Lazy<Mutex<Option<(PathBuf, Vec<EncoderInfo>)>>> = Lazy::new(|| Mutex::new(None));

fn test_encoder(ffmpeg: &Path, encoder_id: &str) -> (bool, String) {
    let pix_fmt = if encoder_id == "h264_qsv" { "nv12" } else { "yuv420p" };
    let out = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=320x240:d=0.15:r=25",
            "-c:v",
            encoder_id,
            "-pix_fmt",
            pix_fmt,
            "-f",
            "null",
            "-",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match out {
        Ok(o) if o.status.success() => (true, String::new()),
        Ok(o) => {
            let stderr = String::from_utf8_lossy(&o.stderr);
            let line = stderr
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .unwrap_or("Unavailable");
            (false, line.chars().take(140).collect())
        }
        Err(e) => (false, e.to_string()),
    }
}

pub fn detect_hardware_encoders(ffmpeg: Option<&Path>) -> Vec<EncoderInfo> {
    let Some(ff) = ffmpeg else {
        return vec![EncoderInfo {
            id: "libx264".into(),
            label: "CPU (x264)".into(),
            kind: "cpu".into(),
            vendor: "cpu".into(),
            available: false,
            reason: "FFmpeg not found".into(),
        }];
    };

    if let Ok(guard) = CACHED_ENCODERS.lock() {
        if let Some((ref cached_path, ref list)) = *guard {
            if cached_path == ff {
                return list.clone();
            }
        }
    }

    let candidates = [
        ("h264_nvenc", "NVIDIA NVENC", "nvidia"),
        ("h264_qsv", "Intel Quick Sync (QSV)", "intel"),
        ("h264_amf", "AMD AMF", "amd"),
    ];

    let mut list = Vec::new();
    for (id, label, vendor) in candidates {
        let (available, reason) = test_encoder(ff, id);
        list.push(EncoderInfo {
            id: id.into(),
            label: label.into(),
            kind: "gpu".into(),
            vendor: vendor.into(),
            available,
            reason,
        });
    }
    list.push(EncoderInfo {
        id: "libx264".into(),
        label: "CPU (x264)".into(),
        kind: "cpu".into(),
        vendor: "cpu".into(),
        available: true,
        reason: String::new(),
    });

    if let Ok(mut guard) = CACHED_ENCODERS.lock() {
        *guard = Some((ff.to_path_buf(), list.clone()));
    }
    list
}

pub fn resolve_best_encoder(ffmpeg: Option<&Path>, requested: &str) -> (String, String, Option<String>) {
    let encoders = detect_hardware_encoders(ffmpeg);
    let req = requested.trim().to_lowercase();

    if !req.is_empty() && req != "auto" {
        if let Some(found) = encoders.iter().find(|e| e.id == req && e.available) {
            return (found.id.clone(), found.label.clone(), None);
        }
        if let Some(fb) = encoders.iter().find(|e| e.available) {
            return (fb.id.clone(), fb.label.clone(), Some(req));
        }
        return ("libx264".into(), "CPU (x264)".into(), Some(req));
    }

    for pref in ["h264_nvenc", "h264_qsv", "h264_amf", "libx264"] {
        if let Some(found) = encoders.iter().find(|e| e.id == pref && e.available) {
            return (found.id.clone(), found.label.clone(), None);
        }
    }
    ("libx264".into(), "CPU (x264)".into(), None)
}

pub fn build_video_codec_args(
    encoder: &str,
    bitrate: i64,
    fps: i64,
    low_bandwidth: bool,
    crf: i64,
    preset: &str,
    width: i64,
    height: i64,
    strict_instagram: bool,
) -> Vec<String> {
    let safe_fps = if strict_instagram { fps.min(30) } else { fps }.max(15);
    let gop = (safe_fps * 2).max(25);
    let safe_bit = if strict_instagram {
        bitrate.clamp(400, 2800)
    } else {
        bitrate.max(250)
    };
    let use_vbr = low_bandwidth && !strict_instagram;

    match encoder {
        "h264_qsv" => {
            let qsv_preset = match preset {
                "faster" => "faster",
                "fast" => "fast",
                "medium" => "medium",
                _ => "veryfast",
            };
            let buf_mult = if strict_instagram { 1.25 } else { 2.0 };
            let mut args = vec![
                "-c:v".into(), "h264_qsv".into(),
                "-preset".into(), qsv_preset.into(),
                "-profile:v".into(), if strict_instagram { "main" } else { "high" }.into(),
                "-pix_fmt".into(), "nv12".into(),
                "-r".into(), safe_fps.to_string(),
                "-g".into(), gop.to_string(),
                "-keyint_min".into(), gop.to_string(),
                "-bf".into(), if strict_instagram { "0" } else { "2" }.into(),
                "-b:v".into(), format!("{}k", safe_bit),
                "-maxrate".into(), format!("{}k", safe_bit),
                "-bufsize".into(), format!("{}k", ((safe_bit as f64) * buf_mult).round() as i64),
            ];
            if use_vbr {
                args.extend([
                    "-global_quality".into(), crf.clamp(18, 36).to_string(),
                    "-look_ahead".into(), "0".into(),
                ]);
            }
            args
        }
        "h264_nvenc" => {
            let nv_preset = match preset {
                "ultrafast" => "p1",
                "superfast" => "p2",
                "veryfast" => "p3",
                "medium" => "p5",
                _ => "p4",
            };
            let mut args = vec![
                "-c:v".into(), "h264_nvenc".into(),
                "-preset".into(), nv_preset.into(),
                "-tune".into(), "ll".into(),
                "-profile:v".into(), if strict_instagram { "main" } else { "high" }.into(),
                "-pix_fmt".into(), "yuv420p".into(),
                "-r".into(), safe_fps.to_string(),
                "-g".into(), gop.to_string(),
                "-keyint_min".into(), gop.to_string(),
                "-no-scenecut".into(), "1".into(),
                "-bf".into(), if strict_instagram { "0" } else { "2" }.into(),
            ];
            if use_vbr {
                args.extend([
                    "-rc".into(), "vbr".into(),
                    "-cq".into(), crf.clamp(18, 36).to_string(),
                    "-b:v".into(), "0".into(),
                    "-maxrate".into(), format!("{}k", safe_bit),
                    "-bufsize".into(), format!("{}k", ((safe_bit as f64) * 2.2).round() as i64),
                ]);
            } else {
                let buf_mult = if strict_instagram { 1.25 } else { 2.0 };
                args.extend([
                    "-rc".into(), "cbr".into(),
                    "-b:v".into(), format!("{}k", safe_bit),
                    "-maxrate".into(), format!("{}k", safe_bit),
                    "-bufsize".into(), format!("{}k", ((safe_bit as f64) * buf_mult).round() as i64),
                ]);
            }
            args
        }
        "h264_amf" => {
            let buf_mult = if strict_instagram { 1.25 } else { 2.0 };
            let rc = if strict_instagram {
                "cbr"
            } else if use_vbr {
                "vbr_latency"
            } else {
                "cbr"
            };
            vec![
                "-c:v".into(), "h264_amf".into(),
                "-usage".into(), "lowlatency".into(),
                "-profile:v".into(), if strict_instagram { "main" } else { "high" }.into(),
                "-pix_fmt".into(), "yuv420p".into(),
                "-r".into(), safe_fps.to_string(),
                "-g".into(), gop.to_string(),
                "-bf".into(), "0".into(),
                "-rc".into(), rc.into(),
                "-b:v".into(), format!("{}k", safe_bit),
                "-maxrate".into(), format!("{}k", safe_bit),
                "-bufsize".into(), format!("{}k", ((safe_bit as f64) * buf_mult).round() as i64),
            ]
        }
        _ => {
            if strict_instagram {
                let ig_level = if width <= 720 && height <= 1280 { "3.1" } else { "4.0" };
                let ig_preset = if preset == "medium" { "fast" } else { preset };
                vec![
                    "-c:v".into(), "libx264".into(),
                    "-profile:v".into(), "main".into(),
                    "-level".into(), ig_level.into(),
                    "-preset".into(), ig_preset.into(),
                    "-pix_fmt".into(), "yuv420p".into(),
                    "-fps_mode".into(), "cfr".into(),
                    "-r".into(), safe_fps.to_string(),
                    "-b:v".into(), format!("{}k", safe_bit),
                    "-minrate".into(), format!("{}k", ((safe_bit as f64) * 0.8).round() as i64),
                    "-maxrate".into(), format!("{}k", safe_bit),
                    "-bufsize".into(), format!("{}k", ((safe_bit as f64) * 1.25).round() as i64),
                    "-bf".into(), "0".into(),
                    "-g".into(), gop.to_string(),
                    "-keyint_min".into(), gop.to_string(),
                    "-sc_threshold".into(), "0".into(),
                    "-x264-params".into(), format!("force-cfr=1:keyint={}:min-keyint={}:scenecut=0:bframes=0", gop, gop),
                ]
            } else if use_vbr {
                let refs = if preset == "medium" { "3" } else { "2" };
                vec![
                    "-c:v".into(), "libx264".into(),
                    "-profile:v".into(), "high".into(),
                    "-level".into(), "4.0".into(),
                    "-preset".into(), preset.into(),
                    "-pix_fmt".into(), "yuv420p".into(),
                    "-r".into(), safe_fps.to_string(),
                    "-crf".into(), crf.clamp(18, 34).to_string(),
                    "-maxrate".into(), format!("{}k", safe_bit),
                    "-bufsize".into(), format!("{}k", ((safe_bit as f64) * 2.5).round() as i64),
                    "-bf".into(), "2".into(),
                    "-refs".into(), refs.into(),
                    "-g".into(), gop.to_string(),
                    "-keyint_min".into(), gop.to_string(),
                    "-sc_threshold".into(), "0".into(),
                    "-x264-params".into(), format!("aq-mode=3:aq-strength=0.9:rc-lookahead=30:keyint={}:min-keyint={}:scenecut=0", gop, gop),
                ]
            } else {
                vec![
                    "-c:v".into(), "libx264".into(),
                    "-preset".into(), preset.into(),
                    "-tune".into(), "zerolatency".into(),
                    "-pix_fmt".into(), "yuv420p".into(),
                    "-r".into(), safe_fps.to_string(),
                    "-b:v".into(), format!("{}k", safe_bit),
                    "-maxrate".into(), format!("{}k", safe_bit),
                    "-bufsize".into(), format!("{}k", safe_bit * 2),
                    "-g".into(), gop.to_string(),
                ]
            }
        }
    }
}

pub fn list_capture_devices(ffmpeg: Option<&Path>) -> CaptureDevices {
    let mut res = CaptureDevices {
        video: Vec::new(),
        audio: Vec::new(),
        has_desktop: cfg!(windows),
    };
    let Some(ff) = ffmpeg else { return res; };

    let out = Command::new(ff)
        .args(["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let Ok(o) = out else { return res; };
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&o.stdout),
        String::from_utf8_lossy(&o.stderr)
    );

    static RE_DEV: Lazy<Regex> = Lazy::new(|| Regex::new(r#""([^"]+)"\s+\((video|audio)\)"#).unwrap());
    for line in text.lines() {
        if let Some(c) = RE_DEV.captures(line) {
            let name = c[1].to_string();
            let kind = c[2].to_lowercase();
            if kind == "video" && !res.video.contains(&name) {
                res.video.push(name);
            } else if kind == "audio" && !res.audio.contains(&name) {
                res.audio.push(name);
            }
        }
    }
    res
}
