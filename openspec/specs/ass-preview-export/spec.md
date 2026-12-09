# Aegisub (ASS v4+) 协议全兼容与实时预览压制（ASS Preview & Export）

## Purpose
定义前端双向 ASS v4+ 解析/序列化引擎、系统字体扫描服务、JASSUB 零延迟字幕预览同步以及 FFmpeg 硬件加速（NVENC → QSV → VideoToolbox → libx264）硬压导出能力。

## Requirements

### Requirement: 双向 ASS v4+ 无损解析序列化引擎
`assSerializer.ts` 必须完整支持 `[Script Info]`（自动写入源视频 `PlayResX` / `PlayResY`）、`[V4+ Styles]`（正确完成 `#RRGGBB` ↔ `&H00BBGGRR` 颜色通道反转与 1~9 九宫格对齐映射）以及 `[Events]`；导入外部 Aegisub `.ass` 精修文件时必须无损保留 `\pos`、`\fad`、`\c&HBBGGRR&`、`\k` 等内联覆盖标签，导出时附带 UTF-8 BOM（`\uFEFF`）以兼容 Windows 本地 Aegisub。

#### Scenario: SCN-ASS-001 双向 ASS v4+ 往返序列化与内联特效标签保真
- **WHEN** 解析包含自定义 `PlayResX/Y`、多种说话人样式及 `\pos(960,120)\fad(150,150)\c&H00E2C89A&\k45` 内联特效标签的外部 ASS 文件，并修改某说话人主色与对齐后重新导出 UTF-8 BOM `.ass`
- **THEN** 导出的字符串以 UTF-8 BOM 开头，主色正确反转为 `&H00BBGGRR`，全部内联特效标签与时间戳往返无损保留

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "ass-color-and-script-info-accurate": "PlayResX/PlayResY 与 #RRGGBB <-> &H00BBGGRR 双向转换精确无误",
    "ass-inline-tags-and-bom-preserved": "导入外部 ASS 后无损保留 \\pos/\\fad/\\c/\\k 内联标签，导出附带 UTF-8 BOM"
  },
  "cases": [
    {
      "key": "ass-bidirectional-roundtrip-fidelity",
      "kind": "module",
      "requiredIn": ["frontend-unit"],
      "checks": ["ass-color-and-script-info-accurate", "ass-inline-tags-and-bom-preserved"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 本地字体扫描接口与 FFmpeg 硬件加速硬压导出
Rust `axum` 服务必须扫描本机系统字体目录并通过 `/api/fonts` 返回可用字体列表、通过 `/fonts/<filename>` 安全分发字体文件（防止路径穿越）供前端 JASSUB 加载；硬压导出接口必须自动探测可用编码器（`h264_nvenc` → `h264_qsv` → `h264_videotoolbox` → `libx264`），并在使用 `ass=<sub.ass>:fontsdir=<sys_fonts>` 滤镜硬压字幕时保持原视频完整音轨（`-c:a copy`）。

#### Scenario: SCN-ASS-002 系统字体 HTTP 分发与 FFmpeg 字幕硬压导出
- **WHEN** 请求 `axum` 的 `/api/fonts` 与 `/fonts/<file>` 接口，并对真实合成测试视频和 ASS 字幕调用硬压导出引擎
- **THEN** 字体接口返回非空本机字体清单且拦截非法路径穿越（`400/403`），FFmpeg 成功探测编码器并压制出体积大于 0 的成片 MP4，保留原音轨

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "axum-fonts-api-and-security": "axum /api/fonts 返回系统字体清单，/fonts/<file> 正常分发且阻断目录穿越",
    "ffmpeg-burn-in-export-succeeds": "自动编码器探测回退后通过 ass 滤镜成功压制出可读取的非空成片 MP4"
  },
  "cases": [
    {
      "key": "axum-fonts-and-ffmpeg-burn-in",
      "kind": "behavior",
      "requiredIn": ["rust-integration"],
      "checks": ["axum-fonts-api-and-security", "ffmpeg-burn-in-export-succeeds"]
    }
  ],
  "blockedBy": []
}
```

| FLOW ID | 流程名称 | 覆盖场景 | 端到端阶段 | 必过测试工程 |
| :--- | :--- | :--- | :--- | :--- |
| FLOW-BILICLIP-001 | 直播流修复与时移无损切片到硬压成片闭环 | SCN-LIVE-001, SCN-LIVE-003, SCN-ASS-002 | FLV 修复分段 -> axum 时移服务 -> FFmpeg 无损切片 -> 系统字体扫描 -> ASS 硬压成片 | rust-integration |
