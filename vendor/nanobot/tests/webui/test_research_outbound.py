"""Inspect actual HTTP bodies received by a local disposable model provider."""
import asyncio
import copy
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from nanobot.agent.hook import CompositeHook
from nanobot.agent.runner import AgentRunner
from nanobot.agent.tools.registry import ToolRegistry
from nanobot.providers.openai_compat_provider import OpenAICompatProvider
from nanobot.runtime_context import RUNTIME_CONTEXT_END, RUNTIME_CONTEXT_TAG
from research_ext.consent import grant, revoke
from research_ext.consent_hook import ConsentHook
from tests.agent.runner_helpers import make_run_spec


def test_actual_provider_requests_follow_project_consent(tmp_path):
    bodies = []

    class Endpoint(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            bodies.append(body)
            chunk = {"id": "fixture", "model": "fixture", "object": "chat.completion.chunk", "created": 1,
                     "choices": [{"index": 0, "delta": {"content": "ok"}, "finish_reason": "stop"}]}
            data = ("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Endpoint)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    project = tmp_path / "虚构验收"
    project.mkdir()
    consent = tmp_path / "consent.json"
    marker = "FICTIONAL-ONLY-4138"
    transcript = [{"role": "system", "content": "Project instructions " + marker},
                  {"role": "user", "content": "previous question"},
                  {"role": "assistant", "content": "The project table contains " + marker},
                  {"role": "user", "content": f"{RUNTIME_CONTEXT_TAG}\n课题记忆摘要（背景资料）：{marker}\n{RUNTIME_CONTEXT_END}\n今天进展如何？"}]

    async def run():
        for provider_name, action, permitted in [
            ("model-a", None, False), ("model-a", grant, True), ("model-b", None, False), ("model-a", revoke, False)
        ]:
            if action:
                action(consent, project, provider_name)
            provider = OpenAICompatProvider(api_key="fixture", api_base=f"http://127.0.0.1:{server.server_port}/v1",
                                            default_model="fixture", provider_name=provider_name)
            spec = make_run_spec(provider, model="fixture", tools=ToolRegistry(), initial_messages=copy.deepcopy(transcript),
                                 max_iterations=1, max_tool_result_chars=2000,
                                 hook=CompositeHook([ConsentHook(project,consent)]))
            count = len(bodies)
            await AgentRunner().run(spec)
            assert len(bodies) > count
            for body in bodies[count:]:
                wire = json.dumps(body["messages"], ensure_ascii=False)
                assert (marker in wire) == permitted
                assert "今天进展如何" in wire
                if not permitted:
                    assert "课题记忆摘要" not in wire
    try:
        asyncio.run(run())
    finally:
        server.shutdown()
        server.server_close()
        thread.join()



def test_revoked_literature_query_is_not_dispatched(tmp_path, monkeypatch):
    from research_ext.consent import search_authority
    from research_ext.tools import literature_search
    def external_query(*args):
        raise AssertionError("revoked query reached outbound adapter")
    monkeypatch.setattr(literature_search, "_search_arxiv", external_query)
    scope = search_authority.set((tmp_path/"consent.json", tmp_path, ("model-a",)))
    try:
        result = asyncio.run(literature_search.LiteratureSearchTool(tmp_path).execute(
            action="search", query="private query", sources=["arxiv"]))
        assert result.is_error and "未发送" in str(result)
    finally:
        search_authority.reset(scope)
