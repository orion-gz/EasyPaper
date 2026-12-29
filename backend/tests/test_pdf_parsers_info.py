"""GET /api/settings/pdf-parsers가 Marker의 OCR 상태를 알려 주는지 검증한다."""
import pytest

import venv_manager


@pytest.mark.parametrize("missing", [None, "llama-server"])
def test_marker_reports_which_ocr_tool_is_missing(test_client, monkeypatch, missing):
    monkeypatch.setattr(venv_manager, "marker_ocr_missing_tool", lambda: missing)
    parsers = {p["id"]: p for p in test_client.get("/api/settings/pdf-parsers").json()["parsers"]}
    assert parsers["marker"]["ocr_missing_tool"] == missing
    assert "ocr_missing_tool" not in parsers["mineru"]
