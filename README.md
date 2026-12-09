# BiliClip Studio

**BiliClip Studio** 是一款跨平台（面向 Windows 深度优化）的 **Bilibili 直播录播、实时时移无损切片、AI 语音识别/声纹字幕与 Aegisub (ASS v4+) 实时预览硬压桌面工作台**。

基于 **Tauri v2 + Rust (`tokio` / `axum`) + React 18 / TypeScript + Python FastAPI AI Sidecar (PyTorch CUDA / ONNX Runtime)** 三端分离架构构建，专为高频剪辑、烤肉/切片组与直播二次创作打造。

---

## 核心功能

### 1. 直播监控与实时时移切片台
- **双协议拉流与多房间并行后台录制**：同时兼容 B 站 `http_stream (FLV)` 与纯 `http_hls (fMP4 / TS)` 房间，支持同时监控并后台录制多个直播间，切换房间或切换至字幕工作台时录制持续不中断。
- **FLV 时间戳修复与自动分段**：内置纯 Rust 流式 `FlvTimestampRepairer`，自动修正网络抖动引起的时间戳回退/大跳变，推流编码参数变更时无损分段，并同步录制 B 站实时弹幕 XML 与高能密度曲线。
- **2s GOP 本地时移回看与秒级无损切片**：每路录制独立会话目录，配合自定义暗色播控条自由暂停/回拖历史画面（不自动回弹）；自由设定入/出点并通过 FFmpeg `-c copy` 秒级导出无损 MP4 切片（自动按主播名建目录命名）。
- **B 站账号登录解锁原画画质**：支持 App 扫码与 Cookie 登录，可选原画（`10000`）/ 4K / 蓝光 1080P / 超清 / 高清 / 流畅画质；登录凭证在 Windows 上通过原生 **DPAPI (`CryptProtectData`)** 加密存储于 `bili_auth.dat`，不落盘任何明文 Cookie。

### 2. AI 字幕与 Aegisub (ASS v4+) 工作台
- **四阶段本地 AI 字幕管线**：人声频段分离 → **Qwen3-ASR-0.6B + Qwen3-ForcedAligner-0.6B**（支持 CUDA GPU 加速与词级时间戳精准卡轴，无独显可回退 Faster-Whisper） → **CAM++ 192d + WeSpeaker ResNet34-LM 256d** 448 维双模型声纹聚类/匹配 → 双人叠麦防遮挡上下分轨。
- **本机全字体扫描与所见即所得 ASS 预览**：纯 Rust SFNT/TTC `name` 表扫描本机系统与用户级全部字体，自动通过本地服务注入 `@font-face`，支持无背景透明实心描边 + 硬阴影 1:1 对齐 Aegisub / libass 渲染效果；拾色器与滑块支持 60fps 节流实时预览。
- **高效字幕精修工具**：
  - Aegisub 风格内联编辑表 + 音频波形/弹幕高能联动时间轴 + 原始 ASS 标签编辑器 + 完整 `Ctrl+Z` / `Ctrl+Shift+Z` 撤销重做栈；
  - 说话人样式**自动持久化保存**，支持随时新增、删除自定义角色样式；
  - 支持**多选 / 一键全选**说话人批量统一改角色，以及字幕正文**普通批量替换 / 正则表达式替换**（支持 `$1` 捕获组）；
  - 导入本地视频（MP4/MKV/FLV/MOV 等）流畅预览，一键导出标准 UTF-8 BOM `.ass` 文件或调用 **NVENC / QSV / VideoToolbox / libx264** 硬件加速硬压成片。

### 3. 软件内 AI 模型下载中心与声纹库
- **免命令行一键下载模型**：内置 Rust 异步流式下载器，支持 **国内加速镜像 (`hf-mirror.com`)** 与 **官方源 (`huggingface.co`)** 切换，展示 `Qwen3-ASR-0.6B`、`Qwen3-ForcedAligner-0.6B`、`CAM++ 192d ONNX`、`WeSpeaker ResNet34-LM ONNX`、`Faster-Whisper Base` 的本地状态、实时进度条、取消与删除管理。
- **可扩展声纹体系**：支持导入第三方 `.zip` 声纹模型包（遵循 `ModelPack` 插件规范），或直接选取任意主播 3~60 秒纯净干声（WAV/MP3/FLAC/M4A/MP4 等）提取 192 维 CAM++ 特征写入本地 SQLite 声纹库，下次 AI 识别自动匹配对应角色与 ASS 样式。

---

## 技术架构

```text
BiliClipStudio/
├── src/                  # 前端工作台：React 18 + TS (strict) + Vite + AntD v5 (Dark Compact) + Zustand + hls.js + jassub
├── src-tauri/            # 桌面壳与媒体后端：Tauri v2 + Rust (tokio / axum / reqwest)
│   ├── src/core/         # 无头核心层：FLV修复、直播录播、弹幕录制、FFmpeg压制、系统字体扫描、DPAPI认证、模型下载器、本地HTTP服务
│   ├── src/commands/     # Tauri IPC 命令薄封装
│   └── src/models/       # 与前后端 1:1 对齐的数据契约 (camelCase)
├── ai-worker/            # Python 3.10+ AI 推理 Sidecar：FastAPI + PyTorch CUDA (Qwen3-ASR) + ONNX Runtime (CAM++/WeSpeaker) + SQLite
├── openspec/specs/       # OpenSpec 行为规范与端到端场景清单
├── scripts/scenario/     # 架构边界红线检查与场景验收对账工具
└── tests/                # 前端单测、集成测试与演示数据夹具（生产构建自动剔除）
```

### 运行时端口与数据持久化
- **端口冲突自动顺延**：启动时 Rust 本地媒体/字体/HLS 服务默认从 `18420` 起按 `n, n+1, n+2...` 顺序探测可用端口，Python AI Sidecar 从 `18421` 起顺延探测（自动避开媒体服务端口）。
- **用户数据目录**（Windows 默认 `C:\Users\<用户名>\Videos\BiliClipStudio\`，覆盖安装保留全部数据）：
  - `recordings/<主播名>/`：修复后的 `.flv` 录播分段与 `_danmaku.xml` 弹幕文件；
  - `clips/`：秒级无损导出的 `.mp4` 切片；
  - `models/`：软件内下载的 AI 与声纹模型权重；
  - `data/voiceprints.sqlite3`：本地自定义主播干声声纹库；
  - `workspace_state.json`：已订阅直播间与切片工作区状态；
  - `bili_auth.dat`：Windows DPAPI 加密存储的 B 站登录凭证。

---

## 开发与构建指南

### 环境依赖
- **Node.js** >= 20 & **pnpm** >= 9
- **Rust** stable toolchain & Tauri v2 系统依赖（Windows 需 WebView2 + Visual Studio C++ Build Tools）
- **FFmpeg**（确保 `ffmpeg` 在 `PATH` 中，或配置环境变量 `FFMPEG_PATH`）
- **Python** 3.10 ~ 3.12（如需本地 AI 推理；NVIDIA 显卡建议安装 CUDA 版 PyTorch）

### 1. 安装前端与 AI Sidecar 依赖

```powershell
# 安装前端依赖
pnpm install

# 创建 Python AI 虚拟环境并安装依赖（NVIDIA GPU 推荐先安装对应 CUDA 版 PyTorch）
python -m venv ai-worker/.venv
& ai-worker/.venv/Scripts/pip.exe install -e ./ai-worker
# 示例（CUDA 12.6）：
# & ai-worker/.venv/Scripts/pip.exe install torch torchaudio --index-url https://download.pytorch.org/whl/cu126
```

### 2. 开发运行与打包

```powershell
# 启动纯净桌面开发环境（零测试数据，与生产包行为一致）
pnpm tauri:dev

# 启动带演示夹具数据的开发环境（便于界面调试）
pnpm tauri:dev:demo

# 构建正式发布安装包（NSIS .exe 与 .msi，自动剔除全部测试数据）
pnpm tauri:build
```

打包产物位于：
- `src-tauri/target/release/bundle/nsis/BiliClip Studio_0.1.0_x64-setup.exe`
- `src-tauri/target/release/bundle/msi/BiliClip Studio_0.1.0_x64_en-US.msi`

---

## 常用快捷键

| 快捷键 | 直播监控切片台 | AI 字幕与 Aegisub 工作台 |
| :--- | :--- | :--- |
| `Space` | 播放 / 暂停时移预览 | 播放 / 暂停切片预览 |
| `I` | 将切片**入点**设为当前画面时间 | 标记入点 |
| `O` | 将切片**出点**设为当前画面时间 | 标记出点 |
| `←` / `→` | 快退 / 快进 2 秒 | 逐帧步进（-1 / +1 帧） |
| `Ctrl + Z` | — | 撤销字幕/样式/批量替换操作 |
| `Ctrl + Shift + Z` | — | 重做操作 |

---

## 质量门禁与测试

项目遵循 [AGENTS.md](./AGENTS.md) 工程规范与 OpenSpec 场景门禁，每次发版前统一批次校验前端、Rust、Python 与架构契约：

```powershell
$env:VERIFY_RUN_ID = "verify-local"
pnpm typecheck
pnpm lint
pnpm build
pnpm exec vitest run
& ai-worker/.venv/Scripts/pytest.exe -v ai-worker/tests
Set-Location src-tauri; cargo clippy --all-targets -- -D warnings; cargo test; Set-Location ..
pnpm check:architecture
pnpm check:scenarios
```
