"""Persistent user-scoped vault for generated SandboxVisual and A2UI artifacts."""
from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

from services.a2ui_protocol import SANDBOX_COMPONENT_TYPE, compile_and_validate_surface_dict
from services.db import get_db
from services.library import get_document
from services.processing_policy import has_local_only

logger = logging.getLogger(__name__)

BACKFILL_META_KEY = "artifacts_backfilled_v1"
_TITLE_MAX_LEN = 160
_CAPTION_MAX_LEN = 400
_DOC_TITLE_EXPR = "COALESCE(NULLIF(json_extract(d.metadata, '$.title'), ''), d.filename)"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clean_text(value: Any, max_len: int) -> str:
    if value is None:
        return ""
    return " ".join(str(value).split())[:max_len]


def _clean_doc_ids(doc_ids: Optional[Iterable[str]]) -> List[str]:
    if not doc_ids:
        return []
    return sorted({str(doc_id).strip() for doc_id in doc_ids if doc_id is not None and str(doc_id).strip()})


def _normalize_mode(document_mode: Optional[str]) -> str:
    return "general" if document_mode == "general" else "research"


def _strip_volatile_fields(surface: dict) -> dict:
    return {k: v for k, v in surface.items() if k != "artifactId"}


def _canonical_json(surface: dict) -> str:
    return json.dumps(_strip_volatile_fields(surface), sort_keys=True, ensure_ascii=False)


def _iter_surface_components(surface: Any) -> List[Dict[str, Any]]:
    """Pre-order walk over `components`, including inline-nested `children` and `tabs[].child` dicts."""
    if not isinstance(surface, dict):
        return []
    components = surface.get("components")
    if not isinstance(components, list):
        return []
    result: List[Dict[str, Any]] = []
    seen: set[int] = set()
    stack: List[Any] = list(reversed(components))
    while stack:
        node = stack.pop()
        if not isinstance(node, dict):
            continue
        node_obj_id = id(node)
        if node_obj_id in seen:
            continue
        seen.add(node_obj_id)
        result.append(node)
        nested: List[Any] = []
        children = node.get("children")
        if isinstance(children, list):
            nested.extend(ch for ch in children if isinstance(ch, dict))
        tabs = node.get("tabs")
        if isinstance(tabs, list):
            for tab in tabs:
                if isinstance(tab, dict) and isinstance(tab.get("child"), dict):
                    nested.append(tab["child"])
        if nested:
            stack.extend(reversed(nested))
    return result


def _contains_sandbox_visual(surface: Any) -> bool:
    return any(str(comp.get("type") or "").strip() == SANDBOX_COMPONENT_TYPE for comp in _iter_surface_components(surface))


def _marks(values: Iterable[Any]) -> str:
    return ",".join("?" for _ in values)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def extract_artifact_meta(
    surface: dict,
    fallback_title: str = "Interactive Visual",
) -> Tuple[str, str, str, str]:
    """Return `(title, caption, artifact_kind, payload_hash)` for a validated surface."""
    clean_surface = _strip_volatile_fields(surface) if isinstance(surface, dict) else {}
    comp_list = _iter_surface_components(clean_surface)
    root_id = clean_surface.get("rootId")
    root = next((c for c in comp_list if c.get("id") == root_id), {})

    artifact_kind = (
        "sandbox_visual"
        if any(str(c.get("type") or "").strip() == SANDBOX_COMPONENT_TYPE for c in comp_list)
        else "a2ui"
    )

    title = _clean_text(root.get("title"), _TITLE_MAX_LEN)
    if not title:
        for comp in comp_list:
            if str(comp.get("type") or "").strip() in (SANDBOX_COMPONENT_TYPE, "ArchitectureDiagram"):
                title = _clean_text(comp.get("title"), _TITLE_MAX_LEN)
                if title:
                    break
    if not title:
        for comp in comp_list:
            title = _clean_text(comp.get("title"), _TITLE_MAX_LEN)
            if title:
                break
    if not title:
        title = _clean_text(fallback_title, _TITLE_MAX_LEN) or "Interactive Visual"

    caption = _clean_text(root.get("caption"), _CAPTION_MAX_LEN)
    if not caption:
        for comp in comp_list:
            if str(comp.get("type") or "").strip() == SANDBOX_COMPONENT_TYPE:
                caption = _clean_text(comp.get("caption"), _CAPTION_MAX_LEN)
                if caption:
                    break

    payload_json = json.dumps(clean_surface, sort_keys=True, ensure_ascii=False)
    payload_hash = hashlib.sha256(payload_json.encode("utf-8")).hexdigest()
    return title, caption, artifact_kind, payload_hash


def _fetch_live_docs(conn: sqlite3.Connection, username: str, doc_ids: Iterable[str]) -> Dict[str, Dict[str, Any]]:
    unique_ids = _clean_doc_ids(doc_ids)
    if not unique_ids:
        return {}
    rows = conn.execute(
        f"""SELECT d.id, {_DOC_TITLE_EXPR} AS title, d.document_mode,
                   d.total_pages, d.processing_policy
            FROM documents d
            WHERE d.username = ? AND COALESCE(d.is_deleted, 0) = 0
              AND d.id IN ({_marks(unique_ids)})""",
        [username, *unique_ids],
    ).fetchall()
    return {row["id"]: dict(row) for row in rows}


def _fetch_artifact_doc_ids(conn: sqlite3.Connection, artifact_ids: Iterable[str]) -> Dict[str, List[str]]:
    ids = list(artifact_ids)
    if not ids:
        return {}
    result: Dict[str, List[str]] = {aid: [] for aid in ids}
    rows = conn.execute(
        f"SELECT artifact_id, doc_id FROM artifact_docs WHERE artifact_id IN ({_marks(ids)}) ORDER BY doc_id",
        ids,
    ).fetchall()
    for row in rows:
        result.setdefault(row["artifact_id"], []).append(row["doc_id"])
    return result


def _fetch_existing_conversations(conn: sqlite3.Connection, username: str, conv_ids: Iterable[str]) -> set[str]:
    unique_ids = sorted({cid for cid in conv_ids if cid})
    if not unique_ids:
        return set()
    rows = conn.execute(
        f"SELECT id FROM conversations WHERE username = ? AND id IN ({_marks(unique_ids)})",
        [username, *unique_ids],
    ).fetchall()
    return {row["id"] for row in rows}


def _validate_stored_payload(
    artifact_id: str,
    payload_json: str,
    live_docs: Dict[str, Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    try:
        parsed = json.loads(payload_json)
    except (ValueError, TypeError):
        logger.warning("Stored payload JSON for artifact %s is invalid", artifact_id)
        return None
    if not isinstance(parsed, dict):
        return None
    allowed_doc_ids = set(live_docs.keys())
    total_pages_by_doc = {doc_id: (doc.get("total_pages") or 99_999) for doc_id, doc in live_docs.items()}
    default_doc_id = min(allowed_doc_ids) if allowed_doc_ids else None
    try:
        validated = compile_and_validate_surface_dict(
            parsed,
            surface_id=f"artifact-{artifact_id}",
            allowed_doc_ids=allowed_doc_ids,
            total_pages_by_doc=total_pages_by_doc,
            default_doc_id=default_doc_id,
            allow_sandbox_visual=True,
        )
    except (ValueError, TypeError, AttributeError, KeyError):
        logger.warning("Stored payload for artifact %s failed validation", artifact_id)
        return None
    if validated is None:
        logger.warning("Stored payload for artifact %s did not pass validation", artifact_id)
    return validated


def _hydrate_rows(
    conn: sqlite3.Connection,
    username: str,
    rows: List[sqlite3.Row],
    *,
    include_payload: bool = False,
) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    if not rows:
        return [], {}
    artifact_ids = [row["id"] for row in rows]
    links_by_artifact = _fetch_artifact_doc_ids(conn, artifact_ids)
    all_doc_ids = {doc_id for doc_ids in links_by_artifact.values() for doc_id in doc_ids}
    live_docs = _fetch_live_docs(conn, username, all_doc_ids)
    live_convs = _fetch_existing_conversations(
        conn,
        username,
        [row["source_conversation_id"] for row in rows if row["source_conversation_id"]],
    )

    items: List[Dict[str, Any]] = []
    papers: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        doc_ids = links_by_artifact.get(row["id"], [])
        row_live_docs = {doc_id: live_docs[doc_id] for doc_id in doc_ids if doc_id in live_docs}
        for doc_id, doc in row_live_docs.items():
            papers[doc_id] = {
                "id": doc["id"],
                "title": doc["title"],
                "document_mode": doc["document_mode"],
            }
        conv_id = row["source_conversation_id"]
        item: Dict[str, Any] = {
            "id": row["id"],
            "title": row["title"],
            "caption": row["caption"],
            "artifact_kind": row["artifact_kind"],
            "source_kind": row["source_kind"],
            "source_conversation_id": conv_id,
            "source_conversation_exists": bool(conv_id and conv_id in live_convs),
            "source_message_id": row["source_message_id"],
            "document_mode": row["document_mode"],
            "doc_ids": doc_ids,
            "local_only": has_local_only(row_live_docs.values()),
            "pin_order": row["pin_order"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        if include_payload:
            item["payload"] = _validate_stored_payload(row["id"], row["payload_json"], row_live_docs)
        items.append(item)
    return items, papers


def _replace_doc_links(conn: sqlite3.Connection, artifact_id: str, doc_ids: List[str]) -> None:
    conn.execute("DELETE FROM artifact_docs WHERE artifact_id = ?", (artifact_id,))
    if doc_ids:
        conn.executemany(
            "INSERT OR IGNORE INTO artifact_docs (artifact_id, doc_id) VALUES (?, ?)",
            [(artifact_id, doc_id) for doc_id in doc_ids],
        )


def archive_chat_artifact(
    username: str,
    ui_surface: dict,
    *,
    source_kind: str,
    conversation_id: str | None,
    message_id: int | None,
    doc_ids: list[str],
    document_mode: str = "research",
    fallback_title: str = "",
) -> dict:
    """Persist or update (by `source_message_id`) an artifact generated in chat."""
    cleaned_docs = _clean_doc_ids(doc_ids)
    mode = _normalize_mode(document_mode)
    title, caption, artifact_kind, payload_hash = extract_artifact_meta(
        ui_surface, fallback_title or "Interactive Visual"
    )
    payload_json = _canonical_json(ui_surface)
    now = _now_iso()

    with get_db() as conn:
        existing = None
        if message_id is not None:
            existing = conn.execute(
                "SELECT id FROM artifacts WHERE username = ? AND source_message_id = ? AND source_kind != 'manual' LIMIT 1",
                (username, int(message_id)),
            ).fetchone()

        if existing:
            artifact_id = existing["id"]
            conn.execute(
                """UPDATE artifacts
                   SET title = ?, caption = ?, artifact_kind = ?, source_kind = ?,
                       source_conversation_id = ?, document_mode = ?,
                       payload_json = ?, payload_hash = ?, updated_at = ?
                   WHERE id = ?""",
                (
                    title, caption, artifact_kind, source_kind,
                    conversation_id, mode,
                    payload_json, payload_hash, now, artifact_id,
                ),
            )
            _replace_doc_links(conn, artifact_id, cleaned_docs)
        else:
            artifact_id = f"art_{uuid.uuid4().hex[:24]}"
            conn.execute(
                """INSERT INTO artifacts
                   (id, username, title, caption, artifact_kind, source_kind,
                    source_conversation_id, source_message_id, document_mode,
                    payload_json, payload_hash, pin_order, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)""",
                (
                    artifact_id, username, title, caption, artifact_kind, source_kind,
                    conversation_id, int(message_id) if message_id is not None else None,
                    mode, payload_json, payload_hash, now, now,
                ),
            )
            _replace_doc_links(conn, artifact_id, cleaned_docs)

        row = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        items, _ = _hydrate_rows(conn, username, [row])
        conn.commit()
    return items[0]


def archive_brief_artifact(
    username: str,
    doc: dict,
    target_lang: str,
    surface: dict,
) -> dict:
    """Archive a Brief visual, skipping duplicates of the latest visual for the same doc."""
    del target_lang  # Hash-based dedup is scoped to the document's latest brief artifact.
    doc_id = str(doc["id"]).strip()
    doc_title = (doc.get("metadata") or {}).get("title") or doc.get("filename") or ""
    mode = _normalize_mode(doc.get("document_mode"))
    title, caption, artifact_kind, payload_hash = extract_artifact_meta(
        surface, fallback_title=doc_title or "Brief Visual"
    )
    payload_json = _canonical_json(surface)
    now = _now_iso()

    with get_db() as conn:
        latest = conn.execute(
            """SELECT a.* FROM artifacts a
               JOIN artifact_docs ad ON ad.artifact_id = a.id
               WHERE a.username = ? AND a.source_kind = 'brief' AND ad.doc_id = ?
               ORDER BY a.created_at DESC, a.rowid DESC
               LIMIT 1""",
            (username, doc_id),
        ).fetchone()
        if latest and latest["payload_hash"] == payload_hash:
            items, _ = _hydrate_rows(conn, username, [latest])
            return items[0]

        artifact_id = f"art_{uuid.uuid4().hex[:24]}"
        conn.execute(
            """INSERT INTO artifacts
               (id, username, title, caption, artifact_kind, source_kind,
                source_conversation_id, source_message_id, document_mode,
                payload_json, payload_hash, pin_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'brief', NULL, NULL, ?, ?, ?, NULL, ?, ?)""",
            (artifact_id, username, title, caption, artifact_kind, mode, payload_json, payload_hash, now, now),
        )
        _replace_doc_links(conn, artifact_id, [doc_id])
        row = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        items, _ = _hydrate_rows(conn, username, [row])
        conn.commit()
    return items[0]


def create_artifact(
    username: str,
    *,
    payload: dict,
    title: str | None = None,
    caption: str | None = None,
    source_kind: str = "manual",
    source_conversation_id: str | None = None,
    source_message_id: int | None = None,
    doc_ids: list[str] | None = None,
    document_mode: str = "research",
) -> dict:
    """Validate and store an artifact, enforcing `local_only` SandboxVisual restrictions."""
    if not isinstance(payload, dict):
        raise ValueError("Artifact payload must be an object.")

    live_docs: Dict[str, Dict[str, Any]] = {}
    for doc_id in _clean_doc_ids(doc_ids):
        doc = get_document(doc_id)
        if doc and doc.get("username") == username and not doc.get("is_deleted"):
            live_docs[doc_id] = doc

    allow_sandbox = not has_local_only(live_docs.values())
    if not allow_sandbox and _contains_sandbox_visual(payload):
        raise ValueError("SandboxVisual is not allowed for local-only documents.")

    artifact_id = f"art_{uuid.uuid4().hex[:24]}"
    linked_doc_ids = sorted(live_docs.keys())
    validated = compile_and_validate_surface_dict(
        payload,
        surface_id=f"artifact-{artifact_id}",
        allowed_doc_ids=set(linked_doc_ids),
        total_pages_by_doc={did: (d.get("total_pages") or 99_999) for did, d in live_docs.items()},
        default_doc_id=linked_doc_ids[0] if linked_doc_ids else None,
        allow_sandbox_visual=allow_sandbox,
    )
    if validated is None:
        raise ValueError("Invalid artifact payload.")

    extracted_title, extracted_caption, artifact_kind, payload_hash = extract_artifact_meta(
        validated, fallback_title=title or "Interactive Visual"
    )
    final_title = _clean_text(title, _TITLE_MAX_LEN) if (title and _clean_text(title, _TITLE_MAX_LEN)) else extracted_title
    final_caption = _clean_text(caption, _CAPTION_MAX_LEN) if caption is not None else extracted_caption
    payload_json = _canonical_json(validated)
    mode = _normalize_mode(document_mode)
    now = _now_iso()

    with get_db() as conn:
        conn.execute(
            """INSERT INTO artifacts
               (id, username, title, caption, artifact_kind, source_kind,
                source_conversation_id, source_message_id, document_mode,
                payload_json, payload_hash, pin_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)""",
            (
                artifact_id, username, final_title, final_caption, artifact_kind,
                source_kind, source_conversation_id,
                int(source_message_id) if source_message_id is not None else None,
                mode, payload_json, payload_hash, now, now,
            ),
        )
        _replace_doc_links(conn, artifact_id, linked_doc_ids)
        row = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        items, _ = _hydrate_rows(conn, username, [row])
        conn.commit()
    result = items[0]
    result["payload"] = validated
    return result


def list_artifacts(
    username: str,
    *,
    document_mode: str | None = None,
    doc_id: str | None = None,
    source_kind: str | None = None,
    artifact_kind: str | None = None,
    pinned_only: bool = False,
    query: str | None = None,
    include_payload: bool = False,
) -> dict:
    """List artifacts for a user with optional filters and live paper metadata."""
    where = ["a.username = ?"]
    params: List[Any] = [username]

    if document_mode:
        where.append("a.document_mode = ?")
        params.append(_normalize_mode(document_mode))
    if doc_id:
        where.append("EXISTS (SELECT 1 FROM artifact_docs ad WHERE ad.artifact_id = a.id AND ad.doc_id = ?)")
        params.append(doc_id)
    if source_kind:
        where.append("a.source_kind = ?")
        params.append(source_kind)
    if artifact_kind:
        where.append("a.artifact_kind = ?")
        params.append(artifact_kind)
    if pinned_only:
        where.append("a.pin_order IS NOT NULL")

    trimmed_query = (query or "").strip()
    if trimmed_query:
        pattern = f"%{_escape_like(trimmed_query)}%"
        where.append(
            f"""(
                a.title LIKE ? ESCAPE '\\' COLLATE NOCASE
                OR a.caption LIKE ? ESCAPE '\\' COLLATE NOCASE
                OR EXISTS (
                    SELECT 1 FROM artifact_docs ad
                    JOIN documents d ON d.id = ad.doc_id
                    WHERE ad.artifact_id = a.id
                      AND d.username = a.username
                      AND COALESCE(d.is_deleted, 0) = 0
                      AND {_DOC_TITLE_EXPR} LIKE ? ESCAPE '\\' COLLATE NOCASE
                )
            )"""
        )
        params.extend([pattern, pattern, pattern])

    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT a.* FROM artifacts a
                WHERE {' AND '.join(where)}
                ORDER BY a.pin_order IS NULL, a.pin_order ASC, a.updated_at DESC, a.rowid DESC""",
            params,
        ).fetchall()
        items, papers = _hydrate_rows(conn, username, rows, include_payload=include_payload)
    return {"artifacts": items, "papers": papers}


def get_artifact(artifact_id: str, username: str) -> dict | None:
    """Fetch a single owned artifact with its re-validated payload."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM artifacts WHERE id = ? AND username = ?",
            (artifact_id, username),
        ).fetchone()
        if not row:
            return None
        items, _ = _hydrate_rows(conn, username, [row], include_payload=True)
    return items[0]


def update_artifact(
    artifact_id: str,
    username: str,
    *,
    title: str | None = None,
    caption: str | None = None,
    pinned: bool | None = None,
) -> dict | None:
    """Update title, caption, or pin state of an owned artifact."""
    with get_db() as conn:
        existing = conn.execute(
            "SELECT * FROM artifacts WHERE id = ? AND username = ?",
            (artifact_id, username),
        ).fetchone()
        if not existing:
            return None

        changes: Dict[str, Any] = {}
        if title is not None:
            cleaned_title = _clean_text(title, _TITLE_MAX_LEN)
            if not cleaned_title:
                raise ValueError("Artifact title is required.")
            changes["title"] = cleaned_title
        if caption is not None:
            changes["caption"] = _clean_text(caption, _CAPTION_MAX_LEN)
        if pinned is not None:
            if pinned:
                if existing["pin_order"] is None:
                    changes["pin_order"] = conn.execute(
                        "SELECT COALESCE(MIN(pin_order), 0) - 1 FROM artifacts "
                        "WHERE username = ? AND pin_order IS NOT NULL",
                        (username,),
                    ).fetchone()[0]
            else:
                changes["pin_order"] = None

        if changes:
            changes["updated_at"] = _now_iso()
            assignments = ", ".join(f"{col} = ?" for col in changes)
            conn.execute(
                f"UPDATE artifacts SET {assignments} WHERE id = ? AND username = ?",
                [*changes.values(), artifact_id, username],
            )
            conn.commit()

        row = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        items, _ = _hydrate_rows(conn, username, [row])
    return items[0]


def set_artifact_pin_order(username: str, artifact_ids: list[str]) -> None:
    """Reorder currently pinned artifacts belonging to `username`."""
    now = _now_iso()
    with get_db() as conn:
        pinned_rows = conn.execute(
            """SELECT id FROM artifacts
               WHERE username = ? AND pin_order IS NOT NULL
               ORDER BY pin_order ASC, updated_at DESC, rowid DESC""",
            (username,),
        ).fetchall()
        pinned_ids = {row["id"] for row in pinned_rows}
        ordered: List[str] = []
        seen: set[str] = set()
        for artifact_id in artifact_ids:
            if artifact_id in pinned_ids and artifact_id not in seen:
                ordered.append(artifact_id)
                seen.add(artifact_id)
        for row in pinned_rows:
            if row["id"] not in seen:
                ordered.append(row["id"])
                seen.add(row["id"])
        if ordered:
            conn.executemany(
                """UPDATE artifacts
                   SET pin_order = ?, updated_at = ?
                   WHERE id = ? AND username = ? AND pin_order IS NOT NULL""",
                [(index, now, artifact_id, username) for index, artifact_id in enumerate(ordered)],
            )
            conn.commit()


def delete_artifact(artifact_id: str, username: str) -> bool:
    """Delete an owned artifact and its document links."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT id FROM artifacts WHERE id = ? AND username = ?",
            (artifact_id, username),
        ).fetchone()
        if not row:
            return False
        conn.execute("DELETE FROM artifact_docs WHERE artifact_id = ?", (artifact_id,))
        conn.execute("DELETE FROM artifacts WHERE id = ? AND username = ?", (artifact_id, username))
        conn.commit()
    return True


def _parse_surface_json(raw: Optional[str]) -> Optional[dict]:
    if not raw or not isinstance(raw, str) or not raw.strip():
        return None
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return None
    if not isinstance(parsed, dict) or not isinstance(parsed.get("components"), list) or not parsed["components"]:
        return None
    return _strip_volatile_fields(parsed)


def _deterministic_backfill_id(source_kind: str, source_ref: Any, payload_hash: str) -> str:
    digest = hashlib.sha256(f"{source_kind}:{source_ref}:{payload_hash}".encode("utf-8")).hexdigest()[:24]
    return f"art_bf_{digest}"


def _resolve_chat_backfill_row(conn: sqlite3.Connection, row: sqlite3.Row) -> Optional[Tuple[str, str, List[str], str, str]]:
    cv_kind = row["cv_kind"]
    cv_target = row["cv_target"] or ""
    chat_doc_id = row["doc_id"] or ""
    username = row["cv_username"] or row["doc_username"] or row["cs_username"]
    if not username:
        return None

    if cv_kind == "paper2code":
        source_kind = "chat_paper2code"
    elif cv_kind == "compare" or chat_doc_id.startswith("cmp_"):
        source_kind = "chat_compare"
    elif cv_kind == "graph":
        source_kind = "chat_graph"
    elif cv_kind == "whiteboard":
        source_kind = "chat_whiteboard"
    else:
        source_kind = "chat_document"

    doc_ids: List[str] = []
    if source_kind == "chat_compare":
        raw_cs_docs = row["cs_doc_ids"]
        if raw_cs_docs:
            try:
                parsed_docs = json.loads(raw_cs_docs)
                if isinstance(parsed_docs, list):
                    doc_ids = _clean_doc_ids(parsed_docs)
            except (ValueError, TypeError):
                doc_ids = []
        if not doc_ids and cv_kind == "compare" and cv_target:
            doc_ids = _clean_doc_ids(cv_target.split(","))
    elif source_kind == "chat_graph":
        linked = set()
        if row["conversation_id"]:
            for r in conn.execute(
                "SELECT doc_id FROM conversation_docs WHERE conversation_id = ?",
                (row["conversation_id"],),
            ):
                linked.add(r["doc_id"])
        for r in conn.execute(
            "SELECT doc_id FROM chat_evidence WHERE answer_message_id = ?",
            (row["id"],),
        ):
            linked.add(r["doc_id"])
        doc_ids = _clean_doc_ids(linked)
    elif source_kind == "chat_whiteboard":
        linked = set()
        if row["rw_state_json"]:
            try:
                from services.whiteboards import board_doc_ids
                state = json.loads(row["rw_state_json"])
                if isinstance(state, dict):
                    linked.update(board_doc_ids(state))
            except (ValueError, TypeError):
                pass
        if row["conversation_id"]:
            for r in conn.execute(
                "SELECT doc_id FROM conversation_docs WHERE conversation_id = ?",
                (row["conversation_id"],),
            ):
                linked.add(r["doc_id"])
        doc_ids = _clean_doc_ids(linked)
    elif chat_doc_id and not chat_doc_id.startswith("cmp_"):
        doc_ids = [chat_doc_id]

    doc_mode = row["doc_mode"] or ""
    if not doc_mode and doc_ids:
        first_doc = conn.execute(
            "SELECT document_mode FROM documents WHERE id = ?",
            (doc_ids[0],),
        ).fetchone()
        if first_doc and first_doc["document_mode"]:
            doc_mode = first_doc["document_mode"]
    if not doc_mode and cv_kind in ("library", "dashboard", "history", "notes") and cv_target in ("research", "general"):
        doc_mode = cv_target
    fallback_title = row["cv_title"] or row["doc_title"] or "Interactive Visual"
    return username, source_kind, doc_ids, _normalize_mode(doc_mode), fallback_title


def _run_backfill(conn: sqlite3.Connection) -> int:
    flag = conn.execute(
        "SELECT value FROM app_meta WHERE key = ?",
        (BACKFILL_META_KEY,),
    ).fetchone()
    if flag and flag["value"]:
        return 0

    now = _now_iso()
    inserted = 0

    chat_rows = conn.execute(
        f"""SELECT c.id, c.doc_id, c.conversation_id, c.ui_payload, c.created_at,
                   cv.username AS cv_username, cv.kind AS cv_kind, cv.target AS cv_target,
                   cv.title AS cv_title,
                   cs.username AS cs_username, cs.doc_ids AS cs_doc_ids,
                   d.username AS doc_username, d.document_mode AS doc_mode,
                   {_DOC_TITLE_EXPR} AS doc_title,
                   rw.state_json AS rw_state_json
            FROM chats c
            LEFT JOIN conversations cv ON cv.id = c.conversation_id
            LEFT JOIN compare_sessions cs ON cs.id = c.doc_id
            LEFT JOIN documents d ON d.id = c.doc_id
            LEFT JOIN research_whiteboards rw ON rw.id = cv.target AND cv.kind = 'whiteboard'
            WHERE c.ui_payload IS NOT NULL AND TRIM(c.ui_payload) != ''"""
    ).fetchall()

    for row in chat_rows:
        surface = _parse_surface_json(row["ui_payload"])
        if surface is None:
            continue
        resolved = _resolve_chat_backfill_row(conn, row)
        if resolved is None:
            continue
        username, source_kind, doc_ids, doc_mode, fallback_title = resolved
        title, caption, artifact_kind, payload_hash = extract_artifact_meta(surface, fallback_title=fallback_title)
        artifact_id = _deterministic_backfill_id(source_kind, row["id"], payload_hash)
        created_at = row["created_at"] or now
        cur = conn.execute(
            """INSERT OR IGNORE INTO artifacts
               (id, username, title, caption, artifact_kind, source_kind,
                source_conversation_id, source_message_id, document_mode,
                payload_json, payload_hash, pin_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)""",
            (
                artifact_id, username, title, caption, artifact_kind, source_kind,
                row["conversation_id"], row["id"], doc_mode,
                _canonical_json(surface), payload_hash, created_at, created_at,
            ),
        )
        if cur.rowcount > 0:
            inserted += 1
            if doc_ids:
                conn.executemany(
                    "INSERT OR IGNORE INTO artifact_docs (artifact_id, doc_id) VALUES (?, ?)",
                    [(artifact_id, doc_id) for doc_id in doc_ids],
                )

    brief_rows = conn.execute(
        f"""SELECT pi.id, pi.doc_id, pi.content, pi.saved_at,
                   d.username, d.document_mode,
                   {_DOC_TITLE_EXPR} AS doc_title
            FROM page_insights pi
            JOIN documents d ON d.id = pi.doc_id
            WHERE pi.kind = 'brief_visual_v1'
              AND pi.content IS NOT NULL AND TRIM(pi.content) != ''"""
    ).fetchall()

    for row in brief_rows:
        surface = _parse_surface_json(row["content"])
        if surface is None:
            continue
        title, caption, artifact_kind, payload_hash = extract_artifact_meta(
            surface, fallback_title=row["doc_title"] or "Brief Visual"
        )
        artifact_id = _deterministic_backfill_id("brief", row["id"], payload_hash)
        created_at = row["saved_at"] or now
        cur = conn.execute(
            """INSERT OR IGNORE INTO artifacts
               (id, username, title, caption, artifact_kind, source_kind,
                source_conversation_id, source_message_id, document_mode,
                payload_json, payload_hash, pin_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'brief', NULL, NULL, ?, ?, ?, NULL, ?, ?)""",
            (
                artifact_id, row["username"], title, caption, artifact_kind,
                _normalize_mode(row["document_mode"]),
                _canonical_json(surface), payload_hash, created_at, created_at,
            ),
        )
        if cur.rowcount > 0:
            inserted += 1
            conn.execute(
                "INSERT OR IGNORE INTO artifact_docs (artifact_id, doc_id) VALUES (?, ?)",
                (artifact_id, row["doc_id"]),
            )

    conn.execute(
        "INSERT INTO app_meta (key, value) VALUES (?, '1') "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (BACKFILL_META_KEY,),
    )
    conn.commit()
    return inserted


def backfill_existing_artifacts(conn: Optional[sqlite3.Connection] = None) -> int:
    """One-time idempotent backfill from `chats.ui_payload` and `page_insights(brief_visual_v1)`."""
    if conn is not None:
        return _run_backfill(conn)
    with get_db() as owned_conn:
        return _run_backfill(owned_conn)
