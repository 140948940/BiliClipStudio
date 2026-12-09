import { Button } from 'antd';
import { ArrowRight, Copy, Film } from 'lucide-react';
import type { ClipAsset } from '../types/project';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';

/** 直播监控切片台右栏队列 Props。 */
export interface LiveClipsQueueProps {
  clips: ClipAsset[];
  onCopyPath: (path: string, label: string) => void;
  onSendToSubtitle: (clipId: string, durationSec: number, fps: number) => void;
}

/** 直播切片产出队列：展示每条切片的真实磁盘保存路径并支持一键送入字幕工作台识别。 */
export function LiveClipsQueue({
  clips,
  onCopyPath,
  onSendToSubtitle,
}: LiveClipsQueueProps): JSX.Element {
  return (
    <aside style={{ ...studioStyles.rightInspector, width: 290 }} data-testid="live-clips-queue">
      <div style={studioStyles.sectionHeader}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Film size={12} color={STUDIO_TOKENS.brandCyan} />
          直播切片产出队列
        </span>
        <span className="bc-tabular">{clips.length}</span>
      </div>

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
            <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>{clip.title}</div>
            <div
              className="bc-tabular"
              style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary, marginBottom: 4 }}
            >
              房间 #{clip.roomId} · {clip.durationSec.toFixed(1)}s · {clip.width}×{clip.height}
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
            <div style={{ display: 'flex', gap: 6 }}>
              <Button
                size="small"
                icon={<Copy size={11} />}
                onClick={() => onCopyPath(clip.videoPath, '切片路径')}
              >
                复制
              </Button>
              <Button
                size="small"
                style={{ flex: 1 }}
                type="primary"
                icon={<ArrowRight size={12} />}
                data-testid={`send-to-subtitle-${clip.clipId}`}
                onClick={() => onSendToSubtitle(clip.clipId, clip.durationSec, clip.fps)}
              >
                送入字幕工作台识别
              </Button>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}
