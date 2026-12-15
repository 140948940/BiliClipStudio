import { useEffect, useRef, useState } from 'react';
import { App as AntdApp, Button, Tag } from 'antd';
import { Copy, FolderOpen, Play, Radio } from 'lucide-react';
import { clearRoomManuallyStopped } from '../hooks/useAutoRecordMonitor';
import { useClipRangeController } from '../hooks/useClipRangeController';
import { useHlsLivePlayer } from '../hooks/useHlsLivePlayer';
import { useLiveMonitorShortcuts } from '../hooks/useLiveMonitorShortcuts';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import type { LiveEventsSnapshot } from '../types/ipc';
import { formatDurationHms } from '../utils/timecode';
import { ClipRangeBar } from './ClipRangeBar';
import { DanmakuScPreviewOverlay } from './DanmakuScPreviewOverlay';
import { LeftSidebar } from './LeftSidebar';
import { LiveClipsQueue } from './LiveClipsQueue';
import { StageHudStrip } from './StageHudStrip';
import { UnifiedPlayerControlsBar } from './UnifiedPlayerControlsBar';

/**
 * 独立视图 1 — 直播监控切片台：
 * 复用统一播控栏（倍速/快进/慢放/弹幕SC预览开关）与无损区间裁剪组件，支持隐藏/恢复画面角标并严格同步静音按钮状态。
 */
export function LiveMonitorView(): JSX.Element {
  const { message } = AntdApp.useApp();
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [startingRec, setStartingRec] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [showDanmakuPreview, setShowDanmakuPreview] = useState(false);
  const [showScPreview, setShowScPreview] = useState(false);
  const [liveEvents, setLiveEvents] = useState<LiveEventsSnapshot | null>(null);

  const mode = useWorkspaceStore((s) => s.mode);
  const liveRooms = useWorkspaceStore((s) => s.liveRooms);
  const activeRoomId = useWorkspaceStore((s) => s.activeRoomId);
  const clips = useWorkspaceStore((s) => s.clips);
  const removeClip = useWorkspaceStore((s) => s.removeClip);
  const upsertLiveRoom = useWorkspaceStore((s) => s.upsertLiveRoom);
  const setActiveRoom = useWorkspaceStore((s) => s.setActiveRoom);
  const setActiveClip = useWorkspaceStore((s) => s.setActiveClip);
  const setMode = useWorkspaceStore((s) => s.setMode);
  const customRecordingDir = useSettingsStore((s) => s.customRecordingDir);
  const recordingQualityQn = useSettingsStore((s) => s.recordingQualityQn);

  const activeRoom = liveRooms.find((r) => r.roomId === activeRoomId) ?? liveRooms[0];
  const liveClips = clips.filter((c) => c.roomId !== null);
  const hlsPlayer = useHlsLivePlayer(videoRef, activeRoom?.timeshiftHlsUrl ?? null);

  useEffect(() => {
    const rid = activeRoom?.roomId;
    if (!rid || (!showDanmakuPreview && !showScPreview)) return;
    let disposed = false;
    const pull = async (): Promise<void> => {
      const snap = await getTauriApiClient().getRoomLiveEvents(rid);
      if (!disposed) setLiveEvents(snap);
    };
    void pull();
    const timer = window.setInterval(() => void pull(), 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [activeRoom?.roomId, showDanmakuPreview, showScPreview]);

  const fallbackFlvPath = activeRoom
    ? (activeRoom.flvPath ??
      `recordings/${activeRoom.anchorName}-${activeRoom.roomId}/${activeRoom.title}.flv`)
    : null;

  const clipCtrl = useClipRangeController({
    maxDurationSec: Math.max(hlsPlayer.bufferedDurationSec, activeRoom?.durationSec ?? 0),
    currentTimeSec: hlsPlayer.currentTimeSec,
    roomId: activeRoom?.roomId ?? 0,
    inputPath: fallbackFlvPath,
    defaultNamePrefix: activeRoom?.anchorName ?? '直播',
  });

  const { markInCurrent, markOutCurrent } = useLiveMonitorShortcuts({
    mode,
    videoRef,
    currentTimeSec: hlsPlayer.currentTimeSec,
    sliderMax: clipCtrl.sliderMax,
    clipInSec: clipCtrl.clipInSec,
    onSetClipIn: clipCtrl.setClipInSec,
    onSetClipOut: clipCtrl.setClipOutSec,
    onSeek: hlsPlayer.seekTo,
  });

  const copyText = (text: string, label: string): void => {
    if (!text) return;
    void navigator.clipboard?.writeText(text);
    message.success(`已复制${label}：${text}`);
  };

  const revealInExplorer = (targetPath: string): void => {
    if (!targetPath) return;
    void getTauriApiClient()
      .revealInExplorer(targetPath)
      .catch((err) => message.error(`打开资源管理器失败：${formatIpcError(err)}`));
  };

  const handleStartLiveNow = async (): Promise<void> => {
    if (!activeRoom) { message.warning('请先在左侧输入房间号并订阅'); return; }
    setStartingRec(true);
    try {
      const outputDir = customRecordingDir.trim().replace(/[\\/]+$/, '');
      const updated = await getTauriApiClient().startRecording({
        roomId: activeRoom.roomId,
        outputDir: outputDir || undefined,
        qn: recordingQualityQn,
      });
      clearRoomManuallyStopped(updated.roomId);
      upsertLiveRoom(updated);
      setActiveRoom(updated.roomId);
      message.success(`开始录制 #${updated.roomId}，保存目录：${updated.saveDir ?? '默认工作区'}`);
    } catch (err) {
      message.error(`启动直播录制失败：${formatIpcError(err)}`);
    } finally {
      setStartingRec(false);
    }
  };

  const handleDeleteClip = async (clipId: string, title: string): Promise<void> => {
    try {
      await getTauriApiClient().removeClip(clipId);
      removeClip(clipId);
      message.info(`已删除切片「${title}」`);
    } catch (err) {
      message.error(`删除切片失败：${formatIpcError(err)}`);
    }
  };

  const handleSendToSubtitleWorkbench = (clipId: string, clipDuration: number, fps: number): void => {
    setActiveClip(clipId);
    usePlaybackStore.getState().setMediaMetrics(clipDuration, fps);
    usePlaybackStore.getState().setCurrentTime(0);
    setMode('subtitle-workbench');
  };

  return (
    <main style={studioStyles.mainSplit} data-testid="live-monitor-view">
      <LeftSidebar />

      <section style={{ ...studioStyles.centerStage, padding: 12, gap: 10 }}>
        <div
          ref={stageContainerRef}
          style={{ flex: 1, minHeight: 0, borderRadius: 8, backgroundColor: '#07080A', borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
        >
          <div
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { if (activeRoom?.timeshiftHlsUrl) hlsPlayer.togglePlay(); }}
            style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: activeRoom?.timeshiftHlsUrl ? 'pointer' : 'default' }}
          >
            {/* 注意：不写死 JSX muted 属性，完全交由 useHlsLivePlayer 统一同步静音状态，防止切换直播间后按钮失步 */}
            <video ref={videoRef} tabIndex={-1} playsInline data-testid="live-hls-video" style={{ width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', display: activeRoom?.timeshiftHlsUrl ? 'block' : 'none' }} />

            <DanmakuScPreviewOverlay
              currentTimeSec={hlsPlayer.currentTimeSec}
              danmaku={liveEvents?.recentDanmaku ?? []}
              superChats={liveEvents?.superChats ?? []}
              showDanmaku={showDanmakuPreview}
              showSc={showScPreview}
            />

            <StageHudStrip
              visible={showHud}
              onChangeVisible={setShowHud}
              overlayTestId="live-hud-overlay"
              hideBtnTestId="hide-live-hud-btn"
              showBtnTestId="show-live-hud-btn"
            >
              <Tag color={activeRoom?.status === 'recording' ? 'magenta' : 'cyan'} style={{ margin: 0 }}>
                <Radio size={10} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                {activeRoom ? `#${activeRoom.roomId} · ${activeRoom.anchorName}` : '未选择房间'}
              </Tag>
              {activeRoom && (
                <Tag className="bc-tabular" style={{ margin: 0 }}>
                  {activeRoom.bitrateKbps} kbps · 已录 {formatDurationHms(activeRoom.durationSec)}
                </Tag>
              )}
              {hlsPlayer.videoWidth > 0 && (
                <Tag color="green" className="bc-tabular" style={{ margin: 0 }}>
                  LIVE {hlsPlayer.videoWidth}×{hlsPlayer.videoHeight}
                </Tag>
              )}
            </StageHudStrip>

            {!activeRoom?.timeshiftHlsUrl ? (
              <div style={{ textAlign: 'center', maxWidth: 480, padding: 16 }}>
                <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                  {activeRoom?.title ?? '请在左侧输入房间号并订阅'}
                </div>
                <div style={{ fontSize: 12, color: STUDIO_TOKENS.textSecondary, marginBottom: 14 }}>
                  点击下方按钮后将拉取 B 站原画 H.264 直播流，实时落盘修复 FLV 并开启本地 2s 时移播放。
                </div>
                <Button type="primary" icon={<Play size={13} />} loading={startingRec} onClick={() => void handleStartLiveNow()} data-testid="stage-start-record-btn">
                  立即开始录制并开启实时画面
                </Button>
              </div>
            ) : (
              hlsPlayer.phase !== 'playing' &&
              hlsPlayer.phase !== 'paused' && (
                <div style={{ position: 'absolute', bottom: 16, padding: '6px 12px', borderRadius: 6, backgroundColor: 'rgba(18, 19, 22, 0.86)', fontSize: 12, color: STUDIO_TOKENS.brandCyan, pointerEvents: 'none' }}>
                  {hlsPlayer.errorText ??
                    (hlsPlayer.videoWidth > 0 ? '实时流缓冲同步中…' : '正在建立 2s GOP 本地时移流缓冲，首帧通常在 2~4 秒内出现…')}
                </div>
              )
            )}
          </div>

          {activeRoom?.timeshiftHlsUrl && (
            <UnifiedPlayerControlsBar
              testId="live-custom-controls-bar"
              playBtnTestId="live-toggle-play-btn"
              currentTimeSec={hlsPlayer.currentTimeSec}
              durationSec={Math.max(hlsPlayer.bufferedDurationSec, activeRoom.durationSec)}
              isPaused={hlsPlayer.isPaused}
              isMuted={hlsPlayer.isMuted}
              volume={hlsPlayer.volume}
              playbackRate={hlsPlayer.playbackRate}
              showDanmakuPreview={showDanmakuPreview}
              onToggleDanmakuPreview={() => setShowDanmakuPreview((v) => !v)}
              showScPreview={showScPreview}
              onToggleScPreview={() => setShowScPreview((v) => !v)}
              onTogglePlay={hlsPlayer.togglePlay}
              onSeek={hlsPlayer.seekTo}
              onSeekRelative={hlsPlayer.seekRelative}
              onToggleMute={hlsPlayer.toggleMute}
              onChangeVolume={hlsPlayer.setVolume}
              onChangePlaybackRate={hlsPlayer.setPlaybackRate}
              onJumpLive={() => hlsPlayer.seekTo(Math.max(0, hlsPlayer.bufferedDurationSec - 1))}
              onToggleFullscreen={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
                else void stageContainerRef.current?.requestFullscreen?.();
              }}
            />
          )}
        </div>

        <div
          data-testid="live-save-location-bar"
          style={{ padding: '8px 12px', borderRadius: 6, backgroundColor: STUDIO_TOKENS.bgPanel, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11 }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, minWidth: 0, flex: 1 }}>
            <FolderOpen size={13} color={STUDIO_TOKENS.brandCyan} style={{ flexShrink: 0, marginTop: 2 }} />
            <span style={{ color: STUDIO_TOKENS.textSecondary, flexShrink: 0 }}>保存位置：</span>
            <code style={{ color: STUDIO_TOKENS.textPrimary, wordBreak: 'break-all', lineHeight: 1.4 }}>
              {activeRoom?.flvPath ?? activeRoom?.saveDir ?? '默认录播目录（点击顶部「设置」可自定义）'}
            </code>
          </div>
          <div style={{ display: 'inline-flex', gap: 6, flexShrink: 0 }}>
            <Button size="small" icon={<FolderOpen size={11} />} data-testid="open-live-save-dir-btn" onClick={() => revealInExplorer(activeRoom?.flvPath ?? activeRoom?.saveDir ?? '')}>
              打开目录
            </Button>
            <Button size="small" icon={<Copy size={11} />} onClick={() => copyText(activeRoom?.saveDir ?? activeRoom?.flvPath ?? '', '保存目录')}>
              复制路径
            </Button>
          </div>
        </div>

        <ClipRangeBar
          danmakuDensity={activeRoom?.danmakuDensity ?? []}
          currentTimeSec={hlsPlayer.currentTimeSec}
          sliderMax={clipCtrl.sliderMax}
          clipInSec={clipCtrl.clipInSec}
          clipOutSec={clipCtrl.clipOutSec}
          clipTitle={clipCtrl.clipTitle}
          clipping={clipCtrl.clipping}
          onSeek={hlsPlayer.seekTo}
          onChangeRange={clipCtrl.setRange}
          onChangeTitle={clipCtrl.setClipTitle}
          onMarkInCurrent={markInCurrent}
          onMarkOutCurrent={markOutCurrent}
          onSelectRecent15s={() => clipCtrl.selectRecent(15)}
          onExportClip={() => void clipCtrl.exportClip()}
        />
      </section>

      <LiveClipsQueue
        clips={liveClips}
        activeRoomId={activeRoom?.roomId ?? null}
        isRecording={activeRoom?.status === 'recording'}
        onCopyPath={copyText}
        onRevealInExplorer={revealInExplorer}
        onDeleteClip={(clipId, title) => void handleDeleteClip(clipId, title)}
        onSendToSubtitle={handleSendToSubtitleWorkbench}
        onSeek={hlsPlayer.seekTo}
      />
    </main>
  );
}
