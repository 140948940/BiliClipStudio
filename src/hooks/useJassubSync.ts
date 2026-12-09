import { useEffect, useMemo, useRef } from 'react';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { serializeAss } from '../utils/assSerializer';

/** JASSUB 实例最小抽象接口（便于真实 WASM 实例与测试断言统一校验 `setTrack`）。 */
export interface JassubRendererAdapter {
  setTrack: (assText: string) => void;
  destroy?: () => void;
}

type JassubSyncListener = (assText: string) => void;
let externalSyncListener: JassubSyncListener | null = null;

/** 测试与诊断专用：监听每次即时同步至 JASSUB `setTrack` 的完整 ASS 文本。 */
export function setJassubSyncListener(listener: JassubSyncListener | null): void {
  externalSyncListener = listener;
}

/**
 * 将 `useSubtitleStore.document` 与 `<video>` + `JASSUB`（libass WASM）绑定：
 * 任意说话人样式、九宫格对齐、原始 ASS 标签或字幕文本修改后立即重新序列化 ASS 并调用 `setTrack(assText)`。
 */
export function useJassubSync(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  streamUrl?: string,
): {
  assText: string;
  syncCount: number;
} {
  const document = useSubtitleStore((s) => s.document);
  const systemFonts = useWorkspaceStore((s) => s.systemFonts);
  const rendererRef = useRef<JassubRendererAdapter | null>(null);
  const syncCountRef = useRef(0);

  const assText = useMemo(() => serializeAss(document, { withBom: true }), [document]);

  // 仅当挂载真实媒体流 URL 时初始化 JASSUB WASM Worker，避免离线预览空视频节点产生无效 Worker 请求
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !streamUrl || typeof Worker === 'undefined') {
      return;
    }

    let cancelled = false;
    const init = async (): Promise<void> => {
      try {
        const mod = await import('jassub');
        const JassubCtor = mod.default as unknown as new (opts: Record<string, unknown>) => JassubRendererAdapter;
        if (cancelled || !videoEl) {
          return;
        }
        const styleFontSet = new Set(
          document.styles.map((s) => s.fontName.trim().toLowerCase()),
        );
        const prioritizedFonts = [
          ...systemFonts.filter((f) => styleFontSet.has(f.familyName.trim().toLowerCase())),
          ...systemFonts.filter((f) => !styleFontSet.has(f.familyName.trim().toLowerCase())),
        ]
          .slice(0, 20)
          .map((f) => f.url);
        const instance = new JassubCtor({
          video: videoEl,
          subContent: assText,
          fonts: prioritizedFonts,
          fallbackFont: 'microsoft yahei',
        });
        rendererRef.current = instance;
      } catch {
        rendererRef.current = null;
      }
    };
    void init();

    return () => {
      cancelled = true;
      rendererRef.current?.destroy?.();
      rendererRef.current = null;
    };
    // 仅在视频流或字体清单变化时重建 Worker
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoRef, streamUrl, systemFonts]);

  // 任意样式/对齐/文本/原始标签变更：16ms 内即时调用 jassub.setTrack(assText)
  useEffect(() => {
    syncCountRef.current += 1;
    rendererRef.current?.setTrack(assText);
    externalSyncListener?.(assText);
  }, [assText]);

  return {
    assText,
    syncCount: syncCountRef.current,
  };
}
