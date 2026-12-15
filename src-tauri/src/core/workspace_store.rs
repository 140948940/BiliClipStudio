use crate::core::danmaku_ass::detect_sidecar_danmaku_xml;
use crate::core::local_server::{needs_browser_mp4_remux, preview_cache_mp4_path};
use crate::models::schema::{ClipAsset, LiveRoomCard, LiveRoomStatus};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// 持久化到本地工作目录的直播间与切片工作区快照。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWorkspaceState {
    #[serde(default)]
    pub rooms: Vec<LiveRoomCard>,
    #[serde(default)]
    pub clips: Vec<ClipAsset>,
}

fn percent_encode_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.as_bytes() {
        let is_unreserved =
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(char::from(*byte));
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// 查找旧安装目录旁遗留的 `biliclip-recordings` 目录（供覆盖升级无感迁移登录态与切片）。
pub fn find_legacy_work_root(current_work_root: &Path) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let legacy = exe_dir.join("biliclip-recordings");
    if legacy.is_dir() && legacy != current_work_root {
        return Some(legacy);
    }
    None
}

/// 将当前直播间列表与切片列表原子化保存至 `<work_root>/workspace_state.json`。
pub fn save_workspace_state(
    state_file: &Path,
    rooms: &[LiveRoomCard],
    clips: &[ClipAsset],
) -> anyhow::Result<()> {
    if let Some(parent) = state_file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let sanitized_rooms: Vec<LiveRoomCard> = rooms
        .iter()
        .map(|r| {
            let mut copy = r.clone();
            if copy.status == LiveRoomStatus::Recording {
                copy.status = LiveRoomStatus::Live;
            }
            copy.recording_task_id = None;
            copy.timeshift_hls_url = None;
            copy
        })
        .collect();
    let payload = PersistedWorkspaceState {
        rooms: sanitized_rooms,
        clips: clips.to_vec(),
    };
    let tmp_file = state_file.with_extension("json.tmp");
    std::fs::write(&tmp_file, serde_json::to_string_pretty(&payload)?)?;
    let _ = std::fs::rename(&tmp_file, state_file).or_else(|_| {
        std::fs::write(state_file, serde_json::to_string_pretty(&payload)?)?;
        let _ = std::fs::remove_file(&tmp_file);
        Ok::<(), std::io::Error>(())
    });
    Ok(())
}

/// 启动时加载本地持久化的直播间与切片，并自动发现磁盘 `clips/` 中已有的 MP4 切片且重建当前端口对应的 `streamUrl`。
pub fn load_workspace_state(
    state_file: &Path,
    clips_root: &Path,
    local_media: &Arc<Mutex<HashMap<String, PathBuf>>>,
    base_url: &str,
) -> PersistedWorkspaceState {
    let mut loaded: PersistedWorkspaceState = std::fs::read_to_string(state_file)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    // 若新工作目录尚无记录，尝试从旧安装目录 `biliclip-recordings/workspace_state.json` 迁移
    if loaded.rooms.is_empty() && loaded.clips.is_empty() {
        if let Some(work_root) = state_file.parent() {
            if let Some(legacy_root) = find_legacy_work_root(work_root) {
                let legacy_state = legacy_root.join("workspace_state.json");
                if let Ok(raw) = std::fs::read_to_string(&legacy_state) {
                    if let Ok(parsed) = serde_json::from_str::<PersistedWorkspaceState>(&raw) {
                        loaded = parsed;
                    }
                }
            }
        }
    }

    for room in &mut loaded.rooms {
        if room.status == LiveRoomStatus::Recording {
            room.status = LiveRoomStatus::Live;
        }
        room.recording_task_id = None;
        room.timeshift_hls_url = None;
        room.bitrate_kbps = 0;
    }

    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut valid_clips: Vec<ClipAsset> = Vec::new();
    for mut clip in loaded.clips {
        let p = PathBuf::from(&clip.video_path);
        if !p.is_file() {
            continue;
        }
        let norm_key = p.to_string_lossy().to_ascii_lowercase();
        if !seen_paths.insert(norm_key) {
            continue;
        }
        clip.stream_url = build_stream_url_for_path(&p, clips_root, local_media, base_url);
        if clip.danmaku_xml_path.is_none() {
            clip.danmaku_xml_path =
                detect_sidecar_danmaku_xml(&p).map(|xp| xp.to_string_lossy().to_string());
        }
        valid_clips.push(clip);
    }

    // 自动扫描当前工作区与旧安装目录 `clips/` 中已有但尚未登记的 MP4 切片文件
    let mut clip_scan_dirs = vec![clips_root.to_path_buf()];
    if let Some(work_root) = state_file.parent() {
        if let Some(legacy_root) = find_legacy_work_root(work_root) {
            let legacy_clips = legacy_root.join("clips");
            if legacy_clips.is_dir() {
                clip_scan_dirs.push(legacy_clips);
            }
        }
    }

    for dir in clip_scan_dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let is_mp4 = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("mp4"))
                .unwrap_or(false);
            if !is_mp4 {
                continue;
            }
            let norm_key = path.to_string_lossy().to_ascii_lowercase();
            if !seen_paths.insert(norm_key) {
                continue;
            }
            let title = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("本地切片")
                .to_string();
            let stream_url = build_stream_url_for_path(&path, clips_root, local_media, base_url);
            valid_clips.push(ClipAsset {
                clip_id: format!("disk-{}", uuid::Uuid::new_v4().simple()),
                title,
                room_id: Some(0),
                video_path: path.to_string_lossy().to_string(),
                stream_url,
                duration_sec: 10.0,
                width: 1920,
                height: 1080,
                fps: 60.0,
                has_subtitles: false,
                danmaku_xml_path: detect_sidecar_danmaku_xml(&path)
                    .map(|xp| xp.to_string_lossy().to_string()),
                created_at: chrono::Utc::now().to_rfc3339(),
            });
        }
    }

    PersistedWorkspaceState {
        rooms: loaded.rooms,
        clips: valid_clips,
    }
}

/// 根据文件是否位于当前 `clips_root` 内，生成基于最新动态端口的可播放 URL。
pub fn build_stream_url_for_path(
    path: &Path,
    clips_root: &Path,
    local_media: &Arc<Mutex<HashMap<String, PathBuf>>>,
    base_url: &str,
) -> String {
    if path.parent() == Some(clips_root) {
        if let Some(fname) = path.file_name().and_then(|n| n.to_str()) {
            return format!("{base_url}/clips/{}", percent_encode_segment(fname));
        }
    }
    let serve_path = if needs_browser_mp4_remux(path) {
        let cache_dir = clips_root
            .parent()
            .unwrap_or(clips_root)
            .join("preview_cache");
        let cached = preview_cache_mp4_path(path, &cache_dir);
        if std::fs::metadata(&cached).map(|m| m.len() > 4096).unwrap_or(false) {
            cached
        } else {
            path.to_path_buf()
        }
    } else {
        path.to_path_buf()
    };
    let token = format!("local-{}", uuid::Uuid::new_v4().simple());
    if let Ok(mut guard) = local_media.lock() {
        guard.insert(token.clone(), serve_path);
    }
    format!("{base_url}/media/{token}")
}

/// 规范化用户输入的输出目录路径（剔除首尾空格与引号，并修正 Windows 盘符如 `D:` -> `D:\`）。
pub fn normalize_user_dir_path(raw: &str) -> Option<PathBuf> {
    let cleaned = raw.trim().trim_matches('"').trim_matches('\'').trim();
    if cleaned.is_empty() {
        return None;
    }
    #[cfg(target_os = "windows")]
    {
        let bytes = cleaned.as_bytes();
        if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return Some(PathBuf::from(format!("{cleaned}\\")));
        }
    }
    Some(PathBuf::from(cleaned))
}

/// 去除 Windows `\\?\` 扩展路径前缀并规范分隔符，便于传给 `explorer.exe /select`。
pub fn format_path_for_explorer(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
        stripped.replace('/', "\\")
    }
    #[cfg(not(target_os = "windows"))]
    {
        raw
    }
}

/// 在系统文件管理器（Windows Explorer / macOS Finder / Linux xdg-open）中打开并高亮选中目标文件或目录。
pub fn reveal_path_in_file_manager(raw_path: &str) -> anyhow::Result<()> {
    let trimmed = raw_path.trim().trim_matches('"').trim_matches('\'').trim();
    if trimmed.is_empty() {
        anyhow::bail!("目标路径为空，无法打开资源管理器");
    }
    let path = PathBuf::from(trimmed);
    let target = if path.exists() {
        path
    } else if let Some(parent) = path.parent().filter(|p| p.is_dir()) {
        parent.to_path_buf()
    } else {
        anyhow::bail!("文件或目录不存在: {}", path.display());
    };

    let resolved = std::fs::canonicalize(&target).unwrap_or(target);
    let display_path = format_path_for_explorer(&resolved);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer.exe");
        if resolved.is_file() {
            cmd.raw_arg(format!("/select,\"{display_path}\""));
        } else {
            cmd.arg(&display_path);
        }
        cmd.spawn()
            .map_err(|e| anyhow::anyhow!("启动 Windows 资源管理器失败: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if resolved.is_file() {
            cmd.arg("-R").arg(&display_path);
        } else {
            cmd.arg(&display_path);
        }
        cmd.spawn()
            .map_err(|e| anyhow::anyhow!("启动 Finder 失败: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let open_dir = if resolved.is_file() {
            resolved
                .parent()
                .map(format_path_for_explorer)
                .unwrap_or(display_path)
        } else {
            display_path
        };
        std::process::Command::new("xdg-open")
            .arg(&open_dir)
            .spawn()
            .map_err(|e| anyhow::anyhow!("启动系统文件管理器失败: {e}"))?;
        Ok(())
    }
}
