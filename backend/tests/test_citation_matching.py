import json
from pathlib import Path

import pytest

from services.citation_matching import author_year_key, citation_matches, resolve_key

# The viewer's tests read the same file, so both implementations keep one set of rules.
CASES = json.loads((Path(__file__).parent / 'fixtures' / 'citation_cases.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('case', CASES, ids=lambda case: case['name'])
def test_shared_cases(case):
    refs = dict.fromkeys(case['refs'], '')
    resolved = [resolve_key(key, refs)
                for _, _, keys in sorted(citation_matches(case['text'], case['style'])) for key in keys]
    assert [key for key in resolved if key] == case['keys']


def test_author_year_key_ignores_diacritics_however_they_were_extracted():
    assert {author_year_key(name, '2023') for name in ('Akyürek', 'Aky¨urek', 'Akyürek')} == {'akyurek2023'}


def test_superscripts_are_only_read_on_request():
    assert list(citation_matches('responses in humans19–21 and others.')) == []
