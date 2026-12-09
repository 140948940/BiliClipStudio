import { useMemo, useState } from 'react';
import { App as AntdApp, Button, Collapse, Input, InputNumber, Select, Slider, Tag, Tooltip } from 'antd';
import { Code2, Mic, Plus, Redo2, RefreshCw, SlidersHorizontal, Trash2, Undo2 } from 'lucide-react';
import { getTauriApiClient } from '../services/tauriApi';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import { AddStyleInlineForm } from './AddStyleInlineForm';
import { AlignmentGrid } from './AlignmentGrid';
import { FastColorInput } from './FastColorInput';

/** 340px 右栏：声纹模型切换、说话人样式手风琴（自动持久化保存、支持新增/删除与实时同步）及原始 ASS 标签编辑器。 */
export function RightInspector(): JSX.Element {
  const { message } = AntdApp.useApp();
  const [rawOpen, setRawOpen] = useState(true);
  const [addStyleOpen, setAddStyleOpen] = useState(false);
  const [scanningFonts, setScanningFonts] = useState(false);

  const voiceprintModels = useWorkspaceStore((s) => s.voiceprintModels);
  const activeModelId = useWorkspaceStore((s) => s.activeModelId);
  const systemFonts = useWorkspaceStore((s) => s.systemFonts);
  const setSystemFonts = useWorkspaceStore((s) => s.setSystemFonts);
  const setActiveModelId = useWorkspaceStore((s) => s.setActiveModelId);
  const setMode = useWorkspaceStore((s) => s.setMode);

  const styles = useSubtitleStore((s) => s.document.styles);
  const lines = useSubtitleStore((s) => s.document.lines);
  const selectedLineId = useSubtitleStore((s) => s.selectedLineId);
  const pastLen = useSubtitleStore((s) => s.past.length);
  const futureLen = useSubtitleStore((s) => s.future.length);
  const updateStyle = useSubtitleStore((s) => s.updateStyle);
  const updateStylePreview = useSubtitleStore((s) => s.updateStylePreview);
  const commitPreviewEdit = useSubtitleStore((s) => s.commitPreviewEdit);
  const deleteStyle = useSubtitleStore((s) => s.deleteStyle);
  const updateLineRawTags = useSubtitleStore((s) => s.updateLineRawTags);
  const undo = useSubtitleStore((s) => s.undo);
  const redo = useSubtitleStore((s) => s.redo);

  const selectedLine = lines.find((l) => l.id === selectedLineId) ?? lines[0] ?? null;

  const fontOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const st of styles) {
      if (st.fontName && !map.has(st.fontName)) {
        map.set(st.fontName, st.fontName);
      }
    }
    for (const f of systemFonts) {
      if (f.familyName && !map.has(f.familyName)) {
        map.set(f.familyName, f.familyName);
      }
    }
    return Array.from(map.keys()).map((name) => ({ label: name, value: name }));
  }, [styles, systemFonts]);

  const handleRefreshFonts = async (): Promise<void> => {
    setScanningFonts(true);
    try {
      const fonts = await getTauriApiClient().listSystemFonts();
      setSystemFonts(fonts);
    } finally {
      setScanningFonts(false);
    }
  };

  const accordionItems = styles.map((style) => ({
    key: style.name,
    label: (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 6 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: style.primaryColorHex, display: 'inline-block', flexShrink: 0 }} />
          <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{style.speakerLabel}</span>
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <span className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
            {style.name} · \an{style.alignment}
          </span>
          {style.name !== 'Default' && (
            <Tooltip title={`删除样式「${style.name}」`}>
              <Button
                size="small"
                type="text"
                danger
                icon={<Trash2 size={11} />}
                data-testid={`delete-style-btn-${style.name}`}
                style={{ width: 20, height: 20, padding: 0 }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (deleteStyle(style.name)) {
                    message.info(`已删除样式「${style.name}」（支持 Ctrl+Z 撤销）`);
                  }
                }}
              />
            </Tooltip>
          )}
        </span>
      </div>
    ),
    children: (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '2px 0' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 78px', gap: 8 }}>
          <div>
            <div style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary, marginBottom: 3 }}>
              系统字体（本机 {systemFonts.length} 款）
            </div>
            <Select
              size="small"
              showSearch
              optionFilterProp="label"
              listHeight={260}
              style={{ width: '100%' }}
              value={style.fontName}
              options={fontOptions}
              data-testid={`style-font-${style.speakerId}`}
              onChange={(fontName) => updateStyle(style.name, { fontName })}
            />
          </div>
          <div>
            <div style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary, marginBottom: 3 }}>字号</div>
            <InputNumber
              size="small"
              min={18}
              max={120}
              style={{ width: '100%' }}
              value={style.fontSize}
              data-testid={`style-fontsize-${style.speakerId}`}
              onChange={(v) => {
                if (typeof v === 'number') {
                  updateStyle(style.name, { fontSize: v });
                }
              }}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
            <span style={{ color: STUDIO_TOKENS.textSecondary }}>主色</span>
            <FastColorInput
              value={style.primaryColorHex}
              testId={`style-primary-${style.speakerId}`}
              onPreviewChange={(hex) => updateStylePreview(style.name, { primaryColorHex: hex })}
              onCommit={commitPreviewEdit}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
            <span style={{ color: STUDIO_TOKENS.textSecondary }}>描边色</span>
            <FastColorInput
              value={style.outlineColorHex}
              onPreviewChange={(hex) => updateStylePreview(style.name, { outlineColorHex: hex })}
              onCommit={commitPreviewEdit}
            />
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <div style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
              描边宽度 <span className="bc-tabular">{style.outlineWidth.toFixed(1)}</span>
            </div>
            <Slider
              min={0}
              max={12}
              step={0.5}
              value={style.outlineWidth}
              onChange={(outlineWidth) => updateStylePreview(style.name, { outlineWidth })}
              onChangeComplete={commitPreviewEdit}
            />
          </div>
          <div>
            <div style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
              阴影深度 <span className="bc-tabular">{style.shadowDepth.toFixed(1)}</span>
            </div>
            <Slider
              min={0}
              max={5}
              step={0.2}
              value={style.shadowDepth}
              onChange={(shadowDepth) => updateStylePreview(style.name, { shadowDepth })}
              onChangeComplete={commitPreviewEdit}
            />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>屏幕九宫格对齐</span>
          <AlignmentGrid
            value={style.alignment}
            testIdPrefix={`align-${style.speakerId}`}
            onChange={(alignment) => updateStyle(style.name, { alignment })}
          />
        </div>
      </div>
    ),
  }));

  return (
    <aside style={studioStyles.rightInspector} data-testid="right-inspector">
      <div style={studioStyles.sectionHeader}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Mic size={12} color={STUDIO_TOKENS.brandPink} />
          声纹模型路由
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          <Button size="small" type="text" icon={<Undo2 size={12} />} disabled={pastLen === 0} onClick={undo} data-testid="undo-btn" aria-label="撤销" />
          <Button size="small" type="text" icon={<Redo2 size={12} />} disabled={futureLen === 0} onClick={redo} data-testid="redo-btn" aria-label="重做" />
        </div>
      </div>

      <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6, borderBottomStyle: 'solid', borderBottomWidth: 1, borderBottomColor: STUDIO_TOKENS.borderSubtle }}>
        <Select
          size="small"
          style={{ width: '100%' }}
          value={activeModelId}
          data-testid="voiceprint-model-select"
          options={voiceprintModels.map((m) => ({ label: m.displayName, value: m.modelId }))}
          onChange={setActiveModelId}
        />
        <Button size="small" block icon={<Plus size={12} />} onClick={() => setMode('voiceprint-library')} data-testid="open-voiceprint-library-btn">
          导入模型包 / 录入新声纹
        </Button>
      </div>

      <div style={studioStyles.sectionHeader}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <SlidersHorizontal size={12} color={STUDIO_TOKENS.brandCyan} />
          说话人样式（自动保存）
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          <Button size="small" type="text" icon={<Plus size={11} />} onClick={() => setAddStyleOpen((v) => !v)} data-testid="open-add-style-btn">
            新增
          </Button>
          <Button size="small" type="text" loading={scanningFonts} icon={<RefreshCw size={11} />} onClick={() => void handleRefreshFonts()} data-testid="refresh-system-fonts-btn" title="重新扫描本机全部已安装字体">
            {systemFonts.length}字体
          </Button>
        </div>
      </div>

      {addStyleOpen && <AddStyleInlineForm onClose={() => setAddStyleOpen(false)} />}

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8 }}>
        <Collapse
          size="small"
          accordion
          defaultActiveKey={[styles.find((s) => s.speakerId === 'ava')?.name ?? styles[0]?.name ?? '向晚']}
          items={accordionItems}
        />
      </div>

      {/* 底部折叠面板：直接编辑当前选中行的 ASS 原始标签 */}
      <div style={{ borderTopStyle: 'solid', borderTopWidth: 1, borderTopColor: STUDIO_TOKENS.borderSubtle, backgroundColor: STUDIO_TOKENS.bgContainer }}>
        <button
          type="button"
          onClick={() => setRawOpen((v) => !v)}
          style={{ width: '100%', padding: '7px 12px', background: 'transparent', border: 'none', color: STUDIO_TOKENS.textSecondary, display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Code2 size={12} color={STUDIO_TOKENS.brandPink} />
            原始 ASS 标签（当前选中行）
          </span>
          <Tag style={{ margin: 0, fontSize: 10 }}>{selectedLine ? selectedLine.speakerLabel : '无'}</Tag>
        </button>

        {rawOpen && selectedLine && (
          <div style={{ padding: '0 10px 10px' }}>
            <Input
              size="small"
              className="bc-tabular"
              value={selectedLine.rawAssTags}
              placeholder="例如 {\an8\fad(120,120)\pos(960,120)}"
              data-testid="raw-ass-tags-input"
              onChange={(e) => updateLineRawTags(selectedLine.id, e.target.value)}
            />
          </div>
        )}
      </div>
    </aside>
  );
}
