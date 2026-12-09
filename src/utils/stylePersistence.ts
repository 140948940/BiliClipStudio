import type { AssStyle } from '../types/project';

const SAVED_STYLES_KEY = 'biliclip_studio_saved_styles_v1';

/** 从本地 `localStorage` 读取已自动保存的说话人样式列表（重启应用后自动恢复）。 */
export function loadPersistedStyles(): AssStyle[] | null {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(SAVED_STYLES_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    const valid = parsed.filter(
      (item): item is AssStyle =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as AssStyle).name === 'string' &&
        typeof (item as AssStyle).fontName === 'string' &&
        typeof (item as AssStyle).primaryColorHex === 'string',
    );
    return valid.length > 0 ? valid.map((s) => ({ ...s })) : null;
  } catch (err) {
    console.warn('读取本地保存的说话人样式失败:', err);
    return null;
  }
}

/** 将用户当前全部说话人样式自动持久化至 `localStorage`（过滤掉临时聚类样式 `Cluster_*`）。 */
export function savePersistedStyles(styles: AssStyle[]): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const persistent = styles.filter(
      (s) => !s.name.startsWith('Cluster_') && !s.speakerId.startsWith('cluster_'),
    );
    if (persistent.length === 0) {
      return;
    }
    window.localStorage.setItem(SAVED_STYLES_KEY, JSON.stringify(persistent));
  } catch (err) {
    console.warn('保存说话人样式到本地失败:', err);
  }
}

/** 清空本地保存的自定义样式（测试隔离或重置默认时使用）。 */
export function clearPersistedStyles(): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.removeItem(SAVED_STYLES_KEY);
  } catch (err) {
    console.warn('清除本地保存的说话人样式失败:', err);
  }
}

/**
 * 将用户已持久化的样式与新生成的 AI 字幕文档样式合并：
 * - 完整保留用户修改过的字体/颜色/字号/描边以及手动新增的样式；
 * - 同步附加 AI 运行期动态聚类样式（`Cluster_*`）或新注册干声样式。
 */
export function mergeSavedStylesWithDocument(
  incoming: AssStyle[],
  saved: AssStyle[] | null,
): AssStyle[] {
  if (!saved || saved.length === 0) {
    return incoming.map((s) => ({ ...s }));
  }
  const merged = saved.map((s) => ({ ...s }));
  const existingNames = new Set(merged.map((s) => s.name));
  for (const st of incoming) {
    if (
      !existingNames.has(st.name) &&
      (st.name.startsWith('Cluster_') || st.speakerId.startsWith('cluster_') || st.speakerId.startsWith('custom_'))
    ) {
      merged.push({ ...st });
      existingNames.add(st.name);
    }
  }
  return merged;
}
