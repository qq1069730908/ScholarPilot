"""Pinned local BM25/CLIP retrieval, adapted from Top-Conf Figure Gallery (MIT).

The ranking weights and concept expansion follow forge/retrieval.mjs.
See UPSTREAM_LICENSE.txt. Paper images retain their original licenses.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import threading
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any
from urllib.parse import quote, urlsplit

import httpx
from nanobot.security.network import validate_url_target

from research_ext.figures.forge_runtime import prompt as forge_retrieval
from research_ext.figures.models import FigureError, digest
from research_ext.figures.store import atomic_bytes, atomic_json

if TYPE_CHECKING:
    from onnxruntime import InferenceSession
    from tokenizers import Tokenizer

UPSTREAM = "https://raw.githubusercontent.com/qwdwqfwq/topconf-paper-figure-gallery"
PINNED_REVISION = "ad9e7e31b43a4ba0d1fdee389f4345528d640052"


def download(url: str, *, limit: int = 100 * 1024 * 1024) -> bytes:
    ok, reason = validate_url_target(url)
    if not ok:
        raise FigureError(409, "RESOURCE_NOT_READY", "图例资源地址不可访问：" + reason)
    try:
        with httpx.stream("GET", url, timeout=90, follow_redirects=False) as response:
            response.raise_for_status()
            chunks, size = [], 0
            for chunk in response.iter_bytes():
                size += len(chunk)
                if size > limit:
                    raise FigureError(413, "RESOURCE_TOO_LARGE", "资源超过允许大小。")
                chunks.append(chunk)
            return b"".join(chunks)
    except httpx.HTTPError:
        raise FigureError(409, "RESOURCE_NOT_READY", "公共图例资源暂时无法下载，请使用本机缓存或稍后重试。", retryable=True) from None


def inspect_image(content: bytes) -> str:
    from io import BytesIO

    from PIL import Image
    try:
        if len(content) > 12 * 1024 * 1024:
            raise ValueError
        with Image.open(BytesIO(content)) as image:
            if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 25_000_000:
                raise ValueError
            mime = Image.MIME[image.format]
            image.verify()
        return mime
    except (OSError, ValueError, TypeError, RuntimeError, SyntaxError, Image.DecompressionBombError):
        raise FigureError(409, "RESOURCE_NOT_READY", "参考图不是有效的允许格式图片。") from None


class FigureGallery:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self._lock = threading.RLock()
        self._loaded_revision = ""
        self._model: InferenceSession | None = None
        self._tokenizer: Tokenizer | None = None
        self._semantic_error = ""
        self.figures: list[dict[str, Any]] = []
        self.by_id: dict[str, dict[str, Any]] = {}
        self._index: dict[str, Any] | None = None

    def _file(self, base: Path, name: str) -> Path:
        path = (base / name).resolve()
        if not path.is_relative_to(self.root):
            raise FigureError(403, "SCOPE_FORBIDDEN", "图库资源路径无效。")
        return path

    def load(self, *, revision: str | None = None) -> None:
        with self._lock:
            try:
                if revision is None:
                    active = json.loads(self._file(self.root, "active.json").read_text("utf-8"))
                    revision = active["revision"]
                if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}", revision):
                    raise ValueError
                base = self._file(self.root, "versions/" + revision)
                signature = (revision, self._file(base, "manifest.json").stat().st_mtime_ns)
                if signature == getattr(self, "_loaded_signature", None):
                    return
                manifest = json.loads(self._file(base, "manifest.json").read_text("utf-8"))
                if not isinstance(manifest, dict) or not isinstance(manifest.get("files"), dict) or manifest.get("revision") != revision or not {"figures.json", "ids.json", "bm25.json"}.issubset(manifest["files"]):
                    raise ValueError("manifest incomplete")
                for name, expected in manifest["files"].items():
                    if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
                        raise ValueError("invalid checksum")
                    if hashlib.sha256(self._file(base, name).read_bytes()).hexdigest() != expected:
                        raise ValueError("checksum mismatch")
                figs = json.loads(self._file(base, "figures.json").read_text("utf-8"))
                ids = json.loads(self._file(base, "ids.json").read_text("utf-8"))
                bm = json.loads(self._file(base, "bm25.json").read_text("utf-8"))
                if not isinstance(figs, list) or not isinstance(ids, list) or not isinstance(bm, dict) or not isinstance(bm.get("docs"), list) or not figs or len(figs) != len(ids) or len(bm["docs"]) != len(ids):
                    raise ValueError("row count mismatch")
                if [f["id"] for f in figs] != ids or len(set(ids)) != len(ids):
                    raise ValueError("id alignment mismatch")
                for f in figs:
                    if not isinstance(f, dict) or not isinstance(f.get("title"), str) or not isinstance(f.get("image"), str):
                        raise TypeError("invalid figure metadata")
                    image = PurePosixPath(f["image"])
                    if image.is_absolute() or ".." in image.parts or "\\" in f["image"] or image.parts[0] != "images":
                        raise ValueError("image path invalid")
                for name in ("image_emb.bin", "text_emb.bin"):
                    if name in manifest["files"] and self._file(base, name).stat().st_size != len(ids) * 512 * 4:
                        raise ValueError("vector dimensions mismatch")
                if not all(isinstance(row, list) and all(isinstance(word, str) for word in row) for row in bm["docs"]):
                    raise ValueError("invalid keyword index")
                self.figures, self.by_id = figs, {f["id"]: f for f in figs}
                self._index_data = {"figs": [{"id": f["id"], "title": f["title"]} for f in figs], "ids": ids, "bm": bm}
                self._index = None
                self.base, self.manifest = base, manifest
                self._loaded_revision = revision
                self._loaded_signature = signature
                self._model = self._tokenizer = None
                self._semantic_error = ""
            except (OSError, ValueError, KeyError, TypeError, IndexError):
                raise FigureError(409, "RESOURCE_NOT_READY", "图库资源未安装或校验失败，请运行 prepare_figure_gallery.py。") from None

    def capabilities(self) -> dict[str, Any]:
        try:
            self.load()
        except FigureError as exc:
            return {"ready": False, "semantic_available": False, "count": 0, "reason": exc.message}
        semantic = all(name in self.manifest["files"] for name in ("image_emb.bin", "text_emb.bin", "tokenizer.json", "text_model_quantized.onnx"))
        semantic = semantic and all(importlib.util.find_spec(name) is not None for name in ("numpy", "onnxruntime", "tokenizers"))
        return {"ready": True, "count": len(self.figures), "revision": self._loaded_revision,
                "semantic_available": bool(semantic and not self._semantic_error),
                "retrieval_mode": "hybrid" if semantic and not self._semantic_error else "bm25",
                "reason": self._semantic_error or ("" if semantic else "未安装语义检索资源或推理依赖，当前使用关键词检索。")}

    def _scores(self, query: str) -> tuple[Any, Any]:
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer
        if self._model is None:
            model = ort.InferenceSession(str(self._file(self.base, "text_model_quantized.onnx")), providers=["CPUExecutionProvider"])
            tokenizer = Tokenizer.from_file(str(self._file(self.base, "tokenizer.json")))
            tokenizer.enable_truncation(max_length=77)
            self._model, self._tokenizer = model, tokenizer
        assert self._tokenizer is not None
        encoded = self._tokenizer.encode(query)
        ids = np.array([encoded.ids], dtype=np.int64)
        attention = np.ones_like(ids)
        feeds = {"input_ids": ids, "attention_mask": attention, "position_ids": np.arange(ids.shape[1], dtype=np.int64)[None, :]}
        values = self._model.run(None, {item.name: feeds[item.name] for item in self._model.get_inputs()})
        outputs = self._model.get_outputs()
        chosen = next((i for i, item in enumerate(outputs) if item.name == "text_embeds"), 0)
        vector = np.asarray(values[chosen]).reshape(-1)
        norm = np.linalg.norm(vector)
        if vector.shape != (512,) or not np.isfinite(norm) or norm == 0:
            raise ValueError("Invalid CLIP embedding")
        vector = vector / norm
        matrices = [np.memmap(self._file(self.base, name), dtype="float32", mode="r", shape=(len(self.figures), 512)) for name in ("image_emb.bin", "text_emb.bin")]
        scores = tuple(matrix @ vector for matrix in matrices)
        if any(not np.isfinite(score).all() for score in scores):
            raise ValueError("Invalid gallery embeddings")
        return scores

    def search(self, query: str = "", *, pattern: str = "", venue: str = "", year: str = "", tier: str = "",
               cursor: int = 0, limit: int = 24) -> dict[str, Any]:
        with self._lock:
            self.load()
            if len(query) > 20000 or not 0 <= cursor <= len(self.figures) or not 1 <= limit <= 50:
                raise FigureError(400, "INVALID_REQUEST", "检索参数无效。")
            candidates = [
                index for index, figure in enumerate(self.figures)
                if (not pattern or figure.get("pattern") == pattern)
                and (not venue or figure.get("venue") == venue)
                and (not year or str(figure.get("year")) == str(year)) and self._matches_tier(figure, tier)
            ]
            caps = self.capabilities()
            hybrid = False
            if query.strip():
                if self._index is None:
                    self._index = forge_retrieval("retrieval_index", data=self._index_data)
                prepared = forge_retrieval("retrieval_query", query=query, idf=self._index["idf"])
                images = texts = [0] * len(self.figures)
                if caps["semantic_available"]:
                    try:
                        image_scores, text_scores = self._scores(prepared["clipText"])
                        images, texts = image_scores.tolist(), text_scores.tolist()
                        hybrid = True
                    except Exception:  # noqa: BLE001 - optional ORT providers raise backend-specific errors
                        self._semantic_error = "语义模型初始化或推理失败，当前使用关键词检索。"
                ranked = forge_retrieval("retrieval_rank", index=self._index, query=prepared, candidates=candidates,
                                         image=images, text=texts, cursor=cursor, limit=limit)
            else:
                venue_order = {name: index for index, name in enumerate(("iclr", "icml", "neurips", "cvpr", "acl", "aaai"))}
                candidates.sort(key=lambda i: (venue_order.get(self.figures[i].get("venue"), 9),
                                               int(self.figures[i].get("year") or 0), self.figures[i]["id"]))
                ranked = [{"i": i, "score": None, "reason": ""} for i in candidates[cursor:cursor + limit]]
            items = [{**self.public_reference(self.figures[row["i"]]), "score": row["score"], "reason": row["reason"]}
                     for row in ranked]
            return {"items": items, "total": len(candidates),
                    "next_cursor": cursor + limit if cursor + limit < len(candidates) else None,
                    "retrieval_mode": "hybrid" if hybrid else "bm25", "semantic_available": self.capabilities()["semantic_available"],
                    "revision": self._loaded_revision,
                    "limitations": [self._semantic_error] if self._semantic_error else ([] if caps["semantic_available"] else [caps["reason"]])}

    def similar(self, reference_id: str, *, pattern: str = "", venue: str = "", year: str = "", tier: str = "") -> dict[str, Any]:
        """Rank neighboring figures by FigureForge's image-embedding dot product."""
        with self._lock:
            self.load()
            if reference_id not in self.by_id:
                raise FigureError(404, "REFERENCE_NOT_FOUND", "参考图不在当前图库中。")
            if "image_emb.bin" not in self.manifest["files"] or importlib.util.find_spec("numpy") is None:
                return {"items": [], "available": False}
            import numpy as np

            matrix = np.memmap(self._file(self.base, "image_emb.bin"), dtype="float32", mode="r", shape=(len(self.figures), 512))
            index = self.figures.index(self.by_id[reference_id])
            scores = matrix @ matrix[index]
            ranked = sorted((i for i, figure in enumerate(self.figures) if i != index and np.isfinite(scores[i])
                             and (not pattern or figure.get("pattern") == pattern)
                             and (not venue or figure.get("venue") == venue)
                             and (not year or str(figure.get("year")) == year) and self._matches_tier(figure, tier)),
                            key=lambda i: (-scores[i], i))
            return {"items": [{**self.public_reference(self.figures[i]), "score": float(scores[i])} for i in ranked[:6]],
                    "available": True}

    @staticmethod
    def _matches_tier(figure: dict[str, Any], tier: str) -> bool:
        award, level = figure.get("award"), figure.get("tier")
        if tier == "best":
            return award in {"best", "honorable"}
        if tier == "oral":
            return bool(level == "oral" or award)
        if tier == "spotlight":
            return bool(level in {"spotlight", "oral"} or award)
        return True

    def public_reference(self, figure: dict[str, Any]) -> dict[str, Any]:
        keys = ("id", "title", "authors", "venue", "year", "pattern", "paper", "pdf_source", "w", "h", "tier", "award")
        result = {**{key: figure.get(key) for key in keys}, "gallery_revision": self._loaded_revision,
                  "image_url": "/api/figures/gallery/" + quote(figure["id"], safe="") + "/image"}
        for key in ("paper", "pdf_source"):
            value = result[key]
            try:
                valid = isinstance(value, str) and urlsplit(value).scheme in {"http", "https"}
            except ValueError:
                valid = False
            if not valid:
                result[key] = None
        return result

    def image(self, reference_id: str) -> tuple[bytes, dict[str, Any]]:
        with self._lock:
            self.load()
            figure = self.by_id.get(reference_id)
            if figure is None:
                raise FigureError(404, "REFERENCE_NOT_FOUND", "参考图不在当前图库中。")
            revision = self._loaded_revision
            public = self.public_reference(figure)
            cache = self._file(self.base, "images/" + digest(reference_id) + ".jpg")
            meta = cache.with_suffix(".json")
        # Network IO must not hold the catalogue/inference lock.
        if cache.is_file() and meta.is_file() and cache.stat().st_size <= 12 * 1024 * 1024:
            try:
                content, provenance = cache.read_bytes(), json.loads(meta.read_text("utf-8"))
                if not isinstance(provenance, dict):
                    raise TypeError("invalid cache metadata")
                if hashlib.sha256(content).hexdigest() == provenance.get("sha256"):
                    mime = inspect_image(content)
                    return content, {**public, "sha256": provenance["sha256"], "mime": mime}
            except (OSError, ValueError, TypeError):
                pass  # Re-fetch corrupt cache entries only from their pinned public source.
        path = "/".join(quote(part, safe="") for part in PurePosixPath(figure["image"]).parts)
        content = download(f"{UPSTREAM}/{revision}/{path}", limit=12 * 1024 * 1024)
        mime = inspect_image(content)
        provenance = {**public, "sha256": hashlib.sha256(content).hexdigest(), "mime": mime}
        atomic_bytes(cache, content)
        atomic_json(meta, provenance)
        return content, provenance
