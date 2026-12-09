import { Button, Slider, Tooltip } from 'antd';
import { Maximize2, Pause, Play, Radio, Volume2, VolumeX } from 'lucide-react';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { formatDurationHms } from '../utils/timecode';

/** 直播时移自定义播控栏 Props（替代原生 `<video controls>`，彻底消除鼠标悬停/点击视频时快捷键失效）。 */
export interface LivePlayerControlsBarProps {
  currentTimeSec: number;
  bufferedDurationSec: number;
  isPaused: boolean;
  isMuted: boolean;
  volume: number;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onToggleMute: () => void;
  onChangeVolume: (vol: number) => void;
  onJumpLive: () => void;
  onToggleFullscreen: () => void;
}

/** 直播监控台专属自定义暗色播控条：播放/暂停、无自动回弹时移进度条、音量、跳到最新与全屏。 */
export function LivePlayerControlsBar({
  currentTimeSec,
  bufferedDurationSec,
  isPaused,
  isMuted,
  volume,
  onTogglePlay,
  onSeek,
  onToggleMute,
  onChangeVolume,
  onJumpLive,
  onToggleFullscreen,
}: LivePlayerControlsBarProps): JSX.Element {
  const maxSec = Math.max(bufferedDurationSec, currentTimeSec, 1);

  return (
    <div
      data-testid="live-custom-controls-bar"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px',
        backgroundColor: 'rgba(14, 15, 19, 0.94)',
        borderTopStyle: 'solid',
        borderTopWidth: 1,
        borderTopColor: STUDIO_TOKENS.borderSubtle,
        flexShrink: 0,
      }}
    >
      <Tooltip title="播放 / 暂停 (Space)">
        <Button
          size="small"
          type="text"
          data-testid="live-toggle-play-btn"
          icon={isPaused ? <Play size={14} /> : <Pause size={14} />}
          onClick={onTogglePlay}
        />
      </Tooltip>

      <span
        className="bc-tabular"
        style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, flexShrink: 0, minWidth: 108 }}
      >
        {formatDurationHms(Math.floor(currentTimeSec))} /{' '}
        {formatDurationHms(Math.floor(bufferedDurationSec))}
      </span>

      <div style={{ flex: 1, minWidth: 80 }}>
        <Slider
          min={0}
          max={Number(maxSec.toFixed(1))}
          step={0.1}
          tooltip={{ formatter: (v) => `${Number(v ?? 0).toFixed(1)}s` }}
          value={Math.min(maxSec, currentTimeSec)}
          onChange={(val) => onSeek(val)}
          style={{ margin: '0 4px' }}
        />
      </div>

      <Tooltip title={isMuted ? '取消静音' : '静音'}>
        <Button
          size="small"
          type="text"
          icon={isMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
          onClick={onToggleMute}
        />
      </Tooltip>

      <div style={{ width: 64, flexShrink: 0 }}>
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

      <Tooltip title="跳转至最新实时画面">
        <Button size="small" icon={<Radio size={11} />} onClick={onJumpLive}>
          跳到最新
        </Button>
      </Tooltip>

      <Tooltip title="全屏预览">
        <Button size="small" type="text" icon={<Maximize2 size={13} />} onClick={onToggleFullscreen} />
      </Tooltip>
    </div>
  );
}
