import { Button, Input, InputNumber, Slider, Tooltip } from 'antd';
import { Activity, Scissors } from 'lucide-react';
import type { DanmakuDensityPoint } from '../types/project';
import { STUDIO_TOKENS } from '../theme/antdTheme';

/** 自由切片控制面板 Props。 */
export interface LiveClipControlsProps {
  danmakuDensity: DanmakuDensityPoint[];
  currentTimeSec: number;
  sliderMax: number;
  clipInSec: number;
  clipOutSec: number;
  clipTitle: string;
  clipping: boolean;
  onSeek: (sec: number) => void;
  onChangeRange: (inSec: number, outSec: number) => void;
  onChangeTitle: (title: string) => void;
  onMarkInCurrent: () => void;
  onMarkOutCurrent: () => void;
  onSelectRecent15s: () => void;
  onExportClip: () => void;
}

/** 直播时移自由切片控制区：弹幕高能曲线跳转 + 双滑块自由区间 + 精确入出点数字框。 */
export function LiveClipControls({
  danmakuDensity,
  currentTimeSec,
  sliderMax,
  clipInSec,
  clipOutSec,
  clipTitle,
  clipping,
  onSeek,
  onChangeRange,
  onChangeTitle,
  onMarkInCurrent,
  onMarkOutCurrent,
  onSelectRecent15s,
  onExportClip,
}: LiveClipControlsProps): JSX.Element {
  return (
    <div
      style={{
        padding: '8px 10px',
        borderRadius: 8,
        backgroundColor: STUDIO_TOKENS.bgPanel,
        borderStyle: 'solid',
        borderWidth: 1,
        borderColor: STUDIO_TOKENS.borderSubtle,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
        <span style={{ color: STUDIO_TOKENS.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Activity size={12} color={STUDIO_TOKENS.brandCyan} />
          自由拖动入/出点区间切片（点击柱条可跳转回看）
        </span>
        <span className="bc-tabular" style={{ color: STUDIO_TOKENS.brandCyan }}>
          画面 {currentTimeSec.toFixed(1)}s / 已缓冲 {sliderMax.toFixed(1)}s · 选区{' '}
          {(clipOutSec - clipInSec).toFixed(1)}s
        </span>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 3,
          height: 32,
          padding: '3px 6px',
          borderRadius: 6,
          backgroundColor: STUDIO_TOKENS.bgStage,
        }}
      >
        {danmakuDensity.map((pt) => (
          <div
            key={pt.offsetSec}
            title={`点击跳转至 ${pt.offsetSec}s（${pt.count} 条弹幕）`}
            onClick={() => onSeek(pt.offsetSec)}
            style={{
              flex: 1,
              height: `${Math.max(14, Math.round(pt.intensity * 100))}%`,
              borderRadius: 2,
              cursor: 'pointer',
              backgroundColor: pt.intensity > 0.75 ? STUDIO_TOKENS.brandPink : STUDIO_TOKENS.brandCyan,
              opacity: 0.85,
            }}
          />
        ))}
      </div>

      <Slider
        range
        min={0}
        max={sliderMax}
        step={0.1}
        style={{ margin: '4px 6px' }}
        value={[clipInSec, clipOutSec]}
        onChange={(vals) => {
          const [inV, outV] = vals;
          if (inV !== undefined && outV !== undefined) {
            onChangeRange(inV, outV);
          }
        }}
      />

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>入点</span>
          <InputNumber
            size="small"
            min={0}
            max={Math.max(0, clipOutSec - 0.5)}
            step={0.5}
            value={clipInSec}
            onChange={(v) => onChangeRange(Number(v ?? 0), clipOutSec)}
            style={{ width: 72 }}
            data-testid="clip-in-input"
          />
          <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>出点</span>
          <InputNumber
            size="small"
            min={clipInSec + 0.5}
            max={sliderMax}
            step={0.5}
            value={clipOutSec}
            onChange={(v) => onChangeRange(clipInSec, Number(v ?? clipInSec + 1))}
            style={{ width: 72 }}
            data-testid="clip-out-input"
          />
          <Tooltip title="快捷键 I：将入点设为当前播放画面时间">
            <Button
              size="small"
              data-testid="live-mark-in-current-btn"
              onClick={onMarkInCurrent}
            >
              入点=当前 (I)
            </Button>
          </Tooltip>
          <Tooltip title="快捷键 O：将出点设为当前播放画面时间">
            <Button
              size="small"
              data-testid="live-mark-out-current-btn"
              onClick={onMarkOutCurrent}
            >
              出点=当前 (O)
            </Button>
          </Tooltip>
          <Button size="small" onClick={onSelectRecent15s}>
            最近15s
          </Button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Input
            size="small"
            style={{ width: 170 }}
            placeholder="切片命名（留空自动命名）"
            value={clipTitle}
            onChange={(e) => onChangeTitle(e.target.value)}
          />
          <Button
            size="small"
            type="primary"
            icon={<Scissors size={12} />}
            loading={clipping}
            onClick={onExportClip}
            data-testid="live-export-lossless-btn"
          >
            秒级无损切片 (-c copy)
          </Button>
        </div>
      </div>
    </div>
  );
}
