"""Tests for read-only Zotero 7 Local HTTP API client and local-instance guards."""

from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest

from services.zotero_local import (
    ZOTERO_LOCAL_BASE_URL,
    ZoteroLocalClient,
    ZoteroLocalError,
    is_local_instance,
    is_remote_desktop_client,
)


def _make_app(*, desktop_enabled: bool | None = None):
    if desktop_enabled is None:
        return SimpleNamespace(state=SimpleNamespace(desktop_connections=None))
    return SimpleNamespace(
        state=SimpleNamespace(
            desktop_connections=SimpleNamespace(config={"enabled": desktop_enabled})
        )
    )


def _make_request(
    *,
    scope: dict | None = None,
    headers: dict[str, str] | None = None,
    client_host: str | None = "127.0.0.1",
    url_hostname: str | None = "127.0.0.1",
):
    return SimpleNamespace(
        scope=scope or {},
        headers=headers or {},
        client=SimpleNamespace(host=client_host) if client_host is not None else None,
        url=SimpleNamespace(hostname=url_hostname) if url_hostname is not None else None,
    )


async def test_zotero_local_guard_and_redirect_rejection(monkeypatch):
    import config
    from services import lab

    assert ZOTERO_LOCAL_BASE_URL == "http://127.0.0.1:23119/api/users/0"

    # Never accepts user-supplied base URL, host, or port
    with pytest.raises(TypeError):
        ZoteroLocalClient(base_url="http://169.254.169.254")  # type: ignore[call-arg]
    with pytest.raises(TypeError):
        ZoteroLocalClient(host="example.com")  # type: ignore[call-arg]

    # Default: Lab Mode disabled, desktop off, non-loopback APP_HOST
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.delenv("EASYPAPER_DESKTOP", raising=False)
    monkeypatch.delenv("APP_HOST", raising=False)
    monkeypatch.setattr(config, "APP_HOST", "0.0.0.0")

    # is_remote_desktop_client checks app.state.desktop_connections.config["enabled"]
    assert is_remote_desktop_client(None) is False
    assert is_remote_desktop_client(_make_app(desktop_enabled=None)) is False
    assert is_remote_desktop_client(_make_app(desktop_enabled=False)) is False
    assert is_remote_desktop_client(_make_app(desktop_enabled=True)) is True

    # Non-loopback host -> False
    assert is_local_instance(_make_app(desktop_enabled=None)) is False

    # Loopback hosts (127.0.0.1, localhost, ::1) with Lab Mode disabled -> True
    for loopback_host in ("127.0.0.1", "localhost", "::1"):
        monkeypatch.setattr(config, "APP_HOST", loopback_host)
        assert is_local_instance(_make_app(desktop_enabled=None)) is True
        assert is_local_instance(_make_app(desktop_enabled=None), _make_request()) is True

    # Starlette TestClient defaults (testclient / testserver) allowed on loopback
    monkeypatch.setattr(config, "APP_HOST", "127.0.0.1")
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(client_host="testclient", url_hostname="testserver"),
    ) is True

    # Proxy headers or non-loopback client/host on request -> False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(headers={"X-Forwarded-For": "203.0.113.5"}),
    ) is False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(headers={"Forwarded": "for=203.0.113.5"}),
    ) is False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(headers={"X-Real-IP": "198.51.100.2"}),
    ) is False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(headers={"X-Forwarded-Host": "papers.example.com"}),
    ) is False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(headers={"Host": "papers.example.com:8000"}, url_hostname=None),
    ) is False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(headers={"Host": "[::1]:8000"}, url_hostname=None),
    ) is True
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(client_host="192.168.1.50"),
    ) is False
    assert is_local_instance(
        _make_app(desktop_enabled=None),
        _make_request(url_hostname="papers.example.com"),
    ) is False

    # Lab Mode enabled -> ALWAYS False (even on loopback or desktop)
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": True})
    assert is_local_instance(_make_app(desktop_enabled=None)) is False
    monkeypatch.setenv("EASYPAPER_DESKTOP", "1")
    assert is_local_instance(_make_app(desktop_enabled=False)) is False

    # Desktop mode with Lab Mode disabled:
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(config, "APP_HOST", "0.0.0.0")
    assert is_local_instance(_make_app(desktop_enabled=False)) is True
    # Remote desktop connection enabled -> False
    assert is_local_instance(_make_app(desktop_enabled=True)) is False
    # Request forwarded through RemoteGateway (desktop_remote_target) -> False
    assert is_local_instance(
        _make_app(desktop_enabled=False),
        _make_request(scope={"desktop_remote_target": "https://lab.example.com"}),
    ) is False

    # Now test ZoteroLocalClient HTTP behavior, redirect rejection, parsing, and streaming cap
    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url).startswith(ZOTERO_LOCAL_BASE_URL)
        assert request.headers.get("Zotero-API-Version") == "3"
        path = request.url.path
        params = request.url.params

        if path == "/api/users/0/collections":
            if params.get("limit") == "1":
                return httpx.Response(
                    200,
                    json=[{"key": "COL1", "data": {"name": "NLP"}}],
                    headers={"Zotero-API-Version": "3", "X-Zotero-Version": "7.0.11"},
                )
            start = int(params.get("start", "0"))
            if start == 0:
                return httpx.Response(
                    200,
                    json=[{"key": f"COL{i}", "data": {"name": f"Col {i}"}} for i in range(100)],
                    headers={"Total-Results": "102"},
                )
            return httpx.Response(
                200,
                json=[{"key": f"COL{i}", "data": {"name": f"Col {i}"}} for i in range(100, 102)],
                headers={"Total-Results": "102"},
            )

        if path == "/api/users/0/items":
            return httpx.Response(
                200,
                json=[
                    {"key": "ITEM1", "data": {"title": "Attention Is All You Need"}},
                    {"key": "ITEM2", "data": {"title": "BERT"}},
                ],
                headers={"Total-Results": "2"},
            )

        if path == "/api/users/0/collections/COL1/items":
            return httpx.Response(
                200,
                json=[
                    {"key": "ITEM1", "data": {"title": "Attention Is All You Need"}},
                    {"key": "ITEM2", "data": {"title": "BERT"}},
                ],
                headers={"Total-Results": "2"},
            )

        if path == "/api/users/0/collections/COL2/items":
            return httpx.Response(
                200,
                json=[
                    {"key": "ITEM2", "data": {"title": "BERT"}},
                    {"key": "ITEM3", "data": {"title": "GPT-4"}},
                ],
                headers={"Total-Results": "2"},
            )

        if path == "/api/users/0/collections/REDIRCOL/items":
            return httpx.Response(302, headers={"Location": "http://169.254.169.254/latest/meta-data/"})

        if path == "/api/users/0/items/ITEM1/children":
            return httpx.Response(
                200,
                json=[
                    {"key": "ATT1", "data": {"itemType": "attachment", "contentType": "application/pdf"}},
                    {"key": "NOTE1", "data": {"itemType": "note", "note": "<p>Great paper</p>"}},
                ],
                headers={"Total-Results": "2"},
            )

        if path == "/api/users/0/items/ATT1/file":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\nlocal-pdf-content",
                headers={"Content-Type": "application/pdf", "Content-Length": "26"},
            )

        if path == "/api/users/0/items/ATTREDIR/file":
            return httpx.Response(302, headers={"Location": "http://169.254.169.254/secret"})

        if path == "/api/users/0/items/ATTBIGHEADER/file":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\nsmall",
                headers={"Content-Type": "application/pdf", "Content-Length": "999999"},
            )

        if path == "/api/users/0/items/ATTBIGSTREAM/file":
            class _OversizedStream(httpx.AsyncByteStream):
                async def __aiter__(self):
                    yield b"%PDF-1.7\n"
                    yield b"X" * 30
                    yield b"Y" * 30

            return httpx.Response(200, stream=_OversizedStream(), headers={"Content-Type": "application/pdf"})

        raise AssertionError(f"Unexpected local request: {request.method} {request.url}")

    # Deliberately construct injected client with follow_redirects=True to prove
    # ZoteroLocalClient enforces follow_redirects=False per-request and rejects 302.
    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport, follow_redirects=True) as raw_client:
        local = ZoteroLocalClient(client=raw_client)

        status = await local.check_status()
        assert status["available"] is True
        assert status["zotero_version"] == "7.0.11"

        cols = await local.list_collections()
        assert len(cols) == 102
        assert cols[0]["key"] == "COL0" and cols[-1]["key"] == "COL101"

        all_items = await local.fetch_items()
        assert [it["key"] for it in all_items] == ["ITEM1", "ITEM2"]

        scoped_items = await local.fetch_items(collection_keys=["COL1", "COL2"])
        assert [it["key"] for it in scoped_items] == ["ITEM1", "ITEM2", "ITEM3"]

        children = await local.fetch_item_children("ITEM1")
        assert [c["key"] for c in children] == ["ATT1", "NOTE1"]

        # Redirects MUST be rejected for both JSON endpoints and PDF downloads
        with pytest.raises(ZoteroLocalError) as exc_col_redir:
            await local.fetch_items(collection_keys=["REDIRCOL"])
        assert exc_col_redir.value.code == "zotero_local_redirect_rejected"

        with pytest.raises(ZoteroLocalError) as exc_pdf_redir:
            await local.download_attachment_pdf("ATTREDIR", max_bytes=1024)
        assert exc_pdf_redir.value.code == "zotero_local_redirect_rejected"

        # PDF download: under cap OK, header cap rejected, streaming cap rejected
        pdf = await local.download_attachment_pdf("ATT1", max_bytes=64)
        assert pdf == b"%PDF-1.7\nlocal-pdf-content"

        with pytest.raises(ZoteroLocalError) as exc_hdr:
            await local.download_attachment_pdf("ATTBIGHEADER", max_bytes=64)
        assert exc_hdr.value.code == "zotero_file_too_large"

        with pytest.raises(ZoteroLocalError) as exc_stream:
            await local.download_attachment_pdf("ATTBIGSTREAM", max_bytes=32)
        assert exc_stream.value.code == "zotero_file_too_large"

        # Default max_bytes derives from config.MAX_FILE_SIZE_MB
        monkeypatch.setattr(config, "MAX_FILE_SIZE_MB", 1)
        pdf_default = await local.download_attachment_pdf("ATT1")
        assert pdf_default == b"%PDF-1.7\nlocal-pdf-content"


async def test_zotero_local_status_errors_validation_and_lifecycle():
    # Unreachable local server -> check_status returns available=False
    def connect_fail_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Connection refused", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(connect_fail_handler)) as c1:
        local1 = ZoteroLocalClient(client=c1)
        st1 = await local1.check_status()
        assert st1["available"] is False
        assert st1["reason"] == "unreachable"

    # HTTP 403 -> local API disabled in Zotero settings
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda req: httpx.Response(403, text="Local API disabled"))
    ) as c2:
        local2 = ZoteroLocalClient(client=c2)
        st2 = await local2.check_status()
        assert st2["available"] is False
        assert st2["reason"] == "api_disabled"

    # HTTP 302 on check_status -> raises redirect rejection error
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda req: httpx.Response(302, headers={"Location": "http://example.com"}))
    ) as c3:
        local3 = ZoteroLocalClient(client=c3)
        with pytest.raises(ZoteroLocalError) as exc_302:
            await local3.check_status()
        assert exc_302.value.code == "zotero_local_redirect_rejected"

    # Input validation prevents path traversal and empty collection list avoids requests
    calls = 0

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=[])

    raw = httpx.AsyncClient(transport=httpx.MockTransport(fail_if_called))
    async with ZoteroLocalClient(client=raw) as local:
        assert await local.fetch_items(collection_keys=[]) == []
        assert calls == 0

        for bad_key in ("", "../secret", "A/B", "A?foo=1", "A#frag", "A\n"):
            with pytest.raises(ValueError):
                await local.fetch_items(collection_keys=[bad_key])
            with pytest.raises(ValueError):
                await local.fetch_item_children(bad_key)
            with pytest.raises(ValueError):
                await local.download_attachment_pdf(bad_key, max_bytes=1024)
    assert raw.is_closed is False
    await raw.aclose()

    # Owned client timeouts, follow_redirects=False, and clean async context close
    async with ZoteroLocalClient() as owned:
        assert owned._client.follow_redirects is False
        assert owned._client.timeout.connect == pytest.approx(1.5)
        assert owned._client.timeout.read == pytest.approx(30.0)
        assert owned._client.is_closed is False
    assert owned._client.is_closed is True


async def test_zotero_local_host_injection_missing_client_and_short_page_pagination(monkeypatch):
    """Important #7: Reject malformed Host headers with userinfo/path/query/fragment,
    fail closed when request.client is None, and advance pagination by len(page_data)."""
    import config
    from services import lab

    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.delenv("EASYPAPER_DESKTOP", raising=False)
    monkeypatch.setattr(config, "APP_HOST", "127.0.0.1")
    app = _make_app(desktop_enabled=None)

    for bad_host in (
        "evil.com@127.0.0.1",
        "user:pass@127.0.0.1:8000",
        "127.0.0.1/evil",
        "127.0.0.1?foo=1",
        "127.0.0.1#frag",
        "127.0.0.1:notaport",
    ):
        assert is_local_instance(
            app,
            _make_request(headers={"Host": bad_host}, url_hostname=None),
        ) is False, f"Expected Host={bad_host!r} to be rejected"

    # Missing request.client fails closed
    assert is_local_instance(app, _make_request(client_host=None)) is False

    # Short-page pagination: server returns 40 + 40 items when Total-Results: 80
    observed_starts: list[int] = []

    def short_page_handler(request: httpx.Request) -> httpx.Response:
        start = int(request.url.params.get("start", "0"))
        observed_starts.append(start)
        if start == 0:
            return httpx.Response(
                200,
                json=[{"key": f"I{i:03d}"} for i in range(40)],
                headers={"Total-Results": "80"},
            )
        if start == 40:
            return httpx.Response(
                200,
                json=[{"key": f"I{i:03d}"} for i in range(40, 80)],
                headers={"Total-Results": "80"},
            )
        return httpx.Response(200, json=[], headers={"Total-Results": "80"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(short_page_handler)) as raw:
        local = ZoteroLocalClient(client=raw)
        items = await local.fetch_items()
        assert len(items) == 80
        assert observed_starts == [0, 40]
        assert items[0]["key"] == "I000" and items[-1]["key"] == "I079"
