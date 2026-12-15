use biliclip_studio_lib::core::ffmpeg::{resolve_ffmpeg_binary, run_lossless_clip};
use biliclip_studio_lib::core::flv_repair::parse_flv_tags;
use biliclip_studio_lib::core::live_recorder::{
    fetch_bilibili_room_info, record_flv_stream_to_disk,
};
use biliclip_studio_lib::models::schema::{LiveRoomCard, LiveRoomStatus, TimeshiftClipRequest};
use reqwest::Client;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

/// 实机外网联调测试：拉取 B 站真实直播间 22188468 -> FLV 修复录制 8 秒 + WS 弹幕 XML -> FFmpeg 秒级无损切片 MP4。
#[tokio::test]
#[ignore = "需要外网实时连接 B 站 22188468 直播间，按需显式执行"]
async fn live_test_room_22188468_record_repair_and_lossless_clip() {
    let client = Client::new();
    let info = fetch_bilibili_room_info(&client, 22188468)
        .await
        .expect("query room 22188468");

    println!(
        "ROOM={} | ANCHOR={} | LIVE={} | TITLE={}",
        info.real_room_id, info.anchor_name, info.is_live, info.title
    );
    assert_eq!(info.real_room_id, 22188468);
    assert!(info.is_live, "直播间 22188468 当前未开播");
    let flv_url = info.flv_url.expect("应获取到真实 FLV 流地址");
    println!("FLV_URL_HOST={}", flv_url.split('/').take(3).collect::<Vec<_>>().join("/"));

    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root");
    let out_dir = repo_root.join("artifacts").join("live-room-22188468");
    let clips_dir = out_dir.join("clips");
    std::fs::create_dir_all(&clips_dir).expect("mkdir out_dir");

    let card = Arc::new(Mutex::new(LiveRoomCard {
        room_id: info.real_room_id,
        anchor_name: info.anchor_name.clone(),
        title: info.title.clone(),
        status: LiveRoomStatus::Recording,
        bitrate_kbps: 0,
        duration_sec: 0,
        repaired_timestamp_count: 0,
        segment_count: 1,
        timeshift_hls_url: None,
        recording_task_id: Some("live-test-22188468".to_string()),
        save_dir: Some(out_dir.to_string_lossy().to_string()),
        flv_path: None,
        danmaku_density: Vec::new(),
    }));

    let cancel = CancellationToken::new();
    let cancel_after = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(8)).await;
        cancel_after.cancel();
    });

    let hls_dir = out_dir.join("hls");
    record_flv_stream_to_disk(
        client,
        flv_url,
        info.real_room_id,
        out_dir.clone(),
        Some(hls_dir),
        card.clone(),
        cancel,
    )
    .await
    .expect("record 22188468 flv");

    let final_card = card.lock().expect("lock card").clone();
    println!(
        "RECORDED: duration={}s, bitrate={}kbps, repaired_ts={}, segments={}, danmaku_buckets={}",
        final_card.duration_sec,
        final_card.bitrate_kbps,
        final_card.repaired_timestamp_count,
        final_card.segment_count,
        final_card.danmaku_density.len()
    );

    let flv_path = PathBuf::from(
        final_card
            .flv_path
            .clone()
            .expect("录制卡片应记录真实 FLV 文件路径"),
    );
    let flv_bytes = std::fs::read(&flv_path).expect("read recorded flv");
    println!("FLV_SIZE_BYTES={}", flv_bytes.len());
    assert!(flv_bytes.len() > 50_000, "录制的 FLV 字节数过小");

    let tags = parse_flv_tags(&flv_bytes).expect("parse recorded flv tags");
    println!("FLV_TAG_COUNT={}", tags.len());
    assert!(tags.len() > 30);
    for pair in tags.windows(2) {
        assert!(
            pair[1].timestamp_ms >= pair[0].timestamp_ms,
            "真实录制 FLV 出现非单调时间戳: {} -> {}",
            pair[0].timestamp_ms,
            pair[1].timestamp_ms
        );
    }

    let xml_path = flv_path
        .to_string_lossy()
        .replace("_part001.flv", "_danmaku.xml");
    let xml_path = PathBuf::from(xml_path);
    assert!(xml_path.is_file());
    let xml_text = std::fs::read_to_string(&xml_path).expect("read danmaku xml");
    let dm_count = xml_text.matches("<d p=\"").count();
    println!("DANMAKU_XML_SAVED={} (count={})", xml_path.display(), dm_count);

    // 从真实直播 FLV 执行秒级无损粗剪（导出 5 秒 MP4 切片）
    let ffmpeg = resolve_ffmpeg_binary();
    let clip_req = TimeshiftClipRequest {
        room_id: 22188468,
        input_path: flv_path.to_string_lossy().to_string(),
        start_sec: 0.5,
        end_sec: 5.5,
        title: "直播间22188468_实测无损切片".to_string(),
        output_dir: None,
    };
    let clip_res = run_lossless_clip(
        &ffmpeg,
        &clip_req,
        &clips_dir,
        "http://127.0.0.1:18420",
        CancellationToken::new(),
    )
    .await
    .expect("lossless clip from real live flv");

    let mp4_path = PathBuf::from(&clip_res.clip.video_path);
    let mp4_size = std::fs::metadata(&mp4_path).expect("mp4 meta").len();
    println!(
        "LOSSLESS_CLIP_MP4={} | SIZE_BYTES={} | CMD={}",
        mp4_path.display(),
        mp4_size,
        clip_res.ffmpeg_command_preview
    );
    assert!(mp4_size > 20_000);
}
