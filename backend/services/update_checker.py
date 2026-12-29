"""
자동 업데이트 확인 서비스
- 현재 실행 중인 커밋(버전) 조회
- 원격(origin/main)과 비교해 새 버전 존재 여부 및 변경 로그(커밋 목록) 조회
- 업데이트 확인 주기 설정 및 마지막 확인 시각, 마지막으로 안내한 버전을
  app_meta 테이블에 저장/조회
"""

import asyncio
import json
import logging
from pathlib import Path
import re
import subprocess
import sys
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import urlparse

import httpx

from config import get_developer_comment_url, get_project_root
from services.db import db_get_meta, db_set_meta

logger = logging.getLogger(__name__)

VALID_INTERVALS = ("daily", "weekly", "never")
DEFAULT_INTERVAL = "weekly"
FRONTEND_BUILD_COMMIT_FILENAME = ".build-commit"
DEVELOPER_COMMENT_TIMEOUT_SECONDS = 3.0
DEVELOPER_COMMENT_MAX_BYTES = 65536
DEVELOPER_COMMENT_MAX_LENGTH = 280
_SEMVER_RE = re.compile(
    r"^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$"
)

_current_version_cache: Optional[str] = None
_current_version_date_cache: Optional[str] = None


def get_frontend_build_commit() -> Optional[str]:
    """frontend/dist/.build-commit에 기록된 프론트엔드 빌드 커밋 해시를 반환한다."""
    if getattr(sys, "frozen", False):
        return None
    marker_path = Path(get_project_root()) / "frontend" / "dist" / FRONTEND_BUILD_COMMIT_FILENAME
    try:
        sha = marker_path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if 7 <= len(sha) <= 40 and all(ch in "0123456789abcdef" for ch in sha.lower()):
        return sha
    return None


def _commits_match(sha_a: str, sha_b: str) -> bool:
    a = sha_a.strip().lower()
    b = sha_b.strip().lower()
    return bool(a and b and (a.startswith(b) or b.startswith(a)))


async def _run_git(*args: str, timeout: float = 30.0) -> tuple[int, str, str]:
    """git 명령을 프로젝트 루트에서 실행하고 (returncode, stdout, stderr)를 반환합니다."""
    import os

    project_root = get_project_root()
    git_env = os.environ.copy()
    git_env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        cfg_count = int(git_env.get("GIT_CONFIG_COUNT", "0"))
    except ValueError:
        cfg_count = 0
    git_env[f"GIT_CONFIG_KEY_{cfg_count}"] = "safe.directory"
    git_env[f"GIT_CONFIG_VALUE_{cfg_count}"] = project_root
    git_env["GIT_CONFIG_COUNT"] = str(cfg_count + 1)

    try:
        proc = await asyncio.create_subprocess_exec(
            "git", *args,
            cwd=project_root,
            env=git_env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as exc:
        return 1, "", str(exc)
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except Exception:
            pass
        await proc.wait()
        return 1, "", "git 명령이 시간 초과되었습니다."
    return (
        proc.returncode,
        stdout.decode("utf-8", errors="replace").strip(),
        stderr.decode("utf-8", errors="replace").strip(),
    )


async def get_current_version() -> str:
    """설치형 앱의 릴리스 버전 또는 현재 실행 중인 커밋의 짧은 해시를 반환합니다.

    실행 중에는 바뀌지 않는 값이라(재시작해야 새 버전이 반영됨) 최초 1회만
    계산해 캐시한다.
    """
    global _current_version_cache
    if _current_version_cache:
        return _current_version_cache
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        metadata_path = Path(sys._MEIPASS) / "app-metadata" / "tauri.conf.json"
        try:
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            version = metadata.get("version")
            if isinstance(version, str) and version.strip():
                _current_version_cache = version.strip()
                return _current_version_cache
        except (OSError, ValueError, AttributeError):
            pass
    code, out, _ = await _run_git("rev-parse", "--short", "HEAD")
    _current_version_cache = out if code == 0 and out else "unknown"
    return _current_version_cache


async def get_current_version_date() -> Optional[str]:
    """현재 실행 중인 커밋의 날짜(YYYY-MM-DD)를 반환합니다. 버전 해시 자체는 그대로
    두고, 화면에 표시할 때 사람이 읽기 쉽도록 날짜를 함께 보여주기 위한 값이다."""
    global _current_version_date_cache
    if _current_version_date_cache:
        return _current_version_date_cache
    _current_version_date_cache = await _get_commit_date("HEAD")
    return _current_version_date_cache


async def _get_commit_date(ref: str) -> Optional[str]:
    code, out, _ = await _run_git("log", "-1", "--format=%cd", "--date=format:%Y-%m-%d", ref)
    return out if code == 0 and out else None


def _normalize_comment_line(value: object) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = " ".join(value.split()).strip()
    if not cleaned:
        return ""
    if len(cleaned) > DEVELOPER_COMMENT_MAX_LENGTH:
        return cleaned[: DEVELOPER_COMMENT_MAX_LENGTH - 1].rstrip() + "…"
    return cleaned


def _parse_semver(version: Optional[str]) -> Optional[tuple[tuple[int, int, int], int, tuple]]:
    """SemVer 문자열(선택적 선행 v/V 허용)을 비교 가능한 튜플로 변환한다.

    SemVer 2.0.0 우선순위를 따른다:
    - major/minor/patch는 숫자로 비교(1.7.10 > 1.7.2)
    - 프리릴리스(1.7.1-rc.1)는 동일 코어의 정식 릴리스(1.7.1)보다 낮다
    - 형식이 맞지 않으면 None을 반환한다
    """
    if not isinstance(version, str):
        return None
    stripped = version.strip()
    match = _SEMVER_RE.match(stripped)
    if not match:
        return None
    core = (int(match.group(1)), int(match.group(2)), int(match.group(3)))
    prerelease = match.group(4)
    if not prerelease:
        return (core, 1, ())
    parts = tuple(
        (0, int(token)) if token.isdigit() else (1, token.lower())
        for token in prerelease.split(".")
        if token
    )
    return (core, 0, parts)


def _canonical_version_label(version: str) -> str:
    stripped = version.strip()
    if stripped.startswith(("v", "V")):
        return stripped[1:]
    return stripped


def _extract_localized_comment(value: object, norm_locale: str) -> str:
    if isinstance(value, str):
        return _normalize_comment_line(value)
    if not isinstance(value, dict):
        return ""
    if value.get("enabled") is False:
        return ""
    target: dict = value
    for direct_key in ("comment", "message", "text"):
        val = target.get(direct_key)
        if isinstance(val, str):
            return _normalize_comment_line(val)
        if isinstance(val, dict):
            if val.get("enabled") is False:
                return ""
            target = val
            break
    candidate_keys = []
    if norm_locale:
        candidate_keys.append(norm_locale)
    for fallback_key in ("default", "en", "ko"):
        if fallback_key not in candidate_keys:
            candidate_keys.append(fallback_key)
    for key in candidate_keys:
        normalized = _normalize_comment_line(target.get(key))
        if normalized:
            return normalized
    return ""


def format_developer_comments(entries: list[dict[str, str]]) -> str:
    """구조화된 버전별 코멘트 목록을 단일 문자열로 포맷한다.

    항목이 1개면 기존 UI/호출부와의 호환을 위해 버전 프리픽스 없이 본문만
    반환하고, 2개 이상이면 최신순으로 각 줄 앞에 ``v<version>: ``을 붙인다.
    """
    valid = [
        (
            (item.get("version") or "").strip() if isinstance(item, dict) else "",
            _normalize_comment_line(item.get("comment") if isinstance(item, dict) else ""),
        )
        for item in (entries or [])
    ]
    valid = [(ver, text) for ver, text in valid if text]
    if not valid:
        return ""
    if len(valid) == 1:
        return valid[0][1]
    return "\n".join(f"v{ver}: {text}" if ver else text for ver, text in valid)


def parse_developer_comments(
    raw_text: str,
    locale: Optional[str] = None,
    from_version: Optional[str] = None,
    to_version: Optional[str] = None,
) -> list[dict[str, str]]:
    """GitHub Gist 등의 원격 텍스트(일반 텍스트, 구형 flat JSON, 또는 버전별 JSON)에서
    표시할 개발자 코멘트 목록 ``[{"version": "...", "comment": "..."}]``을 추출합니다.

    지원 형식:
    - 버전별 JSON:
      ``{"ko": "구버전 호환(선택)", "versions": {"1.7.2": {"ko": "...", "en": "..."}, ...}}``
      - ``from_version``과 ``to_version``이 모두 유효한 SemVer면 ``from < v <= to`` 구간을 최신순 반환
      - ``to_version``만 유효하면 정확히 일치하는 버전 1건 반환
      - 둘 다 없거나 SemVer가 아니면 등록된 가장 높은 버전 1건 반환
      - ``versions``가 존재하지만 해당 구간/버전에 일치하는 항목이 없으면 최상위 키로 폴백하지 않고 ``[]`` 반환
    - 구형 flat JSON / 일반 텍스트: ``[{"version": "", "comment": "..."}]`` 반환
    """
    if not isinstance(raw_text, str):
        return []
    stripped = raw_text.strip()
    if not stripped:
        return []

    norm_locale = (locale or "").strip().lower().split("-", 1)[0].split("_", 1)[0]

    if stripped.startswith("{"):
        try:
            payload = json.loads(stripped)
        except ValueError:
            payload = None
        if isinstance(payload, dict):
            if payload.get("enabled") is False:
                return []
            versions_map = payload.get("versions")
            if isinstance(versions_map, dict):
                parsed_entries: dict[tuple, tuple[str, str]] = {}
                for ver_key, entry_val in versions_map.items():
                    if not isinstance(ver_key, str):
                        continue
                    sem_key = _parse_semver(ver_key)
                    if sem_key is None:
                        continue
                    comment_text = _extract_localized_comment(entry_val, norm_locale)
                    if not comment_text:
                        continue
                    parsed_entries[sem_key] = (_canonical_version_label(ver_key), comment_text)

                if not parsed_entries:
                    return []

                from_key = _parse_semver(from_version)
                to_key = _parse_semver(to_version)

                if from_key is not None and to_key is not None:
                    matched_keys = [k for k in parsed_entries if from_key < k <= to_key]
                elif to_key is not None:
                    matched_keys = [k for k in parsed_entries if k == to_key]
                elif from_key is not None:
                    matched_keys = [k for k in parsed_entries if k > from_key]
                else:
                    matched_keys = [max(parsed_entries)]

                matched_keys.sort(reverse=True)
                return [
                    {"version": parsed_entries[k][0], "comment": parsed_entries[k][1]}
                    for k in matched_keys
                ]

            comment = _extract_localized_comment(payload, norm_locale)
            return [{"version": "", "comment": comment}] if comment else []

    comment = _normalize_comment_line(stripped)
    return [{"version": "", "comment": comment}] if comment else []


def parse_developer_comment(
    raw_text: str,
    locale: Optional[str] = None,
    from_version: Optional[str] = None,
    to_version: Optional[str] = None,
) -> str:
    """``parse_developer_comments``의 단일 문자열 호환 래퍼입니다."""
    return format_developer_comments(
        parse_developer_comments(
            raw_text,
            locale=locale,
            from_version=from_version,
            to_version=to_version,
        )
    )


async def fetch_developer_comments(
    locale: Optional[str] = None,
    from_version: Optional[str] = None,
    to_version: Optional[str] = None,
    timeout: float = DEVELOPER_COMMENT_TIMEOUT_SECONDS,
) -> list[dict[str, str]]:
    """설정된 원격 URL(예: GitHub Gist Raw URL)에서 버전별 개발자 코멘트 목록을 가져옵니다.

    URL이 미설정이거나, 응답이 비어 있거나, 네트워크/HTTP 오류가 발생해도 예외를
    내지 않고 빈 목록(``[]``)을 반환해 업데이트 흐름을 방해하지 않습니다.
    """
    url = get_developer_comment_url()
    if not url:
        return []
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return []

    try:
        async with httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=True,
            headers={"Cache-Control": "no-cache"},
        ) as client:
            resp = await client.get(url)
        if resp.status_code != 200:
            return []
        content_type = (resp.headers.get("content-type") or "").lower()
        if "text/html" in content_type:
            return []
        if len(resp.content) > DEVELOPER_COMMENT_MAX_BYTES:
            return []
        return parse_developer_comments(
            resp.text,
            locale=locale,
            from_version=from_version,
            to_version=to_version,
        )
    except Exception as exc:
        logger.debug("개발자 코멘트 조회 실패(무시됨): %s", exc)
        return []


async def fetch_developer_comment(
    locale: Optional[str] = None,
    from_version: Optional[str] = None,
    to_version: Optional[str] = None,
    timeout: float = DEVELOPER_COMMENT_TIMEOUT_SECONDS,
) -> str:
    """``fetch_developer_comments``의 단일 문자열 호환 래퍼입니다."""
    return format_developer_comments(
        await fetch_developer_comments(
            locale=locale,
            from_version=from_version,
            to_version=to_version,
            timeout=timeout,
        )
    )


async def _get_release_version_at_ref(ref: Optional[str]) -> Optional[str]:
    """지정한 git ref(또는 SemVer 문자열)의 릴리스 버전(``tauri.conf.json``)을 반환한다."""
    if not isinstance(ref, str) or not ref.strip():
        return None
    stripped = ref.strip()
    if _parse_semver(stripped) is not None:
        return _canonical_version_label(stripped)
    code, out, _ = await _run_git("show", f"{stripped}:src-tauri/tauri.conf.json")
    if code == 0 and out:
        try:
            payload = json.loads(out)
            version = payload.get("version")
            if isinstance(version, str) and version.strip():
                return _canonical_version_label(version)
        except (ValueError, AttributeError):
            pass
    if stripped == "HEAD":
        local_path = Path(get_project_root()) / "src-tauri" / "tauri.conf.json"
        try:
            payload = json.loads(local_path.read_text(encoding="utf-8"))
            version = payload.get("version")
            if isinstance(version, str) and version.strip():
                return _canonical_version_label(version)
        except (OSError, ValueError, AttributeError):
            pass
    return None


async def check_for_update(locale: Optional[str] = None) -> dict:
    """원격 origin/main을 fetch해 현재 버전과 비교합니다.

    반환값: {ok, current_version, current_version_date, latest_version,
    latest_version_date, update_available, changelog, developer_comment,
    developer_comments, error?}
    changelog는 현재 버전에는 없고 최신 버전에는 있는 커밋들의 {sha, subject} 목록
    (오래된 순 → 최신 순). *_version_date는 해시 자체는 그대로 두고 화면에 표시할
    때 사람이 읽기 쉽도록 덧붙이는 커밋 날짜(YYYY-MM-DD)다.
    """
    current_version = await get_current_version()
    current_version_date = await get_current_version_date()

    fetch_code, _, fetch_err = await _run_git("fetch", "origin", "main")
    if fetch_code != 0:
        return {
            "ok": False,
            "current_version": current_version,
            "current_version_date": current_version_date,
            "latest_version": current_version,
            "latest_version_date": current_version_date,
            "update_available": False,
            "changelog": [],
            "developer_comment": "",
            "developer_comments": [],
            "error": f"원격 저장소 확인 실패: {fetch_err or '알 수 없는 오류'}",
        }

    latest_code, latest_out, latest_err = await _run_git("rev-parse", "--short", "origin/main")
    if latest_code != 0 or not latest_out:
        return {
            "ok": False,
            "current_version": current_version,
            "current_version_date": current_version_date,
            "latest_version": current_version,
            "latest_version_date": current_version_date,
            "update_available": False,
            "changelog": [],
            "developer_comment": "",
            "developer_comments": [],
            "error": f"최신 버전 확인 실패: {latest_err or '알 수 없는 오류'}",
        }
    latest_version = latest_out

    db_set_meta("last_update_checked_at", datetime.now(timezone.utc).isoformat())

    effective_current = current_version
    effective_current_date = current_version_date
    changelog_base = current_version

    # git HEAD는 최신인데 프론트엔드 dist가 이전 커밋에서 멈춰 있는 경우(.build-commit 불일치)
    # 업데이트 가능 상태로 보고해 웹 UI에서 재빌드·적용을 실행할 수 있게 한다.
    built_commit = get_frontend_build_commit()
    if built_commit and _commits_match(current_version, latest_version) and not _commits_match(built_commit, latest_version):
        short_code, short_out, _ = await _run_git("rev-parse", "--short", built_commit)
        effective_current = short_out if short_code == 0 and short_out else built_commit[:len(latest_version)]
        effective_current_date = await _get_commit_date(built_commit) or current_version_date
        changelog_base = built_commit

    if _commits_match(effective_current, latest_version):
        return {
            "ok": True,
            "current_version": effective_current,
            "current_version_date": effective_current_date,
            "latest_version": latest_version,
            "latest_version_date": effective_current_date,
            "update_available": False,
            "changelog": [],
            "developer_comment": "",
            "developer_comments": [],
        }

    latest_version_date, changelog, from_release, to_release = await asyncio.gather(
        _get_commit_date("origin/main"),
        _get_changelog(changelog_base, "origin/main"),
        _get_release_version_at_ref(changelog_base),
        _get_release_version_at_ref("origin/main"),
    )
    developer_comments = await fetch_developer_comments(
        locale=locale,
        from_version=from_release,
        to_version=to_release,
    )
    return {
        "ok": True,
        "current_version": effective_current,
        "current_version_date": effective_current_date,
        "latest_version": latest_version,
        "latest_version_date": latest_version_date,
        "update_available": True,
        "changelog": changelog,
        "developer_comment": format_developer_comments(developer_comments),
        "developer_comments": developer_comments,
    }


async def _get_changelog(from_ref: str, to_ref: str) -> list[dict]:
    """from_ref(제외)부터 to_ref(포함)까지의 커밋 목록을 오래된 순으로 반환합니다.

    머지 커밋("Merge pull request ...")은 실제 작업 내용이 아니라 노이즈이므로
    --no-merges로 제외한다.
    """
    code, out, _ = await _run_git(
        "log", "--no-merges", "--pretty=format:%h|%s", f"{from_ref}..{to_ref}"
    )
    if code != 0 or not out:
        return []
    entries = []
    for line in reversed(out.splitlines()):
        if "|" not in line:
            continue
        sha, _, subject = line.partition("|")
        subject = subject.strip()
        if subject:
            entries.append({"sha": sha.strip(), "subject": subject})
    return entries


async def get_repository_changelog_markdown() -> Optional[str]:
    """현재 체크아웃의 커밋 이력을 날짜별 Markdown으로 생성합니다.

    CHANGELOG.md를 사람이 매번 갱신하지 않아도 설정 > 정보에 현재 실행 중인
    코드까지 반영하기 위한 값이다. Git 메타데이터가 없는 패키지 실행 환경에서는
    호출자가 번들된 CHANGELOG.md를 사용할 수 있도록 None을 반환한다.
    """
    code, out, _ = await _run_git(
        "log", "--no-merges", "--date=short",
        "--pretty=format:%cd%x1f%h%x1f%s", "HEAD",
    )
    if code != 0 or not out:
        return None

    lines = [
        "# Changelog", "",
        "EasyPaper의 Git 커밋 이력에서 자동 생성된 변경 이력입니다.", "",
    ]
    current_date = None
    for line in out.splitlines():
        parts = line.split("\x1f", 2)
        if len(parts) != 3:
            continue
        date, sha, subject = (part.strip() for part in parts)
        if not subject:
            continue
        if date != current_date:
            if current_date is not None:
                lines.append("")
            lines.extend([f"## {date}", ""])
            current_date = date
        lines.append(f"- {subject} (`{sha}`)")

    return "\n".join(lines).rstrip() + "\n" if current_date else None


def get_update_check_config() -> dict:
    interval = db_get_meta("update_check_interval") or DEFAULT_INTERVAL
    if interval not in VALID_INTERVALS:
        interval = DEFAULT_INTERVAL
    return {
        "interval": interval,
        "last_checked_at": db_get_meta("last_update_checked_at"),
    }


def set_update_check_interval(interval: str) -> dict:
    if interval not in VALID_INTERVALS:
        raise ValueError(f"잘못된 확인 주기입니다: {interval}")
    db_set_meta("update_check_interval", interval)
    return get_update_check_config()


async def get_post_update_notice(locale: Optional[str] = None) -> dict:
    """직전 재시작으로 버전이 바뀌었다면(=방금 업데이트됨) 딱 한 번만 안내 정보를
    반환합니다. 이미 안내한 버전이면 show=False를 반환하고, 최초 실행(기록이
    아예 없는 경우)에는 지금 버전을 기준값으로만 저장해두고 안내하지 않습니다
    (업데이트된 게 아니라 그냥 처음 뜬 것이므로).
    """
    current_version = await get_current_version()
    current_version_date = await get_current_version_date()
    last_shown = db_get_meta("last_shown_update_version")

    if last_shown is None:
        db_set_meta("last_shown_update_version", current_version)
        return {
            "show": False,
            "version": current_version,
            "version_date": current_version_date,
            "changelog": [],
            "developer_comment": "",
            "developer_comments": [],
        }

    if last_shown == current_version:
        return {
            "show": False,
            "version": current_version,
            "version_date": current_version_date,
            "changelog": [],
            "developer_comment": "",
            "developer_comments": [],
        }

    changelog, from_release, to_release = await asyncio.gather(
        _get_changelog(last_shown, "HEAD"),
        _get_release_version_at_ref(last_shown),
        _get_release_version_at_ref("HEAD"),
    )
    developer_comments = await fetch_developer_comments(
        locale=locale,
        from_version=from_release,
        to_version=to_release,
    )
    db_set_meta("last_shown_update_version", current_version)
    return {
        "show": True,
        "version": current_version,
        "version_date": current_version_date,
        "changelog": changelog,
        "developer_comment": format_developer_comments(developer_comments),
        "developer_comments": developer_comments,
    }
