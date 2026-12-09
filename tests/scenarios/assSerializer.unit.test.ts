import { afterAll, describe, expect, it } from 'vitest';
import { defineCase } from '../../scripts/scenario/define-case';
import { writeScenarioSuiteReport } from '../../scripts/scenario/scenario-reporter';
import {
  assColorToHex,
  formatAssTime,
  hexToAssColor,
  parseAss,
  parseAssTime,
  serializeAss,
} from '../../src/utils/assSerializer';

const SAMPLE_EXTERNAL_ASS = `\uFEFF[Script Info]
Title: Aegisub 精修外部字幕
ScriptType: v4.00+
PlayResX: 2560
PlayResY: 1440
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Ava_Main,Microsoft YaHei,58,&H00E2C89A,&H00FFFFFF,&H00161312,&H80000000,-1,0,0,0,100,100,0,0,1,2.50,1.20,2,36,36,32,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:02.35,0:00:06.80,Ava_Main,向晚,0,0,0,,{\\pos(960,120)\\fad(150,150)\\c&H00E2C89A&}{\\k45}晚晚{\\k60}来啦！
`;

describe('SCN-ASS-001 双向 ASS v4+ 序列化引擎单元测试', () => {
  afterAll(() => {
    writeScenarioSuiteReport('frontend-unit');
  });

  it(
    '无损往返解析与序列化 PlayRes、#RRGGBB<->&H00BBGGRR、内联特效标签与 UTF-8 BOM',
    defineCase({
      scenarioId: 'SCN-ASS-001',
      caseKey: 'ass-bidirectional-roundtrip-fidelity',
      kind: 'module',
      run: async (ctx) => {
        const parsed = parseAss(SAMPLE_EXTERNAL_ASS);

        await ctx.checkpoint('ass-color-and-script-info-accurate', () => {
          expect(parsed.playResX).toBe(2560);
          expect(parsed.playResY).toBe(1440);
          expect(parsed.title).toBe('Aegisub 精修外部字幕');
          expect(parsed.styles.length).toBe(1);
          expect(parsed.styles[0]?.primaryColorHex).toBe('#9AC8E2');

          // 校验正反向通道转换（向晚蓝、贝拉红、科技青）
          expect(hexToAssColor('#9AC8E2')).toBe('&H00E2C89A');
          expect(assColorToHex('&H00E2C89A')).toBe('#9AC8E2');
          expect(hexToAssColor('#DB7D74')).toBe('&H00747DDB');
          expect(assColorToHex('&H00747DDB')).toBe('#DB7D74');
          expect(formatAssTime(65.43)).toBe('0:01:05.43');
          expect(parseAssTime('0:01:05.43')).toBeCloseTo(65.43, 2);
        });

        await ctx.checkpoint('ass-inline-tags-and-bom-preserved', () => {
          expect(parsed.lines.length).toBe(1);
          const line = parsed.lines[0];
          expect(line).toBeDefined();
          expect(line?.rawAssTags).toBe('{\\pos(960,120)\\fad(150,150)\\c&H00E2C89A&}{\\k45}');
          expect(line?.text).toBe('晚晚{\\k60}来啦！');

          // 修改主色与九宫格对齐位置后重新导出 UTF-8 BOM ASS
          const modified = {
            ...parsed,
            styles: parsed.styles.map((s) => ({
              ...s,
              primaryColorHex: '#FB7299',
              alignment: 8 as const,
            })),
          };
          const exported = serializeAss(modified, { withBom: true });
          expect(exported.startsWith('\uFEFF[Script Info]')).toBe(true);
          expect(exported).toContain('PlayResX: 2560');
          expect(exported).toContain('PlayResY: 1440');
          expect(exported).toContain('&H009972FB');
          expect(exported).toContain(',8,36,36,32,1');
          expect(exported).toContain(
            '{\\pos(960,120)\\fad(150,150)\\c&H00E2C89A&}{\\k45}晚晚{\\k60}来啦！',
          );
        });
      },
    }),
  );
});
