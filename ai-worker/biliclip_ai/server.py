"""BiliClip Studio AI Sidecar 完整 FastAPI 服务入口。"""

from __future__ import annotations

import os
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from biliclip_ai.model_registry import ModelPackRegistry
from biliclip_ai.pipeline import run_four_stage_pipeline
from biliclip_ai.schemas import (
    AiTranscribeRequest,
    AiTranscribeResult,
    AiWorkerHealth,
    EnrolledSpeaker,
    EnrollSpeakerRequest,
    ImportModelPackRequest,
    VoiceprintModelPack,
)
from biliclip_ai.voiceprint_db import VoiceprintSqliteStore


def _resolve_models_and_data_dirs(
    models_dir: Optional[Path] = None,
    db_path: Optional[Path] = None,
) -> tuple[Path, Optional[Path], Path]:
    base_dir = Path(__file__).resolve().parent.parent
    builtin_models_dir = base_dir / "models"
    env_models = os.environ.get("BILICLIP_MODELS_DIR", "").strip()
    env_data = os.environ.get("BILICLIP_DATA_DIR", "").strip()

    if models_dir is not None:
        resolved_models_dir = models_dir
        fallback_models_dir: Optional[Path] = None
    elif env_models:
        resolved_models_dir = Path(env_models)
        fallback_models_dir = builtin_models_dir if builtin_models_dir.is_dir() else None
    else:
        resolved_models_dir = builtin_models_dir
        fallback_models_dir = None

    if db_path is not None:
        resolved_db_path = db_path
    elif env_data:
        resolved_db_path = Path(env_data) / "voiceprints.sqlite3"
    else:
        resolved_db_path = base_dir / "data" / "voiceprints.sqlite3"

    return resolved_models_dir, fallback_models_dir, resolved_db_path


def create_app(
    models_dir: Optional[Path] = None,
    db_path: Optional[Path] = None,
) -> FastAPI:
    """构造可依赖注入模型目录与 SQLite 路径的 FastAPI 实例（支持无侵入集成测试）。"""
    resolved_models_dir, fallback_models_dir, resolved_db_path = _resolve_models_and_data_dirs(
        models_dir, db_path
    )

    registry = ModelPackRegistry(resolved_models_dir, fallback_models_dir=fallback_models_dir)
    sqlite_store = VoiceprintSqliteStore(resolved_db_path)

    api = FastAPI(title="BiliClip Studio AI Worker", version="0.1.0")
    api.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @api.get("/health", response_model=AiWorkerHealth)
    def get_health() -> AiWorkerHealth:
        port = os.environ.get("BILICLIP_AI_PORT", "18421")
        backend = "numpy-fbank"
        device = "cpu"
        vram_used_mb = 0
        vram_total_mb = 0
        try:
            import onnxruntime  # type: ignore[import-not-found]

            _ = onnxruntime.__version__
            backend = "onnxruntime"
        except ImportError:
            pass
        try:
            import torch  # type: ignore[import-not-found]

            if torch.cuda.is_available():
                device = "cuda"
                vram_used_mb = int(torch.cuda.memory_allocated(0) / (1024 * 1024))
                vram_total_mb = int(torch.cuda.get_device_properties(0).total_memory / (1024 * 1024))
                backend = "qwen3-asr+onnxruntime"
        except ImportError:
            pass
        return AiWorkerHealth(
            ready=True,
            endpoint=f"http://127.0.0.1:{port}",
            device=device,
            vram_used_mb=vram_used_mb,
            vram_total_mb=vram_total_mb,
            active_model_id="preset_asoul",
            runtime_backend=backend,
        )

    @api.get("/api/v1/models", response_model=List[VoiceprintModelPack])
    def list_models() -> List[VoiceprintModelPack]:
        return registry.list_packs()

    @api.post("/api/v1/models/import", response_model=VoiceprintModelPack)
    def import_model_pack(req: ImportModelPackRequest) -> VoiceprintModelPack:
        try:
            return registry.import_zip_pack(Path(req.zip_path))
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @api.get("/api/v1/speakers", response_model=List[EnrolledSpeaker])
    def list_speakers() -> List[EnrolledSpeaker]:
        return sqlite_store.list_speakers()

    @api.post("/api/v1/speakers/enroll", response_model=EnrolledSpeaker)
    def enroll_speaker(req: EnrollSpeakerRequest) -> EnrolledSpeaker:
        try:
            return sqlite_store.enroll_from_wav(
                display_name=req.display_name,
                style_name=req.style_name,
                accent_color_hex=req.accent_color_hex,
                default_alignment=req.default_alignment,
                sample_audio_path=Path(req.sample_audio_path),
            )
        except (ValueError, FileNotFoundError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @api.delete("/api/v1/speakers/{speaker_id}")
    def delete_speaker(speaker_id: str) -> dict[str, bool]:
        removed = sqlite_store.delete_speaker(speaker_id)
        if not removed:
            raise HTTPException(status_code=404, detail=f"未找到说话人: {speaker_id}")
        return {"deleted": True}

    @api.post("/api/v1/transcribe", response_model=AiTranscribeResult)
    def transcribe(req: AiTranscribeRequest) -> AiTranscribeResult:
        try:
            return run_four_stage_pipeline(req, registry, sqlite_store)
        except (KeyError, ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return api


app = create_app()


def _find_available_port(start_port: int, max_attempts: int = 64) -> int:
    """从 start_port 开始顺序探测 n, n+1, n+2... 第一个未被占用的本地回环端口。"""
    import socket

    for offset in range(max_attempts):
        candidate = start_port + offset
        if candidate > 65535:
            break
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", candidate))
                return candidate
            except OSError:
                continue
    return start_port


def main() -> None:
    """命令行启动本地 FastAPI Sidecar（端口冲突时自动顺延 n+1, n+2...）。"""
    import uvicorn

    preferred = int(os.environ.get("BILICLIP_AI_PORT", "18421"))
    chosen = _find_available_port(preferred)
    os.environ["BILICLIP_AI_PORT"] = str(chosen)
    uvicorn.run(app, host="127.0.0.1", port=chosen)


if __name__ == "__main__":
    main()
