import { useEffect } from 'react';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';

const STYLE_TAG_ID = 'biliclip-dynamic-ass-fonts';

function escapeCssString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function normalizeFontKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * 为当前 ASS 样式中引用的本机字体动态注入 `@font-face`（指向本地 Rust axum `/fonts/<file>`），
 * 使 WebView2 直接加载真实 `.otf` / `.ttf` / `.ttc` 二进制字体文件，保证预览字形与 Aegisub / FFmpeg libass 100% 一致。
 */
export function useDynamicFontFaces(): void {
  const styles = useSubtitleStore((s) => s.document.styles);
  const systemFonts = useWorkspaceStore((s) => s.systemFonts);

  useEffect(() => {
    if (typeof document === 'undefined' || systemFonts.length === 0) {
      return;
    }

    const exactMap = new Map<string, string>();
    const normMap = new Map<string, string>();
    for (const f of systemFonts) {
      if (!f.familyName || !f.url) {
        continue;
      }
      const lower = f.familyName.trim().toLowerCase();
      if (!exactMap.has(lower)) {
        exactMap.set(lower, f.url);
      }
      const norm = normalizeFontKey(f.familyName);
      if (!normMap.has(norm)) {
        normMap.set(norm, f.url);
      }
    }

    const rules: string[] = [];
    const emitted = new Set<string>();

    for (const st of styles) {
      const name = st.fontName.trim();
      if (!name || emitted.has(name.toLowerCase())) {
        continue;
      }
      emitted.add(name.toLowerCase());

      const matchedUrl =
        exactMap.get(name.toLowerCase()) ?? normMap.get(normalizeFontKey(name));
      if (!matchedUrl) {
        continue;
      }
      const safeUrl = matchedUrl.startsWith('http') ? matchedUrl : encodeURI(matchedUrl);
      const escapedFamily = escapeCssString(name);
      rules.push(
        `@font-face { font-family: "${escapedFamily}"; src: url("${escapeCssString(safeUrl)}"); font-display: swap; }`,
      );
    }

    let styleEl = document.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_TAG_ID;
      document.head.appendChild(styleEl);
    }
    const nextCss = rules.join('\n');
    if (styleEl.textContent !== nextCss) {
      styleEl.textContent = nextCss;
    }
  }, [styles, systemFonts]);
}
