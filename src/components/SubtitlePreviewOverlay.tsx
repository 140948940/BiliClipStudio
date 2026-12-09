import { useEffect, useState, type RefObject } from 'react';
import type { AssStyle, SubtitleLine } from '../types/project';

interface SubtitlePreviewOverlayProps {
  /** 当前播放时刻命中的活动字幕行列表。 */
  activeLines: SubtitleLine[];
  /** 样式名到 ASS 样式定义的映射表。 */
  styleMap: Map<string, AssStyle>;
  /** ASS 文档画布高度（`PlayResY`，用于按真实预览窗口比例缩放字号与描边）。 */
  playResY: number;
  /** 视频画面容器引用（用于实时测量预览高度，1:1 对齐 Aegisub / libass 渲染比例）。 */
  stageRef?: RefObject<HTMLDivElement | null>;
}

function resolveAlignment(rawTags: string, styleAlign: number): number {
  const m = rawTags.match(/\\an([1-9])/);
  if (m && m[1]) {
    return Number(m[1]);
  }
  return styleAlign;
}

function formatCssFontFamily(fontName?: string): string {
  const raw = (fontName ?? 'Microsoft YaHei').trim() || 'Microsoft YaHei';
  const escaped = raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}", "Microsoft YaHei", sans-serif`;
}

/** Aegisub / libass 风格实时字幕预览叠层：真字体 `@font-face`、实心粗描边（`paint-order: stroke fill`）、无底框背景、自动分层防重叠。 */
export function SubtitlePreviewOverlay({
  activeLines,
  styleMap,
  playResY,
  stageRef,
}: SubtitlePreviewOverlayProps): JSX.Element {
  const [stageHeight, setStageHeight] = useState(540);

  useEffect(() => {
    const el = stageRef?.current;
    if (!el) {
      return;
    }
    const syncHeight = (): void => {
      const h = el.clientHeight;
      if (h > 40) {
        setStageHeight(h);
      }
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageRef]);

  const safePlayResY = Math.max(240, playResY || 1080);
  const scale = stageHeight / safePlayResY;

  const zoneBuckets: Record<'top' | 'middle' | 'bottom', SubtitleLine[]> = {
    top: [],
    middle: [],
    bottom: [],
  };

  for (const line of activeLines) {
    const st = styleMap.get(line.styleName);
    const align = resolveAlignment(line.rawAssTags, st?.alignment ?? 2);
    if (align >= 7) {
      zoneBuckets.top.push(line);
    } else if (align >= 4) {
      zoneBuckets.middle.push(line);
    } else {
      zoneBuckets.bottom.push(line);
    }
  }

  return (
    <>
      {(['top', 'middle', 'bottom'] as const).map((zone) => {
        const items = zoneBuckets[zone];
        if (items.length === 0) {
          return null;
        }
        return (
          <div
            key={zone}
            style={{
              position: 'absolute',
              left: 16,
              right: 16,
              top: zone === 'top' ? 14 : zone === 'middle' ? '44%' : undefined,
              bottom: zone === 'bottom' ? 14 : undefined,
              display: 'flex',
              flexDirection: zone === 'bottom' ? 'column-reverse' : 'column',
              gap: 4,
              pointerEvents: 'none',
            }}
          >
            {items.map((line) => {
              const st = styleMap.get(line.styleName);
              const align = resolveAlignment(line.rawAssTags, st?.alignment ?? 2);
              const justify =
                align % 3 === 1 ? 'flex-start' : align % 3 === 0 ? 'flex-end' : 'center';
              const scaledFont = Math.max(14, Number(((st?.fontSize ?? 48) * scale).toFixed(1)));
              // CSS stroke 以字形边缘为中心向内外各扩展一半，配合 paint-order: stroke fill 需取 >=2 倍宽度对齐 libass 外描边
              const rawOutline = st?.outlineWidth ?? 2;
              const outlinePx =
                rawOutline > 0 ? Math.max(1.5, Number((rawOutline * scale * 2.6).toFixed(2))) : 0;
              const shadowPx = Math.max(0, Number(((st?.shadowDepth ?? 2) * scale).toFixed(2)));
              const primaryColor = st?.primaryColorHex ?? '#FFFFFF';
              const outlineColor = st?.outlineColorHex ?? '#FFFFFF';

              return (
                <div
                  key={line.id}
                  data-testid={`preview-sub-${line.id}`}
                  style={{ display: 'flex', justifyContent: justify }}
                >
                  <span
                    style={{
                      fontFamily: formatCssFontFamily(st?.fontName),
                      fontSize: scaledFont,
                      fontWeight: st?.bold ? 700 : 400,
                      fontStyle: st?.italic ? 'italic' : 'normal',
                      lineHeight: 1.2,
                      color: primaryColor,
                      WebkitTextFillColor: primaryColor,
                      WebkitTextStroke: outlinePx > 0 ? `${outlinePx}px ${outlineColor}` : undefined,
                      paintOrder: 'stroke fill',
                      filter:
                        shadowPx > 0
                          ? `drop-shadow(${shadowPx}px ${shadowPx}px 0px rgba(0, 0, 0, 0.85))`
                          : undefined,
                      whiteSpace: 'pre-wrap',
                      textAlign: align % 3 === 1 ? 'left' : align % 3 === 0 ? 'right' : 'center',
                    }}
                  >
                    {line.text}
                  </span>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
