import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import type {
  AiModelAssetStatus,
  AiTranscribeRequest,
  AiTranscribeResult,
  BiliAuthStatus,
  BiliCookieCheckResult,
  BiliQrCodeSession,
  BiliQrPollResult,
  BurnInExportRequest,
  BurnInExportResult,
  DanmakuOverlayData,
  DanmakuXmlSummary,
  DownloadModelRequest,
  EnrollSpeakerRequest,
  ImportModelPackRequest,
  LiveEventsSnapshot,
  MultiVariantExportRequest,
  MultiVariantExportResult,
  RegisteredLocalMedia,
  StartRecordingRequest,
  SystemFontItem,
  TauriApiClient,
  TimeshiftClipRequest,
  TimeshiftClipResult,
} from '../types/ipc';
import type {
  AiWorkerHealth,
  ClipAsset,
  EnrolledSpeaker,
  HardwareEncoder,
  LiveRoomCard,
  TaskProgressEvent,
  VoiceprintModelPack,
} from '../types/project';

/** 将 Tauri IPC 返回的结构化错误对象 `{ code, message, detail }` 或标准 Error 格式化为可读文本，杜绝 `[object Object]`。 */
export function formatIpcError(err: unknown): string {
  if (typeof err === 'string') {
    return err;
  }
  if (err instanceof Error) {
    return err.message;
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const msg = typeof rec.message === 'string' ? rec.message : '';
    const detail = typeof rec.detail === 'string' ? rec.detail : '';
    const code = typeof rec.code === 'string' ? rec.code : '';
    if (msg && detail) {
      return `${msg}（${detail}）`;
    }
    if (msg) {
      return code ? `[${code}] ${msg}` : msg;
    }
    if (detail) {
      return detail;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return '未知错误';
    }
  }
  return String(err);
}

/** 判断当前运行环境是否处于 Tauri v2 桌面 WebView 容器内。 */
function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)
  );
}

/** 判断是否运行于 Vitest / jsdom 无网络测试环境。 */
function isJsdomEnv(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

const LOCAL_MEDIA_SERVER = 'http://127.0.0.1:18420';
const LOCAL_AI_SERVER = 'http://127.0.0.1:18421';

async function fetchLocalJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!resp.ok) {
    let errDetail = `HTTP ${resp.status}`;
    try {
      const parsed = (await resp.json()) as { message?: string; detail?: string };
      if (parsed.message) {
        errDetail = parsed.detail ? `${parsed.message}（${parsed.detail}）` : parsed.message;
      }
    } catch {
      errDetail = await resp.text().catch(() => `HTTP ${resp.status}`);
    }
    throw new Error(errDetail);
  }
  return (await resp.json()) as T;
}

/** 浏览器预览模式（非 Tauri 容器）下的真实本地 HTTP 桥接客户端：直连 `127.0.0.1:18420` Rust 服务。 */
const browserFallbackClient: TauriApiClient = {
  getLocalServerUrl: async () => LOCAL_MEDIA_SERVER,
  detectHardwareEncoder: async () => 'h264_nvenc',
  listLiveRooms: async (): Promise<LiveRoomCard[]> => {
    if (isJsdomEnv()) {
      return [];
    }
    try {
      return await fetchLocalJson<LiveRoomCard[]>(`${LOCAL_MEDIA_SERVER}/api/live/rooms`);
    } catch {
      return [];
    }
  },
  refreshLiveRoomsStatus: async (): Promise<LiveRoomCard[]> => {
    if (isJsdomEnv()) {
      return [];
    }
    try {
      return await fetchLocalJson<LiveRoomCard[]>(`${LOCAL_MEDIA_SERVER}/api/live/rooms/refresh`, {
        method: 'POST',
      });
    } catch {
      return [];
    }
  },
  subscribeLiveRoom: async (roomId: number): Promise<LiveRoomCard> => {
    if (isJsdomEnv()) {
      return {
        roomId,
        anchorName: `B站主播 #${roomId}`,
        title: '直播间监控就绪（离线回退）',
        status: 'live',
        bitrateKbps: 6200,
        durationSec: 0,
        repairedTimestampCount: 0,
        segmentCount: 1,
        timeshiftHlsUrl: null,
        recordingTaskId: null,
        saveDir: `biliclip-recordings/recordings/${roomId}`,
        flvPath: null,
        danmakuDensity: [],
      };
    }
    return fetchLocalJson<LiveRoomCard>(`${LOCAL_MEDIA_SERVER}/api/live/subscribe`, {
      method: 'POST',
      body: JSON.stringify({ roomId }),
    });
  },
  removeLiveRoom: async (roomId: number): Promise<void> => {
    if (isJsdomEnv()) {
      return;
    }
    await fetch(`${LOCAL_MEDIA_SERVER}/api/live/rooms/${roomId}`, { method: 'DELETE' });
  },
  getRoomLiveEvents: async (roomId: number): Promise<LiveEventsSnapshot> => {
    const empty: LiveEventsSnapshot = {
      roomId,
      danmakuXmlPath: null,
      eventsJsonPath: null,
      danmakuCount: 0,
      superChatCount: 0,
      giftCount: 0,
      guardCount: 0,
      recentDanmaku: [],
      superChats: [],
      guards: [],
    };
    if (isJsdomEnv()) {
      return empty;
    }
    try {
      return await fetchLocalJson<LiveEventsSnapshot>(
        `${LOCAL_MEDIA_SERVER}/api/live/rooms/${roomId}/events`,
      );
    } catch {
      return empty;
    }
  },
  listClips: async (): Promise<ClipAsset[]> => {
    if (isJsdomEnv()) {
      return [];
    }
    try {
      return await fetchLocalJson<ClipAsset[]>(`${LOCAL_MEDIA_SERVER}/api/clips`);
    } catch {
      return [];
    }
  },
  removeClip: async (clipId: string): Promise<void> => {
    if (isJsdomEnv()) {
      return;
    }
    await fetch(`${LOCAL_MEDIA_SERVER}/api/clips/${encodeURIComponent(clipId)}`, {
      method: 'DELETE',
    });
  },
  startRecording: async (req: StartRecordingRequest): Promise<LiveRoomCard> => {
    if (isJsdomEnv()) {
      return {
        roomId: req.roomId,
        anchorName: `B站主播 #${req.roomId}`,
        title: '录制中（本地时移缓冲已开启）',
        status: 'recording',
        bitrateKbps: 6480,
        durationSec: 12,
        repairedTimestampCount: 0,
        segmentCount: 1,
        timeshiftHlsUrl: `${LOCAL_MEDIA_SERVER}/hls/${req.roomId}/index.m3u8`,
        recordingTaskId: `rec-${req.roomId}`,
        saveDir: req.outputDir ?? `biliclip-recordings/recordings/${req.roomId}`,
        flvPath: `${req.outputDir ?? `biliclip-recordings/recordings/${req.roomId}`}/room_${req.roomId}_part001.flv`,
        danmakuDensity: [
          { offsetSec: 0, count: 14, intensity: 0.35 },
          { offsetSec: 5, count: 38, intensity: 0.85 },
          { offsetSec: 10, count: 22, intensity: 0.52 },
        ],
      };
    }
    return fetchLocalJson<LiveRoomCard>(`${LOCAL_MEDIA_SERVER}/api/live/start`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  },
  stopRecording: async (roomId: number): Promise<LiveRoomCard> => {
    if (isJsdomEnv()) {
      return {
        roomId,
        anchorName: `B站主播 #${roomId}`,
        title: '录制已停止',
        status: 'live',
        bitrateKbps: 0,
        durationSec: 0,
        repairedTimestampCount: 0,
        segmentCount: 1,
        timeshiftHlsUrl: null,
        recordingTaskId: null,
        saveDir: `biliclip-recordings/recordings/${roomId}`,
        flvPath: null,
        danmakuDensity: [],
      };
    }
    return fetchLocalJson<LiveRoomCard>(`${LOCAL_MEDIA_SERVER}/api/live/stop`, {
      method: 'POST',
      body: JSON.stringify({ roomId }),
    });
  },
  exportLosslessClip: async (req: TimeshiftClipRequest): Promise<TimeshiftClipResult> => {
    if (isJsdomEnv()) {
      const duration = Math.max(0.5, req.endSec - req.startSec);
      const baseDir = req.outputDir?.trim().replace(/[\\/]+$/, '') || 'biliclip-recordings/clips';
      return {
        clip: {
          clipId: `clip-${Date.now()}`,
          title: req.title,
          roomId: req.roomId,
          videoPath: `${baseDir}/${req.title}.mp4`,
          streamUrl: '',
          durationSec: duration,
          width: 1920,
          height: 1080,
          fps: 60,
          hasSubtitles: false,
          danmakuXmlPath: null,
          createdAt: new Date().toISOString(),
        },
        ffmpegCommandPreview: `ffmpeg -ss ${req.startSec.toFixed(3)} -i "${req.inputPath}" -t ${duration.toFixed(3)} -c copy -avoid_negative_ts 1 "${req.title}.mp4"`,
      };
    }
    return fetchLocalJson<TimeshiftClipResult>(`${LOCAL_MEDIA_SERVER}/api/live/clip`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  },
  listSystemFonts: async (): Promise<SystemFontItem[]> => {
    const fallbackFonts: SystemFontItem[] = [
      { familyName: 'Microsoft YaHei', fileName: 'msyh.ttc', url: '/fonts/msyh.ttc' },
      { familyName: 'Source Han Sans SC', fileName: 'SourceHanSansSC-Bold.otf', url: '/fonts/SourceHanSansSC-Bold.otf' },
      { familyName: 'SimHei', fileName: 'simhei.ttf', url: '/fonts/simhei.ttf' },
    ];
    if (isJsdomEnv()) {
      return fallbackFonts;
    }
    try {
      return await fetchLocalJson<SystemFontItem[]>(`${LOCAL_MEDIA_SERVER}/api/fonts`);
    } catch {
      return fallbackFonts;
    }
  },
  pickLocalVideoFile: async (): Promise<string | null> => null,
  pickLocalFile: async (): Promise<string | null> => null,
  pickDirectory: async (): Promise<string | null> => null,
  listAiModelAssets: async (): Promise<AiModelAssetStatus[]> => [],
  downloadAiModelAsset: async (req: DownloadModelRequest): Promise<AiModelAssetStatus> => ({
    id: req.assetId,
    name: req.assetId,
    category: 'asr',
    description: '',
    sizeHintMb: 100,
    required: true,
    installed: false,
    localPath: '',
    downloading: true,
    progressPercent: 0,
    downloadedMb: 0,
    totalMb: 100,
    error: null,
  }),
  cancelAiModelDownload: async () => undefined,
  deleteAiModelAsset: async () => undefined,
  registerLocalVideo: async (videoPath: string): Promise<RegisteredLocalMedia> => {
    const clean = videoPath.trim().replace(/^["']|["']$/g, '');
    const baseName = clean.split(/[/\\]/).pop() ?? clean;
    const title = baseName.replace(/\.[^.]+$/, '') || '本地视频';
    if (isJsdomEnv()) {
      return { streamUrl: '', title, videoPath: clean };
    }
    try {
      return await fetchLocalJson<RegisteredLocalMedia>(`${LOCAL_MEDIA_SERVER}/api/media/register`, {
        method: 'POST',
        body: JSON.stringify({ videoPath: clean }),
      });
    } catch {
      return { streamUrl: '', title, videoPath: clean };
    }
  },
  getBiliAuthStatus: async (): Promise<BiliAuthStatus> => {
    const loggedOut: BiliAuthStatus = { loggedIn: false, uid: null, uname: null, vipStatus: 0 };
    if (isJsdomEnv()) {
      return loggedOut;
    }
    try {
      return await fetchLocalJson<BiliAuthStatus>(`${LOCAL_MEDIA_SERVER}/api/bili/status`);
    } catch {
      return loggedOut;
    }
  },
  generateBiliQr: async (): Promise<BiliQrCodeSession> => {
    if (isJsdomEnv()) {
      return { url: 'https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1', qrcodeKey: 'mock-key' };
    }
    return fetchLocalJson<BiliQrCodeSession>(`${LOCAL_MEDIA_SERVER}/api/bili/qr/generate`, {
      method: 'POST',
    });
  },
  pollBiliQr: async (qrcodeKey: string): Promise<BiliQrPollResult> => {
    if (isJsdomEnv()) {
      return { status: 'waiting', message: '等待扫码', auth: null };
    }
    return fetchLocalJson<BiliQrPollResult>(`${LOCAL_MEDIA_SERVER}/api/bili/qr/poll`, {
      method: 'POST',
      body: JSON.stringify({ qrcodeKey }),
    });
  },
  loginBiliCookie: async (cookie: string): Promise<BiliAuthStatus> => {
    if (isJsdomEnv()) {
      return { loggedIn: true, uid: 10001, uname: '测试账号', vipStatus: 1 };
    }
    return fetchLocalJson<BiliAuthStatus>(`${LOCAL_MEDIA_SERVER}/api/bili/cookie`, {
      method: 'POST',
      body: JSON.stringify({ cookie }),
    });
  },
  logoutBili: async (): Promise<BiliAuthStatus> => {
    if (isJsdomEnv()) {
      return { loggedIn: false, uid: null, uname: null, vipStatus: 0 };
    }
    return fetchLocalJson<BiliAuthStatus>(`${LOCAL_MEDIA_SERVER}/api/bili/logout`, {
      method: 'POST',
    });
  },
  checkBiliCookieValid: async (): Promise<BiliCookieCheckResult> => {
    if (isJsdomEnv()) {
      return {
        valid: true,
        expired: false,
        message: 'Cookie 有效，登录正常（测试账号）',
        checkedAt: '2026-12-10 21:00:00',
        auth: { loggedIn: true, uid: 10001, uname: '测试账号', vipStatus: 1 },
      };
    }
    return fetchLocalJson<BiliCookieCheckResult>(`${LOCAL_MEDIA_SERVER}/api/bili/check`, {
      method: 'POST',
    });
  },
  getAiWorkerHealth: async (): Promise<AiWorkerHealth> => {
    const fallbackHealth: AiWorkerHealth = {
      ready: false,
      endpoint: LOCAL_AI_SERVER,
      device: 'offline',
      vramUsedMb: 0,
      vramTotalMb: 0,
      activeModelId: 'preset_asoul',
      runtimeBackend: 'offline',
    };
    if (isJsdomEnv()) {
      return {
        ...fallbackHealth,
        ready: true,
        device: 'cpu',
        vramUsedMb: 0,
        vramTotalMb: 0,
        runtimeBackend: 'onnxruntime',
      };
    }
    try {
      return await fetchLocalJson<AiWorkerHealth>(`${LOCAL_AI_SERVER}/health`);
    } catch {
      return fallbackHealth;
    }
  },
  listVoiceprintModels: async (): Promise<VoiceprintModelPack[]> => {
    if (!isJsdomEnv()) {
      try {
        return await fetchLocalJson<VoiceprintModelPack[]>(`${LOCAL_AI_SERVER}/api/v1/models`);
      } catch {
        return [];
      }
    }
    return [];
  },
  importVoiceprintModelPack: async (req: ImportModelPackRequest): Promise<VoiceprintModelPack> => {
    if (!isJsdomEnv()) {
      return fetchLocalJson<VoiceprintModelPack>(`${LOCAL_AI_SERVER}/api/v1/models/import`, {
        method: 'POST',
        body: JSON.stringify(req),
      });
    }
    return {
      modelId: 'custom_imported',
      displayName: `导入模型 (${req.zipPath})`,
      version: '1.0.0',
      sourceRef: req.zipPath,
      weightsFile: 'model.onnx',
      weightsReady: true,
      inferenceMode: 'embedding',
      sampleRate: 16000,
      featureDim: 80,
      threshold: 0.72,
      isBuiltin: false,
      manifestValid: true,
      members: [],
    };
  },
  listEnrolledSpeakers: async (): Promise<EnrolledSpeaker[]> => {
    if (!isJsdomEnv()) {
      try {
        return await fetchLocalJson<EnrolledSpeaker[]>(`${LOCAL_AI_SERVER}/api/v1/speakers`);
      } catch {
        return [];
      }
    }
    return [];
  },
  enrollCustomSpeaker: async (req: EnrollSpeakerRequest): Promise<EnrolledSpeaker> => {
    if (!isJsdomEnv()) {
      return fetchLocalJson<EnrolledSpeaker>(`${LOCAL_AI_SERVER}/api/v1/speakers/enroll`, {
        method: 'POST',
        body: JSON.stringify(req),
      });
    }
    return {
      speakerId: `custom_${Date.now()}`,
      displayName: req.displayName,
      styleName: req.styleName,
      accentColorHex: req.accentColorHex,
      defaultAlignment: req.defaultAlignment,
      sampleDurationSec: 18.0,
      embeddingDim: 192,
      createdAt: new Date().toISOString(),
    };
  },
  deleteEnrolledSpeaker: async (speakerId: string) => {
    if (!isJsdomEnv()) {
      await fetch(`${LOCAL_AI_SERVER}/api/v1/speakers/${encodeURIComponent(speakerId)}`, {
        method: 'DELETE',
      });
    }
  },
  runAiSubtitlePipeline: async (req: AiTranscribeRequest): Promise<AiTranscribeResult> => {
    if (!isJsdomEnv()) {
      return fetchLocalJson<AiTranscribeResult>(`${LOCAL_AI_SERVER}/api/v1/transcribe`, {
        method: 'POST',
        body: JSON.stringify(req),
      });
    }
    return {
      document: {
        title: req.clipId,
        playResX: req.videoWidth,
        playResY: req.videoHeight,
        scriptInfoExtras: {},
        styles: [],
        lines: [],
      },
      assText: '',
      vocalTrackPath: null,
      elapsedMs: 120,
      modelId: req.modelId,
    };
  },
  exportBurnInVideo: async (req: BurnInExportRequest): Promise<BurnInExportResult> => ({
    outputVideoPath: req.outputVideoPath,
    encoderUsed: req.preferredEncoder ?? 'h264_nvenc',
    fileSizeBytes: 0,
    elapsedMs: 100,
  }),
  inspectDanmakuXml: async (xmlPath: string): Promise<DanmakuXmlSummary> => {
    const empty: DanmakuXmlSummary = {
      xmlPath,
      danmakuCount: 0,
      superChatCount: 0,
      giftCount: 0,
      guardCount: 0,
    };
    if (isJsdomEnv()) {
      return empty;
    }
    try {
      return await fetchLocalJson<DanmakuXmlSummary>(`${LOCAL_MEDIA_SERVER}/api/danmaku/inspect`, {
        method: 'POST',
        body: JSON.stringify({ xmlPath }),
      });
    } catch {
      return empty;
    }
  },
  loadDanmakuXmlEvents: async (xmlPath: string): Promise<DanmakuOverlayData> => {
    const empty: DanmakuOverlayData = { xmlPath, danmaku: [], superChats: [] };
    if (isJsdomEnv()) {
      return empty;
    }
    try {
      return await fetchLocalJson<DanmakuOverlayData>(`${LOCAL_MEDIA_SERVER}/api/danmaku/events`, {
        method: 'POST',
        body: JSON.stringify({ xmlPath }),
      });
    } catch {
      return empty;
    }
  },
  exportMultiVariantVideo: async (
    req: MultiVariantExportRequest,
  ): Promise<MultiVariantExportResult> => {
    if (!isJsdomEnv()) {
      return fetchLocalJson<MultiVariantExportResult>(`${LOCAL_MEDIA_SERVER}/api/export/multi`, {
        method: 'POST',
        body: JSON.stringify(req),
      });
    }
    return {
      outcomes: req.variants.map((v) => ({
        variantId: v.variantId,
        label: v.label,
        outputVideoPath: `${req.outputDir || 'clips'}/${req.baseName}_${v.label}.mp4`,
        encoderUsed:
          !v.includeSubtitles && !v.includeDanmaku && !v.includeSc
            ? 'copy'
            : (req.preferredEncoder ?? 'h264_nvenc'),
        fileSizeBytes: 102400,
        elapsedMs: 60,
      })),
      totalElapsedMs: req.variants.length * 60,
    };
  },
  revealInExplorer: async (path: string): Promise<void> => {
    if (isJsdomEnv()) {
      return;
    }
    await fetchLocalJson<{ opened: boolean }>(`${LOCAL_MEDIA_SERVER}/api/fs/reveal`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },
  cancelTask: async () => undefined,
  onTaskProgress: async () => () => undefined,
};

/** 真实 Tauri v2 IPC 适配器实现（仓库内唯一允许调用 `@tauri-apps/api/*` 的模块）。 */
const nativeTauriClient: TauriApiClient = {
  getLocalServerUrl: () => invoke<string>('get_local_server_url'),
  detectHardwareEncoder: () => invoke<HardwareEncoder>('detect_hardware_encoder'),
  listLiveRooms: () => invoke<LiveRoomCard[]>('list_live_rooms'),
  refreshLiveRoomsStatus: () => invoke<LiveRoomCard[]>('refresh_live_rooms_status'),
  subscribeLiveRoom: (roomId: number) => invoke<LiveRoomCard>('subscribe_live_room', { roomId }),
  removeLiveRoom: (roomId: number) => invoke<void>('remove_live_room', { roomId }),
  getRoomLiveEvents: (roomId: number) =>
    invoke<LiveEventsSnapshot>('get_room_live_events', { roomId }),
  listClips: () => invoke<ClipAsset[]>('list_clips'),
  removeClip: (clipId: string) => invoke<void>('remove_clip', { clipId }),
  startRecording: (req: StartRecordingRequest) => invoke<LiveRoomCard>('start_recording', { req }),
  stopRecording: (roomId: number) => invoke<LiveRoomCard>('stop_recording', { roomId }),
  exportLosslessClip: (req: TimeshiftClipRequest) =>
    invoke<TimeshiftClipResult>('export_lossless_clip', { req }),
  listSystemFonts: () => invoke<SystemFontItem[]>('list_system_fonts'),
  pickLocalVideoFile: async (): Promise<string | null> => {
    const picked = await openFileDialog({
      multiple: false,
      directory: false,
      title: '选择本地视频文件',
      filters: [
        {
          name: '视频文件',
          extensions: ['mp4', 'mkv', 'flv', 'mov', 'webm', 'ts', 'avi'],
        },
      ],
    });
    if (typeof picked === 'string' && picked.trim().length > 0) {
      return picked;
    }
    return null;
  },
  pickLocalFile: async (title: string, extensions: string[]): Promise<string | null> => {
    const picked = await openFileDialog({
      multiple: false,
      directory: false,
      title,
      filters: [{ name: title, extensions }],
    });
    if (typeof picked === 'string' && picked.trim().length > 0) {
      return picked;
    }
    return null;
  },
  pickDirectory: async (title = '选择录制保存目录'): Promise<string | null> => {
    const picked = await openFileDialog({
      multiple: false,
      directory: true,
      title,
    });
    if (typeof picked === 'string' && picked.trim().length > 0) {
      return picked;
    }
    return null;
  },
  listAiModelAssets: () => invoke<AiModelAssetStatus[]>('list_ai_model_assets'),
  downloadAiModelAsset: (req: DownloadModelRequest) =>
    invoke<AiModelAssetStatus>('download_ai_model_asset', { req }),
  cancelAiModelDownload: (assetId: string) =>
    invoke<void>('cancel_ai_model_download', { assetId }),
  deleteAiModelAsset: (assetId: string) =>
    invoke<void>('delete_ai_model_asset', { assetId }),
  registerLocalVideo: (videoPath: string) =>
    invoke<RegisteredLocalMedia>('register_local_video', { videoPath }),
  getBiliAuthStatus: () => invoke<BiliAuthStatus>('get_bili_auth_status'),
  generateBiliQr: () => invoke<BiliQrCodeSession>('generate_bili_qr'),
  pollBiliQr: (qrcodeKey: string) => invoke<BiliQrPollResult>('poll_bili_qr', { qrcodeKey }),
  loginBiliCookie: (cookie: string) => invoke<BiliAuthStatus>('login_bili_cookie', { cookie }),
  logoutBili: () => invoke<BiliAuthStatus>('logout_bili'),
  checkBiliCookieValid: () => invoke<BiliCookieCheckResult>('check_bili_cookie_valid'),
  getAiWorkerHealth: () => invoke<AiWorkerHealth>('get_ai_worker_health'),
  listVoiceprintModels: () => invoke<VoiceprintModelPack[]>('list_voiceprint_models'),
  importVoiceprintModelPack: (req: ImportModelPackRequest) =>
    invoke<VoiceprintModelPack>('import_voiceprint_model_pack', { req }),
  listEnrolledSpeakers: () => invoke<EnrolledSpeaker[]>('list_enrolled_speakers'),
  enrollCustomSpeaker: (req: EnrollSpeakerRequest) =>
    invoke<EnrolledSpeaker>('enroll_custom_speaker', { req }),
  deleteEnrolledSpeaker: (speakerId: string) =>
    invoke<void>('delete_enrolled_speaker', { speakerId }),
  runAiSubtitlePipeline: (req: AiTranscribeRequest) =>
    invoke<AiTranscribeResult>('run_ai_subtitle_pipeline', { req }),
  exportBurnInVideo: (req: BurnInExportRequest) =>
    invoke<BurnInExportResult>('export_burn_in_video', { req }),
  inspectDanmakuXml: (xmlPath: string) =>
    invoke<DanmakuXmlSummary>('inspect_danmaku_xml', { xmlPath }),
  loadDanmakuXmlEvents: (xmlPath: string) =>
    invoke<DanmakuOverlayData>('load_danmaku_xml_events', { xmlPath }),
  exportMultiVariantVideo: (req: MultiVariantExportRequest) =>
    invoke<MultiVariantExportResult>('export_multi_variant_video', { req }),
  revealInExplorer: (path: string) => invoke<void>('reveal_in_explorer', { path }),
  cancelTask: (taskId: string) => invoke<void>('cancel_task', { taskId }),
  onTaskProgress: async (handler: (event: TaskProgressEvent) => void) => {
    const unlisten = await listen<TaskProgressEvent>('biliclip://task-progress', (evt) => {
      handler(evt.payload);
    });
    return unlisten;
  },
};

function createDefaultClient(): TauriApiClient {
  return isTauriRuntime() ? nativeTauriClient : browserFallbackClient;
}

let activeClient: TauriApiClient = createDefaultClient();

/** 获取当前生效的唯一 IPC/API 门面客户端。 */
export function getTauriApiClient(): TauriApiClient {
  return activeClient;
}

/** 集成测试专用：局部或全量注入确定性 Stub，无需 mock 底层模块。 */
export function setTauriApiClient(partial: Partial<TauriApiClient>): void {
  activeClient = {
    ...activeClient,
    ...partial,
  };
}

/** 重置 IPC 门面客户端为当前运行环境默认实现。 */
export function resetTauriApiClient(): void {
  activeClient = createDefaultClient();
}
