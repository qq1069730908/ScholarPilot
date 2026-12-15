"""Create the local Windows workbench configuration on first use."""
import secrets
from pathlib import Path

from filelock import FileLock
from nanobot.channels.websocket.runtime import WebSocketConfig
from nanobot.config.loader import save_config
from nanobot.config.schema import Config


def initialize(data_dir: Path) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / "config.json"
    with FileLock(data_dir / ".bootstrap.lock"):
        if path.exists():
            return
        channel = WebSocketConfig(
            enabled=True,
            host="127.0.0.1",
            port=8765,
            token_issue_secret=secrets.token_urlsafe(32),
            websocket_requires_token=True,
        )
        config = Config.model_validate({
            "agents": {"defaults": {
                "workspace": str(data_dir / "agent-workspace"),
                "botName": "ScholarPilot",
            }},
            "channels": {"websocket": channel.model_dump(by_alias=True)},
        })
        save_config(config, path)


if __name__ == "__main__":
    initialize(Path(__file__).resolve().parents[1] / "research-data")
