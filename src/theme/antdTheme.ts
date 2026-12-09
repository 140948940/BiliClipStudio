import { theme } from 'antd';
import type { ThemeConfig } from 'antd';

/** BiliClip Studio 语义色盘与表面层级 Token，与 DESIGN.md 及 Stitch 设计系统 1:1 对齐。 */
export const STUDIO_TOKENS = {
  bgStage: '#0C0D10',
  bgBase: '#121316',
  bgPanel: '#17191E',
  bgContainer: '#1D2026',
  bgElevated: '#242830',
  borderSubtle: '#2A2F3A',
  brandPink: '#FB7299',
  brandPinkSoft: 'rgba(251, 114, 153, 0.16)',
  brandCyan: '#00AEEC',
  brandCyanSoft: 'rgba(0, 174, 236, 0.16)',
  statusSuccess: '#34D399',
  statusWarning: '#F59E0B',
  statusDanger: '#F43F5E',
  textPrimary: '#E6E8EE',
  textSecondary: '#8E95A5',
  fontUi: "'Inter', 'PingFang SC', 'Microsoft YaHei', -apple-system, BlinkMacSystemFont, sans-serif",
  fontMono: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
} as const;

/** 枝江 6 人预置成员默认应援色（继承 RicojrH/zhijiang-database，不含珈乐）。 */
export const ASOUL_SPEAKER_COLORS: Record<string, string> = {
  diana: '#E799B0',
  bella: '#DB7D74',
  eileen: '#576690',
  ava: '#9AC8E2',
  xinyi: '#C93773',
  sinuo: '#7252C0',
  unknown: '#E5E7EB',
};

/** Ant Design v5 Material 3 Dark × Compact 主题配置。 */
export const biliclipAntdTheme: ThemeConfig = {
  algorithm: [theme.darkAlgorithm, theme.compactAlgorithm],
  token: {
    colorPrimary: STUDIO_TOKENS.brandPink,
    colorInfo: STUDIO_TOKENS.brandCyan,
    colorSuccess: STUDIO_TOKENS.statusSuccess,
    colorWarning: STUDIO_TOKENS.statusWarning,
    colorError: STUDIO_TOKENS.statusDanger,
    colorBgBase: STUDIO_TOKENS.bgBase,
    colorBgLayout: STUDIO_TOKENS.bgBase,
    colorBgContainer: STUDIO_TOKENS.bgContainer,
    colorBgElevated: STUDIO_TOKENS.bgElevated,
    colorBorder: STUDIO_TOKENS.borderSubtle,
    colorBorderSecondary: STUDIO_TOKENS.borderSubtle,
    colorText: STUDIO_TOKENS.textPrimary,
    colorTextSecondary: STUDIO_TOKENS.textSecondary,
    borderRadius: 6,
    borderRadiusLG: 8,
    fontFamily: STUDIO_TOKENS.fontUi,
    fontSize: 12,
  },
  components: {
    Button: {
      controlHeight: 28,
      fontWeight: 500,
    },
    Input: {
      colorBgContainer: STUDIO_TOKENS.bgStage,
    },
    Select: {
      colorBgContainer: STUDIO_TOKENS.bgStage,
    },
    Table: {
      headerBg: STUDIO_TOKENS.bgPanel,
      rowHoverBg: 'rgba(0, 174, 236, 0.08)',
      borderColor: STUDIO_TOKENS.borderSubtle,
    },
    Segmented: {
      trackBg: STUDIO_TOKENS.bgStage,
      itemSelectedBg: STUDIO_TOKENS.bgElevated,
      itemSelectedColor: STUDIO_TOKENS.brandPink,
    },
  },
};
