import { create } from 'zustand';
import { INITIAL_PLAYBACK_SEED } from '@biliclip/seed';

/** 高频播放与时间轴游标状态 Store（供 rAF 画布与非响应式 DOM 高亮订阅，保证 60fps 播放期间 0 React 重渲染）。 */
export interface PlaybackStoreState {
  /** 当前播放时间（秒）。 */
  currentTimeSec: number;
  /** 当前视频/切片总时长（秒）。 */
  durationSec: number;
  /** 是否正在播放。 */
  isPlaying: boolean;
  /** 视频帧率（用于逐帧步进）。 */
  fps: number;
  /** 切片标记入点（In，秒）。 */
  markInSec: number | null;
  /** 切片标记出点（Out，秒）。 */
  markOutSec: number | null;

  /** 设置当前播放位置（秒）。 */
  setCurrentTime: (sec: number) => void;
  /** 设置总时长与帧率。 */
  setMediaMetrics: (durationSec: number, fps: number) => void;
  /** 切换或设置播放状态。 */
  setPlaying: (playing: boolean) => void;
  /** 逐帧步进（+1 / -1 帧）。 */
  stepFrame: (deltaFrames: number) => void;
  /** 标记入点（I）。 */
  markIn: (sec?: number) => void;
  /** 标记出点（O）。 */
  markOut: (sec?: number) => void;
  /** 清除入出点。 */
  clearMarks: () => void;
}

export const usePlaybackStore = create<PlaybackStoreState>((set) => ({
  currentTimeSec: INITIAL_PLAYBACK_SEED.currentTimeSec,
  durationSec: INITIAL_PLAYBACK_SEED.durationSec,
  isPlaying: false,
  fps: 60,
  markInSec: INITIAL_PLAYBACK_SEED.markInSec,
  markOutSec: INITIAL_PLAYBACK_SEED.markOutSec,

  setCurrentTime: (sec) =>
    set((state) => ({
      currentTimeSec: Math.min(state.durationSec, Math.max(0, sec)),
    })),

  setMediaMetrics: (durationSec, fps) =>
    set({
      durationSec: Math.max(1, durationSec),
      fps: Math.max(1, fps),
    }),

  setPlaying: (isPlaying) => set({ isPlaying }),

  stepFrame: (deltaFrames) =>
    set((state) => {
      const step = deltaFrames / Math.max(1, state.fps);
      const next = Math.min(state.durationSec, Math.max(0, state.currentTimeSec + step));
      return { currentTimeSec: Number(next.toFixed(4)), isPlaying: false };
    }),

  markIn: (sec) =>
    set((state) => {
      const target = Number(Math.max(0, sec ?? state.currentTimeSec).toFixed(3));
      const out =
        state.markOutSec !== null && state.markOutSec <= target
          ? Number(Math.min(state.durationSec, target + 5).toFixed(3))
          : state.markOutSec;
      return { markInSec: target, markOutSec: out };
    }),

  markOut: (sec) =>
    set((state) => {
      const target = Number(Math.max(0.1, sec ?? state.currentTimeSec).toFixed(3));
      const markInVal =
        state.markInSec !== null && target <= state.markInSec
          ? Number(Math.max(0, target - 5).toFixed(3))
          : state.markInSec;
      return { markInSec: markInVal, markOutSec: target };
    }),

  clearMarks: () => set({ markInSec: null, markOutSec: null }),
}));
