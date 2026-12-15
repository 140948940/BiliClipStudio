import { useEffect, useRef, useState } from 'react';
import { Button, Tag } from 'antd';
import { Download, MessageSquare, Scissors, Sparkles, Upload } from 'lucide-react';
import { useClipRangeController } from '../hooks/useClipRangeController';
import { useDynamicFontFaces } from '../hooks/useDynamicFontFaces';
import { useJassubSync } from '../hooks/useJassubSync';
import { useStageActions } from '../hooks/useStageActions';
import { useVideoStageSync } from '../hooks/useVideoStageSync';
import { getTauriApiClient } from '../services/tauriApi';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import type { DanmakuOverlayData, DanmakuXmlSummary } from '../types/ipc';
import { ClipRangeBar } from './ClipRangeBar';
import { DanmakuScPreviewOverlay } from './DanmakuScPreviewOverlay';
import { ExportVariantsModal } from './ExportVariantsModal';
import { StageHudStrip } from './StageHudStrip';
import { SubtitlePreviewOverlay } from './SubtitlePreviewOverlay';
import { UnifiedPlayerControlsBar } from './UnifiedPlayerControlsBar';

/** 字幕工作台中栏：修复 I/O 快捷键同步、支持弹幕/SC 画布实时预览开关、可关闭角标与多方案批量导出。 */
export function VideoStage(): JSX.Element {
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const stageViewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showClipBar, setShowClipBar] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [showDanmakuPreview, setShowDanmakuPreview] = useState(false);
  const [showScPreview, setShowScPreview] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [danmakuSummary, setDanmakuSummary] = useState<DanmakuXmlSummary | null>(null);
  const [overlayData, setOverlayData] = useState<DanmakuOverlayData | null>(null);

  useDynamicFontFaces();

  const clips = useWorkspaceStore((s) => s.clips);
  const activeClipId = useWorkspaceStore((s) => s.activeClipId);
  const setClips = useWorkspaceStore((s) => s.setClips);
  const setActiveClip = useWorkspaceStore((s) => s.setActiveClip);
  const aiGeneratingClipId = useWorkspaceStore((s) => s.aiGeneratingClipId);
  const isAiGenerating = aiGeneratingClipId !== null;
  const activeClip = clips.find((c) => c.clipId === activeClipId) ?? clips[0];

  const currentTimeSec = usePlaybackStore((s) => s.currentTimeSec);
  const durationSec = usePlaybackStore((s) => s.durationSec);
  const isPlaying = usePlaybackStore((s) => s.isPlaying);
  const fps = usePlaybackStore((s) => s.fps);
  const markInSec = usePlaybackStore((s) => s.markInSec);
  const markOutSec = usePlaybackStore((s) => s.markOutSec);

  const { assText } = useJassubSync(videoRef, activeClip?.streamUrl);
  const videoSync = useVideoStageSync(videoRef, activeClip?.streamUrl, fps);
  const actions = useStageActions(assText);

  const clipCtrl = useClipRangeController({
    maxDurationSec: durationSec,
    currentTimeSec,
    roomId: activeClip?.roomId ?? 0,
    inputPath: activeClip?.videoPath ?? null,
    defaultNamePrefix: activeClip?.title ?? '本地录播',
    onClipCreated: (newClip) => {
      setActiveClip(newClip.clipId);
      usePlaybackStore.getState().setPlaying(false);
      usePlaybackStore.getState().setCurrentTime(0);
      usePlaybackStore.getState().setMediaMetrics(newClip.durationSec, newClip.fps);
    },
  });

  // 双向同步全局 I / O 快捷键（usePlaybackStore.markInSec / markOutSec）至字幕工作台区间切片条
  const initializedMarksRef = useRef(false);
  const { setClipInSec, setClipOutSec } = clipCtrl;
  useEffect(() => {
    if (!initializedMarksRef.current) {
      initializedMarksRef.current = true;
      if (markInSec !== null) setClipInSec(Number(markInSec.toFixed(1)));
      if (markOutSec !== null) setClipOutSec(Number(markOutSec.toFixed(1)));
      return;
    }
    if (markInSec !== null) {
      setClipInSec(Number(markInSec.toFixed(1)));
      setShowClipBar(true);
    }
    if (markOutSec !== null) {
      setClipOutSec(Number(markOutSec.toFixed(1)));
      setShowClipBar(true);
    }
  }, [markInSec, markOutSec, setClipInSec, setClipOutSec]);

  useEffect(() => {
    const xmlPath = activeClip?.danmakuXmlPath;
    if (!xmlPath) {
      setDanmakuSummary(null);
      setOverlayData(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      getTauriApiClient().inspectDanmakuXml(xmlPath),
      getTauriApiClient().loadDanmakuXmlEvents(xmlPath),
    ])
      .then(([summary, events]) => {
        if (!cancelled) {
          setDanmakuSummary(summary);
          setOverlayData(events);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDanmakuSummary(null);
          setOverlayData(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeClip?.danmakuXmlPath]);

  const handleAttachDanmakuXml = (xmlPath: string): void => {
    if (!activeClip) return;
    const latest = useWorkspaceStore.getState().clips;
    setClips(latest.map((c) => (c.clipId === activeClip.clipId ? { ...c, danmakuXmlPath: xmlPath } : c)));
  };

  const document = useSubtitleStore((s) => s.document);
  const activeLines = document.lines.filter(
    (line) => currentTimeSec >= line.startSec && currentTimeSec <= line.endSec,
  );
  const styleMap = new Map(document.styles.map((s) => [s.name, s]));

  return (
    <section
      style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 12, gap: 8 }}
      data-testid="video-stage"
    >
      <div
        ref={stageContainerRef}
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', backgroundColor: '#07080A', borderRadius: 8, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, position: 'relative', overflow: 'hidden' }}
      >
        <div
          onClick={videoSync.togglePlay}
          style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', cursor: 'pointer' }}
        >
          <div
            ref={stageViewportRef}
            style={{ width: '100%', height: '100%', maxWidth: 'calc((100vh - 430px) * 16 / 9)', aspectRatio: '16 / 9', position: 'relative', background: 'radial-gradient(circle at 50% 35%, #1E2432 0%, #0C0E14 75%)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <video
              ref={videoRef}
              key={activeClip?.clipId ?? 'no-clip'}
              src={activeClip?.streamUrl || undefined}
              playsInline
              preload="metadata"
              data-testid="stage-preview-video"
              style={{ width: '100%', height: '100%', objectFit: 'contain', display: activeClip?.streamUrl ? 'block' : 'none' }}
            />
            {!activeClip?.streamUrl && (
              <div style={{ textAlign: 'center', color: STUDIO_TOKENS.textSecondary }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: STUDIO_TOKENS.textPrimary, marginBottom: 4 }}>
                  {activeClip?.title ?? '请选择左侧切片或导入本地视频'}
                </div>
                <div className="bc-tabular" style={{ fontSize: 11 }}>
                  {document.playResX}×{document.playResY} · {fps}fps · Qwen3-ASR + JASSUB 实时预览
                </div>
              </div>
            )}

            <DanmakuScPreviewOverlay
              currentTimeSec={currentTimeSec}
              danmaku={overlayData?.danmaku ?? []}
              superChats={overlayData?.superChats ?? []}
              showDanmaku={showDanmakuPreview}
              showSc={showScPreview}
            />

            <SubtitlePreviewOverlay
              activeLines={activeLines}
              styleMap={styleMap}
              playResY={document.playResY}
              stageRef={stageViewportRef}
            />
          </div>

          <StageHudStrip
            visible={showHud}
            onChangeVisible={setShowHud}
            overlayTestId="stage-hud-overlay"
            hideBtnTestId="hide-stage-hud-btn"
            showBtnTestId="show-stage-hud-btn"
          >
            <Tag style={{ margin: 0, backgroundColor: 'rgba(18, 19, 22, 0.84)', borderColor: STUDIO_TOKENS.borderSubtle, color: STUDIO_TOKENS.brandCyan }}>
              JASSUB Live · {activeLines.length} 条叠层字幕
            </Tag>
            {activeClip?.danmakuXmlPath && (
              <Tag data-testid="stage-danmaku-badge" color="magenta" style={{ margin: 0, backgroundColor: 'rgba(18, 19, 22, 0.84)' }}>
                <MessageSquare size={10} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                已关联弹幕 {danmakuSummary?.danmakuCount ?? 0} · SC {danmakuSummary?.superChatCount ?? 0}
              </Tag>
            )}
          </StageHudStrip>
        </div>

        <UnifiedPlayerControlsBar
          testId="stage-player-controls-bar"
          playBtnTestId="stage-play-toggle-btn"
          currentTimeSec={currentTimeSec}
          durationSec={durationSec}
          isPaused={!isPlaying}
          isMuted={videoSync.isMuted}
          volume={videoSync.volume}
          playbackRate={videoSync.playbackRate}
          fps={fps}
          timeFormat="timecode"
          showDanmakuPreview={showDanmakuPreview}
          onToggleDanmakuPreview={() => setShowDanmakuPreview((v) => !v)}
          showScPreview={showScPreview}
          onToggleScPreview={() => setShowScPreview((v) => !v)}
          onTogglePlay={videoSync.togglePlay}
          onSeek={videoSync.seekTo}
          onSeekRelative={videoSync.seekRelative}
          onStepFrame={(d) => usePlaybackStore.getState().stepFrame(d)}
          onToggleMute={videoSync.toggleMute}
          onChangeVolume={videoSync.setVolume}
          onChangePlaybackRate={videoSync.setPlaybackRate}
          onToggleFullscreen={() => {
            if (window.document.fullscreenElement) void window.document.exitFullscreen();
            else void stageContainerRef.current?.requestFullscreen?.();
          }}
        />
      </div>

      {showClipBar && (
        <ClipRangeBar
          compact
          exportBtnTestId="stage-export-lossless-btn"
          currentTimeSec={currentTimeSec}
          sliderMax={clipCtrl.sliderMax}
          clipInSec={clipCtrl.clipInSec}
          clipOutSec={clipCtrl.clipOutSec}
          clipTitle={clipCtrl.clipTitle}
          clipping={clipCtrl.clipping}
          onSeek={videoSync.seekTo}
          onChangeRange={(inSec, outSec) => {
            clipCtrl.setRange(inSec, outSec);
            usePlaybackStore.getState().markIn(inSec);
            usePlaybackStore.getState().markOut(outSec);
          }}
          onChangeTitle={clipCtrl.setClipTitle}
          onMarkInCurrent={() => usePlaybackStore.getState().markIn()}
          onMarkOutCurrent={() => usePlaybackStore.getState().markOut()}
          onSelectRecent15s={() => clipCtrl.selectRecent(15)}
          onExportClip={() => void clipCtrl.exportClip()}
        />
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '6px 12px', borderRadius: 8, backgroundColor: STUDIO_TOKENS.bgPanel, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Button
            size="small"
            type={showClipBar ? 'primary' : 'default'}
            icon={<Scissors size={12} />}
            onClick={() => setShowClipBar((v) => !v)}
            data-testid="toggle-stage-clip-bar-btn"
          >
            {showClipBar ? '收起区间切片' : '区间无损切片'}
          </Button>
          <input ref={fileInputRef} type="file" accept=".ass" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void actions.handleImportAssFile(f); }} />
          <Button size="small" icon={<Upload size={12} />} onClick={() => fileInputRef.current?.click()}>导入 ASS</Button>
          <Button size="small" icon={<Download size={12} />} onClick={actions.handleExportAssDownload} data-testid="export-ass-btn">导出 ASS</Button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Button size="small" type="primary" icon={<Sparkles size={12} />} disabled={isAiGenerating} loading={isAiGenerating} onClick={() => void actions.handleRunAi()} data-testid="run-ai-subtitles-btn">
            {isAiGenerating ? 'AI字幕生成中...' : '一键 AI 生成字幕'}
          </Button>
          <Button size="small" style={{ borderColor: STUDIO_TOKENS.brandCyan, color: STUDIO_TOKENS.brandCyan }} onClick={() => setExportModalOpen(true)} data-testid="burn-in-export-btn">
            多方案压制导出
          </Button>
        </div>
      </div>

      <ExportVariantsModal
        open={exportModalOpen}
        clip={activeClip}
        assContent={assText}
        danmakuSummary={danmakuSummary}
        onClose={() => setExportModalOpen(false)}
        onAttachDanmakuXml={handleAttachDanmakuXml}
      />
    </section>
  );
}
