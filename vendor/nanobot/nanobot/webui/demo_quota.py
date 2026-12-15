"""Daily per-visitor quota guard for public demo embedded models and figure generation."""

from __future__ import annotations

import json
import os
import re
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

_LOCK = threading.Lock()
_VISITOR_RE = re.compile(r"^v_[a-f0-9]{16}$")
_CHAT_VISITOR_PREFIX_RE = re.compile(r"^(v_[a-f0-9]{16})-")
_TZ_CN = timezone(timedelta(hours=8))

QuotaKind = Literal["chat", "figure"]


def demo_quota_enabled() -> bool:
    return os.environ.get("SCHOLARPILOT_DEMO_LOCK_KEYS", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }


def _limit(env_name: str, default: int) -> int:
    raw = os.environ.get(env_name, "").strip()
    try:
        value = int(raw)
        return value if value > 0 else default
    except ValueError:
        return default


def chat_daily_limit() -> int:
    return _limit("SCHOLARPILOT_DEMO_CHAT_DAILY_LIMIT", 20)


def figure_daily_limit() -> int:
    return _limit("SCHOLARPILOT_DEMO_FIGURE_DAILY_LIMIT", 10)


def _today_cn() -> str:
    return datetime.now(_TZ_CN).strftime("%Y-%m-%d")


def _store_path() -> Path:
    base = Path.home() / ".nanobot" / "run"
    base.mkdir(parents=True, exist_ok=True)
    return base / "demo_quota.json"


def _header(headers: Any, name: str) -> str:
    if not headers:
        return ""
    target = name.lower()
    if hasattr(headers, "items"):
        for k, v in headers.items():
            if str(k).lower() == target and isinstance(v, str):
                return v.strip()
    elif hasattr(headers, "raw_items"):
        for k, v in headers.raw_items():
            if str(k).lower() == target and isinstance(v, str):
                return v.strip()
    return ""


def extract_visitor_key(
    *,
    visitor_id: str | None = None,
    chat_id: str | None = None,
    headers: Any = None,
    remote_addr: Any = None,
) -> str:
    for candidate in (visitor_id, _header(headers, "X-ScholarPilot-Visitor")):
        if isinstance(candidate, str) and _VISITOR_RE.fullmatch(candidate.strip()):
            return candidate.strip()
    if isinstance(chat_id, str):
        m = _CHAT_VISITOR_PREFIX_RE.match(chat_id.strip())
        if m:
            return m.group(1)
    xff = _header(headers, "X-Forwarded-For")
    if xff:
        first_ip = xff.split(",")[0].strip()
        if first_ip:
            return f"ip:{first_ip}"
    real_ip = _header(headers, "X-Real-IP")
    if real_ip:
        return f"ip:{real_ip}"
    if isinstance(remote_addr, (tuple, list)) and remote_addr:
        return f"ip:{remote_addr[0]}"
    if isinstance(remote_addr, str) and remote_addr:
        return f"ip:{remote_addr}"
    return "anon"


def _load_unlocked(path: Path, today: str) -> dict[str, dict[str, int]]:
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and raw.get("date") == today and isinstance(raw.get("visitors"), dict):
            return raw["visitors"]
    except (OSError, ValueError):
        pass
    return {}


def _save_unlocked(path: Path, today: str, visitors: dict[str, dict[str, int]]) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(
        json.dumps({"date": today, "visitors": visitors}, ensure_ascii=False),
        encoding="utf-8",
    )
    tmp.replace(path)


def _format_status(today: str, entry: dict[str, int]) -> dict[str, Any]:
    chat_limit = chat_daily_limit()
    fig_limit = figure_daily_limit()
    chat_used = max(0, int(entry.get("chat", 0)))
    fig_used = max(0, int(entry.get("figure", 0)))
    return {
        "enabled": True,
        "date": today,
        "chat": {
            "used": chat_used,
            "limit": chat_limit,
            "remaining": max(0, chat_limit - chat_used),
            "exhausted": chat_used >= chat_limit,
        },
        "figure": {
            "used": fig_used,
            "limit": fig_limit,
            "remaining": max(0, fig_limit - fig_used),
            "exhausted": fig_used >= fig_limit,
        },
    }


def get_quota_status(visitor_key: str) -> dict[str, Any]:
    if not demo_quota_enabled():
        return {"enabled": False}
    today = _today_cn()
    path = _store_path()
    with _LOCK:
        visitors = _load_unlocked(path, today)
        entry = visitors.get(visitor_key, {})
        return _format_status(today, entry)


def consume_quota(visitor_key: str, kind: QuotaKind) -> tuple[bool, dict[str, Any], str]:
    if not demo_quota_enabled():
        return True, {"enabled": False}, ""
    today = _today_cn()
    path = _store_path()
    limit = chat_daily_limit() if kind == "chat" else figure_daily_limit()
    with _LOCK:
        visitors = _load_unlocked(path, today)
        entry = dict(visitors.get(visitor_key, {}))
        used = max(0, int(entry.get(kind, 0)))
        if used >= limit:
            status = _format_status(today, entry)
            if kind == "chat":
                msg = (
                    f"额度到期：今日内嵌模型对话额度已用完（{used}/{limit}），"
                    "请明天再试，或在「设置 → 模型预设」添加个人 API Key 继续使用。"
                )
            else:
                msg = f"额度到期：今日科研绘图生成额度已用完（{used}/{limit}），请明天再试。"
            return False, status, msg
        entry[kind] = used + 1
        visitors[visitor_key] = entry
        _save_unlocked(path, today, visitors)
        return True, _format_status(today, entry), ""
