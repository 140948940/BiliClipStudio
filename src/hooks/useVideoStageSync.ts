import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { usePlaybackStore } from '../stores/usePlaybackStore';

/** 字幕工作台 `<video>` 实时播放控制器返回值（支持倍速、快进/快退与音量控制）。 */
export interface VideoStageSyncResult {
  isMuted: boolean;
  volume: number;
  playbackRate: number;
  togglePlay: () => void;
  seekTo: (sec: number) => void;
  seekRelative: (deltaSec: number) => void;
  toggleMute: () => void;
  setVolume: (vol: number) => void;
  setPlaybackRate: (rate: number) => void;
}

/**
 * 将字幕工作台的 `<video>` 元素与 `usePlaybackStore` 双向同步：
 * - 点击播放/暂停或按 Space 时真实调用 `video.play()` / `video.pause()`；
 * - 播放期间通过 `requestAnimationFrame` 将 `video.currentTime` 平滑同步至时间轴与字幕预览；
 * - 外部拖拽进度条、点击字幕行或逐帧步进时自动定位 `video.currentTime`；
 * - 即使无视频源（纯字幕预览模式），播放按钮也能驱动时间轴推进以实时预览字幕效果。
 */
export function useVideoStageSync(
  videoRef: RefObject<HTMLVideoElement | null>,
  streamUrl: string | undefined,
  fps: number,
): VideoStageSyncResult {
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolumeState] = useState(1);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const playbackRateRef = useRef(1);
  const syncingFromVideoRef = useRef(false);

  // 1. 监听 isPlaying 与外部 currentTimeSec 变更，驱动真实 <video> 播放、暂停与精准 Seek
  useEffect(() => {
    const syncVideoToStore = (): void => {
      const video = videoRef.current;
      const { isPlaying, currentTimeSec } = usePlaybackStore.getState();
      if (!video || !streamUrl) {
        return;
      }
      if (!syncingFromVideoRef.current && Math.abs(video.currentTime - currentTimeSec) > 0.08) {
        try {
          video.currentTime = currentTimeSec;
        } catch {
          return;
        }
      }
      if (isPlaying && video.paused) {
        void video.play().catch(() => {
          video.muted = true;
          setIsMuted(true);
          void video.play().catch(() => {
            usePlaybackStore.getState().setPlaying(false);
          });
        });
      } else if (!isPlaying && !video.paused) {
        video.pause();
      }
    };

    syncVideoToStore();
    const unsub = usePlaybackStore.subscribe(syncVideoToStore);
    return unsub;
  }, [videoRef, streamUrl]);

  // 2. 60fps rAF 驱动进度同步（有视频源时跟读 video.currentTime，无视频源时按墙钟推进预览字幕）
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number): void => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const state = usePlaybackStore.getState();
      const video = videoRef.current;

      if (state.isPlaying) {
        if (video && streamUrl && video.readyState >= 1) {
          syncingFromVideoRef.current = true;
          state.setCurrentTime(video.currentTime);
          syncingFromVideoRef.current = false;
        } else {
          const next = state.currentTimeSec + dt * playbackRateRef.current;
          if (next >= state.durationSec) {
            state.setCurrentTime(state.durationSec);
            state.setPlaying(false);
          } else {
            state.setCurrentTime(next);
          }
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [videoRef, streamUrl]);

  // 3. 绑定 <video> 原生事件（元数据加载更新真实时长、自然播放结束、原生控件操作同步）
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamUrl) {
      return;
    }
    const onLoadedMetadata = (): void => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        usePlaybackStore.getState().setMediaMetrics(video.duration, fps);
      }
      video.playbackRate = playbackRateRef.current;
    };
    const onPlay = (): void => {
      if (!usePlaybackStore.getState().isPlaying) {
        usePlaybackStore.getState().setPlaying(true);
      }
    };
    const onPause = (): void => {
      if (usePlaybackStore.getState().isPlaying && !video.seeking) {
        usePlaybackStore.getState().setPlaying(false);
      }
    };
    const onEnded = (): void => {
      usePlaybackStore.getState().setPlaying(false);
    };
    const onTimeUpdate = (): void => {
      if (!video.paused) {
        syncingFromVideoRef.current = true;
        usePlaybackStore.getState().setCurrentTime(video.currentTime);
        syncingFromVideoRef.current = false;
      }
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    return () => {
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('timeupdate', onTimeUpdate);
    };
  }, [videoRef, streamUrl, fps]);

  const togglePlay = useCallback(() => {
    const state = usePlaybackStore.getState();
    if (!state.isPlaying && state.currentTimeSec >= state.durationSec - 0.05) {
      state.setCurrentTime(0);
    }
    state.setPlaying(!state.isPlaying);
  }, []);

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, sec);
      usePlaybackStore.getState().setCurrentTime(clamped);
      const video = videoRef.current;
      if (video && streamUrl && video.readyState >= 1) {
        video.currentTime = clamped;
      }
    },
    [videoRef, streamUrl],
  );

  const seekRelative = useCallback(
    (deltaSec: number) => {
      const state = usePlaybackStore.getState();
      const next = Math.min(state.durationSec, Math.max(0, state.currentTimeSec + deltaSec));
      seekTo(next);
    },
    [seekTo],
  );

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.muted = !video.muted;
    setIsMuted(video.muted);
  }, [videoRef]);

  const setVolume = useCallback(
    (vol: number) => {
      const clamped = Math.min(1, Math.max(0, vol));
      setVolumeState(clamped);
      const video = videoRef.current;
      if (!video) {
        return;
      }
      video.volume = clamped;
      if (clamped > 0 && video.muted) {
        video.muted = false;
        setIsMuted(false);
      }
    },
    [videoRef],
  );

  const setPlaybackRate = useCallback(
    (rate: number) => {
      const clamped = Math.min(3, Math.max(0.25, rate));
      playbackRateRef.current = clamped;
      setPlaybackRateState(clamped);
      const video = videoRef.current;
      if (video) {
        video.playbackRate = clamped;
      }
    },
    [videoRef],
  );

  return {
    isMuted,
    volume,
    playbackRate,
    togglePlay,
    seekTo,
    seekRelative,
    toggleMute,
    setVolume,
    setPlaybackRate,
  };
}
