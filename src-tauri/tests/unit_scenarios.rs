use biliclip_studio_lib::core::danmaku::{
    decode_bilibili_ws_messages, encode_bilibili_ws_packet, DanmakuItem, DanmakuRecorder,
};
use biliclip_studio_lib::core::flv_repair::{
    parse_flv_tags, FlvRepairOutput, FlvTag, FlvTimestampRepairer, FLV_HEADER_WITH_PREV0,
    FLV_TAG_AUDIO, FLV_TAG_VIDEO,
};
use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Mutex;

static REPORT_WRITE_LOCK: Mutex<()> = Mutex::new(());

fn emit_rust_report(project_id: &str, payload: serde_json::Value) {
    if std::env::var("VERIFY_RUN_ID").is_err() {
        return;
    }
    let _guard = REPORT_WRITE_LOCK.lock().expect("lock report writer");
    let repo_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root");
    let mut child = Command::new("node")
        .current_dir(repo_root)
        .args(["scripts/scenario/write-suite-report.ts", project_id])
        .stdin(Stdio::piped())
        .spawn()
        .expect("spawn report writer");
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(payload.to_string().as_bytes())
            .expect("write report json");
    }
    let status = child.wait().expect("wait report writer");
    assert!(status.success(), "report writer exited non-zero");
}

#[test]
fn scn_live_001_flv_timestamp_repair_and_codec_change_split() {
    let mut raw_stream = FLV_HEADER_WITH_PREV0.to_vec();

    // 音频序列头 + 首组视频 AVC Sequence Header (1080p 配置)
    let audio_seq = FlvTag {
        tag_type: FLV_TAG_AUDIO,
        timestamp_ms: 1000,
        stream_id: [0, 0, 0],
        payload: vec![0xAF, 0x00, 0x12, 0x10],
    };
    let video_seq_1080p = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 1000,
        stream_id: [0, 0, 0],
        payload: vec![0x17, 0x00, 0x00, 0x00, 0x00, 0x01, 0x64, 0x00, 0x2A],
    };
    let frame_normal = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 4000,
        stream_id: [0, 0, 0],
        payload: vec![0x27, 0x01, 0x00, 0x00, 0x00, 0xAA, 0xBB],
    };
    // 模拟网络抖动导致时间戳从 4000ms 回退至 1200ms
    let frame_rollback = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 1200,
        stream_id: [0, 0, 0],
        payload: vec![0x27, 0x01, 0x00, 0x00, 0x00, 0xCC, 0xDD],
    };
    // 模拟异常正向大跳变（+20000ms > 5000ms 阈值）
    let frame_big_jump = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 21200,
        stream_id: [0, 0, 0],
        payload: vec![0x27, 0x01, 0x00, 0x00, 0x00, 0xEE, 0xFF],
    };
    // 模拟推流端切分辨率/编码参数触发新 AVC Sequence Header (720p 配置)
    let video_seq_720p = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 21233,
        stream_id: [0, 0, 0],
        payload: vec![0x17, 0x00, 0x00, 0x00, 0x00, 0x01, 0x4D, 0x00, 0x1F],
    };
    let frame_seg2 = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 21266,
        stream_id: [0, 0, 0],
        payload: vec![0x27, 0x01, 0x00, 0x00, 0x00, 0x11, 0x22],
    };

    for tag in [
        &audio_seq,
        &video_seq_1080p,
        &frame_normal,
        &frame_rollback,
        &frame_big_jump,
        &video_seq_720p,
        &frame_seg2,
    ] {
        raw_stream.extend_from_slice(&tag.to_bytes());
    }

    let mut repairer = FlvTimestampRepairer::default();
    let mut segments: BTreeMap<u32, Vec<u8>> = BTreeMap::new();

    // 分块喂入验证流式缓冲拼接
    for chunk in raw_stream.chunks(19) {
        let outputs = repairer.push_bytes(chunk).expect("flv repair push");
        for out in outputs {
            match out {
                FlvRepairOutput::SegmentBytes {
                    segment_index,
                    bytes,
                } => {
                    segments.entry(segment_index).or_default().extend_from_slice(&bytes);
                }
                FlvRepairOutput::NewSegmentStarted {
                    segment_index,
                    header_bytes,
                } => {
                    segments
                        .entry(segment_index)
                        .or_default()
                        .extend_from_slice(&header_bytes);
                }
            }
        }
    }

    // 检查点 1：时间戳单调非递减且累计修复次数 >= 2
    assert!(repairer.repaired_timestamp_count() >= 2);
    let seg1_tags = parse_flv_tags(&segments[&1]).expect("parse seg1");
    assert_eq!(seg1_tags.len(), 5);
    for pair in seg1_tags.windows(2) {
        assert!(
            pair[1].timestamp_ms >= pair[0].timestamp_ms,
            "seg1 时间戳出现回退: {} -> {}",
            pair[0].timestamp_ms,
            pair[1].timestamp_ms
        );
    }

    // 检查点 2：Sequence Header 变更自动切分为 2 段且第 2 段具备完整 FLV Header 与新序列头
    assert_eq!(repairer.segment_count(), 2);
    assert_eq!(segments.len(), 2);
    let seg2_tags = parse_flv_tags(&segments[&2]).expect("parse seg2");
    assert!(seg2_tags.len() >= 3); // 继承的音频头 + 新视频头 + 新视频帧
    assert!(seg2_tags.iter().any(|t| t.is_video_sequence_header()));

    emit_rust_report(
        "rust-unit",
        serde_json::json!({
            "cases": [{
                "scenarioId": "SCN-LIVE-001",
                "caseKey": "flv-timestamp-repair-and-split",
                "kind": "module",
                "status": "passed",
                "passedChecks": ["monotonic-dts-repaired", "codec-change-auto-split"]
            }]
        }),
    );
}

#[test]
fn scn_live_002_danmaku_xml_and_5s_density_curve() {
    let mut rec = DanmakuRecorder::new(22625025);
    let samples = [
        (1.2, "开播啦！<测试>&\"双引号\""),
        (6.0, "高能预警 1"),
        (6.5, "高能预警 2"),
        (7.8, "高能预警 3"),
        (9.2, "高能预警 4"),
        (12.4, "收尾弹幕"),
    ];
    for (offset_sec, text) in samples {
        rec.push(DanmakuItem {
            offset_sec,
            mode: 1,
            font_size: 25,
            color: 16777215,
            send_timestamp: 1733572800,
            user_hash: "a1b2c3d4".to_string(),
            text: text.to_string(),
        });
    }

    // 检查点 1：标准 B 站 XML 合法转义
    let xml = rec.to_bilibili_xml();
    assert!(xml.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"));
    assert!(xml.contains("<chatid>22625025</chatid>"));
    assert!(xml.contains("&lt;测试&gt;&amp;&quot;双引号&quot;"));
    assert_eq!(xml.matches("<d p=\"").count(), 6);

    // 验证 B 站 zlib 压缩聚合 WebSocket 帧解码
    let inner_msg = encode_bilibili_ws_packet(5, br#"{"cmd":"DANMU_MSG","info":[]}"#);
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&inner_msg).expect("zlib write");
    let compressed = encoder.finish().expect("zlib finish");
    let mut outer = Vec::new();
    let total_len = (16 + compressed.len()) as u32;
    outer.extend_from_slice(&total_len.to_be_bytes());
    outer.extend_from_slice(&16u16.to_be_bytes());
    outer.extend_from_slice(&2u16.to_be_bytes()); // protover = 2 (zlib)
    outer.extend_from_slice(&5u32.to_be_bytes());
    outer.extend_from_slice(&1u32.to_be_bytes());
    outer.extend_from_slice(&compressed);
    let decoded = decode_bilibili_ws_messages(&outer).expect("decode ws zlib");
    assert_eq!(decoded.len(), 1);
    assert!(decoded[0].contains("DANMU_MSG"));

    // 检查点 2：5 秒聚合桶与归一化峰值强度
    let curve = rec.compute_density_curve();
    assert_eq!(curve.len(), 3);
    assert_eq!(curve[0].offset_sec, 0);
    assert_eq!(curve[0].count, 1);
    assert_eq!(curve[1].offset_sec, 5);
    assert_eq!(curve[1].count, 4);
    assert!((curve[1].intensity - 1.0).abs() < 1e-6);
    assert_eq!(curve[2].offset_sec, 10);
    assert_eq!(curve[2].count, 1);
    assert!((curve[2].intensity - 0.25).abs() < 1e-6);

    emit_rust_report(
        "rust-unit",
        serde_json::json!({
            "cases": [{
                "scenarioId": "SCN-LIVE-002",
                "caseKey": "danmaku-xml-and-density-curve",
                "kind": "module",
                "status": "passed",
                "passedChecks": ["danmaku-xml-valid", "danmaku-density-buckets"]
            }]
        }),
    );
}

#[test]
fn bili_auth_dpapi_encryption_and_legacy_json_migration() {
    use biliclip_studio_lib::core::bili_auth::{load_persisted_bili_auth, persist_bili_auth};
    use biliclip_studio_lib::models::schema::BiliAuthStatus;

    let temp_dir = std::env::temp_dir().join(format!("biliclip_auth_enc_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).expect("create temp dir");
    let auth_dat = temp_dir.join("bili_auth.dat");

    let secret_cookie = "SESSDATA=dpapi_secret_token_9527; bili_jct=csrf_secret_xyz; DedeUserID=9527";
    let status = BiliAuthStatus {
        logged_in: true,
        uid: Some(9527),
        uname: Some("加密测试主播".to_string()),
        vip_status: 1,
    };

    persist_bili_auth(&auth_dat, secret_cookie, &status).expect("persist encrypted auth");
    let raw_bytes = std::fs::read(&auth_dat).expect("read encrypted auth bytes");

    // 1. 磁盘文件必须为二进制密文且带有魔数头，绝不能包含明文 Cookie 或用户名
    assert!(raw_bytes.starts_with(b"BCSAUTH1"), "missing encrypted header");
    let raw_lossy = String::from_utf8_lossy(&raw_bytes);
    assert!(!raw_lossy.contains("dpapi_secret_token_9527"), "plaintext cookie leaked to disk!");
    assert!(!raw_lossy.contains("csrf_secret_xyz"), "plaintext csrf leaked to disk!");
    assert!(!raw_lossy.contains("加密测试主播"), "plaintext uname leaked to disk!");

    // 2. 通过本机解密函数还原完整凭证
    let (loaded_cookie, loaded_status) = load_persisted_bili_auth(&auth_dat);
    assert_eq!(loaded_cookie.as_deref(), Some(secret_cookie));
    assert!(loaded_status.logged_in);
    assert_eq!(loaded_status.uid, Some(9527));
    assert_eq!(loaded_status.uname.as_deref(), Some("加密测试主播"));

    // 3. 验证旧明文 bili_auth.json 自动迁移为密文 bili_auth.dat 并立即销毁明文文件
    std::fs::remove_file(&auth_dat).expect("remove dat for migration test");
    let legacy_json = temp_dir.join("bili_auth.json");
    std::fs::write(
        &legacy_json,
        serde_json::json!({
            "cookie": secret_cookie,
            "uid": 9527,
            "uname": "迁移测试号",
            "vip_status": 1
        })
        .to_string(),
    )
    .expect("write legacy json");
    assert!(legacy_json.is_file());

    let (migrated_cookie, migrated_status) = load_persisted_bili_auth(&auth_dat);
    assert_eq!(migrated_cookie.as_deref(), Some(secret_cookie));
    assert_eq!(migrated_status.uname.as_deref(), Some("迁移测试号"));
    assert!(auth_dat.is_file(), "encrypted bili_auth.dat should be created");
    assert!(!legacy_json.exists(), "plaintext bili_auth.json must be deleted after migration");

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn sequential_port_probing_skips_occupied_and_excluded_ports() {
    use biliclip_studio_lib::core::ai_bridge::find_next_available_port;
    use biliclip_studio_lib::core::local_server::bind_sequential_tcp_listener;

    // 占用一个随机空闲端口 p，验证顺延探测自动跳过 p 与排除端口 p+1
    let occupied = std::net::TcpListener::bind("127.0.0.1:0").expect("bind occupied port");
    let base_port = occupied.local_addr().expect("local addr").port();

    let next_for_ai = find_next_available_port(base_port, 32, Some(base_port.saturating_add(1)))
        .expect("find next available port");
    assert_ne!(next_for_ai, base_port, "must skip occupied port");
    assert_ne!(next_for_ai, base_port.saturating_add(1), "must skip excluded media port");
    assert!(next_for_ai >= base_port.saturating_add(2));

    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let bound_port = rt.block_on(async {
        let (_listener, port) = bind_sequential_tcp_listener(base_port, 32)
            .await
            .expect("bind sequential listener");
        port
    });
    assert_ne!(bound_port, base_port, "tokio sequential bind must skip occupied port");
    assert!(bound_port > base_port);

    drop(occupied);
}

#[test]
fn workspace_state_persists_rooms_clips_and_rewrites_dynamic_port_url() {
    use biliclip_studio_lib::core::workspace_store::{load_workspace_state, save_workspace_state};
    use biliclip_studio_lib::models::schema::{ClipAsset, LiveRoomCard, LiveRoomStatus};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    let temp_dir = std::env::temp_dir().join(format!("biliclip_ws_{}", uuid::Uuid::new_v4()));
    let clips_dir = temp_dir.join("clips");
    std::fs::create_dir_all(&clips_dir).expect("create clips dir");
    let clip_file = clips_dir.join("乃琳_高能切片.mp4");
    std::fs::write(&clip_file, b"fake mp4 bytes").expect("write dummy clip");

    let state_file = temp_dir.join("workspace_state.json");
    let rooms = vec![LiveRoomCard {
        room_id: 7777,
        anchor_name: "乃琳Queen".to_string(),
        title: "今晚唱跳夜".to_string(),
        status: LiveRoomStatus::Recording,
        bitrate_kbps: 8000,
        duration_sec: 120,
        repaired_timestamp_count: 0,
        segment_count: 1,
        timeshift_hls_url: Some("http://127.0.0.1:18420/hls/7777/index.m3u8".to_string()),
        recording_task_id: Some("rec-7777".to_string()),
        save_dir: Some(temp_dir.to_string_lossy().to_string()),
        flv_path: None,
        danmaku_density: vec![],
    }];
    let clips = vec![ClipAsset {
        clip_id: "clip-persist-1".to_string(),
        title: "乃琳_高能切片".to_string(),
        room_id: Some(7777),
        video_path: clip_file.to_string_lossy().to_string(),
        stream_url: "http://127.0.0.1:18420/clips/old.mp4".to_string(),
        duration_sec: 15.0,
        width: 1920,
        height: 1080,
        fps: 60.0,
        has_subtitles: false,
        danmaku_xml_path: None,
        created_at: "2026-12-08T16:00:00Z".to_string(),
    }];

    save_workspace_state(&state_file, &rooms, &clips).expect("save workspace");

    let local_media = Arc::new(Mutex::new(HashMap::new()));
    let restored = load_workspace_state(
        &state_file,
        &clips_dir,
        &local_media,
        "http://127.0.0.1:18425",
    );
    assert_eq!(restored.rooms.len(), 1);
    assert_eq!(restored.rooms[0].room_id, 7777);
    assert_eq!(restored.rooms[0].status, LiveRoomStatus::Live);
    assert_eq!(restored.clips.len(), 1);
    assert!(
        restored.clips[0].stream_url.starts_with("http://127.0.0.1:18425/clips/"),
        "expected rewritten streamUrl with new port 18425, got {}",
        restored.clips[0].stream_url
    );

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn hls_fresh_session_isolates_restarts_and_clears_stale_playlist() {
    use biliclip_studio_lib::core::live_recorder::prepare_fresh_hls_session;

    let temp_dir = std::env::temp_dir().join(format!("biliclip_hls_{}", uuid::Uuid::new_v4()));
    let room_dir = temp_dir.join("5236391");
    std::fs::create_dir_all(&room_dir).expect("create legacy room dir");
    let stale_m3u8 = room_dir.join("index.m3u8");
    std::fs::write(&stale_m3u8, "#EXTM3U\nseg_00074.ts\n").expect("write stale playlist");

    let (s1, dir1) = prepare_fresh_hls_session(&temp_dir, 5236391);
    assert!(!stale_m3u8.exists(), "stale legacy index.m3u8 must be cleared");
    assert!(dir1.is_dir(), "session dir 1 must exist");
    assert!(!dir1.join("index.m3u8").exists(), "fresh session dir must not contain stale playlist");

    std::fs::write(dir1.join("index.m3u8"), "#EXTM3U\nseg_00001.ts\n").expect("write s1 playlist");
    let (s2, dir2) = prepare_fresh_hls_session(&temp_dir, 5236391);
    assert_ne!(s1, s2, "consecutive recording sessions must use distinct HLS session IDs");
    assert!(dir2.is_dir());
    assert!(!dir2.join("index.m3u8").exists());

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn bilibili_hls_only_room_extracts_fmp4_avc_stream_url() {
    use biliclip_studio_lib::core::live_recorder::extract_preferred_stream_url_from_json;

    // 模拟 B 站房间 #22637261 仅返回 http_hls (fmp4) 无 flv 流的真实结构
    let sample = r#"{
        "data": {
            "playurl_info": {
                "playurl": {
                    "stream": [
                        {
                            "format": [
                                {
                                    "format_name": "fmp4",
                                    "codec": [
                                        {
                                            "codec_name": "hevc",
                                            "base_url": "/live-bvc/hevc/index.m3u8?",
                                            "url_info": [{ "host": "https://cn-test.bilivideo.com", "extra": "qn=10000" }]
                                        },
                                        {
                                            "codec_name": "avc",
                                            "base_url": "/live-bvc/avc/index.m3u8?",
                                            "url_info": [{ "host": "https://cn-test.bilivideo.com", "extra": "qn=10000" }]
                                        }
                                    ]
                                }
                            ]
                        }
                    ]
                }
            }
        }
    }"#;
    let url = extract_preferred_stream_url_from_json(sample).expect("must extract hls fmp4 avc url");
    assert_eq!(url, "https://cn-test.bilivideo.com/live-bvc/avc/index.m3u8?qn=10000");
}

#[test]
fn model_downloader_catalog_mirror_urls_and_local_detection() {
    use biliclip_studio_lib::core::model_downloader::{
        build_model_file_url, delete_model_asset, inspect_model_assets, model_catalog,
    };
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    let catalog = model_catalog();
    assert!(catalog.len() >= 5, "catalog must list ASR and voiceprint assets");
    assert_eq!(
        build_model_file_url("Qwen/Qwen3-ASR-0.6B", "model.safetensors", "hf-mirror"),
        "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main/model.safetensors"
    );
    assert_eq!(
        build_model_file_url("Qwen/Qwen3-ASR-0.6B", "model.safetensors", "huggingface"),
        "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main/model.safetensors"
    );

    let temp_dir = std::env::temp_dir().join(format!("biliclip_models_{}", uuid::Uuid::new_v4()));
    let primary = temp_dir.join("user_models");
    let fallback = temp_dir.join("fallback_models");
    std::fs::create_dir_all(primary.join("preset_asoul")).expect("create primary dir");
    std::fs::create_dir_all(fallback.join("qwen3_asr_0.6b")).expect("create fallback dir");

    std::fs::write(
        primary.join("preset_asoul").join("3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"),
        b"dummy onnx",
    )
    .expect("write dummy campplus");
    std::fs::write(fallback.join("qwen3_asr_0.6b").join("model.safetensors"), b"dummy qwen3")
        .expect("write dummy qwen3");

    let rt_map = Arc::new(Mutex::new(HashMap::new()));
    let statuses = inspect_model_assets(&primary, Some(&fallback), &rt_map);
    let camp = statuses.iter().find(|s| s.id == "voiceprint_campplus").expect("campplus status");
    let qwen = statuses.iter().find(|s| s.id == "qwen3_asr_0.6b").expect("qwen3 status");
    let whisper = statuses.iter().find(|s| s.id == "asr_whisper_base").expect("whisper status");
    assert!(camp.installed, "primary model should be detected as installed");
    assert!(qwen.installed, "fallback model should be detected as installed");
    assert!(!whisper.installed, "absent model should report not installed");

    delete_model_asset("voiceprint_campplus", &primary).expect("delete primary model");
    let statuses_after = inspect_model_assets(&primary, Some(&fallback), &rt_map);
    let camp_after = statuses_after
        .iter()
        .find(|s| s.id == "voiceprint_campplus")
        .expect("campplus status after delete");
    assert!(!camp_after.installed, "deleted primary model must report not installed");

    let _ = std::fs::remove_dir_all(&temp_dir);
}
