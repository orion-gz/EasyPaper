"""Tests for Zotero Web API v3 client (`backend/services/zotero_client.py`)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import json

import socket

import httpx
import pytest

from services import zotero_client
from services.zotero_client import (
    ZOTERO_WEB_BASE_URL,
    ZoteroAPIError,
    ZoteroPreconditionError,
    ZoteroRateLimitError,
    ZoteroWebClient,
)


async def test_zotero_web_client_pagination_304_batching_412_and_backoff(monkeypatch):
    secret_key = "zot-super-secret-api-key-987654"
    recorded_requests: list[httpx.Request] = []
    batch_payload_sizes: list[int] = []
    collection_batch_sizes: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        recorded_requests.append(request)

        # Every API call must target api.zotero.org with required v3 headers.
        assert str(request.url).startswith(ZOTERO_WEB_BASE_URL)
        assert request.headers.get("Zotero-API-Version") == "3"
        assert request.headers.get("Zotero-API-Key") == secret_key
        assert secret_key not in str(request.url)

        path = request.url.path
        params = request.url.params

        # 1. verify_key
        if path == "/keys/current":
            return httpx.Response(
                200,
                json={
                    "key": secret_key,
                    "userID": 4242,
                    "username": "researcher",
                    "access": {"user": {"library": True, "files": True, "notes": True, "write": True}},
                },
            )

        # 2. list_groups
        if path == "/users/4242/groups":
            return httpx.Response(
                200,
                json=[{"id": 99, "data": {"name": "Lab Group"}}],
                headers={"Total-Results": "1"},
            )

        # 3. 2-page Total-Results: 150 fetch + 304 Not Modified
        if path == "/users/4242/items" and request.method == "GET":
            if request.headers.get("If-Modified-Since-Version") == "42":
                return httpx.Response(304, headers={"Last-Modified-Version": "42"})
            start = int(params.get("start", "0"))
            limit = int(params.get("limit", "100"))
            assert limit == 100
            if start == 0:
                items = [{"key": f"ITEM{i:04d}", "version": 42, "data": {"title": f"Paper {i}"}} for i in range(100)]
                return httpx.Response(
                    200,
                    json=items,
                    headers={
                        "Total-Results": "150",
                        "Last-Modified-Version": "42",
                        "Backoff": "15",
                    },
                )
            if start == 100:
                items = [{"key": f"ITEM{i:04d}", "version": 42, "data": {"title": f"Paper {i}"}} for i in range(100, 150)]
                return httpx.Response(
                    200,
                    json=items,
                    headers={
                        "Total-Results": "150",
                        "Last-Modified-Version": "42",
                    },
                )

        if path == "/users/4242/collections" and request.method == "GET":
            if request.headers.get("If-Modified-Since-Version") == "10":
                return httpx.Response(304, headers={"Last-Modified-Version": "10"})
            return httpx.Response(
                200,
                json=[{"key": "COL00001", "version": 10, "data": {"name": "Transformers"}}],
                headers={"Total-Results": "1", "Last-Modified-Version": "10"},
            )

        # 4. fetch_deleted
        if path == "/users/4242/deleted":
            assert params.get("since") == "40"
            return httpx.Response(
                200,
                json={"collections": ["OLD_COL"], "items": ["OLD_ITEM"], "searches": [], "tags": [], "settings": []},
                headers={"Last-Modified-Version": "44"},
            )

        # 5. 65-item batch write split into 50 + 15
        if path == "/users/4242/items" and request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            batch_payload_sizes.append(len(body))
            assert len(body) <= 50
            return httpx.Response(
                200,
                json={
                    "successful": {str(i): {"key": f"NEW_{len(batch_payload_sizes)}_{i}"} for i in range(len(body))},
                    "success": {str(i): f"NEW_{len(batch_payload_sizes)}_{i}" for i in range(len(body))},
                    "unchanged": {},
                    "failed": {},
                },
                headers={"Last-Modified-Version": str(44 + len(batch_payload_sizes))},
            )

        if path == "/users/4242/collections" and request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            collection_batch_sizes.append(len(body))
            assert len(body) <= 50
            return httpx.Response(
                200,
                json={
                    "successful": {str(i): {"key": f"COL_{len(collection_batch_sizes)}_{i}"} for i in range(len(body))},
                    "success": {str(i): f"COL_{len(collection_batch_sizes)}_{i}" for i in range(len(body))},
                    "unchanged": {},
                    "failed": {},
                },
                headers={"Last-Modified-Version": "47"},
            )

        # 6. patch_item success & 412 precondition failed
        if path == "/users/4242/items/ITEM0001" and request.method == "PATCH":
            if request.headers.get("If-Unmodified-Since-Version") == "42":
                return httpx.Response(204, headers={"Last-Modified-Version": "48"})
            return httpx.Response(
                412,
                text=f"Precondition failed for key {secret_key}",
                headers={"Last-Modified-Version": "49"},
            )

        # 7. 429 rate limiting with Retry-After + Backoff
        if path == "/groups/99/items":
            return httpx.Response(
                429,
                text=f"Rate limit hit for {secret_key}",
                headers={"Retry-After": "30", "Backoff": "15"},
            )

        if path == "/groups/100/items":
            return httpx.Response(
                429,
                text="Backoff only",
                headers={"Backoff": "15"},
            )

        # 8. Auth error echoing secret in body
        if path == "/groups/403/items":
            return httpx.Response(403, text=f"Forbidden token={secret_key}")

        # 9. Streaming PDF downloads
        if path == "/users/4242/items/PDFOK1/file":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\nhello world",
                headers={"Content-Type": "application/pdf", "Content-Length": "20"},
            )
        if path == "/users/4242/items/PDFHEADERBIG/file":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\nshort",
                headers={"Content-Type": "application/pdf", "Content-Length": "999999"},
            )
        if path == "/users/4242/items/PDFSTREAMBIG/file":
            # No Content-Length header, but streamed chunks exceed max_bytes
            class _LargeStream(httpx.AsyncByteStream):
                async def __aiter__(self):
                    yield b"%PDF-1.7\n"
                    yield b"A" * 40
                    yield b"B" * 40

            return httpx.Response(200, stream=_LargeStream(), headers={"Content-Type": "application/pdf"})

        raise AssertionError(f"Unexpected request: {request.method} {request.url}")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as raw_client:
        zclient = ZoteroWebClient(secret_key, client=raw_client)

        # Secret redaction in repr / str
        assert secret_key not in repr(zclient)
        assert secret_key not in str(zclient)

        # verify_key
        key_info = await zclient.verify_key()
        assert key_info["userID"] == 4242
        assert key_info["username"] == "researcher"
        assert key_info["access"]["user"]["write"] is True
        assert "key" not in key_info

        # list_groups
        groups = await zclient.list_groups("4242")
        assert len(groups) == 1 and groups[0]["id"] == 99

        # 2-page Total-Results: 150 fetch preserves Backoff: 15 from page 1
        items, version, not_modified = await zclient.fetch_items("users/4242")
        assert len(items) == 150
        assert items[0]["key"] == "ITEM0000"
        assert items[-1]["key"] == "ITEM0149"
        assert version == 42
        assert not_modified is False
        assert zclient.last_backoff_seconds == 15

        # 304 Not Modified on fetch_items and fetch_collections
        items_304, ver_304, nm_304 = await zclient.fetch_items("users/4242", since=42)
        assert items_304 == []
        assert ver_304 == 42
        assert nm_304 is True
        assert zclient.last_backoff_seconds == 0

        cols, col_ver, col_nm = await zclient.fetch_collections("users/4242")
        assert len(cols) == 1 and col_ver == 10 and col_nm is False
        cols_304, col_ver_304, col_nm_304 = await zclient.fetch_collections("users/4242", since=10)
        assert cols_304 == [] and col_ver_304 == 10 and col_nm_304 is True

        # fetch_deleted
        deleted, del_ver = await zclient.fetch_deleted("users/4242", since=40)
        assert deleted["items"] == ["OLD_ITEM"]
        assert deleted["collections"] == ["OLD_COL"]
        assert del_ver == 44

        # 65-item batch write split into 50 + 15 with non-overlapping re-indexed keys
        payload_65 = [{"itemType": "journalArticle", "title": f"Item {i}"} for i in range(65)]
        write_res = await zclient.write_items("users/4242", payload_65)
        assert batch_payload_sizes == [50, 15]
        assert len(write_res["success"]) == 65
        assert "0" in write_res["success"] and "49" in write_res["success"]
        assert "50" in write_res["success"] and "64" in write_res["success"]
        assert len(write_res["successful"]) == 65

        # 55-collection batch write split into 50 + 5
        col_payload_55 = [{"name": f"Folder {i}"} for i in range(55)]
        col_write_res = await zclient.write_collections("users/4242", col_payload_55)
        assert collection_batch_sizes == [50, 5]
        assert len(col_write_res["success"]) == 55

        # patch_item success -> returns new version
        new_ver = await zclient.patch_item("users/4242", "ITEM0001", {"title": "Updated"}, version=42)
        assert new_ver == 48

        # patch_item 412 -> raises ZoteroPreconditionError with redacted secret
        with pytest.raises(ZoteroPreconditionError) as exc_412:
            await zclient.patch_item("users/4242", "ITEM0001", {"title": "Stale"}, version=41)
        assert exc_412.value.status_code == 412
        assert secret_key not in str(exc_412.value)
        assert secret_key not in repr(exc_412.value)
        assert secret_key not in exc_412.value.detail

        # 429 with Retry-After: 30 and Backoff: 15 -> raises ZoteroRateLimitError(backoff_seconds=30)
        with pytest.raises(ZoteroRateLimitError) as exc_429:
            await zclient.fetch_items("groups/99")
        assert exc_429.value.backoff_seconds == 30
        assert zclient.last_backoff_seconds == 30
        assert secret_key not in str(exc_429.value)
        assert secret_key not in exc_429.value.detail

        # 429 with Backoff: 15 only
        with pytest.raises(ZoteroRateLimitError) as exc_429_b:
            await zclient.fetch_items("groups/100")
        assert exc_429_b.value.backoff_seconds == 15
        assert zclient.last_backoff_seconds == 15

        # 403 error never leaks secret in message or detail
        with pytest.raises(ZoteroAPIError) as exc_403:
            await zclient.fetch_items("groups/403")
        assert exc_403.value.status_code == 403
        assert secret_key not in str(exc_403.value)
        assert secret_key not in exc_403.value.detail

        # Streaming PDF download: under cap OK, Content-Length cap rejected, stream cap rejected
        pdf_bytes = await zclient.download_attachment_pdf("users/4242", "PDFOK1", max_bytes=64)
        assert pdf_bytes == b"%PDF-1.7\nhello world"

        with pytest.raises(ZoteroAPIError) as exc_hdr_big:
            await zclient.download_attachment_pdf("users/4242", "PDFHEADERBIG", max_bytes=64)
        assert exc_hdr_big.value.code == "zotero_file_too_large"

        with pytest.raises(ZoteroAPIError) as exc_stream_big:
            await zclient.download_attachment_pdf("users/4242", "PDFSTREAMBIG", max_bytes=32)
        assert exc_stream_big.value.code == "zotero_file_too_large"

        # Default max_bytes derives from config.MAX_FILE_SIZE_MB
        import config
        monkeypatch.setattr(config, "MAX_FILE_SIZE_MB", 1)
        pdf_default = await zclient.download_attachment_pdf("users/4242", "PDFOK1")
        assert pdf_default == b"%PDF-1.7\nhello world"


async def test_zotero_web_client_validation_redirects_http_date_and_lifecycle(monkeypatch):
    secret_key = "zot-key-xyz-123"

    async def _fake_resolve(hostname: str, port: int) -> list[str]:
        if hostname == "zoterofilestorage.s3.amazonaws.com":
            return ["52.216.10.1"]
        raise socket.gaierror(f"Unexpected DNS lookup for {hostname}:{port}")

    monkeypatch.setattr(zotero_client, "_resolve_host_ips", _fake_resolve, raising=False)

    # Invalid API keys rejected without echoing key
    for bad_key in ("", "   ", "abc\r\nX-Injected: 1", "bad\x00key"):
        with pytest.raises(ValueError) as exc_key:
            ZoteroWebClient(bad_key)
        if bad_key.strip():
            assert bad_key not in str(exc_key.value)

    seen_s3_headers: dict[str, str] = {}
    future_http_date = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=45), usegmt=True)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "zoterofilestorage.s3.amazonaws.com":
            seen_s3_headers.update({k.lower(): v for k, v in request.headers.items()})
            return httpx.Response(200, content=b"%PDF-1.7\nfrom-s3")

        assert request.url.host == "api.zotero.org"
        if request.url.path == "/users/1/items/S3PDF/file":
            return httpx.Response(
                302,
                headers={"Location": "https://zoterofilestorage.s3.amazonaws.com/signed/file.pdf?sig=abc"},
            )
        if request.url.path == "/users/1/items/BADREDIR/file":
            return httpx.Response(302, headers={"Location": "http://127.0.0.1:8000/internal"})
        if request.url.path == "/users/1/items/JSONREDIR":
            return httpx.Response(302, headers={"Location": "https://evil.example.com/steal"})
        if request.url.path == "/users/2/items":
            assert request.url.params.get("itemType") == "-attachment || note"
            return httpx.Response(
                429,
                headers={"Retry-After": future_http_date},
            )
        if request.url.path == "/users/3/items":
            return httpx.Response(302, headers={"Location": "https://evil.example.com/steal"})
        raise AssertionError(f"Unexpected request: {request.method} {request.url}")

    transport = httpx.MockTransport(handler)
    raw_client = httpx.AsyncClient(transport=transport)
    async with ZoteroWebClient(secret_key, client=raw_client) as zclient:
        # Path traversal & injection validation
        for bad_prefix in (
            "",
            "../keys/current",
            "users/123/../admin",
            "users/abc",
            "users/123?foo=1",
            "users/123#frag",
            "users/123\n",
            "https://evil.example/users/1",
            "teams/123",
            "/users/123",
        ):
            with pytest.raises(ValueError):
                await zclient.fetch_items(bad_prefix)

        for bad_uid in ("", "abc", "123/../keys", "123?x=1", "123\n"):
            with pytest.raises(ValueError):
                await zclient.list_groups(bad_uid)

        for bad_item_key in ("", "../other", "ABC/DEF", "ABC?x=1", "ABC#1", "ABC\n", "ABC DEF"):
            with pytest.raises(ValueError):
                await zclient.patch_item("users/1", bad_item_key, {"title": "x"}, version=1)
            with pytest.raises(ValueError):
                await zclient.download_attachment_pdf("users/1", bad_item_key, max_bytes=1024)

        with pytest.raises(ValueError):
            await zclient.write_items("users/1", ["not-a-dict"])  # type: ignore[list-item]

        # JSON API endpoints reject 3xx redirects
        with pytest.raises(ZoteroAPIError) as exc_redir:
            await zclient.fetch_items("users/3")
        assert exc_redir.value.code == "zotero_redirect_rejected"

        # Attachment download follows HTTPS S3 302 WITHOUT forwarding Zotero-API-Key
        s3_pdf = await zclient.download_attachment_pdf("users/1", "S3PDF", max_bytes=1024)
        assert s3_pdf == b"%PDF-1.7\nfrom-s3"
        assert "zotero-api-key" not in seen_s3_headers
        assert secret_key not in str(seen_s3_headers)

        # Attachment download rejects HTTP / loopback redirect
        with pytest.raises(ZoteroAPIError) as exc_bad_redir:
            await zclient.download_attachment_pdf("users/1", "BADREDIR", max_bytes=1024)
        assert exc_bad_redir.value.code == "zotero_redirect_rejected"

        # HTTP-date Retry-After parsing + item_type param
        with pytest.raises(ZoteroRateLimitError) as exc_date:
            await zclient.fetch_items("users/2", item_type="-attachment || note")
        assert 30 <= exc_date.value.backoff_seconds <= 60

    # Injected client must NOT be closed by ZoteroWebClient.__aexit__
    assert raw_client.is_closed is False
    await raw_client.aclose()

    # Owned client MUST be closed by ZoteroWebClient.__aexit__
    async with ZoteroWebClient(secret_key) as owned_zclient:
        assert owned_zclient._client.is_closed is False
        assert owned_zclient._client.follow_redirects is False
    assert owned_zclient._client.is_closed is True


async def test_zotero_web_client_paginated_version_watermark_does_not_skip_mid_fetch_edits():
    secret_key = "zot-watermark-key"

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        start = int(request.url.params.get("start", "0"))
        if path == "/users/7/items":
            if start == 0:
                return httpx.Response(
                    200,
                    json=[{"key": f"I{i:04d}"} for i in range(100)],
                    headers={"Total-Results": "150", "Last-Modified-Version": "42"},
                )
            if start == 100:
                # Library was concurrently mutated to version 45 between page 1 and page 2.
                return httpx.Response(
                    200,
                    json=[{"key": f"I{i:04d}"} for i in range(100, 150)],
                    headers={"Total-Results": "150", "Last-Modified-Version": "45"},
                )
        if path == "/users/7/collections":
            # Stale header older than since=50 must stay floored at since_val=50.
            return httpx.Response(
                200,
                json=[{"key": "C1"}],
                headers={"Total-Results": "1", "Last-Modified-Version": "48"},
            )
        raise AssertionError(f"Unexpected request: {request.method} {request.url}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw_client:
        zclient = ZoteroWebClient(secret_key, client=raw_client)

        items, version, not_modified = await zclient.fetch_items("users/7", since=10)
        assert len(items) == 150
        assert not_modified is False
        assert version == 42

        cols, col_version, col_not_modified = await zclient.fetch_collections("users/7", since=50)
        assert len(cols) == 1
        assert col_not_modified is False
        assert col_version == 50


async def test_zotero_web_client_attachment_redirect_ssrf_guards(monkeypatch):
    secret_key = "zot-ssrf-guard-key"
    dns_calls: list[tuple[str, int]] = []
    followed_hosts: list[str] = []

    class _FakeNetworkStream:
        def __init__(self, server_addr):
            self._server_addr = server_addr

        def get_extra_info(self, info: str):
            if info == "server_addr":
                return self._server_addr
            return None

    dns_map: dict[str, list[str] | Exception] = {
        "127.0.0.1.nip.io": ["127.0.0.1"],
        "internal.corp.example": ["10.0.0.5"],
        "dual.example": ["52.216.10.1", "169.254.169.254"],
        "unresolvable.example": socket.gaierror("Name or service not known"),
        "rebind-loopback.example": ["52.216.10.1"],
        "rebind-metadata.example": ["52.216.10.1"],
        "public-storage.example": ["52.216.10.1"],
    }

    async def _fake_resolve(hostname: str, port: int) -> list[str]:
        dns_calls.append((hostname, port))
        outcome = dns_map[hostname]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(zotero_client, "_resolve_host_ips", _fake_resolve, raising=False)

    redirect_targets = {
        "NONCANON1": "https://127.1/secret.pdf",
        "NONCANON2": "https://2130706433/secret.pdf",
        "NONCANON3": "https://0x7f000001/secret.pdf",
        "NONCANON4": "https://0177.0.0.1/secret.pdf",
        "DNSLOOP": "https://127.0.0.1.nip.io/secret.pdf",
        "DNSPRIV": "https://internal.corp.example/secret.pdf",
        "DNSDUAL": "https://dual.example/secret.pdf",
        "DNSFAIL": "https://unresolvable.example/secret.pdf",
        "PEERLOOP": "https://rebind-loopback.example/file.pdf",
        "PEERMETA": "https://rebind-metadata.example/file.pdf",
        "PEEROK": "https://public-storage.example/file.pdf",
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "api.zotero.org":
            item_key = request.url.path.split("/")[4]
            return httpx.Response(302, headers={"Location": redirect_targets[item_key]})

        followed_hosts.append(request.url.host)
        assert "zotero-api-key" not in {k.lower() for k in request.headers}

        if request.url.host == "rebind-loopback.example":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\nevil-loopback",
                extensions={"network_stream": _FakeNetworkStream(("127.0.0.1", 443))},
            )
        if request.url.host == "rebind-metadata.example":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\nevil-metadata",
                extensions={"network_stream": _FakeNetworkStream(("169.254.169.254", 443))},
            )
        if request.url.host == "public-storage.example":
            return httpx.Response(
                200,
                content=b"%PDF-1.7\npublic-ok",
                extensions={"network_stream": _FakeNetworkStream(("52.216.10.1", 443))},
            )
        raise AssertionError(f"Should never connect to blocked host: {request.url}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw_client:
        zclient = ZoteroWebClient(secret_key, client=raw_client)

        # 1. Non-canonical IPv4 literals rejected before DNS or connection
        for key in ("NONCANON1", "NONCANON2", "NONCANON3", "NONCANON4"):
            with pytest.raises(ZoteroAPIError) as exc:
                await zclient.download_attachment_pdf("users/1", key, max_bytes=1024)
            assert exc.value.code == "zotero_redirect_rejected"
        assert dns_calls == []
        assert followed_hosts == []

        # 2. DNS resolving to loopback/private/link-local or failing DNS rejected before connection
        for key in ("DNSLOOP", "DNSPRIV", "DNSDUAL", "DNSFAIL"):
            with pytest.raises(ZoteroAPIError) as exc:
                await zclient.download_attachment_pdf("users/1", key, max_bytes=1024)
            assert exc.value.code == "zotero_redirect_rejected"
        assert followed_hosts == []

        # 3. Connected peer socket IP validation blocks DNS rebinding to non-global IPs
        for key in ("PEERLOOP", "PEERMETA"):
            with pytest.raises(ZoteroAPIError) as exc:
                await zclient.download_attachment_pdf("users/1", key, max_bytes=1024)
            assert exc.value.code == "zotero_redirect_rejected"

        # 4. Public HTTPS redirect with public connected peer succeeds
        pdf = await zclient.download_attachment_pdf("users/1", "PEEROK", max_bytes=1024)
        assert pdf == b"%PDF-1.7\npublic-ok"


async def test_zotero_web_client_short_page_pagination_advances_by_actual_page_len():
    """Important #7: _fetch_paginated must advance start by len(page_data) and stop on empty page."""
    observed_starts: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        start = int(request.url.params.get("start", "0"))
        observed_starts.append(start)
        if request.url.path == "/users/77/items":
            if start == 0:
                return httpx.Response(
                    200,
                    json=[{"key": f"ITEM{i:03d}", "version": 5} for i in range(40)],
                    headers={"Total-Results": "80", "Last-Modified-Version": "5"},
                )
            if start == 40:
                return httpx.Response(
                    200,
                    json=[{"key": f"ITEM{i:03d}", "version": 5} for i in range(40, 80)],
                    headers={"Total-Results": "80", "Last-Modified-Version": "5"},
                )
        if request.url.path == "/users/77/collections":
            return httpx.Response(
                200,
                json=[],
                headers={"Total-Results": "10", "Last-Modified-Version": "6"},
            )
        raise AssertionError(f"Unexpected request: {request.url}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = ZoteroWebClient("short-page-secret", client=raw)
        items, ver, not_mod = await client.fetch_items("users/77")
        assert not_mod is False
        assert ver == 5
        assert len(items) == 80
        assert observed_starts == [0, 40]
        assert items[0]["key"] == "ITEM000" and items[-1]["key"] == "ITEM079"

        cols, cver, cnot_mod = await client.fetch_collections("users/77")
        assert cols == []
        assert cver == 6
        assert cnot_mod is False

