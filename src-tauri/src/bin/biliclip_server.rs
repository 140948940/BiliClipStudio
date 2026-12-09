use biliclip_studio_lib::core::local_server::{
    bind_sequential_tcp_listener, build_local_router, default_system_font_dirs, LocalServerState,
};
use std::path::PathBuf;
use std::sync::Arc;

/// 独立运行的本地 Rust 流媒体与录制 HTTP 服务（支持端口占用时自动顺延 `n, n+1, n+2...`）。
#[tokio::main]
async fn main() {
    let preferred_port: u16 = std::env::var("BILICLIP_SERVER_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(18420);

    let work_root = std::env::var("BILICLIP_WORK_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            std::env::current_dir()
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("biliclip-recordings")
        });

    let hls_root = work_root.join("hls");
    let clips_root = work_root.join("clips");
    let recordings_root = work_root.join("recordings");

    let (listener, port) = bind_sequential_tcp_listener(preferred_port, 64)
        .await
        .expect("bind local biliclip_server");
    let base_url = format!("http://127.0.0.1:{port}");

    let state = Arc::new(LocalServerState::new(
        base_url.clone(),
        hls_root,
        clips_root.clone(),
        recordings_root.clone(),
        default_system_font_dirs(),
    ));
    let router = build_local_router(state.clone());

    println!("BiliClip Studio Local Media Server listening at {base_url}");
    println!("  Recordings dir: {}", recordings_root.display());
    println!("  Clips dir:      {}", clips_root.display());

    let _ = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            state.task_manager.cancel_all();
        })
        .await;
}
