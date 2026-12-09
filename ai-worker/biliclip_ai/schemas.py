"""
BiliClip Studio 跨语言单一数据契约（Python 侧）。
所有模型均与前端 `src/types/{project,ipc}.ts` 及 Rust `src-tauri/src/models/schema.rs`
保持 1:1 `camelCase` 字段与类型对齐。
"""

from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field


def to_camel(field_name: str) -> str:
    """将 snake_case 字段名转换为标准 camelCase 键名。"""
    parts = field_name.split("_")
    return parts[0] + "".join(word.capitalize() for word in parts[1:])


class CamelModel(BaseModel):
    """统一启用 camelCase 别名与双向字段名兼容的契约基类。"""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
    )


VoiceprintInferenceMode = Literal["embedding", "classifier"]
AssAlignment = Literal[1, 2, 3, 4, 5, 6, 7, 8, 9]


class AssStyle(CamelModel):
    """Aegisub ASS v4+ 单个样式定义。"""

    name: str
    speaker_id: str
    speaker_label: str
    font_name: str = "Microsoft YaHei"
    font_size: int = 56
    primary_color_hex: str = "#FFFFFF"
    secondary_color_hex: str = "#00AEEC"
    outline_color_hex: str = "#121316"
    back_color_hex: str = "#000000"
    bold: bool = True
    italic: bool = False
    outline_width: float = 2.4
    shadow_depth: float = 1.2
    alignment: AssAlignment = 2
    margin_l: int = 36
    margin_r: int = 36
    margin_v: int = 32


class WordTimestamp(CamelModel):
    """FunASR 词级时间戳条目。"""

    word: str
    start_sec: float
    end_sec: float


class SubtitleLine(CamelModel):
    """ASS [Events] 单行对话结构（保留原始内联覆盖标签）。"""

    id: str
    layer: int = 0
    start_sec: float
    end_sec: float
    style_name: str
    speaker_id: str
    speaker_label: str
    confidence: float = Field(ge=0.0, le=1.0)
    is_overlap: bool = False
    raw_ass_tags: str = ""
    text: str
    words: List[WordTimestamp] = Field(default_factory=list)


class AssDocument(CamelModel):
    """完整 ASS v4+ 字幕文档结构。"""

    title: str
    play_res_x: int = 1920
    play_res_y: int = 1080
    script_info_extras: Dict[str, str] = Field(default_factory=dict)
    styles: List[AssStyle] = Field(default_factory=list)
    lines: List[SubtitleLine] = Field(default_factory=list)


class VoiceprintMemberSlot(CamelModel):
    """声纹模型包内单个预置成员定义。"""

    speaker_id: str
    display_name: str
    accent_color_hex: str
    default_style_name: str
    default_alignment: AssAlignment = 2


class VoiceprintModelPack(CamelModel):
    """可扩展声纹模型包清单（对应 ai-worker/models/<model_id>/manifest.json）。"""

    model_id: str
    display_name: str
    version: str
    source_ref: str
    weights_file: str = "model.onnx"
    weights_ready: bool = False
    inference_mode: VoiceprintInferenceMode = "embedding"
    sample_rate: int = 16000
    feature_dim: int = 80
    threshold: float = Field(default=0.72, ge=0.0, le=1.0)
    is_builtin: bool = False
    manifest_valid: bool = True
    members: List[VoiceprintMemberSlot] = Field(default_factory=list)


class EnrolledSpeaker(CamelModel):
    """通过 10~30 秒纯净干声样本注册到本地 SQLite 声纹库的自定义主播。"""

    speaker_id: str
    display_name: str
    style_name: str
    accent_color_hex: str
    default_alignment: AssAlignment = 2
    sample_duration_sec: float
    embedding_dim: int = 192
    created_at: str


class AiWorkerHealth(CamelModel):
    """Python AI Sidecar 健康与硬件状态快照。"""

    ready: bool
    endpoint: str
    device: str
    vram_used_mb: int
    vram_total_mb: int
    active_model_id: str
    runtime_backend: str


class AiTranscribeRequest(CamelModel):
    """四阶段 AI 字幕与声纹识别推理请求。"""

    clip_id: str
    media_path: str
    model_id: str = "preset_asoul"
    threshold: float = Field(default=0.72, ge=0.0, le=1.0)
    enable_vocal_separation: bool = True
    enable_overlap_detection: bool = True
    video_width: int = 1920
    video_height: int = 1080


class AiTranscribeResult(CamelModel):
    """四阶段 AI 字幕与声纹识别推理返回结果。"""

    document: AssDocument
    ass_text: str
    vocal_track_path: Optional[str] = None
    elapsed_ms: int
    model_id: str


class ImportModelPackRequest(CamelModel):
    """第三方 .zip 声纹模型包导入请求。"""

    zip_path: str


class EnrollSpeakerRequest(CamelModel):
    """新主播干声样本录入本地 SQLite 声纹库请求。"""

    display_name: str
    style_name: str
    accent_color_hex: str
    default_alignment: AssAlignment = 2
    sample_audio_path: str
