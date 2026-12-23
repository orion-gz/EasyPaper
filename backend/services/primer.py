"""
"읽기 전 브리핑(Reading Primer)" 생성 오케스트레이션.

업로드 직후 백그라운드로 실행되어 아래를 조합한 결과를 page_insights 테이블
(doc_id, page_num=0, kind="primer_v2")에 캐싱한다:
  1. 훅 문장 / 연구 계보(LINEAGE) / 파인만 설명(FEYNMAN) / 예측 질문 3개 /
     체크리스트 3개 / 가설-실험-결과 흐름 최대 3세트 / 논문 고유 용어집 최대 5개
     (LLM, llm_client.generate_reading_primer)
  2. 대표 Figure 크롭 이미지 (pdf_parser.extract_pdf_images + render_image_crop)
  3. 내 라이브러리 안에서 이 논문의 참고문헌과 겹치는 논문 매칭 (외부 API 없이 텍스트 매칭)
  4. LLM이 직접 추천한 관련 논문(최대 5개)을 OpenAlex로 실존 여부 검증 후 채택

1번은 예전에는 인트로 2페이지(3000자)만 LLM에 넘겼으나, 계보/실험 흐름 서사를
뽑아내려면 서론만으로는 근거가 부족하다. section_parser.detect_sections로 논문
전체를 스캔해 서론/관련 연구·방법론/실험 결과·결론 세 버킷으로 압축하고,
term_extractor.extract_candidate_terms로 논문 고유 용어 후보를 정규식으로 뽑아
LLM 합성 프롬프트에 근거로 제공한다(원문 전체를 그대로 프롬프트에 욱여넣지 않음 -
Ollama 컨텍스트/타임아웃 제약 때문).

캐시 kind를 기존 "primer"에서 "primer_v2"로 바꾼 것은 프롬프트/응답 스키마가
바뀌어 기존 캐시에 새 필드가 없기 때문이다 - 기존 로우는 별도 마이그레이션 없이
그냥 고아로 남는다.

4번은 원래 이 논문의 참고문헌 목록을 그대로 외부 검색해 매칭하는 방식이었으나,
인용 형식이 지저분하거나 따옴표로 감싼 제목이 없는 스타일이면 매칭 개수가 너무
적고("참고문헌으로 한정" - 진짜 "관련성"과는 다름), 결과 품질도 들쭉날쭉했다.
LLM이 primer 생성 시점에 자기 지식으로 직접 관련 논문을 추천하게 하고, 그 제목을
OpenAlex로 재검색해 실제로 존재하고 제목이 충분히 일치하는 것만 채택하는 방식으로
바꿔 개수와 관련성을 모두 개선했다.
"""
import asyncio
import json
from functools import lru_cache
import re
from typing import Optional

from services.library import (
    save_page_insight,
    get_page_insight,
    delete_page_insight,
    get_pdf_path,
    save_primer_figure,
)
from services.reference_parser import extract_reference_list
from services.section_parser import detect_sections
from services.term_extractor import extract_candidate_terms
from services.llm_client import generate_reading_primer, stream_page_insight

_PRIMER_CACHE_KIND = "primer_v2"
_OVERVIEW_CACHE_KIND = "document_overview_v2"
_ADAPTIVE_CACHE_KIND = "adaptive_briefing_v3"
_RECOMMENDATION_LIMIT = 5
_LIBRARY_MATCH_THRESHOLD = 0.7
_DUPLICATE_TITLE_THRESHOLD = 0.6
_STOPWORDS = {
    "the", "a", "an", "of", "for", "and", "or", "on", "in", "to", "with",
    "using", "via", "based", "towards", "toward", "from", "into", "at", "by",
}


def _normalize_words(text: str) -> set:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return {w for w in words if len(w) > 2 and w not in _STOPWORDS}


@lru_cache(maxsize=4096)
def _reference_identity(ref_text: str) -> tuple:
    """(DOI, arXiv ID, 단어 집합). 참고문헌 하나를 라이브러리의 모든 논문과 비교하므로 한 번만 구한다."""
    from services.reference_parser import extract_arxiv_id, extract_doi
    return extract_doi(ref_text), extract_arxiv_id(ref_text), _normalize_words(ref_text)


def match_reference(ref_text: str, title_words: set, doi: str | None, arxiv_id: str | None) -> tuple | None:
    """참고문헌 하나가 이 논문을 가리키면 (비교용 점수, 매칭 방법), 아니면 None.
    DOI → arXiv ID → 제목 단어 겹침 순으로 신뢰하고, 점수가 클수록 확실한 매칭이다."""
    from services.reference_linker import _extract_search_query

    ref_doi, ref_arxiv, ref_words = _reference_identity(ref_text)
    if doi and ref_doi == doi:
        return (3, 0, 0), "doi"
    if arxiv_id and ref_arxiv == arxiv_id:
        return (2, 0, 0), "arxiv"
    if len(title_words) < 2:
        return None
    overlap = len(title_words & ref_words) / len(title_words)
    # 짧은 제목은 한 단어만 달라도 다른 논문이다("Data Movement is All You Need").
    if overlap < (1 if len(title_words) <= 4 else _LIBRARY_MATCH_THRESHOLD):
        return None
    # 겹침이 같으면 제목에 다른 단어가 덜 붙은 쪽이 그 논문이다.
    return (1, overlap, -len(_normalize_words(_extract_search_query(ref_text)) - title_words)), "title"


def _match_library_references(reference_map: dict, doc_id: str, username: str) -> list:
    """참고문헌 원문 목록을 내 라이브러리의 다른 논문과 매칭한다.
    DOI → arXiv ID → 정규화 제목 단어 겹침 순으로 매칭하며, 외부 API를 쓰지
    않아 업로드/동기화마다 실행해도 부담이 없다."""
    from services.db import db_list_documents
    from services.reference_parser import extract_paper_identifiers

    candidates = []
    # list_documents would work out the processing state of every paper, which takes seconds in a large library.
    for doc in db_list_documents(username):
        if doc["id"] == doc_id:
            continue
        meta = doc.get("metadata") or {}
        title = meta.get("title") or doc.get("filename", "")
        words = _normalize_words(title)
        stored_ids = meta.get("graph_identifiers") if isinstance(meta.get("graph_identifiers"), dict) else {}
        extracted = extract_paper_identifiers(None, meta)
        cand_doi = (stored_ids.get("doi") or extracted.get("doi") or "").strip().lower() or None
        cand_arxiv = (stored_ids.get("arxiv_id") or extracted.get("arxiv_id") or "").strip() or None
        if len(words) < 2 and not cand_doi and not cand_arxiv:
            continue
        candidates.append((doc["id"], title, words, cand_doi, cand_arxiv))

    found = []
    for position, (ref_num, ref_text) in enumerate(reference_map.items()):
        for cand_doc_id, title, words, cand_doi, cand_arxiv in candidates:
            match = match_reference(ref_text, words, cand_doi, cand_arxiv)
            if match:
                found.append((match[0], position, {
                    "ref_num": ref_num, "doc_id": cand_doc_id, "title": title, "match_method": match[1]}))
    # 확실한 짝부터 정한다. 제목이 비슷한 다른 참고문헌이 목록 앞에 있어도 자리를 빼앗지 못한다.
    matches = {}
    for _, position, match in sorted(found, key=lambda item: item[0], reverse=True):
        if position not in matches and all(match["doc_id"] != other["doc_id"] for other in matches.values()):
            matches[position] = match
    return [matches[position] for position in sorted(matches)]


def _is_plausible_match(query_text: str, resolved: dict) -> bool:
    """resolve_reference() 검색 결과가 실제로 찾으려던 논문이 맞는지 검증한다.
    참고문헌 검색은 지저분한 인용 문자열 때문에, LLM 추천 검증은 환각(존재하지 않는
    논문 제목을 지어내거나 부정확하게 기억)때문에 엉뚱한 논문이 최상위로 반환될 수
    있어(실제로 EEG 논문 테스트에서 무관한 논문이 매칭된 사례를 확인함), 연도가 원문에
    그대로 등장하거나 제목 단어가 원문과 충분히 겹칠 때만 신뢰할 만한 매칭으로 받아들인다."""
    year = resolved.get("year")
    if year and str(year) in (query_text or ""):
        return True
    title_words = _normalize_words(resolved.get("title", ""))
    if not title_words:
        return False
    query_words = _normalize_words(query_text)
    return len(title_words & query_words) / len(title_words) >= 0.5


async def _resolve_recommended_titles(titles: list, exclude_title_words: list) -> list:
    """LLM이 추천한 논문 제목들을 OpenAlex로 검증해 실제로 존재하는 논문만 채택한다.
    LLM은 환각으로 없는 논문을 만들어내거나 제목을 부정확하게 기억할 수 있으므로,
    검색 결과 제목이 추천받은 제목과 충분히 일치할 때만(_is_plausible_match) 신뢰한다.
    이미 내 라이브러리 매칭으로 뜬 논문과 같은 논문을 추천했다면 중복 표시하지 않는다."""
    from services.reference_linker import resolve_reference
    results = []
    seen_word_sets = list(exclude_title_words)
    for title in titles[:_RECOMMENDATION_LIMIT]:
        title = (title or "").strip()
        if not title:
            continue
        resolved = await resolve_reference(title)
        if not resolved or not _is_plausible_match(title, resolved):
            continue
        result_words = _normalize_words(resolved.get("title", ""))
        if not result_words:
            continue
        if any(len(result_words & seen) / len(result_words) >= _DUPLICATE_TITLE_THRESHOLD for seen in seen_word_sets):
            continue
        seen_word_sets.append(result_words)
        results.append(resolved)
    return results


def _pick_primary_figure(doc_id: str, pdf_path: str) -> Optional[dict]:
    from services.cache import get_cached_images, save_images_cache
    from services.pdf_parser import extract_pdf_images
    try:
        images = get_cached_images(doc_id, pdf_path)
        if images is None:
            from services.db import db_get_document
            doc = db_get_document(doc_id)
            if doc:
                from services.image_window import load_image_window
                images = load_image_window(doc_id, doc, pdf_path, 1)["images"]
            else:
                images = extract_pdf_images(pdf_path)
                save_images_cache(doc_id, pdf_path, images)
    except Exception as e:
        print(f"[primer] Figure 추출 실패: {e}")
        return None

    best = None
    best_num = None
    for img in images:
        label = img.get("label") or ""
        m = re.match(r"^fig(?:ure)?\.?\s*(\d+)", label, re.IGNORECASE)
        if not m:
            continue
        num = int(m.group(1))
        if best_num is None or num < best_num:
            best_num = num
            best = img
    return best


async def generate_primer(
    doc_id: str,
    pages: list,
    metadata: dict,
    username: str,
    pdf_path: str,
    target_lang: str = "ko",
    source_lang: str = "auto",
    session_id: str = None,
) -> dict:
    """primer 콘텐츠를 생성하고 캐시에 저장한 뒤 결과 dict를 반환한다.

    LLM 생성이 실패(타임아웃 등)하면 예외를 그대로 전파한다 - 예전에는 여기서
    빈 값(hook="", lineage="" 등)으로 대체해 반환했는데, 그 빈 결과가 "정상
    완료된 브리핑"으로 캐시에 영구 저장되어 이후 재생성을 눌러도 계속 개요
    탭만 있는 빈 브리핑이 반복되는 문제가 있었다. 호출부(routers/primer.py의
    백그라운드 태스크)가 예외를 캐치해 캐시 저장을 건너뛰므로, 다음 조회/재생성
    시 처음부터 다시 시도하게 된다.
    """
    title = metadata.get("title") or ""
    sections = detect_sections(pages)
    candidate_terms = extract_candidate_terms(pages)

    async def _run_llm() -> dict:
        return await generate_reading_primer(
            title, sections, candidate_terms, target_lang=target_lang,
            source_lang=source_lang, session_id=session_id,
        )

    async def _run_figure() -> Optional[dict]:
        try:
            picked = await asyncio.to_thread(_pick_primary_figure, doc_id, pdf_path)
            if picked and save_primer_figure(doc_id, pdf_path, picked["page"], picked):
                return {"page": picked["page"], "label": picked.get("label")}
        except Exception as e:
            print(f"[primer] Figure 크롭 실패 ({doc_id}): {e}")
        return None

    # LLM 생성(계보/실험 흐름/용어집 등 필드가 늘면서 로컬 모델 기준 1~3분까지
    # 걸릴 수 있다)과 Figure 크롭(이미지가 많은 논문은 PDF 이미지 추출/렌더링에
    # 수십 초가 걸릴 수 있다)은 서로 의존하지 않는데도 예전에는 순차 실행돼
    # 대기 시간이 그대로 합산됐다. 병렬로 돌려 전체 응답 시간을 단축한다.
    llm_part, figure = await asyncio.gather(_run_llm(), _run_figure())

    try:
        reference_map = extract_reference_list(pages)
    except Exception as e:
        print(f"[primer] 참고문헌 파싱 실패 ({doc_id}): {e}")
        reference_map = {}

    library_matches = []
    if reference_map:
        try:
            library_matches = _match_library_references(reference_map, doc_id, username)
        except Exception as e:
            print(f"[primer] 라이브러리 매칭 실패 ({doc_id}): {e}")

    external_matches = []
    recommended_titles = llm_part.get("recommended_titles", [])
    from services.db import db_get_document
    from services.processing_policy import has_local_only
    if recommended_titles and not has_local_only([db_get_document(doc_id) or {}]):
        try:
            library_title_words = [_normalize_words(m["title"]) for m in library_matches]
            external_matches = await _resolve_recommended_titles(recommended_titles, library_title_words)
        except Exception as e:
            print(f"[primer] 관련 논문 추천 검증 실패 ({doc_id}): {e}")

    result = {
        "hook": llm_part.get("hook", ""),
        "lineage": llm_part.get("lineage", ""),
        "feynman": llm_part.get("feynman", ""),
        "questions": llm_part.get("questions", []),
        "checklist": llm_part.get("checklist", []),
        "experiment_flow": llm_part.get("experiment_flow", []),
        "glossary": llm_part.get("glossary", []),
        "figure": figure,
        "citation_graph": {
            "library": library_matches,
            "external": external_matches,
        },
    }

    try:
        save_page_insight(doc_id, 0, _PRIMER_CACHE_KIND, json.dumps(result, ensure_ascii=False), suffix=_primer_cache_suffix(source_lang, target_lang))
    except Exception as e:
        print(f"[primer] 캐시 저장 실패 ({doc_id}): {e}")

    return result


def _primer_cache_suffix(source_lang: str, target_lang: str) -> str:
    from services.document_policy import INSIGHT_PROMPT_VERSION
    return f"{INSIGHT_PROMPT_VERSION}:{source_lang}:{target_lang}"


def _overview_cache_suffix(source_lang: str, target_lang: str, document_type: str) -> str:
    from services.document_policy import get_policy
    return f"{get_policy('general', document_type).insight_prompt_version}:{source_lang}:{target_lang}:{document_type}"


def _string_list(value, limit: int = 8) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value[:limit] if str(item).strip()]


_OVERVIEW_LABELS = {
    "ko": {
        "audience": "예상 독자: {value}",
        "warning": "주의: {value}",
        "metric": "핵심 지표·결론: {value}",
        "question": "{action}을 문서 근거와 함께 설명해 주세요.",
    },
    "en": {
        "audience": "Intended audience: {value}",
        "warning": "Warning: {value}",
        "metric": "Key metric / conclusion: {value}",
        "question": "Explain {action} with supporting evidence from the document.",
    },
    "ja": {
        "audience": "想定読者: {value}",
        "warning": "注意: {value}",
        "metric": "主要指標・結論: {value}",
        "question": "文書の根拠とともに「{action}」を説明してください。",
    },
    "zh-Hans": {
        "audience": "目标读者: {value}",
        "warning": "注意: {value}",
        "metric": "核心指标与结论: {value}",
        "question": "请结合文档依据说明「{action}」。",
    },
}

_QUICK_ACTION_LABELS = {
    "기여도 분석": {"en": "core contributions", "ja": "主要な貢献", "zh-Hans": "核心贡献"},
    "방법론 설명": {"en": "methodology", "ja": "手法", "zh-Hans": "方法论"},
    "한계 정리": {"en": "limitations", "ja": "限界点", "zh-Hans": "局限性"},
    "연구 흐름": {"en": "research trajectory", "ja": "研究の流れ", "zh-Hans": "研究脉络"},
    "접근법 비교": {"en": "comparison of approaches", "ja": "アプローチの比較", "zh-Hans": "方法对比"},
    "미해결 과제": {"en": "open problems", "ja": "未解決課題", "zh-Hans": "未解问题"},
    "연구 설계": {"en": "research design", "ja": "研究設計", "zh-Hans": "研究设计"},
    "장별 논지": {"en": "chapter arguments", "ja": "各章の論旨", "zh-Hans": "各章论点"},
    "근거 연결": {"en": "supporting evidence links", "ja": "根拠のつながり", "zh-Hans": "依据关联"},
    "주장과 근거": {"en": "claims and evidence", "ja": "主張と根拠", "zh-Hans": "主张与依据"},
    "검증 상태": {"en": "verification status", "ja": "検証状況", "zh-Hans": "验证状态"},
    "추가 검증": {"en": "further verification needed", "ja": "追加検証", "zh-Hans": "需要进一步验证的内容"},
    "핵심 결과": {"en": "key findings", "ja": "主要な結果", "zh-Hans": "核心结果"},
    "분석 조건": {"en": "analysis conditions", "ja": "分析条件", "zh-Hans": "分析条件"},
    "연구적 함의": {"en": "research implications", "ja": "研究的含意", "zh-Hans": "研究启示"},
    "설치·설정": {"en": "installation and configuration", "ja": "インストールと設定", "zh-Hans": "安装与配置"},
    "API·입출력": {"en": "APIs, inputs, and outputs", "ja": "API・入出力", "zh-Hans": "API 与输入输出"},
    "오류 해결": {"en": "troubleshooting errors", "ja": "エラー解決", "zh-Hans": "错误排查"},
    "선수 지식": {"en": "prerequisites", "ja": "前提知識", "zh-Hans": "先修知识"},
    "핵심 개념": {"en": "core concepts", "ja": "核となる概念", "zh-Hans": "核心概念"},
    "장별 연결": {"en": "connections across chapters", "ja": "章間のつながり", "zh-Hans": "章节衔接"},
    "장 핵심 요약": {"en": "chapter summary", "ja": "章の要点", "zh-Hans": "章节核心摘要"},
    "실천 항목": {"en": "actionable takeaways", "ja": "実践項目", "zh-Hans": "实践要点"},
    "인물 관계": {"en": "character relationships", "ja": "人物関係", "zh-Hans": "人物关系"},
    "주제·상징": {"en": "themes and symbols", "ja": "主題と象徴", "zh-Hans": "主题与象征"},
    "서사 변화": {"en": "narrative developments", "ja": "物語の変化", "zh-Hans": "叙事变化"},
    "핵심 주장": {"en": "main claims", "ja": "主な主張", "zh-Hans": "核心主张"},
    "출처·근거": {"en": "sources and evidence", "ja": "出典と根拠", "zh-Hans": "来源与依据"},
    "관점 분석": {"en": "perspective analysis", "ja": "観点の分析", "zh-Hans": "观点分析"},
    "핵심 지표": {"en": "key metrics", "ja": "主要指標", "zh-Hans": "核心指标"},
    "분석 방법": {"en": "analysis methodology", "ja": "分析手法", "zh-Hans": "分析方法"},
    "위험·제약": {"en": "risks and constraints", "ja": "リスクと制約", "zh-Hans": "风险与限制"},
    "단계별 안내": {"en": "step-by-step procedure", "ja": "手順ガイド", "zh-Hans": "分步指南"},
    "주의·필수 조건": {"en": "warnings and mandatory requirements", "ja": "注意点と必須条件", "zh-Hans": "注意事项与必备条件"},
    "문제 해결": {"en": "troubleshooting", "ja": "トラブルシューティング", "zh-Hans": "故障排除"},
    "적용 범위": {"en": "scope of application", "ja": "適用範囲", "zh-Hans": "适用范围"},
    "권리·의무": {"en": "rights and obligations", "ja": "権利と義務", "zh-Hans": "权利与义务"},
    "예외·절차": {"en": "exceptions and procedures", "ja": "例外と手続き", "zh-Hans": "例外与程序"},
    "슬라이드 흐름": {"en": "slide sequence", "ja": "スライドの流れ", "zh-Hans": "幻灯片脉络"},
    "핵심 메시지": {"en": "key messages", "ja": "キーメッセージ", "zh-Hans": "核心信息"},
    "도표 해설": {"en": "charts and diagrams", "ja": "図表の解説", "zh-Hans": "图表解读"},
    "요약": {"en": "summary", "ja": "要約", "zh-Hans": "摘要"},
    "쉬운 설명": {"en": "plain-language explanation", "ja": "わかりやすい説明", "zh-Hans": "通俗解释"},
    "근거 찾기": {"en": "supporting evidence", "ja": "根拠の確認", "zh-Hans": "查找依据"},
    "현재 장 요약": {"en": "current chapter summary", "ja": "現在の章の要約", "zh-Hans": "当前章节摘要"},
    "인물·개념": {"en": "characters and key concepts", "ja": "人物と概念", "zh-Hans": "人物与概念"},
    "앞부분과 연결": {"en": "connection to earlier sections", "ja": "前章とのつながり", "zh-Hans": "与前文的联系"},
}


def _overview_locale(target_lang: str | None) -> str:
    from services.languages import normalize_document_language, normalize_ui_locale

    raw = (target_lang or "").strip()
    if not raw:
        return "en"
    try:
        canonical = normalize_document_language(raw, allow_legacy=True)
    except ValueError:
        canonical = raw
    try:
        return normalize_ui_locale(canonical)
    except ValueError:
        return "en"


def _localized_overview_questions(quick_actions: tuple[str, ...], target_lang: str) -> list[str]:
    locale = _overview_locale(target_lang)
    template = _OVERVIEW_LABELS[locale]["question"]
    questions: list[str] = []
    for action in quick_actions:
        if locale == "ko":
            localized_action = action
        else:
            mapped = _QUICK_ACTION_LABELS.get(action) or {}
            localized_action = mapped.get(locale) or mapped.get("en") or action
        questions.append(template.format(action=localized_action))
    return questions


def _parse_document_overview(raw: str, target_lang: str = "en") -> dict:
    """LLM JSON을 Primer UI 호환 개요로 정규화한다. 비정형 응답은 요약으로 폴백한다."""
    cleaned = (raw or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE)
    try:
        value = json.loads(cleaned)
    except (json.JSONDecodeError, TypeError):
        value = None
    if not isinstance(value, dict):
        return {
            "hook": cleaned,
            "lineage": "",
            "feynman": "",
            "checklist": [],
            "glossary": [],
        }

    labels = _OVERVIEW_LABELS[_overview_locale(target_lang)]
    purpose = str(value.get("purpose") or "").strip()
    audience = str(value.get("audience") or "").strip()
    hook_parts = [part for part in (
        purpose,
        labels["audience"].format(value=audience) if audience else "",
    ) if part]
    structure = _string_list(value.get("structure"))
    key_points = _string_list(value.get("key_points"), limit=5)
    prerequisites = _string_list(value.get("prerequisites"))
    warnings = _string_list(value.get("warnings"))
    metrics = _string_list(value.get("metrics"))

    glossary = []
    for item in (value.get("glossary") or [])[:10]:
        if not isinstance(item, dict):
            continue
        term = str(item.get("term") or "").strip()
        definition = str(item.get("definition") or "").strip()
        if term and definition:
            glossary.append({"term": term, "definition": definition})

    return {
        "hook": "\n\n".join(hook_parts),
        "lineage": "\n".join(f"- {item}" for item in structure),
        "feynman": "\n".join(f"- {item}" for item in key_points),
        "checklist": (
            prerequisites
            + [labels["warning"].format(value=item) for item in warnings]
            + [labels["metric"].format(value=item) for item in metrics]
        ),
        "glossary": glossary,
    }


async def generate_document_overview(
    doc_id: str,
    pages: list,
    metadata: dict,
    document_type: str,
    target_lang: str = "en",
    source_lang: str = "auto",
    session_id: str = None,
) -> dict:
    """대표 구간에서 목적·독자·구조·핵심 내용 등을 추출해 요청 시 캐싱한다."""
    nonempty = [page for page in pages if (page.get("text") or "").strip()]
    selected = []
    seen_pages = set()
    for page in nonempty[:3] + (nonempty[-2:] if len(nonempty) > 3 else []):
        page_num = page.get("page_num", 0)
        if page_num not in seen_pages:
            selected.append(page)
            seen_pages.add(page_num)

    excerpts = []
    budget = 16_000
    used = 0
    for page in selected:
        chunk = f"--- Page {page.get('page_num', 0)} ---\n{page.get('text', '').strip()}"
        chunk = chunk[:max(0, budget - used)]
        if chunk:
            excerpts.append(chunk)
            used += len(chunk)
        if used >= budget:
            break
    if not excerpts:
        raise RuntimeError("No text available to generate document overview.")

    title = metadata.get("title") or ""
    tokens = []
    async for token in stream_page_insight(
        "overview", "\n\n".join(excerpts), target_lang=target_lang,
        doc_title=title, session_id=session_id, source_lang=source_lang,
        document_mode="general", document_type=document_type,
    ):
        tokens.append(token)
    raw = "".join(tokens).strip()
    if not raw:
        raise RuntimeError("Document overview output was empty.")

    from services.document_policy import get_policy
    policy = get_policy("general", document_type)
    overview = _parse_document_overview(raw, target_lang=target_lang)
    result = {
        **overview,
        "questions": _localized_overview_questions(policy.quick_actions, target_lang),
        "experiment_flow": [],
        "figure": None,
        "citation_graph": {"library": [], "external": []},
        "document_overview": True,
    }
    suffix = _overview_cache_suffix(source_lang, target_lang, document_type)
    save_page_insight(doc_id, 0, _OVERVIEW_CACHE_KIND, json.dumps(result, ensure_ascii=False), suffix=suffix)
    return result

def get_cached_document_overview(doc_id: str, document_type: str, target_lang: str = "en", source_lang: str = "auto") -> Optional[dict]:
    content = get_page_insight(doc_id, 0, _OVERVIEW_CACHE_KIND, suffix=_overview_cache_suffix(source_lang, target_lang, document_type))
    if not content:
        return None
    try:
        return json.loads(content)
    except (json.JSONDecodeError, TypeError):
        return None


def invalidate_document_overview(doc_id: str, document_type: str, target_lang: str = "en", source_lang: str = "auto") -> None:
    delete_page_insight(doc_id, 0, _OVERVIEW_CACHE_KIND, suffix=_overview_cache_suffix(source_lang, target_lang, document_type))


def get_cached_primer(doc_id: str, target_lang: str = "ko", source_lang: str = "auto") -> Optional[dict]:
    content = get_page_insight(doc_id, 0, _PRIMER_CACHE_KIND, suffix=_primer_cache_suffix(source_lang, target_lang))
    if not content:
        return None
    try:
        return json.loads(content)
    except (json.JSONDecodeError, TypeError):
        return None


def invalidate_primer_cache(doc_id: str, target_lang: str = "ko", source_lang: str = "auto") -> None:
    """캐시된 브리핑을 지운다("다시 생성하기" 용도). page_insights는
    INSERT OR REPLACE로 저장되므로 재생성 자체는 캐시를 안 지워도 결국
    덮어써지지만, 캐시를 먼저 지워둬야 재생성이 끝나기 전에 들어오는 GET
    요청이 낡은 캐시를 즉시 반환해버리지 않고 올바르게 pending을 반환한다."""
    delete_page_insight(doc_id, 0, _PRIMER_CACHE_KIND, suffix=_primer_cache_suffix(source_lang, target_lang))


def _adaptive_cache_suffix(source_lang: str, target_lang: str, document_type: str) -> str:
    from services.briefing_policy import BRIEFING_PROMPT_VERSION
    return f"{BRIEFING_PROMPT_VERSION}:{source_lang}:{target_lang}:{document_type}"


async def generate_adaptive_document_briefing(
    doc_id: str, pages: list, metadata: dict, document_mode: str, document_type: str,
    target_lang: str = "ko", source_lang: str = "auto", session_id: str | None = None,
) -> dict:
    """Generate and cache the common v3 briefing contract for every document type."""
    from services.adaptive_briefing import generate_adaptive_briefing
    from services.briefing_policy import build_chapter_guided_excerpts, select_briefing_excerpts

    excerpts, length_policy, sampled_pages = select_briefing_excerpts(pages, document_type)
    chapters = []
    if document_type == "academic_book":
        from services.chapter_summaries import detect_chapters
        from services.library import get_document, get_pdf_path
        document = get_document(doc_id) or {
            "id": doc_id, "total_pages": len(pages), "document_type": document_type,
        }
        detected = detect_chapters(document, pages, get_pdf_path(doc_id) or "")
        if detected["status"] == "available":
            chapters = detected["chapters"]
            guided = build_chapter_guided_excerpts(pages, chapters)
            if guided:
                excerpts = guided
                sampled_pages = sorted({
                    page for chapter in chapters
                    for page in (chapter["start_page"], chapter["end_page"])
                })
    if not excerpts:
        raise RuntimeError("문서 브리핑을 생성할 텍스트가 없습니다.")
    result = await generate_adaptive_briefing(
        metadata.get("title") or "", excerpts, document_mode, document_type, length_policy,
        target_lang=target_lang, source_lang=source_lang, session_id=session_id,
        chapters=chapters,
    )
    result["sampled_pages"] = sampled_pages
    save_page_insight(
        doc_id, 0, _ADAPTIVE_CACHE_KIND, json.dumps(result, ensure_ascii=False),
        suffix=_adaptive_cache_suffix(source_lang, target_lang, document_type),
    )
    return result


def get_cached_adaptive_briefing(
    doc_id: str, document_type: str, target_lang: str = "ko", source_lang: str = "auto",
) -> Optional[dict]:
    content = get_page_insight(
        doc_id, 0, _ADAPTIVE_CACHE_KIND,
        suffix=_adaptive_cache_suffix(source_lang, target_lang, document_type),
    )
    if not content:
        return None
    try:
        value = json.loads(content)
    except (TypeError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) and value.get("schema_version") == 3 else None


def _first_text(item: dict, *fields: str) -> str:
    return next((text for field in fields if (text := str(item.get(field) or "").strip())), "")


def _numbered_entry(raw: str, references: dict) -> str | None:
    """The one entry of a numbered list whose first author and year are those of an author-year key."""
    from services.citation_matching import author_year_key
    cited = re.fullmatch(r"([^\d+]+)(?:\+\D+)?(\d{4})[a-z]?", raw)
    fits = [key for key, text in references.items() if cited and key.isdigit() and cited[2] in text
            and cited[1] in map(author_year_key, re.split(r",|&|\band\b", text)[0].split())]
    return fits[0] if len(fits) == 1 else None


def _reference_keys(cite: str, name: str, references: dict) -> list[str]:
    """The entries of the reference list that a related paper names, by its citation or else by its title."""
    from services.citation_matching import citation_matches, resolve_key
    keys = []
    for text in filter(None, (cite, name)):
        bare = text.strip("[]() ")
        # A lone "Kim, 2021" or "12" is only read as a citation inside its brackets.
        for candidate in (text, f"[{bare}]" if bare.isdigit() else f"({bare})"):
            for start, end, found in citation_matches(candidate):
                # Names and years also occur in the entries of co-authors, so they are no part of a title.
                name = name.replace(candidate[start:end].strip("[]()"), " ")
                for raw in found:
                    key = resolve_key(raw, references) or _numbered_entry(raw, references)
                    if key and key not in keys:
                        keys.append(key)
        if keys:
            return keys
    words = _normalize_words(name)
    matches = [(match[0], key) for key, text in references.items() if (match := match_reference(text, words, None, None))]
    return [max(matches)[1]] if matches else []


def link_related_papers(briefing: dict, doc_id: str, username: str) -> dict:
    """The briefing with its related papers tied to the reference list and to the user's library.

    Computed on every read, so a paper added later is linked without writing the briefing again."""
    from services.db import db_get_document
    from services.processing_policy import has_local_only
    from services.reference_parser import load_reference_list
    if not any(section.get("kind") == "citation_graph" for section in briefing.get("sections") or []):
        return briefing
    doc = db_get_document(doc_id) or {"id": doc_id}
    try:
        references = (load_reference_list(doc, cached_only=True) or {}).get("references") or {}
    except (FileNotFoundError, RuntimeError):
        references = {}
    # All of them, so that a similar title cannot claim the paper of another reference.
    owned = {match["ref_num"]: match["doc_id"] for match in _match_library_references(references, doc_id, username)}
    outside = not has_local_only([doc])

    def link(item) -> dict:
        fields = item if isinstance(item, dict) else {"title": item}
        cite = _first_text(fields, "ref")
        name = _first_text(fields, "title", "paper", "citation", "name") or cite or _first_text(fields, *fields)
        links = []
        for key in _reference_keys(cite, name, references):
            target = ({"key": key} if outside else {}) | ({"doc_id": owned[key]} if key in owned else {})
            links += [target] if target else []
        return {"name": name, "cite": cite if cite != name else "",
                "relation": _first_text(fields, "relation", "context", "role", "description"), "links": links}

    return {**briefing, "sections": [
        {**section, "items": [link(item) for item in section.get("items") or []]}
        if section.get("kind") == "citation_graph" else section
        for section in briefing["sections"]]}


def invalidate_adaptive_briefing(
    doc_id: str, document_type: str, target_lang: str = "ko", source_lang: str = "auto",
) -> None:
    delete_page_insight(
        doc_id, 0, _ADAPTIVE_CACHE_KIND,
        suffix=_adaptive_cache_suffix(source_lang, target_lang, document_type),
    )


PROFILE_CHARS = 1500


def _cached_briefing(doc_id: str, target_lang: str, any_lang: bool = True) -> Optional[dict]:
    """가장 최근 briefing. target_lang으로 쓴 것을 먼저, any_lang이면 다른 언어도 받는다."""
    from services.db import db_list_page_insights
    rows = db_list_page_insights(doc_id, 0, _ADAPTIVE_CACHE_KIND)
    # suffix = "{prompt_version}:{source_lang}:{target_lang}:{document_type}"
    rows.sort(key=lambda row: row[0].split(":")[2:3] != [target_lang])
    for suffix, content in rows:
        if not any_lang and suffix.split(":")[2:3] != [target_lang]:
            break
        try:
            value = json.loads(content)
        except (TypeError, json.JSONDecodeError):
            continue
        if isinstance(value, dict) and value.get("schema_version") == 3:
            return value
    return None


def build_document_profile(doc_id: str, target_lang: str = "ko") -> str:
    """캐시된 briefing을 짧은 문서 개요로 만든다. 없으면 ""(새 LLM 호출 안 함)."""
    from services.briefing_policy import clean_page_refs
    briefing = _cached_briefing(doc_id, target_lang) if doc_id else None
    if not briefing:
        return ""
    lines = [str(briefing.get("headline") or "")]
    for section in briefing.get("sections") or []:
        if section.get("kind") in ("citation_graph", "quiz"):
            continue
        body = section.get("content") or "; ".join(
            " / ".join(map(str, item.values())) if isinstance(item, dict) else str(item)
            for item in section.get("items") or []
        )
        lines.append(f"{section.get('title')}: {clean_page_refs(body)[:300]}")
    return "\n".join(line for line in lines if line.strip())[:PROFILE_CHARS]


def _term_on_page(source: str, page_text: str) -> bool:
    # A PDF line break may split a multi-word term.
    words = r"\s+".join(re.escape(word) for word in source.split())
    return bool(re.search(rf"(?<![A-Za-z0-9]){words}(?:e?s)?(?![A-Za-z0-9])", page_text, re.IGNORECASE))


def _user_glossary(doc_id: str, target_lang: str) -> list[dict]:
    """문서 주인이 설정에서 정한 용어."""
    from services.db import db_get_document, db_get_glossary
    from services.languages import normalize_document_language
    doc = db_get_document(doc_id)
    if not doc:
        return []
    try:
        lang = normalize_document_language(target_lang, allow_legacy=True)
    except ValueError:
        return []
    return db_get_glossary(doc["username"]).get(lang, [])


def build_glossary(doc_id: str, page_text: str, target_lang: str = "ko", limit: int = 15) -> str:
    """이 페이지에 나오는 용어만 '원어 → 번역어' 줄로 만든다. 사용자가 정한 용어가 briefing 용어보다 앞선다."""
    # ponytail: briefing 용어는 문서당 briefing 한 번에서 뽑은 것만 쓴다. 페이지 키워드·챕터 용어에는
    # 번역어가 없어 뺐다. 긴 책에서 부족하면 챕터 요약 프롬프트에도 glossary를 받는다.
    if not doc_id:
        return ""
    user_terms = _user_glossary(doc_id, target_lang)
    briefing = _cached_briefing(doc_id, target_lang, any_lang=False) or {}
    own = {term["source"].casefold() for term in user_terms}
    lines = [f"{t['source']} → {t['target']}" for t in user_terms if _term_on_page(t["source"], page_text)][:40]
    lines += [
        f"{t['source']} → {t['target']}" for t in briefing.get("glossary") or []
        if t["source"].casefold() not in own and _term_on_page(t["source"], page_text)
    ][:max(0, limit - len(lines))]
    return "\n".join(lines)
