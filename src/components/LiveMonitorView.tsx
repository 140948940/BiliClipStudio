import { useEffect, useRef, useState } from 'react';
import { App as AntdApp, Button, Tag } from 'antd';
import { Copy, FolderOpen, Play, Radio } from 'lucide-react';
import { useHlsLivePlayer } from '../hooks/useHlsLivePlayer';
import { useLiveMonitorShortcuts } from '../hooks/useLiveMonitorShortcuts';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import { formatDurationHms } from '../utils/timecode';
import { LeftSidebar } from './LeftSidebar';
import { LiveClipControls } from './LiveClipControls';
import { LiveClipsQueue } from './LiveClipsQueue';
import { LivePlayerControlsBar } from './LivePlayerControlsBar';

/**
 * 独立视图 1 — 直播监控切片台（与字幕识别彻底解耦）：
 * 左栏订阅与录制 B 站直播间并配置保存目录；中栏实时播放本地 HLS 时移画面、展示录制落盘路径与自由区间无损切片；
 * 右栏集中展示切出的无损 MP4 切片路径并支持一键送入字幕工作台。
 */
export function LiveMonitorView(): JSX.Element {
  const { message } = AntdApp.useApp();
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [clipTitle, setClipTitle] = useState('');
  const [clipping, setClipping] = useState(false);
  const [startingRec, setStartingRec] = useState(false);
  const [clipInSec, setClipInSec] = useState(0);
  const [clipOutSec, setClipOutSec] = useState(10);

  const mode = useWorkspaceStore((s) => s.mode);
  const liveRooms = useWorkspaceStore((s) => s.liveRooms);
  const activeRoomId = useWorkspaceStore((s) => s.activeRoomId);
  const clips = useWorkspaceStore((s) => s.clips);
  const addClip = useWorkspaceStore((s) => s.addClip);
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

  const sliderMax = Math.max(
    Math.ceil(hlsPlayer.bufferedDurationSec),
    Math.ceil(hlsPlayer.currentTimeSec),
    Math.ceil(clipOutSec),
    activeRoom?.durationSec ?? 0,
    10,
  );

  useEffect(() => {
    setClipOutSec((prev) => {
      if (prev <= clipInSec) {
        return Math.min(sliderMax, Number((clipInSec + 5).toFixed(1)));
      }
      return Math.min(prev, sliderMax);
    });
  }, [sliderMax, clipInSec]);

  const { markInCurrent, markOutCurrent } = useLiveMonitorShortcuts({
    mode,
    videoRef,
    currentTimeSec: hlsPlayer.currentTimeSec,
    sliderMax,
    clipInSec,
    onSetClipIn: setClipInSec,
    onSetClipOut: setClipOutSec,
    onSeek: hlsPlayer.seekTo,
  });

  const copyText = (text: string, label: string): void => {
    if (!text) {
      return;
    }
    void navigator.clipboard?.writeText(text);
    message.success(`已复制${label}：${text}`);
  };

  const handleStartLiveNow = async (): Promise<void> => {
    if (!activeRoom) {
      message.warning('请先在左侧输入房间号并订阅');
      return;
    }
    setStartingRec(true);
    try {
      const outputDir = customRecordingDir.trim().replace(/[\\/]+$/, '');
      const updated = await getTauriApiClient().startRecording({
        roomId: activeRoom.roomId,
        outputDir: outputDir || undefined,
        qn: recordingQualityQn,
      });
      upsertLiveRoom(updated);
      setActiveRoom(updated.roomId);
      message.success(`开始录制 #${updated.roomId}，保存目录：${updated.saveDir ?? '默认工作区'}`);
    } catch (err) {
      message.error(`启动直播录制失败：${formatIpcError(err)}`);
    } finally {
      setStartingRec(false);
    }
  };

  const handleLosslessClipFromLive = async (): Promise<void> => {
    if (!activeRoom) {
      message.warning('请先选择或订阅一个直播间');
      return;
    }
    if (clipOutSec <= clipInSec) {
      message.warning('切片出点必须大于入点');
      return;
    }
    setClipping(true);
    try {
      const inputPath =
        activeRoom.flvPath ??
        `recordings/${activeRoom.anchorName}-${activeRoom.roomId}/${activeRoom.title}.flv`;
      const title =
        clipTitle.trim() || `${activeRoom.anchorName}_无损切片_${Math.round(clipInSec)}s-${Math.round(clipOutSec)}s`;
      const res = await getTauriApiClient().exportLosslessClip({
        roomId: activeRoom.roomId, inputPath, startSec: clipInSec, endSec: clipOutSec, title,
      });
      addClip(res.clip);
      setClipTitle('');
      message.success(`无损切片已保存至：${res.clip.videoPath}`);
    } catch (err) {
      message.error(`无损切片失败：${formatIpcError(err)}`);
    } finally {
      setClipping(false);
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

  const handleSelectRecent15s = (): void => {
    const end = Math.max(1, Number(Math.max(hlsPlayer.bufferedDurationSec, activeRoom?.durationSec ?? 0).toFixed(1)));
    const start = Math.max(0, Number((end - 15).toFixed(1)));
    setClipInSec(start);
    setClipOutSec(end);
  };

  return (
    <main style={studioStyles.mainSplit} data-testid="live-monitor-view">
      <LeftSidebar />

      {/* 中栏：实时 HLS 直播画面 + 自定义播控条 + 保存路径栏 + 自由区间无损切片台 */}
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
            <video ref={videoRef} tabIndex={-1} playsInline muted data-testid="live-hls-video" style={{ width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', display: activeRoom?.timeshiftHlsUrl ? 'block' : 'none' }} />

            <div style={{ position: 'absolute', top: 10, left: 12, display: 'flex', gap: 6, flexWrap: 'wrap', zIndex: 2, pointerEvents: 'none' }}>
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
            </div>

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
                    (hlsPlayer.videoWidth > 0
                      ? '实时流缓冲同步中…'
                      : '正在建立 2s GOP 本地时移流缓冲，首帧通常在 2~4 秒内出现…')}
                </div>
              )
            )}
          </div>

          {activeRoom?.timeshiftHlsUrl && (
            <LivePlayerControlsBar
              currentTimeSec={hlsPlayer.currentTimeSec}
              bufferedDurationSec={Math.max(hlsPlayer.bufferedDurationSec, activeRoom.durationSec)}
              isPaused={hlsPlayer.isPaused}
              isMuted={hlsPlayer.isMuted}
              volume={hlsPlayer.volume}
              onTogglePlay={hlsPlayer.togglePlay}
              onSeek={hlsPlayer.seekTo}
              onToggleMute={hlsPlayer.toggleMute}
              onChangeVolume={hlsPlayer.setVolume}
              onJumpLive={() => hlsPlayer.seekTo(Math.max(0, hlsPlayer.bufferedDurationSec - 1))}
              onToggleFullscreen={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
                else void stageContainerRef.current?.requestFullscreen?.();
              }}
            />
          )}
        </div>

        {/* 直播保存位置可视化条 */}
        <div
          data-testid="live-save-location-bar"
          style={{ padding: '8px 12px', borderRadius: 6, backgroundColor: STUDIO_TOKENS.bgPanel, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11 }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, minWidth: 0, flex: 1 }}>
            <FolderOpen size={13} color={STUDIO_TOKENS.brandCyan} style={{ flexShrink: 0, marginTop: 2 }} />
            <span style={{ color: STUDIO_TOKENS.textSecondary, flexShrink: 0 }}>保存位置：</span>
            <code style={{ color: STUDIO_TOKENS.textPrimary, wordBreak: 'break-all', lineHeight: 1.4 }}>
              {activeRoom?.flvPath ?? activeRoom?.saveDir ?? 'biliclip-recordings/recordings/（点击开始录制自动创建）'}
            </code>
          </div>
          <Button size="small" style={{ flexShrink: 0 }} icon={<Copy size={11} />} onClick={() => copyText(activeRoom?.saveDir ?? activeRoom?.flvPath ?? '', '保存目录')}>
            复制路径
          </Button>
        </div>

        <LiveClipControls
          danmakuDensity={activeRoom?.danmakuDensity ?? []}
          currentTimeSec={hlsPlayer.currentTimeSec}
          sliderMax={sliderMax}
          clipInSec={clipInSec}
          clipOutSec={clipOutSec}
          clipTitle={clipTitle}
          clipping={clipping}
          onSeek={hlsPlayer.seekTo}
          onChangeRange={(inSec, outSec) => { setClipInSec(inSec); setClipOutSec(outSec); }}
          onChangeTitle={setClipTitle}
          onMarkInCurrent={markInCurrent}
          onMarkOutCurrent={markOutCurrent}
          onSelectRecent15s={handleSelectRecent15s}
          onExportClip={() => void handleLosslessClipFromLive()}
        />
      </section>

      <LiveClipsQueue
        clips={liveClips}
        activeRoomId={activeRoom?.roomId ?? null}
        isRecording={activeRoom?.status === 'recording'}
        onCopyPath={copyText}
        onDeleteClip={(clipId, title) => void handleDeleteClip(clipId, title)}
        onSendToSubtitle={handleSendToSubtitleWorkbench}
        onSeek={hlsPlayer.seekTo}
      />
    </main>
  );
}
