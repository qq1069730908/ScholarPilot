from __future__ import annotations

import os
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from research_ext.figures.models import FigureError
from research_ext.figures.store import FigureStore

from nanobot.webui.figure_host import LIBRARY_FIGURE_SCOPE, NanobotFigureHost


def _make_host(tmp_path: Path) -> NanobotFigureHost:
    workspace = tmp_path / "workspace"
    workspace.mkdir(parents=True, exist_ok=True)
    settings = SimpleNamespace(path=tmp_path / "config.json")
    default_scope = SimpleNamespace(project_path=workspace)
    workspaces = SimpleNamespace(
        restricted_default_scope=lambda: default_scope,
        existing_scope_for_session_key=lambda key: default_scope if key.startswith("websocket:") else None,
    )
    return NanobotFigureHost(settings, workspaces)  # type: ignore[arg-type]


def test_figure_visitor_isolation_and_cross_visitor_guard(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SCHOLARPILOT_DEMO_LOCK_KEYS", "1")
    host = _make_host(tmp_path)
    visitor_a = "v_1111111111111111"
    visitor_b = "v_2222222222222222"

    # Missing visitor rejected on user data routes, allowed for capabilities
    with pytest.raises(FigureError) as exc_info:
        host.scope(LIBRARY_FIGURE_SCOPE)
    assert exc_info.value.status == 403
    assert exc_info.value.code == "VISITOR_REQUIRED"

    cap_scope = host.scope(LIBRARY_FIGURE_SCOPE, allow_missing_visitor=True)
    assert cap_scope.session_key == LIBRARY_FIGURE_SCOPE

    # Visitor A and Visitor B receive strictly isolated workspaces & scopes
    scope_a = host.scope(LIBRARY_FIGURE_SCOPE, visitor_id=visitor_a)
    scope_b = host.scope(LIBRARY_FIGURE_SCOPE, visitor_id=visitor_b)
    assert scope_a.workspace != scope_b.workspace
    assert scope_a.workspace.name == visitor_a
    assert scope_b.workspace.name == visitor_b
    assert scope_a.session_key == f"{LIBRARY_FIGURE_SCOPE}:{visitor_a}"
    assert scope_b.session_key == f"{LIBRARY_FIGURE_SCOPE}:{visitor_b}"

    # check_scope validates embedded visitor scope without request headers
    host.check_scope(scope_a)
    host.check_scope(scope_b)

    # Writing a figure for Visitor A is invisible to Visitor B
    store_a = FigureStore(scope_a)
    store_b = FigureStore(scope_b)
    created = store_a.create()
    store_a.write(created)
    assert len(store_a.list()) == 1
    assert store_a.list()[0]["id"] == created["id"]
    assert store_b.list() == []

    # Cross-visitor access via embedded scope key is blocked with 403
    with pytest.raises(FigureError) as cross_exc:
        host.scope(scope_a.session_key, visitor_id=visitor_b)
    assert cross_exc.value.status == 403
    assert cross_exc.value.code == "SCOPE_FORBIDDEN"

    # Same visitor accessing embedded scope key (e.g. image_url) succeeds
    assert host.scope(scope_a.session_key, visitor_id=visitor_a) == scope_a


def test_figure_visitor_ttl_pruning(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SCHOLARPILOT_DEMO_LOCK_KEYS", "1")
    host = _make_host(tmp_path)
    expired_v = "v_aaaaaaaaaaaaaaaa"
    active_v = "v_bbbbbbbbbbbbbbbb"
    fresh_v = "v_cccccccccccccccc"

    s_exp = host.scope(LIBRARY_FIGURE_SCOPE, visitor_id=expired_v)
    s_act = host.scope(LIBRARY_FIGURE_SCOPE, visitor_id=active_v)
    s_fre = host.scope(LIBRARY_FIGURE_SCOPE, visitor_id=fresh_v)

    for scope in (s_exp, s_act, s_fre):
        st = FigureStore(scope)
        st.write(st.create())

    old_ts = time.time() - 25 * 3600
    for root in (s_exp.workspace, s_act.workspace):
        for p in sorted(root.rglob("*"), reverse=True):
            os.utime(p, (old_ts, old_ts))
        os.utime(root, (old_ts, old_ts))

    removed = host.prune_expired_visitor_figures(active_visitor_id=active_v, ttl_seconds=24 * 3600, force=True)
    assert removed == 1
    assert not s_exp.workspace.exists()
    assert s_act.workspace.exists()
    assert s_fre.workspace.exists()


def test_figure_local_mode_unchanged(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SCHOLARPILOT_DEMO_LOCK_KEYS", raising=False)
    host = _make_host(tmp_path)
    scope = host.scope(LIBRARY_FIGURE_SCOPE)
    assert scope.session_key == LIBRARY_FIGURE_SCOPE
    assert scope.workspace == (tmp_path / "workspace").resolve()
    assert host.prune_expired_visitor_figures(force=True) == 0
