import { create } from 'zustand';

const SETTINGS_STORAGE_KEY = 'biliclip_studio_settings_v1';

interface PersistedSettingsPayload {
  defaultExportQuality?: number;
  customRecordingDir?: string;
  customExportDir?: string;
  recordingQualityQn?: number;
  autoRecordOnLive?: boolean;
  autoRecordPollIntervalSec?: number;
}

function loadPersistedSettings(): PersistedSettingsPayload {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {};
    }
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as PersistedSettingsPayload;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('读取本地录制与导出设置失败，已使用默认值:', err);
    return {};
  }
}

function savePersistedSettings(payload: PersistedSettingsPayload): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn('持久化本地录制与导出设置失败:', err);
  }
}

/** 持久化快捷键、自定义录播/导出目录、自动开播录制与压制导出偏好设置 Store。 */
export interface SettingsStoreState {
  /** 默认压制恒定质量值（NVENC `-cq` / libx264 `-crf`）。 */
  defaultExportQuality: number;
  /** 自定义直播录制保存根目录（留空使用工作区默认 `recordings` 目录，自动持久化）。 */
  customRecordingDir: string;
  /** 自定义视频导出与无损切片保存目录（留空使用工作区默认 `clips` 目录，自动持久化并同步至导出弹窗）。 */
  customExportDir: string;
  /** B 站直播录制画质编号（10000=原画、20000=4K、400=蓝光1080P、250=超清720P、150=高清、80=流畅）。 */
  recordingQualityQn: number;
  /** 是否开启自动检测已订阅直播间开播并自动开始录制。 */
  autoRecordOnLive: boolean;
  /** 自动检测直播开播状态的轮询间隔（秒，范围 10~300，默认 30）。 */
  autoRecordPollIntervalSec: number;
  /** 全局设置弹窗开关状态。 */
  settingsModalOpen: boolean;
  /** 快捷键映射表。 */
  shortcuts: {
    togglePlay: string;
    markIn: string;
    markOut: string;
    stepBack: string;
    stepForward: string;
    undo: string;
    redo: string;
  };
  setDefaultExportQuality: (q: number) => void;
  setCustomRecordingDir: (dir: string) => void;
  setCustomExportDir: (dir: string) => void;
  setRecordingQualityQn: (qn: number) => void;
  setAutoRecordOnLive: (enabled: boolean) => void;
  setAutoRecordPollIntervalSec: (sec: number) => void;
  setSettingsModalOpen: (open: boolean) => void;
}

const initialPersisted = loadPersistedSettings();

function persistSnapshot(s: SettingsStoreState): void {
  savePersistedSettings({
    defaultExportQuality: s.defaultExportQuality,
    customRecordingDir: s.customRecordingDir,
    customExportDir: s.customExportDir,
    recordingQualityQn: s.recordingQualityQn,
    autoRecordOnLive: s.autoRecordOnLive,
    autoRecordPollIntervalSec: s.autoRecordPollIntervalSec,
  });
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  defaultExportQuality:
    typeof initialPersisted.defaultExportQuality === 'number'
      ? initialPersisted.defaultExportQuality
      : 18,
  customRecordingDir:
    typeof initialPersisted.customRecordingDir === 'string'
      ? initialPersisted.customRecordingDir
      : '',
  customExportDir:
    typeof initialPersisted.customExportDir === 'string'
      ? initialPersisted.customExportDir
      : '',
  recordingQualityQn:
    typeof initialPersisted.recordingQualityQn === 'number'
      ? initialPersisted.recordingQualityQn
      : 10000,
  autoRecordOnLive: Boolean(initialPersisted.autoRecordOnLive),
  autoRecordPollIntervalSec:
    typeof initialPersisted.autoRecordPollIntervalSec === 'number'
      ? Math.max(10, Math.min(300, Math.round(initialPersisted.autoRecordPollIntervalSec)))
      : 30,
  settingsModalOpen: false,
  shortcuts: {
    togglePlay: 'Space',
    markIn: 'KeyI',
    markOut: 'KeyO',
    stepBack: 'ArrowLeft',
    stepForward: 'ArrowRight',
    undo: 'Ctrl+Z',
    redo: 'Ctrl+Shift+Z',
  },
  setDefaultExportQuality: (defaultExportQuality) => {
    set({ defaultExportQuality });
    persistSnapshot(get());
  },
  setCustomRecordingDir: (customRecordingDir) => {
    set({ customRecordingDir });
    persistSnapshot(get());
  },
  setCustomExportDir: (customExportDir) => {
    set({ customExportDir });
    persistSnapshot(get());
  },
  setRecordingQualityQn: (recordingQualityQn) => {
    set({ recordingQualityQn });
    persistSnapshot(get());
  },
  setAutoRecordOnLive: (autoRecordOnLive) => {
    set({ autoRecordOnLive });
    persistSnapshot(get());
  },
  setAutoRecordPollIntervalSec: (sec) => {
    const clamped = Math.max(10, Math.min(300, Math.round(sec)));
    set({ autoRecordPollIntervalSec: clamped });
    persistSnapshot(get());
  },
  setSettingsModalOpen: (settingsModalOpen) => set({ settingsModalOpen }),
}));
