# BiliClip Studio — Engineering & Collaboration Constitution

本文件是 **BiliClip Studio** 仓库的唯一工程与架构协作规范（Single Source of Truth）。所有开发者与 AI Agent 均须严格遵守。

---

## 1. 项目架构总览（Monorepo 三端分层）

BiliClip Studio 是跨平台 Bilibili 直播录播、时移切片、AI 人声分离/ASR/声纹字幕与 Aegisub (ASS v4+) 实时预览压制桌面工作台：

1. **前端工作台 (`src/`)**：React 18 + TypeScript (`strict: true`) + Vite + Ant Design v5 (Material 3 Dark × Compact) + Zustand + Lucide Icons + `hls.js` / `mpegts.js` + `jassub`。
2. **桌面壳与流媒体/压制后端 (`src-tauri/`)**：Tauri v2 + Rust (`tokio`, `axum`, `reqwest`, `tauri-plugin-shell`)。
3. **AI 推理 Sidecar (`ai-worker/`)**：Python 3.10+ + FastAPI + ONNX Runtime / FunASR / BS-RoFormer(Demucs) + 可扩展声纹模型包（内置 `preset_asoul` / BV15g1xzhERi 配置槽位 + 自定义 `.zip` 模型包 + 通用声纹干声注册）。

---

## 2. 架构硬性红线（由 `scripts/scenario/check-architecture.ts` 自动门禁强制检查）

1. **跨语言单一数据契约**：
   - 前端 `src/types/project.ts`、`src/types/ipc.ts`、Rust `src-tauri/src/models/schema.rs`（`#[serde(rename_all = "camelCase")]`）与 Python `ai-worker/biliclip_ai/schemas.py` 必须保持 1:1 字段与类型对齐。
   - 所有契约文件纳入 `project.manifest.json` 的 `contractInputs`，任何改动自动令历史验收报告失效。
2. **唯一前端 IPC / API 门面**：
   - 仅允许 `src/services/tauriApi.ts` 导入 `@tauri-apps/api/*` 或 `@tauri-apps/plugin-*`。
   - 必须导出 `setTauriApiClient(partial)` / `resetTauriApiClient()`，使集成测试能够无侵入注入确定性 Stub。
3. **严格 TypeScript 与组件行数红线**：
   - 必须开启 `strict: true`，严禁 `any`、`@ts-ignore`、空 `catch` 块、`v8/istanbul/c8 ignore`。
   - 每个 `src/components/*.tsx` 文件严格 **<= 300 行**；交互逻辑提取至 `src/hooks/`，样式预设提取至 `src/theme/studioStyles.ts`。
   - 公开手写类型、字段、枚举及关键映射须编写简洁中文 JSDoc 注释。
4. **Rust `core/` 无头化与防御式工程**：
   - `src-tauri/src/core/` 严禁导入或持有 Tauri `AppHandle`；通过进度回调与 `CancellationToken` 解耦，确保全部录播解析、FLV 修复、时移切片、FFmpeg 压制、本地 `axum` 服务与字体扫描均可在 `cargo test` 下无头运行。
   - 非测试代码严禁对外部输入调用 `.unwrap()`；所有错误统一映射为结构化 `IpcErrorPayload { code, message, detail? }`。
   - 所有长任务（直播录制、无损切片、压制导出、AI Sidecar 推理）必须接入 `TaskManager` 与 `CancellationToken`，并在窗口关闭/应用退出时执行 `cancel_all()`；临时目录使用 RAII `TempDirGuard` 自动清理。
5. **前端状态物理隔离（Zustand）**：
   - 领域与可撤销字幕/工程状态（`useSubtitleStore` / `useProjectStore`）、高频播放与时间轴状态（`usePlaybackStore`，采用非响应式 `subscribe` + `rAF` 保证 60fps 播放期间 0 React 重渲染）、直播间与切片工作区状态（`useWorkspaceStore`）、持久化设置与快捷键状态（`useSettingsStore`）物理分离。
6. **UI 设计先行与原生桌面体验**：
   - 所有核心界面先在 Stitch MCP 建立统一 Design System 并生成高保真设计稿，再同步 `DESIGN.md` 与 `src/theme/` Token。
   - 固定 `100vh` 非滚动单屏外壳（深炭灰 `#121316` + B站粉 `#FB7299` + 科技青 `#00AEEC`），禁用浏览器原生右键菜单，所有耗时 > 200ms 操作提供 < 50ms 即时进度反馈。

---

## 3. OpenSpec 场景与质量门禁规则（4 条硬性规则）

1. **单一物理根**：所有活跃规范位于 `openspec/specs/<capability>/spec.md`（以及未归档的 `openspec/changes/*`）；`openspec/changes/archive/` 仅作历史归档，不参与清单统计。
2. **全局唯一结构化 ID**：
   - Scenario ID：`^SCN-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{3}$`
   - FLOW ID：`^FLOW-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{3}$`
3. **唯一 `json verification` 块**：每个 `#### Scenario:` 下必须且仅包含一个 `formatVersion: 2` 的 `json verification` 代码块，通过 `scripts/scenario/schemas/verification.schema.json` 校验。
4. **FLOW 表内嵌于 `### Requirement:` 正文**：首列为 `FLOW ID` 的 Markdown 表格必须位于某个 `### Requirement:` 下，引用的所有 Scenario ID 均已在活跃 Spec 中注册。

---

## 4. 证据分层与断言审计红线

- `module`（单元测试：`frontend-unit` / `rust-unit` / `python-unit`）：仅用于纯函数、编解码器、FLV Tag 解析器、ASS 序列化器、声纹模型包校验器等。**永远不得替代 `behavior` 或 `FLOW` 证据。**
- `behavior`（集成/平台测试：`frontend-integration` / `rust-integration` / `python-integration`）：验证公开业务入口、UI 工作流、真实媒体文件切片与压制、FastAPI 推理管线。
- `engineering`（工程门禁）：验证架构边界、跨语言契约往返一致、临时文件与子进程零残留。
- 严禁空洞断言（`expect.any(...)`、`expect.anything()`）、空循环断言（循环前必先断言 `length > 0`）、仅“未抛异常”而不验证输出内容、覆盖率跳过注释。
- 每次完整验收必须共享同一 `VERIFY_RUN_ID`，生成带实时 SHA-256 摘要（`sourceDigest`、`specDigest`、`contractDigest`、`fixtureDigest`）的报告，并由 `pnpm check:scenarios` 对账通过（`issues: []`）。
