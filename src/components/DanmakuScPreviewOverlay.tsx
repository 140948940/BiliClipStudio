import type { LiveDanmakuEntry, LiveSuperChatEntry } from '../types/ipc';

/** 画布弹幕与 SC 实时渲染预览层 Props（直播切片台与字幕工作台统一复用）。 */
export interface DanmakuScPreviewOverlayProps {
  /** 当前播放画面时间（秒）。 */
  currentTimeSec: number;
  /** 弹幕数据列表。 */
  danmaku: LiveDanmakuEntry[];
  /** 醒目留言 (SC) 数据列表。 */
  superChats: LiveSuperChatEntry[];
  /** 是否开启弹幕预览渲染。 */
  showDanmaku: boolean;
  /** 是否开启醒目留言 (SC) 预览渲染。 */
  showSc: boolean;
}

const SCROLL_DURATION_SEC = 10;
const LANE_COUNT = 10;

function intRgbToCss(color: number): string {
  const safe = Number.isFinite(color) && color > 0 ? color & 0xffffff : 0xffffff;
  return `#${safe.toString(16).padStart(6, '0')}`;
}

function scTierBgColor(priceCny: number): string {
  if (priceCny >= 2000) return 'rgba(171, 26, 50, 0.90)';
  if (priceCny >= 1000) return 'rgba(229, 77, 77, 0.90)';
  if (priceCny >= 500) return 'rgba(224, 148, 67, 0.90)';
  if (priceCny >= 100) return 'rgba(226, 181, 43, 0.90)';
  if (priceCny >= 50) return 'rgba(66, 125, 158, 0.90)';
  return 'rgba(42, 96, 178, 0.90)';
}

/**
 * 实时画布弹幕与 SC 叠加预览层（与后端 DanmakuFactory ASS 压制坐标及配色 1:1 对齐）：
 * - 所有位置均由 `currentTimeSec` 确定性计算，暂停、拖拽、0.25x 慢放或 3.0x 快进均零漂移；
 * - 层级位于语音字幕之下（zIndex=1），不遮挡 Aegisub 语音字幕且不拦截鼠标点击。
 */
export function DanmakuScPreviewOverlay({
  currentTimeSec,
  danmaku,
  superChats,
  showDanmaku,
  showSc,
}: DanmakuScPreviewOverlayProps): JSX.Element | null {
  if (!showDanmaku && !showSc) {
    return null;
  }

  const activeDanmaku = showDanmaku
    ? danmaku
        .map((item, idx) => ({ item, idx }))
        .filter(
          ({ item }) =>
            item.offsetSec <= currentTimeSec &&
            currentTimeSec <= item.offsetSec + SCROLL_DURATION_SEC,
        )
        .slice(-60)
    : [];

  const activeSc = showSc
    ? superChats
        .filter((sc) => {
          const dur = Math.min(120, Math.max(5, sc.durationSec || 60));
          return sc.offsetSec <= currentTimeSec && currentTimeSec <= sc.offsetSec + dur;
        })
        .slice(-4)
    : [];

  return (
    <div
      data-testid="danmaku-sc-preview-overlay"
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        zIndex: 1,
      }}
    >
      {/* Layer 0: 顶部 48% 多轨滚动弹幕 */}
      {activeDanmaku.map(({ item, idx }) => {
        const progress = (currentTimeSec - item.offsetSec) / SCROLL_DURATION_SEC;
        const leftPct = 100 - progress * 128;
        const topPct = 4 + (idx % LANE_COUNT) * 4.4;
        return (
          <div
            key={`dm-${idx}-${item.timestamp}`}
            data-testid="preview-danmaku-item"
            style={{
              position: 'absolute',
              top: `${topPct}%`,
              left: `${leftPct}%`,
              whiteSpace: 'nowrap',
              fontSize: 16,
              fontWeight: 700,
              color: intRgbToCss(item.color),
              opacity: 0.9,
              textShadow:
                '-1px -1px 0 rgba(0,0,0,0.85), 1px -1px 0 rgba(0,0,0,0.85), -1px 1px 0 rgba(0,0,0,0.85), 1px 1px 0 rgba(0,0,0,0.85)',
              willChange: 'left',
            }}
          >
            {item.text}
          </div>
        );
      })}

      {/* Layer 1: 左下安全区上方堆叠醒目留言 (SC) 卡片 */}
      {activeSc.length > 0 && (
        <div
          style={{
            position: 'absolute',
            left: 14,
            bottom: 68,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            maxWidth: 320,
          }}
        >
          {activeSc.map((sc, idx) => (
            <div
              key={`sc-${idx}-${sc.uid}-${sc.offsetSec}`}
              data-testid="preview-sc-card"
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                backgroundColor: scTierBgColor(sc.priceCny),
                color: '#FFFFFF',
                fontSize: 12,
                lineHeight: 1.35,
                boxShadow: '0 2px 8px rgba(0,0,0,0.45)',
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 2 }}>
                ¥{sc.priceCny.toFixed(0)} · {sc.userName}
              </div>
              <div style={{ wordBreak: 'break-word' }}>{sc.message}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
