"""Paper translation model selection and passage completion."""
from __future__ import annotations

import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from loguru import logger

from nanobot.config.loader import resolve_config_env_vars
from nanobot.config.schema import (
    Config,
    ModelAPIConfig,
    ModelPresetConfig,
    PaperTranslationConfig,
    ProviderConfig,
)
from nanobot.providers.factory import ProviderSnapshot, build_provider_snapshot
from nanobot.providers.routing import resolve_provider_route


class PaperTranslationError(ValueError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _custom_preset(config: Config) -> ModelPresetConfig:
    translation = config.paper_translation
    config.providers.custom = ProviderConfig(
        api_base=translation.api_base, api_key=translation.api_key,
    )
    return ModelPresetConfig(
        model=translation.model, provider="custom",
        api=ModelAPIConfig(supported_apis=("chat_completions",)),
    )


def _dedicated_preset(config: Config) -> ModelPresetConfig:
    translation = config.paper_translation
    if translation.mode == "custom":
        return _custom_preset(config)
    if not translation.preset_name:
        raise PaperTranslationError(400, "请选择翻译模型")
    return config.resolve_preset(translation.preset_name)


def translation_snapshot(config: Config, path: Path) -> ProviderSnapshot:
    config = resolve_config_env_vars(config, config_path=path)
    if config.paper_translation.mode == "main":
        return build_provider_snapshot(config)
    config.agents.defaults.fallback_models = []
    return build_provider_snapshot(config, preset=_dedicated_preset(config))


def translation_settings(config: Config) -> dict[str, Any]:
    translation = config.paper_translation
    if translation.mode == "custom":
        model = translation.model
        address = urlsplit(translation.api_base).hostname or ""
        provider = "deepseek" if "deepseek" in f"{model} {address}".lower() else "custom"
    else:
        model = ""
        provider = ""
        try:
            preset = config.resolve_preset(
                translation.preset_name if translation.mode == "preset" else None,
            )
            model = preset.model
            provider = config.get_provider_name(preset=preset) or preset.provider
        except KeyError:
            pass
    return {
        "mode": translation.mode,
        "preset_name": translation.preset_name,
        "model": model,
        "provider": provider,
        "custom_model": translation.model,
        "api_base": translation.api_base,
        "api_key_configured": bool(translation.api_key),
    }


def _setting_text(payload: dict[str, Any], key: str, limit: int) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise PaperTranslationError(400, f"{key} 无效")
    return value.strip()


def _api_base(value: str) -> str:
    try:
        parts = urlsplit(value)
        if parts.port == 0:
            raise ValueError
        if (
            parts.scheme not in {"http", "https"} or not parts.hostname
            or parts.username is not None or parts.password is not None
            or parts.query or parts.fragment or any(char.isspace() for char in value)
        ):
            raise ValueError
    except ValueError:
        raise PaperTranslationError(400, "请输入有效的 HTTP 或 HTTPS 接口地址") from None
    return value.rstrip("/").removesuffix("/chat/completions").rstrip("/")


def update_translation_settings(config: Config, payload: dict[str, Any]) -> dict[str, Any]:
    if os.environ.get("SCHOLARPILOT_DEMO_LOCK_KEYS", "").strip().lower() in {"1", "true", "yes"}:
        raise PaperTranslationError(403, "演示用：当前为演示模式，API Key 已内嵌，不允许更改。")
    mode = payload.get("mode")
    if mode not in ("main", "preset", "custom"):
        raise PaperTranslationError(400, "翻译接口模式无效")
    current = config.paper_translation
    draft = current.model_dump()
    draft["mode"] = mode
    if mode == "preset":
        draft["preset_name"] = _setting_text(payload, "preset_name", 200)
    elif mode == "custom":
        address = _api_base(_setting_text(payload, "api_base", 2048))
        draft["api_base"] = address
        draft["model"] = _setting_text(payload, "model", 200)
        if "api_key" in payload:
            key = payload["api_key"]
            if key is not None and (
                not isinstance(key, str) or not key.strip() or len(key) > 4096
            ):
                raise PaperTranslationError(400, "API Key 无效")
            draft["api_key"] = key.strip() if isinstance(key, str) else None
        elif address != current.api_base:
            draft["api_key"] = None

    config.paper_translation = PaperTranslationConfig.model_validate(draft)
    if mode != "main":
        validation = config.model_copy(deep=True)
        try:
            resolve_provider_route(validation, preset=_dedicated_preset(validation))
        except (KeyError, ValueError):
            raise PaperTranslationError(400, "翻译模型配置不可用，请检查接口地址、模型和凭据") from None
    return translation_settings(config)


_JSON_FENCE = re.compile(r"\x60{3}(?:json)?[ \t]*\r?\n(.*?)\x60{3}", re.I | re.S)
_TRANSLATION_ARRAY = (
    "Translate every numbered passage independently. Preserve each zero-based index. "
    'Return only a JSON object: {"translations":[{"index":0,"text":"..."}]}.'
)
_PLAIN_TEXT = "Translate the passage. Return only its translation as plain text."
_TRANSLATION_SYSTEM = (
    "You translate academic papers. Preserve technical terms, notation, citations and numbers. "
    "Do not summarize, merge passages, or add explanations. "
)


def parse_translation_batch(raw: str) -> dict[int, str]:
    fence = _JSON_FENCE.search(raw)
    text = (fence.group(1) if fence else raw).strip()
    try:
        data = json.loads(text)
    except ValueError:
        import json_repair

        try:
            data = json_repair.loads(text)
        except (ValueError, RecursionError):
            return {}
    items = data.get("translations") if isinstance(data, dict) else data
    if not isinstance(items, list):
        return {}
    result: dict[int, str] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        index = item.get("index")
        if isinstance(index, str) and re.fullmatch(r"[0-9]{1,3}", index):
            index = int(index)
        value = item.get("text")
        if type(index) is int and index >= 0 and isinstance(value, str) and value.strip():
            result.setdefault(index, value.strip())
    return result


async def _complete(
    snapshot: ProviderSnapshot, instructions: str, user_text: str, max_tokens: int,
) -> tuple[str, str]:
    try:
        response = await snapshot.provider.chat(
            [
                {"role": "system", "content": _TRANSLATION_SYSTEM + instructions},
                {"role": "user", "content": user_text},
            ],
            model=snapshot.model, max_tokens=max_tokens, temperature=0.0, reasoning_effort="none",
        )
    except Exception as exc:
        logger.warning("Paper translation provider call failed ({})", type(exc).__name__)
        raise PaperTranslationError(502, "翻译接口暂不可用，请稍后重试") from None
    if response.error_status_code in {401, 403}:
        raise PaperTranslationError(502, "翻译接口鉴权失败，请检查所选接口的 API Key 或登录状态")
    if response.finish_reason == "error":
        if response.error_status_code == 429:
            raise PaperTranslationError(502, "翻译接口请求过多，请稍后重试")
        raise PaperTranslationError(502, "翻译接口未能完成请求，请检查译文页选择的接口")
    return (response.content or "").strip(), response.finish_reason


async def translate_passage(
    snapshot: ProviderSnapshot,
    quote: str,
    language: str,
    *,
    prefix: str = "",
    suffix: str = "",
) -> str:
    source = f"Target language: {language}\n\nPassage:\n{quote}"
    if prefix.strip():
        source += f"\n\nContext before (do not translate):\n{prefix[-400:]}"
    if suffix.strip():
        source += f"\n\nContext after (do not translate):\n{suffix[:400]}"
    text, reason = await _complete(
        snapshot, _PLAIN_TEXT, source, min(8192, max(1024, len(quote) * 2)),
    )
    if reason in {"length", "max_tokens"}:
        raise PaperTranslationError(502, "译文被截断，请缩小选段或换用其他翻译模型")
    if not text:
        raise PaperTranslationError(502, "翻译接口未返回译文，请重试或在译文页切换接口")
    return text


async def translate_batch(
    snapshot: ProviderSnapshot, blocks: list[dict[str, Any]], language: str,
) -> tuple[list[dict[str, Any]], int]:
    quotes = [block["quote"][:4000] for block in blocks]
    parsed: dict[int, str] = {}
    if len(quotes) > 1:
        passages = "\n\n".join(f"[{index}] {quote}" for index, quote in enumerate(quotes))
        text, reason = await _complete(
            snapshot, _TRANSLATION_ARRAY, f"Target language: {language}\n\n{passages}",
            min(8192, max(1024, 2 * sum(map(len, quotes)))),
        )
        if text and reason not in {"length", "max_tokens"}:
            parsed = parse_translation_batch(text)

    pending = [index for index in range(len(quotes)) if index not in parsed]
    limit = asyncio.Semaphore(4)

    async def complete_one(index: int) -> str | PaperTranslationError:
        async with limit:
            try:
                return await translate_passage(snapshot, quotes[index], language)
            except PaperTranslationError as exc:
                return exc

    errors: list[PaperTranslationError] = []
    responses = await asyncio.gather(*(complete_one(index) for index in pending))
    for index, value in zip(pending, responses, strict=True):
        if isinstance(value, PaperTranslationError):
            errors.append(value)
        else:
            parsed[index] = value
    entries = [{**block, "text": parsed[index]} for index, block in enumerate(blocks) if index in parsed]
    if not entries and errors:
        raise errors[0]
    return entries, len(errors)
