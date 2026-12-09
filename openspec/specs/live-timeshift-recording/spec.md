# 直播录制与“边播边切”时移预览（Live Timeshift Recording）

## Purpose
定义 Bilibili 直播间监听、FLV Tag 字节流解析与时间戳单调修复、编码/分辨率变更自动分段、WebSocket 弹幕 XML 与 5 秒高能密度统计、本地 `axum` 2s fMP4/HLS 时移服务以及 FFmpeg 秒级无损切片的可验证契约。

## Requirements

### Requirement: FLV Tag 时间戳单调修复与编码参数变更无损分段
录制引擎在接收直播 FLV 字节流时，必须实时解析音视频 Tag 的 DTS/PTS（含 ExtendedTimestamp），在遇到网络抖动导致时间戳回退或异常跳变时自动累加偏移量保持单调递增；当检测到视频 AVC/HEVC Sequence Header（分辨率或编码参数）变化时，必须自动闭合当前分段并开启新分段，确保零花屏、无损落盘。

#### Scenario: SCN-LIVE-001 FLV 时间戳回退跳变修复与分辨率变更分段
- **WHEN** 向 FLV 修复器喂入包含时间戳回退（如 4000ms 回退至 1200ms）、大跨度正向跳变（> 5000ms）及二次 AVC Sequence Header 参数变更的合法 FLV 字节流
- **THEN** 修复后输出的所有音视频 Tag 时间戳严格单调非递减，累计 `repairedTimestampCount >= 2`，并在 Sequence Header 变更处准确切分为 2 个可独立解析的 FLV 分段

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "monotonic-dts-repaired": "时间戳回退与异常正向跳变均被平滑累加偏移修正，输出序列严格单调非递减且不丢帧",
    "codec-change-auto-split": "检测到视频 Sequence Header 编码/分辨率变更时自动无损切分新分段并写入完整 FLV Header"
  },
  "cases": [
    {
      "key": "flv-timestamp-repair-and-split",
      "kind": "module",
      "requiredIn": ["rust-unit"],
      "checks": ["monotonic-dts-repaired", "codec-change-auto-split"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 直播弹幕 XML 落盘与每 5 秒弹幕密度曲线统计
录制任务必须同步解码 B 站 WebSocket 弹幕帧（含 zlib 压缩聚合包），将实时弹幕序列化为标准 B 站 XML（`<i ...><d p="...">文本</d></i>`），并按 5 秒桶实时计算弹幕条数与归一化高能强度供前端时间轴绘制。

#### Scenario: SCN-LIVE-002 弹幕 XML 序列化与 5 秒窗口密度曲线
- **WHEN** 录制器收到跨 15 秒的多条实时弹幕（含 XML 特殊字符 `<`, `&`, `"` 且第 5~10 秒出现弹幕高峰）
- **THEN** 导出的 B 站弹幕 XML 转义完整且包含全部弹幕条目，同时生成 3 个 5 秒密度采样点且峰值窗口归一化 `intensity === 1.0`

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "danmaku-xml-valid": "生成的 B 站标准 XML 正确转义特殊字符并保留时间戳、模式与颜色属性",
    "danmaku-density-buckets": "每 5 秒聚合桶数量、计数与峰值归一化强度计算精确"
  },
  "cases": [
    {
      "key": "danmaku-xml-and-density-curve",
      "kind": "module",
      "requiredIn": ["rust-unit"],
      "checks": ["danmaku-xml-valid", "danmaku-density-buckets"]
    }
  ],
  "blockedBy": []
}
```

### Requirement: 本地 axum 时移分片服务与 FFmpeg 秒级无损切片
Rust 后端通过本地 `axum` HTTP 服务暴露录制中的 2 秒 GOP 对齐 HLS/fMP4 清单与分片（支持跨域与 Range 播放）；用户在时移回拖标记入点（In）与出点（Out）后，后端调用 `ffmpeg -ss <start> -i <input> -t <duration> -c copy -avoid_negative_ts 1` 秒级输出无损 MP4 粗剪文件。

#### Scenario: SCN-LIVE-003 axum 时移流访问与 FFmpeg 无损粗剪导出
- **WHEN** 启动无头 `axum` 本地媒体服务并请求指定房间的 `index.m3u8` / `.m4s` 分片，随后对真实合成 MP4 调用无损切片接口（指定入点与出点）
- **THEN** `axum` 返回 `200 OK` 及正确 MIME 类型分片内容，FFmpeg 无损切片在 1 秒级生成有效 MP4 且命令包含 `-c copy -avoid_negative_ts 1`

```json verification
{
  "formatVersion": 2,
  "checkpoints": {
    "axum-hls-timeshift-served": "axum 本地 HTTP 服务正确返回房间 HLS m3u8 播放列表与分片字节流",
    "ffmpeg-lossless-clip-exported": "真实调用 FFmpeg 生成非空无损 MP4 切片且时长在合理关键帧误差范围内"
  },
  "cases": [
    {
      "key": "timeshift-axum-and-lossless-clip",
      "kind": "behavior",
      "requiredIn": ["rust-integration"],
      "checks": ["axum-hls-timeshift-served", "ffmpeg-lossless-clip-exported"]
    }
  ],
  "blockedBy": []
}
```
