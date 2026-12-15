"""Bootstrap the standalone Docker deployment and open its authenticated WebUI."""

from __future__ import annotations

import argparse
import os
import secrets
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

WEBUI_PORT = 8765
CONFIG_PATH = Path.home() / ".nanobot" / "config.json"


def start() -> None:
    from filelock import FileLock
    from nanobot.channels.websocket.runtime import WebSocketConfig
    from nanobot.config.loader import save_config
    from nanobot.config.schema import Config

    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with FileLock(CONFIG_PATH.with_suffix(".bootstrap.lock")):
        if not CONFIG_PATH.exists():
            channel = WebSocketConfig(
                enabled=True,
                host="0.0.0.0",
                port=WEBUI_PORT,
                token_issue_secret=secrets.token_urlsafe(32),
                websocket_requires_token=True,
            )
            config = Config.model_validate({
                "channels": {"websocket": channel.model_dump(by_alias=True)},
                "tools": {"restrictToWorkspace": True},
            })
            save_config(config, CONFIG_PATH)
    os.execvp("nanobot", ["nanobot", "gateway", "--foreground", "--config", str(CONFIG_PATH)])


def browser_url(port: int) -> str:
    from nanobot.cli.webui_support import webui_bootstrap_secret
    from nanobot.config.loader import load_config

    secret = webui_bootstrap_secret(load_config(CONFIG_PATH))
    return f"http://127.0.0.1:{port}/#/?bootstrapSecret={quote(secret, safe='')}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    subcommands.add_parser("start")
    subcommands.add_parser("health")
    url = subcommands.add_parser("url")
    url.add_argument("port", type=int, nargs="?", default=8780)
    args = parser.parse_args()
    if args.command == "start":
        start()
    elif args.command == "health":
        with urlopen(f"http://127.0.0.1:{WEBUI_PORT}/", timeout=3) as response:
            if b"ScholarPilot" not in response.read():
                raise SystemExit("ScholarPilot WebUI is unavailable")
    elif 1 <= args.port <= 65535:
        print(browser_url(args.port))
    else:
        parser.error("port must be between 1 and 65535")


if __name__ == "__main__":
    main()
