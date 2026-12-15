"""Enqueue one catch-up run for scheduled jobs missed while the gateway was off.

Run this before starting the gateway (the launcher does it). It never calls the
model itself: it appends one-off `at` jobs to the workspace cron store, bound to
the original job's chat, so the gateway executes and delivers them normally.
"""

from __future__ import annotations

import argparse
import json
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from croniter import croniter


def _load_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _workspace_from_config(config_path: Path) -> Path | None:
    cfg = _load_json(config_path, {})
    workspace = (
        cfg.get("agents", {}).get("defaults", {}).get("workspace")
        if isinstance(cfg, dict)
        else None
    )
    if not isinstance(workspace, str) or not workspace.strip():
        return None
    path = Path(workspace).expanduser()
    return path if path.is_absolute() else (config_path.parent.parent / path)


def _missed_at(job: dict[str, Any], now_ms: int, now_grace_ms: int, window_ms: int) -> int | None:
    schedule = job.get("schedule") or {}
    state = job.get("state") or {}
    last = state.get("lastRunAtMs") or job.get("createdAtMs") or (now_ms - window_ms)
    kind = schedule.get("kind")

    if kind == "cron" and schedule.get("expr"):
        base = max(int(last), now_ms - window_ms)
        tz_name = schedule.get("tz")
        tz = ZoneInfo(tz_name) if tz_name else datetime.now().astimezone().tzinfo
        try:
            iterator = croniter(schedule["expr"], datetime.fromtimestamp(base / 1000, tz=tz))
            latest: int | None = None
            for _ in range(200):
                nxt = iterator.get_next(datetime)
                nxt_ms = int(nxt.timestamp() * 1000)
                if nxt_ms > now_grace_ms:
                    break
                latest = nxt_ms
            return latest
        except Exception:
            return None

    if kind == "every" and schedule.get("everyMs"):
        period = int(schedule["everyMs"])
        due = int(last) + period
        return due if due <= now_grace_ms else None

    if kind == "at" and schedule.get("atMs"):
        at_ms = int(schedule["atMs"])
        if at_ms <= now_grace_ms and not state.get("lastRunAtMs"):
            return at_ms

    return None


def _format_time(ms: int, fallback_tz: str) -> str:
    try:
        tz = ZoneInfo(fallback_tz) if fallback_tz else datetime.now().astimezone().tzinfo
        return datetime.fromtimestamp(ms / 1000, tz=tz).strftime("%Y-%m-%d %H:%M")
    except Exception:
        return datetime.fromtimestamp(ms / 1000).strftime("%Y-%m-%d %H:%M")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", "-c", default="research-data/config.json")
    parser.add_argument("--workspace", "-w", default="")
    parser.add_argument("--grace-minutes", type=int, default=5)
    parser.add_argument("--window-days", type=int, default=7)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    config_path = Path(args.config).expanduser()
    workspace = (
        Path(args.workspace).expanduser()
        if args.workspace
        else _workspace_from_config(config_path)
    )
    if workspace is None:
        print("catch_up: workspace not found; skipped.")
        return 0
    workspace = workspace.resolve(strict=False)
    jobs_path = workspace / "cron" / "jobs.json"
    state_path = workspace / "cron" / "catchup_state.json"
    store = _load_json(jobs_path, {"version": 1, "jobs": []})
    jobs = store.get("jobs") if isinstance(store, dict) else None
    if not isinstance(jobs, list):
        print("catch_up: no jobs store; skipped.")
        return 0

    cfg = _load_json(config_path, {})
    timezone_name = (
        cfg.get("agents", {}).get("defaults", {}).get("timezone", "Asia/Shanghai")
        if isinstance(cfg, dict)
        else "Asia/Shanghai"
    )
    state = _load_json(state_path, {})
    if not isinstance(state, dict):
        state = {}

    now_ms = int(time.time() * 1000)
    grace_ms = now_ms - max(0, args.grace_minutes) * 60_000
    window_ms = max(1, args.window_days) * 86_400_000
    existing_ids = {job.get("id") for job in jobs}
    added: list[dict[str, Any]] = []

    for job in jobs:
        if not isinstance(job, dict) or not job.get("enabled", True):
            continue
        job_id = str(job.get("id") or "")
        if not job_id or job_id.startswith("catchup-"):
            continue
        payload = job.get("payload") or {}
        message = str(payload.get("message") or "").strip()
        if payload.get("kind") != "message" or not message:
            continue
        missed = _missed_at(job, now_ms, grace_ms, window_ms)
        if missed is None:
            continue
        if int(state.get(job_id) or 0) >= missed:
            continue
        catchup_id = f"catchup-{job_id}-{missed}"
        if catchup_id in existing_ids:
            continue

        when = _format_time(missed, timezone_name)
        new_payload = dict(payload)
        new_payload["message"] = (
            f"【补跑】原定于 {when} 的任务因电脑关机或助手未运行被错过，本次补跑一次；"
            f"检索/统计的时间窗至少覆盖从该时刻到现在（最多 {args.window_days} 天）。\n\n"
            f"{message}"
        )
        new_payload["deliveryReason"] = "catchup"
        catchup_job = {
            "id": catchup_id,
            "name": f"补跑：{job.get('name') or job_id}",
            "enabled": True,
            "schedule": {
                "kind": "at",
                "atMs": now_ms + 60_000,
                "everyMs": None,
                "expr": None,
                "tz": None,
            },
            "payload": new_payload,
            "state": {
                "nextRunAtMs": now_ms + 60_000,
                "lastRunAtMs": None,
                "lastStatus": None,
                "lastError": None,
                "runHistory": [],
            },
            "createdAtMs": now_ms,
            "updatedAtMs": now_ms,
            "deleteAfterRun": True,
        }
        added.append(catchup_job)
        state[job_id] = missed

    if not added:
        print("catch_up: nothing missed.")
        return 0

    if args.dry_run:
        print(f"catch_up: would add {len(added)} catch-up job(s):")
        for job in added:
            print(f"  - {job['id']}")
        return 0

    jobs.extend(added)
    store["jobs"] = jobs
    tmp = jobs_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(store, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(jobs_path)
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"catch_up: added {len(added)} catch-up job(s).")
    for job in added:
        print(f"  - {job['id']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
