import { useRef } from 'react';
import { Button, Slider, Tag, Tooltip } from 'antd';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Pause,
  Play,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useDynamicFontFaces } from '../hooks/useDynamicFontFaces';
import { useJassubSync } from '../hooks/useJassubSync';
import { useStageActions } from '../hooks/useStageActions';
import { useVideoStageSync } from '../hooks/useVideoStageSync';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { formatTimecode } from '../utils/timecode';
import { SubtitlePreviewOverlay } from './SubtitlePreviewOverlay';

/** 字幕工作台中栏：16:9 切片/本地视频流畅播放画布 + JASSUB 实时 ASS 预览 + 单并发 AI 字幕与硬压控制栏。 */
export function VideoStage(): JSX.Element {
  const stageViewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useDynamicFontFaces();

  const clips = useWorkspaceStore((s) => s.clips);
  const activeClipId = useWorkspaceStore((s) => s.activeClipId);
  const aiGeneratingClipId = useWorkspaceStore((s) => s.aiGeneratingClipId);
  const isAiGenerating = aiGeneratingClipId !== null;
  const activeClip = clips.find((c) => c.clipId === activeClipId) ?? clips[0];

  const currentTimeSec = usePlaybackStore((s) => s.currentTimeSec);
  const durationSec = usePlaybackStore((s) => s.durationSec);
  const isPlaying = usePlaybackStore((s) => s.isPlaying);
  const fps = usePlaybackStore((s) => s.fps);

  const { assText } = useJassubSync(videoRef, activeClip?.streamUrl);
  const videoSync = useVideoStageSync(videoRef, activeClip?.streamUrl, fps);
  const actions = useStageActions(assText);

  const document = useSubtitleStore((s) => s.document);
  const activeLines = document.lines.filter(
    (line) => currentTimeSec >= line.startSec && currentTimeSec <= line.endSec,
  );
  const styleMap = new Map(document.styles.map((s) => [s.name, s]));

  return (
    <section
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        padding: 12,
        gap: 8,
      }}
      data-testid="video-stage"
    >
      <div
        onClick={videoSync.togglePlay}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#07080A',
          borderRadius: 8,
          borderStyle: 'solid',
          borderWidth: 1,
          borderColor: STUDIO_TOKENS.borderSubtle,
          position: 'relative',
          overflow: 'hidden',
          cursor: 'pointer',
        }}
      >
        <div
          ref={stageViewportRef}
          style={{
            width: '100%',
            height: '100%',
            maxWidth: 'calc((100vh - 430px) * 16 / 9)',
            aspectRatio: '16 / 9',
            position: 'relative',
            background: 'radial-gradient(circle at 50% 35%, #1E2432 0%, #0C0E14 75%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <video
            ref={videoRef}
            key={activeClip?.clipId ?? 'no-clip'}
            src={activeClip?.streamUrl || undefined}
            playsInline
            preload="metadata"
            data-testid="stage-preview-video"
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              display: activeClip?.streamUrl ? 'block' : 'none',
            }}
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

          <SubtitlePreviewOverlay
            activeLines={activeLines}
            styleMap={styleMap}
            playResY={document.playResY}
            stageRef={stageViewportRef}
          />
        </div>

        <Tag
          style={{
            position: 'absolute',
            top: 10,
            left: 12,
            margin: 0,
            backgroundColor: 'rgba(18, 19, 22, 0.84)',
            borderColor: STUDIO_TOKENS.borderSubtle,
            color: STUDIO_TOKENS.brandCyan,
          }}
        >
          JASSUB Live · {activeLines.length} 条叠层字幕
        </Tag>
      </div>

      {/* 播放进度条 + 播控 / AI 字幕 / 压制操作条 */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          padding: '6px 12px 8px',
          borderRadius: 8,
          backgroundColor: STUDIO_TOKENS.bgPanel,
          borderStyle: 'solid',
          borderWidth: 1,
          borderColor: STUDIO_TOKENS.borderSubtle,
        }}
      >
        <Slider
          min={0}
          max={Math.max(0.1, durationSec)}
          step={0.05}
          value={Math.min(durationSec, currentTimeSec)}
          tooltip={{ formatter: (v) => formatTimecode(Number(v ?? 0), fps) }}
          onChange={(val) => videoSync.seekTo(val)}
          style={{ margin: '2px 4px 4px' }}
        />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tooltip title="上一帧 (←)">
              <Button size="small" icon={<ChevronLeft size={14} />} onClick={() => usePlaybackStore.getState().stepFrame(-1)} />
            </Tooltip>
            <Button
              size="small"
              type="primary"
              data-testid="stage-play-toggle-btn"
              icon={isPlaying ? <Pause size={13} /> : <Play size={13} />}
              onClick={videoSync.togglePlay}
            />
            <Tooltip title="下一帧 (→)">
              <Button size="small" icon={<ChevronRight size={14} />} onClick={() => usePlaybackStore.getState().stepFrame(1)} />
            </Tooltip>
            <Tooltip title={videoSync.isMuted ? '取消静音' : '静音'}>
              <Button
                size="small"
                icon={videoSync.isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                onClick={videoSync.toggleMute}
              />
            </Tooltip>
            <span className="bc-tabular" style={{ fontSize: 12, padding: '0 4px', color: STUDIO_TOKENS.textPrimary }}>
              {formatTimecode(currentTimeSec, fps)} / {formatTimecode(durationSec, fps)}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".ass"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  void actions.handleImportAssFile(f);
                }
              }}
            />
            <Button size="small" icon={<Upload size={12} />} onClick={() => fileInputRef.current?.click()}>
              导入 ASS
            </Button>
            <Button size="small" icon={<Download size={12} />} onClick={actions.handleExportAssDownload} data-testid="export-ass-btn">
              导出 ASS
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<Sparkles size={12} />}
              disabled={isAiGenerating}
              loading={isAiGenerating}
              onClick={() => void actions.handleRunAi()}
              data-testid="run-ai-subtitles-btn"
            >
              {isAiGenerating ? 'AI字幕生成中...' : '一键 AI 生成字幕'}
            </Button>
            <Button
              size="small"
              style={{ borderColor: STUDIO_TOKENS.brandCyan, color: STUDIO_TOKENS.brandCyan }}
              onClick={() => void actions.handleBurnIn()}
              data-testid="burn-in-export-btn"
            >
              压制导出成片
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
