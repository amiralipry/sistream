use chrono::{DateTime, Utc};
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

const RETENTION_SECS: u64 = 72 * 3600;

#[derive(Clone, Debug, Serialize)]
pub struct RecordingItem {
    pub filename: String,
    #[serde(rename = "sizeBytes")]
    pub size_bytes: u64,
    #[serde(rename = "sizeMb")]
    pub size_mb: String,
    #[serde(rename = "sizeFormatted")]
    pub size_formatted: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    pub mtime: String,
    pub url: String,
}

pub fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 B".to_string();
    }
    const K: f64 = 1024.0;
    let sizes = ["B", "KB", "MB", "GB"];
    let i = ((bytes as f64).log(K).floor() as usize).min(sizes.len() - 1);
    let val = (bytes as f64) / K.powi(i as i32);
    if i == 0 {
        format!("{} {}", bytes, sizes[i])
    } else {
        format!("{:.2} {}", val, sizes[i])
    }
}

pub fn clean_old_recordings(recordings_dir: &Path) {
    let now = SystemTime::now();
    let entries = match fs::read_dir(recordings_dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let lower_name = name.to_lowercase();
        if !lower_name.ends_with(".mp4") && !lower_name.ends_with(".mkv") && !lower_name.ends_with(".ts") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if let Ok(modified) = meta.modified() {
                if let Ok(age) = now.duration_since(modified) {
                    if age > Duration::from_secs(RETENTION_SECS) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
        }
    }
}

pub fn list_recordings(recordings_dir: &Path) -> Vec<RecordingItem> {
    clean_old_recordings(recordings_dir);
    let mut items: Vec<(SystemTime, RecordingItem)> = Vec::new();
    let entries = match fs::read_dir(recordings_dir) {
        Ok(e) => e,
        Err(_) => return Vec::new(),
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if name.starts_with('.') || (!lower.ends_with(".mp4") && !lower.ends_with(".flv") && !lower.ends_with(".mkv")) {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) if m.is_file() => m,
            _ => continue,
        };
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let dt: DateTime<Utc> = modified.into();
        let size = meta.len();
        items.push((
            modified,
            RecordingItem {
                size_bytes: size,
                size_mb: format!("{:.2}", (size as f64) / 1_048_576.0),
                size_formatted: format_bytes(size),
                created_at: dt.to_rfc3339(),
                mtime: dt.to_rfc3339(),
                url: format!("/recordings/{}", name),
                filename: name,
            },
        ));
    }
    items.sort_by(|a, b| b.0.cmp(&a.0));
    items.into_iter().map(|(_, item)| item).collect()
}
