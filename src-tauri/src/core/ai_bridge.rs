use crate::models::schema::{
    AiTranscribeRequest, AiTranscribeResult, AiWorkerHealth, EnrollSpeakerRequest, EnrolledSpeaker,
    ImportModelPackRequest, VoiceprintModelPack,
};
use anyhow::{anyhow, Result};
use reqwest::Client;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

/// 从 `start_port` 开始顺序探测 `n, n+1, n+2, ...` 第一个未被占用的本地回环 TCP 端口（支持排除指定端口）。
pub fn find_next_available_port(
    start_port: u16,
    max_attempts: u16,
    exclude_port: Option<u16>,
) -> Option<u16> {
    for offset in 0..max_attempts {
        let Some(candidate) = start_port.checked_add(offset) else {
            break;
        };
        if exclude_port == Some(candidate) {
            continue;
        }
        if std::net::TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
            return Some(candidate);
        }
    }
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .ok()
        .and_then(|l| l.local_addr().ok().map(|a| a.port()))
}

/// 探测本机 `ai-worker` 目录及其 `.venv` Python 解释器（同时兼容源码开发与打包安装后的任意安装目录）。
pub fn resolve_ai_worker_runtime() -> Option<(PathBuf, PathBuf)> {
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(env_dir) = std::env::var("BILICLIP_AI_DIR") {
        if !env_dir.trim().is_empty() {
            candidate_dirs.push(PathBuf::from(env_dir));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidate_dirs.push(exe_dir.join("ai-worker"));
            candidate_dirs.push(exe_dir.join("resources").join("ai-worker"));
            candidate_dirs.push(exe_dir.join("_up_").join("ai-worker"));
        }
        for ancestor in exe.ancestors().take(6) {
            candidate_dirs.push(ancestor.join("ai-worker"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidate_dirs.push(cwd.join("ai-worker"));
        if let Some(parent) = cwd.parent() {
            candidate_dirs.push(parent.join("ai-worker"));
        }
    }
    // 打包安装至 Program Files / D:\BiliClip Studio 等任意目录时，回退探测编译期绑定的工作区 ai-worker 路径
    if let Some(repo_root) = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidate_dirs.push(repo_root.join("ai-worker"));
    }

    let env_python = std::env::var("BILICLIP_AI_PYTHON").ok().map(PathBuf::from);
    for dir in candidate_dirs {
        if !dir.join("biliclip_ai").join("server.py").is_file() {
            continue;
        }
        if let Some(py) = env_python.as_ref().filter(|p| p.is_file()) {
            return Some((py.clone(), dir));
        }
        #[cfg(target_os = "windows")]
        let venv_py = dir.join(".venv").join("Scripts").join("python.exe");
        #[cfg(not(target_os = "windows"))]
        let venv_py = dir.join(".venv").join("bin").join("python");
        if venv_py.is_file() {
            return Some((venv_py, dir));
        }
    }
    None
}

/// 若本地 AI Sidecar 尚未监听，则按 `preferred_port, +1, +2...` 顺延挑选可用端口自动拉起并动态更新客户端端点。
pub async fn ensure_ai_worker_sidecar(
    client: AiSidecarClient,
    preferred_port: u16,
    exclude_port: Option<u16>,
    work_root: Option<PathBuf>,
    cancel: CancellationToken,
) {
    // 若首选端口（且非本地媒体服务占用）已有健康的 BiliClip AI Sidecar，直接复用
    if exclude_port != Some(preferred_port) {
        client.set_endpoint(format!("http://127.0.0.1:{preferred_port}"));
        if client.health().await.is_ok() {
            return;
        }
    }
    let Some((python_bin, ai_dir)) = resolve_ai_worker_runtime() else {
        return;
    };
    let Some(chosen_port) = find_next_available_port(preferred_port, 64, exclude_port) else {
        return;
    };
    client.set_endpoint(format!("http://127.0.0.1:{chosen_port}"));

    let stderr_stdio = work_root
        .as_ref()
        .and_then(|dir| {
            let _ = std::fs::create_dir_all(dir);
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("ai-worker.log"))
                .ok()
        })
        .map(Stdio::from)
        .unwrap_or_else(Stdio::null);

    let mut cmd = Command::new(&python_bin);
    cmd.args(["-m", "biliclip_ai.server"])
        .current_dir(&ai_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONPATH", &ai_dir)
        .env("BILICLIP_AI_PORT", chosen_port.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr_stdio)
        .kill_on_drop(true);
    if let Some(root) = work_root.as_ref() {
        cmd.env("BILICLIP_MODELS_DIR", root.join("models"));
        cmd.env("BILICLIP_DATA_DIR", root.join("data"));
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let Ok(mut child) = cmd.spawn() else {
        return;
    };

    tokio::select! {
        _ = cancel.cancelled() => {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        _ = child.wait() => {}
    }
}

/// Rust 后端访问本地 Python FastAPI AI Sidecar 的轻量 HTTP 桥接客户端（支持动态端口更新）。
#[derive(Clone)]
pub struct AiSidecarClient {
    client: Client,
    endpoint: Arc<Mutex<String>>,
}

impl AiSidecarClient {
    /// 创建绑定指定本地端点的 Sidecar 客户端（禁用系统代理避免本地回环被 Clash 等工具劫持，超时 600s）。
    pub fn new(endpoint: impl Into<String>) -> Self {
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(600))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            client,
            endpoint: Arc::new(Mutex::new(endpoint.into().trim_end_matches('/').to_string())),
        }
    }

    /// 动态更新实际绑定的 AI Sidecar 端点（端口冲突自动顺延至 `n+1, n+2...` 后调用）。
    pub fn set_endpoint(&self, endpoint: impl Into<String>) {
        if let Ok(mut guard) = self.endpoint.lock() {
            *guard = endpoint.into().trim_end_matches('/').to_string();
        }
    }

    /// 返回当前端点地址。
    pub fn endpoint(&self) -> String {
        self.endpoint
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "http://127.0.0.1:18421".to_string())
    }

    /// 查询 AI Sidecar 健康状态与显存占用。
    pub async fn health(&self) -> Result<AiWorkerHealth> {
        let url = format!("{}/health", self.endpoint());
        let resp = self.client.get(url).send().await?.error_for_status()?;
        Ok(resp.json::<AiWorkerHealth>().await?)
    }

    /// 列出所有声纹模型包（包含内置 `preset_asoul` 与已导入第三方包）。
    pub async fn list_models(&self) -> Result<Vec<VoiceprintModelPack>> {
        let url = format!("{}/api/v1/models", self.endpoint());
        let resp = self.client.get(url).send().await?.error_for_status()?;
        Ok(resp.json::<Vec<VoiceprintModelPack>>().await?)
    }

    /// 导入第三方 `.zip` 声纹模型包。
    pub async fn import_model_pack(
        &self,
        req: &ImportModelPackRequest,
    ) -> Result<VoiceprintModelPack> {
        let url = format!("{}/api/v1/models/import", self.endpoint());
        let resp = self.client.post(url).json(req).send().await?;
        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("导入声纹模型包失败: {body}"));
        }
        Ok(resp.json::<VoiceprintModelPack>().await?)
    }

    /// 查询本地 SQLite 已注册的自定义主播声纹列表。
    pub async fn list_enrolled_speakers(&self) -> Result<Vec<EnrolledSpeaker>> {
        let url = format!("{}/api/v1/speakers", self.endpoint());
        let resp = self.client.get(url).send().await?.error_for_status()?;
        Ok(resp.json::<Vec<EnrolledSpeaker>>().await?)
    }

    /// 提交 10~30 秒纯净干声样本提取特征向量并存入 SQLite。
    pub async fn enroll_speaker(&self, req: &EnrollSpeakerRequest) -> Result<EnrolledSpeaker> {
        let url = format!("{}/api/v1/speakers/enroll", self.endpoint());
        let resp = self.client.post(url).json(req).send().await?;
        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("录入自定义声纹失败: {body}"));
        }
        Ok(resp.json::<EnrolledSpeaker>().await?)
    }

    /// 删除指定自定义主播声纹记录。
    pub async fn delete_speaker(&self, speaker_id: &str) -> Result<()> {
        let url = format!("{}/api/v1/speakers/{speaker_id}", self.endpoint());
        let resp = self.client.delete(url).send().await?;
        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("删除自定义声纹失败: {body}"));
        }
        Ok(())
    }

    /// 触发四阶段 AI 字幕与声纹识别流水线。
    pub async fn run_transcribe(&self, req: &AiTranscribeRequest) -> Result<AiTranscribeResult> {
        let url = format!("{}/api/v1/transcribe", self.endpoint());
        let resp = self.client.post(url).json(req).send().await?;
        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("AI 字幕推理失败: {body}"));
        }
        Ok(resp.json::<AiTranscribeResult>().await?)
    }
}
