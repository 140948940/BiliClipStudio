import { create } from 'zustand';

const SETTINGS_STORAGE_KEY = 'biliclip_studio_settings_v1';

interface PersistedSettingsPayload {
  defaultExportQuality?: number;
  customRecordingDir?: string;
  recordingQualityQn?: number;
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

/** 持久化快捷键、自定义录制目录与压制导出偏好设置 Store。 */
export interface SettingsStoreState {
  /** 默认压制恒定质量值（NVENC `-cq` / libx264 `-crf`）。 */
  defaultExportQuality: number;
  /** 自定义直播录制保存根目录（留空使用工作区默认 `recordings` 目录，自动持久化）。 */
  customRecordingDir: string;
  /** B 站直播录制画质编号（10000=原画、20000=4K、400=蓝光1080P、250=超清720P、150=高清、80=流畅）。 */
  recordingQualityQn: number;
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
  setRecordingQualityQn: (qn: number) => void;
  setSettingsModalOpen: (open: boolean) => void;
}

const initialPersisted = loadPersistedSettings();

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  defaultExportQuality:
    typeof initialPersisted.defaultExportQuality === 'number'
      ? initialPersisted.defaultExportQuality
      : 18,
  customRecordingDir:
    typeof initialPersisted.customRecordingDir === 'string'
      ? initialPersisted.customRecordingDir
      : '',
  recordingQualityQn:
    typeof initialPersisted.recordingQualityQn === 'number'
      ? initialPersisted.recordingQualityQn
      : 10000,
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
    const s = get();
    savePersistedSettings({
      defaultExportQuality,
      customRecordingDir: s.customRecordingDir,
      recordingQualityQn: s.recordingQualityQn,
    });
  },
  setCustomRecordingDir: (customRecordingDir) => {
    set({ customRecordingDir });
    const s = get();
    savePersistedSettings({
      defaultExportQuality: s.defaultExportQuality,
      customRecordingDir,
      recordingQualityQn: s.recordingQualityQn,
    });
  },
  setRecordingQualityQn: (recordingQualityQn) => {
    set({ recordingQualityQn });
    const s = get();
    savePersistedSettings({
      defaultExportQuality: s.defaultExportQuality,
      customRecordingDir: s.customRecordingDir,
      recordingQualityQn,
    });
  },
  setSettingsModalOpen: (settingsModalOpen) => set({ settingsModalOpen }),
}));
