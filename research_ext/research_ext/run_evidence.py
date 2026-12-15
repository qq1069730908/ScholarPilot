"""Interpret the files of a run against its frozen design, including legacy runs."""
from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from pathlib import Path

from research_ext.tools.check_data_split import _parse_manifest


def read_object(path: Path) -> dict:
    try:
        data = json.loads(path.read_text("utf-8-sig"))
    except (ValueError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def local_file(root: Path, name: str) -> Path | None:
    path = (root / name).resolve()
    return path if path.is_relative_to(root.resolve()) and path.is_file() else None


def read_rows(path: Path | None) -> list[dict]:
    if not path:
        return []
    try:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))
    except (OSError, ValueError, csv.Error):
        return []


def _metric_key(name: str) -> str:
    return {"准确率": "accuracy", "macro-f1": "macro_f1", "roc-auc": "roc_auc"}.get(name.strip().lower(), name.strip().lower())


def _classification_scores(preds, truth, column, probability_column):
    labels = [row[truth] for row in preds]
    predicted = [row[column] for row in preds]
    correct = sum(left == right for left, right in zip(labels, predicted))
    classes = set(labels) | set(predicted)
    f1s = []
    for label in classes:
        hits = sum(left == label == right for left, right in zip(labels, predicted))
        f1s.append(2 * hits / (labels.count(label) + predicted.count(label)))
    scores = {"correct": correct, "total": len(preds), "accuracy": correct/len(preds),
              "macro_f1": sum(f1s)/len(f1s)}
    if probability_column and set(labels) == {"0", "1"}:
        try:
            ranked = sorted((float(r[probability_column]), r[truth]) for r in preds)
        except (KeyError, ValueError, TypeError):
            return scores
        if all(math.isfinite(prob) and 0 <= prob <= 1 for prob, _ in ranked):
            from itertools import groupby
            negatives = 0
            wins = 0.0
            for _, block in groupby(ranked, key=lambda item: item[0]):
                tied = [label for _, label in block]
                wins += tied.count("1") * (negatives + tied.count("0")/2)
                negatives += tied.count("0")
            scores["roc_auc"] = wins / (labels.count("1") * labels.count("0"))
    return scores


def assess_run(folder: Path, run: dict | None = None) -> dict:
    project = folder.parent.parent
    manifest = read_object(folder / "manifest.json")
    results = folder / "results"
    run = read_object(results / "run.json") if run is None else run
    plan = read_object(folder / "config/plan-snapshot.json")
    purpose = manifest.get("purpose", "")
    demo = manifest.get("execution_mode") == "demo" or bool(re.search(
        r"(?:不运行|未运行|没有运行)真实训练|只验证记录链路", purpose))
    files = [f for sub in ("config", "scripts", "logs", "results") for f in sorted((folder/sub).glob("*"))
             if local_file(folder, str(f)) and f.stat().st_size]
    artifacts = [f.relative_to(project).as_posix() for f in files]
    scripts = any(f.parent.name == "scripts" for f in files)
    logs = any(f.parent.name == "logs" for f in files)
    gaps = []
    snapshot = local_file(folder, manifest.get("design_snapshot") or "")
    design = manifest.get("design") or {}
    metadata_hash = design.get("metadata_hash")
    if not snapshot or hashlib.sha256(snapshot.read_bytes()).hexdigest() != manifest.get("design_hash") or (
            metadata_hash and (not plan or hashlib.sha256((folder/"config/plan-snapshot.json").read_bytes()).hexdigest() != metadata_hash)):
        gaps.append("缺少可核对的方案快照，无法确认本次采用的条件。")
    if plan and (not metadata_hash or not manifest.get("design_version") or plan.get("version") != manifest["design_version"]):
        gaps.append("无法核对结构化方案的版本或指纹，参照组要求待核验。")
    if plan.get("status") != "approved" or not plan.get("question_id") or plan.get("question_id") != manifest.get("question_id"):
        gaps.append("未绑定本问题的批准方案，不能据此确认研究判断。")
    required = plan.get("required_groups") or re.findall(r"(?:^|[；;,，\s])([A-Za-z0-9_-]+)\s*[=＝]", plan.get("comparison", ""))
    groups = {g["name"]: g for g in run.get("groups", []) if isinstance(g, dict) and g.get("name")}
    completed = {name.split()[0] for name, g in groups.items() if g.get("status") == "completed"} | {name for name, g in groups.items() if g.get("status") == "completed"}
    missing = [name for name in required if name not in completed]
    if any(g.get("status") != "completed" for g in groups.values()):
        gaps.append("有对照组未完成。")
    if len(set(required)) < 2:
        gaps.append("方案的必需对照组尚未明确，不能判断对照是否齐全。")
    if missing:
        gaps.append(f"缺少对照组 {'、'.join(missing)}，不能回答「{plan.get('question') or '原方案的问题'}」。")
    split = read_object(results / "split_check.json")
    split_path = local_file(project, split.get("relative_path") or "") or local_file(folder, "config/split.json") or local_file(folder, "results/split_assignment.csv")
    rows, _ = _parse_manifest(split_path) if split_path else ([], "")
    train = {r["row_id"] for r in rows if r["split"] == split.get("train_split", "train")}
    test = {r["row_id"] for r in rows if r["split"] == split.get("test_split", "test")}
    overlap = sorted(train & test)
    if split.get("sha256") and (not split_path or hashlib.sha256(split_path.read_bytes()).hexdigest() != split["sha256"]):
        gaps.append("划分在核验后有改动，应重新核对样本编号。")
    if not train or not test or len({r["row_id"] for r in rows}) != len(rows) or overlap or not split.get("valid"):
        gaps.append("划分未通过，不能比较方法收益。" + (" 重叠编号 " + "、".join(overlap[:50]) if overlap else ""))
    if not scripts or not logs:
        gaps.append("缺少实际脚本或运行日志，无法核实执行。")
    metrics = read_object(results/"metrics.json")
    pred_path = local_file(folder, run.get("prediction_file") or metrics.get("test_predictions") or "results/test_predictions.csv")
    preds = read_rows(pred_path)
    aligned = bool(test and preds and len(preds) == len(test) and {p.get("row_id") for p in preds} == test)
    if not aligned:
        gaps.append("缺少与测试编号逐行对齐的预测，无法判断哪些样本翻转。")
    # Verify the actual labels, and recompute the supported metric from each prediction column.
    data = metrics.get("data") or {}
    data_path = local_file(project, data.get("path") or run.get("data_path") or "")
    original_rows = read_rows(data_path)
    labels = {row.get("row_id"): row.get(data.get("label") or run.get("data_label") or "label") for row in original_rows}
    if data_path:
        for ref in manifest.get("references", []):
            if ref.get("sha256") and local_file(project, ref["path"]) == data_path and hashlib.sha256(data_path.read_bytes()).hexdigest() != ref["sha256"]:
                gaps.append("原始数据与运行创建时的指纹不一致。")
    if len(labels) != len(original_rows) or not (train | test).issubset(labels):
        gaps.append("原始数据存在重复或缺失编号，无法核对固定划分。")
    truth = run.get("label_column") or "label_true"
    scores = {}
    if aligned and all(p.get(truth) not in (None, "") and p[truth] == labels.get(p["row_id"]) for p in preds):
        for name, group in groups.items():
            column = group.get("prediction_column") or f"pred_{name}"
            if all(p.get(column) not in (None, "") for p in preds):
                scores[name] = _classification_scores(preds, truth, column, group.get("probability_column"))
    paired = ""
    if len(scores) == 2 and not demo and not overlap:
        first, second = scores.keys()
        a = groups[first].get("prediction_column") or f"pred_{first}"
        b = groups[second].get("prediction_column") or f"pred_{second}"
        changes = [row for row in preds if row[a] != row[b]]
        better = sum(row[b] == row[truth] for row in changes)
        worse = sum(row[a] == row[truth] for row in changes)
        paired = f"在 {len(preds)} 条固定测试预测中，{first} 与 {second} 有 {len(changes)} 条类别不同。后者改对 {better} 条、改错 {worse} 条。"
    if len(scores) < 2 or any(name not in scores for name in groups):
        gaps.append("尚不能从原始标签和各组预测核对本次比较。")
    expected_metrics = [_metric_key(m) for m in plan.get("metrics", [])]
    if not expected_metrics or not set(expected_metrics) <= {"accuracy", "macro_f1", "roc_auc"}:
        gaps.append("尚未按方案主指标完成复算。")
    for name, score in scores.items():
        supplied = {_metric_key(k):v for k,v in groups[name].get("metrics", {}).items()}
        for metric in expected_metrics:
            reported = supplied.get(metric)
            if metric not in score or not isinstance(reported, (int, float)) or not math.isclose(reported, score[metric], abs_tol=1e-6):
                gaps.append(f"{name} 的 {metric} 尚未与逐行复算核对一致。")
    if not any(f.parent.name == "results" and f.suffix.lower() in {".png", ".jpg", ".svg", ".pdf"} for f in files):
        gaps.append("缺少结果图。")
    state = "demo" if demo else ("verified" if not gaps else "executed" if scripts and logs and (metrics or preds) else "unverified")
    scope = "；".join(f"{key} {v['correct']}/{v['total']}" for key, v in scores.items()) if not demo else ""
    if scope and any(m in {"macro_f1", "roc_auc"} for m in expected_metrics):
        scope += "；" + "；".join(f"{name} {m} {score[m]:.4f}" for name, score in scores.items() for m in expected_metrics if m in score)
    reported = [{"name": name, "metrics": {k: v for k,v in g.get("metrics", {}).items() if isinstance(v, (float,int)) and math.isfinite(v)}} for name,g in groups.items()]
    return {"reported_groups": reported, "evidence_state": state, "limitations": gaps, "valid_for_judgment": state == "verified",
            "verified_comparison": scope, "scores": scores, "artifacts": artifacts, "prediction_rows_verified": bool(scores) and aligned and not demo,
            "paired_observation": paired, "prediction_artifact": pred_path.relative_to(project).as_posix() if pred_path else "",
            "criterion": plan.get("falsification", ""), "question_scope": plan.get("question", ""),
            "overlap_ids": overlap}

