"""Open the local frontend using the existing gateway issuer credential."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
import webbrowser

from nanobot.config.loader import load_config


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--frontend-url", default="http://127.0.0.1:8765/")
    parser.add_argument("--check", action="store_true")
    options = parser.parse_args()
    frontend = options.frontend_url.rstrip("/") + "/"
    if frontend not in {"http://127.0.0.1:8765/", "http://127.0.0.1:4175/", "http://127.0.0.1:5175/"}:
        raise SystemExit("Use the project's local frontend on port 8765, 4175 or 5175.")

    project = Path(__file__).resolve().parents[2]
    config = load_config(project / "research-data" / "config.json")
    websocket = config.channels.websocket
    issuer = (websocket.get("token_issue_secret") or websocket.get("tokenIssueSecret")
              or websocket.get("token") or "")
    issuer_headers = {"X-Nanobot-Auth": issuer} if issuer else {}

    def read(url: str, headers: dict[str, str]) -> dict:
        with urlopen(Request(url, headers=headers), timeout=15) as response:
            return json.load(response)

    backend = read("http://127.0.0.1:8765/webui/bootstrap", issuer_headers)
    proxied = read(frontend + "webui/bootstrap", issuer_headers)
    identity = backend.get("terminal", {}).get("gatewayId")
    if not identity or proxied.get("terminal", {}).get("gatewayId") != identity:
        raise SystemExit("The frontend proxy does not point to the research-data gateway.")
    if urlsplit(proxied.get("ws_url", "")).port != 8765:
        raise SystemExit("The frontend returned an unexpected WebSocket endpoint.")
    token = proxied.get("api_token")
    headers = {"Authorization": "Bearer " + token} if token else {}
    workspaces = read(frontend + "api/workspaces", headers)
    actual = Path(workspaces["default_scope"]["project_path"]).resolve()
    if actual != config.workspace_path.resolve():
        raise SystemExit("The frontend workspace differs from the configured research workspace.")

    if not options.check:
        address = frontend + "#/"
        if issuer:
            address += "?bootstrapSecret=" + quote(issuer, safe="")
        if not webbrowser.open(address):
            raise SystemExit("No browser could be opened. Use the local frontend URL.")
    print(json.dumps({"frontend": frontend, "gateway_port": 8765,
                      "workspace_verified": True, "opened": not options.check}))


if __name__ == "__main__":
    main()
