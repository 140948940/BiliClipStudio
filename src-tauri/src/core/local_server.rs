use crate::core::bili_auth::{
    clear_persisted_bili_auth, generate_bili_qr, load_persisted_bili_auth, logged_out_status,
    persist_bili_auth, poll_bili_qr, verify_bili_cookie,
};
use crate::core::danmaku::{md5_hex, DanmakuRecorder};
use crate::core::danmaku_ass::{
    detect_sidecar_danmaku_xml, inspect_danmaku_xml_file, load_danmaku_xml_overlay_data,
};
use crate::core::ffmpeg::{
    configure_no_window, resolve_ffmpeg_binary, run_lossless_clip, run_multi_variant_export,
};
use crate::core::font_scanner::{find_font_file_by_name, scan_all_system_fonts};
use crate::core::live_recorder::{
    build_recording_file_prefix, build_recording_segment_filename, build_room_recording_dir,
    fetch_bilibili_room_info_with_cookie, prepare_fresh_hls_session,
    record_flv_stream_to_disk_with_options, refresh_subscribed_rooms_status, LiveRecordOptions,
};
use crate::core::task_manager::TaskManager;
use crate::core::workspace_store::{
    build_stream_url_for_path, normalize_user_dir_path, reveal_path_in_file_manager,
};
use crate::models::schema::{
    BiliCookieCheckResult, ClipAsset, IpcErrorPayload, LiveEventsSnapshot, LiveRoomCard,
    LiveRoomStatus, MultiVariantExportRequest, RegisteredLocalMedia, StartRecordingRequest,
    SystemFontItem, TimeshiftClipRequest, TimeshiftClipResult,
};
use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::sync::CancellationToken;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;

/// 本地 `axum` 流媒体、直播录制控制与字体服务的无头运行状态。
pub struct LocalServerState {
    pub base_url: String,
    pub hls_root: PathBuf,
    pub clips_root: PathBuf,
    pub recordings_root: PathBuf,
    pub font_dirs: Vec<PathBuf>,
    pub task_manager: TaskManager,
    pub starting_rooms: Arc<Mutex<HashSet<u64>>>,
    pub http_client: Client,
    pub rooms: Mutex<HashMap<u64, Arc<Mutex<LiveRoomCard>>>>,
    pub room_events: Mutex<HashMap<u64, Arc<Mutex<DanmakuRecorder>>>>,
    pub clips: Mutex<Vec<ClipAsset>>,
    pub local_media: Arc<Mutex<HashMap<String, PathBuf>>>,
    pub bili_cookie: Arc<Mutex<Option<String>>>,
    pub bili_auth_file: PathBuf,
}

impl LocalServerState {
    /// 构造无头本地服务状态。
    pub fn new(
        base_url: String,
        hls_root: PathBuf,
        clips_root: PathBuf,
        recordings_root: PathBuf,
        font_dirs: Vec<PathBuf>,
    ) -> Self {
        let auth_file = recordings_root
            .parent()
            .unwrap_or(&recordings_root)
            .join("bili_auth.dat");
        let (cookie, _) = load_persisted_bili_auth(&auth_file);
        Self::with_shared(
            base_url,
            hls_root,
            clips_root,
            recordings_root,
            font_dirs,
            Arc::new(Mutex::new(HashMap::new())),
            Arc::new(Mutex::new(cookie)),
            auth_file,
        )
    }

    /// 构造与桌面端共享本地媒体表及 B 站登录态的服务状态。
    #[allow(clippy::too_many_arguments)]
    pub fn with_shared(
        base_url: String,
        hls_root: PathBuf,
        clips_root: PathBuf,
        recordings_root: PathBuf,
        font_dirs: Vec<PathBuf>,
        local_media: Arc<Mutex<HashMap<String, PathBuf>>>,
        bili_cookie: Arc<Mutex<Option<String>>>,
        bili_auth_file: PathBuf,
    ) -> Self {
        let _ = std::fs::create_dir_all(&hls_root);
        let _ = std::fs::create_dir_all(&clips_root);
        let _ = std::fs::create_dir_all(&recordings_root);
        Self {
            base_url,
            hls_root,
            clips_root,
            recordings_root,
            font_dirs,
            task_manager: TaskManager::new(),
            starting_rooms: Arc::new(Mutex::new(HashSet::new())),
            http_client: Client::new(),
            rooms: Mutex::new(HashMap::new()),
            room_events: Mutex::new(HashMap::new()),
            clips: Mutex::new(Vec::new()),
            local_media,
            bili_cookie,
            bili_auth_file,
        }
    }

    /// 读取当前已登录 B 站 Cookie。
    pub fn current_cookie(&self) -> Option<String> {
        self.bili_cookie.lock().ok().and_then(|g| g.clone())
    }
}

/// 判断本地视频容器是否需要无损转封装为 MP4 才能在桌面 `<video>`（WebView2/Chromium）中流畅播放与拖拽。
pub fn needs_browser_mp4_remux(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "flv" | "mkv" | "ts" | "avi" | "m2ts")
}

/// 为非浏览器原生容器（如 B 站录播 `.flv`、`.mkv`、`.ts`）计算确定性预览缓存路径。
pub fn preview_cache_mp4_path(input_path: &Path, cache_dir: &Path) -> PathBuf {
    let (len, mtime) = std::fs::metadata(input_path)
        .map(|m| {
            let secs = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (m.len(), secs)
        })
        .unwrap_or((0, 0));
    let key = md5_hex(format!("{}|{}|{}", input_path.to_string_lossy(), len, mtime).as_bytes());
    cache_dir.join(format!("{key}.mp4"))
}

/// 将本地 `.flv`/`.mkv`/`.ts` 录播通过隐藏窗口 FFmpeg 无损秒速转封装（`-c copy -movflags +faststart`）为 `.mp4` 缓存，
/// 彻底解决字幕工作台导入本地录播无法播放或无法拖拽进度条的问题（原 `.flv` 文件保持不变）。
pub async fn ensure_browser_playable_mp4(input_path: &Path, cache_dir: &Path) -> PathBuf {
    if !needs_browser_mp4_remux(input_path) || !input_path.is_file() {
        return input_path.to_path_buf();
    }
    if std::fs::create_dir_all(cache_dir).is_err() {
        return input_path.to_path_buf();
    }
    let cached = preview_cache_mp4_path(input_path, cache_dir);
    if std::fs::metadata(&cached).map(|m| m.len() > 4096).unwrap_or(false) {
        return cached;
    }

    let tmp_out = cached.with_extension("remux.tmp.mp4");
    let ffmpeg = resolve_ffmpeg_binary();
    let run_remux = |audio_codec: &str| {
        let mut cmd = tokio::process::Command::new(&ffmpeg);
        configure_no_window(&mut cmd);
        cmd.kill_on_drop(true);
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &input_path.to_string_lossy(),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "copy",
            "-c:a",
            audio_codec,
            "-movflags",
            "+faststart",
            &tmp_out.to_string_lossy(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
        cmd
    };

    let ok_copy = run_remux("copy")
        .status()
        .await
        .map(|s| s.success())
        .unwrap_or(false);
    let ok = if ok_copy && std::fs::metadata(&tmp_out).map(|m| m.len() > 4096).unwrap_or(false) {
        true
    } else {
        let _ = std::fs::remove_file(&tmp_out);
        run_remux("aac")
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false)
            && std::fs::metadata(&tmp_out).map(|m| m.len() > 4096).unwrap_or(false)
    };

    if ok {
        if std::fs::rename(&tmp_out, &cached).is_ok() {
            return cached;
        }
        if std::fs::copy(&tmp_out, &cached).is_ok() {
            let _ = std::fs::remove_file(&tmp_out);
            return cached;
        }
    }
    let _ = std::fs::remove_file(&tmp_out);
    input_path.to_path_buf()
}

/// 将本地磁盘视频文件注册至本地 HTTP Range 流媒体映射表，供 `<video>` 流畅预览播放。
pub fn register_local_media_path(
    local_media: &Arc<Mutex<HashMap<String, PathBuf>>>,
    base_url: &str,
    video_path: &str,
) -> anyhow::Result<RegisteredLocalMedia> {
    let trimmed = video_path.trim().trim_matches('"').trim_matches('\'');
    let path = PathBuf::from(trimmed);
    register_local_media_with_playable(local_media, base_url, &path, &path)
}

/// 将原始视频路径及其浏览器可播放路径（如 `.flv` 对应的无损 `.mp4` 预览缓存）注册至本地 Range 流媒体服务。
pub fn register_local_media_with_playable(
    local_media: &Arc<Mutex<HashMap<String, PathBuf>>>,
    base_url: &str,
    original_path: &Path,
    playable_path: &Path,
) -> anyhow::Result<RegisteredLocalMedia> {
    if !original_path.is_file() {
        anyhow::bail!("未找到本地视频文件: {}", original_path.display());
    }
    let serve_path = if playable_path.is_file() {
        playable_path.to_path_buf()
    } else {
        original_path.to_path_buf()
    };
    let token = format!("local-{}", uuid::Uuid::new_v4().simple());
    if let Ok(mut guard) = local_media.lock() {
        guard.insert(token.clone(), serve_path);
    }
    let title = original_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("本地视频")
        .to_string();
    let (danmaku_xml_path, danmaku_count, super_chat_count) =
        if let Some(xml_p) = detect_sidecar_danmaku_xml(original_path) {
            match inspect_danmaku_xml_file(&xml_p) {
                Ok(summary) => (
                    Some(summary.xml_path),
                    summary.danmaku_count,
                    summary.super_chat_count,
                ),
                Err(_) => (Some(xml_p.to_string_lossy().to_string()), 0, 0),
            }
        } else {
            (None, 0, 0)
        };
    Ok(RegisteredLocalMedia {
        stream_url: format!("{base_url}/media/{token}"),
        title,
        video_path: original_path.to_string_lossy().to_string(),
        danmaku_xml_path,
        danmaku_count,
        super_chat_count,
    })
}

/// 获取当前操作系统的默认系统字体目录列表。
pub fn default_system_font_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(windir) = std::env::var("WINDIR") {
            dirs.push(PathBuf::from(windir).join("Fonts"));
        } else {
            dirs.push(PathBuf::from("C:/Windows/Fonts"));
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local_app).join("Microsoft/Windows/Fonts"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/System/Library/Fonts"));
        dirs.push(PathBuf::from("/Library/Fonts"));
    }
    #[cfg(target_os = "linux")]
    {
        dirs.push(PathBuf::from("/usr/share/fonts"));
        dirs.push(PathBuf::from("/usr/local/share/fonts"));
    }
    dirs.into_iter().filter(|d| d.exists()).collect()
}

/// 扫描本机全部系统/用户字体目录，提取真实中英文字体族名并生成 `/fonts/<filename>` 清单。
pub fn scan_system_fonts(font_dirs: &[PathBuf], base_url: &str) -> Vec<SystemFontItem> {
    scan_all_system_fonts(font_dirs, base_url)
}

/// 校验单个路径段是否安全（严格阻断 `..`、斜杠、反斜杠与空字节路径穿越）。
pub fn is_safe_filename(segment: &str) -> bool {
    !segment.is_empty()
        && !segment.contains("..")
        && !segment.contains('/')
        && !segment.contains('\\')
        && !segment.contains('\0')
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoomIdPayload {
    room_id: u64,
}

/// 构造无头可测试的 `axum` Router（媒体分片 + 字体 + 直播录播/切片 HTTP REST API）。
pub fn build_local_router(state: Arc<LocalServerState>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let clips_service = ServeDir::new(state.clips_root.clone());

    Router::new()
        .route("/health", get(|| async { Json(serde_json::json!({ "ok": true })) }))
        .route("/api/workspace", get(handle_workspace_info))
        .route("/api/fonts", get(handle_list_fonts))
        .route("/api/live/rooms", get(handle_list_rooms))
        .route("/api/live/rooms/refresh", post(handle_refresh_rooms))
        .route("/api/live/rooms/{room_id}", delete(handle_remove_room))
        .route("/api/live/rooms/{room_id}/events", get(handle_get_room_events))
        .route("/api/live/subscribe", post(handle_subscribe_room))
        .route("/api/live/start", post(handle_start_recording))
        .route("/api/live/stop", post(handle_stop_recording))
        .route("/api/live/clip", post(handle_export_clip))
        .route("/api/clips", get(handle_list_clips))
        .route("/api/clips/{clip_id}", delete(handle_remove_clip))
        .route("/api/media/register", post(handle_register_local_media))
        .route("/api/danmaku/inspect", post(handle_inspect_danmaku_xml))
        .route("/api/danmaku/events", post(handle_load_danmaku_xml_events))
        .route("/api/export/multi", post(handle_export_multi_variant))
        .route("/api/fs/reveal", post(handle_reveal_in_explorer))
        .route("/api/bili/status", get(handle_bili_status))
        .route("/api/bili/check", post(handle_bili_cookie_check))
        .route("/api/bili/qr/generate", post(handle_bili_qr_generate))
        .route("/api/bili/qr/poll", post(handle_bili_qr_poll))
        .route("/api/bili/cookie", post(handle_bili_cookie_login))
        .route("/api/bili/logout", post(handle_bili_logout))
        .route("/media/{token}", get(handle_serve_local_media))
        .route("/fonts/{filename}", get(handle_serve_font))
        .route("/hls/{room_id}/{filename}", get(handle_serve_hls))
        .route("/hls/{room_id}/{session_id}/{filename}", get(handle_serve_hls_session))
        .nest_service("/clips", clips_service)
        .with_state(state)
        .layer(cors)
}

async fn handle_workspace_info(State(state): State<Arc<LocalServerState>>) -> impl IntoResponse {
    Json(serde_json::json!({
        "baseUrl": state.base_url,
        "recordingsRoot": state.recordings_root.to_string_lossy(),
        "clipsRoot": state.clips_root.to_string_lossy(),
        "hlsRoot": state.hls_root.to_string_lossy(),
    }))
}

async fn handle_list_fonts(State(state): State<Arc<LocalServerState>>) -> Json<Vec<SystemFontItem>> {
    let fonts = scan_system_fonts(&state.font_dirs, &state.base_url);
    Json(fonts)
}

async fn handle_list_rooms(State(state): State<Arc<LocalServerState>>) -> Json<Vec<LiveRoomCard>> {
    let room_arcs: Vec<Arc<Mutex<LiveRoomCard>>> = state
        .rooms
        .lock()
        .map(|g| g.values().cloned().collect())
        .unwrap_or_default();
    let mut out = Vec::with_capacity(room_arcs.len());
    for arc in room_arcs {
        if let Ok(card) = arc.lock() {
            out.push(card.clone());
        }
    }
    out.sort_by_key(|r| r.room_id);
    Json(out)
}

async fn handle_refresh_rooms(
    State(state): State<Arc<LocalServerState>>,
) -> Json<Vec<LiveRoomCard>> {
    let cookie = state.current_cookie();
    let (cards, _) = refresh_subscribed_rooms_status(&state.rooms, cookie.as_deref()).await;
    Json(cards)
}

async fn handle_list_clips(State(state): State<Arc<LocalServerState>>) -> Json<Vec<ClipAsset>> {
    let list = state.clips.lock().map(|g| g.clone()).unwrap_or_default();
    Json(list)
}

async fn handle_remove_clip(
    State(state): State<Arc<LocalServerState>>,
    AxumPath(clip_id): AxumPath<String>,
) -> Response {
    let removed = state.clips.lock().ok().and_then(|mut guard| {
        let pos = guard.iter().position(|c| c.clip_id == clip_id);
        pos.map(|idx| guard.remove(idx))
    });
    if let Some(clip) = removed {
        let clip_path = PathBuf::from(&clip.video_path);
        if clip_path.starts_with(&state.clips_root) && clip_path.is_file() {
            let _ = std::fs::remove_file(&clip_path);
        }
        if let Ok(mut media_guard) = state.local_media.lock() {
            media_guard.retain(|_, p| p != &clip_path);
        }
    }
    Json(serde_json::json!({ "deleted": true })).into_response()
}

async fn handle_subscribe_room(
    State(state): State<Arc<LocalServerState>>,
    Json(payload): Json<RoomIdPayload>,
) -> Response {
    let room_id = payload.room_id;
    let cookie = state.current_cookie();
    let default_dir = state.recordings_root.join(format!("room_{room_id}"));
    let card = match fetch_bilibili_room_info_with_cookie(
        &state.http_client,
        room_id,
        cookie.as_deref(),
        None,
    )
    .await {
        Ok(info) => {
            let room_dir =
                build_room_recording_dir(&state.recordings_root, &info.anchor_name, info.real_room_id);
            LiveRoomCard {
                room_id: info.real_room_id,
                anchor_name: info.anchor_name,
                title: info.title,
                status: if info.is_live {
                    LiveRoomStatus::Live
                } else {
                    LiveRoomStatus::Offline
                },
                bitrate_kbps: 0,
                duration_sec: 0,
                repaired_timestamp_count: 0,
                segment_count: 0,
                timeshift_hls_url: None,
                save_dir: Some(room_dir.to_string_lossy().to_string()),
                flv_path: None,
                recording_task_id: None,
                danmaku_density: Vec::new(),
            }
        }
        Err(err) => LiveRoomCard {
            room_id,
            anchor_name: format!("B站直播间 #{room_id}"),
            title: format!("房间查询失败: {err}"),
            status: LiveRoomStatus::Offline,
            bitrate_kbps: 0,
            duration_sec: 0,
            repaired_timestamp_count: 0,
            segment_count: 0,
            timeshift_hls_url: None,
            save_dir: Some(default_dir.to_string_lossy().to_string()),
            flv_path: None,
            recording_task_id: None,
            danmaku_density: Vec::new(),
        },
    };

    if let Ok(mut guard) = state.rooms.lock() {
        guard.insert(card.room_id, Arc::new(Mutex::new(card.clone())));
    }
    Json(card).into_response()
}

async fn handle_start_recording(
    State(state): State<Arc<LocalServerState>>,
    Json(req): Json<StartRecordingRequest>,
) -> Response {
    if let Some(existing_arc) = state.rooms.lock().ok().and_then(|g| g.get(&req.room_id).cloned()) {
        if let Ok(card) = existing_arc.lock() {
            if matches!(
                card.status,
                LiveRoomStatus::Recording | LiveRoomStatus::Reconnecting
            ) && card.recording_task_id.is_some()
            {
                return Json(card.clone()).into_response();
            }
        }
    }
    let acquired = state
        .starting_rooms
        .lock()
        .map(|mut g| g.insert(req.room_id))
        .unwrap_or(false);
    if !acquired {
        if let Some(existing_arc) = state.rooms.lock().ok().and_then(|g| g.get(&req.room_id).cloned()) {
            if let Ok(card) = existing_arc.lock() {
                return Json(card.clone()).into_response();
            }
        }
        return (
            StatusCode::CONFLICT,
            Json(IpcErrorPayload::new("ROOM_ALREADY_STARTING", "该直播间正在启动录制", None)),
        )
            .into_response();
    }
    struct ReleaseGuard(Arc<Mutex<HashSet<u64>>>, u64);
    impl Drop for ReleaseGuard {
        fn drop(&mut self) {
            if let Ok(mut g) = self.0.lock() {
                g.remove(&self.1);
            }
        }
    }
    let _release_guard = ReleaseGuard(state.starting_rooms.clone(), req.room_id);

    let cookie = state.current_cookie();
    let info = match fetch_bilibili_room_info_with_cookie(
        &state.http_client,
        req.room_id,
        cookie.as_deref(),
        req.qn,
    )
    .await {
        Ok(v) => v,
        Err(err) => {
            let detail = err.to_string();
            let code = if detail.contains("ROOM_ENCRYPTED") {
                "ROOM_ENCRYPTED"
            } else if detail.contains("ROOM_RATE_LIMITED") {
                "ROOM_RATE_LIMITED"
            } else {
                "ROOM_QUERY_FAILED"
            };
            return (
                StatusCode::BAD_REQUEST,
                Json(IpcErrorPayload::new(code, "查询直播间信息失败", Some(detail))),
            )
                .into_response();
        }
    };

    if req.room_id != info.real_room_id {
        if let Ok(mut guard) = state.rooms.lock() {
            guard.remove(&req.room_id);
        }
    }

    let Some(flv_url) = info.flv_url else {
        return (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "ROOM_OFFLINE",
                "目标直播间当前未开播或暂无可用直播流",
                None,
            )),
        )
            .into_response();
    };

    let base_root = req
        .output_dir
        .as_deref()
        .and_then(normalize_user_dir_path)
        .unwrap_or_else(|| state.recordings_root.clone());
    let output_dir = build_room_recording_dir(&base_root, &info.anchor_name, info.real_room_id);
    let (session_id, hls_room_dir) = prepare_fresh_hls_session(&state.hls_root, info.real_room_id);
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let file_prefix =
        build_recording_file_prefix(&info.title, &info.anchor_name, info.real_room_id, &stamp);
    let first_flv = output_dir.join(build_recording_segment_filename(&file_prefix, 1));

    let task_id = format!("rec-{}-{}", info.real_room_id, uuid::Uuid::new_v4().simple());
    let token = state.task_manager.register(&task_id);
    let hls_url = format!("{}/hls/{}/{session_id}/index.m3u8", state.base_url, info.real_room_id);

    let card = LiveRoomCard {
        room_id: info.real_room_id,
        anchor_name: info.anchor_name,
        title: info.title,
        status: LiveRoomStatus::Recording,
        bitrate_kbps: 0,
        duration_sec: 0,
        repaired_timestamp_count: 0,
        segment_count: 1,
        timeshift_hls_url: Some(hls_url),
        save_dir: Some(output_dir.to_string_lossy().to_string()),
        flv_path: Some(first_flv.to_string_lossy().to_string()),
        recording_task_id: Some(task_id.clone()),
        danmaku_density: Vec::new(),
    };

    let room_arc = Arc::new(Mutex::new(card.clone()));
    let prev_arc = state.rooms.lock().ok().and_then(|g| g.get(&info.real_room_id).cloned());
    if let Some(prev_arc) = prev_arc {
        if let Ok(prev_card) = prev_arc.lock() {
            if let Some(prev_tid) = &prev_card.recording_task_id {
                state.task_manager.cancel(prev_tid);
            }
        }
    }
    if let Ok(mut guard) = state.rooms.lock() {
        guard.insert(info.real_room_id, room_arc.clone());
    }

    let danmaku_recorder = Arc::new(Mutex::new(DanmakuRecorder::new(info.real_room_id)));
    if let Ok(mut ev_guard) = state.room_events.lock() {
        ev_guard.insert(info.real_room_id, danmaku_recorder.clone());
    }

    let client = state.http_client.clone();
    let manager = state.task_manager.clone();
    let record_cookie = cookie.clone();
    let record_qn = req.qn;
    let token_status = token.clone();
    tokio::spawn(async move {
        let res = record_flv_stream_to_disk_with_options(
            client,
            flv_url,
            info.real_room_id,
            output_dir,
            Some(hls_room_dir),
            room_arc.clone(),
            token,
            LiveRecordOptions {
                cookie: record_cookie,
                preferred_qn: record_qn,
                danmaku_recorder: Some(danmaku_recorder),
                on_ready: None,
                auto_reconnect: true,
            },
        )
        .await;
        manager.complete(&task_id);
        if let Ok(mut c) = room_arc.lock() {
            c.status = if res.is_ok() {
                if token_status.is_cancelled() {
                    LiveRoomStatus::Live
                } else {
                    LiveRoomStatus::Offline
                }
            } else {
                LiveRoomStatus::Error
            };
            c.recording_task_id = None;
            c.timeshift_hls_url = None;
            c.bitrate_kbps = 0;
        }
    });

    Json(card).into_response()
}

async fn handle_stop_recording(
    State(state): State<Arc<LocalServerState>>,
    Json(payload): Json<RoomIdPayload>,
) -> Response {
    let room_arc = state
        .rooms
        .lock()
        .ok()
        .and_then(|g| g.get(&payload.room_id).cloned());
    let Some(arc) = room_arc else {
        return (
            StatusCode::NOT_FOUND,
            Json(IpcErrorPayload::new("ROOM_NOT_FOUND", "未找到该直播间", None)),
        )
            .into_response();
    };
    let updated = if let Ok(mut card) = arc.lock() {
        if let Some(tid) = card.recording_task_id.take() {
            state.task_manager.cancel(&tid);
        }
        card.status = LiveRoomStatus::Live;
        card.timeshift_hls_url = None;
        card.bitrate_kbps = 0;
        card.clone()
    } else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(IpcErrorPayload::new("STATE_LOCK_ERROR", "更新房间状态失败", None)),
        )
            .into_response();
    };
    Json(updated).into_response()
}

async fn handle_export_clip(
    State(state): State<Arc<LocalServerState>>,
    Json(mut req): Json<TimeshiftClipRequest>,
) -> Response {
    // 若前端未传具体路径，自动定位当前房间最新 FLV 录制文件
    if req.input_path.trim().is_empty() || !Path::new(&req.input_path).is_file() {
        if let Ok(guard) = state.rooms.lock() {
            if let Some(arc) = guard.get(&req.room_id) {
                if let Ok(card) = arc.lock() {
                    if let Some(flv) = &card.flv_path {
                        req.input_path = flv.clone();
                    }
                }
            }
        }
    }

    let ffmpeg = resolve_ffmpeg_binary();
    let token = state
        .task_manager
        .register(format!("clip-{}", uuid::Uuid::new_v4().simple()));
    let target_clips_dir = req
        .output_dir
        .as_deref()
        .and_then(normalize_user_dir_path)
        .unwrap_or_else(|| state.clips_root.clone());
    match run_lossless_clip(&ffmpeg, &req, &target_clips_dir, &state.base_url, token).await {
        Ok(mut res) => {
            if target_clips_dir != state.clips_root {
                res.clip.stream_url = build_stream_url_for_path(
                    Path::new(&res.clip.video_path),
                    &state.clips_root,
                    &state.local_media,
                    &state.base_url,
                );
            }
            if let Ok(mut list) = state.clips.lock() {
                list.insert(0, res.clip.clone());
            }
            Json::<TimeshiftClipResult>(res).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "LOSSLESS_CLIP_FAILED",
                "无损切片导出失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_serve_font(
    State(state): State<Arc<LocalServerState>>,
    AxumPath(filename): AxumPath<String>,
) -> Response {
    if !is_safe_filename(&filename) {
        return (StatusCode::BAD_REQUEST, "非法字体文件名").into_response();
    }

    if let Some(candidate) = find_font_file_by_name(&state.font_dirs, &filename) {
        return serve_file_with_mime(&candidate, mime_for_font(&filename), false).await;
    }
    (StatusCode::NOT_FOUND, "未找到指定字体文件").into_response()
}

async fn handle_serve_hls(
    State(state): State<Arc<LocalServerState>>,
    AxumPath((room_id, filename)): AxumPath<(String, String)>,
) -> Response {
    if !is_safe_filename(&room_id) || !is_safe_filename(&filename) {
        return (StatusCode::BAD_REQUEST, "非法时移流路径").into_response();
    }
    let path = state.hls_root.join(&room_id).join(&filename);
    serve_hls_file(&path, &filename).await
}

async fn handle_serve_hls_session(
    State(state): State<Arc<LocalServerState>>,
    AxumPath((room_id, session_id, filename)): AxumPath<(String, String, String)>,
) -> Response {
    if !is_safe_filename(&room_id)
        || !is_safe_filename(&session_id)
        || !is_safe_filename(&filename)
    {
        return (StatusCode::BAD_REQUEST, "非法时移流路径").into_response();
    }
    let path = state.hls_root.join(&room_id).join(&session_id).join(&filename);
    serve_hls_file(&path, &filename).await
}

async fn serve_hls_file(path: &Path, filename: &str) -> Response {
    if !path.is_file() {
        return (StatusCode::NOT_FOUND, "未找到时移分片").into_response();
    }
    let is_playlist = filename.ends_with(".m3u8");
    let mime = if is_playlist {
        "application/vnd.apple.mpegurl"
    } else if filename.ends_with(".m4s") || filename.ends_with(".mp4") {
        "video/mp4"
    } else {
        "video/mp2t"
    };
    serve_file_with_mime(path, mime, is_playlist).await
}

async fn serve_file_with_mime(path: &Path, mime: &'static str, no_cache: bool) -> Response {
    match tokio::fs::read(path).await {
        Ok(bytes) => {
            if no_cache {
                (
                    [
                        (header::CONTENT_TYPE, mime),
                        (header::CACHE_CONTROL, "no-store, no-cache, must-revalidate"),
                    ],
                    bytes,
                )
                    .into_response()
            } else {
                ([(header::CONTENT_TYPE, mime)], bytes).into_response()
            }
        }
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "读取本地媒体文件失败").into_response(),
    }
}

fn mime_for_font(filename: &str) -> &'static str {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".otf") {
        "font/otf"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".ttc") {
        "font/collection"
    } else {
        "font/ttf"
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterMediaPayload {
    video_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectXmlPayload {
    xml_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QrPollPayload {
    qrcode_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CookieLoginPayload {
    cookie: String,
}

async fn handle_register_local_media(
    State(state): State<Arc<LocalServerState>>,
    Json(payload): Json<RegisterMediaPayload>,
) -> Response {
    let trimmed = payload.video_path.trim().trim_matches('"').trim_matches('\'');
    let orig_path = PathBuf::from(trimmed);
    let cache_dir = state
        .clips_root
        .parent()
        .unwrap_or(&state.clips_root)
        .join("preview_cache");
    let playable_path = ensure_browser_playable_mp4(&orig_path, &cache_dir).await;
    match register_local_media_with_playable(
        &state.local_media,
        &state.base_url,
        &orig_path,
        &playable_path,
    ) {
        Ok(reg) => Json(reg).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "LOCAL_MEDIA_NOT_FOUND",
                "本地视频注册失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_inspect_danmaku_xml(Json(payload): Json<InspectXmlPayload>) -> Response {
    match inspect_danmaku_xml_file(Path::new(&payload.xml_path)) {
        Ok(summary) => Json(summary).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "DANMAKU_XML_READ_FAILED",
                "解析弹幕 XML 失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_load_danmaku_xml_events(Json(payload): Json<InspectXmlPayload>) -> Response {
    match load_danmaku_xml_overlay_data(Path::new(&payload.xml_path)) {
        Ok(data) => Json(data).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "DANMAKU_XML_LOAD_FAILED",
                "加载弹幕/SC 预览数据失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevealPathPayload {
    path: String,
}

async fn handle_export_multi_variant(
    State(state): State<Arc<LocalServerState>>,
    Json(mut req): Json<MultiVariantExportRequest>,
) -> Response {
    let ffmpeg = resolve_ffmpeg_binary();
    let token = state
        .task_manager
        .register(format!("multi-export-{}", uuid::Uuid::new_v4().simple()));
    let primary_font_dir = state.font_dirs.last().map(|p| p.as_path());
    let resolved_dir = normalize_user_dir_path(&req.output_dir)
        .unwrap_or_else(|| state.clips_root.clone());
    req.output_dir = resolved_dir.to_string_lossy().to_string();
    match run_multi_variant_export(&ffmpeg, &req, primary_font_dir, token).await {
        Ok(res) => Json(res).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "MULTI_EXPORT_FAILED",
                "多方案批量压制导出失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_reveal_in_explorer(Json(payload): Json<RevealPathPayload>) -> Response {
    match reveal_path_in_file_manager(&payload.path) {
        Ok(()) => Json(serde_json::json!({ "opened": true })).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "REVEAL_EXPLORER_FAILED",
                "无法在资源管理器中打开该路径",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

fn mime_for_video(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "flv" => "video/x-flv",
        "mov" => "video/quicktime",
        "ts" => "video/mp2t",
        _ => "video/mp4",
    }
}

async fn handle_serve_local_media(
    State(state): State<Arc<LocalServerState>>,
    AxumPath(token): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    if !is_safe_filename(&token) {
        return (StatusCode::BAD_REQUEST, "非法媒体标识").into_response();
    }
    let path = state
        .local_media
        .lock()
        .ok()
        .and_then(|g| g.get(&token).cloned());
    let Some(path) = path else {
        return (StatusCode::NOT_FOUND, "未找到已注册的本地视频").into_response();
    };
    let Ok(meta) = tokio::fs::metadata(&path).await else {
        return (StatusCode::NOT_FOUND, "本地视频文件不存在").into_response();
    };
    let total_len = meta.len();
    let mime = mime_for_video(&path);

    let (start, end, is_partial) = if let Some(range_hdr) =
        headers.get(header::RANGE).and_then(|v| v.to_str().ok())
    {
        if let Some(spec) = range_hdr.strip_prefix("bytes=") {
            let mut parts = spec.split('-');
            let s = parts
                .next()
                .and_then(|p| p.parse::<u64>().ok())
                .unwrap_or(0)
                .min(total_len.saturating_sub(1));
            let requested_end = parts
                .next()
                .and_then(|p| if p.is_empty() { None } else { p.parse::<u64>().ok() })
                .unwrap_or_else(|| (s + 4 * 1024 * 1024 - 1).min(total_len.saturating_sub(1)));
            let clamped_end = requested_end.min(total_len.saturating_sub(1)).max(s);
            (s, clamped_end, true)
        } else {
            (0, total_len.saturating_sub(1), false)
        }
    } else {
        (0, total_len.saturating_sub(1), false)
    };

    let read_len = (end.saturating_sub(start) + 1).min(8 * 1024 * 1024) as usize;
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "打开本地视频失败").into_response();
    };
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::RANGE_NOT_SATISFIABLE, "视频偏移越界").into_response();
    }
    let mut buf = vec![0u8; read_len];
    let mut filled = 0;
    while filled < read_len {
        match file.read(&mut buf[filled..]).await {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(_) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, "读取本地视频失败").into_response();
            }
        }
    }
    buf.truncate(filled);
    let actual_end = start + (filled as u64).saturating_sub(1);

    if is_partial {
        let range_val = format!("bytes {start}-{actual_end}/{total_len}");
        (
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, mime.to_string()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
                (header::CONTENT_RANGE, range_val),
                (header::CONTENT_LENGTH, filled.to_string()),
            ],
            buf,
        )
            .into_response()
    } else {
        (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, mime.to_string()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
                (header::CONTENT_LENGTH, filled.to_string()),
            ],
            buf,
        )
            .into_response()
    }
}

async fn handle_bili_status(State(state): State<Arc<LocalServerState>>) -> Response {
    let Some(cookie) = state.current_cookie() else {
        return Json(logged_out_status()).into_response();
    };
    match verify_bili_cookie(&state.http_client, &cookie).await {
        Ok(status) => Json(status).into_response(),
        Err(_) => {
            let (_, cached) = load_persisted_bili_auth(&state.bili_auth_file);
            Json(cached).into_response()
        }
    }
}

async fn handle_bili_qr_generate(State(state): State<Arc<LocalServerState>>) -> Response {
    match generate_bili_qr(&state.http_client).await {
        Ok(session) => Json(session).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "BILI_QR_FAILED",
                "生成 B 站登录二维码失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_bili_qr_poll(
    State(state): State<Arc<LocalServerState>>,
    Json(payload): Json<QrPollPayload>,
) -> Response {
    match poll_bili_qr(&state.http_client, &payload.qrcode_key).await {
        Ok((poll_res, maybe_cookie)) => {
            if let (Some(cookie), Some(auth)) = (maybe_cookie, poll_res.auth.as_ref()) {
                if let Ok(mut guard) = state.bili_cookie.lock() {
                    *guard = Some(cookie.clone());
                }
                let _ = persist_bili_auth(&state.bili_auth_file, &cookie, auth);
            }
            Json(poll_res).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "BILI_QR_POLL_FAILED",
                "轮询 B 站扫码状态失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_bili_cookie_login(
    State(state): State<Arc<LocalServerState>>,
    Json(payload): Json<CookieLoginPayload>,
) -> Response {
    match verify_bili_cookie(&state.http_client, &payload.cookie).await {
        Ok(status) if status.logged_in => {
            if let Ok(mut guard) = state.bili_cookie.lock() {
                *guard = Some(payload.cookie.trim().to_string());
            }
            let _ = persist_bili_auth(&state.bili_auth_file, payload.cookie.trim(), &status);
            Json(status).into_response()
        }
        Ok(_) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "BILI_COOKIE_INVALID",
                "Cookie 无效或已过期，请检查是否包含有效 SESSDATA",
                None,
            )),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "BILI_COOKIE_VERIFY_FAILED",
                "校验 B 站 Cookie 失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_bili_logout(State(state): State<Arc<LocalServerState>>) -> Response {
    if let Ok(mut guard) = state.bili_cookie.lock() {
        *guard = None;
    }
    clear_persisted_bili_auth(&state.bili_auth_file);
    Json(logged_out_status()).into_response()
}

async fn handle_bili_cookie_check(State(state): State<Arc<LocalServerState>>) -> Response {
    let checked_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let Some(cookie) = state.current_cookie() else {
        return Json(BiliCookieCheckResult {
            valid: false,
            expired: false,
            message: "当前尚未登录 B 站账号".to_string(),
            checked_at,
            auth: logged_out_status(),
        })
        .into_response();
    };
    match verify_bili_cookie(&state.http_client, &cookie).await {
        Ok(status) if status.logged_in => {
            let _ = persist_bili_auth(&state.bili_auth_file, &cookie, &status);
            Json(BiliCookieCheckResult {
                valid: true,
                expired: false,
                message: format!(
                    "Cookie 有效，登录正常（{}）",
                    status.uname.as_deref().unwrap_or("已登录")
                ),
                checked_at,
                auth: status,
            })
            .into_response()
        }
        Ok(_) => Json(BiliCookieCheckResult {
            valid: false,
            expired: true,
            message: "当前保存的 B 站 Cookie 已过期或已失效，请重新扫码或更新 Cookie".to_string(),
            checked_at,
            auth: logged_out_status(),
        })
        .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(IpcErrorPayload::new(
                "BILI_COOKIE_CHECK_NETWORK_ERROR",
                "连接 B 站服务器检测登录态失败",
                Some(err.to_string()),
            )),
        )
            .into_response(),
    }
}

async fn handle_remove_room(
    State(state): State<Arc<LocalServerState>>,
    AxumPath(room_id): AxumPath<u64>,
) -> Response {
    if let Ok(mut guard) = state.rooms.lock() {
        if let Some(arc) = guard.remove(&room_id) {
            if let Ok(mut card) = arc.lock() {
                if let Some(tid) = card.recording_task_id.take() {
                    state.task_manager.cancel(&tid);
                }
            }
        }
    }
    if let Ok(mut ev_guard) = state.room_events.lock() {
        ev_guard.remove(&room_id);
    }
    Json(serde_json::json!({ "deleted": true })).into_response()
}

async fn handle_get_room_events(
    State(state): State<Arc<LocalServerState>>,
    AxumPath(room_id): AxumPath<u64>,
) -> Json<LiveEventsSnapshot> {
    let recorder = state
        .room_events
        .lock()
        .ok()
        .and_then(|g| g.get(&room_id).cloned());
    if let Some(rec) = recorder {
        if let Ok(dm) = rec.lock() {
            return Json(dm.snapshot());
        }
    }
    Json(LiveEventsSnapshot {
        room_id,
        danmaku_xml_path: None,
        events_json_path: None,
        danmaku_count: 0,
        super_chat_count: 0,
        gift_count: 0,
        guard_count: 0,
        recent_danmaku: Vec::new(),
        super_chats: Vec::new(),
        guards: Vec::new(),
    })
}

/// 从 `start_port` 开始依次探测 `n, n+1, n+2, ...` 第一个可用本地回环 TCP 端口（全部被占时回退系统随机端口）。
pub async fn bind_sequential_tcp_listener(
    start_port: u16,
    max_attempts: u16,
) -> anyhow::Result<(tokio::net::TcpListener, u16)> {
    for offset in 0..max_attempts {
        if let Some(candidate) = start_port.checked_add(offset) {
            if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", candidate)).await {
                let actual = listener.local_addr()?.port();
                return Ok((listener, actual));
            }
        }
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let actual = listener.local_addr()?.port();
    Ok((listener, actual))
}

/// 启动本地 `axum` HTTP 服务并返回真实绑定的访问地址（例如 `http://127.0.0.1:18420`）。
pub async fn spawn_local_server(
    preferred_port: u16,
    hls_root: PathBuf,
    clips_root: PathBuf,
    recordings_root: PathBuf,
    font_dirs: Vec<PathBuf>,
    cancel: CancellationToken,
) -> anyhow::Result<String> {
    let auth_file = recordings_root
        .parent()
        .unwrap_or(&recordings_root)
        .join("bili_auth.dat");
    let (cookie, _) = load_persisted_bili_auth(&auth_file);
    let (url, _) = spawn_local_server_with_shared(
        preferred_port,
        hls_root,
        clips_root,
        recordings_root,
        font_dirs,
        Arc::new(Mutex::new(HashMap::new())),
        Arc::new(Mutex::new(cookie)),
        auth_file,
        cancel,
    )
    .await?;
    Ok(url)
}

/// 按 `preferred_port, +1, +2...` 顺延绑定本地 `axum` 服务并返回 `(base_url, actual_port)`。
#[allow(clippy::too_many_arguments)]
pub async fn spawn_local_server_with_shared(
    preferred_port: u16,
    hls_root: PathBuf,
    clips_root: PathBuf,
    recordings_root: PathBuf,
    font_dirs: Vec<PathBuf>,
    local_media: Arc<Mutex<HashMap<String, PathBuf>>>,
    bili_cookie: Arc<Mutex<Option<String>>>,
    bili_auth_file: PathBuf,
    cancel: CancellationToken,
) -> anyhow::Result<(String, u16)> {
    let (listener, port) = bind_sequential_tcp_listener(preferred_port, 64).await?;
    let base_url = format!("http://127.0.0.1:{port}");
    let state = Arc::new(LocalServerState::with_shared(
        base_url.clone(),
        hls_root,
        clips_root,
        recordings_root,
        font_dirs,
        local_media,
        bili_cookie,
        bili_auth_file,
    ));
    let router = build_local_router(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                cancel.cancelled().await;
            })
            .await;
    });

    Ok((base_url, port))
}
