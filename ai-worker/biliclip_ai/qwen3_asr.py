"""
Qwen3-ASR + Qwen3-ForcedAligner 本地 GPU 语音识别引擎（适配 RTX 3060 6GB+ 显存）。
默认优先加载本地缓存目录（ai-worker/models/qwen3_asr_0.6b 与 qwen3_forced_aligner_0.6b），
支持枝江 6 人专有名词热词上下文注入、自然标点断句、词级时间戳对齐与静音热词复读幻觉拦截。
"""

from __future__ import annotations

import gc
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from biliclip_ai.schemas import WordTimestamp

DEFAULT_QWEN3_ASR_REPO = "Qwen/Qwen3-ASR-0.6B"
DEFAULT_QWEN3_ALIGNER_REPO = "Qwen/Qwen3-ForcedAligner-0.6B"

DEFAULT_ZHIJIANG_CONTEXT = (
    "嘉然、贝拉、乃琳、向晚、心宜、思诺、A-SOUL、枝江、枝江娱乐、"
    "小心思、嘉心糖、顶碗人、贝极星、奶淇琳、小海诺、心球仪、小作文、金币"
)

_SPLIT_STRONG = set("。！？!?\n")
_SPLIT_WEAK = set("，,、；;：:")
_ALL_PUNCT = _SPLIT_STRONG | _SPLIT_WEAK | set("“”\"'‘’（）()《》【】[]…—-~～· ")


@dataclass
class Qwen3Segment:
    """Qwen3-ASR 断句并融合 ForcedAligner 时间戳后的单条字幕段。"""

    start_sec: float
    end_sec: float
    text: str
    words: List[WordTimestamp]


def _normalize_echo(text: str) -> str:
    return re.sub(r"[\s，,。！？!?、；;：:\-—~～·\"'“”‘’()（）\[\]【】]", "", text or "").lower()


def is_context_echo(text: str, context: str = DEFAULT_ZHIJIANG_CONTEXT) -> bool:
    """拦截静音或纯 BGM 时模型复读热词上下文的幻觉。"""
    norm_t = _normalize_echo(text)
    if len(norm_t) < 4:
        return False
    norm_c = _normalize_echo(context)
    if norm_t in norm_c and len(norm_t) >= 6:
        return True
    hot_tokens = [t for t in re.split(r"[、，,\s]+", context) if len(t) >= 2]
    hits = sum(1 for tok in hot_tokens if tok in text)
    return hits >= 4 and len(norm_t) <= hits * 4


def _extract_align_items(
    raw_timestamps: Any,
    chunk_start: float,
    chunk_end: float,
) -> List[Tuple[str, float, float]]:
    """兼容不同版本 qwen-asr ForcedAligner 输出格式，提取 `(token, abs_start, abs_end)`。"""
    if raw_timestamps is None:
        return []
    seq = getattr(raw_timestamps, "items", raw_timestamps)
    if not isinstance(seq, (list, tuple)):
        return []

    out: List[Tuple[str, float, float]] = []
    for item in seq:
        if isinstance(item, dict):
            tok = str(item.get("text", item.get("word", "")) or "")
            s_rel = float(item.get("start_time", item.get("start", 0.0)) or 0.0)
            e_rel = float(item.get("end_time", item.get("end", s_rel)) or s_rel)
        elif isinstance(item, (list, tuple)) and len(item) >= 3:
            tok = str(item[0] or "")
            s_rel = float(item[1] or 0.0)
            e_rel = float(item[2] or s_rel)
        else:
            tok = str(getattr(item, "text", getattr(item, "word", "")) or "")
            s_rel = float(getattr(item, "start_time", getattr(item, "start", 0.0)) or 0.0)
            e_rel = float(getattr(item, "end_time", getattr(item, "end", s_rel)) or s_rel)

        tok = tok.strip()
        if not tok:
            continue
        s_abs = max(chunk_start, min(chunk_end, chunk_start + s_rel))
        e_abs = max(s_abs + 0.02, min(chunk_end, chunk_start + e_rel))
        out.append((tok, round(s_abs, 3), round(e_abs, 3)))
    return out


def align_and_split_qwen3_text(
    raw_text: str,
    raw_timestamps: Any,
    chunk_start: float,
    chunk_end: float,
    max_chars: int = 22,
) -> List[Qwen3Segment]:
    """将 Qwen3-ASR 带标点正文与 ForcedAligner 词级时间戳融合并自然断句。"""
    cleaned = re.sub(r"\s+", " ", (raw_text or "").strip())
    if not cleaned:
        return []

    aligned = _extract_align_items(raw_timestamps, chunk_start, chunk_end)

    # 先按强弱标点及长度上限将带标点正文拆分为自然字幕行
    sentences: List[str] = []
    buf: List[str] = []
    for ch in cleaned:
        buf.append(ch)
        cur = "".join(buf).strip()
        if ch in _SPLIT_STRONG and len(cur) >= 2:
            sentences.append(cur)
            buf = []
        elif ch in _SPLIT_WEAK and len(cur) >= max(10, max_chars - 6):
            sentences.append(cur)
            buf = []
        elif len(cur) >= max_chars:
            sentences.append(cur)
            buf = []
    tail = "".join(buf).strip()
    if tail:
        sentences.append(tail)

    if not sentences:
        return []

    # 展开 ForcedAligner 的单字符时间轴，便于将带标点句子精确映射回起止时间与词级时间戳
    char_timeline: List[Tuple[str, float, float]] = []
    for tok, s_abs, e_abs in aligned:
        pure = [c for c in tok if c not in _ALL_PUNCT]
        if not pure:
            continue
        step = max(0.01, (e_abs - s_abs) / len(pure))
        for idx, ch in enumerate(pure):
            char_timeline.append(
                (ch.lower(), round(s_abs + idx * step, 3), round(s_abs + (idx + 1) * step, 3))
            )

    total_dur = max(0.2, chunk_end - chunk_start)
    total_chars = max(1, sum(len(s) for s in sentences))
    results: List[Qwen3Segment] = []

    align_cursor = 0
    prop_cursor = chunk_start
    for sent in sentences:
        sent_pure = [c.lower() for c in sent if c not in _ALL_PUNCT]
        matched_words: List[WordTimestamp] = []

        if char_timeline and sent_pure:
            s_start: Optional[float] = None
            s_end: Optional[float] = None
            search_pos = align_cursor
            for ch in sent_pure:
                found = -1
                limit = min(len(char_timeline), search_pos + 12)
                for k in range(search_pos, limit):
                    if char_timeline[k][0] == ch:
                        found = k
                        break
                if found >= 0:
                    _, cs, ce = char_timeline[found]
                    if s_start is None:
                        s_start = cs
                    s_end = ce
                    matched_words.append(WordTimestamp(word=ch, start_sec=cs, end_sec=ce))
                    search_pos = found + 1
            align_cursor = search_pos
            if s_start is not None and s_end is not None:
                results.append(
                    Qwen3Segment(
                        start_sec=round(s_start, 3),
                        end_sec=round(max(s_start + 0.12, s_end), 3),
                        text=sent,
                        words=matched_words,
                    )
                )
                prop_cursor = max(prop_cursor, s_end)
                continue

        # 无 ForcedAligner 命中时按字符比例回退
        seg_dur = total_dur * (len(sent) / total_chars)
        s0 = round(prop_cursor, 3)
        e0 = round(min(chunk_end, s0 + max(0.25, seg_dur)), 3)
        prop_cursor = e0
        results.append(
            Qwen3Segment(
                start_sec=s0,
                end_sec=max(s0 + 0.12, e0),
                text=sent,
                words=[WordTimestamp(word=sent, start_sec=s0, end_sec=max(s0 + 0.12, e0))],
            )
        )

    return results


def _resolve_model_source(env_key: str, local_subdir: str, default_repo: str) -> str:
    env_val = os.environ.get(env_key, "").strip()
    if env_val:
        return env_val
    candidates: List[Path] = []
    env_models = os.environ.get("BILICLIP_MODELS_DIR", "").strip()
    if env_models:
        candidates.append(Path(env_models) / local_subdir)
    candidates.append(Path(__file__).resolve().parent.parent / "models" / local_subdir)
    for local_dir in candidates:
        if local_dir.is_dir() and any(local_dir.glob("*.safetensors")):
            return str(local_dir)
    return default_repo


class Qwen3AsrRunner:
    """单例缓存的 Qwen3-ASR + ForcedAligner 推理封装（支持 RTX CUDA 加速与显存保护）。"""

    _instance: Optional["Qwen3AsrRunner"] = None

    def __init__(self) -> None:
        import torch  # type: ignore[import-not-found]
        from qwen_asr import Qwen3ASRModel  # type: ignore[import-not-found]

        self._torch = torch
        cuda_ok = bool(torch.cuda.is_available())
        req_dev = os.environ.get("BILICLIP_ASR_DEVICE", "auto").strip().lower()
        self.device = "cuda" if (req_dev == "auto" and cuda_ok) or req_dev == "cuda" else "cpu"

        if self.device == "cuda":
            device_map = "cuda:0"
            bf16_ok = bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
            torch_dtype = torch.bfloat16 if bf16_ok else torch.float16
        else:
            device_map = "cpu"
            torch_dtype = torch.float32

        asr_src = _resolve_model_source(
            "BILICLIP_QWEN3_MODEL", "qwen3_asr_0.6b", DEFAULT_QWEN3_ASR_REPO
        )
        aligner_src = _resolve_model_source(
            "BILICLIP_QWEN3_ALIGNER", "qwen3_forced_aligner_0.6b", DEFAULT_QWEN3_ALIGNER_REPO
        )
        use_aligner = os.environ.get("BILICLIP_QWEN3_DISABLE_ALIGNER", "0") != "1"

        load_kwargs: Dict[str, Any] = {
            "dtype": torch_dtype,
            "device_map": device_map,
            "max_inference_batch_size": 4,
            "max_new_tokens": 512,
        }
        if Path(asr_src).is_dir():
            load_kwargs["local_files_only"] = True

        self.use_aligner = False
        if use_aligner and aligner_src:
            aligner_kwargs: Dict[str, Any] = {
                "dtype": torch_dtype,
                "device_map": device_map,
            }
            if Path(aligner_src).is_dir():
                aligner_kwargs["local_files_only"] = True
            load_kwargs["forced_aligner"] = aligner_src
            load_kwargs["forced_aligner_kwargs"] = aligner_kwargs
            self.use_aligner = True

        self._model = Qwen3ASRModel.from_pretrained(asr_src, **load_kwargs)
        self.model_source = asr_src

        gc.collect()
        if self.device == "cuda":
            torch.cuda.empty_cache()

    @classmethod
    def get_instance(cls) -> "Qwen3AsrRunner":
        """返回进程内复用的 Qwen3-ASR 引擎实例，避免重复加载权重。"""
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def transcribe_waveform(
        self,
        samples: np.ndarray,
        sr: int = 16000,
        *,
        context: str = DEFAULT_ZHIJIANG_CONTEXT,
        language: str = "Chinese",
        max_chunk_sec: float = 28.0,
    ) -> List[Qwen3Segment]:
        """将 16kHz 单声道音频分块送入 Qwen3-ASR + ForcedAligner，返回带精准词级时间戳的自然断句列表。"""
        if len(samples) == 0:
            return []
        chunk_samples = int(max_chunk_sec * sr)
        segments: List[Qwen3Segment] = []

        for offset in range(0, len(samples), chunk_samples):
            chunk = samples[offset : offset + chunk_samples].astype(np.float32)
            if len(chunk) < int(0.25 * sr):
                continue
            c_start = offset / float(sr)
            c_end = (offset + len(chunk)) / float(sr)

            call_kwargs: Dict[str, Any] = {
                "audio": [(chunk, sr)],
                "context": [context] if context else "",
                "language": [language] if language else None,
                "return_time_stamps": self.use_aligner,
            }
            with self._torch.inference_mode():
                results = self._model.transcribe(**call_kwargs)
            if not isinstance(results, (list, tuple)):
                results = [results]

            for res in results:
                raw_text = str(getattr(res, "text", "") or "").strip()
                if not raw_text or is_context_echo(raw_text, context):
                    continue
                raw_ts = getattr(res, "time_stamps", None) if self.use_aligner else None
                for seg in align_and_split_qwen3_text(raw_text, raw_ts, c_start, c_end):
                    if seg.text and not is_context_echo(seg.text, context):
                        segments.append(seg)

        return segments
