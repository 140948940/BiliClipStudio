import { useState } from 'react';
import { App as AntdApp, Button, Input, Segmented, Slider, Switch, Tag } from 'antd';
import { CheckCircle2, CloudDownload, FolderArchive, FolderOpen, Mic, Plus, Trash2, UploadCloud } from 'lucide-react';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import type { AssAlignment } from '../types/project';
import { AiModelDownloadPanel } from './AiModelDownloadPanel';
import { AlignmentGrid } from './AlignmentGrid';

/** 声纹模型库、AI 模型下载中心与通用干声录入视图。 */
export function VoiceprintLibraryView(): JSX.Element {
  const { message } = AntdApp.useApp();
  const [subTab, setSubTab] = useState<'models' | 'voiceprints'>('models');
  const [zipPathInput, setZipPathInput] = useState('');
  const [speakerName, setSpeakerName] = useState('');
  const [styleName, setStyleName] = useState('');
  const [accentHex, setAccentHex] = useState('#00AEEC');
  const [alignment, setAlignment] = useState<AssAlignment>(2);
  const [samplePath, setSamplePath] = useState('');
  const [busy, setBusy] = useState(false);

  const voiceprintModels = useWorkspaceStore((s) => s.voiceprintModels);
  const activeModelId = useWorkspaceStore((s) => s.activeModelId);
  const threshold = useWorkspaceStore((s) => s.threshold);
  const enableOverlapDetection = useWorkspaceStore((s) => s.enableOverlapDetection);
  const enrolledSpeakers = useWorkspaceStore((s) => s.enrolledSpeakers);
  const setActiveModelId = useWorkspaceStore((s) => s.setActiveModelId);
  const setThreshold = useWorkspaceStore((s) => s.setThreshold);
  const setEnableOverlapDetection = useWorkspaceStore((s) => s.setEnableOverlapDetection);
  const addVoiceprintModel = useWorkspaceStore((s) => s.addVoiceprintModel);
  const addEnrolledSpeaker = useWorkspaceStore((s) => s.addEnrolledSpeaker);
  const removeEnrolledSpeaker = useWorkspaceStore((s) => s.removeEnrolledSpeaker);

  const handleImportZip = async (): Promise<void> => {
    if (!zipPathInput.trim()) {
      message.warning('请输入第三方 .zip 声纹模型包路径');
      return;
    }
    setBusy(true);
    try {
      const pack = await getTauriApiClient().importVoiceprintModelPack({
        zipPath: zipPathInput.trim(),
      });
      addVoiceprintModel(pack);
      setZipPathInput('');
      message.success(`模型包已校验并热加载：${pack.displayName}`);
    } catch (err) {
      message.error(`模型包导入失败：${formatIpcError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleEnrollSpeaker = async (): Promise<void> => {
    if (!speakerName.trim() || !samplePath.trim()) {
      message.warning('请填写主播名称与 10~30s 纯净干声路径');
      return;
    }
    setBusy(true);
    try {
      const enrolled = await getTauriApiClient().enrollCustomSpeaker({
        displayName: speakerName.trim(),
        styleName: styleName.trim() || `${speakerName.trim()}_Main`,
        accentColorHex: accentHex,
        defaultAlignment: alignment,
        sampleAudioPath: samplePath.trim(),
      });
      addEnrolledSpeaker(enrolled);
      setSpeakerName('');
      setStyleName('');
      setSamplePath('');
      message.success(`已提取 192 维特征向量并写入 SQLite 声纹库：${enrolled.displayName}`);
    } catch (err) {
      message.error(`干声录入失败：${formatIpcError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSpeaker = async (speakerId: string): Promise<void> => {
    await getTauriApiClient().deleteEnrolledSpeaker(speakerId);
    removeEnrolledSpeaker(speakerId);
    message.success('已从本地 SQLite 声纹库删除');
  };

  const handlePickSampleFile = async (): Promise<void> => {
    const picked = await getTauriApiClient().pickLocalFile('选择主播干声音频/视频', [
      'wav',
      'mp3',
      'flac',
      'm4a',
      'mp4',
      'mkv',
      'flv',
    ]);
    if (picked) {
      setSamplePath(picked);
    }
  };

  const handlePickZipFile = async (): Promise<void> => {
    const picked = await getTauriApiClient().pickLocalFile('选择第三方 .zip 声纹模型包', ['zip']);
    if (picked) {
      setZipPathInput(picked);
    }
  };

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }} data-testid="voiceprint-library-view">
      <div style={{ padding: '8px 16px', borderBottomStyle: 'solid', borderBottomWidth: 1, borderBottomColor: STUDIO_TOKENS.borderSubtle, backgroundColor: STUDIO_TOKENS.bgPanel, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Segmented
          size="small"
          value={subTab}
          onChange={(v) => setSubTab(v as 'models' | 'voiceprints')}
          options={[
            { label: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><CloudDownload size={12} />AI 与声纹模型下载中心</span>, value: 'models' },
            { label: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Mic size={12} />声纹模型包与主播干声库</span>, value: 'voiceprints' },
          ]}
        />
        <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
          支持软件内国内镜像直连下载 Qwen3-ASR / ForcedAligner / CAM++ / WeSpeaker，并支持录入任意主播干声自动识别说话人
        </span>
      </div>

      {subTab === 'models' ? (
        <AiModelDownloadPanel />
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          {/* 左侧 62%：已安装声纹模型包（含内置 A-SOUL 槽位 + 第三方 zip 导入） */}
          <div style={{ flex: 1.5, minWidth: 0, padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700 }}>声纹模型包（ModelPack 插件规范）</div>
                <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
                  已下载的双 ONNX 提取器用于区分说话人与匹配右侧录入的主播干声；放入 6 人分类头 (.npz) 可开箱直出成员名
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, width: 340 }}>
                <Input size="small" placeholder="选择或输入 .zip 模型包..." value={zipPathInput} onChange={(e) => setZipPathInput(e.target.value)} />
                <Button size="small" icon={<FolderOpen size={12} />} onClick={() => void handlePickZipFile()} />
                <Button size="small" type="primary" icon={<FolderArchive size={12} />} loading={busy} onClick={() => void handleImportZip()}>
                  导入
                </Button>
              </div>
            </div>

        {voiceprintModels.map((pack) => {
          const isActive = pack.modelId === activeModelId;
          return (
            <div
              key={pack.modelId}
              style={{
                padding: 14,
                borderRadius: 8,
                backgroundColor: STUDIO_TOKENS.bgPanel,
                borderStyle: 'solid',
                borderWidth: 1,
                borderColor: isActive ? STUDIO_TOKENS.brandPink : STUDIO_TOKENS.borderSubtle,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>{pack.displayName}</span>
                  <Tag color={isActive ? 'magenta' : 'default'} style={{ margin: 0 }}>
                    {isActive ? '当前激活' : `v${pack.version}`}
                  </Tag>
                  <Tag color="cyan" style={{ margin: 0 }}>
                    {pack.inferenceMode} · {pack.sampleRate}Hz · {pack.featureDim}维 Fbank
                  </Tag>
                </div>
                <Button size="small" type={isActive ? 'default' : 'primary'} onClick={() => setActiveModelId(pack.modelId)}>
                  {isActive ? '已选中' : '设为活跃'}
                </Button>
              </div>

              <div className="bc-tabular" style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, marginBottom: 10 }}>
                权重热加载槽位：{pack.weightsFile}（{pack.weightsReady ? '已就绪' : '占位待放入'}） · 来源：{pack.sourceRef}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                {pack.members.map((m) => (
                  <Tag key={m.speakerId} style={{ margin: 0, color: m.accentColorHex, borderColor: `${m.accentColorHex}66`, backgroundColor: `${m.accentColorHex}1A` }}>
                    {m.displayName} ({m.accentColorHex}) → {m.defaultStyleName}
                  </Tag>
                ))}
              </div>

              {isActive && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 20, paddingTop: 8, borderTopStyle: 'solid', borderTopWidth: 1, borderTopColor: STUDIO_TOKENS.borderSubtle }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
                      声纹判定阈值（低于阈值归入 Unknown）：<span className="bc-tabular">{threshold.toFixed(2)}</span>
                    </div>
                    <Slider min={0.25} max={0.9} step={0.01} value={threshold} onChange={setThreshold} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>双人叠麦上下分轨防遮挡</span>
                    <Switch size="small" checked={enableOverlapDetection} onChange={setEnableOverlapDetection} />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 右侧 38%：通用干声声纹注册（CAM++ / WeSpeaker -> 本地 SQLite） */}
      <div style={{ flex: 1, minWidth: 340, padding: 16, backgroundColor: STUDIO_TOKENS.bgPanel, borderLeftStyle: 'solid', borderLeftWidth: 1, borderLeftColor: STUDIO_TOKENS.borderSubtle, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Mic size={14} color={STUDIO_TOKENS.brandCyan} />
            录入新主播声纹（本地 SQLite 库）
          </div>
          <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
            基于 CAM++ / WeSpeaker 通用特征提取器，上传 10~30 秒纯净干声样本即可自动绑定字幕样式
          </div>
        </div>

        <div style={{ padding: 12, borderRadius: 8, backgroundColor: STUDIO_TOKENS.bgContainer, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Input size="small" placeholder="主播名称（例如：嘉然 / 乃琳）" value={speakerName} onChange={(e) => setSpeakerName(e.target.value)} />
          <Input size="small" placeholder="绑定 ASS 样式名（例如：嘉然 / 乃琳）" value={styleName} onChange={(e) => setStyleName(e.target.value)} />
          <div style={{ display: 'flex', gap: 6 }}>
            <Input size="small" prefix={<UploadCloud size={12} />} placeholder="3~60s 干声 WAV/MP3/MP4 路径..." value={samplePath} onChange={(e) => setSamplePath(e.target.value)} />
            <Button size="small" icon={<FolderOpen size={12} />} onClick={() => void handlePickSampleFile()}>
              选择
            </Button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
              应援色
              <input type="color" value={accentHex} onChange={(e) => setAccentHex(e.target.value.toUpperCase())} style={{ width: 38, height: 22, border: 'none', background: 'transparent' }} />
            </label>
            <AlignmentGrid value={alignment} testIdPrefix="enroll-align" onChange={setAlignment} />
          </div>
          <Button type="primary" size="small" icon={<Plus size={12} />} loading={busy} onClick={() => void handleEnrollSpeaker()}>
            提取特征向量并存入 SQLite
          </Button>
        </div>

        <div style={{ ...studioStyles.sectionHeader, padding: '6px 0' }}>
          <span>已录入自定义主播</span>
          <span className="bc-tabular">{enrolledSpeakers.length}</span>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {enrolledSpeakers.length === 0 ? (
            <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, textAlign: 'center', padding: 20 }}>
              暂无自定义干声记录，上传 10~30s 干声 WAV 即可即插即用
            </div>
          ) : (
            enrolledSpeakers.map((sp) => (
              <div key={sp.speakerId} style={{ padding: '8px 10px', borderRadius: 6, backgroundColor: STUDIO_TOKENS.bgContainer, borderStyle: 'solid', borderWidth: 1, borderColor: STUDIO_TOKENS.borderSubtle, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 12, color: sp.accentColorHex }}>{sp.displayName}</div>
                  <div className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
                    {sp.styleName} · {sp.sampleDurationSec}s · {sp.embeddingDim}维向量
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CheckCircle2 size={14} color={STUDIO_TOKENS.statusSuccess} />
                  <Button size="small" type="text" icon={<Trash2 size={12} />} onClick={() => void handleDeleteSpeaker(sp.speakerId)} />
                </div>
              </div>
            ))
          )}
        </div>
      </div>
        </div>
      )}
    </div>
  );
}
