import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { App as AntdApp } from 'antd';
import type { StudioMode } from '../types/project';

/** 直播监控切片台键盘快捷键参数。 */
export interface UseLiveMonitorShortcutsOptions {
  mode: StudioMode;
  videoRef: RefObject<HTMLVideoElement | null>;
  currentTimeSec: number;
  sliderMax: number;
  clipInSec: number;
  onSetClipIn: (sec: number) => void;
  onSetClipOut: (sec: number | ((prev: number) => number)) => void;
  onSeek: (sec: number) => void;
}

/** 供按钮与快捷键复用的统一入/出点设置动作。 */
export interface LiveMonitorShortcutActions {
  markInCurrent: () => void;
  markOutCurrent: () => void;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'radio',
  'checkbox',
  'button',
  'submit',
  'reset',
  'range',
  'color',
  'file',
  'image',
  'hidden',
]);

/**
 * 精准判断当前焦点是否处于真正需要键入文字的控件内：
 * - Ant Design `<Segmented>` 内部的 `<input type="radio">` 与 `<Select>` 内部的 `<input readonly>` 不应拦截全局快捷键；
 * - `<InputNumber>` (`role="spinbutton"`) 仅输入数字，因此 `I` / `O` / `Space` 仍应放行响应，方向键则留给数字框微调。
 */
function shouldIgnoreShortcutTarget(
  target: EventTarget | null,
  allowSpinbutton: boolean,
): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const active = target.closest('input, textarea, [contenteditable="true"]') ?? target;
  if (!(active instanceof HTMLElement)) {
    return false;
  }
  if (active.tagName === 'TEXTAREA' || active.isContentEditable) {
    return true;
  }
  if (active instanceof HTMLInputElement) {
    if (active.readOnly || active.disabled) {
      return false;
    }
    if (NON_TEXT_INPUT_TYPES.has((active.type || 'text').toLowerCase())) {
      return false;
    }
    if (allowSpinbutton && active.getAttribute('role') === 'spinbutton') {
      return false;
    }
    return true;
  }
  return false;
}

function blurSpinbuttonIfFocused(): void {
  if (
    document.activeElement instanceof HTMLInputElement &&
    document.activeElement.getAttribute('role') === 'spinbutton'
  ) {
    document.activeElement.blur();
  }
}

/**
 * 直播监控切片台专属快捷键 Hook（捕获阶段全局监听，兼容 `<Segmented>` / `<Select>` / `<InputNumber>` / `<video controls>` 焦点）：
 * - `I`：将入点设为当前播放画面时间；
 * - `O`：将出点设为当前播放画面时间；
 * - `Space`：播放/暂停直播时移预览；
 * - `←` / `→`：快退/快进 2 秒精定位切片区间；
 * - 切离直播 Tab 时自动静音画面（不中断后台录制与 HLS 缓冲）。
 */
export function useLiveMonitorShortcuts(
  options: UseLiveMonitorShortcutsOptions,
): LiveMonitorShortcutActions {
  const { message } = AntdApp.useApp();
  const latestRef = useRef(options);
  latestRef.current = options;

  const readCurSec = useCallback((): number => {
    const { videoRef, currentTimeSec } = latestRef.current;
    const video = videoRef.current;
    const raw =
      video && Number.isFinite(video.currentTime) ? video.currentTime : currentTimeSec;
    return Number(Math.max(0, raw).toFixed(1));
  }, []);

  const markInCurrent = useCallback((): void => {
    blurSpinbuttonIfFocused();
    const { sliderMax, onSetClipIn, onSetClipOut } = latestRef.current;
    const cur = readCurSec();
    onSetClipIn(cur);
    onSetClipOut((prev) =>
      prev <= cur ? Math.min(Math.max(sliderMax, cur + 1), Number((cur + 5).toFixed(1))) : prev,
    );
    void message.open({
      key: 'live-shortcut-feedback',
      type: 'info',
      content: `已设入点：${cur.toFixed(1)}s (I)`,
      duration: 1.5,
    });
  }, [message, readCurSec]);

  const markOutCurrent = useCallback((): void => {
    blurSpinbuttonIfFocused();
    const { clipInSec, onSetClipIn, onSetClipOut } = latestRef.current;
    const cur = readCurSec();
    if (cur <= clipInSec) {
      const adjustedIn = Math.max(0, Number((cur - 5).toFixed(1)));
      const nextOut = Math.max(adjustedIn + 0.5, cur);
      onSetClipIn(adjustedIn);
      onSetClipOut(nextOut);
      void message.open({
        key: 'live-shortcut-feedback',
        type: 'info',
        content: `已设出点：${nextOut.toFixed(1)}s（入点自动调至 ${adjustedIn.toFixed(1)}s）`,
        duration: 1.5,
      });
    } else {
      onSetClipOut(cur);
      void message.open({
        key: 'live-shortcut-feedback',
        type: 'info',
        content: `已设出点：${cur.toFixed(1)}s (O)`,
        duration: 1.5,
      });
    }
  }, [message, readCurSec]);

  // 切离直播 Tab 时自动静音画面音频，避免串音至字幕工作台，同时保持录制与缓冲不中断
  useEffect(() => {
    if (options.mode !== 'live-monitor' && options.videoRef.current && !options.videoRef.current.muted) {
      options.videoRef.current.muted = true;
    }
  }, [options.mode, options.videoRef]);

  useEffect(() => {
    if (options.mode !== 'live-monitor') {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      const keyLower = (event.key || '').toLowerCase();
      const legacyCode = event.keyCode;
      const isKeyI = event.code === 'KeyI' || keyLower === 'i' || legacyCode === 73;
      const isKeyO = event.code === 'KeyO' || keyLower === 'o' || legacyCode === 79;
      const isSpace = event.code === 'Space' || event.key === ' ' || legacyCode === 32;
      const isArrowLeft = event.code === 'ArrowLeft' || event.key === 'ArrowLeft' || legacyCode === 37;
      const isArrowRight = event.code === 'ArrowRight' || event.key === 'ArrowRight' || legacyCode === 39;

      if (!isKeyI && !isKeyO && !isSpace && !isArrowLeft && !isArrowRight) {
        return;
      }

      const allowSpinbutton = isKeyI || isKeyO || isSpace;
      if (shouldIgnoreShortcutTarget(event.target, allowSpinbutton)) {
        return;
      }

      const { videoRef, sliderMax, onSeek } = latestRef.current;
      const video = videoRef.current;
      const cur = readCurSec();

      if (isKeyI) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          markInCurrent();
        }
      } else if (isKeyO) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          markOutCurrent();
        }
      } else if (isSpace && video) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) {
          return;
        }
        if (video.paused) {
          void video.play().catch(() => {
            video.muted = true;
            void video.play().catch(() => undefined);
          });
        } else {
          video.pause();
        }
      } else if (isArrowLeft) {
        event.preventDefault();
        event.stopPropagation();
        onSeek(Math.max(0, Number((cur - 2).toFixed(1))));
      } else if (isArrowRight) {
        event.preventDefault();
        event.stopPropagation();
        onSeek(Math.min(sliderMax, Number((cur + 2).toFixed(1))));
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [options.mode, markInCurrent, markOutCurrent, readCurSec]);

  return { markInCurrent, markOutCurrent };
}
