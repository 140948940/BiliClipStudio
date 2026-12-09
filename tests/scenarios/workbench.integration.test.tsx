import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { defineCase } from '../../scripts/scenario/define-case';
import { writeScenarioSuiteReport } from '../../scripts/scenario/scenario-reporter';
import { App } from '../../src/App';
import { setJassubSyncListener } from '../../src/hooks/useJassubSync';
import {
  getTauriApiClient,
  resetTauriApiClient,
  setTauriApiClient,
} from '../../src/services/tauriApi';
import { usePlaybackStore } from '../../src/stores/usePlaybackStore';
import { useSubtitleStore } from '../../src/stores/useSubtitleStore';
import { useWorkspaceStore } from '../../src/stores/useWorkspaceStore';
import { DEFAULT_ASOUL_MODEL_PACK, DEFAULT_ASOUL_STYLES } from '../../src/utils/presetConfig';
import { clearPersistedStyles, loadPersistedStyles } from '../../src/utils/stylePersistence';
import * as emptySeed from '../../src/utils/emptySeed';
import {
  INITIAL_ASS_DOCUMENT as DEMO_ASS_DOCUMENT,
  INITIAL_CLIPS as DEMO_CLIPS,
  INITIAL_LIVE_ROOMS as DEMO_LIVE_ROOMS,
} from '../fixtures/demoSeed';
import { serializeAss } from '../../src/utils/assSerializer';

beforeAll(() => {
  // 遵循 04-pitfalls：在 jsdom 中补齐 matchMedia、ResizeObserver 与 Canvas 2D Context Stub
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

  class ResizeObserverStub {
    observe(): void {
      // noop
    }
    unobserve(): void {
      // noop
    }
    disconnect(): void {
      // noop
    }
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

  HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

describe('桌面三栏工作台、JASSUB 实时预览同步与 FLOW-BILICLIP-003 集成测试', () => {
  let syncedAssHistory: string[] = [];

  beforeEach(() => {
    syncedAssHistory = [];
    clearPersistedStyles();
    // 验证生产/纯净环境种子严格零测试数据，并在集成测试用例内显式注入夹具数据
    expect(emptySeed.INITIAL_LIVE_ROOMS.length).toBe(0);
    expect(emptySeed.INITIAL_CLIPS.length).toBe(0);
    expect(emptySeed.INITIAL_ASS_DOCUMENT.lines.length).toBe(0);
    expect(emptySeed.INITIAL_ASS_DOCUMENT.styles.length).toBeGreaterThanOrEqual(8);

    useSubtitleStore.getState().loadDocument(DEMO_ASS_DOCUMENT);
    useSubtitleStore.getState().selectLine('line-0002');
    useWorkspaceStore.setState({
      mode: 'subtitle-workbench',
      liveRooms: DEMO_LIVE_ROOMS,
      clips: DEMO_CLIPS,
      activeRoomId: DEMO_LIVE_ROOMS[0]?.roomId ?? null,
      activeClipId: DEMO_CLIPS[0]?.clipId ?? null,
      voiceprintModels: [DEFAULT_ASOUL_MODEL_PACK],
      activeModelId: 'preset_asoul',
      aiGeneratingClipId: null,
      activeTask: null,
    });
    usePlaybackStore.getState().setMediaMetrics(30, 60);
    usePlaybackStore.getState().setCurrentTime(7.4);

    setJassubSyncListener((assText) => {
      syncedAssHistory.push(assText);
    });

    setTauriApiClient({
      listSystemFonts: async () => [
        {
          familyName: '文悦新青年体 简体 (需授权) W8',
          fileName: 'WenYue_XinQingNianTi_J-W8.otf',
          url: 'http://127.0.0.1:18420/fonts/WenYue_XinQingNianTi_J-W8.otf',
        },
        { familyName: 'Microsoft YaHei', fileName: 'msyh.ttc', url: '/fonts/msyh.ttc' },
      ],
      listVoiceprintModels: async () => [DEFAULT_ASOUL_MODEL_PACK],
      listEnrolledSpeakers: async () => [],
      detectHardwareEncoder: async () => 'h264_nvenc',
      pickDirectory: async () => 'E:\\LiveRecords',
      getRoomLiveEvents: async (roomId: number) => ({
        roomId,
        danmakuXmlPath: `E:\\LiveRecords\\乃琳Queen_danmaku.xml`,
        eventsJsonPath: `E:\\LiveRecords\\乃琳Queen_events.json`,
        danmakuCount: 1,
        superChatCount: 1,
        giftCount: 2,
        guardCount: 1,
        recentDanmaku: [
          {
            offsetSec: 12,
            timestamp: 1733558405,
            uid: 10086,
            userName: '奶淇琳A',
            color: 16777215,
            text: '这首太绝了',
          },
        ],
        superChats: [
          {
            offsetSec: 25,
            timestamp: 1733558410,
            uid: 202601,
            userName: '超级奶淇琳',
            priceCny: 50,
            durationSec: 120,
            backgroundColor: '#FB7299',
            message: '加油乃琳！',
          },
        ],
        guards: [
          {
            offsetSec: 45,
            timestamp: 1733558430,
            uid: 404,
            userName: '新舰长',
            guardLevel: 3,
            guardName: '舰长',
            count: 1,
            priceCny: 198,
          },
        ],
      }),
      subscribeLiveRoom: async (roomId: number) => ({
        roomId,
        anchorName: `集成测试主播 #${roomId}`,
        title: '实测直播间',
        status: 'recording',
        bitrateKbps: 6500,
        durationSec: 120,
        repairedTimestampCount: 1,
        segmentCount: 1,
        timeshiftHlsUrl: `http://127.0.0.1:18420/hls/${roomId}/index.m3u8`,
        recordingTaskId: `rec-${roomId}`,
        saveDir: `biliclip-recordings/recordings/${roomId}`,
        flvPath: `biliclip-recordings/recordings/${roomId}/room_${roomId}_part001.flv`,
        danmakuDensity: [{ offsetSec: 0, count: 12, intensity: 1.0 }],
      }),
      runAiSubtitlePipeline: async (req) => {
        const doc = {
          title: `AI_${req.clipId}`,
          playResX: req.videoWidth,
          playResY: req.videoHeight,
          scriptInfoExtras: { ScaledBorderAndShadow: 'yes' },
          styles: DEFAULT_ASOUL_STYLES,
          lines: [
            {
              id: 'ai-line-1',
              layer: 0,
              startSec: 2.0,
              endSec: 6.0,
              styleName: '向晚',
              speakerId: 'ava',
              speakerLabel: '向晚',
              confidence: 0.95,
              isOverlap: false,
              rawAssTags: '{\\fad(100,100)}',
              text: 'AI 四阶段识别生成的新字幕',
              words: [{ word: 'AI', startSec: 2.0, endSec: 2.5 }],
            },
          ],
        };
        return {
          document: doc,
          assText: serializeAss(doc, { withBom: true }),
          vocalTrackPath: 'tmp/vocals.wav',
          elapsedMs: 88,
          modelId: req.modelId,
        };
      },
    });
  });

  afterEach(() => {
    cleanup();
    setJassubSyncListener(null);
    resetTauriApiClient();
  });

  afterAll(() => {
    writeScenarioSuiteReport('frontend-integration');
  });

  it(
    'SCN-UI-001: 修改说话人样式与九宫格对齐即时同步 JASSUB，原始 ASS 标签编辑支持 Undo',
    defineCase({
      scenarioId: 'SCN-UI-001',
      caseKey: 'workbench-style-sync-and-raw-tags',
      kind: 'behavior',
      run: async (ctx) => {
        render(<App />);
        const initialCount = syncedAssHistory.length;

        await ctx.checkpoint('style-change-triggers-jassub-settrack', async () => {
          // 验证真字体 @font-face 自动注入、字幕叠层无背景底框且正确引用带括号字体名
          await waitFor(() => {
            const fontStyleEl = document.getElementById('biliclip-dynamic-ass-fonts');
            expect(fontStyleEl?.textContent).toContain('文悦新青年体 简体 (需授权) W8');
            expect(fontStyleEl?.textContent).toContain('WenYue_XinQingNianTi_J-W8.otf');
          });
          const previewSpan = screen.getByTestId('preview-sub-line-0002').querySelector('span');
          expect(previewSpan?.style.backgroundColor).toBe('');
          expect(previewSpan?.style.fontFamily).toContain('文悦新青年体 简体 (需授权) W8');

          // 点击向晚的屏幕九宫格顶部居中按钮（8），验证样式修改自动持久化保存
          const align8Btn = screen.getByTestId('align-ava-8');
          fireEvent.click(align8Btn);

          await waitFor(() => {
            expect(syncedAssHistory.length).toBeGreaterThan(initialCount);
          });
          const savedAfterEdit = loadPersistedStyles();
          expect(savedAfterEdit?.find((s) => s.name === '向晚')?.alignment).toBe(8);

          // 验证新增自定义说话人样式、自动保存及删除能力
          fireEvent.click(screen.getByTestId('open-add-style-btn'));
          fireEvent.change(screen.getByTestId('new-style-name-input'), {
            target: { value: '特邀嘉宾' },
          });
          fireEvent.click(screen.getByTestId('confirm-add-style-btn'));
          await waitFor(() => {
            expect(useSubtitleStore.getState().document.styles.some((s) => s.name === '特邀嘉宾')).toBe(
              true,
            );
            expect(loadPersistedStyles()?.some((s) => s.name === '特邀嘉宾')).toBe(true);
          });
          fireEvent.click(screen.getByTestId('delete-style-btn-特邀嘉宾'));
          await waitFor(() => {
            expect(useSubtitleStore.getState().document.styles.some((s) => s.name === '特邀嘉宾')).toBe(
              false,
            );
            expect(loadPersistedStyles()?.some((s) => s.name === '特邀嘉宾')).toBe(false);
          });
          const latestAss = syncedAssHistory[syncedAssHistory.length - 1] ?? '';
          expect(latestAss).toContain(
            'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1',
          );
          expect(latestAss).toContain(
            'Style: 向晚,文悦新青年体 简体 (需授权) W8,48,&H00E2C89A,&H000000FF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,2,2,8,10,10,10,1',
          );
          expect(latestAss).toContain(
            'Style: A-SOUL-歌词,锐字潮牌真言简2.0免费 细体,48,&H006E96FC,&H000000FF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,2,2,1,20,10,20,1',
          );
          expect(latestAss).toContain(
            'Style: 贝拉-歌词,锐字潮牌真言简2.0免费 细体,48,&H00747DDB,&H000000FF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,2,2,1,20,10,20,1',
          );
        });

        await ctx.checkpoint('raw-ass-tags-edit-and-undo', async () => {
          const rawInput = screen.getByTestId('raw-ass-tags-input') as HTMLInputElement;
          const originalTags = rawInput.value;
          fireEvent.change(rawInput, {
            target: { value: '{\\an8\\pos(960,140)\\fad(180,180)}' },
          });

          await waitFor(() => {
            const latestAss = syncedAssHistory[syncedAssHistory.length - 1] ?? '';
            expect(latestAss).toContain('{\\an8\\pos(960,140)\\fad(180,180)}');
          });

          // 触发撤销按钮，验证原始 ASS 标签恢复
          fireEvent.click(screen.getByTestId('undo-btn'));
          await waitFor(() => {
            expect((screen.getByTestId('raw-ass-tags-input') as HTMLInputElement).value).toBe(
              originalTags,
            );
          });
        });
      },
    }),
  );

  it(
    'SCN-UI-002: Aegisub 表格文本编辑与时间轴边界微调实时同步',
    defineCase({
      scenarioId: 'SCN-UI-002',
      caseKey: 'aegisub-grid-and-timeline-sync',
      kind: 'behavior',
      run: async (ctx) => {
        render(<App />);

        await ctx.checkpoint('table-text-edit-synced', async () => {
          const textInput = screen.getByTestId('subtitle-text-input-line-0002') as HTMLInputElement;
          fireEvent.change(textInput, { target: { value: '精修后的向晚台词内容' } });

          await waitFor(() => {
            const latestAss = syncedAssHistory[syncedAssHistory.length - 1] ?? '';
            expect(latestAss).toContain('精修后的向晚台词内容');
          });

          // 批量将识别出来的「说话人1」(2 条) 一次性修改为「乃琳」，再验证「全选」把全部说话人统一改为「乃琳」
          fireEvent.click(screen.getByTestId('batch-reassign-btn'));
          await waitFor(() => {
            const linesAfter = useSubtitleStore.getState().document.lines;
            const eileenLines = linesAfter.filter((l) => l.speakerLabel === '乃琳' && l.styleName === '乃琳');
            expect(eileenLines.length).toBeGreaterThanOrEqual(2);
            const latestAss = syncedAssHistory[syncedAssHistory.length - 1] ?? '';
            expect(latestAss).toContain(',乃琳,乃琳,0,0,0,,弹幕都在刷高能预警');
          });
          fireEvent.click(screen.getByTestId('batch-select-all-speakers-btn'));
          fireEvent.click(screen.getByTestId('batch-reassign-btn'));
          await waitFor(() => {
            const allLines = useSubtitleStore.getState().document.lines;
            expect(allLines.length).toBeGreaterThan(0);
            expect(allLines.every((l) => l.styleName === '乃琳')).toBe(true);
          });

          // 验证字幕正文普通批量替换 + 正则表达式批量替换（支持捕获组）
          fireEvent.change(screen.getByTestId('batch-text-find-input'), {
            target: { value: '高能预警' },
          });
          fireEvent.change(screen.getByTestId('batch-text-replace-input'), {
            target: { value: '名场面警告' },
          });
          fireEvent.click(screen.getByTestId('batch-text-replace-btn'));
          await waitFor(() => {
            expect(
              useSubtitleStore.getState().document.lines.some((l) => l.text.includes('名场面警告')),
            ).toBe(true);
          });

          fireEvent.click(screen.getByTestId('batch-text-regex-toggle'));
          fireEvent.change(screen.getByTestId('batch-text-find-input'), {
            target: { value: '(名场面)警告' },
          });
          fireEvent.change(screen.getByTestId('batch-text-replace-input'), {
            target: { value: '【$1】' },
          });
          fireEvent.click(screen.getByTestId('batch-text-replace-btn'));
          await waitFor(() => {
            expect(
              useSubtitleStore.getState().document.lines.some((l) => l.text.includes('【名场面】')),
            ).toBe(true);
          });
        });

        await ctx.checkpoint('timeline-boundary-trim-synced', async () => {
          const beforeLine = useSubtitleStore
            .getState()
            .document.lines.find((l) => l.id === 'line-0002');
          expect(beforeLine).toBeDefined();
          const beforeStart = beforeLine?.startSec ?? 0;
          const beforeEnd = beforeLine?.endSec ?? 0;

          fireEvent.click(screen.getByTestId('trim-start-minus-btn'));
          fireEvent.click(screen.getByTestId('trim-end-plus-btn'));

          const afterLine = useSubtitleStore
            .getState()
            .document.lines.find((l) => l.id === 'line-0002');
          expect(afterLine).toBeDefined();
          expect(afterLine?.startSec).toBeCloseTo(beforeStart - 0.5, 2);
          expect(afterLine?.endSec).toBeCloseTo(beforeEnd + 0.5, 2);
          expect((afterLine?.endSec ?? 0) > (afterLine?.startSec ?? 0)).toBe(true);
        });
      },
    }),
  );

  it(
    'SCN-ENG-001 & FLOW-BILICLIP-003: 直播监控切片 -> 送入字幕工作台 / 导入本地视频 -> 一键 AI 字幕 -> 样式同步与 ASS 导出闭环',
    defineCase({
      scenarioId: 'SCN-ENG-001',
      caseKey: 'frontend-contract-and-facade-gate',
      kind: 'engineering',
      flowIds: ['FLOW-BILICLIP-003'],
      run: async (ctx) => {
        render(<App />);

        await ctx.checkpoint('single-contract-and-facade-verified', async () => {
          // 1. 切换至独立「直播监控切片台」，验证直播与字幕界面物理分离
          act(() => {
            useWorkspaceStore.getState().setMode('live-monitor');
          });
          await waitFor(() => {
            expect(screen.getByTestId('live-monitor-view')).toBeDefined();
          });
          expect(screen.queryByTestId('right-inspector')).toBeNull();

          // 2. 在直播监控台订阅房间 7777 并执行秒级无损切片 -> 送入字幕工作台
          fireEvent.change(screen.getByTestId('room-id-input'), { target: { value: '7777' } });
          fireEvent.click(screen.getByTestId('subscribe-room-btn'));
          await waitFor(() => {
            expect(useWorkspaceStore.getState().liveRooms.some((r) => r.roomId === 7777)).toBe(
              true,
            );
          });

          // 验证在直播 <video> / <InputNumber> / 顶部 <Segmented> radio 聚焦状态下，快捷键 I / O / ← 均稳定生效
          const liveVideo = screen.getByTestId('live-hls-video') as HTMLVideoElement;
          const clipInInput = screen.getByTestId('clip-in-input') as HTMLInputElement;
          const clipOutInput = screen.getByTestId('clip-out-input') as HTMLInputElement;
          const segmentedRadio = document.querySelector<HTMLInputElement>(
            '.ant-segmented-item-input',
          );
          liveVideo.currentTime = 18.4;
          fireEvent.keyDown(segmentedRadio ?? liveVideo, { key: 'i', code: 'KeyI' });
          await waitFor(() => {
            expect(clipInInput.value).toBe('18.4');
          });
          liveVideo.currentTime = 26.8;
          clipOutInput.focus();
          fireEvent.keyDown(clipOutInput, { key: 'o', code: 'KeyO' });
          await waitFor(() => {
            expect(clipOutInput.value).toBe('26.8');
          });
          fireEvent.keyDown(liveVideo, { key: 'ArrowLeft', code: 'ArrowLeft' });
          expect(liveVideo.currentTime).toBeCloseTo(24.8, 1);

          fireEvent.click(screen.getByTestId('live-export-lossless-btn'));
          await waitFor(() => {
            expect(useWorkspaceStore.getState().clips.length).toBeGreaterThan(2);
          });
          const latestClip = useWorkspaceStore.getState().clips[0];
          expect(latestClip?.title).toContain('集成测试主播 #7777');
          const latestClipId = latestClip?.clipId ?? '';

          // 验证独立的全局设置弹窗：配置公共录播目录并同步更新
          fireEvent.click(screen.getByTestId('open-settings-btn'));
          await waitFor(() => {
            expect(screen.getByTestId('studio-settings-modal')).toBeDefined();
          });
          fireEvent.click(screen.getByTestId('pick-recording-dir-btn'));
          await waitFor(() => {
            const input = screen.getByTestId('recording-dir-input') as HTMLInputElement;
            expect(input.value).toBe('E:\\LiveRecords');
          });
          fireEvent.click(screen.getByTestId('close-settings-btn'));

          // 验证实时弹幕/SC 面板切换展示与切片列表删除功能
          fireEvent.click(screen.getByTestId('live-events-tab-btn'));
          await waitFor(() => {
            expect(screen.getByTestId('live-events-panel')).toBeDefined();
            expect(screen.getByTestId('live-sc-item-0').textContent).toContain('超级奶淇琳');
            expect(screen.getByTestId('live-sc-item-0').textContent).toContain('加油乃琳！');
          });
          fireEvent.click(screen.getByTestId('live-clips-tab-btn'));
          await waitFor(() => {
            expect(screen.getByTestId(`send-to-subtitle-${latestClipId}`)).toBeDefined();
          });
          const deletableClip = useWorkspaceStore
            .getState()
            .clips.find((c) => c.roomId !== null && c.clipId !== latestClipId);
          expect(deletableClip).toBeDefined();
          fireEvent.click(screen.getByTestId(`delete-clip-btn-${deletableClip?.clipId ?? ''}`));
          await waitFor(() => {
            expect(
              useWorkspaceStore.getState().clips.some((c) => c.clipId === deletableClip?.clipId),
            ).toBe(false);
          });

          // 验证直播间卡片支持删除操作
          fireEvent.click(screen.getByTestId('delete-room-btn-7777'));
          await waitFor(() => {
            expect(useWorkspaceStore.getState().liveRooms.some((r) => r.roomId === 7777)).toBe(
              false,
            );
          });

          fireEvent.click(screen.getByTestId(`send-to-subtitle-${latestClipId}`));

          // 3. 已自动切换至「AI 字幕与 Aegisub 工作台」，验证选择本地视频按钮与 B 站登录入口
          await waitFor(() => {
            expect(screen.getByTestId('subtitle-clips-sidebar')).toBeDefined();
          });
          expect(screen.getByTestId('pick-local-video-btn')).toBeDefined();
          expect(screen.getByTestId('bili-login-btn')).toBeDefined();

          fireEvent.change(screen.getByTestId('local-video-path-input'), {
            target: { value: 'F:\\A-SOUL录播\\字母视频合成文件夹\\那可是金币哎.mp4' },
          });
          fireEvent.click(screen.getByTestId('import-local-video-btn'));
          await waitFor(() => {
            expect(
              useWorkspaceStore.getState().clips.some((c) => c.title === '那可是金币哎' && c.roomId === null),
            ).toBe(true);
          });

          // 4. 验证全局 AI 生成互斥锁：任意视频生成中时，所有视频的生成按钮均禁用且显示「AI字幕生成中...」
          act(() => {
            useWorkspaceStore.getState().setAiGeneratingClipId('other-clip-lock');
          });
          await waitFor(() => {
            const btn = screen.getByTestId('run-ai-subtitles-btn') as HTMLButtonElement;
            expect(btn.disabled).toBe(true);
            expect(btn.textContent).toContain('AI字幕生成中');
          });
          act(() => {
            useWorkspaceStore.getState().setAiGeneratingClipId(null);
          });

          // 5. 点击一键 AI 生成字幕，验证后端契约回填至工作台与 JASSUB
          fireEvent.click(screen.getByTestId('run-ai-subtitles-btn'));
          await waitFor(() => {
            expect(useSubtitleStore.getState().document.lines[0]?.id).toBe('ai-line-1');
          });

          // 5. 修改向晚样式主色并验证最终 UTF-8 BOM ASS 含新颜色与 AI 文本
          fireEvent.change(screen.getByTestId('style-primary-ava'), {
            target: { value: '#00AEEC' },
          });
          await waitFor(() => {
            const latestAss = syncedAssHistory[syncedAssHistory.length - 1] ?? '';
            expect(latestAss.startsWith('\uFEFF[Script Info]')).toBe(true);
            expect(latestAss).toContain('&H00ECAE00');
            expect(latestAss).toContain('AI 四阶段识别生成的新字幕');
          });

          // 6. 校验唯一 IPC 门面探测编码器契约
          const encoder = await getTauriApiClient().detectHardwareEncoder();
          expect(encoder).toBe('h264_nvenc');
        });

        ctx.recordFlow('FLOW-BILICLIP-003');
      },
    }),
  );
});
