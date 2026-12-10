"""AI 패널 대화(conversation). 대화 하나는 대상(target) 하나에 묶인다.

예전 문서별 채팅 기록은 "legacy" 대화로 보인다. 그 메시지 행은
conversation_id가 NULL인 채로 두고(다시 쓰지 않음) 대화 행만 키에서 결정적으로
만든다. 그래서 동기화·가져오기로 나중에 들어온 기록도 목록을 열 때 같이 잡힌다.
"""
import hashlib
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from services import library
from services.db import db_get_chat_history, get_db

_DOCUMENT_KINDS = ("document", "paper2code")
_QUESTION_MARKER = re.compile(r"\[질문\]:|\n질문:")
_COLUMNS = "cv.id, cv.username, cv.kind, cv.target, cv.title, cv.session_key, cv.legacy, cv.created_at"
# 문서 대상이면 살아 있는 본인 문서일 때만 보인다.
_VISIBLE = f"""cv.username = ? AND (cv.kind NOT IN {_DOCUMENT_KINDS} OR EXISTS (
    SELECT 1 FROM documents d WHERE d.id = cv.target AND d.username = cv.username
    AND COALESCE(d.is_deleted, 0) = 0))"""


def legacy_conversation_id(session_key: str) -> str:
    return "legacy_" + hashlib.sha256(session_key.encode("utf-8")).hexdigest()[:24]


def conversation_title(text: str) -> str:
    text = text or ""
    if text.startswith("[인용된"):
        parts = _QUESTION_MARKER.split(text, maxsplit=1)
        text = parts[-1]
    text = " ".join(text.split())
    return text if len(text) <= 60 else text[:60] + "…"


def ensure_legacy_conversations(username: str) -> None:
    with get_db() as conn:
        rows = conn.execute(
            """SELECT c.doc_id, MIN(c.created_at) AS created_at,
                      (SELECT f.content FROM chats f WHERE f.doc_id = c.doc_id AND f.conversation_id IS NULL
                       AND f.role = 'user' ORDER BY f.id LIMIT 1) AS first_question
               FROM chats c JOIN documents d ON d.id = c.doc_id
               WHERE d.username = ? AND COALESCE(d.is_deleted, 0) = 0
                 AND c.conversation_id IS NULL AND c.doc_id NOT LIKE 'cmp_%'
               GROUP BY c.doc_id""",
            (username,),
        ).fetchall()
        conn.executemany(
            """INSERT OR IGNORE INTO conversations
               (id, username, kind, target, title, session_key, legacy, created_at)
               VALUES (?, ?, 'document', ?, ?, ?, 1, ?)""",
            [(legacy_conversation_id(row["doc_id"]), username, row["doc_id"],
              conversation_title(row["first_question"] or ""), row["doc_id"], row["created_at"])
             for row in rows],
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
        rows = conn.execute(
            f"""SELECT * FROM (
                    SELECT {_COLUMNS}, (SELECT MAX(c.created_at) FROM chats c WHERE c.doc_id = cv.target
                        AND c.conversation_id IS (CASE WHEN cv.legacy THEN NULL ELSE cv.id END)) AS last_message_at,
                        (SELECT COALESCE(NULLIF(json_extract(d.metadata, '$.title'), ''), d.filename)
                         FROM documents d WHERE d.id = cv.target AND cv.kind IN {_DOCUMENT_KINDS}) AS target_label
                    FROM conversations cv WHERE {" AND ".join(where)})
                WHERE NOT (legacy = 1 AND last_message_at IS NULL)
                ORDER BY COALESCE(last_message_at, created_at) DESC""",
            params,
        ).fetchall()
    return [dict(row) for row in rows]


def _message_filter(conversation: Dict[str, Any]):
    return conversation["target"], None if conversation["legacy"] else conversation["id"]


def conversation_messages(conversation: Dict[str, Any]) -> List[Dict[str, Any]]:
    doc_id, conversation_id = _message_filter(conversation)
    return db_get_chat_history(doc_id, include_revision=True, conversation_id=conversation_id)


def delete_conversation(conversation_id: str, username: str) -> bool:
    conversation = get_conversation(conversation_id, username)
    if not conversation:
        return False
    doc_id, scope = _message_filter(conversation)
    with get_db() as conn:
        chat_ids = [row["id"] for row in conn.execute(
            "SELECT id FROM chats WHERE doc_id = ? AND conversation_id IS ?", (doc_id, scope),
        ).fetchall()]
        if chat_ids:
            marks = ",".join("?" for _ in chat_ids)
            for table, column in (("chat_evidence", "answer_message_id"), ("question_concepts", "chat_id"),
                                  ("question_papers", "chat_id"), ("chats", "id")):
                conn.execute(f"DELETE FROM {table} WHERE {column} IN ({marks})", chat_ids)
        conn.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
        conn.commit()
    library.reset_cli_session(conversation["session_key"])
    return True
