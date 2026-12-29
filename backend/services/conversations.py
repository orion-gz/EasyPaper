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
from services.whiteboards import board_doc_ids

GRAPH_TARGET = "graph"
_DOCUMENT_KINDS = ("document", "paper2code")
_QUESTION_MARKER = re.compile(r"\[질문\]:|\n질문:")
_COLUMNS = ("cv.id, cv.username, cv.kind, cv.target, cv.title, cv.session_key, cv.legacy, cv.created_at, "
            "cv.pin_order, cv.locked")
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


def own_words(question: str) -> str:
    """The question without the quoted passage or image that the panel puts above it."""
    return _QUESTION_MARKER.split(question, maxsplit=1)[-1] if question.startswith("[인용된") else question


def conversation_title(text: str) -> str:
    text = " ".join(own_words(text or "").split())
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


def _marks(values) -> str:
    return ",".join("?" for _ in values)


def _paper_ids(conn, username: str, rows: List[Dict[str, Any]]) -> Dict[str, str]:
    """Each row's `paper_ids`: the papers it is about, for the AI Chats page's by-paper view.
    A document or Paper2Code chat is about its paper, a whiteboard chat about the papers on its
    board, a graph chat about the papers its questions used. Returns the board titles."""
    board_ids = {row["target"] for row in rows if row["kind"] == "whiteboard"}
    boards = {}
    if board_ids:
        for r in conn.execute(
            f"SELECT id, title, state_json FROM research_whiteboards WHERE username = ? AND id IN ({_marks(board_ids)})",
            [username, *board_ids],
        ):
            try:
                state = json.loads(r["state_json"] or "{}")
            except json.JSONDecodeError:
                state = {}
            boards[r["id"]] = (r["title"], board_doc_ids(state) if isinstance(state, dict) else [])
    graph_ids = [row["id"] for row in rows if row["kind"] == "graph"]
    graph_docs: Dict[str, List[str]] = {}
    if graph_ids:
        for r in conn.execute(
            f"SELECT conversation_id, doc_id FROM conversation_docs WHERE conversation_id IN ({_marks(graph_ids)})",
            graph_ids,
        ):
            graph_docs.setdefault(r["conversation_id"], []).append(r["doc_id"])
    for row in rows:
        kind = row["kind"]
        row["paper_ids"] = ([row["target"]] if kind in _DOCUMENT_KINDS
                            else graph_docs.get(row["id"], []) if kind == "graph"
                            else boards.get(row["target"], ("", []))[1] if kind == "whiteboard"
                            else [])
    return {board_id: title for board_id, (title, _) in boards.items()}


def _target_labels(conn, username: str, rows: List[Dict[str, Any]]) -> None:
    boards = _paper_ids(conn, username, rows)
    doc_ids = {doc for row in rows if row["kind"] == "compare" for doc in row["target"].split(",")}
    doc_ids |= {doc for row in rows for doc in row["paper_ids"]}
    titles, modes = {}, {}
    if doc_ids:
        marks = ",".join("?" for _ in doc_ids)
        for r in conn.execute(
            f"""SELECT d.id, {_DOC_TITLE} AS title, d.document_mode FROM documents d WHERE d.id IN ({marks})
                AND d.username = ? AND COALESCE(d.is_deleted, 0) = 0""",
            [*doc_ids, username],
        ):
            titles[r["id"]], modes[r["id"]] = r["title"], r["document_mode"]
    for row in rows:
        row["paper_ids"] = [doc for doc in row["paper_ids"] if doc in titles]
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


def asked_again(conversation: Optional[Dict[str, Any]], message_id: Optional[int]) -> Optional[int]:
    """다시 답할 질문의 행 id. 이 대화의 사용자 메시지가 아니면 None이고, 그때는 새 질문으로 다룬다."""
    if not conversation or not message_id:
        return None
    return next((message["id"] for message in conversation_messages(conversation)
                 if message["id"] == message_id and message["role"] == "user"), None)


def drop_messages_after(conversation: Dict[str, Any], message_id: int) -> None:
    with get_db() as conn:
        _delete_messages(conn, conversation, after=message_id)
        conn.commit()


def _delete_messages(conn, conversation: Dict[str, Any], after: int = 0) -> None:
    doc_id, scope = message_key(conversation)
    if conversation["kind"] == "paper2code":
        conn.execute("DELETE FROM paper2code_chats WHERE doc_id = ? AND conversation_id IS ? AND id > ?",
                     (doc_id, scope, after))
        return
    chat_ids = [row["id"] for row in conn.execute(
        "SELECT id FROM chats WHERE doc_id = ? AND conversation_id IS ? AND id > ?", (doc_id, scope, after),
    ).fetchall()]
    if chat_ids:
        marks = ",".join("?" for _ in chat_ids)
        for table, column in (("chat_evidence", "answer_message_id"), ("question_concepts", "chat_id"),
                              ("question_papers", "chat_id"), ("chats", "id")):
            conn.execute(f"DELETE FROM {table} WHERE {column} IN ({marks})", chat_ids)


def _delete(conversation: Dict[str, Any]) -> None:
    with get_db() as conn:
        _delete_messages(conn, conversation)
        conn.execute("DELETE FROM conversation_docs WHERE conversation_id = ?", (conversation["id"],))
        conn.execute("DELETE FROM conversations WHERE id = ?", (conversation["id"],))
        conn.commit()
    library.reset_cli_session(conversation["session_key"])


def _locked() -> HTTPException:
    return HTTPException(status_code=409, detail={"code": "conversation_locked", "fallback": "Unlock it to delete it."})


def delete_conversation(conversation_id: str, username: str) -> bool:
    conversation = get_conversation(conversation_id, username)
    if not conversation:
        return False
    if conversation["locked"]:
        raise _locked()
    _delete(conversation)
    return True


def add_conversation_docs(conversation_id: str, doc_ids: Iterable[str]) -> None:
    with get_db() as conn:
        conn.executemany("INSERT OR IGNORE INTO conversation_docs (conversation_id, doc_id) VALUES (?, ?)",
                         [(conversation_id, doc_id) for doc_id in doc_ids])
        conn.commit()


def _pin_value(conn, table: str, username: str, pinned: bool) -> Optional[int]:
    """A newly pinned item goes above the ones already pinned."""
    if not pinned:
        return None
    return conn.execute(f"SELECT COALESCE(MIN(pin_order), 0) - 1 FROM {table} WHERE username = ? AND pin_order IS NOT NULL",
                        (username,)).fetchone()[0]


def clean_title(title: str) -> str:
    return " ".join((title or "").split())[:120]


def update_conversation(conversation_id: str, username: str, title: Optional[str] = None,
                        pinned: Optional[bool] = None, locked: Optional[bool] = None) -> Optional[Dict[str, Any]]:
    conversation = get_conversation(conversation_id, username)
    if not conversation:
        return None
    changes: Dict[str, Any] = {}
    if title is not None:
        changes["title"] = clean_title(title)
        if not changes["title"]:
            raise HTTPException(status_code=400, detail={"code": "conversation_title_required", "fallback": "Enter a name."})
    if locked is not None:
        changes["locked"] = int(locked)
    with get_db() as conn:
        if pinned is not None:
            changes["pin_order"] = _pin_value(conn, "conversations", username, pinned)
        if changes:
            conn.execute(f"UPDATE conversations SET {', '.join(f'{key} = ?' for key in changes)} WHERE id = ?",
                         [*changes.values(), conversation_id])
            conn.commit()
    return {**conversation, **changes}


def update_paper_group(username: str, doc_id: str, title: Optional[str] = None,
                       pinned: Optional[bool] = None, locked: Optional[bool] = None) -> bool:
    """Name (empty: the paper's own title), pin or lock a paper's group on the AI Chats page."""
    with get_db() as conn:
        if not conn.execute("SELECT 1 FROM documents WHERE id = ? AND username = ? AND COALESCE(is_deleted, 0) = 0",
                            (doc_id, username)).fetchone():
            return False
        conn.execute("INSERT OR IGNORE INTO chat_paper_groups (username, doc_id) VALUES (?, ?)", (username, doc_id))
        changes: Dict[str, Any] = {}
        if title is not None:
            changes["title"] = clean_title(title)
        if locked is not None:
            changes["locked"] = int(locked)
        if pinned is not None:
            changes["pin_order"] = _pin_value(conn, "chat_paper_groups", username, pinned)
        if changes:
            conn.execute(f"UPDATE chat_paper_groups SET {', '.join(f'{key} = ?' for key in changes)} "
                         "WHERE username = ? AND doc_id = ?", [*changes.values(), username, doc_id])
        conn.commit()
    return True


def set_pin_order(username: str, conversation_ids: List[str], doc_ids: List[str]) -> None:
    """Order the pinned items as listed; unpinned ones stay unpinned."""
    with get_db() as conn:
        conn.executemany("UPDATE conversations SET pin_order = ? WHERE id = ? AND username = ? AND pin_order IS NOT NULL",
                         [(index, item, username) for index, item in enumerate(conversation_ids)])
        conn.executemany("UPDATE chat_paper_groups SET pin_order = ? WHERE doc_id = ? AND username = ? "
                         "AND pin_order IS NOT NULL",
                         [(index, item, username) for index, item in enumerate(doc_ids)])
        conn.commit()


def paper_groups(username: str, rows: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """The papers the listed conversations are about, with each group's name, pin and lock."""
    doc_ids = sorted({doc for row in rows for doc in row.get("paper_ids", [])})
    if not doc_ids:
        return {}
    with get_db() as conn:
        prefs = {r["doc_id"]: r for r in conn.execute(
            f"SELECT doc_id, title, pin_order, locked FROM chat_paper_groups WHERE username = ? AND doc_id IN ({_marks(doc_ids)})",
            [username, *doc_ids])}
        docs = conn.execute(
            f"""SELECT d.id, {_DOC_TITLE} AS title, d.document_mode FROM documents d WHERE d.id IN ({_marks(doc_ids)})
                AND d.username = ? AND COALESCE(d.is_deleted, 0) = 0""",
            [*doc_ids, username]).fetchall()
    return {d["id"]: {"title": d["title"], "document_mode": d["document_mode"],
                      "name": prefs[d["id"]]["title"] if d["id"] in prefs else "",
                      "pin_order": prefs[d["id"]]["pin_order"] if d["id"] in prefs else None,
                      "locked": bool(prefs[d["id"]]["locked"]) if d["id"] in prefs else False}
            for d in docs}


def delete_paper_conversations(username: str, doc_id: str) -> Optional[Dict[str, int]]:
    """Delete a paper group's conversations, except locked ones. None: no such group."""
    rows = [row for row in list_conversations(username) if doc_id in row["paper_ids"]]
    group = paper_groups(username, rows).get(doc_id)
    if not group:
        return None
    if group["locked"]:
        raise _locked()
    kept = [row for row in rows if row["locked"]]
    for row in rows:
        if not row["locked"]:
            _delete(row)
    if not kept:
        with get_db() as conn:
            conn.execute("DELETE FROM chat_paper_groups WHERE username = ? AND doc_id = ?", (username, doc_id))
            conn.commit()
    return {"deleted": len(rows) - len(kept), "kept": len(kept)}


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
