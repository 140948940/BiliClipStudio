# OpenSpec 场景与端到端 FLOW 编写模板

所有活跃能力规范必须存放于 `openspec/specs/<capability>/spec.md`，并严格遵守以下结构。

## 示例结构

```markdown
# <Capability Name>

## Purpose
一句话说明该能力的业务目标与系统边界。

## Requirements

### Requirement: <需求标题>
描述该需求的输入、输出、状态约束与性能/容错指标。

#### Scenario: SCN-<DOMAIN>-001 <场景简述>
- **WHEN** <触发条件与前置上下文>
- **THEN** <可观测、可证伪的预期结果>

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "checkpoint-slug-1": "具体可证伪的中文断言描述（例如：时间戳回退后输出单调递增且总帧数一致）"
  },
  "cases": [
    {
      "key": "case-slug-1",
      "kind": "behavior",
      "requiredIn": ["rust-integration"],
      "checks": ["checkpoint-slug-1"]
    }
  ],
  "blockedBy": []
}
```

| FLOW ID | 流程名称 | 覆盖场景 | 端到端阶段 | 必过测试工程 |
| :--- | :--- | :--- | :--- | :--- |
| FLOW-BILICLIP-001 | 直播时移切片到 ASS 实时预览与压制闭环 | SCN-LIVE-001, SCN-AI-001, SCN-ASS-001 | 录制修复 -> 无损切片 -> AI 字幕与声纹 -> JASSUB 预览 -> FFmpeg 压制 | rust-integration, frontend-integration |
```

## 校验要点
1. `SCN-*` 与 `FLOW-*` 在整个 `openspec/specs/` 中必须全局唯一。
2. 每个 `#### Scenario:` 下有且仅有一个 `json verification` 块。
3. `FLOW ID` 表必须写在某个 `### Requirement:` 正文内，且引用的所有 `SCN-*` 均已存在。
4. `module` 用例只能放进 `unit` 工程；`behavior` / `engineering` 放进 `integration` / `platform` 工程。
