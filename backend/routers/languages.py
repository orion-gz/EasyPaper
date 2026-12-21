from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from services.auth import get_current_user
from services.db import db_get_language_settings, db_upsert_language_settings
from services.languages import (
    api_language_error,
    api_reading_mode_error,
    language_catalog,
    normalize_document_language,
    normalize_reading_mode,
    normalize_ui_locale,
)

router = APIRouter()


class LanguageSettingsRequest(BaseModel):
    ui_locale: Optional[str] = None
    default_source_language: str = "auto"
    target_language: Optional[str] = None
    default_reading_mode: Optional[str] = None


@router.get("/languages")
async def get_languages(current_user: str = Depends(get_current_user)):
    return {
        "languages": language_catalog(),
        "source_special_values": [
            {"code": "auto", "translation_key": "language.auto"},
            {"code": "mul", "translation_key": "language.mul"},
            {"code": "und", "translation_key": "language.und"},
        ],
    }


@router.get("/settings/language")
async def get_language_settings(current_user: str = Depends(get_current_user)):
    return db_get_language_settings(current_user)


@router.put("/settings/language")
async def save_language_settings(
    body: LanguageSettingsRequest,
    current_user: str = Depends(get_current_user),
):
    try:
        ui_locale = normalize_ui_locale(body.ui_locale) if body.ui_locale is not None else None
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "unsupported_ui_locale",
                "params": {"locale": body.ui_locale},
                "fallback": "The selected interface language is not supported.",
            },
        )
    try:
        source_language = normalize_document_language(body.default_source_language, allow_auto=True)
    except ValueError:
        raise HTTPException(status_code=400, detail=api_language_error(body.default_source_language, source=True))
    try:
        target_language = (
            normalize_document_language(body.target_language)
            if body.target_language is not None else None
        )
    except ValueError:
        raise HTTPException(status_code=400, detail=api_language_error(body.target_language or ""))
    try:
        default_reading_mode = normalize_reading_mode(body.default_reading_mode, allow_none=True)
    except ValueError:
        raise HTTPException(status_code=400, detail=api_reading_mode_error(body.default_reading_mode))
    return db_upsert_language_settings(
        current_user,
        ui_locale,
        source_language,
        target_language,
        default_reading_mode,
    )
