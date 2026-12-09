import { create } from 'zustand';

/** 持久化快捷键与压制导出偏好设置 Store。 */
export interface SettingsStoreState {
  /** 默认压制恒定质量值（NVENC `-cq` / libx264 `-crf`）。 */
  defaultExportQuality: number;
  /** 自定义直播录制保存根目录（留空使用工作区默认 `biliclip-recordings/recordings`）。 */
  customRecordingDir: string;
  /** B 站直播录制画质编号（10000=原画、20000=4K、400=蓝光1080P、250=超清720P、150=高清、80=流畅）。 */
  recordingQualityQn: number;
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
}

export const useSettingsStore = create<SettingsStoreState>((set) => ({
  defaultExportQuality: 18,
  customRecordingDir: '',
  recordingQualityQn: 10000,
  shortcuts: {
    togglePlay: 'Space',
    markIn: 'KeyI',
    markOut: 'KeyO',
    stepBack: 'ArrowLeft',
    stepForward: 'ArrowRight',
    undo: 'Ctrl+Z',
    redo: 'Ctrl+Shift+Z',
  },
  setDefaultExportQuality: (defaultExportQuality) => set({ defaultExportQuality }),
  setCustomRecordingDir: (customRecordingDir) => set({ customRecordingDir }),
  setRecordingQualityQn: (recordingQualityQn) => set({ recordingQualityQn }),
}));
