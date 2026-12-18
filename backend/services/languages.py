"""Supported document languages, BCP 47 validation, and local detection."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from functools import lru_cache
import json
from typing import Iterable, Literal

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class DocumentLanguage:
    code: str
    english_name: str
    translation_key: str


_LANGUAGE_ROWS = (
    ("ko", "Korean"), ("en", "English"), ("ja", "Japanese"),
    ("zh-Hans", "Simplified Chinese"), ("zh-Hant", "Traditional Chinese"),
    ("es", "Spanish"), ("fr", "French"), ("de", "German"),
    ("pt-BR", "Brazilian Portuguese"), ("pt-PT", "European Portuguese"),
    ("it", "Italian"), ("nl", "Dutch"), ("ru", "Russian"),
    ("uk", "Ukrainian"), ("pl", "Polish"), ("cs", "Czech"),
    ("sk", "Slovak"), ("bg", "Bulgarian"), ("hr", "Croatian"),
    ("sr", "Serbian"), ("sl", "Slovenian"), ("sv", "Swedish"),
    ("da", "Danish"), ("no", "Norwegian"), ("fi", "Finnish"),
    ("et", "Estonian"), ("lv", "Latvian"), ("lt", "Lithuanian"),
    ("el", "Greek"), ("tr", "Turkish"), ("ar", "Arabic"),
    ("he", "Hebrew"), ("hi", "Hindi"), ("bn", "Bengali"),
    ("id", "Indonesian"), ("vi", "Vietnamese"), ("th", "Thai"),
    ("sw", "Swahili"),
)

DOCUMENT_LANGUAGES = tuple(
    DocumentLanguage(code, name, f"language.{code}") for code, name in _LANGUAGE_ROWS
)
DOCUMENT_LANGUAGE_CODES = frozenset(item.code for item in DOCUMENT_LANGUAGES)
SPECIAL_SOURCE_LANGUAGE_CODES = frozenset({"auto", "mul", "und"})
UI_LOCALES = frozenset({"ko", "en", "ja", "zh-Hans"})
RTL_LANGUAGE_CODES = frozenset({"ar", "he", "fa", "ur"})
READING_MODES = frozenset({"bilingual", "source_only"})
DEFAULT_TARGET_LANGUAGE = "ko"

_BY_CODE = {item.code: item for item in DOCUMENT_LANGUAGES}
_CANONICAL_CASE = {code.lower(): code for code in DOCUMENT_LANGUAGE_CODES}
_UI_CANONICAL = {code.lower(): code for code in UI_LOCALES}
_SAFE_BCP47 = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
_LEGACY_TARGET_VALUES = {
    "한국어": "ko", "영어": "en", "일본어": "ja", "중국어": "zh-Hans",
    "korean": "ko", "english": "en", "japanese": "ja",
}


def normalize_document_language(value: str, *, allow_auto: bool = False,
                                allow_detected_special: bool = False,
                                allow_legacy: bool = False) -> str:
    """Return a canonical supported BCP 47 tag or raise ``ValueError``."""
    raw = (value or "").strip()
    if allow_legacy:
        raw = _LEGACY_TARGET_VALUES.get(raw.lower(), _LEGACY_TARGET_VALUES.get(raw, raw))
    canonical = _CANONICAL_CASE.get(raw.lower())
    if canonical:
        return canonical
    if allow_auto and raw.lower() == "auto":
        return "auto"
    if allow_detected_special and raw.lower() in {"mul", "und"}:
        return raw.lower()
    raise ValueError(f"Unsupported language tag: {value}")


def normalize_ui_locale(value: str) -> str:
    """Return a canonical allowlisted UI locale or raise ``ValueError``."""
    raw = value.strip().lower().replace("_", "-") if isinstance(value, str) else ""
    canonical = _UI_CANONICAL.get(raw)
    if canonical:
        return canonical
    raise ValueError(f"Unsupported UI locale: {value}")


def is_rtl_language(code: str | None) -> bool:
    """Return whether ``code`` uses a right-to-left script."""
    if not isinstance(code, str) or not code.strip():
        return False
    primary = code.strip().replace("_", "-").split("-", 1)[0].lower()
    return primary in RTL_LANGUAGE_CODES


def normalize_reading_mode(value: str | None, *, allow_none: bool = False) -> str | None:
    """Return a canonical reading mode or raise ``ValueError``."""
    if value is None:
        if allow_none:
            return None
        raise ValueError("Unsupported reading mode: None")
    raw = value.strip().lower() if isinstance(value, str) else ""
    if raw in READING_MODES:
        return raw
    raise ValueError(f"Unsupported reading mode: {value}")


def normalize_detected_language(value: str) -> str:
    """Normalize a detector result without treating it as translatable."""
    raw = (value or "").strip().replace("_", "-")
    lowered = raw.lower()
    if lowered in {"und", "mul"}:
        return lowered
    canonical = _CANONICAL_CASE.get(lowered)
    if canonical:
        return canonical
    if not _SAFE_BCP47.fullmatch(raw):
        return "und"
    parts = raw.split("-")
    return "-".join([parts[0].lower(), *[
        part.title() if len(part) == 4 and part.isalpha()
        else part.upper() if len(part) == 2 and part.isalpha()
        else part.lower()
        for part in parts[1:]
    ]])


def resolve_source_language(session: dict, requested: str, *, require_supported: bool = False) -> str:
    """Validate a requested source and resolve auto against detector state."""
    normalized = normalize_document_language(requested, allow_auto=True)
    resolved = normalize_detected_language(
        session.get("detected_source_language", "und")
    ) if normalized == "auto" else normalized
    if require_supported and resolved not in DOCUMENT_LANGUAGE_CODES:
        raise ValueError(resolved)
    return resolved


def language_name(code: str) -> str:
    if code in SPECIAL_SOURCE_LANGUAGE_CODES:
        return {"auto": "Auto-detect", "mul": "Multiple languages", "und": "Undetermined"}[code]
    return _BY_CODE[normalize_document_language(code)].english_name


def language_catalog() -> list[dict[str, str]]:
    return [{"code": item.code, "translation_key": item.translation_key} for item in DOCUMENT_LANGUAGES]


_URL = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
_COMMAND_OR_LOG = re.compile(r"^\s*[#$]\s+\w|(?:\s[#$]\s+\w.*){2}|\b(?:DEBUG|INFO|WARN(?:ING)?|ERROR|COMMAND_FAILED):|\b\d{2}:\d{2}:\d{2}\b")
_TECHNICAL_TOKEN = re.compile(r"(?:/[A-Za-z0-9_./-]+)|(?:\b[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+(?:/[A-Za-z0-9_./-]*)?)")


def _sample_text(pages: Iterable[dict], max_pages: int = 5, max_chars: int = 20_000) -> tuple[str, list[str]]:
    page_list = list(pages)
    if not page_list:
        return "", []
    count = min(max_pages, len(page_list))
    indexes = sorted({round(i * (len(page_list) - 1) / max(1, count - 1)) for i in range(count)})
    samples: list[str] = []
    remaining = max_chars
    for index in indexes:
        useful = []
        for raw_line in str(page_list[index].get("text", "")).splitlines():
            # Shell transcripts and logs are not evidence of the prose language.
            # This matters especially for CJK manuals with long Latin identifiers.
            if _COMMAND_OR_LOG.search(raw_line):
                continue
            line = _URL.sub(" ", raw_line).strip()
            line = _TECHNICAL_TOKEN.sub(" ", line)
            letters = sum(char.isalpha() for char in line)
            if letters >= 12 and letters / max(1, len(line)) >= 0.35:
                useful.append(line)
        sample = "\n".join(useful)[:min(remaining, max_chars // count)]
        if sample:
            samples.append(sample)
            remaining -= len(sample)
        if remaining <= 0:
            break
    return "\n\n".join(samples), samples


_LINGUA_TO_BCP47 = {
    "KOREAN": "ko", "ENGLISH": "en", "JAPANESE": "ja", "CHINESE": "zh-Hans",
    "SPANISH": "es", "FRENCH": "fr", "GERMAN": "de", "PORTUGUESE": "pt-PT",
    "ITALIAN": "it", "DUTCH": "nl", "RUSSIAN": "ru", "UKRAINIAN": "uk",
    "POLISH": "pl", "CZECH": "cs", "SLOVAK": "sk", "BULGARIAN": "bg",
    "CROATIAN": "hr", "SERBIAN": "sr", "SLOVENE": "sl", "SWEDISH": "sv",
    "DANISH": "da", "BOKMAL": "no", "NYNORSK": "no", "FINNISH": "fi",
    "ESTONIAN": "et", "LATVIAN": "lv", "LITHUANIAN": "lt", "GREEK": "el",
    "TURKISH": "tr", "ARABIC": "ar", "HEBREW": "he", "HINDI": "hi",
    "BENGALI": "bn", "INDONESIAN": "id", "VIETNAMESE": "vi", "THAI": "th",
    "SWAHILI": "sw",
}
_TRADITIONAL_CHINESE = frozenset("體國學會為這個來時說對開關門書車馬魚鳥龍臺萬與專業東絲種識語檔並驗準據從將無務發後裡")
_BRAZILIAN_PORTUGUESE = re.compile(r"\b(?:você|vocês|ônibus|trem|arquivo|acadêmic[oa]|fato|equipe)\b", re.IGNORECASE)


@lru_cache(maxsize=1)
def _detector():
    from lingua import LanguageDetectorBuilder
    return LanguageDetectorBuilder.from_all_languages().with_preloaded_language_models().build()


def _language_code(language, text: str) -> str | None:
    code = _LINGUA_TO_BCP47.get(getattr(language, "name", str(language)).upper())
    if code == "zh-Hans" and any(char in _TRADITIONAL_CHINESE for char in text):
        return "zh-Hant"
    # Lingua detects Portuguese but not region. Default to pt-PT and promote to
    # pt-BR only when strong Brazilian lexical/orthographic markers occur.
    if code == "pt-PT" and _BRAZILIAN_PORTUGUESE.search(text):
        return "pt-BR"
    if code:
        return code
    iso = getattr(language, "iso_code_639_1", None)
    iso_name = getattr(iso, "name", None)
    if iso_name and iso_name.upper() != "NONE":
        return normalize_detected_language(iso_name)
    return None


def _confident_sample_sizes(detector, samples: Iterable[str]) -> dict[str, int]:
    """Return confidently detected languages weighted by alphabetic content."""
    sizes: dict[str, int] = {}
    for sample in samples:
        values = detector.compute_language_confidence_values(sample)
        if values and float(values[0].value) >= 0.55:
            code = _language_code(values[0].language, sample)
            if code:
                sizes[code] = sizes.get(code, 0) + sum(char.isalpha() for char in sample)
    return sizes


def _is_meaningfully_multilingual(detector, samples: Iterable[str]) -> bool:
    """Ignore short foreign fragments such as names, affiliations, and citations."""
    sizes = sorted(_confident_sample_sizes(detector, samples).values(), reverse=True)
    if len(sizes) < 2:
        return False
    total = sum(sizes)
    return sizes[1] >= 120 and sizes[1] / max(1, total) >= 0.20


def detect_document_language(pages: Iterable[dict]) -> dict[str, object]:
    """Detect source language locally. Failure is represented as ``und``."""
    text, page_samples = _sample_text(pages)
    if len(text) < 40:
        return {"language": "und", "confidence": 0.0, "supported": False}
    try:
        detector = _detector()
        values = detector.compute_language_confidence_values(text)
        if not values:
            return {"language": "und", "confidence": 0.0, "supported": False}
        best = values[0]
        confidence = float(best.value)
        code = _language_code(best.language, text)
        if confidence < 0.35:
            return {"language": "und", "confidence": round(confidence, 4), "supported": False}
        chunks = [chunk.strip() for chunk in re.split(r"\n\s*\n|\n", text)
                  if sum(char.isalpha() for char in chunk) >= 40]
        # A single confidently classified line used to mark the whole document
        # as multilingual. Academic PDFs commonly contain foreign author names,
        # affiliations, and references, so require a substantial second-language
        # share instead. Prefer line/paragraph chunks to retain mixed-page signal.
        language_samples = chunks[:80] if len(chunks) > 1 else page_samples
        if _is_meaningfully_multilingual(detector, language_samples):
            return {"language": "mul", "confidence": round(confidence, 4), "supported": False}
        if code is None:
            return {"language": "und", "confidence": round(confidence, 4), "supported": False}
        return {"language": code, "confidence": round(confidence, 4), "supported": code in DOCUMENT_LANGUAGE_CODES}
    except Exception:
        logger.exception("Document language detection failed; preserving upload as und")
        return {"language": "und", "confidence": 0.0, "supported": False}


def api_language_error(value: str, *, source: bool = False) -> dict[str, object]:
    return {
        "code": "unsupported_source_language" if source else "unsupported_target_language",
        "params": {"language": value},
        "fallback": "The selected language is not supported.",
    }


def api_reading_mode_error(value: object) -> dict[str, object]:
    return {
        "code": "unsupported_reading_mode",
        "params": {"reading_mode": value},
        "fallback": "The selected reading mode is not supported.",
    }


def _normalize_output_candidate(value: str) -> str:
    return normalize_document_language(value, allow_legacy=True)


def _first_valid_language(candidates: Iterable[tuple[object, object]]) -> str | None:
    for raw, normalizer in candidates:
        if not isinstance(raw, str) or not raw.strip():
            continue
        try:
            return normalizer(raw)
        except ValueError:
            continue
    return None


def _load_user_settings(user_settings: dict | None, username: str | None) -> dict:
    if user_settings is not None:
        return user_settings
    if username is None:
        return {}
    from services.db import db_get_language_settings
    return db_get_language_settings(username) or {}


def resolve_output_language(
    *,
    scope: Literal["document", "workspace", "ui"] = "document",
    requested: str | None = None,
    doc: dict | None = None,
    user_settings: dict | None = None,
    username: str | None = None,
) -> str:
    """Resolve effective output language using scope precedence, falling back to ``en``."""
    if scope not in ("document", "workspace", "ui"):
        raise ValueError(f"Unsupported language resolution scope: {scope}")

    if scope == "ui":
        early: tuple[tuple[object, object], ...] = ((requested, normalize_ui_locale),)
    elif scope == "workspace":
        early = ((requested, _normalize_output_candidate),)
    else:
        early = (
            (requested, _normalize_output_candidate),
            ((doc or {}).get("preferred_target_language"), _normalize_output_candidate),
        )
    resolved = _first_valid_language(early)
    if resolved:
        return resolved

    settings = _load_user_settings(user_settings, username)
    if scope == "ui":
        late: tuple[tuple[object, object], ...] = ((settings.get("ui_locale"), normalize_ui_locale),)
    else:
        late = (
            (settings.get("target_language"), _normalize_output_candidate),
            (settings.get("ui_locale"), normalize_ui_locale),
        )
    return _first_valid_language(late) or "en"


def _parse_metadata(raw_meta: object) -> dict:
    if isinstance(raw_meta, dict):
        return raw_meta
    if isinstance(raw_meta, str) and raw_meta.strip():
        try:
            parsed = json.loads(raw_meta)
            return parsed if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    return {}


def _comparable_language(code: str | None) -> str | None:
    if not isinstance(code, str) or not code.strip():
        return None
    try:
        return normalize_document_language(code)
    except ValueError:
        normalized = normalize_detected_language(code)
        return None if normalized in SPECIAL_SOURCE_LANGUAGE_CODES else normalized


def resolve_reading_mode(
    *,
    doc: dict | None = None,
    user_settings: dict | None = None,
    resolved_source_lang: str | None = None,
    target_lang: str | None = None,
) -> Literal["bilingual", "source_only"]:
    """Resolve effective reading mode: doc override -> user default -> source==target -> bilingual."""
    meta = _parse_metadata((doc or {}).get("metadata"))
    try:
        doc_mode = normalize_reading_mode(meta.get("reading_mode"), allow_none=True)
        if doc_mode is not None:
            return doc_mode  # type: ignore[return-value]
    except ValueError:
        pass

    try:
        user_mode = normalize_reading_mode((user_settings or {}).get("default_reading_mode"), allow_none=True)
        if user_mode == "source_only":
            return "source_only"
    except ValueError:
        pass

    source = _comparable_language(resolved_source_lang)
    target = _comparable_language(target_lang)
    if source and target and source == target:
        return "source_only"
    return "bilingual"
