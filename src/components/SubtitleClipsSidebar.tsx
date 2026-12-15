import { useRef, useState } from 'react';
import { App as AntdApp, Button, Input, Tag, Tooltip } from 'antd';
import { Film, FolderOpen, FolderPlus, Radio, Trash2 } from 'lucide-react';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';

/**
 * AI 字幕与 Aegisub 工作台专属左栏（260px）：
 * 支持通过原生文件选择框直接挑选本地视频（MP4/MKV/FLV/MOV）并挂载本地流媒体预览，也支持粘贴路径或切换直播切片。
 */
export function SubtitleClipsSidebar(): JSX.Element {
  const { message } = AntdApp.useApp();
  const browserFileInputRef = useRef<HTMLInputElement | null>(null);
  const [localVideoPath, setLocalVideoPath] = useState('');
  const [importing, setImporting] = useState(false);

  const clips = useWorkspaceStore((s) => s.clips);
  const activeClipId = useWorkspaceStore((s) => s.activeClipId);
  const addClip = useWorkspaceStore((s) => s.addClip);
  const removeClip = useWorkspaceStore((s) => s.removeClip);
  const setClips = useWorkspaceStore((s) => s.setClips);
  const setActiveClip = useWorkspaceStore((s) => s.setActiveClip);
  const setMode = useWorkspaceStore((s) => s.setMode);
  const remuxedPathsRef = useRef<Set<string>>(new Set());

  const registerAndAddLocalPath = async (rawPath: string): Promise<void> => {
    const clean = rawPath.trim().replace(/^["']|["']$/g, '');
    if (!clean) {
      message.warning('请选择或输入本地视频文件路径（支持 MP4 / FLV / MKV / MOV）');
      return;
    }
    setImporting(true);
    const isFlvLike = /\.(flv|mkv|ts|avi|m2ts)$/i.test(clean);
    if (isFlvLike) {
      message.loading({ content: '正在无损转封装本地录播以便流畅预览...', key: 'remux-local', duration: 0 });
    }
    try {
      const reg = await getTauriApiClient().registerLocalVideo(clean);
      remuxedPathsRef.current.add(reg.videoPath.toLowerCase());
      const newClip = {
        clipId: `local-${Date.now()}`,
        title: reg.title,
        roomId: null,
        videoPath: reg.videoPath,
        streamUrl: reg.streamUrl,
        durationSec: 30,
        width: 1920,
        height: 1080,
        fps: 60,
        hasSubtitles: false,
        danmakuXmlPath: reg.danmakuXmlPath ?? null,
        createdAt: new Date().toISOString(),
      };
      addClip(newClip);
      usePlaybackStore.getState().setPlaying(false);
      usePlaybackStore.getState().setCurrentTime(0);
      usePlaybackStore.getState().setMediaMetrics(newClip.durationSec, newClip.fps);
      setLocalVideoPath('');
      if (isFlvLike) {
        message.destroy('remux-local');
      }
      const dmTip = reg.danmakuXmlPath
        ? `（自动检测到 ${reg.danmakuCount ?? 0} 条弹幕 / ${reg.superChatCount ?? 0} 条 SC）`
        : '';
      message.success(`已导入本地视频：${reg.title}${dmTip}`);
    } catch (err) {
      if (isFlvLike) {
        message.destroy('remux-local');
      }
      message.error(`导入本地视频失败：${formatIpcError(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteClip = async (clipId: string, title: string): Promise<void> => {
    try {
      await getTauriApiClient().removeClip(clipId);
      removeClip(clipId);
      message.info(`已删除素材「${title}」`);
    } catch (err) {
      message.error(`删除素材失败：${formatIpcError(err)}`);
    }
  };

  const handleRevealInExplorer = (videoPath: string): void => {
    void getTauriApiClient()
      .revealInExplorer(videoPath)
      .catch((err) => message.error(`打开资源管理器失败：${formatIpcError(err)}`));
  };

  const handleSelectClip = async (clip: (typeof clips)[number]): Promise<void> => {
    setActiveClip(clip.clipId);
    usePlaybackStore.getState().setPlaying(false);
    usePlaybackStore.getState().setCurrentTime(0);
    usePlaybackStore.getState().setMediaMetrics(clip.durationSec, clip.fps);
    const key = clip.videoPath.toLowerCase();
    if (/\.(flv|mkv|ts|avi|m2ts)$/i.test(clip.videoPath) && !remuxedPathsRef.current.has(key)) {
      remuxedPathsRef.current.add(key);
      try {
        const reg = await getTauriApiClient().registerLocalVideo(clip.videoPath);
        if (reg.streamUrl && (reg.streamUrl !== clip.streamUrl || (reg.danmakuXmlPath && !clip.danmakuXmlPath))) {
          const latest = useWorkspaceStore.getState().clips;
          setClips(
            latest.map((c) =>
              c.clipId === clip.clipId
                ? { ...c, streamUrl: reg.streamUrl, danmakuXmlPath: c.danmakuXmlPath ?? reg.danmakuXmlPath ?? null }
                : c,
            ),
          );
        }
      } catch (err) {
        console.warn('本地录播预览转封装刷新失败:', err);
      }
    }
  };

  const handlePickLocalVideo = async (): Promise<void> => {
    try {
      const pickedPath = await getTauriApiClient().pickLocalVideoFile();
      if (pickedPath) {
        await registerAndAddLocalPath(pickedPath);
        return;
      }
      // 浏览器预览模式下回退使用标准文件选择器
      browserFileInputRef.current?.click();
    } catch (err) {
      message.error(`打开文件选择器失败：${formatIpcError(err)}`);
    }
  };

  const handleBrowserFileSelected = (file: File): void => {
    const title = file.name.replace(/\.[^.]+$/, '') || file.name;
    const blobUrl = URL.createObjectURL(file);
    const newClip = {
      clipId: `local-${Date.now()}`,
      title,
      roomId: null,
      videoPath: file.name,
      streamUrl: blobUrl,
      durationSec: 30,
      width: 1920,
      height: 1080,
      fps: 60,
      hasSubtitles: false,
      danmakuXmlPath: null,
      createdAt: new Date().toISOString(),
    };
    addClip(newClip);
    usePlaybackStore.getState().setPlaying(false);
    usePlaybackStore.getState().setCurrentTime(0);
    usePlaybackStore.getState().setMediaMetrics(newClip.durationSec, newClip.fps);
    message.success(`已选择本地视频：${title}`);
  };

  return (
    <aside style={studioStyles.leftSidebar} data-testid="subtitle-clips-sidebar">
      <div style={studioStyles.sectionHeader}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Film size={12} color={STUDIO_TOKENS.brandCyan} />
          切片与本地视频素材
        </span>
        <span className="bc-tabular">{clips.length}</span>
      </div>

      <div
        style={{
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          borderBottomStyle: 'solid',
          borderBottomWidth: 1,
          borderBottomColor: STUDIO_TOKENS.borderSubtle,
        }}
      >
        <input
          ref={browserFileInputRef}
          type="file"
          accept="video/*,.mp4,.mkv,.flv,.mov,.webm,.ts"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              handleBrowserFileSelected(f);
            }
            e.target.value = '';
          }}
        />
        <div style={{ display: 'flex', gap: 6 }}>
          <Button
            size="small"
            type="primary"
            block
            loading={importing}
            icon={<FolderOpen size={12} />}
            onClick={() => void handlePickLocalVideo()}
            data-testid="pick-local-video-btn"
          >
            选择本地视频
          </Button>
          <Button
            size="small"
            icon={<Radio size={12} />}
            onClick={() => setMode('live-monitor')}
            title="前往直播监控切片台录制并切片"
          >
            去直播
          </Button>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <Input
            size="small"
            placeholder="或粘贴本地视频路径..."
            value={localVideoPath}
            onChange={(e) => setLocalVideoPath(e.target.value)}
            onPressEnter={() => void registerAndAddLocalPath(localVideoPath)}
            data-testid="local-video-path-input"
          />
          <Button
            size="small"
            icon={<FolderPlus size={12} />}
            loading={importing}
            onClick={() => void registerAndAddLocalPath(localVideoPath)}
            data-testid="import-local-video-btn"
            title="按路径导入本地视频"
          />
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {clips.length === 0 && (
          <div style={{ padding: '20px 10px', textAlign: 'center', fontSize: 11, color: STUDIO_TOKENS.textSecondary, lineHeight: 1.6 }}>
            暂无视频素材，点击上方「选择本地视频」导入或前往「直播监控切片台」切出片段。
          </div>
        )}
        {clips.map((clip) => {
          const active = clip.clipId === activeClipId;
          const isFromLive = clip.roomId !== null;
          return (
            <div
              key={clip.clipId}
              data-testid={`clip-item-${clip.clipId}`}
              onClick={() => void handleSelectClip(clip)}
              style={{ padding: '8px 10px', borderRadius: 6, backgroundColor: active ? STUDIO_TOKENS.bgElevated : STUDIO_TOKENS.bgContainer, borderStyle: 'solid', borderWidth: 1, borderColor: active ? STUDIO_TOKENS.brandPink : STUDIO_TOKENS.borderSubtle, cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginBottom: 4 }}>
                <div style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }} title={clip.title}>
                  {clip.title}
                </div>
                <Tooltip title="在资源管理器中打开切片">
                  <Button
                    size="small"
                    type="text"
                    icon={<FolderOpen size={11} />}
                    data-testid={`sidebar-open-clip-explorer-btn-${clip.clipId}`}
                    onClick={(e) => { e.stopPropagation(); handleRevealInExplorer(clip.videoPath); }}
                    style={{ width: 20, height: 20, padding: 0, flexShrink: 0 }}
                  />
                </Tooltip>
                <Tooltip title="删除素材">
                  <Button
                    size="small"
                    type="text"
                    danger
                    icon={<Trash2 size={11} />}
                    data-testid={`sidebar-delete-clip-btn-${clip.clipId}`}
                    onClick={(e) => { e.stopPropagation(); void handleDeleteClip(clip.clipId, clip.title); }}
                    style={{ width: 20, height: 20, padding: 0, flexShrink: 0 }}
                  />
                </Tooltip>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                <Tag color={isFromLive ? 'magenta' : 'blue'} style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                  {isFromLive ? '直播切片' : '本地视频'}
                </Tag>
                {clip.danmakuXmlPath && (
                  <Tag color="purple" style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                    弹幕/SC
                  </Tag>
                )}
                <span className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
                  {clip.durationSec.toFixed(1)}s
                </span>
                <Tag color={clip.hasSubtitles ? 'cyan' : 'default'} style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                  {clip.hasSubtitles ? 'ASS 就绪' : '待识别'}
                </Tag>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
