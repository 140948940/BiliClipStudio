//! 无头核心业务模块（严禁导入或持有 Tauri AppHandle）。

pub mod ai_bridge;
pub mod bili_auth;
pub mod danmaku;
pub mod danmaku_ass;
pub mod ffmpeg;
pub mod flv_repair;
pub mod font_scanner;
pub mod live_recorder;
pub mod local_server;
pub mod model_downloader;
pub mod task_manager;
pub mod workspace_store;
