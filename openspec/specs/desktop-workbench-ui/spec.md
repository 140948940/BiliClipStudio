# 桌面三栏工作台、时间轴联动与工程质量门禁（Desktop Workbench UI）

## Purpose
定义 BiliClip Studio 暗色专业剪辑风三栏工作台、声纹模型与样式手风琴实时同步 JASSUB 预览、底部 Aegisub 字幕表格与波形/声纹色块/弹幕密度时间轴联动，以及全局任务取消、临时目录零残留与跨语言单契约工程红线。

## Requirements

### Requirement: 三栏工作台与右栏样式面板即时同步 JASSUB
桌面工作台固定 `100vh` 非滚动单屏外壳，包含 48px 顶部导航栏（三大模式切换 + AI Worker/VRAM/编码器状态）、260px 左栏（房间订阅、录制卡片、切片列表）、中栏 16:9 视频 + JASSUB 字幕预览与 I/O 切片控制条、340px 右栏（声纹模型下拉切换、说话人样式手风琴含九宫格对齐、底部折叠原始 ASS 标签编辑器）。当用户修改任意说话人字号/颜色/描边/九宫格对齐或原始 ASS 标签时，前端必须在同一交互帧内重新生成 ASS 并调用 JASSUB `setTrack(assText)` 实时刷新。

#### Scenario: SCN-UI-001 样式手风琴与原始 ASS 标签修改实时同步 JASSUB
- **WHEN** 在 AI 字幕工作台修改说话人“向晚”的字号、描边宽度与屏幕九宫格对齐位置（从 2 改为 8），并在底部折叠面板修改选中行的原始 ASS 标签
- **THEN** 绑定的 JASSUB 渲染适配器立即收到更新后的最新 ASS 文本（包含新的 Style 对齐参数与行内原始 ASS 标签），且支持 Undo/Redo 撤销恢复

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "style-change-triggers-jassub-settrack": "修改说话人样式或九宫格对齐后即时重生成 ASS 并调用 jassub.setTrack",
    "raw-ass-tags-edit-and-undo": "修改底部原始 ASS 标签后立即生效于导出文本并支持 Zustand 历史栈撤销"
  },
  "cases": [
    {
      "key": "workbench-style-sync-and-raw-tags",
      "kind": "behavior",
      "requiredIn": ["frontend-integration"],
      "checks": ["style-change-triggers-jassub-settrack", "raw-ass-tags-edit-and-undo"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 底部 Aegisub 字幕表格与时间轴波形/弹幕高能曲线联动
底部 280px Dock 左侧展示 Aegisub 风格字幕编辑表格（序号、起止时间、说话人徽章、样式名、字幕文本），右侧联动展示音频波形图、说话人声纹色块轨道与弹幕高能密度曲线；点击或拖拽时间轴色块边界可微调字幕起止时间，且表格与字幕文档实时保持同步。

#### Scenario: SCN-UI-002 Aegisub 表格编辑与时间轴边界微调联动
- **WHEN** 用户在左侧 Aegisub 表格编辑字幕文本并选中某行，随后在右侧时间轴通过拖拽事件微调该字幕行的起止边界
- **THEN** 字幕文本与起止时间在表格、时间轴色块及序列化 ASS 输出中保持完全同步，且不出现起止时间倒挂（`endSec > startSec`）

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "table-text-edit-synced": "在 Aegisub 表格内修改字幕文本后状态与 ASS 输出实时同步",
    "timeline-boundary-trim-synced": "拖拽时间轴字幕色块边界后起止时间更新且保持合法时间范围"
  },
  "cases": [
    {
      "key": "aegisub-grid-and-timeline-sync",
      "kind": "behavior",
      "requiredIn": ["frontend-integration"],
      "checks": ["table-text-edit-synced", "timeline-boundary-trim-synced"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 工程红线——长任务全局取消、RAII 临时目录零残留与三端单契约一致
所有 Rust 长任务必须注册于 `TaskManager` 并响应 `CancellationToken` 与 `cancel_all()`；所有临时媒体/字幕工作目录必须通过 RAII `TempDirGuard` 自动销毁实现零残留；前端、Rust 与 Python 三端 JSON 契约字段严格 1:1 对齐。

#### Scenario: SCN-ENG-001 任务取消清理、临时目录零残留与单契约一致性
- **WHEN** 在 Rust 端注册运行中任务并触发 `cancel_all()` 及退出 `TempDirGuard` 作用域，同时在前端校验 `tauriApi` 门面与契约往返
- **THEN** 任务令牌即时进入取消状态、临时目录从文件系统完全移除（零残留），前端 IPC 门面 Stub 替换与契约字段校验全部通过

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "task-manager-cancel-and-tempdir-cleanup": "TaskManager.cancel_all 触发取消且 TempDirGuard Drop 后临时目录零残留",
    "single-contract-and-facade-verified": "前端唯一 IPC 门面与三端 camelCase 契约字段往返完全一致"
  },
  "cases": [
    {
      "key": "rust-task-cancel-and-raii-cleanup",
      "kind": "engineering",
      "requiredIn": ["rust-integration"],
      "checks": ["task-manager-cancel-and-tempdir-cleanup"]
    },
    {
      "key": "frontend-contract-and-facade-gate",
      "kind": "engineering",
      "requiredIn": ["frontend-integration"],
      "checks": ["single-contract-and-facade-verified"]
    }
  ],
  "blockedBy": []
}
```

| FLOW ID | 流程名称 | 覆盖场景 | 端到端阶段 | 必过测试工程 |
| :--- | :--- | :--- | :--- | :--- |
| FLOW-BILICLIP-003 | 前端三栏工作台 AI 字幕回填、实时预览调优与 ASS 导出闭环 | SCN-ASS-001, SCN-UI-001, SCN-UI-002, SCN-ENG-001 | 订阅并选定切片 -> 一键 AI 字幕回填 -> 修改样式同步 JASSUB -> 表格与时间轴微调 -> 导出 UTF-8 BOM ASS | frontend-integration |
