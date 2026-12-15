"""Install a verified, versioned public gallery without altering app configuration."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from uuid import uuid4

from research_ext.figures.gallery import (
    PINNED_REVISION,
    UPSTREAM,
    FigureGallery,
    download,
    inspect_image,
)
from research_ext.figures.models import FigureError, digest
from research_ext.figures.store import atomic_bytes, atomic_json

CORE = {name: "forge/data/" + name for name in ("figures.json", "ids.json", "bm25.json")}
SEMANTIC = {**{name: "forge/data/" + name for name in ("image_emb.bin", "text_emb.bin")},
            "tokenizer.json": "forge/models/clip-vit-base-patch32/tokenizer.json",
            "text_model_quantized.onnx": "forge/models/clip-vit-base-patch32/onnx/text_model_quantized.onnx"}


def prepare(root: Path, *, revision: str = PINNED_REVISION, semantic: bool = False,
            source: Path | None = None, prefetch: bool = False) -> dict:
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise FigureError(400, "INVALID_REQUEST", "必须指定完整的上游提交 SHA。")
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    stage = (root / (".prepare-" + uuid4().hex)).resolve()
    stage.mkdir()
    resources = {**CORE, **(SEMANTIC if semantic else {}), "LICENSE": "LICENSE", "IMAGES_POLICY.md": "IMAGES_POLICY.md"}
    hashes = {}
    if source is not None:
        source = source.resolve()
        manifest = json.loads((source / "manifest.json").read_text("utf-8"))
        revision = manifest["revision"]
        if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}", revision):
            raise FigureError(400, "INVALID_REQUEST", "离线包版本无效。")
        resources = manifest["files"]
    for name, remote in resources.items():
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or name in {".", ".."}:
            raise FigureError(400, "INVALID_REQUEST", "离线包路径无效。")
        if source is None:
            content = download(f"{UPSTREAM}/{revision}/{remote}")
        else:
            origin = (source / name).resolve()
            if not origin.is_relative_to(source):
                raise FigureError(403, "SCOPE_FORBIDDEN", "离线包文件超出资源目录。")
            content = origin.read_bytes()
            if hashlib.sha256(content).hexdigest() != remote:
                raise FigureError(409, "RESOURCE_NOT_READY", "离线包内容校验失败。")
        atomic_bytes(stage / name, content)
        hashes[name] = hashlib.sha256(content).hexdigest()
        print("prepared " + name, flush=True)
    atomic_json(stage / "manifest.json", {"revision": revision, "files": hashes, "upstream": UPSTREAM,
                                          "image_policy": "Paper images retain their original authors' and publishers' rights."})
    target = (root / "versions" / revision).resolve()
    if not stage.is_relative_to(root) or not target.is_relative_to(root):
        raise FigureError(403, "SCOPE_FORBIDDEN", "资源发布路径无效。")
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        old_manifest = json.loads((target / "manifest.json").read_text("utf-8"))
        hashes = {**old_manifest["files"], **hashes}
        for path in stage.iterdir():
            if path.name != "manifest.json":
                os.replace(path, target / path.name)
        atomic_json(target / "manifest.json", {"revision": revision, "files": hashes, "upstream": UPSTREAM})
    else:
        os.replace(stage, target)
    # Validate before making this resource bundle active.
    probe = FigureGallery(root)
    probe.load(revision=revision)
    if source is not None:
        for figure in probe.figures:
            name = digest(figure["id"]) + ".jpg"
            origin = (source / "images" / name).resolve()
            metadata = origin.with_suffix(".json")
            if not origin.is_relative_to(source) or not metadata.resolve().is_relative_to(source):
                raise FigureError(403, "SCOPE_FORBIDDEN", "离线参考图路径超出资源目录。")
            if not origin.is_file() or not metadata.is_file():
                continue
            if origin.stat().st_size > 12 * 1024 * 1024:
                raise FigureError(413, "RESOURCE_TOO_LARGE", "离线参考图过大。")
            content, record = origin.read_bytes(), json.loads(metadata.read_text("utf-8"))
            sha = hashlib.sha256(content).hexdigest()
            if sha != record.get("sha256") or record.get("id") != figure["id"]:
                raise FigureError(409, "RESOURCE_NOT_READY", "离线参考图校验失败。")
            provenance = {**probe.public_reference(figure), "sha256": sha, "mime": inspect_image(content)}
            destination = (target / "images" / name).resolve()
            if not destination.is_relative_to(target):
                raise FigureError(403, "SCOPE_FORBIDDEN", "离线图例发布路径无效。")
            atomic_bytes(destination, content)
            atomic_json(destination.with_suffix(".json"), provenance)
    atomic_json(root / "active.json", {"revision": revision})
    if prefetch:
        for index, figure in enumerate(probe.figures):
            probe.image(figure["id"])
            print(f"cached {index + 1}/{len(probe.figures)}", flush=True)
    return probe.capabilities()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--revision", default=PINNED_REVISION)
    parser.add_argument("--semantic", action="store_true")
    parser.add_argument("--offline-import", type=Path)
    parser.add_argument("--prefetch", action="store_true")
    args = parser.parse_args()
    print(json.dumps(prepare(args.root, revision=args.revision, semantic=args.semantic,
                             source=args.offline_import, prefetch=args.prefetch), ensure_ascii=False))


if __name__ == "__main__":
    main()
