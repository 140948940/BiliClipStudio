use crate::models::schema::AiModelAssetStatus;
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use reqwest::Client;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

/// 单个可下载模型文件的元信息。
#[derive(Debug, Clone)]
pub struct ModelFileEntry {
    pub repo_file: &'static str,
    pub local_rel_path: &'static str,
}

/// 可在应用内一键下载的 AI / 声纹模型目录项定义。
#[derive(Debug, Clone)]
pub struct ModelCatalogItem {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    pub description: &'static str,
    pub size_hint_mb: u32,
    pub required: bool,
    pub repo_id: &'static str,
    pub subdir: &'static str,
    pub primary_file: &'static str,
    pub files: &'static [ModelFileEntry],
}

/// 运行中模型下载的实时进度快照。
#[derive(Debug, Clone, Default)]
pub struct ModelDownloadRuntime {
    pub downloading: bool,
    pub progress_percent: f64,
    pub downloaded_mb: f64,
    pub total_mb: f64,
    pub error: Option<String>,
    pub task_id: Option<String>,
}

const QWEN3_ASR_FILES: &[ModelFileEntry] = &[
    ModelFileEntry { repo_file: "config.json", local_rel_path: "config.json" },
    ModelFileEntry { repo_file: "generation_config.json", local_rel_path: "generation_config.json" },
    ModelFileEntry { repo_file: "preprocessor_config.json", local_rel_path: "preprocessor_config.json" },
    ModelFileEntry { repo_file: "tokenizer_config.json", local_rel_path: "tokenizer_config.json" },
    ModelFileEntry { repo_file: "chat_template.json", local_rel_path: "chat_template.json" },
    ModelFileEntry { repo_file: "vocab.json", local_rel_path: "vocab.json" },
    ModelFileEntry { repo_file: "merges.txt", local_rel_path: "merges.txt" },
    ModelFileEntry { repo_file: "model.safetensors", local_rel_path: "model.safetensors" },
];

const QWEN3_ALIGNER_FILES: &[ModelFileEntry] = &[
    ModelFileEntry { repo_file: "config.json", local_rel_path: "config.json" },
    ModelFileEntry { repo_file: "generation_config.json", local_rel_path: "generation_config.json" },
    ModelFileEntry { repo_file: "preprocessor_config.json", local_rel_path: "preprocessor_config.json" },
    ModelFileEntry { repo_file: "tokenizer_config.json", local_rel_path: "tokenizer_config.json" },
    ModelFileEntry { repo_file: "chat_template.json", local_rel_path: "chat_template.json" },
    ModelFileEntry { repo_file: "vocab.json", local_rel_path: "vocab.json" },
    ModelFileEntry { repo_file: "merges.txt", local_rel_path: "merges.txt" },
    ModelFileEntry { repo_file: "model.safetensors", local_rel_path: "model.safetensors" },
];

const CAMPPLUS_FILES: &[ModelFileEntry] = &[ModelFileEntry {
    repo_file: "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
    local_rel_path: "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
}];

const WESPEAKER_FILES: &[ModelFileEntry] = &[ModelFileEntry {
    repo_file: "wespeaker_zh_cnceleb_resnet34_LM.onnx",
    local_rel_path: "wespeaker_zh_cnceleb_resnet34_LM.onnx",
}];

const WHISPER_BASE_FILES: &[ModelFileEntry] = &[
    ModelFileEntry { repo_file: "config.json", local_rel_path: "config.json" },
    ModelFileEntry { repo_file: "tokenizer.json", local_rel_path: "tokenizer.json" },
    ModelFileEntry { repo_file: "vocabulary.txt", local_rel_path: "vocabulary.txt" },
    ModelFileEntry { repo_file: "model.bin", local_rel_path: "model.bin" },
];

/// 内置可下载模型总目录（支持国内 hf-mirror 加速镜像与官方 HuggingFace 切换）。
pub fn model_catalog() -> &'static [ModelCatalogItem] {
    &[
        ModelCatalogItem {
            id: "qwen3_asr_0.6b",
            name: "Qwen3-ASR-0.6B（主语音识别模型）",
            category: "asr",
            description: "高精度中文直播语音转写与自然标点断句（支持 CUDA GPU 加速）",
            size_hint_mb: 1880,
            required: true,
            repo_id: "Qwen/Qwen3-ASR-0.6B",
            subdir: "qwen3_asr_0.6b",
            primary_file: "model.safetensors",
            files: QWEN3_ASR_FILES,
        },
        ModelCatalogItem {
            id: "qwen3_forced_aligner_0.6b",
            name: "Qwen3-ForcedAligner-0.6B（词级时间轴对齐）",
            category: "asr",
            description: "与 Qwen3-ASR 协同实现毫秒级字词时间轴精准卡轴",
            size_hint_mb: 1840,
            required: true,
            repo_id: "Qwen/Qwen3-ForcedAligner-0.6B",
            subdir: "qwen3_forced_aligner_0.6b",
            primary_file: "model.safetensors",
            files: QWEN3_ALIGNER_FILES,
        },
        ModelCatalogItem {
            id: "voiceprint_campplus",
            name: "CAM++ 192 维中文声纹提取器 (ONNX)",
            category: "voiceprint",
            description: "用于自动区分不同说话人（声纹聚类）以及匹配本地 SQLite 录入的主播干声",
            size_hint_mb: 28,
            required: true,
            repo_id: "csukuangfj/speaker-embedding-models",
            subdir: "preset_asoul",
            primary_file: "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
            files: CAMPPLUS_FILES,
        },
        ModelCatalogItem {
            id: "voiceprint_wespeaker",
            name: "WeSpeaker ResNet34-LM 256 维声纹提取器 (ONNX)",
            category: "voiceprint",
            description: "与 CAM++ 融合为 448 维双模型声纹特征，提升多人叠麦区分度",
            size_hint_mb: 27,
            required: true,
            repo_id: "csukuangfj/speaker-embedding-models",
            subdir: "preset_asoul",
            primary_file: "wespeaker_zh_cnceleb_resnet34_LM.onnx",
            files: WESPEAKER_FILES,
        },
        ModelCatalogItem {
            id: "asr_whisper_base",
            name: "Faster-Whisper Base（轻量 CPU 备选识别）",
            category: "asr",
            description: "无独立显卡或低显存设备下的轻量级离线回退语音识别模型",
            size_hint_mb: 145,
            required: false,
            repo_id: "Systran/faster-whisper-base",
            subdir: "asr_whisper_base",
            primary_file: "model.bin",
            files: WHISPER_BASE_FILES,
        },
    ]
}

/// 根据镜像源标识构造单个模型文件的直链 URL。
pub fn build_model_file_url(repo_id: &str, repo_file: &str, mirror: &str) -> String {
    let host = if mirror.eq_ignore_ascii_case("huggingface") {
        "https://huggingface.co"
    } else {
        "https://hf-mirror.com"
    };
    format!("{host}/{repo_id}/resolve/main/{repo_file}")
}

/// 探测指定模型是否已就绪（优先检测用户持久化 `primary_models_dir`，其次兼容检测开发/内置 `fallback_models_dir`）。
pub fn inspect_model_assets(
    primary_models_dir: &Path,
    fallback_models_dir: Option<&Path>,
    runtime_map: &Arc<Mutex<HashMap<String, ModelDownloadRuntime>>>,
) -> Vec<AiModelAssetStatus> {
    let states = runtime_map.lock().ok().map(|g| g.clone()).unwrap_or_default();
    let mut out = Vec::new();
    for item in model_catalog() {
        let primary_path = primary_models_dir.join(item.subdir).join(item.primary_file);
        let fallback_path = fallback_models_dir
            .map(|d| d.join(item.subdir).join(item.primary_file))
            .filter(|p| p.is_file());

        let (installed, resolved_dir) = if primary_path.is_file() {
            (true, primary_models_dir.join(item.subdir))
        } else if let Some(fb) = fallback_path {
            (
                true,
                fb.parent()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| primary_models_dir.join(item.subdir)),
            )
        } else {
            (false, primary_models_dir.join(item.subdir))
        };

        let rt = states.get(item.id).cloned().unwrap_or_default();
        out.push(AiModelAssetStatus {
            id: item.id.to_string(),
            name: item.name.to_string(),
            category: item.category.to_string(),
            description: item.description.to_string(),
            size_hint_mb: item.size_hint_mb,
            required: item.required,
            installed,
            local_path: resolved_dir.to_string_lossy().to_string(),
            downloading: rt.downloading,
            progress_percent: if installed && !rt.downloading {
                100.0
            } else {
                rt.progress_percent
            },
            downloaded_mb: rt.downloaded_mb,
            total_mb: if rt.total_mb > 0.0 {
                rt.total_mb
            } else {
                f64::from(item.size_hint_mb)
            },
            error: rt.error,
        });
    }
    out
}

/// 当用户目录尚无 `preset_asoul` 元数据时，自动复制或初始化 `manifest.json` 以便热加载声纹包。
pub fn ensure_preset_asoul_manifest(primary_models_dir: &Path, fallback_models_dir: Option<&Path>) {
    let target_dir = primary_models_dir.join("preset_asoul");
    let _ = std::fs::create_dir_all(&target_dir);
    for file in ["manifest.json", "default_styles.json"] {
        let dst = target_dir.join(file);
        if dst.is_file() {
            continue;
        }
        if let Some(fb_dir) = fallback_models_dir {
            let src = fb_dir.join("preset_asoul").join(file);
            if src.is_file() {
                let _ = std::fs::copy(&src, &dst);
            }
        }
    }
}

/// 异步流式下载指定模型资产至 `primary_models_dir/<subdir>`（支持实时字节进度、原子落盘与取消清理）。
pub async fn download_model_asset(
    client: &Client,
    asset_id: &str,
    primary_models_dir: &Path,
    fallback_models_dir: Option<&Path>,
    mirror: &str,
    runtime_map: Arc<Mutex<HashMap<String, ModelDownloadRuntime>>>,
    cancel: CancellationToken,
) -> Result<()> {
    let item = model_catalog()
        .iter()
        .find(|m| m.id == asset_id)
        .ok_or_else(|| anyhow!("未知的模型资产 ID: {asset_id}"))?;

    let target_dir = primary_models_dir.join(item.subdir);
    tokio::fs::create_dir_all(&target_dir).await?;
    if item.subdir == "preset_asoul" {
        ensure_preset_asoul_manifest(primary_models_dir, fallback_models_dir);
    }

    let mut cumulative_done: u64 = 0;
    let estimated_total_bytes = u64::from(item.size_hint_mb) * 1024 * 1024;

    for (idx, file_entry) in item.files.iter().enumerate() {
        if cancel.is_cancelled() {
            anyhow::bail!("模型下载已取消");
        }
        let final_path = target_dir.join(file_entry.local_rel_path);
        let part_path = final_path.with_extension("part");
        let url = build_model_file_url(item.repo_id, file_entry.repo_file, mirror);

        let resp = client
            .get(&url)
            .header("User-Agent", "BiliClipStudio/0.1")
            .send()
            .await
            .map_err(|e| anyhow!("连接下载源失败 ({url}): {e}"))?;

        if !resp.status().is_success() {
            anyhow::bail!("下载源返回 HTTP {} ({})", resp.status(), file_entry.repo_file);
        }

        let file_total = resp.content_length().unwrap_or(0);
        let effective_total = estimated_total_bytes
            .max(cumulative_done.saturating_add(file_total))
            .max(1);

        let mut out_file = tokio::fs::File::create(&part_path).await?;
        let mut stream = resp.bytes_stream();
        let mut last_report = std::time::Instant::now();

        while let Some(chunk_res) = tokio::select! {
            _ = cancel.cancelled() => {
                drop(out_file);
                let _ = tokio::fs::remove_file(&part_path).await;
                anyhow::bail!("模型下载已取消");
            }
            next = stream.next() => next,
        } {
            let chunk = chunk_res.map_err(|e| anyhow!("读取下载流失败: {e}"))?;
            out_file.write_all(&chunk).await?;
            cumulative_done = cumulative_done.saturating_add(chunk.len() as u64);

            if last_report.elapsed() >= std::time::Duration::from_millis(120) {
                last_report = std::time::Instant::now();
                let pct = ((cumulative_done as f64 / effective_total as f64) * 100.0).clamp(0.0, 99.5);
                if let Ok(mut guard) = runtime_map.lock() {
                    let entry = guard.entry(asset_id.to_string()).or_default();
                    entry.downloading = true;
                    entry.progress_percent = (pct * 10.0).round() / 10.0;
                    entry.downloaded_mb = ((cumulative_done as f64) / (1024.0 * 1024.0) * 10.0).round() / 10.0;
                    entry.total_mb = ((effective_total as f64) / (1024.0 * 1024.0) * 10.0).round() / 10.0;
                    entry.error = None;
                }
            }
        }

        out_file.flush().await?;
        drop(out_file);
        if final_path.exists() {
            let _ = tokio::fs::remove_file(&final_path).await;
        }
        tokio::fs::rename(&part_path, &final_path).await?;

        let step_pct = (((idx + 1) as f64 / item.files.len() as f64) * 100.0).min(99.8);
        if let Ok(mut guard) = runtime_map.lock() {
            let entry = guard.entry(asset_id.to_string()).or_default();
            entry.progress_percent = entry.progress_percent.max((step_pct * 10.0).round() / 10.0);
            entry.downloaded_mb = ((cumulative_done as f64) / (1024.0 * 1024.0) * 10.0).round() / 10.0;
        }
    }

    if let Ok(mut guard) = runtime_map.lock() {
        let entry = guard.entry(asset_id.to_string()).or_default();
        entry.downloading = false;
        entry.progress_percent = 100.0;
        entry.error = None;
        entry.task_id = None;
    }
    Ok(())
}

/// 删除用户目录中已下载的单个模型文件（释放磁盘空间）。
pub fn delete_model_asset(asset_id: &str, primary_models_dir: &Path) -> Result<()> {
    let item = model_catalog()
        .iter()
        .find(|m| m.id == asset_id)
        .ok_or_else(|| anyhow!("未知的模型资产 ID: {asset_id}"))?;
    let target_dir = primary_models_dir.join(item.subdir);
    for file_entry in item.files {
        let p = target_dir.join(file_entry.local_rel_path);
        if p.is_file() {
            let _ = std::fs::remove_file(&p);
        }
        let part = p.with_extension("part");
        if part.is_file() {
            let _ = std::fs::remove_file(&part);
        }
    }
    Ok(())
}
