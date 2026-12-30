use chrono::Local;
use once_cell::sync::Lazy;
use std::collections::VecDeque;
use std::sync::Mutex;

const MAX_LOG_LINES: usize = 300;
static LOG_BUFFER: Lazy<Mutex<VecDeque<String>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES)));

pub fn append_log(line: &str) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }
    let time_str = Local::now().format("%H:%M:%S").to_string();
    let entry = format!("[{}] {}", time_str, trimmed);
    if let Ok(mut buf) = LOG_BUFFER.lock() {
        if buf.len() >= MAX_LOG_LINES {
            buf.pop_front();
        }
        buf.push_back(entry);
    }
}

pub fn append_raw_divider() {
    if let Ok(mut buf) = LOG_BUFFER.lock() {
        if buf.len() >= MAX_LOG_LINES {
            buf.pop_front();
        }
        buf.push_back("----------------------------------------".to_string());
    }
}

pub fn get_recent_logs(limit: usize) -> Vec<String> {
    if let Ok(buf) = LOG_BUFFER.lock() {
        let len = buf.len();
        let skip = len.saturating_sub(limit);
        return buf.iter().skip(skip).cloned().collect();
    }
    Vec::new()
}
