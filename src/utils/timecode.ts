/** 将秒数格式化为专业剪辑等宽时间码 `HH:MM:SS.ff`（带帧号或厘秒）。 */
export function formatTimecode(seconds: number, fps = 60): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const wholeSec = Math.floor(safe);
  const h = Math.floor(wholeSec / 3600);
  const m = Math.floor((wholeSec % 3600) / 60);
  const s = wholeSec % 60;
  const frame = Math.min(Math.max(0, Math.floor((safe - wholeSec) * fps)), Math.max(1, Math.round(fps) - 1));
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(frame).padStart(2, '0')}`;
}

/** 将录播秒数格式化为 `HH:MM:SS`。 */
export function formatDurationHms(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 为前端波形时间轴生成确定性包络样本数组（当离线预览无 WebAudio 解码缓冲时使用）。 */
export function buildDeterministicWaveform(durationSec: number, buckets = 160): Float32Array {
  const arr = new Float32Array(buckets);
  const seedScale = Math.max(1, durationSec);
  for (let i = 0; i < buckets; i += 1) {
    const t = i / buckets;
    const wave =
      Math.abs(Math.sin(t * 23.0 + seedScale * 0.3)) * 0.55 +
      Math.abs(Math.cos(t * 67.0)) * 0.3 +
      0.12;
    arr[i] = Math.min(1, Math.max(0.08, wave));
  }
  return arr;
}
