"""Per-turn hook that blocks project content when the provider lacks consent."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from nanobot.agent.hook import AgentHook, AgentTurnHookContext
from nanobot.runtime_context import RUNTIME_CONTEXT_END, RUNTIME_CONTEXT_TAG

from research_ext.consent import is_granted, search_authority

def _strip_memory_context(messages: list[dict[str, Any]]) -> None:
    """Remove the auto-injected project-memory block when the provider is not allowed.

    The research_memory runtime provider injects a bounded RESEARCH.md summary into the
    user message before tools run. Tool-result masking alone does not cover that block.
    """
    import re

    pattern = re.compile(
        re.escape(RUNTIME_CONTEXT_TAG) + r"(.*?)" + re.escape(RUNTIME_CONTEXT_END),
        re.S,
    )
    for message in messages:
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if not isinstance(content, str) or "课题记忆摘要" not in content:
            continue
        message["content"] = pattern.sub(
            lambda match: "" if "课题记忆摘要" in match.group(1) else match.group(0),
            content,
        ).strip()


class ConsentHook(AgentHook):
    def __init__(
        self,
        project: Path,
        consent_path: Path,
    ) -> None:
        super().__init__()
        self._project = project
        self._consent_path = consent_path
        self._request_was_redacted = False
        self._request_providers: tuple[str, ...] = ()
        self._own_writes: set[str] = set()

    async def before_execute_tool(self, context, tool_call, tool, params):
        if self._request_was_redacted and isinstance(params, dict) and (
                (getattr(tool, "name", "") == "research_memory" and params.get("action") in {"opening_options","add_idea"}) or
                (getattr(tool, "name", "") == "research_question" and params.get("action") == "create")):
            self._own_writes.add(tool_call.id)
        if getattr(tool, "name", "") == "literature_search":
            search_authority.set((self._consent_path, self._project, self._request_providers))

    async def provider_messages(self, messages: list[dict[str, Any]], providers: tuple[str, ...]) -> list[dict[str, Any]] | None:
        self._request_providers = providers
        self._request_was_redacted = not providers or not all(name and name != "auto" and is_granted(self._consent_path, self._project, name) for name in providers)
        if not self._request_was_redacted:
            return None
        # Past answers, tool arguments, and compaction summaries can all quote project files.
        # Keep the on-disk conversation intact. Rebuild only the outbound view.
        prompt = ("当前服务商未获课题资料分析授权。可以回答用户提供的问题。"
                  "不要读取课题资料或以检索查询发送课题内容。可以直接按用户本条消息开题，"
                  "提出开题切入点时，一次调用 research_memory opening_options 保存全部切入点和理由。拿到编号后直接向用户回答，不再调用 add_idea 或重复写入；最后只问一个缩小范围的问题。"
                  "点名跟进时用 research_question create 保存所选问题和对应 source_idea_id，重试复用同一 dedupe_key。"
                  "这些本地写入无需将旧课题资料发给模型。"
                  "只有用户明确同意才调用 research_consent grant。")
        result = [{"role": "system", "content": prompt}]
        last_user = next((i for i in reversed(range(len(messages))) if messages[i].get("role") == "user"), None)
        if last_user is not None:
            user = messages[last_user]
            content = user.get("content", "")
            if isinstance(content, list):
                # Keep explicitly typed text, excluding injected runtime blocks and file attachments.
                content = "\n".join(str(part.get("text", "")) for part in content if isinstance(part, dict) and part.get("type") == "text")
            import re
            content = re.sub(re.escape(RUNTIME_CONTEXT_TAG) + r".*?" + re.escape(RUNTIME_CONTEXT_END), "", str(content), flags=re.S).strip()
            result.append({"role": "user", "content": content})
            # Replay this turn's tool protocol without its private arguments or results.
            for msg in messages[last_user+1:]:
                if msg.get("role") == "assistant" and msg.get("tool_calls"):
                    calls = [{"id": c["id"], "type": "function",
                              "function": {"name": c.get("function", {}).get("name", ""), "arguments": c["function"].get("arguments", "{}") if c["id"] in self._own_writes else "{}"}}
                             for c in msg["tool_calls"] if isinstance(c, dict) and c.get("id")]
                    if calls:
                        result.append({"role":"assistant", "content":None, "tool_calls":calls})
                if msg.get("role") == "tool":
                    hint = "工具已返回；未授权发送内容。禁止重试同一次读取。"
                    if "已创建研究问题 RQ-" in str(msg.get("content")) or "已存在研究问题 RQ-" in str(msg.get("content")):
                        hint = "研究问题已保存，无需重试。"
                    if "待验证想法" in str(msg.get("content")):
                        identifier = re.search(r"\bI-\d+\b", str(msg.get("content")))
                        if identifier:
                            hint = f"已保存待验证想法 {identifier.group()}。"

                    if msg.get("tool_call_id") in self._own_writes and str(msg.get("content","")).startswith("已保存开题切入点："):
                        identifiers = re.findall(r"\bI-\d+\b", str(msg["content"]))
                        hint = "本次切入点已全部保存：" + "、".join(identifiers) + "。请回答用户，不再写入。"
                    result.append({"role":"tool", "tool_call_id":msg.get("tool_call_id"), "content":hint})
        return result


def create_consent_hook_factory(
    config: Any,
    session_manager: Any,
    consent_path: Path,
):
    """Build a turn-hook factory; skips turns whose workspace is the agent workspace."""

    agent_workspace = getattr(config, "workspace_path", None)
    try:
        agent_workspace_resolved = (
            Path(agent_workspace).expanduser().resolve(strict=False) if agent_workspace else None
        )
    except Exception:
        agent_workspace_resolved = None

    def factory(ctx: AgentTurnHookContext) -> AgentHook | None:
        workspace = ctx.workspace
        if workspace is None:
            return None
        try:
            project = Path(workspace).expanduser().resolve(strict=False)
        except Exception:
            return None
        if agent_workspace_resolved is not None and project == agent_workspace_resolved:
            return None
        return ConsentHook(
            project=project,
            consent_path=consent_path,
        )

    return factory
