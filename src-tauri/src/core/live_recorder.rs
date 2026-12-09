use crate::core::danmaku::{stream_bilibili_danmaku_ws, DanmakuRecorder};
use crate::core::ffmpeg::{configure_no_window, resolve_ffmpeg_binary};
use crate::core::flv_repair::{FlvRepairOutput, FlvTimestampRepairer};
use crate::models::schema::{LiveRoomCard, LiveRoomStatus};
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use reqwest::Client;
use serde::Deserialize;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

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
    base_url: String,
    url_info: Vec<UrlInfoEntry>,
}

#[derive(Deserialize)]
struct UrlInfoEntry {
    host: String,
    extra: String,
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
    let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    let info_url = format!("https://api.live.bilibili.com/room/v1/Room/get_info?room_id={room_id}");
    let mut info_req = client
        .get(&info_url)
        .header("User-Agent", ua)
        .header("Referer", "https://live.bilibili.com/");
    if let Some(ck) = cookie.filter(|c| !c.trim().is_empty()) {
        info_req = info_req.header("Cookie", ck);
    }
    let resp = info_req.send().await?.json::<RoomInfoResp>().await?;

    let data = resp
        .data
        .ok_or_else(|| anyhow!("未能查询到直播间 #{room_id} 的房间信息"))?;
    let is_live = data.live_status == 1;

    let mut anchor_name = format!("UID_{}", data.uid);
    let master_url = format!(
        "https://api.live.bilibili.com/live_user/v1/Master/info?uid={}",
        data.uid
    );
    let mut master_req = client
        .get(&master_url)
        .header("User-Agent", ua)
        .header("Referer", "https://live.bilibili.com/");
    if let Some(ck) = cookie.filter(|c| !c.trim().is_empty()) {
        master_req = master_req.header("Cookie", ck);
    }
    if let Ok(m_resp) = master_req.send().await {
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
        let play_url = format!(
            "https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id={}&protocol=0,1&format=0,1,2&codec=0,1&qn={target_qn}&platform=web",
            data.room_id
        );
        let mut play_req = client
            .get(&play_url)
            .header("User-Agent", ua)
            .header("Referer", "https://live.bilibili.com/");
        if let Some(ck) = cookie.filter(|c| !c.trim().is_empty()) {
            play_req = play_req.header("Cookie", ck);
        }
        if let Ok(play_resp) = play_req.send().await {
            if let Ok(parsed) = play_resp.json::<PlayInfoResp>().await {
                flv_url = extract_preferred_flv_url(parsed);
            }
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

/// 优先选择 `flv + avc` (H.264) 直播流；若房间仅提供 `http_hls`（如 `fmp4`/`ts`，典型房间 #22637261），
/// 自动无缝回退至 `fmp4/ts + avc` (H.264) 或其他可用清晰度流，避免已开播房间误报无流。
pub fn extract_preferred_stream_url_from_json(raw_json: &str) -> Option<String> {
    let parsed = serde_json::from_str::<PlayInfoResp>(raw_json).ok()?;
    extract_preferred_flv_url(parsed)
}

fn extract_preferred_flv_url(parsed: PlayInfoResp) -> Option<String> {
    let streams = parsed.data?.playurl_info?.playurl?.stream;
    let mut flv_avc: Option<String> = None;
    let mut hls_avc: Option<String> = None;
    let mut flv_any: Option<String> = None;
    let mut hls_any: Option<String> = None;

    for s in streams {
        for fmt in s.format {
            let is_flv = fmt.format_name.eq_ignore_ascii_case("flv");
            let is_hls = fmt.format_name.eq_ignore_ascii_case("fmp4")
                || fmt.format_name.eq_ignore_ascii_case("ts");
            if !is_flv && !is_hls {
                continue;
            }
            for codec in fmt.codec {
                let Some(host_info) = codec.url_info.first() else {
                    continue;
                };
                let url = format!("{}{}{}", host_info.host, codec.base_url, host_info.extra);
                let is_avc = codec.codec_name.eq_ignore_ascii_case("avc");
                if is_flv {
                    if is_avc && flv_avc.is_none() {
                        flv_avc = Some(url.clone());
                    }
                    if flv_any.is_none() {
                        flv_any = Some(url);
                    }
                } else {
                    if is_avc && hls_avc.is_none() {
                        hls_avc = Some(url.clone());
                    }
                    if hls_any.is_none() {
                        hls_any = Some(url);
                    }
                }
            }
        }
    }

    flv_avc.or(hls_avc).or(flv_any).or(hls_any)
}

fn is_hls_stream_url(url: &str) -> bool {
    url.to_ascii_lowercase().contains(".m3u8")
}

/// 当 B 站房间仅提供 `http_hls` (`fmp4`/`ts` `.m3u8`) 时，使用隐藏窗口的 FFmpeg 无损拉取并转封装为标准 FLV 管道流，
/// 复用统一的时间戳单调修复、分段落盘与本地 2s HLS 时移缓冲管线。
fn spawn_hls_to_flv_puller(
    m3u8_url: &str,
) -> Result<(tokio::process::Child, tokio::process::ChildStdout)> {
    let ffmpeg = resolve_ffmpeg_binary();
    let mut cmd = Command::new(ffmpeg);
    configure_no_window(&mut cmd);
    cmd.kill_on_drop(true);
    let mut child = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-user_agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "-headers",
            "Referer: https://live.bilibili.com/\r\n",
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
    record_flv_stream_to_disk_with_ready(
        client,
        stream_url,
        room_id,
        output_dir,
        hls_room_dir,
        room_state,
        cancel,
        None,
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
    mut on_ready: Option<tokio::sync::oneshot::Sender<()>>,
) -> Result<()> {
    std::fs::create_dir_all(&output_dir)?;
    let use_hls_puller = is_hls_stream_url(&stream_url);
    let mut http_byte_stream = if use_hls_puller {
        None
    } else {
        let response = client
            .get(&stream_url)
            .header("User-Agent", "Mozilla/5.0 BiliClipStudio/0.1")
            .header("Referer", "https://live.bilibili.com/")
            .send()
            .await?;
        Some(response.bytes_stream())
    };
    let mut hls_puller = if use_hls_puller {
        Some(spawn_hls_to_flv_puller(&stream_url)?)
    } else {
        None
    };

    let mut repairer = FlvTimestampRepairer::default();
    let danmaku = Arc::new(Mutex::new(DanmakuRecorder::new(room_id)));
    let danmaku_ws = danmaku.clone();
    let ws_cancel = cancel.clone();
    tokio::spawn(async move {
        let _ = stream_bilibili_danmaku_ws(room_id, danmaku_ws, ws_cancel).await;
    });

    let mut hls_muxer = hls_room_dir
        .as_deref()
        .and_then(spawn_hls_timeshift_muxer);

    let anchor_slug = room_state
        .lock()
        .ok()
        .map(|c| sanitize_filename_segment(&c.anchor_name, &format!("room_{room_id}")))
        .unwrap_or_else(|| format!("room_{room_id}"));
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let file_prefix = format!("{anchor_slug}_{stamp}");

    let first_seg_path = output_dir.join(format!("{file_prefix}_part001.flv"));
    if let Ok(mut card) = room_state.lock() {
        card.save_dir = Some(output_dir.to_string_lossy().to_string());
        card.flv_path = Some(first_seg_path.to_string_lossy().to_string());
    }

    let mut current_file: Option<File> = None;
    let started = std::time::Instant::now();
    let mut total_bytes: u64 = 0;
    let mut pipe_buf = vec![0u8; 64 * 1024];

    loop {
        let next_chunk: Option<Vec<u8>> = if let Some(ref mut stream) = http_byte_stream {
            tokio::select! {
                _ = cancel.cancelled() => None,
                maybe_chunk = stream.next() => match maybe_chunk {
                    Some(Ok(bytes)) => Some(bytes.to_vec()),
                    Some(Err(err)) => return Err(err.into()),
                    None => None,
                }
            }
        } else if let Some((_, ref mut stdout)) = hls_puller {
            tokio::select! {
                _ = cancel.cancelled() => None,
                read_res = stdout.read(&mut pipe_buf) => match read_res {
                    Ok(0) => None,
                    Ok(n) => Some(pipe_buf[..n].to_vec()),
                    Err(err) => return Err(err.into()),
                }
            }
        } else {
            None
        };

        let Some(chunk) = next_chunk else {
            break;
        };

        if let Some(tx) = on_ready.take() {
            let _ = tx.send(());
        }
        total_bytes += chunk.len() as u64;
        let events = repairer.push_bytes(&chunk)?;
        for evt in events {
            match evt {
                FlvRepairOutput::SegmentBytes { segment_index, bytes } => {
                    if current_file.is_none() {
                        let seg_path = output_dir.join(format!("{file_prefix}_part{segment_index:03}.flv"));
                        if let Ok(mut card) = room_state.lock() {
                            card.flv_path = Some(seg_path.to_string_lossy().to_string());
                        }
                        current_file = Some(OpenOptions::new().create(true).write(true).truncate(true).open(seg_path)?);
                    }
                    if let Some(file) = current_file.as_mut() {
                        file.write_all(&bytes)?;
                    }
                    if let Some((_, stdin)) = hls_muxer.as_mut() {
                        if stdin.write_all(&bytes).await.is_err() {
                            hls_muxer = None;
                        }
                    }
                }
                FlvRepairOutput::NewSegmentStarted { segment_index, header_bytes } => {
                    if let Some(mut old) = current_file.take() {
                        let _ = old.flush();
                    }
                    let seg_path = output_dir.join(format!("{file_prefix}_part{segment_index:03}.flv"));
                    if let Ok(mut card) = room_state.lock() {
                        card.flv_path = Some(seg_path.to_string_lossy().to_string());
                    }
                    let mut next = OpenOptions::new().create(true).write(true).truncate(true).open(seg_path)?;
                    next.write_all(&header_bytes)?;
                    current_file = Some(next);
                }
            }
        }

        let elapsed = started.elapsed().as_secs().max(1);
        let bitrate_kbps = ((total_bytes * 8) / (elapsed * 1000)) as u32;
        if let Ok(mut card) = room_state.lock() {
            card.status = LiveRoomStatus::Recording;
            card.duration_sec = elapsed;
            card.bitrate_kbps = bitrate_kbps;
            card.repaired_timestamp_count = repairer.repaired_timestamp_count();
            card.segment_count = repairer.segment_count();
            if let Ok(dm) = danmaku.lock() {
                card.danmaku_density = dm.compute_density_curve();
            }
        }
    }

    if let Some((mut pull_child, _)) = hls_puller.take() {
        let _ = pull_child.kill().await;
    }

    if let Some((mut child, mut stdin)) = hls_muxer.take() {
        let _ = stdin.shutdown().await;
        drop(stdin);
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
        let _ = child.kill().await;
    }

    if let Some(mut file) = current_file {
        let _ = file.flush();
    }
    let xml_path = output_dir.join(format!("{file_prefix}_danmaku.xml"));
    if let Ok(dm) = danmaku.lock() {
        let _ = std::fs::write(xml_path, dm.to_bilibili_xml());
    }
    Ok(())
}
