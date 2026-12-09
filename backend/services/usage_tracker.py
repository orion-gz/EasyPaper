"""
Antigravity CLI 사용량 트래킹
- agy 호출 시마다 카운트 (번역 청크 + 채팅)
- 오늘 / 이번 주 / 이번 달 단위 집계
- DB에 저장 (easypaper.db 활용)
"""

import functools
import inspect
import os
import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, date, timedelta, timezone
from pathlib import Path

# DB_PATH 환경변수가 있으면 그대로 쓰고(Docker/데스크탑 앱 등에서 데이터 볼륨/
# 사용자 데이터 디렉토리 경로로 오버라이드), 없으면 기존과 동일하게 backend/
# 상대경로로 폴백한다. services/db.py의 DB_PATH와 동일한 파일을 가리켜야
# 하는데 이쪽만 env override를 지원하지 않아 패키징된 앱에서 사용량 기록이
# db.py가 쓰는 실제 DB와 다른 파일에 저장되거나 쓰기 실패할 수 있었다.
DB_PATH = os.getenv("DB_PATH") or str(Path(__file__).parent.parent / "easypaper.db")

# 일일 소프트 한도 (agy 정책에 따라 조정 가능)
DAILY_SOFT_LIMIT = 1000  # requests/day 기준


def _conn():
    c = sqlite3.connect(str(DB_PATH))
    c.row_factory = sqlite3.Row
    return c


# token 사용량 컬럼. provider가 알려 준 호출에만 채워지고, 호출 횟수만 아는
# CLI(Claude Code·Antigravity)는 비워 둔다. input_tokens는 캐시에서 읽은 것까지
# 포함한 전체 입력이다(캐시 적중률 = cache_read_tokens / input_tokens).
_TOKEN_COLUMNS = {
    "provider": "TEXT",
    "model": "TEXT",
    "input_tokens": "INTEGER",
    "output_tokens": "INTEGER",
    "cache_read_tokens": "INTEGER",
    "cache_write_tokens": "INTEGER",
}
_USAGE_FIELDS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens")
# 호출 수 표시(agy 일일 한도 기준)는 예전처럼 CLI 호출만 센다. API 호출은
# token 집계에만 들어간다. provider가 비어 있는 행은 예전 CLI 기록이다.
_CLI_CALL_FILTER = "(provider IS NULL OR provider IN ('antigravity', 'claude_code', 'codex'))"


def init_usage_table():
    with _conn() as c:
        c.execute("""
            CREATE TABLE IF NOT EXISTS agy_usage (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                ts        TEXT    NOT NULL,           -- ISO timestamp
                day       TEXT    NOT NULL,           -- YYYY-MM-DD
                week      TEXT    NOT NULL,           -- YYYY-Www
                month     TEXT    NOT NULL,           -- YYYY-MM
                call_type TEXT    NOT NULL DEFAULT '' -- 'translate' | 'chat'
            )
        """)
        existing = {row["name"] for row in c.execute("PRAGMA table_info(agy_usage)")}
        for name, kind in _TOKEN_COLUMNS.items():
            if name not in existing:
                c.execute(f"ALTER TABLE agy_usage ADD COLUMN {name} {kind}")
        c.commit()


_current_label: ContextVar = ContextVar("llm_usage_label", default=None)


def current_usage_label():
    return _current_label.get()


@contextmanager
def _label_scope(label):
    token = _current_label.set(label)
    try:
        yield
    finally:
        try:
            _current_label.reset(token)
        except ValueError:
            # 다 소비되지 않은 async generator는 나중에 다른 Context에서 닫힌다.
            pass


def usage_labeled(label):
    """이 함수 안에서 일어난 LLM 호출의 사용량을 label로 기록하게 한다.

    label은 문자열이거나, 호출 인자(dict)를 받아 문자열을 돌려주는 함수다.
    안쪽 함수가 다시 label을 정하면 안쪽이 우선한다."""
    def decorator(fn):
        signature = inspect.signature(fn)

        def resolve(args, kwargs):
            if not callable(label):
                return label
            bound = signature.bind(*args, **kwargs)
            bound.apply_defaults()
            return label(bound.arguments)

        if inspect.isasyncgenfunction(fn):
            @functools.wraps(fn)
            async def wrapped_gen(*args, **kwargs):
                with _label_scope(resolve(args, kwargs)):
                    async for item in fn(*args, **kwargs):
                        yield item
            return wrapped_gen

        @functools.wraps(fn)
        async def wrapped(*args, **kwargs):
            with _label_scope(resolve(args, kwargs)):
                return await fn(*args, **kwargs)
        return wrapped
    return decorator


def record_call(call_type: str = "translate", provider: str = None, model: str = None, usage: dict = None):
    """LLM 호출 한 건 기록. usage가 있으면 token 수도 함께 남긴다."""
    now = datetime.now(timezone.utc)
    day = now.strftime("%Y-%m-%d")
    week = now.strftime("%Y-W%W")
    month = now.strftime("%Y-%m")
    tokens = [int((usage or {}).get(field) or 0) if usage else None for field in _USAGE_FIELDS]
    with _conn() as c:
        c.execute(
            "INSERT INTO agy_usage (ts, day, week, month, call_type, provider, model, "
            "input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (now.isoformat(), day, week, month, call_type, provider, model, *tokens)
        )
        c.commit()


def record_usage(provider: str, model: str, usage: dict, label: str = None) -> None:
    """API·codex 응답이 알려 준 token 수를 현재 usage label로 기록한다. 기록 실패가
    LLM 응답을 막으면 안 되므로 예외는 삼킨다."""
    try:
        record_call(label or current_usage_label() or "other", provider=provider, model=model, usage=usage)
    except Exception:
        pass


def get_token_stats(month: str = None) -> list:
    """이번 달 label·provider별 token 합계와 캐시 적중률."""
    month = month or datetime.now(timezone.utc).strftime("%Y-%m")
    with _conn() as c:
        rows = c.execute(
            "SELECT call_type AS label, provider, COUNT(*) AS calls, "
            "SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, "
            "SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens "
            "FROM agy_usage WHERE month=? AND input_tokens IS NOT NULL "
            "GROUP BY call_type, provider ORDER BY SUM(input_tokens) DESC",
            (month,),
        ).fetchall()
    stats = []
    for row in rows:
        item = dict(row)
        item["cache_hit_rate"] = round(item["cache_read_tokens"] / item["input_tokens"], 3) if item["input_tokens"] else 0.0
        stats.append(item)
    return stats


def _get_antigravity_cloud_quota(retry=True) -> dict:
    import os
    import json
    import urllib.request
    import urllib.error
    import subprocess
    import sys

    # Add parent directory to sys.path to allow imports from config if needed
    sys.path.append(str(Path(__file__).parent.parent))
    try:
        from config import get_agy_path, get_agy_env
    except ImportError:
        def get_agy_path():
            import shutil
            return shutil.which("agy") or "agy"
        def get_agy_env():
            env = os.environ.copy()
            if "HOME" not in env or not env["HOME"]:
                env["HOME"] = os.path.expanduser("~")
            if "USER" not in env or not env["USER"]:
                try:
                    import getpass
                    env["USER"] = getpass.getuser()
                except Exception:
                    pass
            return env

    token_path = os.path.expanduser("~/.gemini/antigravity-cli/antigravity-oauth-token")
    if not os.path.exists(token_path):
        return None

    try:
        with open(token_path, "r") as f:
            token_data = json.load(f)
    except Exception:
        return None

    access_token = token_data.get("token", {}).get("access_token")
    if not access_token:
        return None

    url = "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota"
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json"
    }

    try:
        req = urllib.request.Request(url, headers=headers, method="POST", data=b"{}")
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            body = resp.read().decode("utf-8")
            data = json.loads(body)
            buckets = data.get("buckets", [])
            if not buckets:
                return None
            
            # Find the minimum remaining fraction
            min_fraction = min(b.get("remainingFraction", 1.0) for b in buckets)
            
            # Map remaining fraction to request numbers
            daily_limit = DAILY_SOFT_LIMIT
            daily_remaining = int(min_fraction * daily_limit)
            today_count = daily_limit - daily_remaining
            daily_pct = round((1.0 - min_fraction) * 100, 1)

            # Get database totals for this week/month/total as context
            now = datetime.now(timezone.utc)
            this_week = now.strftime("%Y-W%W")
            this_month = now.strftime("%Y-%m")
            try:
                with _conn() as c:
                    week_count = c.execute(
                        "SELECT COUNT(*) FROM agy_usage WHERE week=? AND " + _CLI_CALL_FILTER, (this_week,)
                    ).fetchone()[0]
                    month_count = c.execute(
                        "SELECT COUNT(*) FROM agy_usage WHERE month=? AND " + _CLI_CALL_FILTER, (this_month,)
                    ).fetchone()[0]
                    total_count = c.execute(
                        "SELECT COUNT(*) FROM agy_usage WHERE " + _CLI_CALL_FILTER
                    ).fetchone()[0]
            except Exception:
                week_count = today_count
                month_count = today_count
                total_count = today_count

            # Ensure total/month/week counts are at least equal to today's count
            week_count = max(week_count, today_count)
            month_count = max(month_count, today_count)
            total_count = max(total_count, today_count)

            return {
                "today": today_count,
                "this_week": week_count,
                "this_month": month_count,
                "total": total_count,
                "daily_limit": daily_limit,
                "daily_remaining": daily_remaining,
                "daily_used_pct": daily_pct,
            }

    except urllib.error.HTTPError as e:
        if e.code in (401, 403) and retry:
            agy_path = get_agy_path()
            if not os.path.exists(agy_path):
                agy_path = "agy"
            try:
                subprocess.run(
                    [agy_path, "--dangerously-skip-permissions", "models"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=5.0,
                    env=get_agy_env()
                )
                return _get_antigravity_cloud_quota(retry=False)
            except Exception:
                pass
        return None
    except Exception:
        return None


def get_usage_stats() -> dict:
    """오늘 / 이번 주 / 이번 달 호출 수와 이번 달 token 사용량(tokens) 반환"""
    stats = _get_call_stats()
    stats["tokens"] = get_token_stats()
    return stats


def _get_call_stats() -> dict:
    # Try fetching cloud quota first
    real_stats = _get_antigravity_cloud_quota()
    if real_stats:
        return real_stats

    # Fallback to local DB stats
    now = datetime.now(timezone.utc)
    today = now.strftime("%Y-%m-%d")
    this_week = now.strftime("%Y-W%W")
    this_month = now.strftime("%Y-%m")

    with _conn() as c:
        day_count = c.execute(
            "SELECT COUNT(*) FROM agy_usage WHERE day=? AND " + _CLI_CALL_FILTER, (today,)
        ).fetchone()[0]
        week_count = c.execute(
            "SELECT COUNT(*) FROM agy_usage WHERE week=? AND " + _CLI_CALL_FILTER, (this_week,)
        ).fetchone()[0]
        month_count = c.execute(
            "SELECT COUNT(*) FROM agy_usage WHERE month=? AND " + _CLI_CALL_FILTER, (this_month,)
        ).fetchone()[0]
        total_count = c.execute(
            "SELECT COUNT(*) FROM agy_usage WHERE " + _CLI_CALL_FILTER
        ).fetchone()[0]

    daily_remaining = max(0, DAILY_SOFT_LIMIT - day_count)
    daily_pct = round(day_count / DAILY_SOFT_LIMIT * 100, 1) if DAILY_SOFT_LIMIT > 0 else 0

    return {
        "today": day_count,
        "this_week": week_count,
        "this_month": month_count,
        "total": total_count,
        "daily_limit": DAILY_SOFT_LIMIT,
        "daily_remaining": daily_remaining,
        "daily_used_pct": daily_pct,
    }

