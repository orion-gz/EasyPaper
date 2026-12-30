"""Zotero Web API v3 & Zotero 7 Local HTTP API router."""

from __future__ import annotations

import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, field_validator

from services.auth import get_current_user
from services.db import (
    db_delete_zotero_connection,
    db_get_document,
    db_get_zotero_connection,
    db_list_zotero_conflicts,
    db_upsert_zotero_connection,
)
from services.ssh_connections import secrets
from services.zotero_client import (
    ZoteroAPIError,
    ZoteroPreconditionError,
    ZoteroRateLimitError,
    ZoteroWebClient,
    _validate_api_key,
)
from services.zotero_local import (
    ZoteroLocalClient,
    ZoteroLocalError,
    _validate_local_key,
    is_local_instance,
    is_remote_desktop_client,
)
from services.zotero_sync import (
    _ensure_sync_authority,
    _get_api_key_for_user,
    _get_user_sync_lock,
    import_from_zotero_local,
    resolve_zotero_conflict,
    sync_user_library,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/zotero")

_DIGITS_RE = re.compile(r"^[0-9]+\Z")
_VALID_REMOTE_DELETE_POLICIES = frozenset({"trash", "unlink_only"})
_VALID_LOCAL_DELETE_POLICIES = frozenset({"unlink_only", "mirror_trash"})
_VALID_CONFLICT_STATUSES = frozenset({"open", "resolved", "all"})
_MAX_GROUP_IDS = 50


class ZoteroConnectionUpdateRequest(BaseModel):
    user_id: Optional[str] = None
    api_key: Optional[str] = None
    save_credentials: Optional[bool] = None
    library_type: Optional[str] = None
    group_ids: Optional[list[str]] = None
    allow_group_folder_push: Optional[bool] = None
    enabled: Optional[bool] = None
    auto_sync_interval_min: Optional[int] = None
    remote_delete_policy: Optional[str] = None
    local_delete_policy: Optional[str] = None
    prefer_local_api: Optional[bool] = None
    sync_notes: Optional[bool] = None
    sync_tags: Optional[bool] = None
    sync_auto_tags: Optional[bool] = None
    push_ai_tags: Optional[bool] = None
    sync_collections: Optional[bool] = None
    sync_pdfs: Optional[bool] = None

    @field_validator("auto_sync_interval_min", mode="before")
    @classmethod
    def _reject_bool_interval(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("auto_sync_interval_min must be an integer, not a boolean")
        return value


class ZoteroTestRequest(BaseModel):
    api_key: Optional[str] = None


class ZoteroSyncRequest(BaseModel):
    dry_run: bool = False
    force: bool = False


class ZoteroConflictResolveRequest(BaseModel):
    resolution: str


class ZoteroLocalImportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    collection_keys: Optional[list[str]] = None
    fetch_pdfs: bool = True


def _invalid_config_error(field: str, fallback: str) -> HTTPException:
    return HTTPException(
        status_code=400,
        detail={
            "code": "zotero_invalid_config",
            "params": {"field": field},
            "fallback": fallback,
        },
    )


def _is_delegated_to_remote(app: Any, username: str) -> bool:
    return bool((username or "").startswith("offline-") or is_remote_desktop_client(app))


def _require_local_instance(request: Request) -> None:
    if not is_local_instance(request.app, request):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "zotero_local_unavailable_remote",
                "params": {},
                "fallback": "Zotero 7 Local API is only available on local desktop or loopback EasyPaper instances.",
            },
        )


def _has_api_key_safe(username: str) -> bool:
    try:
        stored = secrets.get(f"zotero:{username}")
    except Exception:
        return False
    return bool(str((stored or {}).get("api_key") or "").strip())


def _raise_http_for_zotero_error(exc: ZoteroAPIError) -> None:
    if isinstance(exc, ZoteroRateLimitError):
        headers = {"Retry-After": str(exc.backoff_seconds)} if exc.backoff_seconds > 0 else None
        raise HTTPException(
            status_code=429,
            detail={
                "code": "zotero_rate_limited",
                "params": {"backoff_seconds": exc.backoff_seconds},
                "fallback": str(exc),
            },
            headers=headers,
        ) from None
    if isinstance(exc, ZoteroPreconditionError):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "zotero_precondition_failed",
                "params": {},
                "fallback": str(exc),
            },
        ) from None
    if exc.code == "zotero_auth_failed":
        # Return 400 (not 401) so frontend's global 401 session interceptor does not log the user out.
        raise HTTPException(
            status_code=400,
            detail={
                "code": "zotero_auth_failed",
                "params": {},
                "fallback": "Zotero rejected the API key. Verify key permissions and try again.",
            },
        ) from None
    raise HTTPException(
        status_code=502,
        detail={
            "code": exc.code or "zotero_api_error",
            "params": {},
            "fallback": str(exc),
        },
    ) from None


def _raise_http_for_zotero_local_error(exc: ZoteroLocalError) -> None:
    status_code = 503 if exc.code in ("zotero_local_api_disabled", "zotero_local_unreachable") else 502
    raise HTTPException(
        status_code=status_code,
        detail={
            "code": exc.code or "zotero_local_api_error",
            "params": {},
            "fallback": str(exc),
        },
    ) from None


def _format_zotero_groups(raw_groups: list[dict]) -> list[dict[str, Any]]:
    formatted: list[dict[str, Any]] = []
    for grp in raw_groups or []:
        if not isinstance(grp, dict):
            continue
        data = grp.get("data") if isinstance(grp.get("data"), dict) else {}
        meta = grp.get("meta") if isinstance(grp.get("meta"), dict) else {}
        raw_id = grp.get("id") if grp.get("id") is not None else data.get("id")
        gid = str(raw_id or "").strip()
        if not gid:
            continue
        formatted.append(
            {
                "id": gid,
                "name": str(data.get("name") or grp.get("name") or f"Group {gid}").strip(),
                "type": str(data.get("type") or "").strip(),
                "num_items": int(meta.get("numItems") or 0),
            }
        )
    return formatted


def _format_local_collections(raw_collections: list[dict]) -> list[dict[str, Any]]:
    formatted: list[dict[str, Any]] = []
    for col in raw_collections or []:
        if not isinstance(col, dict):
            continue
        data = col.get("data") if isinstance(col.get("data"), dict) else {}
        meta = col.get("meta") if isinstance(col.get("meta"), dict) else {}
        key = str(col.get("key") or data.get("key") or "").strip()
        if not key:
            continue
        raw_parent = data.get("parentCollection")
        parent = raw_parent.strip() if isinstance(raw_parent, str) and raw_parent.strip() else None
        formatted.append(
            {
                "key": key,
                "name": str(data.get("name") or key).strip(),
                "parent_collection": parent,
                "num_items": int(meta.get("numItems") or 0),
            }
        )
    return formatted


def _format_conflict(conflict: dict[str, Any], username: str) -> dict[str, Any]:
    doc_title: Optional[str] = None
    local_id = conflict.get("local_id")
    if conflict.get("entity_type") in ("item", "note") and local_id:
        doc = db_get_document(local_id)
        if doc and doc.get("username") == username:
            meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
            bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
            doc_title = (
                str(bib.get("title") or "").strip()
                or str(meta.get("title") or "").strip()
                or str(doc.get("filename") or "").strip()
                or None
            )
    return {
        "id": conflict["id"],
        "entity_type": conflict["entity_type"],
        "local_id": conflict["local_id"],
        "doc_title": doc_title,
        "zotero_library": conflict["zotero_library"],
        "zotero_key": conflict["zotero_key"],
        "conflict_kind": conflict["conflict_kind"],
        "base": conflict.get("base") or {},
        "local": conflict.get("local") or {},
        "remote": conflict.get("remote") or {},
        "status": conflict["status"],
        "resolution": conflict.get("resolution"),
        "created_at": conflict["created_at"],
        "resolved_at": conflict.get("resolved_at"),
    }


def _build_connection_payload(request: Request, username: str) -> dict[str, Any]:
    conn = db_get_zotero_connection(username)
    open_conflicts = db_list_zotero_conflicts(username, status="open")
    return {
        "configured": conn is not None,
        "user_id": str(conn["user_id"]) if conn else "",
        "library_type": str(conn["library_type"]) if conn else "user",
        "group_ids": list(conn["group_ids"]) if conn else [],
        "allow_group_folder_push": bool(conn["allow_group_folder_push"]) if conn else False,
        "enabled": bool(conn["enabled"]) if conn else False,
        "auto_sync_interval_min": int(conn["auto_sync_interval_min"]) if conn else 15,
        "remote_delete_policy": str(conn["remote_delete_policy"]) if conn else "trash",
        "local_delete_policy": str(conn["local_delete_policy"]) if conn else "unlink_only",
        "prefer_local_api": bool(conn["prefer_local_api"]) if conn else True,
        "sync_notes": bool(conn["sync_notes"]) if conn else True,
        "sync_tags": bool(conn["sync_tags"]) if conn else True,
        "sync_auto_tags": bool(conn["sync_auto_tags"]) if conn else False,
        "push_ai_tags": bool(conn["push_ai_tags"]) if conn else False,
        "sync_collections": bool(conn["sync_collections"]) if conn else True,
        "sync_pdfs": bool(conn["sync_pdfs"]) if conn else True,
        "last_library_version": int(conn["last_library_version"]) if conn else 0,
        "group_versions": dict(conn["group_versions"]) if conn else {},
        "last_synced_at": conn["last_synced_at"] if conn else None,
        "last_status": conn["last_status"] if conn else None,
        "last_error": conn["last_error"] if conn else None,
        "backoff_until": conn["backoff_until"] if conn else None,
        "updated_at": conn["updated_at"] if conn else None,
        "has_api_key": _has_api_key_safe(username),
        "credential_storage": secrets.availability(),
        "local_api_available": is_local_instance(request.app, request),
        "delegated_to_remote": _is_delegated_to_remote(request.app, username),
        "open_conflicts_count": len(open_conflicts),
    }


@router.get("/connection")
async def get_zotero_connection(
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """Return the current user's Zotero connection configuration and runtime status (never includes api_key)."""
    payload = _build_connection_payload(request, current_user)
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})


@router.put("/connection")
async def update_zotero_connection(
    body: ZoteroConnectionUpdateRequest,
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """Create or update the current user's Zotero sync configuration and optionally store an API key in SecretStore."""
    _ensure_sync_authority(current_user, app=request.app)

    updates: dict[str, Any] = {}

    if body.user_id is not None:
        cleaned_uid = body.user_id.strip()
        if not cleaned_uid or not _DIGITS_RE.fullmatch(cleaned_uid):
            raise _invalid_config_error("user_id", "Zotero user_id must contain ASCII digits only.")
        updates["user_id"] = cleaned_uid

    if body.library_type is not None:
        lib_type = body.library_type.strip().lower()
        if lib_type != "user":
            raise _invalid_config_error("library_type", "Zotero library_type must be 'user'.")
        updates["library_type"] = lib_type

    if body.group_ids is not None:
        if len(body.group_ids) > _MAX_GROUP_IDS:
            raise _invalid_config_error("group_ids", f"At most {_MAX_GROUP_IDS} Zotero groups can be selected.")
        dedup_groups: list[str] = []
        seen_groups: set[str] = set()
        for raw_gid in body.group_ids:
            gid = str(raw_gid or "").strip()
            if not gid or not _DIGITS_RE.fullmatch(gid):
                raise _invalid_config_error("group_ids", "Each Zotero group ID must contain ASCII digits only.")
            if gid not in seen_groups:
                seen_groups.add(gid)
                dedup_groups.append(gid)
        updates["group_ids"] = dedup_groups

    if body.auto_sync_interval_min is not None:
        interval = body.auto_sync_interval_min
        if isinstance(interval, bool) or not (interval == 0 or 5 <= interval <= 1440):
            raise _invalid_config_error(
                "auto_sync_interval_min",
                "Auto-sync interval must be 0 (manual only) or between 5 and 1440 minutes.",
            )
        updates["auto_sync_interval_min"] = int(interval)

    if body.remote_delete_policy is not None:
        pol = body.remote_delete_policy.strip().lower()
        if pol not in _VALID_REMOTE_DELETE_POLICIES:
            raise _invalid_config_error(
                "remote_delete_policy",
                "remote_delete_policy must be 'trash' or 'unlink_only'.",
            )
        updates["remote_delete_policy"] = pol

    if body.local_delete_policy is not None:
        pol = body.local_delete_policy.strip().lower()
        if pol not in _VALID_LOCAL_DELETE_POLICIES:
            raise _invalid_config_error(
                "local_delete_policy",
                "local_delete_policy must be 'unlink_only' or 'mirror_trash'.",
            )
        updates["local_delete_policy"] = pol

    for bool_field in (
        "allow_group_folder_push",
        "enabled",
        "prefer_local_api",
        "sync_notes",
        "sync_tags",
        "sync_auto_tags",
        "push_ai_tags",
        "sync_collections",
        "sync_pdfs",
    ):
        val = getattr(body, bool_field)
        if val is not None:
            updates[bool_field] = bool(val)

    cleaned_api_key: Optional[str] = None
    if body.api_key is not None and body.api_key != "":
        try:
            cleaned_api_key = _validate_api_key(body.api_key)
        except ValueError:
            raise _invalid_config_error("api_key", "Zotero API key is invalid.") from None

    secret_key_name = f"zotero:{current_user}"
    async with _get_user_sync_lock(current_user):
        existing = db_get_zotero_connection(current_user)
        if "user_id" not in updates and existing is None:
            raise _invalid_config_error("user_id", "Zotero user_id is required to configure a connection.")

        # Persist API key in SecretStore BEFORE writing to SQLite so storage errors leave DB untouched.
        try:
            if cleaned_api_key is not None:
                persist_secret = (
                    bool(body.save_credentials)
                    if body.save_credentials is not None
                    else bool(secrets.availability().get("available"))
                )
                secrets.put(
                    secret_key_name,
                    {"api_key": cleaned_api_key},
                    persist=persist_secret,
                )
            elif body.save_credentials is not None:
                try:
                    existing_secret = secrets.get(secret_key_name)
                except HTTPException:
                    if body.save_credentials is False:
                        secrets.delete(secret_key_name)
                        existing_secret = {}
                    else:
                        raise
                existing_key = str((existing_secret or {}).get("api_key") or "").strip()
                if existing_key:
                    secrets.put(
                        secret_key_name,
                        {"api_key": existing_key},
                        persist=bool(body.save_credentials),
                    )
        except HTTPException as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail={
                    "code": "zotero_credential_storage_unavailable",
                    "params": {},
                    "fallback": str(exc.detail) if isinstance(exc.detail, str) else "Secure credential storage is unavailable.",
                },
            ) from None

        # If the Zotero account user_id changed, reset sync watermarks so the old account's version is never reused.
        if existing is not None and "user_id" in updates and updates["user_id"] != existing["user_id"]:
            updates.update(
                {
                    "last_library_version": 0,
                    "group_versions": {},
                    "last_synced_at": None,
                    "last_status": None,
                    "last_error": None,
                    "backoff_until": None,
                }
            )
        elif cleaned_api_key is not None and existing is not None and existing.get("last_status") == "error":
            # Replacing a broken/revoked API key clears the previous error cooldown (without clearing 429 rate limits).
            updates.setdefault("last_error", None)
            updates.setdefault("backoff_until", None)

        if updates or existing is None:
            db_upsert_zotero_connection(current_user, **updates)

        payload = _build_connection_payload(request, current_user)
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})


@router.delete("/connection")
async def delete_zotero_connection(
    request: Request,
    unlink: bool = Query(default=False),
    current_user: str = Depends(get_current_user),
):
    """Remove the user's Zotero API key from SecretStore and delete their Zotero connection row."""
    _ensure_sync_authority(current_user, app=request.app)

    secret_key_name = f"zotero:{current_user}"
    async with _get_user_sync_lock(current_user):
        try:
            secrets.delete(secret_key_name)
        except Exception:
            logger.warning("Failed to delete persisted Zotero secret for user %s", current_user)
        finally:
            secrets.memory.pop(secret_key_name, None)

        deleted = db_delete_zotero_connection(current_user, delete_links=unlink)
    return {"deleted": deleted, "unlinked": bool(unlink)}


@router.post("/test")
async def test_zotero_connection(
    request: Request,
    body: Optional[ZoteroTestRequest] = None,
    current_user: str = Depends(get_current_user),
):
    """Verify a Zotero Web API key and return the account's user_id, username, and accessible groups."""
    _ensure_sync_authority(current_user, app=request.app)

    raw_inline = body.api_key if body is not None else None
    if raw_inline is not None and raw_inline != "":
        try:
            api_key = _validate_api_key(raw_inline)
        except ValueError:
            raise _invalid_config_error("api_key", "Zotero API key is invalid.") from None
    else:
        api_key = _get_api_key_for_user(current_user)

    try:
        async with ZoteroWebClient(api_key) as client:
            key_info = await client.verify_key()
            user_id = str(key_info.get("userID") or "").strip()
            zotero_username = str(key_info.get("username") or "").strip()
            access = key_info.get("access") if isinstance(key_info.get("access"), dict) else {}
            raw_groups: list[dict] = []
            if user_id and _DIGITS_RE.fullmatch(user_id):
                try:
                    raw_groups = await client.list_groups(user_id)
                except ZoteroAPIError as exc:
                    # Personal-only API keys may lack group read permissions (HTTP 403).
                    if exc.status_code != 403:
                        raise
    except ZoteroAPIError as exc:
        _raise_http_for_zotero_error(exc)

    return {
        "ok": True,
        "user_id": user_id,
        "username": zotero_username,
        "access": access,
        "groups": _format_zotero_groups(raw_groups),
    }


@router.get("/groups")
async def list_zotero_groups(
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """List Zotero group libraries accessible to the current user's stored Zotero API key."""
    _ensure_sync_authority(current_user, app=request.app)

    api_key = _get_api_key_for_user(current_user)
    conn = db_get_zotero_connection(current_user)

    try:
        async with ZoteroWebClient(api_key) as client:
            user_id = str((conn or {}).get("user_id") or "").strip()
            if not user_id:
                key_info = await client.verify_key()
                user_id = str(key_info.get("userID") or "").strip()
            if not user_id or not _DIGITS_RE.fullmatch(user_id):
                raise HTTPException(
                    status_code=404,
                    detail={
                        "code": "zotero_not_configured",
                        "params": {},
                        "fallback": "Zotero connection is not configured.",
                    },
                )
            try:
                raw_groups = await client.list_groups(user_id)
            except ZoteroAPIError as exc:
                # Personal-only API keys may lack group read permissions (HTTP 403).
                if exc.status_code != 403:
                    raise
                raw_groups = []
    except ZoteroAPIError as exc:
        _raise_http_for_zotero_error(exc)

    return {
        "user_id": user_id,
        "groups": _format_zotero_groups(raw_groups),
    }


@router.post("/sync")
async def trigger_zotero_sync(
    request: Request,
    body: Optional[ZoteroSyncRequest] = None,
    current_user: str = Depends(get_current_user),
):
    """Trigger an immediate bidirectional Zotero Web API v3 delta sync for the current user."""
    _ensure_sync_authority(current_user, app=request.app)
    req = body or ZoteroSyncRequest()
    from services.background_jobs import run_detached_coroutine

    def _on_sync_success(result: Any, job) -> None:
        if isinstance(result, dict):
            job.meta["imported"] = int(result.get("imported") or 0)
            job.meta["updated"] = int(result.get("updated") or 0)
            job.meta["pushed"] = int(result.get("pushed") or 0)
            job.meta["conflicts"] = int(result.get("conflicts") or 0)

    return await run_detached_coroutine(
        current_user,
        "zotero_sync",
        lambda _job: sync_user_library(
            current_user,
            app=request.app,
            request=request,
            dry_run=req.dry_run,
            force=req.force,
        ),
        title="Zotero",
        meta={"dry_run": bool(req.dry_run)},
        on_success=_on_sync_success,
    )


@router.get("/conflicts")
async def list_zotero_conflicts(
    status: str = Query(default="open"),
    current_user: str = Depends(get_current_user),
):
    """List Zotero sync conflicts owned by the current user."""
    cleaned_status = (status or "open").strip().lower()
    if cleaned_status not in _VALID_CONFLICT_STATUSES:
        raise _invalid_config_error("status", "Conflict status filter must be 'open', 'resolved', or 'all'.")

    rows = db_list_zotero_conflicts(
        current_user,
        status=None if cleaned_status == "all" else cleaned_status,
    )
    items = [_format_conflict(row, current_user) for row in rows]
    return {"conflicts": items, "count": len(items)}


@router.post("/conflicts/{conflict_id}/resolve")
async def resolve_zotero_conflict_endpoint(
    conflict_id: str,
    body: ZoteroConflictResolveRequest,
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """Resolve an open Zotero conflict owned by the current user."""
    _ensure_sync_authority(current_user, app=request.app)

    try:
        resolved = await resolve_zotero_conflict(
            current_user,
            conflict_id,
            body.resolution,  # type: ignore[arg-type]
            app=request.app,
        )
    except ZoteroAPIError as exc:
        _raise_http_for_zotero_error(exc)

    return _format_conflict(resolved, current_user)


@router.get("/local/status")
async def get_zotero_local_status(
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """Probe the local Zotero 7 HTTP API (`127.0.0.1:23119`); strictly blocked on remote/Lab instances."""
    _require_local_instance(request)

    try:
        async with ZoteroLocalClient() as client:
            return await client.check_status()
    except ZoteroLocalError as exc:
        _raise_http_for_zotero_local_error(exc)


@router.get("/local/collections")
async def list_zotero_local_collections(
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """List collections from the local Zotero 7 HTTP API; strictly blocked on remote/Lab instances."""
    _require_local_instance(request)

    try:
        async with ZoteroLocalClient() as client:
            raw_cols = await client.list_collections()
    except ZoteroLocalError as exc:
        _raise_http_for_zotero_local_error(exc)

    return {"collections": _format_local_collections(raw_cols)}


@router.post("/local/import")
async def import_zotero_local_endpoint(
    request: Request,
    body: Optional[ZoteroLocalImportRequest] = None,
    current_user: str = Depends(get_current_user),
):
    """Import items and local PDFs from Zotero 7 Local API; strictly blocked on remote/Lab instances."""
    _require_local_instance(request)
    _ensure_sync_authority(current_user, app=request.app)

    req = body or ZoteroLocalImportRequest()
    validated_keys: Optional[list[str]] = None
    if req.collection_keys is not None:
        validated_keys = []
        seen: set[str] = set()
        for raw_key in req.collection_keys:
            try:
                key = _validate_local_key(str(raw_key or "").strip(), "collection_key")
            except ValueError:
                raise _invalid_config_error(
                    "collection_keys",
                    "Each Zotero collection key must contain ASCII alphanumeric characters only.",
                ) from None
            if key not in seen:
                seen.add(key)
                validated_keys.append(key)

    from services.background_jobs import run_detached_coroutine

    def _on_local_import_success(result: Any, job) -> None:
        if isinstance(result, dict):
            job.meta["imported"] = int(result.get("imported") or 0)
            job.meta["skipped"] = int(result.get("skipped") or 0)

    async def _run_local_import(_job):
        try:
            return await import_from_zotero_local(
                current_user,
                collection_keys=validated_keys,
                fetch_pdfs=req.fetch_pdfs,
                app=request.app,
            )
        except ZoteroLocalError as exc:
            _raise_http_for_zotero_local_error(exc)
        except ValueError as exc:
            raise _invalid_config_error("collection_keys", str(exc)) from None

    return await run_detached_coroutine(
        current_user,
        "zotero_local_import",
        _run_local_import,
        title="Zotero",
        on_success=_on_local_import_success,
    )
