"""Deterministic protected-literal checks for general-document translation."""
from __future__ import annotations
import re

_URL = re.compile(r"https?://[^\s<>()\]]+")
_INLINE_CODE = re.compile(r"`([^`\n]+)`")
# A unit must end here: the 's' in 'Figure 2.20 shows' is not seconds.
_NUMBER_UNIT = re.compile(r"(?<![\w.])(?:[-+]?\d+(?:[.,]\d+)*\s?(?:%|ms|s|MB|GB|KB|Hz|kHz|MHz|GHz|°C|V|A|mA|kg|km|cm|mm)(?!\w)|[-+]?\d+(?:[.,]\d+)*(?![%\w.]))")
_COMMAND = re.compile(r"(?m)^(?:\$\s*)?((?:sudo|curl|wget|npm|npx|pnpm|yarn|pip|python|docker|kubectl|git)\s+[^\n]+)$")
_PATH = re.compile(r"(?<![:/\w])(?:/(?:[\w-]+/)*[\w-]+(?:\.[\w-]+)*|[A-Za-z]:\\(?:[^\s\\]+\\)*[^\s\\]+)")


# English decades are calendar values, not durations in seconds. Preserve the
# year while allowing the suffix to be translated (1960s -> 1960년대).
_DECADE = re.compile(r"\b((?:1[0-9]|20)[0-9]0)(?:['’]?s)\b")

_NUMBER_UNIT_PARTS = re.compile(
    r"^([-+]?\d+(?:[.,]\d+)*)\s?(%|ms|s|MB|GB|KB|Hz|kHz|MHz|GHz|°C|V|A|mA|kg|km|cm|mm)?$"
)
_GROUPING_COMMA_NUMBER_RE = re.compile(
    r"(?<![0-9.])(?<![0-9],)([-+]?(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d+)?)(?![0-9]|,[0-9])"
)

_NUMERAL_TRANSLATION = str.maketrans({
    **{chr(0x0966 + i): str(i) for i in range(10)},  # Devanagari ०-९
    **{chr(0x09E6 + i): str(i) for i in range(10)},  # Bengali ০-৯
    **{chr(0x0660 + i): str(i) for i in range(10)},  # Arabic-Indic ٠-٩
    **{chr(0x06F0 + i): str(i) for i in range(10)},  # Extended Arabic-Indic ۰-۹
    **{chr(0xFF10 + i): str(i) for i in range(10)},  # Fullwidth ０-９
    "\uff05": "%",  # Fullwidth ％
})

LOCALIZED_UNIT_ALIASES: dict[str, tuple[str, ...]] = {
    "ms": ("毫秒", "ミリ秒", "밀리초", "मिलीसेकंड", "मि॰से॰"),
    "s": ("秒", "秒钟", "초", "सेकंड", "से॰"),
    "KB": ("千字节", "キロバイト", "킬로바이트", "केबी", "किलोबाइट"),
    "MB": ("兆字节", "メガバイト", "메가바이트", "एमबी", "मेगाबाइट"),
    "GB": ("吉字节", "ギガバイト", "기가바이트", "जीबी", "गीगाबाइट"),
    "Hz": ("赫兹", "ヘルツ", "헤르츠", "हर्ट्ज़", "हर्ट्ज"),
    "kHz": ("千赫", "千赫兹", "キロヘルツ", "킬로헤르츠", "किलोहर्ट्ज़", "किलोहर्ट्ज"),
    "MHz": ("兆赫", "兆赫兹", "メガヘルツ", "메가헤르츠", "मेगाहर्ट्ज़", "मेगाहर्ट्ज"),
    "GHz": ("吉赫", "吉赫兹", "ギガヘルツ", "기가헤르츠", "गीगाहर्ट्ज़", "गीगाहर्ट्ज"),
    "°C": ("摄氏度", "℃", "摂氏", "섭씨", "डिग्री सेल्सियस", "सेल्सियस"),
    "kg": ("千克", "公斤", "キログラム", "キロ", "킬로그램", "किग्रा", "किलोग्राम"),
    "km": ("千米", "公里", "キロメートル", "킬로미터", "किमी", "किलोमीटर"),
    "cm": ("厘米", "公分", "センチメートル", "センチ", "센티미터", "सेमी", "सेंटीमीटर"),
    "mm": ("毫米", "ミリメートル", "ミリ", "밀리미터", "मिमी", "मिलीमीटर"),
    "%": ("％", "百分比", "パーセント", "퍼센트", "प्रतिशत"),
}


_JAPANESE_SI_COLLISION_SUFFIXES = r"(?!メートル|グラム|リットル|バイト|ヘルツ|秒|ワット|アンペア|ボルト|カロリー)"

_ALIAS_TRAILING_BOUNDARIES: dict[str, str] = {
    "ミリ": _JAPANESE_SI_COLLISION_SUFFIXES,
    "キロ": _JAPANESE_SI_COLLISION_SUFFIXES,
    "センチ": _JAPANESE_SI_COLLISION_SUFFIXES,
}


def normalize_numerals(text: str) -> str:
    """Map Devanagari, Bengali, Arabic-Indic, Extended Arabic-Indic, and fullwidth digits/percent to ASCII."""
    return (text or "").translate(_NUMERAL_TRANSLATION)


def _unwrap_latex_values(text: str) -> str:
    r"""Read values typeset in LaTeX ($5\,\text{mm}$, $10\%$, $1{,}000$) as plain text."""
    text = re.sub(r"\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}", r"\1", text)
    text = text.replace("{,}", ",").replace(r"\%", "%")
    return re.sub(r"\\[,;:! ]|~", " ", text)


def _strip_grouping_commas(text: str) -> str:
    """Strip Western (1,000,000) and Indian (10,00,000) thousands commas while keeping decimal points."""
    return _GROUPING_COMMA_NUMBER_RE.sub(lambda m: m.group(1).replace(",", ""), text)


class TranslationIntegrityError(ValueError):
    document_task_error_code = "translation_integrity_failed"

    def __init__(self, message: str, missing=()):
        super().__init__(message)
        self.error_params = {"missing": ", ".join(str(value)[:100] for value in missing[:5])}


def _extract_protected_literals(source: str) -> tuple[list[str], set[str]]:
    values: list[str] = []
    verbatim_values: set[str] = set()
    for pattern in (_URL, _INLINE_CODE, _COMMAND, _PATH, _NUMBER_UNIT):
        text = source or ""
        if pattern is _NUMBER_UNIT:
            text = _DECADE.sub(r"\1 ", text)
        for match in pattern.finditer(text):
            value = match.group(1) if pattern in (_INLINE_CODE, _COMMAND) else match.group(0)
            value = value.rstrip(".,;:") if pattern is _URL else value
            if value and value not in values:
                values.append(value)
                if pattern is not _NUMBER_UNIT:
                    verbatim_values.add(value)
    return values, verbatim_values


def protected_literals(source: str) -> list[str]:
    values, _ = _extract_protected_literals(source)
    return values


def _match_number_unit(literal: str, normalized_translation: str) -> str:
    parts = _NUMBER_UNIT_PARTS.match(literal)
    if not parts:
        return "matched" if literal in normalized_translation else "missing"

    num_str, unit = parts.group(1), parts.group(2) or ""
    norm_num = _strip_grouping_commas(normalize_numerals(num_str))
    num_prefix = rf"(?<![0-9.]){re.escape(norm_num)}"

    if not unit:
        if re.search(rf"{num_prefix}(?!(?:[0-9]|\.[0-9]))", normalized_translation):
            return "matched"
        return "missing"

    unit_boundary = r"(?![A-Za-z0-9_])" if unit[-1].isalnum() else ""
    if re.search(rf"{num_prefix}\s*{re.escape(unit)}{unit_boundary}", normalized_translation):
        return "matched"

    for alias in LOCALIZED_UNIT_ALIASES.get(unit, ()):
        trailing = _ALIAS_TRAILING_BOUNDARIES.get(alias, "")
        if re.search(rf"{num_prefix}\s*{re.escape(alias)}{trailing}", normalized_translation):
            return "localized"
    return "missing"


def validate_translation_integrity(source: str, translation: str) -> dict:
    protected, verbatim_values = _extract_protected_literals(source)
    raw_translation = translation or ""
    normalized_translation = _strip_grouping_commas(normalize_numerals(_unwrap_latex_values(raw_translation)))
    missing: list[str] = []
    localized_units: list[str] = []

    for value in protected:
        if value in verbatim_values:
            if value not in raw_translation:
                missing.append(value)
            continue
        status = _match_number_unit(value, normalized_translation)
        if status == "missing":
            missing.append(value)
        elif status == "localized":
            localized_units.append(value)

    return {
        "valid": not missing,
        "protected_count": len(protected),
        "missing": missing,
        "localized_units": localized_units,
    }


def _raise_integrity_error(missing: list[str]) -> None:
    preview = ", ".join(repr(item) for item in missing[:5])
    raise TranslationIntegrityError(
        f"Protected code, URLs, or numeric values were changed in translation: {preview}",
        missing,
    )


def assert_translation_integrity(source: str, translation: str) -> None:
    result = validate_translation_integrity(source, translation)
    if result["missing"]:
        _raise_integrity_error(result["missing"])


def reject_empty_translation(source: str, translation: str) -> None:
    from services.generation_errors import GenerationError

    if source.strip() and not translation.strip():
        raise GenerationError("translation_empty", "Translation returned no text.")


def check_translation_integrity(source: str, translation: str, *, style: str = "academic",
                                ignore_math: bool = False, ignore_table: bool = False,
                                ignore_refs: bool = False) -> list[dict]:
    """Full-page literal checks cannot distinguish intentional omissions from loss.

    Parsers may flatten tables into prose, so excluding only Markdown tables is
    insufficient. Surface missing literals as warnings for selective requests;
    keep strict rejection for full translations and always reject empty output.
    """
    reject_empty_translation(source, translation)
    result = validate_translation_integrity(source, translation)
    if result["missing"]:
        try:
            _raise_integrity_error(result["missing"])
        except TranslationIntegrityError as exc:
            if not (ignore_math or ignore_table or ignore_refs or style == "summary"):
                raise
            return [{
                "code": "translation_integrity_warning",
                "params": exc.error_params,
                "fallback": "Some source values are absent. Omission options or summary style may explain this; compare with the original.",
            }]
    if result["localized_units"]:
        return [{
            "code": "translation_unit_localized_warning",
            "params": {"units": ", ".join(result["localized_units"][:5])},
            "fallback": "Measurement units were localized in translation; compare numeric values with the original.",
        }]
    return []
