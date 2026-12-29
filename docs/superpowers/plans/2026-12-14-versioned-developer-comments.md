# Versioned Gist Developer Comments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Support per-version developer comments in the remote Gist (`easypaper-comment.json`) so updates display every comment in `(from_version, to_version]` while remaining backward-compatible with legacy Gists and already-shipped app binaries.

**Architecture:** Extend `backend/services/update_checker.py` with semver-aware `parse_developer_comments` / `fetch_developer_comments` returning structured `[{"version", "comment"}]` entries alongside backward-compatible singular string wrappers, resolve git release versions from `src-tauri/tauri.conf.json` for web updates, accept `from_version` / `to_version` query params on `/api/settings/update-developer-comment` for Tauri desktop, and upgrade `renderUpdateDeveloperComment` in `frontend/src/main.js` to render single-entry text cleanly or multi-entry versioned lists with scrolling.

**Tech Stack:** Python 3.12, FastAPI, httpx, pytest; Vanilla ES Modules (Vite), CSS, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-versioned-developer-comments-design.md`

## Global Constraints

- Keep `DEFAULT_DEVELOPER_COMMENT_URL` and `DEVELOPER_COMMENT_URL` unchanged; all remote Gist fetches stay in the backend (strict CSP parity).
- Preserve compatibility with already-shipped apps (`v1.6.9`, `v1.7.0`) that only read top-level `ko`/`en`/`comment`/`default` keys, and with legacy flat Gists lacking `"versions"`.
- Raise `DEVELOPER_COMMENT_MAX_BYTES` from `16384` to `65536` (64 KB).
- Network, HTTP, size, or JSON errors must fail silently (return `[]` / `""`) and never block updates.
- Backend pytest command: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest ...` (remove untracked `backend/easypaper.db` if generated during tests).

## Review Focus

- Leading `v`/`V` prefixes and prerelease tags (e.g. `v1.7.1-rc.1 < 1.7.1`) plus malformed non-semver keys inside `"versions"` must be normalized or ignored without crashing.
- Multi-digit semver segments (`1.7.10` vs `1.7.2`, `1.10.0` vs `1.9.0`) must compare numerically, never lexicographically.
- When `"versions"` is present alongside top-level `ko`/`en`, an unlisted hotfix (`1.7.0 → 1.7.1`) or same-release intermediate git commit (`1.7.0 → 1.7.0`) must return `[]` / `""`, never fall back to top-level `ko`/`en`.
- Disabled (`enabled: false`), empty, or locale-less entries inside `"versions"` must be skipped individually while top-level `enabled: false` disables all comments.
- Frontend rendering must use `textContent` (never `innerHTML`) for version badges and comment text, and cleanly clear previous DOM nodes when switching between multi-entry, single-entry, and hidden states.

---

### Task 1: Versioned Gist Comment Parser & Fetcher

**Files:**
- Modify: `backend/services/update_checker.py`
- Modify: `backend/config.py:58-75`
- Test: `backend/tests/test_update_checker.py`

**Interfaces:**
- Produces in `backend/services/update_checker.py`:
  - `DEVELOPER_COMMENT_MAX_BYTES = 65536`
  - `format_developer_comments(entries: list[dict[str, str]]) -> str`
  - `parse_developer_comments(raw_text: str, locale: Optional[str] = None, from_version: Optional[str] = None, to_version: Optional[str] = None) -> list[dict[str, str]]`
  - `parse_developer_comment(raw_text: str, locale: Optional[str] = None, from_version: Optional[str] = None, to_version: Optional[str] = None) -> str`
  - `async def fetch_developer_comments(locale: Optional[str] = None, from_version: Optional[str] = None, to_version: Optional[str] = None, timeout: float = DEVELOPER_COMMENT_TIMEOUT_SECONDS) -> list[dict[str, str]]`
  - `async def fetch_developer_comment(locale: Optional[str] = None, from_version: Optional[str] = None, to_version: Optional[str] = None, timeout: float = DEVELOPER_COMMENT_TIMEOUT_SECONDS) -> str`

- [ ] **Step 1: Write failing unit tests in `backend/tests/test_update_checker.py`**

Add tests importing `parse_developer_comments`, `fetch_developer_comments`, `format_developer_comments` that verify:
1. `test_parse_developer_comments_version_range_and_sorting`:
   - Gist with top-level `ko`/`en` AND `"versions"` containing `"1.7.0"`, `"v1.7.2"`, `"1.7.10"`, `"1.7.1-rc.1"`, `"1.7.1"`, `"invalid-key"`.
   - `from_version="1.7.0", to_version="1.7.10", locale="ko"` returns `["1.7.10", "1.7.2", "1.7.1", "1.7.1-rc.1"]` in newest-first order (numeric semver, `v` stripped, prerelease < release, invalid key ignored).
   - `from_version="v1.7.2", to_version="v1.7.10", locale="en"` returns only `[{"version": "1.7.10", "comment": ...}]`.
   - `from_version="1.7.10", to_version="1.7.10"` returns `[]` (no fallback to top-level `ko`/`en`).
   - `from_version="1.7.10", to_version="1.7.11"` (unlisted hotfix) returns `[]` (no fallback to top-level `ko`/`en`).
2. `test_parse_developer_comments_single_target_disabled_and_legacy`:
   - Only `to_version="1.7.2"` (no `from_version`) returns exact match `[{"version": "1.7.2", ...}]`; unlisted `to_version="1.7.99"` returns `[]`.
   - Neither `from_version` nor `to_version` (or non-semver values) returns highest semver entry in `"versions"`.
   - Per-version `{"enabled": false, "ko": "숨김"}` and empty string entries are skipped without affecting other versions in range; top-level `{"enabled": false, "versions": {...}}` returns `[]`.
   - Plain string entry inside `"versions"` (`"1.7.1": "직접 문구"`) works.
   - Legacy flat JSON `{"ko": "구형", "en": "Legacy"}` and plain text return `[{"version": "", "comment": "..."}]` regardless of `from_version`/`to_version`.
3. `test_format_developer_comments_and_max_bytes`:
   - `format_developer_comments([]) == ""`
   - `format_developer_comments([{"version": "1.7.2", "comment": "하나"}]) == "하나"`
   - `format_developer_comments([{"version": "1.7.2", "comment": "둘"}, {"version": "1.7.1", "comment": "하나"}]) == "v1.7.2: 둘\nv1.7.1: 하나"`
   - `fetch_developer_comments` forwards `from_version` / `to_version`, accepts payloads > 16 KB and <= 64 KB, and rejects > 64 KB.

- [ ] **Step 2: Run new tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest tests/test_update_checker.py -q`
Expected: FAIL (`ImportError: cannot import name 'parse_developer_comments'`).

- [ ] **Step 3: Implement semver parsing, `parse_developer_comments`, `format_developer_comments`, `fetch_developer_comments` in `backend/services/update_checker.py` and document Gist format in `backend/config.py`**

- Raise `DEVELOPER_COMMENT_MAX_BYTES = 65536`.
- Add `_parse_semver(version: Optional[str]) -> Optional[tuple[tuple[int, int, int], int, tuple]]` normalizing optional leading `v`/`V`, parsing `major.minor.patch` integers and optional prerelease identifiers so `1.7.1-rc.1 < 1.7.1` and `1.7.2 < 1.7.10`, returning `None` for non-semver values.
- Extract `_extract_localized_comment(value: object, norm_locale: str) -> str` handling plain strings, `enabled: false`, direct keys (`comment`/`message`/`text`), and locale fallback (`norm_locale`, `default`, `en`, `ko`).
- Implement `parse_developer_comments(...) -> list[dict[str, str]]`, `format_developer_comments(...) -> str`, `parse_developer_comment(...) -> str`, `fetch_developer_comments(...)`, and `fetch_developer_comment(...)`.
- Update the explanatory comment above `DEFAULT_DEVELOPER_COMMENT_URL` in `backend/config.py` with the `versions` JSON format.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest tests/test_update_checker.py -q`
Expected: PASS (all existing + new tests pass).

- [ ] **Step 5: Commit Task 1**

```bash
git add backend/services/update_checker.py backend/config.py backend/tests/test_update_checker.py
git commit -m "feat(update): support version-range developer comments in Gist parser"
```

---

### Task 2: Wire Version-Range Lookup into Web Update Checks & Tauri Endpoint

**Files:**
- Modify: `backend/services/update_checker.py`
- Modify: `backend/routers/auth.py:1659-1672`
- Test: `backend/tests/test_update_checker.py`

**Interfaces:**
- Consumes from Task 1: `fetch_developer_comments`, `format_developer_comments`.
- Produces:
  - `check_for_update(locale=None)` returns `"developer_comments": list[dict[str, str]]` alongside `"developer_comment": str` (populated using `_get_release_version_at_ref(changelog_base)` and `_get_release_version_at_ref("origin/main")`; `[]` / `""` when no update or error).
  - `get_post_update_notice(locale=None)` returns `"developer_comments": list[dict[str, str]]` alongside `"developer_comment": str` (populated using `_get_release_version_at_ref(last_shown)` and `_get_release_version_at_ref("HEAD")`; `[]` / `""` when `show` is `False`).
  - `GET /api/settings/update-developer-comment` accepts query params `locale`, `from_version`, `to_version`, `version` (alias for `to_version` when `to_version` is omitted) and returns `{"comment": str, "comments": list[dict[str, str]]}`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_update_checker.py`**

Add tests verifying:
1. `test_check_for_update_passes_release_versions_and_returns_developer_comments`:
   - Mock `_run_git` so `git show <base>:src-tauri/tauri.conf.json` returns `{"version": "1.6.9"}` and `git show origin/main:src-tauri/tauri.conf.json` returns `{"version": "1.7.1"}`.
   - Verify `fetch_developer_comments` is called with `from_version="1.6.9"`, `to_version="1.7.1"`, `locale="ko"`.
   - Verify response contains both `"developer_comments"` list and formatted `"developer_comment"` string.
   - Verify no-update path includes `"developer_comments": []`.
2. `test_post_update_notice_passes_release_versions_and_returns_developer_comments`:
   - Mock `db_get_meta("last_shown_update_version")` to `"abc1111"`, `HEAD` to `"def2222"`, `git show abc1111:src-tauri/tauri.conf.json` → `"1.6.9"`, `git show HEAD:src-tauri/tauri.conf.json` → `"1.7.1"`.
   - Verify `fetch_developer_comments` receives `from_version="1.6.9"`, `to_version="1.7.1"`, and response includes `"developer_comments"` and `"developer_comment"`.
3. `test_update_developer_comment_endpoint_version_params`:
   - `GET /api/settings/update-developer-comment?locale=ko&from_version=1.6.9&to_version=1.7.2` forwards `locale`, `from_version`, `to_version` and returns `{"comment": "v1.7.2: ...\nv1.7.1: ...", "comments": [...]}`.
   - `GET /api/settings/update-developer-comment?version=1.7.2` treats `version` as `to_version`.
   - Existing `test_update_developer_comment_endpoint` updated or kept passing with backward-compatible response shape (`comment` + `comments`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest tests/test_update_checker.py -q`
Expected: FAIL.

- [ ] **Step 3: Implement `_get_release_version_at_ref`, wire `check_for_update` / `get_post_update_notice`, and update `/api/settings/update-developer-comment` in `backend/routers/auth.py`**

- `_get_release_version_at_ref(ref: str) -> Optional[str]` runs `git show {ref}:src-tauri/tauri.conf.json` (and for `HEAD`, falls back to reading `Path(get_project_root()) / "src-tauri" / "tauri.conf.json"` if `git show` fails), parsing `version` safely.
- In `check_for_update` and `get_post_update_notice`, resolve `from_ver` and `to_ver` concurrently with `_get_changelog`, then call `fetch_developer_comments(locale=locale, from_version=from_ver, to_version=to_ver)` and populate both `"developer_comments"` and `"developer_comment": format_developer_comments(developer_comments)` (plus `"developer_comments": []` on all early return dicts).
- In `backend/routers/auth.py`, update `get_update_developer_comment_endpoint` to accept `from_version: str | None = None`, `to_version: str | None = None`, `version: str | None = None`, resolve `target = to_version or version`, call `fetch_developer_comments(...)`, and return `{"comment": format_developer_comments(comments), "comments": comments}`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest tests/test_update_checker.py -q`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add backend/services/update_checker.py backend/routers/auth.py backend/tests/test_update_checker.py
git commit -m "feat(update): pass version range in web and desktop comment endpoints"
```

---

### Task 3: Frontend API, Multi-Version Comment Rendering & E2E Tests

**Files:**
- Modify: `frontend/index.html:732-738,766-772,1622-1628,1661-1667`
- Modify: `frontend/src/api.js:947-956`
- Modify: `frontend/src/main.js:6040-6070,6160-6177,6200-6215,6362-6382,6540-6575`
- Modify: `frontend/src/style.css:7930-7960`
- Test: `frontend/tests/e2e/update-notifications.spec.js`
- Modify: `frontend/tests/e2e/helpers.js:91-97`

**Interfaces:**
- Consumes from Task 2:
  - `GET /api/settings/update-developer-comment?from_version=...&to_version=...` → `{"comment": str, "comments": [{"version": str, "comment": str}]}`
  - `GET /api/settings/update-check` → `{..., developer_comment: str, developer_comments: [{"version": str, "comment": str}]}`
  - `GET /api/settings/post-update-notice` → `{..., developer_comment: str, developer_comments: [{"version": str, "comment": str}]}`
- Produces:
  - `getUpdateDeveloperCommentAPI(locale = '', { fromVersion = '', toVersion = '' } = {})`
  - `fetchUpdateDeveloperCommentSafe({ fromVersion = '', toVersion = '' } = {})` returning normalized `Array<{version: string, comment: string}>`
  - `renderUpdateDeveloperComment(boxEl, textEl, commentsOrText)` rendering:
    - 0 valid entries → `textEl.replaceChildren()`, hide `boxEl`.
    - 1 valid entry → `textEl.replaceChildren()`, `textEl.textContent = entry.comment`, show `boxEl`.
    - 2+ valid entries → `textEl.replaceChildren(ul)` where each `<li class="update-dev-comment-item">` contains `<span class="update-dev-comment-version">v{version}</span>` (when `version` non-empty) and `<span class="update-dev-comment-item-text">{comment}</span>` using `textContent` only; show `boxEl`.

- [ ] **Step 1: Add failing E2E tests in `frontend/tests/e2e/update-notifications.spec.js`**

Extend `mockUpdateEndpoints` to accept optional `developerComments` / `postUpdateDeveloperComments` arrays, and add E2E tests verifying:
1. Web update modal and Settings panel render multiple skipped-version comments (`v1.7.2`, `v1.7.1`) as `.update-dev-comment-item` list entries, then cleanly switch to a single plain comment and then hidden on subsequent checks (verifying no leaked DOM nodes and XSS-safe text rendering with `<img onerror=...>`).
2. Tauri desktop update check forwards `from_version=1.6.8` and `to_version=1.7.0` query params to `/api/settings/update-developer-comment` and renders multi-version comments in both `#update-available-dev-comment` and `#tauri-update-dev-comment`.

- [ ] **Step 2: Build frontend and run E2E test to verify the new tests fail**

Run: `cd frontend && npm run build && npx playwright test tests/e2e/update-notifications.spec.js`
Expected: FAIL on the new multi-version and query-param assertions.

- [ ] **Step 3: Implement frontend changes**

- `frontend/index.html`: change the four `<p id="...-dev-comment-text" class="update-dev-comment-text"></p>` elements to `<div id="...-dev-comment-text" class="update-dev-comment-text"></div>` so block `<ul>` children are valid HTML5.
- `frontend/src/api.js`: update `getUpdateDeveloperCommentAPI(locale = '', { fromVersion = '', toVersion = '' } = {})` to append `from_version` and `to_version` via `URLSearchParams` when non-empty.
- `frontend/src/main.js`:
  - Update `fetchUpdateDeveloperCommentSafe({ fromVersion = '', toVersion = '' } = {})` to pass `{ fromVersion, toVersion }` and return `Array.isArray(res?.comments) ? res.comments : (res?.comment ? [{ version: '', comment: res.comment }] : [])`.
  - Pass `{ fromVersion: update.currentVersion, toVersion: update.version }` in `checkTauriUpdate`.
  - Update `renderUpdateDeveloperComment(boxEl, textEl, commentsOrText)` to normalize both arrays and legacy strings, clear via `replaceChildren()`, render plain `textContent` for 1 entry and a `<ul class="update-dev-comment-list">` for 2+ entries (using `textContent` exclusively).
  - Pass `result.developer_comments ?? result.developer_comment` in web update check, auto-check, and post-update notice handlers.
- `frontend/src/style.css`: add `.update-dev-comment-list`, `.update-dev-comment-item`, `.update-dev-comment-version`, and `.update-dev-comment-item-text` styles with `max-height: 160px; overflow-y: auto;` matching existing `.update-dev-comment` tokens.
- `frontend/tests/e2e/helpers.js`: include `developer_comments: []` in mock post-update-notice and `comments: []` in mock update-developer-comment responses (matching the new API shape while remaining compatible with `**/api/settings/update-developer-comment*` URLs).

- [ ] **Step 4: Build frontend and run unit + E2E tests**

Run: `cd frontend && npm run test:unit && npm run build && npx playwright test tests/e2e/update-notifications.spec.js tests/e2e/update-onboarding.spec.js`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add frontend/index.html frontend/src/api.js frontend/src/main.js frontend/src/style.css frontend/tests/e2e/update-notifications.spec.js frontend/tests/e2e/helpers.js
git commit -m "feat(update): render version-range developer comments in web and desktop UI"
```

---

### Final Verification

- [ ] Run backend test suite: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider --ignore=tests/test_ssh_connections.py --ignore=tests/test_ssh_integration.py` (clean up `backend/easypaper.db` if untracked).
- [ ] Run frontend unit tests, build (`validate:i18n` + `vite build`), and update Playwright specs.
- [ ] Run fresh whole-branch code review and fix any Critical/Important findings via TDD.
