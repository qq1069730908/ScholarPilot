"""Per-project, per-provider model-analysis consent store."""

from __future__ import annotations

import json
from contextvars import ContextVar
from datetime import datetime
from pathlib import Path
from typing import Any

CONSENT_FILENAME = "consent.json"
DEFAULT_PROVIDER = "deepseek"
# Per tool task, set by the same turn hook that selects the outbound model provider.
search_authority: ContextVar[tuple[Path, Path, tuple[str, ...]] | None] = ContextVar("research_search_authority", default=None)



def consent_file_for_workspace(agent_workspace: str | Path) -> Path:
    """Consent lives beside the agent workspace (instance root), not inside it."""
    return Path(agent_workspace).expanduser().resolve(strict=False).parent / CONSENT_FILENAME


def load_consent(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("projects"), dict):
            return data
    except (OSError, ValueError):
        pass
    return {"version": 1, "projects": {}}


def save_consent(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _normalize_project(project: str | Path) -> str:
    return str(Path(project).expanduser().resolve(strict=False))


def is_granted(path: Path, project: str | Path, provider: str) -> bool:
    if not provider:
        return False
    data = load_consent(path)
    entry = data["projects"].get(_normalize_project(project), {})
    grant = entry.get(provider.casefold()) if isinstance(entry, dict) else None
    return bool(isinstance(grant, dict) and grant.get("analyzeFiles"))


def grant(path: Path, project: str | Path, provider: str) -> dict[str, Any]:
    provider = provider.strip().casefold()
    if not provider:
        raise ValueError("provider 不能为空")
    data = load_consent(path)
    project_key = _normalize_project(project)
    entry = data["projects"].setdefault(project_key, {})
    entry[provider] = {
        "analyzeFiles": True,
        "grantedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    save_consent(path, data)
    return entry[provider]


def revoke(path: Path, project: str | Path, provider: str) -> bool:
    data = load_consent(path)
    project_key = _normalize_project(project)
    entry = data["projects"].get(project_key, {})
    if not isinstance(entry, dict) or provider.casefold() not in entry:
        return False
    del entry[provider.casefold()]
    save_consent(path, data)
    return True


def grants_for_project(path: Path, project: str | Path) -> dict[str, Any]:
    data = load_consent(path)
    entry = data["projects"].get(_normalize_project(project), {})
    return entry if isinstance(entry, dict) else {}


def provider_for_session(config: Any, metadata: Any) -> str:
    """Resolve the provider that the next request will use, conservatively."""
    preset_name = None
    if isinstance(metadata, dict):
        preset_name = metadata.get("_nanobot_model_preset")
    defaults = getattr(getattr(config, "agents", None), "defaults", None)
    if not preset_name and defaults is not None:
        preset_name = getattr(defaults, "model_preset", None)
    presets = getattr(config, "model_presets", None) or {}
    if preset_name and preset_name in presets:
        provider = getattr(presets[preset_name], "provider", None)
        if provider:
            return str(provider).casefold()
    if defaults is not None:
        return str(getattr(defaults, "provider", "auto") or "auto").casefold()
    return "auto"
