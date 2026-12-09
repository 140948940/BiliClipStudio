import { useEffect } from 'react';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';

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

function isTextInputTarget(target: EventTarget | null): boolean {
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
    return !NON_TEXT_INPUT_TYPES.has((active.type || 'text').toLowerCase());
  }
  return false;
}

/** 桌面剪辑工作台全局快捷键 Hook（焦点位于真正可编辑输入框/文本域时自动静默）。 */
export function useStudioShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTextInputTarget(event.target)) {
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          useSubtitleStore.getState().redo();
        } else {
          useSubtitleStore.getState().undo();
        }
        return;
      }

      // 仅在字幕工作台视图处理视频/字幕播控快捷键；直播台由 LiveMonitorView 独立处理 I/O/Space/←/→
      if (useWorkspaceStore.getState().mode !== 'subtitle-workbench') {
        return;
      }

      const playback = usePlaybackStore.getState();
      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        playback.setPlaying(!playback.isPlaying);
      } else if (event.code === 'KeyI' || event.key.toLowerCase() === 'i') {
        event.preventDefault();
        event.stopPropagation();
        playback.markIn();
      } else if (event.code === 'KeyO' || event.key.toLowerCase() === 'o') {
        event.preventDefault();
        event.stopPropagation();
        playback.markOut();
      } else if (event.code === 'ArrowLeft' || event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        playback.stepFrame(-1);
      } else if (event.code === 'ArrowRight' || event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        playback.stepFrame(1);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
