use crate::core::danmaku_ass::{
    detect_sidecar_danmaku_xml, merge_ass_with_danmaku_sc, slice_danmaku_xml_file,
};
use crate::core::live_recorder::sanitize_filename_segment;
use crate::core::task_manager::TempDirGuard;
use crate::core::workspace_store::normalize_user_dir_path;
use crate::models::schema::{
    BurnInExportRequest, BurnInExportResult, ClipAsset, ExportVariantOutcome, HardwareEncoder,
    MultiVariantExportRequest, MultiVariantExportResult, TimeshiftClipRequest, TimeshiftClipResult,
};
use anyhow::{anyhow, bail, Context, Result};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

/// 按优先级解析可用 FFmpeg 二进制路径：`FFMPEG_PATH` 环境变量 -> 侧车目录 -> 本机已知路径 -> 系统 PATH。
pub fn resolve_ffmpeg_binary() -> PathBuf {
    if let Ok(env_path) = std::env::var("FFMPEG_PATH") {
        let p = PathBuf::from(env_path);
        if p.exists() {
            return p;
        }
    }

    let mut sidecar_candidates = vec![
        PathBuf::from("src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe"),
        PathBuf::from("binaries/ffmpeg-x86_64-pc-windows-msvc.exe"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join("ffmpeg-x86_64-pc-windows-msvc.exe"),
        PathBuf::from("D:/tools/AutomaticVideoStoryboarding/src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            sidecar_candidates.insert(0, exe_dir.join("ffmpeg.exe"));
            sidecar_candidates.insert(
                1,
                exe_dir
                    .join("binaries")
                    .join("ffmpeg-x86_64-pc-windows-msvc.exe"),
            );
        }
    }
    for candidate in sidecar_candidates {
        if candidate.exists() {
            return candidate;
        }
    }

    PathBuf::from("ffmpeg")
}

/// Windows 平台隐藏外部 CLI 子进程（如 FFmpeg）的黑色控制台弹窗。
pub fn configure_no_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

/// 自动探测本机可用的最佳 H.264 硬件编码器（NVENC -> QSV -> VideoToolbox -> libx264）。
pub async fn detect_hardware_encoder(ffmpeg_bin: &Path) -> HardwareEncoder {
    let mut cmd = Command::new(ffmpeg_bin);
    configure_no_window(&mut cmd);
    let output = cmd
        .args(["-hide_banner", "-encoders"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await;

    let Ok(out) = output else {
        return HardwareEncoder::Libx264;
    };
    let text = String::from_utf8_lossy(&out.stdout);

    let candidates = [
        (HardwareEncoder::H264Nvenc, "h264_nvenc"),
        (HardwareEncoder::H264Qsv, "h264_qsv"),
        (HardwareEncoder::H264Videotoolbox, "h264_videotoolbox"),
    ];

    for (enc, name) in candidates {
        if text.contains(name) && probe_encoder_usable(ffmpeg_bin, name).await {
            return enc;
        }
    }
    HardwareEncoder::Libx264
}

async fn probe_encoder_usable(ffmpeg_bin: &Path, encoder_name: &str) -> bool {
    let mut cmd = Command::new(ffmpeg_bin);
    configure_no_window(&mut cmd);
    let status = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.05",
            "-frames:v",
            "1",
            "-c:v",
            encoder_name,
            "-f",
            "null",
            "-",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
    matches!(status, Ok(s) if s.success())
}

/// 构造秒级无损粗剪 FFmpeg 参数列表（含 2ms 输入定位容差防止时间基量化跳过首帧）。
pub fn build_lossless_clip_args(
    input_path: &str,
    start_sec: f64,
    end_sec: f64,
    output_path: &str,
) -> Result<Vec<String>> {
    if end_sec <= start_sec {
        bail!("出点时间 ({end_sec:.3}s) 必须大于入点时间 ({start_sec:.3}s)");
    }
    let seek_sec = if start_sec > 0.0 {
        (start_sec - 0.002).max(0.0)
    } else {
        0.0
    };
    let duration_sec = (end_sec - start_sec).max(0.05);

    Ok(vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-ss".to_string(),
        format!("{seek_sec:.3}"),
        "-i".to_string(),
        input_path.to_string(),
        "-t".to_string(),
        format!("{duration_sec:.3}"),
        "-c".to_string(),
        "copy".to_string(),
        "-avoid_negative_ts".to_string(),
        "1".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        output_path.to_string(),
    ])
}

fn percent_encode_path_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(char::from(*byte));
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// 将 Windows/POSIX 路径转义为 FFmpeg `ass` 滤镜安全参数（处理 `\` 与盘符 `:`）。
pub fn escape_ffmpeg_filter_path(path: &Path) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    normalized.replace(':', "\\:").replace('\'', "\\'")
}

/// 执行无损粗剪切片导出，支持 `CancellationToken` 协作取消。
pub async fn run_lossless_clip(
    ffmpeg_bin: &Path,
    req: &TimeshiftClipRequest,
    clips_dir: &Path,
    local_server_url: &str,
    cancel: CancellationToken,
) -> Result<TimeshiftClipResult> {
    std::fs::create_dir_all(clips_dir)?;
    let short_id: String = uuid::Uuid::new_v4().simple().to_string().chars().take(6).collect();
    let clip_id = format!("clip-{short_id}");
    let title_slug = sanitize_filename_segment(&req.title, &clip_id);
    let file_name = format!("{title_slug}_{short_id}.mp4");
    let output_path = clips_dir.join(&file_name);
    let output_str = output_path.to_string_lossy().to_string();

    let args = build_lossless_clip_args(&req.input_path, req.start_sec, req.end_sec, &output_str)?;
    let preview = format!("ffmpeg {}", args.join(" "));

    run_cancellable_ffmpeg(ffmpeg_bin, &args, cancel)
        .await
        .with_context(|| format!("无损切片执行失败: {preview}"))?;

    let duration_sec = (req.end_sec - req.start_sec).max(0.05);
    let encoded_name = percent_encode_path_segment(&file_name);

    // 若源录播同目录存在伴随弹幕/SC XML，则同步按 [start_sec, end_sec] 精准裁切并归零时间戳带入字幕工作台
    let sliced_xml_path = if let Some(src_xml) = detect_sidecar_danmaku_xml(Path::new(&req.input_path)) {
        let dest_xml = clips_dir.join(format!("{title_slug}_{short_id}_danmaku.xml"));
        if slice_danmaku_xml_file(&src_xml, req.start_sec, req.end_sec, &dest_xml).is_ok() {
            Some(dest_xml.to_string_lossy().to_string())
        } else {
            None
        }
    } else {
        None
    };

    let clip = ClipAsset {
        clip_id,
        title: req.title.clone(),
        room_id: if req.room_id > 0 { Some(req.room_id) } else { None },
        video_path: output_str,
        stream_url: format!("{local_server_url}/clips/{encoded_name}"),
        duration_sec,
        width: 1920,
        height: 1080,
        fps: 60.0,
        has_subtitles: false,
        danmaku_xml_path: sliced_xml_path,
        created_at: chrono::Utc::now().to_rfc3339(),
    };

    Ok(TimeshiftClipResult {
        clip,
        ffmpeg_command_preview: preview,
    })
}

/// 执行 ASS 字幕硬压导出，自动探测编码器并保留原视频完整音轨（`-c:a copy`），临时字幕使用 RAII 自动清理。
pub async fn run_burn_in_export(
    ffmpeg_bin: &Path,
    req: &BurnInExportRequest,
    fonts_dir: Option<&Path>,
    cancel: CancellationToken,
) -> Result<BurnInExportResult> {
    let started = Instant::now();
    let temp_guard = TempDirGuard::create("burnin")?;
    let sub_path = temp_guard.path().join("subtitle.ass");

    // 写入 UTF-8 BOM 以确保 libass 与 Aegisub 中文识别稳定
    let content = if req.ass_content.starts_with('\u{feff}') {
        req.ass_content.clone()
    } else {
        format!("\u{feff}{}", req.ass_content)
    };
    std::fs::write(&sub_path, content.as_bytes())?;

    let encoder = match req.preferred_encoder {
        Some(pref) => pref,
        None => detect_hardware_encoder(ffmpeg_bin).await,
    };
    let quality = req.quality.unwrap_or(18).to_string();

    let escaped_sub = escape_ffmpeg_filter_path(&sub_path);
    let vf_arg = match fonts_dir {
        Some(dir) if dir.exists() => {
            let escaped_fonts = escape_ffmpeg_filter_path(dir);
            format!("ass='{escaped_sub}':fontsdir='{escaped_fonts}'")
        }
        _ => format!("ass='{escaped_sub}'"),
    };

    if let Some(parent) = Path::new(&req.output_video_path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let mut used_encoder = encoder;
    let first_args = build_burn_in_args(
        &req.input_video_path,
        &vf_arg,
        encoder,
        &quality,
        &req.output_video_path,
    );

    if let Err(primary_err) = run_cancellable_ffmpeg(ffmpeg_bin, &first_args, cancel.clone()).await {
        if encoder == HardwareEncoder::Libx264 || cancel.is_cancelled() {
            return Err(primary_err);
        }
        // 硬件编码不可用时自动优雅回退 libx264
        used_encoder = HardwareEncoder::Libx264;
        let fallback_args = build_burn_in_args(
            &req.input_video_path,
            &vf_arg,
            used_encoder,
            &quality,
            &req.output_video_path,
        );
        run_cancellable_ffmpeg(ffmpeg_bin, &fallback_args, cancel).await?;
    }

    let file_size_bytes = std::fs::metadata(&req.output_video_path)
        .map(|m| m.len())
        .unwrap_or(0);

    Ok(BurnInExportResult {
        output_video_path: req.output_video_path.clone(),
        encoder_used: used_encoder,
        file_size_bytes,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 批量导出多种视频配置方案（支持纯视频无损版、纯字幕版、带弹幕、带 SC、弹幕+SC 全量版同时一键生成）。
pub async fn run_multi_variant_export(
    ffmpeg_bin: &Path,
    req: &MultiVariantExportRequest,
    fonts_dir: Option<&Path>,
    cancel: CancellationToken,
) -> Result<MultiVariantExportResult> {
    if req.variants.is_empty() {
        bail!("请至少选择一种导出方案");
    }
    let total_started = Instant::now();
    let out_dir = normalize_user_dir_path(&req.output_dir)
        .ok_or_else(|| anyhow!("导出输出目录为空，请指定有效的文件夹路径"))?;
    std::fs::create_dir_all(&out_dir)?;

    let base_slug = sanitize_filename_segment(&req.base_name, "biliclip_export");
    let effective_xml = req
        .danmaku_xml_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| detect_sidecar_danmaku_xml(Path::new(&req.input_video_path)));

    let mut outcomes = Vec::with_capacity(req.variants.len());
    for variant in &req.variants {
        if cancel.is_cancelled() {
            bail!("多方案批量导出已被取消");
        }
        let var_started = Instant::now();
        let label_slug = sanitize_filename_segment(&variant.label, &variant.variant_id);
        let output_path = out_dir.join(format!("{base_slug}_{label_slug}.mp4"));
        let output_str = output_path.to_string_lossy().to_string();

        if !variant.include_subtitles && !variant.include_danmaku && !variant.include_sc {
            // 纯视频版：直接执行零画质损耗的 -c copy 转封装，秒级完成
            let copy_args = vec![
                "-y".to_string(),
                "-hide_banner".to_string(),
                "-loglevel".to_string(),
                "error".to_string(),
                "-i".to_string(),
                req.input_video_path.clone(),
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "0:a:0?".to_string(),
                "-c".to_string(),
                "copy".to_string(),
                "-movflags".to_string(),
                "+faststart".to_string(),
                output_str.clone(),
            ];
            run_cancellable_ffmpeg(ffmpeg_bin, &copy_args, cancel.clone()).await?;
            let file_size_bytes = std::fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0);
            outcomes.push(ExportVariantOutcome {
                variant_id: variant.variant_id.clone(),
                label: variant.label.clone(),
                output_video_path: output_str,
                encoder_used: "copy".to_string(),
                file_size_bytes,
                elapsed_ms: var_started.elapsed().as_millis() as u64,
            });
            continue;
        }

        let merged_ass = merge_ass_with_danmaku_sc(
            &req.ass_content,
            effective_xml.as_deref(),
            variant.include_subtitles,
            variant.include_danmaku,
            variant.include_sc,
            req.video_width,
            req.video_height,
        )?;
        let burn_req = BurnInExportRequest {
            input_video_path: req.input_video_path.clone(),
            ass_content: merged_ass,
            output_video_path: output_str,
            preferred_encoder: req.preferred_encoder,
            quality: req.quality,
        };
        let burn_res = run_burn_in_export(ffmpeg_bin, &burn_req, fonts_dir, cancel.clone()).await?;
        let encoder_name = serde_json::to_value(burn_res.encoder_used)
            .ok()
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_else(|| "libx264".to_string());
        outcomes.push(ExportVariantOutcome {
            variant_id: variant.variant_id.clone(),
            label: variant.label.clone(),
            output_video_path: burn_res.output_video_path,
            encoder_used: encoder_name,
            file_size_bytes: burn_res.file_size_bytes,
            elapsed_ms: burn_res.elapsed_ms,
        });
    }

    Ok(MultiVariantExportResult {
        outcomes,
        total_elapsed_ms: total_started.elapsed().as_millis() as u64,
    })
}

fn build_burn_in_args(
    input_video: &str,
    vf_arg: &str,
    encoder: HardwareEncoder,
    quality: &str,
    output_video: &str,
) -> Vec<String> {
    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        input_video.to_string(),
        "-vf".to_string(),
        vf_arg.to_string(),
    ];

    match encoder {
        HardwareEncoder::H264Nvenc => {
            args.extend(["-c:v", "h264_nvenc", "-cq", quality].map(String::from));
        }
        HardwareEncoder::H264Qsv => {
            args.extend(["-c:v", "h264_qsv", "-global_quality", quality].map(String::from));
        }
        HardwareEncoder::H264Videotoolbox => {
            args.extend(["-c:v", "h264_videotoolbox", "-q:v", quality].map(String::from));
        }
        HardwareEncoder::Libx264 => {
            args.extend(
                ["-c:v", "libx264", "-preset", "veryfast", "-crf", quality].map(String::from),
            );
        }
    }

    args.extend(["-c:a", "copy", output_video].map(String::from));
    args
}

async fn run_cancellable_ffmpeg(
    ffmpeg_bin: &Path,
    args: &[String],
    cancel: CancellationToken,
) -> Result<()> {
    let mut cmd = Command::new(ffmpeg_bin);
    configure_no_window(&mut cmd);
    let mut child = cmd
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("无法启动 FFmpeg: {}", ffmpeg_bin.display()))?;

    let mut stderr_pipe = child.stderr.take();

    tokio::select! {
        _ = cancel.cancelled() => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            Err(anyhow!("FFmpeg 任务已被用户取消"))
        }
        status_res = child.wait() => {
            let status = status_res?;
            if !status.success() {
                let mut err_buf = Vec::new();
                if let Some(pipe) = stderr_pipe.as_mut() {
                    let _ = pipe.read_to_end(&mut err_buf).await;
                }
                let stderr = String::from_utf8_lossy(&err_buf);
                bail!("FFmpeg 返回非零状态 ({status}): {}", stderr.trim());
            }
            Ok(())
        }
    }
}
