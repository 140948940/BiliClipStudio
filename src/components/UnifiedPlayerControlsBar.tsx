import { Button, Select, Slider, Tooltip } from 'antd';
import {
  ChevronLeft,
  ChevronRight,
  FastForward,
  Maximize2,
  Pause,
  Play,
  Radio,
  Rewind,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { formatDurationHms, formatTimecode } from '../utils/timecode';

/** 社区通用播放器倍速档位（支持 0.25x 慢放逐字校对到 3.0x 快进扫片）。 */
export const PLAYBACK_RATE_OPTIONS = [
  { label: '0.25x', value: 0.25 },
  { label: '0.5x', value: 0.5 },
  { label: '0.75x', value: 0.75 },
  { label: '1.0x', value: 1 },
  { label: '1.25x', value: 1.25 },
  { label: '1.5x', value: 1.5 },
  { label: '2.0x', value: 2 },
  { label: '3.0x', value: 3 },
];

/** 抽象复用的统一暗色播控条 Props（同时服务直播监控时移台与 AI 字幕工作台）。 */
export interface UnifiedPlayerControlsBarProps {
  /** 当前播放时间（秒）。 */
  currentTimeSec: number;
  /** 总时长或已缓冲时长（秒）。 */
  durationSec: number;
  /** 是否处于暂停状态。 */
  isPaused: boolean;
  /** 是否静音。 */
  isMuted: boolean;
  /** 音量（0 ~ 1）。 */
  volume: number;
  /** 当前倍速（0.25 ~ 3.0）。 */
  playbackRate: number;
  /** 帧率（仅时间码显示与逐帧步进时使用）。 */
  fps?: number;
  /** 时间显示格式：`hms`（直播台）或 `timecode`（字幕工作台）。 */
  timeFormat?: 'hms' | 'timecode';
  /** 快退/快进步长（秒，默认 5s）。 */
  seekStepSec?: number;
  /** 根节点测试 ID。 */
  testId?: string;
  /** 播放按钮测试 ID。 */
  playBtnTestId?: string;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onSeekRelative: (deltaSec: number) => void;
  onToggleMute: () => void;
  onChangeVolume: (vol: number) => void;
  onChangePlaybackRate: (rate: number) => void;
  /** 可选：是否开启画面弹幕渲染预览。 */
  showDanmakuPreview?: boolean;
  /** 可选：切换画面弹幕渲染预览开关。 */
  onToggleDanmakuPreview?: () => void;
  /** 可选：是否开启画面 SC 渲染预览。 */
  showScPreview?: boolean;
  /** 可选：切换画面 SC 渲染预览开关。 */
  onToggleScPreview?: () => void;
  /** 可选逐帧步进回调（字幕工作台使用）。 */
  onStepFrame?: (deltaFrames: number) => void;
  /** 可选“跳到最新”回调（直播时移台使用）。 */
  onJumpLive?: () => void;
  /** 可选全屏切换回调。 */
  onToggleFullscreen?: () => void;
}

/** 统一复用的桌面播放器控制栏：支持播放/暂停、逐帧、快退/快进、0.25x~3x 倍速、音量与全屏。 */
export function UnifiedPlayerControlsBar({
  currentTimeSec,
  durationSec,
  isPaused,
  isMuted,
  volume,
  playbackRate,
  fps = 60,
  timeFormat = 'hms',
  seekStepSec = 5,
  testId = 'unified-player-controls-bar',
  playBtnTestId = 'player-toggle-play-btn',
  onTogglePlay,
  onSeek,
  onSeekRelative,
  onToggleMute,
  onChangeVolume,
  onChangePlaybackRate,
  showDanmakuPreview,
  onToggleDanmakuPreview,
  showScPreview,
  onToggleScPreview,
  onStepFrame,
  onJumpLive,
  onToggleFullscreen,
}: UnifiedPlayerControlsBarProps): JSX.Element {
  const maxSec = Math.max(durationSec, currentTimeSec, 0.5);
  const timeDisplay =
    timeFormat === 'timecode'
      ? `${formatTimecode(currentTimeSec, fps)} / ${formatTimecode(durationSec, fps)}`
      : `${formatDurationHms(Math.floor(currentTimeSec))} / ${formatDurationHms(Math.floor(durationSec))}`;

  return (
    <div
      data-testid={testId}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        padding: '4px 10px 6px',
        backgroundColor: 'rgba(14, 15, 19, 0.94)',
        borderTopStyle: 'solid',
        borderTopWidth: 1,
        borderTopColor: STUDIO_TOKENS.borderSubtle,
        flexShrink: 0,
      }}
    >
      <Slider
        min={0}
        max={Number(maxSec.toFixed(2))}
        step={timeFormat === 'timecode' ? 0.05 : 0.1}
        tooltip={{
          formatter: (v) =>
            timeFormat === 'timecode'
              ? formatTimecode(Number(v ?? 0), fps)
              : `${Number(v ?? 0).toFixed(1)}s`,
        }}
        value={Math.min(maxSec, currentTimeSec)}
        onChange={(val) => onSeek(val)}
        style={{ margin: '2px 4px 2px' }}
      />

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {onStepFrame && (
            <Tooltip title="上一帧 (←)">
              <Button size="small" type="text" icon={<ChevronLeft size={14} />} onClick={() => onStepFrame(-1)} />
            </Tooltip>
          )}
          <Tooltip title={`快退 ${seekStepSec} 秒`}>
            <Button
              size="small"
              type="text"
              data-testid="player-rewind-btn"
              icon={<Rewind size={13} />}
              onClick={() => onSeekRelative(-seekStepSec)}
            />
          </Tooltip>
          <Tooltip title="播放 / 暂停 (Space)">
            <Button
              size="small"
              type="primary"
              data-testid={playBtnTestId}
              icon={isPaused ? <Play size={13} /> : <Pause size={13} />}
              onClick={onTogglePlay}
            />
          </Tooltip>
          <Tooltip title={`快进 ${seekStepSec} 秒`}>
            <Button
              size="small"
              type="text"
              data-testid="player-forward-btn"
              icon={<FastForward size={13} />}
              onClick={() => onSeekRelative(seekStepSec)}
            />
          </Tooltip>
          {onStepFrame && (
            <Tooltip title="下一帧 (→)">
              <Button size="small" type="text" icon={<ChevronRight size={14} />} onClick={() => onStepFrame(1)} />
            </Tooltip>
          )}
          <span
            className="bc-tabular"
            style={{ fontSize: 11, color: STUDIO_TOKENS.textPrimary, padding: '0 4px', whiteSpace: 'nowrap' }}
          >
            {timeDisplay}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {onToggleDanmakuPreview && (
            <Tooltip title={showDanmakuPreview ? '关闭画面弹幕预览' : '开启画面弹幕渲染预览'}>
              <Button
                size="small"
                type={showDanmakuPreview ? 'primary' : 'default'}
                onClick={onToggleDanmakuPreview}
                data-testid="toggle-preview-danmaku-btn"
                style={{ padding: '0 6px', fontSize: 11 }}
              >
                弹幕
              </Button>
            </Tooltip>
          )}
          {onToggleScPreview && (
            <Tooltip title={showScPreview ? '关闭画面 SC 预览' : '开启画面醒目留言 (SC) 渲染预览'}>
              <Button
                size="small"
                type={showScPreview ? 'primary' : 'default'}
                onClick={onToggleScPreview}
                data-testid="toggle-preview-sc-btn"
                style={{ padding: '0 6px', fontSize: 11 }}
              >
                SC
              </Button>
            </Tooltip>
          )}

          <Tooltip title="调节播放倍速（慢放校轴 / 快进扫片）">
            <Select
              size="small"
              value={playbackRate}
              options={PLAYBACK_RATE_OPTIONS}
              onChange={onChangePlaybackRate}
              style={{ width: 72 }}
              popupMatchSelectWidth={false}
              data-testid="playback-rate-select"
            />
          </Tooltip>

          <Tooltip title={isMuted ? '取消静音' : '静音'}>
            <Button
              size="small"
              type="text"
              icon={isMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
              onClick={onToggleMute}
            />
          </Tooltip>

          <div style={{ width: 58, flexShrink: 0 }}>
            <Slider
              min={0}
              max={1}
              step={0.05}
              tooltip={{ formatter: (v) => `${Math.round(Number(v ?? 0) * 100)}%` }}
              value={isMuted ? 0 : volume}
              onChange={onChangeVolume}
              style={{ margin: 0 }}
            />
          </div>

          {onJumpLive && (
            <Tooltip title="跳转至最新实时画面">
              <Button size="small" icon={<Radio size={11} />} onClick={onJumpLive}>
                跳到最新
              </Button>
            </Tooltip>
          )}

          {onToggleFullscreen && (
            <Tooltip title="全屏预览">
              <Button size="small" type="text" icon={<Maximize2 size={13} />} onClick={onToggleFullscreen} />
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}
