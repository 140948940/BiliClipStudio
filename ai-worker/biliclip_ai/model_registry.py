"""声纹 ModelPack 插件规范注册表、第三方 .zip 安全校验导入与多模式（embedding / classifier）路由器。"""

from __future__ import annotations

import hashlib
import json
import shutil
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

from biliclip_ai.schemas import AssStyle, VoiceprintMemberSlot, VoiceprintModelPack
from biliclip_ai.voiceprint_db import VoiceprintSqliteStore, cosine_similarity


def _deterministic_member_centroid(model_id: str, speaker_id: str, dim: int = 192) -> np.ndarray:
    """在未放置真实 ONNX 权重文件时，为成员生成可复现的正交化原型向量用于离线自检与确定性回退。"""
    seed_bytes = hashlib.sha256(f"{model_id}:{speaker_id}".encode("utf-8")).digest()
    seed = int.from_bytes(seed_bytes[:4], "big")
    rng = np.random.default_rng(seed)
    vec = rng.standard_normal(dim).astype(np.float32)
    norm = float(np.linalg.norm(vec))
    return (vec / norm) if norm > 1e-8 else vec


class ModelPackRegistry:
    """扫描 `ai-worker/models/<model_id>/manifest.json` 并支持热加载与第三方 `.zip` 模型包导入。"""

    def __init__(self, models_dir: Path, fallback_models_dir: Optional[Path] = None) -> None:
        self.models_dir = models_dir
        self.fallback_models_dir = fallback_models_dir
        self.models_dir.mkdir(parents=True, exist_ok=True)

    def _search_roots(self) -> List[Path]:
        roots = [self.models_dir]
        if (
            self.fallback_models_dir is not None
            and self.fallback_models_dir.is_dir()
            and self.fallback_models_dir.resolve() != self.models_dir.resolve()
        ):
            roots.append(self.fallback_models_dir)
        return roots

    def resolve_pack_dir(self, model_id: str) -> Path:
        """定位指定声纹包的实际目录（优先用户模型目录中已含权重的目录，其次内置/开发目录）。"""
        primary_dir = self.models_dir / model_id
        fallback_dir = (
            (self.fallback_models_dir / model_id)
            if self.fallback_models_dir is not None
            else None
        )
        if primary_dir.is_dir() and any(primary_dir.glob("*.onnx")):
            return primary_dir
        if fallback_dir is not None and fallback_dir.is_dir() and any(fallback_dir.glob("*.onnx")):
            return fallback_dir
        if (primary_dir / "manifest.json").is_file():
            return primary_dir
        if fallback_dir is not None and (fallback_dir / "manifest.json").is_file():
            return fallback_dir
        return primary_dir

    def list_packs(self) -> List[VoiceprintModelPack]:
        """热扫描目录中全部合法声纹模型包清单（合并用户模型目录与回退目录）。"""
        by_id: Dict[str, VoiceprintModelPack] = {}
        for root in self._search_roots():
            for manifest_path in sorted(root.glob("*/manifest.json")):
                try:
                    pack = VoiceprintModelPack.model_validate_json(
                        manifest_path.read_text(encoding="utf-8")
                    )
                    resolved_dir = self.resolve_pack_dir(pack.model_id)
                    pack.weights_ready = (resolved_dir / pack.weights_file).is_file()
                    pack.manifest_valid = True
                    if pack.model_id not in by_id or pack.weights_ready:
                        by_id[pack.model_id] = pack
                except ValueError:
                    continue
        packs = list(by_id.values())
        # 内置 preset_asoul 永远排在首位
        packs.sort(key=lambda p: (0 if p.model_id == "preset_asoul" else 1, p.model_id))
        return packs

    def get_pack(self, model_id: str) -> VoiceprintModelPack:
        """按 model_id 加载指定模型包清单。"""
        manifest_path: Optional[Path] = None
        for root in self._search_roots():
            cand = root / model_id / "manifest.json"
            if cand.is_file():
                manifest_path = cand
                break
        if manifest_path is None:
            raise KeyError(f"未找到声纹模型包: {model_id}")
        pack = VoiceprintModelPack.model_validate_json(manifest_path.read_text(encoding="utf-8"))
        resolved_dir = self.resolve_pack_dir(model_id)
        pack.weights_ready = (resolved_dir / pack.weights_file).is_file()
        return pack

    def load_default_styles(self, model_id: str) -> List[AssStyle]:
        """加载模型包自带的 `default_styles.json`，缺失时依据成员应援色自动生成。"""
        pack = self.get_pack(model_id)
        styles_file: Optional[Path] = None
        for root in self._search_roots():
            cand = root / model_id / "default_styles.json"
            if cand.is_file():
                styles_file = cand
                break
        if styles_file is not None:
            raw = json.loads(styles_file.read_text(encoding="utf-8"))
            return [AssStyle.model_validate(item) for item in raw]

        styles: List[AssStyle] = []
        for member in pack.members:
            styles.append(
                AssStyle(
                    name=member.default_style_name,
                    speaker_id=member.speaker_id,
                    speaker_label=member.display_name,
                    primary_color_hex=member.accent_color_hex,
                    alignment=member.default_alignment,
                )
            )
        styles.append(
            AssStyle(
                name="Default",
                speaker_id="unknown",
                speaker_label="Default",
                font_name="Arial",
                font_size=48,
                primary_color_hex="#FFFFFF",
                secondary_color_hex="#FF0000",
                outline_color_hex="#000000",
                back_color_hex="#000000",
                bold=False,
                outline_width=2.0,
                shadow_depth=2.0,
                alignment=2,
                margin_l=10,
                margin_r=10,
                margin_v=10,
            )
        )
        return styles

    def import_zip_pack(self, zip_path: Path) -> VoiceprintModelPack:
        """
        安全校验并热导入第三方 `.zip` 声纹模型包：
        - 严格拦截 Zip Slip 路径穿越；
        - 校验根目录或单一子目录下的 `manifest.json` 是否符合 `VoiceprintModelPack` 契约；
        - 解压注册至 `models/<model_id>/`。
        """
        if not zip_path.is_file() or not zipfile.is_zipfile(zip_path):
            raise ValueError("提供的文件不是有效的 .zip 压缩包")

        with zipfile.ZipFile(zip_path, "r") as zf:
            names = zf.namelist()
            for member_name in names:
                norm = Path(member_name)
                if norm.is_absolute() or ".." in norm.parts:
                    raise ValueError(f"检测到非法压缩包路径穿越条目: {member_name}")

            manifest_candidates = [n for n in names if Path(n).name == "manifest.json"]
            if not manifest_candidates:
                raise ValueError("模型包中缺少必需的 manifest.json 文件")

            manifest_member = sorted(manifest_candidates, key=len)[0]
            manifest_raw = zf.read(manifest_member).decode("utf-8")
            pack = VoiceprintModelPack.model_validate_json(manifest_raw)
            if not pack.model_id or "/" in pack.model_id or "\\" in pack.model_id or ".." in pack.model_id:
                raise ValueError(f"非法的 modelId: {pack.model_id}")

            target_dir = self.models_dir / pack.model_id
            if target_dir.exists():
                shutil.rmtree(target_dir)
            target_dir.mkdir(parents=True, exist_ok=True)

            prefix = str(Path(manifest_member).parent)
            prefix = "" if prefix == "." else prefix.rstrip("/") + "/"

            for info in zf.infolist():
                if info.is_dir():
                    continue
                rel = info.filename
                if prefix and rel.startswith(prefix):
                    rel = rel[len(prefix) :]
                if not rel:
                    continue
                dest = (target_dir / rel).resolve()
                if not str(dest).startswith(str(target_dir.resolve())):
                    raise ValueError(f"目标解压路径越界: {rel}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(zf.read(info.filename))

        pack.is_builtin = False
        pack.manifest_valid = True
        pack.weights_ready = (self.models_dir / pack.model_id / pack.weights_file).is_file()
        return pack


class SpeakerMatch:
    """单次声纹匹配命中结果。"""

    def __init__(
        self,
        speaker_id: str,
        speaker_label: str,
        style_name: str,
        score: float,
    ) -> None:
        self.speaker_id = speaker_id
        self.speaker_label = speaker_label
        self.style_name = style_name
        self.score = score


class VoiceprintRouter:
    """支持 `embedding`（余弦相似度）与 `classifier`（分类概率）双模式的声纹插件路由器。"""

    def __init__(
        self,
        pack: VoiceprintModelPack,
        pack_dir: Path,
        sqlite_store: Optional[VoiceprintSqliteStore] = None,
    ) -> None:
        self.pack = pack
        self.pack_dir = pack_dir
        self.sqlite_store = sqlite_store
        self._centroids: Dict[str, np.ndarray] = self._load_member_centroids()
        self._onnx_session: object = self._try_load_onnx_session()

    def _try_load_onnx_session(self) -> object:
        weight_path = self.pack_dir / self.pack.weights_file
        if not weight_path.is_file():
            return None
        try:
            import onnxruntime as ort  # type: ignore[import-not-found]

            return ort.InferenceSession(str(weight_path), providers=["CPUExecutionProvider"])
        except Exception:
            return None

    def _load_member_centroids(self) -> Dict[str, np.ndarray]:
        centroids_file = self.pack_dir / "centroids.json"
        if centroids_file.is_file():
            raw = json.loads(centroids_file.read_text(encoding="utf-8"))
            return {k: np.asarray(v, dtype=np.float32) for k, v in raw.items()}
        return {
            m.speaker_id: _deterministic_member_centroid(self.pack.model_id, m.speaker_id)
            for m in self.pack.members
        }

    def match_embedding(
        self,
        embedding: np.ndarray,
        threshold: Optional[float] = None,
    ) -> List[SpeakerMatch]:
        """
        按余弦相似度匹配所有候选声纹（内置模型成员 + SQLite 自定义录入主播），
        返回按得分降序排列的候选列表；若最高分低于阈值，返回单条 `unknown`。
        """
        eff_threshold = self.pack.threshold if threshold is None else threshold
        candidates: List[SpeakerMatch] = []

        for member in self.pack.members:
            centroid = self._centroids.get(member.speaker_id)
            if centroid is None:
                continue
            score = cosine_similarity(embedding, centroid)
            candidates.append(
                SpeakerMatch(
                    speaker_id=member.speaker_id,
                    speaker_label=member.display_name,
                    style_name=member.default_style_name,
                    score=score,
                )
            )

        if self.sqlite_store is not None:
            for enrolled, vec in self.sqlite_store.list_embeddings():
                score = cosine_similarity(embedding, vec)
                candidates.append(
                    SpeakerMatch(
                        speaker_id=enrolled.speaker_id,
                        speaker_label=enrolled.display_name,
                        style_name=enrolled.style_name,
                        score=score,
                    )
                )

        candidates.sort(key=lambda c: c.score, reverse=True)
        above = [c for c in candidates if c.score >= eff_threshold]
        if not above:
            top_score = max(0.0, candidates[0].score) if candidates else 0.0
            return [
                SpeakerMatch(
                    speaker_id="unknown",
                    speaker_label="Default",
                    style_name="Default",
                    score=top_score,
                )
            ]
        return above

    def match_classifier_logits(
        self,
        logits: np.ndarray,
        threshold: Optional[float] = None,
    ) -> List[SpeakerMatch]:
        """针对 `classifier` 推理模式，将分类输出 logits 做 softmax 后映射至成员列表并执行阈值过滤。"""
        eff_threshold = self.pack.threshold if threshold is None else threshold
        shifted = logits - np.max(logits)
        probs = np.exp(shifted) / np.sum(np.exp(shifted))

        candidates: List[SpeakerMatch] = []
        for idx, member in enumerate(self.pack.members):
            if idx >= len(probs):
                break
            candidates.append(
                SpeakerMatch(
                    speaker_id=member.speaker_id,
                    speaker_label=member.display_name,
                    style_name=member.default_style_name,
                    score=float(probs[idx]),
                )
            )
        candidates.sort(key=lambda c: c.score, reverse=True)
        above = [c for c in candidates if c.score >= eff_threshold]
        if not above:
            top_score = candidates[0].score if candidates else 0.0
            return [
                SpeakerMatch(
                    speaker_id="unknown",
                    speaker_label="Default",
                    style_name="Default",
                    score=top_score,
                )
            ]
        return above

    def get_member_slot(self, speaker_id: str) -> Optional[VoiceprintMemberSlot]:
        """按 speaker_id 查找模型包内的成员元数据。"""
        for m in self.pack.members:
            if m.speaker_id == speaker_id:
                return m
        return None
