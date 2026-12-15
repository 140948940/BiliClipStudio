import { useEffect, useState } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { BottomDock } from './components/BottomDock';
import { LiveMonitorView } from './components/LiveMonitorView';
import { RightInspector } from './components/RightInspector';
import { SubtitleClipsSidebar } from './components/SubtitleClipsSidebar';
import { TopNavBar } from './components/TopNavBar';
import { VideoStage } from './components/VideoStage';
import { VoiceprintLibraryView } from './components/VoiceprintLibraryView';
import { triggerAutoRecordCheck } from './hooks/useAutoRecordMonitor';
import { useStudioShortcuts } from './hooks/useStudioShortcuts';
import { getTauriApiClient } from './services/tauriApi';
import { useWorkspaceStore } from './stores/useWorkspaceStore';
import { biliclipAntdTheme } from './theme/antdTheme';
import { studioStyles } from './theme/studioStyles';

/**
 * BiliClip Studio 固定 100vh 三视图分离桌面工作台外壳：
 * 1) 直播监控切片台（专注录播与无损切片 -> 送入字幕工作台）；
 * 2) AI 字幕与 Aegisub 工作台（专注直播切片/本地视频的 Qwen3-ASR 声纹字幕与硬压）；
 * 3) 声纹模型库（双模型配置与自定义干声 SQLite 注册）。
 */
export function App(): JSX.Element {
  useStudioShortcuts();

  const mode = useWorkspaceStore((s) => s.mode);
  const hasRecordingRoom = useWorkspaceStore((s) =>
    s.liveRooms.some((r) => r.status === 'recording'),
  );
  const [liveMounted, setLiveMounted] = useState(false);

  useEffect(() => {
    if (mode === 'live-monitor' || hasRecordingRoom) {
      setLiveMounted(true);
    }
  }, [mode, hasRecordingRoom]);

  useEffect(() => {
    const api = getTauriApiClient();
    let unlistenProgress: (() => void) | null = null;

    const hydrate = async (): Promise<void> => {
      const [
        fontsRes,
        healthRes,
        encoderRes,
        modelsRes,
        speakersRes,
        biliAuthRes,
        roomsRes,
        clipsRes,
      ] = await Promise.allSettled([
        api.listSystemFonts(),
        api.getAiWorkerHealth(),
        api.detectHardwareEncoder(),
        api.listVoiceprintModels(),
        api.listEnrolledSpeakers(),
        api.getBiliAuthStatus(),
        api.listLiveRooms(),
        api.listClips(),
      ]);

      const ws = useWorkspaceStore.getState();
      if (fontsRes.status === 'fulfilled') {
        ws.setSystemFonts(fontsRes.value);
      }
      if (healthRes.status === 'fulfilled') {
        ws.setWorkerHealth(healthRes.value);
      }
      if (encoderRes.status === 'fulfilled') {
        ws.setHardwareEncoder(encoderRes.value);
      }
      if (biliAuthRes.status === 'fulfilled') {
        ws.setBiliAuth(biliAuthRes.value);
      }
      if (roomsRes.status === 'fulfilled' && roomsRes.value.length > 0) {
        // 合并而非全量覆盖，避免覆盖刚启动时由自动检测抢先进入 recording 状态的房间卡片
        const existingMap = new Map(ws.liveRooms.map((r) => [r.roomId, r]));
        const merged = roomsRes.value.map((remote) => {
          const cur = existingMap.get(remote.roomId);
          if (
            cur &&
            (cur.status === 'recording' || cur.status === 'reconnecting') &&
            remote.status !== 'recording'
          ) {
            return cur;
          }
          return remote;
        });
        ws.setLiveRooms(merged);
        triggerAutoRecordCheck();
      }
      if (clipsRes.status === 'fulfilled' && clipsRes.value.length > 0) {
        ws.setClips(clipsRes.value);
      }
      if (modelsRes.status === 'fulfilled' && modelsRes.value.length > 0) {
        ws.setVoiceprintModels(modelsRes.value);
      }
      if (speakersRes.status === 'fulfilled') {
        ws.setEnrolledSpeakers(speakersRes.value);
      }

      try {
        unlistenProgress = await api.onTaskProgress((evt) => {
          useWorkspaceStore.getState().setActiveTask(evt.done ? null : evt);
        });
      } catch (err) {
        console.warn('注册任务进度监听失败:', err);
      }
    };

    let retryTimer: number | null = null;
    const pollAiReady = async (): Promise<void> => {
      if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
        return;
      }
      if (useWorkspaceStore.getState().workerHealth.ready) {
        return;
      }
      try {
        const health = await api.getAiWorkerHealth();
        const ws = useWorkspaceStore.getState();
        ws.setWorkerHealth(health);
        if (health.ready) {
          const [modelsRes, speakersRes] = await Promise.allSettled([
            api.listVoiceprintModels(),
            api.listEnrolledSpeakers(),
          ]);
          if (modelsRes.status === 'fulfilled' && modelsRes.value.length > 0) {
            ws.setVoiceprintModels(modelsRes.value);
          }
          if (speakersRes.status === 'fulfilled') {
            ws.setEnrolledSpeakers(speakersRes.value);
          }
          return;
        }
      } catch {
        retryTimer = window.setTimeout(() => {
          void pollAiReady();
        }, 2500);
        return;
      }
      retryTimer = window.setTimeout(() => {
        void pollAiReady();
      }, 2500);
    };

    void hydrate().then(() => {
      if (!useWorkspaceStore.getState().workerHealth.ready) {
        retryTimer = window.setTimeout(() => {
          void pollAiReady();
        }, 2000);
      }
    });
    return () => {
      unlistenProgress?.();
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, []);

  return (
    <ConfigProvider locale={zhCN} theme={biliclipAntdTheme}>
      <AntdApp>
        <div style={studioStyles.appShell}>
          <TopNavBar />

          {/* 一旦进入直播台或开启录制后保持常驻挂载，切换至其他 Tab 时不中断录制、HLS 缓冲与入出点状态 */}
          {liveMounted && (
            <div
              style={{
                display: mode === 'live-monitor' ? 'flex' : 'none',
                flex: 1,
                minHeight: 0,
              }}
            >
              <LiveMonitorView />
            </div>
          )}

          {mode === 'voiceprint-library' && <VoiceprintLibraryView />}

          {mode === 'subtitle-workbench' && (
            <>
              <main style={studioStyles.mainSplit}>
                <SubtitleClipsSidebar />
                <div style={studioStyles.centerStage}>
                  <VideoStage />
                </div>
                <RightInspector />
              </main>
              <BottomDock />
            </>
          )}
        </div>
      </AntdApp>
    </ConfigProvider>
  );
}
