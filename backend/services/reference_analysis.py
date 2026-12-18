"""The sentences of a document that cite each of its references."""
import re

from services.citation_matching import citation_matches, resolve_key
from services.reference_parser import document_regions


def sample_contexts(found, limit):
    """At most `limit` contexts, spread over the sections of the document."""
    if limit <= 0:
        return []
    if len(found) <= limit:
        return found
    # Reserve a slot for every represented section before filling spare slots.
    # Methods/results take priority when the caller supplies a very small budget.
    buckets = {section: [i for i, item in enumerate(found) if item['section'] == section]
               for section in ('method', 'results', 'conclusion', 'intro_related', 'appendix', 'unknown')}
    quotas = dict.fromkeys(buckets, 0)
    remaining = limit
    while remaining:
        for section, indices in buckets.items():
            if remaining and quotas[section] < len(indices):
                quotas[section] += 1
                remaining -= 1
    selected = []
    for section, indices in buckets.items():
        count = quotas[section]
        if count == 1:
            selected.append(indices[0])
        elif count > 1:
            selected.extend(indices[round(i * (len(indices) - 1) / (count - 1))] for i in range(count))
    return [found[i] for i in sorted(selected)]


def find_contexts(pages, references, style=None):
    """Every verbatim citation context in the body, by reference key, in reading order."""
    found, seen = {key: [] for key in references}, {}
    for page_num, section, bibliography, text in document_regions(pages):
        if bibliography:
            continue
        for start, end, cited in sorted(citation_matches(text, style)):
            keys = list(dict.fromkeys(filter(None, (resolve_key(key, references) for key in cited))))
            if not keys:
                continue
            boundary = text.rfind('\n\n', 0, start)
            left = max(boundary + 2 if boundary >= 0 else 0, start - 600)
            right = text.find('\n\n', end)
            right = min(right if right >= 0 else len(text), end + 600)
            at = start - left - (len(text[left:right]) - len(text[left:right].lstrip()))
            quote = text[left:right].strip()
            for key in keys:
                identity = (key, page_num, section, re.sub(r'\s+', ' ', quote))
                if identity in seen:
                    seen[identity]['grouped'] |= len(cited) > 1
                    continue
                item = {'page_num': page_num, 'section': section, 'quote': quote, 'at': at,
                        'grouped': len(cited) > 1}
                seen[identity] = item
                found[key].append(item)
    return found
