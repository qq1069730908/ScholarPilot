"""Discovery and installation for research skills and public marketplaces."""
import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory

from nanobot.agent.skill_metadata import BUILTIN_SKILLS_DIR, parse_skill_metadata
from nanobot.agent.skills import SkillsLoader
from nanobot.security.workspace_policy import WorkspaceBoundaryError, require_path_within
from nanobot.webui import skills_marketplace
from nanobot.webui.skills_marketplace import SkillsMarketplaceError

OPTIONAL = {"literature-comparison": "文献对照表", "prediction-audit": "逐行预测核查"}
PUBLIC_PROVIDERS = {"skillhub", "skills_sh"}


async def search_marketplace_skills(query: str, workspace_path: Path, *, provider: str = "all"):
    if provider in PUBLIC_PROVIDERS:
        return await skills_marketplace.search_marketplace_skills(query, workspace_path, provider=provider)
    return await asyncio.to_thread(_list_options, query, workspace_path, provider)


def _list_options(query: str, workspace_path: Path, provider: str):
    installed = {s["name"] for s in SkillsLoader(workspace_path).list_skills(False)}
    rows = []
    for name, title in OPTIONAL.items():
        text = (BUILTIN_SKILLS_DIR / name / "SKILL.md").read_text("utf8")
        metadata = parse_skill_metadata(text) or {}
        description = str(metadata.get("description") or title)
        if provider in {"all", "research"} and query.casefold() in f"{title} {name} {description}".casefold():
            rows.append({"id": name, "skill_id": name, "name": title, "description": description,
                         "source": "research", "provider": "research", "installed": name in installed,
                         "install_supported": True})
    return {"skills": rows, "query": query, "provider": "research", "install_supported": True}


async def trending_marketplace_skills(workspace_path: Path, *, provider: str = "all"):
    if provider in PUBLIC_PROVIDERS:
        return await skills_marketplace.trending_marketplace_skills(workspace_path, provider=provider)
    return await search_marketplace_skills("", workspace_path, provider=provider)


async def marketplace_skill_trends(skill_ids=None):
    return await skills_marketplace.marketplace_skill_trends(skill_ids or [])


async def install_marketplace_skill(source: str, skill_id: str, workspace_path: Path, *,
                                    provider: str, version: str = ""):
    if provider in PUBLIC_PROVIDERS:
        return await skills_marketplace.install_marketplace_skill(
            source, skill_id, workspace_path, provider=provider, version=version,
        )
    if source != "research" or provider != "research" or skill_id not in OPTIONAL or version:
        raise SkillsMarketplaceError("请选择科研技能目录中的技能。", status=400)
    return await asyncio.to_thread(_install, workspace_path, skill_id)


def _install(workspace_path: Path, skill_id: str):
    workspace = workspace_path.resolve()
    try:
        root = require_path_within(workspace / "skills", workspace, message="Invalid skills directory")
        target = require_path_within(root / skill_id, root, message="Invalid skill location")
    except WorkspaceBoundaryError as exc:
        raise SkillsMarketplaceError(str(exc), status=400) from exc
    root.mkdir(parents=True, exist_ok=True)
    existing = target.exists()
    if existing and not (target / "SKILL.md").is_file():
        raise SkillsMarketplaceError("同名目录已存在，请检查目录内容。", status=409)
    if not existing:
        with TemporaryDirectory(dir=root) as temp:
            stage = Path(temp) / skill_id
            stage.mkdir()
            (stage / "SKILL.md").write_bytes((BUILTIN_SKILLS_DIR / skill_id / "SKILL.md").read_bytes())
            stage.rename(target)
    return {"installed": True, "already_installed": existing, "provider": "research", "name": skill_id}
