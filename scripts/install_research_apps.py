"""Register the bundled research tools in one workbench instance."""
import argparse
import json
import sys
from pathlib import Path

from nanobot.apps.cli import CliAppManager
from nanobot.config.loader import load_config, set_config_path
from nanobot.webui.mcp_presets import MCP_PRESETS
from nanobot.utils.file_io import write_text_atomic


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-c", "--config", type=Path, required=True)
    path = parser.parse_args().config.resolve(strict=True)
    set_config_path(path)
    config = load_config(path)
    manager = CliAppManager(workspace=config.workspace_path)
    for name in ("drawio", "pdfium", "csvkit"):
        if not next(row for row in manager.payload()["apps"] if row["name"] == name)["available"]:
            raise SystemExit(f"Install the local dependency for {name}, then rerun setup.")
        manager.install(name)
        print(f"Registered {name}")
    if "research-stats" not in config.tools.mcp_servers:
        # Preserve provider placeholders, custom fields and all unrelated settings.
        raw = json.loads(path.read_text("utf-8-sig"))
        preset = next(preset for preset in MCP_PRESETS if preset.name == "research-stats")
        server = preset.server.model_dump(mode="json", by_alias=True, exclude_unset=True)
        server["command"] = sys.executable
        raw.setdefault("tools", {}).setdefault("mcpServers", {})[preset.name] = server
        write_text_atomic(path, json.dumps(raw, ensure_ascii=False, indent=2))
    print("Registered research-stats")


if __name__ == "__main__":
    main()
