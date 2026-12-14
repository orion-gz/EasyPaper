"""services/update_checker.py 테스트.

실제 git 저장소(읽기 전용 명령만 사용: rev-parse/log/fetch)를 대상으로 동작을
확인한다 - fetch는 원격에서 받아오기만 하고 로컬 브랜치를 바꾸지 않으므로
테스트 실행 중에도 안전하다.
"""

import json
import pytest

from services.update_checker import (
    get_current_version,
    get_current_version_date,
    check_for_update,
    get_update_check_config,
    set_update_check_interval,
    get_post_update_notice,
    _get_changelog,
    get_repository_changelog_markdown,
    parse_developer_comment,
    parse_developer_comments,
    format_developer_comments,
    fetch_developer_comment,
    fetch_developer_comments,
    VALID_INTERVALS,
)


@pytest.fixture(autouse=True)
def _disable_live_developer_comment_fetch(monkeypatch):
    """단위 테스트가 외부 GitHub Gist 네트워크에 의존하지 않도록 기본 URL을 비워둔다."""
    import services.update_checker as uc

    monkeypatch.setattr(uc, "get_developer_comment_url", lambda: "")


@pytest.mark.asyncio
async def test_get_current_version_returns_short_sha():
    version = await get_current_version()
    assert version != "unknown"
    assert len(version) >= 7  # git 짧은 해시는 보통 7자 이상


@pytest.mark.asyncio
async def test_get_current_version_is_cached(monkeypatch):
    first = await get_current_version()
    # 캐시되어 있으므로, git 명령이 실패하도록 망가뜨려도 캐시된 값을 그대로 반환해야 한다
    import services.update_checker as uc
    monkeypatch.setattr(uc, "_run_git", None)  # 호출되면 TypeError로 즉시 드러남
    second = await get_current_version()
    assert second == first


@pytest.mark.asyncio
async def test_get_current_version_date_returns_iso_date():
    date = await get_current_version_date()
    assert date is not None
    assert len(date) == 10 and date[4] == "-" and date[7] == "-"  # YYYY-MM-DD


@pytest.mark.asyncio
async def test_check_for_update_reports_no_update_when_up_to_date(monkeypatch):
    import services.update_checker as uc

    async def fake_run_git(*args, timeout=30.0):
        if args[0] == "fetch":
            return 0, "", ""
        if args == ("rev-parse", "--short", "origin/main"):
            return 0, await get_current_version(), ""
        if args[0] == "log" and args[1] == "-1":
            return 0, "2026-01-01", ""
        return 0, "", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    monkeypatch.setattr(uc, "db_set_meta", lambda k, v: None)

    result = await check_for_update()
    assert result["ok"] is True
    assert result["update_available"] is False
    assert result["changelog"] == []


@pytest.mark.asyncio
async def test_check_for_update_reports_available_with_changelog(monkeypatch):
    import services.update_checker as uc
    current = await get_current_version()

    async def fake_run_git(*args, timeout=30.0):
        if args[0] == "fetch":
            return 0, "", ""
        if args == ("rev-parse", "--short", "origin/main"):
            return 0, "def5678", ""
        if args[0] == "log" and args[1] == "-1":
            return 0, "2026-07-21", ""
        if args[0] == "log" and "--no-merges" in args:
            return 0, "aaa1111|feat: something new\nbbb2222|fix: a bug", ""
        return 0, "", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    monkeypatch.setattr(uc, "db_set_meta", lambda k, v: None)

    result = await check_for_update()
    assert result["ok"] is True
    assert result["update_available"] is True
    assert result["latest_version"] == "def5678"
    assert result["current_version"] == current
    # _get_changelog는 오래된 순으로 반환해야 한다 (log는 최신이 먼저 나오므로 뒤집힘)
    assert result["changelog"][0]["subject"] == "fix: a bug"
    assert result["changelog"][1]["subject"] == "feat: something new"


@pytest.mark.asyncio
async def test_check_for_update_handles_fetch_failure_gracefully(monkeypatch):
    import services.update_checker as uc

    async def failing_fetch(*args, timeout=30.0):
        return 1, "", "네트워크 연결 실패"

    monkeypatch.setattr(uc, "_run_git", failing_fetch)

    result = await check_for_update()
    assert result["ok"] is False
    assert result["update_available"] is False
    assert "error" in result


@pytest.mark.asyncio
async def test_repository_changelog_markdown_groups_commits_by_date(monkeypatch):
    import services.update_checker as uc

    async def fake_run_git(*args, timeout=30.0):
        assert args[-1] == "HEAD"
        return 0, (
            "2026-09-02\x1fbbb2222\x1ffix: latest change\n"
            "2026-09-01\x1faaa1111\x1ffeat: earlier change"
        ), ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    content = await get_repository_changelog_markdown()

    assert "## 2026-09-02" in content
    assert "- fix: latest change (`bbb2222`)" in content
    assert "## 2026-09-01" in content
    assert content.index("2026-09-02") < content.index("2026-09-01")


@pytest.mark.asyncio
async def test_repository_changelog_markdown_returns_none_without_git(monkeypatch):
    import services.update_checker as uc

    async def fake_run_git(*args, timeout=30.0):
        return 1, "", "not a git repository"

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    assert await get_repository_changelog_markdown() is None


@pytest.mark.asyncio
async def test_get_changelog_excludes_merge_commits(monkeypatch):
    import services.update_checker as uc

    async def fake_run_git(*args, timeout=30.0):
        assert "--no-merges" in args
        return 0, "aaa|feat: real change", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    entries = await _get_changelog("abc1234", "HEAD")
    assert entries == [{"sha": "aaa", "subject": "feat: real change"}]


def test_update_check_config_default_and_validation(isolated_dirs):
    cfg = get_update_check_config()
    assert cfg["interval"] == "weekly"
    assert cfg["last_checked_at"] is None

    updated = set_update_check_interval("daily")
    assert updated["interval"] == "daily"
    assert get_update_check_config()["interval"] == "daily"

    with pytest.raises(ValueError):
        set_update_check_interval("hourly")

    assert set(VALID_INTERVALS) == {"daily", "weekly", "never"}


@pytest.mark.asyncio
async def test_post_update_notice_bootstraps_silently_on_first_run(isolated_dirs):
    """안내 기록이 아예 없는 최초 실행에서는, "방금 설치한 것"을 업데이트로
    오인해 팝업을 띄우면 안 된다 - 기준값만 저장하고 조용히 넘어가야 한다."""
    notice = await get_post_update_notice()
    assert notice["show"] is False

    # 같은 버전으로 다시 확인해도 여전히 안 떠야 한다
    notice2 = await get_post_update_notice()
    assert notice2["show"] is False


@pytest.mark.asyncio
async def test_post_update_notice_shows_once_after_version_change(isolated_dirs, monkeypatch):
    import services.update_checker as uc

    # 최초 부팅으로 기준값(old-version) 저장
    monkeypatch.setattr(uc, "get_current_version", lambda: _async_return("old-version"))
    monkeypatch.setattr(uc, "get_current_version_date", lambda: _async_return("2026-01-01"))
    first = await get_post_update_notice()
    assert first["show"] is False

    # 버전이 바뀐 뒤(=업데이트 적용되어 재시작됨) 첫 확인 -> 딱 1번 show=True
    monkeypatch.setattr(uc, "get_current_version", lambda: _async_return("new-version"))
    monkeypatch.setattr(uc, "get_current_version_date", lambda: _async_return("2026-07-21"))
    monkeypatch.setattr(uc, "_get_changelog", lambda a, b: _async_return([{"sha": "x", "subject": "fix: something"}]))

    second = await get_post_update_notice()
    assert second["show"] is True
    assert second["version"] == "new-version"
    assert len(second["changelog"]) == 1

    # 같은 버전으로 다시 확인하면 더 이상 뜨면 안 된다 (1회 한정)
    third = await get_post_update_notice()
    assert third["show"] is False


@pytest.mark.asyncio
async def test_check_for_update_detects_stale_frontend_build_commit(tmp_path, monkeypatch):
    """git HEAD와 origin/main이 같더라도 frontend/dist/.build-commit이 이전 커밋을
    가리키고 있으면 업데이트가 필요한 것으로 판단해야 한다."""
    import services.update_checker as uc

    dist_dir = tmp_path / "frontend" / "dist"
    dist_dir.mkdir(parents=True)
    (dist_dir / ".build-commit").write_text("78299dec84d72a9f2d0b04eb42d213ef03a623d6\n", encoding="utf-8")

    monkeypatch.setattr(uc, "get_project_root", lambda: str(tmp_path))
    monkeypatch.setattr(uc, "get_current_version", lambda: _async_return("bd125aa"))
    monkeypatch.setattr(uc, "get_current_version_date", lambda: _async_return("2026-11-27"))
    monkeypatch.setattr(uc, "db_set_meta", lambda k, v: None)

    async def fake_run_git(*args, timeout=30.0):
        if args[0] == "fetch":
            return 0, "", ""
        if args == ("rev-parse", "--short", "origin/main"):
            return 0, "bd125aa", ""
        if args == ("rev-parse", "--short", "78299dec84d72a9f2d0b04eb42d213ef03a623d6"):
            return 0, "78299de", ""
        if args[0] == "log" and args[1] == "-1":
            return 0, "2026-11-27", ""
        if args[0] == "log" and "--no-merges" in args:
            return 0, "bd125aa|fix(viewer): render markdown", ""
        return 0, "", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)

    result = await check_for_update()
    assert result["ok"] is True
    assert result["update_available"] is True
    assert result["current_version"] == "78299de"
    assert result["latest_version"] == "bd125aa"
    assert len(result["changelog"]) == 1


async def _async_return(value):
    return value


def test_parse_developer_comment_handles_plain_text_and_json():
    assert parse_developer_comment("") == ""
    assert parse_developer_comment("   \n\t  ") == ""
    assert parse_developer_comment("  이번 업데이트는   빠릅니다!\n즐겁게 사용하세요. ") == "이번 업데이트는 빠릅니다! 즐겁게 사용하세요."

    json_i18n = '{"ko": "한국어 코멘트", "en": "English comment"}'
    assert parse_developer_comment(json_i18n, locale="ko-KR") == "한국어 코멘트"
    assert parse_developer_comment(json_i18n, locale="en") == "English comment"
    assert parse_developer_comment(json_i18n, locale="ja") == "English comment"

    assert parse_developer_comment('{"enabled": false, "ko": "숨김"}', locale="ko") == ""
    assert parse_developer_comment('{"comment": "한줄 공지"}') == "한줄 공지"
    assert parse_developer_comment('{"comment": {"ko": "중첩 한국어", "en": "Nested EN"}}', locale="ko") == "중첩 한국어"
    assert parse_developer_comment('{"updated_at": "2026-12-06"}', locale="ko") == ""
    assert parse_developer_comment("{not valid json}") == "{not valid json}"

    long_text = "a" * 400
    parsed_long = parse_developer_comment(long_text)
    assert len(parsed_long) == 280
    assert parsed_long.endswith("…")


def test_parse_developer_comments_version_range_and_sorting():
    raw = json.dumps({
        "ko": "구버전 앱용 최상위 문구",
        "en": "Legacy top-level note",
        "versions": {
            "1.7.0": {"ko": "1.7.0 코멘트", "en": "1.7.0 note"},
            "1.7.1-rc.1": {"ko": "1.7.1 프리릴리스", "en": "1.7.1 rc"},
            "1.7.1": {"ko": "1.7.1 정식", "en": "1.7.1 final"},
            "v1.7.2": {"ko": "1.7.2 코멘트", "en": "1.7.2 note"},
            "1.7.10": {"ko": "1.7.10 코멘트", "en": "1.7.10 note"},
            "invalid-key": {"ko": "무시되어야 함"},
            "1.7": {"ko": "형식 오류도 무시"},
        },
    })

    # from_version < v <= to_version, newest-first, numeric semver, prerelease < release
    entries = parse_developer_comments(raw, locale="ko", from_version="1.7.0", to_version="1.7.10")
    assert entries == [
        {"version": "1.7.10", "comment": "1.7.10 코멘트"},
        {"version": "1.7.2", "comment": "1.7.2 코멘트"},
        {"version": "1.7.1", "comment": "1.7.1 정식"},
        {"version": "1.7.1-rc.1", "comment": "1.7.1 프리릴리스"},
    ]

    # Leading v/V on query params is normalized and single-step returns one item
    single = parse_developer_comments(raw, locale="en-US", from_version="v1.7.2", to_version="V1.7.10")
    assert single == [{"version": "1.7.10", "comment": "1.7.10 note"}]

    # Same release (e.g. intermediate git commits on 1.7.10) returns empty — no fallback to top-level
    assert parse_developer_comments(raw, locale="ko", from_version="1.7.10", to_version="1.7.10") == []
    assert parse_developer_comment(raw, locale="ko", from_version="1.7.10", to_version="1.7.10") == ""

    # Unlisted hotfix returns empty — no fallback to top-level
    assert parse_developer_comments(raw, locale="ko", from_version="1.7.10", to_version="1.7.11") == []
    assert parse_developer_comment(raw, locale="ko", from_version="1.7.10", to_version="1.7.11") == ""


def test_parse_developer_comments_single_target_disabled_and_legacy():
    raw = json.dumps({
        "ko": "최상위 폴백",
        "versions": {
            "1.7.0": "직접 문자열 코멘트",
            "1.7.1": {"enabled": False, "ko": "숨겨진 1.7.1"},
            "1.7.2": {"ko": "   "},
            "1.7.3": {"ko": "1.7.3 코멘트", "en": "1.7.3 note"},
        },
    })

    # Only to_version given -> exact match only
    assert parse_developer_comments(raw, locale="ko", to_version="1.7.0") == [
        {"version": "1.7.0", "comment": "직접 문자열 코멘트"}
    ]
    assert parse_developer_comments(raw, locale="ko", to_version="v1.7.3") == [
        {"version": "1.7.3", "comment": "1.7.3 코멘트"}
    ]
    assert parse_developer_comments(raw, locale="ko", to_version="1.7.99") == []

    # Disabled / empty entries skipped without affecting others in range
    assert parse_developer_comments(raw, locale="ko", from_version="1.6.9", to_version="1.7.3") == [
        {"version": "1.7.3", "comment": "1.7.3 코멘트"},
        {"version": "1.7.0", "comment": "직접 문자열 코멘트"},
    ]

    # Neither from_version nor to_version (or non-semver) -> highest valid enabled entry
    assert parse_developer_comments(raw, locale="ko") == [
        {"version": "1.7.3", "comment": "1.7.3 코멘트"}
    ]
    assert parse_developer_comments(raw, locale="en", from_version="abc1234", to_version="def5678") == [
        {"version": "1.7.3", "comment": "1.7.3 note"}
    ]

    # Top-level enabled: false suppresses all version entries
    disabled_all = json.dumps({
        "enabled": False,
        "versions": {"1.7.3": {"ko": "숨김"}},
    })
    assert parse_developer_comments(disabled_all, locale="ko", from_version="1.7.0", to_version="1.7.3") == []

    # Legacy flat Gist JSON and plain text remain compatible even when version params are passed
    assert parse_developer_comments(
        '{"ko": "구형 코멘트", "en": "Legacy note"}',
        locale="ko",
        from_version="1.6.9",
        to_version="1.7.0",
    ) == [{"version": "", "comment": "구형 코멘트"}]
    assert parse_developer_comments("한줄 일반 텍스트", locale="ko", from_version="1.6.9", to_version="1.7.0") == [
        {"version": "", "comment": "한줄 일반 텍스트"}
    ]


def test_format_developer_comments():
    assert format_developer_comments([]) == ""
    assert format_developer_comments([{"version": "1.7.2", "comment": "단일 코멘트"}]) == "단일 코멘트"
    assert format_developer_comments([{"version": "", "comment": "구형 코멘트"}]) == "구형 코멘트"
    assert (
        format_developer_comments([
            {"version": "1.7.2", "comment": "둘째"},
            {"version": "1.7.1", "comment": "첫째"},
        ])
        == "v1.7.2: 둘째\nv1.7.1: 첫째"
    )


@pytest.mark.asyncio
async def test_fetch_developer_comments_forwards_versions_and_supports_64kb(monkeypatch):
    import services.update_checker as uc

    monkeypatch.setattr(
        uc,
        "get_developer_comment_url",
        lambda: "https://gist.githubusercontent.com/orion-gz/abc/raw/easypaper-comment.json",
    )

    # Build a ~24 KB payload (larger than old 16 KB cap, within new 64 KB cap)
    versions = {f"1.0.{i}": {"ko": f"버전 1.0.{i} 업데이트 안내 " + ("가" * 40)} for i in range(160)}
    versions["1.7.1"] = {"ko": "1.7.1 새 기능"}
    versions["1.7.2"] = {"ko": "1.7.2 버그 수정"}
    medium_payload = json.dumps({"ko": "최신", "versions": versions})
    assert 16384 < len(medium_payload.encode("utf-8")) <= 65536

    oversized_payload = json.dumps({"versions": {"1.7.2": {"ko": "a" * 70000}}})
    assert len(oversized_payload.encode("utf-8")) > 65536

    class FakeResponse:
        def __init__(self, text):
            self.status_code = 200
            self.text = text
            self.content = text.encode("utf-8")
            self.headers = {"content-type": "text/plain; charset=utf-8"}

    current_payload = medium_payload

    class FakeAsyncClient:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, url):
            return FakeResponse(current_payload)

    monkeypatch.setattr(uc.httpx, "AsyncClient", FakeAsyncClient)

    entries = await fetch_developer_comments(locale="ko", from_version="1.7.0", to_version="1.7.2")
    assert entries == [
        {"version": "1.7.2", "comment": "1.7.2 버그 수정"},
        {"version": "1.7.1", "comment": "1.7.1 새 기능"},
    ]
    assert (
        await fetch_developer_comment(locale="ko", from_version="1.7.0", to_version="1.7.2")
        == "v1.7.2: 1.7.2 버그 수정\nv1.7.1: 1.7.1 새 기능"
    )

    current_payload = oversized_payload
    assert await fetch_developer_comments(locale="ko", from_version="1.7.0", to_version="1.7.2") == []


@pytest.mark.asyncio
async def test_fetch_developer_comment_returns_empty_when_unconfigured(monkeypatch):
    import services.update_checker as uc

    monkeypatch.setattr(uc, "get_developer_comment_url", lambda: "")
    assert await fetch_developer_comment(locale="ko") == ""


@pytest.mark.asyncio
async def test_fetch_developer_comment_handles_gist_responses_and_errors(monkeypatch):
    import services.update_checker as uc

    monkeypatch.setattr(
        uc,
        "get_developer_comment_url",
        lambda: "https://gist.githubusercontent.com/orion-gz/abc/raw/comment.txt",
    )

    class FakeResponse:
        def __init__(self, status_code=200, text="", content_type="text/plain; charset=utf-8"):
            self.status_code = status_code
            self.text = text
            self.content = text.encode("utf-8")
            self.headers = {"content-type": content_type}

    next_response = FakeResponse(200, '{"ko": "Gist 코멘트", "en": "Gist note"}')

    class FakeAsyncClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, url):
            if isinstance(next_response, Exception):
                raise next_response
            return next_response

    monkeypatch.setattr(uc.httpx, "AsyncClient", FakeAsyncClient)

    assert await fetch_developer_comment(locale="ko") == "Gist 코멘트"
    assert await fetch_developer_comment(locale="en") == "Gist note"

    # HTML 에러 페이지는 코멘트로 오인하지 않고 빈 문자열로 무시한다
    next_response = FakeResponse(200, "<html>Not Found</html>", content_type="text/html")
    assert await fetch_developer_comment(locale="ko") == ""

    # 404 / 네트워크 오류도 예외 없이 빈 문자열 반환
    next_response = FakeResponse(404, "Not Found")
    assert await fetch_developer_comment(locale="ko") == ""

    next_response = RuntimeError("network down")
    assert await fetch_developer_comment(locale="ko") == ""


@pytest.mark.asyncio
async def test_check_for_update_includes_developer_comment_only_when_update_available(monkeypatch):
    import services.update_checker as uc

    called = []

    async def fake_fetch_comments(locale=None, from_version=None, to_version=None, timeout=3.0):
        called.append((locale, from_version, to_version))
        return [
            {"version": "1.7.1", "comment": "1.7.1 기능"},
            {"version": "1.7.0", "comment": "1.7.0 기능"},
        ]

    async def fake_run_git(*args, timeout=30.0):
        if args[0] == "fetch":
            return 0, "", ""
        if args == ("rev-parse", "--short", "origin/main"):
            return 0, "def5678", ""
        if args[0] == "log" and args[1] == "-1":
            return 0, "2026-07-21", ""
        if args[0] == "log" and "--no-merges" in args:
            return 0, "aaa1111|feat: update", ""
        if args[0] == "show" and args[1].endswith(":src-tauri/tauri.conf.json"):
            if args[1].startswith("origin/main:"):
                return 0, '{"version": "1.7.1"}', ""
            return 0, '{"version": "1.6.9"}', ""
        return 0, "", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    monkeypatch.setattr(uc, "db_set_meta", lambda k, v: None)
    monkeypatch.setattr(uc, "fetch_developer_comments", fake_fetch_comments)

    result = await check_for_update(locale="ko")
    assert result["update_available"] is True
    assert result["developer_comments"] == [
        {"version": "1.7.1", "comment": "1.7.1 기능"},
        {"version": "1.7.0", "comment": "1.7.0 기능"},
    ]
    assert result["developer_comment"] == "v1.7.1: 1.7.1 기능\nv1.7.0: 1.7.0 기능"
    assert called == [("ko", "1.6.9", "1.7.1")]


@pytest.mark.asyncio
async def test_check_for_update_no_update_returns_empty_developer_comments(monkeypatch):
    import services.update_checker as uc

    async def fake_run_git(*args, timeout=30.0):
        if args[0] == "fetch":
            return 0, "", ""
        if args == ("rev-parse", "--short", "origin/main"):
            return 0, await get_current_version(), ""
        if args[0] == "log" and args[1] == "-1":
            return 0, "2026-07-21", ""
        return 0, "", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    monkeypatch.setattr(uc, "db_set_meta", lambda k, v: None)
    monkeypatch.setattr(uc, "get_frontend_build_commit", lambda: None)

    result = await check_for_update(locale="ko")
    assert result["update_available"] is False
    assert result["developer_comment"] == ""
    assert result["developer_comments"] == []


@pytest.mark.asyncio
async def test_post_update_notice_passes_release_versions_and_returns_developer_comments(monkeypatch):
    import services.update_checker as uc

    called = []
    saved_meta = {}

    async def fake_fetch_comments(locale=None, from_version=None, to_version=None, timeout=3.0):
        called.append((locale, from_version, to_version))
        return [{"version": "1.7.1", "comment": "업데이트 완료 코멘트"}]

    async def fake_run_git(*args, timeout=30.0):
        if args[0] == "log" and "--no-merges" in args:
            return 0, "def2222|feat: done", ""
        if args == ("show", "abc1111:src-tauri/tauri.conf.json"):
            return 0, '{"version": "1.6.9"}', ""
        if args == ("show", "HEAD:src-tauri/tauri.conf.json"):
            return 0, '{"version": "1.7.1"}', ""
        return 0, "", ""

    monkeypatch.setattr(uc, "_run_git", fake_run_git)
    monkeypatch.setattr(uc, "get_current_version", lambda: _async_return("def2222"))
    monkeypatch.setattr(uc, "get_current_version_date", lambda: _async_return("2026-12-14"))
    monkeypatch.setattr(uc, "db_get_meta", lambda k: "abc1111" if k == "last_shown_update_version" else None)
    monkeypatch.setattr(uc, "db_set_meta", lambda k, v: saved_meta.__setitem__(k, v))
    monkeypatch.setattr(uc, "fetch_developer_comments", fake_fetch_comments)

    notice = await get_post_update_notice(locale="ko")
    assert notice["show"] is True
    assert notice["developer_comments"] == [{"version": "1.7.1", "comment": "업데이트 완료 코멘트"}]
    assert notice["developer_comment"] == "업데이트 완료 코멘트"
    assert called == [("ko", "1.6.9", "1.7.1")]
    assert saved_meta["last_shown_update_version"] == "def2222"


def test_update_developer_comment_endpoint(test_client, monkeypatch):
    import services.update_checker as uc

    received = []

    async def fake_fetch_comments(locale=None, from_version=None, to_version=None, timeout=3.0):
        received.append((locale, from_version, to_version))
        if from_version == "1.6.9" and to_version == "1.7.2":
            return [
                {"version": "1.7.2", "comment": "1.7.2 수정"},
                {"version": "1.7.1", "comment": "1.7.1 추가"},
            ]
        return [{"version": to_version or "", "comment": f"hello-{locale or 'default'}"}]

    monkeypatch.setattr(uc, "fetch_developer_comments", fake_fetch_comments)

    res = test_client.get("/api/settings/update-developer-comment?locale=ko")
    assert res.status_code == 200
    assert res.json() == {
        "comment": "hello-ko",
        "comments": [{"version": "", "comment": "hello-ko"}],
    }

    res_range = test_client.get(
        "/api/settings/update-developer-comment?locale=ko&from_version=1.6.9&to_version=1.7.2"
    )
    assert res_range.status_code == 200
    assert res_range.json() == {
        "comment": "v1.7.2: 1.7.2 수정\nv1.7.1: 1.7.1 추가",
        "comments": [
            {"version": "1.7.2", "comment": "1.7.2 수정"},
            {"version": "1.7.1", "comment": "1.7.1 추가"},
        ],
    }

    res_alias = test_client.get("/api/settings/update-developer-comment?locale=en&version=1.7.2")
    assert res_alias.status_code == 200
    assert res_alias.json() == {
        "comment": "hello-en",
        "comments": [{"version": "1.7.2", "comment": "hello-en"}],
    }
    assert received == [
        ("ko", None, None),
        ("ko", "1.6.9", "1.7.2"),
        ("en", None, "1.7.2"),
    ]
