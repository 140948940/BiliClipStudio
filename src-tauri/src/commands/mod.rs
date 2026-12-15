use crate::core::ai_bridge::{resolve_ai_worker_runtime, AiSidecarClient};
use crate::core::bili_auth::{
    clear_persisted_bili_auth, generate_bili_qr as core_generate_bili_qr, load_persisted_bili_auth,
    logged_out_status, persist_bili_auth, poll_bili_qr as core_poll_bili_qr, verify_bili_cookie,
};
use crate::core::danmaku::DanmakuRecorder;
use crate::core::danmaku_ass::{inspect_danmaku_xml_file, load_danmaku_xml_overlay_data};
use crate::core::ffmpeg::{
    detect_hardware_encoder as core_detect_encoder, resolve_ffmpeg_binary, run_burn_in_export,
    run_lossless_clip, run_multi_variant_export,
};
use crate::core::live_recorder::{
    build_recording_file_prefix, build_recording_segment_filename, build_room_recording_dir,
    fetch_bilibili_room_info_with_cookie, prepare_fresh_hls_session,
    record_flv_stream_to_disk_with_options, refresh_subscribed_rooms_status, LiveRecordOptions,
};
use crate::core::local_server::{
    default_system_font_dirs, ensure_browser_playable_mp4, register_local_media_with_playable,
    scan_system_fonts,
};
use crate::core::model_downloader::{
    delete_model_asset as core_delete_model_asset, download_model_asset as core_download_model_asset,
    inspect_model_assets, ModelDownloadRuntime,
};
use crate::core::task_manager::TaskManager;
use crate::core::workspace_store::{
    build_stream_url_for_path, find_legacy_work_root, load_workspace_state,
    normalize_user_dir_path, reveal_path_in_file_manager, save_workspace_state,
};
use crate::models::schema::{
    AiModelAssetStatus, AiTranscribeRequest, AiTranscribeResult, AiWorkerHealth, BiliAuthStatus,
    BiliCookieCheckResult, BiliQrCodeSession, BiliQrPollResult, BurnInExportRequest,
    BurnInExportResult, ClipAsset, DanmakuOverlayData, DanmakuXmlSummary, DownloadModelRequest,
    EnrollSpeakerRequest, EnrolledSpeaker, HardwareEncoder, ImportModelPackRequest,
    IpcErrorPayload, LiveEventsSnapshot, LiveRoomCard, LiveRoomStatus, MultiVariantExportRequest,
    MultiVariantExportResult, RegisteredLocalMedia, StartRecordingRequest, SystemFontItem,
    TaskProgressEvent, TimeshiftClipRequest, TimeshiftClipResult, VoiceprintModelPack,
};
use reqwest::Client;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

/// 单房间录制启动 RAII 互斥锁（对标 BililiveRecorder `recordStartLock`，杜绝并发自动/手动重复启动双录）。
struct StartingRoomGuard {
    set: Arc<Mutex<HashSet<u64>>>,
    room_id: u64,
}

impl StartingRoomGuard {
    fn try_acquire(set: &Arc<Mutex<HashSet<u64>>>, room_id: u64) -> Option<Self> {
        let mut guard = set.lock().ok()?;
        if guard.insert(room_id) {
            Some(Self {
                set: set.clone(),
                room_id,
            })
        } else {
            None
        }
    }
}

impl Drop for StartingRoomGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.room_id);
        }
    }
}

/// Tauri 运行时共享状态（命令层薄封装，全部核心算法位于无头 `core/` 中）。
pub struct StudioAppState {
    pub local_server_url: Mutex<String>,
    pub hls_root: PathBuf,
    pub clips_root: PathBuf,
    pub recordings_root: PathBuf,
    pub models_root: PathBuf,
    pub fallback_models_root: Option<PathBuf>,
    pub bili_auth_file: PathBuf,
    pub workspace_state_file: PathBuf,
    pub font_dirs: Vec<PathBuf>,
    pub task_manager: TaskManager,
    pub starting_rooms: Arc<Mutex<HashSet<u64>>>,
    pub rooms: Mutex<HashMap<u64, Arc<Mutex<LiveRoomCard>>>>,
    pub room_events: Mutex<HashMap<u64, Arc<Mutex<DanmakuRecorder>>>>,
    pub clips: Mutex<Vec<ClipAsset>>,
    pub local_media: Arc<Mutex<HashMap<String, PathBuf>>>,
    pub bili_cookie: Arc<Mutex<Option<String>>>,
    pub model_downloads: Arc<Mutex<HashMap<String, ModelDownloadRuntime>>>,
    pub http_client: Client,
    pub ai_client: AiSidecarClient,
}

impl StudioAppState {
    /// 初始化桌面端默认工作区路径与核心服务状态（自动解密/迁移历史加密登录凭证）。
    pub fn new(work_root: PathBuf, ai_endpoint: String) -> Self {
        let hls_root = work_root.join("hls");
        let clips_root = work_root.join("clips");
        let recordings_root = work_root.join("recordings");
        let models_root = work_root.join("models");
        let fallback_models_root = resolve_ai_worker_runtime().map(|(_, dir)| dir.join("models"));
        let bili_auth_file = work_root.join("bili_auth.dat");
        let workspace_state_file = work_root.join("workspace_state.json");
        // 启动时自动清理上次运行遗留的临时 HLS 分片缓存，防止重启后读取旧播放列表卡死
        if hls_root.exists() {
            let _ = std::fs::remove_dir_all(&hls_root);
        }
        let _ = std::fs::create_dir_all(&hls_root);
        let _ = std::fs::create_dir_all(&clips_root);
        let _ = std::fs::create_dir_all(&recordings_root);
        let _ = std::fs::create_dir_all(&models_root);
        let (cookie, _) = load_persisted_bili_auth(&bili_auth_file);

        Self {
            local_server_url: Mutex::new("http://127.0.0.1:18420".to_string()),
            hls_root,
            clips_root,
            recordings_root,
            models_root,
            fallback_models_root,
            bili_auth_file,
            workspace_state_file,
            font_dirs: default_system_font_dirs(),
            task_manager: TaskManager::new(),
            starting_rooms: Arc::new(Mutex::new(HashSet::new())),
            rooms: Mutex::new(HashMap::new()),
            room_events: Mutex::new(HashMap::new()),
            clips: Mutex::new(Vec::new()),
            local_media: Arc::new(Mutex::new(HashMap::new())),
            bili_cookie: Arc::new(Mutex::new(cookie)),
            model_downloads: Arc::new(Mutex::new(HashMap::new())),
            http_client: Client::new(),
            ai_client: AiSidecarClient::new(ai_endpoint),
        }
    }

    /// 绑定本地媒体服务实际端口后，加载持久化直播间与切片并重建最新端口对应的播放 URL。
    pub fn hydrate_persisted_workspace(&self) {
        let base_url = self.current_server_url();
        let persisted = load_workspace_state(
            &self.workspace_state_file,
            &self.clips_root,
            &self.local_media,
            &base_url,
        );
        if let Ok(mut room_guard) = self.rooms.lock() {
            for room in persisted.rooms {
                room_guard.insert(room.room_id, Arc::new(Mutex::new(room)));
            }
        }
        if let Ok(mut clips_guard) = self.clips.lock() {
            *clips_guard = persisted.clips;
        }
        self.persist_workspace();
    }

    /// 将当前直播间与切片快照原子落盘至 `workspace_state.json`。
    pub fn persist_workspace(&self) {
        let room_arcs: Vec<Arc<Mutex<LiveRoomCard>>> = self
            .rooms
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        let mut rooms_vec = Vec::with_capacity(room_arcs.len());
        for arc in room_arcs {
            if let Ok(card) = arc.lock() {
                rooms_vec.push(card.clone());
            }
        }
        rooms_vec.sort_by_key(|r| r.room_id);
        let clips_vec = self.clips.lock().map(|g| g.clone()).unwrap_or_default();
        let _ = save_workspace_state(&self.workspace_state_file, &rooms_vec, &clips_vec);
    }

    /// 读取当前 B 站登录 Cookie。
    pub fn current_cookie(&self) -> Option<String> {
        self.bili_cookie.lock().ok().and_then(|g| g.clone())
    }

    /// 安全获取当前本地 axum 服务地址。
    pub fn current_server_url(&self) -> String {
        self.local_server_url
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "http://127.0.0.1:18420".to_string())
    }
}

fn emit_progress(app: &AppHandle, evt: TaskProgressEvent) {
    let _ = app.emit("biliclip://task-progress", evt);
}

#[tauri::command]
pub async fn get_local_server_url(state: State<'_, StudioAppState>) -> Result<String, IpcErrorPayload> {
    Ok(state.current_server_url())
}

#[tauri::command]
pub async fn detect_hardware_encoder() -> Result<HardwareEncoder, IpcErrorPayload> {
    let ffmpeg = resolve_ffmpeg_binary();
    Ok(core_detect_encoder(&ffmpeg).await)
}

#[tauri::command]
pub async fn list_live_rooms(
    state: State<'_, StudioAppState>,
) -> Result<Vec<LiveRoomCard>, IpcErrorPayload> {
    let room_arcs: Vec<Arc<Mutex<LiveRoomCard>>> = {
        let guard = state
            .rooms
            .lock()
            .map_err(|e| IpcErrorPayload::new("STATE_LOCK_ERROR", "读取直播间列表失败", Some(e.to_string())))?;
        guard.values().cloned().collect()
    };
    let mut cards = Vec::with_capacity(room_arcs.len());
    for room_arc in room_arcs {
        if let Ok(card) = room_arc.lock() {
            cards.push(card.clone());
        }
    }
    cards.sort_by_key(|c| c.room_id);
    Ok(cards)
}

#[tauri::command]
pub async fn refresh_live_rooms_status(
    state: State<'_, StudioAppState>,
) -> Result<Vec<LiveRoomCard>, IpcErrorPayload> {
    let cookie = state.current_cookie();
    let (cards, changed) =
        refresh_subscribed_rooms_status(&state.rooms, cookie.as_deref()).await;
    if changed {
        state.persist_workspace();
    }
    Ok(cards)
}

#[tauri::command]
pub async fn subscribe_live_room(
    state: State<'_, StudioAppState>,
    room_id: u64,
) -> Result<LiveRoomCard, IpcErrorPayload> {
    let cookie = state.current_cookie();
    let resolved =
        fetch_bilibili_room_info_with_cookie(&state.http_client, room_id, cookie.as_deref(), None)
            .await;
    let card = match resolved {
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
                recording_task_id: None,
                save_dir: Some(room_dir.to_string_lossy().to_string()),
                flv_path: None,
                danmaku_density: Vec::new(),
            }
        }
        Err(_) => LiveRoomCard {
            room_id,
            anchor_name: format!("B站直播间 #{room_id}"),
            title: "已订阅（等待开播或网络连接）".to_string(),
            status: LiveRoomStatus::Offline,
            bitrate_kbps: 0,
            duration_sec: 0,
            repaired_timestamp_count: 0,
            segment_count: 0,
            timeshift_hls_url: None,
            recording_task_id: None,
            save_dir: Some(
                state
                    .recordings_root
                    .join(format!("room_{room_id}"))
                    .to_string_lossy()
                    .to_string(),
            ),
            flv_path: None,
            danmaku_density: Vec::new(),
        },
    };

    if let Ok(mut guard) = state.rooms.lock() {
        guard.insert(card.room_id, Arc::new(Mutex::new(card.clone())));
    }
    state.persist_workspace();
    Ok(card)
}

#[tauri::command]
pub async fn remove_live_room(
    state: State<'_, StudioAppState>,
    room_id: u64,
) -> Result<(), IpcErrorPayload> {
    let removed_arc = state.rooms.lock().ok().and_then(|mut g| g.remove(&room_id));
    if let Some(room_arc) = removed_arc {
        if let Ok(mut card) = room_arc.lock() {
            if let Some(tid) = card.recording_task_id.take() {
                state.task_manager.cancel(&tid);
            }
        }
    }
    if let Ok(mut ev_guard) = state.room_events.lock() {
        ev_guard.remove(&room_id);
    }
    state.persist_workspace();
    Ok(())
}

#[tauri::command]
pub async fn get_room_live_events(
    state: State<'_, StudioAppState>,
    room_id: u64,
) -> Result<LiveEventsSnapshot, IpcErrorPayload> {
    let recorder = state
        .room_events
        .lock()
        .ok()
        .and_then(|g| g.get(&room_id).cloned());
    if let Some(rec) = recorder {
        if let Ok(dm) = rec.lock() {
            return Ok(dm.snapshot());
        }
    }
    Ok(LiveEventsSnapshot {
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

#[tauri::command]
pub async fn list_clips(
    state: State<'_, StudioAppState>,
) -> Result<Vec<ClipAsset>, IpcErrorPayload> {
    let list = state.clips.lock().map(|g| g.clone()).unwrap_or_default();
    Ok(list)
}

#[tauri::command]
pub async fn remove_clip(
    state: State<'_, StudioAppState>,
    clip_id: String,
) -> Result<(), IpcErrorPayload> {
    let removed = if let Ok(mut guard) = state.clips.lock() {
        let pos = guard.iter().position(|c| c.clip_id == clip_id);
        pos.map(|idx| guard.remove(idx))
    } else {
        None
    };

    if let Some(clip) = removed {
        let clip_path = PathBuf::from(&clip.video_path);
        // 仅删除应用自身切片目录（含旧安装目录迁移 clips/）内的切片文件，绝不误删用户导入的外部原视频
        let in_current_clips = clip_path.starts_with(&state.clips_root);
        let in_legacy_clips = state
            .workspace_state_file
            .parent()
            .and_then(find_legacy_work_root)
            .map(|r| clip_path.starts_with(r.join("clips")))
            .unwrap_or(false);
        if (in_current_clips || in_legacy_clips) && clip_path.is_file() {
            let _ = std::fs::remove_file(&clip_path);
            if let Some(xml) = clip.danmaku_xml_path.as_deref() {
                let xml_p = PathBuf::from(xml);
                if (xml_p.starts_with(&state.clips_root)
                    || state
                        .workspace_state_file
                        .parent()
                        .and_then(find_legacy_work_root)
                        .map(|r| xml_p.starts_with(r.join("clips")))
                        .unwrap_or(false))
                    && xml_p.is_file()
                {
                    let _ = std::fs::remove_file(&xml_p);
                }
            }
        }
        if let Ok(mut media_guard) = state.local_media.lock() {
            media_guard.retain(|_, p| p != &clip_path);
        }
    }

    state.persist_workspace();
    Ok(())
}

#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, StudioAppState>,
    req: StartRecordingRequest,
) -> Result<LiveRoomCard, IpcErrorPayload> {
    // 1. 若该房间已在录制/重连中，幂等返回当前卡片（防止启动即检与手动点击竞态杀死已有录制）
    if let Some(existing_arc) = state.rooms.lock().ok().and_then(|g| g.get(&req.room_id).cloned()) {
        if let Ok(card) = existing_arc.lock() {
            if matches!(
                card.status,
                LiveRoomStatus::Recording | LiveRoomStatus::Reconnecting
            ) && card.recording_task_id.is_some()
            {
                return Ok(card.clone());
            }
        }
    }

    // 2. 获取单房间启动互斥锁，避免并发重复查询与双录同一文件
    let Some(_start_guard) = StartingRoomGuard::try_acquire(&state.starting_rooms, req.room_id) else {
        if let Some(existing_arc) = state.rooms.lock().ok().and_then(|g| g.get(&req.room_id).cloned()) {
            if let Ok(card) = existing_arc.lock() {
                return Ok(card.clone());
            }
        }
        return Err(IpcErrorPayload::new(
            "ROOM_ALREADY_STARTING",
            "该直播间正在启动录制，请勿重复操作",
            None,
        ));
    };

    let cookie = state.current_cookie();
    let info = fetch_bilibili_room_info_with_cookie(
        &state.http_client,
        req.room_id,
        cookie.as_deref(),
        req.qn,
    )
    .await
    .map_err(|e| {
        let detail = e.to_string();
        if detail.contains("ROOM_ENCRYPTED") {
            IpcErrorPayload::new("ROOM_ENCRYPTED", "目标直播间已加密，无法获取直播流", Some(detail))
        } else if detail.contains("ROOM_RATE_LIMITED") {
            IpcErrorPayload::new("ROOM_RATE_LIMITED", "B 站接口触发 412 风控限流，请稍后再试", Some(detail))
        } else {
            IpcErrorPayload::new("ROOM_QUERY_FAILED", "获取直播间信息失败", Some(detail))
        }
    })?;

    // 若真实房间号已在录制中（短号映射场景），幂等返回
    if let Some(real_arc) = state
        .rooms
        .lock()
        .ok()
        .and_then(|g| g.get(&info.real_room_id).cloned())
    {
        if let Ok(card) = real_arc.lock() {
            if matches!(
                card.status,
                LiveRoomStatus::Recording | LiveRoomStatus::Reconnecting
            ) && card.recording_task_id.is_some()
            {
                return Ok(card.clone());
            }
        }
    }

    let stream_url = info.flv_url.ok_or_else(|| {
        IpcErrorPayload::new("ROOM_OFFLINE", "目标直播间当前未开播或暂无可用直播流", None)
    })?;

    // 短号映射去重：若用户以短号订阅，启动时清理旧短号键避免出现重复卡片
    if req.room_id != info.real_room_id {
        if let Ok(mut guard) = state.rooms.lock() {
            guard.remove(&req.room_id);
        }
    }

    // 若该房间已有残留旧录制任务，先优雅取消再开启全新会话（避免嵌套锁）
    let prev_arc = state.rooms.lock().ok().and_then(|g| g.get(&info.real_room_id).cloned());
    if let Some(prev_arc) = prev_arc {
        if let Ok(mut prev_card) = prev_arc.lock() {
            if let Some(prev_tid) = prev_card.recording_task_id.take() {
                state.task_manager.cancel(&prev_tid);
            }
        }
    }

    let task_id = format!("rec-{}-{}", info.real_room_id, uuid::Uuid::new_v4().simple());
    let token = state.task_manager.register(&task_id);
    let server_url = state.current_server_url();
    let (session_id, hls_room_dir) = prepare_fresh_hls_session(&state.hls_root, info.real_room_id);
    let hls_url = format!("{server_url}/hls/{}/{session_id}/index.m3u8", info.real_room_id);

    let base_root = req
        .output_dir
        .as_deref()
        .and_then(normalize_user_dir_path)
        .unwrap_or_else(|| state.recordings_root.clone());
    let output_dir = build_room_recording_dir(&base_root, &info.anchor_name, info.real_room_id);
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let file_prefix =
        build_recording_file_prefix(&info.title, &info.anchor_name, info.real_room_id, &stamp);
    let expected_flv = output_dir.join(build_recording_segment_filename(&file_prefix, 1));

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
        recording_task_id: Some(task_id.clone()),
        save_dir: Some(output_dir.to_string_lossy().to_string()),
        flv_path: Some(expected_flv.to_string_lossy().to_string()),
        danmaku_density: Vec::new(),
    };

    let room_arc = Arc::new(Mutex::new(card.clone()));
    if let Ok(mut guard) = state.rooms.lock() {
        guard.insert(info.real_room_id, room_arc.clone());
    }
    let danmaku_recorder = Arc::new(Mutex::new(DanmakuRecorder::new(info.real_room_id)));
    if let Ok(mut ev_guard) = state.room_events.lock() {
        ev_guard.insert(info.real_room_id, danmaku_recorder.clone());
    }
    state.persist_workspace();

    let client = state.http_client.clone();
    let manager = state.task_manager.clone();
    let app_clone = app.clone();
    let task_id_clone = task_id.clone();
    let record_cookie = cookie.clone();
    let record_qn = req.qn;

    emit_progress(
        &app,
        TaskProgressEvent {
            task_id: task_id.clone(),
            kind: "record".to_string(),
            stage: "正在连接直播流并开启 FLV 时间戳修复与 HLS 时移转封装".to_string(),
            percent: 2.0,
            done: false,
            error: None,
        },
    );

    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<()>();
    let ready_app = app.clone();
    let ready_task_id = task_id.clone();
    tokio::spawn(async move {
        if ready_rx.await.is_ok() {
            emit_progress(
                &ready_app,
                TaskProgressEvent {
                    task_id: ready_task_id,
                    kind: "record".to_string(),
                    stage: "直播流已连接，正在后台持续录制与时移转封装".to_string(),
                    percent: 100.0,
                    done: true,
                    error: None,
                },
            );
        }
    });

    let token_status = token.clone();
    tokio::spawn(async move {
        let res = record_flv_stream_to_disk_with_options(
            client,
            stream_url,
            info.real_room_id,
            output_dir,
            Some(hls_room_dir),
            room_arc.clone(),
            token,
            LiveRecordOptions {
                cookie: record_cookie,
                preferred_qn: record_qn,
                danmaku_recorder: Some(danmaku_recorder),
                on_ready: Some(ready_tx),
                auto_reconnect: true,
            },
        )
        .await;
        manager.complete(&task_id_clone);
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
        emit_progress(
            &app_clone,
            TaskProgressEvent {
                task_id: task_id_clone,
                kind: "record".to_string(),
                stage: "录制任务已结束并完成分段与弹幕 XML 落盘".to_string(),
                percent: 100.0,
                done: true,
                error: res.err().map(|e| e.to_string()),
            },
        );
    });

    Ok(card)
}

#[tauri::command]
pub async fn stop_recording(
    state: State<'_, StudioAppState>,
    room_id: u64,
) -> Result<LiveRoomCard, IpcErrorPayload> {
    let room_arc = {
        let guard = state
            .rooms
            .lock()
            .map_err(|e| IpcErrorPayload::new("STATE_LOCK_ERROR", "读取录制状态失败", Some(e.to_string())))?;
        guard.get(&room_id).cloned()
    }
    .ok_or_else(|| IpcErrorPayload::new("ROOM_NOT_FOUND", "未找到该直播间订阅记录", None))?;

    let mut card = room_arc
        .lock()
        .map_err(|e| IpcErrorPayload::new("STATE_LOCK_ERROR", "更新直播间状态失败", Some(e.to_string())))?;
    if let Some(tid) = card.recording_task_id.take() {
        state.task_manager.cancel(&tid);
    }
    card.status = LiveRoomStatus::Live;
    card.timeshift_hls_url = None;
    card.bitrate_kbps = 0;
    let out = card.clone();
    drop(card);
    state.persist_workspace();
    Ok(out)
}

#[tauri::command]
pub async fn export_lossless_clip(
    app: AppHandle,
    state: State<'_, StudioAppState>,
    req: TimeshiftClipRequest,
) -> Result<TimeshiftClipResult, IpcErrorPayload> {
    let task_id = format!("clip-{}", uuid::Uuid::new_v4().simple());
    let token = state.task_manager.register(&task_id);
    emit_progress(
        &app,
        TaskProgressEvent {
            task_id: task_id.clone(),
            kind: "clip".to_string(),
            stage: "正在执行秒级 FFmpeg 无损切片 (-c copy)".to_string(),
            percent: 15.0,
            done: false,
            error: None,
        },
    );

    let ffmpeg = resolve_ffmpeg_binary();
    let server_url = state.current_server_url();
    let target_clips_dir = req
        .output_dir
        .as_deref()
        .and_then(normalize_user_dir_path)
        .unwrap_or_else(|| state.clips_root.clone());
    let result = run_lossless_clip(&ffmpeg, &req, &target_clips_dir, &server_url, token).await;
    state.task_manager.complete(&task_id);

    match result {
        Ok(mut res) => {
            if target_clips_dir != state.clips_root {
                res.clip.stream_url = build_stream_url_for_path(
                    std::path::Path::new(&res.clip.video_path),
                    &state.clips_root,
                    &state.local_media,
                    &server_url,
                );
            }
            if let Ok(mut guard) = state.clips.lock() {
                guard.insert(0, res.clip.clone());
            }
            state.persist_workspace();
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "clip".to_string(),
                    stage: "无损切片导出完成".to_string(),
                    percent: 100.0,
                    done: true,
                    error: None,
                },
            );
            Ok(res)
        }
        Err(err) => {
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "clip".to_string(),
                    stage: "无损切片失败".to_string(),
                    percent: 100.0,
                    done: true,
                    error: Some(err.to_string()),
                },
            );
            Err(IpcErrorPayload::new("LOSSLESS_CLIP_FAILED", "无损切片导出失败", Some(err.to_string())))
        }
    }
}

#[tauri::command]
pub async fn list_system_fonts(
    state: State<'_, StudioAppState>,
) -> Result<Vec<SystemFontItem>, IpcErrorPayload> {
    let server_url = state.current_server_url();
    Ok(scan_system_fonts(&state.font_dirs, &server_url))
}

#[tauri::command]
pub async fn get_ai_worker_health(
    state: State<'_, StudioAppState>,
) -> Result<AiWorkerHealth, IpcErrorPayload> {
    match state.ai_client.health().await {
        Ok(health) => Ok(health),
        Err(_) => Ok(AiWorkerHealth {
            ready: false,
            endpoint: state.ai_client.endpoint(),
            device: "offline".to_string(),
            vram_used_mb: 0,
            vram_total_mb: 0,
            active_model_id: "preset_asoul".to_string(),
            runtime_backend: "offline".to_string(),
        }),
    }
}

#[tauri::command]
pub async fn list_voiceprint_models(
    state: State<'_, StudioAppState>,
) -> Result<Vec<VoiceprintModelPack>, IpcErrorPayload> {
    state
        .ai_client
        .list_models()
        .await
        .map_err(|e| IpcErrorPayload::new("AI_WORKER_UNAVAILABLE", "无法从 AI Sidecar 读取声纹模型列表", Some(e.to_string())))
}

#[tauri::command]
pub async fn import_voiceprint_model_pack(
    state: State<'_, StudioAppState>,
    req: ImportModelPackRequest,
) -> Result<VoiceprintModelPack, IpcErrorPayload> {
    state
        .ai_client
        .import_model_pack(&req)
        .await
        .map_err(|e| IpcErrorPayload::new("MODEL_IMPORT_FAILED", "导入第三方声纹模型包失败", Some(e.to_string())))
}

#[tauri::command]
pub async fn list_enrolled_speakers(
    state: State<'_, StudioAppState>,
) -> Result<Vec<EnrolledSpeaker>, IpcErrorPayload> {
    state
        .ai_client
        .list_enrolled_speakers()
        .await
        .map_err(|e| IpcErrorPayload::new("SPEAKER_LIST_FAILED", "查询自定义声纹库失败", Some(e.to_string())))
}

#[tauri::command]
pub async fn enroll_custom_speaker(
    state: State<'_, StudioAppState>,
    req: EnrollSpeakerRequest,
) -> Result<EnrolledSpeaker, IpcErrorPayload> {
    state
        .ai_client
        .enroll_speaker(&req)
        .await
        .map_err(|e| IpcErrorPayload::new("SPEAKER_ENROLL_FAILED", "录入自定义声纹失败", Some(e.to_string())))
}

#[tauri::command]
pub async fn delete_enrolled_speaker(
    state: State<'_, StudioAppState>,
    speaker_id: String,
) -> Result<(), IpcErrorPayload> {
    state
        .ai_client
        .delete_speaker(&speaker_id)
        .await
        .map_err(|e| IpcErrorPayload::new("SPEAKER_DELETE_FAILED", "删除自定义声纹失败", Some(e.to_string())))
}

#[tauri::command]
pub async fn run_ai_subtitle_pipeline(
    app: AppHandle,
    state: State<'_, StudioAppState>,
    req: AiTranscribeRequest,
) -> Result<AiTranscribeResult, IpcErrorPayload> {
    let task_id = format!("ai-{}", uuid::Uuid::new_v4().simple());
    emit_progress(
        &app,
        TaskProgressEvent {
            task_id: task_id.clone(),
            kind: "ai-pipeline".to_string(),
            stage: "正在执行人声分离、FunASR 转写与声纹识别".to_string(),
            percent: 10.0,
            done: false,
            error: None,
        },
    );

    let result = state.ai_client.run_transcribe(&req).await;
    match result {
        Ok(res) => {
            if let Ok(mut guard) = state.clips.lock() {
                if let Some(clip) = guard.iter_mut().find(|c| c.clip_id == req.clip_id) {
                    clip.has_subtitles = true;
                }
            }
            state.persist_workspace();
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "ai-pipeline".to_string(),
                    stage: "AI 声纹字幕生成完成".to_string(),
                    percent: 100.0,
                    done: true,
                    error: None,
                },
            );
            Ok(res)
        }
        Err(err) => {
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "ai-pipeline".to_string(),
                    stage: "AI 字幕推理失败".to_string(),
                    percent: 100.0,
                    done: true,
                    error: Some(err.to_string()),
                },
            );
            Err(IpcErrorPayload::new("AI_PIPELINE_FAILED", "AI 字幕推理失败", Some(err.to_string())))
        }
    }
}

#[tauri::command]
pub async fn export_burn_in_video(
    app: AppHandle,
    state: State<'_, StudioAppState>,
    req: BurnInExportRequest,
) -> Result<BurnInExportResult, IpcErrorPayload> {
    let task_id = format!("burnin-{}", uuid::Uuid::new_v4().simple());
    let token = state.task_manager.register(&task_id);
    emit_progress(
        &app,
        TaskProgressEvent {
            task_id: task_id.clone(),
            kind: "burn-in".to_string(),
            stage: "正在调用硬件编码器硬压 ASS 字幕".to_string(),
            percent: 12.0,
            done: false,
            error: None,
        },
    );

    let ffmpeg = resolve_ffmpeg_binary();
    // Windows DirectWrite 默认包含 C:\Windows\Fonts，优先把用户级字体目录传给 libass fontsdir 以兼容用户自装字体
    let primary_font_dir = state.font_dirs.last().map(|p| p.as_path());
    let result = run_burn_in_export(&ffmpeg, &req, primary_font_dir, token).await;
    state.task_manager.complete(&task_id);

    match result {
        Ok(res) => {
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "burn-in".to_string(),
                    stage: "字幕硬压导出完成".to_string(),
                    percent: 100.0,
                    done: true,
                    error: None,
                },
            );
            Ok(res)
        }
        Err(err) => {
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "burn-in".to_string(),
                    stage: "字幕硬压失败".to_string(),
                    percent: 100.0,
                    done: true,
                    error: Some(err.to_string()),
                },
            );
            Err(IpcErrorPayload::new("BURN_IN_EXPORT_FAILED", "字幕硬压导出失败", Some(err.to_string())))
        }
    }
}

#[tauri::command]
pub async fn inspect_danmaku_xml(xml_path: String) -> Result<DanmakuXmlSummary, IpcErrorPayload> {
    inspect_danmaku_xml_file(std::path::Path::new(&xml_path)).map_err(|e| {
        IpcErrorPayload::new("DANMAKU_XML_READ_FAILED", "解析弹幕/SC XML 文件失败", Some(e.to_string()))
    })
}

#[tauri::command]
pub async fn load_danmaku_xml_events(
    xml_path: String,
) -> Result<DanmakuOverlayData, IpcErrorPayload> {
    load_danmaku_xml_overlay_data(std::path::Path::new(&xml_path)).map_err(|e| {
        IpcErrorPayload::new(
            "DANMAKU_XML_LOAD_FAILED",
            "加载弹幕/SC 预览数据失败",
            Some(e.to_string()),
        )
    })
}

#[tauri::command]
pub async fn export_multi_variant_video(
    app: AppHandle,
    state: State<'_, StudioAppState>,
    req: MultiVariantExportRequest,
) -> Result<MultiVariantExportResult, IpcErrorPayload> {
    let task_id = format!("multi-export-{}", uuid::Uuid::new_v4().simple());
    let token = state.task_manager.register(&task_id);
    emit_progress(
        &app,
        TaskProgressEvent {
            task_id: task_id.clone(),
            kind: "burn-in".to_string(),
            stage: format!("正在批量导出 {} 种成片方案（纯视频/字幕/弹幕/SC）", req.variants.len()),
            percent: 15.0,
            done: false,
            error: None,
        },
    );

    let ffmpeg = resolve_ffmpeg_binary();
    let primary_font_dir = state.font_dirs.last().map(|p| p.as_path());
    let mut effective_req = req;
    let resolved_dir = normalize_user_dir_path(&effective_req.output_dir)
        .unwrap_or_else(|| state.clips_root.clone());
    effective_req.output_dir = resolved_dir.to_string_lossy().to_string();
    let result = run_multi_variant_export(&ffmpeg, &effective_req, primary_font_dir, token).await;
    state.task_manager.complete(&task_id);

    match result {
        Ok(res) => {
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "burn-in".to_string(),
                    stage: format!("{} 种方案批量导出完成", res.outcomes.len()),
                    percent: 100.0,
                    done: true,
                    error: None,
                },
            );
            Ok(res)
        }
        Err(err) => {
            emit_progress(
                &app,
                TaskProgressEvent {
                    task_id,
                    kind: "burn-in".to_string(),
                    stage: "多方案批量导出失败".to_string(),
                    percent: 100.0,
                    done: true,
                    error: Some(err.to_string()),
                },
            );
            Err(IpcErrorPayload::new(
                "MULTI_EXPORT_FAILED",
                "多方案批量压制导出失败",
                Some(err.to_string()),
            ))
        }
    }
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> Result<(), IpcErrorPayload> {
    reveal_path_in_file_manager(&path).map_err(|e| {
        IpcErrorPayload::new(
            "REVEAL_EXPLORER_FAILED",
            "无法在资源管理器中打开该路径",
            Some(e.to_string()),
        )
    })
}

#[tauri::command]
pub async fn cancel_task(
    state: State<'_, StudioAppState>,
    task_id: String,
) -> Result<(), IpcErrorPayload> {
    state.task_manager.cancel(&task_id);
    Ok(())
}

#[tauri::command]
pub async fn register_local_video(
    state: State<'_, StudioAppState>,
    video_path: String,
) -> Result<RegisteredLocalMedia, IpcErrorPayload> {
    let base_url = state.current_server_url();
    let trimmed = video_path.trim().trim_matches('"').trim_matches('\'');
    let orig_path = PathBuf::from(trimmed);
    let cache_dir = state
        .clips_root
        .parent()
        .unwrap_or(&state.clips_root)
        .join("preview_cache");
    let playable_path = ensure_browser_playable_mp4(&orig_path, &cache_dir).await;
    let reg = register_local_media_with_playable(
        &state.local_media,
        &base_url,
        &orig_path,
        &playable_path,
    )
    .map_err(|e| {
        IpcErrorPayload::new("LOCAL_MEDIA_NOT_FOUND", "导入本地视频失败", Some(e.to_string()))
    })?;
    if let Ok(mut guard) = state.clips.lock() {
        if let Some(existing) = guard
            .iter_mut()
            .find(|c| c.video_path.eq_ignore_ascii_case(&reg.video_path))
        {
            existing.stream_url = reg.stream_url.clone();
            if existing.danmaku_xml_path.is_none() {
                existing.danmaku_xml_path = reg.danmaku_xml_path.clone();
            }
        } else {
            guard.insert(
                0,
                ClipAsset {
                    clip_id: format!("local-{}", uuid::Uuid::new_v4().simple()),
                    title: reg.title.clone(),
                    room_id: None,
                    video_path: reg.video_path.clone(),
                    stream_url: reg.stream_url.clone(),
                    duration_sec: 30.0,
                    width: 1920,
                    height: 1080,
                    fps: 60.0,
                    has_subtitles: false,
                    danmaku_xml_path: reg.danmaku_xml_path.clone(),
                    created_at: chrono::Utc::now().to_rfc3339(),
                },
            );
        }
    }
    state.persist_workspace();
    Ok(reg)
}

#[tauri::command]
pub async fn get_bili_auth_status(
    state: State<'_, StudioAppState>,
) -> Result<BiliAuthStatus, IpcErrorPayload> {
    let Some(cookie) = state.current_cookie() else {
        return Ok(logged_out_status());
    };
    match verify_bili_cookie(&state.http_client, &cookie).await {
        Ok(status) => Ok(status),
        Err(_) => {
            let (_, cached) = load_persisted_bili_auth(&state.bili_auth_file);
            Ok(cached)
        }
    }
}

#[tauri::command]
pub async fn generate_bili_qr(
    state: State<'_, StudioAppState>,
) -> Result<BiliQrCodeSession, IpcErrorPayload> {
    core_generate_bili_qr(&state.http_client)
        .await
        .map_err(|e| IpcErrorPayload::new("BILI_QR_FAILED", "生成 B 站登录二维码失败", Some(e.to_string())))
}

#[tauri::command]
pub async fn poll_bili_qr(
    state: State<'_, StudioAppState>,
    qrcode_key: String,
) -> Result<BiliQrPollResult, IpcErrorPayload> {
    let (res, maybe_cookie) = core_poll_bili_qr(&state.http_client, &qrcode_key)
        .await
        .map_err(|e| IpcErrorPayload::new("BILI_QR_POLL_FAILED", "轮询扫码状态失败", Some(e.to_string())))?;
    if let (Some(cookie), Some(auth)) = (maybe_cookie, res.auth.as_ref()) {
        if let Ok(mut guard) = state.bili_cookie.lock() {
            *guard = Some(cookie.clone());
        }
        let _ = persist_bili_auth(&state.bili_auth_file, &cookie, auth);
    }
    Ok(res)
}

#[tauri::command]
pub async fn login_bili_cookie(
    state: State<'_, StudioAppState>,
    cookie: String,
) -> Result<BiliAuthStatus, IpcErrorPayload> {
    let status = verify_bili_cookie(&state.http_client, &cookie)
        .await
        .map_err(|e| IpcErrorPayload::new("BILI_COOKIE_VERIFY_FAILED", "校验 B 站 Cookie 失败", Some(e.to_string())))?;
    if !status.logged_in {
        return Err(IpcErrorPayload::new(
            "BILI_COOKIE_INVALID",
            "Cookie 无效或已过期，请确认包含有效 SESSDATA",
            None,
        ));
    }
    if let Ok(mut guard) = state.bili_cookie.lock() {
        *guard = Some(cookie.trim().to_string());
    }
    let _ = persist_bili_auth(&state.bili_auth_file, cookie.trim(), &status);
    Ok(status)
}

#[tauri::command]
pub async fn logout_bili(
    state: State<'_, StudioAppState>,
) -> Result<BiliAuthStatus, IpcErrorPayload> {
    if let Ok(mut guard) = state.bili_cookie.lock() {
        *guard = None;
    }
    clear_persisted_bili_auth(&state.bili_auth_file);
    Ok(logged_out_status())
}

#[tauri::command]
pub async fn check_bili_cookie_valid(
    state: State<'_, StudioAppState>,
) -> Result<BiliCookieCheckResult, IpcErrorPayload> {
    let checked_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let Some(cookie) = state.current_cookie() else {
        return Ok(BiliCookieCheckResult {
            valid: false,
            expired: false,
            message: "当前尚未登录 B 站账号".to_string(),
            checked_at,
            auth: logged_out_status(),
        });
    };
    let check_client = Client::builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .unwrap_or_else(|_| state.http_client.clone());
    let status = verify_bili_cookie(&check_client, &cookie)
        .await
        .map_err(|e| {
            IpcErrorPayload::new(
                "BILI_COOKIE_CHECK_NETWORK_ERROR",
                "连接 B 站服务器检测登录态失败，请检查网络",
                Some(e.to_string()),
            )
        })?;
    if status.logged_in {
        let _ = persist_bili_auth(&state.bili_auth_file, &cookie, &status);
        Ok(BiliCookieCheckResult {
            valid: true,
            expired: false,
            message: format!(
                "Cookie 有效，登录正常（{} · {}）",
                status.uname.as_deref().unwrap_or("已登录"),
                if status.vip_status == 1 { "大会员/原画" } else { "原画就绪" }
            ),
            checked_at,
            auth: status,
        })
    } else {
        Ok(BiliCookieCheckResult {
            valid: false,
            expired: true,
            message: "当前保存的 B 站 Cookie 已过期或已失效，请重新扫码或更新 Cookie".to_string(),
            checked_at,
            auth: logged_out_status(),
        })
    }
}

#[tauri::command]
pub async fn list_ai_model_assets(
    state: State<'_, StudioAppState>,
) -> Result<Vec<AiModelAssetStatus>, IpcErrorPayload> {
    Ok(inspect_model_assets(
        &state.models_root,
        state.fallback_models_root.as_deref(),
        &state.model_downloads,
    ))
}

#[tauri::command]
pub async fn download_ai_model_asset(
    app: AppHandle,
    state: State<'_, StudioAppState>,
    req: DownloadModelRequest,
) -> Result<AiModelAssetStatus, IpcErrorPayload> {
    let asset_id = req.asset_id.trim().to_string();
    let mirror = req
        .mirror
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| "hf-mirror".to_string());

    {
        if let Ok(guard) = state.model_downloads.lock() {
            if guard.get(&asset_id).map(|r| r.downloading).unwrap_or(false) {
                return Err(IpcErrorPayload::new(
                    "MODEL_ALREADY_DOWNLOADING",
                    "该模型正在下载中，请等待完成",
                    None,
                ));
            }
        }
    }

    let task_id = format!("model-dl-{asset_id}-{}", uuid::Uuid::new_v4().simple());
    let token = state.task_manager.register(&task_id);
    if let Ok(mut guard) = state.model_downloads.lock() {
        let entry = guard.entry(asset_id.clone()).or_default();
        entry.downloading = true;
        entry.progress_percent = 0.0;
        entry.downloaded_mb = 0.0;
        entry.error = None;
        entry.task_id = Some(task_id.clone());
    }

    let client = state.http_client.clone();
    let primary_dir = state.models_root.clone();
    let fallback_dir = state.fallback_models_root.clone();
    let downloads_map = state.model_downloads.clone();
    let manager = state.task_manager.clone();
    let app_clone = app.clone();
    let asset_id_bg = asset_id.clone();
    let task_id_bg = task_id.clone();

    tokio::spawn(async move {
        let res = core_download_model_asset(
            &client,
            &asset_id_bg,
            &primary_dir,
            fallback_dir.as_deref(),
            &mirror,
            downloads_map.clone(),
            token,
        )
        .await;
        manager.complete(&task_id_bg);
        match res {
            Ok(()) => {
                emit_progress(
                    &app_clone,
                    TaskProgressEvent {
                        task_id: task_id_bg,
                        kind: "model-download".to_string(),
                        stage: format!("模型 {asset_id_bg} 下载完成"),
                        percent: 100.0,
                        done: true,
                        error: None,
                    },
                );
            }
            Err(err) => {
                if let Ok(mut guard) = downloads_map.lock() {
                    let entry = guard.entry(asset_id_bg.clone()).or_default();
                    entry.downloading = false;
                    entry.error = Some(err.to_string());
                    entry.task_id = None;
                }
                emit_progress(
                    &app_clone,
                    TaskProgressEvent {
                        task_id: task_id_bg,
                        kind: "model-download".to_string(),
                        stage: format!("模型 {asset_id_bg} 下载中断"),
                        percent: 100.0,
                        done: true,
                        error: Some(err.to_string()),
                    },
                );
            }
        }
    });

    let list = inspect_model_assets(
        &state.models_root,
        state.fallback_models_root.as_deref(),
        &state.model_downloads,
    );
    list.into_iter()
        .find(|m| m.id == asset_id)
        .ok_or_else(|| IpcErrorPayload::new("MODEL_NOT_FOUND", "未找到指定模型资产", None))
}

#[tauri::command]
pub async fn cancel_ai_model_download(
    state: State<'_, StudioAppState>,
    asset_id: String,
) -> Result<(), IpcErrorPayload> {
    if let Ok(mut guard) = state.model_downloads.lock() {
        if let Some(entry) = guard.get_mut(&asset_id) {
            if let Some(tid) = entry.task_id.take() {
                state.task_manager.cancel(&tid);
            }
            entry.downloading = false;
            entry.error = Some("已手动取消下载".to_string());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_ai_model_asset(
    state: State<'_, StudioAppState>,
    asset_id: String,
) -> Result<(), IpcErrorPayload> {
    let _ = cancel_ai_model_download(state.clone(), asset_id.clone()).await;
    core_delete_model_asset(&asset_id, &state.models_root).map_err(|e| {
        IpcErrorPayload::new("MODEL_DELETE_FAILED", "删除本地模型失败", Some(e.to_string()))
    })
}
