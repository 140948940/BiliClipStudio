import { Button, Tag, Tooltip } from 'antd';
import { Copy, Crown, MessageSquare, Sparkles } from 'lucide-react';
import type { LiveEventsSnapshot } from '../types/ipc';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { formatDurationHms } from '../utils/timecode';

/** 直播弹幕、SC 与大航海展示面板 Props。 */
export interface LiveEventsPanelProps {
  /** 当前直播间实时弹幕与 SC 快照。 */
  snapshot: LiveEventsSnapshot | null;
  /** 是否正在录制当前房间。 */
  isRecording: boolean;
  /** 复制落盘 XML/JSON 路径回调。 */
  onCopyPath: (path: string, label: string) => void;
  /** 点击某条弹幕/SC/上舰记录时跳转时移播放器至对应秒数。 */
  onSeek: (sec: number) => void;
}

function intColorToHex(color: number): string {
  const safe = Number.isFinite(color) && color > 0 ? color & 0xffffff : 0xffffff;
  return `#${safe.toString(16).padStart(6, '0')}`;
}

/** 直播监控右栏「弹幕 & SC」实时记录与文件落盘面板（支持点击时间跳转回看）。 */
export function LiveEventsPanel({
  snapshot,
  isRecording,
  onCopyPath,
  onSeek,
}: LiveEventsPanelProps): JSX.Element {
  const superChats = snapshot?.superChats ?? [];
  const guards = snapshot?.guards ?? [];
  const recentDanmaku = [...(snapshot?.recentDanmaku ?? [])].reverse();

  return (
    <div
      data-testid="live-events-panel"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* 统计与落盘文件栏 */}
      <div
        style={{
          padding: '8px 10px',
          borderBottomStyle: 'solid',
          borderBottomWidth: 1,
          borderBottomColor: STUDIO_TOKENS.borderSubtle,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Tag className="bc-tabular" style={{ margin: 0, fontSize: 10 }}>
            弹幕 {snapshot?.danmakuCount ?? 0}
          </Tag>
          <Tag color="magenta" className="bc-tabular" style={{ margin: 0, fontSize: 10 }}>
            SC {snapshot?.superChatCount ?? 0}
          </Tag>
          <Tag color="gold" className="bc-tabular" style={{ margin: 0, fontSize: 10 }}>
            上舰 {snapshot?.guardCount ?? 0}
          </Tag>
          <Tag color="cyan" className="bc-tabular" style={{ margin: 0, fontSize: 10 }}>
            礼物 {snapshot?.giftCount ?? 0}
          </Tag>
        </div>

        {snapshot?.danmakuXmlPath && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Tooltip title={snapshot.danmakuXmlPath}>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontSize: 10,
                  color: STUDIO_TOKENS.brandCyan,
                }}
              >
                XML: {snapshot.danmakuXmlPath.split(/[\\/]/).pop()}
              </span>
            </Tooltip>
            <Button
              size="small"
              type="text"
              icon={<Copy size={11} />}
              onClick={() => onCopyPath(snapshot.danmakuXmlPath ?? '', '弹幕 XML 路径')}
              style={{ height: 20, padding: '0 4px', fontSize: 10 }}
            >
              XML
            </Button>
            {snapshot.eventsJsonPath && (
              <Button
                size="small"
                type="text"
                icon={<Copy size={11} />}
                onClick={() => onCopyPath(snapshot.eventsJsonPath ?? '', 'SC/事件 JSON 路径')}
                style={{ height: 20, padding: '0 4px', fontSize: 10 }}
              >
                JSON
              </Button>
            )}
          </div>
        )}
      </div>

      {/* 醒目留言 (SC) + 上舰高能区 */}
      {(superChats.length > 0 || guards.length > 0) && (
        <div
          style={{
            maxHeight: '42%',
            overflowY: 'auto',
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            borderBottomStyle: 'solid',
            borderBottomWidth: 1,
            borderBottomColor: STUDIO_TOKENS.borderSubtle,
          }}
        >
          {superChats.map((sc, idx) => (
            <div
              key={`${sc.timestamp}-${sc.uid}-${idx}`}
              data-testid={`live-sc-item-${idx}`}
              onClick={() => onSeek(Math.max(0, sc.offsetSec))}
              style={{
                padding: '6px 8px',
                borderRadius: 6,
                backgroundColor: STUDIO_TOKENS.bgContainer,
                borderLeftStyle: 'solid',
                borderLeftWidth: 3,
                borderLeftColor: sc.backgroundColor || STUDIO_TOKENS.brandPink,
                cursor: 'pointer',
              }}
              title="点击跳转至该 SC 出现时刻"
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, marginBottom: 3 }}>
                <span style={{ fontWeight: 700, color: STUDIO_TOKENS.brandPink, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Sparkles size={11} />
                  ¥{sc.priceCny.toFixed(0)} · {sc.userName}
                </span>
                <span className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
                  {formatDurationHms(Math.floor(sc.offsetSec))}
                </span>
              </div>
              <div style={{ fontSize: 11, color: STUDIO_TOKENS.textPrimary, lineHeight: 1.4, wordBreak: 'break-word' }}>
                {sc.message}
              </div>
            </div>
          ))}

          {guards.map((g, idx) => (
            <div
              key={`${g.timestamp}-${g.uid}-${idx}`}
              onClick={() => onSeek(Math.max(0, g.offsetSec))}
              style={{
                padding: '5px 8px',
                borderRadius: 6,
                backgroundColor: 'rgba(250, 173, 20, 0.10)',
                borderStyle: 'solid',
                borderWidth: 1,
                borderColor: 'rgba(250, 173, 20, 0.35)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              <span style={{ color: '#FAAD14', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Crown size={11} />
                {g.userName} 开通 {g.guardName}×{g.count}
              </span>
              <span className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary }}>
                {formatDurationHms(Math.floor(g.offsetSec))}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 实时弹幕滚动流 */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '8px 10px',
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        {recentDanmaku.length === 0 ? (
          <div
            style={{
              padding: '24px 10px',
              textAlign: 'center',
              fontSize: 11,
              color: STUDIO_TOKENS.textSecondary,
              lineHeight: 1.7,
            }}
          >
            <MessageSquare size={18} style={{ opacity: 0.45, marginBottom: 6 }} />
            <div>
              {isRecording
                ? '已连接 B 站弹幕服务器，新弹幕与 SC 将实时显示并每 10 秒自动保存至录制目录。'
                : '开始录制后将同步采集实时弹幕、醒目留言 (SC)、付费礼物与大航海，并落盘为 _danmaku.xml 与 _events.json。'}
            </div>
          </div>
        ) : (
          recentDanmaku.map((item, idx) => (
            <div
              key={`${item.timestamp}-${item.uid}-${idx}`}
              onClick={() => onSeek(Math.max(0, item.offsetSec))}
              style={{
                fontSize: 11,
                lineHeight: 1.45,
                padding: '3px 6px',
                borderRadius: 4,
                backgroundColor: 'rgba(255,255,255,0.02)',
                cursor: 'pointer',
                wordBreak: 'break-word',
              }}
              title="点击跳转至该弹幕时刻"
            >
              <span className="bc-tabular" style={{ fontSize: 10, color: STUDIO_TOKENS.textSecondary, marginRight: 5 }}>
                {formatDurationHms(Math.floor(item.offsetSec))}
              </span>
              <span style={{ color: STUDIO_TOKENS.brandCyan, marginRight: 5 }}>
                {item.userName}:
              </span>
              <span style={{ color: intColorToHex(item.color) }}>{item.text}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
