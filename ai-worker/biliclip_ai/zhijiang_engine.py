"""
枝江 6 人双模型声纹识别引擎（1:1 继承 RicojrH/zhijiang-database 架构）：
- 底层双 ONNX 特征提取：CAM++ 192d (`3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx`)
  + WeSpeaker CN-Celeb ResNet34-LM 256d (`wespeaker_zh_cnceleb_resnet34_LM.onnx`)；
- 特征提取与 sherpa-onnx / zhijiang-database 位级对齐：80 维 Kaldi Fbank (`povey` 窗、
  `low_freq=20`、`high_freq=-400`、`snip_edges=False`、`dither=0.0`，CAM++ 做 CMN 减均值)；
- 448 维融合特征 `L2Norm([0.75 * vc_192, 0.25 * vw_256])` + 校准 Softmax 判别头 (`zhijiang_6members_v3.npz`)
  + Top-5 余弦拒识线 (`reject_cos_th=0.36`) + 双人叠麦/合唱判定；
- 当 `zhijiang_6members_v3.npz` 尚未放入目录时，仍基于真实双 ONNX 448 维向量执行精确的声纹聚类与 SQLite 自定义主播匹配。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from biliclip_ai.voiceprint_db import compute_fbank_80

CAMP_MODEL_NAME = "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"
WESP_MODEL_NAME = "wespeaker_zh_cnceleb_resnet34_LM.onnx"
BANK_FILE_NAME = "zhijiang_6members_v3.npz"

ZHIJIANG_MEMBERS = ("嘉然", "贝拉", "乃琳", "向晚", "心宜", "思诺")
MEMBER_NAME_TO_ID = {
    "嘉然": ("diana", "嘉然"),
    "贝拉": ("bella", "贝拉"),
    "乃琳": ("eileen", "乃琳"),
    "向晚": ("ava", "向晚"),
    "心宜": ("xinyi", "心宜"),
    "思诺": ("sinuo", "思诺"),
}


def l2_norm(arr: np.ndarray) -> np.ndarray:
    """对最后一维执行 L2 归一化。"""
    return arr / np.maximum(np.linalg.norm(arr, axis=-1, keepdims=True), 1e-8)


def fit_calibrated_classifier(
    x_camp: np.ndarray,
    x_wesp: np.ndarray,
    y: np.ndarray,
    num_classes: int = 6,
    *,
    w_camp: float = 0.75,
    w_wesp: float = 0.25,
    l2: float = 5e-4,
    steps: int = 1200,
    lr: float = 3.0,
) -> Tuple[np.ndarray, np.ndarray]:
    """与 RicojrH/zhijiang-database 完全一致的 448 维校准 Softmax 多分类判别头训练函数。"""
    x_joint = l2_norm(np.hstack([w_camp * x_camp, w_wesp * x_wesp])).astype(np.float64)
    n, f_dim = x_joint.shape
    w_mat = np.zeros((f_dim, num_classes), dtype=np.float64)
    b_vec = np.zeros(num_classes, dtype=np.float64)
    y_oh = np.eye(num_classes, dtype=np.float64)[y]

    for ep in range(steps):
        logits = x_joint @ w_mat + b_vec
        logits -= logits.max(axis=1, keepdims=True)
        probs = np.exp(logits)
        probs /= probs.sum(axis=1, keepdims=True)
        diff = (probs - y_oh) / max(1, n)
        step = lr / (1.0 + 0.001 * ep)
        w_mat -= step * (x_joint.T @ diff + l2 * w_mat)
        b_vec -= step * diff.sum(axis=0)

    return w_mat.astype(np.float32), b_vec.astype(np.float32)


@dataclass
class DualScoreResult:
    """双模型融合窗口评分结果。"""

    label: str
    speakers: List[str]
    is_overlap: bool
    top1_cos: float
    top1_prob: float
    second_prob: float


class ZhijiangDualVoiceprintEngine:
    """加载 CAM++ 192d + WeSpeaker 256d 双 ONNX 模型与可选 `zhijiang_6members_v3.npz` 分类头。"""

    def __init__(self, model_dir: Path, reject_cos_th: float = 0.36) -> None:
        self.model_dir = model_dir
        self.reject_cos_th = reject_cos_th
        self.w_camp = 0.75
        self.w_wesp = 0.25

        self.camp_path = model_dir / CAMP_MODEL_NAME
        self.wesp_path = model_dir / WESP_MODEL_NAME
        self.bank_path = model_dir / BANK_FILE_NAME

        self._ort_camp: object = None
        self._ort_wesp: object = None
        self._camp_in_name = "x"
        self._wesp_in_name = "feats"
        self._knf: object = None

        self.members: Tuple[str, ...] = ZHIJIANG_MEMBERS
        self.idx_map: Dict[str, int] = {m: i for i, m in enumerate(self.members)}
        self._w_mat: Optional[np.ndarray] = None
        self._b_vec: Optional[np.ndarray] = None
        self._camp_by_cls: Dict[int, np.ndarray] = {}

        self._init_onnx_sessions()
        self._load_npz_bank_if_present()

    @property
    def onnx_ready(self) -> bool:
        """双 ONNX 模型是否均已成功加载至 ONNX Runtime。"""
        return self._ort_camp is not None and self._ort_wesp is not None

    @property
    def camp_ready(self) -> bool:
        """至少 CAM++ 192d ONNX 已就绪。"""
        return self._ort_camp is not None

    @property
    def bank_ready(self) -> bool:
        """`zhijiang_6members_v3.npz` 6 人校准判别头是否已热加载就绪。"""
        return self._w_mat is not None and self._b_vec is not None and len(self._camp_by_cls) > 0

    def _init_onnx_sessions(self) -> None:
        if not self.camp_path.is_file():
            return
        try:
            import onnxruntime as ort  # type: ignore[import-not-found]

            so = ort.SessionOptions()
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            so.log_severity_level = 3
            available = ort.get_available_providers()
            providers = (
                ["CUDAExecutionProvider", "CPUExecutionProvider"]
                if "CUDAExecutionProvider" in available
                else ["CPUExecutionProvider"]
            )
            s_camp = ort.InferenceSession(str(self.camp_path), sess_options=so, providers=providers)
            self._ort_camp = s_camp
            self._camp_in_name = s_camp.get_inputs()[0].name

            if self.wesp_path.is_file():
                s_wesp = ort.InferenceSession(
                    str(self.wesp_path), sess_options=so, providers=providers
                )
                self._ort_wesp = s_wesp
                self._wesp_in_name = s_wesp.get_inputs()[0].name
        except Exception:
            self._ort_camp = None
            self._ort_wesp = None

        try:
            import kaldi_native_fbank as knf  # type: ignore[import-not-found]

            self._knf = knf
        except ImportError:
            self._knf = None

    def _load_npz_bank_if_present(self) -> None:
        if not self.bank_path.is_file():
            return
        data = np.load(self.bank_path, allow_pickle=True)
        self.members = tuple(str(x) for x in data["members"])
        self.idx_map = {m: i for i, m in enumerate(self.members)}
        self._w_mat = np.asarray(data["W"], dtype=np.float32)
        self._b_vec = np.asarray(data["b"], dtype=np.float32)
        x_camp = np.asarray(data["X_camp"], dtype=np.float32)
        y_arr = np.asarray(data["y"], dtype=np.int64)
        self.w_camp = float(data["w_camp"])
        self.w_wesp = float(data["w_wesp"])
        self._camp_by_cls = {i: x_camp[y_arr == i] for i in range(len(self.members))}

    def compute_kaldi_fbank_pair(
        self,
        samples: np.ndarray,
        sr: int = 16000,
    ) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        """
        提取与 zhijiang-database / sherpa-onnx 位级对齐的 80 维 Kaldi Fbank：
        返回 `(fbank_camp_cmn, fbank_wesp_raw)`。
        """
        if len(samples) < int(0.25 * sr):
            return None
        if self._knf is not None:
            opts = self._knf.FbankOptions()
            opts.frame_opts.dither = 0.0
            opts.frame_opts.samp_freq = float(sr)
            opts.frame_opts.snip_edges = False
            opts.frame_opts.window_type = "povey"
            opts.mel_opts.num_bins = 80
            opts.mel_opts.low_freq = 20.0
            opts.mel_opts.high_freq = -400.0
            fb = self._knf.OnlineFbank(opts)
            fb.accept_waveform(sr, (samples * 32768.0).tolist())
            fb.input_finished()
            n_frames = fb.num_frames_ready
            if n_frames < 10:
                return None
            fw = np.stack([fb.get_frame(i) for i in range(n_frames)], axis=0).astype(np.float32)
        else:
            fw = compute_fbank_80(samples, sample_rate=sr, n_mels=80)
            if fw.shape[0] < 10:
                return None
        fc = fw - fw.mean(axis=0, keepdims=True)
        return fc, fw

    def extract_dual_embedding(
        self,
        samples: np.ndarray,
        sr: int = 16000,
    ) -> Optional[Tuple[np.ndarray, Optional[np.ndarray]]]:
        """
        运行真实 CAM++ 192d 与 WeSpeaker 256d ONNX 前向推理，返回 `(vc_192, vj_448)`。
        """
        pair = self.compute_kaldi_fbank_pair(samples, sr=sr)
        if pair is None or self._ort_camp is None:
            return None
        fc, fw = pair
        raw_c = getattr(self._ort_camp, "run")(
            None, {self._camp_in_name: fc[np.newaxis, :, :]}
        )[0]
        vc = l2_norm(np.asarray(raw_c, dtype=np.float32).reshape(-1))

        if self._ort_wesp is None:
            return vc, None

        raw_w = getattr(self._ort_wesp, "run")(
            None, {self._wesp_in_name: fw[np.newaxis, :, :]}
        )[0]
        vw = l2_norm(np.asarray(raw_w, dtype=np.float32).reshape(-1))
        vj = l2_norm(np.concatenate([self.w_camp * vc, self.w_wesp * vw]).astype(np.float32))
        return vc, vj

    def score_with_bank(
        self,
        vc: np.ndarray,
        vj: np.ndarray,
        candidates: Optional[Sequence[str]] = None,
        reject_cos_th: Optional[float] = None,
    ) -> DualScoreResult:
        """
        使用 `zhijiang_6members_v3.npz` 448 维校准分类头 + Top-5 余弦拒识线评分，
        与 `RicojrH/zhijiang-database` 的 `VoiceprintEngine.score_window` 逻辑 1:1 对齐。
        """
        if not self.bank_ready or self._w_mat is None or self._b_vec is None:
            return DualScoreResult("其他/原声", [], False, 0.0, 0.0, 0.0)

        th = self.reject_cos_th if reject_cos_th is None else reject_cos_th
        cand_names = list(candidates) if candidates else list(self.members)
        cidx = [self.idx_map[c] for c in cand_names if c in self.idx_map]
        cands = [self.members[i] for i in cidx]
        if not cands:
            return DualScoreResult("其他/原声", [], False, 0.0, 0.0, 0.0)

        cos_map: Dict[str, float] = {}
        for name, ci in zip(cands, cidx):
            sims = self._camp_by_cls[ci] @ vc
            k = min(5, len(sims))
            cos_map[name] = float(np.partition(sims, -k)[-k:].mean())

        if len(cands) == 1:
            only = cands[0]
            c_sc = cos_map[only]
            if c_sc < th:
                return DualScoreResult("其他/原声", [], False, c_sc, 1.0 - c_sc, 0.0)
            return DualScoreResult(only, [only], False, c_sc, min(0.99, max(0.5, c_sc + 0.25)), 0.0)

        logits = (vj @ self._w_mat + self._b_vec)[cidx].astype(np.float64)
        logits -= logits.max()
        probs = np.exp(logits)
        probs /= probs.sum()
        pmap = {c: float(probs[i]) for i, c in enumerate(cands)}
        ranked = sorted(cands, key=lambda c: pmap[c], reverse=True)
        t1, t2 = ranked[0], ranked[1]
        max_cos = max(cos_map.values())

        if max_cos < th:
            return DualScoreResult("其他/原声", [], False, max_cos, pmap[t1], pmap[t2])

        is_ov = bool(
            cos_map[t1] >= 0.40
            and cos_map[t2] >= 0.40
            and (pmap[t1] - pmap[t2]) <= 0.25
            and pmap[t2] >= 0.30
        )
        if is_ov:
            return DualScoreResult(f"{t1}+{t2}", [t1, t2], True, cos_map[t1], pmap[t1], pmap[t2])

        return DualScoreResult(t1, [t1], False, cos_map[t1], pmap[t1], pmap[t2])
