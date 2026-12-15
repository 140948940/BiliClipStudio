pub mod commands;
pub mod core;
pub mod models;

use crate::commands::StudioAppState;
use crate::core::ai_bridge::ensure_ai_worker_sidecar;
use crate::core::local_server::spawn_local_server_with_shared;
use tauri::{Manager, RunEvent, WindowEvent};

fn resolve_default_work_root() -> std::path::PathBuf {
    if let Ok(env_root) = std::env::var("BILICLIP_WORK_ROOT") {
        if !env_root.trim().is_empty() {
            return std::path::PathBuf::from(env_root);
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("src-tauri").is_dir() {
            return cwd.join("biliclip-recordings");
        }
        if cwd.ends_with("src-tauri") {
            if let Some(parent) = cwd.parent() {
                return parent.join("biliclip-recordings");
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return std::path::PathBuf::from(profile)
                .join("Videos")
                .join("BiliClipStudio");
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            return std::path::PathBuf::from(local_app).join("BiliClipStudio");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            return std::path::PathBuf::from(home)
                .join("Videos")
                .join("BiliClipStudio");
        }
    }
    std::env::temp_dir().join("biliclip-recordings")
}

/// 启动 Tauri v2 桌面运行时、挂载本地 axum 时移/字体服务并注册退出全量任务清理。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .try_init();
    let work_root = resolve_default_work_root();
    let ai_log_dir = work_root.clone();
    let ai_endpoint =
        std::env::var("BILICLIP_AI_URL").unwrap_or_else(|_| "http://127.0.0.1:18421".to_string());
    let app_state = StudioAppState::new(work_root, ai_endpoint);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .setup(move |app| {
            let handle = app.handle().clone();
            let log_dir = ai_log_dir.clone();
            let state = handle.state::<StudioAppState>();
            let cancel = state.task_manager.register("local-axum-server");
            let bound = tauri::async_runtime::block_on(spawn_local_server_with_shared(
                18420,
                state.hls_root.clone(),
                state.clips_root.clone(),
                state.recordings_root.clone(),
                state.font_dirs.clone(),
                state.local_media.clone(),
                state.bili_cookie.clone(),
                state.bili_auth_file.clone(),
                cancel,
            ));
            let media_port = match bound {
                Ok((bound_url, port)) => {
                    if let Ok(mut guard) = state.local_server_url.lock() {
                        *guard = bound_url;
                    }
                    Some(port)
                }
                Err(_) => None,
            };
            // 绑定真实端口后再加载本地持久化直播间与切片，确保所有 streamUrl 指向当前实际端口
            state.hydrate_persisted_workspace();

            let ai_cancel = state.task_manager.register("python-ai-sidecar");
            let ai_client = state.ai_client.clone();
            tauri::async_runtime::spawn(async move {
                ensure_ai_worker_sidecar(ai_client, 18421, media_port, Some(log_dir), ai_cancel)
                    .await;
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                let state = window.state::<StudioAppState>();
                state.task_manager.cancel_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_local_server_url,
            commands::detect_hardware_encoder,
            commands::list_live_rooms,
            commands::refresh_live_rooms_status,
            commands::subscribe_live_room,
            commands::remove_live_room,
            commands::get_room_live_events,
            commands::list_clips,
            commands::remove_clip,
            commands::start_recording,
            commands::stop_recording,
            commands::export_lossless_clip,
            commands::list_system_fonts,
            commands::get_ai_worker_health,
            commands::list_voiceprint_models,
            commands::import_voiceprint_model_pack,
            commands::list_enrolled_speakers,
            commands::enroll_custom_speaker,
            commands::delete_enrolled_speaker,
            commands::run_ai_subtitle_pipeline,
            commands::export_burn_in_video,
            commands::inspect_danmaku_xml,
            commands::load_danmaku_xml_events,
            commands::export_multi_variant_video,
            commands::reveal_in_explorer,
            commands::cancel_task,
            commands::register_local_video,
            commands::get_bili_auth_status,
            commands::check_bili_cookie_valid,
            commands::generate_bili_qr,
            commands::poll_bili_qr,
            commands::login_bili_cookie,
            commands::logout_bili,
            commands::list_ai_model_assets,
            commands::download_ai_model_asset,
            commands::cancel_ai_model_download,
            commands::delete_ai_model_asset,
        ])
        .build(tauri::generate_context!())
        .expect("error while building BiliClip Studio tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            let state = app_handle.state::<StudioAppState>();
            state.task_manager.cancel_all();
        }
    });
}
