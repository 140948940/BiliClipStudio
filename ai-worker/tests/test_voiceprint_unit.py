"""SCN-AI-001 单元测试：zhijiang-database 6 人双模型声纹（不含珈乐）、448维校准分类头与阈值回退。"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import numpy as np

from biliclip_ai.model_registry import ModelPackRegistry, VoiceprintRouter
from biliclip_ai.zhijiang_engine import (
    CAMP_MODEL_NAME,
    WESP_MODEL_NAME,
    ZHIJIANG_MEMBERS,
    ZhijiangDualVoiceprintEngine,
    fit_calibrated_classifier,
    l2_norm,
)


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


def test_scn_ai_001_preset_asoul_router_and_threshold(tmp_path: Path) -> None:
    models_dir = Path(__file__).resolve().parent.parent / "models"
    registry = ModelPackRegistry(models_dir)
    pack = registry.get_pack("preset_asoul")

    # 检查点 1：继承 RicojrH/zhijiang-database 6 人精确应援色（不含珈乐）及双模型配置槽位
    assert pack.model_id == "preset_asoul"
    assert "zhijiang-database" in pack.source_ref
    assert pack.weights_file == CAMP_MODEL_NAME
    assert pack.sample_rate == 16000
    assert pack.feature_dim == 80
    assert pack.inference_mode in ("embedding", "classifier")

    color_map = {m.speaker_id: (m.display_name, m.accentColorHex if hasattr(m, "accentColorHex") else m.accent_color_hex) for m in pack.members}
    assert color_map == {
        "diana": ("嘉然", "#E799B0"),
        "bella": ("贝拉", "#DB7D74"),
        "eileen": ("乃琳", "#576690"),
        "ava": ("向晚", "#9AC8E2"),
        "xinyi": ("心宜", "#C93773"),
        "sinuo": ("思诺", "#7252C0"),
    }
    assert "carol" not in color_map

    # 检查点 2：embedding / classifier / 448 维校准分类头与低相似度 unknown 回退
    router = VoiceprintRouter(pack=pack, pack_dir=models_dir / "preset_asoul")
    diana_centroid = router._centroids["diana"]  # noqa: SLF001
    matched = router.match_embedding(diana_centroid, threshold=0.72)
    assert len(matched) >= 1
    assert matched[0].speaker_id == "diana"
    assert matched[0].speaker_label == "嘉然"
    assert matched[0].score > 0.99

    rng = np.random.default_rng(20261207)
    stranger = rng.standard_normal(192).astype(np.float32)
    stranger /= np.linalg.norm(stranger)
    fallback = router.match_embedding(stranger, threshold=0.72)
    assert len(fallback) == 1
    assert fallback[0].speaker_id == "unknown"

    cls_high = router.match_classifier_logits(
        np.array([0.1, 4.5, 0.2, 0.0, -0.3, -0.1]), threshold=0.72
    )
    assert cls_high[0].speaker_id == "bella"
    cls_low = router.match_classifier_logits(
        np.array([0.2, 0.2, 0.2, 0.2, 0.2, 0.2]), threshold=0.72
    )
    assert cls_low[0].speaker_id == "unknown"

    # 校验 448 维校准 Softmax 分类头 + Top-5 余弦拒识线与双人叠麦判定
    x_c = l2_norm(rng.standard_normal((6 * 6, 192)).astype(np.float32))
    x_w = l2_norm(rng.standard_normal((6 * 6, 256)).astype(np.float32))
    y = np.repeat(np.arange(6, dtype=np.int64), 6)
    # 令每类样本围绕各自原型聚集
    for c_i in range(6):
        proto_c = x_c[c_i * 6].copy()
        proto_w = x_w[c_i * 6].copy()
        x_c[c_i * 6 : (c_i + 1) * 6] = l2_norm(proto_c + 0.05 * rng.standard_normal((6, 192)).astype(np.float32))
        x_w[c_i * 6 : (c_i + 1) * 6] = l2_norm(proto_w + 0.05 * rng.standard_normal((6, 256)).astype(np.float32))
    w_mat, b_vec = fit_calibrated_classifier(x_c, x_w, y, num_classes=6, steps=300)
    assert w_mat.shape == (448, 6)
    assert b_vec.shape == (6,)

    np.savez(
        tmp_path / "zhijiang_6members_v3.npz",
        members=np.asarray(ZHIJIANG_MEMBERS),
        W=w_mat,
        b=b_vec,
        X_camp=x_c,
        y=y,
        w_camp=np.float32(0.75),
        w_wesp=np.float32(0.25),
    )
    eng = ZhijiangDualVoiceprintEngine(tmp_path)
    assert eng.bank_ready
    vc_test = x_c[4 * 6]  # 心宜
    vw_test = x_w[4 * 6]
    vj_test = l2_norm(np.concatenate([0.75 * vc_test, 0.25 * vw_test]).astype(np.float32))
    scored = eng.score_with_bank(vc_test, vj_test)
    assert scored.label == "心宜"
    assert scored.top1_cos > 0.65
    assert scored.top1_prob > 0.90

    # 若真实双 ONNX 模型已下载到 preset_asoul，顺便验证真实前向推理维度（192d & 448d）
    real_dir = models_dir / "preset_asoul"
    if (real_dir / CAMP_MODEL_NAME).is_file() and (real_dir / WESP_MODEL_NAME).is_file():
        real_eng = ZhijiangDualVoiceprintEngine(real_dir)
        assert real_eng.onnx_ready
        t = np.linspace(0.0, 1.2, 16000 * 12 // 10, endpoint=False, dtype=np.float32)
        wave_sample = (0.3 * np.sin(2.0 * np.pi * 240.0 * t)).astype(np.float32)
        pair = real_eng.extract_dual_embedding(wave_sample, sr=16000)
        assert pair is not None
        assert pair[0].shape == (192,)
        assert pair[1] is not None and pair[1].shape == (448,)

    _emit_python_report(
        "python-unit",
        {
            "cases": [
                {
                    "scenarioId": "SCN-AI-001",
                    "caseKey": "preset-asoul-router-and-threshold",
                    "kind": "module",
                    "status": "passed",
                    "passedChecks": ["asoul-manifest-slot-valid", "threshold-unknown-fallback"],
                }
            ]
        },
    )
