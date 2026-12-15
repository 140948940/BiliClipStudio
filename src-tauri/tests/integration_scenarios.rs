use axum::body::Body;
use axum::http::{Request, StatusCode};
use biliclip_studio_lib::core::ffmpeg::{
    resolve_ffmpeg_binary, run_burn_in_export, run_lossless_clip,
};
use biliclip_studio_lib::core::live_recorder::write_timeshift_m3u8;
use biliclip_studio_lib::core::local_server::{
    build_local_router, default_system_font_dirs, LocalServerState,
};
use biliclip_studio_lib::core::task_manager::{TaskManager, TempDirGuard};
use biliclip_studio_lib::models::schema::{
    BurnInExportRequest, HardwareEncoder, SystemFontItem, TimeshiftClipRequest,
};
use http_body_util::BodyExt;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

fn emit_rust_report(project_id: &str, payload: serde_json::Value) {
    if std::env::var("VERIFY_RUN_ID").is_err() {
        return;
    }
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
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

/// 合成真实 4 秒含高对比度画面与正弦音轨的测试 MP4（供无损切片与 ASS 硬压集成验证）。
fn synthesize_test_mp4(ffmpeg_bin: &Path, output_mp4: &Path) {
    let status = Command::new(ffmpeg_bin)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x121316:s=640x360:r=30:d=4",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100:duration=4",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-g",
            "30",
            "-c:a",
            "aac",
            "-shortest",
            output_mp4.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("synthesize test mp4 via ffmpeg");
    assert!(status.success(), "ffmpeg 合成测试视频失败");
}

#[tokio::test]
async fn scn_live_003_ass_002_eng_001_and_flow_001_end_to_end() {
    let ffmpeg_bin = resolve_ffmpeg_binary();
    let work_guard = TempDirGuard::create("rust-int").expect("create temp workspace");
    let work_dir = work_guard.path().to_path_buf();

    let hls_root = work_dir.join("hls");
    let clips_root = work_dir.join("clips");
    let room_hls_dir = hls_root.join("22625025");
    write_timeshift_m3u8(&room_hls_dir, &["seg_00001.m4s".to_string()], 2).expect("write m3u8");
    std::fs::write(room_hls_dir.join("seg_00001.m4s"), b"FTYP_SIMULATED_FMP4_BYTES")
        .expect("write m4s");

    // 创建自定义字体夹具 + 系统字体目录
    let custom_fonts_dir = work_dir.join("fonts");
    std::fs::create_dir_all(&custom_fonts_dir).expect("mkdir fonts");
    std::fs::write(custom_fonts_dir.join("BiliClipTestFont.ttf"), b"TTF_FAKE_BYTES")
        .expect("write test font");
    let mut font_dirs = vec![custom_fonts_dir.clone()];
    font_dirs.extend(default_system_font_dirs());

    let recordings_root = work_dir.join("recordings");
    let state = Arc::new(LocalServerState::new(
        "http://127.0.0.1:18420".to_string(),
        hls_root.clone(),
        clips_root.clone(),
        recordings_root,
        font_dirs,
    ));
    let router = build_local_router(state);

    // 1. 验证 axum HLS 时移服务（SCN-LIVE-003 检查点 1）
    let m3u8_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/hls/22625025/index.m3u8")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("m3u8 resp");
    assert_eq!(m3u8_resp.status(), StatusCode::OK);
    let m3u8_body = m3u8_resp.into_body().collect().await.expect("body").to_bytes();
    let m3u8_text = String::from_utf8(m3u8_body.to_vec()).expect("utf8");
    assert!(m3u8_text.contains("#EXTM3U"));
    assert!(m3u8_text.contains("seg_00001.m4s"));

    let seg_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/hls/22625025/seg_00001.m4s")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("seg resp");
    assert_eq!(seg_resp.status(), StatusCode::OK);

    // 2. 合成真实 MP4 并执行秒级无损粗剪（SCN-LIVE-003 检查点 2）
    let source_mp4 = work_dir.join("source_live.mp4");
    synthesize_test_mp4(&ffmpeg_bin, &source_mp4);

    let clip_req = TimeshiftClipRequest {
        room_id: 22625025,
        input_path: source_mp4.to_string_lossy().to_string(),
        start_sec: 1.0,
        end_sec: 3.0,
        title: "高能切片测试".to_string(),
        output_dir: None,
    };
    let clip_res = run_lossless_clip(
        &ffmpeg_bin,
        &clip_req,
        &clips_root,
        "http://127.0.0.1:18420",
        CancellationToken::new(),
    )
    .await
    .expect("lossless clip export");
    assert!(clip_res.ffmpeg_command_preview.contains("-c copy"));
    assert!(clip_res.ffmpeg_command_preview.contains("-avoid_negative_ts 1"));
    assert!(Path::new(&clip_res.clip.video_path).is_file());
    assert!(std::fs::metadata(&clip_res.clip.video_path).expect("meta").len() > 1000);

    // 3. 验证 axum 系统字体扫描与路径穿越阻断（SCN-ASS-002 检查点 1）
    let fonts_resp = router
        .clone()
        .oneshot(Request::builder().uri("/api/fonts").body(Body::empty()).expect("req"))
        .await
        .expect("fonts resp");
    assert_eq!(fonts_resp.status(), StatusCode::OK);
    let fonts_bytes = fonts_resp.into_body().collect().await.expect("body").to_bytes();
    let fonts: Vec<SystemFontItem> = serde_json::from_slice(&fonts_bytes).expect("parse fonts");
    assert!(!fonts.is_empty());
    assert!(fonts.iter().any(|f| f.file_name == "BiliClipTestFont.ttf"));

    let font_file_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/fonts/BiliClipTestFont.ttf")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("font file resp");
    assert_eq!(font_file_resp.status(), StatusCode::OK);

    let traversal_resp = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/fonts/..%2F..%2Fsecret.ttf")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("traversal resp");
    assert_eq!(traversal_resp.status(), StatusCode::BAD_REQUEST);

    // 4. 验证 FFmpeg ASS 硬压成片导出（SCN-ASS-002 检查点 2）
    let ass_content = "\u{feff}[Script Info]\nTitle: BurnIn Test\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Ava_Main,Arial,28,&H00E2C89A,&H00FFFFFF,&H00161312,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,2,20,20,20,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.20,0:00:01.80,Ava_Main,向晚,0,0,0,,BiliClip Studio BurnIn OK\n";
    let burned_mp4 = work_dir.join("burned_output.mp4");
    let burn_req = BurnInExportRequest {
        input_video_path: clip_res.clip.video_path.clone(),
        ass_content: ass_content.to_string(),
        output_video_path: burned_mp4.to_string_lossy().to_string(),
        preferred_encoder: Some(HardwareEncoder::Libx264),
        quality: Some(22),
    };
    let burn_res = run_burn_in_export(
        &ffmpeg_bin,
        &burn_req,
        Some(&custom_fonts_dir),
        CancellationToken::new(),
    )
    .await
    .expect("burn-in export");
    assert!(burned_mp4.is_file());
    assert!(burn_res.file_size_bytes > 1000);

    // 5. 验证工程红线：TaskManager::cancel_all + TempDirGuard RAII 零残留（SCN-ENG-001）
    let manager = TaskManager::new();
    let t1 = manager.register("job-record-1");
    let t2 = manager.register("job-export-2");
    assert_eq!(manager.active_count(), 2);
    let cancelled = manager.cancel_all();
    assert_eq!(cancelled, 2);
    assert!(t1.is_cancelled());
    assert!(t2.is_cancelled());
    assert_eq!(manager.active_count(), 0);

    let ephemeral_path = {
        let guard = TempDirGuard::create("ephemeral-check").expect("ephemeral guard");
        let p = guard.path().to_path_buf();
        std::fs::write(p.join("temp.ass"), b"temp").expect("write temp");
        assert!(p.exists());
        p
    };
    assert!(!ephemeral_path.exists(), "TempDirGuard 退出作用域后仍有临时目录残留");

    drop(work_guard);
    assert!(!work_dir.exists(), "主集成临时工作目录应被自动清理");

    emit_rust_report(
        "rust-integration",
        serde_json::json!({
            "cases": [
                {
                    "scenarioId": "SCN-LIVE-003",
                    "caseKey": "timeshift-axum-and-lossless-clip",
                    "kind": "behavior",
                    "status": "passed",
                    "passedChecks": ["axum-hls-timeshift-served", "ffmpeg-lossless-clip-exported"]
                },
                {
                    "scenarioId": "SCN-ASS-002",
                    "caseKey": "axum-fonts-and-ffmpeg-burn-in",
                    "kind": "behavior",
                    "status": "passed",
                    "passedChecks": ["axum-fonts-api-and-security", "ffmpeg-burn-in-export-succeeds"]
                },
                {
                    "scenarioId": "SCN-ENG-001",
                    "caseKey": "rust-task-cancel-and-raii-cleanup",
                    "kind": "engineering",
                    "status": "passed",
                    "passedChecks": ["task-manager-cancel-and-tempdir-cleanup"]
                }
            ],
            "flows": [
                {
                    "flowId": "FLOW-BILICLIP-001",
                    "status": "passed"
                }
            ]
        }),
    );
}
