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


@pytest.mark.parametrize("text", [
    "Values 1,000, 2,000 rows.",
    "1,000,000, respectively.",
    "Value a,1,000 stays valid.",
])
def test_grouped_numbers_adjacent_to_prose_commas_remain_valid(text):
    result = validate_translation_integrity(text, text)
    assert result["valid"] is True
    assert result["missing"] == []


def test_prose_comma_grouped_numbers_do_not_hide_altered_values_or_malformed_groups():
    assert validate_translation_integrity("Figure 5", "Figure 5,000, and 6")["valid"] is False
    assert validate_translation_integrity("Figure 5", "Figure 5,000")["valid"] is False
    assert validate_translation_integrity("Code 1,000,23", "Code 100023")["valid"] is False
    assert validate_translation_integrity("Code 12,1,000", "Code 121000")["valid"] is False


@pytest.mark.parametrize("source,translation,expected_valid", [
    ("5 mm", "5ミリ秒", False),
    ("5 mm", "5ミリグラム", False),
    ("5 mm", "5ミリメートル", True),
    ("5 mm", "5ミリ", True),
    ("5 kg", "5キロメートル", False),
    ("5 kg", "5キロバイト", False),
    ("5 kg", "5キロヘルツ", False),
    ("5 kg", "5キログラム", True),
    ("5 kg", "5キロ", True),
    ("5 cm", "5センチメートル", True),
    ("5 cm", "5センチ", True),
    ("5 cm", "5センチグラム", False),
])
def test_japanese_short_unit_aliases_reject_prefix_collisions(source, translation, expected_valid):
    result = validate_translation_integrity(source, translation)
    assert result["valid"] is expected_valid
    if expected_valid:
        assert result["localized_units"] == [source]


@pytest.mark.parametrize("source,translation", [
    ("The gap is x = 5 mm wide.", r"간격은 $x = 5\,\text{mm}$이다."),
    ("A rate of p = 10% holds.", r"비율은 $p = 10\%$이다."),
    ("We use N = 1,000 items.", r"$N = 1{,}000$개를 쓴다."),
    ("Sampled at f = 20 kHz.", r"$f = 20~\mathrm{kHz}$로 샘플링한다."),
])
def test_values_written_in_latex_are_not_reported_missing(source, translation):
    assert validate_translation_integrity(source, translation)["missing"] == []
    assert validate_translation_integrity(source, "없음")["missing"]
