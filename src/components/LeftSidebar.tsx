import { useEffect, useState } from 'react';
import { App as AntdApp, Button, Input, Select, Tag, Tooltip } from 'antd';
import { FolderOpen, Play, Plus, Radio, Square, Trash2, Wrench } from 'lucide-react';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import { formatDurationHms } from '../utils/timecode';

const RECORDING_QUALITY_OPTIONS = [
  { label: '原画 (最高码率)', value: 10000 },
  { label: '4K 超清', value: 20000 },
  { label: '蓝光 1080P', value: 400 },
  { label: '超清 720P', value: 250 },
  { label: '高清', value: 150 },
  { label: '流畅 (省流量)', value: 80 },
];

/** 直播监控切片台专属左栏（260px）：仅负责 B 站直播间订阅、录制画质/目录配置、启停与 FLV 修复状态监控。 */
export function LeftSidebar(): JSX.Element {
  const { message } = AntdApp.useApp();
  const [roomInput, setRoomInput] = useState('');
  const [subscribing, setSubscribing] = useState(false);

  const liveRooms = useWorkspaceStore((s) => s.liveRooms);
  const activeRoomId = useWorkspaceStore((s) => s.activeRoomId);
  const upsertLiveRoom = useWorkspaceStore((s) => s.upsertLiveRoom);
  const removeLiveRoom = useWorkspaceStore((s) => s.removeLiveRoom);
  const setActiveRoom = useWorkspaceStore((s) => s.setActiveRoom);
  const customRecordingDir = useSettingsStore((s) => s.customRecordingDir);
  const setCustomRecordingDir = useSettingsStore((s) => s.setCustomRecordingDir);
  const recordingQualityQn = useSettingsStore((s) => s.recordingQualityQn);
  const setRecordingQualityQn = useSettingsStore((s) => s.setRecordingQualityQn);

  useEffect(() => {
    let disposed = false;
    const syncRooms = async (): Promise<void> => {
      const remoteRooms = await getTauriApiClient().listLiveRooms();
      if (disposed || remoteRooms.length === 0) {
        return;
      }
      for (const room of remoteRooms) {
        upsertLiveRoom(room);
      }
    };
    void syncRooms();
    const timer = window.setInterval(() => {
      void syncRooms();
    }, 2000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [upsertLiveRoom]);

  const handleSubscribe = async (): Promise<void> => {
    const parsed = Number(roomInput.trim());
    if (!Number.isInteger(parsed) || parsed <= 0) {
      message.warning('请输入有效的 B 站数字直播间号');
      return;
    }
    setSubscribing(true);
    try {
      const card = await getTauriApiClient().subscribeLiveRoom(parsed);
      upsertLiveRoom(card);
      setActiveRoom(card.roomId);
      setRoomInput('');
      message.success(`已订阅直播间 #${card.roomId}`);
    } catch (err) {
      message.error(`订阅失败：${formatIpcError(err)}`);
    } finally {
      setSubscribing(false);
    }
  };

  const handleToggleRecording = async (
    roomId: number,
    anchorName: string,
    isRecording: boolean,
  ): Promise<void> => {
    try {
      const outputDir = customRecordingDir.trim();
      const updated = isRecording
        ? await getTauriApiClient().stopRecording(roomId)
        : await getTauriApiClient().startRecording({
            roomId,
            outputDir: outputDir ? `${outputDir}\\${anchorName}` : undefined,
            qn: recordingQualityQn,
          });
      upsertLiveRoom(updated);
      setActiveRoom(updated.roomId);
      if (!isRecording) {
        message.success(`已开启直播录制与时移预览，保存至：${updated.saveDir ?? '默认工作区'}`);
      } else {
        message.info(`已停止直播间 #${roomId} 录制`);
      }
    } catch (err) {
      message.error(`录制操作失败：${formatIpcError(err)}`);
    }
  };

  const handleDeleteRoom = async (roomId: number, anchorName: string): Promise<void> => {
    try {
      await getTauriApiClient().removeLiveRoom(roomId);
      removeLiveRoom(roomId);
      message.info(`已删除直播间「${anchorName}」(#${roomId})`);
    } catch (err) {
      message.error(`删除直播间失败：${formatIpcError(err)}`);
    }
  };

  return (
    <aside style={studioStyles.leftSidebar} data-testid="live-room-sidebar">
      <div style={studioStyles.sectionHeader}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Radio size={12} color={STUDIO_TOKENS.brandPink} />
          直播间订阅监控
        </span>
        <span className="bc-tabular">{liveRooms.length}</span>
      </div>

      <div style={{ padding: '10px 10px 6px', display: 'flex', gap: 6 }}>
        <Input
          size="small"
          placeholder="输入 B站直播间号（如 7777）"
          value={roomInput}
          onChange={(e) => setRoomInput(e.target.value)}
          onPressEnter={() => void handleSubscribe()}
          data-testid="room-id-input"
        />
        <Button
          size="small"
          type="primary"
          icon={<Plus size={12} />}
          loading={subscribing}
          onClick={() => void handleSubscribe()}
          data-testid="subscribe-room-btn"
        >
          订阅
        </Button>
      </div>

      <div style={{ padding: '0 10px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <Input
          size="small"
          prefix={<FolderOpen size={11} color={STUDIO_TOKENS.brandCyan} />}
          placeholder="录制目录（留空存默认目录）"
          value={customRecordingDir}
          onChange={(e) => setCustomRecordingDir(e.target.value)}
          data-testid="recording-dir-input"
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, flexShrink: 0 }}>
            录制画质
          </span>
          <Select
            size="small"
            style={{ flex: 1 }}
            value={recordingQualityQn}
            options={RECORDING_QUALITY_OPTIONS}
            onChange={setRecordingQualityQn}
            data-testid="recording-quality-select"
          />
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 10px 10px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {liveRooms.length === 0 && (
            <div style={{ padding: '20px 10px', textAlign: 'center', fontSize: 11, color: STUDIO_TOKENS.textSecondary, lineHeight: 1.6 }}>
              暂无订阅直播间，请在上方输入 B 站房间号并点击「订阅」。
            </div>
          )}
          {liveRooms.map((room) => {
            const isRec = room.status === 'recording';
            const isSelected = room.roomId === activeRoomId;
            return (
              <div
                key={room.roomId}
                data-testid={`live-room-card-${room.roomId}`}
                onClick={() => setActiveRoom(room.roomId)}
                style={{
                  padding: 10,
                  borderRadius: 6,
                  backgroundColor: STUDIO_TOKENS.bgContainer,
                  borderStyle: 'solid',
                  borderWidth: 1,
                  borderColor: isSelected ? STUDIO_TOKENS.brandCyan : STUDIO_TOKENS.borderSubtle,
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                  <span style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {room.anchorName}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {isRec ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 700, color: STUDIO_TOKENS.brandPink }}>
                        <span className="bc-rec-dot" />
                        REC
                      </span>
                    ) : (
                      <Tag style={{ margin: 0, fontSize: 10 }}>{room.status.toUpperCase()}</Tag>
                    )}
                    <Tooltip title="删除直播间">
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<Trash2 size={11} />}
                        data-testid={`delete-room-btn-${room.roomId}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteRoom(room.roomId, room.anchorName);
                        }}
                        style={{ width: 20, height: 20, padding: 0 }}
                      />
                    </Tooltip>
                  </div>
                </div>

                <div
                  style={{
                    fontSize: 11,
                    color: STUDIO_TOKENS.textSecondary,
                    marginBottom: 6,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  #{room.roomId} · {room.title}
                </div>

                <div
                  className="bc-tabular"
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10,
                    color: STUDIO_TOKENS.textSecondary,
                    marginBottom: 8,
                  }}
                >
                  <span>{room.bitrateKbps} kbps</span>
                  <span>{formatDurationHms(room.durationSec)}</span>
                  <span
                    title="FLV 时间戳修复次数"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      color: STUDIO_TOKENS.statusWarning,
                    }}
                  >
                    <Wrench size={10} />
                    {room.repairedTimestampCount}
                  </span>
                </div>

                <Button
                  size="small"
                  block
                  type={isRec ? 'default' : 'primary'}
                  icon={isRec ? <Square size={11} /> : <Play size={11} />}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleToggleRecording(room.roomId, room.anchorName, isRec);
                  }}
                >
                  {isRec ? '停止录制' : '开始录制并开启时移'}
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
