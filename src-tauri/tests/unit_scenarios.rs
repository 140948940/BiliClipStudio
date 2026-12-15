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

#[test]
fn danmaku_sc_gift_guard_parsing_wbi_md5_and_disk_flush() {
    use biliclip_studio_lib::core::danmaku::{
        derive_wbi_mixin_key, ingest_bilibili_json_message, md5_hex, DanmakuRecorder,
    };

    // 1. RFC-1321 MD5 标准向量 & WBI Mixin Key 验证
    assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
    assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
    let mixin = derive_wbi_mixin_key(
        "7cd084941338484aae1ad9425b84077c",
        "4932caff0ff746eab6f01bf08b70ac45",
    );
    assert_eq!(mixin.len(), 32);
    assert_eq!(mixin, "ea1db124af3c7062474693fa704f4ff8");

    // 2. 弹幕 + SC + 付费礼物 + 上舰 JSON 统一解析、BililiveRecorder XML 与 JSON 落盘
    let mut rec = DanmakuRecorder::new(22625027);
    let dm_json = r#"{"cmd":"DANMU_MSG","info":[[0,1,25,16750899,1733558405000],"乃琳太棒了!",[10086,"奶淇琳A"]]}"#;
    let sc_json = r##"{"cmd":"SUPER_CHAT_MESSAGE","data":{"uid":202601,"user_info":{"uname":"超级奶淇琳"},"price":50,"time":120,"start_time":1733558410,"background_color":"#EDF5FF","message":"今天这首歌太好听了！"}}"##;
    let gift_json = r#"{"cmd":"SEND_GIFT","data":{"uid":303,"uname":"送礼观众","giftName":"小花花","num":3,"coin_type":"gold","total_coin":3000,"timestamp":1733558420}}"#;
    let guard_json = r#"{"cmd":"GUARD_BUY","data":{"uid":404,"username":"新舰长","guard_level":3,"gift_name":"舰长","num":1,"price":198000,"start_time":1733558430}}"#;

    ingest_bilibili_json_message(dm_json, 12.5, &mut rec);
    ingest_bilibili_json_message(sc_json, 25.0, &mut rec);
    ingest_bilibili_json_message(gift_json, 30.0, &mut rec);
    ingest_bilibili_json_message(guard_json, 45.0, &mut rec);

    let temp_dir = std::env::temp_dir().join(format!("biliclip_dm_{}", uuid::Uuid::new_v4()));
    let xml_path = temp_dir.join("乃琳Queen_danmaku.xml");
    let json_path = temp_dir.join("乃琳Queen_events.json");
    rec.set_output_paths(
        xml_path.to_string_lossy().to_string(),
        json_path.to_string_lossy().to_string(),
    );
    rec.flush_to_disk(&xml_path, &json_path)
        .expect("flush danmaku xml and events json");

    let xml = std::fs::read_to_string(&xml_path).expect("read xml");
    assert!(xml.contains("乃琳太棒了!"));
    assert!(xml.contains("<sc ts=\"25.000\" user=\"超级奶淇琳\" uid=\"202601\" price=\"50.00\" time=\"120\">今天这首歌太好听了！</sc>"));
    assert!(xml.contains("<gift ts=\"30.000\" user=\"送礼观众\" uid=\"303\" giftname=\"小花花\" giftcount=\"3\" cny=\"3.00\"/>"));
    assert!(xml.contains("<guard ts=\"45.000\" user=\"新舰长\" uid=\"404\" level=\"3\" count=\"1\" cny=\"198.00\"/>"));

    let json_str = std::fs::read_to_string(&json_path).expect("read events json");
    let parsed_json: serde_json::Value = serde_json::from_str(&json_str).expect("parse events json");
    assert_eq!(parsed_json["danmakuCount"], 1);
    assert_eq!(parsed_json["superChatCount"], 1);
    assert_eq!(parsed_json["giftCount"], 1);
    assert_eq!(parsed_json["guardCount"], 1);

    let snap = rec.snapshot();
    assert_eq!(snap.super_chats.len(), 1);
    assert_eq!(snap.super_chats[0].user_name, "超级奶淇琳");
    assert_eq!(snap.guards.len(), 1);
    assert_eq!(snap.guards[0].guard_name, "舰长");
    assert_eq!(snap.recent_danmaku.len(), 1);

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn bililive_recorder_cdn_host_rotation_and_reconnect_flv_rebasing() {
    use biliclip_studio_lib::core::flv_repair::{
        rebase_flv_chunk_for_continuous_pipe, FlvTag, FlvTimestampRepairer, FLV_HEADER_WITH_PREV0,
        FLV_TAG_SCRIPT, FLV_TAG_VIDEO,
    };
    use biliclip_studio_lib::core::live_recorder::extract_preferred_stream_url_with_host_index;

    let play_json = r#"{
        "data": {
            "playurl_info": {
                "playurl": {
                    "stream": [{
                        "format": [{
                            "format_name": "flv",
                            "codec": [{
                                "codec_name": "avc",
                                "base_url": "/live-bvc/test.flv?",
                                "url_info": [
                                    { "host": "https://cdn-a.bilivideo.com", "extra": "t=1" },
                                    { "host": "https://cdn-b.bilivideo.com", "extra": "t=2" }
                                ]
                            }]
                        }]
                    }]
                }
            }
        }
    }"#;
    let url0 = extract_preferred_stream_url_with_host_index(play_json, 0).expect("host 0");
    let url1 = extract_preferred_stream_url_with_host_index(play_json, 1).expect("host 1");
    let url2 = extract_preferred_stream_url_with_host_index(play_json, 2).expect("host wrap");
    assert_eq!(url0, "https://cdn-a.bilivideo.com/live-bvc/test.flv?t=1");
    assert_eq!(url1, "https://cdn-b.bilivideo.com/live-bvc/test.flv?t=2");
    assert_eq!(url2, url0);

    // 验证断线重连后：FLV 修复器递增分段序号且保留修复计数，连续 HLS 管道跳过重复头/脚本并平移时间戳
    let mut repairer = FlvTimestampRepairer::default();
    let mut seg1_bytes = FLV_HEADER_WITH_PREV0.to_vec();
    seg1_bytes.extend_from_slice(&FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 1000,
        stream_id: [0, 0, 0],
        payload: vec![0x17, 0x01, 0x00],
    }.to_bytes());
    seg1_bytes.extend_from_slice(&FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 500, // 触发 1 次回退修复
        stream_id: [0, 0, 0],
        payload: vec![0x27, 0x01, 0x00],
    }.to_bytes());
    let _ = repairer.push_bytes(&seg1_bytes).expect("push seg1");
    assert_eq!(repairer.repaired_timestamp_count(), 1);
    assert_eq!(repairer.last_output_ts_ms(), 33);

    repairer.reset_for_reconnect(2);
    assert_eq!(repairer.segment_count(), 2);
    assert_eq!(repairer.repaired_timestamp_count(), 1);

    assert!(rebase_flv_chunk_for_continuous_pipe(&FLV_HEADER_WITH_PREV0, 1000, true).is_none());
    let script_tag = FlvTag {
        tag_type: FLV_TAG_SCRIPT,
        timestamp_ms: 0,
        stream_id: [0, 0, 0],
        payload: vec![0x02, 0x00, 0x01, b'a'],
    }
    .to_bytes();
    assert!(rebase_flv_chunk_for_continuous_pipe(&script_tag, 1000, true).is_none());

    let video_tag = FlvTag {
        tag_type: FLV_TAG_VIDEO,
        timestamp_ms: 40,
        stream_id: [0, 0, 0],
        payload: vec![0x17, 0x01, 0x00],
    }
    .to_bytes();
    let rebased = rebase_flv_chunk_for_continuous_pipe(&video_tag, 1000, true).expect("rebased video");
    let ts_lower = ((rebased[4] as u32) << 16) | ((rebased[5] as u32) << 8) | (rebased[6] as u32);
    let ts_ext = (rebased[7] as u32) << 24;
    assert_eq!(ts_ext | ts_lower, 1040);
}

#[test]
fn recording_path_naming_convention_and_local_flv_preview_remux() {
    use biliclip_studio_lib::core::ffmpeg::resolve_ffmpeg_binary;
    use biliclip_studio_lib::core::live_recorder::{
        build_recording_file_prefix, build_recording_segment_filename, build_room_recording_dir,
    };
    use biliclip_studio_lib::core::local_server::{
        ensure_browser_playable_mp4, needs_browser_mp4_remux, register_local_media_with_playable,
    };
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    // 1. 验证录播目录与文件名规范：{自定义录播目录}/{主播名称}-{roomid}/{直播标题}_{时间}.flv
    let base = Path::new("F:\\A-SOUL录播");
    let room_dir = build_room_recording_dir(base, "乃琳Queen", 22625027);
    assert_eq!(room_dir, base.join("乃琳Queen-22625027"));

    let prefix = build_recording_file_prefix(
        "【突击】从一开始聊:鸣潮/测试?",
        "乃琳Queen",
        22625027,
        "20261209_223000",
    );
    assert_eq!(prefix, "【突击】从一开始聊_鸣潮_测试__20261209_223000");
    assert_eq!(
        build_recording_segment_filename(&prefix, 1),
        "【突击】从一开始聊_鸣潮_测试__20261209_223000.flv"
    );
    assert_eq!(
        build_recording_segment_filename(&prefix, 2),
        "【突击】从一开始聊_鸣潮_测试__20261209_223000_part002.flv"
    );

    // 2. 验证字幕工作台导入本地 .flv 录播自动无损转封装为可播放 .mp4 缓存
    assert!(needs_browser_mp4_remux(Path::new("demo.flv")));
    assert!(!needs_browser_mp4_remux(Path::new("demo.mp4")));

    let temp_dir = std::env::temp_dir().join(format!("biliclip_remux_{}", uuid::Uuid::new_v4()));
    let cache_dir = temp_dir.join("preview_cache");
    std::fs::create_dir_all(&temp_dir).expect("create temp dir");
    let flv_path = temp_dir.join("乃琳录播测试.flv");

    let ffmpeg = resolve_ffmpeg_binary();
    let status = std::process::Command::new(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x121316:s=320x180:r=30:d=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100:duration=1",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-f",
            "flv",
            flv_path.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("synthesize test flv");
    assert!(status.success(), "ffmpeg 合成测试 FLV 失败");

    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let playable = rt.block_on(ensure_browser_playable_mp4(&flv_path, &cache_dir));
    assert_eq!(
        playable.extension().and_then(|e| e.to_str()),
        Some("mp4"),
        "FLV 应无损转封装为 .mp4 缓存供字幕工作台 <video> 播放"
    );
    let mp4_bytes = std::fs::read(&playable).expect("read cached mp4");
    assert!(mp4_bytes.len() > 4096);
    assert!(mp4_bytes.windows(4).any(|w| w == b"ftyp"), "输出文件应为标准 MP4");

    let local_media = Arc::new(Mutex::new(HashMap::new()));
    let reg = register_local_media_with_playable(
        &local_media,
        "http://127.0.0.1:18420",
        &flv_path,
        &playable,
    )
    .expect("register playable flv");
    assert_eq!(reg.video_path, flv_path.to_string_lossy());
    assert!(reg.stream_url.starts_with("http://127.0.0.1:18420/media/local-"));
    let mapped_path = local_media
        .lock()
        .expect("lock media")
        .values()
        .next()
        .cloned()
        .expect("mapped playable path");
    assert_eq!(mapped_path, playable);

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn danmaku_sc_xml_slicing_ass_rendering_and_multi_variant_batch_export() {
    use biliclip_studio_lib::core::danmaku_ass::{
        detect_sidecar_danmaku_xml, merge_ass_with_danmaku_sc, slice_danmaku_xml_file,
    };
    use biliclip_studio_lib::core::ffmpeg::{resolve_ffmpeg_binary, run_multi_variant_export};
    use biliclip_studio_lib::models::schema::{
        ExportVariantSpec, HardwareEncoder, MultiVariantExportRequest,
    };
    use tokio_util::sync::CancellationToken;

    let temp_dir = std::env::temp_dir().join(format!("biliclip_multi_exp_{}", uuid::Uuid::new_v4()));
    let out_dir = temp_dir.join("exports");
    std::fs::create_dir_all(&temp_dir).expect("create temp dir");

    // 1. 验证伴随弹幕 XML 自动探测（含单段 _danmaku.xml、重连 _part002.flv 与 BililiveRecorder .xml）
    let rec_flv = temp_dir.join("乃琳直播_20261210_180000_part002.flv");
    let rec_xml = temp_dir.join("乃琳直播_20261210_180000_danmaku.xml");
    std::fs::write(&rec_flv, b"dummy").expect("write dummy flv");
    let sample_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<i>
  <chatid>22625027</chatid>
  <d p="2.000,1,25,16777215,1733558400,0,u1,1">切片前弹幕</d>
  <d p="12.500,1,25,16750899,1733558412,0,u2,2">高能名场面弹幕!</d>
  <d p="14.000,5,25,65535,1733558414,0,u3,3">顶部弹幕</d>
  <sc ts="6.000" user="超级奶淇琳" uid="2026" price="100.00" time="15">跨区间的醒目留言SC</sc>
  <sc ts="11.000" user="舰长B" uid="2027" price="50.00" time="10">区间内SC</sc>
</i>"#;
    std::fs::write(&rec_xml, sample_xml).expect("write sample xml");

    let detected = detect_sidecar_danmaku_xml(&rec_flv).expect("detect _part002 sibling xml");
    assert_eq!(detected, rec_xml);

    // 2. 验证 [10.0, 20.0] 弹幕与 SC 精准裁切与时间归零（跨区间 SC 从 6s+15s=21s 截断为 0s 开始持续 10s）
    let sliced_xml = temp_dir.join("clip_danmaku.xml");
    let summary = slice_danmaku_xml_file(&rec_xml, 10.0, 20.0, &sliced_xml).expect("slice xml");
    assert_eq!(summary.danmaku_count, 2, "only 2 in-range danmaku should remain");
    assert_eq!(summary.super_chat_count, 2, "both overlapping and in-range SC should remain");
    let sliced_text = std::fs::read_to_string(&sliced_xml).expect("read sliced xml");
    assert!(!sliced_text.contains("切片前弹幕"));
    assert!(sliced_text.contains("p=\"2.500,1,25,16750899"));
    assert!(sliced_text.contains("ts=\"0.000\" user=\"超级奶淇琳\""));
    assert!(sliced_text.contains("ts=\"1.000\" user=\"舰长B\""));

    let overlay_data = biliclip_studio_lib::core::danmaku_ass::load_danmaku_xml_overlay_data(&sliced_xml)
        .expect("load overlay preview data");
    assert_eq!(overlay_data.danmaku.len(), 2);
    assert_eq!(overlay_data.super_chats.len(), 2);
    assert_eq!(overlay_data.danmaku[0].text, "高能名场面弹幕!");
    assert_eq!(overlay_data.super_chats[0].user_name, "超级奶淇琳");

    // 3. 验证 DanmakuFactory 风格 ASS 合并（Layer 0 弹幕、Layer 1 SC、Layer 2+ 语音字幕）
    let base_ass = "\u{feff}[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,28,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.50,0:00:02.00,Default,乃琳,0,0,0,,语音字幕置顶\n";
    let merged = merge_ass_with_danmaku_sc(
        base_ass,
        Some(&sliced_xml),
        true,
        true,
        true,
        640,
        360,
    )
    .expect("merge ass");
    assert!(merged.contains("Style: BiliDM_Scroll"));
    assert!(merged.contains("Style: BiliSC_Card"));
    assert!(merged.contains("Dialogue: 2,0:00:00.50,0:00:02.00,Default,乃琳"));
    assert!(merged.contains("高能名场面弹幕!"));
    assert!(merged.contains("跨区间的醒目留言SC"));

    // 4. 合成真实 2 秒 MP4 并验证一次同时导出 3 种方案（纯视频无损版 + 仅弹幕字幕版 + 弹幕SC全量版）
    let ffmpeg = resolve_ffmpeg_binary();
    let src_mp4 = temp_dir.join("clip_src.mp4");
    let status = std::process::Command::new(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x121316:s=640x360:r=30:d=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100:duration=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            src_mp4.to_str().expect("utf8"),
        ])
        .status()
        .expect("synth src mp4");
    assert!(status.success());

    let rt = tokio::runtime::Runtime::new().expect("rt");
    let multi_res = rt
        .block_on(run_multi_variant_export(
            &ffmpeg,
            &MultiVariantExportRequest {
                input_video_path: src_mp4.to_string_lossy().to_string(),
                output_dir: out_dir.to_string_lossy().to_string(),
                base_name: "乃琳高能切片".to_string(),
                ass_content: base_ass.to_string(),
                danmaku_xml_path: Some(sliced_xml.to_string_lossy().to_string()),
                video_width: 640,
                video_height: 360,
                preferred_encoder: Some(HardwareEncoder::Libx264),
                quality: Some(24),
                variants: vec![
                    ExportVariantSpec {
                        variant_id: "pure_video".to_string(),
                        label: "纯视频".to_string(),
                        include_subtitles: false,
                        include_danmaku: false,
                        include_sc: false,
                    },
                    ExportVariantSpec {
                        variant_id: "danmaku_subtitles".to_string(),
                        label: "带弹幕字幕".to_string(),
                        include_subtitles: true,
                        include_danmaku: true,
                        include_sc: false,
                    },
                    ExportVariantSpec {
                        variant_id: "full_all".to_string(),
                        label: "全量弹幕SC字幕".to_string(),
                        include_subtitles: true,
                        include_danmaku: true,
                        include_sc: true,
                    },
                ],
            },
            None,
            CancellationToken::new(),
        ))
        .expect("multi variant export");

    assert_eq!(multi_res.outcomes.len(), 3);
    assert_eq!(multi_res.outcomes[0].encoder_used, "copy");
    assert_eq!(multi_res.outcomes[1].encoder_used, "libx264");
    assert_eq!(multi_res.outcomes[2].encoder_used, "libx264");
    for outcome in &multi_res.outcomes {
        assert!(
            std::path::Path::new(&outcome.output_video_path).is_file(),
            "missing exported variant: {}",
            outcome.output_video_path
        );
        assert!(outcome.file_size_bytes > 1000);
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn export_dir_normalization_and_explorer_path_formatting() {
    use biliclip_studio_lib::core::workspace_store::{
        format_path_for_explorer, normalize_user_dir_path, reveal_path_in_file_manager,
    };
    use std::path::{Path, PathBuf};

    assert_eq!(normalize_user_dir_path("   "), None);
    assert_eq!(normalize_user_dir_path("\"\""), None);
    assert_eq!(
        normalize_user_dir_path("  \"E:\\CustomExports\"  "),
        Some(PathBuf::from("E:\\CustomExports"))
    );
    #[cfg(target_os = "windows")]
    {
        assert_eq!(normalize_user_dir_path("D:"), Some(PathBuf::from("D:\\")));
        assert_eq!(
            format_path_for_explorer(Path::new(r"\\?\E:\Clips/demo.mp4")),
            r"E:\Clips\demo.mp4"
        );
    }

    let missing_err = reveal_path_in_file_manager("Z:\\__nonexistent_biliclip_dir__\\missing.mp4")
        .expect_err("nonexistent path must return structured error");
    assert!(
        missing_err.to_string().contains("不存在"),
        "error should explain missing path: {missing_err}"
    );
}

#[test]
fn bililive_recorder_edge_cases_mcdn_filter_qn_fallback_buvid3_and_unique_file() {
    use biliclip_studio_lib::core::live_recorder::{
        effective_bili_cookie, extract_preferred_stream_url_with_host_index,
        open_unique_recording_file, select_best_available_qn,
    };

    // 1. 优先过滤 .mcdn. PCDN 节点，仅在无官方 CDN 时兜底使用 .mcdn.
    let mixed_hosts_json = r#"{
        "data": {
            "playurl_info": {
                "playurl": {
                    "stream": [{
                        "format": [{
                            "format_name": "flv",
                            "codec": [{
                                "codec_name": "avc",
                                "base_url": "/live-bvc/room.flv?",
                                "url_info": [
                                    { "host": "https://xy123x456xy.mcdn.bilivideo.cn:486", "extra": "t=mcdn" },
                                    { "host": "https://d1--cn-gotcha04.bilivideo.com", "extra": "t=official1" },
                                    { "host": "https://d1--cn-gotcha208.bilivideo.com", "extra": "t=official2" }
                                ]
                            }]
                        }]
                    }]
                }
            }
        }
    }"#;
    let pick0 = extract_preferred_stream_url_with_host_index(mixed_hosts_json, 0).expect("pick0");
    let pick1 = extract_preferred_stream_url_with_host_index(mixed_hosts_json, 1).expect("pick1");
    assert!(!pick0.contains(".mcdn."), "must skip .mcdn. node: {pick0}");
    assert!(!pick1.contains(".mcdn."), "must skip .mcdn. node on rotation: {pick1}");
    assert_ne!(pick0, pick1, "should rotate across official CDN hosts");

    let only_mcdn_json = r#"{
        "data": {
            "playurl_info": {
                "playurl": {
                    "stream": [{
                        "format": [{
                            "format_name": "flv",
                            "codec": [{
                                "codec_name": "avc",
                                "base_url": "/live-bvc/room.flv?",
                                "url_info": [
                                    { "host": "https://xy123x456xy.mcdn.bilivideo.cn:486", "extra": "t=only" }
                                ]
                            }]
                        }]
                    }]
                }
            }
        }
    }"#;
    let fallback = extract_preferred_stream_url_with_host_index(only_mcdn_json, 0).expect("fallback");
    assert!(fallback.contains(".mcdn."), "should fallback to mcdn only when no official CDN exists");

    // 2. 两步画质协商与优雅降级
    assert_eq!(select_best_available_qn(10000, &[10000, 400, 250]), Some(10000));
    assert_eq!(select_best_available_qn(20000, &[10000, 400, 250]), Some(10000));
    assert_eq!(select_best_available_qn(400, &[10000, 250, 150]), Some(250));
    assert_eq!(select_best_available_qn(80, &[250, 400]), Some(400));
    assert_eq!(select_best_available_qn(10000, &[]), None);

    // 3. 进程级稳定 buvid3 兜底 Cookie 防 412
    assert_eq!(effective_bili_cookie(Some("SESSDATA=abc")), "SESSDATA=abc");
    let auto1 = effective_bili_cookie(None);
    let auto2 = effective_bili_cookie(Some("   "));
    assert!(auto1.starts_with("buvid3=") && auto1.ends_with("infoc"));
    assert_eq!(auto1, auto2);

    // 4. 非破坏性唯一录播文件创建（绝不截断覆盖已有同秒录播）
    let temp_dir = std::env::temp_dir().join(format!("biliclip_uniq_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).expect("create temp dir");
    let base_file = temp_dir.join("直播测试_20261212_120000.flv");
    std::fs::write(&base_file, b"EXISTING_RECORDING_BYTES").expect("seed existing file");

    let (p2, f2) = open_unique_recording_file(&base_file).expect("open unique _r2");
    drop(f2);
    let (p3, f3) = open_unique_recording_file(&base_file).expect("open unique _r3");
    drop(f3);
    assert_eq!(
        p2.file_name().and_then(|s| s.to_str()),
        Some("直播测试_20261212_120000_r2.flv")
    );
    assert_eq!(
        p3.file_name().and_then(|s| s.to_str()),
        Some("直播测试_20261212_120000_r3.flv")
    );
    assert_eq!(
        std::fs::read(&base_file).expect("read original"),
        b"EXISTING_RECORDING_BYTES",
        "existing recording file must never be truncated or overwritten"
    );

    let _ = std::fs::remove_dir_all(&temp_dir);
}
