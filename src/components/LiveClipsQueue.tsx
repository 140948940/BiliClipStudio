import { useEffect, useState } from 'react';
import { Button, Tooltip } from 'antd';
import { ArrowRight, Copy, Film, FolderOpen, MessageSquare, Trash2 } from 'lucide-react';
import { getTauriApiClient } from '../services/tauriApi';
import type { LiveEventsSnapshot } from '../types/ipc';
import type { ClipAsset } from '../types/project';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import { LiveEventsPanel } from './LiveEventsPanel';

/** 直播监控切片台右栏队列与实时弹幕/SC 面板 Props。 */
export interface LiveClipsQueueProps {
  clips: ClipAsset[];
  activeRoomId: number | null;
  isRecording: boolean;
  onCopyPath: (path: string, label: string) => void;
  onRevealInExplorer: (path: string) => void;
  onDeleteClip: (clipId: string, title: string) => void;
  onSendToSubtitle: (clipId: string, durationSec: number, fps: number) => void;
  onSeek: (sec: number) => void;
}

/** 直播监控右栏：支持在「直播切片队列」与「实时弹幕 & SC」之间一键切换。 */
export function LiveClipsQueue({
  clips,
  activeRoomId,
  isRecording,
  onCopyPath,
  onRevealInExplorer,
  onDeleteClip,
  onSendToSubtitle,
  onSeek,
}: LiveClipsQueueProps): JSX.Element {
  const [rightTab, setRightTab] = useState<'clips' | 'events'>('clips');
  const [eventsSnapshot, setEventsSnapshot] = useState<LiveEventsSnapshot | null>(null);

  useEffect(() => {
    if (activeRoomId === null) {
      setEventsSnapshot(null);
      return;
    }
    let disposed = false;
    const pullEvents = async (): Promise<void> => {
      const snap = await getTauriApiClient().getRoomLiveEvents(activeRoomId);
      if (!disposed) {
        setEventsSnapshot(snap);
      }
    };
    void pullEvents();
    const timer = window.setInterval(() => {
      void pullEvents();
    }, 2000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeRoomId, isRecording]);

  const totalEvents =
    (eventsSnapshot?.danmakuCount ?? 0) + (eventsSnapshot?.superChatCount ?? 0);

  return (
    <aside style={{ ...studioStyles.rightInspector, width: 296 }} data-testid="live-clips-queue">
      <div
        style={{
          ...studioStyles.sectionHeader,
          padding: '6px 8px',
          gap: 6,
        }}
      >
        <Button
          size="small"
          type={rightTab === 'clips' ? 'primary' : 'text'}
          icon={<Film size={12} />}
          style={{ flex: 1, fontSize: 11 }}
          onClick={() => setRightTab('clips')}
          data-testid="live-clips-tab-btn"
        >
          切片 ({clips.length})
        </Button>
        <Button
          size="small"
          type={rightTab === 'events' ? 'primary' : 'text'}
          icon={<MessageSquare size={12} />}
          style={{ flex: 1, fontSize: 11 }}
          onClick={() => setRightTab('events')}
          data-testid="live-events-tab-btn"
        >
          弹幕/SC ({totalEvents})
        </Button>
      </div>

      {rightTab === 'events' ? (
        <LiveEventsPanel
          snapshot={eventsSnapshot}
          isRecording={isRecording}
          onCopyPath={onCopyPath}
          onSeek={onSeek}
        />
      ) : (
        <>
          <div
            style={{
              padding: 10,
              fontSize: 11,
              color: STUDIO_TOKENS.textSecondary,
              borderBottomStyle: 'solid',
              borderBottomWidth: 1,
              borderBottomColor: STUDIO_TOKENS.borderSubtle,
            }}
          >
            先在此边播边切出无损 MP4，再一键送入「AI 字幕与 Aegisub 工作台」执行 Qwen3-ASR 声纹字幕识别。
          </div>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {clips.length === 0 && (
              <div style={{ padding: '20px 10px', textAlign: 'center', fontSize: 11, color: STUDIO_TOKENS.textSecondary, lineHeight: 1.6 }}>
                暂无直播切片，开始录制并选定区间后点击「秒级无损切片」即可在此查看。
              </div>
            )}
            {clips.map((clip) => (
              <div
                key={clip.clipId}
                style={{
                  padding: 10,
                  borderRadius: 6,
                  backgroundColor: STUDIO_TOKENS.bgContainer,
                  borderStyle: 'solid',
                  borderWidth: 1,
                  borderColor: STUDIO_TOKENS.borderSubtle,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                  <div style={{ fontWeight: 600, fontSize: 12, wordBreak: 'break-word', flex: 1 }}>
                    {clip.title}
                  </div>
                  <Tooltip title="删除切片">
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<Trash2 size={12} />}
                      data-testid={`delete-clip-btn-${clip.clipId}`}
                      onClick={() => onDeleteClip(clip.clipId, clip.title)}
                      style={{ width: 22, height: 22, padding: 0, flexShrink: 0 }}
                    />
                  </Tooltip>
                </div>
                <div
                  className="bc-tabular"
                  style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary, marginBottom: 4 }}
                >
                  房间 #{clip.roomId} · {clip.durationSec.toFixed(1)}s · {clip.width}×{clip.height}
                  {clip.danmakuXmlPath ? ' · 含弹幕/SC' : ''}
                </div>
                <div
                  style={{
                    fontSize: 10,
                    color: STUDIO_TOKENS.brandCyan,
                    marginBottom: 8,
                    wordBreak: 'break-all',
                  }}
                  title={clip.videoPath}
                >
                  保存路径：{clip.videoPath}
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <Tooltip title="在资源管理器中打开切片">
                    <Button
                      size="small"
                      icon={<FolderOpen size={11} />}
                      data-testid={`open-clip-explorer-btn-${clip.clipId}`}
                      onClick={() => onRevealInExplorer(clip.videoPath)}
                    />
                  </Tooltip>
                  <Tooltip title="复制切片路径">
                    <Button
                      size="small"
                      icon={<Copy size={11} />}
                      onClick={() => onCopyPath(clip.videoPath, '切片路径')}
                    />
                  </Tooltip>
                  <Button
                    size="small"
                    style={{ flex: 1 }}
                    type="primary"
                    icon={<ArrowRight size={12} />}
                    data-testid={`send-to-subtitle-${clip.clipId}`}
                    onClick={() => onSendToSubtitle(clip.clipId, clip.durationSec, clip.fps)}
                  >
                    送入字幕台
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}
