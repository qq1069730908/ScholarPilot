import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from nanobot.config.schema import Config
from nanobot.webui.paper_translation import (
    parse_translation_batch,
    translate_batch,
    translation_settings,
    update_translation_settings,
)


def test_parse_translation_batch_accepts_fenced_json() -> None:
    raw = '```json\n{"translations":[{"index":0,"text":"第一段"},{"index":1,"text":"第二段"}]}\n```'
    assert parse_translation_batch(raw) == {0: "第一段", 1: "第二段"}


def test_parse_translation_batch_accepts_bare_array_and_strings() -> None:
    raw = '[{"index":2,"text":"  第三段  "},{"index":"bad","text":"x"},{"index":3}]'
    assert parse_translation_batch(raw) == {2: "第三段"}


def test_parse_translation_batch_rejects_unusable_output() -> None:
    assert parse_translation_batch("抱歉，我无法翻译。") == {}
    assert parse_translation_batch('{"translations": "nope"}') == {}


@pytest.mark.asyncio
async def test_batch_retries_plain_output_individually() -> None:
    async def chat(messages, **kwargs):
        source = messages[-1]["content"]
        if "[0]" in source:
            return SimpleNamespace(content="Only the first passage", finish_reason="stop", error_status_code=None)
        await asyncio.sleep(0)
        passage = source.rsplit("Passage:\n", 1)[-1]
        return SimpleNamespace(content=f"Translated {passage}", finish_reason="stop", error_status_code=None)

    provider = SimpleNamespace(chat=AsyncMock(side_effect=chat))
    snapshot = SimpleNamespace(provider=provider, model="translation-model")
    blocks = [{"quote": "first"}, {"quote": "second"}]
    entries, failed = await translate_batch(snapshot, blocks, "zh-CN")

    assert failed == 0
    assert [entry["text"] for entry in entries] == ["Translated first", "Translated second"]
    assert provider.chat.await_count == 3


def test_dedicated_translation_settings_keep_main_credentials_separate() -> None:
    config = Config()
    config.providers.custom.api_key = "primary-key"
    settings = update_translation_settings(config, {
        "mode": "custom",
        "api_base": "https://translation.example/v1/chat/completions",
        "model": "deepseek-chat",
        "api_key": "translation-key",
    })

    assert settings["provider"] == "deepseek"
    assert settings["api_base"] == "https://translation.example/v1"
    assert settings["api_key_configured"] is True
    assert "api_key" not in settings
    assert config.providers.custom.api_key == "primary-key"
    assert config.paper_translation.api_key == "translation-key"

    update_translation_settings(config, {"mode": "main"})
    assert translation_settings(config)["mode"] == "main"
    settings = update_translation_settings(config, {
        "mode": "custom",
        "api_base": "https://new-translation.example/v1",
        "model": "deepseek-chat",
    })
    assert settings["api_key_configured"] is False
