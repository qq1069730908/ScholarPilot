"""Verify real local retrieval and optionally fetch public reference images."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import time
from pathlib import Path

from research_ext.figures.gallery import FigureGallery


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--fetch-images", action="store_true")
    args = parser.parse_args()
    gallery = FigureGallery(args.root)
    report = {"capabilities": gallery.capabilities(), "queries": [], "references": [],
              "dependencies": {name: importlib.metadata.version(name) for name in ("numpy", "onnxruntime", "tokenizers", "resvg-py")}}
    for query in ("检索增强 大语言模型 agent 流程图", "robot diffusion policy"):
        started = time.perf_counter()
        result = gallery.search(query, limit=5)
        if result["retrieval_mode"] != "hybrid" or not result["semantic_available"]:
            raise RuntimeError("Expected the installed CLIP + BM25 route to run")
        report["queries"].append({"query": query, "elapsed_seconds": round(time.perf_counter() - started, 3), "result": result})
        if args.fetch_images:
            content, provenance = gallery.image(result["items"][0]["id"])
            assert hashlib.sha256(content).hexdigest() == provenance["sha256"]
            report["references"].append({**provenance, "bytes": len(content)})
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"count": report["capabilities"]["count"], "query_modes": [row["result"]["retrieval_mode"] for row in report["queries"]],
                      "reference_images_checked": len(report["references"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
