# BiliClip Studio — 基线适配映射表（Baseline Mapping）

本文档记录 `zero-to-one-studio-bootstrap` 工程与质量基线在 **BiliClip Studio**（Tauri v2 + Rust + React 18/TS + Python AI Sidecar）中的逐项适配决策。

| 基线机制 | 决策 | 在 BiliClip Studio 中的落地方案 |
| :--- | :--- | :--- |
| `AGENTS.md` + `CLAUDE.md` (`@AGENTS.md`) | **Keep** | 确立三端分层架构红线、OpenSpec 规则与断言审计标准为仓库唯一法典 |
| `project.manifest.json` + JSON Schema | **Adapt** | 声明 3 大业务运行时模块（`frontend` / `rust-core` / `ai-worker`）及 5 类测试工程（`frontend-unit`、`frontend-integration`、`rust-unit`、`rust-integration`、`python-unit`、`python-integration`），`contractInputs` 同时锁定 TS / Rust / Python 三端契约文件 |
| `scenario-gate.config.json` + Schema | **Keep** | 保持 `SCN-*` 与 `FLOW-*` 全局唯一正则规则、统一批次报告目录 `artifacts/<VERIFY_RUN_ID>/reports/` 与 SHA-256 新鲜度对账 |
| `scripts/scenario/schemas/{verification,flow,fixture}.schema.json` | **Keep** | 保留 `formatVersion: 2` 严格结构校验，所有属性附带清晰中文 `description` |
| `scripts/scenario/check-architecture.ts` | **Adapt** | 检查前端唯一 IPC 门面（`src/services/tauriApi.ts`）、组件 `<= 300` 行红线、禁用 `any`/`@ts-ignore`/空 `catch`/覆盖率忽略注释、Rust `src-tauri/src/core/` 零 `AppHandle` 依赖与非测试代码零 `.unwrap()`、Python `ai-worker` 规范目录边界 |
| `scripts/scenario/check-scenarios.ts` | **Keep** | 强制执行 OpenSpec 四条硬规则，支持 `--inventory` 清单巡检与全量 `VERIFY_RUN_ID` 报告对账 |
| `scripts/scenario/define-case.ts` + `scenario-reporter.ts` | **Keep** | 为 Vitest 场景用例提供 `ctx.checkpoint(...)` 强契约绑定并自动生成带摘要指纹的 JSON 报告 |
| `.prettierrc.json` | **Keep** | 统一前端与脚本代码格式（单引号、分号、100 列宽、LF 换行） |
| Stitch UI-First Design System (`DESIGN.md`) | **Adapt** | 沿用 Material 3 Dark × Ant Design v5 Compact 密度规范，配色适配 BiliClip Studio 品牌语义（深炭灰 `#121316`、B站粉 `#FB7299`、科技青 `#00AEEC` 及 A-SOUL 五人应援色） |
| React 版本 | **Adapt** | 遵从用户显式选型使用 **React 18 + TypeScript + Ant Design v5**（无需 React 19 兼容补丁） |
| 外部音视频与 AI 依赖 | **Adapt** | FFmpeg 支持环境变量 / PATH / 侧车路径解析；Python AI Sidecar 采用 `pyproject.toml` + `FastAPI` + 插件化 `ModelPack` 目录（`ai-worker/models/<model_id>/manifest.json`），支持缺省权重下的轻量确定性推理回退与真实 ONNX/FunASR/BS-RoFormer 热加载 |
| 旧模板演示代码 / 无关发布脚本 | **Prune** | 不引入示例 Demo、无关平台脚本或未使用的部署流水线 |
