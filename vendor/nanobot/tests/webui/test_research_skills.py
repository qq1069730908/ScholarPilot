import pytest

from nanobot.webui.research_skills import search_marketplace_skills, install_marketplace_skill, SkillsMarketplaceError
from nanobot.webui import research_skills, skills_marketplace
from nanobot.agent.skills import SkillsLoader


@pytest.mark.asyncio
async def test_research_discovery_installs_only_selected_documents(tmp_path):
    rows = (await search_marketplace_skills("预测", tmp_path))["skills"]
    assert [row["skill_id"] for row in rows] == ["prediction-audit"]
    assert not rows[0]["installed"]
    async def install(name):
        return await install_marketplace_skill("research", name, tmp_path, provider="research")
    assert not (await install("prediction-audit"))["already_installed"]
    assert (await install("prediction-audit"))["already_installed"]
    assert "逐行预测核查" in SkillsLoader(tmp_path).load_skill("prediction-audit")
    with pytest.raises(SkillsMarketplaceError):
        await install("weather")


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["skillhub", "skills_sh"])
async def test_research_gateway_routes_public_marketplaces(provider, tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    catalog = {"provider": provider, "skills": [{"skill_id": "find-skills"}]}
    search = AsyncMock(return_value=catalog)
    trending = AsyncMock(return_value=catalog)
    install = AsyncMock(return_value={"installed": True})
    monkeypatch.setattr(skills_marketplace, "search_marketplace_skills", search)
    monkeypatch.setattr(skills_marketplace, "trending_marketplace_skills", trending)
    monkeypatch.setattr(skills_marketplace, "install_marketplace_skill", install)

    assert await research_skills.search_marketplace_skills("find skills", tmp_path, provider=provider) == catalog
    assert await research_skills.trending_marketplace_skills(tmp_path, provider=provider) == catalog
    assert await research_skills.install_marketplace_skill(
        "example/skills", "find-skills", tmp_path, provider=provider, version="1.0.0",
    ) == {"installed": True}
    search.assert_awaited_once_with("find skills", tmp_path, provider=provider)
    trending.assert_awaited_once_with(tmp_path, provider=provider)
    install.assert_awaited_once_with("example/skills", "find-skills", tmp_path, provider=provider, version="1.0.0")
