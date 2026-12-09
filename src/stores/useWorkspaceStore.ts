import { create } from 'zustand';
import type { BiliAuthStatus, SystemFontItem } from '../types/ipc';
import type {
  AiWorkerHealth,
  ClipAsset,
  EnrolledSpeaker,
  HardwareEncoder,
  LiveRoomCard,
  StudioMode,
  TaskProgressEvent,
  VoiceprintModelPack,
} from '../types/project';
import { INITIAL_CLIPS, INITIAL_LIVE_ROOMS } from '@biliclip/seed';
import { DEFAULT_ASOUL_MODEL_PACK } from '../utils/presetConfig';

/** 直播间监控、切片列表、声纹模型库与任务进度工作区 Store。 */
export interface WorkspaceStoreState {
  /** 当前顶部视图模式。 */
  mode: StudioMode;
  /** 已订阅直播间卡片列表。 */
  liveRooms: LiveRoomCard[];
  /** 已截取/导入的切片列表。 */
  clips: ClipAsset[];
  /** 当前选中的直播间号（用于时移监控）。 */
  activeRoomId: number | null;
  /** 当前在视频画布中加载的切片 ID。 */
  activeClipId: string | null;
  /** 可用声纹模型包列表（默认首项为 `preset_asoul`）。 */
  voiceprintModels: VoiceprintModelPack[];
  /** 当前选中的声纹模型 ID。 */
  activeModelId: string;
  /** 声纹判定余弦相似度/分类阈值。 */
  threshold: number;
  /** 是否开启人声分离（BS-RoFormer / Demucs）。 */
  enableVocalSeparation: boolean;
  /** 是否开启双人叠麦防遮挡分轨。 */
  enableOverlapDetection: boolean;
  /** 本地 SQLite 声纹库中已录入的自定义主播列表。 */
  enrolledSpeakers: EnrolledSpeaker[];
  /** 本机系统字体列表（来自 Rust `axum /api/fonts`）。 */
  systemFonts: SystemFontItem[];
  /** AI Sidecar 健康与显存状态。 */
  workerHealth: AiWorkerHealth;
  /** 当前探测到的最佳硬件编码器。 */
  hardwareEncoder: HardwareEncoder;
  /** 当前运行中的异步任务实时进度（用于 < 50ms 即时反馈）。 */
  activeTask: TaskProgressEvent | null;
  /** 当前正在执行 AI 字幕生成的切片 ID（非空时全局锁定所有视频的生成按钮，防止并发冲突）。 */
  aiGeneratingClipId: string | null;
  /** B 站账号登录状态（登录后自动获取原画高清直播流）。 */
  biliAuth: BiliAuthStatus;

  setMode: (mode: StudioMode) => void;
  setLiveRooms: (rooms: LiveRoomCard[]) => void;
  upsertLiveRoom: (room: LiveRoomCard) => void;
  removeLiveRoom: (roomId: number) => void;
  setActiveRoom: (roomId: number | null) => void;
  setClips: (clips: ClipAsset[]) => void;
  addClip: (clip: ClipAsset) => void;
  removeClip: (clipId: string) => void;
  setActiveClip: (clipId: string | null) => void;
  markClipSubtitled: (clipId: string) => void;
  setVoiceprintModels: (models: VoiceprintModelPack[]) => void;
  addVoiceprintModel: (pack: VoiceprintModelPack) => void;
  setActiveModelId: (modelId: string) => void;
  setThreshold: (threshold: number) => void;
  setEnableVocalSeparation: (enabled: boolean) => void;
  setEnableOverlapDetection: (enabled: boolean) => void;
  setEnrolledSpeakers: (speakers: EnrolledSpeaker[]) => void;
  addEnrolledSpeaker: (speaker: EnrolledSpeaker) => void;
  removeEnrolledSpeaker: (speakerId: string) => void;
  setSystemFonts: (fonts: SystemFontItem[]) => void;
  setWorkerHealth: (health: AiWorkerHealth) => void;
  setHardwareEncoder: (encoder: HardwareEncoder) => void;
  setActiveTask: (task: TaskProgressEvent | null) => void;
  setAiGeneratingClipId: (clipId: string | null) => void;
  setBiliAuth: (auth: BiliAuthStatus) => void;
  resetWorkspace: () => void;
}

const DEFAULT_WORKER_HEALTH: AiWorkerHealth = {
  ready: false,
  endpoint: 'http://127.0.0.1:18421',
  device: 'connecting',
  vramUsedMb: 0,
  vramTotalMb: 0,
  activeModelId: 'preset_asoul',
  runtimeBackend: 'connecting',
};

const DEFAULT_FONTS: SystemFontItem[] = [];

const DEFAULT_BILI_AUTH: BiliAuthStatus = {
  loggedIn: false,
  uid: null,
  uname: null,
  vipStatus: 0,
};

export const useWorkspaceStore = create<WorkspaceStoreState>((set) => ({
  mode: 'subtitle-workbench',
  liveRooms: INITIAL_LIVE_ROOMS,
  clips: INITIAL_CLIPS,
  activeRoomId: INITIAL_LIVE_ROOMS[0]?.roomId ?? null,
  activeClipId: INITIAL_CLIPS[0]?.clipId ?? null,
  voiceprintModels: [DEFAULT_ASOUL_MODEL_PACK],
  activeModelId: 'preset_asoul',
  threshold: 0.48,
  enableVocalSeparation: true,
  enableOverlapDetection: true,
  enrolledSpeakers: [],
  systemFonts: DEFAULT_FONTS,
  workerHealth: DEFAULT_WORKER_HEALTH,
  hardwareEncoder: 'libx264',
  activeTask: null,
  aiGeneratingClipId: null,
  biliAuth: DEFAULT_BILI_AUTH,

  setMode: (mode) => set({ mode }),

  setLiveRooms: (rooms) =>
    set((state) => ({
      liveRooms: rooms,
      activeRoomId:
        state.activeRoomId !== null && rooms.some((r) => r.roomId === state.activeRoomId)
          ? state.activeRoomId
          : (rooms[0]?.roomId ?? null),
    })),

  upsertLiveRoom: (room) =>
    set((state) => {
      const exists = state.liveRooms.some((r) => r.roomId === room.roomId);
      const next = exists
        ? state.liveRooms.map((r) => (r.roomId === room.roomId ? room : r))
        : [room, ...state.liveRooms];
      return { liveRooms: next };
    }),

  removeLiveRoom: (roomId) =>
    set((state) => {
      const next = state.liveRooms.filter((r) => r.roomId !== roomId);
      const nextActive =
        state.activeRoomId === roomId ? (next[0]?.roomId ?? null) : state.activeRoomId;
      return { liveRooms: next, activeRoomId: nextActive };
    }),

  setActiveRoom: (activeRoomId) => set({ activeRoomId }),

  setClips: (clips) =>
    set((state) => ({
      clips,
      activeClipId:
        state.activeClipId !== null && clips.some((c) => c.clipId === state.activeClipId)
          ? state.activeClipId
          : (clips[0]?.clipId ?? null),
    })),

  addClip: (clip) =>
    set((state) => {
      const deduped = state.clips.filter((c) => c.clipId !== clip.clipId);
      return {
        clips: [clip, ...deduped],
        activeClipId: clip.clipId,
      };
    }),

  removeClip: (clipId) =>
    set((state) => {
      const next = state.clips.filter((c) => c.clipId !== clipId);
      const nextActive =
        state.activeClipId === clipId ? (next[0]?.clipId ?? null) : state.activeClipId;
      return { clips: next, activeClipId: nextActive };
    }),

  setActiveClip: (activeClipId) => set({ activeClipId }),

  markClipSubtitled: (clipId) =>
    set((state) => ({
      clips: state.clips.map((c) => (c.clipId === clipId ? { ...c, hasSubtitles: true } : c)),
    })),

  setVoiceprintModels: (models) =>
    set({
      voiceprintModels: models.length > 0 ? models : [DEFAULT_ASOUL_MODEL_PACK],
    }),

  addVoiceprintModel: (pack) =>
    set((state) => {
      const filtered = state.voiceprintModels.filter((m) => m.modelId !== pack.modelId);
      return { voiceprintModels: [...filtered, pack], activeModelId: pack.modelId };
    }),

  setActiveModelId: (activeModelId) => set({ activeModelId }),
  setThreshold: (threshold) => set({ threshold }),
  setEnableVocalSeparation: (enableVocalSeparation) => set({ enableVocalSeparation }),
  setEnableOverlapDetection: (enableOverlapDetection) => set({ enableOverlapDetection }),
  setEnrolledSpeakers: (enrolledSpeakers) => set({ enrolledSpeakers }),
  addEnrolledSpeaker: (speaker) =>
    set((state) => ({ enrolledSpeakers: [speaker, ...state.enrolledSpeakers] })),
  removeEnrolledSpeaker: (speakerId) =>
    set((state) => ({
      enrolledSpeakers: state.enrolledSpeakers.filter((s) => s.speakerId !== speakerId),
    })),
  setSystemFonts: (fonts) =>
    set({ systemFonts: fonts.length > 0 ? fonts : DEFAULT_FONTS }),
  setWorkerHealth: (workerHealth) => set({ workerHealth }),
  setHardwareEncoder: (hardwareEncoder) => set({ hardwareEncoder }),
  setActiveTask: (activeTask) => set({ activeTask }),
  setAiGeneratingClipId: (aiGeneratingClipId) => set({ aiGeneratingClipId }),
  setBiliAuth: (biliAuth) => set({ biliAuth }),

  resetWorkspace: () =>
    set({
      mode: 'subtitle-workbench',
      liveRooms: INITIAL_LIVE_ROOMS,
      clips: INITIAL_CLIPS,
      activeRoomId: INITIAL_LIVE_ROOMS[0]?.roomId ?? null,
      activeClipId: INITIAL_CLIPS[0]?.clipId ?? null,
      voiceprintModels: [DEFAULT_ASOUL_MODEL_PACK],
      activeModelId: 'preset_asoul',
      threshold: 0.48,
      enableVocalSeparation: true,
      enableOverlapDetection: true,
      enrolledSpeakers: [],
      systemFonts: DEFAULT_FONTS,
      workerHealth: DEFAULT_WORKER_HEALTH,
      hardwareEncoder: 'libx264',
      activeTask: null,
      aiGeneratingClipId: null,
      biliAuth: DEFAULT_BILI_AUTH,
    }),
}));
