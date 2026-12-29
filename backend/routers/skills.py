"""Authenticated REST endpoint exposing user-invocable skill metadata."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from services.auth import get_current_user
from services.skill_registry import discover_skills

router = APIRouter()


@router.get("/skills")
async def get_skills(_current_user: str = Depends(get_current_user)):
    """Return user-invocable skills discovered from `backend/skills/*/SKILL.md`."""
    skills = [
        {
            "name": skill.name,
            "description": skill.description,
            "surfaces": list(skill.surfaces),
            "user_invocable": skill.user_invocable,
            "setting_flag": skill.setting_flag,
        }
        for skill in discover_skills().values()
        if skill.user_invocable
    ]
    return {"skills": skills}
