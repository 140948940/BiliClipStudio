import { useState } from 'react';
import { Button, Progress, Segmented, Tag } from 'antd';
import { Cpu, Mic, Radio, Scissors, Settings, Sparkles, UserCheck, UserRound } from 'lucide-react';
import { useAutoRecordMonitor } from '../hooks/useAutoRecordMonitor';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import { studioStyles } from '../theme/studioStyles';
import type { StudioMode } from '../types/project';
import { BiliLoginModal } from './BiliLoginModal';
import { StudioSettingsModal } from './StudioSettingsModal';

/** 48px 顶部专业导航栏：Logo、三大工作模式切换、B站登录状态与 AI/编码器硬件状态胶囊。 */
export function TopNavBar(): JSX.Element {
  useAutoRecordMonitor();
  const [loginOpen, setLoginOpen] = useState(false);
  const setSettingsModalOpen = useSettingsStore((s) => s.setSettingsModalOpen);
  const mode = useWorkspaceStore((s) => s.mode);
  const setMode = useWorkspaceStore((s) => s.setMode);
  const workerHealth = useWorkspaceStore((s) => s.workerHealth);
  const hardwareEncoder = useWorkspaceStore((s) => s.hardwareEncoder);
  const activeTask = useWorkspaceStore((s) => s.activeTask);
  const biliAuth = useWorkspaceStore((s) => s.biliAuth);
  const liveRooms = useWorkspaceStore((s) => s.liveRooms);
  const recordingRooms = liveRooms.filter((r) => r.status === 'recording');

  const encoderLabel = hardwareEncoder.replace('h264_', '').toUpperCase();
  const vramText =
    workerHealth.vramTotalMb > 0
      ? `VRAM ${(workerHealth.vramUsedMb / 1024).toFixed(1)} / ${(workerHealth.vramTotalMb / 1024).toFixed(1)} GB`
      : `Device: ${workerHealth.device.toUpperCase()}`;

  return (
    <header style={studioStyles.topBar} data-testid="top-nav-bar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div
          style={{
            width: 26,
            height: 26,
            borderRadius: 6,
            background: `linear-gradient(135deg, ${STUDIO_TOKENS.brandPink}, ${STUDIO_TOKENS.brandCyan})`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Scissors size={14} color="#0C0D10" strokeWidth={2.5} />
        </div>
        <span style={{ fontWeight: 700, fontSize: 14, letterSpacing: '-0.01em' }}>
          BiliClip Studio
        </span>
        <Tag
          style={{
            margin: 0,
            fontSize: 10,
            backgroundColor: STUDIO_TOKENS.brandPinkSoft,
            color: STUDIO_TOKENS.brandPink,
            borderColor: 'transparent',
          }}
        >
          ASS v4+
        </Tag>
      </div>

      <Segmented
        value={mode}
        onChange={(val) => {
          setMode(val as StudioMode);
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }}
        options={[
          {
            value: 'live-monitor',
            label: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Radio size={13} />
                直播监控切片台
              </span>
            ),
          },
          {
            value: 'subtitle-workbench',
            label: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Sparkles size={13} />
                AI 字幕与 Aegisub 工作台
              </span>
            ),
          },
          {
            value: 'voiceprint-library',
            label: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Mic size={13} />
                声纹模型库
              </span>
            ),
          },
        ]}
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {recordingRooms.length > 0 && mode !== 'live-monitor' && (
          <Button
            size="small"
            onClick={() => setMode('live-monitor')}
            data-testid="top-recording-pill"
            style={{
              borderColor: 'rgba(251, 114, 153, 0.55)',
              color: STUDIO_TOKENS.brandPink,
              backgroundColor: STUDIO_TOKENS.brandPinkSoft,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
            title="后台直播录制持续进行中，点击切回直播监控切片台"
          >
            <span className="bc-rec-dot" />
            <span>
              录制中 · {recordingRooms[0]?.anchorName}
              {recordingRooms.length > 1 ? ` +${recordingRooms.length - 1}` : ''}
            </span>
          </Button>
        )}

        {activeTask && !activeTask.done && (
          <div style={{ ...studioStyles.telemetryPill, minWidth: 180 }}>
            <span style={{ color: STUDIO_TOKENS.brandCyan, whiteSpace: 'nowrap' }}>
              {activeTask.stage}
            </span>
            <Progress
              percent={Math.round(activeTask.percent)}
              size="small"
              showInfo={false}
              strokeColor={STUDIO_TOKENS.brandCyan}
              trailColor={STUDIO_TOKENS.bgStage}
              style={{ width: 52, margin: 0 }}
            />
          </div>
        )}

        <Button
          size="small"
          icon={<Settings size={12} />}
          onClick={() => setSettingsModalOpen(true)}
          data-testid="open-settings-btn"
          title="配置全局录播目录、默认画质与压制质量"
        >
          设置
        </Button>

        <Button
          size="small"
          type={biliAuth.loggedIn ? 'default' : 'primary'}
          ghost={!biliAuth.loggedIn}
          icon={biliAuth.loggedIn ? <UserCheck size={12} /> : <UserRound size={12} />}
          onClick={() => setLoginOpen(true)}
          data-testid="bili-login-btn"
          title="登录 B 站账号以解锁原画 1080P/60fps 高清直播源"
        >
          {biliAuth.loggedIn ? `${biliAuth.uname ?? '已登录'} · 原画` : 'B站登录'}
        </Button>

        <div style={studioStyles.telemetryPill} title={workerHealth.endpoint}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              backgroundColor: workerHealth.ready
                ? STUDIO_TOKENS.statusSuccess
                : STUDIO_TOKENS.statusWarning,
            }}
          />
          <span>{workerHealth.ready ? 'AI Worker 就绪' : 'AI Worker 离线'}</span>
        </div>

        <div style={studioStyles.telemetryPill}>
          <Cpu size={12} color={STUDIO_TOKENS.brandCyan} />
          <span>{vramText}</span>
        </div>

        <div
          style={{
            ...studioStyles.telemetryPill,
            color: STUDIO_TOKENS.brandPink,
            borderColor: 'rgba(251, 114, 153, 0.35)',
          }}
        >
          {encoderLabel}
        </div>
      </div>

      <BiliLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <StudioSettingsModal />
    </header>
  );
}
