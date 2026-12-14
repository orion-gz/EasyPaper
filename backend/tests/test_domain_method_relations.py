"""Option B regression & feature tests: 2-axis Domain/Methodology classification,
Bibliographic Coupling, and Cached Batch LLM Pairwise Verification across
Research Graph and Whiteboard.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from services.paper_tags import (
    PAPER_TAG_SCHEMA_VERSION,
    build_paper_tag_prompt,
    extract_paper_axes,
    match_axis_profiles,
    needs_ai_reclassification,
    normalize_tag_items,
)
from services.reference_parser import (
    count_shared_reference_fingerprints,
    extract_reference_fingerprints,
)
from services.knowledge_graph import (
    compute_bibliographic_coupling_edges,
    verify_relations_for_document,
)


def _v3_tags(*, primary=(), domains=(), subdomains=(), methods=(), specific_methods=(), source="ai"):
    items = []
    for name in primary:
        items.append({"name": name, "role": "primary_topic", "confidence": 0.92, "evidence": "fixture"})
    for name in domains:
        items.append({"name": name, "role": "domain", "confidence": 0.92, "evidence": "fixture"})
    for name in subdomains:
        items.append({"name": name, "role": "subdomain", "confidence": 0.92, "evidence": "fixture"})
    for name in methods:
        items.append({"name": name, "role": "method", "confidence": 0.92, "evidence": "fixture"})
    for name in specific_methods:
        items.append({"name": name, "role": "specific_method", "confidence": 0.92, "evidence": "fixture"})
    return normalize_tag_items(items, source=source)


def test_v3_taxonomy_prompt_and_open_phrase_validation():
    prompt = build_paper_tag_prompt("Auto-Encoding Variational Bayes", "We introduce stochastic variational inference.")
    assert "Efficient Inference" in prompt
    assert "Variational Inference" in prompt
    assert "LLM-as-a-Judge" in prompt

    tags = normalize_tag_items([
        {"name": "Probabilistic Generative Models", "role": "primary_topic", "confidence": 0.95},
        {"name": "Probabilistic & Generative Modeling", "role": "domain", "confidence": 0.95},
        {"name": "Deep Generative Modeling", "role": "subdomain", "confidence": 0.9},
        {"name": "Efficient Inference", "role": "subdomain", "confidence": 0.9},  # blocklisted filler
        {"name": "Variational Inference", "role": "method", "confidence": 0.95},
        {"name": "Reparameterization Trick", "role": "specific_method", "confidence": 0.9},
        {"name": "Deep Learning", "role": "specific_method", "confidence": 0.9},  # blocklisted filler
    ])
    assert tags["version"] == PAPER_TAG_SCHEMA_VERSION == 3
    assert [x["name"] for x in tags["subdomains"]] == ["Deep Generative Modeling"]
    assert [x["name"] for x in tags["specific_methods"]] == ["Reparameterization Trick"]

    # Legacy v2 AI tags are flagged for automatic upgrade to v3; user edits remain protected
    v2_ai = {"paper_tags": {"version": 2, "source": "ai", "primary_topics": [{"name": "Efficient Inference"}]}}
    v2_user = {"paper_tags": {"version": 2, "source": "user", "user_edited": True, "primary_topics": [{"name": "Efficient Inference"}]}}
    assert needs_ai_reclassification(v2_ai) is True
    assert needs_ai_reclassification(v2_user) is False


def test_vae_and_jev_as_a_judge_are_never_linked_even_with_shared_v2_efficient_inference(test_client, isolated_dirs):
    """Core user regression: VAE and Jev-as-a-Judge sharing legacy 'Efficient Inference' MUST NOT link."""
    db = isolated_dirs["db"]
    now = datetime.now(timezone.utc).isoformat()

    # Simulate legacy v2 metadata where BOTH papers got squeezed into primary_topic="Efficient Inference"
    vae_meta = {
        "title": "Auto-Encoding Variational Bayes (VAE)",
        "summary": "Stochastic gradient variational inference optimizing ELBO for continuous latent variable generative models.",
        "categories": ["Efficient Inference", "Probabilistic & Generative Modeling"],
        "paper_tags": {
            "version": 2,
            "source": "ai",
            "primary_topics": [{"name": "Efficient Inference", "confidence": 0.85}],
            "domains": [{"name": "Computer Vision", "confidence": 0.7}],
            "methods": [{"name": "Self-Supervised Learning", "confidence": 0.7}],
        },
        "graph_synced_at": now,
    }
    judge_meta = {
        "title": "Jev-as-a-Judge: Efficient Inference for LLM Evaluation",
        "summary": "Efficient judge inference protocol evaluating LLM response quality with calibrated pairwise rubrics.",
        "categories": ["Efficient Inference", "LLM Applications"],
        "paper_tags": {
            "version": 2,
            "source": "ai",
            "primary_topics": [{"name": "Efficient Inference", "confidence": 0.88}],
            "domains": [{"name": "LLM Applications", "confidence": 0.9}],
            "methods": [{"name": "Prompt Optimization", "confidence": 0.8}],
        },
        "graph_synced_at": now,
    }
    db.db_save_document("doc_vae", "testuser", "vae.pdf", "/x/vae.pdf", 12, vae_meta)
    db.db_save_document("doc_judge", "testuser", "judge.pdf", "/x/judge.pdf", 14, judge_meta)

    # 1. Research Graph MUST emit zero paper-to-paper edges between VAE and Jev-as-a-Judge
    graph = test_client.get("/api/library/graph").json()
    p2p_edges = [
        e for e in graph["edges"]
        if str(e["source"]).startswith("paper:") and str(e["target"]).startswith("paper:")
    ]
    assert p2p_edges == []

    # 2. Whiteboard seed discovery MUST NOT link VAE and Jev-as-a-Judge
    cand_vae = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_vae", "max_papers": 8, "language": "ko"},
    ).json()
    assert cand_vae["seed_related"]["related_papers"] == []

    cand_judge = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_judge", "max_papers": 8, "language": "ko"},
    ).json()
    assert cand_judge["seed_related"]["related_papers"] == []

    # 3. Whiteboard suggested-links MUST NOT link them either
    sug = test_client.post(
        "/api/whiteboards/suggested-links",
        json={"doc_ids": ["doc_vae", "doc_judge"]},
    ).json()
    assert sug["links"] == []


def test_domain_and_methodology_axes_separate_cleanly_in_graph_and_whiteboard(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    now = datetime.now(timezone.utc).isoformat()

    # Anchor: VAE (Domain=Probabilistic & Generative Modeling + Deep Generative Image Modeling; Method=Variational Inference)
    db.db_save_document("doc_vae", "testuser", "vae.pdf", "/x/vae.pdf", 12, {
        "title": "Auto-Encoding Variational Bayes",
        "paper_tags": _v3_tags(
            primary=("Probabilistic Generative Models",),
            domains=("Probabilistic & Generative Modeling",),
            subdomains=("Deep Generative Image Modeling",),
            methods=("Variational Inference", "Latent Variable Modeling"),
            specific_methods=("Reparameterization Trick", "ELBO Optimization"),
        ),
        "graph_synced_at": now,
    })
    # Core peer (BOTH domain & method): Beta-VAE
    db.db_save_document("doc_bvae", "testuser", "bvae.pdf", "/x/bvae.pdf", 11, {
        "title": "beta-VAE: Learning Basic Visual Concepts with a Constrained Variational Framework",
        "paper_tags": _v3_tags(
            primary=("Probabilistic Generative Models",),
            domains=("Probabilistic & Generative Modeling",),
            subdomains=("Deep Generative Image Modeling",),
            methods=("Variational Inference", "Latent Variable Modeling"),
            specific_methods=("ELBO Optimization",),
        ),
        "graph_synced_at": now,
    })
    # Same domain, DIFFERENT method: DDPM Diffusion
    db.db_save_document("doc_ddpm", "testuser", "ddpm.pdf", "/x/ddpm.pdf", 15, {
        "title": "Denoising Diffusion Probabilistic Models",
        "paper_tags": _v3_tags(
            primary=("Diffusion Models",),
            domains=("Probabilistic & Generative Modeling",),
            subdomains=("Deep Generative Image Modeling",),
            methods=("Diffusion & Flow Matching",),
            specific_methods=("Score Matching Denoising",),
        ),
        "graph_synced_at": now,
    })
    # DIFFERENT domain, SAME method: Variational Bayesian Neural Net for Clinical Diagnosis
    db.db_save_document("doc_bio_vi", "testuser", "biovi.pdf", "/x/biovi.pdf", 10, {
        "title": "Variational Uncertainty Quantification for Clinical Radiology",
        "paper_tags": _v3_tags(
            primary=("Other",),
            domains=("Biomedical & Healthcare AI",),
            subdomains=("Clinical Radiology Uncertainty",),
            methods=("Variational Inference",),
            specific_methods=("Mean-Field Posterior Approximation",),
        ),
        "graph_synced_at": now,
    })
    # Unrelated: Jev-as-a-Judge
    db.db_save_document("doc_judge", "testuser", "judge.pdf", "/x/judge.pdf", 13, {
        "title": "Jev-as-a-Judge: Calibrated Automated LLM Evaluation",
        "paper_tags": _v3_tags(
            primary=("LLM-as-a-Judge & Evaluation",),
            domains=("LLM Evaluation & Alignment",),
            subdomains=("Automated LLM Response Evaluation",),
            methods=("LLM-as-a-Judge",),
            specific_methods=("Pairwise Rubric Calibration",),
        ),
        "graph_synced_at": now,
    })

    # --- Research Graph verification ---
    graph = test_client.get("/api/library/graph").json()
    edges = graph["edges"]
    assert not any(e["type"] == "category" for e in edges)

    def _edge_types_between(a: str, b: str) -> set[str]:
        pair = {f"paper:{a}", f"paper:{b}"}
        return {e["type"] for e in edges if {e["source"], e["target"]} == pair}

    assert _edge_types_between("doc_vae", "doc_bvae") == {"same_domain", "same_method"}
    assert _edge_types_between("doc_vae", "doc_ddpm") == {"same_domain"}
    assert _edge_types_between("doc_vae", "doc_bio_vi") == {"same_method"}
    assert _edge_types_between("doc_vae", "doc_judge") == set()

    # --- Whiteboard Seed Discovery & Relation Mode Filtering ---
    cand_all = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_vae", "relation_mode": "all", "language": "ko"},
    ).json()["seed_related"]

    by_id = {item["doc_id"]: item for item in cand_all["related_papers"]}
    assert set(by_id.keys()) == {"doc_bvae", "doc_ddpm", "doc_bio_vi"}
    assert "doc_judge" not in by_id
    assert by_id["doc_bvae"]["match_axis"] == "both"
    assert by_id["doc_ddpm"]["match_axis"] == "domain"
    assert by_id["doc_bio_vi"]["match_axis"] == "method"
    assert cand_all["axis_counts"] == {"all": 3, "both": 1, "domain": 2, "method": 2, "lineage": 0}

    # Filter strictly by Domain
    cand_dom = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_vae", "relation_mode": "domain", "language": "ko"},
    ).json()["seed_related"]
    assert {item["doc_id"] for item in cand_dom["related_papers"]} == {"doc_bvae", "doc_ddpm"}

    # Filter strictly by Methodology
    cand_meth = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_vae", "relation_mode": "method", "language": "ko"},
    ).json()["seed_related"]
    assert {item["doc_id"] for item in cand_meth["related_papers"]} == {"doc_bvae", "doc_bio_vi"}

    # Filter strictly by Both (Core peers)
    cand_both = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_vae", "relation_mode": "both", "language": "ko"},
    ).json()["seed_related"]
    assert [item["doc_id"] for item in cand_both["related_papers"]] == ["doc_bvae"]


def test_bibliographic_coupling_links_shared_reference_lineage_without_llm(test_client, isolated_dirs):
    pages_a = [{
        "page_num": 1,
        "text": (
            "References\n"
            "[1] Kingma, D., Welling, M. Auto-Encoding Variational Bayes. arXiv:1312.6114, 2013.\n"
            "[2] Rezende, D. Stochastic Backpropagation. DOI: 10.5555/3044805.3045035, 2014.\n"
            "[3] Higgins, I. Beta-VAE Disentangled Visual Concepts. 2017.\n"
        ),
    }]
    pages_b = [{
        "page_num": 1,
        "text": (
            "References\n"
            "[1] D. P. Kingma and M. Welling. Auto-Encoding Variational Bayes. arXiv:1312.6114v10, 2014.\n"
            "[2] Rezende et al. Stochastic Backpropagation. doi:10.5555/3044805.3045035, 2014.\n"
            "[3] Burgess, C. Understanding Disentangling in Beta-VAE. 2018.\n"
        ),
    }]
    pages_c = [{
        "page_num": 1,
        "text": (
            "References\n"
            "[1] Zheng, L. Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena. arXiv:2306.05685, 2023.\n"
            "[2] Chiang, W. Chatbot Arena Elo Rating Platform. arXiv:2403.04132, 2024.\n"
        ),
    }]
    fps_a = extract_reference_fingerprints(pages_a)
    fps_b = extract_reference_fingerprints(pages_b)
    fps_c = extract_reference_fingerprints(pages_c)

    cnt_ab, _ = count_shared_reference_fingerprints(fps_a, fps_b)
    cnt_ac, _ = count_shared_reference_fingerprints(fps_a, fps_c)
    assert cnt_ab == 2
    assert cnt_ac == 0

    db = isolated_dirs["db"]
    now = datetime.now(timezone.utc).isoformat()
    db.db_save_document("doc_bib_a", "testuser", "ba.pdf", "/x/ba.pdf", 10, {
        "title": "Latent Posterior Study A", "ref_fingerprints": fps_a, "graph_synced_at": now,
    })
    db.db_save_document("doc_bib_b", "testuser", "bb.pdf", "/x/bb.pdf", 10, {
        "title": "Hierarchical Generative Study B", "ref_fingerprints": fps_b, "graph_synced_at": now,
    })
    db.db_save_document("doc_bib_c", "testuser", "bc.pdf", "/x/bc.pdf", 10, {
        "title": "Arena Judge Benchmark C", "ref_fingerprints": fps_c, "graph_synced_at": now,
    })

    graph = test_client.get("/api/library/graph").json()
    bib_edges = [e for e in graph["edges"] if e["type"] == "bib_coupling"]
    assert len(bib_edges) == 1
    assert {bib_edges[0]["source"], bib_edges[0]["target"]} == {"paper:doc_bib_a", "paper:doc_bib_b"}
    assert bib_edges[0]["shared_ref_count"] == 2

    cand = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_bib_a", "relation_mode": "lineage", "language": "ko"},
    ).json()["seed_related"]
    assert [item["doc_id"] for item in cand["related_papers"]] == ["doc_bib_b"]
    assert cand["related_papers"][0]["source"] == "bib_coupling"
    assert cand["related_papers"][0]["shared_ref_count"] == 2


@pytest.mark.asyncio
async def test_batch_llm_verification_caches_positive_and_suppresses_false_positives(
    test_client, isolated_dirs, monkeypatch
):
    from services import llm_client

    db = isolated_dirs["db"]
    now = datetime.now(timezone.utc).isoformat()
    db.db_save_document("doc_v_anchor", "testuser", "a.pdf", "/x/a.pdf", 10, {
        "title": "Auto-Encoding Variational Bayes",
        "summary": "Amortized posterior estimation with reparameterized Gaussian latent variables.",
        "paper_tags": _v3_tags(
            primary=("Probabilistic Generative Models",),
            domains=("Probabilistic & Generative Modeling",),
            subdomains=("Latent Generative Modeling",),
            methods=("Variational Inference",),
        ),
        "graph_synced_at": now,
    })
    # Different vocabulary on surface, but LLM verifies it shares both domain & method
    db.db_save_document("doc_v_peer", "testuser", "p.pdf", "/x/p.pdf", 10, {
        "title": "Stochastic Backpropagation in Deep Directed Graphical Models",
        "summary": "Gradient estimator through recognition networks for deep latent Gaussian models.",
        "graph_synced_at": now,
    })
    # Superficially noisy candidate (even if it shares a concept/word!) that LLM rejects as axis="none"
    db.db_save_document("doc_v_noise", "testuser", "n.pdf", "/x/n.pdf", 10, {
        "title": "Jev-as-a-Judge Latent Rubric Calibration",
        "summary": "Amortized judge rubric calibration for evaluating LLM outputs.",
        "paper_tags": _v3_tags(
            primary=("LLM-as-a-Judge & Evaluation",),
            domains=("Probabilistic & Generative Modeling",),  # deliberately noisy tag to prove LLM rejection overrides it!
            subdomains=("Latent Generative Modeling",),
            methods=("LLM-as-a-Judge",),
        ),
        "graph_synced_at": now,
    })

    calls = []

    async def fake_verify(anchor, candidates, session_id=None):
        calls.append((anchor["doc_id"], [c["doc_id"] for c in candidates]))
        return [
            {
                "doc_id": "doc_v_peer",
                "same_domain": True,
                "same_method": True,
                "axis": "both",
                "relation": "compares",
                "shared_domain": "Deep Latent Generative Models",
                "shared_method": "Amortized Variational Inference",
                "confidence": 0.93,
                "reason": "Both introduce reparameterized gradient estimators for amortized variational inference in deep latent models.",
            },
            {
                "doc_id": "doc_v_noise",
                "same_domain": False,
                "same_method": False,
                "axis": "none",
                "relation": "none",
                "shared_domain": "",
                "shared_method": "",
                "confidence": 0.96,
                "reason": "LLM response judging and variational generative modeling address unrelated problems and methods.",
            },
        ]

    monkeypatch.setattr(llm_client, "verify_paper_relations", fake_verify)

    saved = await verify_relations_for_document("doc_v_anchor", "testuser")
    assert len(saved) == 2
    assert len(calls) == 1

    # Second call with force=False MUST hit DB cache and make ZERO additional LLM calls!
    saved_again = await verify_relations_for_document("doc_v_anchor", "testuser", force=False)
    assert saved_again == []
    assert len(calls) == 1

    # Research Graph MUST emit verified same_domain + same_method for peer,
    # ZERO edges for noise (despite noisy tags!), and NEVER leak raw verified_relation edge_type.
    graph = test_client.get("/api/library/graph").json()
    edges = graph["edges"]
    assert not any(e["type"] == "verified_relation" for e in edges)

    peer_edges = [e for e in edges if {e["source"], e["target"]} == {"paper:doc_v_anchor", "paper:doc_v_peer"}]
    assert {e["type"] for e in peer_edges} == {"same_domain", "same_method"}
    assert all(e["verified"] is True for e in peer_edges)

    noise_edges = [e for e in edges if {e["source"], e["target"]} == {"paper:doc_v_anchor", "paper:doc_v_noise"}]
    assert noise_edges == []

    # Whiteboard seed discovery MUST return peer as verified/both and exclude noise completely
    cand = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_v_anchor", "language": "ko"},
    ).json()["seed_related"]
    assert [r["doc_id"] for r in cand["related_papers"]] == ["doc_v_peer"]
    assert cand["related_papers"][0]["verified"] is True
    assert cand["related_papers"][0]["match_axis"] == "both"

    # User dismissing an auto same_domain/same_method edge suppresses it in BOTH Graph & Whiteboard
    dis = test_client.post(
        "/api/library/graph/suggestions/respond",
        json={"source_doc_id": "doc_v_anchor", "target_doc_id": "doc_v_peer", "action": "dismiss"},
    )
    assert dis.status_code == 200
    graph_after = test_client.get("/api/library/graph").json()
    assert not any(
        {e["source"], e["target"]} == {"paper:doc_v_anchor", "paper:doc_v_peer"}
        for e in graph_after["edges"]
    )
    cand_after = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_v_anchor", "language": "ko"},
    ).json()["seed_related"]
    assert cand_after["related_papers"] == []


@pytest.mark.asyncio
async def test_classify_paper_tags_keeps_non_ml_domain_method_when_primary_topic_omitted(monkeypatch):
    from services import llm_client

    async def fake_llm(prompt, **kwargs):
        return [
            {"name": "Biomedical & Healthcare AI", "role": "domain", "confidence": 0.94, "evidence": "clinical genomics"},
            {"name": "Prime Editing Hemoglobin Repair", "role": "subdomain", "confidence": 0.91, "evidence": "beta-globin"},
            {"name": "pegRNA Guide Optimization", "role": "specific_method", "confidence": 0.89, "evidence": "pegRNA"},
        ]

    monkeypatch.setattr(llm_client, "_llm_json_array_with_retry", fake_llm)
    tags = await llm_client.classify_paper_tags("Prime Editing Study", "Clinical beta-globin repair via pegRNA.")
    assert tags
    assert tags["primary_topics"][0]["name"] == "Other"
    assert tags["domains"][0]["name"] == "Biomedical & Healthcare AI"
    assert tags["subdomains"][0]["name"] == "Prime Editing Hemoglobin Repair"
    assert tags["specific_methods"][0]["name"] == "pegRNA Guide Optimization"


def test_seed_auto_build_prompt_reflects_relation_mode_and_axis_counts_match_list(test_client, isolated_dirs, monkeypatch):
    from services import llm_client

    db = isolated_dirs["db"]
    now = datetime.now(timezone.utc).isoformat()
    db.db_save_document("doc_rm_seed", "testuser", "s.pdf", "/x/s.pdf", 10, {
        "title": "Anchor VAE",
        "paper_tags": _v3_tags(
            domains=("Probabilistic & Generative Modeling",),
            subdomains=("Deep Generative Image Modeling",),
            methods=("Variational Inference",),
        ),
        "graph_synced_at": now,
    })
    db.db_save_document("doc_rm_meth", "testuser", "m.pdf", "/x/m.pdf", 10, {
        "title": "Clinical Variational Inference",
        "paper_tags": _v3_tags(
            domains=("Biomedical & Healthcare AI",),
            subdomains=("Clinical Uncertainty",),
            methods=("Variational Inference",),
        ),
        "graph_synced_at": now,
    })
    db.db_save_document("doc_rm_dom", "testuser", "d.pdf", "/x/d.pdf", 10, {
        "title": "Image Diffusion",
        "paper_tags": _v3_tags(
            domains=("Probabilistic & Generative Modeling",),
            subdomains=("Deep Generative Image Modeling",),
            methods=("Diffusion & Flow Matching",),
        ),
        "graph_synced_at": now,
    })

    # Verify axis_counts == actual filterable counts in returned list
    cand = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_rm_seed", "relation_mode": "all", "language": "ko"},
    ).json()["seed_related"]
    items = cand["related_papers"]
    assert cand["axis_counts"]["all"] == len(items) == 2
    assert cand["axis_counts"]["domain"] == sum(1 for x in items if "domain" in x["matched_axes"]) == 1
    assert cand["axis_counts"]["method"] == sum(1 for x in items if "method" in x["matched_axes"]) == 1

    # Verify relation_mode="method" selects ONLY method peer and propagates focus into LLM prompt
    captured_prompts = []

    async def fake_stream(system_prompt, history_messages, session_id=None, page_image_b64=None, **_kwargs):
        captured_prompts.append(system_prompt)
        yield json.dumps({"op": "create_zone", "zone_id": "z1", "title": "1. 기준 논문", "color": "blue"}) + "\n"
        yield json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_rm_seed"}) + "\n"
        yield json.dumps({"op": "create_zone", "zone_id": "z2", "title": "2. 같은 방법론", "color": "amber"}) + "\n"
        yield json.dumps({"op": "add_paper", "zone_id": "z2", "doc_id": "doc_rm_meth"}) + "\n"

    monkeypatch.setattr(llm_client, "stream_chat", fake_stream)
    res = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "seed", "seed_doc_id": "doc_rm_seed", "relation_mode": "method", "max_papers": 5, "language": "ko"},
    )
    assert res.status_code == 200
    assert captured_prompts
    assert "ACTIVE FOCUS AXIS = SAME METHODOLOGY" in captured_prompts[0]
    assert "doc_rm_meth" in captured_prompts[0]
    assert "doc_rm_dom" not in captured_prompts[0]

