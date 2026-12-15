import { App as AntdApp } from 'antd';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { parseAss } from '../utils/assSerializer';

/** 视频画布操作栏业务逻辑 Hook：无损切片、一键 AI 声纹字幕、硬件压制与 ASS 导入导出。 */
export function useStageActions(assText: string) {
  const { message } = AntdApp.useApp();
  const getActiveClip = () => {
    const ws = useWorkspaceStore.getState();
    return ws.clips.find((c) => c.clipId === ws.activeClipId) ?? ws.clips[0];
  };

  const handleLosslessClip = async (): Promise<void> => {
    const pb = usePlaybackStore.getState();
    const startSec = pb.markInSec ?? 0;
    const endSec = pb.markOutSec ?? Math.min(pb.durationSec, startSec + 10);
    if (endSec <= startSec) {
      message.warning('请先标记有效的入点 (I) 与出点 (O)');
      return;
    }
    const activeClip = getActiveClip();
    const ws = useWorkspaceStore.getState();
    ws.setActiveTask({
      taskId: 'clip-now',
      kind: 'clip',
      stage: 'FFmpeg 无损切片导出中 (-c copy)',
      percent: 20,
      done: false,
      error: null,
    });
    try {
      const customExportDir = useSettingsStore
        .getState()
        .customExportDir.trim()
        .replace(/^["']|["']$/g, '')
        .replace(/[\\/]+$/, '');
      const res = await getTauriApiClient().exportLosslessClip({
        roomId: activeClip?.roomId ?? 0,
        inputPath: activeClip?.videoPath ?? 'live_buffer.flv',
        startSec,
        endSec,
        title: `无损切片_${Math.round(startSec)}s-${Math.round(endSec)}s`,
        outputDir: customExportDir || undefined,
      });
      ws.addClip(res.clip);
      ws.setActiveTask(null);
      message.success(`无损切片已导出：${res.clip.title}`);
    } catch (err) {
      ws.setActiveTask(null);
      message.error(`无损切片失败：${formatIpcError(err)}`);
    }
  };

  const handleRunAi = async (): Promise<void> => {
    const ws = useWorkspaceStore.getState();
    if (ws.aiGeneratingClipId !== null) {
      message.warning('当前已有 AI 字幕任务正在生成中，请等待完成后再试');
      return;
    }
    const activeClip = getActiveClip();
    const targetClipId = activeClip?.clipId ?? 'clip-current';
    ws.setAiGeneratingClipId(targetClipId);
    ws.setActiveTask({
      taskId: 'ai-now',
      kind: 'ai-pipeline',
      stage: '四阶段 AI 人声分离与声纹识别中',
      percent: 18,
      done: false,
      error: null,
    });
    try {
      const res = await getTauriApiClient().runAiSubtitlePipeline({
        clipId: targetClipId,
        mediaPath: activeClip?.videoPath ?? 'sample.wav',
        modelId: ws.activeModelId,
        threshold: ws.threshold,
        enableVocalSeparation: ws.enableVocalSeparation,
        enableOverlapDetection: ws.enableOverlapDetection,
        videoWidth: activeClip?.width ?? 1920,
        videoHeight: activeClip?.height ?? 1080,
      });
      if (res.document.lines.length > 0) {
        useSubtitleStore.getState().loadDocument(res.document, { preserveSavedStyles: true });
      }
      if (activeClip) {
        ws.markClipSubtitled(activeClip.clipId);
      }
      ws.setActiveTask(null);
      message.success(`AI 声纹字幕生成完成（${res.elapsedMs}ms）`);
    } catch (err) {
      ws.setActiveTask(null);
      message.error(`AI 生成字幕失败：${formatIpcError(err)}`);
    } finally {
      useWorkspaceStore.getState().setAiGeneratingClipId(null);
    }
  };

  const handleBurnIn = async (): Promise<void> => {
    const activeClip = getActiveClip();
    const ws = useWorkspaceStore.getState();
    ws.setActiveTask({
      taskId: 'burnin-now',
      kind: 'burn-in',
      stage: '硬件加速 ASS 硬压导出中',
      percent: 25,
      done: false,
      error: null,
    });
    try {
      const settings = useSettingsStore.getState();
      const customExportDir = settings.customExportDir
        .trim()
        .replace(/^["']|["']$/g, '')
        .replace(/[\\/]+$/, '');
      const fileName = `${activeClip?.title ?? 'output'}_hardsub.mp4`;
      const outputVideoPath = customExportDir ? `${customExportDir}/${fileName}` : fileName;
      const res = await getTauriApiClient().exportBurnInVideo({
        inputVideoPath: activeClip?.videoPath ?? 'clip.mp4',
        assContent: assText,
        outputVideoPath,
        preferredEncoder: ws.hardwareEncoder,
        quality: settings.defaultExportQuality,
      });
      ws.setActiveTask(null);
      message.success(`硬压成片完成（编码器：${res.encoderUsed}）`);
    } catch (err) {
      ws.setActiveTask(null);
      message.error(`压制导出失败：${formatIpcError(err)}`);
    }
  };

  const handleExportAssDownload = (): void => {
    const title = useSubtitleStore.getState().document.title;
    const blob = new Blob([assText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${title || 'biliclip'}.ass`;
    a.click();
    URL.revokeObjectURL(url);
    message.success('已导出标准 UTF-8 BOM .ass 文件（兼容 Aegisub）');
  };

  const handleImportAssFile = async (file: File): Promise<void> => {
    const text = await file.text();
    const parsed = parseAss(text);
    useSubtitleStore.getState().loadDocument(parsed);
    message.success(`已无损导入外部 ASS（${parsed.lines.length} 条字幕）`);
  };

  return {
    handleLosslessClip,
    handleRunAi,
    handleBurnIn,
    handleExportAssDownload,
    handleImportAssFile,
  };
}
