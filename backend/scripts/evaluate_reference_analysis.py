"""Opt-in live evaluation of the reference ranking with the configured chat provider.

Incurs normal inference costs. Supply a local PDF and an output path; the PDF is not imported into
the library. For Attention Is All You Need (arXiv:1706.03762v7) it also checks that Adam [20], whose
method the paper adopts, outranks the background example [22].
"""
import argparse
import asyncio
import json
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config import get_chat_model, get_chat_provider
from services import llm_client, reference_ranking
from services.pdf_parser import extract_pages
from services.reference_parser import parse_references


async def evaluate(pdf, title, language):
    pages = await asyncio.to_thread(extract_pages, str(pdf), 'pymupdf')
    references = parse_references(pages).entries
    calls = []
    stream = llm_client.stream_chat

    async def measured(system, messages, **options):
        calls.append({'input_characters': len(system) + sum(len(message['content']) for message in messages)})
        started, answer = time.monotonic(), []
        async for token in stream(system, messages, **options):
            answer.append(token)
            yield token
        calls[-1].update(output_characters=len(''.join(answer)), seconds=round(time.monotonic() - started, 1))

    # Nothing is read from or written to the library.
    doc = {'id': 'evaluation', 'metadata': {'title': title}}
    with patch('services.library.get_pdf_path', return_value=str(pdf)), \
         patch('services.reparse.load_document_pages', return_value=pages), \
         patch('services.library.get_page_insight', return_value=None), \
         patch('services.library.get_document', return_value=doc), \
         patch('services.db.db_save_page_insight'), \
         patch('services.reference_ranking._link_cited_papers', new=AsyncMock()), \
         patch('services.llm_client.stream_chat', new=measured):
        ranking = await reference_ranking.request_ranking(doc, language, force=True)

    items, issues = ranking.get('items', {}), []
    if 'Adam' in references.get('20', '') and 'self-attentive' in references.get('22', '').lower():
        if (items['20']['score'] or 0) <= (items['22']['score'] or 0):
            issues.append('Adam [20] should outrank the background example [22]')
    return {
        'provider': get_chat_provider(), 'model': get_chat_model(), 'calls': calls, 'issues': issues,
        'top': [{'key': key, **items[key]} for key in ranking.get('top', [])],
        'others': {key: {'score': item['score'], 'text': references[key][:120]}
                   for key, item in items.items() if not item['rank']},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pdf', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--title', help='Title of the paper; defaults to the file name')
    parser.add_argument('--language', default='ko')
    args = parser.parse_args()
    report = asyncio.run(evaluate(args.pdf, args.title or args.pdf.stem, args.language))
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(f"Wrote {args.output}; {len(report['issues'])} issue(s). Check the reasons against the source PDF.")
    return bool(report['issues'])


if __name__ == '__main__':
    raise SystemExit(main())
