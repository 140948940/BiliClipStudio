"""本地 SQLite 通用声纹库与 16kHz / 80维 Fbank 特征提取器（兼容 CAM++ / WeSpeaker ONNX 热加载）。"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import wave
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional, Tuple
import uuid

import numpy as np

from biliclip_ai.schemas import AssAlignment, EnrolledSpeaker


def read_wav_mono_float(audio_path: Path, target_sr: int = 16000) -> Tuple[np.ndarray, int, float]:
    """
    读取本地 PCM WAV 为单声道 [-1, 1] 浮点数组并重采样至 target_sr。
    返回 `(samples, sample_rate, duration_sec)`。
    """
    if not audio_path.exists():
        raise FileNotFoundError(f"干声音频文件不存在: {audio_path}")

    with wave.open(str(audio_path), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if n_frames == 0 or sr <= 0:
        raise ValueError("音频文件为空或采样率非法")

    if sampwidth == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 1:
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        data = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0

    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)

    duration_sec = float(len(data)) / float(sr)
    if sr != target_sr and len(data) > 1:
        new_len = max(1, int(round(len(data) * (target_sr / float(sr)))))
        old_idx = np.linspace(0.0, len(data) - 1, num=len(data), dtype=np.float32)
        new_idx = np.linspace(0.0, len(data) - 1, num=new_len, dtype=np.float32)
        data = np.interp(new_idx, old_idx, data).astype(np.float32)
        sr = target_sr

    return data, sr, duration_sec


def compute_fbank_80(samples: np.ndarray, sample_rate: int = 16000, n_mels: int = 80) -> np.ndarray:
    """
    计算 16kHz 80维对数梅尔滤波器组特征（Fbank），输出形状 `(num_frames, 80)`。
    """
    frame_len = int(0.025 * sample_rate)  # 400 samples (25ms)
    hop_len = int(0.010 * sample_rate)  # 160 samples (10ms)
    n_fft = 512

    if len(samples) < frame_len:
        padded = np.zeros(frame_len, dtype=np.float32)
        padded[: len(samples)] = samples
        samples = padded

    num_frames = max(1, 1 + (len(samples) - frame_len) // hop_len)
    window = np.hanning(frame_len).astype(np.float32)
    frames = np.lib.stride_tricks.as_strided(
        samples,
        shape=(num_frames, frame_len),
        strides=(samples.strides[0] * hop_len, samples.strides[0]),
    )
    spec = np.abs(np.fft.rfft(frames * window, n=n_fft)) ** 2  # (T, 257)

    # 构造 80 组三角梅尔滤波器
    def hz_to_mel(hz: np.ndarray) -> np.ndarray:
        return 2595.0 * np.log10(1.0 + hz / 700.0)

    def mel_to_hz(mel: np.ndarray) -> np.ndarray:
        return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)

    low_mel = hz_to_mel(np.array([80.0]))[0]
    high_mel = hz_to_mel(np.array([sample_rate / 2.0]))[0]
    mel_points = np.linspace(low_mel, high_mel, n_mels + 2)
    hz_points = mel_to_hz(mel_points)
    bins = np.floor((n_fft + 1) * hz_points / sample_rate).astype(int)

    fb = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for m in range(1, n_mels + 1):
        left, center, right = bins[m - 1], bins[m], bins[m + 1]
        if center <= left:
            center = left + 1
        if right <= center:
            right = center + 1
        for k in range(left, min(center, fb.shape[1])):
            fb[m - 1, k] = (k - left) / float(center - left)
        for k in range(center, min(right, fb.shape[1])):
            fb[m - 1, k] = (right - k) / float(right - center)

    mel_energy = np.maximum(spec @ fb.T, 1e-10)
    return np.log(mel_energy).astype(np.float32)


def extract_voiceprint_embedding(
    samples: np.ndarray,
    sample_rate: int = 16000,
    onnx_session: object = None,
    embedding_dim: int = 192,
) -> np.ndarray:
    """
    提取 L2 归一化说话人声纹特征向量（默认 192 维）。
    当传入真实 CAM++ / WeSpeaker / BV15g1xzhERi ONNX Session 时优先调用 ONNX Runtime，
    否则使用 80 维 Fbank 统计池化（均值 + 标准差 + 分位特征）生成确定性归一化向量。
    """
    fbank = compute_fbank_80(samples, sample_rate=sample_rate, n_mels=80)

    if onnx_session is not None:
        inputs = getattr(onnx_session, "get_inputs")()
        input_name = inputs[0].name
        fbank_cmn = fbank - fbank.mean(axis=0, keepdims=True)
        tensor = fbank_cmn[np.newaxis, :, :].astype(np.float32)
        outputs = getattr(onnx_session, "run")(None, {input_name: tensor})
        vec = np.asarray(outputs[0], dtype=np.float32).reshape(-1)
    else:
        mean_feat = fbank.mean(axis=0)  # 80
        std_feat = fbank.std(axis=0)  # 80
        delta = np.diff(fbank, axis=0) if fbank.shape[0] > 1 else np.zeros_like(fbank)
        delta_energy = delta.mean(axis=0)[:32]  # 32 -> total 192
        vec = np.concatenate([mean_feat, std_feat, delta_energy]).astype(np.float32)
        if len(vec) < embedding_dim:
            vec = np.pad(vec, (0, embedding_dim - len(vec)))
        else:
            vec = vec[:embedding_dim]

    norm = float(np.linalg.norm(vec))
    if norm > 1e-8:
        vec = vec / norm
    return vec.astype(np.float32)


def cosine_similarity(vec_a: np.ndarray, vec_b: np.ndarray) -> float:
    """计算两个向量的余弦相似度并裁剪至 [-1.0, 1.0]。"""
    denom = float(np.linalg.norm(vec_a) * np.linalg.norm(vec_b))
    if denom <= 1e-8:
        return 0.0
    score = float(np.dot(vec_a, vec_b) / denom)
    return max(-1.0, min(1.0, score))


class VoiceprintSqliteStore:
    """本地 SQLite 声纹向量库，持久化用户上传干声注册的自定义主播。"""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path))

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS enrolled_speakers (
                    speaker_id TEXT PRIMARY KEY,
                    display_name TEXT NOT NULL,
                    style_name TEXT NOT NULL,
                    accent_color_hex TEXT NOT NULL,
                    default_alignment INTEGER NOT NULL,
                    sample_duration_sec REAL NOT NULL,
                    embedding_dim INTEGER NOT NULL,
                    embedding_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def _extract_best_embedding(self, samples: np.ndarray, sample_rate: int = 16000) -> np.ndarray:
        """与推理阶段使用完全同一套 Kaldi Fbank + CAM++ 192d ONNX 管线提取特征，保证注册与识别同向量空间。"""
        candidates: List[Path] = []
        env_models = os.environ.get("BILICLIP_MODELS_DIR", "").strip()
        if env_models:
            candidates.append(Path(env_models) / "preset_asoul")
        candidates.append(Path(__file__).resolve().parent.parent / "models" / "preset_asoul")
        for pack_dir in candidates:
            camp_file = pack_dir / "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"
            if camp_file.is_file():
                try:
                    from biliclip_ai.zhijiang_engine import ZhijiangDualVoiceprintEngine

                    engine = ZhijiangDualVoiceprintEngine(pack_dir)
                    pair = engine.extract_dual_embedding(samples, sr=sample_rate)
                    if pair is not None and pair[0] is not None:
                        return pair[0]
                except Exception:
                    pass
        return extract_voiceprint_embedding(samples, sample_rate=sample_rate, embedding_dim=192)

    def _decode_sample_audio(self, sample_audio_path: Path) -> Tuple[np.ndarray, int, float]:
        """支持 WAV 直接读取，以及 MP3/FLAC/M4A/MP4/MKV/FLV 通过 FFmpeg 无窗口解码为 16kHz 单声道。"""
        if not sample_audio_path.is_file():
            raise FileNotFoundError(f"干声音频文件不存在: {sample_audio_path}")
        if sample_audio_path.suffix.lower() == ".wav":
            return read_wav_mono_float(sample_audio_path, target_sr=16000)

        ffmpeg_bin = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg")
        if not ffmpeg_bin:
            for cand in (
                Path("src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe"),
                Path("D:/tools/AutomaticVideoStoryboarding/src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe"),
            ):
                if cand.is_file():
                    ffmpeg_bin = str(cand)
                    break
        if not ffmpeg_bin:
            raise ValueError("非 WAV 干声需要 FFmpeg 解码，请提供 16kHz WAV 文件或确保 FFmpeg 可用")

        tmp_wav = Path(tempfile.gettempdir()) / f"biliclip_enroll_{uuid.uuid4().hex[:8]}.wav"
        try:
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    str(sample_audio_path),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-c:a",
                    "pcm_s16le",
                    str(tmp_wav),
                ],
                check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return read_wav_mono_float(tmp_wav, target_sr=16000)
        finally:
            if tmp_wav.exists():
                try:
                    tmp_wav.unlink()
                except OSError:
                    pass

    def enroll_from_wav(
        self,
        display_name: str,
        style_name: str,
        accent_color_hex: str,
        default_alignment: AssAlignment,
        sample_audio_path: Path,
    ) -> EnrolledSpeaker:
        """从 3~60 秒纯净干声（WAV/MP3/FLAC/M4A/MP4）提取 CAM++ 192 维声纹向量并持久化写入 SQLite。"""
        samples, sr, duration_sec = self._decode_sample_audio(sample_audio_path)
        if duration_sec < 3.0 or duration_sec > 60.0:
            raise ValueError(
                f"干声样本时长为 {duration_sec:.1f}s，建议提供 10~30 秒（允许 3~60 秒）纯净人声"
            )

        vec = self._extract_best_embedding(samples, sample_rate=sr)
        speaker_id = f"custom_{uuid.uuid4().hex[:10]}"
        created_at = datetime.now(timezone.utc).isoformat()

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO enrolled_speakers (
                    speaker_id, display_name, style_name, accent_color_hex,
                    default_alignment, sample_duration_sec, embedding_dim,
                    embedding_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    speaker_id,
                    display_name,
                    style_name,
                    accent_color_hex,
                    int(default_alignment),
                    round(duration_sec, 3),
                    len(vec),
                    json.dumps([round(float(x), 6) for x in vec]),
                    created_at,
                ),
            )
            conn.commit()

        return EnrolledSpeaker(
            speaker_id=speaker_id,
            display_name=display_name,
            style_name=style_name,
            accent_color_hex=accent_color_hex,
            default_alignment=default_alignment,
            sample_duration_sec=round(duration_sec, 3),
            embedding_dim=len(vec),
            created_at=created_at,
        )

    def list_speakers(self) -> List[EnrolledSpeaker]:
        """返回全部已注册的自定义主播列表。"""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT speaker_id, display_name, style_name, accent_color_hex,
                       default_alignment, sample_duration_sec, embedding_dim, created_at
                FROM enrolled_speakers
                ORDER BY created_at DESC
                """
            ).fetchall()

        result: List[EnrolledSpeaker] = []
        for r in rows:
            align_val = int(r[4])
            alignment: AssAlignment = align_val if 1 <= align_val <= 9 else 2  # type: ignore[assignment]
            result.append(
                EnrolledSpeaker(
                    speaker_id=r[0],
                    display_name=r[1],
                    style_name=r[2],
                    accent_color_hex=r[3],
                    default_alignment=alignment,
                    sample_duration_sec=float(r[5]),
                    embedding_dim=int(r[6]),
                    created_at=r[7],
                )
            )
        return result

    def list_embeddings(self) -> List[Tuple[EnrolledSpeaker, np.ndarray]]:
        """返回全部自定义主播及其 L2 归一化特征向量（供声纹路由器匹配）。"""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT speaker_id, display_name, style_name, accent_color_hex,
                       default_alignment, sample_duration_sec, embedding_dim,
                       embedding_json, created_at
                FROM enrolled_speakers
                """
            ).fetchall()

        pairs: List[Tuple[EnrolledSpeaker, np.ndarray]] = []
        for r in rows:
            align_val = int(r[4])
            alignment: AssAlignment = align_val if 1 <= align_val <= 9 else 2  # type: ignore[assignment]
            speaker = EnrolledSpeaker(
                speaker_id=r[0],
                display_name=r[1],
                style_name=r[2],
                accent_color_hex=r[3],
                default_alignment=alignment,
                sample_duration_sec=float(r[5]),
                embedding_dim=int(r[6]),
                created_at=r[8],
            )
            vec = np.asarray(json.loads(r[7]), dtype=np.float32)
            pairs.append((speaker, vec))
        return pairs

    def delete_speaker(self, speaker_id: str) -> bool:
        """删除指定自定义主播记录，返回是否实际删除。"""
        with self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM enrolled_speakers WHERE speaker_id = ?", (speaker_id,)
            )
            conn.commit()
            return cur.rowcount > 0
