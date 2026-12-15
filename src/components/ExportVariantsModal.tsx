import { useEffect, useState } from 'react';
import { App as AntdApp, Button, Checkbox, Input, InputNumber, Modal, Tag, Tooltip } from 'antd';
import { Copy, Download, FolderOpen, Layers, MessageSquare } from 'lucide-react';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import type { DanmakuXmlSummary, ExportVariantOutcome, ExportVariantSpec } from '../types/ipc';
import type { ClipAsset } from '../types/project';

const PRESET_VARIANTS: ExportVariantSpec[] = [
  { variantId: 'subtitles_only', label: '纯字幕版', includeSubtitles: true, includeDanmaku: false, includeSc: false },
  { variantId: 'danmaku_subtitles', label: '带弹幕+字幕版', includeSubtitles: true, includeDanmaku: true, includeSc: false },
  { variantId: 'sc_subtitles', label: '带SC+字幕版', includeSubtitles: true, includeDanmaku: false, includeSc: true },
  { variantId: 'full_all', label: '弹幕+SC+字幕全量版', includeSubtitles: true, includeDanmaku: true, includeSc: true },
  { variantId: 'danmaku_sc_only', label: '仅弹幕+SC版（无语音字幕）', includeSubtitles: false, includeDanmaku: true, includeSc: true },
  { variantId: 'pure_video', label: '纯视频无损版（-c copy）', includeSubtitles: false, includeDanmaku: false, includeSc: false },
];

/** 多方案批量压制导出弹窗 Props。 */
export interface ExportVariantsModalProps {
  open: boolean;
  clip: ClipAsset | undefined;
  assContent: string;
  danmakuSummary: DanmakuXmlSummary | null;
  onClose: () => void;
  onAttachDanmakuXml: (xmlPath: string) => void;
}

/** 支持一次勾选多种方案（纯视频 / 纯字幕 / 带弹幕 / 带 SC / 全量）同时批量导出成片的弹窗。 */
export function ExportVariantsModal({
  open,
  clip,
  assContent,
  danmakuSummary,
  onClose,
  onAttachDanmakuXml,
}: ExportVariantsModalProps): JSX.Element {
  const { message } = AntdApp.useApp();
  const hardwareEncoder = useWorkspaceStore((s) => s.hardwareEncoder);
  const setActiveTask = useWorkspaceStore((s) => s.setActiveTask);
  const defaultExportQuality = useSettingsStore((s) => s.defaultExportQuality);
  const outputDir = useSettingsStore((s) => s.customExportDir);
  const setOutputDir = useSettingsStore((s) => s.setCustomExportDir);

  const [selectedIds, setSelectedIds] = useState<string[]>(['subtitles_only']);
  const [quality, setQuality] = useState(defaultExportQuality);
  const [exporting, setExporting] = useState(false);
  const [outcomes, setOutcomes] = useState<ExportVariantOutcome[]>([]);

  const hasXml = Boolean(clip?.danmakuXmlPath);

  useEffect(() => {
    if (open) {
      setQuality(defaultExportQuality);
      setOutcomes([]);
      setSelectedIds(hasXml ? ['subtitles_only', 'full_all'] : ['subtitles_only']);
    }
  }, [open, hasXml, defaultExportQuality]);

  const handlePickOutputDir = async (): Promise<void> => {
    try {
      const picked = await getTauriApiClient().pickDirectory('选择成片导出目录');
      if (picked) {
        setOutputDir(picked);
        message.success(`导出位置已保存：${picked}`);
      }
    } catch (err) {
      message.error(`选择导出目录失败：${formatIpcError(err)}`);
    }
  };

  const handleRevealInExplorer = async (targetPath: string): Promise<void> => {
    try {
      await getTauriApiClient().revealInExplorer(targetPath);
    } catch (err) {
      message.error(`打开资源管理器失败：${formatIpcError(err)}`);
    }
  };

  const handlePickXml = async (): Promise<void> => {
    try {
      const picked = await getTauriApiClient().pickLocalFile('选择弹幕/SC XML 文件', ['xml']);
      if (picked) {
        onAttachDanmakuXml(picked);
        message.success(`已关联弹幕 XML：${picked}`);
      }
    } catch (err) {
      message.error(`选择 XML 文件失败：${formatIpcError(err)}`);
    }
  };

  const handleRunBatchExport = async (): Promise<void> => {
    if (!clip) {
      message.warning('请先选择要导出的视频素材');
      return;
    }
    const variants = PRESET_VARIANTS.filter((v) => selectedIds.includes(v.variantId));
    if (variants.length === 0) {
      message.warning('请至少勾选一种导出方案');
      return;
    }
    setExporting(true);
    setOutcomes([]);
    setActiveTask({
      taskId: 'multi-export-now',
      kind: 'burn-in',
      stage: `正在批量导出 ${variants.length} 种成片方案`,
      percent: 20,
      done: false,
      error: null,
    });
    try {
      const normalizedOutputDir = outputDir.trim().replace(/^["']|["']$/g, '').trim();
      const res = await getTauriApiClient().exportMultiVariantVideo({
        inputVideoPath: clip.videoPath,
        outputDir: normalizedOutputDir,
        baseName: clip.title || 'biliclip_export',
        assContent,
        danmakuXmlPath: clip.danmakuXmlPath ?? null,
        videoWidth: clip.width || 1920,
        videoHeight: clip.height || 1080,
        preferredEncoder: hardwareEncoder,
        quality,
        variants,
      });
      setOutcomes(res.outcomes);
      setActiveTask(null);
      message.success(`已同时完成 ${res.outcomes.length} 种方案导出（耗时 ${(res.totalElapsedMs / 1000).toFixed(1)}s）`);
    } catch (err) {
      setActiveTask(null);
      message.error(`批量导出失败：${formatIpcError(err)}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={600}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Layers size={16} color={STUDIO_TOKENS.brandPink} />
          多方案批量压制导出（支持同时导出纯视频 / 字幕 / 弹幕 / SC）
        </span>
      }
      footer={[
        <Button key="close" onClick={onClose} disabled={exporting} data-testid="close-export-variants-btn">
          关闭
        </Button>,
        <Button
          key="export"
          type="primary"
          icon={<Download size={13} />}
          loading={exporting}
          disabled={selectedIds.length === 0}
          onClick={() => void handleRunBatchExport()}
          data-testid="confirm-multi-export-btn"
        >
          一键批量导出 ({selectedIds.length} 种方案)
        </Button>,
      ]}
      data-testid="export-variants-modal"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 6 }}>
        {/* 弹幕 / SC 关联状态 */}
        <div style={{ padding: '8px 10px', borderRadius: 6, backgroundColor: STUDIO_TOKENS.bgStage, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1, fontSize: 12 }}>
            <MessageSquare size={14} color={hasXml ? STUDIO_TOKENS.brandCyan : STUDIO_TOKENS.textSecondary} />
            {hasXml ? (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                已关联弹幕 XML：
                <Tag color="cyan" style={{ marginLeft: 4 }}>弹幕 {danmakuSummary?.danmakuCount ?? 0}</Tag>
                <Tag color="magenta" style={{ margin: 0 }}>SC {danmakuSummary?.superChatCount ?? 0}</Tag>
              </span>
            ) : (
              <span style={{ color: STUDIO_TOKENS.textSecondary }}>
                未检测到伴随弹幕 XML（仅可导出纯视频 / 纯字幕，或手动指定 XML）
              </span>
            )}
          </div>
          <Button size="small" onClick={() => void handlePickXml()} data-testid="pick-export-xml-btn">
            {hasXml ? '更换 XML' : '选择 XML'}
          </Button>
        </div>

        {/* 多选导出方案 */}
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
            勾选要同时生成的成片方案（基于 DanmakuFactory 算法自动防重叠排布弹幕与 SC 卡片）：
          </div>
          <Checkbox.Group
            value={selectedIds}
            onChange={(vals) => setSelectedIds(vals.map(String))}
            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}
          >
            {PRESET_VARIANTS.map((v) => {
              const needsXml = (v.includeDanmaku || v.includeSc) && !hasXml;
              return (
                <Checkbox
                  key={v.variantId}
                  value={v.variantId}
                  disabled={needsXml}
                  data-testid={`export-variant-${v.variantId}`}
                >
                  <span style={{ fontSize: 12 }}>{v.label}</span>
                </Checkbox>
              );
            })}
          </Checkbox.Group>
        </div>

        {/* 输出目录与画质参数 */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Input
            size="small"
            allowClear
            placeholder="输出目录（留空则保存至默认 clips 目录）"
            value={outputDir}
            onChange={(e) => setOutputDir(e.target.value)}
            data-testid="export-output-dir-input"
          />
          <Button size="small" icon={<FolderOpen size={12} />} onClick={() => void handlePickOutputDir()}>
            选择目录
          </Button>
          <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, flexShrink: 0 }}>CQ/CRF</span>
          <InputNumber size="small" min={12} max={28} value={quality} onChange={(v) => setQuality(Number(v ?? 18))} style={{ width: 64 }} />
        </div>

        {/* 导出完成结果列表 */}
        {outcomes.length > 0 && (
          <div
            data-testid="export-outcomes-list"
            style={{ padding: 8, borderRadius: 6, backgroundColor: STUDIO_TOKENS.bgStage, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 160, overflowY: 'auto' }}
          >
            {outcomes.map((o) => (
              <div key={o.variantId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Tag color="green" style={{ marginRight: 6 }}>{o.label}</Tag>
                  <code style={{ color: STUDIO_TOKENS.brandCyan, wordBreak: 'break-all' }}>{o.outputVideoPath}</code>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  <Tooltip title="在资源管理器中打开">
                    <Button
                      size="small"
                      type="text"
                      icon={<FolderOpen size={11} />}
                      data-testid={`open-export-explorer-btn-${o.variantId}`}
                      onClick={() => void handleRevealInExplorer(o.outputVideoPath)}
                    />
                  </Tooltip>
                  <Tooltip title="复制路径">
                    <Button
                      size="small"
                      type="text"
                      icon={<Copy size={11} />}
                      onClick={() => {
                        void navigator.clipboard?.writeText(o.outputVideoPath);
                        message.success(`已复制路径：${o.outputVideoPath}`);
                      }}
                    />
                  </Tooltip>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
