use biliclip_studio_lib::core::bili_auth::load_persisted_bili_auth;
use biliclip_studio_lib::core::ffmpeg::resolve_ffmpeg_binary;
use biliclip_studio_lib::core::live_recorder::fetch_bilibili_room_info_with_cookie;
use biliclip_studio_lib::core::local_server::{
    bind_sequential_tcp_listener, build_local_router, default_system_font_dirs, LocalServerState,
};
use biliclip_studio_lib::models::schema::{LiveEventsSnapshot, LiveRoomCard, LiveRoomStatus};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn dir_flv_stats(dir: &Path) -> (usize, u64, Vec<PathBuf>) {
    let mut count = 0usize;
    let mut total_bytes = 0u64;
    let mut files = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("flv") {
                count += 1;
                if let Ok(meta) = std::fs::metadata(&p) {
                    total_bytes += meta.len();
                }
                files.push(p);
            }
        }
    }
    files.sort();
    (count, total_bytes, files)
}

fn verify_flv_playable(ffmpeg_bin: &Path, flv_path: &Path) -> Result<(), String> {
    let output = Command::new(ffmpeg_bin)
        .args([
            "-hide_banner",
            "-v",
            "error",
            "-i",
            &flv_path.to_string_lossy(),
            "-t",
            "5",
            "-f",
            "null",
            "-",
        ])
        .output()
        .map_err(|e| format!("无法启动 ffmpeg 校验 {}: {e}", flv_path.display()))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "FLV 校验失败 {}: {}",
            flv_path.display(),
            stderr.trim()
        ));
    }
    Ok(())
}

/// 真实多直播间长时（默认 65 分钟 > 1 小时）并发录制压测：
/// - 同步开启 3 个真实在播 B 站直播间，经由真实 `LocalServerState` HTTP API 启停与轮询；
/// - 每 30 秒验证 `/api/live/rooms`、`/api/live/rooms/{id}/events`、`index.m3u8` 与磁盘 FLV/XML/JSON 持续增长；
/// - 任何房间在开播期间若超过 120 秒无字节增长或接口阻塞超过 5 秒立即报错中止；
/// - 结束后逐个校验全部 `part*.flv` 可播放性、XML/JSON 完整性并自动清理测试大文件。
#[tokio::test]
#[ignore = "真实外网多房间 1 小时+ 连续压测，按需显式执行"]
async fn endurance_multi_room_one_hour_recording() {
    let duration_minutes: u64 = std::env::var("BILICLIP_ENDURANCE_MINUTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(65);
    let target_duration = Duration::from_secs(duration_minutes * 60);

    let candidate_rooms: Vec<u64> = std::env::var("BILICLIP_ENDURANCE_ROOMS")
        .ok()
        .map(|raw| {
            raw.split(',')
                .filter_map(|s| s.trim().parse::<u64>().ok())
                .collect()
        })
        .filter(|v: &Vec<u64>| !v.is_empty())
        .unwrap_or_else(|| vec![22625027, 545068, 5236391, 7734200]);

    let work_root = std::env::var("BILICLIP_ENDURANCE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .expect("repo root")
                .join("target-endurance-test")
                .join(format!("run-{}", chrono::Local::now().format("%Y%m%d_%H%M%S")))
        });
    let hls_root = work_root.join("hls");
    let clips_root = work_root.join("clips");
    let recordings_root = work_root.join("recordings");
    std::fs::create_dir_all(&recordings_root).expect("create recordings root");

    // 复用用户已登录加密凭证（若存在），真实测试原画画质与带登录态弹幕令牌
    let user_auth_file = std::env::var("USERPROFILE")
        .map(|p| PathBuf::from(p).join("Videos").join("BiliClipStudio").join("bili_auth.dat"))
        .unwrap_or_else(|_| work_root.join("bili_auth.dat"));
    let (persisted_cookie, auth_status) = load_persisted_bili_auth(&user_auth_file);
    println!(
        "[ENDURANCE] 启动多房间压测：目标时长 {} 分钟，工作目录={}，登录态={} ({})",
        duration_minutes,
        work_root.display(),
        auth_status.logged_in,
        auth_status.uname.as_deref().unwrap_or("未登录")
    );

    let (listener, port) = bind_sequential_tcp_listener(19420, 64)
        .await
        .expect("bind test local server");
    let base_url = format!("http://127.0.0.1:{port}");
    let state = Arc::new(LocalServerState::with_shared(
        base_url.clone(),
        hls_root.clone(),
        clips_root,
        recordings_root.clone(),
        default_system_font_dirs(),
        Arc::new(Mutex::new(HashMap::new())),
        Arc::new(Mutex::new(persisted_cookie.clone())),
        user_auth_file,
    ));
    let router = build_local_router(state.clone());
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
        .expect("build http client");

    // 挑选最多 3 个当前确实在开播的真实直播间
    let mut active_rooms: Vec<(u64, String, PathBuf)> = Vec::new();
    for room_id in candidate_rooms {
        if active_rooms.len() >= 3 {
            break;
        }
        match fetch_bilibili_room_info_with_cookie(&http, room_id, persisted_cookie.as_deref(), Some(10000)).await {
            Ok(info) if info.is_live && info.flv_url.is_some() => {
                let sub_resp = http
                    .post(format!("{base_url}/api/live/subscribe"))
                    .json(&serde_json::json!({ "roomId": info.real_room_id }))
                    .send()
                    .await
                    .expect("subscribe request");
                assert!(sub_resp.status().is_success(), "subscribe room {} failed", info.real_room_id);

                let start_resp = http
                    .post(format!("{base_url}/api/live/start"))
                    .json(&serde_json::json!({
                        "roomId": info.real_room_id,
                        "outputDir": recordings_root.to_string_lossy(),
                        "qn": 10000
                    }))
                    .send()
                    .await
                    .expect("start recording request");
                assert!(
                    start_resp.status().is_success(),
                    "start recording room {} failed: {}",
                    info.real_room_id,
                    start_resp.status()
                );
                let card: LiveRoomCard = start_resp.json().await.expect("parse start card");
                let room_out_dir = card
                    .save_dir
                    .as_deref()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| recordings_root.clone());
                println!(
                    "[ENDURANCE] 已同时开启录制: #{} ({}) | 标题={} | HLS={}",
                    card.room_id,
                    card.anchor_name,
                    card.title,
                    card.timeshift_hls_url.as_deref().unwrap_or("none")
                );
                active_rooms.push((card.room_id, card.anchor_name, room_out_dir));
            }
            Ok(info) => {
                println!("[ENDURANCE] 跳过未开播房间 #{room_id} (is_live={})", info.is_live);
            }
            Err(err) => {
                println!("[ENDURANCE] 查询房间 #{room_id} 失败: {err}");
            }
        }
    }

    assert!(
        active_rooms.len() >= 2,
        "至少需要 2 个同时在播的真实直播间进行并发压测，当前仅找到 {}",
        active_rooms.len()
    );

    let started = Instant::now();
    let mut last_bytes: HashMap<u64, u64> = HashMap::new();
    let mut last_hls_segs: HashMap<u64, usize> = HashMap::new();
    let mut stall_ticks: HashMap<u64, u32> = HashMap::new();
    let mut ended_naturally: HashMap<u64, bool> = HashMap::new();
    let mut tick: u32 = 0;

    while started.elapsed() < target_duration {
        tokio::time::sleep(Duration::from_secs(30)).await;
        tick += 1;
        let elapsed_secs = started.elapsed().as_secs();

        // 1. 强校验 /api/live/rooms 绝不阻塞死锁（5s 超时）
        let rooms_resp = tokio::time::timeout(
            Duration::from_secs(5),
            http.get(format!("{base_url}/api/live/rooms")).send(),
        )
        .await
        .expect("DEADLOCK DETECTED: /api/live/rooms timed out (>5s)")
        .expect("fetch /api/live/rooms");
        assert!(rooms_resp.status().is_success());
        let cards: Vec<LiveRoomCard> = rooms_resp.json().await.expect("parse cards");

        println!("--- [T+{:02}m{:02}s | tick #{tick}] ---", elapsed_secs / 60, elapsed_secs % 60);
        let mut live_recording_count = 0usize;

        for (rid, anchor, out_dir) in &active_rooms {
            let card = cards
                .iter()
                .find(|c| c.room_id == *rid)
                .expect("room missing from /api/live/rooms");

            // 2. 强校验 /api/live/rooms/{id}/events 绝不阻塞死锁（5s 超时）
            let ev_resp = tokio::time::timeout(
                Duration::from_secs(5),
                http.get(format!("{base_url}/api/live/rooms/{rid}/events")).send(),
            )
            .await
            .expect("DEADLOCK DETECTED: /events timed out (>5s)")
            .expect("fetch /events");
            assert!(ev_resp.status().is_success());
            let snap: LiveEventsSnapshot = ev_resp.json().await.expect("parse events snapshot");

            // 3. 校验 HLS index.m3u8 分片计数
            let hls_segs = if let Some(hls_url) = card.timeshift_hls_url.as_deref() {
                match http.get(hls_url).send().await {
                    Ok(r) if r.status().is_success() => r
                        .text()
                        .await
                        .map(|t| t.matches("#EXTINF:").count())
                        .unwrap_or(0),
                    _ => 0,
                }
            } else {
                0
            };

            let (part_count, flv_bytes, _) = dir_flv_stats(out_dir);
            let prev_b = *last_bytes.get(rid).unwrap_or(&0);
            let prev_s = *last_hls_segs.get(rid).unwrap_or(&0);
            let delta_kb = flv_bytes.saturating_sub(prev_b) / 1024;
            let xml_bytes = snap
                .danmaku_xml_path
                .as_deref()
                .and_then(|p| std::fs::metadata(p).ok())
                .map(|m| m.len())
                .unwrap_or(0);

            println!(
                "  #{rid} ({anchor}): status={:?} dur={}s rate={}kbps parts={} flv={:.2}MB (+{}KB) hls_segs={} dm={} sc={} guard={} xml={}B",
                card.status,
                card.duration_sec,
                card.bitrate_kbps,
                part_count,
                (flv_bytes as f64) / (1024.0 * 1024.0),
                delta_kb,
                hls_segs,
                snap.danmaku_count,
                snap.super_chat_count,
                snap.guard_count,
                xml_bytes
            );

            if card.status == LiveRoomStatus::Recording {
                live_recording_count += 1;
                if flv_bytes > prev_b || hls_segs > prev_s {
                    stall_ticks.insert(*rid, 0);
                } else {
                    let st = stall_ticks.get(rid).copied().unwrap_or(0) + 1;
                    stall_ticks.insert(*rid, st);
                    if st >= 4 {
                        // 连续 120 秒既无 FLV 增长也无 HLS 分片增长，查一次真实开播状态
                        let still_live = fetch_bilibili_room_info_with_cookie(
                            &http,
                            *rid,
                            persisted_cookie.as_deref(),
                            Some(10000),
                        )
                        .await
                        .map(|i| i.is_live)
                        .unwrap_or(true);
                        assert!(
                            !still_live,
                            "STALL_DETECTED: 房间 #{rid} ({anchor}) 仍在开播但连续 {} 秒无 FLV/HLS 写入增长 (flv={}B, hls_segs={hls_segs})",
                            st * 30,
                            flv_bytes
                        );
                    }
                }
            } else if !ended_naturally.get(rid).copied().unwrap_or(false) {
                let still_live = fetch_bilibili_room_info_with_cookie(
                    &http,
                    *rid,
                    persisted_cookie.as_deref(),
                    Some(10000),
                )
                .await
                .map(|i| i.is_live)
                .unwrap_or(false);
                assert!(
                    !still_live,
                    "PREMATURE_STOP: 房间 #{rid} ({anchor}) 仍在开播，但录制状态异常变为 {:?}",
                    card.status
                );
                println!("  [INFO] 房间 #{rid} ({anchor}) 主播正常下播，录制已优雅收尾。");
                ended_naturally.insert(*rid, true);
            }

            last_bytes.insert(*rid, flv_bytes);
            last_hls_segs.insert(*rid, hls_segs);
        }

        assert!(
            live_recording_count >= 1,
            "所有监控测试房间均已停止，无法完成 {} 分钟压测",
            duration_minutes
        );
    }

    // 优雅停止所有录制任务并等待刷盘
    for (rid, _, _) in &active_rooms {
        let _ = http
            .post(format!("{base_url}/api/live/stop"))
            .json(&serde_json::json!({ "roomId": rid }))
            .send()
            .await;
    }
    tokio::time::sleep(Duration::from_secs(3)).await;

    let ffmpeg_bin = resolve_ffmpeg_binary();
    let mut rooms_over_one_hour = 0usize;

    println!("=== [ENDURANCE FINAL VERIFICATION] ===");
    for (rid, anchor, out_dir) in &active_rooms {
        let (part_count, flv_bytes, flv_files) = dir_flv_stats(out_dir);
        assert!(part_count > 0 && flv_bytes > 5 * 1024 * 1024, "房间 #{rid} FLV 文件异常偏小");

        let mut playable_parts = 0usize;
        for f in &flv_files {
            if std::fs::metadata(f).map(|m| m.len()).unwrap_or(0) > 4096 {
                verify_flv_playable(&ffmpeg_bin, f).expect("flv playability check");
                playable_parts += 1;
            }
        }
        assert!(playable_parts > 0, "房间 #{rid} 无可播放 FLV 分段");

        let ev_resp = http
            .get(format!("{base_url}/api/live/rooms/{rid}/events"))
            .send()
            .await
            .expect("final events");
        let snap: LiveEventsSnapshot = ev_resp.json().await.expect("parse final events");
        let xml_path = snap.danmaku_xml_path.as_deref().expect("xml path present");
        let json_path = snap.events_json_path.as_deref().expect("json path present");
        let xml_text = std::fs::read_to_string(xml_path).expect("read final xml");
        assert!(xml_text.contains("<?xml") && xml_text.contains("</i>"), "XML 结构不完整");
        let json_text = std::fs::read_to_string(json_path).expect("read final json");
        let _: serde_json::Value = serde_json::from_str(&json_text).expect("events JSON 合法");

        if !ended_naturally.get(rid).copied().unwrap_or(false) {
            rooms_over_one_hour += 1;
        }
        println!(
            "  PASS #{rid} ({anchor}): parts={part_count} (playable={playable_parts}) total={:.2}MB danmaku={} sc={} guard={} gift={}",
            (flv_bytes as f64) / (1024.0 * 1024.0),
            snap.danmaku_count,
            snap.super_chat_count,
            snap.guard_count,
            snap.gift_count
        );
    }

    assert!(
        rooms_over_one_hour >= 1,
        "至少应有 1 个房间连续无误录制超过 {} 分钟",
        duration_minutes
    );

    state.task_manager.cancel_all();
    server_handle.abort();
    let _ = std::fs::remove_dir_all(&work_root);
    println!("[ENDURANCE] 全部多房间 {} 分钟并发录制、HLS 时移、弹幕/SC 落盘与 FLV 完整性校验 100% 通过！", duration_minutes);
}
