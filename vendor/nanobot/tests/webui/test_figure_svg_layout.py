from types import SimpleNamespace

import pytest
from research_ext.figures.svg import validate_svg
from research_ext.figures.svg_layout import audit_svg_layout

from nanobot.webui.figure_host import NanobotFigureExecution

BROKEN = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 130">'
    '<rect id="reference-panel-1" data-role="panel" x="15" y="10" width="130" height="110" fill="#ddeeff"/>'
    '<rect x="55" y="18" width="80" height="30" fill="#aabbcc"/>'
    '<g transform="translate(10 0)"><text id="metric" x="210" y="40" font-size="20">Accuracy 91.5%</text>'
    '<text id="cohort" x="175" y="40" font-size="20">Test cohort</text></g></svg>'
)
PLACED = (
    BROKEN.replace(' id="reference-panel-1"', '').replace('width="130"', 'width="240"')
    .replace('x="210"', 'x="50"').replace('x="175" y="40"', 'x="50" y="85"')
)
PANELS = [(15, 10, 240, 110)]


@pytest.mark.asyncio
@pytest.mark.parametrize("accept", [True, False])
async def test_svg_layout_repair_measures_collisions_and_preserves_label_content(accept):
    original = validate_svg(BROKEN)
    audit = await audit_svg_layout(original, PANELS)
    if audit is None:
        pytest.skip("Chromium renderer unavailable")
    assert audit.counts == {"overflow": 1, "panel": 0, "overlap": 1, "geometry": 1}

    async def chat(_scope, messages, *, max_tokens):
        assert 'Label "metric: Accuracy 91.5%" extends beyond the canvas.' in messages[1]["content"]
        assert "Outer panel reference-panel-1 must have x=15, y=10, width=240, height=110." in messages[1]["content"]
        assert max_tokens == 16000
        return PLACED if accept else PLACED.replace("91.5%", "95.1%")

    execution = SimpleNamespace(_chat=chat, model_calls=[], _record_references=lambda *_: None)
    svg, audit = await NanobotFigureExecution._repair_svg(execution, None, original, PANELS)
    assert audit["initial_defects"] == 3 and audit["rounds"] == 1
    assert audit["status"] == ("clean" if accept else "remaining")
    assert audit["remaining_defects"] == (0 if accept else 3)
    assert svg == (validate_svg(PLACED) if accept else original)
