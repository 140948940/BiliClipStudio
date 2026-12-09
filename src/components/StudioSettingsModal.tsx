import { App as AntdApp, Button, Input, InputNumber, Modal, Select } from 'antd';
import { FolderOpen, Settings } from 'lucide-react';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { useSettingsStore } from '../stores/useSettingsStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';

/** 全局可选录制画质映射。 */
export const RECORDING_QUALITY_OPTIONS = [
  { label: '原画 (最高码率)', value: 10000 },
  { label: '4K 超清', value: 20000 },
  { label: '蓝光 1080P', value: 400 },
  { label: '超清 720P', value: 250 },
  { label: '高清', value: 150 },
  { label: '流畅 (省流量)', value: 80 },
];

/** 全局应用设置弹窗：统一管理所有直播间共享的自定义录播根目录、默认录制画质与硬压质量。 */
export function StudioSettingsModal(): JSX.Element {
  const { message } = AntdApp.useApp();
  const open = useSettingsStore((s) => s.settingsModalOpen);
  const setOpen = useSettingsStore((s) => s.setSettingsModalOpen);
  const customRecordingDir = useSettingsStore((s) => s.customRecordingDir);
  const setCustomRecordingDir = useSettingsStore((s) => s.setCustomRecordingDir);
  const recordingQualityQn = useSettingsStore((s) => s.recordingQualityQn);
  const setRecordingQualityQn = useSettingsStore((s) => s.setRecordingQualityQn);
  const defaultExportQuality = useSettingsStore((s) => s.defaultExportQuality);
  const setDefaultExportQuality = useSettingsStore((s) => s.setDefaultExportQuality);

  const handlePickRecordingDir = async (): Promise<void> => {
    try {
      const picked = await getTauriApiClient().pickDirectory('选择全局直播录播保存目录');
      if (picked) {
        setCustomRecordingDir(picked);
        message.success(`已设置全局录播目录：${picked}`);
      }
    } catch (err) {
      message.error(`选择录播目录失败：${formatIpcError(err)}`);
    }
  };

  const previewBase =
    customRecordingDir.trim().replace(/[\\/]+$/, '') || 'C:\\Users\\<用户>\\Videos\\BiliClipStudio\\recordings';

  return (
    <Modal
      open={open}
      onCancel={() => setOpen(false)}
      footer={[
        <Button key="done" type="primary" onClick={() => setOpen(false)} data-testid="close-settings-btn">
          完成
        </Button>,
      ]}
      width={560}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Settings size={16} color={STUDIO_TOKENS.brandCyan} />
          全局录播与工作台设置
        </span>
      }
      data-testid="studio-settings-modal"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 8 }}>
        {/* 1. 全局公共自定义录播目录 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: STUDIO_TOKENS.textPrimary }}>
            公共录播根目录（所有直播间共享）
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              allowClear
              prefix={<FolderOpen size={13} color={STUDIO_TOKENS.brandCyan} />}
              placeholder="留空则使用默认工作区 recordings 目录"
              value={customRecordingDir}
              onChange={(e) => setCustomRecordingDir(e.target.value)}
              data-testid="recording-dir-input"
            />
            <Button
              type="primary"
              icon={<FolderOpen size={13} />}
              onClick={() => void handlePickRecordingDir()}
              data-testid="pick-recording-dir-btn"
            >
              选择文件夹
            </Button>
          </div>
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 6,
              backgroundColor: STUDIO_TOKENS.bgStage,
              borderStyle: 'solid',
              borderWidth: 1,
              borderColor: STUDIO_TOKENS.borderSubtle,
              fontSize: 11,
              color: STUDIO_TOKENS.textSecondary,
              lineHeight: 1.6,
              wordBreak: 'break-all',
            }}
          >
            <div>保存结构：<code>自定义录播目录/主播名称-房间号/直播标题_时间.flv</code></div>
            <div style={{ color: STUDIO_TOKENS.brandCyan, marginTop: 2 }}>
              示例：{previewBase}\乃琳Queen-22625027\【突击】聊聊天_20261209_223000.flv
            </div>
            <div style={{ marginTop: 2 }}>
              同目录同步保存 <code>_danmaku.xml</code> 与 <code>_events.json</code>（弹幕/SC/礼物/上舰）。
            </div>
          </div>
        </div>

        {/* 2. 全局默认录制画质 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: STUDIO_TOKENS.textPrimary }}>
              默认直播录制画质
            </div>
            <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
              登录 B 站账号后自动解锁原画 / 4K 最高码率源
            </div>
          </div>
          <Select
            style={{ width: 200 }}
            value={recordingQualityQn}
            options={RECORDING_QUALITY_OPTIONS}
            onChange={setRecordingQualityQn}
            data-testid="recording-quality-select"
          />
        </div>

        {/* 3. 默认字幕硬压质量 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: STUDIO_TOKENS.textPrimary }}>
              默认字幕硬压质量 (CQ / CRF)
            </div>
            <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
              数值越小画质越高（推荐 16~20，默认 18）
            </div>
          </div>
          <InputNumber
            min={12}
            max={28}
            value={defaultExportQuality}
            onChange={(val) => {
              if (typeof val === 'number') {
                setDefaultExportQuality(val);
              }
            }}
            style={{ width: 100 }}
            data-testid="default-export-quality-input"
          />
        </div>
      </div>
    </Modal>
  );
}
