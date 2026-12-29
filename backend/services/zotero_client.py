"""Async Zotero Web API v3 HTTP client with secret isolation, pagination,
optimistic concurrency, rate-limit backoff tracking, and streaming size caps.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import ipaddress
import math
import re
import socket
from typing import Any
from urllib.parse import quote, urlsplit
import uuid

import httpx

ZOTERO_WEB_BASE_URL = "https://api.zotero.org"
ZOTERO_API_VERSION = "3"
DEFAULT_PAGE_LIMIT = 100
MAX_WRITE_BATCH_SIZE = 50
_MAX_PAGINATION_PAGES = 1000
_MAX_ATTACHMENT_REDIRECTS = 2
_STREAM_CHUNK_BYTES = 65536
_ERROR_DETAIL_MAX_CHARS = 256

_LIBRARY_PREFIX_RE = re.compile(r"^(?:users|groups)/[0-9]+\Z")
_USER_ID_RE = re.compile(r"^[0-9]+\Z")
_ITEM_KEY_RE = re.compile(r"^[A-Za-z0-9]+\Z")
_NUMERIC_IPV4_LABEL_RE = re.compile(r"^(?:0[xX][0-9a-fA-F]+|[0-9]+)\Z")
_BLOCKED_REDIRECT_HOSTS = frozenset({"localhost", "localhost.localdomain"})


def _redact_secret(text: str, secret: str | None) -> str:
    if not text or not secret:
        return text
    redacted = text.replace(secret, "[REDACTED]")
    encoded = quote(secret, safe="")
    if encoded and encoded != secret:
        redacted = redacted.replace(encoded, "[REDACTED]")
    return redacted


class ZoteroAPIError(Exception):
    """Base exception for Zotero Web API v3 errors with secret redaction."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str = "zotero_api_error",
        detail: str = "",
        backoff_seconds: int = 0,
        redact_secret: str | None = None,
    ) -> None:
        safe_message = _redact_secret(str(message), redact_secret)
        safe_detail = _redact_secret(str(detail), redact_secret)
        super().__init__(safe_message)
        self.status_code = status_code
        self.code = code
        self.detail = safe_detail
        self.backoff_seconds = max(0, int(backoff_seconds))


class ZoteroRateLimitError(ZoteroAPIError):
    """Raised when Zotero Web API v3 responds with HTTP 429 Too Many Requests."""

    def __init__(
        self,
        backoff_seconds: int = 0,
        message: str | None = None,
        *,
        status_code: int = 429,
        detail: str = "",
        redact_secret: str | None = None,
    ) -> None:
        delay = max(0, int(backoff_seconds))
        msg = message or f"Zotero API rate limited (backoff {delay}s)"
        super().__init__(
            msg,
            status_code=status_code,
            code="zotero_rate_limited",
            detail=detail,
            backoff_seconds=delay,
            redact_secret=redact_secret,
        )


class ZoteroPreconditionError(ZoteroAPIError):
    """Raised when Zotero Web API v3 responds with HTTP 412 Precondition Failed."""

    def __init__(
        self,
        message: str = "Zotero API precondition failed (HTTP 412)",
        *,
        status_code: int = 412,
        detail: str = "",
        backoff_seconds: int = 0,
        redact_secret: str | None = None,
    ) -> None:
        super().__init__(
            message,
            status_code=status_code,
            code="zotero_precondition_failed",
            detail=detail,
            backoff_seconds=backoff_seconds,
            redact_secret=redact_secret,
        )


def _validate_api_key(api_key: str) -> str:
    if not isinstance(api_key, str):
        raise ValueError("Zotero API key must be a non-empty string")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in api_key):
        raise ValueError("Zotero API key contains invalid control characters")
    cleaned = api_key.strip()
    if not cleaned:
        raise ValueError("Zotero API key must be a non-empty string")
    return cleaned


def _validate_library_prefix(library_prefix: str) -> str:
    if not isinstance(library_prefix, str) or not _LIBRARY_PREFIX_RE.fullmatch(library_prefix):
        raise ValueError("Invalid Zotero library prefix; expected 'users/<digits>' or 'groups/<digits>'")
    return library_prefix


def _validate_user_id(user_id: str | int) -> str:
    if isinstance(user_id, bool) or not isinstance(user_id, (str, int)):
        raise ValueError("Invalid Zotero user_id; expected digits")
    raw = str(user_id)
    if not _USER_ID_RE.fullmatch(raw):
        raise ValueError("Invalid Zotero user_id; expected digits")
    return raw


def _validate_item_key(item_key: str) -> str:
    if not isinstance(item_key, str) or not _ITEM_KEY_RE.fullmatch(item_key):
        raise ValueError("Invalid Zotero key; expected ASCII alphanumeric characters")
    return item_key


def _validate_non_negative_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return value


def _resolve_max_bytes(max_bytes: int | None) -> int:
    if max_bytes is None:
        import config

        max_mb = int(getattr(config, "MAX_FILE_SIZE_MB", 50))
        limit = max_mb * 1024 * 1024
    else:
        if isinstance(max_bytes, bool) or not isinstance(max_bytes, int):
            raise ValueError("max_bytes must be a positive integer")
        limit = max_bytes
    if limit <= 0:
        raise ValueError("max_bytes must be positive")
    return limit


def _parse_delay_header(value: str | None) -> int:
    if not value:
        return 0
    cleaned = value.strip()
    if not cleaned:
        return 0
    try:
        numeric = float(cleaned)
        if math.isfinite(numeric):
            return max(0, math.ceil(numeric))
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(cleaned)
    except (TypeError, ValueError, IndexError, OverflowError):
        return 0
    if dt is None:
        return 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    delta = (dt - datetime.now(timezone.utc)).total_seconds()
    return max(0, math.ceil(delta))


def _parse_int_header(headers: httpx.Headers, name: str, default: int | None = None) -> int | None:
    raw = headers.get(name)
    if raw is None:
        return default
    cleaned = raw.strip()
    if not cleaned:
        return default
    try:
        return int(cleaned)
    except ValueError:
        return default


def _is_public_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return (
        ip.is_global
        and not ip.is_multicast
        and not ip.is_unspecified
        and not ip.is_private
        and not ip.is_loopback
        and not ip.is_link_local
        and not ip.is_reserved
    )


def _is_non_canonical_ipv4_literal(hostname: str) -> bool:
    """Detect non-canonical IPv4 forms (e.g. `127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1`)."""
    try:
        ipaddress.ip_address(hostname)
        return False
    except ValueError:
        pass
    labels = hostname.split(".")
    if 1 <= len(labels) <= 4 and all(_NUMERIC_IPV4_LABEL_RE.fullmatch(label) for label in labels):
        return True
    try:
        socket.inet_aton(hostname)
        return True
    except OSError:
        return False


async def _resolve_host_ips(hostname: str, port: int) -> list[str]:
    """Resolve a redirect hostname to IP address strings via the running event loop."""
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos if info and len(info) >= 5 and info[4]]


def _validate_redirect_peer(response: httpx.Response, *, redact_secret: str) -> None:
    """Re-check the connected socket peer IP to close DNS rebinding gaps."""
    stream = response.extensions.get("network_stream")
    peer = stream.get_extra_info("server_addr") if stream and hasattr(stream, "get_extra_info") else None
    if not peer:
        return  # Mock transports and some platform transports expose no socket metadata.
    raw_host = peer[0] if isinstance(peer, (tuple, list)) and peer else peer
    try:
        ip = ipaddress.ip_address(str(raw_host))
    except ValueError:
        raise ZoteroAPIError(
            "Rejected unparseable connected peer during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        ) from None
    if not _is_public_ip(ip):
        raise ZoteroAPIError(
            "Rejected private or loopback connected peer during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        )


async def _validate_attachment_redirect_url(location: str, *, redact_secret: str) -> str:
    if not location or any(ord(ch) < 32 or ord(ch) == 127 or ch.isspace() for ch in location):
        raise ZoteroAPIError(
            "Invalid redirect URL from Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        )
    if redact_secret and redact_secret in location:
        raise ZoteroAPIError(
            "Unsafe redirect URL from Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        )
    parsed = urlsplit(location)
    hostname = (parsed.hostname or "").lower().rstrip(".")
    if (
        parsed.scheme != "https"
        or not hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.port not in (None, 443)
        or hostname in _BLOCKED_REDIRECT_HOSTS
        or hostname.endswith(".localhost")
        or hostname.endswith(".local")
    ):
        raise ZoteroAPIError(
            "Rejected non-HTTPS or restricted redirect during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        )
    try:
        ip = ipaddress.ip_address(hostname)
    except ValueError:
        ip = None
    if ip is not None:
        if not _is_public_ip(ip):
            raise ZoteroAPIError(
                "Rejected private or loopback redirect during Zotero attachment download",
                code="zotero_redirect_rejected",
                redact_secret=redact_secret,
            )
        return location

    if _is_non_canonical_ipv4_literal(hostname):
        raise ZoteroAPIError(
            "Rejected non-canonical IPv4 redirect during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        )

    try:
        resolved_ips = await _resolve_host_ips(hostname, parsed.port or 443)
    except OSError:
        raise ZoteroAPIError(
            "Failed to resolve redirect host during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        ) from None
    if not resolved_ips:
        raise ZoteroAPIError(
            "Failed to resolve redirect host during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=redact_secret,
        )
    for raw_ip in resolved_ips:
        try:
            resolved_ip = ipaddress.ip_address(raw_ip)
        except ValueError:
            raise ZoteroAPIError(
                "Rejected unparseable redirect host IP during Zotero attachment download",
                code="zotero_redirect_rejected",
                redact_secret=redact_secret,
            ) from None
        if not _is_public_ip(resolved_ip):
            raise ZoteroAPIError(
                "Rejected private or loopback redirect during Zotero attachment download",
                code="zotero_redirect_rejected",
                redact_secret=redact_secret,
            )
    return location


class ZoteroWebClient:
    """Async client for the Zotero Web API v3 (hardcoded to https://api.zotero.org)."""

    def __init__(self, api_key: str, *, client: httpx.AsyncClient | None = None) -> None:
        self._api_key = _validate_api_key(api_key)
        self.base_url = ZOTERO_WEB_BASE_URL
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=10.0),
            follow_redirects=False,
        )
        self.last_backoff_seconds: int = 0

    def __repr__(self) -> str:
        return f"ZoteroWebClient(base_url={self.base_url!r}, api_key='[REDACTED]')"

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> ZoteroWebClient:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()

    def _api_headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "Zotero-API-Version": ZOTERO_API_VERSION,
            "Zotero-API-Key": self._api_key,
            "Accept": "application/json",
        }
        if extra:
            headers.update(extra)
        return headers

    def _record_backoff(self, response: httpx.Response) -> int:
        backoff = _parse_delay_header(response.headers.get("Backoff"))
        retry_after = _parse_delay_header(response.headers.get("Retry-After"))
        delay = max(backoff, retry_after)
        self.last_backoff_seconds = max(self.last_backoff_seconds, delay)
        return delay

    def _safe_error_snippet(self, response: httpx.Response, raw_bytes: bytes | None = None) -> str:
        try:
            if raw_bytes is not None:
                text = raw_bytes[: _ERROR_DETAIL_MAX_CHARS * 2].decode("utf-8", errors="replace")
            else:
                text = response.text
        except Exception:
            return ""
        text = " ".join(text.split())[:_ERROR_DETAIL_MAX_CHARS]
        return _redact_secret(text, self._api_key)

    def _check_response(
        self,
        response: httpx.Response,
        *,
        allow_304: bool = False,
        raw_error_bytes: bytes | None = None,
    ) -> int:
        delay = self._record_backoff(response)
        status = response.status_code

        if allow_304 and status == 304:
            return delay

        if status == 429:
            raise ZoteroRateLimitError(
                backoff_seconds=delay,
                status_code=429,
                detail=self._safe_error_snippet(response, raw_error_bytes),
                redact_secret=self._api_key,
            )

        if status == 412:
            raise ZoteroPreconditionError(
                status_code=412,
                detail=self._safe_error_snippet(response, raw_error_bytes),
                backoff_seconds=delay,
                redact_secret=self._api_key,
            )

        if status in (401, 403):
            raise ZoteroAPIError(
                f"Zotero authentication failed (HTTP {status})",
                status_code=status,
                code="zotero_auth_failed",
                detail=self._safe_error_snippet(response, raw_error_bytes),
                backoff_seconds=delay,
                redact_secret=self._api_key,
            )

        if 300 <= status < 400:
            raise ZoteroAPIError(
                f"Unexpected redirect from Zotero API (HTTP {status})",
                status_code=status,
                code="zotero_redirect_rejected",
                backoff_seconds=delay,
                redact_secret=self._api_key,
            )

        if status >= 400:
            raise ZoteroAPIError(
                f"Zotero API request failed (HTTP {status})",
                status_code=status,
                code="zotero_api_error",
                detail=self._safe_error_snippet(response, raw_error_bytes),
                backoff_seconds=delay,
                redact_secret=self._api_key,
            )

        return delay

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        json_body: Any = None,
    ) -> httpx.Response:
        url = f"{self.base_url}{path}"
        req_headers = self._api_headers(headers)
        try:
            return await self._client.request(
                method,
                url,
                params=params,
                headers=req_headers,
                json=json_body,
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            raise ZoteroAPIError(
                f"Zotero API network error: {exc}",
                code="zotero_network_error",
                redact_secret=self._api_key,
            ) from None

    def _parse_json(self, response: httpx.Response) -> Any:
        try:
            return response.json()
        except ValueError:
            raise ZoteroAPIError(
                "Invalid JSON response from Zotero API",
                status_code=response.status_code,
                code="zotero_invalid_response",
                detail=self._safe_error_snippet(response),
                backoff_seconds=self.last_backoff_seconds,
                redact_secret=self._api_key,
            ) from None

    async def verify_key(self) -> dict:
        self.last_backoff_seconds = 0
        response = await self._request("GET", "/keys/current")
        self._check_response(response)
        payload = self._parse_json(response)
        if not isinstance(payload, dict):
            raise ZoteroAPIError(
                "Unexpected response format from Zotero /keys/current",
                status_code=response.status_code,
                code="zotero_invalid_response",
                redact_secret=self._api_key,
            )
        # Never propagate the raw API key back to callers.
        return {k: v for k, v in payload.items() if k != "key"}

    async def list_groups(self, user_id: str) -> list[dict]:
        uid = _validate_user_id(user_id)
        items, _version, _not_modified = await self._fetch_paginated(
            f"/users/{uid}/groups",
            since=0,
        )
        return items

    async def _fetch_paginated(
        self,
        path: str,
        *,
        since: int = 0,
        extra_params: dict[str, Any] | None = None,
    ) -> tuple[list[dict], int, bool]:
        since_val = _validate_non_negative_int(since, "since")
        self.last_backoff_seconds = 0

        results: list[dict] = []
        start = 0
        observed_min_version: int | None = None
        page_count = 0

        while True:
            page_count += 1
            if page_count > _MAX_PAGINATION_PAGES:
                raise ZoteroAPIError(
                    "Zotero API pagination exceeded safety limit",
                    code="zotero_pagination_limit",
                    redact_secret=self._api_key,
                )

            params: dict[str, Any] = {"limit": DEFAULT_PAGE_LIMIT, "start": start}
            if since_val > 0:
                params["since"] = since_val
            if extra_params:
                params.update(extra_params)

            extra_headers: dict[str, str] | None = None
            if page_count == 1 and since_val > 0:
                extra_headers = {"If-Modified-Since-Version": str(since_val)}

            response = await self._request("GET", path, params=params, headers=extra_headers)
            self._check_response(response, allow_304=(page_count == 1 and since_val > 0))

            # Use the minimum observed Last-Modified-Version across pages (floored at since_val)
            # so concurrent writes arriving mid-pagination are re-fetched on the next delta sync.
            header_version = _parse_int_header(response.headers, "Last-Modified-Version")
            if header_version is not None:
                if observed_min_version is None or header_version < observed_min_version:
                    observed_min_version = header_version

            if response.status_code == 304:
                last_version = (
                    max(since_val, observed_min_version)
                    if observed_min_version is not None
                    else since_val
                )
                return [], last_version, True

            page_data = self._parse_json(response)
            if not isinstance(page_data, list):
                raise ZoteroAPIError(
                    "Expected list response from Zotero API",
                    status_code=response.status_code,
                    code="zotero_invalid_response",
                    redact_secret=self._api_key,
                )

            if not page_data:
                break

            results.extend(page_data)
            total_results = _parse_int_header(response.headers, "Total-Results")
            start += len(page_data)

            if total_results is not None:
                if start >= total_results:
                    break
            else:
                if len(page_data) < DEFAULT_PAGE_LIMIT:
                    break

        last_version = (
            max(since_val, observed_min_version)
            if observed_min_version is not None
            else since_val
        )
        return results, last_version, False

    async def fetch_collections(
        self,
        library_prefix: str,
        *,
        since: int = 0,
    ) -> tuple[list[dict], int, bool]:
        prefix = _validate_library_prefix(library_prefix)
        return await self._fetch_paginated(f"/{prefix}/collections", since=since)

    async def fetch_items(
        self,
        library_prefix: str,
        *,
        since: int = 0,
        item_type: str | None = None,
    ) -> tuple[list[dict], int, bool]:
        prefix = _validate_library_prefix(library_prefix)
        extra_params: dict[str, Any] = {}
        if item_type is not None:
            cleaned_type = str(item_type).strip()
            if cleaned_type:
                extra_params["itemType"] = cleaned_type
        return await self._fetch_paginated(
            f"/{prefix}/items",
            since=since,
            extra_params=extra_params or None,
        )

    async def fetch_deleted(
        self,
        library_prefix: str,
        *,
        since: int = 0,
    ) -> tuple[dict, int]:
        prefix = _validate_library_prefix(library_prefix)
        since_val = _validate_non_negative_int(since, "since")
        self.last_backoff_seconds = 0

        response = await self._request(
            "GET",
            f"/{prefix}/deleted",
            params={"since": since_val},
        )
        self._check_response(response, allow_304=True)

        header_version = _parse_int_header(response.headers, "Last-Modified-Version")
        last_version = header_version if header_version is not None else since_val

        if response.status_code == 304:
            return {"collections": [], "items": [], "searches": [], "tags": [], "settings": []}, last_version

        payload = self._parse_json(response)
        if not isinstance(payload, dict):
            raise ZoteroAPIError(
                "Unexpected response format from Zotero /deleted",
                status_code=response.status_code,
                code="zotero_invalid_response",
                redact_secret=self._api_key,
            )
        return payload, last_version

    async def _write_batched(
        self,
        library_prefix: str,
        resource: str,
        payload: list[dict],
    ) -> dict:
        prefix = _validate_library_prefix(library_prefix)
        if not isinstance(payload, list) or any(not isinstance(item, dict) for item in payload):
            raise ValueError("payload must be a list of dicts")
        self.last_backoff_seconds = 0

        merged: dict[str, Any] = {
            "successful": {},
            "success": {},
            "unchanged": {},
            "failed": {},
            "last_modified_version": 0,
        }
        if not payload:
            return merged

        last_version = 0
        for offset in range(0, len(payload), MAX_WRITE_BATCH_SIZE):
            batch = payload[offset : offset + MAX_WRITE_BATCH_SIZE]
            response = await self._request(
                "POST",
                f"/{prefix}/{resource}",
                headers={
                    "Content-Type": "application/json",
                    "Zotero-Write-Token": uuid.uuid4().hex,
                },
                json_body=batch,
            )
            self._check_response(response)

            header_version = _parse_int_header(response.headers, "Last-Modified-Version")
            if header_version is not None:
                last_version = max(last_version, header_version)

            batch_data = self._parse_json(response)
            if not isinstance(batch_data, dict):
                raise ZoteroAPIError(
                    f"Unexpected batch write response format from Zotero /{resource}",
                    status_code=response.status_code,
                    code="zotero_invalid_response",
                    redact_secret=self._api_key,
                )

            for bucket in ("successful", "success", "unchanged", "failed"):
                section = batch_data.get(bucket)
                if isinstance(section, dict):
                    for idx_key, value in section.items():
                        key_str = str(idx_key)
                        reindexed = str(offset + int(key_str)) if key_str.isdigit() else key_str
                        merged[bucket][reindexed] = value

        merged["last_modified_version"] = last_version
        return merged

    async def write_collections(self, library_prefix: str, payload: list[dict]) -> dict:
        return await self._write_batched(library_prefix, "collections", payload)

    async def write_items(self, library_prefix: str, payload: list[dict]) -> dict:
        return await self._write_batched(library_prefix, "items", payload)

    async def patch_item(
        self,
        library_prefix: str,
        key: str,
        payload: dict,
        *,
        version: int,
    ) -> int:
        prefix = _validate_library_prefix(library_prefix)
        item_key = _validate_item_key(key)
        expected_version = _validate_non_negative_int(version, "version")
        if not isinstance(payload, dict):
            raise ValueError("payload must be a dict")
        self.last_backoff_seconds = 0

        response = await self._request(
            "PATCH",
            f"/{prefix}/items/{item_key}",
            headers={
                "Content-Type": "application/json",
                "If-Unmodified-Since-Version": str(expected_version),
            },
            json_body=payload,
        )
        self._check_response(response)

        header_version = _parse_int_header(response.headers, "Last-Modified-Version")
        if header_version is not None:
            return header_version

        if response.content:
            data = self._parse_json(response)
            if isinstance(data, dict):
                body_version = data.get("version")
                if not isinstance(body_version, int) or isinstance(body_version, bool):
                    nested = data.get("data")
                    body_version = nested.get("version") if isinstance(nested, dict) else None
                if isinstance(body_version, int) and not isinstance(body_version, bool):
                    return body_version
        return expected_version

    async def download_attachment_pdf(
        self,
        library_prefix: str,
        item_key: str,
        *,
        max_bytes: int | None = None,
    ) -> bytes:
        prefix = _validate_library_prefix(library_prefix)
        valid_key = _validate_item_key(item_key)
        limit = _resolve_max_bytes(max_bytes)
        self.last_backoff_seconds = 0

        current_url = f"{self.base_url}/{prefix}/items/{valid_key}/file"
        send_zotero_auth = True

        for redirect_hop in range(_MAX_ATTACHMENT_REDIRECTS + 1):
            headers = (
                {
                    "Zotero-API-Version": ZOTERO_API_VERSION,
                    "Zotero-API-Key": self._api_key,
                    "Accept": "application/pdf, */*;q=0.8",
                }
                if send_zotero_auth
                else {"Accept": "application/pdf, */*;q=0.8"}
            )
            try:
                async with self._client.stream(
                    "GET",
                    current_url,
                    headers=headers,
                    follow_redirects=False,
                ) as response:
                    if not send_zotero_auth:
                        _validate_redirect_peer(response, redact_secret=self._api_key)
                    self._record_backoff(response)

                    if response.status_code in (301, 302, 303, 307, 308):
                        if redirect_hop >= _MAX_ATTACHMENT_REDIRECTS:
                            raise ZoteroAPIError(
                                "Too many redirects during Zotero attachment download",
                                status_code=response.status_code,
                                code="zotero_redirect_rejected",
                                redact_secret=self._api_key,
                            )
                        location = response.headers.get("Location", "")
                        current_url = await _validate_attachment_redirect_url(
                            location,
                            redact_secret=self._api_key,
                        )
                        # Never forward Zotero-API-Key to external storage redirects (e.g. S3).
                        send_zotero_auth = False
                        continue

                    if response.status_code != 200:
                        raw_err = bytearray()
                        async for chunk in response.aiter_bytes(_STREAM_CHUNK_BYTES):
                            raw_err.extend(chunk)
                            if len(raw_err) >= 4096:
                                break
                        self._check_response(response, raw_error_bytes=bytes(raw_err))
                        raise ZoteroAPIError(
                            f"Unexpected status during Zotero attachment download (HTTP {response.status_code})",
                            status_code=response.status_code,
                            redact_secret=self._api_key,
                        )

                    content_length = _parse_int_header(response.headers, "Content-Length")
                    if content_length is not None and content_length > limit:
                        raise ZoteroAPIError(
                            f"Zotero attachment exceeds maximum allowed size ({limit} bytes)",
                            code="zotero_file_too_large",
                            redact_secret=self._api_key,
                        )

                    buf = bytearray()
                    async for chunk in response.aiter_bytes(_STREAM_CHUNK_BYTES):
                        if len(buf) + len(chunk) > limit:
                            raise ZoteroAPIError(
                                f"Zotero attachment exceeds maximum allowed size ({limit} bytes)",
                                code="zotero_file_too_large",
                                redact_secret=self._api_key,
                            )
                        buf.extend(chunk)
                    return bytes(buf)
            except ZoteroAPIError:
                raise
            except httpx.RemoteProtocolError as exc:
                if "location header" in str(exc).lower():
                    raise ZoteroAPIError(
                        "Invalid redirect URL from Zotero attachment download",
                        code="zotero_redirect_rejected",
                        redact_secret=self._api_key,
                    ) from None
                raise ZoteroAPIError(
                    f"Zotero attachment download failed: {exc}",
                    code="zotero_network_error",
                    redact_secret=self._api_key,
                ) from None
            except httpx.HTTPError as exc:
                raise ZoteroAPIError(
                    f"Zotero attachment download failed: {exc}",
                    code="zotero_network_error",
                    redact_secret=self._api_key,
                ) from None

        raise ZoteroAPIError(
            "Too many redirects during Zotero attachment download",
            code="zotero_redirect_rejected",
            redact_secret=self._api_key,
        )
