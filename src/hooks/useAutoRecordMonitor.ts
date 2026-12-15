import { useEffect, useRef } from 'react';
import { App as AntdApp } from 'antd';
import { getTauriApiClient } from '../services/tauriApi';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';

/** 记录用户手动停止录制的房间（对应 BililiveRecorder `AutoRecordForThisSession = false`）。 */
const manuallyStoppedRooms = new Set<number>();

/** 记录因加密房间/磁盘满/上游异常导致启动失败的房间冷却截止时间戳（ms），避免死循环刷接口。 */
const roomFailureCooldownUntil = new Map<number, number>();

/** 外部主动唤醒一次自动检测（如订阅新房间或工作区完成首次加载）的回调集合。 */
const checkTriggerListeners = new Set<() => void>();

/** 标记指定直播间由用户手动停止（当前场次不再自动重录，待下播再开播或重新开启后恢复）。 */
export function markRoomManuallyStopped(roomId: number): void {
  manuallyStoppedRooms.add(roomId);
}

/** 清除指定直播间的手动停止标记与失败冷却（恢复自动开播录制）。 */
export function clearRoomManuallyStopped(roomId: number): void {
  manuallyStoppedRooms.delete(roomId);
  roomFailureCooldownUntil.delete(roomId);
}

/** 清空全部手动停止标记与失败冷却（用于用户重新开启自动录制或测试重置）。 */
export function resetManuallyStoppedRooms(): void {
  manuallyStoppedRooms.clear();
  roomFailureCooldownUntil.clear();
}

/** 立即请求执行一次开播检测与自动录制（例如刚订阅新房间或首次启动加载完成后）。 */
export function triggerAutoRecordCheck(): void {
  for (const listener of checkTriggerListeners) {
    listener();
  }
}

/**
 * 全局后台自动检测开播并录制 Hook（对标 BililiveRecorder `Room.cs` 生命周期）：
 * 1. 刚打开软件或刚开启开关时**立即**主动调用后端 `refreshLiveRoomsStatus()`，不等待前端 `liveRooms` 异步加载完成；
 * 2. 新订阅直播间时立即触发一次检测；
 * 3. 若用户手动停止某场直播，标记 `manuallyStoppedRooms`，待该房间下播 (`offline`) 后自动重置，下次开播继续自动录；
 * 4. 若某房间启动失败（如加密房间 / 磁盘满 / 瞬时限流），按冷却退避避免高频重复请求。
 */
export function useAutoRecordMonitor(): void {
  const { message } = AntdApp.useApp();
  const autoRecordOnLive = useSettingsStore((s) => s.autoRecordOnLive);
  const pollIntervalSec = useSettingsStore((s) => s.autoRecordPollIntervalSec);
  const runningTickRef = useRef(false);
  const pendingRecheckRef = useRef(false);
  const startingRoomsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    if (!autoRecordOnLive) {
      return;
    }
    resetManuallyStoppedRooms();
    let disposed = false;

    const runCheckTick = async (): Promise<void> => {
      if (disposed) {
        return;
      }
      if (runningTickRef.current) {
        // 若轮询进行中收到新触发（如刚订阅新房间），记录待补充执行一次，避免漏检
        pendingRecheckRef.current = true;
        return;
      }
      runningTickRef.current = true;
      try {
        const api = getTauriApiClient();
        // 直接向后端拉取所有已持久化房间的实时开播状态，避免刚打开软件时前端尚未 hydrate 完 liveRooms 导致跳过首次检测
        const refreshed = await api.refreshLiveRoomsStatus();
        if (disposed || refreshed.length === 0) {
          return;
        }
        const settings = useSettingsStore.getState();
        const outputDir = settings.customRecordingDir
          .trim()
          .replace(/^["']|["']$/g, '')
          .replace(/[\\/]+$/, '');

        for (const room of refreshed) {
          if (disposed) {
            return;
          }
          useWorkspaceStore.getState().upsertLiveRoom(room);

          // 主播下播后自动重置本场手动停止标记与瞬时失败冷却，待下次开播恢复自动录制
          if (room.status === 'offline') {
            manuallyStoppedRooms.delete(room.roomId);
            roomFailureCooldownUntil.delete(room.roomId);
            continue;
          }

          const now = Date.now();
          const cooldownUntil = roomFailureCooldownUntil.get(room.roomId) ?? 0;
          if (now < cooldownUntil) {
            continue;
          }

          if (
            room.status === 'live' &&
            !room.recordingTaskId &&
            !manuallyStoppedRooms.has(room.roomId) &&
            !startingRoomsRef.current.has(room.roomId)
          ) {
            startingRoomsRef.current.add(room.roomId);
            try {
              const started = await api.startRecording({
                roomId: room.roomId,
                outputDir: outputDir || undefined,
                qn: settings.recordingQualityQn,
              });
              if (!disposed) {
                roomFailureCooldownUntil.delete(room.roomId);
                useWorkspaceStore.getState().upsertLiveRoom(started);
                message.success(
                  `检测到「${started.anchorName}」(#${started.roomId}) 已开播，已自动开始录制`,
                );
              }
            } catch (err) {
              const errText = err instanceof Error ? err.message : JSON.stringify(err);
              // 加密房间或磁盘空间已满设长冷却（10 分钟），普通网络抖动设 60 秒冷却
              const isFatal =
                errText.includes('ROOM_ENCRYPTED') ||
                errText.includes('DISK_FULL') ||
                errText.includes('加密') ||
                errText.includes('磁盘');
              roomFailureCooldownUntil.set(room.roomId, Date.now() + (isFatal ? 600_000 : 60_000));
              console.warn(`自动开播录制 #${room.roomId} 失败:`, err);
            } finally {
              startingRoomsRef.current.delete(room.roomId);
            }
          }
        }
      } catch (err) {
        console.warn('自动检测直播开播状态轮询失败:', err);
      } finally {
        runningTickRef.current = false;
        if (!disposed && pendingRecheckRef.current) {
          pendingRecheckRef.current = false;
          void runCheckTick();
        }
      }
    };

    const onTrigger = (): void => {
      void runCheckTick();
    };
    checkTriggerListeners.add(onTrigger);

    // 刚打开软件或刚开启开关时立即执行首次开播检测
    void runCheckTick();

    const intervalMs = Math.max(10, Math.min(300, pollIntervalSec)) * 1000;
    const timer = window.setInterval(() => {
      void runCheckTick();
    }, intervalMs);

    return () => {
      disposed = true;
      checkTriggerListeners.delete(onTrigger);
      window.clearInterval(timer);
    };
  }, [autoRecordOnLive, pollIntervalSec, message]);
}
