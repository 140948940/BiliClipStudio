# AI 人声分离、ASR 与可扩展声纹识别引擎（AI Voiceprint Pipeline）

## Purpose
定义 Python FastAPI AI Sidecar 的四阶段语音字幕处理流水线、统一 `ModelPack` 插件规范（内置 `preset_asoul` / BV15g1xzhERi 热加载配置槽位）、第三方 `.zip` 模型包校验导入、基于通用特征提取器的本地 SQLite 干声声纹库注册以及多人叠麦上下分轨拆分能力。

## Requirements

### Requirement: 统一 ModelPack 插件规范与内置 preset_asoul（zhijiang-database 双模型 6 人配置）
AI Sidecar 必须扫描 `ai-worker/models/<model_id>/manifest.json`，内置 `preset_asoul` 继承 `RicojrH/zhijiang-database`（BV15g1xzhERi）的 **CAM++ 192d + WeSpeaker 256d 双 ONNX 融合架构**，保留 `16000Hz` / `80维 Kaldi Fbank` 参数与 `zhijiang_6members_v3.npz` 热加载槽位，配置枝江 6 位成员精确应援色（嘉然 `#E799B0`、贝拉 `#DB7D74`、乃琳 `#576690`、向晚 `#9AC8E2`、心宜 `#C93773`、思诺 `#7252C0`，不含珈乐）；声纹得分低于阈值时归入 `unknown`（其他/原声）。

#### Scenario: SCN-AI-001 preset_asoul 槽位校验、双模型声纹匹配路由与阈值回退
- **WHEN** 加载内置 `preset_asoul` 模型包并分别输入高相似度成员特征、双模型 448 维分类特征与低相似度陌生人特征
- **THEN** 模型清单包含全部 6 名成员及精确应援色（不含珈乐），`embedding` 与 `classifier` 及 448 维校准分类头均按配置路由，高于阈值命中对应成员，低于阈值归入 `unknown`

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "asoul-manifest-slot-valid": "preset_asoul 清单完整继承 zhijiang-database 槽位、16000Hz/80维 Fbank 参数与 6 人精确应援色（不含珈乐）",
    "threshold-unknown-fallback": "余弦相似度与双模型校准分类头高于阈值时准确匹配成员，低于阈值时稳定归入 unknown"
  },
  "cases": [
    {
      "key": "preset-asoul-router-and-threshold",
      "kind": "module",
      "requiredIn": ["python-unit"],
      "checks": ["asoul-manifest-slot-valid", "threshold-unknown-fallback"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 第三方 `.zip` 声纹模型包热导入与本地 SQLite 自定义干声声纹注册
系统必须支持两类声纹扩展方式：
1. 导入第三方 `.zip` 模型包，自动校验 `manifest.json` 合法性（防止路径穿越与字段缺失）并解压热注册至模型列表；
2. 内置通用声纹特征提取器（CAM++ / WeSpeaker 兼容接口），接收用户上传的 10~30 秒纯净干声 WAV 样本，提取 L2 归一化特征向量持久化写入本地 SQLite 声纹库并绑定自定义 ASS 样式。

#### Scenario: SCN-AI-002 第三方 zip 模型包热导入与自定义干声 SQLite 录入
- **WHEN** 通过 FastAPI 上传合法第三方 `.zip` 模型包，并对一份 12 秒合成纯净干声 WAV 调用干声注册接口
- **THEN** 新模型包自动出现在 `/api/v1/models` 下拉列表中（非法 zip 被拒绝并报错），同时自定义主播特征向量持久化写入 SQLite 且可在后续检索与删除接口中被准确读取

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "zip-model-pack-validated-and-registered": "合法 zip 模型包校验解压并热加载至模型列表，缺失 manifest 的损坏包返回 400",
    "custom-speaker-sqlite-enrolled": "10~30s 干声样本成功提取归一化向量写入 SQLite，并支持列表查询与删除"
  },
  "cases": [
    {
      "key": "model-pack-import-and-speaker-enrollment",
      "kind": "behavior",
      "requiredIn": ["python-integration"],
      "checks": ["zip-model-pack-validated-and-registered", "custom-speaker-sqlite-enrolled"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 四阶段 AI 字幕流水线与双人叠麦防遮挡分轨
调用 `/api/v1/transcribe` 时，AI Sidecar 按序执行：人声分离（提取仅用于推理的干声轨）→ VAD 与词级时间戳 ASR → 声纹识别与多模型插件路由 → 叠麦检测。当同一时间窗内检测到双人声纹得分均高于阈值时，必须自动拆分为两条同时间戳字幕，其中主说话人底部居中（`\an2`）、叠麦说话人顶部居中（`\an8`）防止画面遮挡，并输出标准 ASS v4+ 文档。

#### Scenario: SCN-AI-003 四阶段流水线端到端执行与双人叠麦拆分
- **WHEN** 对包含单人语段与双人重叠语段的合成测试音频调用 `/api/v1/transcribe`（启用人声分离与叠麦检测）
- **THEN** 返回包含词级时间戳的结构化 `AssDocument` 与标准 ASS 文本，双人叠麦时段自动生成两条起止时间一致、分别带有底部居中与顶部居中（`\an8`）防遮挡定位的字幕行

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "four-stage-pipeline-produces-ass": "四阶段流水线完整产出带词级时间戳的 AssDocument 与合法 ASS v4+ 文本",
    "overlap-speech-split-top-bottom": "双声纹同时超阈值时自动拆分为同时间戳两条字幕并标注 isOverlap 与顶部居中防遮挡"
  },
  "cases": [
    {
      "key": "four-stage-ai-transcribe-and-overlap",
      "kind": "behavior",
      "requiredIn": ["python-integration"],
      "checks": ["four-stage-pipeline-produces-ass", "overlap-speech-split-top-bottom"]
    }
  ],
  "blockedBy": []
}
```

| FLOW ID | 流程名称 | 覆盖场景 | 端到端阶段 | 必过测试工程 |
| :--- | :--- | :--- | :--- | :--- |
| FLOW-BILICLIP-002 | 切片四阶段 AI 声纹字幕生成与自定义声纹热扩展闭环 | SCN-AI-001, SCN-AI-002, SCN-AI-003 | 导入模型包 -> 录入干声至 SQLite -> 四阶段分离与 ASR -> 声纹路由与叠麦拆分 -> ASS 生成 | python-integration |
