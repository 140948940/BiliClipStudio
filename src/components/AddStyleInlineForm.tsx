import { useState } from 'react';
import { App as AntdApp, Button, Input } from 'antd';
import { Plus, X } from 'lucide-react';
import { useSubtitleStore } from '../stores/useSubtitleStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';

/** 右栏新增说话人样式折叠表单 Props。 */
export interface AddStyleInlineFormProps {
  onClose: () => void;
}

/** 说话人样式新增表单：支持自定义角色/样式名与主色，新增后立即自动持久化保存。 */
export function AddStyleInlineForm({ onClose }: AddStyleInlineFormProps): JSX.Element {
  const { message } = AntdApp.useApp();
  const addStyle = useSubtitleStore((s) => s.addStyle);
  const [name, setName] = useState('');
  const [color, setColor] = useState('#FB7299');

  const handleSubmit = (): void => {
    const trimmed = name.trim();
    if (!trimmed) {
      message.warning('请输入新的说话人/样式名称');
      return;
    }
    const ok = addStyle({ name: trimmed, primaryColorHex: color });
    if (!ok) {
      message.warning(`样式「${trimmed}」已存在，请换一个名称`);
      return;
    }
    message.success(`已新增并自动保存样式「${trimmed}」`);
    setName('');
    onClose();
  };

  return (
    <div
      data-testid="add-style-inline-form"
      style={{
        margin: '8px 8px 0',
        padding: 8,
        borderRadius: 6,
        backgroundColor: STUDIO_TOKENS.bgContainer,
        borderStyle: 'solid',
        borderWidth: 1,
        borderColor: STUDIO_TOKENS.brandCyan,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <Input
        size="small"
        placeholder="新角色/样式名（如 嘉宾A）"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onPressEnter={handleSubmit}
        data-testid="new-style-name-input"
      />
      <input
        type="color"
        value={color}
        onChange={(e) => setColor(e.target.value.toUpperCase())}
        title="选择主色"
        style={{ width: 32, height: 22, border: 'none', background: 'transparent', cursor: 'pointer', flexShrink: 0 }}
      />
      <Button size="small" type="primary" icon={<Plus size={11} />} onClick={handleSubmit} data-testid="confirm-add-style-btn">
        添加
      </Button>
      <Button size="small" type="text" icon={<X size={12} />} onClick={onClose} />
    </div>
  );
}
