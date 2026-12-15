"""Offline catalogue for the personal research workbench."""
from __future__ import annotations

import json
from importlib.resources import files
from pathlib import Path
from typing import Any

from nanobot.apps.cli.service import CliAppError, CliAppManager as RegistryManager
from nanobot.security.workspace_policy import is_path_within

_RESEARCH_APPS = json.loads(files(__package__).joinpath("research_catalog.json").read_text("utf-8"))
_NAMES = frozenset(app["name"] for app in _RESEARCH_APPS)


class ResearchCliAppManager(RegistryManager):
    def catalog(self, *, force_refresh: bool = False, cache_only: bool = False):
        return [dict(app) for app in _RESEARCH_APPS], None

    def catalog_cache_fresh(self, *, include_optional: bool = False) -> bool:
        return True

    async def refresh_catalog_cache(self, *, force_refresh: bool = False) -> None:
        return

    def _load_installed(self) -> dict[str, Any]:
        return {key: value for key, value in super()._load_installed().items() if key in _NAMES}

    def _fallback_skill(self, app: dict[str, Any]) -> str:
        examples = {
            "drawio": "drawio --export --format png -o figure.png figure.drawio",
            "pdfium": "pypdfium2 extract-text paper.pdf",
            "csvkit": "csvstat measurements.csv",
        }
        content = super()._fallback_skill(app)
        if example := examples.get(app["name"]):
            content = content.replace(f"{app['entry_point']} --json --help", example)
        return content

    def _manifest_source(self, app: dict[str, Any]) -> str:
        return "research-workbench"

    def _trust_registry(self, app: dict[str, Any]) -> str:
        return "research-workbench"

    def run(self, name: str, args: list[str] | None = None, *, json_output: bool = False,
            working_dir: str | None = None, timeout: int | None = None,
            restrict_to_workspace: bool = False) -> str:
        argv = list(args or [])
        output = None
        previous = None
        if name.lower() == "drawio" and ("--export" in argv or "-x" in argv):
            # The Windows portable launcher starts Electron outside the project folder.
            cwd = self._resolve_cwd(working_dir, restrict_to_workspace=restrict_to_workspace)
            for i, arg in enumerate(argv):
                inline = arg.startswith("--output=")
                target = inline or (i > 0 and argv[i - 1] in ("--output", "-o"))
                value = arg.partition("=")[2] if inline else arg
                if not value or (not target and (value.startswith("-") or not (cwd / value).is_file())):
                    continue
                path = (cwd / value).resolve()
                if restrict_to_workspace and not is_path_within(path, self.workspace):
                    raise CliAppError("Draw.io path is outside the configured workspace")
                argv[i] = f"--output={path}" if inline else str(path)
                if target and not path.is_dir():
                    output = path
                    previous = path.stat().st_mtime_ns if path.exists() else None
        result = super().run(name, argv, json_output=json_output, working_dir=working_dir,
                             timeout=timeout, restrict_to_workspace=restrict_to_workspace)
        if output is not None and (not output.is_file() or output.stat().st_mtime_ns == previous):
            raise CliAppError(f"Draw.io did not write {output.name}. {result}")
        return result
