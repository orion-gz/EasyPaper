"""Read-only Zotero 7 Local HTTP API client (`127.0.0.1:23119`) and strict
local-instance / single-authority desktop connection guards.
"""

from __future__ import annotations

import ipaddress
import os
import re
from typing import Any, Iterable
from urllib.parse import urlsplit

import httpx

import config
from services.zotero_client import (
    DEFAULT_PAGE_LIMIT,
    ZOTERO_API_VERSION,
    ZoteroAPIError,
    _parse_int_header,
    _resolve_max_bytes,
)

ZOTERO_LOCAL_BASE_URL = "http://127.0.0.1:23119/api/users/0"
_LOCAL_CONNECT_TIMEOUT_S = 1.5
_LOCAL_READ_TIMEOUT_S = 30.0
_MAX_PAGINATION_PAGES = 1000
_STREAM_CHUNK_BYTES = 65536
_KEY_RE = re.compile(r"^[A-Za-z0-9]+\Z")
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_PROXY_HEADERS = frozenset(
    {"x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip"}
)
_INITIAL_APP_HOST = str(getattr(config, "APP_HOST", "") or "").strip()


class ZoteroLocalError(ZoteroAPIError):
    """Raised when the Zotero 7 Local HTTP API returns an error or invalid redirect."""


def _validate_local_key(key: str, name: str = "item_key") -> str:
    if not isinstance(key, str) or not _KEY_RE.fullmatch(key):
        raise ValueError(f"Invalid Zotero {name}; expected ASCII alphanumeric characters")
    return key


def _is_loopback_host(host: str | None, *, allow_test_aliases: tuple[str, ...] = ()) -> bool:
    if not host or not isinstance(host, str):
        return False
    cleaned = host.strip().lower()
    if cleaned.startswith("[") and cleaned.endswith("]"):
        cleaned = cleaned[1:-1]
    if cleaned in _LOOPBACK_HOSTS or cleaned in allow_test_aliases:
        return True
    try:
        return ipaddress.ip_address(cleaned).is_loopback
    except ValueError:
        return False


def _configured_app_host() -> str:
    cfg_host = str(getattr(config, "APP_HOST", "") or "").strip()
    env_host = os.getenv("APP_HOST")
    if cfg_host != _INITIAL_APP_HOST:
        return cfg_host
    if env_host is not None and env_host.strip():
        return env_host.strip()
    return cfg_host


def is_remote_desktop_client(app: Any) -> bool:
    """Return True when the Tauri desktop sidecar is connected to a remote EasyPaper server."""
    if app is None:
        return False
    state = getattr(app, "state", None)
    manager = getattr(state, "desktop_connections", None)
    if manager is None:
        return False
    cfg = getattr(manager, "config", None)
    return bool(isinstance(cfg, dict) and cfg.get("enabled"))


def _request_is_strictly_local(request: Any) -> bool:
    scope = getattr(request, "scope", None)
    if isinstance(scope, dict):
        if scope.get("desktop_remote_target") or scope.get("desktop_offline_user"):
            return False

    headers = getattr(request, "headers", None)
    if headers:
        try:
            header_items = headers.items()
        except AttributeError:
            header_items = ()
        for name, value in header_items:
            lower_name = str(name).lower()
            val_str = str(value or "").strip()
            if lower_name in _PROXY_HEADERS and val_str:
                return False
            if lower_name == "host" and val_str:
                try:
                    parsed = urlsplit(f"http://{val_str}")
                    _ = parsed.port
                except ValueError:
                    return False
                if (
                    parsed.username is not None
                    or parsed.password is not None
                    or parsed.path
                    or parsed.query
                    or parsed.fragment
                ):
                    return False
                if not _is_loopback_host(parsed.hostname, allow_test_aliases=("testserver",)):
                    return False

    client = getattr(request, "client", None)
    if client is None:
        return False
    client_host = getattr(client, "host", None)
    if not _is_loopback_host(client_host, allow_test_aliases=("testclient",)):
        return False

    url = getattr(request, "url", None)
    url_hostname = getattr(url, "hostname", None) if url is not None else None
    if url_hostname is not None and not _is_loopback_host(url_hostname, allow_test_aliases=("testserver",)):
        return False

    return True


def is_local_instance(app: Any, request: Any = None) -> bool:
    """Return True ONLY when this backend is strictly serving the local user on this machine.

    Returns False whenever:
    - Lab Mode is enabled (multi-user server), OR
    - Desktop remote connection mode is enabled (`is_remote_desktop_client(app)`), OR
    - `request` carries remote gateway markers, proxy forwarding headers, or non-loopback client/host, OR
    - Not running as a local desktop sidecar (`EASYPAPER_DESKTOP != "1"`) and `APP_HOST` is non-loopback.
    """
    from services import lab

    if lab.settings().get("enabled"):
        return False

    if is_remote_desktop_client(app):
        return False

    if request is not None and not _request_is_strictly_local(request):
        return False

    if os.getenv("EASYPAPER_DESKTOP") == "1":
        return True

    return _is_loopback_host(_configured_app_host())


class ZoteroLocalClient:
    """Read-only HTTP client hardcoded to Zotero 7 Local API (`http://127.0.0.1:23119/api/users/0`)."""

    def __init__(self, *, client: httpx.AsyncClient | None = None) -> None:
        self.base_url = ZOTERO_LOCAL_BASE_URL
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(_LOCAL_READ_TIMEOUT_S, connect=_LOCAL_CONNECT_TIMEOUT_S),
            follow_redirects=False,
            trust_env=False,
        )

    def __repr__(self) -> str:
        return f"ZoteroLocalClient(base_url={self.base_url!r})"

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> ZoteroLocalClient:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()

    def _headers(self, accept: str = "application/json") -> dict[str, str]:
        return {
            "Zotero-API-Version": ZOTERO_API_VERSION,
            "Accept": accept,
        }

    def _reject_redirect(self, response: httpx.Response) -> None:
        if 300 <= response.status_code < 400:
            raise ZoteroLocalError(
                f"Zotero local API redirected the request (HTTP {response.status_code})",
                status_code=response.status_code,
                code="zotero_local_redirect_rejected",
            )

    def _check_response(self, response: httpx.Response) -> None:
        self._reject_redirect(response)
        if response.status_code == 403:
            raise ZoteroLocalError(
                "Zotero 7 local HTTP API is disabled in Zotero preferences (HTTP 403)",
                status_code=403,
                code="zotero_local_api_disabled",
            )
        if response.status_code != 200:
            raise ZoteroLocalError(
                f"Zotero local API request failed (HTTP {response.status_code})",
                status_code=response.status_code,
                code="zotero_local_api_error",
            )

    async def _get(self, path: str, *, params: dict[str, Any] | None = None) -> httpx.Response:
        url = f"{self.base_url}{path}"
        try:
            return await self._client.get(
                url,
                params=params,
                headers=self._headers(),
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            raise ZoteroLocalError(
                f"Zotero local API network error: {exc}",
                code="zotero_local_unreachable",
            ) from None

    async def _fetch_paginated(self, path: str) -> list[dict]:
        results: list[dict] = []
        start = 0
        page_count = 0

        while True:
            page_count += 1
            if page_count > _MAX_PAGINATION_PAGES:
                raise ZoteroLocalError(
                    "Zotero local API pagination exceeded safety limit",
                    code="zotero_local_pagination_limit",
                )

            response = await self._get(
                path,
                params={"limit": DEFAULT_PAGE_LIMIT, "start": start},
            )
            self._check_response(response)
            try:
                page_data = response.json()
            except ValueError:
                raise ZoteroLocalError(
                    "Invalid JSON response from Zotero local API",
                    status_code=response.status_code,
                    code="zotero_local_invalid_response",
                ) from None

            if not isinstance(page_data, list):
                raise ZoteroLocalError(
                    "Expected list response from Zotero local API",
                    status_code=response.status_code,
                    code="zotero_local_invalid_response",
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

        return results

    async def check_status(self) -> dict:
        url = f"{self.base_url}/collections"
        try:
            response = await self._client.get(
                url,
                params={"limit": 1},
                headers=self._headers(),
                follow_redirects=False,
            )
        except httpx.HTTPError:
            return {"available": False, "reason": "unreachable"}

        self._reject_redirect(response)

        if response.status_code == 403:
            return {"available": False, "reason": "api_disabled"}
        if response.status_code != 200:
            return {"available": False, "reason": f"http_{response.status_code}"}

        try:
            payload = response.json()
        except ValueError:
            return {"available": False, "reason": "invalid_response"}
        if not isinstance(payload, list):
            return {"available": False, "reason": "invalid_response"}

        result: dict[str, Any] = {"available": True}
        version = (
            response.headers.get("X-Zotero-Version")
            or response.headers.get("Zotero-Version")
            or response.headers.get("Server")
        )
        if version and version.strip():
            result["zotero_version"] = version.strip()
        return result

    async def list_collections(self) -> list[dict]:
        return await self._fetch_paginated("/collections")

    async def fetch_items(self, collection_keys: Iterable[str] | None = None) -> list[dict]:
        if collection_keys is None:
            return await self._fetch_paginated("/items")

        keys = [_validate_local_key(k, "collection_key") for k in collection_keys]
        if not keys:
            return []

        deduped: list[dict] = []
        seen_keys: set[str] = set()
        for col_key in keys:
            col_items = await self._fetch_paginated(f"/collections/{col_key}/items")
            for item in col_items:
                item_key = item.get("key") if isinstance(item, dict) else None
                if isinstance(item_key, str) and item_key:
                    if item_key in seen_keys:
                        continue
                    seen_keys.add(item_key)
                deduped.append(item)
        return deduped

    async def fetch_item_children(self, item_key: str) -> list[dict]:
        valid_key = _validate_local_key(item_key, "item_key")
        return await self._fetch_paginated(f"/items/{valid_key}/children")

    async def download_attachment_pdf(
        self,
        item_key: str,
        max_bytes: int | None = None,
    ) -> bytes:
        valid_key = _validate_local_key(item_key, "item_key")
        limit = _resolve_max_bytes(max_bytes)
        url = f"{self.base_url}/items/{valid_key}/file"

        try:
            async with self._client.stream(
                "GET",
                url,
                headers=self._headers(accept="application/pdf, */*;q=0.8"),
                follow_redirects=False,
            ) as response:
                self._check_response(response)

                content_length = _parse_int_header(response.headers, "Content-Length")
                if content_length is not None and content_length > limit:
                    raise ZoteroLocalError(
                        f"Zotero local attachment exceeds maximum allowed size ({limit} bytes)",
                        code="zotero_file_too_large",
                    )

                buf = bytearray()
                async for chunk in response.aiter_bytes(_STREAM_CHUNK_BYTES):
                    if len(buf) + len(chunk) > limit:
                        raise ZoteroLocalError(
                            f"Zotero local attachment exceeds maximum allowed size ({limit} bytes)",
                            code="zotero_file_too_large",
                        )
                    buf.extend(chunk)
                return bytes(buf)
        except ZoteroLocalError:
            raise
        except httpx.HTTPError as exc:
            raise ZoteroLocalError(
                f"Zotero local attachment download failed: {exc}",
                code="zotero_local_unreachable",
            ) from None
