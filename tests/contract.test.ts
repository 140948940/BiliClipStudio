import { describe, expect, it } from 'vitest';
import { getTauriApiClient, resetTauriApiClient, setTauriApiClient } from '../src/services/tauriApi';
import type { AssDocument, VoiceprintModelPack } from '../src/types/project';

describe('Phase 1 单一契约与 IPC 门面基线检查', () => {
  it('支持通过 setTauriApiClient / resetTauriApiClient 注入与重置确定性 Stub', async () => {
    setTauriApiClient({
      getLocalServerUrl: async () => 'http://127.0.0.1:19999',
    });
    expect(await getTauriApiClient().getLocalServerUrl()).toBe('http://127.0.0.1:19999');
    resetTauriApiClient();
    expect(await getTauriApiClient().getLocalServerUrl()).toBe('http://127.0.0.1:18420');
  });

  it('AssDocument 与 VoiceprintModelPack 契约 JSON 往返无损', () => {
    const samplePack: VoiceprintModelPack = {
      modelId: 'preset_asoul',
      displayName: '预置：A-SOUL 声纹模型 (BV15g1xzhERi)',
      version: '1.0.0',
      sourceRef: 'BV15g1xzhERi',
      weightsFile: 'model.onnx',
      weightsReady: false,
      inferenceMode: 'embedding',
      sampleRate: 16000,
      featureDim: 80,
      threshold: 0.72,
      isBuiltin: true,
      manifestValid: true,
      members: [
        {
          speakerId: 'ava',
          displayName: '向晚',
          accentColorHex: '#9AC8E2',
          defaultStyleName: 'Ava_Main',
          defaultAlignment: 2,
        },
      ],
    };
    const sampleDoc: AssDocument = {
      title: 'BiliClip Sample',
      playResX: 1920,
      playResY: 1080,
      scriptInfoExtras: { ScaledBorderAndShadow: 'yes' },
      styles: [],
      lines: [],
    };
    expect(JSON.parse(JSON.stringify(samplePack))).toEqual(samplePack);
    expect(JSON.parse(JSON.stringify(sampleDoc))).toEqual(sampleDoc);
  });
});
