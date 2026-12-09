use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

/// 全局异步长任务取消管理器：负责注册、单个取消以及窗口关闭/退出时全量 `cancel_all()`。
#[derive(Clone, Default)]
pub struct TaskManager {
    tokens: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl TaskManager {
    /// 创建空的任务管理器。
    pub fn new() -> Self {
        Self::default()
    }

    /// 为指定任务 ID 注册并返回可协作取消的 `CancellationToken`。
    pub fn register(&self, task_id: impl Into<String>) -> CancellationToken {
        let token = CancellationToken::new();
        if let Ok(mut guard) = self.tokens.lock() {
            guard.insert(task_id.into(), token.clone());
        }
        token
    }

    /// 取消指定任务并将其从活跃表移除，返回是否命中活跃任务。
    pub fn cancel(&self, task_id: &str) -> bool {
        if let Ok(mut guard) = self.tokens.lock() {
            if let Some(token) = guard.remove(task_id) {
                token.cancel();
                return true;
            }
        }
        false
    }

    /// 任务正常结束后移除记录，避免内存泄漏。
    pub fn complete(&self, task_id: &str) {
        if let Ok(mut guard) = self.tokens.lock() {
            guard.remove(task_id);
        }
    }

    /// 窗口关闭或应用退出时取消全部仍在运行的长任务。
    pub fn cancel_all(&self) -> usize {
        if let Ok(mut guard) = self.tokens.lock() {
            let count = guard.len();
            for (_, token) in guard.drain() {
                token.cancel();
            }
            return count;
        }
        0
    }

    /// 返回当前仍在注册表中的活跃任务数量。
    pub fn active_count(&self) -> usize {
        self.tokens.lock().map(|g| g.len()).unwrap_or(0)
    }
}

/// RAII 临时工作目录守卫：无论任务成功、报错还是被取消，离开作用域即自动删除临时目录保证零残留。
pub struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    /// 在系统临时目录或指定父目录下创建唯一临时工作目录。
    pub fn create(prefix: &str) -> anyhow::Result<Self> {
        let unique = uuid::Uuid::new_v4();
        let path = std::env::temp_dir().join(format!("biliclip-{prefix}-{unique}"));
        std::fs::create_dir_all(&path)?;
        Ok(Self { path })
    }

    /// 获取临时目录路径引用。
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if self.path.exists() {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}
