import { STUDIO_TOKENS } from '../theme/antdTheme';
import type { AssAlignment } from '../types/project';

interface AlignmentGridProps {
  /** 当前 ASS 九宫格对齐编号（小键盘 1-9）。 */
  value: AssAlignment;
  /** 点击九宫格触发回调。 */
  onChange: (alignment: AssAlignment) => void;
  /** 可选测试前缀。 */
  testIdPrefix?: string;
}

const NUMPAD_LAYOUT: AssAlignment[] = [7, 8, 9, 4, 5, 6, 1, 2, 3];

/** ASS v4+ 小键盘九宫格屏幕对齐选择器（7-8-9 顶部，4-5-6 中部，1-2-3 底部）。 */
export function AlignmentGrid({
  value,
  onChange,
  testIdPrefix = 'align-cell',
}: AlignmentGridProps): JSX.Element {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 28px)',
        gap: 4,
        padding: 4,
        borderRadius: 6,
        backgroundColor: STUDIO_TOKENS.bgStage,
        borderStyle: 'solid',
        borderWidth: 1,
        borderColor: STUDIO_TOKENS.borderSubtle,
        width: 'fit-content',
      }}
    >
      {NUMPAD_LAYOUT.map((cell) => {
        const active = value === cell;
        return (
          <button
            key={cell}
            type="button"
            data-testid={`${testIdPrefix}-${cell}`}
            aria-label={`屏幕对齐 ${cell}`}
            aria-pressed={active}
            onClick={() => onChange(cell)}
            style={{
              width: 28,
              height: 22,
              borderRadius: 4,
              borderStyle: 'solid',
              borderWidth: 1,
              borderColor: active ? STUDIO_TOKENS.brandPink : STUDIO_TOKENS.borderSubtle,
              backgroundColor: active ? STUDIO_TOKENS.brandPinkSoft : STUDIO_TOKENS.bgContainer,
              color: active ? STUDIO_TOKENS.brandPink : STUDIO_TOKENS.textSecondary,
              fontSize: 10,
              fontWeight: active ? 700 : 500,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            {cell}
          </button>
        );
      })}
    </div>
  );
}
