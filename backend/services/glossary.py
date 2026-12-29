"""The user's own translation terms, stored as {target_lang: [{"source", "target"}]}."""

MAX_SIDE = 120


def is_valid(glossary) -> bool:
    """Whether a glossary read from an archive has the shape the settings API would have stored."""
    return isinstance(glossary, dict) and all(
        isinstance(terms, list) and all(
            isinstance(term, dict) and set(term) == {"source", "target"} and all(
                isinstance(side, str) and 0 < len(side) <= MAX_SIDE and side == " ".join(side.split())
                for side in term.values())
            for term in terms)
        for terms in glossary.values())


def by_term(glossary) -> dict:
    return {(lang, term["source"].casefold()): term for lang, terms in (glossary or {}).items() for term in terms}


def merge_keyed(before: dict, left: dict, right: dict) -> dict:
    """Three-way merge per key, in the order of ``left``. It never stops for a decision: when both
    sides changed an entry, the left side wins, and an edit wins over a deletion."""
    result = {}
    for key in {**left, **right}:
        old, mine, theirs = before.get(key), left.get(key), right.get(key)
        entry = mine if theirs == old else theirs if mine == old else mine or theirs
        if entry:
            result[key] = entry
    return result


def merge(base, local, remote) -> dict:
    """Three-way merge by term, in local order."""
    result = {}
    for (lang, _), term in merge_keyed(*map(by_term, (base, local, remote))).items():
        result.setdefault(lang, []).append(term)
    return result
