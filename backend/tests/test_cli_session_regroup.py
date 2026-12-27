"""문서별 CLI 세션 재구성(reading/ephemeral)과 1회성 초기화 마이그레이션 테스트."""

import json
import os

import services.db as db
import services.library as library
import services.llm_client as llm_client


def test_reading_features_and_one_shot_tasks_are_ephemeral():
    assert llm_client.ephemeral_session_id("doc") == "doc/ephemeral"
    assert llm_client.is_ephemeral_session(llm_client.ephemeral_session_id("doc"))
    assert not llm_client.is_ephemeral_session("doc")
    assert not llm_client.is_ephemeral_session(None)


def test_ephemeral_session_never_writes_session_meta(isolated_dirs):
    key = llm_client.ephemeral_session_id("doc")
    llm_client.save_provider_session_meta(key, provider="codex", conversation_id="thread")
    llm_client._mark_chat_context_sent(key, "codex")
    assert llm_client.get_ai_session_meta(key) is None


def test_reset_keeps_generation_and_drops_provider_state(isolated_dirs, monkeypatch):
    deleted = []
    monkeypatch.setattr(library, "delete_chat_sessions", deleted.append)
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread")
    llm_client._mark_chat_context_sent("doc", "codex")

    library.reset_cli_session("doc")
    library.reset_cli_session("doc")

    assert deleted == ["doc", "doc"]
    assert llm_client.get_ai_session_meta("doc") == {"providers": {}, "generation": 2}
    # Later writes must keep the generation so Claude Code keeps the new UUID.
    llm_client.save_provider_session_meta("doc", provider="claude_code")
    assert llm_client.get_ai_session_meta("doc")["generation"] == 2


def test_migration_resets_existing_documents_once(isolated_dirs, monkeypatch):
    deleted = []
    monkeypatch.setattr(library, "delete_chat_sessions", deleted.append)
    db.create_user("alice", "hash")
    db.db_save_document("doc_a", "alice", "a.pdf", "a.pdf", 1, {"title": "A"})
    db.db_save_document("doc_missing_dir", "alice", "b.pdf", "b.pdf", 1, {"title": "B"})
    library_dir = isolated_dirs["library_dir"]
    doc_dir = os.path.join(library_dir, "doc_a")
    os.makedirs(doc_dir)
    with open(os.path.join(doc_dir, "ai_session.json"), "w", encoding="utf-8") as f:
        json.dump({"last_provider": "codex", "providers": {"codex": {"conversation_id": "t", "chat_context_sent": True}}}, f)
    for legacy in ("chapter/ch1", "full-summary", "easy_english/cli", "paper2code_verify", "chat_captures"):
        os.makedirs(os.path.join(doc_dir, legacy))
    os.makedirs(os.path.join(doc_dir, "easy_english", "results"))
    os.makedirs(os.path.join(library_dir, "wb_synth_0123456789ab"))

    assert library.migrate_cli_sessions_v1() == 1
    assert library.migrate_cli_sessions_v1() == 0

    assert "doc_a" in deleted and "doc_a/chapter/ch1" in deleted and "wb_synth_0123456789ab" in deleted
    assert "doc_a/paper2code_verify" in deleted
    assert llm_client.get_ai_session_meta("doc_a") == {"providers": {}, "generation": 1}
    assert sorted(os.listdir(doc_dir)) == ["ai_session.json", "easy_english"]
    # Easy English results are a cache, not a session.
    assert os.listdir(os.path.join(doc_dir, "easy_english")) == ["results"]
    assert not os.path.exists(os.path.join(library_dir, "wb_synth_0123456789ab"))


def test_cli_calls_without_a_session_run_isolated_and_ephemeral(isolated_dirs, monkeypatch):
    """세션 없는 호출(참고문헌 분석·대시보드 등)이 project root(.env 포함)를
    cwd로 쓰지 않고, 대화도 남기지 않는지 확인한다."""
    calls = _install_fake_codex(monkeypatch)
    assert _run_codex(None) == "ok"
    cwd = calls[0]["kwargs"]["cwd"]
    assert cwd == os.path.join(str(isolated_dirs["library_dir"]), "_anonymous", "ephemeral")
    assert "--ephemeral" in calls[0]["args"]


def test_ephemeral_keys_are_not_serialized():
    key = llm_client.ephemeral_session_id("doc")
    assert llm_client._get_codex_session_lock(key) is not llm_client._get_codex_session_lock(key)
    assert llm_client._get_antigravity_lock(key) is None
    assert llm_client._get_codex_session_lock("doc") is llm_client._get_codex_session_lock("doc")


def test_codex_lost_thread_restarts_with_full_prompt_and_clears_flags(isolated_dirs, monkeypatch):
    """codex rollout이 사라졌으면 새 thread에 짧은 프롬프트 대신 fresh_prompt를
    보내고, 예전 대화에 묶인 "이미 보냄" 플래그를 버린다."""
    calls = _install_fake_codex(monkeypatch, fail_first_with="Error: thread/resume failed: no rollout found")
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread-old")
    llm_client._mark_session_flag("doc", "codex", "chat_context_sent")

    import asyncio

    async def run():
        return "".join([t async for t in llm_client.stream_codex("short", session_id="doc", fresh_prompt="FULL RULES")])

    assert asyncio.run(run()) == "ok"
    assert "resume" in calls[0]["args"] and "resume" not in calls[1]["args"]
    assert "FULL RULES" in calls[1]["process"].stdin.data.decode()
    assert "short" not in calls[1]["process"].stdin.data.decode()
    assert llm_client.get_provider_session_meta("doc", "codex") == {"conversation_id": "thread-new"}


def _install_fake_codex(monkeypatch, fail_first_with=None):
    import asyncio

    class FakeStdin:
        def __init__(self):
            self.data = b""

        def write(self, data):
            self.data += data

        async def drain(self):
            pass

        def close(self):
            pass

    class FakeProcess:
        def __init__(self, stderr=None):
            self.stdin = FakeStdin()
            self.stderr_text = stderr or ""
            self.returncode = 1 if stderr else 0
            self.lines = [b""] if stderr else [
                json.dumps({"type": "thread.started", "thread_id": "thread-new"}).encode(),
                json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "ok"}}).encode(),
                b"",
            ]

    calls = []

    async def create(*args, **kwargs):
        process = FakeProcess(fail_first_with if not calls else None)
        calls.append({"args": args, "kwargs": kwargs, "process": process})
        return process

    async def stderr_text(task):
        return task.stderr_text if task else ""

    async def readline(process, label=None):
        return process.lines.pop(0)

    async def wait(process, label=None):
        pass

    async def no_sleep(_):
        pass

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create)
    monkeypatch.setattr(asyncio, "sleep", no_sleep)
    monkeypatch.setattr(llm_client, "_readline_with_timeout", readline)
    monkeypatch.setattr(llm_client, "_wait_with_timeout", wait)
    monkeypatch.setattr(llm_client, "_start_stderr_drain", lambda process: process)
    monkeypatch.setattr(llm_client, "_finish_stderr_drain", stderr_text)
    monkeypatch.setattr(llm_client, "get_codex_path", lambda: "codex")
    return calls


def _run_codex(session_id, prompt="q", is_chat=False):
    import asyncio

    async def run():
        return "".join([t async for t in llm_client.stream_codex(prompt, session_id=session_id, is_chat=is_chat)])
    return asyncio.run(run())


def test_codex_ephemeral_session_never_resumes(isolated_dirs, monkeypatch):
    calls = _install_fake_codex(monkeypatch)
    key = llm_client.ephemeral_session_id("doc")
    assert _run_codex(key) == "ok"
    assert _run_codex(key) == "ok"
    for call in calls:
        assert "--ephemeral" in call["args"]
        assert "resume" not in call["args"]
    assert llm_client.get_ai_session_meta(key) is None


def test_codex_chat_after_reset_gets_recap_of_db_history(isolated_dirs, monkeypatch):
    calls = _install_fake_codex(monkeypatch)
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    db.db_save_chat_message("doc", "user", "earlier question")
    db.db_save_chat_message("doc", "assistant", "earlier answer")
    db.db_save_chat_message("doc", "user", "current question")
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread-old")

    library.reset_cli_session("doc")
    assert _run_codex("doc", prompt="current question", is_chat=True) == "ok"

    sent = calls[0]["process"].stdin.data.decode()
    assert "resume" not in calls[0]["args"]
    assert "earlier answer" in sent
    # The current question is already the prompt body, so the recap skips it.
    assert sent.count("current question") == 1


def test_antigravity_ephemeral_conversation_files_are_removed(tmp_path, monkeypatch):
    conv_id = "c4156c2f-936d-4a76-b2f0-aceac527d67d"
    monkeypatch.setenv("HOME", str(tmp_path))
    base = tmp_path / ".gemini" / "antigravity-cli"
    (base / "conversations").mkdir(parents=True)
    (base / "brain" / conv_id).mkdir(parents=True)
    (base / "conversations" / f"{conv_id}.db").write_text("x")
    log = tmp_path / "agy_ephemeral.log"
    log.write_text(f"... Created conversation {conv_id}\n")

    llm_client._discard_antigravity_ephemeral_conversation(str(log))

    assert not (base / "conversations" / f"{conv_id}.db").exists()
    assert not (base / "brain" / conv_id).exists()
    assert not log.exists()


def test_antigravity_cleanup_rejects_path_like_ids(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    (tmp_path / ".gemini" / "antigravity-cli" / "brain").mkdir(parents=True)
    # brain/../.. would resolve to ~/.gemini itself without the id check.
    library.delete_antigravity_conversation("../..")
    assert (tmp_path / ".gemini" / "antigravity-cli" / "brain").exists()


def test_cli_chat_hands_streamer_full_prompt_only_when_sending_short_one(isolated_dirs, monkeypatch):
    import asyncio
    seen = []

    async def fake_claude(prompt, model=None, session_id=None, is_chat=False, fresh_prompt=None):
        seen.append((prompt, fresh_prompt))
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "sonnet")

    async def ask():
        return [t async for t in llm_client.stream_chat("PAPER-CONTEXT", [{"role": "user", "content": "Q?"}], session_id="doc")]

    asyncio.run(ask())
    asyncio.run(ask())
    (first, first_fresh), (second, second_fresh) = seen
    assert "PAPER-CONTEXT" in first and first_fresh is None
    assert "PAPER-CONTEXT" not in second
    assert second_fresh == f"System instructions:\nPAPER-CONTEXT\n\n{second}"


def test_antigravity_lost_conversation_restarts_in_a_new_one(isolated_dirs, monkeypatch):
    """~/.gemini에서 대화가 사라지면 agy는 `conversation "<id>" not found`로 끝난다.
    그 문서의 agy 호출이 계속 실패하지 않도록 새 대화를 만들어 전체 프롬프트로
    한 번 다시 시도한다."""
    import asyncio

    old_conv = "0f0f0f0f-0000-4000-8000-000000000000"
    new_conv = "c4156c2f-936d-4a76-b2f0-aceac527d67d"
    llm_client.save_provider_session_meta("doc", provider="antigravity", conversation_id=old_conv)
    llm_client._mark_session_flag("doc", "antigravity", "chat_context_sent")
    calls = []

    class Proc:
        def __init__(self, out=b"", code=0, err=""):
            self.chunks = ([out] if out else []) + [b""]
            self.returncode = code
            self.err = err

        async def communicate(self):
            return b"", b""

    async def create(*args, **kwargs):
        calls.append(args)
        if "Initialize session." in args[-1]:
            with open(args[args.index("--log-file") + 1], "w", encoding="utf-8") as f:
                f.write(f"Created conversation {new_conv}\n")
            return Proc()
        if old_conv in args:
            return Proc(code=1, err=f'error: conversation "{old_conv}" not found')
        return Proc(out=b"ok")

    async def read(process, label=None, timeout=None):
        return process.chunks.pop(0)

    async def wait(process, label=None):
        pass

    async def stderr_text(process):
        return process.err

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create)
    monkeypatch.setattr(llm_client, "_read_chunk_with_timeout", read)
    monkeypatch.setattr(llm_client, "_wait_with_timeout", wait)
    monkeypatch.setattr(llm_client, "_start_stderr_drain", lambda process: process)
    monkeypatch.setattr(llm_client, "_finish_stderr_drain", stderr_text)
    monkeypatch.setattr(llm_client, "get_agy_path", lambda: "agy")

    async def run():
        stream = llm_client.stream_antigravity("SHORT-PROMPT", session_id="doc", fresh_prompt="FULL-PROMPT")
        return "".join([t async for t in stream])

    assert asyncio.run(asyncio.wait_for(run(), timeout=5)) == "ok"
    final = calls[-1]
    assert final[final.index("--conversation") + 1] == new_conv
    assert "FULL-PROMPT" in final[-1] and "SHORT-PROMPT" not in final[-1]
    assert llm_client.get_provider_session_meta("doc", "antigravity") == {"conversation_id": new_conv}


def test_antigravity_remaps_removed_argon_orchestrator(isolated_dirs, monkeypatch):
    """A saved Argon orchestrator selection must not reach agy, which rejects the ID."""
    import asyncio

    calls = []

    async def create(*args, **kwargs):
        calls.append(args)
        raise RuntimeError("stop")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create)
    monkeypatch.setattr(llm_client, "get_agy_path", lambda: "agy")

    async def run(model):
        return [t async for t in llm_client.stream_antigravity("q", model=model)]

    for old in ("gemini-pro-orchestrator-argon", "gemini-pro-orchestrator-g1-pro"):
        calls.clear()
        try:
            asyncio.run(run(old))
        except Exception:
            pass
        assert calls[0][calls[0].index("--model") + 1] == "gemini-pro-orchestrator"
