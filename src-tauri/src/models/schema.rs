use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// 直播间录制运行状态（与前端 LiveRoomStatus 1:1 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LiveRoomStatus {
    Offline,
    Live,
    Recording,
    Reconnecting,
    Error,
}

/// FFmpeg 支持的硬件/软件视频编码器标识（与前端 HardwareEncoder 1:1 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HardwareEncoder {
    #[serde(rename = "h264_nvenc")]
    H264Nvenc,
    #[serde(rename = "h264_qsv")]
    H264Qsv,
    #[serde(rename = "h264_videotoolbox")]
    H264Videotoolbox,
    #[serde(rename = "libx264")]
    Libx264,
}

/// 声纹模型推理模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VoiceprintInferenceMode {
    Embedding,
    Classifier,
}

/// 每 5 秒聚合一次的直播弹幕高能密度采样点。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuDensityPoint {
    pub offset_sec: u64,
    pub count: u32,
    pub intensity: f64,
}

/// 左侧订阅栏中的 B 站直播间卡片信息。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveRoomCard {
    pub room_id: u64,
    pub anchor_name: String,
    pub title: String,
    pub status: LiveRoomStatus,
    pub bitrate_kbps: u32,
    pub duration_sec: u64,
    pub repaired_timestamp_count: u64,
    pub segment_count: u32,
    pub timeshift_hls_url: Option<String>,
    pub save_dir: Option<String>,
    pub flv_path: Option<String>,
    pub recording_task_id: Option<String>,
    pub danmaku_density: Vec<DanmakuDensityPoint>,
}

/// 已截取或导入的本地视频切片资产。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipAsset {
    pub clip_id: String,
    pub title: String,
    pub room_id: Option<u64>,
    pub video_path: String,
    pub stream_url: String,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_subtitles: bool,
    pub danmaku_xml_path: Option<String>,
    pub created_at: String,
}

/// Aegisub ASS v4+ 单个样式定义。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssStyle {
    pub name: String,
    pub speaker_id: String,
    pub speaker_label: String,
    pub font_name: String,
    pub font_size: u32,
    pub primary_color_hex: String,
    pub secondary_color_hex: String,
    pub outline_color_hex: String,
    pub back_color_hex: String,
    pub bold: bool,
    pub italic: bool,
    pub outline_width: f64,
    pub shadow_depth: f64,
    pub alignment: u8,
    pub margin_l: u32,
    pub margin_r: u32,
    pub margin_v: u32,
}

/// FunASR 词级时间戳条目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordTimestamp {
    pub word: String,
    pub start_sec: f64,
    pub end_sec: f64,
}

/// ASS `[Events]` 对话行结构。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleLine {
    pub id: String,
    pub layer: u32,
    pub start_sec: f64,
    pub end_sec: f64,
    pub style_name: String,
    pub speaker_id: String,
    pub speaker_label: String,
    pub confidence: f64,
    pub is_overlap: bool,
    pub raw_ass_tags: String,
    pub text: String,
    pub words: Vec<WordTimestamp>,
}

/// 完整 ASS v4+ 字幕文档模型。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssDocument {
    pub title: String,
    pub play_res_x: u32,
    pub play_res_y: u32,
    pub script_info_extras: BTreeMap<String, String>,
    pub styles: Vec<AssStyle>,
    pub lines: Vec<SubtitleLine>,
}

/// 声纹模型包内单个预置成员定义。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceprintMemberSlot {
    pub speaker_id: String,
    pub display_name: String,
    pub accent_color_hex: String,
    pub default_style_name: String,
    pub default_alignment: u8,
}

/// 可扩展声纹模型包清单。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceprintModelPack {
    pub model_id: String,
    pub display_name: String,
    pub version: String,
    pub source_ref: String,
    pub weights_file: String,
    pub weights_ready: bool,
    pub inference_mode: VoiceprintInferenceMode,
    pub sample_rate: u32,
    pub feature_dim: u32,
    pub threshold: f64,
    pub is_builtin: bool,
    pub manifest_valid: bool,
    pub members: Vec<VoiceprintMemberSlot>,
}

/// 用户通过干声样本注册到本地 SQLite 声纹库的自定义主播。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrolledSpeaker {
    pub speaker_id: String,
    pub display_name: String,
    pub style_name: String,
    pub accent_color_hex: String,
    pub default_alignment: u8,
    pub sample_duration_sec: f64,
    pub embedding_dim: u32,
    pub created_at: String,
}

/// Python AI Sidecar 健康与硬件状态快照。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiWorkerHealth {
    pub ready: bool,
    pub endpoint: String,
    pub device: String,
    pub vram_used_mb: u32,
    pub vram_total_mb: u32,
    pub active_model_id: String,
    pub runtime_backend: String,
}

/// 异步长任务实时进度事件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressEvent {
    pub task_id: String,
    pub kind: String,
    pub stage: String,
    pub percent: f64,
    pub done: bool,
    pub error: Option<String>,
}

/// 前后端统一结构化 IPC 错误载荷。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcErrorPayload {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
}

impl IpcErrorPayload {
    /// 构造带机器可读错误码的标准化 IPC 错误。
    pub fn new(code: impl Into<String>, message: impl Into<String>, detail: Option<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail,
        }
    }
}

/// 启动直播录制请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRecordingRequest {
    pub room_id: u64,
    pub output_dir: Option<String>,
    #[serde(default)]
    pub qn: Option<u32>,
}

/// 时移秒级无损切片请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeshiftClipRequest {
    pub room_id: u64,
    pub input_path: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub title: String,
    #[serde(default)]
    pub output_dir: Option<String>,
}

/// 无损切片结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeshiftClipResult {
    pub clip: ClipAsset,
    pub ffmpeg_command_preview: String,
}

/// 四阶段 AI 字幕推理请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTranscribeRequest {
    pub clip_id: String,
    pub media_path: String,
    pub model_id: String,
    pub threshold: f64,
    pub enable_vocal_separation: bool,
    pub enable_overlap_detection: bool,
    pub video_width: u32,
    pub video_height: u32,
}

/// 四阶段 AI 字幕推理返回结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTranscribeResult {
    pub document: AssDocument,
    pub ass_text: String,
    pub vocal_track_path: Option<String>,
    pub elapsed_ms: u64,
    pub model_id: String,
}

/// FFmpeg 硬压字幕导出请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BurnInExportRequest {
    pub input_video_path: String,
    pub ass_content: String,
    pub output_video_path: String,
    pub preferred_encoder: Option<HardwareEncoder>,
    pub quality: Option<u32>,
}

/// FFmpeg 硬压字幕导出结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BurnInExportResult {
    pub output_video_path: String,
    pub encoder_used: HardwareEncoder,
    pub file_size_bytes: u64,
    pub elapsed_ms: u64,
}

/// 系统字体扫描结果项。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontItem {
    pub family_name: String,
    pub file_name: String,
    pub url: String,
}

/// 第三方声纹 zip 模型包导入请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportModelPackRequest {
    pub zip_path: String,
}

/// 干声样本录入 SQLite 声纹库请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollSpeakerRequest {
    pub display_name: String,
    pub style_name: String,
    pub accent_color_hex: String,
    pub default_alignment: u8,
    pub sample_audio_path: String,
}

/// B 站登录状态（用于解锁原画 1080P/60fps 高清直播流）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliAuthStatus {
    pub logged_in: bool,
    pub uid: Option<u64>,
    pub uname: Option<String>,
    pub vip_status: u8,
}

/// B 站 App 扫码登录二维码会话。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliQrCodeSession {
    pub url: String,
    pub qrcode_key: String,
}

/// B 站扫码登录轮询结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliQrPollResult {
    pub status: String,
    pub message: String,
    pub auth: Option<BiliAuthStatus>,
}

/// B 站当前登录 Cookie 实时在线有效性检测结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliCookieCheckResult {
    pub valid: bool,
    pub expired: bool,
    pub message: String,
    pub checked_at: String,
    pub auth: BiliAuthStatus,
}

/// 已注册到本地流媒体服务的本地视频素材信息（含自动探测到的伴随弹幕/SC XML）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredLocalMedia {
    pub stream_url: String,
    pub title: String,
    pub video_path: String,
    #[serde(default)]
    pub danmaku_xml_path: Option<String>,
    #[serde(default)]
    pub danmaku_count: usize,
    #[serde(default)]
    pub super_chat_count: usize,
}

/// 单个弹幕/SC XML 文件的统计摘要。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuXmlSummary {
    pub xml_path: String,
    pub danmaku_count: usize,
    pub super_chat_count: usize,
    pub gift_count: usize,
    pub guard_count: usize,
}

/// 供前端视频画布实时渲染预览使用的弹幕与 SC 全量事件数据集。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuOverlayData {
    pub xml_path: String,
    pub danmaku: Vec<LiveDanmakuEntry>,
    pub super_chats: Vec<LiveSuperChatEntry>,
}

/// 多方案批量导出中的单个成片变体配置（纯视频 / 纯字幕 / 带弹幕 / 带 SC / 全量组合）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportVariantSpec {
    pub variant_id: String,
    pub label: String,
    pub include_subtitles: bool,
    pub include_danmaku: bool,
    pub include_sc: bool,
}

/// 一次勾选多种方案同时批量导出视频的请求载荷。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiVariantExportRequest {
    pub input_video_path: String,
    pub output_dir: String,
    pub base_name: String,
    pub ass_content: String,
    #[serde(default)]
    pub danmaku_xml_path: Option<String>,
    pub video_width: u32,
    pub video_height: u32,
    #[serde(default)]
    pub preferred_encoder: Option<HardwareEncoder>,
    #[serde(default)]
    pub quality: Option<u32>,
    pub variants: Vec<ExportVariantSpec>,
}

/// 单个方案的导出结果明细。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportVariantOutcome {
    pub variant_id: String,
    pub label: String,
    pub output_video_path: String,
    pub encoder_used: String,
    pub file_size_bytes: u64,
    pub elapsed_ms: u64,
}

/// 多方案批量导出总结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiVariantExportResult {
    pub outcomes: Vec<ExportVariantOutcome>,
    pub total_elapsed_ms: u64,
}

/// 应用内可下载的 AI 语音识别与声纹模型资产状态。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelAssetStatus {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub size_hint_mb: u32,
    pub required: bool,
    pub installed: bool,
    pub local_path: String,
    pub downloading: bool,
    pub progress_percent: f64,
    pub downloaded_mb: f64,
    pub total_mb: f64,
    pub error: Option<String>,
}

/// 发起软件内 AI/声纹模型下载请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadModelRequest {
    pub asset_id: String,
    #[serde(default)]
    pub mirror: Option<String>,
}

/// 单条实时弹幕前端展示记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveDanmakuEntry {
    pub offset_sec: f64,
    pub timestamp: i64,
    pub uid: u64,
    pub user_name: String,
    pub color: u32,
    pub text: String,
}

/// 单条 B 站醒目留言 (SuperChat / SC) 记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSuperChatEntry {
    pub offset_sec: f64,
    pub timestamp: i64,
    pub uid: u64,
    pub user_name: String,
    pub price_cny: f64,
    pub duration_sec: u32,
    pub message: String,
}

/// 单条付费礼物记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveGiftEntry {
    pub offset_sec: f64,
    pub timestamp: i64,
    pub uid: u64,
    pub user_name: String,
    pub gift_name: String,
    pub count: u32,
    pub price_cny: f64,
}

/// 单条大航海（舰长/提督/总督）记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveGuardEntry {
    pub offset_sec: f64,
    pub timestamp: i64,
    pub uid: u64,
    pub user_name: String,
    pub guard_level: u8,
    pub guard_name: String,
    pub count: u32,
    pub price_cny: f64,
}

/// 直播间实时弹幕、SC、礼物与落盘路径汇总快照。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveEventsSnapshot {
    pub room_id: u64,
    pub danmaku_xml_path: Option<String>,
    pub events_json_path: Option<String>,
    pub danmaku_count: usize,
    pub super_chat_count: usize,
    pub gift_count: usize,
    pub guard_count: usize,
    pub recent_danmaku: Vec<LiveDanmakuEntry>,
    pub super_chats: Vec<LiveSuperChatEntry>,
    pub guards: Vec<LiveGuardEntry>,
}
