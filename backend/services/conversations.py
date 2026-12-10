"""AI 패널 대화(conversation). 대화 하나는 대상(target) 하나에 묶인다.

예전 문서별 채팅 기록은 "legacy" 대화로 보인다. 그 메시지 행은
conversation_id가 NULL인 채로 두고(다시 쓰지 않음) 대화 행만 키에서 결정적으로
만든다. 그래서 동기화·가져오기로 나중에 들어온 기록도 목록을 열 때 같이 잡힌다.
"""
import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional

from fastapi import HTTPException

from services import library
from services.db import db_get_chat_history, db_list_paper2code_chats, get_db

GRAPH_TARGET = "graph"
_DOCUMENT_KINDS = ("document", "paper2code")
_QUESTION_MARKER = re.compile(r"\[질문\]:|\n질문:")
_COLUMNS = "cv.id, cv.username, cv.kind, cv.target, cv.title, cv.session_key, cv.legacy, cv.created_at"
_DOC_TITLE = "COALESCE(NULLIF(json_extract(d.metadata, '$.title'), ''), d.filename)"
# 문서 대상이면 살아 있는 본인 문서, 화이트보드면 본인 보드일 때만 보인다.
_VISIBLE = f"""cv.username = ? AND (
    cv.kind NOT IN ('document', 'paper2code', 'whiteboard')
    OR (cv.kind IN {_DOCUMENT_KINDS} AND EXISTS (
        SELECT 1 FROM documents d WHERE d.id = cv.target AND d.username = cv.username
        AND COALESCE(d.is_deleted, 0) = 0))
    OR (cv.kind = 'whiteboard' AND EXISTS (
        SELECT 1 FROM research_whiteboards w WHERE w.id = cv.target AND w.username = cv.username)))"""
_LAST_MESSAGE_AT = """CASE
    WHEN cv.kind = 'paper2code' THEN (SELECT MAX(p.created_at) FROM paper2code_chats p WHERE p.doc_id = cv.target
        AND p.conversation_id IS (CASE WHEN cv.legacy THEN NULL ELSE cv.id END))
    WHEN cv.legacy THEN (SELECT MAX(c.created_at) FROM chats c WHERE c.doc_id = cv.session_key AND c.conversation_id IS NULL)
    ELSE (SELECT MAX(c.created_at) FROM chats c WHERE c.conversation_id = cv.id) END"""


def legacy_conversation_id(session_key: str) -> str:
    return "legacy_" + hashlib.sha256(session_key.encode("utf-8")).hexdigest()[:24]


def compare_target(doc_ids: Iterable[str]) -> str:
    return ",".join(sorted(set(doc_ids)))


def compare_key(doc_ids: Iterable[str]) -> str:
    """비교 채팅 메시지의 chats.doc_id. 어떤 순서로 골라도 같은 조합이면 같다."""
    return "cmp_" + hashlib.sha256(":".join(sorted(set(doc_ids))).encode()).hexdigest()[:20]


def conversation_title(text: str) -> str:
    text = text or ""
    if text.startswith("[인용된"):
        parts = _QUESTION_MARKER.split(text, maxsplit=1)
        text = parts[-1]
    text = " ".join(text.split())
    return text if len(text) <= 60 else text[:60] + "…"


def _legacy_rows(conn, username: str) -> list[tuple]:
    rows = []
    for row in conn.execute(
        """SELECT c.doc_id, MIN(c.created_at) AS created_at,
                  (SELECT f.content FROM chats f WHERE f.doc_id = c.doc_id AND f.conversation_id IS NULL
                   AND f.role = 'user' ORDER BY f.id LIMIT 1) AS first_question
           FROM chats c JOIN documents d ON d.id = c.doc_id
           WHERE d.username = ? AND COALESCE(d.is_deleted, 0) = 0
             AND c.conversation_id IS NULL AND c.doc_id NOT LIKE 'cmp_%'
           GROUP BY c.doc_id""",
        (username,),
    ):
        rows.append(("document", row["doc_id"], row["doc_id"], row))
    for row in conn.execute(
        """SELECT s.id, s.doc_ids, MIN(c.created_at) AS created_at,
                  (SELECT f.content FROM chats f WHERE f.doc_id = s.id AND f.conversation_id IS NULL
                   AND f.role = 'user' ORDER BY f.id LIMIT 1) AS first_question
           FROM compare_sessions s JOIN chats c ON c.doc_id = s.id AND c.conversation_id IS NULL
           WHERE s.username = ? GROUP BY s.id""",
        (username,),
    ):
        rows.append(("compare", compare_target(json.loads(row["doc_ids"])), row["id"], row))
    for row in conn.execute(
        """SELECT p.doc_id, MIN(p.created_at) AS created_at,
                  (SELECT f.content FROM paper2code_chats f WHERE f.doc_id = p.doc_id AND f.conversation_id IS NULL
                   AND f.role = 'user' ORDER BY f.id LIMIT 1) AS first_question
           FROM paper2code_chats p JOIN documents d ON d.id = p.doc_id
           WHERE d.username = ? AND COALESCE(d.is_deleted, 0) = 0 AND p.conversation_id IS NULL
           GROUP BY p.doc_id""",
        (username,),
    ):
        rows.append(("paper2code", row["doc_id"], f"{row['doc_id']}/paper2code", row))
    return rows


def ensure_legacy_conversations(username: str) -> None:
    with get_db() as conn:
        conn.executemany(
            """INSERT OR IGNORE INTO conversations
               (id, username, kind, target, title, session_key, legacy, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?)""",
            [(legacy_conversation_id(key), username, kind, target,
              conversation_title(row["first_question"] or ""), key, row["created_at"])
             for kind, target, key, row in _legacy_rows(conn, username)],
        )
        conn.commit()


def create_conversation(username: str, kind: str, target: str, title: str) -> Dict[str, Any]:
    conversation_id = uuid.uuid4().hex
    session_key = f"{target}/conv/{conversation_id}" if kind in _DOCUMENT_KINDS else f"conv_{conversation_id}"
    row = {
        "id": conversation_id, "username": username, "kind": kind, "target": target,
        "title": conversation_title(title), "session_key": session_key, "legacy": 0,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    with get_db() as conn:
        conn.execute(
            """INSERT INTO conversations (id, username, kind, target, title, session_key, legacy, created_at)
               VALUES (:id, :username, :kind, :target, :title, :session_key, :legacy, :created_at)""",
            row,
        )
        conn.commit()
    return row


def get_conversation(conversation_id: str, username: str) -> Optional[Dict[str, Any]]:
    ensure_legacy_conversations(username)
    with get_db() as conn:
        row = conn.execute(
            f"SELECT {_COLUMNS} FROM conversations cv WHERE cv.id = ? AND {_VISIBLE}",
            (conversation_id, username),
        ).fetchone()
    return dict(row) if row else None


def require_conversation(conversation_id: Optional[str], username: str, kind: str, target: str,
                         title: str, create: bool) -> Optional[Dict[str, Any]]:
    """A stream's conversation: the given one (checked against kind and target) or a new one."""
    if conversation_id:
        conversation = get_conversation(conversation_id, username)
        if not conversation:
            raise HTTPException(status_code=404, detail={
                "code": "conversation_not_found", "fallback": "Conversation not found."})
        if conversation["kind"] != kind or conversation["target"] != target:
            raise HTTPException(status_code=400, detail={
                "code": "conversation_target_mismatch", "fallback": "Conversation belongs to another target."})
        return conversation
    return create_conversation(username, kind, target, title) if create else None


PAGE_KINDS = ("library", "dashboard", "history", "notes")


def _target_labels(conn, username: str, rows: List[Dict[str, Any]]) -> None:
    doc_ids = {doc for row in rows if row["kind"] in (*_DOCUMENT_KINDS, "compare") for doc in row["target"].split(",")}
    titles, modes = {}, {}
    if doc_ids:
        marks = ",".join("?" for _ in doc_ids)
        for r in conn.execute(
            f"""SELECT d.id, {_DOC_TITLE} AS title, d.document_mode FROM documents d WHERE d.id IN ({marks})
                AND d.username = ? AND COALESCE(d.is_deleted, 0) = 0""",
            [*doc_ids, username],
        ):
            titles[r["id"]], modes[r["id"]] = r["title"], r["document_mode"]
    boards = {r["id"]: r["title"] for r in conn.execute(
        "SELECT id, title FROM research_whiteboards WHERE username = ?", (username,))}
    for row in rows:
        if row["kind"] == "whiteboard":
            row["target_label"] = boards.get(row["target"], "")
        elif row["kind"] in (*_DOCUMENT_KINDS, "compare"):
            row["target_label"] = " · ".join(titles[doc] for doc in row["target"].split(",") if doc in titles)
            # The AI Chats page lists a workspace mode's own papers only.
            row["document_mode"] = modes.get(row["target"].split(",")[0])
        else:
            row["target_label"] = ""
            if row["kind"] in PAGE_KINDS:
                row["document_mode"] = row["target"]


def list_conversations(username: str, kind: Optional[str] = None,
                       target: Optional[str] = None) -> List[Dict[str, Any]]:
    ensure_legacy_conversations(username)
    where, params = [_VISIBLE], [username]
    if kind:
        where.append("cv.kind = ?")
        params.append(kind)
    if target:
        where.append("cv.target = ?")
        params.append(target)
    with get_db() as conn:
        rows = [dict(row) for row in conn.execute(
            f"""SELECT * FROM (
                    SELECT {_COLUMNS}, {_LAST_MESSAGE_AT} AS last_message_at
                    FROM conversations cv WHERE {" AND ".join(where)})
                WHERE NOT (legacy = 1 AND last_message_at IS NULL)
                ORDER BY COALESCE(last_message_at, created_at) DESC""",
            params,
        )]
        _target_labels(conn, username, rows)
    return rows


def message_key(conversation: Dict[str, Any]) -> tuple[str, Optional[str]]:
    """Where the conversation's message rows live: (doc_id column value, conversation_id scope)."""
    scope = None if conversation["legacy"] else conversation["id"]
    if conversation["kind"] in ("graph", "whiteboard", *PAGE_KINDS):
        return conversation["id"], conversation["id"]
    if conversation["kind"] == "compare":
        return compare_key(conversation["target"].split(",")), scope
    return conversation["target"], scope


def conversation_messages(conversation: Dict[str, Any]) -> List[Dict[str, Any]]:
    doc_id, scope = message_key(conversation)
    if conversation["kind"] != "paper2code":
        return db_get_chat_history(doc_id, include_revision=True, conversation_id=scope)
    messages = []
    for row in db_list_paper2code_chats(doc_id, conversation_id=scope):
        verification = dict(row["evidence_verification"] or {})
        evidence = verification.pop("items", [])
        messages.append({"id": row["id"], "role": row["role"], "content": row["content"],
                         "evidence": evidence, "verification": verification or None, "stale": False})
    return messages


def conversation_readonly(conversation: Dict[str, Any]) -> bool:
    """A comparison whose papers are no longer all in the library can be read, not continued."""
    if conversation["kind"] != "compare":
        return False
    doc_ids = conversation["target"].split(",")
    with get_db() as conn:
        live = conn.execute(
            f"""SELECT COUNT(*) FROM documents WHERE id IN ({",".join("?" for _ in doc_ids)})
                AND username = ? AND COALESCE(is_deleted, 0) = 0""",
            [*doc_ids, conversation["username"]],
        ).fetchone()[0]
    return live < len(set(doc_ids))


def messages_for_session_key(session_key: str) -> Optional[List[Dict[str, Any]]]:
    """The messages of the conversation that owns this CLI session key, if any."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, username, kind, target, title, session_key, legacy, created_at FROM conversations "
            "WHERE session_key = ? LIMIT 1",
            (session_key,),
        ).fetchone()
    return conversation_messages(dict(row)) if row else None


def _delete(conversation: Dict[str, Any]) -> None:
    doc_id, scope = message_key(conversation)
    with get_db() as conn:
        if conversation["kind"] == "paper2code":
            conn.execute("DELETE FROM paper2code_chats WHERE doc_id = ? AND conversation_id IS ?", (doc_id, scope))
        else:
            chat_ids = [row["id"] for row in conn.execute(
                "SELECT id FROM chats WHERE doc_id = ? AND conversation_id IS ?", (doc_id, scope),
            ).fetchall()]
            if chat_ids:
                marks = ",".join("?" for _ in chat_ids)
                for table, column in (("chat_evidence", "answer_message_id"), ("question_concepts", "chat_id"),
                                      ("question_papers", "chat_id"), ("chats", "id")):
                    conn.execute(f"DELETE FROM {table} WHERE {column} IN ({marks})", chat_ids)
        conn.execute("DELETE FROM conversations WHERE id = ?", (conversation["id"],))
        conn.commit()
    library.reset_cli_session(conversation["session_key"])


def delete_conversation(conversation_id: str, username: str) -> bool:
    conversation = get_conversation(conversation_id, username)
    if not conversation:
        return False
    _delete(conversation)
    return True


def delete_conversations_for(username: str, kind: str, target: str) -> int:
    """Drop every conversation of a target that is going away (a deleted whiteboard)."""
    with get_db() as conn:
        rows = [dict(row) for row in conn.execute(
            f"SELECT {_COLUMNS} FROM conversations cv WHERE cv.username = ? AND cv.kind = ? AND cv.target = ?",
            (username, kind, target),
        )]
    for conversation in rows:
        _delete(conversation)
    return len(rows)
