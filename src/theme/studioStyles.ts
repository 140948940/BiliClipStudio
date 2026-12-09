import type { CSSProperties } from 'react';
import { STUDIO_TOKENS } from './antdTheme';

/**
 * 复用型桌面工作台样式预设，将固定布局与胶囊样式集中管理以保证每个组件 <= 300 行。
 */
export const studioStyles = {
  appShell: {
    width: '100vw',
    height: '100vh',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: STUDIO_TOKENS.bgBase,
    color: STUDIO_TOKENS.textPrimary,
  } satisfies CSSProperties,

  topBar: {
    height: 48,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '0 14px',
    backgroundColor: STUDIO_TOKENS.bgPanel,
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_TOKENS.borderSubtle,
  } satisfies CSSProperties,

  mainSplit: {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    overflow: 'hidden',
  } satisfies CSSProperties,

  leftSidebar: {
    width: 260,
    flexShrink: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: STUDIO_TOKENS.bgPanel,
    borderRightStyle: 'solid',
    borderRightWidth: 1,
    borderRightColor: STUDIO_TOKENS.borderSubtle,
  } satisfies CSSProperties,

  centerStage: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: STUDIO_TOKENS.bgStage,
  } satisfies CSSProperties,

  rightInspector: {
    width: 340,
    flexShrink: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: STUDIO_TOKENS.bgPanel,
    borderLeftStyle: 'solid',
    borderLeftWidth: 1,
    borderLeftColor: STUDIO_TOKENS.borderSubtle,
  } satisfies CSSProperties,

  bottomDock: {
    height: 280,
    flexShrink: 0,
    display: 'flex',
    overflow: 'hidden',
    backgroundColor: STUDIO_TOKENS.bgPanel,
    borderTopStyle: 'solid',
    borderTopWidth: 1,
    borderTopColor: STUDIO_TOKENS.borderSubtle,
  } satisfies CSSProperties,

  sectionHeader: {
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color: STUDIO_TOKENS.textSecondary,
    padding: '8px 12px',
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_TOKENS.borderSubtle,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  } satisfies CSSProperties,

  telemetryPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 26,
    padding: '0 10px',
    borderRadius: 999,
    backgroundColor: STUDIO_TOKENS.bgContainer,
    borderStyle: 'solid',
    borderWidth: 1,
    borderColor: STUDIO_TOKENS.borderSubtle,
    fontSize: 11,
    fontFamily: STUDIO_TOKENS.fontMono,
    fontVariantNumeric: 'tabular-nums',
  } satisfies CSSProperties,

  tabularText: {
    fontFamily: STUDIO_TOKENS.fontMono,
    fontVariantNumeric: 'tabular-nums',
  } satisfies CSSProperties,
} as const;
