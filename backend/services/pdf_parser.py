import base64
import fitz  # PyMuPDF
import itertools
import math
import os
import re
import unicodedata
from functools import lru_cache
from html import unescape
from typing import List, Dict, Any, Optional, Sequence, Tuple

from services.pdf_figures import surroundings, with_labels
from services.pdf_layout import EQUATION_TAG_RE, ascii_forms, normalized
from services.pdf_korean import read_text
from services.pdf_paragraphs import flow_text, is_mark, join_caption_columns, join_lines, line_break, line_text, on_one_row, prose_rows, texts_in_boxes
from services.pdf_readable import readable
from services.pdf_tables import find_table_boxes, page_table_bboxes, ruled_tables, visible_drawings, visible_pictures

_TEXT_FLAGS = fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES  # Large pictures take minutes to decode.


def extract_pages(
    pdf_path: str,
    engine: Optional[str] = None,
    *,
    normalize_layout: bool = True,
    on_progress: Optional[Any] = None,
) -> List[Dict[str, Any]]:
    """
    PDF에서 페이지별 텍스트 블록을 추출합니다.
    선택된 엔진(pymupdf, pdfplumber, marker, mineru)에 따라 파싱을 수행합니다.
    """
    if engine is None:
        try:
            from config import get_pdf_parser_engine
            engine = get_pdf_parser_engine()
        except Exception:
            engine = "pymupdf"

    engine = (engine or "pymupdf").lower().strip()

    from services.pdf_layout import normalize_document
    if engine == "pdfplumber":
        pages = _extract_pages_pdfplumber(pdf_path, on_progress=on_progress)
    elif engine == "marker":
        pages = _extract_pages_marker(pdf_path)
    elif engine == "mineru":
        pages = _extract_pages_mineru(pdf_path)
    else:
        pages = _extract_pages_pymupdf(pdf_path, on_progress=on_progress)
    if not normalize_layout:
        for page in pages:
            page.pop("_layout_native", None)
            page.pop("_formulas", None)
            if turn := page.pop("_turn", None):
                from services.pdf_text_recovery import turn_boxes
                page["blocks"] = turn_boxes(page["blocks"], ~turn)
        return pages
    return normalize_document(pages, pdf_path, on_progress=on_progress)


def _extract_pages_pymupdf(pdf_path: str, *, on_progress: Optional[Any] = None) -> List[Dict[str, Any]]:
    doc = fitz.open(pdf_path)
    try:
        pages = []
        recovery_context = {}
        total = len(doc)

        for page_num in range(total):
            page = doc[page_num]
            page_data = _extract_page(page, page_num + 1, recovery_context)
            page_data["parser_engine"] = "pymupdf"
            pages.append(page_data)
            if on_progress is not None:
                on_progress("extracting", page_num + 1, total)

        return pages
    finally:
        doc.close()


def _extract_pages_pdfplumber(pdf_path: str, *, on_progress: Optional[Any] = None) -> List[Dict[str, Any]]:
    try:
        import pdfplumber
    except ImportError:
        import logging
        logging.warning("pdfplumber가 설치되어 있지 않아 PyMuPDF 파서로 폴백합니다.")
        return _extract_pages_pymupdf(pdf_path, on_progress=on_progress)

    try:
        pages = []
        from services.pdf_text_recovery import needs_text_recovery
        recovery_context = {}
        with pdfplumber.open(pdf_path) as pdf, fitz.open(pdf_path) as source:
            total = len(pdf.pages)
            for idx, p in enumerate(pdf.pages):
                page_num = idx + 1
                if needs_text_recovery(source[idx]):
                    recovered = _extract_page(source[idx], page_num, recovery_context)
                    recovered["parser_engine"] = "pdfplumber"
                    pages.append(recovered)
                    if on_progress is not None:
                        on_progress("extracting", page_num, total)
                    continue
                text = p.extract_text() or ""
                blocks = []
                if text:
                    blocks.append({
                        "bbox": (0, 0, p.width, p.height),
                        "text": text,
                        "type": 0
                    })
                pages.append({
                    "page_num": page_num,
                    "text": text,
                    "blocks": blocks,
                    "parser_engine": "pdfplumber"
                })
                if on_progress is not None:
                    on_progress("extracting", page_num, total)
        return pages if pages else _extract_pages_pymupdf(pdf_path, on_progress=on_progress)
    except Exception as e:
        import logging
        logging.warning(f"pdfplumber 파싱 중 오류 발생 ({e}). PyMuPDF로 폴백합니다.")
        return _extract_pages_pymupdf(pdf_path, on_progress=on_progress)


def _extract_pages_marker(pdf_path: str) -> List[Dict[str, Any]]:
    try:
        from services.pdf_text_recovery import needs_text_recovery

        page_trees, converter = _marker_json_pages(pdf_path)
        ocr_off = bool((converter.config or {}).get("disable_ocr"))
        recovery_context = {}

        pages = []
        with fitz.open(pdf_path) as source:
            for idx, page_json in enumerate(page_trees):
                if ocr_off and needs_text_recovery(source[idx]):
                    # Without its OCR, Marker returns a scanned page as one empty figure.
                    # Read it like the other parsers do, or report why that failed.
                    recovered = _extract_page(source[idx], idx + 1, recovery_context)
                    recovered["parser_engine"] = "marker"
                    pages.append(recovered)
                    continue
                pages.append({
                    "page_num": idx + 1,
                    "text": clean_text_for_translation(_marker_page_text(page_json)),
                    "blocks": _marker_layout_blocks(page_json),
                    "parser_engine": "marker"
                })
        if not pages:
            raise RuntimeError("Marker returned no pages")
        return pages
    except Exception as e:
        raise RuntimeError(f"Marker 파서 실행 실패: {e}") from e


class _TextToken:
    __slots__ = ("word", "start", "end")

    def __init__(self, word: str, start: int, end: int):
        self.word = word
        self.start = start
        self.end = end


_CROSS_PAGE_TOKEN_RE = re.compile(
    r'[a-zA-Z0-9\u3131-\uD79D\u4e00-\u9fff]+(?:-\s*\n\s*[a-zA-Z0-9\u3131-\uD79D\u4e00-\u9fff]+)*'
)


def normalize_with_offsets(text: str) -> List[_TextToken]:
    """텍스트에서 정규화 단어와 해당 단어의 원문 시작/끝 오프셋을 추출합니다.
    하이픈 줄바꿈(예: experi-\n mental)도 하나의 단어로 결합하면서 원문 오프셋을 유지합니다."""
    tokens = []
    for m in _CROSS_PAGE_TOKEN_RE.finditer(text):
        raw = m.group(0)
        norm = re.sub(r'-\s*\n\s*', '', raw).lower()
        tokens.append(_TextToken(norm, m.start(), m.end()))
    return tokens


def _line_ends(page_text: str) -> Tuple[str, List[int]]:
    """The letters of a page and the places between its lines."""
    lines = [normalized(line)[0] for line in page_text.splitlines()]
    return "".join(lines), [0, *itertools.accumulate(map(len, lines))]


def _cut_at_page_end(text: str, page_text: str, next_text: str) -> Optional[Tuple[str, str]]:
    """Cut a paragraph at the letter where the last line of one page meets the first line of the next."""
    letters, offsets = normalized(text)
    page, ends = _line_ends(page_text)
    following, starts = _line_ends(next_text)
    line_ends = {page[end - 10:end] for end in ends if end >= 10}
    line_starts = {following[start:start + size] for start in starts for size in range(1, 11)}
    for i in range(10, len(letters)):
        if letters[i - 10:i] in line_ends and letters[i:i + 10] in line_starts and letters[i - 10:i + 10] not in page:
            break
    else:
        return None
    cut = offsets[i]
    if text.count("$", 0, cut) % 2:
        cut = text.rindex("$", 0, cut)  # a formula goes to the next page as a whole
    while text[cut - 1] in "([{「『（［【〈《“‘":
        cut -= 1
    divided = text[cut - 1:cut + 1].isalpha() and not _CJK_LETTER_RE.search(text[cut - 1:cut + 1])
    return text[:cut].strip() + "-" * divided, text[cut:].strip()


def _find_cross_page_split(item_text: str, current_fitz_text: str, next_fitz_text: str) -> Optional[Tuple[str, str]]:
    """MinerU가 다음 페이지로 이어진 문단을 현재 페이지 블록에 조기 병합해버린 경우,
    실제 PDF 텍스트 레이어(PyMuPDF)와 대조하여 분할 지점(part_curr, part_next)을 찾습니다."""
    if not item_text or not next_fitz_text:
        return None
    if parts := _cut_at_page_end(item_text, current_fitz_text, next_fitz_text):
        return parts

    # A line that begins or ends with a formula is not spelled as printed: compare words.
    def _norm_words(text: str) -> List[str]:
        t = re.sub(r'-\s*\n\s*', '', text)
        t = re.sub(r'[^a-zA-Z0-9\u3131-\uD79D\u4e00-\u9fff]+', ' ', t)
        return t.strip().lower().split()

    tokens = normalize_with_offsets(item_text)
    item_words = [t.word for t in tokens]
    if len(item_words) < 10:
        return None

    next_words = _norm_words(next_fitz_text)
    if len(next_words) < 5:
        return None

    curr_norm_str = ' '.join(_norm_words(current_fitz_text))

    def first_continuation(next_str: str, window: int) -> int:
        for i in range(5, len(item_words) - window + 1):
            probe = ' '.join(item_words[i:i + window])
            if probe in next_str and probe not in curr_norm_str:
                return i
        return -1

    found_split_word_idx = first_continuation(' '.join(next_words[:200]), 4)
    if found_split_word_idx == -1:
        # The next page may draw a figure or table first, pushing the continuation past
        # its first 200 words. Anywhere on that page, demand a stricter 8-word match.
        found_split_word_idx = first_continuation(' '.join(next_words), 8)

    if found_split_word_idx == -1:
        return None

    split_pos = tokens[found_split_word_idx].start
    part_curr = item_text[:split_pos].strip()
    part_next = item_text[split_pos:].strip()
    if part_curr and part_next:
        return part_curr, part_next

    return None


def sanitize_mineru_pages(pages: List[Dict[str, Any]], pdf_path: str) -> List[Dict[str, Any]]:
    """이미 파싱/캐시된 MinerU pages에서 다음 페이지로 유출된 블록들을
    실제 PDF 페이지 경계에 맞게 분할하여 보정합니다."""
    if not pages or not pdf_path or not os.path.exists(pdf_path):
        return pages

    try:
        with fitz.open(pdf_path) as doc:
            fitz_texts = [doc[p].get_text() for p in range(len(doc))]
    except Exception:
        return pages

    for p_idx in range(len(pages)):
        curr_p = pages[p_idx]
        if curr_p.get("layout"):
            continue
        has_next = p_idx + 1 < len(pages) and p_idx + 1 < len(fitz_texts)
        new_curr_blocks = []
        spillover_blocks = []
        for block in curr_p.get("blocks", []):
            txt = block.get("text", "")
            b_type = block.get("type", 0)
            bbox = block.get("bbox")  # None: 위치를 모르는 문단이므로 여백으로 보지 않는다

            # 헤더/푸터 및 저널 메타데이터 블록 정제
            if bbox and b_type == 0 and len(txt) < 120 and (bbox[1] < 75.0 or bbox[3] > 905.0):
                if re.search(r'\b(?:Volume\s*\d+|Article\s*[a-z]?\d+|doi:|http[s]?://|www\.|Check\s+for\s+updates|esa|ECOSPHERE)\b', txt, re.IGNORECASE):
                    continue
                if txt.startswith("<sub>") and txt.endswith("</sub>"):
                    continue

            if has_next and b_type == 0 and txt:
                split_res = _find_cross_page_split(txt, fitz_texts[p_idx], fitz_texts[p_idx + 1])
                if split_res:
                    part_curr, part_next = split_res
                    b_curr = dict(block)
                    b_curr["text"] = part_curr
                    new_curr_blocks.append(b_curr)

                    b_next = dict(block)
                    b_next["text"] = part_next
                    b_next["bbox"] = None  # layout matches the real glyphs on the next page
                    spillover_blocks.append(b_next)
                    continue
            new_curr_blocks.append(block)

        curr_p["blocks"] = new_curr_blocks
        curr_p["text"] = clean_text_for_translation("\n\n".join(b["text"] for b in new_curr_blocks).strip())
        if spillover_blocks and has_next:
            next_p = pages[p_idx + 1]
            next_p["blocks"] = spillover_blocks + next_p.get("blocks", [])
            next_p["text"] = clean_text_for_translation("\n\n".join(b["text"] for b in next_p["blocks"]).strip())

    return pages


def _build_mineru_pages(content_list: Any, total_pages: int = 0, pdf_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """MinerU content_list를 페이지별 텍스트 및 바운딩 박스 블록으로 조립합니다.
    본문 문맥이 떠 있는 그림/표 캡션에 의해 중간에 끊기지 않도록 본문 텍스트를 먼저
    연결하고 캡션은 페이지 끝단에 배치하며, 각 블록의 실제 바운딩 박스(bbox)를 보존합니다."""
    if not content_list:
        return []

    fitz_page_texts: List[str] = []
    if pdf_path and os.path.exists(pdf_path):
        try:
            with fitz.open(pdf_path) as d:
                fitz_page_texts = [d[p].get_text() for p in range(len(d))]
                if total_pages <= 0:
                    total_pages = len(d)
                content_list = [_mineru_code_from_pdf(item, d) for item in content_list]
        except Exception:
            pass

    adjusted_items: List[Dict[str, Any]] = []
    for item in [part for item in content_list if isinstance(item, dict) for part in _mineru_item_parts(item)]:
        p_idx = item.get("page_idx", 0)
        t = item.get("type")
        raw_txt = _mineru_item_text(item)

        if (
            t in ("text", "paragraph", None)
            and raw_txt
            and fitz_page_texts
            and p_idx + 1 < len(fitz_page_texts)
        ):
            split_res = _find_cross_page_split(
                raw_txt,
                fitz_page_texts[p_idx],
                fitz_page_texts[p_idx + 1],
            )
            if split_res:
                part_curr, part_next = split_res
                item_curr = dict(item)
                item_curr["text"] = part_curr
                adjusted_items.append(item_curr)

                item_next = dict(item)
                item_next["page_idx"] = p_idx + 1
                item_next["text"] = part_next
                item_next["bbox"] = None  # layout matches the real glyphs on the next page
                adjusted_items.append(item_next)
                continue

        adjusted_items.append(item)

    pages_items: Dict[int, List[Dict[str, Any]]] = {}
    for item in adjusted_items:
        pages_items.setdefault(item.get("page_idx", 0), []).append(item)

    max_page_idx = max(pages_items.keys()) if pages_items else 0
    num_pages = max(total_pages, max_page_idx + 1)
    pages: List[Dict[str, Any]] = []

    for page_idx in range(num_pages):
        items = pages_items.get(page_idx, [])
        body_blocks: List[Dict[str, Any]] = []
        caption_blocks: List[Dict[str, Any]] = []

        for item in items:
            raw_txt = _mineru_item_text(item)
            txt = clean_text_for_translation(raw_txt)
            if not txt:
                continue

            t = item.get("type")
            excluded = t in ("header", "footer", "page_number")

            raw_bbox = item.get("bbox")
            if raw_bbox and len(raw_bbox) == 4:
                bbox = [float(c) for c in raw_bbox]
            elif "bbox" in item and raw_bbox is None:
                bbox = None  # cross-page spillover: position comes from the PDF text layer
            else:
                bbox = [0.0, 0.0, 1000.0, 1000.0]

            # 저널 메타데이터/여백 헤더-푸터 추가 방어 (패턴 매칭). 참고문헌의 doi/URL은 본문이다.
            if t != "list" and bbox and (bbox[1] < 75.0 or bbox[3] > 905.0) and len(txt) < 120:
                if re.search(r'\b(?:Volume\s*\d+|Article\s*[a-z]?\d+|doi:|http[s]?://|www\.|Check\s+for\s+updates|esa|ECOSPHERE)\b', txt, re.IGNORECASE):
                    excluded = True
                if txt.startswith("<sub>") and txt.endswith("</sub>"):
                    excluded = True

            if t in ("table", "image", "chart"):
                caption_blocks.append({
                    "bbox": bbox,
                    "text": txt,
                    "type": 1,
                    "role": "table" if t == "table" else "figure",
                })
            else:
                body_blocks.append({
                    "bbox": bbox,
                    "text": txt,
                    "type": 0,
                    "role": {"page_footnote": "footnote", "interline_equation": "equation"}.get(t, t if t in ("header", "footer", "page_number") else "body"),
                    "include_in_translation": not excluded,
                })

        body_str = "\n\n".join(b["text"] for b in body_blocks if b.get("include_in_translation", True)).strip()
        caption_str = "\n\n".join(b["text"] for b in caption_blocks).strip()

        if body_str and caption_str:
            page_text = f"{body_str}\n\n{caption_str}"
        elif body_str:
            page_text = body_str
        else:
            page_text = caption_str

        text_content = clean_text_for_translation(page_text)
        all_blocks = body_blocks + caption_blocks
        if not all_blocks and text_content:
            all_blocks = [{"bbox": [0.0, 0.0, 1000.0, 1000.0], "text": text_content, "type": 0}]

        pages.append({
            "page_num": page_idx + 1,
            "text": text_content,
            "blocks": all_blocks,
            "parser_engine": "mineru",
        })

    return pages


def _extract_pages_mineru(pdf_path: str) -> List[Dict[str, Any]]:
    try:
        content_list = _run_mineru(pdf_path)
        total_pages = 0
        try:
            with fitz.open(pdf_path) as d:
                total_pages = len(d)
        except Exception:
            pass

        pages = _build_mineru_pages(content_list, total_pages, pdf_path=pdf_path)
        if not pages:
            raise RuntimeError("MinerU returned no pages")
        return pages
    except Exception as e:
        raise RuntimeError(f"MinerU 파서 실행 실패: {e}") from e


def _extract_page(page: fitz.Page, page_num: int, recovery_context=None) -> Dict[str, Any]:
    """단일 페이지에서 텍스트를 추출합니다."""
    readable(page)
    page_width = page.rect.width

    # matplotlib 등으로 그려 PDF에 벡터 그래픽(선/도형)으로 삽입된 차트/다이어그램은
    # 축 라벨, 범례, 막대그래프 수치 등이 래스터 이미지가 아니라 실제 텍스트 객체로
    # 존재해서 get_text()에 본문 블록과 구분 없이 그대로 섞여 나온다. 이를 걸러내기
    # 위해 벡터 그림 영역을 먼저 찾아두고, 아래에서 이 영역과 대부분 겹치는 텍스트
    # 블록은 본문에서 제외한다.
    drawings, _ = visible_drawings(page)
    figure_rects = _find_vector_figure_rects(page, drawings)

    # "dict" 모드로 추출해야 줄/글자 단위 상세 정보(볼드 여부, 줄별 x좌표)에
    # 접근할 수 있다 - "blocks" 모드는 블록의 좌표+텍스트만 주고 스타일 정보를
    # 전부 버린다. 블록 분할/정렬 결과는 "blocks" 모드와 동일함을 확인했으므로
    # (같은 sort=True 옵션, 같은 bbox), 기존 2단 레이아웃 감지/정렬 함수는
    # bbox 튜플 형태만 맞춰주면 그대로 재사용할 수 있다.
    from services.pdf_text_recovery import is_stamped_scan, needs_text_recovery, recover_text, text_layer, turn_upright, TextRecoveryError
    extra, names = {}, []
    if needs_text_recovery(page):
        try:
            raw = recover_text(page, recovery_context if recovery_context is not None else {})
            from services.pdf_layout import native_blocks
            extra = {"text_recovery": "ocr", "text_layer": text_layer(raw)}
            full = page.rect * page.derotation_matrix
            if turn := turn_upright(raw, full):
                extra["_turn"], page_width = turn, (full * turn).width
            extra["_layout_native"] = native_blocks(page, raw)
            figure_rects = []
        except TextRecoveryError as exc:
            if not is_stamped_scan(page):
                return {"page_num": page_num, "text": "", "blocks": [], "word_count": 0,
                        "text_recovery": "failed", "text_recovery_error": str(exc), "text_layer": []}
    if not extra:
        raw = read_text(page, sort=True, flags=_TEXT_FLAGS & ~fitz.TEXT_CID_FOR_UNKNOWN_UNICODE)
        if not page.rotation:
            extra["_formulas"] = _find_page_equations(page)
            extra["_formulas"] += _find_formula_pieces(page, extra["_formulas"], figure_rects)
            raw["blocks"], names = _labels_apart(_formulas_apart(raw["blocks"], extra["_formulas"]),
                                                 _find_figure_labels(page, drawings, extra["_formulas"], figure_rects))
        raw["blocks"] = join_caption_columns(join_lines(raw["blocks"])) + names
    blocks = []
    preserved = []
    # A legend can stand in one row across several charts.
    drawn = {at: rect for at, b in enumerate(raw["blocks"]) if b.get("lines") for rect in figure_rects
             if _rect_mostly_inside_any(*b["bbox"], [rect]) or _rect_mostly_inside_any(*b["lines"][0]["bbox"], [rect])
             and all(_rect_mostly_inside_any(*ln["bbox"], figure_rects) for ln in b["lines"])}
    labels = set(drawn) - texts_in_boxes(raw["blocks"], drawn, page_width) if drawn else set()
    for at, b in enumerate(raw["blocks"]):
        if "lines" not in b or not b["lines"]:
            continue
        text, is_indented = _build_block_text_and_indent(b)
        if not text.strip() or "\ufffd" in text and not re.search(r"[^\W_]", text):  # empty, or nothing of it can be read
            continue
        x0, y0, x1, y1 = b["bbox"]
        if at in labels or b.get("role") == "figure":
            preserved.append({"bbox": [x0, y0, x1, y1], "text": text, "type": 0,
                              "role": "figure", "include_in_translation": False})
            continue
        role = b.get("role")
        blocks.append((x0, y0, x1, y1, text, is_indented and not role, role))

    # Preserve legacy three-column order for existing documents and fallback.
    # New uploads subsequently use common layout normalization.
    prose = [b for b in blocks if not b[6]]
    column_starts = _detect_three_columns(prose, page_width)
    is_two_column = not column_starts and _detect_two_column(prose, page_width)

    if column_starts:
        sorted_blocks = _sort_three_columns(blocks, page_width, column_starts)
    elif is_two_column:
        sorted_blocks = _sort_two_column(blocks, page_width)
    else:
        sorted_blocks = sorted(blocks, key=lambda b: (b[1], b[0]))  # y, x 순 정렬

    # 텍스트 정제
    text_content = _build_text(sorted_blocks)

    return {
        "page_num": page_num,
        **extra,
        "text": text_content,
        "is_two_column": is_two_column,
        "column_count": 3 if column_starts else (2 if is_two_column else 1),
        "word_count": len(text_content.split()),
        "blocks": [
            {"bbox": [b[0], b[1], b[2], b[3]], "text": b[4], "type": 0,
             "is_indented": b[5], **({"role": b[6]} if b[6] else {})}
            for b in sorted_blocks
        ] + preserved,
    }


# PyMuPDF span flags 비트 4 = 볼드. 폰트 이름에 "bold"가 없어도(예: 서브셋 폰트의
# "-Medi", "-Semi" 같은 표기) 이 비트로 정확히 판별되는 경우가 많아 우선 사용하고,
# 폰트 이름 검사는 보조 수단으로만 병행한다.
_BOLD_FLAG = 1 << 4

# 문단 첫 줄이 본문 줄들보다 이만큼(포인트) 이상 오른쪽에서 시작하면 원문에
# 첫 줄 들여쓰기가 적용된 문단으로 판단한다. 실측 결과 일반적인 학술 논문의
# 들여쓰기는 약 12pt였으므로, 폰트 렌더링 오차를 감안해 여유 있게 8pt로 설정.
_INDENT_THRESHOLD = 8.0

# 들여쓰기된 문단의 원문 텍스트 맨 앞에 붙이는 표시(유니코드 사용자 영역 문자라
# 실제 논문 본문과 충돌할 일이 없다). chunker.tag_source_text()가 이 표시를 읽고
# 제거한 뒤 해당 문단 첫 문장의 [S{n}] 태그에 들여쓰기 정보를 실어 보낸다.
_INDENT_SENTINEL = ""


def _is_bold_span(span: dict) -> bool:
    return bool(span.get("flags", 0) & _BOLD_FLAG) or "bold" in span.get("font", "").lower()


def _spans_to_bold_markdown(spans: List[dict]) -> str:
    """한 줄(line)의 span 목록을 이어붙이되, 볼드로 표시된 구간은 마크다운
    (**...**)으로 감싼다. 본문 텍스트(_build_block_text_and_indent)뿐 아니라
    Figure/Table 캡션 추출(_find_page_captions)에서도 원문의 볼드 서식을
    그대로 프론트엔드까지 전달하기 위해 공용으로 쓰인다. 작은 대문자나 첨자처럼 크기나
    폰트가 바뀌면 span이 나뉘므로, 이어진 볼드 span은 한 구간으로 본다."""
    parts = []
    for bold, group in itertools.groupby((span for span in spans if span.get("text")), key=_is_bold_span):
        t = "".join(span["text"] for span in group)
        if bold and t.strip():
            # 앞뒤 공백은 마크다운 표시 밖으로 빼서 "** text **"처럼 어색해지지 않게 함
            lead = t[:len(t) - len(t.lstrip())]
            trail = t[len(t.rstrip()):]
            core = t.strip()
            parts.append(f"{lead}**{core}**{trail}")
        else:
            parts.append(t)
    return "".join(parts)


def _build_block_text_and_indent(block: dict) -> tuple[str, bool]:
    """dict 모드 블록 하나에서 줄 단위로 텍스트를 조립합니다.
    볼드로 표시된 글자 구간은 번역 후에도 살아남도록 마크다운(**...**)으로 감싸고,
    이 블록이 원문에서 첫 줄 들여쓰기가 적용된 문단인지 함께 판별합니다."""
    text, last = "", None
    line_x0s = []
    for line in block["lines"]:
        spans = line.get("spans", [])
        if not spans:
            continue
        line_text = _spans_to_bold_markdown(spans)
        if line_text.strip():
            text += line_break(last, line) + line_text if last else line_text
            last = line
            line_x0s.append(line["bbox"][0])

    is_indented = False
    if len(line_x0s) >= 2:
        body_x0 = min(line_x0s[1:])
        if line_x0s[0] - body_x0 >= _INDENT_THRESHOLD:
            is_indented = True

    return text, is_indented


# 블록 폭이 페이지 폭의 이 비율 이상이면 "전체 폭" 블록(제목/헤더/푸터/전체 폭 표 등)으로 간주.
# 일반적인 2단 컬럼 블록은 여백/거터를 제외하면 페이지 폭의 절반 미만이므로 안전하게 구분됨.
_WIDE_BLOCK_RATIO = 0.6


def _classify_block(block: tuple, page_width: float, mid: float) -> str:
    """블록을 'wide'(전체 폭) / 'left' / 'right' 중 하나로 분류합니다."""
    x0, y0, x1, y1 = block[0], block[1], block[2], block[3]
    if (x1 - x0) >= page_width * _WIDE_BLOCK_RATIO:
        return "wide"
    return "left" if (x0 + x1) / 2 < mid else "right"


def _detect_three_columns(blocks: list, page_width: float) -> list[float]:
    """Find three aligned body-text columns, ignoring headings and small labels."""
    groups = []
    for block in sorted(blocks, key=lambda b: b[0]):
        width = block[2] - block[0]
        if not page_width * 0.18 <= width <= page_width * 0.34:
            continue
        if groups and block[0] - groups[-1][0] <= page_width * 0.04:
            groups[-1][1] += len(block[4])
        else:
            groups.append([block[0], len(block[4])])
    starts = [x for x, chars in groups if chars > 200]
    if len(starts) != 3:
        return []
    if any(b - a < page_width * 0.20 for a, b in zip(starts, starts[1:])):
        return []
    return starts


def _sort_three_columns(blocks: list, page_width: float, starts: list[float]) -> list:
    """Read each column top to bottom; full-width headings delimit sections.

    Use left edges so captions spanning two columns stay with their starting
    column rather than interrupting the unrelated third column.
    """
    result = []
    columns = [[], [], []]

    def flush():
        for column in columns:
            result.extend(sorted(column, key=lambda b: (b[1], b[0])))
            column.clear()

    for block in sorted(blocks, key=lambda b: (b[1], b[0])):
        if block[2] - block[0] >= page_width * 0.75:
            flush()
            result.append(block)
        else:
            index = min(range(3), key=lambda i: abs(block[0] - starts[i]))
            columns[index].append(block)
    flush()
    return result


def _detect_two_column(blocks: list, page_width: float) -> bool:
    """2단 레이아웃 여부를 감지합니다.

    PyMuPDF는 한 컬럼 전체를 하나의 큰 블록으로 병합하는 경우가 많아
    블록 '개수' 비율로 판단하면 (예: 좌측 5개 vs 우측 1개) 실제로는 2단인데도
    감지에 실패한다. 따라서 블록 개수가 아니라 좌/우에 배치된 텍스트의 '글자 수'로 판단한다.
    """
    if not blocks:
        return False

    mid = page_width / 2
    left_chars = 0
    right_chars = 0
    for b in blocks:
        kind = _classify_block(b, page_width, mid)
        if kind == "left":
            left_chars += len(b[4])
        elif kind == "right":
            right_chars += len(b[4])

    # 양쪽 모두 최소한의 본문 분량(약 30~40단어 이상)이 있어야 진짜 2단 레이아웃으로 판단
    return left_chars > 200 and right_chars > 200


def _sort_two_column(blocks: list, page_width: float) -> list:
    """2단 레이아웃 블록을 읽기 순서(좌단 전체 → 우단 전체)로 정렬합니다.

    전체 블록을 y좌표 순으로 훑다가 제목/헤더/푸터처럼 전체 폭을 차지하는 블록을
    만나면, 그때까지 쌓인 좌단 블록을 전부(y순) 배출한 뒤 우단 블록을 전부(y순) 배출하고,
    그 다음 전체 폭 블록을 배출한다. 이렇게 해야 오른쪽 컬럼의 시작 y좌표가 왼쪽 컬럼의
    특정 문단과 우연히 비슷해도(예: Abstract와 우측 본문이 같은 높이에서 시작) 좌단을
    끝까지 읽은 뒤 우단으로 넘어가는 순서가 보장된다.
    """
    mid = page_width / 2
    ordered = sorted(blocks, key=lambda b: b[1])  # y0 순

    result = []
    left_buf: list = []
    right_buf: list = []

    def flush():
        left_buf.sort(key=lambda b: b[1])
        right_buf.sort(key=lambda b: b[1])
        result.extend(left_buf)
        result.extend(right_buf)
        left_buf.clear()
        right_buf.clear()

    for b in ordered:
        kind = _classify_block(b, page_width, mid)
        if kind == "wide":
            flush()
            result.append(b)
        elif kind == "left":
            left_buf.append(b)
        else:
            right_buf.append(b)

    flush()
    return result


def _build_text(blocks: list) -> str:
    """블록 목록에서 최종 텍스트를 구성합니다."""
    paragraphs = []
    for block in blocks:
        if len(block) < 5:
            continue
        text = block[4].strip()
        if is_mark(text):
            continue
        is_indented = block[5] if len(block) > 5 else False
        # 하이픈으로 끊긴 단어 복원 (줄 끝/시작이 볼드 마커(**)로 감싸져 있어도 병합됨 -
        # 볼드 단어가 하이픈으로 줄바꿈되면 "**Perfor-**\n**mance**"처럼 되는데, 이 경우
        # 이음매의 마커만 제거해도 각 줄이 자기 완결적으로 감싸져 있었으므로 최종적으로
        # "**Performance**"로 올바르게 합쳐진다)
        text = flow_text(text)
        if text:
            if is_indented:
                text = _INDENT_SENTINEL + text
            paragraphs.append(text)

    raw = "\n\n".join(paragraphs)
    return clean_text_for_translation(raw)


def clean_text_for_translation(text: str) -> str:
    """
    번역 전 텍스트에서 노이즈를 제거합니다.

    제거 대상:
    - 논문 리뷰용 줄 번호 (001, 002 ... 또는 1, 2, 3 단독 라인)
    - 페이지 상단/하단 헤더·푸터 숫자
    - 연속된 공백/빈 줄 정리
    """
    lines = text.split('\n')
    cleaned = []

    for line in lines:
        stripped = line.strip()

        # ① 순수 줄 번호 라인 제거
        #    - 1~5자리 숫자만 있는 줄 (앞에 0 패딩 포함: 001, 002...)
        #    - 예: "5", "042", "  100  "
        if re.fullmatch(r'\s*\d{1,5}\s*', line):
            continue

        # ② 줄 시작의 줄 번호 제거
        #    - "002 The quick brown fox" → "The quick brown fox"
        #    - "  5   Introduction" → "Introduction"
        #    단, "Figure 2." 나 "[2]" 같은 패턴은 건드리지 않음
        stripped_line = re.sub(r'^\s*\d{1,5}\s{2,}', '', line)
        if stripped_line != line:
            # 제거 후 내용이 남아있으면 사용, 없으면 스킵
            if stripped_line.strip():
                cleaned.append(stripped_line)
            continue

        cleaned.append(line)

    result = '\n'.join(cleaned)

    # ③ 3개 이상 연속 빈 줄 → 2개로 축소
    result = re.sub(r'\n{3,}', '\n\n', result)

    return result.strip()



def _extract_paper_title(doc: fitz.Document) -> str:
    """첫 페이지의 행 위치와 글꼴 크기를 분석해 실제 논문 제목을 추출합니다.

    가장 큰 글꼴 하나만 기준으로 삼으면 저널 masthead나 ``Research Article`` 같은
    문서 유형 라벨이 실제 제목보다 큰 PDF에서 제목을 놓친다. 물리적인 행을 먼저
    만들고, 본문보다 눈에 띄는 연속 행들을 각각 제목 후보로 평가한다.
    """
    if len(doc) == 0:
        return ""

    try:
        page = readable(doc[0])
        height = page.rect.height
        blocks = page.get_text("dict", flags=_TEXT_FLAGS)["blocks"]
        spans_info = []
        for block in blocks:
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = span.get("text", "")
                    stripped = text.strip()
                    if not stripped or stripped.isdigit():
                        continue
                    if len(stripped) < 2 and span["size"] < 12:
                        continue
                    lower_text = stripped.lower()
                    if "arxiv" in lower_text:
                        continue
                    if any(keyword in lower_text for keyword in (
                        "preprint", "under review", "submitted to", "accepted as"
                    )):
                        continue
                    y0 = span["bbox"][1]
                    if (y0 < height * 0.08 or y0 > height * 0.85) and span["size"] < 12:
                        continue
                    spans_info.append({
                        "text": text,
                        "size": span["size"],
                        "font": span["font"],
                        "bbox": span["bbox"],
                    })

        if not spans_info:
            return ""

        def group_spans_into_lines(spans):
            lines = []
            for span in sorted(spans, key=lambda item: (item["bbox"][1], item["bbox"][0])):
                y0, y1 = span["bbox"][1], span["bbox"][3]
                span_height = y1 - y0
                if not lines or abs(y0 - lines[-1]["anchor_y"]) >= max(span_height * 0.5, 8.0):
                    lines.append({"anchor_y": y0, "spans": [span]})
                else:
                    lines[-1]["spans"].append(span)
            for line in lines:
                line["spans"].sort(key=lambda item: item["bbox"][0])
            return [line["spans"] for line in lines]

        section_header_re = re.compile(
            r'^\(?[ivxlc\d]{1,4}\)?[\.\:\)]?\s+(introduction|abstract|related\s+work|background|'
            r'method(ology)?|conclusion|references|experiments?|results?|discussion|acknowledg|'
            r'appendix|approach|overview|preliminaries|evaluation|analysis|motivation)\b',
            re.IGNORECASE,
        )
        author_hint_re = re.compile(
            r'(@|university|institute|department|school of|college of|laborator|corporation|\bltd\.?\b|\binc\.?\b)',
            re.IGNORECASE,
        )
        publication_header_re = re.compile(
            r'^(research|original|review|survey|brief|regular|feature|perspective|'
            r'editorial|methodology|case)\s+(article|paper|report|communication)$|'
            r'^(open\s+access|letter\s+to\s+the\s+editor)$|'
            r'^(the\s+)?(international\s+)?journal\s+of\b|'
            r'^.+\s+(journal|transactions|proceedings)\s+(of|on)\b',
            re.IGNORECASE,
        )
        bibliographic_header_re = re.compile(
            r'\b(doi\s*:|issn\b|volume\s+\d|vol\.\s*\d|copyright|©|all rights reserved)\b',
            re.IGNORECASE,
        )
        editor_watermark_re = re.compile(
            r'\b(?:created|edited|generated)\s+(?:in|with|using|by)\s+'
            r'(?:the\s+)?master\s+pdf\s+editor\b',
            re.IGNORECASE,
        )

        lines = []
        for line_spans in group_spans_into_lines(spans_info):
            line_text = re.sub(r'\s+', ' ', "".join(span["text"] for span in line_spans)).strip()
            if not line_text:
                continue
            top = min(span["bbox"][1] for span in line_spans)
            bottom = max(span["bbox"][3] for span in line_spans)
            char_count = sum(max(len(span["text"].strip()), 1) for span in line_spans)
            font_size = sum(
                span["size"] * max(len(span["text"].strip()), 1) for span in line_spans
            ) / char_count
            lines.append({
                "spans": line_spans,
                "text": line_text,
                "top": top,
                "bottom": bottom,
                "height": bottom - top,
                "size": font_size,
            })

        if not lines:
            return ""

        # 가장 많은 글자에 사용된 글꼴 크기를 첫 페이지의 본문 크기로 간주한다.
        size_weights = {}
        for span in spans_info:
            rounded_size = round(span["size"] * 2) / 2
            size_weights[rounded_size] = size_weights.get(rounded_size, 0) + len(span["text"].strip())
        body_size = max(size_weights, key=size_weights.get)
        max_size = max(line["size"] for line in lines)
        min_prominent_size = max(11.5, min(body_size * 1.18, max_size * 0.72))

        def is_title_line(line):
            line_text = line["text"]
            if line["top"] > height * 0.60:
                return False
            if len(line_text) < 3 or not re.search(r'[A-Za-zÀ-ÖØ-öø-ÿ가-힣]', line_text):
                return False
            if section_header_re.match(line_text) or author_hint_re.search(line_text):
                return False
            if publication_header_re.match(line_text) or bibliographic_header_re.search(line_text):
                return False
            # Master PDF Editor 등이 삽입한 대형 워터마크는 본문과 같은
            # y 좌표의 한 행으로 합쳐지기도 한다. 글꼴 크기만 보면 이 행이
            # 실제 제목보다 긴 제목 후보로 선택되므로 후보에서 제외한다.
            if editor_watermark_re.search(line_text):
                return False
            return line["size"] >= min_prominent_size

        candidates = []
        current = []
        for line in lines:
            if not is_title_line(line):
                if current:
                    candidates.append(current)
                    current = []
                continue
            if current:
                gap = line["top"] - current[-1]["bottom"]
                allowed_gap = max(current[-1]["height"], line["height"]) * 1.35
                if gap > allowed_gap:
                    candidates.append(current)
                    current = []
            current.append(line)
        if current:
            candidates.append(current)
        if not candidates:
            return ""

        def candidate_score(candidate):
            candidate_text = " ".join(line["text"] for line in candidate)
            weighted_size = sum(
                line["size"] * len(line["text"]) for line in candidate
            ) / len(candidate_text)
            length_score = min(len(candidate_text), 120) / 20.0
            position_penalty = candidate[0]["top"] / height * 3.0
            short_all_caps_penalty = 3.0 if len(candidate_text) < 35 and candidate_text.isupper() else 0.0
            return (
                weighted_size / max(body_size, 1) * 3.0
                + length_score
                - position_penalty
                - short_all_caps_penalty
            )

        title_lines = max(candidates, key=candidate_score)
        title_spans = [span for line in title_lines for span in line["spans"]]
        title_parts = []
        for index, span in enumerate(title_spans):
            span_text = span["text"]
            if span_text.strip().lower() in ("abstract", "introduction", "keywords", "key words"):
                continue
            if index == 0:
                title_parts.append(span_text)
                continue
            previous = title_spans[index - 1]
            is_same_line = abs(span["bbox"][1] - previous["bbox"][1]) < 5.0
            gap = span["bbox"][0] - previous["bbox"][2]
            if is_same_line and gap < 2.5:
                title_parts.append(span_text)
            elif title_parts[-1].endswith(" ") or span_text.startswith(" "):
                title_parts.append(span_text)
            else:
                title_parts.append(" " + span_text)

        title_text = re.sub(r'\s+', ' ', "".join(title_parts)).strip()
        if 5 <= len(title_text) <= 250:
            return title_text
    except Exception as error:
        print(f"Failed to extract title from PDF content: {error}")

    return ""


def get_pdf_metadata(pdf_path: str) -> Dict[str, Any]:
    """PDF 메타데이터를 반환합니다."""
    doc = fitz.open(pdf_path)
    try:
        meta = doc.metadata or {}
        page_count = len(doc)

        # 1. 문서 텍스트 분석을 통한 실제 논문 제목 추출 시도
        extracted_title = _extract_paper_title(doc)

        # 2. 메타데이터 제목 획득
        meta_title = meta.get("title", "").strip()

        # 3. 우선순위 결정: 추출된 제목이 있으면 최우선 사용, 없으면 메타데이터 제목 사용
        # 단, 메타데이터 제목이 무의미한 템플릿(Word, untitled 등)인 경우도 필터링
        title = ""
        if extracted_title:
            title = extracted_title
        elif meta_title:
            lower_meta = meta_title.lower()
            invalid_keywords = ["microsoft", "word", "untitled", "layout", "template", "document", "pdf", "page"]
            if not any(k in lower_meta for k in invalid_keywords) and len(meta_title) >= 4:
                title = meta_title

        return {
            "title": title,
            "author": meta.get("author", ""),
            "subject": meta.get("subject", ""),
            "total_pages": page_count,
        }
    finally:
        doc.close()


def merge_bboxes(rects: list, threshold: float = 15.0) -> list:
    """
    서로 가깝거나 겹치는 바운딩 박스들을 병합합니다.
    """
    if not rects:
        return []
    
    merged = True
    while merged:
        merged = False
        new_rects = []
        used = set()
        
        for i in range(len(rects)):
            if i in used:
                continue
            r1 = rects[i]
            x0, y0, x1, y1 = r1
            
            for j in range(i + 1, len(rects)):
                if j in used:
                    continue
                r2 = rects[j]
                
                # 가로나 세로 거리 임계값 이내인지 판단
                x_overlap = not (x1 + threshold < r2[0] or r2[2] + threshold < x0)
                y_overlap = not (y1 + threshold < r2[1] or r2[3] + threshold < y0)
                
                if x_overlap and y_overlap:
                    x0 = min(x0, r2[0])
                    y0 = min(y0, r2[1])
                    x1 = max(x1, r2[2])
                    y1 = max(y1, r2[3])
                    used.add(j)
                    merged = True
            
            new_rects.append([x0, y0, x1, y1])
            used.add(i)
        
        rects = new_rects
        
    return rects


# 벡터 그림 영역으로 인정할 최소 폭/높이(포인트). extract_pdf_images()의 최종
# 그림 판별 기준(w>=60, h>=60)과 동일하게 맞춰, 이 값 미만인 작은 도형(불릿,
# 구분선 등)은 실제 그림이 아니라 장식 요소로 보고 텍스트 필터링 대상에서 제외한다.
_VECTOR_FIGURE_MIN_SIZE = 60.0

# A smaller group of drawings is mostly a box around a note or an example, so it hides no text and is no
# figure by itself. Next to a caption it is a panel of that figure.
_FIGURE_PANEL_MIN_SIZE = 25.0

# 텍스트 블록이 그림 영역에 "속한다"고 판단하는 최소 겹침 비율. 그림 바로 옆/아래에
# 붙어 시작하는 본문 문단이 가장자리만 살짝 겹치는 경우까지 오탐하지 않도록 과반
# 이상 겹칠 때만 그림 내부 텍스트로 간주한다.
_FIGURE_OVERLAP_RATIO = 0.6


def _find_vector_figure_rects(
    page: "fitz.Page", drawings: Optional[list] = None, min_size: float = _VECTOR_FIGURE_MIN_SIZE,
) -> List[List[float]]:
    """
    페이지에서 벡터 그래픽(선/도형)만으로 그려진 다이어그램/차트 영역을 찾습니다.

    matplotlib 등으로 그려 PDF에 삽입된 그림은 래스터 이미지가 아니라 벡터
    패스(선/도형)로 구성되는 경우가 많은데, 이때 축 라벨/범례/수치 등은 실제
    PDF 텍스트 객체로 함께 삽입되어 get_text()로 그대로 추출되어 버린다.
    이 함수가 반환하는 영역은 그런 텍스트를 번역 대상 본문에서 제외하는 데
    쓰이고(extract_pages 경로), 그림 오버레이용 bbox 후보 수집(extract_pdf_images
    경로)에도 재사용된다.

    drawings를 미리 계산해 둔 경우(호출부가 이미 visible_drawings()를 호출했다면)
    인자로 넘겨 중복 호출을 피할 수 있다.
    """
    page_width = page.rect.width
    page_height = page.rect.height

    if drawings is None:
        drawings, _ = visible_drawings(page)

    vector_rects = []
    for d in drawings:
        r = d.get("rect")
        if not r:
            continue
        w = r.x1 - r.x0
        h = r.y1 - r.y0
        if w <= 0 or h <= 0:
            continue
        if w > page_width * 0.9 and h > page_height * 0.9:
            continue
        # 테두리(stroke) 없이 흰색(또는 거의 흰색)만 채운 사각형은 배경/그룹핑용
        # 투명 요소일 뿐 실제로 보이는 그림 내용이 아니므로 제외한다.
        fill = d.get("fill")
        stroke = d.get("color")
        if stroke is None and fill is not None and all(c is not None and c > 0.92 for c in fill):
            continue
        vector_rects.append([r.x0, r.y0, r.x1, r.y1])

    if not vector_rects:
        return []

    merged = merge_bboxes(vector_rects, threshold=10.0)
    return [r for r in merged if min(r[2] - r[0], r[3] - r[1]) >= min_size]


def _rect_mostly_inside_any(x0: float, y0: float, x1: float, y1: float, rects: List[List[float]]) -> bool:
    """(x0, y0, x1, y1) 사각형의 면적 대부분이 rects 중 하나와 겹치는지 확인합니다."""
    area = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    if area <= 0:
        return False
    for rx0, ry0, rx1, ry1 in rects:
        ix0, iy0 = max(x0, rx0), max(y0, ry0)
        ix1, iy1 = min(x1, rx1), min(y1, ry1)
        if ix1 <= ix0 or iy1 <= iy0:
            continue
        inter_area = (ix1 - ix0) * (iy1 - iy0)
        if inter_area / area >= _FIGURE_OVERLAP_RATIO:
            return True
    return False


def _crop_page_pixmap(doc: "fitz.Document", page_num: int, bbox_percent: Dict[str, float], zoom: float):
    """render_image_crop/render_image_crop_bytes가 공유하는 크롭 좌표 계산 및
    렌더링 로직입니다. 페이지 범위를 벗어나면 None을 반환합니다."""
    if page_num < 1 or page_num > doc.page_count:
        return None
    page = doc[page_num - 1]
    rect = page.rect
    x0 = rect.x0 + rect.width * (bbox_percent["left"] / 100)
    y0 = rect.y0 + rect.height * (bbox_percent["top"] / 100)
    x1 = x0 + rect.width * (bbox_percent["width"] / 100)
    y1 = y0 + rect.height * (bbox_percent["height"] / 100)
    clip = fitz.Rect(x0, y0, x1, y1)
    matrix = fitz.Matrix(zoom, zoom)
    return page.get_pixmap(matrix=matrix, clip=clip)


def render_image_crop(pdf_path: str, page_num: int, bbox_percent: Dict[str, float], output_path: str, zoom: float = 2.0) -> bool:
    """
    지정한 페이지에서 백분율 좌표(bbox_percent: left, top, width, height, extract_pdf_images와
    동일한 형식)에 해당하는 영역만 잘라 이미지로 렌더링합니다. render_cover_image와 동일한
    PyMuPDF 크롭 기법을 임의의 페이지/영역에 쓸 수 있도록 일반화한 버전입니다.
    """
    doc = fitz.open(pdf_path)
    try:
        pix = _crop_page_pixmap(doc, page_num, bbox_percent, zoom)
        if pix is None:
            return False
        pix.save(output_path)
        return True
    finally:
        doc.close()


def render_image_crop_bytes(
    pdf_path: str,
    page_num: int,
    bbox_percent: Dict[str, float],
    zoom: float = 2.0,
    min_output_width: Optional[int] = None,
    max_zoom: float = 6.0,
    max_dimension: Optional[int] = None,
) -> Optional[bytes]:
    """render_image_crop과 동일한 크롭 결과를 디스크에 저장하지 않고 PNG 바이트로
    반환합니다. 지식 그래프의 Figure/Table 노드 상세보기처럼, 캐시 파일 없이
    요청 시점에 바로 이미지를 서빙하면 되는 경우에 사용합니다.

    min_output_width가 주어지면, 번호 매겨진 수식처럼 원본 영역이 아주 작은
    경우에도 최소 출력 픽셀 폭을 보장하도록 zoom을 자동으로 키운다(상한은
    max_zoom). 상세 패널에서 이미지를 패널 폭(width:100%)에 맞춰 확대
    표시하는데 원본 해상도가 낮으면 작은 영역일수록 더 심하게 흐려 보이기
    때문 - 큰 그림/표는 애초에 zoom=2.0로도 충분히 선명해 영향이 없다.
    max_dimension이 주어지면 긴 변이 해당 픽셀 수를 넘지 않도록 zoom 상한을
    제한해 Vision LLM 입력 토큰 소모를 제어한다.
    """
    doc = fitz.open(pdf_path)
    try:
        if page_num < 1 or page_num > doc.page_count:
            return None
        page_rect = doc[page_num - 1].rect
        crop_width_pt = page_rect.width * (bbox_percent["width"] / 100)
        crop_height_pt = page_rect.height * (bbox_percent["height"] / 100)
        effective_zoom = zoom
        if min_output_width and crop_width_pt > 0:
            effective_zoom = max(zoom, min(max_zoom, min_output_width / crop_width_pt))
        if max_dimension and max(crop_width_pt, crop_height_pt) > 0:
            effective_zoom = min(effective_zoom, max_dimension / max(crop_width_pt, crop_height_pt))
        pix = _crop_page_pixmap(doc, page_num, bbox_percent, effective_zoom)
        if pix is None:
            return None
        return pix.tobytes("png")
    finally:
        doc.close()


def render_page_image_base64(pdf_path: str, page_num: int, zoom: float = 1.5) -> Optional[str]:
    """
    지정한 페이지 전체를 PNG로 렌더링해 base64 문자열로 반환합니다. PDF 텍스트
    추출은 수식(LaTeX) 기호·첨자·특수문자를 자주 깨뜨리는데, vision을 지원하는
    LLM(openai/gemini/claude)에게는 추출된 텍스트와 함께 이 페이지의 실제
    스캔 이미지를 첨부해 수식 표기의 근거로 삼게 함으로써 번역 시 수식이
    원본과 어긋나는 문제를 줄인다. 디스크에 파일로 저장하지 않고 바로 LLM
    호출에 실어 보낼 수 있도록 base64로 반환한다.
    """
    doc = fitz.open(pdf_path)
    try:
        if page_num < 1 or page_num > doc.page_count:
            return None
        page = doc[page_num - 1]
        matrix = fitz.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=matrix)
        return base64.b64encode(pix.tobytes("png")).decode("ascii")
    finally:
        doc.close()


def render_cover_image(pdf_path: str, output_path: str, top_fraction: float = 0.45, zoom: float = 2.0) -> bool:
    """
    라이브러리 카드 미리보기용으로, 1페이지 상단(제목+저자+abstract가 보통 위치하는
    영역)만 잘라 이미지로 렌더링합니다. 논문마다 단 구성이 달라 abstract의 정확한
    끝 지점을 텍스트 분석으로 판별하기보다, 첫 페이지 높이의 상단 일정 비율을
    고정으로 잘라내는 실용적인 방식을 사용합니다.
    """
    doc = fitz.open(pdf_path)
    try:
        if doc.page_count == 0:
            return False
        page = doc[0]
        rect = page.rect
        clip = fitz.Rect(rect.x0, rect.y0, rect.x1, rect.y0 + rect.height * top_fraction)
        matrix = fitz.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=matrix, clip=clip)
        pix.save(output_path)
        return True
    finally:
        doc.close()


# 일부 논문은 Figure/Table/수식 번호를 아라비아 숫자 대신 로마 숫자(I, II, III, IV...)로
# 매긴다(부록 표/수식에 흔함). "IVX" 같은 무효한 조합은 배제하고 정식 로마 숫자
# 표기(1~3999)만 인정하도록 표준 로마 숫자 검증 패턴을 사용한다. 맨 앞의
# lookahead((?=[MDCLXVI]))는 그룹이 전부 빈 문자열로만 매칭되어 공백 문자열이
# "로마 숫자"로 인정되는 것을 막기 위함이다.
_ROMAN_NUMERAL_RE = r"(?=[MDCLXVI])M{0,4}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})"
# 캡션 번호 뒤에 오는 문자를 제한하는 lookahead. "Table 5: ..."(구두점),
# "TABLE III"(그 자체로 줄 끝), "Table 1 Comparison..."(구두점 없이 대문자로
# 시작하는 타이틀 케이스 캡션)는 모두 허용해야 하지만, "Table 5 shows more
# results..."나 "Figure 6, we present..."처럼 본문 문단이 우연히 "Figure N"/
# "Table N"으로 시작하는 문장(번호 뒤에 소문자 동사가 곧장 이어짐)은 캡션이
# 아니므로 걸러내야 한다. re.IGNORECASE가 걸린 상태에서도 이 판별만은
# 대소문자를 구분해야 하므로 (?-i:...)로 지역 범위에서 대소문자 구분을 켠다.
# 한국어 캡션은 구두점 없이 한글 제목이 이어지거나("표 1 실험 결과") 번호를 괄호로
# 감싼다("[표 1] 실험 결과", "<그림 2-1> 모형"). 번호 뒤에 조사가 오면 본문 문장이다
# ("표 1은 ...", "[그림 1]과 같이"). 일본어·중국어 캡션도 같은 규칙을 따른다("図１　提案手法",
# "图 1 网络结构"). 번호 뒤의 히라가나와 "给出", "所示" 같은 말은 본문 문장이라는 뜻이다.
# 둥근 괄호는 본문 참조 "(Figure 1)"과 구분되지 않으므로, 한·중·일 논문에서 괄호 바로 뒤에
# 제목이 이어질 때("(그림 1) 시스템 구조")만 인정한다.
_CAPTION_PARTICLE_RE = (
    r"(?:(?:(?:에서|에|까지|부터|으로|로|과|와|보다|처럼)(?:은|는|도|만|의)?"
    r"|은|는|이|가|을|를|의|도|만|및|참[조고])(?![가-힣])"
    r"|[所给給为為是和与與及的]|中[的,给給展显顯列可]|展示|[显顯]示|列出|表[示明]|[描概]述|反映|可[以知见見]|参[照考])"
)
_CAPTION_TITLE_RE = rf"(?:(?-i:[A-Z0-9])|(?!{_CAPTION_PARTICLE_RE})[가-힣\u30a1-\u30ff\u3400-\u9fff])"
_CAPTION_FOLLOW_RE = (
    r"(?=\s*(?:[:.\-–—*|♦]|$|(?-i:[A-Z0-9]))"
    rf"|\s+{_CAPTION_TITLE_RE}"
    rf"|\s*[\]>〉》】]\s*(?:[:.\-–—*|♦]|$|{_CAPTION_TITLE_RE}))"
)
# Keep appendix identifiers distinct from subfigure suffixes and Roman numerals.
_CAPTION_NUMBER_RE = rf"(?:(?:{_ROMAN_NUMERAL_RE}[.．\-‐‑–—−:_]|[A-Z][.．\-‐‑–—−:_]?)?\d+(?:[.．\-‐‑–—−:_]\d+)*|{_ROMAN_NUMERAL_RE}(?![A-Z]))"
_CAPTION_SUBFIG_RE = r"(?:[A-Z](?![A-Z0-9]|\.\d)|\s*\(\s*[A-Z](?:\s*[-–—,]\s*[A-Z])*\s*\))"
_CAPTION_RE = re.compile(
    rf"^\s*(?:[\[<〈《【]\s*)?(Fig(?:ure)?|그림|[図图圖]|Tab(?:le)?|[표表])[.．]?\s*({_CAPTION_NUMBER_RE})(?![.．‐‑–—−:_-]\d)"
    rf"(?:{_CAPTION_SUBFIG_RE})?(?![A-Z0-9]|[.．‐‑–—−:_-]\d){_CAPTION_FOLLOW_RE}", re.IGNORECASE
)
_ROUND_CAPTION_RE = re.compile(rf"^\s*\(\s*((?:그림|[図图圖표表])[^()]*)\)(?=\s*{_CAPTION_TITLE_RE})")
# 수식 번호: 줄 끝에 "(3)"처럼 소괄호 숫자(또는 로마 숫자)만 단독으로 오는 경우만
# 인정한다. 인용 연도("...(2020)")와 헷갈리지 않도록 자릿수를 1~3자리로 제한한다
# (수식 번호가 999개를 넘는 논문은 사실상 없음. 반면 연도는 항상 4자리라 자동으로
# 배제됨). 로마 숫자는 대문자만 인정한다(re.IGNORECASE를 안 씀) - 본문에
# 흔한 "(i)", "(ii)" 같은 소문자 열거 표기를 수식 번호로 오인하지 않기 위함이다.
# 책과 학위논문, 부록의 번호에는 장이 붙고("(1.4)", "(2-1)", "(A.3)") 한 수식을 나눈 번호에는
# 글자가 붙는다("(3a)").
_EQUATION_NUMBER_RE = (
    rf"(?:(?:{_ROMAN_NUMERAL_RE}[.\-‐‑–—−]|[A-Z][.\-‐‑–—−]?)?\d{{1,3}}(?:[.\-‐‑–—−]\d{{1,3}})*[a-z]?|{_ROMAN_NUMERAL_RE})"
)
_EQUATION_LINE_RE = re.compile(rf"\(\s*({_EQUATION_NUMBER_RE})\s*\)\s*$")


# ── Marker 엔진 연동 ──────────────────────────────────────────────────────
# marker는 build_document()(ML 추론, 무거움)와 렌더러(포맷 변환, 가벼움)가 분리되어
# 있다. extract_pages()와 extract_pdf_images()가 같은 문서에 대해 각각 호출될 때
# 추론을 두 번 하지 않도록, 완성된 Document 객체 자체를 경로 기준으로 캐싱한다.
# ponytail: 프로세스 전역 단순 LRU(경로 문자열 키) - 같은 경로에 다른 내용의 파일이
# 재업로드되면 과거 결과가 재사용될 수 있다. 세션마다 고유 경로를 쓰는 업로드
# 흐름에서는 문제되지 않지만, 필요해지면 (경로, mtime) 키로 바꿀 것.
_marker_artifacts = None


def _get_marker_artifacts():
    global _marker_artifacts
    if _marker_artifacts is None:
        from marker.models import create_model_dict
        _marker_artifacts = create_model_dict()
    return _marker_artifacts


def _marker_ocr_backend_unavailable() -> bool:
    """surya 0.22+ serves its OCR model from an external program. When that is missing,
    disable OCR upfront so Marker uses its RF-DETR layout model + pdftext without
    raising SpawnError. Settings show the same check to the user."""
    from venv_manager import marker_ocr_missing_tool
    return marker_ocr_missing_tool() is not None


# OCR이 없으면 Marker의 글자 품질 검사는 쪽을 OCR로 넘기지 못하고 원문만 버린다. 수식 글자가 많은 쪽이
# 통째로 비지 않도록 검사 기준을 모두 끈다.
_MARKER_WITHOUT_OCR = {"disable_ocr": True, "ocr_invalid_chars": (), "ocr_space_threshold": 1,
                       "ocr_newline_threshold": 1, "ocr_alphanum_threshold": 0}


@lru_cache(maxsize=2)
def _build_marker_document(pdf_path: str):
    from marker.converters.pdf import PdfConverter
    artifacts = _get_marker_artifacts()
    config = dict(_MARKER_WITHOUT_OCR) if _marker_ocr_backend_unavailable() else None
    converter = PdfConverter(artifact_dict=artifacts, **({"config": config} if config else {}))
    try:
        document = converter.build_document(pdf_path)
    except Exception as exc:
        if "llama-server" not in str(exc) or (config and config.get("disable_ocr")):
            raise
        converter = PdfConverter(artifact_dict=artifacts, config=dict(_MARKER_WITHOUT_OCR))
        document = converter.build_document(pdf_path)
    return document, converter


_ASTRAL_CHAR = "[\U00010000-\U0010ffff]"
_BROKEN_ASTRAL_RE = re.compile("(?:\ufffd\ufffd)+")


def _restore_astral_symbols(block_html: str, page_text: str) -> str:
    """Put back symbols such as 𝜆 that pdftext turns into two U+FFFD.

    PDFium hands out characters beyond U+FFFF as two UTF-16 halves and pdftext replaces
    each half. page_text is PDFium's own, correctly decoded text of the same page, so the
    characters around the gap identify the symbol. An ambiguous gap stays as it is."""
    def compact(text):
        # Marker rewrites quotes, line-end hyphens and spaces.
        return re.sub(r"[\s\-‐‑'‘’]+", "", text)

    def context(part):
        plain = compact(unescape(re.sub(r"<[^>]*>", "", part)))
        return [_ASTRAL_CHAR if unit == "\ufffd\ufffd" else re.escape(unit)
                for unit in re.findall("\ufffd\ufffd|.", plain, re.S)]

    source = compact(page_text)

    def restore(match):
        before, after = context(block_html[:match.start()]), context(block_html[match.end():])
        symbols = f"({_ASTRAL_CHAR}{{{len(match.group()) // 2}}})"
        for size in (12, 6, 3):
            left, right = before[-size:], after[:size]
            if sum(unit != _ASTRAL_CHAR for unit in left + right) < 3:
                break
            found = set(re.findall("".join(left) + symbols + "".join(right), source))
            if len(found) == 1:
                return found.pop()
            if found:
                break
        return match.group()

    return _BROKEN_ASTRAL_RE.sub(restore, block_html)


def _pdfium_page_texts(pdf_path: str) -> List[str]:
    import pypdfium2 as pdfium  # installed with marker-pdf
    doc = pdfium.PdfDocument(pdf_path)
    try:
        return [page.get_textpage().get_text_range() for page in doc]
    finally:
        doc.close()


def _marker_json_pages(pdf_path: str) -> tuple:
    """Marker's page trees with broken symbols restored, and the converter that built them."""
    from marker.renderers.json import JSONRenderer
    document, converter = _build_marker_document(pdf_path)
    pages = converter.resolve_dependencies(JSONRenderer)(document).children
    texts = None
    for index, page in enumerate(pages):
        pending = [page]
        while pending:
            block = pending.pop()
            pending.extend(block.children or [])
            if "\ufffd\ufffd" in (block.html or ""):
                if texts is None:
                    texts = _pdfium_page_texts(pdf_path)
                block.html = _restore_astral_symbols(block.html, texts[index])
    return pages, converter


# 텍스트 스트림에서 제외할 블록 타입 - 이미지 자체는 텍스트가 아니므로 번역
# 대상에서 빠지는 게 맞다(pymupdf 경로의 벡터 그림 필터링과 같은 의도).
_MARKER_SKIP_TEXT_TYPES = {"Figure", "Picture", "Diagram"}
# 오버레이 후보로 그대로 쓸 그룹 타입 - marker가 이미지/표와 그 캡션을 하나로
# 묶어서 감지해주므로, 우리가 직접 캡션-도형 거리 매칭을 할 필요가 없다.
_MARKER_GROUP_REGION_TYPES = {"FigureGroup", "TableGroup", "PictureGroup"}
_MARKER_LEAF_REGION_TYPES = {"Table", "Figure", "Picture", "Diagram"}


def _marker_html_to_text(block_html: str) -> str:
    """marker 블록의 html 조각을 일반 텍스트로 변환한다. 볼드(<strong>/<b>)는
    pymupdf 경로와 동일하게 마크다운(**...**)으로 남겨 서식 정보를 보존한다.
    OCR이 만든 <math>는 MinerU와 같은 $...$ / $$...$$ 표기로 남긴다."""
    from bs4 import BeautifulSoup
    marked = re.sub(r"<(strong|b)\b[^>]*>(.*?)</\1>", r"**\2**", block_html or "", flags=re.S | re.I)
    soup = BeautifulSoup(marked, "html.parser")
    for math in soup.find_all("math"):
        latex = math.get_text().strip()
        display = math.get("display") == "block"
        math.replace_with((f"$$\n{latex}\n$$" if display else f"${latex}$") if latex else "")
    return soup.get_text(" ", strip=True)


def _marker_collect_text(block, parts: List[str], blocks: list | None = None) -> None:
    if block.block_type in _MARKER_SKIP_TEXT_TYPES:
        return
    if block.children:
        for child in block.children:
            _marker_collect_text(child, parts, blocks)
        return
    text = _marker_html_to_text(block.html)
    if text:
        parts.append(text)
        bbox = getattr(block, "bbox", None)
        if blocks is not None and bbox and len(bbox) == 4:
            blocks.append((*bbox, text))


def _marker_page_text(page_json) -> str:
    parts: List[str] = []
    captions: List[str] = []  # after the body, so a figure never splits a paragraph
    blocks = []
    for child in page_json.children or []:
        if child.block_type in {"FigureGroup", "PictureGroup"}:
            _marker_collect_text(child, captions)
        else:
            _marker_collect_text(child, parts, blocks)
    bbox = getattr(page_json, "bbox", None)
    if bbox and len(blocks) == len(parts):
        width = bbox[2] - bbox[0]
        starts = _detect_three_columns(blocks, width)
        if starts:
            parts = [b[4] for b in _sort_three_columns(blocks, width, starts)]
    return "\n\n".join(parts + captions)


def _marker_layout_blocks(page_json) -> List[Dict[str, Any]]:
    """Retain Marker roles and group membership instead of flattening a page."""
    result = []
    px0, py0, px1, py1 = page_json.bbox
    roles = {"Caption": "caption", "Footnote": "footnote", "PageHeader": "header",
             "PageFooter": "footer", "Table": "table", "Equation": "equation",
             "SectionHeader": "title", "Figure": "figure", "Picture": "figure", "Diagram": "figure"}

    def walk(block, group=None, excluded=False):
        kind = block.block_type
        excluded = excluded or kind in _MARKER_SKIP_TEXT_TYPES
        if kind in _MARKER_GROUP_REGION_TYPES:
            group = f"marker-group-{len(result)}"
        if block.children and kind not in {"Table", "Equation"}:
            for child in block.children:
                walk(child, group, excluded)
            return
        text = _marker_html_to_text(block.html)
        if not text and block.children:  # a table without recognised cells holds its lines
            lines: List[str] = []
            _marker_collect_text(block, lines)
            text = "\n\n".join(lines)
        if not text and kind not in _MARKER_LEAF_REGION_TYPES:
            return
        box = block.bbox
        normalized_box = None
        if box and px1 > px0 and py1 > py0:
            normalized_box = [(box[0] - px0) * 1000 / (px1 - px0), (box[1] - py0) * 1000 / (py1 - py0),
                              (box[2] - px0) * 1000 / (px1 - px0), (box[3] - py0) * 1000 / (py1 - py0)]
        item = {"text": text, "bbox": normalized_box, "type": 0,
                "coordinate_space": "normalized-1000", "role": roles.get(kind, "body"),
                "include_in_translation": not excluded}
        if group:
            item["group_id"] = group
        result.append(item)

    for child in page_json.children or []:
        walk(child)
    return result


def _marker_find_caption_text(block) -> Optional[str]:
    for child in block.children or []:
        if child.block_type == "Caption":
            return _marker_html_to_text(child.html)
    return None


def _normalize_caption_number(number: str) -> str:
    return re.sub("[‐‑–—−]", "-", number.upper()).replace("．", ".")


def _caption_label(text: str) -> Optional[str]:
    """The label of the caption that begins with this text, "Figure 1" for "그림 1. ...", "[図１] ..." and "(图1) ..."."""
    m = _CAPTION_RE.match(_ROUND_CAPTION_RE.sub(r"[\1]", ascii_forms(re.sub(r"\*+", "", text))))
    # 로마 숫자 대안 분기(_ROMAN_NUMERAL_RE)는 lookahead만으로는 빈 문자열
    # 매칭을 완전히 막지 못한다 - "Table Introduction..."처럼 로마 숫자
    # 글자(I/V/X/L/C/D/M)로 시작하는 일반 단어가 뒤따르면 숫자 그룹이
    # 빈 문자열로 매칭되고도 \b 경계 조건은 통과해버린다. group(2)가
    # 비어 있으면 실제 캡션이 아니므로 명시적으로 걸러낸다.
    if not m or not m.group(2):
        return None
    # 로마 숫자는 대소문자 상관없이 매칭되지만("fig. iv"도 허용), 프론트엔드의
    # 본문 참조 매칭과 항상 같은 대문자 표기로 라벨을 맞춰야 한다(대문자
    # 로마 숫자가 관례이므로 digit은 그대로 두고 로마 숫자만 사실상 영향받음).
    kind = "Table" if re.match("tab|[표表]", m.group(1), re.I) else "Figure"
    return f"{kind} {_normalize_caption_number(m.group(2))}"


def _match_label_from_caption_text(caption_text: Optional[str]) -> "tuple[Optional[str], Optional[str]]":
    label = _caption_label(caption_text or "")
    return label, caption_text[:2000] if label else None


def _equation_label(text: str) -> Optional[str]:
    """Label of a displayed equation. MinerU writes its number as "\\tag{2}", Marker as "(2)"."""
    tag = EQUATION_TAG_RE.search(text)
    m = _EQUATION_LINE_RE.search("(" + re.sub(r"[\s()]", "", tag.group(1)) + ")" if tag else text)
    return "Equation " + re.sub("[‐‑–—−]", "-", m.group(1)) if m and m.group(1) else None


def _marker_page_regions(page_json) -> List[Dict[str, Any]]:
    """marker의 JSON 블록 트리를 훑어 fig/table/equation 오버레이 후보를 만든다.
    그룹에는 바로 앞 그림의 캡션이 함께 묶이기도 하므로 그룹 전체가 아니라 그 안의
    그림/표 상자를 쓰고, 그룹의 캡션은 _label_engine_regions가 확인할 때까지 후보로 둔다."""
    px0, py0, px1, py1 = page_json.bbox
    page_w, page_h = px1 - px0, py1 - py0
    if page_w <= 0 or page_h <= 0:
        return []

    def to_percent(bbox) -> Dict[str, float]:
        x0, y0, x1, y1 = bbox
        return {
            "left": (x0 - px0) / page_w * 100,
            "top": (y0 - py0) / page_h * 100,
            "width": (x1 - x0) / page_w * 100,
            "height": (y1 - y0) / page_h * 100,
        }

    regions: List[Dict[str, Any]] = []

    def walk(block) -> None:
        bt = block.block_type
        if bt in _MARKER_GROUP_REGION_TYPES or bt in _MARKER_LEAF_REGION_TYPES:
            label, caption = _match_label_from_caption_text(_marker_find_caption_text(block))
            bodies = [child for child in block.children or [] if child.block_type in _MARKER_LEAF_REGION_TYPES]
            for body in bodies if bt in _MARKER_GROUP_REGION_TYPES and bodies else [block]:
                pct = to_percent(body.bbox)
                if pct["width"] >= 2 and pct["height"] >= 2:
                    regions.append({**pct, "label": label, "caption": caption, "_equation": False})
            return
        if bt == "Equation":
            label = _equation_label(re.sub(r"[*$]+", "", _marker_html_to_text(block.html)))
            pct = to_percent(block.bbox)
            if pct["width"] >= 1 and pct["height"] >= 1:
                regions.append({**pct, "label": label, "caption": None, "_equation": True})
            return
        for child in block.children or []:
            walk(child)

    for child in page_json.children or []:
        walk(child)
    return regions


# ── MinerU 엔진 연동 ──────────────────────────────────────────────────────
@lru_cache(maxsize=2)
def _run_mineru(pdf_path: str) -> tuple:
    """MinerU pipeline 백엔드로 파싱해 content_list(블록별 type/bbox/caption 목록)를
    돌려준다. do_parse()는 결과를 디스크에 파일로만 저장하므로 임시 디렉터리에
    받아 content_list.json을 읽어들인다. bbox는 0~1000 범위로 정규화되어 있다
    (MinerU 자체 규격 - 페이지 크기와 무관하게 그대로 퍼센트 변환 가능)."""
    import json
    import os
    import tempfile
    from mineru.cli.common import do_parse

    with open(pdf_path, "rb") as f:
        pdf_bytes = f.read()

    # reparse._worker_command picks the model for the document's language, except for a scan.
    language = os.environ.get("EASYPAPER_MINERU_LANGUAGE") or "en"
    if language == "auto":
        from services.ocr_language import scan_model
        language = scan_model(pdf_path)

    pdf_file_name = "doc"
    with tempfile.TemporaryDirectory() as tmp_dir:
        do_parse(
            output_dir=tmp_dir,
            pdf_file_names=[pdf_file_name],
            pdf_bytes_list=[pdf_bytes],
            p_lang_list=[language],
            backend="pipeline",
            f_draw_layout_bbox=False,
            f_draw_span_bbox=False,
            f_dump_md=False,
            f_dump_middle_json=False,
            f_dump_model_output=False,
            f_dump_orig_pdf=False,
            f_dump_content_list=True,
        )
        content_list_path = os.path.join(tmp_dir, pdf_file_name, "auto", f"{pdf_file_name}_content_list.json")
        with open(content_list_path, "r", encoding="utf-8") as f:
            content_list = json.load(f)
    return tuple(content_list)


def _mineru_code_from_pdf(item: Any, doc: fitz.Document) -> Any:
    """알고리즘/코드 본문을 PDF 원문으로 바꾼다. MinerU는 여기서 행과 수식 글자를 자주 잃는다. 그림으로 들어간
    코드는 다른 그림 속 글자처럼 제외되고, 원문이 없는 스캔 쪽과 좌표가 다른 회전된 쪽은 MinerU가 읽은 글자를 그대로 쓴다."""
    if not isinstance(item, dict) or item.get("type") != "code" or not item.get("bbox"):
        return item
    page = doc[item.get("page_idx", 0)]
    if page.rotation or not page.get_text().strip():
        return item
    x0, y0, x1, y1 = item["bbox"]
    width, height = page.rect.width / 1000, page.rect.height / 1000
    return {**item, "code_body": page.get_text(clip=(x0 * width, y0 * height, x1 * width, y1 * height)).strip()}


def _mineru_item_parts(item: Dict[str, Any]) -> List[Dict[str, Any]]:
    """content_list 항목을 문단 단위 항목으로 펼친다. MinerU는 참고문헌, 코드/알고리즘, 표·그림 각주를
    "text"가 아닌 별도 키에 담는다. 항목의 bbox가 가리키지 않는 문단은 bbox를 None으로 두어 PDF 텍스트
    레이어에서 위치를 찾게 한다."""
    t = item.get("type")
    if t == "list":
        # 이어진 참고문헌은 한 항목으로 합쳐지고 bbox는 그중 첫 문헌만 가리킨다.
        parts = [{**item, "text": text, "bbox": None if index else item.get("bbox")}
                 for index, text in enumerate(item.get("list_items") or [])]
    elif t == "code":
        body = re.sub(r"\A```\w*\n|\n```\Z", "", item.get("code_body") or "")
        parts = [{**item, "text": text} for text in [*(item.get("code_caption") or []), body]]
    else:
        parts = [item]
    return parts + [{**item, "text": note, f"{t}_caption": [note], "bbox": None}
                    for note in item.get(f"{t}_footnote") or []]


def _mineru_item_text(item: Dict[str, Any]) -> str:
    """content_list 항목 하나를 번역 대상 본문 텍스트로 변환한다. 표/그림 본문은
    번역 스트림에 넣지 않고 캡션만 포함한다(pymupdf 경로도 그림 내부 텍스트는
    본문에서 제외하므로 동일한 취급)."""
    t = item.get("type")
    if t in ("image", "chart"):
        caps = item.get("image_caption") or item.get("chart_caption") or []
        return " ".join(caps).strip()
    if t == "table":
        return " ".join(item.get("table_caption") or []).strip()
    if t in ("text", "equation"):
        return (item.get("text") or "").strip()
    if item.get("text"):
        return str(item.get("text")).strip()
    return ""


def _mineru_page_regions(content_list: tuple) -> Dict[int, List[Dict[str, Any]]]:
    regions_by_page: Dict[int, List[Dict[str, Any]]] = {}
    for item in content_list:
        bbox = item.get("bbox")
        t = item.get("type")
        if not bbox or t not in ("image", "table", "equation", "chart"):
            continue

        label, caption = None, None
        if t in ("image", "chart"):
            caps = item.get("image_caption") or item.get("chart_caption") or []
            label, caption = _match_label_from_caption_text(" ".join(caps).strip() or None)
        elif t == "table":
            label, caption = _match_label_from_caption_text(" ".join(item.get("table_caption") or []).strip() or None)
        else:
            label = _equation_label(item.get("text") or "")

        x0, y0, x1, y1 = bbox
        left, top = x0 / 10.0, y0 / 10.0
        width, height = (x1 - x0) / 10.0, (y1 - y0) / 10.0
        if width < 1 or height < 1:
            continue

        page_idx = item.get("page_idx", 0)
        regions_by_page.setdefault(page_idx, []).append({
            "left": left, "top": top, "width": width, "height": height,
            "label": label, "caption": caption, "_equation": t == "equation",
        })
    return regions_by_page


_dict_cache: tuple = (None, None, None)  # doc, page number, blocks (swapped atomically)


def _page_dict_blocks(page: "fitz.Page") -> list:
    """get_text("dict") blocks, reused when the same page is read repeatedly.

    Callers must treat the result as read-only.
    """
    doc = page.parent
    global _dict_cache
    cached = _dict_cache
    if cached[0] is doc and cached[1] == page.number:
        return cached[2]
    blocks = read_text(page, flags=_TEXT_FLAGS)["blocks"]
    _dict_cache = (doc, page.number, blocks)
    return blocks


def _text_lines(page: "fitz.Page") -> list:
    """The boxes of the lines of text on a page."""
    return [line["bbox"] for block in _page_dict_blocks(page) for line in block.get("lines", [])]


# "... as shown in / Fig. 2(c). A qualitative ..." is a sentence that wraps, not a caption.
_SENTENCE_BEFORE_REFERENCE_RE = re.compile(
    r"\b(?:in|of|to|by|from|through|see|and|with|on|at|for|than)$", re.IGNORECASE)


def _find_page_captions(page: "fitz.Page") -> List[Dict[str, Any]]:
    """
    페이지에서 "Figure 1", "Table 2" 처럼 캡션으로 시작하는 줄을 찾아
    (라벨, bbox, 캡션 전문) 목록으로 반환합니다. 두 단 레이아웃 등에서 캡션이
    문단 블록의 "첫 줄"이 아니라 블록 중간에 낄 수도 있어(예: 이전 문단과
    캡션이 한 블록으로 묶인 경우) 블록의 모든 줄을 훑되, 각 줄의 시작이
    캡션 패턴인 경우만 인정해 본문 중간에 우연히 나오는 경우를 배제한다.
    캡션 전문은 매칭된 줄부터 블록 끝까지의 텍스트를 이어붙여 구성한다
    (캡션이 보통 그 블록에서 끝까지 이어지는 독립된 문단이기 때문).

    반환되는 캡션 전문에는 원문에서 볼드로 표시된 구간이 마크다운(**...**)으로
    표시되어 있다(프론트엔드가 오버레이 캡션을 렌더링할 때 볼드로 되살린다).
    다만 "Figure 1" 캡션 패턴 매칭(_CAPTION_RE)은 라벨 자체가 볼드로 표시되는
    경우가 흔해(예: "**Figure 1.** ...") 마크다운 표시가 섞이면 정규식이
    실패하므로, 매칭 전용으로 별표를 제거한 버전을 따로 만들어 사용한다.
    """
    captions = []
    for b in join_caption_columns(join_lines(_page_dict_blocks(page))):
        lines = b.get("lines")
        if not lines:
            continue
        line_texts = [_spans_to_bold_markdown(ln.get("spans", [])).strip() for ln in lines]
        plain_line_texts = [re.sub(r"\*+", "", t) for t in line_texts]
        starts = []
        for i, plain_text in enumerate(plain_line_texts):
            label = _caption_label(plain_text)
            if not label:
                continue
            if i and (_SENTENCE_BEFORE_REFERENCE_RE.search(plain_line_texts[i - 1]) or plain_text[0] in "(（"
                      or not starts and on_one_row(lines[i - 1], lines[i])):  # a link at the end of a row of text
                continue
            # 한 블록에서 캡션은 한 번만 인정한다(이후 줄은 그 캡션의 본문). 나란히 놓인 두 그림의
            # 한 줄짜리 캡션만은 같은 높이에서 시작하면서 한 블록으로 묶여 나온다.
            if starts and abs(lines[i]["bbox"][1] - lines[starts[0][0]]["bbox"][1]) > 3:
                continue
            starts.append((i, label))
        for (i, label), end in zip(starts, [i for i, _ in starts[1:]] + [len(lines)]):
            caption_lines = lines[i:end]
            caption_text = flow_text(_build_block_text_and_indent({"lines": caption_lines})[0])
            # bbox는 매칭된 첫 줄이 아니라, caption_text와 마찬가지로 블록 끝까지
            # 이어지는 캡션 전체 줄들의 합집합으로 잡는다 - 캡션이 여러 줄에 걸쳐
            # 길게 줄바꿈되는 경우(실제 관찰됨: 설명이 긴 Table 캡션이 6~7줄까지
            # 이어짐) 첫 줄 bbox만 쓰면 실제로는 캡션이 끝나지 않은 지점을 "캡션
            # 끝"으로 오인해, 그 아래 실제 표/그림까지의 거리가 실제보다 훨씬
            # 크게 계산된다. 이 거리는 _match_caption_for_rect의 40pt 임계값
            # 판정에 쓰이는데, 부풀려진 거리 때문에 진짜 인접한 표/그림조차
            # 캡션과 매칭되지 못하고 라벨 없이 남아버리는 문제가 실측으로 확인됨.
            bx0 = min(ln["bbox"][0] for ln in caption_lines)
            by0 = min(ln["bbox"][1] for ln in caption_lines)
            bx1 = max(ln["bbox"][2] for ln in caption_lines)
            by1 = max(ln["bbox"][3] for ln in caption_lines)
            captions.append({
                "label": label,
                "bbox": (bx0, by0, bx1, by1),
                "text": caption_text[:2000],
            })
    return captions


_CAPTION_MAX_GAP = 50.0


def _caption_distance(rect: list, box: Sequence[float], above: bool) -> Optional[float]:
    """How far a caption stands above or below a rectangle, None if it does not belong there.

    It can be a little inside at this edge: the hidden background of a drawing can reach over the caption, and some
    papers print the caption in the box of the figure."""
    if min(rect[2], box[2]) <= max(rect[0], box[0]):
        return None
    gap = rect[1] - box[3] if above else box[1] - rect[3]
    return gap if -min(30.0, (rect[3] - rect[1]) * 0.35) <= gap <= _CAPTION_MAX_GAP else None


def _match_caption_for_rect(
    rect: list, captions: List[Dict[str, Any]], table_caption_below: bool = False,
    figure_caption_above: bool = False,
) -> Dict[str, Any]:
    """
    주어진 이미지/테이블 사각형과 가장 가까운 캡션을 찾아 라벨+전문을 반환합니다.
    그림과 표의 캡션은 각각 문서 전체에서 통일된 한쪽 방향에 있다고 보고,
    상하 인접 캡션 중 그 방향에 맞고 가로 범위가 겹치는 것들 가운데
    세로 거리가 가장 짧은 것을 채택합니다.

    방향은 이 함수를 사각형 하나하나에 대해 호출할 때마다 다시 판단하지
    않고, extract_pdf_images가 문서 전체를 훑어 _caption_sides()로 미리 확정한
    값을 넘겨받아 고정으로 쓴다. 사각형 단위로
    "관례 방향 우선 시도 후 실패하면 반대 방향도 허용" 식으로 처리했던 이전
    구현은, 표가 여러 개 연속으로 배치된 문서(캡션이 표 아래에 오는 문서)에서
    특정 표(예: Table 9)가 자기 위에 있는 "이전 표(Table 8)의 캡션"을 - 그
    캡션이 실제로는 Table 8 소유인데도 - 관례 방향(위쪽)에 맞는다는 이유만으로
    가로채 버리는 문제가 있었다(Table 8의 오버레이가 Table 9까지 통째로
    삼켜버리는 실사용 버그로 재현됨). 문서 전체에서 어느 방향이 우세한지 먼저
    통계적으로 정한 뒤 그 한 방향만 일관되게 적용하면, 애초에 "이전/다음 표의
    캡션"이 후보로 잡히는 일 자체가 없어(그 캡션은 자기 자신의 표에만 있는
    한 방향으로만 유효하므로) 이런 교차 오염이 발생하지 않는다.

    두 표가 세로로 가깝게 붙어 있을 때(예: TABLE III 바로 위에 캡션, 그
    아래 TABLE IV) 절대 거리만으로 고르면 엉뚱한 표의 캡션에 잘못 매칭되어
    두 표가 하나의 bbox로 합쳐지는 문제도 있었는데(TABLE III/IV가 하나의
    "Table IV" 오버레이로 크롭되는 버그), 이 역시 방향을 고정해 후보 자체를
    좁히는 것으로 방지된다.

    벡터 그래픽으로 그려진 다이어그램은 (숨겨진 배경 사각형 등으로 인해) 감지된
    bbox가 실제 그림 내용보다 아래/위로 더 뻗어 있어 캡션 줄과 겹쳐버리는
    경우가 있다. 이 경우 캡션을 후보에서 완전히 제외하면 매칭 자체가 실패하므로,
    사각형의 가장자리(상/하단 일정 비율 이내)에 걸친 겹침은 "사실상 인접"으로
    보고 인정하되, 이후 크롭 시 캡션 줄을 침범하지 않도록 clip_y0/clip_y1로
    잘라낼 경계를 함께 반환한다.
    """
    best = None
    for cap in captions:
        # Table은 확정된 문서 전체 관례(table_caption_below)를 따르고, Figure는 "위"라고
        # 확인된 문서(figure_caption_above)가 아니면 "아래"만 허용한다.
        above = (not table_caption_below) if cap["label"].startswith("Table") else figure_caption_above
        dist = _caption_distance(rect, cap["bbox"], above)
        if dist is not None and (best is None or dist < best["dist"]):
            _, top, _, bottom = cap["bbox"]
            best = {
                "label": cap["label"],
                "text": cap["text"],
                "dist": dist,
                "clip_y0": bottom if above and bottom > rect[1] else None,
                "clip_y1": top if not above and top < rect[3] else None,
            }
    if best is None:
        return {"label": None, "text": None, "clip_y0": None, "clip_y1": None}
    return best


def _resolve_table_caption_direction(
    pages_data: "List[tuple[List[Dict[str, Any]], List[list]]]", kind: str = "Table"
) -> bool:
    """문서 전체에서 Table(또는 kind로 지정한 Figure) 캡션이 표 "아래"(True)에 있는 관례인지, 기본값인
    "위"(False)에 있는 관례인지 판별한다.

    판별 방법: 두 가설("위" / "아래") 각각에 대해, 페이지별로 Table 캡션과
    후보 사각형(가로로 겹치고 세로 거리 40pt 이내)을 전부 나열한 뒤 거리가
    가까운 순으로 캡션 하나·사각형 하나가 서로 한 번씩만 쓰이도록(exclusive)
    그리디 매칭한다. 두 가설 중 더 많은 캡션을 성공적으로 짝지은 쪽을
    채택하고, 매칭 개수가 같으면 평균 거리가 더 가까운 쪽을 채택한다.

    exclusive 매칭이 핵심이다 - 표가 여러 개 연속으로 있는 문서에서 "이전 표의
    캡션이 우연히 다음 표와도 가깝다"는 이유로 잘못된 가설이 부풀려 매칭되는
    것을 막아준다(각 캡션은 정확히 하나의 표에만 속하므로, 틀린 가설로는
    일부 표만 우연히 맞고 나머지는 후보가 아예 없거나 이미 다른 표에 캡션을
    빼앗겨 매칭에 실패하게 된다). 문서 전체를 대상으로 하는 이유는, 페이지
    하나에 표가 한 개뿐이면 그 페이지만으로는 두 가설이 똑같이 그럴듯해
    보일 수 있기 때문이다(문서 전체는 대개 한 가지 관례로 통일되어 있음).
    """

    def count_matches(prefer_below: bool) -> "tuple[int, float]":
        candidates = []  # (dist, page_idx, cap_idx, rect_idx)
        for page_idx, (page_captions, merged_rects) in enumerate(pages_data):
            table_caps = [c for c in page_captions if c["label"].startswith(kind)]
            for ci, cap in enumerate(table_caps):
                for ri, r in enumerate(merged_rects):
                    dist = _caption_distance(r, cap["bbox"], not prefer_below)
                    if dist is not None:
                        candidates.append((dist, page_idx, ci, ri))

        candidates.sort(key=lambda t: t[0])
        used_caps = set()
        used_rects = set()
        matched = 0
        total_dist = 0.0
        for dist, page_idx, ci, ri in candidates:
            cap_key = (page_idx, ci)
            rect_key = (page_idx, ri)
            if cap_key in used_caps or rect_key in used_rects:
                continue
            used_caps.add(cap_key)
            used_rects.add(rect_key)
            matched += 1
            total_dist += dist
        return matched, total_dist

    below_matched, below_dist = count_matches(True)
    above_matched, above_dist = count_matches(False)

    if kind == "Figure":
        # 그림 캡션은 "위"가 두 번 이상, 그리고 더 많이 맞는 문서가 아니면 아래로 본다
        return above_matched < 2 or below_matched >= above_matched
    if below_matched != above_matched:
        return below_matched > above_matched
    if below_matched == 0:
        return False  # 판단 근거가 전혀 없으면 기본값(위쪽) 유지
    return below_dist < above_dist


def _caption_sides(pages_data: "List[tuple[List[Dict[str, Any]], List[list]]]") -> Dict[str, bool]:
    """On which side of its tables and figures a paper prints the captions."""
    return {"table_caption_below": _resolve_table_caption_direction(pages_data),
            "figure_caption_above": not _resolve_table_caption_direction(pages_data, "Figure")}


# 수식 번호가 매겨진 텍스트 줄을 중심으로 같은 수식에 속할 만한 이웃 줄을
# 흡수(absorb)할 때 쓰는 임계값. 두 종류의 실제 관찰된 오탐지를 겨냥한다:
# 1) 같은 시각적 한 줄("u_n = ... (-2b ... + I_n)   (22)")이 PyMuPDF의 line
#    재구성 과정에서 여러 line 객체로 쪼개져, 번호가 붙은 조각만 잡히고
#    앞부분이 통째로 잘리는 경우 - 세로로 겹치는(같은 행) 줄은 폭 제한 없이
#    전부 흡수한다(_EQ_ABSORB_MIN_VOVERLAP). 번호가 페이지 오른쪽 끝에
#    붙고 수식 본문은 왼쪽/가운데에서 시작하는 한 칸(single-column) 논문의
#    흔한 레이아웃에서는, 같은 한 줄의 조각들이 페이지 중앙을 넘나들며
#    걸쳐 있을 수 있어 컬럼(좌/우 절반) 구분 없이 흡수해야 한다.
# 2) 분수/피스와이즈(case) 처럼 수식이 여러 행에 걸쳐 있고, 번호가 그 중간에
#    작게 떠 있어 번호 자신의 bbox만 쓰면 숫자 하나만 확대되어 잘리는 경우 -
#    세로로 아주 가깝게 붙어 있으면서(_EQ_ABSORB_MAX_GAP) 가로로도 가깝고
#    (_EQ_ABSORB_MAX_HGAP, 컬럼 구분이 없어진 대신 이걸로 아예 다른 단(2단
#    레이아웃의 반대쪽 컬럼)의 무관한 텍스트를 붙잡지 않도록 막는다) 문단
#    본문 줄만큼 넓지는 않은(_EQ_ABSORB_MAX_WIDTH_RATIO, 페이지에서 관찰된
#    가장 넓은 줄 기준 상대값) 줄을 흡수한다. 세로 간격 임계값을 좁게 잡은
#    이유는, 문단과 수식 사이의 display-equation 여백(LaTeX 기본값 기준
#    보통 15~20pt 이상)보다는 확실히 좁고 같은 수식 내부 행간(분수
#    분자/분모, 피스와이즈 행 등 - 보통 10~14pt로 압축되어 있음)은 포함할
#    만큼만 잡아야, 문단 쪽으로는 절대 번지지 않으면서 같은 수식의 다른
#    행은 붙잡을 수 있기 때문이다.
#    다른 번호 매겨진 수식 줄 자신은 이 흡수 대상에서 항상 제외된다(아래
#    candidate_bboxes 필터) - 안 그러면 (22)/(23)/(24)처럼 촘촘히 쌓인
#    별개의 수식들이 서로 합쳐져 버린다.
_EQ_ABSORB_MIN_VOVERLAP = 0.3
_EQ_ABSORB_MAX_GAP = 12.0
_EQ_ABSORB_MAX_HGAP = 60.0
_EQ_ABSORB_MAX_WIDTH_RATIO = 0.55
_EQ_ABSORB_MAX_ITERATIONS = 8
# 컬럼 구분을 없앤 안전판: 흡수 결과가 페이지 폭의 이 비율을 넘어서면(=서로
# 무관한 두 영역을 다리처럼 이어붙였을 가능성이 큼) 그 흡수는 하지 않는다.
_EQ_ABSORB_MAX_TOTAL_WIDTH_RATIO = 0.95
# 세로 안전판(절대값, pt). 2단계 흡수는 반복될수록 매번 새로 커진 rect를
# 기준으로 다시 이웃을 찾기 때문에, 문단 줄들이 우연히 조건(폭 비율/간격)을
# 계속 만족하면 도미노처럼 한 페이지 전체를 삼킬 수 있다(실제로 로마 숫자
# 오탐지 "(MI)" 같은 의사 수식 번호에서 관찰됨). 진짜 여러 행짜리 수식은
# 아무리 커도 이 값보다 훨씬 작으므로, 이 상한은 정상적인 수식은 절대 자르지
# 않으면서 폭주만 막는다.
_EQ_ABSORB_MAX_TOTAL_HEIGHT = 260.0

# 흡수 후보 줄의 텍스트가 "일반 산문 문장"처럼 보이면(도입/설명 문장 등)
# 흡수 대상에서 제외한다. 공백으로 나눈 토큰이 일정 개수 이상이고 그중
# 다수가 순수 알파벳 단어면서, 그 알파벳 단어들 중 다수가 3글자 이상이면
# 산문으로 판정한다. 두 번째 조건(단어 길이)이 필요한 이유: "x = y (
# TALLBIT"처럼 한 글자짜리 수식 변수명(x, y)과 기호 이름이 섞인 줄도
# 토큰의 알파벳 비율만 보면 우연히 높게 나올 수 있는데("x", "y",
# "TALLBIT" 셋 다 순수 알파벳), 진짜 영어 문장은 "the", "with", "where"
# 같은 3글자 이상 단어가 다수를 차지하는 반면 수식 변수 나열은 1~2글자
# 토큰이 대부분이라 이 기준으로 구분된다. 첫 번째 조건만으로는 진짜
# 수식 구성 요소(밑줄 첨자·연산자·그리스 문자가 섞인 토큰)는 알파벳
# 비율이 낮아 이미 걸러지고, "Z t"/"x = y" 같은 아주 짧은 변수 나열은
# 토큰 수 자체가 적어 걸러진다. 실제 논문 PDF에서 "The process can be
# expressed as", "where MHA stands for..." 같은 수식 직전/직후 짧은
# 문장이 폭 비율 가드(아래 _EQ_ABSORB_MAX_WIDTH_RATIO)만으로는 걸러지지
# 않고 거의 항상 흡수되는 문제를 이 판별로 막는다.
_PROSE_WORD_RE = re.compile(r"^[A-Za-z]+$")
_CJK_LETTER_RE = re.compile("[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]")
_EQ_PROSE_MIN_WORDS = 3
_EQ_PROSE_MIN_ALPHA_RATIO = 0.6
_EQ_PROSE_MIN_LONG_WORD_RATIO = 0.5

# 페이지 상/하단 여백에 있는 페이지 쪽수(running header/footer)는 짧고
# 고립된 토큰이라 폭 비율 가드(_EQ_ABSORB_MAX_WIDTH_RATIO)를 쉽게
# 통과하고, 수식이 페이지 하단 가까이에 있으면 간격(gap)도 작아 그대로
# 흡수되는 문제가 실제 논문 PDF에서 재현되었다(페이지 하단 쪽수 "7"이
# 수식 바로 아래에 함께 캡처됨). 표 구분선 탐지에 이미 쓰이고 있는 동일
# 관례(페이지 상/하단 65pt 이내 = 헤더/푸터 영역)를 그대로 재사용한다.
_EQ_PAGE_MARGIN_EXCLUDE = 65.0

# Columns of text stand at least 12pt apart. Pieces of one row are closer.
_COLUMN_MIN_GAP = 10.0


_MATH_OPERATOR_RE = re.compile(r"[=≈≠≤≥±∑∫∏√∇∂∈∉⊂⊆∪∩→⇒↦]")


def _looks_like_prose(text: str) -> bool:
    # "=" 같은 수식 연산자가 한 글자라도 있으면 산문일 수 없다(진짜 문장에는
    # 거의 등장하지 않음) - 무조건 흡수 후보로 남긴다. 이 가드가 없으면
    # "r = rcode + rformat."처럼 언더스코어가 빠진 채 추출된 첨자 변수명
    # (rcode, rformat)이 우연히 길이 3자 이상의 순수 알파벳 단어 조건을
    # 만족해 산문으로 오판되고, 정작 그 줄에 붙어야 할 수식 번호 "(9)"만
    # 따로 떨어져 나가 번호 하나만 확대된 아주 작은 오버레이가 되던 문제가
    # 실제 논문 PDF에서 재현됨.
    return not _MATH_OPERATOR_RE.search(text) and _is_wordy(text)


def _is_wordy(text: str) -> bool:
    if len(_CJK_LETTER_RE.findall(text)) > max(4, len(re.findall(r"[^\W\d_]", text)) / 2):
        return True
    words = text.split()
    if len(words) < _EQ_PROSE_MIN_WORDS:
        return False
    alpha_words = [w.strip(",.;:") for w in words]
    alpha_words = [w for w in alpha_words if _PROSE_WORD_RE.match(w)]
    if len(alpha_words) < len(words) * _EQ_PROSE_MIN_ALPHA_RATIO:
        return False
    long_words = [w for w in alpha_words if len(w) >= 3]
    return len(long_words) >= len(alpha_words) * _EQ_PROSE_MIN_LONG_WORD_RATIO


# 수식 번호 판정에만 쓰는 넓은 연산자 집합(∼, ⟨부등호⟩, + 등 포함).
_EQ_BODY_OPERATOR_RE = re.compile(r"[=<>+~\u2200-\u22ff]")
_EQ_MARGIN_TOLERANCE = 4.0


# "0.41**", "-0.31", "(1.15)"
_TABLE_VALUE_RE = re.compile(r"\(?[-+−–]?\d*\.\d+\)?[%*†‡]*")


def _is_equation_number(bbox: tuple, number: str, body: str, lines: List[tuple], prose_rights: List[float]) -> bool:
    """줄 끝의 "(3)"이 수식 번호인지, 표 칸("Few-Shot (8)")·본문("... and (3)")·
    위첨자("h(2)")인지 가린다. body는 같은 줄에서 번호 앞에 있는 텍스트다."""
    def is_math(text: str) -> bool:
        return bool(_EQ_BODY_OPERATOR_RE.search(text) and re.search(r"[^\W\d_]", text)) and not _is_wordy(text)

    height = bbox[3] - bbox[1]
    at_edge = any(abs(bbox[2] - right) <= _EQ_MARGIN_TOLERANCE for right in prose_rights)
    beside = [(ln, text) for ln, text in lines
              if ln != bbox and text and _vertical_overlap_ratio(bbox, ln) >= _EQ_ABSORB_MIN_VOVERLAP]
    if body.strip():
        if any(ln[0] < bbox[2] + height / 2 and ln[2] > bbox[2] + 2 for ln, _ in beside):
            return False  # 수식이 오른쪽으로 이어지면 "h⁽²⁾ + ..."의 위첨자다.
        # 번호는 수식과 떨어져 있다. 붙어 있으면 "f(1)" 같은 인자나 위첨자다. 단을 꽉 채운 수식은 "(10.23)"에 닿기도 한다.
        return (body[-1].isspace() or at_edge and "." in number) and (
            is_math(body) or not re.search(r"\w", body)
            # "∑ P[r|s] log2 P[r|s] . (4.7)"처럼 등호가 앞 조각에 있을 수 있다.
            or not re.search(rf"\b{_WORD}\b", body) and any(is_math(text) and ln[0] < bbox[0] for ln, text in beside)
        )

    row = [(ln, text) for ln, text in beside if ln[2] <= bbox[0] + 2]
    gap = bbox[0] - max((ln[2] for ln, _ in row), default=float("-inf"))
    if any(_is_wordy(text) and bbox[0] - ln[2] < height for ln, text in row):
        return False  # 문장이 "(3)"으로 끝난 줄
    # 표는 값 뒤나 아래에 오차를 괄호로 적는다("0.41 (2.15)"). 장 번호는 0부터 세지 않는다.
    if "." in number and (number.startswith("0") or row and _TABLE_VALUE_RE.fullmatch(max(row, key=lambda part: part[0][2])[1])):
        return False
    # 번호는 단의 오른쪽 끝에 맞춰 놓인다.
    if at_edge:
        return True
    # 본문 줄이 없으면 그 끝도, 낱말처럼 생긴 변수명과 문장의 차이도 알 수 없어 연산자만 본다.
    return gap >= height and any(is_math(text) if prose_rights else _EQ_BODY_OPERATOR_RE.search(text) for _, text in row)


# Three words in a row. Inside a formula only the conditions of its cases have that many.
_WORD = r"(?!(?:log|ln|exp|arg|max|min|sup|inf|lim|sin|cos|tan|softmax|sigmoid)\b)[^\W\d_ˆ]{2,}"
_PHRASE_RE = re.compile(rf"(?:{_WORD}[\s,-]+){{2,}}{_WORD}", re.I)
_CJK_PHRASE_RE = re.compile(r"(?:[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3].*?){5}")


# "where k(0) = 1.", but not "loss = " or "Attention(Q".
_SENTENCE_START_RE = re.compile(rf"(?=[^\W\d_]{{3}}){_WORD}[,:]?\s+[^\W_]", re.I)
# "and", "is given by", "(by equation 2.49)"
_BETWEEN_FORMULAS_RE = re.compile(
    rf"{_CJK_LETTER_RE.pattern}|\(?(?=[^\W\d_]{{3}}|(?:as|by|if|in|is|of|or|so|to|we)\b){_WORD}(?:[,:;.]?\s+[^\W_]|[,:;.)]*$)", re.I)
_LIST_MARKER_RE = re.compile(r"(?:[•◦▪‣–-]|\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)])\s", re.I)


def _has_phrase(text: str) -> bool:
    """Whether a line holds a part of a sentence. Variables with an index ("xi yj zk") look like short words."""
    return bool(_CJK_PHRASE_RE.search(text)) or "\\" not in text and any(
        len(re.findall(r"[^\W\d_]{3,}", match.group())) > 1 for match in _PHRASE_RE.finditer(text))


def _printed_box(page: "fitz.Page", line: dict) -> tuple:
    """The box of a line without the empty room that TeX's symbol fonts declare below their glyphs."""
    from services.pdf_layout import _drawn_heights, _oversized, printed_height
    if line["dir"][0] <= .99 or not any(map(_oversized, line["spans"])):
        return tuple(line["bbox"])
    heights = _drawn_heights(page)
    tops, bottoms = zip(*(printed_height(span, span["origin"], heights) if _oversized(span) else span["bbox"][1::2] for span in line["spans"]))
    return line["bbox"][0], min(tops), line["bbox"][2], max(bottoms)


def _is_formula_row(text: str) -> bool:
    """Whether a line is as wide as running text only because its formula is long."""
    has_operator = _MATH_OPERATOR_RE.search(text) or _EQ_BODY_OPERATOR_RE.search(text)
    return bool(has_operator) and not re.search(rf"{_WORD}\s+{_WORD}", text, re.I)


def _row_span(ln: tuple, lines: List[tuple], max_gap: float) -> Tuple[float, float]:
    """Where the row of text begins and ends that a line is a piece of. An index cuts a row in two."""
    row = [other for other in lines if _vertical_overlap_ratio(ln, other) >= 0.5]
    left, right = ln[0], ln[2]
    for other in sorted(row, key=lambda other: -other[2]):
        if other[0] < left <= other[2] + max_gap:
            left = other[0]
    for other in sorted(row):
        if other[2] > right >= other[0] - max_gap:
            right = other[2]
    return left, right


def _formula_lines(number: tuple, group: set, column: List[tuple], texts: Dict[tuple, str], edges: List[float]) -> List[tuple]:
    """The lines of a numbered formula, out of the group that stands near its number.

    `column` holds the lines around it, `edges` tells where the lines of running text begin.
    The group may hold parts of the sentences above and below. A row of prose starts at or left of the formula, "if the neuron
    spikes" does not. The last line of its paragraph can be too short for a phrase ("as in (a):"),
    and so can a sentence below the formula ("where k(0) = 1."). They start where the prose starts,
    or beside the marker of its list item. Everything beyond a row of prose is no part of the
    formula either."""
    top, bottom = min(ln[1] for ln in group), max(ln[3] for ln in group)
    column = [ln for ln in column if ln[3] >= top - 4 and ln[1] <= bottom + 4]
    middle = {ln: (ln[1] + ln[3]) / 2 for ln in column}

    def beside(a: tuple, b: tuple, share: float = 0.5) -> bool:
        return _vertical_overlap_ratio(a, b) >= share

    main = [ln for ln in column if beside(number, ln, _EQ_ABSORB_MIN_VOVERLAP)]
    words = {ln for ln in column if ln not in main and _BETWEEN_FORMULAS_RE.match(texts[ln]) and any(abs(ln[0] - x) <= 2 for x in edges)}
    first = min(ln[0] for ln in group)
    left = min(ln[0] for ln in (group.intersection(main) - {number} or set(main) - {number} or group))
    prose = []
    for ln in column:
        if ln not in main and _has_phrase(texts[ln]) and ln[0] < number[2]:
            begin, end = _row_span(ln, column, ln[3] - ln[1])
            if begin <= left + 2 and end > first:
                prose.append(ln)
    begins = {(other, p) for p in prose for other in column if beside(p, other)}
    prose += [ln for ln in column if ln not in main and (
        ln in words and (ln[0] < left - 2 or not any(beside(ln, other) for other in column if other != ln)) or ln[0] < left - 2 and any(
        -2 <= ln[0] - other[0] <= (30 if _LIST_MARKER_RE.match(texts[other]) else 2)
        and (_SENTENCE_START_RE.match(texts[ln]) or _vertical_gap(p, ln) <= 4) for other, p in begins))]

    def outside(ln: tuple) -> bool:
        return ln not in main and any(
            beside(p, ln) or (middle[p] - middle[number]) * (middle[ln] - middle[p]) > 0 for p in prose)

    lines = [ln for ln in group if not outside(ln)]
    top, bottom = min(ln[1] for ln in lines), max(ln[3] for ln in lines)
    # "if the neuron spikes" reads like prose, but it stands between the formula and its number.
    return lines + [ln for ln in column if ln not in group and not outside(ln)
                    and left < ln[2] < number[0] and top <= middle[ln] <= bottom]


def _vertical_overlap_ratio(a: list, b: list) -> float:
    """_horizontal_overlap_ratio와 대칭인 세로 버전 - 더 좁은 쪽 높이를
    기준으로 한 세로 겹침 비율(0~1)."""
    inter = min(a[3], b[3]) - max(a[1], b[1])
    if inter <= 0:
        return 0.0
    narrower_height = min(a[3] - a[1], b[3] - b[1])
    return inter / narrower_height if narrower_height > 0 else 0.0


def _horizontal_gap(a: list, b: list) -> float:
    """_vertical_gap과 대칭인 가로 버전 - 두 사각형의 가로 간격을 반환한다.
    겹치면 -1."""
    if a[2] <= b[0]:
        return b[0] - a[2]
    if b[2] <= a[0]:
        return a[0] - b[2]
    return -1.0


def _find_page_equations(page: "fitz.Page") -> List[Dict[str, Any]]:
    """
    번호가 매겨진 수식(예: "... = mc^2   (3)")을 찾아 오버레이 대상 bbox를 반환합니다.

    수식 번호가 붙은 텍스트 줄 하나의 bbox만 그대로 쓰면 두 가지 방식으로
    틀어질 수 있다: (1) PyMuPDF가 같은 시각적 한 줄을 여러 line 객체로 쪼개
    번호가 포함된 조각만 잡히거나(수식 앞부분이 잘림), (2) 분수/피스와이즈처럼
    수식이 여러 행에 걸쳐 있는데 번호 자신의 작은 bbox만 잡혀 숫자만 확대되어
    보인다. 두 경우 모두 "번호 붙은 줄과 같은 수식에 속할 만한 이웃 줄"을
    찾아 흡수(absorb)하는 문제로 통일해서 푼다 - 그림/표 서브패널을 묶는
    로직(_PANEL_ABSORB_*)과 같은 반복 흡수 패턴을 재사용한다.
    """
    page_width = page.rect.width
    page_height = page.rect.height
    blocks = _page_dict_blocks(page)

    all_lines = []  # (x0, y0, x1, y1) - 페이지 내 모든 텍스트 줄
    sources: Dict[tuple, tuple] = {}  # 그 줄의 원래 bbox
    line_texts: Dict[tuple, str] = {}  # bbox -> 그 줄의 텍스트 (산문 판별용)
    numbered = {}  # line_bbox -> (number, 번호 앞 텍스트). 겹쳐 찍힌 같은 줄은 하나로 센다.
    column_blocks = []  # _detect_two_column이 기대하는 (x0,y0,x1,y1,text) 블록 목록
    for b in blocks:
        block_text_parts = []
        body_bbox = None  # 번호가 붙은 줄을 제외한 "본문" 줄들의 합집합 bbox
        for ln in b.get("lines", []):
            # 중국과 일본의 논문은 수식과 번호를 전각 글자로 쓰기도 한다: "ｙ＝ａｘ （３）"
            line_text = unicodedata.normalize("NFKC", "".join(span.get("text", "") for span in ln.get("spans", []))).strip()
            if not line_text or not ln.get("bbox"):
                continue
            bbox = _printed_box(page, ln)
            sources[bbox] = tuple(ln["bbox"])
            all_lines.append(bbox)
            line_texts[bbox] = line_text
            block_text_parts.append(line_text)
            m = _EQUATION_LINE_RE.search(line_text)
            if m and m.group(1):
                numbered[bbox] = (m.group(1), line_text[:m.start()])
                continue  # 번호 붙은 줄 자신은 아래 본문 bbox 계산에서 제외
            if body_bbox is None:
                body_bbox = list(bbox)
            else:
                body_bbox[0] = min(body_bbox[0], bbox[0])
                body_bbox[1] = min(body_bbox[1], bbox[1])
                body_bbox[2] = max(body_bbox[2], bbox[2])
                body_bbox[3] = max(body_bbox[3], bbox[3])
        # 2단 레이아웃 판정용 블록 bbox는 번호가 붙은 줄을 제외한 "본문"
        # 부분만으로 계산한다. PyMuPDF 블록 단위에서는 수식 본문+번호가 한
        # 블록으로 합쳐지는데, 번호가 페이지 오른쪽 끝 여백까지 멀리 붙어
        # 있어 블록 bbox 전체를 쓰면 폭이 넓어지고 중심이 오른쪽으로 쏠린다
        # - 페이지 폭의 55~60% 정도면 "wide" 블록 판정(_WIDE_BLOCK_RATIO=0.6)
        # 문턱을 살짝 못 넘어 "right" 컬럼 블록으로 잘못 집계되고, 수식이
        # 많은 페이지에서는 이런 블록만으로 2단 레이아웃 문턱(각 200자)을
        # 넘기면서 실제로는 1단인 논문이 2단으로 오판되는 문제가 실제로
        # 있었다. 번호가 붙은 줄만 있고 본문 줄이 아예 없는 블록(body_bbox
        # 없음)은 열 판정에 기여할 정보가 없으므로 건너뛴다 - 통째로
        # 제외하면 실제 2단 논문에서 그 블록이 속한 컬럼의 글자 수 집계가
        # 너무 줄어 2단 감지 자체가 실패하는 회귀가 있었다(문단 안에서
        # 우연히 줄바꿈이 "(MI)"처럼 괄호로 끝나 오탐지되는 경우, 그 문단의
        # 나머지 줄들은 여전히 진짜 컬럼 신호이기 때문).
        if body_bbox is not None:
            column_blocks.append((body_bbox[0], body_bbox[1], body_bbox[2], body_bbox[3], "".join(block_text_parts)))

    texts = [(ln, line_texts[ln]) for ln in all_lines]
    prose = [ln for ln, text in texts if ln[2] - ln[0] >= page_width * 0.2 and _is_wordy(text)]
    candidates = [
        (bbox, number) for bbox, (number, body) in numbered.items()
        if _is_equation_number(bbox, number, body, texts, [ln[2] for ln in prose])
    ]  # (line_bbox, number)

    # 2단 레이아웃인 페이지에서만 좌/우 컬럼을 구분해 흡수를 제한한다(아래
    # same_column 헬퍼). 1단 레이아웃 논문은 수식 본문이 왼쪽에서 시작해
    # 오른쪽 끝 번호까지 페이지 중앙(page_width/2)을 자연스럽게 넘나들 수
    # 있어 컬럼 구분 자체가 무의미하다 - Equation 22 케이스(원본 버그) 참고.
    # 반대로 진짜 2단 논문에서는 좌/우 컬럼이 같은 줄 그리드를 공유해 같은
    # y좌표에 서로 무관한 텍스트가 놓이는 일이 흔하므로, 컬럼 구분 없이
    # 흡수하면 "(MI)"처럼 수식이 아닌 괄호 약어(로마 숫자 오탐지)가 양쪽
    # 컬럼의 문단 텍스트를 통째로 삼켜버리는 문제가 있었다.
    is_two_column = _detect_two_column(column_blocks, page_width)

    def _in_full_width_text(number: tuple) -> bool:
        """번호 위아래의 가장 가까운 본문 줄이 페이지 중앙을 가로지르는지 본다.
        나란히 놓인 캡션이나 표 때문에 2단으로 본 페이지도 그런 자리는 1단이다."""
        lines = [ln for ln in prose if ln[0] < number[2] and ln[2] > number[0]]
        nearest = sorted((ln for ln in lines if ln[3] <= number[3]), key=lambda ln: ln[3])[-1:]
        nearest += sorted((ln for ln in lines if ln[1] >= number[1]), key=lambda ln: ln[1])[:1]
        spans = [_row_span(ln, all_lines, _COLUMN_MIN_GAP) for ln in nearest]
        return bool(spans) and all(left < page_width * 0.4 and right > page_width * 0.6 for left, right in spans)

    in_column = {bbox for bbox, _ in candidates if is_two_column and not _in_full_width_text(bbox)}

    def _same_column(number: tuple, ln: tuple) -> bool:
        if ln[0] >= number[2]:
            return False
        if number not in in_column:
            return True
        return (ln[0] + ln[2] < page_width) == (number[0] + number[2] < page_width)

    # 여백에 찍힌 줄 번호나 주석, 맨 아래 가운데의 쪽수는 행이 겹치거나 가까워도 수식의 일부가 아니다.
    if prose:
        text_left, text_right = min(ln[0] for ln in prose), max(ln[2] for ln in prose)
        lowest = max(all_lines, key=lambda ln: ln[1] + ln[3])
        all_lines = [ln for ln, text in texts if ln[2] > text_left - _COLUMN_MIN_GAP and not (text.isdigit() and (
            ln[2] <= text_left or ln[0] >= text_right or ln == lowest and abs(ln[0] + ln[2] - text_left - text_right) < 4))]

    # 다른 번호 매겨진 수식 줄 자신은 절대 흡수 대상이 되면 안 된다 - 안 그러면
    # (22)/(23)/(24)처럼 촘촘히 쌓인 서로 다른 수식들이 gap 임계값 안에 들어와
    # 하나로 합쳐져버린다. bbox 좌표값 자체로 동일 줄을 식별해 제외한다(같은
    # get_text("dict") 호출 결과에서 그대로 가져온 값이라 부동소수점 오차
    # 없이 정확히 일치한다).
    candidate_bboxes = {bbox for bbox, _ in candidates}


    # ── 1단계: 같은 행(row) 재구성 ──────────────────────────────────────
    # PyMuPDF가 한 시각적 줄을 여러 line 객체로 쪼갠 경우를 먼저 확정적으로
    # 묶는다. 이 단계를 먼저 끝내야, (22) 자신의 행에 속한 조각들
    # ("u_n = ...", "-2b ...")이 2단계(아래)에서 (23)의 근접-흡수에 잘못
    # 딸려가지 않는다 - 어느 수식의 "행"에 속하는지가 애매하지 않은
    # 유일한 축(세로 겹침)을 먼저 소진시켜, 각 조각이 정확히 한 수식에만
    # 배타적으로 귀속되게 한다.
    row_groups: List[set] = []
    row_rects: List[list] = []
    for cbbox, _ in candidates:
        rect = list(cbbox)
        group = {cbbox}
        for _ in range(_EQ_ABSORB_MAX_ITERATIONS):
            absorbed_any = False
            for ln in all_lines:
                if ln in group or ln in candidate_bboxes:
                    continue
                if not _same_column(cbbox, ln):
                    continue
                # 전체 폭(컬럼 마진-투-마진)에 가까운 줄은 justified 문단
                # 특유의 폭이지 같은 행에서 쪼개진 수식 조각일 수 없다. 이
                # 가드가 없으면, 세로로 유난히 큰 줄(억양 부호·합/적분 기호
                # 렌더링 등) 하나가 먼저 흡수되며 rect 세로 범위가 급격히
                # 커지고, 그 순간 위/아래 문단 줄과도 새로 겹침 비율
                # 임계값을 넘겨버려 다음 반복에서 또 흡수되는 도미노가
                # 실제 논문 PDF에서 재현되었다(문단+섹션 제목까지 통째로
                # 캡처됨).
                if ln[2] - ln[0] >= page_width * _WIDE_BLOCK_RATIO and not _is_formula_row(line_texts[ln]):
                    continue
                if _looks_like_prose(line_texts.get(tuple(ln), "")):
                    continue
                # 페이지 여백(_EQ_PAGE_MARGIN_EXCLUDE) 배제는 여기서는 필요
                # 없다 - 1단계는 세로 겹침 비율로만 판단하는데, 페이지
                # 쪽수(footer)는 수식 본문과 같은 행에 있을 수 없어(항상
                # 아래쪽에 별도로 떨어져 있음) 애초에 겹침 조건을 만족하지
                # 않는다. 여기서 필터를 걸면 수식 자신이 페이지 하단
                # 여백 가까이 있을 때 진짜 같은 행 조각까지 함께 배제되는
                # 회귀가 생긴다 - 아래 2단계에서만 적용한다.
                if _vertical_overlap_ratio(rect, ln) >= _EQ_ABSORB_MIN_VOVERLAP:
                    group.add(ln)
                    rect[0] = min(rect[0], ln[0])
                    rect[1] = min(rect[1], ln[1])
                    rect[2] = max(rect[2], ln[2])
                    rect[3] = max(rect[3], ln[3])
                    absorbed_any = True
            if not absorbed_any:
                break
        row_groups.append(group)
        row_rects.append(rect)

    # 각 후보의 행 재구성은 서로 독립적으로 계산되기 때문에, 억양 부호(¯ 등)가
    # 붙은 글자처럼 줄의 bbox가 유난히 위/아래로 큰 경우 그 줄 하나가 "자기
    # 수식의 번호"와도 겹치고 "바로 아래 다른 수식의 번호"와도 겹쳐 두 수식
    # 모두에 중복으로 흡수될 수 있다(실제 관찰됨 - (22)의 본문 줄이 (23)에도
    # 잘못 흡수됨). 겹치는 줄은 "자기 자신의 원래 후보 줄"과 겹침 비율이 가장
    # 높은 쪽에만 남기고 나머지에서는 제거한 뒤, 줄어든 그룹의 rect를 남은
    # 구성원만으로 다시 계산한다.
    line_owner_indices: Dict[tuple, List[int]] = {}
    for idx, group in enumerate(row_groups):
        for ln in group:
            line_owner_indices.setdefault(ln, []).append(idx)

    shrunk_indices = set()
    for ln, owner_indices in line_owner_indices.items():
        if len(owner_indices) <= 1:
            continue
        best_idx = max(owner_indices, key=lambda i: _vertical_overlap_ratio(candidates[i][0], ln))
        for i in owner_indices:
            if i != best_idx:
                row_groups[i].discard(ln)
                shrunk_indices.add(i)

    for idx in shrunk_indices:
        group = row_groups[idx]
        row_rects[idx] = [
            min(g[0] for g in group), min(g[1] for g in group),
            max(g[2] for g in group), max(g[3] for g in group),
        ]

    # ── 2단계: 여러 행에 걸친 수식(분수/피스와이즈 등) 흡수 ───────────────
    # 세로로 아주 가깝고 문단 줄만큼 넓지 않은 이웃 줄을 추가로 흡수하되,
    # 다른 수식의 행(1단계에서 이미 확정된 row_groups)에 속한 줄은 절대
    # 건드리지 않는다 - 안 그러면 촘촘히 쌓인 서로 다른 수식끼리 다리처럼
    # 이어붙는 문제가 생긴다.
    claims = []
    for idx, (cbbox, number) in enumerate(candidates):
        own_group = set(row_groups[idx])
        other_groups_union = set().union(*(g for i, g in enumerate(row_groups) if i != idx)) if len(row_groups) > 1 else set()
        rect = list(row_rects[idx])
        remaining = [
            list(ln) for ln in all_lines
            if ln not in own_group and ln not in other_groups_union and ln not in candidate_bboxes
            and _same_column(cbbox, ln)
        ]
        # 문단 본문 줄의 전형적인 폭 추정치 - 반드시 이 수식과 같은 컬럼(2단
        # 레이아웃이면 좌/우 중 한쪽, 1단이면 페이지 전체)에서 관찰된 "진짜
        # 한 컬럼 안에 들어가는" 줄들 중 가장 넓은 것을 기준으로 삼아야 한다.
        # Figure/Table 캡션처럼 두 컬럼을 가로질러 페이지 폭 대부분을 차지하는
        # 줄(_WIDE_BLOCK_RATIO 이상)은 _same_column 판정이 중심점 하나로만
        # 좌/우를 가르다 보니 우연히 "같은 컬럼"으로 분류될 수 있는데, 이런
        # wide 줄을 기준으로 삼으면 임계값이 페이지 폭 절반 가까이까지
        # 커져버려 문단의 온전한 줄까지 전부 "수식만큼 좁다"고 잘못 판단해
        # 흡수해버린다(실제 관찰된 회귀 - Figure 캡션 때문에 문단 전체가
        # 수식 크롭에 딸려 들어감).
        column_widths = [
            ln[2] - ln[0] for ln in remaining
            if ln[2] - ln[0] < page_width * _WIDE_BLOCK_RATIO
        ]
        column_width_estimate = max(column_widths) if column_widths else page_width

        for _ in range(_EQ_ABSORB_MAX_ITERATIONS):
            if not remaining:
                break
            absorbed_any = False
            still_remaining = []
            for ln in remaining:
                # 폭이 좁아 아래 width 가드는 통과하지만("The process can be
                # expressed as" 같은 짧은 도입/설명 문장) 명백히 산문인 줄은
                # 수식 구성 요소가 아니므로 제외한다. 실제 논문 PDF에서
                # 수식 직전/직후의 짧은 문장이 gap·width 조건을 모두
                # 통과해 거의 항상 흡수되는 문제를 막는다.
                if _looks_like_prose(line_texts.get(tuple(ln), "")):
                    still_remaining.append(ln)
                    continue
                # 페이지 상/하단 여백(running header/footer 영역)에 걸친
                # 줄은 폭이 좁아 width 가드를 쉽게 통과하고, 수식이 페이지
                # 가장자리 가까이 있으면 gap도 작아 그대로 흡수되기 쉽다
                # (페이지 하단 쪽수가 수식 바로 아래에 함께 캡처되는 문제가
                # 실제 논문 PDF에서 재현됨).
                if ln[1] < _EQ_PAGE_MARGIN_EXCLUDE or ln[3] > page_height - _EQ_PAGE_MARGIN_EXCLUDE:
                    still_remaining.append(ln)
                    continue
                merged_x0 = min(rect[0], ln[0])
                merged_x1 = max(rect[2], ln[2])
                merged_y0 = min(rect[1], ln[1])
                merged_y1 = max(rect[3], ln[3])
                if (
                    merged_x1 - merged_x0 > page_width * _EQ_ABSORB_MAX_TOTAL_WIDTH_RATIO
                    or merged_y1 - merged_y0 > _EQ_ABSORB_MAX_TOTAL_HEIGHT
                ):
                    still_remaining.append(ln)
                    continue

                v_gap = _vertical_gap(rect, ln)
                h_gap = _horizontal_gap(rect, ln)
                width = ln[2] - ln[0]
                # v_gap < 0은 이미 겹친다는 뜻(1단계 겹침 비율 임계값에는 못
                # 미쳤지만 어느 정도 겹치는 경우 포함) - "붙어 있다"는 점에서
                # 작은 양(+) 간격보다 오히려 더 가까우므로 그대로 통과시킨다.
                # 번호만 따로 있는 줄(수식이 넓거나 여러 행일 때)은 수식까지의 가로 거리를 알려 주지 않는다.
                same_construct = (
                    v_gap <= _EQ_ABSORB_MAX_GAP
                    and (h_gap <= _EQ_ABSORB_MAX_HGAP or own_group == {cbbox})
                    and (width <= column_width_estimate * _EQ_ABSORB_MAX_WIDTH_RATIO
                         or _is_formula_row(line_texts[tuple(ln)]))
                )
                if same_construct:
                    own_group.add(tuple(ln))
                    rect[0] = merged_x0
                    rect[1] = merged_y0
                    rect[2] = merged_x1
                    rect[3] = merged_y1
                    absorbed_any = True
                else:
                    still_remaining.append(ln)
            remaining = still_remaining
            if not absorbed_any:
                break

        column = [ln for ln in all_lines if ln not in other_groups_union and _same_column(cbbox, ln)]
        claims.append(_formula_lines(cbbox, own_group, column, line_texts, [ln[0] for ln in prose]))

    # What stands between two formulas, such as the limit of a sum, belongs to the nearer row. TeX prints the number
    # of a wide formula on a line of its own below it.
    rows = {number: {ln for ln in lines if ln != number and _vertical_overlap_ratio(number, ln) >= _EQ_ABSORB_MIN_VOVERLAP} or {
        ln for ln in lines if 0 < number[1] - (ln[1] + ln[3]) / 2 < 2.5 * (number[3] - number[1])} or {number}
        for (number, _), lines in zip(candidates, claims)}

    def distance(ln: tuple, number: tuple) -> float:
        box = _union_box(rows[number])
        return max(box[1] - ln[3], ln[1] - box[3])  # negative inside the row

    nearest = {}
    for (cbbox, _), lines in zip(candidates, claims):
        for ln in lines:
            if ln not in nearest or distance(ln, cbbox) < distance(ln, nearest[ln]):
                nearest[ln] = cbbox
    equations = []
    for (cbbox, number), lines in zip(candidates, claims):
        lines = [ln for ln in lines if nearest[ln] == cbbox]
        equations.append({"label": _equation_label(f"({number})"), "bbox": _union_box(lines), "lines": [sources[ln] for ln in lines]})
    return equations


def _union_box(boxes: Sequence[Sequence[float]]) -> List[float]:
    return [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]


# Words of a sentence, not those that formulas have, such as the name of a function.
_SENTENCE_WORD_RE = re.compile(r"\b(?!(?:where|with|otherwise|else|then|softmax|argmax|argmin|tanh|sigmoid)\b)[A-Za-z][a-z]{3,}\b(?!\()")
_ALGORITHM_LINE_RE = re.compile(r"\s*\d{1,3}:\s")


def _find_formula_pieces(page: "fitz.Page", numbered: List[Dict[str, Any]], figure_rects: List[list]) -> List[Dict[str, Any]]:
    """The formulas without a number that PDF text blocks tear at every fraction, sum and tall bracket."""
    taken = {line for formula in numbered for line in formula["lines"]}
    away = figure_rects + visible_pictures(page)
    formulas: List[Dict[str, Any]] = []
    for block in _page_dict_blocks(page):
        lines = block.get("lines", [])
        text = " ".join(map(line_text, lines))
        letters = len(re.sub(r"\s", "", text))
        if (not letters or any(tuple(line["bbox"]) in taken or line["dir"][0] < .99 for line in lines)
                or _CJK_LETTER_RE.search(text) or _SENTENCE_WORD_RE.search(text) or _ALGORITHM_LINE_RE.match(text)
                or sum(map(len, re.findall(r"[A-Za-z]{3,}", text))) > .35 * letters
                or _rect_mostly_inside_any(*block["bbox"], away)):
            continue
        formula = {"bbox": list(block["bbox"]), "lines": [tuple(line["bbox"]) for line in lines], "text": text, "blocks": 1,
                   "size": max(span["size"] for line in lines for span in line["spans"])}
        # Side by side on one row. A piece can be close to several others.
        while near := next((other for other in formulas if _vertical_overlap_ratio(other["bbox"], formula["bbox"]) > _EQ_ABSORB_MIN_VOVERLAP and
                            _horizontal_gap(other["bbox"], formula["bbox"]) < 1.5 * max(other["size"], formula["size"])), None):
            formulas.remove(near)
            formula = {"bbox": _union_box([near["bbox"], formula["bbox"]]), "lines": near["lines"] + formula["lines"],
                       "text": f"{near['text']} {formula['text']}", "blocks": near["blocks"] + formula["blocks"],
                       "size": max(near["size"], formula["size"])}
        formulas.append(formula)
    # The ticks of an axis can hold signs, too, but no letters. A table has "7.7 ± 0.2".
    return [formula for formula in formulas if formula["blocks"] > 1 and _MATH_OPERATOR_RE.search(formula["text"].replace("±", ""))
            and re.search(r"[^\W\d_]", formula["text"])]


def _formulas_apart(blocks: List[dict], formulas: List[Dict[str, Any]]) -> List[dict]:
    """Give each numbered formula a block of its own, with its lines in the order they are printed.

    PDF text blocks tear a formula at every fraction and sum, or join it to the prose around it."""
    def part(lines: List[dict], **extra) -> dict:
        return {"lines": lines, "bbox": _union_box([ln["bbox"] for ln in lines]), **extra}

    owner = {ln: index for index, formula in enumerate(formulas) for ln in formula["lines"]}
    result, pieces = [], [[] for _ in formulas]
    for block in blocks:
        lines = block.get("lines", [])
        if not any(tuple(ln["bbox"]) in owner for ln in lines):
            result.append(block)
            continue
        for index, run in itertools.groupby(lines, key=lambda ln: owner.get(tuple(ln["bbox"]))):
            if index is None:
                result.append(part(list(run)))
            else:
                pieces[index].append((block["number"], list(run)))
    return result + [part([ln for _, run in sorted(piece, key=lambda p: p[0]) for ln in run], role="equation", bbox=formula["bbox"])
                     for formula, piece in zip(formulas, pieces) if piece]


def _vertical_gap(a: list, b: list) -> float:
    """두 사각형의 세로 간격을 반환한다. 겹치면 -1."""
    if a[3] <= b[1]:
        return b[1] - a[3]
    if b[3] <= a[1]:
        return a[1] - b[3]
    return -1.0


def _horizontal_overlap_ratio(a: list, b: list) -> float:
    """더 좁은 쪽 폭을 기준으로 한 가로 겹침 비율(0~1)."""
    inter = min(a[2], b[2]) - max(a[0], b[0])
    if inter <= 0:
        return 0.0
    narrower_width = min(a[2] - a[0], b[2] - b[0])
    return inter / narrower_width if narrower_width > 0 else 0.0


# 라벨(캡션)에 매칭되지 못한 인접 사각형을 흡수할 때 허용하는 최대 세로 간격.
# "(a) DeiT.", "(b) TimeSformer." 처럼 여러 행(row)의 서브패널로 구성된 큰
# 그림은 캡션과 맨 아래 패널까지의 거리는 멀어도(캡션 매칭용 40pt를 훌쩍
# 넘음), 패널들 자기들끼리는 촘촘히 붙어 있으므로 이 값은 캡션 매칭
# 임계값(40pt)과 동일하게 맞춘다.
_PANEL_ABSORB_MAX_GAP = 40.0
_PANEL_ABSORB_MIN_OVERLAP = 0.5
_PANEL_ABSORB_MAX_SIDE_GAP = 12.0  # 2단 논문의 단 사이 여백(보통 18pt 이상)보다 좁다


def _has_caption_between(y0: float, y1: float, captions: List[Dict[str, Any]]) -> bool:
    """두 y좌표 사이에 캡션 줄(예: "TABLE III")의 중심이 있는지 확인합니다. 있으면 그림과 표의 경계입니다."""
    for cap in captions:
        cy0, cy1 = cap["bbox"][1], cap["bbox"][3]
        if y0 < (cy0 + cy1) / 2 < y1:
            return True
    return False


def page_tables(page: "fitz.Page", pdf_path: str, drawings: list) -> List[list]:
    """The boxes of the tables on a page: those with a grid, and those between level rules beside a table caption.

    An abstract or an algorithm often stands between rules, too."""
    boxes, captions = page_table_bboxes(page, pdf_path), _find_page_captions(page)
    if any(caption["label"].startswith("Table") for caption in captions):
        drawn = [*(d["rect"] for d in drawings), *visible_pictures(page)]
        height = (page.rect * page.derotation_matrix).height
        for box in ruled_tables(drawn, captions, _text_lines(page), height):
            gap, label = min(((_vertical_gap(box, caption["bbox"]), caption["label"]) for caption in captions
                              if _horizontal_overlap_ratio(box, caption["bbox"]) > 0), default=(math.inf, ""))
            if gap <= _CAPTION_MAX_GAP and label.startswith("Table"):
                boxes.append(box)
    return merge_bboxes(boxes, threshold=0)


def upright_page(doc, index: int):
    """Return page ``index`` in its displayed orientation, plus documents to close.

    PyMuPDF reports text, images and drawings of a rotated page in unrotated
    coordinates while ``page.rect`` is already rotated, so every region of such
    a page would land in the wrong place. A rotated page is redrawn once,
    upright; other pages are returned untouched.
    """
    page = readable(doc[index])
    if not page.rotation:
        return page, ()
    single = fitz.open()
    single.insert_pdf(doc, from_page=index, to_page=index)
    single[0].set_rotation(0)
    upright = fitz.open()
    target = upright.new_page(width=page.rect.width, height=page.rect.height)
    target.show_pdf_page(target.rect, single, 0, rotate=-page.rotation)
    return target, (upright, single)


_ALGORITHM_RE = re.compile(r"\s*(?:algorithm|알고리즘|算法|アルゴリズム)\s*\d", re.IGNORECASE)


def _is_running_text(rect: list, blocks: List[dict]) -> bool:
    """Whether level rules mark off a title, an abstract or references, not a table. An algorithm is a region like a figure."""
    x0, y0, x1, y1 = rect
    covered = sum(max(0.0, min(x1, row[2]) - max(x0, row[0])) * max(0.0, min(y1, row[3]) - max(y0, row[1]))
                  for row in prose_rows(blocks))
    return covered >= .2 * (x1 - x0) * (y1 - y0) and not _is_algorithm(rect, blocks)


def _is_algorithm(rect: list, blocks: List[dict]) -> bool:
    return any(_ALGORITHM_RE.match("".join(span["text"] for span in line["spans"])) and _rect_mostly_inside_any(*line["bbox"], [rect])
               for block in blocks for line in block.get("lines", []))


def _is_side_panel(rect: list, u: list, caption: Optional[tuple]) -> bool:
    """캡션과 직접 매칭되지 않은 u가 캡션이 있는 rect와 같은 행의 패널인지 확인합니다.

    패널 제목이 길어 캡션까지 40pt가 넘으면 캡션이 u 아래까지 걸쳐 있는지로 알 수 있다. 캡션을
    두 단으로 인쇄하는 학술지는 첫 단이 오른쪽 패널에 닿지 않으므로, 바짝 붙어 있거나 아래
    끝이 나란한지를 본다."""
    if _vertical_overlap_ratio(rect, u) < _PANEL_ABSORB_MIN_OVERLAP:
        return False
    gap = _horizontal_gap(rect, u)
    return (
        gap <= _PANEL_ABSORB_MAX_SIDE_GAP
        or (gap <= _PANEL_ABSORB_MAX_GAP and abs(rect[3] - u[3]) <= 3)
        or (caption is not None and _horizontal_overlap_ratio(caption, u) >= _PANEL_ABSORB_MIN_OVERLAP)
    )


def _group_rects_by_caption(
    rects: List[list], captions: List[Dict[str, Any]], *, table_caption_below: bool,
    figure_caption_above: bool = False, engine_labels: Optional[Dict[tuple, tuple]] = None,
    lines: Sequence[tuple] = (),
) -> "tuple[Dict[str, Dict[str, Any]], List[list]]":
    """그림/표 사각형을 캡션별로 묶어 ({라벨: {"rect", "text"}}, 캡션을 못 찾은 사각형)을 돌려준다.

    engine_labels는 레이아웃 모델이 사각형에 붙인 (라벨, 캡션)이다. PDF 텍스트에서 가까운
    캡션을 못 찾은 사각형(스캔본, 옆에 놓인 캡션 등)에만 쓴다. lines는 페이지의 텍스트 줄
    좌표로, 그림과 캡션 사이의 "(a) ..." 패널 제목까지 그림에 넣을 때 쓴다."""
    # 4. 캡션 매칭 - 그림이 여러 서브플롯(sub-panel)으로 나뉘어 그려진
    # 경우(예: "왼쪽/오른쪽" 두 그래프로 구성된 Figure), 각 서브플롯이
    # 독립된 사각형으로 감지되어 같은 캡션 하나에 개별적으로 매칭될 수
    # 있다. 이걸 그대로 각각 별도 항목으로 내보내면 프론트엔드가 그중
    # 하나만 골라 써서(예: 왼쪽 패널만 보이고 오른쪽이 통째로 잘려나감)
    # 오버레이가 실제 그림 전체를 담지 못하는 문제가 있었다. 따라서 같은
    # 라벨로 매칭된 사각형들은 최종적으로 하나의 bbox로 합친다.
    label_groups: Dict[str, Dict[str, Any]] = {}
    unlabeled_rects = []

    for r in rects:
        # 캡션 매칭은 패딩을 적용하기 전 원본 사각형 기준으로 수행 (더 정확한 인접도 판단)
        match = _match_caption_for_rect(r, captions, table_caption_below, figure_caption_above)

        # 벡터 다이어그램 등에서 감지된 사각형이 실제 그림 내용보다 아래/위로
        # 더 뻗어 있어 캡션 줄과 겹쳤던 경우, 캡션 경계에서 잘라내 크롭이
        # 캡션 텍스트까지 침범하지 않도록 한다.
        rect_y0, rect_y1 = r[1], r[3]
        if match.get("clip_y1") is not None:
            rect_y1 = min(rect_y1, match["clip_y1"])
        if match.get("clip_y0") is not None:
            rect_y0 = max(rect_y0, match["clip_y0"])
        clipped = [r[0], rect_y0, r[2], rect_y1]

        label = match["label"]
        if not label:
            unlabeled_rects.append(clipped)
            continue
        if label in label_groups:
            g = label_groups[label]["rect"]
            g[0] = min(g[0], clipped[0])
            g[1] = min(g[1], clipped[1])
            g[2] = max(g[2], clipped[2])
            g[3] = max(g[3], clipped[3])
        else:
            label_groups[label] = {"rect": clipped, "text": match["text"]}

    engine_groups: Dict[str, Dict[str, Any]] = {}
    for u in list(unlabeled_rects):
        label, text = (engine_labels or {}).get(tuple(u), (None, None))
        if label and label not in label_groups:
            g = engine_groups.setdefault(label, {"rect": list(u), "text": text})
            g["rect"][:] = [*map(min, g["rect"][:2], u[:2]), *map(max, g["rect"][2:], u[2:])]
            unlabeled_rects.remove(u)
    label_groups.update(engine_groups)

    # 4-1. 캡션과 멀리 떨어져 있어(예: 여러 행(row)의 서브패널로 구성된 큰
    # 그림에서 맨 윗 패널) 라벨 매칭에는 실패했지만, 이미 라벨이 붙은
    # 사각형과 촘촘히 붙어 있는(세로 간격이 작고 가로로 많이 겹치는)
    # 미매칭 사각형은 같은 그림의 일부로 보고 흡수한다. 한 번 흡수하면
    # 그룹의 bbox가 커져 다음 패널과도 새로 인접할 수 있으므로 더 이상
    # 흡수할 것이 없을 때까지 반복한다.
    #
    # Table 흡수는 "위쪽"만 허용한다 - 예를 들어 여러 개의 작은 서브테이블로
    # 구성된 ablation 표(예: "(a) Structure design", "(b) Tube size" 등을
    # 하나의 "Table 4" 캡션이 맨 아래에서 묶는 경우)는 캡션과 가장 가까운
    # 서브테이블만 라벨이 매칭되고, 캡션에서 먼 위쪽 서브테이블은 라벨 없이
    # 남는다. 이런 경우 라벨이 붙은 뭉치 바로 위에 촘촘히 붙어 있는 미매칭
    # 사각형은 같은 표의 일부로 보고 흡수해도 안전하다.
    #
    # 반대로 "아래쪽" 흡수는 절대 허용하면 안 된다 - 페이지 폭 전체를
    # 차지하는 표(Table III 등) 바로 아래 40pt 이내에 있는, 전혀 무관한
    # 다른 표/그림(예: 옆 칸에 나란히 놓인 Table IV의 차트)까지 "가로로
    # 많이 겹친다"는 이유로 잘못 흡수해버리는 문제가 있었다 - 겹침 비율이
    # 더 좁은 쪽(흡수 대상) 폭 기준이라, 폭이 넓은 표는 그 아래 있는
    # 어떤 좁은 요소와도 쉽게 "많이 겹치는" 것으로 계산되기 때문이다.
    # Figure는 기존과 동일하게 위/아래 양방향 모두 허용한다. 사이에 다른 캡션이 있으면 그 지점이
    # 그림의 경계이므로 흡수하지 않는다. 옆 패널은 _is_side_panel로 따로 판단한다.
    caption_boxes = {cap["label"]: cap["bbox"] for cap in reversed(captions)}
    changed = True
    while changed and unlabeled_rects:
        changed = False
        still_unlabeled = []
        for u in unlabeled_rects:
            absorbed = False
            for label, g in label_groups.items():
                rect = g["rect"]
                if label.startswith("Table") and u[3] > rect[1]:
                    continue
                gap = _vertical_gap(rect, u)
                if gap < 0:
                    if not _is_side_panel(rect, u, caption_boxes.get(label)):
                        continue
                elif (
                    gap > _PANEL_ABSORB_MAX_GAP
                    or _horizontal_overlap_ratio(rect, u) < _PANEL_ABSORB_MIN_OVERLAP
                    or _has_caption_between(
                        min(rect[3], u[3]), max(rect[1], u[1]),
                        [cap for cap in captions if _horizontal_overlap_ratio(cap["bbox"], u) > 0])
                ):
                    continue
                rect[0] = min(rect[0], u[0])
                rect[1] = min(rect[1], u[1])
                rect[2] = max(rect[2], u[2])
                rect[3] = max(rect[3], u[3])
                absorbed = True
                changed = True
                break
            if not absorbed:
                still_unlabeled.append(u)
        unlabeled_rects = still_unlabeled

    # 4-2. 여백은 캡션에서 끝난다. 아래 캡션과의 사이에 있는 줄은 "(a) ..." 같은 패널 제목이나 표의 주석이다.
    for label, g in label_groups.items():
        rect, caption = g["rect"], caption_boxes.get(label)
        if caption and caption[3] <= rect[1]:
            g["caption_bottom"] = caption[3]
        if not caption or caption[1] < rect[3]:
            continue
        g["caption_top"] = caption[1]
        titles = [ln for ln in lines if rect[3] - 2 <= ln[1] and ln[3] <= caption[1] + 2
                  and _horizontal_overlap_ratio(rect, ln) >= _PANEL_ABSORB_MIN_OVERLAP]
        if titles:
            rect[3] = max(rect[3], min(max(ln[3] for ln in titles) + 2, caption[1]))
    return label_groups, unlabeled_rects


def _find_page_visuals(page: "fitz.Page", drawings: List[dict], captions: List[Dict[str, Any]], tables: List[list]) -> tuple:
    """The boxes of the pictures, tables and drawings of a page, of those too small to be a figure without a caption, of
    those that hold mere text, and of the pieces outside of them all, each with whether it is a picture."""
    # 1. 래스터 이미지(Raster Images) 좌표 수집
    pictures = visible_pictures(page)
    # 2-1. 내장 테이블 Finder가 찾은 표
    raw_rects = [list(box) for box in [*pictures, *tables] if box[2] - box[0] >= 15 and box[3] - box[1] >= 15]

    # 2-2. 가로 구분선(booktabs 등) 사이의 테이블
    drawn = [*(d["rect"] for d in drawings), *pictures]
    ruled = ruled_tables(drawn, captions, _text_lines(page), page.rect.height)

    # 2-3. 벡터 그래픽으로 그려진 다이어그램/차트 감지. 아키텍처 다이어그램처럼
    # 래스터 이미지가 아니라 선/도형(벡터 패스)만으로 그려진 그림은
    # visible_pictures()로 잡히지 않아 이전 단계들을 모두 건너뛴다.
    vector_rects = _find_vector_figure_rects(page, drawings=drawings, min_size=_FIGURE_PANEL_MIN_SIZE)
    panels = [r for r in vector_rects if min(r[2] - r[0], r[3] - r[1]) < _VECTOR_FIGURE_MIN_SIZE]
    raw_rects.extend(r for r in vector_rects if r not in panels)

    # 3. 바운딩 박스 그룹화 (인접 임계값을 4.0포인트로 대폭 좁혀서 과도하게 커지는 현상 방지)
    merged_rects = merge_bboxes(raw_rects + ruled, threshold=4.0)
    # Text between level rules is a table only if a caption says so.
    passages = [r for r in merged_rects if not _rect_mostly_inside_any(*r, raw_rects)
                and _is_running_text(r, _page_dict_blocks(page))]
    # Shaded cells belong to their table, a legend to the picture it lies in.
    panels = [r for r in panels if not _rect_mostly_inside_any(*r, merged_rects)]
    pieces = [(tuple(box), at >= len(drawings)) for at, box in enumerate(drawn) if not any(
        r[0] <= box[0] and r[1] <= box[1] and box[2] <= r[2] and box[3] <= r[3] for r in merged_rects)]
    return merged_rects, panels, passages, pieces


def _group_with_labels(rects: List[list], panels: List[list], captions: List[Dict[str, Any]], lines: Sequence[tuple],
                       around: tuple, sides: Dict[str, bool]) -> tuple:
    """_group_rects_by_caption() with the labels around each figure, which `around` holds as surroundings() and
    _find_page_visuals() return them."""
    labels, walls, pieces = around
    options = {**sides, "lines": lines}
    groups, unlabeled = _group_rects_by_caption(rects + panels, captions, **options)

    def grow(boxes):
        return with_labels(boxes, labels, walls + [g["rect"] for g in groups.values()],
                           pieces + [(rect, True) for rect in unlabeled])

    def add_labels(names):
        for name, rect in zip(names, grow([groups[name]["rect"] for name in names])):
            groups[name]["rect"] = rect

    add_labels([name for name in groups if name.startswith("Figure")])
    if unlabeled and any(caption["label"].startswith("Figure") and caption["label"] not in groups for caption in captions):
        # The labels below a figure can keep it far from its caption.
        found, _ = _group_rects_by_caption(grow(unlabeled), captions, **options)
        found = {name: g for name, g in found.items() if name.startswith("Figure") and name not in groups}
        groups.update(found)
        add_labels(list(found))
    frames = [g["rect"] for name, g in groups.items() if name.startswith("Figure")]
    unlabeled = [rect for rect in unlabeled if not _rect_mostly_inside_any(*rect, frames)]
    # A single caption can stand on the other side than the rest of them.
    missing = [caption for caption in captions if caption["label"] not in groups]
    found, unlabeled = _group_rects_by_caption(
        unlabeled, missing, lines=lines, **{side: not value for side, value in sides.items()})
    return {**groups, **found}, unlabeled


def _find_figure_labels(page: "fitz.Page", drawings: List[dict], formulas: List[Dict[str, Any]],
                        figure_rects: List[list]) -> set:
    """The boxes of the lines that label a figure around its drawings (figure_rects) or on its pictures."""
    captions, name = _find_page_captions(page), page.parent.name
    if not any(caption["label"].startswith("Figure") for caption in captions):
        return set()
    tables = page_table_bboxes(page, name) if name else find_table_boxes(page)
    rects, panels, _, pieces = _find_page_visuals(page, drawings, captions, tables)
    labels, walls = surroundings(_page_dict_blocks(page), [item["bbox"] for item in captions + formulas])
    groups, _ = _group_with_labels(rects, panels, captions, _text_lines(page), (labels, walls, pieces),
                                   _caption_sides([(captions, rects)]))
    frames = [g["rect"] for label, g in groups.items() if label.startswith("Figure")]
    others = figure_rects + [rect for rect in rects if _is_algorithm(rect, _page_dict_blocks(page))]
    return {box for box, *_ in labels if _rect_mostly_inside_any(*box, frames) and not _rect_mostly_inside_any(*box, others)}


def _labels_apart(blocks: List[dict], labels: set) -> "tuple[List[dict], List[dict]]":
    """Take the labels of the figures out of the paragraphs of a page."""
    rest, apart = [], []
    for block in blocks:
        own, others = [], []
        for line in block.get("lines", []):
            (own if tuple(line["bbox"]) in labels else others).append(line)
        if own:
            apart.append({"lines": own, "bbox": _union_box([ln["bbox"] for ln in own]), "role": "figure"})
            block = {**block, "lines": others, "bbox": _union_box([ln["bbox"] for ln in others or own])}
        if others or not own:
            rest.append(block)
    return rest, apart


def _label_engine_regions(pdf_path: str, regions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Name the boxes of a layout model after the captions and numbers printed next to them.

    Marker and MinerU return every panel of a figure as its own picture and sometimes pair a
    body with its neighbour's caption. The PDF text says where each caption stands, so it
    decides; the model's own label is kept where the PDF has no caption to offer."""
    by_page: Dict[int, List[Dict[str, Any]]] = {}
    for region in regions:
        by_page.setdefault(region["page"], []).append(region)
    pages = []
    with fitz.open(pdf_path) as doc:
        for number, items in by_page.items():
            page, copies = upright_page(doc, number - 1)
            scale = (page.rect.width / 100, page.rect.height / 100)
            visuals, equations = {}, []
            for item in items:
                x0, y0 = item["left"] * scale[0], item["top"] * scale[1]
                rect = (x0, y0, x0 + item["width"] * scale[0], y0 + item["height"] * scale[1])
                if item.pop("_equation"):
                    equations.append((rect, item))
                else:
                    visuals[rect] = (item["label"], item["caption"])
            # A panel inside a bigger picture is that picture.
            kept: List[tuple] = []
            for rect in sorted(visuals, key=lambda r: (r[0] - r[2]) * (r[3] - r[1])):
                outer = next((r for r in kept if _rect_mostly_inside_any(*rect, [r])), None)
                if outer is None or visuals[rect][0] not in (None, visuals[outer][0]):
                    kept.append(rect)
            rects = [rect for rect in visuals if rect in kept]
            printed = _find_page_equations(page) if any(not item["label"] for _, item in equations) else []
            pages.append((number, scale, visuals, rects, equations, printed, _find_page_captions(page),
                          [ln["bbox"] for block in _page_dict_blocks(page) for ln in block.get("lines", [])]))
            for copy in copies:
                copy.close()

    sides = _caption_sides([(captions, rects) for *_, rects, _, _, captions, _ in pages])
    result = []
    for number, scale, visuals, rects, equations, printed, captions, lines in pages:
        groups, unnamed = _group_rects_by_caption(rects, captions, engine_labels=visuals, lines=lines, **sides)
        engine_captions = dict(visuals.values())
        for label, rect, text in [*((label, g["rect"], g["text"]) for label, g in groups.items()),
                                  *((None, rect, None) for rect in unnamed)]:
            result.append({
                "page": number, "left": rect[0] / scale[0], "top": rect[1] / scale[1],
                "width": (rect[2] - rect[0]) / scale[0], "height": (rect[3] - rect[1]) / scale[1],
                "label": label, "caption": label and (engine_captions.get(label) or text),
            })
        for equation in printed:
            overlaps = [(fitz.Rect(rect).intersect(equation["bbox"]).get_area(), item)
                        for rect, item in equations if not item["label"]]
            area, item = max(overlaps, key=lambda entry: entry[0], default=(0, None))
            if area > 0 and all(other["label"] != equation["label"] for _, other in equations):
                item["label"] = equation["label"]
        result.extend(item for _, item in equations)
    return result


def relabel_saved_regions(
    pdf_path: str, regions: List[Dict[str, Any]], pages: Optional[List[Dict[str, Any]]]
) -> List[Dict[str, Any]]:
    """Apply the current label rules to a Marker/MinerU result without running the model again.

    The saved pages still hold what the model read: the text of each equation and caption and,
    for Marker, the picture inside each group."""
    blocks: Dict[int, List[tuple]] = {}
    for page in pages or []:
        for block in page.get("blocks") or []:
            box = block.get("parser_bbox") or block.get("bbox")
            if box and block.get("coordinate_space") != "unrotated-top-left":  # added by PyMuPDF
                blocks.setdefault(page["page_num"], []).append((box, block))
    fresh = []
    for region in regions:
        left, top = region["left"] * 10, region["top"] * 10
        right, bottom = left + region["width"] * 10, top + region["height"] * 10
        near = blocks.get(region["page"], [])
        text = next((block["text"] for box, block in near
                     if (block.get("role") == "equation" or block["text"].startswith("$$"))
                     and all(abs(a - b) < 2 for a, b in zip(box, (left, top, right, bottom)))), None)
        label = region["label"]
        if text is not None or not near or (label or "").startswith("Equation"):
            fresh.append({**region, "label": label or _equation_label(re.sub(r"[*$]+", "", text or "").strip()),
                          "_equation": True})
            continue
        bodies = [box for box, block in near if block.get("role") in ("figure", "table") and block.get("type") == 0
                  and left <= (box[0] + box[2]) / 2 <= right and top <= (box[1] + box[3]) / 2 <= bottom]
        caption = region["caption"]
        if caption and len(caption) == 600:  # the limit when these results were saved
            caption = next((block["text"][:2000] for _, block in near if block["text"].startswith(caption)), caption)
        for x0, y0, x1, y1 in bodies or [(left, top, right, bottom)]:
            fresh.append({**region, "left": x0 / 10, "top": y0 / 10, "width": (x1 - x0) / 10,
                          "height": (y1 - y0) / 10, "caption": caption, "_equation": False})
    return _label_engine_regions(pdf_path, fresh)


def extract_pdf_images(
    pdf_path: str,
    engine: Optional[str] = None,
    page_numbers: Optional[Sequence[int]] = None,
) -> List[Dict[str, Any]]:
    """
    PDF의 각 페이지에서 실제 그림/이미지(Figure) 및 테이블(Table)의 영역 정보를 추출합니다.
    선택된 파서 엔진(pymupdf, pdfplumber, marker, mineru)에 맞춰 유연하게 영역 정보를 수집합니다.
    page_numbers(1-based)가 지정되면 pymupdf/pdfplumber에서 해당 페이지만 선택적으로 추출합니다.
    """
    if engine is None:
        try:
            from config import get_pdf_parser_engine
            engine = get_pdf_parser_engine()
        except Exception:
            engine = "pymupdf"

    engine = (engine or "pymupdf").lower().strip()

    # marker/mineru는 자체 레이아웃 모델이 이미 figure/table/equation 영역과
    # (그룹인 경우) 캡션까지 감지해준다 - pymupdf 휴리스틱을 돌릴 필요가 없고,
    # 오히려 marker/mineru가 인식한 실제 텍스트 순서/구조와 무관한 별개의 좌표계라
    # 섞어 쓰면 안 된다. 실패하면 호출자에게 오류를 전달한다.
    if engine == "marker":
        try:
            images_data = []
            for idx, page_json in enumerate(_marker_json_pages(pdf_path)[0]):
                for region in _marker_page_regions(page_json):
                    images_data.append({"page": idx + 1, **region})
            return _label_engine_regions(pdf_path, images_data)
        except Exception as e:
            raise RuntimeError(f"Marker 레이아웃 추출 실패: {e}") from e
    elif engine == "mineru":
        try:
            content_list = _run_mineru(pdf_path)
            regions_by_page = _mineru_page_regions(content_list)
            images_data = []
            for page_idx, regions in regions_by_page.items():
                for region in regions:
                    images_data.append({"page": page_idx + 1, **region})
            return _label_engine_regions(pdf_path, images_data)
        except Exception as e:
            raise RuntimeError(f"MinerU 레이아웃 추출 실패: {e}") from e

    doc = fitz.open(pdf_path)
    try:
        return _extract_pdf_images_from_doc(doc, pdf_path, engine, page_numbers=page_numbers)
    finally:
        doc.close()


def _extract_pdf_images_from_doc(
    doc,
    pdf_path: str,
    engine: str,
    page_numbers: Optional[Sequence[int]] = None,
) -> List[Dict[str, Any]]:
    # Open pdfplumber once instead of once per page (O(n^2) on long documents).
    pl_pdf = None
    if engine == "pdfplumber":
        try:
            import pdfplumber
            pl_pdf = pdfplumber.open(pdf_path)
        except Exception:
            pl_pdf = None
    try:
        return _extract_pdf_images_impl(doc, pdf_path, engine, pl_pdf, page_numbers=page_numbers)
    finally:
        if pl_pdf is not None:
            pl_pdf.close()


def _extract_pdf_images_impl(
    doc,
    pdf_path: str,
    engine: str,
    pl_pdf,
    page_numbers: Optional[Sequence[int]] = None,
) -> List[Dict[str, Any]]:
    images_data = []
    if page_numbers is not None:
        target_pages = [p - 1 for p in page_numbers if 1 <= p <= len(doc)]
    else:
        target_pages = list(range(len(doc)))

    # ── 1단계: 대상 페이지의 캡션과 후보 사각형을 먼저 수집 ──
    from services.pdf_layout import _running_heads
    pages_data, heads = [], {}
    for page_num in target_pages:
        page, copies = upright_page(doc, page_num)
        page_width = page.rect.width
        page_height = page.rect.height
        if page_width == 0 or page_height == 0:
            pages_data.append(None)
            continue

        page_captions = _find_page_captions(page)
        page_equations = _find_page_equations(page)
        lines = _text_lines(page)
        tables = []

        # pdfplumber 엔진인 경우 표(Table) 영역 추적 추가
        if pl_pdf is not None:
            try:
                if page_num < len(pl_pdf.pages):
                    pl_page = pl_pdf.pages[page_num]
                    for tbl in pl_page.find_tables():
                        bbox = tbl.bbox # (x0, top, x1, bottom)
                        tables.append([bbox[0], bbox[1], bbox[2], bbox[3]])
                    pl_page.close()
            except Exception:
                pass

        try:
            # The shared cache holds unrotated coordinates; an upright copy has its own.
            tables += find_table_boxes(page) if copies else page_table_bboxes(page, pdf_path)
        except Exception:
            pass
        merged_rects, panels, passages, pieces = _find_page_visuals(
            page, visible_drawings(page)[0], page_captions, tables)
        around = [], [], []
        if any(cap["label"].startswith("Figure") for cap in page_captions):
            if not heads:
                near = {m for n in target_pages for m in range(max(n - 5, 0), min(n + 6, len(doc)))}
                heads = _running_heads(doc, [{"page_num": m + 1} for m in sorted(near)])
            apart = [item["bbox"] for item in page_captions + page_equations]
            around = (*surroundings(_page_dict_blocks(page), apart, *heads[page_num + 1][1:]), pieces)

        for copy in copies:
            copy.close()
        pages_data.append(
            (page_num, page_width, page_height, page_captions, page_equations, merged_rects, panels, passages, lines, around))

    # ── 방향 확정: 문서 전체의 캡션/사각형 배치를 보고 한 번만 결정한다 ──
    sides = _caption_sides([(pd[3], pd[5]) for pd in pages_data if pd is not None])

    # ── 2단계: 확정된 방향으로 실제 매칭·그룹화·출력 ──
    for entry in pages_data:
        if entry is None:
            continue
        page_num, page_width, page_height, page_captions, page_equations, merged_rects, panels, passages, lines, around = entry

        # 4. 캡션 매칭과 서브패널 묶기
        label_groups, unlabeled_rects = _group_with_labels(
            merged_rects, panels, page_captions, lines, around, sides)

        def _emit(rect: list, label: Optional[str], caption_text: Optional[str],
                  caption_bottom: float = 0.0, caption_top: float = page_height) -> None:
            # 여백(Padding) 8포인트 적용하여 차트 라벨이나 테이블 테두리가 잘리지 않도록 안전 확보
            x0 = max(0.0, rect[0] - 8.0)
            y0 = max(0.0, rect[1] - 8.0)
            x1 = min(page_width, rect[2] + 8.0)
            y1 = min(page_height, rect[3] + 8.0)
            # 최종 크기가 가로/세로 40포인트 이상인 진짜 그림/테이블만 선별
            if x1 - x0 < 40 or y1 - y0 < 40:
                return

            # 여백이 바로 위나 아래의 캡션을 침범하지 않게 한다.
            y0, y1 = max(y0, caption_bottom), min(y1, caption_top)
            w = x1 - x0
            h = y1 - y0

            images_data.append({
                "page": page_num + 1,
                "left": (x0 / page_width) * 100,
                "top": (y0 / page_height) * 100,
                "width": (w / page_width) * 100,
                "height": (h / page_height) * 100,
                "label": label,
                "caption": caption_text,
            })

        for label, g in label_groups.items():
            _emit(g["rect"], label, g["text"], g.get("caption_bottom", 0.0), g.get("caption_top", page_height))
        for rect in unlabeled_rects:
            if rect not in panels and rect not in passages:
                _emit(rect, None, None)

        # 5. 번호 매겨진 수식 - 그림/표와 달리 별도 그래픽 영역이 아니라 텍스트 한
        # 줄이므로, 위의 40pt 최소 크기 필터를 거치지 않고 그 줄의 bbox에 작은
        # 패딩만 적용해 바로 추가한다.
        for eq in page_equations:
            ex0, ey0, ex1, ey1 = eq["bbox"]
            x0 = max(0.0, ex0 - 4.0)
            y0 = max(0.0, ey0 - 4.0)
            x1 = min(page_width, ex1 + 4.0)
            y1 = min(page_height, ey1 + 4.0)
            w = x1 - x0
            h = y1 - y0
            if w <= 0 or h <= 0:
                continue

            images_data.append({
                "page": page_num + 1,
                "left": (x0 / page_width) * 100,
                "top": (y0 / page_height) * 100,
                "width": (w / page_width) * 100,
                "height": (h / page_height) * 100,
                "label": eq["label"],
                "caption": None,
            })

    return images_data



def clear_parser_memory_cache() -> None:
    """Discard document-specific advanced parser artifacts after cache invalidation."""
    _build_marker_document.cache_clear()
    _run_mineru.cache_clear()
