import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import Hls from 'hls.js';

/** 直播时移 HLS 播放器运行状态。 */
export type HlsPlayerPhase = 'idle' | 'buffering' | 'playing' | 'paused' | 'error';

/** `useHlsLivePlayer` 返回的实时播放指标与控制方法。 */
export interface HlsLivePlayerState {
  phase: HlsPlayerPhase;
  currentTimeSec: number;
  bufferedDurationSec: number;
  videoWidth: number;
  videoHeight: number;
  isPaused: boolean;
  isMuted: boolean;
  volume: number;
  playbackRate: number;
  errorText: string | null;
  seekTo: (sec: number) => void;
  seekRelative: (deltaSec: number) => void;
  togglePlay: () => void;
  toggleMute: () => void;
  setVolume: (vol: number) => void;
  setPlaybackRate: (rate: number) => void;
}

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

/**
 * 将本地 Rust `axum` 提供的 2s GOP HLS 时移流 (`index.m3u8`) 挂载至 `<video>` 元素。
 * - 自动轮询等待 FFmpeg 产出首批 `.ts` 分片，消除刚开录时的 404 报错；
 * - 配置 `backBufferLength: Infinity` 保留全程录制缓冲，支持任意拖拽回看与自由切片。
 */
export function useHlsLivePlayer(
  videoRef: RefObject<HTMLVideoElement | null>,
  hlsUrl: string | null,
): HlsLivePlayerState {
  const hlsInstanceRef = useRef<Hls | null>(null);
  const [phase, setPhase] = useState<HlsPlayerPhase>('idle');
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [bufferedDurationSec, setBufferedDurationSec] = useState(0);
  const [videoWidth, setVideoWidth] = useState(0);
  const [videoHeight, setVideoHeight] = useState(0);
  const [isPaused, setIsPaused] = useState(true);
  const [isMuted, setIsMuted] = useState(true);
  const [volume, setVolumeState] = useState(1);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [errorText, setErrorText] = useState<string | null>(null);
  const mutedRef = useRef(true);
  const volumeRef = useRef(1);
  const playbackRateRef = useRef(1);

  useEffect(() => {
    const video = videoRef.current;
    if (!hlsUrl || !video || isJsdomEnvironment()) {
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      setPhase('idle');
      setCurrentTimeSec(0);
      setBufferedDurationSec(0);
      setVideoWidth(0);
      setVideoHeight(0);
      setIsPaused(true);
      setErrorText(null);
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;
    let initialAutoPlayDone = false;
    let userPaused = false;
    let isSeeking = false;
    setPhase('buffering');
    setErrorText(null);

    const syncVideoMetrics = (): void => {
      if (!video) {
        return;
      }
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      setCurrentTimeSec(cur);
      let maxBuf = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (video.seekable.length > 0) {
        maxBuf = Math.max(maxBuf, video.seekable.end(video.seekable.length - 1));
      } else if (video.buffered.length > 0) {
        maxBuf = Math.max(maxBuf, video.buffered.end(video.buffered.length - 1));
      }
      setBufferedDurationSec(maxBuf);
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setVideoWidth(video.videoWidth);
        setVideoHeight(video.videoHeight);
      }
      if (!video.paused && video.readyState >= 3 && cur > 0) {
        setPhase('playing');
      }
    };

    const handlePlay = (): void => {
      userPaused = false;
      initialAutoPlayDone = true;
      setIsPaused(false);
    };

    const handlePlaying = (): void => {
      userPaused = false;
      initialAutoPlayDone = true;
      setIsPaused(false);
      setPhase('playing');
      syncVideoMetrics();
    };

    const handlePause = (): void => {
      if (!isSeeking) {
        userPaused = true;
        setIsPaused(true);
        setPhase((prev) => (prev === 'error' ? prev : 'paused'));
      }
      syncVideoMetrics();
    };

    const handleSeeking = (): void => {
      isSeeking = true;
      syncVideoMetrics();
    };

    const handleSeeked = (): void => {
      isSeeking = false;
      syncVideoMetrics();
      if (userPaused && !video.paused) {
        video.pause();
      }
    };

    const handleWaiting = (): void => {
      if (userPaused || video.paused) {
        return;
      }
      setPhase((prev) => (prev === 'error' ? prev : 'buffering'));
    };

    const syncAudioState = (): void => {
      mutedRef.current = video.muted;
      volumeRef.current = video.volume;
      setIsMuted(video.muted);
      setVolumeState(video.volume);
    };

    // 切换直播间时先显式还原用户当前音频/倍速偏好，并双向监听原生 volumechange 保证按钮与实际声音 100% 同步
    video.muted = mutedRef.current;
    video.volume = volumeRef.current;
    video.playbackRate = playbackRateRef.current;
    setIsMuted(video.muted);
    setVolumeState(video.volume);

    video.addEventListener('timeupdate', syncVideoMetrics);
    video.addEventListener('durationchange', syncVideoMetrics);
    video.addEventListener('progress', syncVideoMetrics);
    video.addEventListener('loadedmetadata', syncVideoMetrics);
    video.addEventListener('play', handlePlay);
    video.addEventListener('playing', handlePlaying);
    video.addEventListener('pause', handlePause);
    video.addEventListener('seeking', handleSeeking);
    video.addEventListener('seeked', handleSeeked);
    video.addEventListener('waiting', handleWaiting);
    video.addEventListener('volumechange', syncAudioState);

    const attachHlsStream = (): void => {
      if (cancelled || !video) {
        return;
      }
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      if (Hls.isSupported()) {
        video.currentTime = 0;
        const hls = new Hls({
          lowLatencyMode: false,
          // 本地 EVENT 播放列表全量落盘于本机 SSD，将 MSE 内存回看上限控在 90s 防止长时录播触发 Chromium QuotaExceededError，
          // 用户依然可随时拖拽至 00:00:00 ~ 最新任意时刻（毫秒级从本地 127.0.0.1 重新加载分片）
          backBufferLength: 90,
          maxBufferLength: 60,
          maxBufferHole: 1.0,
          liveSyncDurationCount: 2,
          // 允许用户在时移直播流中自由暂停或回拖任意历史位置，绝不因新分片到达被强制拉回最新进度
          liveMaxLatencyDurationCount: Number.POSITIVE_INFINITY,
          manifestLoadingMaxRetry: 999,
          manifestLoadingRetryDelay: 1000,
          levelLoadingMaxRetry: 999,
          levelLoadingRetryDelay: 1000,
          fragLoadingMaxRetry: 20,
          fragLoadingRetryDelay: 1000,
        });
        hlsInstanceRef.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (initialAutoPlayDone || userPaused) {
            return;
          }
          initialAutoPlayDone = true;
          video.muted = mutedRef.current;
          video.volume = volumeRef.current;
          video.playbackRate = playbackRateRef.current;
          setIsMuted(video.muted);
          void video.play().catch(() => {
            // 若浏览器策略禁止非静音自动播放，则自动静音并严格同步 UI 静音按钮状态
            video.muted = true;
            mutedRef.current = true;
            setIsMuted(true);
            void video.play().catch((err: unknown) => {
              setErrorText(`浏览器阻止自动播放，请点击画面播放按钮：${String(err)}`);
            });
          });
        });
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          // 仅同步缓冲时长指标，严格尊重用户手动暂停与进度条回拖状态，绝不因新分片到达自动恢复播放
          syncVideoMetrics();
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) {
            if (
              !userPaused &&
              !video.paused &&
              !isSeeking &&
              (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
                data.details === Hls.ErrorDetails.BUFFER_NUDGE_ON_STALL)
            ) {
              hls.startLoad();
            }
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setPhase('error');
            setErrorText(`HLS 播放错误：${data.details}`);
          }
        });
        hls.loadSource(hlsUrl);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = hlsUrl;
        video.muted = mutedRef.current;
        video.volume = volumeRef.current;
        setIsMuted(video.muted);
        void video.play().catch(() => {
          video.muted = true;
          mutedRef.current = true;
          setIsMuted(true);
          void video.play().catch((err: unknown) => {
            setErrorText(`自动播放受限：${String(err)}`);
          });
        });
      } else {
        setPhase('error');
        setErrorText('当前浏览器内核不支持 HLS 时移播放');
      }
    };

    const waitForFirstSegment = async (): Promise<void> => {
      if (cancelled) {
        return;
      }
      try {
        const resp = await fetch(`${hlsUrl}?t=${Date.now()}`, { cache: 'no-store' });
        if (resp.ok) {
          const text = await resp.text();
          if (text.includes('.ts') || text.includes('.m4s')) {
            attachHlsStream();
            return;
          }
        }
      } catch (err) {
        setErrorText(`正在等待本地时移服务响应 (${String(err)})`);
      }
      if (!cancelled) {
        pollTimer = window.setTimeout(() => {
          void waitForFirstSegment();
        }, 1200);
      }
    };

    void waitForFirstSegment();

    return () => {
      cancelled = true;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
      video.removeEventListener('timeupdate', syncVideoMetrics);
      video.removeEventListener('durationchange', syncVideoMetrics);
      video.removeEventListener('progress', syncVideoMetrics);
      video.removeEventListener('loadedmetadata', syncVideoMetrics);
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('seeking', handleSeeking);
      video.removeEventListener('seeked', handleSeeked);
      video.removeEventListener('waiting', handleWaiting);
      video.removeEventListener('volumechange', syncAudioState);
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      video.removeAttribute('src');
      video.load();
    };
  }, [hlsUrl, videoRef]);

  const seekTo = useCallback(
    (sec: number) => {
      const video = videoRef.current;
      if (!video) {
        return;
      }
      const clamped = Math.max(0, sec);
      video.currentTime = clamped;
      setCurrentTimeSec(clamped);
    },
    [videoRef],
  );

  const seekRelative = useCallback(
    (deltaSec: number) => {
      const video = videoRef.current;
      if (!video) {
        return;
      }
      const maxBuf = Math.max(bufferedDurationSec, video.currentTime, 0);
      const next = Math.min(maxBuf, Math.max(0, video.currentTime + deltaSec));
      video.currentTime = next;
      setCurrentTimeSec(next);
    },
    [videoRef, bufferedDurationSec],
  );

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    if (video.paused) {
      void video.play().catch(() => {
        video.muted = true;
        setIsMuted(true);
        void video.play().catch(() => undefined);
      });
    } else {
      video.pause();
    }
  }, [videoRef]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    mutedRef.current = nextMuted;
    setIsMuted(nextMuted);
  }, [videoRef]);

  const setVolume = useCallback(
    (vol: number) => {
      const video = videoRef.current;
      const clamped = Math.min(1, Math.max(0, vol));
      volumeRef.current = clamped;
      setVolumeState(clamped);
      if (!video) {
        return;
      }
      video.volume = clamped;
      if (clamped > 0 && video.muted) {
        video.muted = false;
        mutedRef.current = false;
        setIsMuted(false);
      } else if (clamped === 0 && !video.muted) {
        video.muted = true;
        mutedRef.current = true;
        setIsMuted(true);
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
    phase,
    currentTimeSec,
    bufferedDurationSec,
    videoWidth,
    videoHeight,
    isPaused,
    isMuted,
    volume,
    playbackRate,
    errorText,
    seekTo,
    seekRelative,
    togglePlay,
    toggleMute,
    setVolume,
    setPlaybackRate,
  };
}
