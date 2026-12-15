import type {
  AiWorkerHealth,
  AssAlignment,
  AssDocument,
  ClipAsset,
  EnrolledSpeaker,
  HardwareEncoder,
  LiveRoomCard,
  TaskProgressEvent,
  VoiceprintModelPack,
} from './project';

/** 前后端统一的结构化 IPC 错误载荷。 */
export interface IpcErrorPayload {
  /** 机器可读错误码（例如 `FFMPEG_NOT_FOUND`、`ROOM_OFFLINE`）。 */
  code: string;
  /** 面向用户的简洁中文提示。 */
  message: string;
  /** 可选技术排障详情。 */
  detail?: string;
}

/** 启动 B 站直播间录制与时移缓存的请求参数。 */
export interface StartRecordingRequest {
  /** B 站直播间号。 */
  roomId: number;
  /** 录播与时移分片输出根目录（为空时使用默认工作目录）。 */
  outputDir?: string;
  /** 期望录制画质编号（10000=原画、20000=4K、400=蓝光1080P、250=超清720P、150=高清、80=流畅）。 */
  qn?: number;
}

/** 从直播时移缓存或录播文件中秒级导出无损粗剪 MP4 的请求参数。 */
export interface TimeshiftClipRequest {
  /** 来源直播间号。 */
  roomId: number;
  /** 源视频或 HLS/FLV 录制文件路径。 */
  inputPath: string;
  /** 切片入点（秒）。 */
  startSec: number;
  /** 切片出点（秒）。 */
  endSec: number;
  /** 自定义输出切片标题。 */
  title: string;
  /** 可选自定义输出目录（留空时保存至默认 `clips` 目录）。 */
  outputDir?: string;
}

/** 无损粗剪导出结果。 */
export interface TimeshiftClipResult {
  /** 生成的切片资产信息。 */
  clip: ClipAsset;
  /** 实际执行的 FFmpeg 命令摘要（用于诊断与测试断言）。 */
  ffmpegCommandPreview: string;
}

/** 调用 Python AI Sidecar 执行四阶段字幕与声纹识别的请求参数。 */
export interface AiTranscribeRequest {
  /** 目标切片 ID。 */
  clipId: string;
  /** 切片视频/音频文件路径。 */
  mediaPath: string;
  /** 选用的声纹模型包 ID（默认 `preset_asoul`）。 */
  modelId: string;
  /** 声纹匹配置信度阈值（0.0 ~ 1.0）。 */
  threshold: number;
  /** 是否启用人声分离（BS-RoFormer / Demucs）。 */
  enableVocalSeparation: boolean;
  /** 是否启用双人叠麦检测与上下分轨。 */
  enableOverlapDetection: boolean;
  /** 源视频画布宽度（写入 ASS `PlayResX`）。 */
  videoWidth: number;
  /** 源视频画布高度（写入 ASS `PlayResY`）。 */
  videoHeight: number;
}

/** 四阶段 AI 字幕推理返回结果。 */
export interface AiTranscribeResult {
  /** 生成的结构化 ASS 文档。 */
  document: AssDocument;
  /** 直接可用于 JASSUB / Aegisub 的标准 ASS v4+ 文本。 */
  assText: string;
  /** 人声分离后临时干声路径（仅推理用）。 */
  vocalTrackPath: string | null;
  /** 推理耗时（毫秒）。 */
  elapsedMs: number;
  /** 实际使用的声纹模型 ID。 */
  modelId: string;
}

/** 调用 FFmpeg 将 ASS 字幕硬压入切片视频的请求参数。 */
export interface BurnInExportRequest {
  /** 原始切片 MP4 路径（保留完整原音轨）。 */
  inputVideoPath: string;
  /** 待硬压的标准 UTF-8 BOM ASS 文本内容。 */
  assContent: string;
  /** 输出成片 MP4 绝对路径。 */
  outputVideoPath: string;
  /** 期望编码器（为空时按 NVENC → QSV → VideoToolbox → libx264 自动探测）。 */
  preferredEncoder?: HardwareEncoder;
  /** 恒定质量参数（NVENC `-cq` / x264 `-crf`，默认 `18`）。 */
  quality?: number;
}

/** 硬件加速压制导出结果。 */
export interface BurnInExportResult {
  /** 成片输出路径。 */
  outputVideoPath: string;
  /** 实际采用的编码器。 */
  encoderUsed: HardwareEncoder;
  /** 输出文件体积（字节）。 */
  fileSizeBytes: number;
  /** 总压制耗时（毫秒）。 */
  elapsedMs: number;
}

/** 本地 axum 字体服务扫描到的系统字体项。 */
export interface SystemFontItem {
  /** 字体展示名称（供 ASS Style 与 JASSUB 使用）。 */
  familyName: string;
  /** 字体文件名（如 `msyh.ttc`）。 */
  fileName: string;
  /** 本地 axum 暴露的完整字体拉取 URL（`/fonts/<fileName>`）。 */
  url: string;
}

/** 导入第三方 `.zip` 声纹模型包的请求参数。 */
export interface ImportModelPackRequest {
  /** 本地 `.zip` 模型包绝对路径。 */
  zipPath: string;
}

/** 录入新主播 10~30s 干声样本到 SQLite 声纹库的请求参数。 */
export interface EnrollSpeakerRequest {
  /** 主播显示名称。 */
  displayName: string;
  /** 绑定的 ASS 样式名。 */
  styleName: string;
  /** 应援色 Hex。 */
  accentColorHex: string;
  /** 默认九宫格屏幕对齐位置。 */
  defaultAlignment: AssAlignment;
  /** 本地干声音频文件路径（WAV/FLAC/MP3）。 */
  sampleAudioPath: string;
}

/** B 站账号登录状态（登录后自动以原画 `qn=10000` 获取高清直播流）。 */
export interface BiliAuthStatus {
  /** 是否已登录。 */
  loggedIn: boolean;
  /** B 站 UID。 */
  uid: number | null;
  /** B 站用户昵称。 */
  uname: string | null;
  /** 大会员状态（1=大会员）。 */
  vipStatus: number;
}

/** B 站 App 扫码登录二维码会话。 */
export interface BiliQrCodeSession {
  /** 供前端渲染为二维码的官方授权链接。 */
  url: string;
  /** 轮询凭证 Key。 */
  qrcodeKey: string;
}

/** B 站扫码登录轮询结果。 */
export interface BiliQrPollResult {
  /** 状态：`waiting` / `scanned` / `confirmed` / `expired`。 */
  status: string;
  /** 状态说明文本。 */
  message: string;
  /** 登录确认后的账号信息。 */
  auth: BiliAuthStatus | null;
}

/** B 站当前登录 Cookie 在线有效性检测结果。 */
export interface BiliCookieCheckResult {
  /** Cookie 是否仍然有效。 */
  valid: boolean;
  /** 是否明确检测到已过期/失效。 */
  expired: boolean;
  /** 检测结果说明文本。 */
  message: string;
  /** 检测时间戳字符串。 */
  checkedAt: string;
  /** B 站接口返回的最新登录态信息。 */
  auth: BiliAuthStatus;
}

/** 注册到本地流媒体服务的本地视频信息（支持 `<video>` 流畅 Seek 预览并自动探测伴随弹幕/SC XML）。 */
export interface RegisteredLocalMedia {
  /** 本地 HTTP Range 播放地址（`http://127.0.0.1:18420/media/<token>`）。 */
  streamUrl: string;
  /** 提取后的文件名标题。 */
  title: string;
  /** 原始本地视频磁盘路径。 */
  videoPath: string;
  /** 自动探测到的伴随弹幕/SC XML 路径（兼容 BiliClip Studio 与 BililiveRecorder）。 */
  danmakuXmlPath?: string | null;
  /** 探测到的弹幕总数。 */
  danmakuCount?: number;
  /** 探测到的醒目留言 (SC) 总数。 */
  superChatCount?: number;
}

/** 单个弹幕/SC XML 文件的统计摘要。 */
export interface DanmakuXmlSummary {
  /** XML 文件路径。 */
  xmlPath: string;
  /** 弹幕总数。 */
  danmakuCount: number;
  /** 醒目留言 (SC) 总数。 */
  superChatCount: number;
  /** 付费礼物总数。 */
  giftCount: number;
  /** 大航海总数。 */
  guardCount: number;
}

/** 供画布实时渲染预览使用的弹幕与 SC 全量事件数据。 */
export interface DanmakuOverlayData {
  /** XML 文件路径。 */
  xmlPath: string;
  /** 弹幕列表。 */
  danmaku: LiveDanmakuEntry[];
  /** 醒目留言 (SC) 列表。 */
  superChats: LiveSuperChatEntry[];
}

/** 多方案批量导出中的单个成片变体配置。 */
export interface ExportVariantSpec {
  /** 变体唯一 ID（如 `pure_video`、`subtitles_only`、`danmaku_subtitles`、`sc_subtitles`、`full_all`）。 */
  variantId: string;
  /** 输出文件名后缀与展示标签（如 `纯视频`、`带弹幕`、`带SC`）。 */
  label: string;
  /** 是否压制语音字幕（ASS）。 */
  includeSubtitles: boolean;
  /** 是否压制 B 站滚动/顶部弹幕层。 */
  includeDanmaku: boolean;
  /** 是否压制醒目留言 (SC) 卡片层。 */
  includeSc: boolean;
}

/** 一次勾选多种方案同时批量导出视频的请求参数。 */
export interface MultiVariantExportRequest {
  /** 输入视频路径。 */
  inputVideoPath: string;
  /** 成片输出目录（为空时使用默认切片目录）。 */
  outputDir: string;
  /** 输出文件基础名称（不含扩展名）。 */
  baseName: string;
  /** 语音字幕标准 ASS v4+ 文本。 */
  assContent: string;
  /** 可选伴随弹幕/SC XML 路径。 */
  danmakuXmlPath?: string | null;
  /** 视频宽度（ASS PlayResX）。 */
  videoWidth: number;
  /** 视频高度（ASS PlayResY）。 */
  videoHeight: number;
  /** 首选硬件编码器。 */
  preferredEncoder?: HardwareEncoder;
  /** 恒定质量值（CQ/CRF）。 */
  quality?: number;
  /** 要同时生成的方案列表。 */
  variants: ExportVariantSpec[];
}

/** 单个导出方案的完成结果。 */
export interface ExportVariantOutcome {
  /** 变体唯一 ID。 */
  variantId: string;
  /** 方案中文标签。 */
  label: string;
  /** 输出成片绝对路径。 */
  outputVideoPath: string;
  /** 实际编码方式（`copy` 或硬件/软件编码器）。 */
  encoderUsed: string;
  /** 文件大小（字节）。 */
  fileSizeBytes: number;
  /** 该方案耗时（毫秒）。 */
  elapsedMs: number;
}

/** 多方案批量导出汇总结果。 */
export interface MultiVariantExportResult {
  /** 各方案导出结果列表。 */
  outcomes: ExportVariantOutcome[];
  /** 总耗时（毫秒）。 */
  totalElapsedMs: number;
}

/** 应用内可下载的 AI 语音识别与声纹模型资产状态。 */
export interface AiModelAssetStatus {
  /** 模型资产唯一 ID（如 `qwen3_asr_0.6b`、`voiceprint_campplus`）。 */
  id: string;
  /** 中文展示名称。 */
  name: string;
  /** 模型分类：`asr` 或 `voiceprint`。 */
  category: string;
  /** 功能说明。 */
  description: string;
  /** 预估磁盘体积（MB）。 */
  sizeHintMb: number;
  /** 是否为核心必装模型。 */
  required: boolean;
  /** 本地是否已就绪（含用户模型目录与开发/内置回退目录）。 */
  installed: boolean;
  /** 本地目录路径。 */
  localPath: string;
  /** 当前是否正在下载中。 */
  downloading: boolean;
  /** 下载进度百分比（0 ~ 100）。 */
  progressPercent: number;
  /** 已下载大小（MB）。 */
  downloadedMb: number;
  /** 总大小（MB）。 */
  totalMb: number;
  /** 最近一次下载错误信息（无错误时为 `null`）。 */
  error: string | null;
}

/** 发起软件内 AI/声纹模型下载请求参数。 */
export interface DownloadModelRequest {
  /** 目标模型资产 ID。 */
  assetId: string;
  /** 下载镜像源：`hf-mirror`（国内加速）或 `huggingface`（官方源）。 */
  mirror?: string;
}

/** 单条实时弹幕记录（含录制相对偏移，支持点击跳转回看）。 */
export interface LiveDanmakuEntry {
  /** 距离录制起点的秒数偏移。 */
  offsetSec: number;
  /** 发送 Unix 秒级时间戳。 */
  timestamp: number;
  /** 发送者 UID。 */
  uid: number;
  /** 发送者昵称。 */
  userName: string;
  /** RGB 整数色值（如 16777215 白色）。 */
  color: number;
  /** 弹幕正文。 */
  text: string;
}

/** 单条醒目留言 (SuperChat / SC) 记录。 */
export interface LiveSuperChatEntry {
  /** 距离录制起点的秒数偏移。 */
  offsetSec: number;
  /** 发送 Unix 秒级时间戳。 */
  timestamp: number;
  /** 发送者 UID。 */
  uid: number;
  /** 发送者昵称。 */
  userName: string;
  /** 金额（人民币元）。 */
  priceCny: number;
  /** 展示持续时长（秒）。 */
  durationSec: number;
  /** SC 卡片背景色 Hex。 */
  backgroundColor: string;
  /** SC 留言正文。 */
  message: string;
}

/** 单条大航海（舰长 / 提督 / 总督）记录。 */
export interface LiveGuardEntry {
  /** 距离录制起点的秒数偏移。 */
  offsetSec: number;
  /** 发送 Unix 秒级时间戳。 */
  timestamp: number;
  /** 发送者 UID。 */
  uid: number;
  /** 发送者昵称。 */
  userName: string;
  /** 大航海等级（1=总督、2=提督、3=舰长）。 */
  guardLevel: number;
  /** 等级中文名称。 */
  guardName: string;
  /** 开通月数/数量。 */
  count: number;
  /** 总价值（人民币元）。 */
  priceCny: number;
}

/** 直播间实时弹幕、SC、礼物与落盘路径快照。 */
export interface LiveEventsSnapshot {
  /** 直播间真实房间号。 */
  roomId: number;
  /** BililiveRecorder 兼容弹幕/SC/礼物 XML 落盘路径。 */
  danmakuXmlPath: string | null;
  /** 结构化弹幕与 SC JSON 落盘路径。 */
  eventsJsonPath: string | null;
  /** 累计弹幕总数。 */
  danmakuCount: number;
  /** 累计醒目留言 (SC) 总数。 */
  superChatCount: number;
  /** 累计付费礼物总数。 */
  giftCount: number;
  /** 累计大航海（上舰）总数。 */
  guardCount: number;
  /** 最近 150 条弹幕记录。 */
  recentDanmaku: LiveDanmakuEntry[];
  /** 本场全部醒目留言 (SC) 记录。 */
  superChats: LiveSuperChatEntry[];
  /** 本场全部大航海记录。 */
  guards: LiveGuardEntry[];
}

/** 前端唯一允许的 IPC/API 门面接口，供运行时与集成测试 Stub 共享。 */
export interface TauriApiClient {
  /** 获取本地 axum 服务基础地址（例如 `http://127.0.0.1:18420`）。 */
  getLocalServerUrl: () => Promise<string>;
  /** 探测当前设备可用的最佳硬件编码器。 */
  detectHardwareEncoder: () => Promise<HardwareEncoder>;
  /** 查询已订阅的直播间列表与实时状态。 */
  listLiveRooms: () => Promise<LiveRoomCard[]>;
  /** 主动轮询 B 站接口刷新所有已订阅非录制直播间的实时开播状态（供自动检测开播录制使用）。 */
  refreshLiveRoomsStatus: () => Promise<LiveRoomCard[]>;
  /** 订阅并添加 B 站直播间。 */
  subscribeLiveRoom: (roomId: number) => Promise<LiveRoomCard>;
  /** 删除已订阅的直播间（若正在录制将自动停止并同步持久化）。 */
  removeLiveRoom: (roomId: number) => Promise<void>;
  /** 查询指定直播间当前实时弹幕、SC、上舰记录及 XML/JSON 落盘路径。 */
  getRoomLiveEvents: (roomId: number) => Promise<LiveEventsSnapshot>;
  /** 查询已持久化及本地目录自动发现的切片素材列表。 */
  listClips: () => Promise<ClipAsset[]>;
  /** 删除指定切片记录（位于应用切片目录内的 MP4 会同步清理，导入的外部本地原视频仅移除列表项）。 */
  removeClip: (clipId: string) => Promise<void>;
  /** 开始录制指定直播间并开启 2s fMP4/HLS 时移缓存。 */
  startRecording: (req: StartRecordingRequest) => Promise<LiveRoomCard>;
  /** 停止指定直播间录制并优雅刷盘分段。 */
  stopRecording: (roomId: number) => Promise<LiveRoomCard>;
  /** 执行秒级无损粗剪导出。 */
  exportLosslessClip: (req: TimeshiftClipRequest) => Promise<TimeshiftClipResult>;
  /** 扫描并列出本机系统字体（含 `/fonts/<file>` 访问地址）。 */
  listSystemFonts: () => Promise<SystemFontItem[]>;
  /** 打开原生文件选择对话框挑选本地视频文件。 */
  pickLocalVideoFile: () => Promise<string | null>;
  /** 打开原生文件选择对话框挑选干声音频/视频或 `.zip` 模型包。 */
  pickLocalFile: (title: string, extensions: string[]) => Promise<string | null>;
  /** 打开原生文件夹选择对话框挑选自定义录制或输出目录。 */
  pickDirectory: (title?: string) => Promise<string | null>;
  /** 列出应用内可下载的 AI 语音识别与声纹模型资产状态。 */
  listAiModelAssets: () => Promise<AiModelAssetStatus[]>;
  /** 触发后台异步下载指定 AI 或声纹模型（支持国内加速镜像）。 */
  downloadAiModelAsset: (req: DownloadModelRequest) => Promise<AiModelAssetStatus>;
  /** 取消正在进行的模型下载任务并清理 `.part` 临时文件。 */
  cancelAiModelDownload: (assetId: string) => Promise<void>;
  /** 删除用户模型目录中已下载的指定模型文件以释放空间。 */
  deleteAiModelAsset: (assetId: string) => Promise<void>;
  /** 将本地视频路径注册至本地流媒体服务以获得可预览的 HTTP Range 播放地址。 */
  registerLocalVideo: (videoPath: string) => Promise<RegisteredLocalMedia>;
  /** 查询当前 B 站账号登录状态。 */
  getBiliAuthStatus: () => Promise<BiliAuthStatus>;
  /** 申请 B 站 App 扫码登录二维码。 */
  generateBiliQr: () => Promise<BiliQrCodeSession>;
  /** 轮询 B 站扫码登录结果。 */
  pollBiliQr: (qrcodeKey: string) => Promise<BiliQrPollResult>;
  /** 手动粘贴 Cookie (SESSDATA) 登录 B 站。 */
  loginBiliCookie: (cookie: string) => Promise<BiliAuthStatus>;
  /** 退出 B 站账号登录并清除本地 Cookie。 */
  logoutBili: () => Promise<BiliAuthStatus>;
  /** 主动联机检测当前已保存的 B 站 Cookie 是否过期或失效。 */
  checkBiliCookieValid: () => Promise<BiliCookieCheckResult>;
  /** 查询 Python AI Sidecar 健康状态与显存占用。 */
  getAiWorkerHealth: () => Promise<AiWorkerHealth>;
  /** 列出所有可用声纹模型包（含内置 `preset_asoul`）。 */
  listVoiceprintModels: () => Promise<VoiceprintModelPack[]>;
  /** 导入第三方 `.zip` 声纹模型包并热加载注册。 */
  importVoiceprintModelPack: (req: ImportModelPackRequest) => Promise<VoiceprintModelPack>;
  /** 列出本地 SQLite 声纹库中已注册的自定义主播。 */
  listEnrolledSpeakers: () => Promise<EnrolledSpeaker[]>;
  /** 上传/指定 10~30s 干声样本提取特征向量并存入 SQLite。 */
  enrollCustomSpeaker: (req: EnrollSpeakerRequest) => Promise<EnrolledSpeaker>;
  /** 删除本地声纹库中的自定义主播。 */
  deleteEnrolledSpeaker: (speakerId: string) => Promise<void>;
  /** 运行四阶段 AI 字幕、声纹识别与叠麦分轨流水线。 */
  runAiSubtitlePipeline: (req: AiTranscribeRequest) => Promise<AiTranscribeResult>;
  /** 使用 FFmpeg 将 ASS 字幕硬压输出成片。 */
  exportBurnInVideo: (req: BurnInExportRequest) => Promise<BurnInExportResult>;
  /** 读取并统计指定弹幕/SC XML 文件中的弹幕与 SC 数量。 */
  inspectDanmakuXml: (xmlPath: string) => Promise<DanmakuXmlSummary>;
  /** 读取指定弹幕/SC XML 文件全部条目，用于画布实时渲染预览。 */
  loadDanmakuXmlEvents: (xmlPath: string) => Promise<DanmakuOverlayData>;
  /** 一次勾选多种方案（纯视频 / 纯字幕 / 带弹幕 / 带 SC / 全量）同时批量导出成片。 */
  exportMultiVariantVideo: (req: MultiVariantExportRequest) => Promise<MultiVariantExportResult>;
  /** 在系统资源管理器（Explorer / Finder）中打开并定位选中指定切片或目录。 */
  revealInExplorer: (path: string) => Promise<void>;
  /** 取消正在运行的长任务。 */
  cancelTask: (taskId: string) => Promise<void>;
  /** 订阅后端实时任务进度事件，返回取消订阅函数。 */
  onTaskProgress: (handler: (event: TaskProgressEvent) => void) => Promise<() => void>;
}
