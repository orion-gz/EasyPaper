"""
Antigravity 사용량 조회 및 agy 모델 목록 API
"""

import asyncio
from fastapi import APIRouter, Depends
from services.auth import require_admin_user

router = APIRouter(dependencies=[Depends(require_admin_user)])


@router.get("/agy/usage")
async def get_agy_usage():
    """Antigravity CLI 사용량 통계 반환 (오늘/이번주/이번달)"""
    try:
        from services.usage_tracker import get_usage_stats, init_usage_table
        init_usage_table()
        stats = get_usage_stats()
        return {"ok": True, **stats}
    except Exception as e:
        return {"ok": False, "error": str(e), "today": 0, "this_week": 0,
                "this_month": 0, "total": 0, "daily_limit": 1000,
                "daily_remaining": 1000, "daily_used_pct": 0}


@router.get("/agy/models")
async def get_agy_models():
    """agy models 명령으로 실제 지원 모델 목록 반환"""
    from config import get_agy_path, get_agy_env, windows_safe_exec_args
    agy_path = get_agy_path()
    try:
        proc = await asyncio.create_subprocess_exec(
            *windows_safe_exec_args([agy_path, "models"]),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=get_agy_env()
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=30)
        models = [
            line.strip() for line in stdout.decode("utf-8", errors="replace").splitlines()
            if line.strip() and not line.startswith("\r")
        ]
        # https://antigravity.google/docs/models (retired November 18 & November 30, 2026)
        retired_prefixes = (
            "gpt-oss-120b", "gpt-oss 120b",
            "claude-opus-4-6", "claude opus 4.6",
            "claude-sonnet-4-6", "claude sonnet 4.6",
            "gemini-4-argon", "gemini 4 argon",
            "gemini-3.8-flash", "gemini 3.8 flash",
            "gemini-3.7-flash", "gemini 3.7 flash",
            "gemini-3.6-flash", "gemini 3.6 flash",
            "gemini-3.1-pro", "gemini 3.1 pro",
        )
        models = [model for model in models if not model.casefold().startswith(retired_prefixes)]
        return {"ok": True, "models": models}
    except Exception as e:
        # fallback: 하드코딩된 목록 반환
        return {
            "ok": True,
            "models": [
                # https://antigravity.google/docs/models and agy models (2026-12-21)
                "Gemini 4 Neon (Low)",
                "Gemini 4 Neon (Medium)",
                "Gemini 4 Neon (High)",
                "Gemini 4 Neon (XHigh)",
                "Gemini 4 Carbon (Low)",
                "Gemini 4 Carbon (Medium)",
                "Gemini 4 Carbon (High)",
                "Gemini Helium (Low)",
                "Gemini Helium (Medium)",
                "Gemini Helium (High)",
                "Gemini Helium (XHigh)",
                "Gemini 4 Hydrogen (Low)",
                "Gemini 4 Hydrogen (Medium)",
                "Gemini 4 Hydrogen (High)",
                "Gemini 4 Hydrogen (XHigh)",
                "Orchestrator (Neon)",
                "Orchestrator (Carbon)",
                "Orchestrator (Argon)",
                "Claude Sonnet 5.5 (Low)",
                "Claude Sonnet 5.5 (Medium)",
                "Claude Sonnet 5.5 (High)",
                "Claude Opus 5.5 (Low)",
                "Claude Opus 5.5 (Medium)",
                "Claude Opus 5.5 (High)",
            ],
            "fallback": True,
            "error": str(e)
        }
