import { useEffect, useMemo, useRef } from 'react';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { buildDeterministicWaveform } from '../utils/timecode';

/**
 * 60fps 非响应式时间轴 Canvas 绘制 Hook：
 * 通过 `store.subscribe` + `dirtyRef` + `requestAnimationFrame` 直接重绘音频波形、声纹色块轨道、
 * 每 5 秒弹幕高能密度曲线与垂直播放头指针，确保播放期间 0 React 重渲染。
 */
export function useTimelineCanvas(canvasRef: React.RefObject<HTMLCanvasElement | null>): void {
  const durationSec = usePlaybackStore((s) => s.durationSec);
  const waveform = useMemo(() => buildDeterministicWaveform(durationSec, 180), [durationSec]);
  const dirtyRef = useRef(true);

  useEffect(() => {
    dirtyRef.current = true;

    const draw = (): void => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return;
      }

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width));
      const height = Math.max(120, Math.floor(rect.height));

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const playback = usePlaybackStore.getState();
      const subState = useSubtitleStore.getState();
      const wsState = useWorkspaceStore.getState();
      const totalDur = Math.max(1, playback.durationSec);

      // 背景底槽
      ctx.fillStyle = STUDIO_TOKENS.bgStage;
      ctx.fillRect(0, 0, width, height);

      // 1. 顶部时间标尺 (0..22px)
      ctx.fillStyle = STUDIO_TOKENS.bgPanel;
      ctx.fillRect(0, 0, width, 22);
      ctx.strokeStyle = STUDIO_TOKENS.borderSubtle;
      ctx.beginPath();
      ctx.moveTo(0, 22);
      ctx.lineTo(width, 22);
      ctx.stroke();

      ctx.fillStyle = STUDIO_TOKENS.textSecondary;
      ctx.font = '10px "JetBrains Mono", monospace';
      const stepSec = totalDur <= 30 ? 5 : 10;
      for (let t = 0; t <= totalDur; t += stepSec) {
        const x = (t / totalDur) * width;
        ctx.fillRect(x, 16, 1, 6);
        ctx.fillText(`${t}s`, x + 3, 13);
      }

      // 2. 标记入点(I) / 出点(O)高亮区间
      if (playback.markInSec !== null && playback.markOutSec !== null && playback.markOutSec > playback.markInSec) {
        const x1 = (playback.markInSec / totalDur) * width;
        const x2 = (playback.markOutSec / totalDur) * width;
        ctx.fillStyle = 'rgba(0, 174, 236, 0.12)';
        ctx.fillRect(x1, 22, x2 - x1, height - 22);
        ctx.fillStyle = STUDIO_TOKENS.brandCyan;
        ctx.fillRect(x1, 22, 2, height - 22);
        ctx.fillRect(x2 - 2, 22, 2, height - 22);
      }

      // 3. 音频波形轨道 (height 26..88，无视频加载时保持空白不渲染伪波形)
      if (playback.durationSec > 0) {
        const waveMidY = 58;
        const waveAmp = 24;
        const barW = width / waveform.length;
        ctx.fillStyle = 'rgba(0, 174, 236, 0.45)';
        for (let i = 0; i < waveform.length; i += 1) {
          const v = waveform[i] ?? 0.2;
          const h = v * waveAmp * 2;
          ctx.fillRect(i * barW, waveMidY - h / 2, Math.max(1.5, barW - 1), h);
        }
      }

      // 4. 弹幕高能密度曲线叠加层（科技青折线 + 渐变面积）
      const activeRoom =
        wsState.liveRooms.find((r) => r.roomId === wsState.activeRoomId) ?? wsState.liveRooms[0];
      const curve = activeRoom?.danmakuDensity ?? [];
      if (curve.length >= 2) {
        ctx.beginPath();
        curve.forEach((pt, idx) => {
          const x = Math.min(width, (pt.offsetSec / totalDur) * width);
          const y = 84 - pt.intensity * 54;
          if (idx === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
        });
        ctx.strokeStyle = STUDIO_TOKENS.brandCyan;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // 5. 声纹说话人色块轨道（单人轨 + 叠麦轨）
      const styleColorMap = new Map(
        subState.document.styles.map((s) => [s.name, s.primaryColorHex]),
      );
      for (const line of subState.document.lines) {
        const x = (line.startSec / totalDur) * width;
        const w = Math.max(6, ((line.endSec - line.startSec) / totalDur) * width);
        const y = line.layer > 0 ? 132 : 96;
        const h = 28;
        const color = styleColorMap.get(line.styleName) ?? '#E5E7EB';
        const isSelected = line.id === subState.selectedLineId;

        ctx.fillStyle = isSelected ? `${color}55` : `${color}30`;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = isSelected ? STUDIO_TOKENS.brandPink : color;
        ctx.lineWidth = isSelected ? 2 : 1;
        ctx.strokeRect(x, y, w, h);

        ctx.fillStyle = STUDIO_TOKENS.textPrimary;
        ctx.font = '11px Inter, sans-serif';
        ctx.fillText(`${line.speakerLabel}`, x + 5, y + 17, Math.max(20, w - 10));
      }

      // 6. 全局红色播放头指针
      const headX = (playback.currentTimeSec / totalDur) * width;
      ctx.fillStyle = STUDIO_TOKENS.statusDanger;
      ctx.fillRect(headX - 1, 0, 2, height);
      ctx.beginPath();
      ctx.moveTo(headX - 5, 0);
      ctx.lineTo(headX + 5, 0);
      ctx.lineTo(headX, 8);
      ctx.closePath();
      ctx.fill();

      ctx.restore();
    };

    const unsubPlayback = usePlaybackStore.subscribe(() => {
      dirtyRef.current = true;
    });
    const unsubSub = useSubtitleStore.subscribe(() => {
      dirtyRef.current = true;
    });
    const unsubWs = useWorkspaceStore.subscribe(() => {
      dirtyRef.current = true;
    });

    let rafId = 0;
    const loop = (): void => {
      if (dirtyRef.current) {
        dirtyRef.current = false;
        draw();
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(rafId);
      unsubPlayback();
      unsubSub();
      unsubWs();
    };
  }, [canvasRef, waveform]);
}
