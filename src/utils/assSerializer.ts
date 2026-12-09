import type { AssAlignment, AssDocument, AssStyle, SubtitleLine } from '../types/project';

const UTF8_BOM = '\uFEFF';

const STYLE_FORMAT_HEADER =
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding';

const EVENT_FORMAT_HEADER =
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';

/** 将 `#RRGGBB` 转换为 ASS v4+ 规范的 `&HAABBGGRR`（红蓝通道互换）。 */
export function hexToAssColor(hexColor: string, alphaHex = '00'): string {
  const clean = hexColor.trim().replace(/^#/, '');
  const valid = /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : 'FFFFFF';
  const rr = valid.slice(0, 2);
  const gg = valid.slice(2, 4);
  const bb = valid.slice(4, 6);
  const aa = /^[0-9a-fA-F]{2}$/.test(alphaHex) ? alphaHex.toUpperCase() : '00';
  return `&H${aa}${bb}${gg}${rr}`;
}

/** 将 ASS `&HAABBGGRR` 或 `&HBBGGRR` 解析回标准 `#RRGGBB`。 */
export function assColorToHex(assColor: string): string {
  const clean = assColor.trim().replace(/^&H/i, '').replace(/&$/, '');
  if (clean.length === 8) {
    const bb = clean.slice(2, 4);
    const gg = clean.slice(4, 6);
    const rr = clean.slice(6, 8);
    return `#${rr}${gg}${bb}`.toUpperCase();
  }
  if (clean.length === 6) {
    const bb = clean.slice(0, 2);
    const gg = clean.slice(2, 4);
    const rr = clean.slice(4, 6);
    return `#${rr}${gg}${bb}`.toUpperCase();
  }
  return '#FFFFFF';
}

/** 将秒数格式化为标准 ASS 时间戳 `H:MM:SS.cs`（百分之一秒）。 */
export function formatAssTime(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalCs = Math.round(clamped * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** 将标准 ASS 时间戳 `H:MM:SS.cs` 解析为秒数。 */
export function parseAssTime(raw: string): number {
  const match = raw.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!match) {
    return 0;
  }
  const h = Number(match[1] ?? 0);
  const m = Number(match[2] ?? 0);
  const s = Number(match[3] ?? 0);
  const fracRaw = match[4] ?? '0';
  const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
  return Number((h * 3600 + m * 60 + s + frac).toFixed(3));
}

function clampAlignment(val: number): AssAlignment {
  if (val >= 1 && val <= 9) {
    return Math.round(val) as AssAlignment;
  }
  return 2;
}

/** 从 ASS 对话文本中分离开头连续的 `{...}` 内联覆盖标签与正文（保留中段行内标签无损）。 */
export function splitLeadingAssTags(rawDialogueText: string): {
  rawAssTags: string;
  text: string;
} {
  const match = rawDialogueText.match(/^((?:\{[^}]*\})+)(.*)$/);
  if (!match) {
    return { rawAssTags: '', text: rawDialogueText };
  }
  return {
    rawAssTags: match[1] ?? '',
    text: match[2] ?? '',
  };
}

/** 将结构化 `AssDocument` 序列化为标准 ASS v4+ 字符串（默认附带 UTF-8 BOM 兼容 Aegisub）。 */
export function serializeAss(doc: AssDocument, options?: { withBom?: boolean }): string {
  const withBom = options?.withBom ?? true;
  const out: string[] = [
    '[Script Info]',
    `Title: ${doc.title}`,
    'ScriptType: v4.00+',
    `PlayResX: ${doc.playResX}`,
    `PlayResY: ${doc.playResY}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
  ];

  const reservedInfo = new Set([
    'Title',
    'ScriptType',
    'PlayResX',
    'PlayResY',
    'WrapStyle',
    'ScaledBorderAndShadow',
  ]);
  for (const [key, value] of Object.entries(doc.scriptInfoExtras)) {
    if (!reservedInfo.has(key)) {
      out.push(`${key}: ${value}`);
    }
  }

  out.push('', '[V4+ Styles]', STYLE_FORMAT_HEADER);
  const fmtNum = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  for (const s of doc.styles) {
    const boldFlag = s.bold ? -1 : 0;
    const italicFlag = s.italic ? -1 : 0;
    out.push(
      `Style: ${s.name},${s.fontName},${s.fontSize},${hexToAssColor(s.primaryColorHex)},${hexToAssColor(s.secondaryColorHex)},${hexToAssColor(s.outlineColorHex)},${hexToAssColor(s.backColorHex, '00')},${boldFlag},${italicFlag},0,0,100,100,0,0,1,${fmtNum(s.outlineWidth)},${fmtNum(s.shadowDepth)},${s.alignment},${s.marginL},${s.marginR},${s.marginV},1`,
    );
  }

  out.push('', '[Events]', EVENT_FORMAT_HEADER);
  for (const line of doc.lines) {
    const start = formatAssTime(line.startSec);
    const end = formatAssTime(line.endSec);
    const prefix = line.rawAssTags.trim();
    const payload = prefix ? `${prefix}${line.text}` : line.text;
    out.push(
      `Dialogue: ${line.layer},${start},${end},${line.styleName},${line.speakerLabel},0,0,0,,${payload}`,
    );
  }

  const body = `${out.join('\n')}\n`;
  return withBom ? `${UTF8_BOM}${body}` : body;
}

/** 解析外部 Aegisub `.ass` 文本为结构化 `AssDocument`，无损保留 `\pos`/`\fad`/`\c`/`\k` 等内联特效标签。 */
export function parseAss(assText: string): AssDocument {
  const cleanText = assText.replace(/^\uFEFF/, '');
  const rawLines = cleanText.split(/\r?\n/);

  let section = '';
  let title = 'Imported ASS';
  let playResX = 1920;
  let playResY = 1080;
  const scriptInfoExtras: Record<string, string> = {};
  const styles: AssStyle[] = [];
  const lines: SubtitleLine[] = [];

  const styleSpeakerLookup = new Map<string, { speakerId: string; speakerLabel: string }>();

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(';')) {
      continue;
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      section = trimmed.toLowerCase();
      continue;
    }

    if (section === '[script info]') {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        continue;
      }
      const key = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1).trim();
      if (key === 'Title') {
        title = val;
      } else if (key === 'PlayResX') {
        playResX = Number(val) || 1920;
      } else if (key === 'PlayResY') {
        playResY = Number(val) || 1080;
      } else {
        scriptInfoExtras[key] = val;
      }
      continue;
    }

    if (section === '[v4+ styles]' && trimmed.startsWith('Style:')) {
      const cols = trimmed
        .slice('Style:'.length)
        .split(',')
        .map((c) => c.trim());
      if (cols.length < 22) {
        continue;
      }
      const name = cols[0] ?? 'Default';
      const speakerId = name.toLowerCase().replace(/_main$|_top$/, '');
      const style: AssStyle = {
        name,
        speakerId,
        speakerLabel: name,
        fontName: cols[1] ?? 'Microsoft YaHei',
        fontSize: Number(cols[2]) || 54,
        primaryColorHex: assColorToHex(cols[3] ?? '&H00FFFFFF'),
        secondaryColorHex: assColorToHex(cols[4] ?? '&H00FFFFFF'),
        outlineColorHex: assColorToHex(cols[5] ?? '&H00000000'),
        backColorHex: assColorToHex(cols[6] ?? '&H80000000'),
        bold: Number(cols[7]) !== 0,
        italic: Number(cols[8]) !== 0,
        outlineWidth: Number(cols[16]) || 2,
        shadowDepth: Number(cols[17]) || 1,
        alignment: clampAlignment(Number(cols[18]) || 2),
        marginL: Number(cols[19]) || 30,
        marginR: Number(cols[20]) || 30,
        marginV: Number(cols[21]) || 30,
      };
      styles.push(style);
      styleSpeakerLookup.set(name, { speakerId, speakerLabel: name });
      continue;
    }

    if (section === '[events]' && trimmed.startsWith('Dialogue:')) {
      const rest = trimmed.slice('Dialogue:'.length).trimStart();
      // Dialogue 行固定前 9 个逗号分隔字段，第 10 个字段（Text）允许包含任意逗号与特效标签
      const fields: string[] = [];
      let cursor = 0;
      for (let f = 0; f < 9; f += 1) {
        const nextComma = rest.indexOf(',', cursor);
        if (nextComma === -1) {
          break;
        }
        fields.push(rest.slice(cursor, nextComma).trim());
        cursor = nextComma + 1;
      }
      if (fields.length < 9) {
        continue;
      }
      const dialoguePayload = rest.slice(cursor);
      const { rawAssTags, text } = splitLeadingAssTags(dialoguePayload);
      const styleName = fields[3] ?? 'Default';
      const actorName = fields[4] || styleSpeakerLookup.get(styleName)?.speakerLabel || styleName;
      const speakerId = styleSpeakerLookup.get(styleName)?.speakerId ?? styleName.toLowerCase();
      const layer = Number(fields[0]) || 0;

      lines.push({
        id: `ass-line-${lines.length + 1}`,
        layer,
        startSec: parseAssTime(fields[1] ?? '0:00:00.00'),
        endSec: parseAssTime(fields[2] ?? '0:00:01.00'),
        styleName,
        speakerId,
        speakerLabel: actorName,
        confidence: 1.0,
        isOverlap: layer > 0 || rawAssTags.includes('\\an8'),
        rawAssTags,
        text,
        words: [],
      });
    }
  }

  return {
    title,
    playResX,
    playResY,
    scriptInfoExtras,
    styles,
    lines,
  };
}
