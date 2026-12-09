"""Aegisub (ASS v4+) 标准字幕序列化生成器（Python AI 推理端）。"""

from __future__ import annotations

from biliclip_ai.schemas import AssDocument, AssStyle


def hex_to_ass_color(hex_color: str, alpha_hex: str = "00") -> str:
    """将标准 `#RRGGBB` 转换为 ASS v4+ 规范的 `&HAABBGGRR`（红蓝通道反转）。"""
    clean = hex_color.strip().lstrip("#")
    if len(clean) != 6:
        clean = "FFFFFF"
    rr, gg, bb = clean[0:2].upper(), clean[2:4].upper(), clean[4:6].upper()
    return f"&H{alpha_hex.upper()}{bb}{gg}{rr}"


def format_ass_timestamp(seconds: float) -> str:
    """将秒数格式化为标准 ASS 时间戳 `H:MM:SS.cs`（百分之一秒）。"""
    clamped = max(0.0, seconds)
    total_cs = int(round(clamped * 100.0))
    cs = total_cs % 100
    total_s = total_cs // 100
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _fmt_ass_num(val: float) -> str:
    return str(int(val)) if float(val).is_integer() else f"{val:.2f}"


def _format_style_line(style: AssStyle) -> str:
    bold_flag = -1 if style.bold else 0
    italic_flag = -1 if style.italic else 0
    return (
        f"Style: {style.name},{style.font_name},{style.font_size},"
        f"{hex_to_ass_color(style.primary_color_hex)},"
        f"{hex_to_ass_color(style.secondary_color_hex)},"
        f"{hex_to_ass_color(style.outline_color_hex)},"
        f"{hex_to_ass_color(style.back_color_hex, '00')},"
        f"{bold_flag},{italic_flag},0,0,100,100,0,0,1,"
        f"{_fmt_ass_num(style.outline_width)},{_fmt_ass_num(style.shadow_depth)},{style.alignment},"
        f"{style.margin_l},{style.margin_r},{style.margin_v},1"
    )


def serialize_ass_document(doc: AssDocument, with_bom: bool = True) -> str:
    """将 `AssDocument` 序列化为 Aegisub & libass 100% 兼容的标准 ASS v4+ 文本。"""
    lines = [
        "[Script Info]",
        f"Title: {doc.title}",
        "ScriptType: v4.00+",
        f"PlayResX: {doc.play_res_x}",
        f"PlayResY: {doc.play_res_y}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
    ]
    for k, v in doc.script_info_extras.items():
        if k not in {"Title", "ScriptType", "PlayResX", "PlayResY", "WrapStyle", "ScaledBorderAndShadow"}:
            lines.append(f"{k}: {v}")

    lines.extend(
        [
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        ]
    )
    for style in doc.styles:
        lines.append(_format_style_line(style))

    lines.extend(
        [
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )
    for row in doc.lines:
        start_str = format_ass_timestamp(row.start_sec)
        end_str = format_ass_timestamp(row.end_sec)
        prefix = row.raw_ass_tags.strip()
        payload = f"{prefix}{row.text}" if prefix else row.text
        lines.append(
            f"Dialogue: {row.layer},{start_str},{end_str},{row.style_name},{row.speaker_label},0,0,0,,{payload}"
        )

    text = "\n".join(lines) + "\n"
    return ("\ufeff" + text) if with_bom else text
