import { useCallback, useEffect, useState } from 'react';
import { App as AntdApp } from 'antd';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import type { ClipAsset } from '../types/project';

/** 统一无损区间裁剪控制器入参（直播监控台与字幕工作台复用）。 */
export interface UseClipRangeControllerOptions {
  /** 当前视频/直播缓冲最大可用时长（秒）。 */
  maxDurationSec: number;
  /** 当前播放画面时间（秒）。 */
  currentTimeSec: number;
  /** 来源房间号（本地视频切片传 0）。 */
  roomId: number;
  /** 源视频或录播 FLV 磁盘路径。 */
  inputPath: string | null;
  /** 自动命名基准前缀（主播名或原视频标题）。 */
  defaultNamePrefix: string;
  /** 切片成功后的可选回调（如字幕工作台自动切换至新切片）。 */
  onClipCreated?: (clip: ClipAsset) => void;
}

/** 抽象复用的无损区间裁剪控制器：统一管理入出点、快捷键回调、自动命名与带弹幕/SC 切片落盘。 */
export function useClipRangeController({
  maxDurationSec,
  currentTimeSec,
  roomId,
  inputPath,
  defaultNamePrefix,
  onClipCreated,
}: UseClipRangeControllerOptions) {
  const { message } = AntdApp.useApp();
  const addClip = useWorkspaceStore((s) => s.addClip);
  const [clipInSec, setClipInSec] = useState(0);
  const [clipOutSec, setClipOutSec] = useState(10);
  const [clipTitle, setClipTitle] = useState('');
  const [clipping, setClipping] = useState(false);

  const sliderMax = Math.max(Math.ceil(maxDurationSec), Math.ceil(currentTimeSec), Math.ceil(clipOutSec), 10);

  useEffect(() => {
    setClipOutSec((prev) => {
      if (prev <= clipInSec) {
        return Math.min(sliderMax, Number((clipInSec + 5).toFixed(1)));
      }
      return Math.min(prev, sliderMax);
    });
  }, [sliderMax, clipInSec]);

  const setRange = useCallback((inSec: number, outSec: number) => {
    setClipInSec(Math.max(0, Number(inSec.toFixed(1))));
    setClipOutSec(Math.max(0.5, Number(outSec.toFixed(1))));
  }, []);

  const markInCurrent = useCallback(() => {
    const t = Number(Math.max(0, currentTimeSec).toFixed(1));
    setClipInSec(t);
    setClipOutSec((prev) => (prev <= t ? Math.min(sliderMax, Number((t + 5).toFixed(1))) : prev));
  }, [currentTimeSec, sliderMax]);

  const markOutCurrent = useCallback(() => {
    const t = Number(Math.max(0.5, currentTimeSec).toFixed(1));
    setClipOutSec(t);
    if (clipInSec >= t) {
      setClipInSec(Number(Math.max(0, t - 5).toFixed(1)));
    }
  }, [clipInSec, currentTimeSec]);

  const selectRecent = useCallback(
    (windowSec = 15) => {
      const end = Math.max(1, Number(Math.max(maxDurationSec, currentTimeSec).toFixed(1)));
      const start = Math.max(0, Number((end - windowSec).toFixed(1)));
      setClipInSec(start);
      setClipOutSec(end);
    },
    [maxDurationSec, currentTimeSec],
  );

  const exportClip = useCallback(async (): Promise<void> => {
    if (!inputPath) {
      message.warning('请先选择或加载需要裁剪的视频源');
      return;
    }
    if (clipOutSec <= clipInSec) {
      message.warning('切片出点必须大于入点');
      return;
    }
    setClipping(true);
    try {
      const title =
        clipTitle.trim() ||
        `${defaultNamePrefix}_无损切片_${Math.round(clipInSec)}s-${Math.round(clipOutSec)}s`;
      const customExportDir = useSettingsStore
        .getState()
        .customExportDir.trim()
        .replace(/^["']|["']$/g, '')
        .replace(/[\\/]+$/, '');
      const res = await getTauriApiClient().exportLosslessClip({
        roomId,
        inputPath,
        startSec: clipInSec,
        endSec: clipOutSec,
        title,
        outputDir: customExportDir || undefined,
      });
      addClip(res.clip);
      setClipTitle('');
      onClipCreated?.(res.clip);
      const dmHint = res.clip.danmakuXmlPath ? '（已同步裁切弹幕/SC XML）' : '';
      message.success(`无损切片已保存至：${res.clip.videoPath}${dmHint}`);
    } catch (err) {
      message.error(`无损切片失败：${formatIpcError(err)}`);
    } finally {
      setClipping(false);
    }
  }, [addClip, clipInSec, clipOutSec, clipTitle, defaultNamePrefix, inputPath, message, onClipCreated, roomId]);

  return {
    clipInSec,
    clipOutSec,
    clipTitle,
    clipping,
    sliderMax,
    setClipInSec,
    setClipOutSec,
    setClipTitle,
    setRange,
    markInCurrent,
    markOutCurrent,
    selectRecent,
    exportClip,
  };
}
