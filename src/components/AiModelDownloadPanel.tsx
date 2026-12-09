import { useCallback, useEffect, useState } from 'react';
import { App as AntdApp, Button, Progress, Select, Tag } from 'antd';
import { CheckCircle2, CloudDownload, Copy, RefreshCw, Square, Trash2 } from 'lucide-react';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import type { AiModelAssetStatus } from '../types/ipc';

const MIRROR_OPTIONS = [
  { label: '国内加速镜像 (hf-mirror.com)', value: 'hf-mirror' },
  { label: '官方源 (huggingface.co)', value: 'huggingface' },
];

/** 软件内 AI 语音识别与声纹模型下载管理中心：无需命令行，一键从国内镜像流式下载并热生效。 */
export function AiModelDownloadPanel(): JSX.Element {
  const { message } = AntdApp.useApp();
  const [assets, setAssets] = useState<AiModelAssetStatus[]>([]);
  const [mirror, setMirror] = useState<string>('hf-mirror');
  const [loading, setLoading] = useState(false);

  const refreshAssets = useCallback(async (): Promise<void> => {
    try {
      const list = await getTauriApiClient().listAiModelAssets();
      setAssets(list);
    } catch (err) {
      console.warn('查询本地模型资产状态失败:', err);
    }
  }, []);

  useEffect(() => {
    void refreshAssets();
  }, [refreshAssets]);

  const anyDownloading = assets.some((a) => a.downloading);
  useEffect(() => {
    if (!anyDownloading) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshAssets();
    }, 800);
    return () => window.clearInterval(timer);
  }, [anyDownloading, refreshAssets]);

  const handleDownloadOne = async (assetId: string, name: string): Promise<void> => {
    try {
      await getTauriApiClient().downloadAiModelAsset({ assetId, mirror });
      await refreshAssets();
      message.info(`已开始后台下载：${name}`);
    } catch (err) {
      message.error(`启动下载失败：${formatIpcError(err)}`);
    }
  };

  const handleDownloadAllMissing = async (): Promise<void> => {
    const missing = assets.filter((a) => a.required && !a.installed && !a.downloading);
    if (missing.length === 0) {
      message.success('全部核心 AI 识别与声纹模型均已就绪');
      return;
    }
    setLoading(true);
    try {
      for (const item of missing) {
        await getTauriApiClient().downloadAiModelAsset({ assetId: item.id, mirror });
      }
      await refreshAssets();
      message.info(`已启动 ${missing.length} 项核心模型下载`);
    } catch (err) {
      message.error(`批量下载启动失败：${formatIpcError(err)}`);
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = async (assetId: string): Promise<void> => {
    await getTauriApiClient().cancelAiModelDownload(assetId);
    await refreshAssets();
    message.info('已取消模型下载');
  };

  const handleDelete = async (assetId: string, name: string): Promise<void> => {
    try {
      await getTauriApiClient().deleteAiModelAsset(assetId);
      await refreshAssets();
      message.success(`已删除用户目录中的模型：${name}`);
    } catch (err) {
      message.error(`删除失败：${formatIpcError(err)}`);
    }
  };

  const missingRequiredCount = assets.filter((a) => a.required && !a.installed).length;
  const storageDir = assets[0]?.localPath
    ? assets[0].localPath.replace(/[/\\][^/\\]+$/, '')
    : 'C:\\Users\\<用户>\\Videos\\BiliClipStudio\\models';

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="ai-model-download-panel">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            <CloudDownload size={16} color={STUDIO_TOKENS.brandCyan} />
            AI 语音识别与声纹模型下载中心
            <Tag color={missingRequiredCount === 0 ? 'green' : 'gold'} style={{ margin: 0 }}>
              {missingRequiredCount === 0 ? '核心模型全部就绪' : `待下载 ${missingRequiredCount} 项核心模型`}
            </Tag>
          </div>
          <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>持久化目录：<code>{storageDir}</code></span>
            <Button
              size="small"
              type="text"
              icon={<Copy size={11} />}
              onClick={() => {
                void navigator.clipboard?.writeText(storageDir);
                message.success('已复制模型存储目录');
              }}
            />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Select size="small" style={{ width: 220 }} value={mirror} options={MIRROR_OPTIONS} onChange={setMirror} />
          <Button size="small" icon={<RefreshCw size={12} />} onClick={() => void refreshAssets()}>
            刷新状态
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<CloudDownload size={12} />}
            loading={loading}
            onClick={() => void handleDownloadAllMissing()}
            data-testid="download-all-models-btn"
          >
            一键下载全部必装模型
          </Button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))', gap: 10 }}>
        {assets.map((item) => (
          <div
            key={item.id}
            data-testid={`model-asset-card-${item.id}`}
            style={{
              padding: 12,
              borderRadius: 8,
              backgroundColor: STUDIO_TOKENS.bgPanel,
              borderStyle: 'solid',
              borderWidth: 1,
              borderColor: item.installed ? 'rgba(54, 211, 153, 0.35)' : STUDIO_TOKENS.borderSubtle,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{item.name}</span>
                <Tag color={item.category === 'asr' ? 'cyan' : 'magenta'} style={{ margin: 0, fontSize: 10 }}>
                  {item.category === 'asr' ? '语音识别' : '声纹识别'}
                </Tag>
                {item.required && <Tag style={{ margin: 0, fontSize: 10 }}>必装</Tag>}
              </div>
              <span className="bc-tabular" style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, flexShrink: 0 }}>
                ≈ {item.sizeHintMb >= 1000 ? `${(item.sizeHintMb / 1024).toFixed(2)} GB` : `${item.sizeHintMb} MB`}
              </span>
            </div>

            <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>{item.description}</div>

            {item.downloading && (
              <div>
                <Progress percent={Math.round(item.progressPercent)} size="small" strokeColor={STUDIO_TOKENS.brandCyan} />
                <div className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.brandCyan }}>
                  正在下载：{item.downloadedMb.toFixed(1)} MB / {item.totalMb.toFixed(1)} MB ({item.progressPercent.toFixed(1)}%)
                </div>
              </div>
            )}

            {item.error && (
              <div style={{ fontSize: 11, color: STUDIO_TOKENS.brandPink }}>下载提示：{item.error}</div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 'auto' }}>
              <span style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4, color: item.installed ? STUDIO_TOKENS.statusSuccess : STUDIO_TOKENS.textSecondary }}>
                {item.installed ? <><CheckCircle2 size={13} /> 本地已就绪</> : '未下载'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {item.downloading ? (
                  <Button size="small" danger icon={<Square size={11} />} onClick={() => void handleCancel(item.id)}>
                    取消
                  </Button>
                ) : (
                  <>
                    <Button
                      size="small"
                      type={item.installed ? 'default' : 'primary'}
                      icon={<CloudDownload size={11} />}
                      onClick={() => void handleDownloadOne(item.id, item.name)}
                    >
                      {item.installed ? '重新下载' : '下载'}
                    </Button>
                    {item.installed && (
                      <Button size="small" type="text" danger icon={<Trash2 size={11} />} onClick={() => void handleDelete(item.id, item.name)}>
                        删除
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
