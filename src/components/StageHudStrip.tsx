import type { ReactNode } from 'react';
import { Button, Tooltip } from 'antd';
import { Info, X } from 'lucide-react';
import { STUDIO_TOKENS } from '../theme/antdTheme';

/** 可一键关闭/恢复的画面左上角悬浮状态角标栏 Props（直播台与字幕工作台统一复用）。 */
export interface StageHudStripProps {
  /** 是否显示状态角标栏。 */
  visible: boolean;
  /** 关闭/恢复回调。 */
  onChangeVisible: (visible: boolean) => void;
  /** 角标容器测试 ID。 */
  overlayTestId: string;
  /** 关闭按钮测试 ID。 */
  hideBtnTestId: string;
  /** 恢复按钮测试 ID。 */
  showBtnTestId: string;
  /** 角标标签内容。 */
  children: ReactNode;
}

/** 画面左上角状态角标悬浮条：提供一键关闭与无遮挡恢复图标。 */
export function StageHudStrip({
  visible,
  onChangeVisible,
  overlayTestId,
  hideBtnTestId,
  showBtnTestId,
  children,
}: StageHudStripProps): JSX.Element {
  if (!visible) {
    return (
      <Tooltip title="显示左上角状态信息栏">
        <Button
          size="small"
          type="text"
          icon={<Info size={12} />}
          data-testid={showBtnTestId}
          onClick={(e) => {
            e.stopPropagation();
            onChangeVisible(true);
          }}
          style={{ position: 'absolute', top: 10, left: 12, zIndex: 2, width: 24, height: 24, padding: 0, backgroundColor: 'rgba(18, 19, 22, 0.55)', color: STUDIO_TOKENS.textSecondary }}
        />
      </Tooltip>
    );
  }

  return (
    <div
      data-testid={overlayTestId}
      onClick={(e) => e.stopPropagation()}
      style={{ position: 'absolute', top: 10, left: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', zIndex: 2 }}
    >
      {children}
      <Tooltip title="关闭左上角状态信息栏">
        <Button
          size="small"
          type="text"
          icon={<X size={11} />}
          data-testid={hideBtnTestId}
          onClick={() => onChangeVisible(false)}
          style={{ width: 22, height: 22, padding: 0, backgroundColor: 'rgba(18, 19, 22, 0.72)', color: STUDIO_TOKENS.textSecondary }}
        />
      </Tooltip>
    </div>
  );
}
