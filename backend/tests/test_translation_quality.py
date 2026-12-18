import re

import pytest

from services.translation_quality import (
    LOCALIZED_UNIT_ALIASES,
    TranslationIntegrityError,
    assert_translation_integrity,
    check_translation_integrity,
    normalize_numerals,
    validate_translation_integrity,
)


def test_normalize_numerals_covers_supported_scripts():
    assert normalize_numerals("०१२३४५६७८९") == "0123456789"
    assert normalize_numerals("০১২৩৪৫৬৭৮৯") == "0123456789"
    assert normalize_numerals("٠١٢٣٤٥٦٧٨٩") == "0123456789"
    assert normalize_numerals("۰۱۲۳۴۵۶۷۸۹") == "0123456789"
    assert normalize_numerals("０１２３４５６７８９％") == "0123456789%"


def test_localized_unit_aliases_contains_expected_units():
    expected = {"ms", "s", "KB", "MB", "GB", "Hz", "kHz", "MHz", "GHz", "°C", "kg", "km", "cm", "mm", "%"}
    assert expected.issubset(set(LOCALIZED_UNIT_ALIASES.keys()))


def test_devanagari_and_fullwidth_digits_pass():
    source = "Latency is 50 ms and accuracy is 94.5%."
    assert validate_translation_integrity(source, "विलंबता ५० ms और सटीकता 94.5% है।")["valid"] is True
    assert validate_translation_integrity(source, "遅延は５０ミリ秒、精度は９４.５％です。")["valid"] is True


def test_western_and_indian_grouping_commas_and_decimal_preservation():
    assert validate_translation_integrity("Dataset has 1,000,000 rows.", "डेटासेट में १०,००,००० पंक्तियाँ हैं।")["valid"] is True
    assert validate_translation_integrity("Dataset has 10,00,000 rows.", "Dataset has 1,000,000 rows.")["valid"] is True
    assert validate_translation_integrity("Accuracy is 94.5%.", "Accuracy is 945%.")["valid"] is False


@pytest.mark.parametrize("translated", ["50毫秒", "50ミリ秒", "50 मिलीसेकंड"])
def test_localized_units_warn_without_failing(translated):
    result = validate_translation_integrity("Latency is 50 ms.", f"Result: {translated}.")
    assert result["valid"] is True
    assert result["localized_units"]

    warnings = check_translation_integrity("Latency is 50 ms.", f"Result: {translated}.")
    assert len(warnings) == 1
    assert warnings[0]["code"] == "translation_unit_localized_warning"


def test_changed_number_or_dropped_url_or_code_still_fails():
    cases = [
        ("Latency is 50 ms.", "Latency is 49 ms."),
        ("Run `pip install foo` first.", "Run install first."),
        ("Visit https://example.com for docs.", "Visit the site for docs."),
        ("pip install easypaper", "Install easypaper"),
        ("Check /var/log/app.log for errors.", "Check the log file for errors."),
    ]
    for source, translation in cases:
        with pytest.raises(TranslationIntegrityError) as exc_info:
            assert_translation_integrity(source, translation)
        assert re.search(r"[가-힣]", str(exc_info.value)) is None
        with pytest.raises(TranslationIntegrityError):
            check_translation_integrity(source, translation)
