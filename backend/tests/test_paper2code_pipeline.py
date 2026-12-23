import asyncio
import json
import pytest
from fastapi import HTTPException

from services import db, document_tasks, document_workers, paper2code


def _seed_user_and_doc(
    tmp_path,
    doc_id: str,
    *,
    username: str = "alice",
    filename: str = "paper.pdf",
    pages_count: int = 2,
    document_mode: str = "research",
    document_type: str = "research_paper",
    classification_status: str = "confirmed",
    preferred_target_language: str | None = None,
    processing_policy: str = "inherit",
    metadata: dict | None = None,
) -> dict:
    db.create_user(username, "hash")
    return db.db_save_document(
        doc_id,
        username,
        filename,
        str(tmp_path / filename),
        pages_count,
        metadata or {"title": f"Title for {doc_id}"},
        document_mode=document_mode,
        document_type=document_type,
        classification_status=classification_status,
        preferred_target_language=preferred_target_language,
        processing_policy=processing_policy,
    )


@pytest.mark.asyncio
async def test_ai_fallback_triggers_one_repair_pass_on_syntax_error(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "p2c.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc1", filename="alg.pdf")
    doc = db.db_get_document("doc1")
    pages = [{"page_num": 1, "text": "Abstract\nWe introduce FastSort.\n2. Method\nAlgorithm 1: x = y + 1"}]

    llm_calls = []

    async def fake_json(sys_p, user_p, **kw):
        llm_calls.append(kw.get("usage_label"))
        if len(llm_calls) == 1:  # initial generation: intentional syntax error
            return {
                "overview_summary": "FastSort core",
                "language": "python",
                "framework": "",
                "concepts": [{
                    "title": "Core Step",
                    "summary": "Adds one",
                    "paper_section": "2. Method",
                    "paper_page_num": 1,
                    "paper_equations": ["Eq. 1"],
                    "code": "def step(y:\n    return y + 1",
                    "key_lines": [1, 2],
                }],
            }
        if len(llm_calls) == 2:  # verification reports discrepancy
            return {
                "summary": "Syntax error",
                "concepts": [{
                    "index": 0,
                    "status": "discrepancy",
                    "notes": [{"severity": "error", "category": "syntax", "message": "Invalid syntax"}],
                }],
            }
        if len(llm_calls) == 3:  # 1-pass auto-repair
            return {"concepts": [{"index": 0, "code": "def step(y):\n    return y + 1", "key_lines": [1, 2]}]}
        return {"summary": "Matches Eq. 1", "concepts": [{"index": 0, "status": "verified", "notes": []}]}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_json)
    monkeypatch.setattr(
        "services.paper2code_github.discover_official_repo",
        lambda *a, **k: asyncio.sleep(0, result={"found": False}),
    )

    task = paper2code.start_generation_task(
        "doc1",
        doc,
        pages,
        str(tmp_path / "alg.pdf"),
        provider="openai",
        model="gpt-6.2-astra",
        effort="high",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=True,
    )
    worker = paper2code._running[task["id"]]
    await worker
    proj = db.db_get_paper2code_project("doc1")
    concepts = db.db_list_paper2code_concepts("doc1")
    assert proj["status"] == "ready"
    assert proj["source_type"] == "ai_generated"
    assert concepts[0]["verification_status"] == "verified"
    assert "def step(y):" in concepts[0]["original_code"]
    assert len(llm_calls) == 4  # generate -> verify -> 1 repair -> re-verify


@pytest.mark.asyncio
async def test_ai_repair_runs_at_most_once_when_repair_still_has_syntax_error(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "p2c_max1.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_max1")
    doc = db.db_get_document("doc_max1")
    pages = [{"page_num": 1, "text": "1. Method\ny = f(x)"}]

    llm_calls = []

    async def fake_json(sys_p, user_p, **kw):
        llm_calls.append(kw.get("usage_label"))
        if kw.get("usage_label") == "paper2code_generate":
            return {
                "overview_summary": "Broken",
                "language": "python",
                "framework": "",
                "concepts": [{"title": "Step", "summary": "Broken", "code": "def f(x:\n    return x", "key_lines": [1]}],
            }
        if kw.get("usage_label") == "paper2code_repair":
            return {"concepts": [{"index": 0, "code": "def f(x:\n    return x + 1", "key_lines": [1]}]}
        # Even if LLM verify says "verified", deterministic ast.parse still detects syntax error
        return {"summary": "Looks ok", "concepts": [{"index": 0, "status": "verified", "notes": []}]}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_json)

    task = paper2code.start_generation_task(
        "doc_max1",
        doc,
        pages,
        str(tmp_path / "paper.pdf"),
        provider="openai",
        model="gpt-6.2-astra",
        effort="medium",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=True,
    )
    await paper2code._running[task["id"]]
    concepts = db.db_list_paper2code_concepts("doc_max1")
    assert len(llm_calls) == 4
    assert concepts[0]["verification_status"] == "discrepancy"
    assert any(n["category"] == "syntax" for n in concepts[0]["verification_notes"])


@pytest.mark.asyncio
async def test_official_github_path_preserves_language_verbatim_and_never_rewrites(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "gh.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_gh", preferred_target_language="en")
    doc = db.db_get_document("doc_gh")
    pages = [{"page_num": 1, "text": "Abstract\nWe introduce FastKernel.\n2. Method\nAlgorithm 1."}]

    repo_cpp_file = (
        "#include <vector>\n"
        "float kernel_step(float x) {\n"
        "    return x * 2.0f + 1e-6f;\n"
        "}\n"
    )

    async def fake_discover(*a, **kw):
        return {
            "found": True,
            "owner": "lab",
            "repo": "fastkernel",
            "url": "https://github.com/lab/fastkernel",
            "default_branch": "main",
            "language": "C++",
            "tree": ["src/kernel.cpp", "src/utils.h", "README.md"],
            "readme": "Official FastKernel implementation",
            "source": "pdf_front_matter",
            "verified": True,
            "verification_reason": "pdf_candidate",
        }

    async def fake_fetch_raw(owner, repo, branch, paths, **kw):
        assert owner == "lab" and repo == "fastkernel" and branch == "main"
        assert "src/kernel.cpp" in paths
        return {"src/kernel.cpp": repo_cpp_file}

    llm_labels = []
    captured_prompts = []

    async def fake_json(sys_p, user_p, **kw):
        label = kw.get("usage_label")
        llm_labels.append(label)
        captured_prompts.append((label, sys_p, user_p))
        if label == "paper2code_select_files":
            return {"files": ["src/kernel.cpp"]}
        if label == "paper2code_extract_concepts":
            return {
                "overview_summary": "C++ kernel implementation",
                "language": "cpp",
                "framework": "",
                "concepts": [{
                    "title": "Kernel Step",
                    "summary": "Computes scaled step",
                    "paper_section": "2. Method",
                    "paper_page_num": 1,
                    "paper_equations": ["Eq. 1"],
                    "source_file_path": "src/kernel.cpp",
                    "code": "float kernel_step(float x) {\n    return x * 2.0f + 1e-6f;\n}",
                    "key_lines": [2],
                }],
            }
        assert label != "paper2code_repair", "Official GitHub code must never be auto-repaired"
        return {
            "summary": "Official code adds epsilon 1e-6f not written in paper Eq. 1.",
            "concepts": [{
                "index": 0,
                "status": "warning",
                "notes": [{
                    "severity": "warning",
                    "category": "practical_difference",
                    "message": "Adds 1e-6f numerical epsilon omitted in Eq. 1.",
                }],
            }],
        }

    monkeypatch.setattr("services.paper2code_github.discover_official_repo", fake_discover)
    monkeypatch.setattr("services.paper2code_github.fetch_raw_repo_files", fake_fetch_raw)
    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_json)

    # User passed fallback language="python", but Path A must preserve repo's real C++ verbatim!
    task = paper2code.start_generation_task(
        "doc_gh",
        doc,
        pages,
        str(tmp_path / "paper.pdf"),
        provider="openai",
        model="gpt-6.2-astra",
        effort="high",
        language="python",
        framework="PyTorch",
        repo_url_override=None,
        force_ai_only=False,
    )
    await paper2code._running[task["id"]]
    proj = db.db_get_paper2code_project("doc_gh")
    concepts = db.db_list_paper2code_concepts("doc_gh")
    assert proj["status"] == "ready"
    assert proj["source_type"] == "official_github"
    assert proj["repo_verified"] is True
    assert proj["language"] == "cpp"
    assert proj["prose_language"] == "en"
    assert concepts[0]["original_code"] == "float kernel_step(float x) {\n    return x * 2.0f + 1e-6f;\n}"
    assert concepts[0]["github_permalink"] == "https://github.com/lab/fastkernel/blob/main/src/kernel.cpp#L2-L4"
    assert concepts[0]["source_line_start"] == 2
    assert concepts[0]["source_line_end"] == 4
    assert concepts[0]["verification_status"] == "warning"
    assert "paper2code_repair" not in llm_labels
    assert any("<untrusted_paper_content>" in u for _, _, u in captured_prompts)


@pytest.mark.asyncio
async def test_startup_recovery_and_quiesce_on_delete_review_focus(tmp_path, monkeypatch):
    # Review Focus #5: stale generating row recovers on startup; deleting mid-generation quiesces worker cleanly.
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "rec.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_stale", filename="a.pdf", pages_count=1)
    stale_task = document_tasks.create_task("doc_stale", "paper2code_generate", {}, status="running")
    db.db_upsert_paper2code_project("doc_stale", status="generating", active_task_id=stale_task["id"])
    assert paper2code.recover_stale_projects() == 1
    assert db.db_get_paper2code_project("doc_stale")["status"] == "failed"
    assert db.db_get_paper2code_project("doc_stale")["active_task_id"] is None
    assert document_tasks.get_task(stale_task["id"])["status"] == "failed"

    _seed_user_and_doc(tmp_path, "doc_run", filename="b.pdf", pages_count=1)
    doc = db.db_get_document("doc_run")
    started = asyncio.Event()

    async def slow_json(*a, **k):
        started.set()
        await asyncio.sleep(30)

    monkeypatch.setattr("services.paper2code.complete_json_with_override", slow_json)
    task = paper2code.start_generation_task(
        "doc_run",
        doc,
        [{"page_num": 1, "text": "Method"}],
        str(tmp_path / "b.pdf"),
        provider="ollama",
        model="qwen3.5:9b",
        effort="low",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=True,
    )
    await asyncio.wait_for(started.wait(), timeout=2.0)
    assert paper2code._running[task["id"]] in document_workers.workers_for_document("doc_run")
    async with document_workers.quiesce_document("doc_run"):
        with db.get_db() as conn:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("DELETE FROM documents WHERE id = ?", ("doc_run",))
            conn.commit()
    assert db.db_get_paper2code_project("doc_run") is None


@pytest.mark.asyncio
async def test_local_only_skips_external_github_discovery(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "loc.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_loc", filename="loc.pdf", pages_count=1)
    db.db_update_processing_policy("doc_loc", "local_only")
    doc = db.db_get_document("doc_loc")

    discovered = []

    async def spy_discover(*a, **kw):
        discovered.append(kw.get("allow_external_network"))
        return {"found": False, "reason": "local_only"}

    async def fake_json(*a, **kw):
        if kw.get("usage_label") == "paper2code_verify":
            # 검증은 매번 독립 호출이라 대화를 이어 붙이지 않는다
            assert kw["session_id"].endswith("/ephemeral")
            return {"summary": "ok", "concepts": [{"index": 0, "status": "verified", "notes": []}]}
        return {
            "overview_summary": "ok",
            "language": "python",
            "framework": "",
            "concepts": [{"title": "C1", "summary": "S", "code": "x = 1", "key_lines": [1]}],
        }

    monkeypatch.setattr("services.paper2code_github.discover_official_repo", spy_discover)
    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_json)
    monkeypatch.setattr("services.processing_policy.provider_is_local", lambda p, *a: p == "ollama")

    # External provider blocked under local_only
    with pytest.raises(HTTPException) as exc_info:
        paper2code.start_generation_task(
            "doc_loc",
            doc,
            [{"page_num": 1, "text": "Method"}],
            str(tmp_path / "loc.pdf"),
            provider="openai",
            model="gpt-6.2-astra",
            effort="low",
            language="python",
            framework="",
            repo_url_override=None,
            force_ai_only=False,
        )
    assert exc_info.value.status_code == 409

    task = paper2code.start_generation_task(
        "doc_loc",
        doc,
        [{"page_num": 1, "text": "Method"}],
        str(tmp_path / "loc.pdf"),
        provider="ollama",
        model="qwen3.5:9b",
        effort="low",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=False,
    )
    await paper2code._running[task["id"]]
    assert discovered == [False]


@pytest.mark.asyncio
async def test_duplicate_generation_raises_409_and_cancel_preserves_prior_concepts(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "dup.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_dup", pages_count=1)
    doc = db.db_get_document("doc_dup")
    db.db_upsert_paper2code_project("doc_dup", status="ready", language="python", overview_summary="Old")
    db.db_replace_paper2code_concepts(
        "doc_dup",
        [{"id": "old_c1", "position": 0, "title": "Old Concept", "original_code": "old = 1"}],
    )

    started = asyncio.Event()

    async def slow_json(*a, **kw):
        started.set()
        await asyncio.sleep(30)

    monkeypatch.setattr("services.paper2code.complete_json_with_override", slow_json)
    task = paper2code.start_generation_task(
        "doc_dup",
        doc,
        [{"page_num": 1, "text": "Method"}],
        str(tmp_path / "paper.pdf"),
        provider="openai",
        model="gpt-6.2-astra",
        effort="low",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=True,
    )
    await asyncio.wait_for(started.wait(), timeout=2.0)

    with pytest.raises(HTTPException) as exc_info:
        paper2code.start_generation_task(
            "doc_dup",
            doc,
            [{"page_num": 1, "text": "Method"}],
            str(tmp_path / "paper.pdf"),
            provider="openai",
            model="gpt-6.2-astra",
            effort="low",
            language="python",
            framework="",
            repo_url_override=None,
            force_ai_only=True,
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "paper2code_generation_in_progress"

    assert paper2code.cancel_active_task("doc_dup") is True
    worker = paper2code._running.get(task["id"])
    if worker is not None:
        await asyncio.gather(worker, return_exceptions=True)

    proj = db.db_get_paper2code_project("doc_dup")
    concepts = db.db_list_paper2code_concepts("doc_dup")
    assert proj["active_task_id"] is None
    assert proj["status"] == "ready"
    assert len(concepts) == 1 and concepts[0]["id"] == "old_c1"


@pytest.mark.asyncio
async def test_eligibility_and_parse_job_hook(tmp_path, monkeypatch):
    from services import parse_job

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "elig.db"))
    db.init_db()
    doc_res = _seed_user_and_doc(tmp_path, "doc_res", preferred_target_language="en")
    doc_gen = _seed_user_and_doc(tmp_path, "doc_gen", document_mode="general", document_type="manual")

    assert paper2code.resolve_prose_language({"preferred_target_language": "ja"}, "en") == "ja"
    assert paper2code.resolve_prose_language({}, "en") == "en"
    assert paper2code.resolve_prose_language({}, None) == "ko"

    gen_elig = paper2code.get_or_start_eligibility("doc_gen", doc_gen, [], str(tmp_path / "manual.pdf"))
    assert gen_elig["eligible"] is False
    assert gen_elig["domain_category"] == "non_implementable"

    pages = [{"page_num": 1, "text": "Abstract\nCode at https://github.com/org/repo\n1. Method\nAlgorithm 1"}]
    captured_effort = []

    async def fake_elig_json(sys_p, user_p, **kw):
        captured_effort.append(kw.get("effort"))
        return {
            "eligible": True,
            "domain_category": "cs_sw",
            "reason": "Concrete sorting algorithm in Section 1.",
            "suggested_language": "python",
            "suggested_framework": "PyTorch",
            "official_repo_hint": "https://github.com/org/repo",
        }

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_elig_json)
    elig_start = paper2code.get_or_start_eligibility("doc_res", doc_res, pages, str(tmp_path / "paper.pdf"))
    assert elig_start["status"] == "running"
    await asyncio.gather(*list(paper2code._running.values()))
    elig_done = paper2code.get_or_start_eligibility("doc_res", doc_res, pages, str(tmp_path / "paper.pdf"))
    assert elig_done["status"] == "ready"
    assert elig_done["eligible"] is True
    assert elig_done["domain_category"] == "cs_sw"
    assert elig_done["suggested_language"] == "python"
    assert elig_done["suggested_framework"] == "PyTorch"
    assert elig_done["detected_repos"] == ["https://github.com/org/repo"]
    assert captured_effort == ["low"]

    # parse_job.start_processing_after_classification calls start_eligibility_task (never start_generation_task)
    doc_hook = _seed_user_and_doc(tmp_path, "doc_hook", classification_status="confirmed")
    elig_calls = []
    gen_calls = []
    monkeypatch.setattr("services.paper2code.start_eligibility_task", lambda *a, **k: elig_calls.append(a[0]))
    monkeypatch.setattr("services.paper2code.start_generation_task", lambda *a, **k: gen_calls.append(a[0]))
    monkeypatch.setattr("routers.primer._ensure_generation_started", lambda *a, **k: None)
    monkeypatch.setattr("services.knowledge_graph.schedule_initial_graph_sync", lambda *a, **k: None)

    sessions = {
        "doc_hook": {
            **doc_hook,
            "pages": pages,
            "pdf_path": str(tmp_path / "paper.pdf"),
        },
        "doc_gen": {
            **doc_gen,
            "pages": [{"page_num": 1, "text": "Manual"}],
            "pdf_path": str(tmp_path / "manual.pdf"),
        },
    }
    parse_job.start_processing_after_classification("doc_gen", sessions)
    assert elig_calls == []
    parse_job.start_processing_after_classification("doc_hook", sessions)
    assert elig_calls == ["doc_hook"]
    assert gen_calls == []

    # Idempotency: if a paper2code_eligibility task already exists, parse_job does not start another
    document_tasks.create_task("doc_hook", "paper2code_eligibility", {}, status="succeeded")
    parse_job.start_processing_after_classification("doc_hook", sessions)
    assert elig_calls == ["doc_hook"]
    assert gen_calls == []


@pytest.mark.asyncio
async def test_full_example_and_sse_events_with_heartbeats(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "fe.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_fe")
    doc = db.db_get_document("doc_fe")
    db.db_upsert_paper2code_project("doc_fe", status="ready", language="python", framework="PyTorch", overview_summary="Test")
    db.db_replace_paper2code_concepts(
        "doc_fe",
        [{
            "id": "c1",
            "position": 0,
            "title": "Scaled Dot-Product",
            "summary": "Scales by sqrt(d_k)",
            "original_code": "scores = q @ k.T",
            "user_code": "scores = (q @ k.T) / 2.0",
        }],
    )

    prompts_seen = []
    events = []

    async def slow_verify_or_example(sys_p, user_p, **kw):
        prompts_seen.append((kw.get("usage_label"), user_p))
        if kw.get("usage_label") == "paper2code_full_example":
            await asyncio.sleep(0.06)
            return {"language": "python", "code": "# Synthetic input demo\nx = 1\nprint(x)\n"}
        return {"status": "verified", "summary": "Runnable demo verified", "notes": []}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", slow_verify_or_example)
    monkeypatch.setattr(paper2code, "HEARTBEAT_INTERVAL_SECONDS", 0.02)

    task = paper2code.start_full_example_task(
        "doc_fe",
        doc,
        [{"page_num": 1, "text": "Equation 1 divides by 2.0"}],
        provider="openai",
        model="gpt-6.2-astra",
        effort="medium",
        include_user_edits=True,
    )

    async for ev in paper2code.subscribe_events("doc_fe"):
        events.append(ev)

    worker = paper2code._running.get(task["id"])
    if worker is not None:
        await worker
    proj = db.db_get_paper2code_project("doc_fe")
    assert "scores = (q @ k.T) / 2.0" in prompts_seen[0][1]
    assert proj["full_example_code"] == "# Synthetic input demo\nx = 1\nprint(x)\n"
    assert proj["full_example_user_code"] is None
    assert proj["full_example_language"] == "python"
    assert proj["full_example_verification"]["status"] == "verified"
    assert events[0]["type"] == "snapshot"
    assert any(ev["type"] == "heartbeat" for ev in events)
    assert events[-1]["type"] == "complete"


@pytest.mark.asyncio
async def test_github_fallback_emits_warning_and_unmatched_snippet_drops_permalink(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "fb.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_fb")
    doc = db.db_get_document("doc_fb")
    pages = [{"page_num": 1, "text": "1. Method\nAlgorithm 1"}]

    async def fake_discover_rate_limited(*a, **kw):
        return {
            "found": False,
            "reason": "rate_limited",
            "warning_code": "github_rate_limited",
            "warning_message": "GitHub API rate limit reached; falling back to AI implementation.",
        }

    async def fake_ai_json(sys_p, user_p, **kw):
        if kw.get("usage_label") == "paper2code_verify":
            return {"summary": "Verified AI fallback", "concepts": [{"index": 0, "status": "verified", "notes": []}]}
        return {
            "overview_summary": "AI fallback",
            "language": "python",
            "framework": "",
            "concepts": [{"title": "Step", "summary": "S", "code": "def f(x):\n    return x\n", "key_lines": [1]}],
        }

    monkeypatch.setattr("services.paper2code_github.discover_official_repo", fake_discover_rate_limited)
    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_ai_json)

    task = paper2code.start_generation_task(
        "doc_fb", doc, pages, str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=False,
    )
    events = [ev async for ev in paper2code.subscribe_events("doc_fb")]
    worker = paper2code._running.get(task["id"])
    if worker is not None:
        await worker

    assert any(ev["type"] == "warning" and ev["code"] == "github_rate_limited" for ev in events)
    assert db.db_get_paper2code_project("doc_fb")["source_type"] == "ai_generated"

    # Also test provenance guard: hallucinated snippet against fetched repo file gets no permalink & warning status
    _seed_user_and_doc(tmp_path, "doc_prov", username="bob")
    doc_prov = db.db_get_document("doc_prov")
    monkeypatch.setattr(
        "services.paper2code_github.discover_official_repo",
        lambda *a, **k: asyncio.sleep(0, result={
            "found": True, "owner": "lab", "repo": "repo",
            "url": "https://github.com/lab/repo", "default_branch": "main",
            "language": "Python", "tree": ["model.py"], "readme": "Official",
            "source": "pdf_front_matter", "verified": True,
        }),
    )
    monkeypatch.setattr(
        "services.paper2code_github.fetch_raw_repo_files",
        lambda *a, **k: asyncio.sleep(0, result={"model.py": "def real_impl(z):\n    return z * 3\n"}),
    )

    async def fake_hallucinated_json(sys_p, user_p, **kw):
        label = kw.get("usage_label")
        if label == "paper2code_select_files":
            return {"files": ["model.py"]}
        if label == "paper2code_extract_concepts":
            return {
                "overview_summary": "Repo",
                "language": "python",
                "framework": "",
                "concepts": [{
                    "title": "Hallucinated",
                    "summary": "Mismatch",
                    "source_file_path": "model.py",
                    "code": "def totally_different_func(a, b, c):\n    return a + b + c\n",
                    "key_lines": [1],
                }],
            }
        return {"summary": "ok", "concepts": [{"index": 0, "status": "verified", "notes": []}]}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_hallucinated_json)
    task2 = paper2code.start_generation_task(
        "doc_prov", doc_prov, pages, str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=False,
    )
    await paper2code._running[task2["id"]]
    prov_concepts = db.db_list_paper2code_concepts("doc_prov")
    assert prov_concepts[0]["github_permalink"] is None
    assert prov_concepts[0]["verification_status"] == "warning"
    assert any(n["category"] == "provenance" for n in prov_concepts[0]["verification_notes"])


@pytest.mark.asyncio
async def test_full_example_blocks_stale_external_project_provider_under_local_only(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "fe_policy.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_fe_loc")
    db.db_upsert_paper2code_project(
        "doc_fe_loc",
        status="ready",
        language="python",
        provider="openai",
        model="gpt-6.2-astra",
        overview_summary="Prior external run",
    )
    db.db_replace_paper2code_concepts(
        "doc_fe_loc",
        [{"id": "c1", "position": 0, "title": "Core", "original_code": "x = 1"}],
    )

    # Switch document to local_only while the Paper2Code provider is local ollama
    db.db_update_processing_policy("doc_fe_loc", "local_only")
    doc = db.db_get_document("doc_fe_loc")
    monkeypatch.setattr("services.paper2code.get_paper2code_provider", lambda: "ollama")
    monkeypatch.setattr("services.processing_policy.provider_is_local", lambda p, *a: p == "ollama")

    llm_calls = []

    async def fake_fe_json(*a, **kw):
        llm_calls.append(kw.get("provider"))
        if kw.get("usage_label") == "paper2code_full_example":
            return {"language": "python", "code": "x = 1\nprint(x)\n"}
        return {"status": "verified", "summary": "ok", "notes": []}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_fe_json)

    # Stale project["provider"] == "openai" must be blocked when provider=None
    with pytest.raises(HTTPException) as exc_info:
        paper2code.start_full_example_task(
            "doc_fe_loc",
            doc,
            [{"page_num": 1, "text": "Method"}],
            provider=None,
            model=None,
            effort="low",
            include_user_edits=False,
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "external_processing_blocked"
    assert llm_calls == []
    assert document_tasks.latest_task("doc_fe_loc", "paper2code_full_example") is None

    # Explicit local ollama override is permitted
    task = paper2code.start_full_example_task(
        "doc_fe_loc",
        doc,
        [{"page_num": 1, "text": "Method"}],
        provider="ollama",
        model="qwen3.5:9b",
        effort="low",
        include_user_edits=False,
    )
    await paper2code._running[task["id"]]
    assert llm_calls == ["ollama", "ollama"]
    assert db.db_get_paper2code_project("doc_fe_loc")["full_example_code"] == "x = 1\nprint(x)\n"


@pytest.mark.asyncio
async def test_official_github_mixed_language_repo_validates_syntax_per_source_file(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "mixed_lang.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_mix")
    doc = db.db_get_document("doc_mix")
    pages = [{"page_num": 1, "text": "Abstract\nMixed Python and C++ kernels."}]

    py_a = "def launch_kernel(x):\n    return x * 2\n"
    py_b = "def helper(y):\n    return y + 1\n"
    cpp_kernel = "float fast_op(float x) {\n    return x * 2.0f;\n}\n"

    monkeypatch.setattr(
        "services.paper2code_github.discover_official_repo",
        lambda *a, **k: asyncio.sleep(0, result={
            "found": True,
            "owner": "lab",
            "repo": "hybrid",
            "url": "https://github.com/lab/hybrid",
            "default_branch": "main",
            "language": "Python",
            "tree": ["python/ops.py", "python/helper.py", "csrc/kernel.cpp"],
            "readme": "Hybrid Python + C++ repo",
            "source": "pdf_front_matter",
            "verified": True,
        }),
    )
    monkeypatch.setattr(
        "services.paper2code_github.fetch_raw_repo_files",
        lambda *a, **k: asyncio.sleep(0, result={
            "python/ops.py": py_a,
            "python/helper.py": py_b,
            "csrc/kernel.cpp": cpp_kernel,
        }),
    )

    async def fake_mixed_json(sys_p, user_p, **kw):
        label = kw.get("usage_label")
        if label == "paper2code_select_files":
            return {"files": ["python/ops.py", "python/helper.py", "csrc/kernel.cpp"]}
        if label == "paper2code_extract_concepts":
            return {
                "overview_summary": "Hybrid Python wrapper + C++ kernel",
                "language": "python",
                "framework": "PyTorch",
                "concepts": [
                    {
                        "title": "Python Launcher",
                        "summary": "Calls kernel",
                        "source_file_path": "python/ops.py",
                        "code": py_a.strip(),
                        "key_lines": [1, 2],
                    },
                    {
                        "title": "C++ Kernel",
                        "summary": "Core compute",
                        "source_file_path": "csrc/kernel.cpp",
                        "code": cpp_kernel.strip(),
                        "key_lines": [1, 2],
                    },
                ],
            }
        return {
            "summary": "Both Python and C++ snippets match paper",
            "concepts": [
                {"index": 0, "status": "verified", "notes": []},
                {"index": 1, "status": "verified", "notes": []},
            ],
        }

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_mixed_json)

    task = paper2code.start_generation_task(
        "doc_mix",
        doc,
        pages,
        str(tmp_path / "paper.pdf"),
        provider="openai",
        model="gpt-6.2-astra",
        effort="medium",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=False,
    )
    await paper2code._running[task["id"]]
    concepts = db.db_list_paper2code_concepts("doc_mix")
    assert len(concepts) == 2
    assert concepts[0]["verification_status"] == "verified"
    assert concepts[1]["verification_status"] == "verified"
    assert not any(n["category"] == "syntax" for n in concepts[1]["verification_notes"])


@pytest.mark.asyncio
async def test_prestart_cancellation_and_stale_task_event_isolation(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "race.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_pre")
    doc_pre = db.db_get_document("doc_pre")

    async def unused_json(*a, **kw):
        return {"overview_summary": "x", "language": "python", "framework": "", "concepts": [{"title": "C", "code": "x=1"}]}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", unused_json)

    # Part A: cancel synchronously BEFORE worker coroutine even enters try:
    t_pre = paper2code.start_generation_task(
        "doc_pre",
        doc_pre,
        [{"page_num": 1, "text": "Method"}],
        str(tmp_path / "paper.pdf"),
        provider="openai",
        model="gpt-6.2-astra",
        effort="low",
        language="python",
        framework="",
        repo_url_override=None,
        force_ai_only=True,
    )
    pre_worker = paper2code._running[t_pre["id"]]
    assert paper2code.cancel_active_task("doc_pre") is True
    proj_pre = db.db_get_paper2code_project("doc_pre")
    assert proj_pre["status"] == "failed"
    assert proj_pre["active_task_id"] is None
    assert proj_pre["error"] == "cancelled"
    assert document_tasks.get_task(t_pre["id"])["status"] == "cancelled"

    pre_events = [ev async for ev in paper2code.subscribe_events("doc_pre")]
    assert pre_events[-1]["type"] == "cancelled"

    await asyncio.gather(pre_worker, return_exceptions=True)
    await asyncio.sleep(0)
    assert t_pre["id"] not in paper2code._running

    # Part B: T1 cancelled and T2 starts immediately; T1's late cleanup/events must not clobber T2
    _seed_user_and_doc(tmp_path, "doc_race", username="bob")
    doc_race = db.db_get_document("doc_race")
    t1_id_holder = {}
    t2_gate = asyncio.Event()

    async def race_json(sys_p, user_p, **kw):
        label = kw.get("usage_label")
        if label == "paper2code_generate" and not t1_id_holder.get("t2_started"):
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                # Delay T1 unwinding until T2 is already active
                await t2_gate.wait()
                raise
        if label == "paper2code_verify":
            return {"summary": "T2 verified", "concepts": [{"index": 0, "status": "verified", "notes": []}]}
        await asyncio.sleep(0.02)
        return {
            "overview_summary": "T2 ok",
            "language": "python",
            "framework": "",
            "concepts": [{"title": "T2 Concept", "summary": "ok", "code": "val = 42", "key_lines": [1]}],
        }

    monkeypatch.setattr("services.paper2code.complete_json_with_override", race_json)
    t1 = paper2code.start_generation_task(
        "doc_race", doc_race, [{"page_num": 1, "text": "Method"}], str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=True,
    )
    t1_worker = paper2code._running[t1["id"]]
    t1_id_holder["id"] = t1["id"]
    await asyncio.sleep(0)  # let T1 enter sleep(10)

    assert paper2code.cancel_active_task("doc_race") is True
    t1_id_holder["t2_started"] = True

    t2 = paper2code.start_generation_task(
        "doc_race", doc_race, [{"page_num": 1, "text": "Method"}], str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=True,
    )
    t2_worker = paper2code._running[t2["id"]]

    # Explicitly inject stale T1 events AND let T1 unwind while T2 is streaming
    paper2code._emit_event("doc_race", {"type": "cancelled", "task_id": t1["id"], "kind": "paper2code_generate", "stage": "cancelled", "status": "cancelled"})
    t2_gate.set()

    race_events = [ev async for ev in paper2code.subscribe_events("doc_race")]
    await asyncio.gather(t1_worker, t2_worker, return_exceptions=True)

    assert race_events[-1]["type"] == "complete"
    assert race_events[-1]["task_id"] == t2["id"]
    assert not any(ev.get("task_id") == t1["id"] and ev.get("type") == "cancelled" for ev in race_events)
    proj_race = db.db_get_paper2code_project("doc_race")
    assert proj_race["status"] == "ready"
    assert proj_race["overview_summary"] == "T2 ok"
    assert t1["id"] not in paper2code._running
    assert t2["id"] not in paper2code._running


@pytest.mark.asyncio
async def test_regeneration_and_full_example_clear_stale_state_and_comments(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "stale_clear.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_regen", filename="paper.pdf")
    doc = db.db_get_document("doc_regen")
    pages = [{"page_num": 1, "text": "Method\nAlgorithm 1"}]

    # Seed existing project with old full example + full_example comments
    db.db_upsert_paper2code_project(
        "doc_regen",
        status="ready",
        full_example_code="old_full_example()",
        full_example_user_code="user_edited_full_example()",
        full_example_verification={"status": "verified", "summary": "Old summary", "notes": []},
        full_example_language="python",
    )
    old_concepts = db.db_replace_paper2code_concepts(
        "doc_regen",
        [{"title": "Old Concept", "original_code": "old = 1"}],
    )
    db.db_create_paper2code_comment("doc_regen", "concept", old_concepts[0]["id"], 1, 1, "old concept cmt")
    db.db_create_paper2code_comment("doc_regen", "full_example", None, 1, 1, "stale full_example cmt")

    async def fake_regen_json(sys_p, user_p, **kw):
        label = kw.get("usage_label")
        if label == "paper2code_generate":
            return {
                "overview_summary": "New overview",
                "language": "python",
                "framework": "",
                "concepts": [{"title": "New Concept", "summary": "fresh", "code": "x = 10\ny = 20", "key_lines": [1]}],
            }
        if label == "paper2code_verify":
            return {"summary": "Verified new", "concepts": [{"index": 0, "status": "verified", "notes": []}]}
        if label == "paper2code_full_example":
            return {"language": "python", "code": "def run():\n    return 20\n"}
        if label == "paper2code_verify_full_example":
            return {"status": "verified", "summary": "Runnable OK", "notes": []}
        return {}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_regen_json)

    # 1. Full project regeneration resets all full_example_* fields & clears full_example comments
    gen_task = paper2code.start_generation_task(
        "doc_regen", doc, pages, str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=True,
    )
    await asyncio.gather(paper2code._running[gen_task["id"]], return_exceptions=True)

    proj_after_regen = db.db_get_paper2code_project("doc_regen")
    assert proj_after_regen["status"] == "ready"
    assert proj_after_regen["full_example_code"] is None
    assert proj_after_regen["full_example_user_code"] is None
    assert proj_after_regen["full_example_verification"] is None
    assert proj_after_regen["full_example_language"] is None
    assert db.db_list_paper2code_comments("doc_regen") == []

    # 2. Add a concept comment and a full_example comment after first full-example, then regenerate full-example
    new_concepts = db.db_list_paper2code_concepts("doc_regen")
    db.db_create_paper2code_comment("doc_regen", "concept", new_concepts[0]["id"], 1, 1, "keep concept comment")
    db.db_upsert_paper2code_project("doc_regen", full_example_code="v1()")
    db.db_create_paper2code_comment("doc_regen", "full_example", None, 1, 1, "overwrite me")

    fe_task = paper2code.start_full_example_task(
        "doc_regen", doc, pages,
        provider="openai", model="gpt-6.2-astra", effort="low", include_user_edits=False,
    )
    await asyncio.gather(paper2code._running[fe_task["id"]], return_exceptions=True)

    comments_after_fe = db.db_list_paper2code_comments("doc_regen")
    assert [c["target_type"] for c in comments_after_fe] == ["concept"]
    assert db.db_get_paper2code_project("doc_regen")["full_example_code"] == "def run():\n    return 20\n"


@pytest.mark.asyncio
async def test_worker_failures_preserve_classified_error_codes_and_lab_eligibility_binds_owner(tmp_path, monkeypatch):
    import httpx
    from services import lab_context

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "err_cls.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, "doc_err", username="alice", filename="paper.pdf")
    doc = db.db_get_document("doc_err")
    pages = [{"page_num": 1, "text": "Algorithm 1: x = x + 1"}]

    # 1. Timeout error classifies to "timeout" across generation, full_example, and eligibility
    async def fail_timeout(*a, **kw):
        raise httpx.ReadTimeout("read timed out")

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fail_timeout)
    t_gen = paper2code.start_generation_task(
        "doc_err", doc, pages, str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=True,
    )
    gen_worker = paper2code._running[t_gen["id"]]
    events_gen = [ev async for ev in paper2code.subscribe_events("doc_err")]
    await asyncio.gather(gen_worker, return_exceptions=True)
    assert document_tasks.get_task(t_gen["id"])["last_error_code"] == "timeout"
    assert events_gen[-1]["type"] == "failed"
    assert events_gen[-1]["error_code"] == "timeout"
    assert db.db_get_paper2code_project("doc_err")["error"] == "timeout"

    # Seed concepts so full_example can run, then fail with HTTP 429 -> rate_limited
    db.db_replace_paper2code_concepts("doc_err", [{"title": "C1", "original_code": "x = 1"}])
    db.db_upsert_paper2code_project("doc_err", status="ready", error=None)

    class Http429Error(RuntimeError):
        status_code = 429

    async def fail_429(*a, **kw):
        raise Http429Error("too many requests")

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fail_429)
    t_fe = paper2code.start_full_example_task(
        "doc_err", doc, pages,
        provider="openai", model="gpt-6.2-astra", effort="low", include_user_edits=False,
    )
    fe_worker = paper2code._running[t_fe["id"]]
    events_fe = [ev async for ev in paper2code.subscribe_events("doc_err")]
    await asyncio.gather(fe_worker, return_exceptions=True)
    assert document_tasks.get_task(t_fe["id"])["last_error_code"] == "rate_limited"
    assert events_fe[-1]["error_code"] == "rate_limited"
    assert db.db_get_paper2code_project("doc_err")["error"] == "rate_limited"

    # 2. Background start_eligibility_task binds lab_context.identity from document["username"] when unset
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    seen_identities = []

    def fake_selection():
        ident = lab_context.identity.get()
        if not ident:
            raise RuntimeError("Lab inference requires an explicit user identity.")
        seen_identities.append(ident)
        return {"id": "srv1", "provider": "openai", "model": "lab-model"}

    monkeypatch.setattr("services.lab.selection", fake_selection)

    async def ok_elig(*a, **kw):
        seen_identities.append(("worker", lab_context.identity.get()))
        return {
            "eligible": True, "domain_category": "cs_sw",
            "reason": "OK", "suggested_language": "python", "suggested_framework": "",
        }

    monkeypatch.setattr("services.paper2code.complete_json_with_override", ok_elig)
    unset_tok = lab_context.identity.set(None)
    try:
        elig_task = paper2code.start_eligibility_task("doc_err", doc, pages, str(tmp_path / "paper.pdf"))
        assert lab_context.identity.get() is None  # Caller context restored cleanly
        await asyncio.gather(paper2code._running[elig_task["id"]], return_exceptions=True)
        assert "alice" in seen_identities
        assert ("worker", "alice") in seen_identities
        assert db.db_get_paper2code_eligibility("doc_err")["status"] == "ready"
    finally:
        lab_context.identity.reset(unset_tok)


async def _generate_two_concepts(tmp_path, monkeypatch, doc_id, verify):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / f"{doc_id}.db"))
    db.init_db()
    _seed_user_and_doc(tmp_path, doc_id)

    async def fake_json(*args, **kwargs):
        if kwargs.get("usage_label") == "paper2code_verify":
            return verify()
        return {
            "overview_summary": "Two steps", "language": "python", "framework": "",
            "concepts": [
                {"title": f"Step {i}", "summary": "S", "code": f"def step_{i}(x):\n    return x\n", "key_lines": [1]}
                for i in range(2)
            ],
        }

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_json)
    task = paper2code.start_generation_task(
        doc_id, db.db_get_document(doc_id), [{"page_num": 1, "text": "1. Method\nAlgorithm 1"}], str(tmp_path / "paper.pdf"),
        provider="openai", model="gpt-6.2-astra", effort="low",
        language="python", framework="", repo_url_override=None, force_ai_only=True,
    )
    await paper2code._running[task["id"]]
    return db.db_get_paper2code_project(doc_id), db.db_list_paper2code_concepts(doc_id)


@pytest.mark.asyncio
async def test_a_concept_the_verifier_skipped_is_not_called_verified(tmp_path, monkeypatch):
    _, concepts = await _generate_two_concepts(
        tmp_path, monkeypatch, "doc_skip",
        lambda: {"summary": "One checked", "concepts": [{"index": 0, "status": "verified", "notes": []}]},
    )
    assert [c["verification_status"] for c in concepts] == ["verified", "warning"]
    assert concepts[0]["verification_notes"] == []
    assert concepts[1]["verification_notes"], "the reader has to see why it is not verified"


@pytest.mark.asyncio
async def test_unreadable_verification_keeps_the_generated_code(tmp_path, monkeypatch):
    def broken():
        raise json.JSONDecodeError("Expecting value", "", 0)

    project, concepts = await _generate_two_concepts(tmp_path, monkeypatch, "doc_badjson", broken)
    assert project["status"] == "ready"
    assert [c["verification_status"] for c in concepts] == ["warning", "warning"]
