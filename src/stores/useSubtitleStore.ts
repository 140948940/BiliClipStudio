import { create } from 'zustand';
import type { AssDocument, AssStyle, SubtitleLine } from '../types/project';
import { INITIAL_ASS_DOCUMENT } from '@biliclip/seed';
import {
  loadPersistedStyles,
  mergeSavedStylesWithDocument,
  savePersistedStyles,
} from '../utils/stylePersistence';

const MAX_HISTORY_STEPS = 100;

function cloneDocument(doc: AssDocument): AssDocument {
  return {
    title: doc.title,
    playResX: doc.playResX,
    playResY: doc.playResY,
    scriptInfoExtras: { ...doc.scriptInfoExtras },
    styles: doc.styles.map((s) => ({ ...s })),
    lines: doc.lines.map((l) => ({ ...l, words: l.words.map((w) => ({ ...w })) })),
  };
}

/** 新增说话人样式请求参数。 */
export interface AddStyleInput {
  /** 样式名称（同时作为角色展示名）。 */
  name: string;
  /** 主色 Hex（例如 `#FB7299`）。 */
  primaryColorHex?: string;
  /** 描边色 Hex（默认 `#FFFFFF`）。 */
  outlineColorHex?: string;
  /** 字体名（默认 `文悦新青年体 简体 (需授权) W8`）。 */
  fontName?: string;
  /** 字号（默认 `48`）。 */
  fontSize?: number;
}

/** 字幕批量文本/正则替换结果统计。 */
export interface BatchTextReplaceResult {
  /** 发生替换的字幕行数。 */
  matchedLines: number;
  /** 累计替换总次数。 */
  totalReplacements: number;
}

/** 领域与可撤销 ASS 字幕文档 Store（与高频播放状态物理隔离）。 */
export interface SubtitleStoreState {
  /** 当前 ASS v4+ 文档。 */
  document: AssDocument;
  /** 撤销历史栈（最多保留 100 步）。 */
  past: AssDocument[];
  /** 重做历史栈。 */
  future: AssDocument[];
  /** 当前选中待编辑的字幕行 ID。 */
  selectedLineId: string | null;
  /** 连续拖动滑块时的基线快照（释放时仅记 1 次撤销记录）。 */
  previewBaseSnapshot: AssDocument | null;

  /** 加载完整 ASS 文档并清空历史栈（可选保留用户已持久化的说话人样式）。 */
  loadDocument: (doc: AssDocument, options?: { preserveSavedStyles?: boolean }) => void;
  /** 选中指定字幕行。 */
  selectLine: (lineId: string | null) => void;
  /** 修改某说话人样式并立即自动保存与记录撤销快照。 */
  updateStyle: (styleName: string, patch: Partial<AssStyle>) => void;
  /** 连续拖动滑块/拾色器期间的实时预览修改（不重复压栈）。 */
  updateStylePreview: (styleName: string, patch: Partial<AssStyle>) => void;
  /** 滑块/拾色器释放后将连续预览提交为单条撤销记录并自动持久化保存。 */
  commitPreviewEdit: () => void;
  /** 新增自定义说话人样式并自动保存（重名返回 `false`）。 */
  addStyle: (input: AddStyleInput) => boolean;
  /** 删除指定说话人样式（保护 `Default`，已引用该样式的字幕行自动回落至 `Default`）并自动保存。 */
  deleteStyle: (styleName: string) => boolean;
  /** 修改单行字幕正文文本。 */
  updateLineText: (lineId: string, text: string) => void;
  /** 修改单行字幕原始 ASS 内联标签（如 `{\an8\fad(120,120)}`）。 */
  updateLineRawTags: (lineId: string, rawAssTags: string) => void;
  /** 微调字幕行起止时间（自动强制 `endSec >= startSec + 0.05`）。 */
  updateLineTiming: (lineId: string, startSec: number, endSec: number) => void;
  /** 切换单行字幕所属样式与说话人。 */
  updateLineStyle: (lineId: string, styleName: string) => void;
  /** 将指定识别说话人（如「说话人1」）的所有字幕行批量修改为指定角色样式（如「乃琳」），支持单步撤销。 */
  batchReassignSpeaker: (fromSpeakerKey: string, targetStyleName: string) => number;
  /** 将多选的多个或全部说话人一次性批量修改为同一个目标角色样式，支持单步撤销。 */
  batchReassignSpeakers: (fromSpeakerKeys: string[], targetStyleName: string) => number;
  /** 对全部字幕正文执行普通文本或正则表达式批量替换，支持单步撤销。 */
  batchReplaceSubtitleText: (
    searchPattern: string,
    replaceWith: string,
    useRegex: boolean,
  ) => BatchTextReplaceResult;
  /** 新增一条空白字幕行。 */
  addLine: (startSec: number, endSec: number) => void;
  /** 删除指定字幕行。 */
  deleteLine: (lineId: string) => void;
  /** 撤销上一步编辑。 */
  undo: () => void;
  /** 重做已撤销编辑。 */
  redo: () => void;
  /** 重置为默认演示文档（测试专用）。 */
  resetToInitial: () => void;
}

function pushPast(past: AssDocument[], snapshot: AssDocument): AssDocument[] {
  const next = [...past, cloneDocument(snapshot)];
  return next.length > MAX_HISTORY_STEPS ? next.slice(next.length - MAX_HISTORY_STEPS) : next;
}

function buildInitialDocument(): AssDocument {
  const base = cloneDocument(INITIAL_ASS_DOCUMENT);
  const saved = loadPersistedStyles();
  if (saved && saved.length > 0) {
    base.styles = mergeSavedStylesWithDocument(base.styles, saved);
  }
  return base;
}

export const useSubtitleStore = create<SubtitleStoreState>((set, get) => ({
  document: buildInitialDocument(),
  past: [],
  future: [],
  selectedLineId: INITIAL_ASS_DOCUMENT.lines[1]?.id ?? INITIAL_ASS_DOCUMENT.lines[0]?.id ?? null,
  previewBaseSnapshot: null,

  loadDocument: (doc, options) =>
    set(() => {
      const next = cloneDocument(doc);
      if (options?.preserveSavedStyles) {
        const currentSaved = loadPersistedStyles() ?? get().document.styles;
        next.styles = mergeSavedStylesWithDocument(next.styles, currentSaved);
      }
      return {
        document: next,
        past: [],
        future: [],
        selectedLineId: next.lines[0]?.id ?? null,
        previewBaseSnapshot: null,
      };
    }),

  selectLine: (lineId) => set({ selectedLineId: lineId }),

  updateStyle: (styleName, patch) =>
    set((state) => {
      const nextDoc = cloneDocument(state.document);
      nextDoc.styles = nextDoc.styles.map((s) =>
        s.name === styleName ? { ...s, ...patch } : s,
      );
      savePersistedStyles(nextDoc.styles);
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  updateStylePreview: (styleName, patch) =>
    set((state) => {
      const base = state.previewBaseSnapshot ?? cloneDocument(state.document);
      const nextStyles = state.document.styles.map((s) =>
        s.name === styleName ? { ...s, ...patch } : s,
      );
      return {
        document: {
          ...state.document,
          styles: nextStyles,
        },
        previewBaseSnapshot: base,
      };
    }),

  commitPreviewEdit: () =>
    set((state) => {
      savePersistedStyles(state.document.styles);
      if (!state.previewBaseSnapshot) {
        return state;
      }
      return {
        past: pushPast(state.past, state.previewBaseSnapshot),
        future: [],
        previewBaseSnapshot: null,
      };
    }),

  addStyle: (input) => {
    const trimmed = input.name.trim();
    if (!trimmed) {
      return false;
    }
    let added = false;
    set((state) => {
      if (state.document.styles.some((s) => s.name === trimmed)) {
        return state;
      }
      const newStyle: AssStyle = {
        name: trimmed,
        speakerId: `style_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        speakerLabel: trimmed,
        fontName: input.fontName?.trim() || '文悦新青年体 简体 (需授权) W8',
        fontSize: input.fontSize ?? 48,
        primaryColorHex: (input.primaryColorHex ?? '#FB7299').toUpperCase(),
        secondaryColorHex: '#FF0000',
        outlineColorHex: (input.outlineColorHex ?? '#FFFFFF').toUpperCase(),
        backColorHex: '#000000',
        bold: false,
        italic: false,
        outlineWidth: 2,
        shadowDepth: 2,
        alignment: 2,
        marginL: 10,
        marginR: 10,
        marginV: 10,
      };
      const nextDoc = cloneDocument(state.document);
      nextDoc.styles = [...nextDoc.styles, newStyle];
      savePersistedStyles(nextDoc.styles);
      added = true;
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    });
    return added;
  },

  deleteStyle: (styleName) => {
    if (!styleName || styleName === 'Default') {
      return false;
    }
    let deleted = false;
    set((state) => {
      if (!state.document.styles.some((s) => s.name === styleName)) {
        return state;
      }
      const nextDoc = cloneDocument(state.document);
      nextDoc.styles = nextDoc.styles.filter((s) => s.name !== styleName);
      const fallback = nextDoc.styles.find((s) => s.name === 'Default') ?? nextDoc.styles[0];
      if (fallback) {
        nextDoc.lines = nextDoc.lines.map((line) =>
          line.styleName === styleName
            ? {
                ...line,
                styleName: fallback.name,
                speakerId: fallback.speakerId,
                speakerLabel: fallback.speakerLabel,
              }
            : line,
        );
      }
      savePersistedStyles(nextDoc.styles);
      deleted = true;
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    });
    return deleted;
  },

  updateLineText: (lineId, text) =>
    set((state) => {
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.map((l) => (l.id === lineId ? { ...l, text } : l));
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  updateLineRawTags: (lineId, rawAssTags) =>
    set((state) => {
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.map((l) => (l.id === lineId ? { ...l, rawAssTags } : l));
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  updateLineTiming: (lineId, startSec, endSec) =>
    set((state) => {
      const safeStart = Math.max(0, Number(startSec.toFixed(3)));
      const safeEnd = Math.max(safeStart + 0.05, Number(endSec.toFixed(3)));
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.map((l) =>
        l.id === lineId ? { ...l, startSec: safeStart, endSec: safeEnd } : l,
      );
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  updateLineStyle: (lineId, styleName) =>
    set((state) => {
      const matchedStyle = state.document.styles.find((s) => s.name === styleName);
      if (!matchedStyle) {
        return state;
      }
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.map((l) =>
        l.id === lineId
          ? {
              ...l,
              styleName: matchedStyle.name,
              speakerId: matchedStyle.speakerId,
              speakerLabel: matchedStyle.speakerLabel,
            }
          : l,
      );
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  batchReassignSpeaker: (fromSpeakerKey, targetStyleName) =>
    get().batchReassignSpeakers(fromSpeakerKey ? [fromSpeakerKey] : [], targetStyleName),

  batchReassignSpeakers: (fromSpeakerKeys, targetStyleName) => {
    let changedCount = 0;
    const keySet = new Set(fromSpeakerKeys.filter(Boolean));
    set((state) => {
      const targetStyle = state.document.styles.find((s) => s.name === targetStyleName);
      if (!targetStyle || keySet.size === 0) {
        return state;
      }
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.map((line) => {
        const matched =
          keySet.has(line.speakerId) ||
          keySet.has(line.speakerLabel) ||
          keySet.has(line.styleName);
        if (!matched) {
          return line;
        }
        changedCount += 1;
        return {
          ...line,
          styleName: targetStyle.name,
          speakerId: targetStyle.speakerId,
          speakerLabel: targetStyle.speakerLabel,
        };
      });
      if (changedCount === 0) {
        return state;
      }
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    });
    return changedCount;
  },

  batchReplaceSubtitleText: (searchPattern, replaceWith, useRegex) => {
    if (!searchPattern) {
      return { matchedLines: 0, totalReplacements: 0 };
    }
    const regex = useRegex
      ? new RegExp(searchPattern, 'g')
      : new RegExp(searchPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');

    let matchedLines = 0;
    let totalReplacements = 0;

    set((state) => {
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.map((line) => {
        regex.lastIndex = 0;
        const matches = line.text.match(regex);
        if (!matches || matches.length === 0) {
          return line;
        }
        regex.lastIndex = 0;
        const nextText = useRegex
          ? line.text.replace(regex, replaceWith)
          : line.text.replace(regex, () => replaceWith);
        if (nextText === line.text) {
          return line;
        }
        matchedLines += 1;
        totalReplacements += matches.length;
        return { ...line, text: nextText };
      });
      if (matchedLines === 0) {
        return state;
      }
      return {
        document: nextDoc,
        past: pushPast(state.past, state.document),
        future: [],
      };
    });

    return { matchedLines, totalReplacements };
  },

  addLine: (startSec, endSec) =>
    set((state) => {
      const defaultStyle = state.document.styles[0];
      const newLine: SubtitleLine = {
        id: `line-${Date.now()}`,
        layer: 0,
        startSec: Math.max(0, Number(startSec.toFixed(3))),
        endSec: Math.max(startSec + 1.5, Number(endSec.toFixed(3))),
        styleName: defaultStyle?.name ?? 'Unknown_Main',
        speakerId: defaultStyle?.speakerId ?? 'unknown',
        speakerLabel: defaultStyle?.speakerLabel ?? '画外音/嘉宾',
        confidence: 1.0,
        isOverlap: false,
        rawAssTags: '',
        text: '新建字幕行',
        words: [],
      };
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = [...nextDoc.lines, newLine].sort((a, b) => a.startSec - b.startSec);
      return {
        document: nextDoc,
        selectedLineId: newLine.id,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  deleteLine: (lineId) =>
    set((state) => {
      const nextDoc = cloneDocument(state.document);
      nextDoc.lines = nextDoc.lines.filter((l) => l.id !== lineId);
      return {
        document: nextDoc,
        selectedLineId: state.selectedLineId === lineId ? (nextDoc.lines[0]?.id ?? null) : state.selectedLineId,
        past: pushPast(state.past, state.document),
        future: [],
      };
    }),

  undo: () =>
    set((state) => {
      const previous = state.past[state.past.length - 1];
      if (!previous) {
        return state;
      }
      const restored = cloneDocument(previous);
      savePersistedStyles(restored.styles);
      return {
        document: restored,
        past: state.past.slice(0, -1),
        future: [cloneDocument(state.document), ...state.future],
      };
    }),

  redo: () =>
    set((state) => {
      const next = state.future[0];
      if (!next) {
        return state;
      }
      const restored = cloneDocument(next);
      savePersistedStyles(restored.styles);
      return {
        document: restored,
        past: pushPast(state.past, state.document),
        future: state.future.slice(1),
      };
    }),

  resetToInitial: () =>
    set({
      document: cloneDocument(INITIAL_ASS_DOCUMENT),
      past: [],
      future: [],
      selectedLineId: INITIAL_ASS_DOCUMENT.lines[1]?.id ?? INITIAL_ASS_DOCUMENT.lines[0]?.id ?? null,
      previewBaseSnapshot: null,
    }),
}));
