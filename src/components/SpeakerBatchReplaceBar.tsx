import { useEffect, useMemo, useState } from 'react';
import { App as AntdApp, Button, Checkbox, Input, Select } from 'antd';
import { ArrowRightLeft, Regex, Search } from 'lucide-react';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';

/**
 * 字幕表顶部批量操作工具条：
 * 1) 说话人批量改角色：支持多选或一键全选所有说话人，统一改写为指定角色样式；
 * 2) 字幕正文批量替换：支持普通文本替换与正则表达式替换（支持 `$1` 捕获组与 Ctrl+Z 单步撤销）。
 */
export function SpeakerBatchReplaceBar(): JSX.Element {
  const { message } = AntdApp.useApp();
  const lines = useSubtitleStore((s) => s.document.lines);
  const styles = useSubtitleStore((s) => s.document.styles);
  const batchReassignSpeakers = useSubtitleStore((s) => s.batchReassignSpeakers);
  const batchReplaceSubtitleText = useSubtitleStore((s) => s.batchReplaceSubtitleText);

  const detectedSpeakers = useMemo(() => {
    const counts = new Map<string, { key: string; label: string; count: number }>();
    for (const line of lines) {
      const key = line.speakerId || line.speakerLabel;
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { key, label: line.speakerLabel, count: 1 });
      }
    }
    return Array.from(counts.values());
  }, [lines]);

  const [fromKeys, setFromKeys] = useState<string[]>([]);
  const [targetStyleName, setTargetStyleName] = useState<string>('乃琳');
  const [findPattern, setFindPattern] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [useRegex, setUseRegex] = useState(false);

  useEffect(() => {
    if (detectedSpeakers.length === 0) {
      setFromKeys([]);
      return;
    }
    const validSet = new Set(detectedSpeakers.map((sp) => sp.key));
    setFromKeys((prev) => {
      const kept = prev.filter((k) => validSet.has(k));
      if (kept.length > 0) {
        return kept;
      }
      const clusterFirst = detectedSpeakers.find(
        (sp) => sp.key.startsWith('cluster_') || sp.label.startsWith('说话人'),
      );
      const fallbackKey = clusterFirst?.key ?? detectedSpeakers[0]?.key;
      return fallbackKey ? [fallbackKey] : [];
    });
  }, [detectedSpeakers]);

  useEffect(() => {
    if (styles.length > 0 && !styles.some((s) => s.name === targetStyleName)) {
      setTargetStyleName(styles.find((s) => s.name === '乃琳')?.name ?? styles[0]?.name ?? 'Default');
    }
  }, [styles, targetStyleName]);

  const handleSelectAllSpeakers = (): void => {
    setFromKeys(detectedSpeakers.map((sp) => sp.key));
  };

  const handleBatchRoleReplace = (): void => {
    if (fromKeys.length === 0 || !targetStyleName) {
      return;
    }
    const count = batchReassignSpeakers(fromKeys, targetStyleName);
    if (count > 0) {
      message.success(`已将 ${count} 条字幕批量修改为角色「${targetStyleName}」（支持 Ctrl+Z 撤销）`);
    } else {
      message.info('当前没有匹配的字幕行需要替换');
    }
  };

  const handleBatchTextReplace = (): void => {
    if (!findPattern) {
      message.warning('请输入要查找的字幕文本或正则表达式');
      return;
    }
    try {
      const { matchedLines, totalReplacements } = batchReplaceSubtitleText(
        findPattern,
        replaceText,
        useRegex,
      );
      if (matchedLines > 0) {
        message.success(
          `已替换 ${totalReplacements} 处（共 ${matchedLines} 条字幕，支持 Ctrl+Z 撤销）`,
        );
      } else {
        message.info('未找到匹配的字幕文本');
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      message.error(`正则表达式语法无效：${errMsg}`);
    }
  };

  return (
    <div
      data-testid="speaker-batch-replace-bar"
      style={{
        padding: '5px 8px',
        backgroundColor: STUDIO_TOKENS.bgContainer,
        borderBottomStyle: 'solid',
        borderBottomWidth: 1,
        borderBottomColor: STUDIO_TOKENS.borderSubtle,
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        fontSize: 11,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ color: STUDIO_TOKENS.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <ArrowRightLeft size={11} color={STUDIO_TOKENS.brandCyan} />
          批量改角色：
        </span>
        <Select
          size="small"
          mode="multiple"
          maxTagCount="responsive"
          allowClear
          style={{ minWidth: 165, maxWidth: 240, flex: 1 }}
          value={fromKeys}
          placeholder="多选原说话人"
          data-testid="batch-from-speaker-select"
          options={detectedSpeakers.map((sp) => ({
            label: `${sp.label} (${sp.count}条)`,
            value: sp.key,
          }))}
          onChange={setFromKeys}
        />
        <Button
          size="small"
          disabled={detectedSpeakers.length === 0}
          data-testid="batch-select-all-speakers-btn"
          onClick={handleSelectAllSpeakers}
        >
          全选
        </Button>
        <span style={{ color: STUDIO_TOKENS.textSecondary }}>→</span>
        <Select
          size="small"
          showSearch
          optionFilterProp="label"
          style={{ width: 118 }}
          value={targetStyleName}
          placeholder="目标角色"
          data-testid="batch-target-role-select"
          options={styles.map((st) => ({
            label: st.name,
            value: st.name,
          }))}
          onChange={setTargetStyleName}
        />
        <Button
          size="small"
          type="primary"
          disabled={fromKeys.length === 0 || !targetStyleName}
          data-testid="batch-reassign-btn"
          onClick={handleBatchRoleReplace}
        >
          批量改角色
        </Button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ color: STUDIO_TOKENS.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Search size={11} color={STUDIO_TOKENS.brandPink} />
          文本替换：
        </span>
        <Input
          size="small"
          style={{ width: 140 }}
          placeholder={useRegex ? '正则表达式（如 啊+）' : '查找文本'}
          value={findPattern}
          onChange={(e) => setFindPattern(e.target.value)}
          onPressEnter={handleBatchTextReplace}
          data-testid="batch-text-find-input"
        />
        <span style={{ color: STUDIO_TOKENS.textSecondary }}>→</span>
        <Input
          size="small"
          style={{ width: 120 }}
          placeholder="替换为（可留空）"
          value={replaceText}
          onChange={(e) => setReplaceText(e.target.value)}
          onPressEnter={handleBatchTextReplace}
          data-testid="batch-text-replace-input"
        />
        <Checkbox
          checked={useRegex}
          onChange={(e) => setUseRegex(e.target.checked)}
          data-testid="batch-text-regex-toggle"
          style={{ fontSize: 11 }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
            <Regex size={11} />
            正则
          </span>
        </Checkbox>
        <Button
          size="small"
          disabled={!findPattern}
          data-testid="batch-text-replace-btn"
          onClick={handleBatchTextReplace}
        >
          替换全部
        </Button>
      </div>
    </div>
  );
}
