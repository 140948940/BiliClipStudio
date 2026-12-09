/** 桌面工作台顶部三大视图模式。 */
export type StudioMode = 'live-monitor' | 'subtitle-workbench' | 'voiceprint-library';

/** 直播间录制运行状态。 */
export type LiveRoomStatus = 'offline' | 'live' | 'recording' | 'reconnecting' | 'error';

/** FFmpeg 支持的硬件/软件视频编码器标识。 */
export type HardwareEncoder = 'h264_nvenc' | 'h264_qsv' | 'h264_videotoolbox' | 'libx264';

/** 声纹模型推理模式：`embedding` 余弦相似度匹配或 `classifier` 直接分类。 */
export type VoiceprintInferenceMode = 'embedding' | 'classifier';

/** Aegisub ASS v4+ 小键盘九宫格对齐编号（1-9）。 */
export type AssAlignment = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** 每 5 秒聚合一次的直播弹幕高能密度采样点。 */
export interface DanmakuDensityPoint {
  /** 距离开播/录制起点的偏移秒数。 */
  offsetSec: number;
  /** 该 5 秒窗口内的弹幕总数。 */
  count: number;
  /** 归一化高能强度（0.0 ~ 1.0）。 */
  intensity: number;
}

/** 左侧订阅栏中的 B 站直播间卡片信息。 */
export interface LiveRoomCard {
  /** B 站直播间号。 */
  roomId: number;
  /** 主播昵称。 */
  anchorName: string;
  /** 直播间标题。 */
  title: string;
  /** 当前监控/录制状态。 */
  status: LiveRoomStatus;
  /** 当前视频流码率（kbps）。 */
  bitrateKbps: number;
  /** 已连续录制时长（秒）。 */
  durationSec: number;
  /** FLV 时间戳修复器累计修复的回退/跳变次数。 */
  repairedTimestampCount: number;
  /** 分辨率/编码变更触发的无损分段数量。 */
  segmentCount: number;
  /** 本地 axum 暴露的时移 HLS 播放地址（录制时非空）。 */
  timeshiftHlsUrl: string | null;
  /** 直播录制文件保存目录绝对路径（便于用户查看与打开）。 */
  saveDir: string | null;
  /** 当前正在写入或最新完成的 FLV 录播文件绝对路径（供无损切片输入）。 */
  flvPath: string | null;
  /** 当前录制任务 ID（用于停止或取消）。 */
  recordingTaskId: string | null;
  /** 实时每 5 秒弹幕密度曲线。 */
  danmakuDensity: DanmakuDensityPoint[];
}

/** 已截取或导入的本地视频切片资产。 */
export interface ClipAsset {
  /** 切片唯一 ID。 */
  clipId: string;
  /** 切片显示名称。 */
  title: string;
  /** 来源直播间号（本地导入时可为 null）。 */
  roomId: number | null;
  /** 切片本地绝对路径（MP4）。 */
  videoPath: string;
  /** 通过本地 axum 流媒体服务访问的播放 URL。 */
  streamUrl: string;
  /** 切片总时长（秒）。 */
  durationSec: number;
  /** 源视频宽度（像素）。 */
  width: number;
  /** 源视频高度（像素）。 */
  height: number;
  /** 视频帧率（fps）。 */
  fps: number;
  /** 是否已完成 AI 字幕与声纹推理。 */
  hasSubtitles: boolean;
  /** 关联弹幕 XML 路径（可选）。 */
  danmakuXmlPath: string | null;
  /** 创建时间 ISO-8601 字符串。 */
  createdAt: string;
}

/** Aegisub ASS v4+ 单个样式定义（对应 `[V4+ Styles]` 一行）。 */
export interface AssStyle {
  /** 样式唯一名称（如 `Ava_Main`、`Bella_Top`）。 */
  name: string;
  /** 绑定的说话人 ID（如 `ava`、`bella`、`unknown`）。 */
  speakerId: string;
  /** 说话人中文/显示名称。 */
  speakerLabel: string;
  /** 字体名称（需匹配本机系统字体）。 */
  fontName: string;
  /** 字号（像素）。 */
  fontSize: number;
  /** 主色 Hex（如 `#9AC8E2`，序列化时转换为 `&H00BBGGRR`）。 */
  primaryColorHex: string;
  /** 次要卡拉 OK 高亮色 Hex。 */
  secondaryColorHex: string;
  /** 描边色 Hex。 */
  outlineColorHex: string;
  /** 阴影色 Hex。 */
  backColorHex: string;
  /** 是否加粗。 */
  bold: boolean;
  /** 是否斜体。 */
  italic: boolean;
  /** 描边宽度（像素）。 */
  outlineWidth: number;
  /** 阴影深度（像素）。 */
  shadowDepth: number;
  /** 小键盘九宫格屏幕对齐位置（1-9）。 */
  alignment: AssAlignment;
  /** 左边距（像素）。 */
  marginL: number;
  /** 右边距（像素）。 */
  marginR: number;
  /** 垂直边距（像素）。 */
  marginV: number;
}

/** 单条词级时间戳信息（由 FunASR 输出）。 */
export interface WordTimestamp {
  /** 词文本。 */
  word: string;
  /** 起始时间（秒）。 */
  startSec: number;
  /** 结束时间（秒）。 */
  endSec: number;
}

/** ASS `[Events]` 对话行结构，完整保留原始内联覆盖标签。 */
export interface SubtitleLine {
  /** 字幕行唯一 ID。 */
  id: string;
  /** ASS 图层号（叠麦防遮挡时可区分）。 */
  layer: number;
  /** 起始时间（秒）。 */
  startSec: number;
  /** 结束时间（秒）。 */
  endSec: number;
  /** 引用的 ASS 样式名称。 */
  styleName: string;
  /** 识别出的说话人 ID。 */
  speakerId: string;
  /** 说话人显示名称。 */
  speakerLabel: string;
  /** 声纹匹配置信度（0.0 ~ 1.0）。 */
  confidence: number;
  /** 是否属于多人同时说话（叠麦拆分行）。 */
  isOverlap: boolean;
  /** 保留的原始 ASS 内联覆盖标签前缀（例如 `{\an8\fad(120,120)}`），空串表示无内联覆盖。 */
  rawAssTags: string;
  /** 纯文本字幕内容（也可在原行中携带行内特效标签）。 */
  text: string;
  /** 词级时间戳列表（可选）。 */
  words: WordTimestamp[];
}

/** 完整 ASS v4+ 字幕文档模型，支持双向无损序列化。 */
export interface AssDocument {
  /** 文档标题（`[Script Info]` Title）。 */
  title: string;
  /** 渲染画布宽度，自动匹配源视频分辨率。 */
  playResX: number;
  /** 渲染画布高度，自动匹配源视频分辨率。 */
  playResY: number;
  /** 字体缩放与换行策略等额外 `[Script Info]` 键值。 */
  scriptInfoExtras: Record<string, string>;
  /** `[V4+ Styles]` 样式列表。 */
  styles: AssStyle[];
  /** `[Events]` 字幕行列表。 */
  lines: SubtitleLine[];
}

/** 声纹模型包内单个预置成员定义。 */
export interface VoiceprintMemberSlot {
  /** 成员唯一 ID（如 `ava`）。 */
  speakerId: string;
  /** 成员显示名称（如 `向晚`）。 */
  displayName: string;
  /** 默认应援色 Hex。 */
  accentColorHex: string;
  /** 默认绑定的 ASS 样式名。 */
  defaultStyleName: string;
  /** 默认屏幕对齐位置（默认底部居中 `2`）。 */
  defaultAlignment: AssAlignment;
}

/** 可扩展声纹插件包（`ai-worker/models/<model_id>/manifest.json`）。 */
export interface VoiceprintModelPack {
  /** 模型包唯一 ID（如 `preset_asoul`）。 */
  modelId: string;
  /** 显示名称（如 `预置：A-SOUL 声纹模型 (BV15g1xzhERi)`）。 */
  displayName: string;
  /** 模型包版本号。 */
  version: string;
  /** 模型来源描述或 B 站参考 BV 号。 */
  sourceRef: string;
  /** 热加载权重文件路径或占位文件名（默认 `model.onnx`）。 */
  weightsFile: string;
  /** 权重文件当前是否已在磁盘就绪。 */
  weightsReady: boolean;
  /** 推理模式：`embedding` 或 `classifier`。 */
  inferenceMode: VoiceprintInferenceMode;
  /** 音频采样率（默认 `16000`）。 */
  sampleRate: number;
  /** Fbank 特征维度（默认 `80`）。 */
  featureDim: number;
  /** 声纹判定余弦相似度/分类阈值（0.0 ~ 1.0）。 */
  threshold: number;
  /** 是否为系统内置预置包。 */
  isBuiltin: boolean;
  /** 清单校验是否通过。 */
  manifestValid: boolean;
  /** 包内预置成员列表。 */
  members: VoiceprintMemberSlot[];
}

/** 用户通过干声样本注册到本地 SQLite 声纹库的自定义主播。 */
export interface EnrolledSpeaker {
  /** 主播唯一 ID。 */
  speakerId: string;
  /** 显示名称。 */
  displayName: string;
  /** 绑定的 ASS 样式名。 */
  styleName: string;
  /** 应援色 Hex。 */
  accentColorHex: string;
  /** 默认屏幕九宫格对齐位置。 */
  defaultAlignment: AssAlignment;
  /** 干声样本时长（秒）。 */
  sampleDurationSec: number;
  /** 特征向量维度（如 192）。 */
  embeddingDim: number;
  /** 录入时间 ISO-8601。 */
  createdAt: string;
}

/** Python AI Sidecar 健康与硬件状态快照。 */
export interface AiWorkerHealth {
  /** 是否在线就绪。 */
  ready: boolean;
  /** Sidecar HTTP 服务地址。 */
  endpoint: string;
  /** 计算设备类型（`cuda` / `dml` / `mps` / `cpu`）。 */
  device: string;
  /** 已用显存（MB）。 */
  vramUsedMb: number;
  /** 总显存（MB）。 */
  vramTotalMb: number;
  /** 当前加载的活跃声纹模型 ID。 */
  activeModelId: string;
  /** 运行时后端信息（例如 `onnxruntime` 或 `numpy-fallback`）。 */
  runtimeBackend: string;
}

/** 异步长任务实时进度事件。 */
export interface TaskProgressEvent {
  /** 任务唯一 ID。 */
  taskId: string;
  /** 任务类别。 */
  kind: 'record' | 'clip' | 'ai-pipeline' | 'burn-in' | 'model-import';
  /** 当前阶段文案。 */
  stage: string;
  /** 进度百分比（0 ~ 100）。 */
  percent: number;
  /** 是否已完成。 */
  done: boolean;
  /** 可选错误说明。 */
  error: string | null;
}
