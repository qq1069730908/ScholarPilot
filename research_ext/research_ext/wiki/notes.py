"""Address blocks within an imported local text source."""

import re
from typing import Any

from research_ext.wiki.model import normalized

MAX_NOTE_CHARS = 30_000


def note_blocks(content: str, budget: int = MAX_NOTE_CHARS) -> list[dict[str, str]]:
    blocks = []
    remaining = budget
    for paragraph in re.split(r"\n[ \t]*\n", content):
        pending = normalized(paragraph)
        while pending and remaining > 0:
            maximum = min(1200, remaining)
            end = len(pending) if len(pending) <= maximum else pending.rfind(" ", maximum // 2, maximum)
            if end < 1:
                end = maximum
            block = pending[:end].strip()
            blocks.append({"anchor": f"B{len(blocks) + 1}", "text": block})
            remaining -= end
            pending = pending[end:].lstrip()
    return blocks


def note_material(source: dict[str, Any], budget: int = MAX_NOTE_CHARS) -> dict[str, Any]:
    return {**{key: val for key, val in source.items() if key != "text"},
            "passages": note_blocks(source["text"], budget)}
