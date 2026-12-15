use crate::core::danmaku::{stream_bilibili_danmaku_ws_with_cookie, DanmakuRecorder};
use crate::core::ffmpeg::{configure_no_window, resolve_ffmpeg_binary};
use crate::core::flv_repair::{
    extract_flv_tag_timestamp_ms, rebase_flv_chunk_for_continuous_pipe, FlvRepairOutput,
    FlvTimestampRepairer,
};
use crate::models::schema::{LiveRoomCard, LiveRoomStatus};
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use reqwest::Client;
use serde::Deserialize;
use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

const BILI_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CHUNK_READ_TIMEOUT: Duration = Duration::from_secs(15);
const HLS_PIPE_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const DANMAKU_FLUSH_INTERVAL: Duration = Duration::from_secs(10);
const FLV_FILE_FLUSH_INTERVAL: Duration = Duration::from_secs(2);

/// 直播录制增强配置（支持登录 Cookie、目标画质、共享弹幕/SC 录制器、就绪通知与自动重连）。
#[derive(Default)]
pub struct LiveRecordOptions {
    /// 可选 B 站登录 Cookie（用于拉取原画流及带身份的弹幕/SC 令牌）。
    pub cookie: Option<String>,
    /// 目标录制画质 `qn`（10000=原画 / 20000=4K / 400=蓝光 等）。
    pub preferred_qn: Option<u32>,
    /// 外部共享的弹幕/SC 录制器（便于后端实时向前端返回弹幕与 SC 快照）。
    pub danmaku_recorder: Option<Arc<Mutex<DanmakuRecorder>>>,
    /// 收到首个有效媒体字节时的就绪通知通道。
    pub on_ready: Option<tokio::sync::oneshot::Sender<()>>,
    /// 是否在 CDN 断流/超时后自动重新获取流地址并无缝分段续录（默认开启，参考 BililiveRecorder）。
    pub auto_reconnect: bool,
}

/// B 站直播间开播状态与真实流解析结果。
#[derive(Debug, Clone)]
pub struct ResolvedBiliRoom {
    pub room_id: u64,
    pub real_room_id: u64,
    pub anchor_name: String,
    pub title: String,
    pub is_live: bool,
    pub flv_url: Option<String>,
}

#[derive(Deserialize)]
struct RoomInfoResp {
    #[serde(default)]
    code: i64,
    #[serde(default)]
    message: String,
    data: Option<RoomInfoData>,
}

#[derive(Deserialize)]
struct RoomInfoData {
    room_id: u64,
    uid: u64,
    title: String,
    live_status: u8,
}

#[derive(Deserialize)]
struct MasterInfoResp {
    data: Option<MasterInfoData>,
}

#[derive(Deserialize)]
struct MasterInfoData {
    info: Option<MasterUserInfo>,
}

#[derive(Deserialize)]
struct MasterUserInfo {
    uname: String,
}

#[derive(Deserialize)]
struct PlayInfoResp {
    #[serde(default)]
    code: i64,
    #[serde(default)]
    message: String,
    data: Option<PlayInfoData>,
}

#[derive(Deserialize)]
struct PlayInfoData {
    playurl_info: Option<PlayUrlInfo>,
}

#[derive(Deserialize)]
struct PlayUrlInfo {
    playurl: Option<PlayUrl>,
}

#[derive(Deserialize)]
struct PlayUrl {
    stream: Vec<StreamEntry>,
}

#[derive(Deserialize)]
struct StreamEntry {
    format: Vec<FormatEntry>,
}

#[derive(Deserialize)]
struct FormatEntry {
    format_name: String,
    codec: Vec<CodecEntry>,
}

#[derive(Deserialize)]
struct CodecEntry {
    #[serde(default)]
    codec_name: String,
    #[serde(default)]
    current_qn: u32,
    #[serde(default)]
    accept_qn: Vec<u32>,
    base_url: String,
    url_info: Vec<UrlInfoEntry>,
}

#[derive(Deserialize)]
struct UrlInfoEntry {
    host: String,
    extra: String,
}

/// 生成进程级稳定 `buvid3` Cookie（对标 BililiveRecorder `HttpApiClient`，未登录时防止 B 站轮询返回 412 风控）。
pub fn effective_bili_cookie(user_cookie: Option<&str>) -> String {
    if let Some(ck) = user_cookie.map(str::trim).filter(|c| !c.is_empty()) {
        return ck.to_string();
    }
    static FALLBACK_BUVID3: OnceLock<String> = OnceLock::new();
    let buvid = FALLBACK_BUVID3.get_or_init(|| {
        let id = uuid::Uuid::new_v4().to_string().to_uppercase();
        format!("buvid3={id}12345infoc")
    });
    buvid.clone()
}

/// 判断 IO 错误是否为磁盘空间已满（对标 BililiveRecorder `HR_ERROR_DISK_FULL`，立即停止重试防止死循环）。
pub fn is_disk_full_error(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::StorageFull {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        if matches!(err.raw_os_error(), Some(39) | Some(112)) {
            return true;
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if matches!(err.raw_os_error(), Some(28)) {
            return true;
        }
    }
    false
}

/// 打开唯一录播文件（对标 BililiveRecorder `FileMode.CreateNew`：若同秒文件已存在则追加 `_rN`，绝不截断覆盖已有录播）。
pub fn open_unique_recording_file(preferred_path: &Path) -> std::io::Result<(PathBuf, File)> {
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(preferred_path)
    {
        Ok(f) => return Ok((preferred_path.to_path_buf(), f)),
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
        Err(_) => {}
    }

    let parent = preferred_path.parent().unwrap_or_else(|| Path::new("."));
    let stem = preferred_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let ext = preferred_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("flv");

    for retry in 2..=999u32 {
        let candidate = parent.join(format!("{stem}_r{retry}.{ext}"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(f) => return Ok((candidate, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }

    let fallback = parent.join(format!(
        "{stem}_{}.{ext}",
        uuid::Uuid::new_v4().simple()
    ));
    let f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&fallback)?;
    Ok((fallback, f))
}

/// 在 B 站返回的 `accept_qn` 列表中为期望画质 `preferred_qn` 选择最佳实际可用画质（无精确匹配时向下回退最高可用画质）。
pub fn select_best_available_qn(preferred_qn: u32, accept_qn: &[u32]) -> Option<u32> {
    if accept_qn.is_empty() {
        return None;
    }
    if accept_qn.contains(&preferred_qn) {
        return Some(preferred_qn);
    }
    accept_qn
        .iter()
        .copied()
        .filter(|&q| q <= preferred_qn)
        .max()
        .or_else(|| accept_qn.iter().copied().max())
}

fn attach_bili_api_headers(req: reqwest::RequestBuilder, cookie: &str) -> reqwest::RequestBuilder {
    req.header("User-Agent", BILI_BROWSER_UA)
        .header("Accept", "application/json, text/javascript, */*; q=0.01")
        .header("Accept-Language", "zh-CN")
        .header("Origin", "https://live.bilibili.com")
        .header("Referer", "https://live.bilibili.com/")
        .header("Cookie", cookie)
}

/// 将主播名称或标题清洗为 Windows/macOS/Linux 均合法的安全文件/目录名片段。
pub fn sanitize_filename_segment(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(60).collect()
    }
}

/// 按统一公共录播目录规范构造房间子目录：`{base_root}/{主播名称}-{room_id}`。
pub fn build_room_recording_dir(base_root: &Path, anchor_name: &str, room_id: u64) -> PathBuf {
    let anchor_slug = sanitize_filename_segment(anchor_name, &format!("room_{room_id}"));
    base_root.join(format!("{anchor_slug}-{room_id}"))
}

/// 按统一命名规范构造录播文件前缀：`{直播标题}_{时间}`（标题为空时回退主播名）。
pub fn build_recording_file_prefix(
    title: &str,
    anchor_name: &str,
    room_id: u64,
    stamp: &str,
) -> String {
    let fallback = sanitize_filename_segment(anchor_name, &format!("room_{room_id}"));
    let title_slug = sanitize_filename_segment(title, &fallback);
    format!("{title_slug}_{stamp}")
}

/// 按分段序号生成录播 FLV 文件名：首段为 `{prefix}.flv`，断流重连/切参后续分段为 `{prefix}_partNNN.flv`。
pub fn build_recording_segment_filename(file_prefix: &str, segment_index: u32) -> String {
    if segment_index <= 1 {
        format!("{file_prefix}.flv")
    } else {
        format!("{file_prefix}_part{segment_index:03}.flv")
    }
}

/// 轮询 B 站开放直播接口获取房间开播状态、主播昵称与真实 H.264 FLV 流地址（不携带登录态，默认原画）。
pub async fn fetch_bilibili_room_info(client: &Client, room_id: u64) -> Result<ResolvedBiliRoom> {
    fetch_bilibili_room_info_with_cookie(client, room_id, None, None).await
}

/// 轮询 B 站直播接口，支持携带已登录 Cookie 与指定目标画质 `qn`（10000=原画/20000=4K/400=蓝光1080P/250=超清/150=高清/80=流畅）。
pub async fn fetch_bilibili_room_info_with_cookie(
    client: &Client,
    room_id: u64,
    cookie: Option<&str>,
    preferred_qn: Option<u32>,
) -> Result<ResolvedBiliRoom> {
    fetch_bilibili_room_info_with_host(client, room_id, cookie, preferred_qn, 0).await
}

/// 轮询 B 站直播接口，支持按 `host_index` 轮换 B 站非 `.mcdn.` 官方 CDN 节点与两步画质协商（对标 BililiveRecorder）。
pub async fn fetch_bilibili_room_info_with_host(
    client: &Client,
    room_id: u64,
    cookie: Option<&str>,
    preferred_qn: Option<u32>,
    host_index: usize,
) -> Result<ResolvedBiliRoom> {
    let eff_cookie = effective_bili_cookie(cookie);
    let info_url = format!("https://api.live.bilibili.com/room/v1/Room/get_info?room_id={room_id}");
    let info_http = attach_bili_api_headers(client.get(&info_url), &eff_cookie)
        .send()
        .await?;
    if info_http.status() == reqwest::StatusCode::PRECONDITION_FAILED {
        anyhow::bail!("ROOM_RATE_LIMITED: B 站房间接口触发 412 风控限流");
    }
    let resp = info_http.json::<RoomInfoResp>().await?;
    if resp.code == 19002005 {
        anyhow::bail!("ROOM_ENCRYPTED: 直播间 #{room_id} 已加密，无法获取直播流");
    }
    if resp.code != 0 && resp.data.is_none() {
        anyhow::bail!(
            "查询直播间 #{room_id} 失败 (code={}): {}",
            resp.code,
            resp.message
        );
    }

    let data = resp
        .data
        .ok_or_else(|| anyhow!("未能查询到直播间 #{room_id} 的房间信息"))?;
    let is_live = data.live_status == 1;

    let mut anchor_name = format!("UID_{}", data.uid);
    let master_url = format!(
        "https://api.live.bilibili.com/live_user/v1/Master/info?uid={}",
        data.uid
    );
    if let Ok(m_resp) = attach_bili_api_headers(client.get(&master_url), &eff_cookie)
        .send()
        .await
    {
        if let Ok(parsed) = m_resp.json::<MasterInfoResp>().await {
            if let Some(uname) = parsed.data.and_then(|d| d.info).map(|i| i.uname) {
                if !uname.trim().is_empty() {
                    anchor_name = uname;
                }
            }
        }
    }

    let target_qn = preferred_qn.unwrap_or(10000);
    let mut flv_url = None;
    if is_live {
        let fetch_play_info = |qn: u32| {
            let play_url = format!(
                "https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id={}&no_playurl=0&mask=1&qn={qn}&platform=web&protocol=0,1&format=0,1,2&codec=0,1,2&dolby=5&panorama=1&hdr_type=0,1",
                data.room_id
            );
            attach_bili_api_headers(client.get(&play_url), &eff_cookie).send()
        };

        let first_resp = fetch_play_info(target_qn).await?;
        if first_resp.status() == reqwest::StatusCode::PRECONDITION_FAILED {
            anyhow::bail!("ROOM_RATE_LIMITED: B 站拉流接口触发 412 风控限流");
        }
        let parsed = first_resp.json::<PlayInfoResp>().await?;
        if parsed.code == 19002005 {
            anyhow::bail!(
                "ROOM_ENCRYPTED: 直播间 #{} 已加密，无法获取直播流 ({})",
                data.room_id,
                parsed.message
            );
        }
        let negotiate_qn = collect_best_negotiated_qn(&parsed, target_qn);
        if let Some((best_qn, current_qn)) = negotiate_qn {
            if best_qn != current_qn {
                if let Ok(second_http) = fetch_play_info(best_qn).await {
                    if let Ok(second_parsed) = second_http.json::<PlayInfoResp>().await {
                        flv_url = extract_preferred_flv_url(second_parsed, host_index);
                    }
                }
            }
        }
        if flv_url.is_none() {
            flv_url = extract_preferred_flv_url(parsed, host_index);
        }
    }

    Ok(ResolvedBiliRoom {
        room_id,
        real_room_id: data.room_id,
        anchor_name,
        title: data.title,
        is_live,
        flv_url,
    })
}

fn collect_best_negotiated_qn(parsed: &PlayInfoResp, preferred_qn: u32) -> Option<(u32, u32)> {
    let streams = &parsed.data.as_ref()?.playurl_info.as_ref()?.playurl.as_ref()?.stream;
    let mut accept_all: Vec<u32> = Vec::new();
    let mut current_qn: u32 = 0;
    for s in streams {
        for fmt in &s.format {
            for codec in &fmt.codec {
                if current_qn == 0 && codec.current_qn > 0 {
                    current_qn = codec.current_qn;
                }
                for &q in &codec.accept_qn {
                    if !accept_all.contains(&q) {
                        accept_all.push(q);
                    }
                }
            }
        }
    }
    let best = select_best_available_qn(preferred_qn, &accept_all)?;
    Some((best, current_qn))
}

/// 优先选择 `flv + avc` (H.264) 直播流；若房间仅提供 `http_hls`（如 `fmp4`/`ts`，典型房间 #22637261），
/// 自动无缝回退至 `fmp4/ts + avc` (H.264) 或其他可用清晰度流，避免已开播房间误报无流。
pub fn extract_preferred_stream_url_from_json(raw_json: &str) -> Option<String> {
    extract_preferred_stream_url_with_host_index(raw_json, 0)
}

/// 从 `getRoomPlayInfo` JSON 中按优先级和 `host_index` 轮换提取 CDN 直播流地址（断线重连时自动切换备用节点）。
pub fn extract_preferred_stream_url_with_host_index(
    raw_json: &str,
    host_index: usize,
) -> Option<String> {
    let parsed = serde_json::from_str::<PlayInfoResp>(raw_json).ok()?;
    extract_preferred_flv_url(parsed, host_index)
}

fn is_mcdn_host(host: &str) -> bool {
    host.to_ascii_lowercase().contains(".mcdn.")
}

fn pick_preferring_non_mcdn(
    official: Vec<String>,
    mcdn: Vec<String>,
    host_index: usize,
) -> Option<String> {
    // 严格对标 BililiveRecorder RecordTaskBase.cs：优先在官方 CDN 节点轮换，彻底避开易限流断流的 .mcdn. PCDN 节点
    if !official.is_empty() {
        Some(official[host_index % official.len()].clone())
    } else if !mcdn.is_empty() {
        Some(mcdn[host_index % mcdn.len()].clone())
    } else {
        None
    }
}

fn extract_preferred_flv_url(parsed: PlayInfoResp, host_index: usize) -> Option<String> {
    let streams = parsed.data?.playurl_info?.playurl?.stream;
    let mut flv_avc_official: Vec<String> = Vec::new();
    let mut flv_avc_mcdn: Vec<String> = Vec::new();
    let mut hls_avc_official: Vec<String> = Vec::new();
    let mut hls_avc_mcdn: Vec<String> = Vec::new();
    let mut flv_any_official: Vec<String> = Vec::new();
    let mut flv_any_mcdn: Vec<String> = Vec::new();
    let mut hls_any_official: Vec<String> = Vec::new();
    let mut hls_any_mcdn: Vec<String> = Vec::new();

    for s in streams {
        for fmt in s.format {
            let is_flv = fmt.format_name.eq_ignore_ascii_case("flv");
            let is_hls = fmt.format_name.eq_ignore_ascii_case("fmp4")
                || fmt.format_name.eq_ignore_ascii_case("ts");
            if !is_flv && !is_hls {
                continue;
            }
            for codec in fmt.codec {
                let is_avc = codec.codec_name.eq_ignore_ascii_case("avc");
                for host_info in codec.url_info {
                    let mcdn = is_mcdn_host(&host_info.host);
                    let url = format!("{}{}{}", host_info.host, codec.base_url, host_info.extra);
                    if is_flv {
                        if is_avc {
                            if mcdn {
                                flv_avc_mcdn.push(url.clone());
                            } else {
                                flv_avc_official.push(url.clone());
                            }
                        }
                        if mcdn {
                            flv_any_mcdn.push(url);
                        } else {
                            flv_any_official.push(url);
                        }
                    } else {
                        if is_avc {
                            if mcdn {
                                hls_avc_mcdn.push(url.clone());
                            } else {
                                hls_avc_official.push(url.clone());
                            }
                        }
                        if mcdn {
                            hls_any_mcdn.push(url);
                        } else {
                            hls_any_official.push(url);
                        }
                    }
                }
            }
        }
    }

    pick_preferring_non_mcdn(flv_avc_official, flv_avc_mcdn, host_index)
        .or_else(|| pick_preferring_non_mcdn(hls_avc_official, hls_avc_mcdn, host_index))
        .or_else(|| pick_preferring_non_mcdn(flv_any_official, flv_any_mcdn, host_index))
        .or_else(|| pick_preferring_non_mcdn(hls_any_official, hls_any_mcdn, host_index))
}

fn is_hls_stream_url(url: &str) -> bool {
    url.to_ascii_lowercase().contains(".m3u8")
}

fn is_local_test_stream_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1") || lower.starts_with("http://localhost")
}

/// 当 B 站房间仅提供 `http_hls` (`fmp4`/`ts` `.m3u8`) 时，使用隐藏窗口的 FFmpeg 无损拉取并转封装为标准 FLV 管道流，
/// 复用统一的时间戳单调修复、分段落盘与本地 2s HLS 时移缓冲管线。
fn spawn_hls_to_flv_puller(
    m3u8_url: &str,
    cookie: Option<&str>,
) -> Result<(tokio::process::Child, tokio::process::ChildStdout)> {
    let ffmpeg = resolve_ffmpeg_binary();
    let mut cmd = Command::new(ffmpeg);
    configure_no_window(&mut cmd);
    cmd.kill_on_drop(true);
    let mut headers = String::from("Referer: https://live.bilibili.com/\r\nOrigin: https://live.bilibili.com\r\n");
    if let Some(ck) = cookie.filter(|c| !c.trim().is_empty()) {
        headers.push_str(&format!("Cookie: {ck}\r\n"));
    }
    let mut child = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-user_agent",
            BILI_BROWSER_UA,
            "-headers",
            &headers,
            "-reconnect",
            "1",
            "-reconnect_streamed",
            "1",
            "-reconnect_delay_max",
            "5",
            "-rw_timeout",
            "15000000",
            "-i",
            m3u8_url,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c",
            "copy",
            "-f",
            "flv",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("无法获取 HLS 拉流子进程标准输出管道"))?;
    Ok((child, stdout))
}

/// 写入 2 秒 GOP 对齐的本地 HLS 时移播放列表（供前端 `hls.js` 随时回拖预览）。
pub fn write_timeshift_m3u8(
    hls_room_dir: &Path,
    segment_files: &[String],
    target_sec: u32,
) -> Result<()> {
    std::fs::create_dir_all(hls_room_dir)?;
    let mut playlist = String::new();
    playlist.push_str("#EXTM3U\n");
    playlist.push_str("#EXT-X-VERSION:6\n");
    playlist.push_str(&format!("#EXT-X-TARGETDURATION:{target_sec}\n"));
    playlist.push_str("#EXT-X-MEDIA-SEQUENCE:0\n");
    playlist.push_str("#EXT-X-PLAYLIST-TYPE:EVENT\n");
    for seg in segment_files {
        playlist.push_str(&format!("#EXTINF:{target_sec}.000,\n"));
        playlist.push_str(seg);
        playlist.push('\n');
    }
    std::fs::write(hls_room_dir.join("index.m3u8"), playlist)?;
    Ok(())
}

/// 为每次录制分配全局唯一的 HLS 会话目录 `hls/<room_id>/<session_id>`，并尽力清理该房间历史遗留分片，
/// 彻底杜绝重启软件或停录重开后播放器误读旧会话 `index.m3u8` 导致时间轴错位卡死。
pub fn prepare_fresh_hls_session(hls_root: &Path, room_id: u64) -> (String, PathBuf) {
    let room_root = hls_root.join(room_id.to_string());
    if let Ok(entries) = std::fs::read_dir(&room_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    let session_id = format!("s-{}", uuid::Uuid::new_v4().simple());
    let session_dir = room_root.join(&session_id);
    let _ = std::fs::create_dir_all(&session_dir);
    (session_id, session_dir)
}

/// 启动 FFmpeg 无损实时 HLS 时移分片子进程（接收修复后的 FLV 管道流，每 2 秒切分一个 MPEG-TS 分片并保留全量回拖）。
fn spawn_hls_timeshift_muxer(
    hls_room_dir: &Path,
) -> Option<(tokio::process::Child, tokio::process::ChildStdin)> {
    if std::fs::create_dir_all(hls_room_dir).is_err() {
        return None;
    }

    let ffmpeg = resolve_ffmpeg_binary();
    let seg_pattern = hls_room_dir.join("seg_%05d.ts");
    let playlist_path = hls_room_dir.join("index.m3u8");

    let mut cmd = Command::new(ffmpeg);
    configure_no_window(&mut cmd);
    cmd.kill_on_drop(true);
    let mut child = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-fflags",
            "+genpts",
            "-f",
            "flv",
            "-i",
            "pipe:0",
            "-c",
            "copy",
            "-f",
            "hls",
            "-hls_time",
            "2",
            "-hls_list_size",
            "0",
            "-start_number",
            "0",
            "-hls_playlist_type",
            "event",
            "-hls_flags",
            "temp_file+independent_segments",
            "-hls_segment_filename",
            &seg_pattern.to_string_lossy(),
            &playlist_path.to_string_lossy(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let stdin = child.stdin.take()?;
    Some((child, stdin))
}

/// 启动单个直播间的 FLV 字节流拉取、时间戳单调修复、2 秒 HLS 实时时移分片与分段落盘协程（无 `AppHandle` 依赖）。
pub async fn record_flv_stream_to_disk(
    client: Client,
    stream_url: String,
    room_id: u64,
    output_dir: PathBuf,
    hls_room_dir: Option<PathBuf>,
    room_state: Arc<Mutex<LiveRoomCard>>,
    cancel: CancellationToken,
) -> Result<()> {
    let auto_reconnect = !is_local_test_stream_url(&stream_url);
    record_flv_stream_to_disk_with_options(
        client,
        stream_url,
        room_id,
        output_dir,
        hls_room_dir,
        room_state,
        cancel,
        LiveRecordOptions {
            auto_reconnect,
            ..Default::default()
        },
    )
    .await
}

/// 启动单个直播间录制，并在接收到首批 FLV 字节时触发 `on_ready` 回调以清除“连接中”状态栏。
#[allow(clippy::too_many_arguments)]
pub async fn record_flv_stream_to_disk_with_ready(
    client: Client,
    stream_url: String,
    room_id: u64,
    output_dir: PathBuf,
    hls_room_dir: Option<PathBuf>,
    room_state: Arc<Mutex<LiveRoomCard>>,
    cancel: CancellationToken,
    on_ready: Option<tokio::sync::oneshot::Sender<()>>,
) -> Result<()> {
    let auto_reconnect = !is_local_test_stream_url(&stream_url);
    record_flv_stream_to_disk_with_options(
        client,
        stream_url,
        room_id,
        output_dir,
        hls_room_dir,
        room_state,
        cancel,
        LiveRecordOptions {
            on_ready,
            auto_reconnect,
            ..Default::default()
        },
    )
    .await
}

/// 构造专用于长连接流媒体下载的 HTTP 客户端（仅设连接超时与 TCP Keep-Alive，不设全局请求超时以免 ~300MB 强制中断）。
fn build_streaming_http_client() -> Client {
    Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| Client::new())
}

/// 构造专用于 B 站 JSON 接口与弹幕令牌查询的短超时 HTTP 客户端（杜绝重连查询永久挂死）。
fn build_api_http_client() -> Client {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| Client::new())
}

/// 完全无锁地刷写弹幕 XML 与 SC JSON，并单独更新房间弹幕密度曲线（杜绝 AB-BA 互斥锁死锁）。
fn flush_danmaku_lock_free(
    danmaku: &Arc<Mutex<DanmakuRecorder>>,
    room_state: &Arc<Mutex<LiveRoomCard>>,
    xml_path: &Path,
    json_path: &Path,
) {
    let bundle = {
        let Ok(dm) = danmaku.lock() else {
            return;
        };
        dm.prepare_flush_bundle().ok()
    };
    let Some((xml_str, json_str, curve)) = bundle else {
        return;
    };
    let _ = DanmakuRecorder::write_serialized_to_disk(xml_path, json_path, &xml_str, &json_str);
    if let Ok(mut card) = room_state.lock() {
        card.danmaku_density = curve;
    }
}

/// 参考 BililiveRecorder 架构的高可用直播录制管线：
/// - 独立流式客户端 + 15 秒单包卡死看门狗，杜绝 B 站 CDN 限流/约 300MB 断开后录制永久停止；
/// - 严格无嵌套锁 + 无锁磁盘刷盘，杜绝长时录播与多房间高并发弹幕场景下的任何死锁；
/// - 断流/令牌过期时安全关闭当前 `partNNN.flv`、自动轮换 CDN Host 重新获取流地址并无缝开启下一分段；
/// - 对本地 2s HLS 时移转封装管道自动平移时间戳续写并设 5s 写入超时保护，保证前端回拖不断流；
/// - 同步运行带 WBI 鉴权的弹幕/SC/礼物/大航海 WebSocket，每 10 秒无锁原子刷盘 `_danmaku.xml` + `_events.json`。
#[allow(clippy::too_many_arguments)]
pub async fn record_flv_stream_to_disk_with_options(
    _api_client: Client,
    initial_stream_url: String,
    room_id: u64,
    output_dir: PathBuf,
    hls_room_dir: Option<PathBuf>,
    room_state: Arc<Mutex<LiveRoomCard>>,
    cancel: CancellationToken,
    mut options: LiveRecordOptions,
) -> Result<()> {
    std::fs::create_dir_all(&output_dir)?;
    let api_client = build_api_http_client();
    let stream_client = build_streaming_http_client();
    let allow_reconnect = options.auto_reconnect && !is_local_test_stream_url(&initial_stream_url);

    let (anchor_name, room_title) = room_state
        .lock()
        .ok()
        .map(|c| (c.anchor_name.clone(), c.title.clone()))
        .unwrap_or_else(|| (format!("room_{room_id}"), String::new()));
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let file_prefix = build_recording_file_prefix(&room_title, &anchor_name, room_id, &stamp);

    let first_seg_path = output_dir.join(build_recording_segment_filename(&file_prefix, 1));
    let xml_path = output_dir.join(format!("{file_prefix}_danmaku.xml"));
    let events_json_path = output_dir.join(format!("{file_prefix}_events.json"));
    if let Ok(mut card) = room_state.lock() {
        card.save_dir = Some(output_dir.to_string_lossy().to_string());
        card.flv_path = Some(first_seg_path.to_string_lossy().to_string());
    }

    let danmaku = options
        .danmaku_recorder
        .take()
        .unwrap_or_else(|| Arc::new(Mutex::new(DanmakuRecorder::new(room_id))));
    if let Ok(mut dm) = danmaku.lock() {
        dm.set_output_paths(
            xml_path.to_string_lossy().to_string(),
            events_json_path.to_string_lossy().to_string(),
        );
    }
    flush_danmaku_lock_free(&danmaku, &room_state, &xml_path, &events_json_path);

    let ws_cancel = cancel.child_token();
    if !is_local_test_stream_url(&initial_stream_url) {
        let danmaku_ws = danmaku.clone();
        let ws_client = api_client.clone();
        let ws_cookie = options.cookie.clone();
        let ws_tok = ws_cancel.clone();
        tokio::spawn(async move {
            let _ = stream_bilibili_danmaku_ws_with_cookie(
                ws_client,
                room_id,
                ws_cookie,
                danmaku_ws,
                ws_tok,
            )
            .await;
        });
    }

    // 每 10 秒在独立阻塞线程池中无锁刷盘弹幕 XML 与 SC/礼物/上舰 JSON，并刷新弹幕密度热力图
    let flush_danmaku = danmaku.clone();
    let flush_room_state = room_state.clone();
    let flush_xml_path = xml_path.clone();
    let flush_json_path = events_json_path.clone();
    let flush_tok = ws_cancel.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(DANMAKU_FLUSH_INTERVAL);
        ticker.tick().await;
        loop {
            tokio::select! {
                _ = flush_tok.cancelled() => break,
                _ = ticker.tick() => {
                    let dm_clone = flush_danmaku.clone();
                    let rs_clone = flush_room_state.clone();
                    let xp = flush_xml_path.clone();
                    let jp = flush_json_path.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        flush_danmaku_lock_free(&dm_clone, &rs_clone, &xp, &jp);
                    })
                    .await;
                }
            }
        }
    });

    let mut hls_muxer = hls_room_dir
        .as_deref()
        .and_then(spawn_hls_timeshift_muxer);
    let mut repairer = FlvTimestampRepairer::default();
    let started = Instant::now();
    let mut window_started = Instant::now();
    let mut window_bytes: u64 = 0;
    let mut current_bitrate_kbps: u32 = 0;
    let mut last_file_flush = Instant::now();
    let mut last_card_update = Instant::now() - Duration::from_secs(1);
    let mut pipe_buf = vec![0u8; 64 * 1024];

    let mut current_url = initial_stream_url;
    let mut reconnect_attempt: usize = 0;
    let mut consecutive_offline: u8 = 0;
    let mut hls_ts_offset_ms: u32 = 0;
    let mut hls_last_written_ts_ms: u32 = 0;
    let mut hls_header_sent = false;

    while !cancel.is_cancelled() {
        let use_hls_puller = is_hls_stream_url(&current_url);
        let mut http_byte_stream = None;
        let mut hls_puller = None;
        let mut open_error: Option<String> = None;

        if use_hls_puller {
            match spawn_hls_to_flv_puller(&current_url, options.cookie.as_deref()) {
                Ok(puller) => hls_puller = Some(puller),
                Err(err) => open_error = Some(err.to_string()),
            }
        } else {
            let mut req = stream_client
                .get(&current_url)
                .header("User-Agent", BILI_BROWSER_UA)
                .header("Referer", "https://live.bilibili.com/")
                .header("Origin", "https://live.bilibili.com");
            if let Some(ck) = options.cookie.as_deref().filter(|c| !c.trim().is_empty()) {
                req = req.header("Cookie", ck);
            }
            match tokio::time::timeout(CHUNK_READ_TIMEOUT, req.send()).await {
                Ok(Ok(resp)) if resp.status().is_success() => {
                    http_byte_stream = Some(resp.bytes_stream());
                }
                Ok(Ok(resp)) => {
                    open_error = Some(format!("上游 CDN 返回状态码 {}", resp.status()));
                }
                Ok(Err(err)) => {
                    open_error = Some(err.to_string());
                }
                Err(_) => {
                    open_error = Some("连接上游直播流超时".to_string());
                }
            }
        }

        let mut current_file: Option<BufWriter<File>> = None;
        let mut session_bytes: u64 = 0;

        if open_error.is_none() {
            loop {
                let next_chunk: Option<Vec<u8>> = if let Some(ref mut stream) = http_byte_stream {
                    tokio::select! {
                        _ = cancel.cancelled() => None,
                        timed = tokio::time::timeout(CHUNK_READ_TIMEOUT, stream.next()) => match timed {
                            Ok(Some(Ok(bytes))) if !bytes.is_empty() => Some(bytes.to_vec()),
                            Ok(Some(Ok(_))) => continue,
                            Ok(Some(Err(_))) | Ok(None) | Err(_) => None,
                        }
                    }
                } else if let Some((_, ref mut stdout)) = hls_puller {
                    tokio::select! {
                        _ = cancel.cancelled() => None,
                        timed = tokio::time::timeout(CHUNK_READ_TIMEOUT, stdout.read(&mut pipe_buf)) => match timed {
                            Ok(Ok(0)) | Ok(Err(_)) | Err(_) => None,
                            Ok(Ok(n)) => Some(pipe_buf[..n].to_vec()),
                        }
                    }
                } else {
                    None
                };

                let Some(chunk) = next_chunk else {
                    break;
                };

                if let Some(tx) = options.on_ready.take() {
                    let _ = tx.send(());
                }
                session_bytes += chunk.len() as u64;
                window_bytes += chunk.len() as u64;

                let events = match repairer.push_bytes(&chunk) {
                    Ok(evts) => evts,
                    Err(_) => break,
                };

                for evt in events {
                    match evt {
                        FlvRepairOutput::SegmentBytes {
                            segment_index,
                            bytes,
                        } => {
                            if current_file.is_none() {
                                let preferred_seg_path = output_dir.join(
                                    build_recording_segment_filename(&file_prefix, segment_index),
                                );
                                let (actual_seg_path, f) =
                                    open_unique_recording_file(&preferred_seg_path).map_err(|e| {
                                        if is_disk_full_error(&e) {
                                            anyhow!("DISK_FULL: 磁盘空间已满，已停止录制以保护已有文件 ({e})")
                                        } else {
                                            anyhow::Error::from(e)
                                        }
                                    })?;
                                if let Ok(mut card) = room_state.lock() {
                                    card.flv_path =
                                        Some(actual_seg_path.to_string_lossy().to_string());
                                }
                                current_file = Some(BufWriter::with_capacity(256 * 1024, f));
                            }
                            if let Some(file) = current_file.as_mut() {
                                file.write_all(&bytes).map_err(|e| {
                                    if is_disk_full_error(&e) {
                                        anyhow!("DISK_FULL: 磁盘空间已满，已停止录制 ({e})")
                                    } else {
                                        anyhow::Error::from(e)
                                    }
                                })?;
                            }
                            if let Some((_, stdin)) = hls_muxer.as_mut() {
                                if let Some(rebased) = rebase_flv_chunk_for_continuous_pipe(
                                    &bytes,
                                    hls_ts_offset_ms,
                                    hls_header_sent,
                                ) {
                                    if let Some(ts) = extract_flv_tag_timestamp_ms(&rebased) {
                                        hls_last_written_ts_ms = hls_last_written_ts_ms.max(ts);
                                    }
                                    match tokio::time::timeout(
                                        HLS_PIPE_WRITE_TIMEOUT,
                                        stdin.write_all(&rebased),
                                    )
                                    .await
                                    {
                                        Ok(Ok(())) => {}
                                        _ => {
                                            if let Some((mut stuck_child, _)) = hls_muxer.take() {
                                                let _ = stuck_child.kill().await;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        FlvRepairOutput::NewSegmentStarted {
                            segment_index,
                            header_bytes,
                        } => {
                            if let Some(mut old) = current_file.take() {
                                let _ = old.flush();
                            }
                            hls_ts_offset_ms = hls_last_written_ts_ms.saturating_add(33);
                            hls_header_sent = true;
                            let preferred_seg_path = output_dir.join(
                                build_recording_segment_filename(&file_prefix, segment_index),
                            );
                            let (actual_seg_path, f) =
                                open_unique_recording_file(&preferred_seg_path).map_err(|e| {
                                    if is_disk_full_error(&e) {
                                        anyhow!("DISK_FULL: 磁盘空间已满，无法新建录制分段 ({e})")
                                    } else {
                                        anyhow::Error::from(e)
                                    }
                                })?;
                            if let Ok(mut card) = room_state.lock() {
                                card.flv_path = Some(actual_seg_path.to_string_lossy().to_string());
                            }
                            let mut next = BufWriter::with_capacity(256 * 1024, f);
                            next.write_all(&header_bytes).map_err(|e| {
                                if is_disk_full_error(&e) {
                                    anyhow!("DISK_FULL: 磁盘空间已满，写入新分段头失败 ({e})")
                                } else {
                                    anyhow::Error::from(e)
                                }
                            })?;
                            current_file = Some(next);
                        }
                    }
                }

                // 每 2 秒刷一次 FLV 磁盘缓冲，使资源管理器与实时无损切片立即可见最新录制内容
                if last_file_flush.elapsed() >= FLV_FILE_FLUSH_INTERVAL {
                    if let Some(file) = current_file.as_mut() {
                        let _ = file.flush();
                    }
                    last_file_flush = Instant::now();
                }

                // 滑动窗口计算实时码率，并每 500ms 单独更新一次房间状态（严禁嵌套锁定 danmaku）
                let win_ms = window_started.elapsed().as_millis() as u64;
                if win_ms >= 2000 {
                    current_bitrate_kbps = ((window_bytes * 8) / win_ms.max(1)) as u32;
                    window_bytes = 0;
                    window_started = Instant::now();
                }

                if last_card_update.elapsed() >= Duration::from_millis(500) {
                    let elapsed = started.elapsed().as_secs().max(1);
                    if current_bitrate_kbps == 0 && window_bytes > 0 {
                        current_bitrate_kbps = ((window_bytes * 8)
                            / window_started.elapsed().as_millis().max(1) as u64)
                            as u32;
                    }
                    if let Ok(mut card) = room_state.lock() {
                        card.status = LiveRoomStatus::Recording;
                        card.duration_sec = elapsed;
                        card.bitrate_kbps = current_bitrate_kbps;
                        card.repaired_timestamp_count = repairer.repaired_timestamp_count();
                        card.segment_count = repairer.segment_count();
                    }
                    last_card_update = Instant::now();
                }
            }
        }

        if let Some((mut pull_child, _)) = hls_puller.take() {
            let _ = pull_child.kill().await;
        }
        if let Some(mut file) = current_file.take() {
            let _ = file.flush();
        }
        flush_danmaku_lock_free(&danmaku, &room_state, &xml_path, &events_json_path);

        if cancel.is_cancelled() || !allow_reconnect {
            break;
        }

        // 若本连接已有有效音视频落盘，安全切至下一分段并记录累计时间偏移供 HLS 连续播放；
        // 若尚未落盘（如坏节点/首包截断），同样重置修复器缓冲防止脏字节污染下一次重连。
        if session_bytes > 0 {
            hls_ts_offset_ms = hls_last_written_ts_ms
                .max(hls_ts_offset_ms.saturating_add(repairer.last_output_ts_ms()))
                .saturating_add(33);
            hls_header_sent = true;
            let next_seg = repairer.segment_count().saturating_add(1);
            repairer.reset_for_reconnect(next_seg);
            reconnect_attempt = reconnect_attempt.wrapping_add(1);
            consecutive_offline = 0;
        } else {
            repairer.reset_for_reconnect(repairer.segment_count());
            reconnect_attempt = reconnect_attempt.wrapping_add(1);
        }

        if let Ok(mut card) = room_state.lock() {
            card.status = LiveRoomStatus::Reconnecting;
            card.bitrate_kbps = 0;
        }

        let backoff_secs = (2 + (reconnect_attempt as u64).min(6)).min(8);
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
        }

        // 重新拉取最新流地址与备用官方 CDN 节点，对标 BililiveRecorder 区分加密房间/412限流/下播宽限期
        match fetch_bilibili_room_info_with_host(
            &api_client,
            room_id,
            options.cookie.as_deref(),
            options.preferred_qn,
            reconnect_attempt,
        )
        .await
        {
            Ok(info) if info.is_live => {
                consecutive_offline = 0;
                if let Ok(mut card) = room_state.lock() {
                    card.title = info.title;
                    card.anchor_name = info.anchor_name;
                    card.status = LiveRoomStatus::Recording;
                }
                if let Some(next_url) = info.flv_url {
                    current_url = next_url;
                }
            }
            Ok(_) => {
                // 兼容主播短暂重启 OBS / 换班切流（约 30 秒宽限期），连续 5 次确认未开播再真正结束录制
                consecutive_offline = consecutive_offline.saturating_add(1);
                if consecutive_offline >= 5 {
                    break;
                }
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_secs(6)) => {}
                }
            }
            Err(err) => {
                let err_msg = err.to_string();
                if err_msg.contains("ROOM_ENCRYPTED") {
                    ws_cancel.cancel();
                    if let Some((mut child, mut stdin)) = hls_muxer.take() {
                        let _ = stdin.shutdown().await;
                        drop(stdin);
                        let _ = child.kill().await;
                    }
                    flush_danmaku_lock_free(&danmaku, &room_state, &xml_path, &events_json_path);
                    return Err(err);
                }
                if err_msg.contains("ROOM_RATE_LIMITED") {
                    // 触发 412 风控时延长退避，避免持续请求加剧限流
                    tokio::select! {
                        _ = cancel.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_secs(15)) => {}
                    }
                }
            }
        }
    }

    ws_cancel.cancel();

    if let Some((mut child, mut stdin)) = hls_muxer.take() {
        let _ = stdin.shutdown().await;
        drop(stdin);
        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        let _ = child.kill().await;
    }

    flush_danmaku_lock_free(&danmaku, &room_state, &xml_path, &events_json_path);
    Ok(())
}

/// 批量轮询并刷新已订阅非录制直播间的开播状态（短超时、无嵌套锁、防 B 站接口限流，供自动开播检测使用）。
pub async fn refresh_subscribed_rooms_status(
    rooms: &Mutex<std::collections::HashMap<u64, Arc<Mutex<LiveRoomCard>>>>,
    cookie: Option<&str>,
) -> (Vec<LiveRoomCard>, bool) {
    let targets: Vec<(u64, Arc<Mutex<LiveRoomCard>>)> = {
        let Ok(guard) = rooms.lock() else {
            return (Vec::new(), false);
        };
        guard
            .iter()
            .map(|(rid, arc)| (*rid, arc.clone()))
            .collect()
    };

    let api_client = build_api_http_client();
    let mut changed = false;
    let mut migrations: Vec<(u64, u64, Arc<Mutex<LiveRoomCard>>)> = Vec::new();

    for (idx, (room_id, room_arc)) in targets.iter().enumerate() {
        let should_poll = room_arc
            .lock()
            .map(|c| {
                !matches!(
                    c.status,
                    LiveRoomStatus::Recording | LiveRoomStatus::Reconnecting
                ) && c.recording_task_id.is_none()
            })
            .unwrap_or(false);
        if !should_poll {
            continue;
        }
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        match fetch_bilibili_room_info_with_cookie(&api_client, *room_id, cookie, None).await {
            Ok(info) => {
                if let Ok(mut card) = room_arc.lock() {
                    if !matches!(
                        card.status,
                        LiveRoomStatus::Recording | LiveRoomStatus::Reconnecting
                    ) && card.recording_task_id.is_none()
                    {
                        let next_status = if info.is_live {
                            LiveRoomStatus::Live
                        } else {
                            LiveRoomStatus::Offline
                        };
                        if card.room_id != info.real_room_id {
                            card.room_id = info.real_room_id;
                            migrations.push((*room_id, info.real_room_id, room_arc.clone()));
                            changed = true;
                        }
                        if card.status != next_status
                            || card.title != info.title
                            || card.anchor_name != info.anchor_name
                        {
                            card.status = next_status;
                            card.title = info.title;
                            card.anchor_name = info.anchor_name;
                            changed = true;
                        }
                    }
                }
            }
            Err(err) => {
                // 412 风控限流时立即提前结束本轮批量轮询，保护其他房间不继续触发限流
                if err.to_string().contains("ROOM_RATE_LIMITED") {
                    break;
                }
            }
        }
    }

    if !migrations.is_empty() {
        if let Ok(mut guard) = rooms.lock() {
            for (old_id, real_id, arc) in migrations {
                guard.remove(&old_id);
                guard.entry(real_id).or_insert(arc);
            }
        }
    }

    let latest_arcs: Vec<Arc<Mutex<LiveRoomCard>>> = rooms
        .lock()
        .map(|g| g.values().cloned().collect())
        .unwrap_or_default();
    let mut out = Vec::with_capacity(latest_arcs.len());
    for room_arc in latest_arcs {
        if let Ok(card) = room_arc.lock() {
            out.push(card.clone());
        }
    }
    out.sort_by_key(|c| c.room_id);
    (out, changed)
}
