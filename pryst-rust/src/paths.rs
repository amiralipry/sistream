use std::env;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub exe_dir: PathBuf,
    pub data_dir: PathBuf,
    pub preview_dir: PathBuf,
    pub preview_rel_prefix: String,
    pub uploads_dir: PathBuf,
    pub recordings_dir: PathBuf,
    pub masks_dir: PathBuf,
}

impl AppPaths {
    pub fn init() -> Self {
        let exe_dir = env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

        let data_dir = if let Ok(custom) = env::var("PRYST_DATA_DIR") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                PathBuf::from(trimmed)
            } else {
                exe_dir.join("data")
            }
        } else if exe_dir.join("portable.flag").exists() {
            exe_dir.join("data")
        } else if let Ok(local_app) = env::var("LOCALAPPDATA") {
            PathBuf::from(local_app).join("PrySt").join("data")
        } else {
            exe_dir.join("data")
        };

        let preview_dir = data_dir.join("preview");
        let uploads_dir = data_dir.join("uploads");
        let recordings_dir = data_dir.join("recordings");
        let masks_dir = data_dir.join("masks");

        for dir in [&data_dir, &preview_dir, &uploads_dir, &recordings_dir, &masks_dir] {
            let _ = fs::create_dir_all(dir);
        }

        Self {
            exe_dir,
            data_dir,
            preview_dir,
            preview_rel_prefix: "preview".to_string(),
            uploads_dir,
            recordings_dir,
            masks_dir,
        }
    }

    pub fn clean_preview_files(&self) {
        if let Ok(entries) = fs::read_dir(&self.preview_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.ends_with(".m3u8") || name.ends_with(".ts") || name.ends_with(".tmp") {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }

    pub fn find_ffmpeg(&self) -> Option<PathBuf> {
        self.find_binary("ffmpeg.exe", "FFMPEG_PATH")
    }

    pub fn find_ffprobe(&self) -> Option<PathBuf> {
        if let Ok(p) = env::var("FFPROBE_PATH") {
            let pb = PathBuf::from(p.trim());
            if pb.exists() {
                return Some(pb);
            }
        }
        if let Some(ffmpeg) = self.find_ffmpeg() {
            if let Some(parent) = ffmpeg.parent() {
                let sibling = parent.join("ffprobe.exe");
                if sibling.exists() {
                    return Some(sibling);
                }
            }
        }
        self.find_binary("ffprobe.exe", "FFPROBE_PATH")
    }

    fn find_binary(&self, name: &str, env_var: &str) -> Option<PathBuf> {
        if let Ok(p) = env::var(env_var) {
            let pb = PathBuf::from(p.trim());
            if pb.exists() {
                return Some(pb);
            }
        }

        let bundled_candidates = [
            self.exe_dir.join("ffmpeg").join("bin").join(name),
            self.exe_dir.join("..").join("ffmpeg").join("bin").join(name),
            self.data_dir.join("ffmpeg").join("bin").join(name),
        ];
        for cand in &bundled_candidates {
            if cand.exists() {
                return Some(cand.clone());
            }
        }

        let base = name.trim_end_matches(".exe");
        if let Ok(out) = Command::new("where.exe")
            .arg(base)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Some(first) = text.lines().map(str::trim).find(|l| !l.is_empty()) {
                    let pb = PathBuf::from(first);
                    if pb.exists() {
                        return Some(pb);
                    }
                }
            }
        }

        let mut candidates = vec![
            PathBuf::from(format!(r"C:\ffmpeg\bin\{}", name)),
            PathBuf::from(format!(r"C:\Program Files\ffmpeg\bin\{}", name)),
            PathBuf::from(format!(r"C:\ProgramData\chocolatey\bin\{}", name)),
        ];

        if let Ok(local_app) = env::var("LOCALAPPDATA") {
            let links = PathBuf::from(&local_app).join("Microsoft").join("WinGet").join("Links").join(name);
            if links.exists() {
                return Some(links);
            }
            let pkgs = PathBuf::from(&local_app).join("Microsoft").join("WinGet").join("Packages");
            if let Ok(dirs) = fs::read_dir(&pkgs) {
                for d in dirs.flatten() {
                    let dname = d.file_name().to_string_lossy().to_lowercase();
                    if dname.contains("ffmpeg") {
                        if let Some(found) = search_binary(&d.path(), name, 3) {
                            candidates.insert(0, found);
                        }
                    }
                }
            }
        }

        candidates.into_iter().find(|p| p.exists())
    }
}

fn search_binary(dir: &Path, name: &str, max_depth: usize) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let fname = entry.file_name().to_string_lossy().to_lowercase();
        if path.is_file() && fname == name.to_lowercase() {
            return Some(path);
        }
        if path.is_dir() && max_depth > 0 {
            if let Some(found) = search_binary(&path, name, max_depth - 1) {
                return Some(found);
            }
        }
    }
    None
}
