"""SCN-AI-002 / SCN-AI-003 / FLOW-BILICLIP-002 集成测试：模型包热导入、SQLite 干声库与四阶段叠麦流水线。"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import wave
import zipfile
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from biliclip_ai.server import create_app


def _emit_python_report(project_id: str, payload: dict) -> None:
    if not os.environ.get("VERIFY_RUN_ID"):
        return
    repo_root = Path(__file__).resolve().parents[2]
    proc = subprocess.run(
        ["node", "scripts/scenario/write-suite-report.ts", project_id],
        cwd=str(repo_root),
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    assert proc.returncode == 0


def _write_wav(path: Path, samples: np.ndarray, sr: int = 16000) -> None:
    pcm16 = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm16.tobytes())


def test_flow_biliclip_002_model_import_sqlite_enrollment_and_four_stage_overlap(
    tmp_path: Path,
) -> None:
    # 复制内置 preset_asoul 至隔离测试目录，保证测试零污染
    builtin_src = Path(__file__).resolve().parent.parent / "models" / "preset_asoul"
    models_dir = tmp_path / "models"
    shutil.copytree(
        builtin_src,
        models_dir / "preset_asoul",
        ignore=shutil.ignore_patterns("*.onnx", "*.npz"),
    )
    db_path = tmp_path / "voiceprints.sqlite3"

    app = create_app(models_dir=models_dir, db_path=db_path)
    client = TestClient(app)

    # 1. SCN-AI-002 检查点 1：合法 .zip 声纹模型包热导入 + 缺失 manifest 损坏包拒绝
    valid_zip = tmp_path / "custom_holo_pack.zip"
    custom_manifest = {
        "modelId": "custom_vtuber_pack",
        "displayName": "自定义测试声纹包",
        "version": "1.2.0",
        "sourceRef": "local-test",
        "weightsFile": "model.onnx",
        "weightsReady": False,
        "inferenceMode": "embedding",
        "sampleRate": 16000,
        "featureDim": 80,
        "threshold": 0.70,
        "isBuiltin": False,
        "manifestValid": True,
        "members": [
            {
                "speakerId": "guest_a",
                "displayName": "特邀嘉宾A",
                "accentColorHex": "#34D399",
                "defaultStyleName": "GuestA_Main",
                "defaultAlignment": 2,
            }
        ],
    }
    with zipfile.ZipFile(valid_zip, "w") as zf:
        zf.writestr("manifest.json", json.dumps(custom_manifest, ensure_ascii=False))
        zf.writestr("model.onnx", b"MOCK_ONNX_HEADER")

    resp_ok = client.post("/api/v1/models/import", json={"zipPath": str(valid_zip)})
    assert resp_ok.status_code == 200
    imported = resp_ok.json()
    assert imported["modelId"] == "custom_vtuber_pack"
    assert imported["weightsReady"] is True

    models_list = client.get("/api/v1/models").json()
    assert {m["modelId"] for m in models_list} >= {"preset_asoul", "custom_vtuber_pack"}

    broken_zip = tmp_path / "broken_pack.zip"
    with zipfile.ZipFile(broken_zip, "w") as zf:
        zf.writestr("readme.txt", "no manifest here")
    resp_bad = client.post("/api/v1/models/import", json={"zipPath": str(broken_zip)})
    assert resp_bad.status_code == 400

    # 2. SCN-AI-002 检查点 2：12 秒干声样本提取特征向量并存入 SQLite，验证查询与删除
    sr = 16000
    t_dry = np.linspace(0.0, 12.0, sr * 12, endpoint=False, dtype=np.float32)
    dry_wave = (0.35 * np.sin(2.0 * np.pi * 260.0 * t_dry) + 0.15 * np.sin(2.0 * np.pi * 520.0 * t_dry)).astype(
        np.float32
    )
    dry_wav_path = tmp_path / "new_anchor_12s.wav"
    _write_wav(dry_wav_path, dry_wave, sr=sr)

    enroll_resp = client.post(
        "/api/v1/speakers/enroll",
        json={
            "displayName": "新签约主播",
            "styleName": "NewAnchor_Main",
            "accentColorHex": "#00AEEC",
            "defaultAlignment": 2,
            "sampleAudioPath": str(dry_wav_path),
        },
    )
    assert enroll_resp.status_code == 200
    enrolled = enroll_resp.json()
    assert enrolled["displayName"] == "新签约主播"
    assert enrolled["embeddingDim"] == 192
    assert 11.5 <= enrolled["sampleDurationSec"] <= 12.5

    listed_speakers = client.get("/api/v1/speakers").json()
    assert any(s["speakerId"] == enrolled["speakerId"] for s in listed_speakers)

    # 3. SCN-AI-003：合成包含单人语段 + 静音 + 双人叠麦语段（双独立基频带）的测试 WAV，验证四阶段流水线
    seg1_t = np.linspace(0.0, 1.4, int(sr * 1.4), endpoint=False, dtype=np.float32)
    seg1 = 0.4 * np.sin(2.0 * np.pi * 220.0 * seg1_t)
    silence = np.zeros(int(sr * 0.6), dtype=np.float32)
    seg2_t = np.linspace(0.0, 1.6, int(sr * 1.6), endpoint=False, dtype=np.float32)
    # 同时叠加 210Hz 低频段与 780Hz 高频段模拟双人叠麦
    seg2_overlap = 0.38 * np.sin(2.0 * np.pi * 210.0 * seg2_t) + 0.36 * np.sin(
        2.0 * np.pi * 780.0 * seg2_t
    )
    clip_wav_path = tmp_path / "clip_with_overlap.wav"
    _write_wav(clip_wav_path, np.concatenate([seg1, silence, seg2_overlap]), sr=sr)

    tr_resp = client.post(
        "/api/v1/transcribe",
        json={
            "clipId": "clip-overlap-demo",
            "mediaPath": str(clip_wav_path),
            "modelId": "preset_asoul",
            "threshold": 0.72,
            "enableVocalSeparation": True,
            "enableOverlapDetection": True,
            "videoWidth": 1920,
            "videoHeight": 1080,
        },
    )
    assert tr_resp.status_code == 200
    tr = tr_resp.json()

    # 验证 ASS 结构与词级时间戳
    doc = tr["document"]
    assert doc["playResX"] == 1920
    assert doc["playResY"] == 1080
    assert len(doc["styles"]) >= 6
    assert len(doc["lines"]) >= 3
    assert all(len(line["words"]) > 0 for line in doc["lines"])
    assert tr["assText"].startswith("\ufeff[Script Info]")
    assert tr["vocalTrackPath"] is not None

    # 验证双人叠麦拆分：存在同时间戳两条 isOverlap=True 字幕，分别包含 {\an2} 与 {\an8}
    overlap_lines = [line for line in doc["lines"] if line["isOverlap"]]
    assert len(overlap_lines) >= 2
    assert any(line["rawAssTags"] == "{\\an2}" for line in overlap_lines)
    assert any(line["rawAssTags"] == "{\\an8}" for line in overlap_lines)
    top_line = next(line for line in overlap_lines if line["rawAssTags"] == "{\\an8}")
    bottom_line = next(line for line in overlap_lines if line["rawAssTags"] == "{\\an2}")
    assert top_line["startSec"] == bottom_line["startSec"]
    assert top_line["endSec"] == bottom_line["endSec"]

    # 验证自定义主播删除接口
    del_resp = client.delete(f"/api/v1/speakers/{enrolled['speakerId']}")
    assert del_resp.status_code == 200
    assert len(client.get("/api/v1/speakers").json()) == 0

    _emit_python_report(
        "python-integration",
        {
            "cases": [
                {
                    "scenarioId": "SCN-AI-002",
                    "caseKey": "model-pack-import-and-speaker-enrollment",
                    "kind": "behavior",
                    "status": "passed",
                    "passedChecks": [
                        "zip-model-pack-validated-and-registered",
                        "custom-speaker-sqlite-enrolled",
                    ],
                },
                {
                    "scenarioId": "SCN-AI-003",
                    "caseKey": "four-stage-ai-transcribe-and-overlap",
                    "kind": "behavior",
                    "status": "passed",
                    "passedChecks": [
                        "four-stage-pipeline-produces-ass",
                        "overlap-speech-split-top-bottom",
                    ],
                },
            ],
            "flows": [
                {
                    "flowId": "FLOW-BILICLIP-002",
                    "status": "passed",
                }
            ],
        },
    )
