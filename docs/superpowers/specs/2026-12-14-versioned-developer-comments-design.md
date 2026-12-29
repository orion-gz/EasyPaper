# Versioned Gist Developer Comments (short design)

## Intent
Allow maintaining one developer comment per release version in the remote GitHub Gist (`easypaper-comment.json`) so that each version keeps its own note instead of overwriting previous ones. When a user updates across skipped versions (e.g. `1.6.9 → 1.7.2`), they see every developer comment in `(current_version, target_version]` so prior update highlights do not disappear; when updating by a single release (`1.7.1 → 1.7.2`), they see only that single comment without noise.

## Goals / Non-goals / Anti-goals
- **Goals**: Version-range developer comment lookup for both Tauri desktop updates and Web (git) update check / post-update notice flows; full backward compatibility with already-shipped apps and legacy flat Gist JSON.
- **Non-goals**: Changing the Gist URL/hosting mechanism; adding an in-app Gist editor; altering Tauri updater mechanics or git commit changelog logic; adding a post-update modal to Tauri desktop.
- **Anti-goals**: Breaking already-shipped apps (`v1.6.9`, `v1.7.0`) when the Gist adopts the new format; showing future versions (`> target_version`) or already-seen versions (`<= current_version`); repeating stale comments on unlisted hotfix releases when `"versions"` is configured.

## Constraints
- Keep `DEFAULT_DEVELOPER_COMMENT_URL` / `DEVELOPER_COMMENT_URL` unchanged; all fetches still go through the local backend to preserve strict frontend CSP parity.
- Already-shipped apps only parse top-level `ko`/`en`/`comment`/`default` keys, so the Gist format must allow optional top-level `ko`/`en` alongside `"versions"`.
- Raise `DEVELOPER_COMMENT_MAX_BYTES` from 16 KB to 64 KB so accumulating many version entries does not hit the byte cap prematurely.
- Network, HTTP, size, or JSON errors continue to fail silently and never block updates.

## Approaches
1. **Picked — Gist `versions` map + version-range accumulation (`current_version < v <= target_version`)**: Store per-version entries under `"versions"` (with optional top-level `ko`/`en` for legacy app compatibility). Single matching version renders as one clean paragraph; multiple skipped versions render newest-first with version labels inside a scrollable list.
2. **Rejected — Exact target-version match only (`v == target_version`)**: Keeps UI single-line, but users skipping versions (`1.6.9 → 1.7.2`) still lose intermediate versions' comments, failing the core goal.
3. **Rejected — Manual history inside a single plain-text comment**: Zero code change, but single-version updaters see old history every time.

## Decisions
- **Gist JSON schema**:
  ```json
  {
    "ko": "최신 버전 요약 (이미 배포된 구버전 앱 호환용, 선택)",
    "en": "Latest summary (optional, for legacy apps)",
    "versions": {
      "1.7.2": { "ko": "로그인 오류를 수정했어요.", "en": "Fixed a login bug." },
      "1.7.1": { "ko": "AI 패널이 보고 있는 화면을 이해해요.", "en": "AI panel now understands the current page." }
    }
  }
  ```
  - Leading `v`/`V` on version keys and parameters is normalized (`v1.7.1` → `1.7.1`).
  - Each version entry supports a plain string, a locale dict (`{"ko": ..., "en": ...}`), or `{"enabled": false, ...}`. Top-level `"enabled": false` disables all comments.
  - **Matching rules when `"versions"` dict is present** *(our call)*:
    - Parse semver cores (`major.minor.patch`, numeric tuple comparison so `1.7.10 > 1.7.2`).
    - Both `from_version` and `to_version` are valid semver → return all matching entries with `from_version < v <= to_version`, sorted newest-first.
    - Only `to_version` is valid semver → return exact match `v == to_version` (if present).
    - Neither is valid semver → return the highest valid semver entry in `"versions"` (if any).
    - If `"versions"` is present and a valid version / range matches nothing (e.g. an unlisted hotfix, or `from_version == to_version` on intermediate git commits within the same release) → return empty `[]` (do **not** fall back to top-level `ko`/`en`).
  - **Legacy Gist fallback (no `"versions"` dict)**: preserve exact existing flat JSON / plain-text parsing as a single unversioned item `[{"version": "", "comment": "..."}]`.
- **Backend (`update_checker.py`, `routers/auth.py`)**:
  - Add `parse_developer_comments(raw_text, locale=None, from_version=None, to_version=None) -> list[dict]` and `fetch_developer_comments(...) -> list[dict]`, returning `[{"version": "1.7.2", "comment": "..."}, ...]`.
  - Keep `parse_developer_comment(...) -> str` and `fetch_developer_comment(...) -> str` backward-compatible wrappers.
  - Web (git) release version resolution *(our call)*: read `src-tauri/tauri.conf.json` at the relevant git ref via `git show <ref>:src-tauri/tauri.conf.json` (with local file fallback for `HEAD`).
    - `check_for_update`: `from_version` at `changelog_base`, `to_version` at `origin/main`.
    - `get_post_update_notice`: `from_version` at `last_shown`, `to_version` at `HEAD`.
  - Include `"developer_comments": [...]` in `check_for_update` and `get_post_update_notice` responses alongside the existing `"developer_comment"` string.
  - Extend `GET /api/settings/update-developer-comment` to accept optional `from_version` and `to_version` (plus `version` alias for `to_version`) and return `{"comment": "...", "comments": [...]}`.
- **Frontend (`api.js`, `main.js`, `style.css`)**:
  - `getUpdateDeveloperCommentAPI(locale, { fromVersion, toVersion })` forwards `from_version` and `to_version` query params.
  - `checkTauriUpdate()` passes `{ fromVersion: update.currentVersion, toVersion: update.version }`.
  - `renderUpdateDeveloperComment(boxEl, textEl, commentsOrText)` accepts `Array<{version, comment}>` or legacy `string`:
    - 0 entries → hide box.
    - 1 entry → render as single clean text inside `textEl` (preserving existing layout and tests).
    - 2+ entries → render a scrollable list of versioned items (`vX.Y.Z` badge + comment text) inside the existing comment box.

## Left to the Builder
- Exact CSS styling for multi-entry version badges and scroll container matching existing `.update-dev-comment` tokens.
- Exact semver tuple parsing edge cases (e.g. prerelease tags, non-semver keys ignored gracefully).
- Unit tests (`backend/tests/test_update_checker.py`) and Playwright E2E tests (`frontend/tests/e2e/update-notifications.spec.js`) covering single-version, multi-version range, unlisted hotfix, legacy flat Gist, and Tauri query-param forwarding.
