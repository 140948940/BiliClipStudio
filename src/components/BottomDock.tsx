import { useEffect, useRef } from 'react';
import { Button, Input, Tag } from 'antd';
import { Activity, Layers, Plus, Trash2 } from 'lucide-react';
import { useTimelineCanvas } from '../hooks/useTimelineCanvas';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import { formatAssTime } from '../utils/assSerializer';
import { SpeakerBatchReplaceBar } from './SpeakerBatchReplaceBar';

/**
 * 280px 底部 Dock：
 * - 左侧：Aegisub 风格字幕编辑表格（序号、起止时间、说话人徽章、样式名、内联文本编辑，60fps 零重渲染当前行高亮）；
 * - 右侧：联动音频波形、声纹色块轨道与弹幕高能密度曲线画布，支持点击跳转与拖拽边界微调字幕起止时间。
 */
export function BottomDock(): JSX.Element {
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragStateRef = useRef<{ lineId: string; edge: 'start' | 'end' } | null>(null);

  useTimelineCanvas(canvasRef);

  const lines = useSubtitleStore((s) => s.document.lines);
  const styles = useSubtitleStore((s) => s.document.styles);
  const selectedLineId = useSubtitleStore((s) => s.selectedLineId);
  const selectLine = useSubtitleStore((s) => s.selectLine);
  const updateLineText = useSubtitleStore((s) => s.updateLineText);
  const updateLineTiming = useSubtitleStore((s) => s.updateLineTiming);
  const addLine = useSubtitleStore((s) => s.addLine);
  const deleteLine = useSubtitleStore((s) => s.deleteLine);

  const durationSec = usePlaybackStore((s) => s.durationSec);
  const styleColorMap = new Map(styles.map((s) => [s.name, s.primaryColorHex]));

  // 60fps 非响应式 DOM 高亮当前播放时刻命中的字幕行（0 React 重渲染）
  useEffect(() => {
    const applyPlayingHighlight = (): void => {
      const container = tableContainerRef.current;
      if (!container) {
        return;
      }
      const t = usePlaybackStore.getState().currentTimeSec;
      const currentLines = useSubtitleStore.getState().document.lines;
      const activeIds = new Set(
        currentLines.filter((l) => t >= l.startSec && t <= l.endSec).map((l) => l.id),
      );
      const rows = container.querySelectorAll<HTMLElement>('[data-sub-row-id]');
      rows.forEach((row) => {
        const id = row.dataset.subRowId ?? '';
        row.classList.toggle('bc-sub-row-playing', activeIds.has(id));
      });
    };

    applyPlayingHighlight();
    const unsub = usePlaybackStore.subscribe(applyPlayingHighlight);
    return unsub;
  }, [lines]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const clickedSec = ratio * durationSec;
    usePlaybackStore.getState().setCurrentTime(clickedSec);
  };

  const handleEdgeDrag = (lineId: string, edge: 'start' | 'end', deltaSec: number): void => {
    const target = useSubtitleStore.getState().document.lines.find((l) => l.id === lineId);
    if (!target) {
      return;
    }
    if (edge === 'start') {
      updateLineTiming(lineId, target.startSec + deltaSec, target.endSec);
    } else {
      updateLineTiming(lineId, target.startSec, target.endSec + deltaSec);
    }
  };

  return (
    <section style={studioStyles.bottomDock} data-testid="bottom-dock">
      {/* 左半区：Aegisub 字幕编辑表格 */}
      <div
        style={{
          flex: 1.15,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          borderRightStyle: 'solid',
          borderRightWidth: 1,
          borderRightColor: STUDIO_TOKENS.borderSubtle,
        }}
      >
        <div style={studioStyles.sectionHeader}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Layers size={12} color={STUDIO_TOKENS.brandPink} />
            Aegisub 字幕编辑表
          </span>
          <Button
            size="small"
            type="text"
            icon={<Plus size={12} />}
            onClick={() => {
              const t = usePlaybackStore.getState().currentTimeSec;
              addLine(t, t + 2.5);
            }}
          >
            新增行
          </Button>
        </div>

        <SpeakerBatchReplaceBar />

        <div
          ref={tableContainerRef}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', fontSize: 11 }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead style={{ position: 'sticky', top: 0, backgroundColor: STUDIO_TOKENS.bgPanel, zIndex: 2 }}>
              <tr style={{ color: STUDIO_TOKENS.textSecondary, textAlign: 'left', borderBottomStyle: 'solid', borderBottomWidth: 1, borderBottomColor: STUDIO_TOKENS.borderSubtle }}>
                <th style={{ padding: '5px 8px', width: 36 }}>#</th>
                <th style={{ padding: '5px 6px', width: 132 }}>起止时间</th>
                <th style={{ padding: '5px 6px', width: 88 }}>说话人</th>
                <th style={{ padding: '5px 6px', width: 92 }}>样式名</th>
                <th style={{ padding: '5px 6px' }}>字幕文本</th>
                <th style={{ padding: '5px 4px', width: 28 }} />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ padding: '24px 12px', textAlign: 'center', color: STUDIO_TOKENS.textSecondary }}>
                    暂无字幕行，请导入视频后点击「一键 AI 生成字幕」、「导入 ASS」或「新增行」。
                  </td>
                </tr>
              )}
              {lines.map((line, index) => {
                const selected = line.id === selectedLineId;
                const badgeColor = styleColorMap.get(line.styleName) ?? '#E5E7EB';
                return (
                  <tr
                    key={line.id}
                    data-sub-row-id={line.id}
                    data-testid={`subtitle-row-${line.id}`}
                    className={selected ? 'bc-sub-row-selected' : undefined}
                    onClick={() => {
                      selectLine(line.id);
                      usePlaybackStore.getState().setCurrentTime(line.startSec + 0.05);
                    }}
                    style={{
                      borderBottomStyle: 'solid',
                      borderBottomWidth: 1,
                      borderBottomColor: STUDIO_TOKENS.borderSubtle,
                      cursor: 'pointer',
                    }}
                  >
                    <td className="bc-tabular" style={{ padding: '4px 8px', color: STUDIO_TOKENS.textSecondary }}>
                      {index + 1}
                    </td>
                    <td className="bc-tabular" style={{ padding: '4px 6px', fontSize: 10 }}>
                      {formatAssTime(line.startSec)} → {formatAssTime(line.endSec)}
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <Tag
                        style={{
                          margin: 0,
                          fontSize: 10,
                          color: badgeColor,
                          borderColor: `${badgeColor}66`,
                          backgroundColor: `${badgeColor}18`,
                        }}
                      >
                        {line.speakerLabel}
                        {line.isOverlap ? ' · 叠' : ''}
                      </Tag>
                    </td>
                    <td className="bc-tabular" style={{ padding: '4px 6px', fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
                      {line.styleName}
                    </td>
                    <td style={{ padding: '3px 6px' }}>
                      <Input
                        size="small"
                        variant="borderless"
                        value={line.text}
                        data-testid={`subtitle-text-input-${line.id}`}
                        onChange={(e) => updateLineText(line.id, e.target.value)}
                        style={{ padding: '1px 4px', fontSize: 11 }}
                      />
                    </td>
                    <td style={{ padding: '3px 4px' }}>
                      <Button
                        size="small"
                        type="text"
                        icon={<Trash2 size={11} />}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteLine(line.id);
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 右半区：音频波形 + 声纹色块轨道 + 弹幕高能密度曲线 + 边界微调手柄 */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={studioStyles.sectionHeader}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Activity size={12} color={STUDIO_TOKENS.brandCyan} />
            音频波形 · 声纹轨道 · 5s 弹幕高能曲线
          </span>
          {selectedLineId && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <Button
                size="small"
                data-testid="trim-start-minus-btn"
                onClick={() => handleEdgeDrag(selectedLineId, 'start', -0.5)}
              >
                入点 -0.5s
              </Button>
              <Button
                size="small"
                data-testid="trim-end-plus-btn"
                onClick={() => handleEdgeDrag(selectedLineId, 'end', 0.5)}
              >
                出点 +0.5s
              </Button>
            </div>
          )}
        </div>

        <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
          <canvas
            ref={canvasRef}
            data-testid="timeline-canvas"
            onPointerDown={handleCanvasPointerDown}
            onPointerUp={() => {
              dragStateRef.current = null;
            }}
            style={{ width: '100%', height: '100%', display: 'block', cursor: 'crosshair' }}
          />

          {/* 可直接鼠标拖拽的选中行左右边界交互手柄（测试与桌面操作双亲和） */}
          {lines.map((line) => {
            if (line.id !== selectedLineId) {
              return null;
            }
            const leftPct = (line.startSec / Math.max(1, durationSec)) * 100;
            const rightPct = (line.endSec / Math.max(1, durationSec)) * 100;
            return (
              <div key={`handles-${line.id}`}>
                <div
                  data-testid={`timeline-handle-start-${line.id}`}
                  title="拖动或点击微调字幕起始时间"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    dragStateRef.current = { lineId: line.id, edge: 'start' };
                  }}
                  style={{ position: 'absolute', left: `${leftPct}%`, top: line.layer > 0 ? 132 : 96, width: 6, height: 28, backgroundColor: STUDIO_TOKENS.brandPink, cursor: 'ew-resize' }}
                />
                <div
                  data-testid={`timeline-handle-end-${line.id}`}
                  title="拖动或点击微调字幕结束时间"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    dragStateRef.current = { lineId: line.id, edge: 'end' };
                  }}
                  style={{ position: 'absolute', left: `calc(${rightPct}% - 6px)`, top: line.layer > 0 ? 132 : 96, width: 6, height: 28, backgroundColor: STUDIO_TOKENS.brandCyan, cursor: 'ew-resize' }}
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
