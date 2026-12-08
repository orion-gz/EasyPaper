import fitz
import httpx
import pytest

from services import paper2code_github as gh


def test_sanitize_github_repo_url_rejects_non_repo_and_non_github():
    assert gh.sanitize_github_repo_url("https://github.com/facebookresearch/llama.git") == (
        "facebookresearch", "llama", "https://github.com/facebookresearch/llama"
    )
    assert gh.sanitize_github_repo_url("http://github.com/org/repo/") == (
        "org", "repo", "https://github.com/org/repo"
    )
    assert gh.sanitize_github_repo_url("https://github.com/org/repo/blob/main/model.py") == (
        "org", "repo", "https://github.com/org/repo"
    )
    assert gh.sanitize_github_repo_url("https://github.com/topics/pytorch") is None
    assert gh.sanitize_github_repo_url("https://github.com/search?q=llama") is None
    assert gh.sanitize_github_repo_url("https://github.com/orgs/openai/repositories") is None
    assert gh.sanitize_github_repo_url("https://github.com/settings/tokens") is None
    assert gh.sanitize_github_repo_url("http://127.0.0.1:8000/org/repo") is None
    assert gh.sanitize_github_repo_url("https://evil.example/github.com/a/b") is None
    assert gh.sanitize_github_repo_url("https://user@github.com/a/b") is None
    assert gh.sanitize_github_repo_url("https://github.com:8443/a/b") is None
    assert gh.sanitize_github_repo_url("https://github.com/only-owner") is None
    assert gh.sanitize_github_repo_url("https://github.com/org/.git") is None
    assert gh.sanitize_github_repo_url("") is None


def test_references_only_github_links_are_excluded_review_focus():
    # Review Focus #1: References-section links (PyTorch/ResNet baselines) must not be returned as official repo candidates.
    pages = [
        {"page_num": 1, "text": "Abstract\nWe propose FlashAttn.\n1. Introduction\nFast attention."},
        {"page_num": 8, "text": "References\n[1] He et al. https://github.com/KaimingHe/deep-residual-networks\n[2] https://github.com/pytorch/pytorch"},
    ]
    assert gh.extract_pdf_github_candidates(pages) == []


def test_references_mid_page_and_annotations_excluded(tmp_path):
    pdf_file = tmp_path / "midref.pdf"
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "1. Method\nOur code is at https://github.com/my-lab/method-repo.")
    p2 = doc.new_page()
    p2.insert_text((72, 72), "5. Conclusion\nWe summarize our approach.")
    p2.insert_text((72, 160), "7. References")
    ref_line_rect = fitz.Rect(72, 185, 350, 205)
    p2.insert_text((72, 200), "[1] Baseline https://github.com/baseline/cited-repo")
    p2.insert_link({"kind": fitz.LINK_URI, "from": ref_line_rect, "uri": "https://github.com/baseline/cited-annot"})
    p3 = doc.new_page()
    p3.insert_text((72, 72), "[2] Another ref")
    p3.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(72, 60, 300, 80), "uri": "https://github.com/baseline/page3-annot"})
    doc.save(str(pdf_file))
    doc.close()

    pages = [
        {"page_num": 1, "text": "1. Method\nOur code is at https://github.com/my-lab/method-repo."},
        {"page_num": 2, "text": "5. Conclusion\nWe summarize our approach.\n7. References\n[1] Baseline https://github.com/baseline/cited-repo"},
        {"page_num": 3, "text": "[2] Another ref"},
    ]
    candidates = gh.extract_pdf_github_candidates(pages, pdf_path=str(pdf_file))
    urls = {c["url"] for c in candidates}
    assert urls == {"https://github.com/my-lab/method-repo"}


def test_front_matter_github_link_is_prioritized(tmp_path):
    pages = [
        {"page_num": 1, "text": "Abstract\nCode is available at https://github.com/my-lab/cool-paper."},
        {"page_num": 4, "text": "3. Experiments\nEvaluated using https://github.com/some-tool/eval-helper and https://github.com/my-lab/cool-paper."},
        {"page_num": 6, "text": "References\n[1] https://github.com/other/baseline"},
    ]
    candidates = gh.extract_pdf_github_candidates(pages)
    assert len(candidates) == 2
    assert candidates[0]["url"] == "https://github.com/my-lab/cool-paper"
    assert candidates[0]["source"] == "front_matter"
    assert candidates[0]["priority"] > candidates[1]["priority"]
    assert candidates[1]["url"] == "https://github.com/some-tool/eval-helper"
    assert candidates[1]["source"] == "body"

    # Also verifies PDF URI link annotations (when URL is only in hyperlink target, not plain text)
    pdf_file = tmp_path / "annot.pdf"
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "Official implementation link here")
    p1.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(72, 60, 260, 85), "uri": "https://github.com/my-lab/annot-only"})
    doc.save(str(pdf_file))
    doc.close()

    annot_candidates = gh.extract_pdf_github_candidates(
        [{"page_num": 1, "text": "Official implementation link here"}],
        pdf_path=str(pdf_file),
    )
    assert len(annot_candidates) == 1
    assert annot_candidates[0]["url"] == "https://github.com/my-lab/annot-only"
    assert annot_candidates[0]["source"] == "annotation"


@pytest.mark.asyncio
async def test_private_repo_is_rejected_and_raw_fetch_never_sends_token(monkeypatch):
    sent_headers = []

    class FakeResp:
        def __init__(self, status_code, data=None, text=""):
            self.status_code = status_code
            self._data = data
            self.text = text
            self.content = text.encode("utf-8")

        def json(self):
            return self._data

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            sent_headers.append((url, dict(headers or {})))
            if url.endswith("/repos/org/secret"):
                return FakeResp(200, {"private": True, "default_branch": "main"})
            if "raw.githubusercontent.com" in url:
                return FakeResp(200, text="def core():\n    return 1\n")
            return FakeResp(404)

    monkeypatch.setattr(gh, "get_github_token", lambda: "ghp_secret_token")
    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: FakeClient())

    with pytest.raises(gh.PrivateRepoError):
        await gh.fetch_repo_metadata_and_tree("org", "secret")

    api_calls = [h for u, h in sent_headers if "api.github.com" in u]
    assert api_calls and api_calls[0].get("Authorization") == "Bearer ghp_secret_token"

    files = await gh.fetch_raw_repo_files("org", "pub", "main", ["src/core.py"])
    assert "src/core.py" in files
    raw_calls = [h for u, h in sent_headers if "raw.githubusercontent.com" in u]
    assert raw_calls and "Authorization" not in raw_calls[0]


@pytest.mark.asyncio
async def test_fetch_repo_metadata_and_tree_filters_excludes_and_caps(monkeypatch):
    sent_headers = []

    tree_items = [
        {"path": "src/model.py", "type": "blob"},
        {"path": "src/kernels.cu", "type": "blob"},
        {"path": "scripts/train.R", "type": "blob"},
        {"path": "config/default.yaml", "type": "blob"},
        {"path": "tests/test_model.py", "type": "blob"},
        {"path": "docs/guide.py", "type": "blob"},
        {"path": "assets/logo.png", "type": "blob"},
        {"path": "images/fig1.png", "type": "blob"},
        {"path": "node_modules/pkg/index.js", "type": "blob"},
        {"path": "pnpm-lock.yaml", "type": "blob"},
        {"path": "Cargo.lock", "type": "blob"},
        {"path": "weights.pt", "type": "blob"},
        {"path": "src", "type": "tree"},
    ] + [{"path": f"extra/mod_{i:03d}.py", "type": "blob"} for i in range(350)]

    huge_readme = "A" * (120 * 1024)

    class FakeResp:
        def __init__(self, status_code, data=None, text=""):
            self.status_code = status_code
            self._data = data
            self.text = text
            self.content = text.encode("utf-8")

        def json(self):
            return self._data

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            sent_headers.append((url, dict(headers or {})))
            if url == "https://api.github.com/repos/org/pub":
                return FakeResp(200, {
                    "private": False,
                    "default_branch": "main",
                    "description": "Public research code",
                    "language": "Python",
                    "stargazers_count": 42,
                })
            if url == "https://api.github.com/repos/org/pub/git/trees/main?recursive=1":
                return FakeResp(200, {"tree": tree_items, "truncated": False})
            if url == "https://raw.githubusercontent.com/org/pub/main/README.md":
                return FakeResp(200, text=huge_readme)
            return FakeResp(404)

    monkeypatch.setattr(gh, "get_github_token", lambda: "ghp_secret_token")
    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: FakeClient())

    result = await gh.fetch_repo_metadata_and_tree("org", "pub")
    assert result["private"] is False
    assert result["default_branch"] == "main"
    assert len(result["tree"]) == 300
    assert "src/model.py" in result["tree"]
    assert "src/kernels.cu" in result["tree"]
    assert "scripts/train.R" in result["tree"]
    assert "config/default.yaml" in result["tree"]
    for forbidden in ("tests/test_model.py", "docs/guide.py", "assets/logo.png", "images/fig1.png",
                      "node_modules/pkg/index.js", "pnpm-lock.yaml", "Cargo.lock", "weights.pt", "src"):
        assert forbidden not in result["tree"]
    assert len(result["readme"].encode("utf-8")) <= 102_400

    raw_calls = [h for u, h in sent_headers if "raw.githubusercontent.com" in u]
    assert raw_calls and "Authorization" not in raw_calls[0]


@pytest.mark.asyncio
async def test_fetch_raw_repo_files_validates_paths_encodes_and_enforces_caps(monkeypatch):
    requested_urls = []

    class FakeResp:
        def __init__(self, status_code, text=""):
            self.status_code = status_code
            self.text = text
            self.content = text.encode("utf-8")

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            requested_urls.append(url)
            if "my%20file%2B1.py" in url:
                return FakeResp(200, text="x" * 80)
            if "second.py" in url:
                return FakeResp(200, text="y" * 80)
            if "third.py" in url:
                return FakeResp(200, text="z" * 80)
            return FakeResp(404)

    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: FakeClient())

    files = await gh.fetch_raw_repo_files(
        "org",
        "repo",
        "main",
        ["../etc/passwd", "/abs/secret.py", "src\\win.py", "dir/my file+1.py", "second.py", "third.py"],
        max_file_bytes=60,
        max_total_bytes=100,
    )
    assert "../etc/passwd" not in files
    assert "/abs/secret.py" not in files
    assert "src\\win.py" not in files
    assert all("etc/passwd" not in u and "/abs/" not in u and "win.py" not in u for u in requested_urls)
    assert any(u.endswith("/org/repo/main/dir/my%20file%2B1.py") for u in requested_urls)
    total_bytes = sum(len(v.encode("utf-8")) for v in files.values())
    assert total_bytes <= 100
    for content in files.values():
        assert len(content.encode("utf-8")) <= 60


@pytest.mark.asyncio
async def test_discover_official_repo_local_only_skips_network(monkeypatch):
    def fail_if_called(**kw):
        raise AssertionError("No HTTP client should be created when allow_external_network=False")

    monkeypatch.setattr(gh.httpx, "AsyncClient", fail_if_called)

    res = await gh.discover_official_repo(
        "FlashAttention",
        [{"page_num": 1, "text": "Code at https://github.com/Dao-AILab/flash-attention"}],
        manual_url="https://github.com/Dao-AILab/flash-attention",
        allow_external_network=False,
    )
    assert res == {"found": False, "reason": "local_only"}


@pytest.mark.asyncio
async def test_discover_official_repo_huggingface_and_github_search_authenticity(monkeypatch):
    sent_headers = []

    class FakeResp:
        def __init__(self, status_code, data=None, text=""):
            self.status_code = status_code
            self._data = data
            self.text = text
            self.content = text.encode("utf-8")

        def json(self):
            return self._data

    # 1. HuggingFace Papers API discovery (must NOT send GitHub token to HuggingFace)
    class FakeHFClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            sent_headers.append((url, dict(headers or {})))
            if url == "https://huggingface.co/api/papers/2401.12345":
                return FakeResp(200, {"githubRepo": "https://github.com/hf-lab/paper-impl"})
            if url == "https://api.github.com/repos/hf-lab/paper-impl":
                return FakeResp(200, {"private": False, "default_branch": "main", "description": "Official"})
            if url == "https://api.github.com/repos/hf-lab/paper-impl/git/trees/main?recursive=1":
                return FakeResp(200, {"tree": [{"path": "model.py", "type": "blob"}]})
            if url == "https://raw.githubusercontent.com/hf-lab/paper-impl/main/README.md":
                return FakeResp(200, text="# Paper Impl")
            return FakeResp(404)

    monkeypatch.setattr(gh, "get_github_token", lambda: "ghp_secret_token")
    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: FakeHFClient())

    hf_res = await gh.discover_official_repo(
        "Novel Attention Mechanism",
        [{"page_num": 1, "text": "arXiv:2401.12345"}],
    )
    assert hf_res["found"] is True
    assert hf_res["url"] == "https://github.com/hf-lab/paper-impl"
    assert hf_res["source"] == "huggingface"
    hf_calls = [h for u, h in sent_headers if "huggingface.co" in u]
    assert hf_calls and "Authorization" not in hf_calls[0]

    # 2. GitHub Search fallback: rejects unrelated/unofficial repo, accepts authentic repo
    class FakeSearchClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            if "api.github.com/search/repositories" in url:
                return FakeResp(200, {
                    "items": [
                        {"html_url": "https://github.com/random/unofficial-clone", "private": False, "default_branch": "main"},
                        {"html_url": "https://github.com/alice-lab/fast-sparse-attention", "private": False, "default_branch": "main"},
                    ]
                })
            if url == "https://api.github.com/repos/random/unofficial-clone":
                return FakeResp(200, {"private": False, "default_branch": "main", "description": "Unofficial reimplementation of Sparse Transformer"})
            if url == "https://api.github.com/repos/random/unofficial-clone/git/trees/main?recursive=1":
                return FakeResp(200, {"tree": [{"path": "net.py", "type": "blob"}]})
            if url == "https://raw.githubusercontent.com/random/unofficial-clone/main/README.md":
                return FakeResp(200, text="Unofficial PyTorch reimplementation of Fast Sparse Attention for Vision")
            if url == "https://api.github.com/repos/alice-lab/fast-sparse-attention":
                return FakeResp(200, {"private": False, "default_branch": "main", "description": "Official code for Fast Sparse Attention for Vision"})
            if url == "https://api.github.com/repos/alice-lab/fast-sparse-attention/git/trees/main?recursive=1":
                return FakeResp(200, {"tree": [{"path": "sparse_attn.py", "type": "blob"}]})
            if url == "https://raw.githubusercontent.com/alice-lab/fast-sparse-attention/main/README.md":
                return FakeResp(200, text="# Fast Sparse Attention for Vision\nOfficial implementation.")
            return FakeResp(404)

    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: FakeSearchClient())
    search_res = await gh.discover_official_repo(
        "Fast Sparse Attention for Vision",
        [{"page_num": 1, "text": "Abstract\nWe introduce fast sparse attention."}],
    )
    assert search_res["found"] is True
    assert search_res["url"] == "https://github.com/alice-lab/fast-sparse-attention"
    assert search_res["source"] == "github_search"


@pytest.mark.asyncio
async def test_discover_official_repo_handles_rate_limit_timeout_and_private_repo(monkeypatch):
    class FakeResp:
        def __init__(self, status_code, data=None, text=""):
            self.status_code = status_code
            self._data = data
            self.text = text
            self.content = text.encode("utf-8")

        def json(self):
            return self._data

    # Rate limit 429
    class RateLimitClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            return FakeResp(429, {"message": "rate limit"})

    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: RateLimitClient())
    res_429 = await gh.discover_official_repo(
        "Paper",
        [{"page_num": 1, "text": "Code: https://github.com/org/repo"}],
    )
    assert res_429["found"] is False
    assert res_429["warning_code"]

    # Timeout
    class TimeoutClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: TimeoutClient())
    res_timeout = await gh.discover_official_repo(
        "Paper",
        [{"page_num": 1, "text": "Code: https://github.com/org/repo"}],
    )
    assert res_timeout["found"] is False
    assert res_timeout["warning_code"]

    # Private repo manual override
    class PrivateClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            return FakeResp(200, {"private": True, "default_branch": "main"})

    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: PrivateClient())
    res_priv = await gh.discover_official_repo(
        "Paper",
        [],
        manual_url="https://github.com/org/secret-repo",
    )
    assert res_priv["found"] is False
    assert res_priv["warning_code"] == "private_repo"


def test_verify_snippet_and_static_syntax():
    file_content = "import math\n\ndef attn(q, k):\n    scale = math.sqrt(q.shape[-1])\n    return q @ k / scale\n"
    snippet = "def attn(q, k):\n    scale = math.sqrt(q.shape[-1])\n    return q @ k / scale"
    res = gh.verify_snippet_against_file(snippet, file_content)
    assert res["matched"] is True and res["line_start"] == 3 and res["line_end"] == 5
    assert res["match_ratio"] >= 0.80

    # Tolerates leading/trailing blank lines and ellipsis markers
    ellipsis_snippet = "\n# ...\ndef attn(q, k):\n    scale = math.sqrt(q.shape[-1])\n    ...\n    return q @ k / scale\n\n"
    res_ellipsis = gh.verify_snippet_against_file(ellipsis_snippet, file_content)
    assert res_ellipsis["matched"] is True and res_ellipsis["line_start"] == 3 and res_ellipsis["line_end"] == 5

    # Rejects hallucinated snippet
    bad_res = gh.verify_snippet_against_file("def hallucinated(x):\n    return x * 999\n    z = 1", file_content)
    assert bad_res["matched"] is False
    assert bad_res["line_start"] is None and bad_res["line_end"] is None

    assert gh.check_static_syntax(snippet, "python")["ok"] is True
    assert gh.check_static_syntax("    def method(self, x):\n        return x + 1", "python")["ok"] is True
    assert gh.check_static_syntax("def broken(:\n  pass", "python")["ok"] is False
    assert gh.check_static_syntax("int main() { return 0; }", "cpp")["ok"] is True
    assert gh.check_static_syntax("int main() { return 0;", "cpp")["ok"] is False
    assert gh.check_static_syntax('// ignore { in comment\nconst char* s = "{";\nint f() { return 0; }', "c")["ok"] is True
    assert gh.check_static_syntax("fn foo<'a>(s: &'a str) -> usize { s.len() }", "rust")["ok"] is True
    assert gh.check_static_syntax("func main() { arr := []int{1, 2} }", "go")["ok"] is True
    assert gh.check_static_syntax("function f() { return [1, 2; }", "typescript")["ok"] is False


def test_check_static_syntax_js_ts_single_quotes_and_template_literals():
    assert gh.check_static_syntax("const s = '{';", "javascript")["ok"] is True
    assert gh.check_static_syntax("const parts = line.split('(');", "typescript")["ok"] is True
    assert gh.check_static_syntax("const s = 'hello { world }';\nfunction ok(x) { return [x]; }", "tsx")["ok"] is True
    assert gh.check_static_syntax("const msg = `val=${fn('(')} and {ok}`;", "typescript")["ok"] is True
    assert gh.check_static_syntax("const bad = `val=${(1 + 2}`;", "javascript")["ok"] is False
    assert gh.check_static_syntax("const s = 'ok';\nfunction broken() { return (1; }", "js")["ok"] is False


def test_is_authentic_paper_repo_rejects_weak_author_substrings_and_requires_high_signal():
    # Rejects surname substring inside owner ("ross" in "cross-attention", "ward" in "forward-lab")
    assert gh._is_authentic_paper_repo(
        {"owner": "cross-attention", "repo": "toolkit", "description": "Attention utilities", "readme": "General helpers"},
        title="Vision Transformer Scaling",
        arxiv_id=None,
        authors=["Bob Ross"],
    ) is None
    assert gh._is_authentic_paper_repo(
        {"owner": "forward-lab", "repo": "demo", "description": "Demo repo", "readme": "Sample code"},
        title="Vision Transformer Scaling",
        arxiv_id=None,
        authors=["Jane Ward"],
    ) is None

    # Rejects standalone common surname in README without full name or owner+title match
    assert gh._is_authentic_paper_repo(
        {"owner": "random-org", "repo": "seq-kit", "description": "Sequence utilities", "readme": "Supports long context windows and park benchmarks."},
        title="Sparse Mixture Routing",
        arxiv_id=None,
        authors=["Alex Long", "Minho Park"],
    ) is None

    # Rejects whole-token owner match when title has zero overlap
    assert gh._is_authentic_paper_repo(
        {"owner": "ross-lab", "repo": "unrelated-tool", "description": "Data loader", "readme": "CSV loader"},
        title="Sparse Mixture Routing",
        arxiv_id=None,
        authors=["Bob Ross"],
    ) is None

    # Accepts full author name match in README/description
    assert gh._is_authentic_paper_repo(
        {"owner": "my-org", "repo": "paper-code", "description": "Official repo by Tri Dao", "readme": "Code release"},
        title="FlashAttention",
        arxiv_id=None,
        authors=["Tri Dao"],
    ) == "author_match"

    # Accepts whole-token/exact owner match paired with partial title overlap (< 0.65 so author_match branch is exercised)
    assert gh._is_authentic_paper_repo(
        {"owner": "ross-lab", "repo": "sparse-kernel", "description": "Sparse model implementation", "readme": "Fast sparse kernels"},
        title="Sparse Mixture Routing",
        arxiv_id=None,
        authors=["Bob Ross"],
    ) == "author_match"
    assert gh._is_authentic_paper_repo(
        {"owner": "tridao", "repo": "flash-attn", "description": "Fast kernels", "readme": "Attention implementation"},
        title="FlashAttention: Fast and Memory-Efficient Exact Attention",
        arxiv_id=None,
        authors=["Tri Dao"],
    ) == "author_match"


@pytest.mark.asyncio
async def test_discover_official_repo_handles_non_dict_huggingface_payload_gracefully(monkeypatch):
    hf_payloads = iter([
        ["unexpected", "list"],
        {"paper": ["not-a-dict"]},
        None,
    ])

    class FakeResp:
        def __init__(self, status_code, json_data):
            self.status_code = status_code
            self._json = json_data

        def json(self):
            return self._json

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, **kw):
            if "huggingface.co/api/papers" in url:
                return FakeResp(200, next(hf_payloads))
            if "api.github.com/search/repositories" in url:
                return FakeResp(200, {"items": []})
            return FakeResp(404, {})

    monkeypatch.setattr(gh.httpx, "AsyncClient", lambda **kw: FakeClient())
    pages = [{"page_num": 1, "text": "arXiv:2401.12345v1\nSome paper without repo"}]

    for _ in range(3):
        result = await gh.discover_official_repo("Test Paper", pages, "", allow_external_network=True)
        assert result["found"] is False
        assert result["reason"] == "not_found"
