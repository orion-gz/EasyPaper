"""Official public GitHub discovery, safe raw fetching, and deterministic verification for Paper2Code."""

from __future__ import annotations

import ast
import logging
import os
import re
import textwrap
from difflib import SequenceMatcher
from pathlib import PurePosixPath
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, quote_plus, urlparse

import fitz
import httpx

from config import get_github_token
from services.reference_parser import _match_section_header_prefix, extract_paper_identifiers

logger = logging.getLogger(__name__)

_GITHUB_API_BASE = "https://api.github.com"
_GITHUB_RAW_BASE = "https://raw.githubusercontent.com"
_HF_PAPERS_API_BASE = "https://huggingface.co/api/papers"
_REQUEST_TIMEOUT = 15.0
_MAX_TREE_PATHS = 300
_README_MAX_BYTES = 102_400

_OWNER_REPO_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_RESERVED_OWNER_ROUTES = {
    "about",
    "collections",
    "codespaces",
    "copilot",
    "customer-stories",
    "dashboard",
    "enterprise",
    "events",
    "explore",
    "features",
    "import",
    "issues",
    "join",
    "login",
    "marketplace",
    "new",
    "notifications",
    "organizations",
    "orgs",
    "pricing",
    "pulls",
    "resources",
    "search",
    "security",
    "settings",
    "signup",
    "site",
    "solutions",
    "sponsors",
    "topics",
    "trending",
    "users",
}

_ALLOWED_CODE_EXTENSIONS = {
    ".c",
    ".cc",
    ".cpp",
    ".cu",
    ".cuh",
    ".go",
    ".h",
    ".hpp",
    ".java",
    ".jl",
    ".js",
    ".m",
    ".py",
    ".r",
    ".rs",
    ".sh",
    ".ts",
    ".tsx",
    ".yaml",
    ".yml",
}
_EXCLUDED_DIR_NAMES = {
    ".git",
    ".github",
    ".venv",
    "__pycache__",
    "__tests__",
    "asset",
    "assets",
    "build",
    "dist",
    "doc",
    "docs",
    "fig",
    "figs",
    "figure",
    "figures",
    "image",
    "images",
    "img",
    "node_modules",
    "test",
    "tests",
    "vendor",
    "venv",
}
_EXCLUDED_LOCKFILES = {
    "bun.lock",
    "bun.lockb",
    "cargo.lock",
    "composer.lock",
    "gemfile.lock",
    "package-lock.json",
    "pipfile.lock",
    "pnpm-lock.yaml",
    "pnpm-lock.yml",
    "poetry.lock",
    "uv.lock",
    "yarn.lock",
}

_SECONDARY_DIR_NAMES = {
    "benchmark",
    "benchmarks",
    "contrib",
    "demo",
    "demos",
    "example",
    "examples",
    "experiment",
    "experiments",
    "external",
    "notebook",
    "notebooks",
    "third_party",
    "tutorial",
    "tutorials",
}
_CORE_DIR_NAMES = {"src", "core", "model", "models", "lib", "pkg", "module", "modules"}

_REF_HEADING_RE = re.compile(
    r"^\s*(?:#{1,6}\s*)?(?:\*{1,2})?(?:(?:\d+|[ivx]+)\.?\s*)?(?:references|bibliography|참고문헌):?(?:\*{1,2})?\s*$",
    re.IGNORECASE,
)
_GITHUB_URL_IN_TEXT_RE = re.compile(
    r"https?://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[^\s<>\]\)\"']*)?",
    re.IGNORECASE,
)
_OFFICIAL_CODE_CUES_RE = re.compile(
    r"\b(?:code|official|implementation|available\s+at|repository|our\s+repo|source\s+code|project\s+page)\b",
    re.IGNORECASE,
)
_BASELINE_CUES_RE = re.compile(
    r"\b(?:baseline|baselines|adapted\s+from|based\s+on|pretrained|pre-trained|compared\s+(?:with|against)|re-?implementation|unofficial)\b",
    re.IGNORECASE,
)
_UNOFFICIAL_REPO_RE = re.compile(
    r"\b(?:unofficial|re-?implementation|third[- ]party)\b",
    re.IGNORECASE,
)
_STOPWORDS = {
    "a",
    "an",
    "and",
    "as",
    "at",
    "by",
    "for",
    "from",
    "in",
    "into",
    "is",
    "of",
    "on",
    "or",
    "the",
    "to",
    "towards",
    "toward",
    "using",
    "via",
    "with",
}
_ELLIPSIS_LINE_RE = re.compile(r"^(?:(?:#|//|--|%|/\*)\s*)?\.{3}(?:\s*\*/)?$")

_BRACE_LANGUAGES = {
    "c",
    "cc",
    "cpp",
    "c++",
    "cu",
    "cuh",
    "cuda",
    "go",
    "golang",
    "h",
    "hpp",
    "java",
    "javascript",
    "js",
    "jsx",
    "rs",
    "rust",
    "ts",
    "tsx",
    "typescript",
}
_JS_TS_LANGUAGES = {"javascript", "js", "jsx", "ts", "tsx", "typescript"}
_PYTHON_LANGUAGES = {"py", "py3", "python", "python3"}


class PrivateRepoError(Exception):
    """Raised when a target GitHub repository is marked private."""


class _GitHubFetchError(Exception):
    """Internal typed fetch failure for structured fallback handling."""

    def __init__(self, reason: str, warning_code: str, warning_message: str, status_code: Optional[int] = None):
        super().__init__(warning_message)
        self.reason = reason
        self.warning_code = warning_code
        self.warning_message = warning_message
        self.status_code = status_code


def sanitize_github_repo_url(url: str) -> Optional[Tuple[str, str, str]]:
    """Validate and canonicalize a public GitHub repository URL."""
    if not isinstance(url, str):
        return None
    raw = url.strip()
    if not raw:
        return None

    parsed = urlparse(raw)
    if parsed.scheme.lower() not in {"https", "http"}:
        return None
    if parsed.netloc.lower() != "github.com":
        return None

    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) < 2:
        return None

    owner, repo = parts[0], parts[1]
    if repo.lower().endswith(".git"):
        repo = repo[:-4]

    if not owner or not repo:
        return None
    if owner in {".", ".."} or repo in {".", ".."}:
        return None
    if owner.lower() in _RESERVED_OWNER_ROUTES:
        return None
    if not _OWNER_REPO_SEGMENT_RE.match(owner) or not _OWNER_REPO_SEGMENT_RE.match(repo):
        return None

    return owner, repo, f"https://github.com/{owner}/{repo}"


def _is_reference_heading(line: str) -> bool:
    if not line or not line.strip():
        return False
    if _REF_HEADING_RE.match(line):
        return True
    return _match_section_header_prefix(line) is not None


def _score_candidate(page_num: int, surrounding_without_url: str, *, is_annotation: bool) -> Tuple[str, int]:
    has_official_cue = bool(_OFFICIAL_CODE_CUES_RE.search(surrounding_without_url))
    has_baseline_cue = bool(_BASELINE_CUES_RE.search(surrounding_without_url))
    is_front_matter = page_num <= 3 or has_official_cue

    if is_annotation:
        source = "annotation"
    else:
        source = "front_matter" if is_front_matter else "body"

    priority = 50 if is_front_matter else 20
    if page_num == 1:
        priority += 30
    elif page_num == 2:
        priority += 20
    elif page_num == 3:
        priority += 10
    if has_official_cue:
        priority += 25
    if has_baseline_cue and "official" not in surrounding_without_url.lower():
        priority -= 20
    return source, priority


def _normalize_snippet_context(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()[:240]


def _annotation_in_or_after_references(fitz_page: fitz.Page, link_rect: fitz.Rect) -> bool:
    """Return True if a link annotation on the References boundary page sits in or after the References block."""
    try:
        blocks = fitz_page.get_text("blocks") or []
    except Exception:
        return True

    ref_block_idx: Optional[int] = None
    ref_block_y0: Optional[float] = None
    for b_idx, block in enumerate(blocks):
        b_text = block[4] if len(block) > 4 and isinstance(block[4], str) else ""
        if any(_is_reference_heading(line) for line in b_text.splitlines()):
            ref_block_idx = b_idx
            ref_block_y0 = float(block[1])
            break

    if ref_block_idx is None:
        return False

    best_idx: Optional[int] = None
    best_overlap = 0.0
    padded_link = fitz.Rect(link_rect) + (-4, -4, 4, 4) if link_rect is not None else None
    for b_idx, block in enumerate(blocks):
        if len(block) < 4:
            continue
        b_rect = fitz.Rect(block[:4])
        if padded_link is not None:
            inter = fitz.Rect(padded_link)
            inter.intersect(b_rect)
            if not inter.is_empty:
                area = inter.get_area()
                if area > best_overlap:
                    best_overlap = area
                    best_idx = b_idx

    if best_idx is not None:
        return best_idx >= ref_block_idx
    if link_rect is not None and blocks:
        lcx = (float(link_rect.x0) + float(link_rect.x1)) / 2.0
        lcy = (float(link_rect.y0) + float(link_rect.y1)) / 2.0
        nearest_idx: Optional[int] = None
        nearest_dist = float("inf")
        for b_idx, block in enumerate(blocks):
            if len(block) < 4:
                continue
            bcx = (float(block[0]) + float(block[2])) / 2.0
            bcy = (float(block[1]) + float(block[3])) / 2.0
            dist = (lcx - bcx) ** 2 + (lcy - bcy) ** 2
            if dist < nearest_dist:
                nearest_dist = dist
                nearest_idx = b_idx
        if nearest_idx is not None:
            return nearest_idx >= ref_block_idx
    if ref_block_y0 is not None and link_rect is not None:
        return float(link_rect.y0) >= ref_block_y0 - 2.0
    return True


def _extract_annotation_context(fitz_page: fitz.Page, link_rect: Any) -> str:
    if link_rect is None:
        return ""
    try:
        r = fitz.Rect(link_rect)
        clip = fitz.Rect(
            max(0.0, r.x0 - 180.0),
            max(0.0, r.y0 - 30.0),
            r.x1 + 180.0,
            r.y1 + 30.0,
        )
        return _normalize_snippet_context(fitz_page.get_text("text", clip=clip))
    except Exception:
        return ""


def extract_pdf_github_candidates(
    pages: List[dict],
    pdf_path: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Extract and score public GitHub repo candidates from pre-References PDF text and URI annotations."""
    effective_pages = list(pages or [])
    pdf_exists = bool(pdf_path and os.path.isfile(pdf_path))

    if not effective_pages and pdf_exists:
        try:
            with fitz.open(pdf_path) as doc:
                effective_pages = [
                    {"page_num": i + 1, "text": doc[i].get_text() or ""}
                    for i in range(len(doc))
                ]
        except Exception as exc:
            logger.warning("Failed to open PDF %s for fallback page text: %s", pdf_path, exc)

    pre_ref_slices: List[Tuple[int, int, str]] = []
    ref_start_idx: Optional[int] = None
    ref_page_has_pre_text = False
    post_ref_urls: set[Tuple[str, str]] = set()

    for idx, page in enumerate(effective_pages):
        page_num = int(page.get("page_num") or (idx + 1))
        text = page.get("text") or ""
        lines = text.splitlines()
        hit_line_idx: Optional[int] = None
        for l_idx, line in enumerate(lines):
            if _is_reference_heading(line):
                hit_line_idx = l_idx
                break

        if hit_line_idx is not None:
            ref_start_idx = idx
            pre_text = "\n".join(lines[:hit_line_idx])
            if pre_text.strip():
                ref_page_has_pre_text = True
                pre_ref_slices.append((idx, page_num, pre_text))
            post_text = "\n".join(lines[hit_line_idx:])
            for raw_match in _GITHUB_URL_IN_TEXT_RE.findall(post_text):
                sanitized = sanitize_github_repo_url(raw_match.rstrip(".,;:!?)]}>\"'"))
                if sanitized:
                    post_ref_urls.add((sanitized[0].lower(), sanitized[1].lower()))
            break
        pre_ref_slices.append((idx, page_num, text))

    # Record any URLs from pages strictly after ref_start_idx too so boundary annotation checks stay safe.
    if ref_start_idx is not None:
        for page in effective_pages[ref_start_idx + 1 :]:
            for raw_match in _GITHUB_URL_IN_TEXT_RE.findall(page.get("text") or ""):
                sanitized = sanitize_github_repo_url(raw_match.rstrip(".,;:!?)]}>\"'"))
                if sanitized:
                    post_ref_urls.add((sanitized[0].lower(), sanitized[1].lower()))

    best_by_key: Dict[Tuple[str, str], Dict[str, Any]] = {}

    def _record_candidate(
        owner: str,
        repo: str,
        canonical_url: str,
        source: str,
        page_num: int,
        context: str,
        priority: int,
    ) -> None:
        key = (owner.lower(), repo.lower())
        item = {
            "owner": owner,
            "repo": repo,
            "url": canonical_url,
            "source": source,
            "page_num": page_num,
            "context": context,
            "priority": priority,
        }
        prev = best_by_key.get(key)
        if prev is None or item["priority"] > prev["priority"]:
            best_by_key[key] = item

    for _idx, page_num, text in pre_ref_slices:
        for match in _GITHUB_URL_IN_TEXT_RE.finditer(text):
            cleaned_raw = match.group(0).rstrip(".,;:!?)]}>\"'")
            sanitized = sanitize_github_repo_url(cleaned_raw)
            if not sanitized:
                continue
            owner, repo, canonical_url = sanitized
            start = max(0, match.start() - 120)
            end = min(len(text), match.end() + 120)
            raw_window = text[start:end]
            without_url = text[start:match.start()] + " " + text[match.end():end]
            source, priority = _score_candidate(page_num, without_url, is_annotation=False)
            _record_candidate(
                owner,
                repo,
                canonical_url,
                source,
                page_num,
                _normalize_snippet_context(raw_window),
                priority,
            )

    if pdf_exists:
        try:
            with fitz.open(pdf_path) as doc:
                num_doc_pages = len(doc)
                if effective_pages:
                    max_idx = ref_start_idx if ref_start_idx is not None else len(effective_pages) - 1
                    scan_targets: List[Tuple[int, int]] = []
                    for idx in range(min(max_idx + 1, len(effective_pages))):
                        if ref_start_idx is not None and idx == ref_start_idx and not ref_page_has_pre_text:
                            continue
                        page_num = int(effective_pages[idx].get("page_num") or (idx + 1))
                        doc_idx = page_num - 1 if 1 <= page_num <= num_doc_pages else idx
                        if 0 <= doc_idx < num_doc_pages:
                            scan_targets.append((idx, doc_idx))
                else:
                    scan_targets = [(i, i) for i in range(num_doc_pages)]

                for slice_idx, doc_idx in scan_targets:
                    fitz_page = doc[doc_idx]
                    page_num = (
                        int(effective_pages[slice_idx].get("page_num") or (doc_idx + 1))
                        if slice_idx < len(effective_pages)
                        else doc_idx + 1
                    )
                    for link in fitz_page.get_links() or []:
                        uri = link.get("uri")
                        if not isinstance(uri, str) or not uri:
                            continue
                        sanitized = sanitize_github_repo_url(uri.rstrip(".,;:!?)]}>\"'"))
                        if not sanitized:
                            continue
                        owner, repo, canonical_url = sanitized
                        if ref_start_idx is not None and slice_idx == ref_start_idx:
                            if _annotation_in_or_after_references(fitz_page, link.get("from")):
                                continue
                            if (owner.lower(), repo.lower()) in post_ref_urls and (owner.lower(), repo.lower()) not in best_by_key:
                                continue
                        context = _extract_annotation_context(fitz_page, link.get("from"))
                        without_url = _GITHUB_URL_IN_TEXT_RE.sub(" ", context)
                        source, priority = _score_candidate(page_num, without_url, is_annotation=True)
                        _record_candidate(owner, repo, canonical_url, source, page_num, context, priority)
        except Exception as exc:
            logger.warning("Failed to scan PDF link annotations in %s: %s", pdf_path, exc)

    candidates = list(best_by_key.values())
    candidates.sort(key=lambda item: (-item["priority"], item["page_num"], item["url"]))
    return candidates


def _github_api_headers() -> Dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "EasyPaper-Paper2Code",
    }
    token = (get_github_token() or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _unauth_headers() -> Dict[str, str]:
    return {"User-Agent": "EasyPaper-Paper2Code"}


def _response_bytes(resp: Any) -> bytes:
    raw = getattr(resp, "content", None)
    if isinstance(raw, (bytes, bytearray)):
        return bytes(raw)
    text = getattr(resp, "text", "") or ""
    return text.encode("utf-8", errors="ignore")


def _raise_for_github_status(resp: Any, context: str) -> None:
    status = getattr(resp, "status_code", 0)
    if status in (403, 429):
        raise _GitHubFetchError(
            "rate_limited",
            "github_rate_limited",
            "GitHub API rate limit reached; falling back to AI implementation.",
            status_code=status,
        )
    if status == 404:
        raise _GitHubFetchError(
            "not_found",
            "github_not_found",
            f"GitHub resource not found ({context}); falling back to AI implementation.",
            status_code=status,
        )
    if status >= 400:
        raise _GitHubFetchError(
            "http_error",
            "github_fetch_failed",
            f"GitHub API returned HTTP {status} ({context}); falling back to AI implementation.",
            status_code=status,
        )


def _should_include_tree_path(path: str) -> bool:
    clean = (path or "").strip("/")
    if not clean:
        return False
    parts = clean.split("/")
    if any(seg.lower() in _EXCLUDED_DIR_NAMES for seg in parts[:-1]):
        return False
    filename = parts[-1].lower()
    if filename in _EXCLUDED_LOCKFILES:
        return False
    if filename.endswith((".lock", "-lock.yaml", "-lock.yml", "-lock.json", ".min.js", ".min.css")):
        return False
    return PurePosixPath(filename).suffix.lower() in _ALLOWED_CODE_EXTENSIONS


def _find_readme_path_in_tree(tree_items: List[Dict[str, Any]]) -> str:
    candidates: List[str] = []
    for item in tree_items:
        if item.get("type") != "blob":
            continue
        path = item.get("path") or ""
        if "/" in path:
            continue
        if re.match(r"^readme(?:\.(?:md|markdown|rst|txt))?$", path, re.IGNORECASE):
            candidates.append(path)
    if not candidates:
        return "README.md"
    candidates.sort(key=lambda p: (0 if p.lower() == "readme.md" else 1, p.lower()))
    return candidates[0]


def _validate_owner_repo(owner: str, repo: str) -> Tuple[str, str]:
    o = (owner or "").strip()
    r = (repo or "").strip()
    if (
        not o
        or not r
        or o in {".", ".."}
        or r in {".", ".."}
        or not _OWNER_REPO_SEGMENT_RE.match(o)
        or not _OWNER_REPO_SEGMENT_RE.match(r)
    ):
        raise ValueError(f"Invalid GitHub owner/repo: {owner!r}/{repo!r}")
    return o, r


def _encode_branch(branch: str) -> Optional[str]:
    clean = (branch or "").strip()
    if not clean or clean.startswith("/") or "\\" in clean or "\x00" in clean or "?" in clean or "#" in clean:
        return None
    segs = [s for s in clean.split("/") if s]
    if not segs or any(s in {".", ".."} for s in segs):
        return None
    return "/".join(quote(s, safe="") for s in segs)


def _validate_and_encode_repo_path(path: str) -> Optional[str]:
    if not isinstance(path, str) or not path:
        return None
    if path.startswith(("/", "\\")) or "\\" in path or "\x00" in path or "?" in path or "#" in path:
        return None
    segments = path.split("/")
    if not segments or any(seg in {"", ".", ".."} for seg in segments):
        return None
    return "/".join(quote(seg, safe="") for seg in segments)


async def _fetch_readme_raw(
    client: httpx.AsyncClient,
    owner: str,
    repo: str,
    branch: str,
    readme_path: str,
) -> str:
    encoded_branch = _encode_branch(branch) or "main"
    encoded_readme = _validate_and_encode_repo_path(readme_path) or "README.md"
    raw_url = (
        f"{_GITHUB_RAW_BASE}/{quote(owner, safe='')}/{quote(repo, safe='')}"
        f"/{encoded_branch}/{encoded_readme}"
    )
    try:
        resp = await client.get(raw_url, headers=_unauth_headers())
    except httpx.HTTPError:
        return ""
    if getattr(resp, "status_code", 0) != 200:
        return ""
    raw_bytes = _response_bytes(resp)[:_README_MAX_BYTES]
    return raw_bytes.decode("utf-8", errors="ignore")


async def fetch_repo_metadata_and_tree(owner: str, repo: str) -> Dict[str, Any]:
    """Fetch public GitHub repo metadata, filtered recursive code tree (<=300 paths), and raw README."""
    owner, repo = _validate_owner_repo(owner, repo)
    api_headers = _github_api_headers()
    repo_url = f"{_GITHUB_API_BASE}/repos/{quote(owner, safe='')}/{quote(repo, safe='')}"

    async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT, follow_redirects=True) as client:
        meta_resp = await client.get(repo_url, headers=api_headers)
        _raise_for_github_status(meta_resp, f"{owner}/{repo}")
        try:
            meta = meta_resp.json() or {}
        except ValueError as exc:
            raise _GitHubFetchError(
                "invalid_response",
                "github_fetch_failed",
                f"GitHub returned invalid metadata JSON for {owner}/{repo}; falling back to AI implementation.",
            ) from exc
        if not isinstance(meta, dict):
            meta = {}
        if meta.get("private"):
            raise PrivateRepoError(f"Repository {owner}/{repo} is private and not permitted.")

        default_branch = (meta.get("default_branch") or "main").strip() or "main"
        encoded_branch = _encode_branch(default_branch) or "main"
        tree_url = f"{repo_url}/git/trees/{encoded_branch}?recursive=1"
        tree_resp = await client.get(tree_url, headers=api_headers)

        raw_tree_items: List[Dict[str, Any]] = []
        tree_truncated = False
        tree_status = getattr(tree_resp, "status_code", 0)
        if tree_status == 200:
            try:
                tree_data = tree_resp.json() or {}
            except ValueError:
                tree_data = {}
            if isinstance(tree_data, dict):
                raw_tree_items = [item for item in (tree_data.get("tree") or []) if isinstance(item, dict)]
                tree_truncated = bool(tree_data.get("truncated"))
        elif tree_status in (403, 429):
            _raise_for_github_status(tree_resp, f"{owner}/{repo} tree")
        elif tree_status not in (404, 409):
            _raise_for_github_status(tree_resp, f"{owner}/{repo} tree")

        filtered_paths = [
            item["path"]
            for item in raw_tree_items
            if item.get("type") == "blob"
            and isinstance(item.get("path"), str)
            and _should_include_tree_path(item["path"])
        ]

        def _tree_sort_key(path: str) -> Tuple[int, int]:
            parts = [seg.lower() for seg in path.strip("/").split("/")[:-1]]
            if not parts or parts[0] in _CORE_DIR_NAMES:
                bucket = 0
            elif any(seg in _SECONDARY_DIR_NAMES for seg in parts):
                bucket = 2
            else:
                bucket = 1
            return (bucket, path.count("/"))

        filtered_paths.sort(key=_tree_sort_key)
        filtered_paths = filtered_paths[:_MAX_TREE_PATHS]

        readme_path = _find_readme_path_in_tree(raw_tree_items)
        readme_text = await _fetch_readme_raw(client, owner, repo, default_branch, readme_path)

    return {
        "owner": owner,
        "repo": repo,
        "full_name": meta.get("full_name") or f"{owner}/{repo}",
        "url": f"https://github.com/{owner}/{repo}",
        "default_branch": default_branch,
        "private": False,
        "description": meta.get("description") or "",
        "language": meta.get("language") or "",
        "stars": int(meta.get("stargazers_count") or 0),
        "fork": bool(meta.get("fork")),
        "archived": bool(meta.get("archived")),
        "topics": list(meta.get("topics") or []),
        "tree": filtered_paths,
        "tree_truncated": tree_truncated,
        "readme": readme_text,
    }


async def fetch_raw_repo_files(
    owner: str,
    repo: str,
    branch: str,
    paths: List[str],
    *,
    max_file_bytes: int = 102_400,
    max_total_bytes: int = 307_200,
) -> Dict[str, str]:
    """Fetch selected files from unauthenticated raw.githubusercontent.com with strict path and byte caps."""
    owner, repo = _validate_owner_repo(owner, repo)
    encoded_branch = _encode_branch(branch)
    if not encoded_branch:
        raise ValueError(f"Invalid branch name: {branch!r}")
    if max_file_bytes <= 0 or max_total_bytes <= 0:
        return {}

    seen: set[str] = set()
    files: Dict[str, str] = {}
    total_bytes = 0

    async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT, follow_redirects=True) as client:
        for path in paths or []:
            if total_bytes >= max_total_bytes:
                break
            if path in seen:
                continue
            seen.add(path)

            encoded_path = _validate_and_encode_repo_path(path)
            if not encoded_path:
                logger.warning("Skipping unsafe GitHub repo file path: %r", path)
                continue

            raw_url = (
                f"{_GITHUB_RAW_BASE}/{quote(owner, safe='')}/{quote(repo, safe='')}"
                f"/{encoded_branch}/{encoded_path}"
            )
            try:
                resp = await client.get(raw_url, headers=_unauth_headers())
            except httpx.HTTPError as exc:
                logger.debug("Failed fetching raw file %s: %s", path, exc)
                continue

            if getattr(resp, "status_code", 0) != 200:
                continue

            raw_bytes = _response_bytes(resp)
            remaining = max_total_bytes - total_bytes
            allowed = min(max_file_bytes, remaining)
            if allowed <= 0:
                break
            if len(raw_bytes) > allowed:
                raw_bytes = raw_bytes[:allowed]
            text = raw_bytes.decode("utf-8", errors="ignore")
            files[path] = text
            total_bytes += len(text.encode("utf-8"))

    return files


def _extract_authors(metadata: Optional[dict]) -> List[str]:
    if not isinstance(metadata, dict):
        return []
    bib = metadata.get("bibliography") if isinstance(metadata.get("bibliography"), dict) else {}
    raw = bib.get("authors") or metadata.get("authors")
    if isinstance(raw, list):
        authors: List[str] = []
        for entry in raw:
            if isinstance(entry, str) and entry.strip():
                authors.append(entry.strip())
            elif isinstance(entry, dict) and isinstance(entry.get("name"), str) and entry["name"].strip():
                authors.append(entry["name"].strip())
        return authors
    if isinstance(raw, str) and raw.strip():
        return [part.strip() for part in re.split(r"[,;]", raw) if part.strip()]
    return []


def _normalize_tokens(text: str, *, drop_stopwords: bool = True) -> set[str]:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    if not drop_stopwords:
        return {w for w in words if len(w) >= 2}
    filtered = {w for w in words if len(w) >= 2 and w not in _STOPWORDS}
    return filtered if len(filtered) >= 2 else {w for w in words if len(w) >= 2}


def _is_authentic_paper_repo(
    repo_info: Dict[str, Any],
    *,
    title: str,
    arxiv_id: Optional[str],
    authors: List[str],
) -> Optional[str]:
    description = repo_info.get("description") or ""
    readme = (repo_info.get("readme") or "")[:8000]
    header_text = f"{description}\n{readme[:2500]}"
    if _UNOFFICIAL_REPO_RE.search(header_text):
        return None

    combined = f"{repo_info.get('repo', '')} {description} {readme}"
    if arxiv_id and re.search(rf"(?<!\d){re.escape(arxiv_id)}(?!\d)", combined):
        return "arxiv_id_match"

    title_tokens = _normalize_tokens(title)
    repo_tokens = _normalize_tokens(combined, drop_stopwords=False)
    title_overlap = (len(title_tokens & repo_tokens) / len(title_tokens)) if len(title_tokens) >= 2 else 0.0
    if len(title_tokens) >= 2 and title_overlap >= 0.65:
        return "title_overlap"

    has_partial_title_overlap = (
        title_overlap >= 0.30
        if len(title_tokens) >= 2
        else (bool(title_tokens & repo_tokens) if title_tokens else False)
    )

    combined_lower = combined.lower()
    owner_lower = (repo_info.get("owner") or "").lower()
    owner_tokens = set(re.findall(r"[a-z0-9]+", owner_lower))
    owner_collapsed = re.sub(r"[^a-z0-9]", "", owner_lower)

    for author in authors:
        parts = [p for p in re.findall(r"[a-z]+", author.lower()) if len(p) >= 2]
        if len(parts) < 2:
            continue
        full_pat = r"\b" + r"[\s.\-]+".join(re.escape(p) for p in parts) + r"\b"
        first_mid_last_pat = rf"\b{re.escape(parts[0])}[\s-]+(?:[a-z]\.?\s+)?{re.escape(parts[-1])}\b"
        last_first_pat = rf"\b{re.escape(parts[-1])},\s*{re.escape(parts[0])}\b"
        if (
            re.search(full_pat, combined_lower)
            or re.search(first_mid_last_pat, combined_lower)
            or re.search(last_first_pat, combined_lower)
        ):
            return "author_match"

        if has_partial_title_overlap:
            author_collapsed = "".join(parts)
            surname = parts[-1]
            owner_matches = (
                (len(author_collapsed) >= 4 and owner_collapsed == author_collapsed)
                or (len(surname) >= 4 and surname in owner_tokens)
                or (len(parts[0]) >= 4 and parts[0] in owner_tokens and surname in owner_tokens)
            )
            if owner_matches:
                return "author_match"

    return None


def _build_found_result(
    repo_info: Dict[str, Any],
    *,
    source: str,
    verification_reason: str,
) -> Dict[str, Any]:
    return {
        **repo_info,
        "found": True,
        "source": source,
        "verified": True,
        "verification_reason": verification_reason,
    }


def _build_fallback_result(
    reason: str,
    warning_code: Optional[str] = None,
    warning_message: Optional[str] = None,
) -> Dict[str, Any]:
    return {
        "found": False,
        "reason": reason,
        "warning_code": warning_code,
        "warning_message": warning_message,
    }


def _hf_repo_to_sanitized(raw_repo: Any) -> Optional[Tuple[str, str, str]]:
    if not isinstance(raw_repo, str) or not raw_repo.strip():
        return None
    val = raw_repo.strip()
    if "://" not in val and "/" in val and val.count("/") == 1:
        val = f"https://github.com/{val}"
    return sanitize_github_repo_url(val)


async def discover_official_repo(
    title: str,
    pages: List[dict],
    pdf_path: Optional[str] = None,
    *,
    metadata: Optional[dict] = None,
    manual_url: Optional[str] = None,
    allow_external_network: bool = True,
) -> Dict[str, Any]:
    """Discover and verify an official public GitHub repository for a paper."""
    if not allow_external_network:
        return {"found": False, "reason": "local_only"}

    last_warning: Optional[Tuple[str, str, str]] = None
    checked_keys: set[Tuple[str, str]] = set()

    async def _try_fetch(owner: str, repo: str) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        nonlocal last_warning
        key = (owner.lower(), repo.lower())
        if key in checked_keys:
            return None, None
        checked_keys.add(key)
        try:
            info = await fetch_repo_metadata_and_tree(owner, repo)
            return info, None
        except PrivateRepoError as exc:
            return None, _build_fallback_result(
                "private_repo",
                "private_repo",
                str(exc) or "Private GitHub repositories are not supported; falling back to AI implementation.",
            )
        except _GitHubFetchError as exc:
            last_warning = (exc.reason, exc.warning_code, exc.warning_message)
            if exc.status_code in (403, 429):
                return None, _build_fallback_result(exc.reason, exc.warning_code, exc.warning_message)
            return None, None
        except httpx.TimeoutException:
            last_warning = (
                "timeout",
                "github_timeout",
                "GitHub request timed out; falling back to AI implementation.",
            )
            return None, None
        except httpx.HTTPError as exc:
            last_warning = (
                "network_error",
                "github_network_error",
                f"GitHub network error ({exc}); falling back to AI implementation.",
            )
            return None, None

    # 1. Explicit manual URL override
    if manual_url and manual_url.strip():
        sanitized = sanitize_github_repo_url(manual_url)
        if not sanitized:
            return _build_fallback_result(
                "invalid_repo_url",
                "invalid_github_url",
                "Invalid or unsupported GitHub repository URL; falling back to AI implementation.",
            )
        owner, repo, _ = sanitized
        info, fatal = await _try_fetch(owner, repo)
        if info is not None:
            return _build_found_result(info, source="manual", verification_reason="manual_override")
        if fatal is not None:
            return fatal
        if last_warning is not None:
            return _build_fallback_result(*last_warning)
        return _build_fallback_result("not_found", "github_not_found", "Repository could not be fetched.")

    # 2. PDF pre-References text and annotation candidates
    pdf_candidates = extract_pdf_github_candidates(pages, pdf_path=pdf_path)
    for cand in pdf_candidates[:3]:
        info, fatal = await _try_fetch(cand["owner"], cand["repo"])
        if info is not None:
            return _build_found_result(
                info,
                source=f"pdf_{cand['source']}",
                verification_reason="pdf_candidate",
            )
        if fatal is not None:
            return fatal

    identifiers = extract_paper_identifiers(pages, metadata)
    arxiv_id = identifiers.get("arxiv_id")
    authors = _extract_authors(metadata)

    # 3. HuggingFace Papers API (unauthenticated, never sends GitHub token)
    if arxiv_id:
        hf_url = f"{_HF_PAPERS_API_BASE}/{quote(arxiv_id, safe='')}"
        try:
            async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT, follow_redirects=True) as client:
                hf_resp = await client.get(hf_url, headers=_unauth_headers())
            if getattr(hf_resp, "status_code", 0) == 200:
                hf_data = hf_resp.json()
                raw_hf_repo = None
                if isinstance(hf_data, dict):
                    paper_obj = hf_data.get("paper")
                    raw_hf_repo = hf_data.get("githubRepo") or (
                        paper_obj.get("githubRepo") if isinstance(paper_obj, dict) else None
                    )
                sanitized_hf = _hf_repo_to_sanitized(raw_hf_repo)
                if sanitized_hf:
                    owner, repo, _ = sanitized_hf
                    info, fatal = await _try_fetch(owner, repo)
                    if info is not None:
                        return _build_found_result(
                            info,
                            source="huggingface",
                            verification_reason="huggingface_papers",
                        )
                    if fatal is not None:
                        return fatal
        except httpx.TimeoutException:
            last_warning = (
                "timeout",
                "huggingface_timeout",
                "HuggingFace Papers lookup timed out; continuing fallback.",
            )
        except (httpx.HTTPError, ValueError):
            pass

    # 4. GitHub Search API with strict authenticity checks
    queries: List[str] = []
    if arxiv_id:
        queries.append(arxiv_id)
    clean_title = re.sub(r"\s+", " ", title or "").strip()
    if len(_normalize_tokens(clean_title)) >= 2:
        queries.append(clean_title[:140])

    for query in queries:
        search_url = f"{_GITHUB_API_BASE}/search/repositories?q={quote_plus(query)}&per_page=5"
        try:
            async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT, follow_redirects=True) as client:
                search_resp = await client.get(search_url, headers=_github_api_headers())
        except httpx.TimeoutException:
            last_warning = (
                "timeout",
                "github_timeout",
                "GitHub Search API timed out; falling back to AI implementation.",
            )
            break
        except httpx.HTTPError as exc:
            last_warning = (
                "network_error",
                "github_network_error",
                f"GitHub Search API error ({exc}); falling back to AI implementation.",
            )
            break

        status = getattr(search_resp, "status_code", 0)
        if status in (403, 429):
            return _build_fallback_result(
                "rate_limited",
                "github_rate_limited",
                "GitHub Search API rate limit reached; falling back to AI implementation.",
            )
        if status >= 400:
            last_warning = (
                "http_error",
                "github_fetch_failed",
                f"GitHub Search API returned HTTP {status}; falling back to AI implementation.",
            )
            continue

        try:
            search_data = search_resp.json() or {}
        except ValueError:
            search_data = {}
        items = search_data.get("items") or [] if isinstance(search_data, dict) else []
        for item in items[:5]:
            if not isinstance(item, dict) or item.get("private"):
                continue
            sanitized_item = sanitize_github_repo_url(item.get("html_url") or "")
            if not sanitized_item:
                continue
            owner, repo, _ = sanitized_item
            info, fatal = await _try_fetch(owner, repo)
            if fatal is not None:
                if fatal.get("reason") == "rate_limited":
                    return fatal
                continue
            if info is None:
                continue
            auth_reason = _is_authentic_paper_repo(
                info,
                title=clean_title,
                arxiv_id=arxiv_id,
                authors=authors,
            )
            if auth_reason:
                return _build_found_result(
                    info,
                    source="github_search",
                    verification_reason=auth_reason,
                )

    if last_warning is not None:
        return _build_fallback_result(*last_warning)
    return _build_fallback_result("not_found")


def _normalize_code_line(line: str) -> str:
    return " ".join((line or "").strip().split())


def _is_ellipsis_line(norm_line: str) -> bool:
    return bool(_ELLIPSIS_LINE_RE.match(norm_line))


def _lines_match_score(a: str, b: str) -> float:
    if a == b:
        return 1.0
    ratio = SequenceMatcher(None, a, b).ratio()
    return 1.0 if ratio >= 0.92 else 0.0


def _match_contiguous_segment(
    seg_lines: List[str],
    file_entries: List[Tuple[int, str]],
    start_idx: int = 0,
) -> Optional[Tuple[int, int, int, float]]:
    """Find best sliding window in file_entries[start_idx:] for seg_lines.
    Returns (end_entry_idx_exclusive, line_start, line_end, match_ratio)."""
    n = len(seg_lines)
    if n == 0 or start_idx >= len(file_entries):
        return None

    best_score = -1.0
    best_tuple: Optional[Tuple[int, int, int, float]] = None

    max_start = len(file_entries) - n
    if max_start < start_idx:
        # Handle snippets slightly longer than remaining file slice
        window = file_entries[start_idx:]
        score = sum(_lines_match_score(seg_lines[i], window[i][1]) for i in range(len(window)))
        ratio = score / n
        return (len(file_entries), window[0][0], window[-1][0], ratio)

    for pos in range(start_idx, max_start + 1):
        window = file_entries[pos : pos + n]
        score = sum(_lines_match_score(seg_lines[i], window[i][1]) for i in range(n))
        ratio = score / n
        if ratio > best_score:
            best_score = ratio
            best_tuple = (pos + n, window[0][0], window[-1][0], ratio)
            if ratio == 1.0:
                break

    return best_tuple


def verify_snippet_against_file(snippet: str, file_content: str) -> Dict[str, Any]:
    """Verify snippet lines against a fetched repo file using normalized whitespace sliding match."""
    if not snippet or not file_content:
        return {"matched": False, "line_start": None, "line_end": None, "match_ratio": 0.0}

    file_entries: List[Tuple[int, str]] = [
        (idx + 1, norm)
        for idx, raw in enumerate(file_content.splitlines())
        if (norm := _normalize_code_line(raw))
    ]
    if not file_entries:
        return {"matched": False, "line_start": None, "line_end": None, "match_ratio": 0.0}

    raw_snip_lines = [_normalize_code_line(line) for line in snippet.splitlines()]
    while raw_snip_lines and (not raw_snip_lines[0] or _is_ellipsis_line(raw_snip_lines[0])):
        raw_snip_lines.pop(0)
    while raw_snip_lines and (not raw_snip_lines[-1] or _is_ellipsis_line(raw_snip_lines[-1])):
        raw_snip_lines.pop()

    segments: List[List[str]] = [[]]
    for norm in raw_snip_lines:
        if not norm:
            continue
        if _is_ellipsis_line(norm):
            if segments[-1]:
                segments.append([])
        else:
            segments[-1].append(norm)
    segments = [seg for seg in segments if seg]

    if not segments:
        return {"matched": False, "line_start": None, "line_end": None, "match_ratio": 0.0}

    if len(segments) == 1:
        res = _match_contiguous_segment(segments[0], file_entries, 0)
        if res is None:
            return {"matched": False, "line_start": None, "line_end": None, "match_ratio": 0.0}
        _, line_start, line_end, ratio = res
        matched = ratio >= 0.80
        return {
            "matched": matched,
            "line_start": line_start if matched else None,
            "line_end": line_end if matched else None,
            "match_ratio": round(ratio, 4),
        }

    total_lines = sum(len(seg) for seg in segments)
    cursor = 0
    matched_sum = 0.0
    overall_start: Optional[int] = None
    overall_end: Optional[int] = None

    for seg in segments:
        res = _match_contiguous_segment(seg, file_entries, cursor)
        if res is None:
            return {"matched": False, "line_start": None, "line_end": None, "match_ratio": 0.0}
        end_cursor, seg_start, seg_end, seg_ratio = res
        if overall_start is None:
            overall_start = seg_start
        overall_end = seg_end
        matched_sum += seg_ratio * len(seg)
        cursor = end_cursor

    total_ratio = matched_sum / total_lines if total_lines else 0.0
    matched = total_ratio >= 0.80 and overall_start is not None and overall_end is not None
    return {
        "matched": matched,
        "line_start": overall_start if matched else None,
        "line_end": overall_end if matched else None,
        "match_ratio": round(total_ratio, 4),
    }


def _consume_quoted_string(code: str, start: int, quote_char: str, line_num: int) -> Tuple[int, int]:
    """Advance past a single-line quoted string literal starting at `start`, handling backslash escapes."""
    i = start + 1
    n = len(code)
    while i < n:
        c = code[i]
        if c == "\\":
            if i + 1 < n and code[i + 1] == "\n":
                line_num += 1
            i += 2
            continue
        if c == "\n":
            line_num += 1
            i += 1
            break
        if c == quote_char:
            i += 1
            break
        i += 1
    return i, line_num


def _consume_js_template(code: str, start: int, line_num: int) -> Tuple[int, int, bool]:
    """Scan a JS/TS template literal segment from `start` until closing backtick or `${` interpolation."""
    i = start
    n = len(code)
    while i < n:
        c = code[i]
        if c == "\\":
            if i + 1 < n and code[i + 1] == "\n":
                line_num += 1
            i += 2
            continue
        if c == "\n":
            line_num += 1
            i += 1
            continue
        if c == "$" and i + 1 < n and code[i + 1] == "{":
            return i + 2, line_num, True
        if c == "`":
            return i + 1, line_num, False
        i += 1
    return n, line_num, False


def _check_balanced_delimiters(code: str, *, language: str = "") -> List[str]:
    """Check balanced (), [], {} ignoring C-style comments and string/char literals."""
    issues: List[str] = []
    stack: List[Tuple[str, int]] = []
    template_expr_depths: List[int] = []
    matching = {")": "(", "]": "[", "}": "{"}
    openers = set(matching.values())

    lang = (language or "").strip().lower()
    is_js_ts = lang in _JS_TS_LANGUAGES or "javascript" in lang or "typescript" in lang
    is_go = lang in {"go", "golang"}

    i = 0
    n = len(code)
    line_num = 1

    while i < n:
        ch = code[i]
        if ch == "\n":
            line_num += 1
            i += 1
            continue

        # Line comment //
        if ch == "/" and i + 1 < n and code[i + 1] == "/":
            nl = code.find("\n", i + 2)
            if nl == -1:
                break
            line_num += 1
            i = nl + 1
            continue

        # Block comment /* ... */
        if ch == "/" and i + 1 < n and code[i + 1] == "*":
            end = code.find("*/", i + 2)
            if end == -1:
                issues.append(f"Unclosed block comment from line {line_num}")
                break
            line_num += code[i : end + 2].count("\n")
            i = end + 2
            continue

        # Double-quoted string literal
        if ch == '"':
            i, line_num = _consume_quoted_string(code, i, '"', line_num)
            continue

        # Single-quoted literal: full string in JS/TS; short char literal in C/C++/CUDA/Rust/Java/Go
        if ch == "'":
            if is_js_ts:
                i, line_num = _consume_quoted_string(code, i, "'", line_num)
                continue
            end_line = code.find("\n", i + 1)
            limit = min(n, i + 12 if end_line == -1 else min(end_line, i + 12))
            j = i + 1
            closed = False
            while j < limit:
                if code[j] == "\\":
                    j += 2
                    continue
                if code[j] == "'":
                    closed = True
                    j += 1
                    break
                if code[j] in "(){}[];":
                    break
                j += 1
            if closed:
                i = j
                continue
            i += 1
            continue

        # Backtick template literal (JS/TS with ${...}) or raw string (Go)
        if ch == "`":
            if is_js_ts:
                i, line_num, entered = _consume_js_template(code, i + 1, line_num)
                if entered:
                    template_expr_depths.append(len(stack))
                    stack.append(("{", line_num))
                continue
            i += 1
            while i < n:
                c = code[i]
                if not is_go and c == "\\":
                    if i + 1 < n and code[i + 1] == "\n":
                        line_num += 1
                    i += 2
                    continue
                if c == "\n":
                    line_num += 1
                if c == "`":
                    i += 1
                    break
                i += 1
            continue

        if ch in openers:
            stack.append((ch, line_num))
        elif ch in matching:
            if not stack or stack[-1][0] != matching[ch]:
                issues.append(f"Unmatched '{ch}' at line {line_num}")
            else:
                stack.pop()
                if is_js_ts and ch == "}" and template_expr_depths and len(stack) == template_expr_depths[-1]:
                    template_expr_depths.pop()
                    i, line_num, entered = _consume_js_template(code, i + 1, line_num)
                    if entered:
                        template_expr_depths.append(len(stack))
                        stack.append(("{", line_num))
                    continue
        i += 1

    for open_ch, open_line in stack:
        issues.append(f"Unclosed '{open_ch}' from line {open_line}")
    return issues


def check_static_syntax(code: str, language: str) -> Dict[str, Any]:
    """Run deterministic static syntax validation (ast.parse for Python; delimiter checks for brace languages)."""
    if not isinstance(code, str) or not code.strip():
        return {"ok": False, "issues": ["Code snippet is empty"]}

    lang = (language or "").strip().lower()
    if lang in _PYTHON_LANGUAGES or "python" in lang:
        dedented = textwrap.dedent(code)
        try:
            ast.parse(dedented)
            return {"ok": True, "issues": []}
        except SyntaxError as exc:
            return {"ok": False, "issues": [f"Python syntax error at line {exc.lineno}: {exc.msg}"]}

    if lang in _BRACE_LANGUAGES or any(tok in lang for tok in ("c++", "cpp", "cuda", "rust", "typescript", "javascript")):
        issues = _check_balanced_delimiters(code, language=lang)
        return {"ok": len(issues) == 0, "issues": issues}

    return {"ok": True, "issues": []}
