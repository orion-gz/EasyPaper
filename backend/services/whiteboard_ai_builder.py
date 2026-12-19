"""AI Auto-Whiteboard Builder: hybrid Research Graph + LLM command streaming service.

Architecture (Declarative Whiteboard Command Protocol):
1. Collects owned research papers, Research Graph signals (citations, user links,
   shared concepts, tags, TF-IDF semantic similarity), cached summaries, user memos,
   and cached page excerpts without triggering slow full-PDF reparsing.
2. Prompts EasyPaper's provider-agnostic `stream_chat` (supporting OpenAI/vLLM,
   Gemini, Claude, Ollama, Antigravity, Claude Code, Codex) to stream typed,
   coordinate-free NDJSON whiteboard commands.
3. Validates every command against ownership allowlists (`allowed_doc_ids`) and
   normalizes schemas in real time, with two fallback layers:
   - Composite JSON blueprint recovery (if a model emits a single JSON object/array)
   - Deterministic Research Graph clustering fallback (if LLM fails completely)
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from typing import Any, AsyncGenerator, Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import quote_plus

from fastapi import HTTPException

logger = logging.getLogger(__name__)

MIN_AUTO_BUILD_PAPERS = 1
DEFAULT_AUTO_BUILD_PAPERS = 8
MAX_AUTO_BUILD_PAPERS = 10
MAX_EXTERNAL_RECOMMENDATIONS = 3
EXTERNAL_RESOLVE_TIMEOUT_SECONDS = 4.5
TOTAL_CONTEXT_CHARS = 36_000

ALLOWED_OPS = frozenset({
    "set_title",
    "create_zone",
    "add_paper",
    "add_paper_note",
    "add_external_paper",
    "connect_papers",
    "add_matrix",
    "add_synthesis",
})

ALLOWED_RELATION_TYPES = frozenset({
    "related",
    "cites",
    "extends",
    "compares",
    "contradicts",
    "supports",
})

ALLOWED_ZONE_COLORS = ("blue", "violet", "emerald", "amber", "rose", "neutral")

_RELATION_ALIASES = {
    "citation": "cites",
    "cite": "cites",
    "cited_by": "cites",
    "extend": "extends",
    "improves": "extends",
    "builds_on": "extends",
    "compare": "compares",
    "comparison": "compares",
    "contrast": "compares",
    "contradict": "contradicts",
    "refutes": "contradicts",
    "challenges": "contradicts",
    "support": "supports",
    "validates": "supports",
    "confirms": "supports",
    "similar": "related",
    "same_topic": "related",
}


def clamp_max_papers(value: Optional[int], default: int = DEFAULT_AUTO_BUILD_PAPERS) -> int:
    try:
        num = int(value) if value is not None else default
    except (TypeError, ValueError):
        num = default
    return max(MIN_AUTO_BUILD_PAPERS, min(MAX_AUTO_BUILD_PAPERS, num))


def _clean_text(value: Any, max_len: int = 200) -> str:
    text = str(value or "").strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def _normalize_relation_type(raw: Any) -> str:
    key = str(raw or "").strip().lower().replace("-", "_").replace(" ", "_")
    if key in ALLOWED_RELATION_TYPES:
        return key
    return _RELATION_ALIASES.get(key, "related")


def _normalize_zone_color(raw: Any, index: int = 0) -> str:
    val = str(raw or "").strip().lower()
    if val in ALLOWED_ZONE_COLORS:
        return val
    return ALLOWED_ZONE_COLORS[index % len(ALLOWED_ZONE_COLORS)]


def _doc_title(doc: Dict[str, Any]) -> str:
    meta = doc.get("metadata") or {}
    return str(meta.get("title") or doc.get("filename") or doc.get("id") or "Untitled").strip()


def _extract_bib_fields(meta: Dict[str, Any]) -> Tuple[str, str]:
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    year = str(bib.get("year") or meta.get("year") or "").strip()
    raw_authors = bib.get("authors") or meta.get("authors")
    if isinstance(raw_authors, list):
        authors = ", ".join(str(a).strip() for a in raw_authors[:4] if isinstance(a, str) and a.strip())
    elif isinstance(raw_authors, str):
        authors = raw_authors.strip()[:140]
    else:
        authors = ""
    return year, authors


ALLOWED_RELATION_MODES = frozenset({"all", "both", "domain", "method", "lineage"})

_UI_LABELS_BY_LOCALE: Dict[str, Dict[str, Any]] = {
    "en": {
        "domain_links": "{count} domain link(s)",
        "method_links": "{count} method link(s)",
        "citation_links": "{count} citation(s)",
        "bib_links": "{count} shared-ref link(s)",
        "graph_links": "{count} graph link(s)",
        "cited_by_anchor_reason": "Cited by anchor paper",
        "cites_label": "Cites",
        "cites_anchor_reason": "Cites anchor paper",
        "cites_anchor_label": "Cites anchor",
        "user_linked_reason": "User-linked paper",
        "shared_refs_label": "Shared {count} refs",
        "shared_refs_reason": "Shares {count} references",
        "both_axis_label": "both",
        "domain_prefix": "Domain: {items}",
        "method_prefix": "Method: {items}",
        "shared_concepts_prefix": "Shared concepts: {items}",
        "similar_content_label": "Similar content",
        "lexical_similarity": "{pct}% lexical similarity ({terms})",
        "related_label": "Related",
        "err_select_anchor": "Select an anchor paper to find related papers.",
        "err_anchor_not_found": "The selected anchor paper could not be found.",
        "err_select_one_paper": "Select at least one research paper to build the whiteboard.",
        "err_no_pdf_selected": "None of the selected items are PDF research papers compatible with the whiteboard.",
        "err_no_pdf_library": "No PDF research papers found. Upload papers in your Library first.",
        "err_no_pdf_folder": "No PDF research papers found in the selected folder.",
        "err_no_board_papers": "There are no papers placed on the current board.",
        "prompt_seed_user_msg": (
            "Organize these related papers around the anchor paper ('{seed_title}'), "
            "connecting every related paper to the anchor paper with clear explanations, "
            "and stream the NDJSON commands in order."
        ),
        "prompt_default_user_msg": (
            "Classify these papers by research theme and relationship, "
            "and stream the NDJSON whiteboard commands in order."
        ),
        "arxiv_open": "Open on arXiv",
        "open_paper": "Open Paper",
        "search_arxiv": "Search arXiv",
        "external_badge": "Recommended External Paper",
        "zone_n": "Zone {num}",
        "core_papers_zone": "1. Core Research Papers",
        "external_zone_title": "Recommended External Papers",
        "external_zone_desc": "Related published papers outside your library worth reading next",
        "external_default_summary": "### Why Recommended\nComplements and extends the papers on this board.",
        "matrix_title": "Paper Comparison Matrix",
        "synthesis_full_title": "Synthesis & Follow-up Questions",
        "core_summary": "Core Summary",
        "key_concepts": "Key Concepts",
        "my_notes": "My Notes",
        "paper_overview": "Paper Overview",
        "pages_line": "- Pages: {pages}p",
        "seed_map_title": "{title} — Related Map",
        "anchor_zone_title": "1. Anchor Paper",
        "bucket_lineage": "Direct Citations & Shared References",
        "bucket_both": "Same Domain & Methodology (Core Peers)",
        "bucket_domain": "Same Domain (Alternative Approaches)",
        "bucket_method": "Same Methodology (Cross-Domain)",
        "bucket_other": "Shared Concepts & Semantically Related",
        "seed_bucket_desc": "{count} paper(s) closely related to the anchor paper",
        "matrix_cols": ["Paper", "Year", "Key Concepts", "Summary"],
        "anchor_matrix_title": "Anchor-Centered Comparison Matrix",
        "anchor_synth_title": "Anchor Relationship Overview",
        "related_paper_summary_heading": "Related Paper Summary",
        "anchor_synth_line": "- Connected **{count} related paper(s)** around anchor paper **{title}**.",
        "board_title": "AI Research Board ({count} Papers)",
        "additional_papers": "Additional Papers",
        "selected_papers": "Selected Research Papers",
        "board_overview_heading": "Board Overview",
        "board_overview_body": (
            "- Organized **{count} papers** using {signals} Research Graph signal(s).\n"
            "- Select any cards and click **AI Synthesis Note** for deeper cross-paper synthesis."
        ),
        "synthesis_overview_title": "Synthesis Overview",
        "stage_collecting_seed": "Collected anchor paper and {count} related paper(s).",
        "stage_collecting_general": "Collected {count} paper(s) and {signals} Research Graph signal(s).",
        "stage_analyzing_seed": "AI is mapping {count} related paper(s) around the anchor paper...",
        "stage_analyzing_general": "AI is classifying {count} paper(s) and building whiteboard commands...",
        "warning_fallback": "AI output could not be parsed; built the board deterministically from Research Graph signals.",
        "rec_next_read": "Recommended next read",
        "rec_paper_label": "Recommended paper",
        "rec_paper_explanation": "External paper recommended by AI to extend the anchor paper's research context.",
    },
    "ko": {
        "domain_links": "도메인 {count}건",
        "method_links": "방법론 {count}건",
        "citation_links": "인용 {count}건",
        "bib_links": "공통 참고문헌 {count}건",
        "graph_links": "관련 연결 {count}건",
        "cited_by_anchor_reason": "기준 논문이 직접 인용",
        "cites_label": "직접 인용",
        "cites_anchor_reason": "기준 논문을 인용",
        "cites_anchor_label": "기준 논문 인용",
        "user_linked_reason": "사용자 연결 관계",
        "shared_refs_label": "공통 참고문헌 {count}편",
        "shared_refs_reason": "공통 참고문헌 {count}편",
        "both_axis_label": "도메인+방법론",
        "domain_prefix": "도메인: {items}",
        "method_prefix": "방법론: {items}",
        "shared_concepts_prefix": "공유 개념: {items}",
        "similar_content_label": "내용 유사",
        "lexical_similarity": "어휘 유사도 {pct}% ({terms})",
        "related_label": "관련 연구",
        "err_select_anchor": "연관 논문을 찾을 기준 논문을 선택해 주세요.",
        "err_anchor_not_found": "선택한 기준 논문을 찾을 수 없습니다.",
        "err_select_one_paper": "화이트보드에 추가할 논문을 하나 이상 선택해 주세요.",
        "err_no_pdf_selected": "선택한 항목 중 화이트보드에 배치할 수 있는 PDF 연구 논문이 없습니다.",
        "err_no_pdf_library": "자동 화이트보드를 작성할 PDF 연구 논문이 없습니다. 먼저 라이브러리에서 논문을 업로드해 주세요.",
        "err_no_pdf_folder": "선택한 폴더에 PDF 연구 논문이 없습니다.",
        "err_no_board_papers": "현재 보드에 배치된 논문이 없습니다.",
        "prompt_seed_user_msg": (
            "선택된 기준 논문('{seed_title}')을 중심으로 연관 논문들을 관계 유형별로 분류하고, "
            "모든 연관 논문을 기준 논문과 연결하는 화이트보드 자동 작성 NDJSON 커맨드를 순서대로 출력해 주세요."
        ),
        "prompt_default_user_msg": (
            "위 논문들을 유사한 연구 주제·방법론·관계 중심으로 분류하고, "
            "화이트보드 자동 작성 NDJSON 커맨드를 순서대로 출력해 주세요."
        ),
        "arxiv_open": "arXiv 원문 보기",
        "open_paper": "논문 링크 열기",
        "search_arxiv": "arXiv 검색",
        "external_badge": "라이브러리 외 추천 논문",
        "zone_n": "구역 {num}",
        "core_papers_zone": "1. 주요 연구 논문",
        "external_zone_title": "추천 외부 논문 (미보유)",
        "external_zone_desc": "라이브러리에 아직 없지만 함께 읽으면 좋은 연관 논문",
        "external_default_summary": "### 추천 이유\n관련 연구 맥락을 확장하는 추천 외부 논문입니다.",
        "matrix_title": "논문 비교 매트릭스",
        "synthesis_full_title": "종합 인사이트 & 후속 연구 질문",
        "core_summary": "핵심 요약",
        "key_concepts": "주요 개념",
        "my_notes": "내 기존 메모",
        "paper_overview": "논문 개요",
        "pages_line": "- 페이지 수: {pages}p",
        "seed_map_title": "{title} — 연관 연구 맵",
        "anchor_zone_title": "1. 기준 논문",
        "bucket_lineage": "직접 인용 · 공통 참고문헌",
        "bucket_both": "도메인 + 방법론 핵심 연관",
        "bucket_domain": "같은 도메인 (대안·비교 접근)",
        "bucket_method": "같은 방법론 (교차 도메인 기법)",
        "bucket_other": "핵심 개념 · 내용 유사 논문",
        "seed_bucket_desc": "기준 논문과 연관도가 높은 논문 {count}편",
        "matrix_cols": ["논문", "연도", "핵심 개념", "요약"],
        "anchor_matrix_title": "기준 논문 중심 비교 매트릭스",
        "anchor_synth_title": "기준 논문 연관성 요약",
        "related_paper_summary_heading": "연관 논문 탐색 결과",
        "anchor_synth_line": "- 기준 논문 **{title}**을(를) 중심으로 연관 논문 **{count}편**을 연결했습니다.",
        "board_title": "AI 연구 보드 ({count}편)",
        "additional_papers": "추가 연구 논문",
        "selected_papers": "주요 연구 논문",
        "board_overview_heading": "구성 요약",
        "board_overview_body": (
            "- 총 **{count}편**의 논문을 Research Graph 관계 시그널({signals}건)을 바탕으로 분류했습니다.\n"
            "- 각 논문 카드와 노트를 선택한 뒤 상단 **AI 종합 노트** 기능으로 심화 비교 분석을 이어갈 수 있습니다."
        ),
        "synthesis_overview_title": "종합 인사이트",
        "stage_collecting_seed": "기준 논문과 연관 논문 {count}편을 수집했습니다.",
        "stage_collecting_general": "논문 {count}편과 Research Graph 관계 {signals}건을 수집했습니다.",
        "stage_analyzing_seed": "AI가 기준 논문을 중심으로 연관 논문 {count}편의 관계를 분석하는 중입니다...",
        "stage_analyzing_general": "AI가 논문 {count}편의 유사 관계를 분류하고 화이트보드를 구성하는 중입니다...",
        "warning_fallback": "AI 응답을 구조화하지 못해 Research Graph 관계 및 논문 메타데이터 기반으로 보드를 자동 구성했습니다.",
        "rec_next_read": "추천 후속 논문",
        "rec_paper_label": "추천 외부 논문",
        "rec_paper_explanation": "기준 논문의 연구 맥락을 확장하기 위해 AI가 추천한 외부 논문입니다.",
    },
    "ja": {
        "domain_links": "ドメイン関連 {count}件",
        "method_links": "手法関連 {count}件",
        "citation_links": "引用 {count}件",
        "bib_links": "共通参考文献 {count}件",
        "graph_links": "関連リンク {count}件",
        "cited_by_anchor_reason": "基準論文が直接引用",
        "cites_label": "直接引用",
        "cites_anchor_reason": "基準論文を引用",
        "cites_anchor_label": "基準論文を引用",
        "user_linked_reason": "ユーザー接続関係",
        "shared_refs_label": "共通参考文献 {count}件",
        "shared_refs_reason": "共通参考文献 {count}件",
        "both_axis_label": "ドメイン+手法",
        "domain_prefix": "ドメイン: {items}",
        "method_prefix": "手法: {items}",
        "shared_concepts_prefix": "共通概念: {items}",
        "similar_content_label": "内容類似",
        "lexical_similarity": "語彙類似度 {pct}% ({terms})",
        "related_label": "関連研究",
        "err_select_anchor": "関連論文を探す基準論文を選択してください。",
        "err_anchor_not_found": "選択した基準論文が見つかりません。",
        "err_select_one_paper": "ホワイトボードを作成する研究論文を1件以上選択してください。",
        "err_no_pdf_selected": "選択した項目にホワイトボードへ配置できるPDF研究論文がありません。",
        "err_no_pdf_library": "自動ホワイトボードを作成するPDF研究論文がありません。先にライブラリへ論文をアップロードしてください。",
        "err_no_pdf_folder": "選択したフォルダにPDF研究論文がありません。",
        "err_no_board_papers": "現在のボードに配置された論文がありません。",
        "prompt_seed_user_msg": (
            "選択された基準論文（'{seed_title}'）を中心に関連論文を関係タイプ別に分類し、"
            "すべての関連論文を基準論文と接続するホワイトボード自動作成NDJSONコマンドを順番に出力してください。"
        ),
        "prompt_default_user_msg": (
            "上記の論文を類似する研究テーマ・手法・関係性ごとに分類し、"
            "ホワイトボード自動作成NDJSONコマンドを順番に出力してください。"
        ),
        "arxiv_open": "arXivで開く",
        "open_paper": "論文リンクを開く",
        "search_arxiv": "arXiv検索",
        "external_badge": "ライブラリ外の推薦論文",
        "zone_n": "ゾーン {num}",
        "core_papers_zone": "1. 主要研究論文",
        "external_zone_title": "推薦外部論文（未所蔵）",
        "external_zone_desc": "ライブラリに未登録で併読に有用な関連論文",
        "external_default_summary": "### 推薦理由\nこのボードの研究文脈を補完・拡張する推薦論文です。",
        "matrix_title": "論文比較マトリクス",
        "synthesis_full_title": "総合インサイト＆後続研究の問い",
        "core_summary": "コア要約",
        "key_concepts": "主要概念",
        "my_notes": "既存のメモ",
        "paper_overview": "論文概要",
        "pages_line": "- ページ数: {pages}p",
        "seed_map_title": "{title} — 関連研究マップ",
        "anchor_zone_title": "1. 基準論文",
        "bucket_lineage": "直接引用・共通参考文献",
        "bucket_both": "同一ドメイン＋手法（中核関連）",
        "bucket_domain": "同一ドメイン（比較・代替手法）",
        "bucket_method": "同一手法（異ドメイン応用）",
        "bucket_other": "共通概念・内容類似論文",
        "seed_bucket_desc": "基準論文と関連度が高い論文 {count}件",
        "matrix_cols": ["論文", "年", "主要概念", "要約"],
        "anchor_matrix_title": "基準論文中心の比較マトリクス",
        "anchor_synth_title": "基準論文の関連性サマリー",
        "related_paper_summary_heading": "関連論文の探索結果",
        "anchor_synth_line": "- 基準論文 **{title}** を中心に関連論文 **{count}件** を接続しました。",
        "board_title": "AI研究ボード（{count}件）",
        "additional_papers": "追加研究論文",
        "selected_papers": "主要研究論文",
        "board_overview_heading": "構成サマリー",
        "board_overview_body": (
            "- 合計 **{count}件** の論文をResearch Graphの関係シグナル（{signals}件）に基づいて分類しました。\n"
            "- カードやノートを選択して上部の **AI総合ノート** からさらに比較分析できます。"
        ),
        "synthesis_overview_title": "総合インサイト",
        "stage_collecting_seed": "基準論文と関連論文 {count}件を収集しました。",
        "stage_collecting_general": "論文 {count}件とResearch Graph関連 {signals}件を収集しました。",
        "stage_analyzing_seed": "AIが基準論文を中心に関連論文 {count}件の関係を分析しています...",
        "stage_analyzing_general": "AIが論文 {count}件の関連性を分類し、ホワイトボードを構成しています...",
        "warning_fallback": "AI出力を構造化できなかったため、Research Graphと論文メタデータに基づいてボードを自動構成しました。",
        "rec_next_read": "推薦関連論文",
        "rec_paper_label": "推薦外部論文",
        "rec_paper_explanation": "基準論文の研究文脈を広げるためにAIが推薦した外部論文です。",
    },
    "zh-Hans": {
        "domain_links": "领域关联 {count}条",
        "method_links": "方法关联 {count}条",
        "citation_links": "引用 {count}条",
        "bib_links": "共同参考文献 {count}条",
        "graph_links": "关联连接 {count}条",
        "cited_by_anchor_reason": "基准论文直接引用",
        "cites_label": "直接引用",
        "cites_anchor_reason": "引用基准论文",
        "cites_anchor_label": "引用基准论文",
        "user_linked_reason": "用户关联论文",
        "shared_refs_label": "共同参考文献 {count}篇",
        "shared_refs_reason": "共享 {count} 篇参考文献",
        "both_axis_label": "领域+方法",
        "domain_prefix": "领域: {items}",
        "method_prefix": "方法: {items}",
        "shared_concepts_prefix": "共享概念: {items}",
        "similar_content_label": "内容相似",
        "lexical_similarity": "词汇相似度 {pct}% ({terms})",
        "related_label": "相关研究",
        "err_select_anchor": "请选择用于查找相关论文的基准论文。",
        "err_anchor_not_found": "未找到所选的基准论文。",
        "err_select_one_paper": "请至少选择一篇研究论文以创建白板。",
        "err_no_pdf_selected": "所选项目中没有可放置到白板的PDF研究论文。",
        "err_no_pdf_library": "没有可用于自动构建白板的PDF研究论文。请先在文献库中上传论文。",
        "err_no_pdf_folder": "所选文件夹中没有PDF研究论文。",
        "err_no_board_papers": "当前白板上没有放置论文。",
        "prompt_seed_user_msg": (
            "请以所选基准论文（'{seed_title}'）为中心，按关系类型对相关论文进行分类，"
            "并将所有相关论文连接到基准论文，按顺序输出白板自动构建NDJSON命令。"
        ),
        "prompt_default_user_msg": (
            "请按研究主题、方法与关系对上述论文进行分类，"
            "并按顺序输出白板自动构建NDJSON命令。"
        ),
        "arxiv_open": "在 arXiv 打开",
        "open_paper": "打开论文链接",
        "search_arxiv": "搜索 arXiv",
        "external_badge": "库外推荐论文",
        "zone_n": "分区 {num}",
        "core_papers_zone": "1. 核心研究论文",
        "external_zone_title": "推荐外部论文（未入库）",
        "external_zone_desc": "文献库外值得延伸阅读的相关论文",
        "external_default_summary": "### 推荐理由\n补充并扩展当前白板研究脉络的推荐论文。",
        "matrix_title": "论文对比矩阵",
        "synthesis_full_title": "综合洞察与后续研究问题",
        "core_summary": "核心摘要",
        "key_concepts": "关键概念",
        "my_notes": "我的笔记",
        "paper_overview": "论文概览",
        "pages_line": "- 页数: {pages}p",
        "seed_map_title": "{title} — 相关研究图谱",
        "anchor_zone_title": "1. 基准论文",
        "bucket_lineage": "直接引用与共同参考文献",
        "bucket_both": "同领域与同方法（核心相关）",
        "bucket_domain": "同领域（对比与替代方法）",
        "bucket_method": "同方法（跨领域技术）",
        "bucket_other": "共享概念与语义相关论文",
        "seed_bucket_desc": "与基准论文高度相关的 {count} 篇论文",
        "matrix_cols": ["论文", "年份", "关键概念", "摘要"],
        "anchor_matrix_title": "以基准论文为中心的对比矩阵",
        "anchor_synth_title": "基准论文关联概览",
        "related_paper_summary_heading": "相关论文检索结果",
        "anchor_synth_line": "- 已围绕基准论文 **{title}** 连接 **{count} 篇**相关论文。",
        "board_title": "AI 研究白板（{count} 篇）",
        "additional_papers": "补充研究论文",
        "selected_papers": "主要研究论文",
        "board_overview_heading": "白板概览",
        "board_overview_body": (
            "- 基于 Research Graph 的 {signals} 条关系信号整理了 **{count} 篇**论文。\n"
            "- 选中任意卡片和笔记后，可点击 **AI 综合笔记** 进行深入对比分析。"
        ),
        "synthesis_overview_title": "综合洞察",
        "stage_collecting_seed": "已收集基准论文及 {count} 篇相关论文。",
        "stage_collecting_general": "已收集 {count} 篇论文及 {signals} 条 Research Graph 关系信号。",
        "stage_analyzing_seed": "AI 正在围绕基准论文分析 {count} 篇相关论文的关系...",
        "stage_analyzing_general": "AI 正在对 {count} 篇论文进行分类并构建白板...",
        "warning_fallback": "无法解析 AI 输出，已基于 Research Graph 关系与论文元数据自动构建白板。",
        "rec_next_read": "推荐延伸阅读",
        "rec_paper_label": "推荐外部论文",
        "rec_paper_explanation": "AI 推荐用于拓展基准论文研究脉络的外部论文。",
    },
}


def _ui_labels(language: Optional[str]) -> Dict[str, Any]:
    from services.languages import normalize_ui_locale

    if language:
        try:
            locale = normalize_ui_locale(language)
            return _UI_LABELS_BY_LOCALE[locale]
        except ValueError:
            pass
    return _UI_LABELS_BY_LOCALE["en"]


def _resolve_builder_languages(
    language: Optional[str],
    *,
    username: Optional[str] = None,
    ui_locale: Optional[str] = None,
) -> Tuple[str, str]:
    """Return ``(llm_output_lang, deterministic_label_locale)``."""
    from services.languages import UI_LOCALES, normalize_ui_locale, resolve_output_language

    has_explicit_language = bool(language and str(language).strip())
    resolved_lang = resolve_output_language(
        scope="workspace",
        requested=language,
        username=username,
    )
    if ui_locale is not None and str(ui_locale).strip():
        try:
            label_lang = normalize_ui_locale(ui_locale)
        except ValueError:
            label_lang = "en"
    elif has_explicit_language:
        try:
            label_lang = normalize_ui_locale(resolved_lang)
        except ValueError:
            label_lang = "en"
    elif resolved_lang in UI_LOCALES:
        label_lang = resolved_lang
    else:
        label_lang = resolve_output_language(scope="ui", username=username)
    return resolved_lang, label_lang


def normalize_relation_mode(value: Optional[str]) -> str:
    clean = str(value or "all").strip().lower()
    return clean if clean in ALLOWED_RELATION_MODES else "all"


def _build_graph_signals(username: str, docs: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Gather fast, local Research Graph signals separated cleanly by Lineage, Domain, and Methodology."""
    from services.db import (
        db_get_concepts_for_docs,
        db_get_graph_paper_enrichment,
        db_get_paper_edges_for_docs,
    )
    from services.knowledge_graph import (
        _build_axis_relation_edges,
        _parse_verified_relation_map,
        compute_bibliographic_coupling_edges,
        compute_bibliographic_coupling_map,
        compute_semantic_paper_suggestions,
    )
    from services.paper_tags import extract_paper_axes

    doc_ids = [d["id"] for d in docs]
    if not doc_ids:
        return {
            "enrichment": {},
            "concepts_by_doc": {},
            "concept_records_by_doc": {},
            "axes_by_doc": {},
            "coupling_map": {},
            "verified_map": {},
            "rejected_pairs": set(),
            "edges": [],
            "adjacency": {},
        }

    enrichment = db_get_graph_paper_enrichment(username, doc_ids)
    paper_edges = db_get_paper_edges_for_docs(doc_ids)
    concept_links = db_get_concepts_for_docs(doc_ids)

    concepts_by_doc: Dict[str, List[str]] = {did: [] for did in doc_ids}
    concept_records_by_doc: Dict[str, List[Dict[str, Any]]] = {did: [] for did in doc_ids}
    docs_by_concept: Dict[str, List[str]] = {}
    concept_kind_by_name: Dict[str, str] = {}
    for link in concept_links or []:
        did = link.get("doc_id")
        name = (link.get("name") or "").strip()
        kind = str(link.get("kind") or "").strip().lower()
        if did in concepts_by_doc and name:
            if name not in concepts_by_doc[did]:
                concepts_by_doc[did].append(name)
                concept_records_by_doc[did].append({"name": name, "kind": kind or None})
            if kind and name not in concept_kind_by_name:
                concept_kind_by_name[name] = kind
            docs_by_concept.setdefault(name, [])
            if did not in docs_by_concept[name]:
                docs_by_concept[name].append(did)

    axes_by_doc = {
        d["id"]: extract_paper_axes(d.get("metadata") or {}, concept_records_by_doc.get(d["id"]))
        for d in docs
    }
    verified_map = _parse_verified_relation_map(paper_edges)
    coupling_map = compute_bibliographic_coupling_map(docs, min_shared=2)
    axis_edges, covered_axis_pairs, rejected_pairs = _build_axis_relation_edges(
        docs, paper_edges, concept_links,
    )

    # Deduplicated weighted pair signals for clustering & LLM grounding
    pair_best: Dict[Tuple[str, str], Dict[str, Any]] = {}
    adjacency: Dict[str, List[Tuple[str, float, str]]] = {did: [] for did in doc_ids}

    def _record_edge(
        a: str,
        b: str,
        *,
        relation_type: str,
        weight: float,
        label: str,
        reason: str,
        source: str,
        match_axis: str = "lexical",
        shared_domains: Optional[List[str]] = None,
        shared_methods: Optional[List[str]] = None,
        shared_ref_count: int = 0,
        verified: bool = False,
    ) -> None:
        if not a or not b or a == b or a not in concepts_by_doc or b not in concepts_by_doc:
            return
        key = (a, b) if relation_type == "cites" else (min(a, b), max(a, b))
        prev = pair_best.get(key)
        if prev is None or weight > prev["weight"]:
            pair_best[key] = {
                "from_doc_id": a,
                "to_doc_id": b,
                "relation_type": relation_type,
                "weight": round(weight, 3),
                "label": _clean_text(label, 60),
                "reason": _clean_text(reason, 220),
                "source": source,
                "match_axis": match_axis,
                "shared_domains": list(shared_domains or []),
                "shared_methods": list(shared_methods or []),
                "shared_ref_count": int(shared_ref_count or 0),
                "verified": bool(verified),
            }

    # 1. Persisted citations and user links
    for edge in paper_edges or []:
        etype = edge.get("edge_type") or "citation"
        if etype in {"dismissed_link", "verified_relation"}:
            continue
        a = str(edge.get("doc_id_a") or "")
        b = str(edge.get("doc_id_b") or "")
        detail = edge.get("detail") if isinstance(edge.get("detail"), dict) else {}
        if etype == "user_link":
            rel = _normalize_relation_type(detail.get("relation") or "related")
            note = str(detail.get("note") or "").strip()
            _record_edge(
                a, b,
                relation_type=rel,
                weight=1.0,
                label=note[:42] if note else rel,
                reason=note or f"User-linked relationship ({rel})",
                source="user_link",
                match_axis="lineage",
                verified=True,
            )
        elif etype == "citation":
            ctx = str(detail.get("context") or "").strip()
            ref_num = detail.get("ref_num")
            label = str(detail.get("label") or (f"Cites [#{ref_num}]" if ref_num is not None else "Cites"))
            _record_edge(
                a, b,
                relation_type="cites",
                weight=0.98,
                label=label,
                reason=ctx or str(detail.get("matched_title") or "Direct citation in references"),
                source="citation",
                match_axis="lineage",
                verified=True,
            )

    # 2. Bibliographic coupling (shared references >= 2)
    for edge in compute_bibliographic_coupling_edges(docs, paper_edges, min_shared=2):
        a = str(edge.get("source") or "").removeprefix("paper:")
        b = str(edge.get("target") or "").removeprefix("paper:")
        ref_cnt = int(edge.get("shared_ref_count") or 0)
        score = float(edge.get("score") or 0.72)
        _record_edge(
            a, b,
            relation_type="related",
            weight=min(0.92, score),
            label=f"Shared {ref_cnt} refs",
            reason=f"Shared {ref_cnt} references (bibliographic coupling)",
            source="bib_coupling",
            match_axis="lineage",
            shared_ref_count=ref_cnt,
            verified=True,
        )

    # 3. Domain & Methodology 2-axis relations (LLM-verified + strict structured matching)
    axis_by_pair: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for edge in axis_edges:
        a = str(edge.get("source") or "").removeprefix("paper:")
        b = str(edge.get("target") or "").removeprefix("paper:")
        if not a or not b or a == b:
            continue
        pair = (min(a, b), max(a, b))
        entry = axis_by_pair.setdefault(pair, {
            "has_domain": False,
            "has_method": False,
            "domains": [],
            "methods": [],
            "verified": False,
            "score": 0.0,
            "relation": "related",
            "reason": "",
        })
        if edge["type"] == "same_domain":
            entry["has_domain"] = True
            for d in edge.get("shared_domains") or ([edge["shared_domain"]] if edge.get("shared_domain") else []):
                if d and d not in entry["domains"]:
                    entry["domains"].append(d)
        elif edge["type"] == "same_method":
            entry["has_method"] = True
            for m in edge.get("shared_methods") or ([edge["shared_method"]] if edge.get("shared_method") else []):
                if m and m not in entry["methods"]:
                    entry["methods"].append(m)
        entry["verified"] = entry["verified"] or bool(edge.get("verified"))
        entry["score"] = max(entry["score"], float(edge.get("score") or 0.0))
        if edge.get("relation") and edge["relation"] != "none":
            entry["relation"] = _normalize_relation_type(edge["relation"])
        if edge.get("reason") and (edge.get("verified") or not entry["reason"]):
            entry["reason"] = str(edge["reason"])

    for (a, b), info in axis_by_pair.items():
        if info["has_domain"] and info["has_method"]:
            m_axis = "both"
            base_w = 0.94 if info["verified"] else 0.86
            label = ", ".join((info["domains"][:1] + info["methods"][:1])) or "Domain + Method"
            source = "verified_both" if info["verified"] else "domain_and_method"
            rel_type = info["relation"] if info["relation"] != "related" else "compares"
            reason = info["reason"] or f"Domain ({', '.join(info['domains'][:2])}) & Method ({', '.join(info['methods'][:2])})"
        elif info["has_domain"]:
            m_axis = "domain"
            base_w = 0.84 if info["verified"] else 0.68
            label = ", ".join(info["domains"][:2]) or "Same Domain"
            source = "verified_domain" if info["verified"] else "same_domain"
            rel_type = info["relation"] if info["relation"] != "related" else "compares"
            reason = info["reason"] or f"Same domain: {', '.join(info['domains'][:2])}"
        else:
            m_axis = "method"
            base_w = 0.80 if info["verified"] else 0.64
            label = ", ".join(info["methods"][:2]) or "Same Method"
            source = "verified_method" if info["verified"] else "same_method"
            rel_type = info["relation"]
            reason = info["reason"] or f"Same methodology: {', '.join(info['methods'][:2])}"
        weight = min(0.95, max(base_w, info["score"] * (0.95 if info["verified"] else 0.85)))
        _record_edge(
            a, b,
            relation_type=rel_type,
            weight=weight,
            label=label,
            reason=reason,
            source=source,
            match_axis=m_axis,
            shared_domains=info["domains"],
            shared_methods=info["methods"],
            verified=info["verified"],
        )

    # 4. Shared concepts (respecting rejected_pairs and concept kind -> domain vs method)
    pair_concepts: Dict[Tuple[str, str], List[str]] = {}
    for cname, linked in docs_by_concept.items():
        if len(linked) < 2:
            continue
        for i in range(len(linked)):
            for j in range(i + 1, len(linked)):
                pair = (min(linked[i], linked[j]), max(linked[i], linked[j]))
                if pair in rejected_pairs:
                    continue
                pair_concepts.setdefault(pair, [])
                if cname not in pair_concepts[pair]:
                    pair_concepts[pair].append(cname)
    for (a, b), shared in pair_concepts.items():
        top = shared[:3]
        dom_c = [c for c in shared if concept_kind_by_name.get(c) in {"task", "dataset"}]
        meth_c = [c for c in shared if concept_kind_by_name.get(c) in {"method", "theory"}]
        if dom_c and meth_c:
            c_axis = "both"
        elif dom_c:
            c_axis = "domain"
        elif meth_c:
            c_axis = "method"
        else:
            c_axis = "lexical"
        weight = min(0.88, 0.46 + 0.14 * len(shared))
        _record_edge(
            a, b,
            relation_type="compares",
            weight=weight,
            label=", ".join(top),
            reason=f"Shared concepts ({len(shared)}): {', '.join(shared[:5])}",
            source="shared_concepts",
            match_axis=c_axis,
            shared_domains=dom_c[:3],
            shared_methods=meth_c[:3],
        )

    # 5. Local TF-IDF semantic similarity fallback (blocks rejected & already axis-covered pairs)
    try:
        semantic = compute_semantic_paper_suggestions(
            docs,
            paper_edges or [],
            concept_links or [],
            enrichment,
            max_per_paper=3,
            max_total=48,
            min_score=0.22,
            extra_blocked_pairs=rejected_pairs | covered_axis_pairs,
        )
    except Exception as exc:
        logger.debug("Semantic paper suggestion failed during auto-build signal gathering: %s", exc)
        semantic = []
    for item in semantic:
        a = str(item.get("source") or "").removeprefix("paper:")
        b = str(item.get("target") or "").removeprefix("paper:")
        score = float(item.get("score") or 0.3)
        reason = str(item.get("reason") or "Semantic similarity")
        _record_edge(
            a, b,
            relation_type="related",
            weight=min(0.75, score),
            label=reason[:44] or "Related",
            reason=f"Semantic similarity ({score:.2f}): {reason}",
            source="semantic_tfidf",
            match_axis=str(item.get("axis") or "lexical"),
            shared_domains=item.get("shared_domains") or [],
            shared_methods=item.get("shared_methods") or [],
        )

    edges = sorted(pair_best.values(), key=lambda e: e["weight"], reverse=True)
    for edge in edges:
        a, b, w, lbl = edge["from_doc_id"], edge["to_doc_id"], edge["weight"], edge["label"]
        adjacency.setdefault(a, []).append((b, w, lbl))
        adjacency.setdefault(b, []).append((a, w, lbl))
    for did in adjacency:
        adjacency[did].sort(key=lambda item: item[1], reverse=True)

    return {
        "enrichment": enrichment,
        "concepts_by_doc": concepts_by_doc,
        "concept_records_by_doc": concept_records_by_doc,
        "axes_by_doc": axes_by_doc,
        "coupling_map": coupling_map,
        "verified_map": verified_map,
        "rejected_pairs": rejected_pairs,
        "edges": edges,
        "adjacency": adjacency,
    }


def _discover_candidate_clusters(
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
    *,
    max_papers: int,
    language: str = "en",
) -> List[Dict[str, Any]]:
    """Group papers into axis-coherent candidate clusters (Core/Lineage, Domain, and Methodology)."""
    labels = _ui_labels(language)
    doc_map = {d["id"]: d for d in docs}
    edges: List[Dict[str, Any]] = signals.get("edges") or []
    axes_by_doc: Dict[str, Dict[str, Any]] = signals.get("axes_by_doc") or {}
    concepts_by_doc: Dict[str, List[str]] = signals.get("concepts_by_doc") or {}

    def _components_from_edges(filtered_edges: List[Dict[str, Any]]) -> List[List[str]]:
        adj: Dict[str, List[Tuple[str, float]]] = {}
        for e in filtered_edges:
            a, b, w = e["from_doc_id"], e["to_doc_id"], float(e.get("weight") or 0.5)
            adj.setdefault(a, []).append((b, w))
            adj.setdefault(b, []).append((a, w))
        visited: Set[str] = set()
        comps: List[List[str]] = []
        for doc in docs:
            did = doc["id"]
            if did in visited or not adj.get(did):
                continue
            comp: List[str] = []
            queue = [did]
            visited.add(did)
            while queue:
                cur = queue.pop(0)
                comp.append(cur)
                for nb, _w in adj.get(cur, []):
                    if nb not in visited:
                        visited.add(nb)
                        queue.append(nb)
            if len(comp) >= 2:
                comp_set = set(comp)
                comp_sorted = sorted(
                    comp,
                    key=lambda x: (
                        -sum(w for nb, w in adj.get(x, []) if nb in comp_set),
                        doc_map[x].get("created_at") or "",
                    ),
                )
                comps.append(comp_sorted[:max_papers])
        return comps

    def _top_label(member_ids: List[str], axis_kind: str) -> str:
        freq: Dict[str, int] = {}
        member_set = set(member_ids)
        for e in edges:
            if e["from_doc_id"] in member_set and e["to_doc_id"] in member_set:
                if axis_kind in {"domain", "both"}:
                    for d in e.get("shared_domains") or []:
                        freq[d] = freq.get(d, 0) + 2
                if axis_kind in {"method", "both"}:
                    for m in e.get("shared_methods") or []:
                        freq[m] = freq.get(m, 0) + 2
        for mid in member_ids:
            ax = axes_by_doc.get(mid) or {}
            if axis_kind in {"domain", "both"}:
                for d in ax.get("specific_domains") or []:
                    freq[d] = freq.get(d, 0) + 1
            if axis_kind in {"method", "both"}:
                for m in ax.get("specific_methods") or []:
                    freq[m] = freq.get(m, 0) + 1
            if axis_kind == "lineage":
                for c in concepts_by_doc.get(mid, []):
                    freq[c] = freq.get(c, 0) + 1
        ranked = [k for k, v in sorted(freq.items(), key=lambda kv: (-kv[1], kv[0])) if v >= 2][:2]
        if ranked:
            return ", ".join(ranked)
        fallback = [k for k, _v in sorted(freq.items(), key=lambda kv: (-kv[1], kv[0]))][:2]
        return ", ".join(fallback) or _clean_text(_doc_title(doc_map[member_ids[0]]), 34)

    groups: List[Dict[str, Any]] = []
    seen_sets: Set[frozenset] = set()

    def _add_group(member_ids: List[str], cluster_axis: str) -> None:
        key = frozenset(member_ids)
        if len(member_ids) < 2 or key in seen_sets:
            return
        seen_sets.add(key)
        member_set = set(member_ids)
        internal = [e for e in edges if e["from_doc_id"] in member_set and e["to_doc_id"] in member_set]
        cit_count = sum(1 for e in internal if e["source"] in {"citation", "user_link"})
        bib_count = sum(1 for e in internal if e["source"] == "bib_coupling")
        dom_count = sum(1 for e in internal if e.get("match_axis") in {"both", "domain"})
        meth_count = sum(1 for e in internal if e.get("match_axis") in {"both", "method"})

        parts: List[str] = []
        if dom_count:
            parts.append(labels["domain_links"].format(count=dom_count))
        if meth_count:
            parts.append(labels["method_links"].format(count=meth_count))
        if cit_count:
            parts.append(labels["citation_links"].format(count=cit_count))
        if bib_count:
            parts.append(labels["bib_links"].format(count=bib_count))
        reason = " · ".join(parts) or labels["graph_links"].format(count=len(internal))

        groups.append({
            "id": f"rec_{len(groups) + 1}",
            "label": _top_label(member_ids, cluster_axis),
            "axis": cluster_axis,
            "doc_ids": member_ids,
            "relation_count": len(internal),
            "reason": reason,
        })

    # 1. Domain-axis clusters (coherent papers solving the same research problem)
    domain_edges = [e for e in edges if e.get("match_axis") in {"both", "domain"}]
    for comp in _components_from_edges(domain_edges):
        _add_group(comp, "domain")

    # 2. Methodology-axis clusters (papers sharing a concrete technique/algorithm)
    method_edges = [e for e in edges if e.get("match_axis") in {"both", "method"}]
    for comp in _components_from_edges(method_edges):
        _add_group(comp, "method")

    # 3. Unified high-precision research clusters (citations + bib_coupling + domain/method axes,
    #    explicitly excluding weak lexical-only edges so unrelated papers never merge)
    strong_edges = [
        e for e in edges
        if e["source"] in {"citation", "user_link", "bib_coupling"}
        or e.get("match_axis") in {"both", "domain", "method"}
    ]
    for comp in _components_from_edges(strong_edges):
        comp_set = set(comp)
        comp_edges = [
            e for e in strong_edges
            if e["from_doc_id"] in comp_set and e["to_doc_id"] in comp_set
        ]
        has_dom = any(e.get("match_axis") in {"both", "domain"} for e in comp_edges)
        has_meth = any(e.get("match_axis") in {"both", "method"} for e in comp_edges)
        if has_dom and has_meth:
            c_axis = "both"
        elif has_dom:
            c_axis = "domain"
        elif has_meth:
            c_axis = "method"
        else:
            c_axis = "lineage"
        _add_group(comp, c_axis)

    # 4. Fallback for remaining non-ML/untagged papers with semantic links
    if not groups and edges:
        for comp in _components_from_edges(edges):
            _add_group(comp, "lexical")

    axis_priority = {"both": 3, "domain": 2, "method": 2, "lineage": 2, "lexical": 1}
    groups.sort(
        key=lambda g: (g["relation_count"], len(g["doc_ids"]), axis_priority.get(g["axis"], 0)),
        reverse=True,
    )
    return groups[:6]


def _list_pdf_research_documents(username: str) -> List[Dict[str, Any]]:
    """Return owned research-mode PDF documents compatible with Whiteboard PDF rendering."""
    from services.knowledge_graph import _list_research_documents

    return [
        doc for doc in _list_research_documents(username)
        if (doc.get("content_kind") or "pdf") == "pdf"
    ]


def _compute_seed_tfidf_scores(
    seed_doc_id: str,
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
) -> Dict[str, Tuple[float, List[str]]]:
    """Compute uncapped pairwise TF-IDF cosine similarity specifically against `seed_doc_id`.

    Respects rejected/verified-none pairs, filters ambiguous ML buzzwords, and requires
    at least 2 distinctive shared terms (or a shared concept) with cosine >= 0.16.
    """
    from services.knowledge_graph import _tokenize_for_similarity

    if len(docs) < 2:
        return {}

    enrichment = signals.get("enrichment") or {}
    concepts_by_doc = signals.get("concepts_by_doc") or {}
    axes_by_doc = signals.get("axes_by_doc") or {}
    rejected_pairs = signals.get("rejected_pairs") or set()
    doc_tf: Dict[str, Dict[str, float]] = {}
    df: Dict[str, int] = {}

    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        enrich = enrichment.get(did) or {}
        title = meta.get("title") or ""
        summary = enrich.get("summary") or meta.get("summary") or meta.get("abstract") or ""
        weights: Dict[str, float] = {}

        def _add_terms(tokens: List[str], w: float) -> None:
            for tok in tokens:
                weights[tok] = weights.get(tok, 0.0) + w

        _add_terms(_tokenize_for_similarity(title), 2.5)
        _add_terms(_tokenize_for_similarity(summary), 1.0)
        for cname in concepts_by_doc.get(did, []):
            clow = cname.lower()
            weights[f"__concept__:{clow}"] = weights.get(f"__concept__:{clow}", 0.0) + 3.2
            _add_terms(_tokenize_for_similarity(cname), 1.6)
        ax = axes_by_doc.get(did) or {}
        for term in ax.get("specific_domains") or []:
            _add_terms(_tokenize_for_similarity(term), 1.4)
        for term in ax.get("specific_methods") or []:
            _add_terms(_tokenize_for_similarity(term), 1.4)

        if weights:
            doc_tf[did] = weights
            for term in weights:
                df[term] = df.get(term, 0) + 1

    if seed_doc_id not in doc_tf:
        return {}

    total_docs = max(2, len(docs))
    tfidf_vecs: Dict[str, Dict[str, float]] = {}
    norms: Dict[str, float] = {}
    for did, tf_map in doc_tf.items():
        vec: Dict[str, float] = {}
        sq_sum = 0.0
        for term, tf_val in tf_map.items():
            idf = math.log((total_docs + 1.0) / (df.get(term, 1) + 1.0)) + 1.0
            val = (1.0 + math.log(tf_val)) * idf
            vec[term] = val
            sq_sum += val * val
        if sq_sum > 0:
            tfidf_vecs[did] = vec
            norms[did] = math.sqrt(sq_sum)

    if seed_doc_id not in tfidf_vecs:
        return {}

    seed_vec = tfidf_vecs[seed_doc_id]
    seed_norm = norms[seed_doc_id]
    seed_concepts = {c.lower() for c in concepts_by_doc.get(seed_doc_id, [])}
    scores: Dict[str, Tuple[float, List[str]]] = {}

    for did, vec in tfidf_vecs.items():
        if did == seed_doc_id:
            continue
        pair = (min(seed_doc_id, did), max(seed_doc_id, did))
        if pair in rejected_pairs:
            continue
        dot = 0.0
        shared_terms: List[Tuple[float, str]] = []
        for term, ws in seed_vec.items():
            wo = vec.get(term)
            if wo is None:
                continue
            contrib = ws * wo
            dot += contrib
            if not term.startswith("__concept__:"):
                shared_terms.append((contrib, term))
        if dot <= 0:
            continue
        cosine = dot / (seed_norm * norms[did])
        other_concepts = {c.lower() for c in concepts_by_doc.get(did, [])}
        has_shared_concept = bool(seed_concepts & other_concepts)
        shared_terms.sort(key=lambda item: -item[0])
        top_terms = [t for _, t in shared_terms[:4]]
        if not has_shared_concept and len(top_terms) < 2:
            continue
        if cosine < 0.16:
            continue
        scores[did] = (round(min(0.95, cosine), 3), top_terms)

    return scores


def summarize_seed_axis_counts(items: List[Dict[str, Any]]) -> Dict[str, int]:
    """Count seed-related papers across filter axes (`all`, `both`, `domain`, `method`, `lineage`)."""
    counts = {"all": len(items), "both": 0, "domain": 0, "method": 0, "lineage": 0}
    for item in items:
        axes = set(item.get("matched_axes") or [])
        if "domain" in axes and "method" in axes:
            counts["both"] += 1
        if "domain" in axes:
            counts["domain"] += 1
        if "method" in axes:
            counts["method"] += 1
        if "lineage" in axes:
            counts["lineage"] += 1
    return counts


def filter_seed_related_by_mode(items: List[Dict[str, Any]], relation_mode: str) -> List[Dict[str, Any]]:
    mode = normalize_relation_mode(relation_mode)
    if mode == "all":
        return list(items)
    if mode == "both":
        return [
            item for item in items
            if "domain" in (item.get("matched_axes") or []) and "method" in (item.get("matched_axes") or [])
        ]
    return [item for item in items if mode in (item.get("matched_axes") or [])]


def rank_related_papers_for_seed(
    seed_doc_id: str,
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
    *,
    limit: int = MAX_AUTO_BUILD_PAPERS - 1,
    language: str = "en",
    relation_mode: str = "all",
) -> List[Dict[str, Any]]:
    """Rank owned PDF papers by explicit Lineage, Domain, and Methodology relatedness to `seed_doc_id`."""
    from services.knowledge_graph import _RELATION_VERIFY_MIN_CONFIDENCE
    from services.paper_tags import extract_paper_axes, match_axis_profiles

    labels = _ui_labels(language)
    doc_map = {d["id"]: d for d in docs}
    if seed_doc_id not in doc_map:
        return []

    concepts_by_doc = signals.get("concepts_by_doc") or {}
    concept_records_by_doc = signals.get("concept_records_by_doc") or {}
    axes_by_doc = signals.get("axes_by_doc") or {
        d["id"]: extract_paper_axes(d.get("metadata") or {}, concept_records_by_doc.get(d["id"]))
        for d in docs
    }
    verified_map = signals.get("verified_map") or {}
    coupling_map = signals.get("coupling_map") or {}
    rejected_pairs = signals.get("rejected_pairs") or set()

    seed_axes = axes_by_doc.get(seed_doc_id) or extract_paper_axes(doc_map[seed_doc_id].get("metadata") or {})
    seed_concepts = {c.lower(): c for c in concepts_by_doc.get(seed_doc_id, [])}

    # Index direct persisted citation/user_link edges touching seed_doc_id
    lineage_edge_by_other: Dict[str, Dict[str, Any]] = {}
    for edge in signals.get("edges") or []:
        if edge.get("source") not in {"citation", "user_link"}:
            continue
        a, b = edge["from_doc_id"], edge["to_doc_id"]
        if a == seed_doc_id and b != seed_doc_id:
            other, direction = b, "from_seed"
        elif b == seed_doc_id and a != seed_doc_id:
            other, direction = a, "to_seed"
        else:
            continue
        prev = lineage_edge_by_other.get(other)
        if prev is None or edge["weight"] > prev["weight"]:
            lineage_edge_by_other[other] = {**edge, "direction": direction}

    tfidf_scores = _compute_seed_tfidf_scores(seed_doc_id, docs, signals)

    ranked: List[Dict[str, Any]] = []
    for doc in docs:
        did = doc["id"]
        if did == seed_doc_id:
            continue

        pair = (min(seed_doc_id, did), max(seed_doc_id, did))
        direct = lineage_edge_by_other.get(did)
        coup = coupling_map.get(pair)
        ver = verified_map.get(pair)

        # If LLM explicitly verified this pair as unrelated (axis='none') or user dismissed it,
        # suppress unless a direct citation or explicit user link exists.
        if pair in rejected_pairs and not direct:
            continue

        matched_axes: List[str] = []
        shared_domains: List[str] = []
        shared_methods: List[str] = []
        shared_ref_count = int(coup["shared_ref_count"]) if coup else 0
        is_verified = False

        score = 0.0
        relation_type = "related"
        direction = "undirected"
        source = "related"
        label = ""
        reasons: List[str] = []

        # 1. Direct citation / user link
        if direct:
            matched_axes.append("lineage")
            is_verified = True
            score = max(score, float(direct["weight"]))
            relation_type = direct["relation_type"]
            direction = direct["direction"]
            source = direct["source"]
            label = direct.get("label") or ""
            if source == "citation":
                if direction == "from_seed":
                    source = "citation"
                    reasons.append(labels["cited_by_anchor_reason"])
                    label = label or labels["cites_label"]
                else:
                    source = "cited_by"
                    reasons.append(labels["cites_anchor_reason"])
                    label = label or labels["cites_anchor_label"]
            elif source == "user_link":
                reasons.append(direct.get("reason") or labels["user_linked_reason"])

        # 2. Bibliographic coupling (shared references >= 2)
        if shared_ref_count >= 2:
            if "lineage" not in matched_axes:
                matched_axes.append("lineage")
            bib_w = float(coup["score"])
            if bib_w > score:
                score = bib_w
                if not direct:
                    source = "bib_coupling"
                    relation_type = "related"
                    label = labels["shared_refs_label"].format(count=shared_ref_count)
            else:
                score = min(0.99, score + 0.04)
            reasons.append(labels["shared_refs_reason"].format(count=shared_ref_count))

        # 3. Domain & Methodology 2-axis matching (LLM verified first, else strict structured match)
        local_match = match_axis_profiles(seed_axes, axes_by_doc.get(did) or {})
        if ver is not None and ver["axis"] != "none" and ver["confidence"] >= _RELATION_VERIFY_MIN_CONFIDENCE:
            is_verified = True
            if ver["same_domain"]:
                matched_axes.append("domain")
                if ver["shared_domain"]:
                    shared_domains.append(ver["shared_domain"])
                for d in local_match["shared_domains"]:
                    if d.casefold() not in {x.casefold() for x in shared_domains}:
                        shared_domains.append(d)
            if ver["same_method"]:
                matched_axes.append("method")
                if ver["shared_method"]:
                    shared_methods.append(ver["shared_method"])
                for m in local_match["shared_methods"]:
                    if m.casefold() not in {x.casefold() for x in shared_methods}:
                        shared_methods.append(m)

            if ver["axis"] == "both":
                axis_w = max(0.90, min(0.96, ver["confidence"]))
                ax_src = "verified_both"
            elif ver["axis"] == "domain":
                axis_w = max(0.80, min(0.91, ver["confidence"] * 0.94))
                ax_src = "verified_domain"
            else:
                axis_w = max(0.76, min(0.88, ver["confidence"] * 0.92))
                ax_src = "verified_method"

            if axis_w > score:
                score = axis_w
                if not direct:
                    source = ax_src
                    relation_type = _normalize_relation_type(ver["relation"]) if ver["relation"] != "none" else "compares"
                    label = (
                        ", ".join(shared_domains[:1] + shared_methods[:1])
                        or (labels["both_axis_label"] if ver["axis"] == "both" else ver["axis"])
                    )
            else:
                score = min(0.99, score + 0.05)

            if ver["reason"]:
                reasons.append(ver["reason"])
            else:
                if shared_domains:
                    reasons.append(labels["domain_prefix"].format(items=", ".join(shared_domains[:2])))
                if shared_methods:
                    reasons.append(labels["method_prefix"].format(items=", ".join(shared_methods[:2])))
        elif ver is None and local_match["axis"] != "none":
            if local_match["shared_domains"]:
                matched_axes.append("domain")
                shared_domains.extend(local_match["shared_domains"])
            if local_match["shared_methods"]:
                matched_axes.append("method")
                shared_methods.extend(local_match["shared_methods"])

            if local_match["axis"] == "both":
                axis_w = min(0.90, max(local_match["domain_score"], local_match["method_score"]) + 0.12)
                ax_src = "domain_and_method"
            elif local_match["axis"] == "domain":
                axis_w = local_match["domain_score"]
                ax_src = "same_domain"
            else:
                axis_w = local_match["method_score"]
                ax_src = "same_method"

            if axis_w > score:
                score = axis_w
                if not direct:
                    source = ax_src
                    relation_type = "compares" if local_match["axis"] in {"both", "domain"} else "related"
                    label = ", ".join((shared_domains[:1] + shared_methods[:1]) or shared_domains[:2] or shared_methods[:2])
            else:
                score = min(0.99, score + 0.04)

            if shared_domains:
                reasons.append(labels["domain_prefix"].format(items=", ".join(shared_domains[:2])))
            if shared_methods:
                reasons.append(labels["method_prefix"].format(items=", ".join(shared_methods[:2])))

        # 4. Shared concepts without kind (legacy concepts not already covered by domain/method concepts)
        other_concepts = {c.lower(): c for c in concepts_by_doc.get(did, [])}
        shared_concepts = [seed_concepts[k] for k in seed_concepts if k in other_concepts]
        if shared_concepts and not shared_domains and not shared_methods:
            c_weight = min(0.84, 0.44 + 0.14 * len(shared_concepts))
            if c_weight > score:
                score = c_weight
                if not direct:
                    relation_type = "compares"
                    source = "shared_concepts"
                    label = ", ".join(shared_concepts[:2])
            else:
                score = min(0.99, score + 0.04)
            reasons.append(labels["shared_concepts_prefix"].format(items=", ".join(shared_concepts[:3])))

        # 5. Tightened TF-IDF fallback for untagged / non-ML papers
        tfidf_entry = tfidf_scores.get(did)
        if tfidf_entry:
            cos_val, top_terms = tfidf_entry
            if cos_val > score and not matched_axes and not shared_concepts:
                score = min(0.75, cos_val)
                source = "semantic_tfidf"
                relation_type = "related"
                label = ", ".join(top_terms[:3]) or labels["similar_content_label"]
            elif score > 0:
                score = min(0.99, score + cos_val * 0.06)
            if top_terms and (not reasons or source == "semantic_tfidf"):
                pct = int(round(cos_val * 100))
                reasons.append(labels["lexical_similarity"].format(pct=pct, terms=", ".join(top_terms[:3])))

        if score <= 0:
            continue

        dedup_axes = list(dict.fromkeys(matched_axes))
        if "domain" in dedup_axes and "method" in dedup_axes:
            primary_axis = "both"
        elif "domain" in dedup_axes:
            primary_axis = "domain"
        elif "method" in dedup_axes:
            primary_axis = "method"
        elif "lineage" in dedup_axes:
            primary_axis = "lineage"
        else:
            primary_axis = "lexical"

        year, _authors = _extract_bib_fields(doc.get("metadata") or {})
        ranked.append({
            "doc_id": did,
            "title": _doc_title(doc),
            "year": year or None,
            "score": round(min(0.99, score), 3),
            "relation_type": relation_type,
            "direction": direction,
            "source": source,
            "match_axis": primary_axis,
            "matched_axes": dedup_axes,
            "shared_domains": shared_domains[:3],
            "shared_methods": shared_methods[:3],
            "shared_ref_count": shared_ref_count,
            "verified": is_verified,
            "label": _clean_text(label or labels["related_label"], 44),
            "reason": _clean_text(" · ".join(dict.fromkeys(reasons)), 220),
        })

    ranked.sort(key=lambda item: (-item["score"], item["title"]))
    filtered = filter_seed_related_by_mode(ranked, relation_mode)
    return filtered[: max(0, limit)]


def get_auto_build_candidates(
    username: str,
    *,
    folder_id: Optional[str] = None,
    existing_doc_ids: Optional[List[str]] = None,
    seed_doc_id: Optional[str] = None,
    max_papers: int = DEFAULT_AUTO_BUILD_PAPERS,
    language: Optional[str] = None,
    ui_locale: Optional[str] = None,
    relation_mode: str = "all",
) -> Dict[str, Any]:
    """Return owned research PDF papers + instant Research Graph cluster & seed-paper recommendations."""
    from services.db import db_get_document_folder_map

    _resolved_lang, label_lang = _resolve_builder_languages(language, username=username, ui_locale=ui_locale)
    cap = clamp_max_papers(max_papers)
    clean_mode = normalize_relation_mode(relation_mode)
    all_docs = _list_pdf_research_documents(username)
    doc_folder_map = db_get_document_folder_map(username) or {}
    if folder_id:
        docs = [d for d in all_docs if doc_folder_map.get(d["id"]) == folder_id]
    else:
        docs = list(all_docs)

    signals = _build_graph_signals(username, docs)
    existing_set = set(existing_doc_ids or [])

    papers_payload: List[Dict[str, Any]] = []
    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        year, authors = _extract_bib_fields(meta)
        enrich = signals["enrichment"].get(did) or {}
        ax = signals["axes_by_doc"].get(did) or {}
        papers_payload.append({
            "doc_id": did,
            "title": _doc_title(doc),
            "filename": doc.get("filename") or "",
            "year": year or None,
            "authors": authors or None,
            "total_pages": int(doc.get("total_pages") or 1),
            "folder_id": doc_folder_map.get(did),
            "categories": list(meta.get("categories") or [])[:4],
            "domains": (ax.get("specific_domains") or ax.get("all_domains") or [])[:3],
            "methods": (ax.get("specific_methods") or ax.get("all_methods") or [])[:3],
            "concepts": signals["concepts_by_doc"].get(did, [])[:5],
            "has_summary": bool(enrich.get("summary") or meta.get("summary") or meta.get("abstract")),
            "relation_degree": len(signals["adjacency"].get(did, [])),
            "on_board": did in existing_set,
        })

    recommended_groups = _discover_candidate_clusters(docs, signals, max_papers=cap, language=label_lang)

    # If the user already has papers on the board, compute board papers + closest library neighbors
    owned_id_set = {d["id"] for d in docs}
    board_owned = [did for did in (existing_doc_ids or []) if did in owned_id_set]
    board_related_doc_ids = list(dict.fromkeys(board_owned))[:cap]
    if board_related_doc_ids and len(board_related_doc_ids) < cap:
        neighbor_scores: Dict[str, float] = {}
        board_set = set(board_related_doc_ids)
        for did in board_related_doc_ids:
            for nb, weight, _lbl in signals["adjacency"].get(did, []):
                if nb not in board_set:
                    neighbor_scores[nb] = neighbor_scores.get(nb, 0.0) + weight
        ranked_neighbors = [
            did for did, _score in sorted(neighbor_scores.items(), key=lambda kv: -kv[1])
        ]
        for nb in ranked_neighbors:
            if len(board_related_doc_ids) >= cap:
                break
            board_related_doc_ids.append(nb)

    seed_related = None
    clean_seed = (seed_doc_id or "").strip()
    if clean_seed and clean_seed in owned_id_set:
        all_ranked_seed = rank_related_papers_for_seed(
            clean_seed,
            docs,
            signals,
            limit=max(40, len(docs)),
            language=label_lang,
            relation_mode="all",
        )
        if clean_mode == "all":
            # Keep returned list & axis_counts 100% consistent so UI tab pill counts match displayed rows
            returned_seed = all_ranked_seed[:40]
            axis_counts = summarize_seed_axis_counts(returned_seed)
            filtered_seed = returned_seed
        else:
            axis_counts = summarize_seed_axis_counts(all_ranked_seed)
            filtered_seed = filter_seed_related_by_mode(all_ranked_seed, clean_mode)[: MAX_AUTO_BUILD_PAPERS - 1]
        seed_related = {
            "seed_doc_id": clean_seed,
            "relation_mode": clean_mode,
            "axis_counts": axis_counts,
            "related_papers": filtered_seed,
        }

    return {
        "total_papers": len(docs),
        "max_papers_limit": MAX_AUTO_BUILD_PAPERS,
        "default_max_papers": DEFAULT_AUTO_BUILD_PAPERS,
        "papers": papers_payload,
        "recommended_groups": recommended_groups,
        "board_related_doc_ids": board_related_doc_ids,
        "seed_related": seed_related,
    }


def _select_target_documents(
    username: str,
    *,
    scope: str = "auto",
    doc_ids: Optional[List[str]] = None,
    folder_id: Optional[str] = None,
    seed_doc_id: Optional[str] = None,
    existing_doc_ids: Optional[List[str]] = None,
    expand_board_related: bool = True,
    max_papers: int = DEFAULT_AUTO_BUILD_PAPERS,
    language: str = "en",
    relation_mode: str = "all",
) -> Tuple[List[Dict[str, Any]], Dict[str, Any], List[Dict[str, Any]]]:
    """Resolve and validate the exact owned PDF research documents for an auto-build run."""
    from services.db import db_get_document_folder_map
    from services.ownership import require_owned_documents

    labels = _ui_labels(language)
    cap = clamp_max_papers(max_papers)
    clean_mode = normalize_relation_mode(relation_mode)
    explicit_ids = list(dict.fromkeys(str(d).strip() for d in (doc_ids or []) if isinstance(d, str) and d.strip()))
    clean_seed = (seed_doc_id or "").strip()

    if scope == "seed":
        if not clean_seed:
            raise HTTPException(status_code=400, detail=labels["err_select_anchor"])
        all_docs = _list_pdf_research_documents(username)
        pool_map = {d["id"]: d for d in all_docs}
        if clean_seed not in pool_map:
            raise HTTPException(status_code=404, detail=labels["err_anchor_not_found"])
        all_signals = _build_graph_signals(username, all_docs)
        ranked_related = rank_related_papers_for_seed(
            clean_seed,
            all_docs,
            all_signals,
            limit=max(MAX_AUTO_BUILD_PAPERS - 1, len(all_docs)),
            language=language,
            relation_mode=clean_mode,
        )
        if explicit_ids:
            ordered = [clean_seed] + [did for did in explicit_ids if did != clean_seed and did in pool_map]
            chosen_ids = ordered[:cap]
            chosen_set = set(chosen_ids)
            seed_related_list = [r for r in ranked_related if r["doc_id"] in chosen_set]
        else:
            picked_related = ranked_related[: max(0, cap - 1)]
            chosen_ids = [clean_seed] + [r["doc_id"] for r in picked_related]
            seed_related_list = picked_related
        selected = [pool_map[did] for did in chosen_ids if did in pool_map]
        return selected, _build_graph_signals(username, selected), seed_related_list

    if scope == "manual" and not explicit_ids:
        raise HTTPException(status_code=400, detail=labels["err_select_one_paper"])

    if explicit_ids:
        owned = require_owned_documents(explicit_ids[:cap], username)
        selected = [d for d in owned if (d.get("content_kind") or "pdf") == "pdf"]
        if not selected:
            raise HTTPException(status_code=400, detail=labels["err_no_pdf_selected"])
        signals = _build_graph_signals(username, selected)
        return selected, signals, []

    all_docs = _list_pdf_research_documents(username)
    if not all_docs:
        raise HTTPException(status_code=400, detail=labels["err_no_pdf_library"])

    doc_folder_map = db_get_document_folder_map(username) or {}
    if scope == "folder" and folder_id:
        pool = [d for d in all_docs if doc_folder_map.get(d["id"]) == folder_id]
        if not pool:
            raise HTTPException(status_code=400, detail=labels["err_no_pdf_folder"])
    else:
        pool = all_docs

    all_signals = _build_graph_signals(username, pool)
    pool_map = {d["id"]: d for d in pool}

    if scope == "board":
        board_owned = list(dict.fromkeys(
            did for did in (existing_doc_ids or []) if isinstance(did, str) and did in pool_map
        ))
        if not board_owned:
            raise HTTPException(status_code=400, detail=labels["err_no_board_papers"])
        chosen_ids = board_owned[:cap]
        if expand_board_related and len(chosen_ids) < cap:
            chosen_set = set(chosen_ids)
            nb_scores: Dict[str, float] = {}
            for did in chosen_ids:
                for nb, w, _lbl in all_signals["adjacency"].get(did, []):
                    if nb not in chosen_set:
                        nb_scores[nb] = nb_scores.get(nb, 0.0) + w
            for nb, _ in sorted(nb_scores.items(), key=lambda kv: -kv[1]):
                if len(chosen_ids) >= cap:
                    break
                chosen_ids.append(nb)
        selected = [pool_map[did] for did in chosen_ids if did in pool_map]
        return selected, _build_graph_signals(username, selected), []

    # scope == "auto" or "folder"
    if len(pool) <= cap:
        return pool, all_signals, []

    # Rank papers: prefer members of the strongest related clusters, then highest graph connectivity
    clusters = _discover_candidate_clusters(pool, all_signals, max_papers=cap)
    chosen_ids = []
    chosen_set: Set[str] = set()
    for grp in clusters:
        for did in grp["doc_ids"]:
            if did not in chosen_set and len(chosen_ids) < cap:
                chosen_set.add(did)
                chosen_ids.append(did)
        if len(chosen_ids) >= cap:
            break

    if len(chosen_ids) < cap:
        remaining = sorted(
            (d["id"] for d in pool if d["id"] not in chosen_set),
            key=lambda did: (-len(all_signals["adjacency"].get(did, [])), -(pool_map[did].get("total_pages") or 0)),
        )
        for did in remaining:
            if len(chosen_ids) >= cap:
                break
            chosen_ids.append(did)

    selected = [pool_map[did] for did in chosen_ids if did in pool_map]
    return selected, _build_graph_signals(username, selected), []


def _load_fast_page_excerpt(doc: Dict[str, Any], max_chars: int) -> str:
    """Read already-cached parsed pages (or in-memory session) without triggering slow OCR re-parsing."""
    from routers.upload import sessions
    from services.cache import get_cached_pages
    from services.library import get_pdf_path

    doc_id = doc["id"]
    pages = None
    if doc_id in sessions and isinstance(sessions[doc_id].get("pages"), list):
        pages = sessions[doc_id]["pages"]
    else:
        pdf_path = doc.get("pdf_path") or get_pdf_path(doc_id) or ""
        if pdf_path:
            try:
                pages = get_cached_pages(
                    doc_id,
                    pdf_path,
                    doc.get("parser_engine") or "pymupdf",
                    doc.get("parser_version"),
                )
            except Exception:
                pages = None

    if not pages:
        return ""

    # Pick first 2 pages (title/abstract/intro) and last page (conclusion) for dense research context
    picked = list(pages[:2])
    if len(pages) > 3:
        picked.append(pages[-1])

    parts: List[str] = []
    used = 0
    for p in picked:
        text = " ".join(str(p.get("text") or "").split())
        if not text:
            continue
        remain = max_chars - used
        if remain <= 120:
            break
        snippet = text[:remain]
        parts.append(f"[p.{p.get('page_num', '?')}] {snippet}")
        used += len(snippet)
    return "\n".join(parts)


def _collect_paper_digests(
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Build compact grounded digests per paper for the LLM prompt and deterministic fallback."""
    from services.db import db_get_memos
    from services.knowledge_graph import _extract_memo_text, _parse_memo_page_number
    from services.paper_tags import iter_tag_records

    per_doc_excerpt_budget = max(800, min(3200, (TOTAL_CONTEXT_CHARS - 6000) // max(1, len(docs))))
    digests: List[Dict[str, Any]] = []

    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        year, authors = _extract_bib_fields(meta)
        enrich = signals["enrichment"].get(did) or {}
        tags = [f"{t['name']}({t['role']})" for t in iter_tag_records(meta)][:8]
        concepts = signals["concepts_by_doc"].get(did, [])[:10]
        summary = str(enrich.get("summary") or meta.get("summary") or meta.get("abstract") or "").strip()[:600]

        memo_lines: List[str] = []
        try:
            mirrored = db_get_memos(did)
            data_blob = mirrored.get("data") if isinstance(mirrored, dict) else None
            if isinstance(data_blob, dict):
                for page_key, items in data_blob.items():
                    if not isinstance(items, list):
                        continue
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        mtext = _extract_memo_text(item)
                        if not mtext:
                            continue
                        pnum = _parse_memo_page_number(page_key, item)
                        prefix = f"(p.{pnum}) " if pnum else ""
                        memo_lines.append(f"{prefix}{mtext[:180]}")
                        if len(memo_lines) >= 4:
                            break
                    if len(memo_lines) >= 4:
                        break
        except Exception:
            pass

        excerpt = _load_fast_page_excerpt(doc, per_doc_excerpt_budget)

        ax = (signals.get("axes_by_doc") or {}).get(did) or {}
        digests.append({
            "doc_id": did,
            "title": _doc_title(doc),
            "year": year,
            "authors": authors,
            "total_pages": int(doc.get("total_pages") or 1),
            "categories": list(meta.get("categories") or [])[:4],
            "domains": (ax.get("specific_domains") or ax.get("all_domains") or [])[:4],
            "methods": (ax.get("specific_methods") or ax.get("all_methods") or [])[:4],
            "tags": tags,
            "concepts": concepts,
            "summary": summary,
            "memos": memo_lines,
            "excerpt": excerpt,
        })

    return digests


def _build_auto_build_prompts(
    digests: List[Dict[str, Any]],
    edges: List[Dict[str, Any]],
    *,
    user_prompt: str,
    include_notes: bool,
    include_relations: bool,
    include_matrix: bool,
    include_synthesis: bool,
    include_external_recommendations: bool = False,
    language: str = "en",
    seed_doc_id: Optional[str] = None,
    seed_related: Optional[List[Dict[str, Any]]] = None,
    relation_mode: str = "all",
    board_links: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[str, str]:
    """Construct the provider-agnostic NDJSON command protocol prompt."""
    from services.languages import language_name, resolve_output_language

    resolved_lang = resolve_output_language(scope="workspace", requested=language)
    target_name = language_name(resolved_lang)
    preserve_terms = " (preserve standard English technical terms)" if resolved_lang != "en" else ""
    lang_rule = (
        "Write all titles, zone names, Markdown notes, relationship labels, relationship explanations, "
        f"matrix cells, and synthesis insights in clear, academic {target_name} ({resolved_lang}){preserve_terms}."
    )
    labels = _ui_labels(resolved_lang)

    seed_rel_by_id = {r["doc_id"]: r for r in (seed_related or [])}
    paper_blocks: List[str] = []
    for idx, d in enumerate(digests, start=1):
        role_badge = " [ANCHOR / SEED PAPER]" if seed_doc_id and d["doc_id"] == seed_doc_id else ""
        lines = [f"### Paper {idx} [doc_id={d['doc_id']}]{role_badge}"]
        lines.append(f"- Title: {d['title']}")
        if seed_doc_id and d["doc_id"] in seed_rel_by_id:
            rel_info = seed_rel_by_id[d["doc_id"]]
            axis_tag = rel_info.get("match_axis") or "related"
            lines.append(
                f"- Detected Anchor Relation: [{rel_info['relation_type']} | axis={axis_tag}] {rel_info['reason']} (score={rel_info['score']})"
            )
        if d["year"] or d["authors"]:
            lines.append(f"- Bib: {d['authors']} ({d['year']})" if d["year"] else f"- Authors: {d['authors']}")
        lines.append(f"- Pages: {d['total_pages']}")
        if d.get("domains"):
            lines.append(f"- Domain / Research Problem: {', '.join(d['domains'])}")
        if d.get("methods"):
            lines.append(f"- Methodology / Techniques: {', '.join(d['methods'])}")
        if d["tags"]:
            lines.append(f"- Tags: {', '.join(d['tags'])}")
        if d["concepts"]:
            lines.append(f"- Concepts: {', '.join(d['concepts'])}")
        if d["summary"]:
            lines.append(f"- Cached Summary: {d['summary']}")
        if d["memos"]:
            lines.append("- Researcher Memos:\n  " + "\n  ".join(f"* {m}" for m in d["memos"]))
        if d["excerpt"]:
            lines.append(f"- Excerpt:\n{d['excerpt']}")
        paper_blocks.append("\n".join(lines))

    signal_lines: List[str] = []
    for edge in edges[:24]:
        signal_lines.append(
            f"- {edge['from_doc_id']} -> {edge['to_doc_id']} "
            f"[{edge['relation_type']}] ({edge['source']}): {edge['reason']}"
        )
    signals_block = "\n".join(signal_lines) if signal_lines else "(No pre-recorded citations; infer relationships strictly from paper content.)"

    digest_ids = {d["doc_id"] for d in digests}
    board_link_lines = [
        f"- {link['from_doc_id']} -> {link['to_doc_id']}" + (f" (current label: {_clean_text(link.get('label'), 80)})" if link.get("label") else "")
        for link in (board_links or [])
        if link.get("from_doc_id") in digest_ids and link.get("to_doc_id") in digest_ids
    ]
    if board_link_lines and include_relations:
        signals_block += (
            "\n\n[Connections Already Drawn On The Board]\n"
            "Emit one `connect_papers` command for EVERY pair below (same direction), with a fitting relation_type, label, and explanation:\n"
            + "\n".join(board_link_lines[:40])
        )

    allowed_ids_csv = ", ".join(d["doc_id"] for d in digests)

    optional_ops = []
    if include_notes:
        optional_ops.append(
            '4. {"op":"add_paper_note","doc_id":"<exact_doc_id>","title":"<short note title>","content":"<concise structured Markdown with ### headings, bullets, optional $LaTeX$, and [[doc_id#p1|Short Title]]>","tags":["tag1","tag2"]}'
        )
    if include_external_recommendations:
        optional_ops.append(
            '4b. {"op":"add_external_paper","ext_id":"ext_1","zone_id":"<zone_id>","title":"<real, well-known published paper title NOT in the user library>","authors":"<Lead Author et al.>","year":"<YYYY>","summary":"<concise Markdown note summarizing core idea and WHY this external paper complements the user papers>","tags":["tag1","tag2"]}'
        )
    if include_relations:
        rel_id_hint = "<exact_doc_id or ext_id>" if include_external_recommendations else "<exact_doc_id>"
        optional_ops.append(
            f'5. {{"op":"connect_papers","from_doc_id":"{rel_id_hint}","to_doc_id":"{rel_id_hint}","relation_type":"cites|extends|compares|contradicts|supports|related","label":"<concise 2-6 word edge label>","explanation":"<1-2 sentence detailed explanation of HOW and WHY these two papers relate>"}}'
        )
    if include_matrix:
        optional_ops.append(
            '6. {"op":"add_matrix","title":"<matrix title>","columns":["<col1>","<col2>","<col3>","<col4>","<col5>"],"rows":[["...","...","...","...","..."]]}'
        )
    if include_synthesis:
        optional_ops.append(
            '7. {"op":"add_synthesis","title":"<synthesis title>","content":"<structured Markdown summarizing key patterns, tensions, and 2-4 follow-up research questions as checklist items>"}'
        )

    seed_rules = ""
    if seed_doc_id:
        mode_guidance = {
            "both": "- ACTIVE FOCUS AXIS = CORE PEERS (Domain + Methodology): Emphasize how each related paper extends, refines, or ablates the SAME methodology within the SAME research problem.\n",
            "domain": "- ACTIVE FOCUS AXIS = SAME DOMAIN: Emphasize how these papers tackle the SAME research problem/domain using competing or complementary methodologies.\n",
            "method": "- ACTIVE FOCUS AXIS = SAME METHODOLOGY: Emphasize how the SAME core technique/algorithm transfers across different domains or applications.\n",
            "lineage": "- ACTIVE FOCUS AXIS = CITATIONS & SHARED REFERENCES: Emphasize chronological intellectual lineage, prerequisites, and direct extensions.\n",
        }.get(normalize_relation_mode(relation_mode), "")
        seed_rules = (
            f"- ANCHOR PAPER MODE: The paper `{seed_doc_id}` is the researcher's chosen ANCHOR (seed) paper.\n"
            f"- Put `{seed_doc_id}` in Zone 1 (color `blue`, titled e.g. '{labels['anchor_zone_title']}').\n"
            "- Organize the remaining related papers into Zones 2..K by CLEARLY distinguishing **Domain (research problem)** vs **Methodology (technique/algorithm)** relationships "
            "(e.g., direct citations/extensions, same domain + same method core peers, same domain with alternative methods, or cross-domain shared methodology).\n"
            + mode_guidance
            + f"- You MUST emit a `connect_papers` command linking EVERY related paper directly with `{seed_doc_id}` "
            "(choosing the right direction and `relation_type`), plus notable secondary links among related papers.\n"
            "- In each related paper's `add_paper_note`, explicitly highlight whether it shares the anchor's domain, methodology, or both, and how it extends, compares with, supports, or differs from the anchor paper.\n"
        )

    external_rules = ""
    if include_external_recommendations:
        external_rules = (
            f"- EXTERNAL RECOMMENDATIONS ENABLED: Also recommend 2 to {MAX_EXTERNAL_RECOMMENDATIONS} REAL, well-known academic papers "
            "that are NOT already in the user's library above and directly complement, extend, or fill gaps in this research map.\n"
            "- Emit each external recommendation via `add_external_paper` with unique `ext_id` values (`ext_1`, `ext_2`, `ext_3`) "
            f"(either inside a dedicated zone such as '{labels['external_zone_title']}' or inside the most relevant thematic zone).\n"
            "- NEVER guess or fabricate an arXiv ID/URL — omit URLs and provide the exact real paper title, authors, year, and concise Markdown summary (EasyPaper verifies arXiv/OpenAlex links automatically).\n"
            "- Connect each `ext_id` to relevant library `doc_id`(s) via `connect_papers` with a clear explanation of why the researcher should read it next.\n"
        )

    system_prompt = (
        "You are EasyPaper's Research Whiteboard Architect.\n"
        "Your job is to classify the provided research papers into coherent research clusters (zones), "
        "place every paper into a zone, explain relationships between papers, and write crisp paper notes.\n"
        "You manipulate EasyPaper's whiteboard by outputting a stream of **NDJSON commands** — "
        "ONE valid compact JSON object per line, with NO markdown code fences, NO commentary, and NO extra text.\n\n"
        "Strict Rules:\n"
        f"- {lang_rule}\n"
        f"- ONLY use exact `doc_id` values from this allowlist: [{allowed_ids_csv}] for `add_paper` and `add_paper_note`. NEVER invent or alter a library doc_id.\n"
        "- Place EVERY provided doc_id in exactly ONE `add_paper` command inside an appropriate zone.\n"
        "- Create 2 to 4 meaningful zones when there are 4+ papers (or 1 to 2 zones for 1-3 papers), ordered logically (e.g., baseline/foundations -> core methods -> applications/evaluation).\n"
        + seed_rules
        + external_rules
        + "- Do NOT emit any x/y/width/height pixel coordinates — EasyPaper's deterministic layout engine computes exact geometry automatically.\n"
        "- Emit commands in this exact order:\n"
        '  1. {"op":"set_title","title":"<concise whiteboard title>"}\n'
        '  2. For each cluster: {"op":"create_zone","zone_id":"z1","title":"<numbered zone title>","color":"blue|violet|emerald|amber|rose|neutral","description":"<1 sentence cluster focus>"}\n'
        '  3. Immediately after each zone, for each paper in that zone: {"op":"add_paper","zone_id":"z1","doc_id":"<exact_doc_id>"}\n'
        + ("  " + "\n  ".join(optional_ops) + "\n" if optional_ops else "")
        + "- Keep each `add_paper_note` concise and high-signal (80-160 words: core idea, method, key result/limitation, reflecting researcher memos if present).\n"
        "- Keep each `connect_papers` `label` short (<= 36 chars) so it fits cleanly on an arrow pill, and put the detailed reasoning in `explanation`.\n"
        "- Output valid JSON strings (properly escape newlines as \\n and quotes as \\\").\n\n"
        "[Research Papers Catalog]\n"
        + "\n\n".join(paper_blocks)
        + "\n\n[Pre-Detected Research Graph Signals]\n"
        + signals_block
    )

    if seed_doc_id:
        seed_title = next((d["title"] for d in digests if d["doc_id"] == seed_doc_id), seed_doc_id)
        default_user_msg = labels["prompt_seed_user_msg"].format(seed_title=seed_title)
    else:
        default_user_msg = labels["prompt_default_user_msg"]
    final_user_msg = (user_prompt or "").strip()
    if final_user_msg:
        final_user_msg = f"{default_user_msg}\n\n[User Goal / Focus]\n{final_user_msg}"
    else:
        final_user_msg = default_user_msg

    return system_prompt, final_user_msg


class _IncrementalJsonExtractor:
    """Incrementally extracts top-level JSON objects `{...}` from a streaming LLM text buffer.

    Resilient to code fences, blank lines, multi-line pretty-printed objects,
    or multiple objects on the same line.
    """

    def __init__(self) -> None:
        self._buf: str = ""

    def feed(self, chunk: str) -> List[Dict[str, Any]]:
        if not chunk:
            return []
        self._buf += chunk
        extracted: List[Dict[str, Any]] = []

        while True:
            start = self._buf.find("{")
            if start == -1:
                # Keep tail tiny in case of stray prefix text
                if len(self._buf) > 512:
                    self._buf = self._buf[-64:]
                break

            depth = 0
            in_string = False
            escape_next = False
            end = -1
            for i in range(start, len(self._buf)):
                ch = self._buf[i]
                if escape_next:
                    escape_next = False
                    continue
                if ch == "\\" and in_string:
                    escape_next = True
                    continue
                if ch == '"':
                    in_string = not in_string
                elif not in_string:
                    if ch == "{":
                        depth += 1
                    elif ch == "}":
                        depth -= 1
                        if depth == 0:
                            end = i
                            break

            if end == -1:
                # Incomplete object; discard any non-JSON preamble before `start`
                if start > 0:
                    self._buf = self._buf[start:]
                break

            candidate = self._buf[start : end + 1]
            self._buf = self._buf[end + 1 :]
            try:
                parsed = json.loads(candidate)
                if isinstance(parsed, dict):
                    extracted.append(parsed)
            except json.JSONDecodeError:
                continue

        return extracted


def _expand_composite_blueprint(obj: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Recover commands when an LLM ignores NDJSON and emits a single composite JSON object."""
    commands: List[Dict[str, Any]] = []
    if isinstance(obj.get("commands"), list):
        return [c for c in obj["commands"] if isinstance(c, dict)]

    if obj.get("board_title") or obj.get("title"):
        commands.append({"op": "set_title", "title": obj.get("board_title") or obj.get("title")})

    zones = obj.get("zones") or obj.get("clusters") or []
    if isinstance(zones, list):
        for idx, z in enumerate(zones, start=1):
            if not isinstance(z, dict):
                continue
            zid = str(z.get("zone_id") or z.get("id") or f"z{idx}")
            commands.append({
                "op": "create_zone",
                "zone_id": zid,
                "title": z.get("title") or f"Zone {idx}",
                "color": z.get("color") or _normalize_zone_color(None, idx - 1),
                "description": z.get("description") or "",
            })
            for did in z.get("doc_ids") or z.get("papers") or []:
                if isinstance(did, str):
                    commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
                elif isinstance(did, dict) and did.get("doc_id"):
                    commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did["doc_id"]})

    notes = obj.get("paper_notes") or obj.get("notes") or []
    if isinstance(notes, list):
        for n in notes:
            if isinstance(n, dict) and n.get("doc_id"):
                commands.append({
                    "op": "add_paper_note",
                    "doc_id": n["doc_id"],
                    "title": n.get("title") or "",
                    "content": n.get("content") or n.get("summary_markdown") or n.get("summary") or "",
                    "tags": n.get("tags") or [],
                })

    ext_papers = obj.get("external_papers") or obj.get("recommended_papers") or obj.get("recommendations") or []
    if isinstance(ext_papers, list):
        for idx, ep in enumerate(ext_papers, start=1):
            if isinstance(ep, dict) and ep.get("title"):
                commands.append({
                    "op": "add_external_paper",
                    "ext_id": str(ep.get("ext_id") or ep.get("id") or f"ext_{idx}"),
                    "zone_id": str(ep.get("zone_id") or ""),
                    "title": ep.get("title") or "",
                    "authors": ep.get("authors") or "",
                    "year": str(ep.get("year") or ""),
                    "summary": ep.get("summary") or ep.get("content") or ep.get("reason") or "",
                    "tags": ep.get("tags") or [],
                })

    rels = obj.get("relationships") or obj.get("connectors") or obj.get("relations") or []
    if isinstance(rels, list):
        for r in rels:
            if isinstance(r, dict):
                commands.append({
                    "op": "connect_papers",
                    "from_doc_id": r.get("from_doc_id") or r.get("from") or r.get("source"),
                    "to_doc_id": r.get("to_doc_id") or r.get("to") or r.get("target"),
                    "relation_type": r.get("relation_type") or r.get("type") or "related",
                    "label": r.get("label") or "",
                    "explanation": r.get("explanation") or r.get("description") or r.get("reason") or "",
                })

    mtx = obj.get("comparison_matrix") or obj.get("matrix")
    if isinstance(mtx, dict) and mtx.get("columns"):
        commands.append({
            "op": "add_matrix",
            "title": mtx.get("title") or "Comparison Matrix",
            "columns": mtx.get("columns") or [],
            "rows": mtx.get("rows") or [],
        })

    synth = obj.get("synthesis_note") or obj.get("synthesis")
    if isinstance(synth, dict) and (synth.get("content") or synth.get("content_markdown")):
        commands.append({
            "op": "add_synthesis",
            "title": synth.get("title") or "Synthesis",
            "content": synth.get("content") or synth.get("content_markdown") or "",
        })

    return commands


def _normalize_title_words(title: str) -> Set[str]:
    return {w for w in re.findall(r"[a-z0-9가-힣]{2,}", (title or "").lower())}


def _build_arxiv_search_url(title: str) -> str:
    return f"https://arxiv.org/search/?query={quote_plus(title[:160])}&searchtype=title"


def _build_scholar_search_url(title: str) -> str:
    return f"https://scholar.google.com/scholar?q={quote_plus(title[:160])}"


async def _enrich_external_paper_command(cmd: Dict[str, Any], language: str, lookup: bool = True) -> Dict[str, Any]:
    """Verify an external recommended paper via OpenAlex (arXiv preferred) and format its Markdown card."""
    from services.reference_linker import resolve_reference

    labels = _ui_labels(language)
    title = cmd["title"]
    year = cmd.get("year") or ""
    authors = cmd.get("authors") or ""
    raw_summary = cmd.get("summary") or ""

    verified_url = ""
    verified_year = year
    verified_title = title
    url_verified = False

    query = f"{title} {year}".strip()
    try:
        resolved = await asyncio.wait_for(resolve_reference(query), timeout=EXTERNAL_RESOLVE_TIMEOUT_SECONDS) if lookup else None
        if isinstance(resolved, dict) and resolved.get("url"):
            verified_url = str(resolved["url"]).strip()
            if resolved.get("title"):
                verified_title = _clean_text(resolved["title"], 140)
            if resolved.get("year"):
                verified_year = str(resolved["year"])
            url_verified = True
    except Exception as exc:
        logger.debug("External paper OpenAlex lookup skipped/failed for '%s': %s", title, exc)

    arxiv_search_url = _build_arxiv_search_url(verified_title)
    scholar_url = _build_scholar_search_url(verified_title)
    primary_url = verified_url or arxiv_search_url

    # Build crisp Markdown card header with verified arXiv/paper link or safe search links
    meta_parts = []
    if authors:
        meta_parts.append(authors)
    if verified_year:
        meta_parts.append(verified_year)
    meta_line = f"**{' · '.join(meta_parts)}**\n\n" if meta_parts else ""

    if url_verified:
        link_label = labels["arxiv_open"] if "arxiv.org" in primary_url else labels["open_paper"]
        links_md = f"🔗 [{link_label}]({primary_url}) · [Google Scholar]({scholar_url})"
    else:
        links_md = f"🔎 [{labels['search_arxiv']}]({arxiv_search_url}) · [Google Scholar]({scholar_url})"

    badge_line = f"> 🌐 **{labels['external_badge']}** · {links_md}"

    body_md = f"{badge_line}\n\n{meta_line}{raw_summary}".strip()
    tags = list(cmd.get("tags") or [])
    if url_verified and "arxiv.org" in primary_url and "arXiv" not in tags:
        tags.insert(0, "arXiv")
    if "external-rec" not in tags:
        tags.append("external-rec")

    return {
        **cmd,
        "title": verified_title,
        "year": verified_year,
        "url": primary_url,
        "scholar_url": scholar_url,
        "url_verified": url_verified,
        "content": body_md[:4500],
        "tags": tags[:6],
    }


class _CommandValidator:
    """Validates, sanitizes, and tracks streamed whiteboard commands against ownership boundaries."""

    def __init__(
        self,
        digests: List[Dict[str, Any]],
        *,
        include_notes: bool,
        include_relations: bool,
        include_matrix: bool,
        include_synthesis: bool,
        include_external_recommendations: bool = False,
        language: str,
    ) -> None:
        self.digests_by_id: Dict[str, Dict[str, Any]] = {d["doc_id"]: d for d in digests}
        self.allowed_doc_ids: Set[str] = set(self.digests_by_id.keys())
        self.library_title_word_sets: List[Set[str]] = [
            _normalize_title_words(d["title"]) for d in digests if d.get("title")
        ]
        self.include_notes = include_notes
        self.include_relations = include_relations
        self.include_matrix = include_matrix
        self.include_synthesis = include_synthesis
        self.include_external_recommendations = include_external_recommendations
        self.language = language
        self.labels = _ui_labels(language)

        self.zone_order: List[str] = []
        self.zone_set: Set[str] = set()
        self.placed_doc_ids: Set[str] = set()
        self.noted_doc_ids: Set[str] = set()
        self.external_ids: Set[str] = set()
        self.external_title_word_sets: List[Set[str]] = []
        self.seen_edges: Set[Tuple[str, str]] = set()
        self.has_title = False
        self.has_matrix = False
        self.has_synthesis = False

        self.counts = {
            "zones": 0,
            "papers": 0,
            "notes": 0,
            "external_papers": 0,
            "connectors": 0,
            "has_matrix": False,
            "has_synthesis": False,
        }

    def _ensure_wikilink(self, doc_id: str, content: str) -> str:
        if f"[[{doc_id}" in content:
            return content
        title = _clean_text(self.digests_by_id[doc_id]["title"], 52)
        ref = f"[[{doc_id}#p1|{title}]]"
        prefix = f"> 📄 {ref}\n\n"
        return prefix + content

    def process(self, raw_cmd: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Validate one raw command; may return 0, 1, or 2 normalized commands (e.g. auto-creating a zone)."""
        if not isinstance(raw_cmd, dict):
            return []
        op = str(raw_cmd.get("op") or "").strip().lower()
        if op not in ALLOWED_OPS:
            return []

        emitted: List[Dict[str, Any]] = []

        if op == "set_title":
            if self.has_title:
                return []
            title = _clean_text(raw_cmd.get("title"), 100)
            if not title:
                return []
            self.has_title = True
            emitted.append({"op": "set_title", "title": title})
            return emitted

        if op == "create_zone":
            zone_id = _clean_text(raw_cmd.get("zone_id") or f"z{len(self.zone_order) + 1}", 40)
            if zone_id in self.zone_set:
                return []
            idx = len(self.zone_order)
            title = _clean_text(raw_cmd.get("title"), 80) or self.labels["zone_n"].format(num=idx + 1)
            color = _normalize_zone_color(raw_cmd.get("color"), idx)
            description = _clean_text(raw_cmd.get("description"), 220)
            self.zone_set.add(zone_id)
            self.zone_order.append(zone_id)
            self.counts["zones"] += 1
            emitted.append({
                "op": "create_zone",
                "zone_id": zone_id,
                "title": title,
                "color": color,
                "description": description,
            })
            return emitted

        if op == "add_paper":
            doc_id = str(raw_cmd.get("doc_id") or "").strip()
            if doc_id not in self.allowed_doc_ids or doc_id in self.placed_doc_ids:
                return []
            zone_id = _clean_text(raw_cmd.get("zone_id"), 40)
            if not zone_id or zone_id not in self.zone_set:
                if self.zone_order:
                    zone_id = self.zone_order[-1]
                else:
                    zone_id = "z1"
                    emitted.extend(self.process({
                        "op": "create_zone",
                        "zone_id": zone_id,
                        "title": self.labels["core_papers_zone"],
                        "color": "blue",
                    }))
            self.placed_doc_ids.add(doc_id)
            self.counts["papers"] += 1
            emitted.append({"op": "add_paper", "zone_id": zone_id, "doc_id": doc_id})
            return emitted

        if op == "add_paper_note":
            if not self.include_notes:
                return []
            doc_id = str(raw_cmd.get("doc_id") or "").strip()
            if doc_id not in self.allowed_doc_ids or doc_id in self.noted_doc_ids:
                return []
            # If the LLM emitted a note before add_paper, ensure the paper is placed first
            if doc_id not in self.placed_doc_ids:
                emitted.extend(self.process({
                    "op": "add_paper",
                    "zone_id": self.zone_order[-1] if self.zone_order else "z1",
                    "doc_id": doc_id,
                }))
            content = str(raw_cmd.get("content") or "").strip()
            if not content:
                return emitted
            title = _clean_text(raw_cmd.get("title"), 100) or _clean_text(self.digests_by_id[doc_id]["title"], 72)
            raw_tags = raw_cmd.get("tags") if isinstance(raw_cmd.get("tags"), list) else []
            tags = [_clean_text(t, 28) for t in raw_tags if isinstance(t, str) and t.strip()][:5]
            if "ai-note" not in tags:
                tags.append("ai-note")
            self.noted_doc_ids.add(doc_id)
            self.counts["notes"] += 1
            emitted.append({
                "op": "add_paper_note",
                "doc_id": doc_id,
                "title": title,
                "content": self._ensure_wikilink(doc_id, content[:4000]),
                "tags": tags,
            })
            return emitted

        if op == "add_external_paper":
            if not self.include_external_recommendations:
                return []
            if len(self.external_ids) >= MAX_EXTERNAL_RECOMMENDATIONS:
                return []
            title = _clean_text(raw_cmd.get("title"), 140)
            if not title:
                return []
            # Skip duplicates of papers already in the user's library or already recommended
            cand_words = _normalize_title_words(title)
            if cand_words:
                for existing_words in self.library_title_word_sets + self.external_title_word_sets:
                    if existing_words and len(cand_words & existing_words) / max(1, min(len(cand_words), len(existing_words))) >= 0.75:
                        return []
            raw_ext_id = re.sub(r"[^A-Za-z0-9_-]", "", str(raw_cmd.get("ext_id") or "").strip())
            if not raw_ext_id or not raw_ext_id.startswith("ext_") or raw_ext_id in self.external_ids or raw_ext_id in self.allowed_doc_ids:
                ext_id = f"ext_{len(self.external_ids) + 1}"
            else:
                ext_id = raw_ext_id[:32]
            zone_id = _clean_text(raw_cmd.get("zone_id"), 40)
            if not zone_id or zone_id not in self.zone_set:
                ext_zone_id = "z_external_rec"
                if ext_zone_id not in self.zone_set:
                    emitted.extend(self.process({
                        "op": "create_zone",
                        "zone_id": ext_zone_id,
                        "title": self.labels["external_zone_title"],
                        "color": "amber",
                        "description": self.labels["external_zone_desc"],
                    }))
                zone_id = ext_zone_id
            summary = str(raw_cmd.get("summary") or raw_cmd.get("content") or raw_cmd.get("reason") or "").strip()
            if not summary:
                summary = self.labels["external_default_summary"]
            authors = _clean_text(raw_cmd.get("authors"), 120)
            year = re.sub(r"[^0-9]", "", str(raw_cmd.get("year") or ""))[:4]
            raw_tags = raw_cmd.get("tags") if isinstance(raw_cmd.get("tags"), list) else []
            tags = [_clean_text(t, 28) for t in raw_tags if isinstance(t, str) and t.strip()][:4]
            self.external_ids.add(ext_id)
            if cand_words:
                self.external_title_word_sets.append(cand_words)
            self.counts["external_papers"] += 1
            emitted.append({
                "op": "add_external_paper",
                "ext_id": ext_id,
                "zone_id": zone_id,
                "title": title,
                "authors": authors,
                "year": year,
                "summary": summary[:3500],
                "tags": tags,
            })
            return emitted

        if op == "connect_papers":
            if not self.include_relations:
                return []
            from_id = str(raw_cmd.get("from_doc_id") or "").strip()
            to_id = str(raw_cmd.get("to_doc_id") or "").strip()
            valid_nodes = self.allowed_doc_ids | self.external_ids
            if (
                from_id not in valid_nodes
                or to_id not in valid_nodes
                or from_id == to_id
            ):
                return []
            pair_key = (from_id, to_id)
            reverse_key = (to_id, from_id)
            if pair_key in self.seen_edges or reverse_key in self.seen_edges:
                return []
            rel_type = _normalize_relation_type(raw_cmd.get("relation_type"))
            label = _clean_text(raw_cmd.get("label"), 48)
            explanation = _clean_text(raw_cmd.get("explanation") or raw_cmd.get("description"), 500)
            if not label:
                label = rel_type
            self.seen_edges.add(pair_key)
            self.counts["connectors"] += 1
            emitted.append({
                "op": "connect_papers",
                "from_doc_id": from_id,
                "to_doc_id": to_id,
                "relation_type": rel_type,
                "label": label,
                "explanation": explanation,
            })
            return emitted

        if op == "add_matrix":
            if not self.include_matrix or self.has_matrix:
                return []
            raw_cols = raw_cmd.get("columns")
            raw_rows = raw_cmd.get("rows")
            if not isinstance(raw_cols, list) or len(raw_cols) < 2 or not isinstance(raw_rows, list) or not raw_rows:
                return []
            cols = [_clean_text(c, 40) or f"Col {i + 1}" for i, c in enumerate(raw_cols[:7])]
            rows: List[List[str]] = []
            for row in raw_rows[: MAX_AUTO_BUILD_PAPERS + 2]:
                if isinstance(row, list):
                    padded = [_clean_text(row[i] if i < len(row) else "", 160) for i in range(len(cols))]
                    rows.append(padded)
            if not rows:
                return []
            title = _clean_text(raw_cmd.get("title"), 100) or self.labels["matrix_title"]
            self.has_matrix = True
            self.counts["has_matrix"] = True
            emitted.append({
                "op": "add_matrix",
                "title": title,
                "columns": cols,
                "rows": rows,
            })
            return emitted

        if op == "add_synthesis":
            if not self.include_synthesis or self.has_synthesis:
                return []
            content = str(raw_cmd.get("content") or "").strip()
            if not content:
                return []
            title = _clean_text(raw_cmd.get("title"), 100) or self.labels["synthesis_full_title"]
            self.has_synthesis = True
            self.counts["has_synthesis"] = True
            emitted.append({
                "op": "add_synthesis",
                "title": title,
                "content": content[:5000],
            })
            return emitted

        return []


def _build_metadata_note_content(digest: Dict[str, Any], language: str) -> str:
    labels = _ui_labels(language)
    lines: List[str] = []
    if digest["summary"]:
        lines.append(f"### {labels['core_summary']}\n{digest['summary']}")
    if digest["concepts"]:
        lines.append(
            f"### {labels['key_concepts']}\n"
            + ", ".join(f"`{c}`" for c in digest["concepts"][:6])
        )
    if digest["memos"]:
        lines.append(
            f"### {labels['my_notes']}\n"
            + "\n".join(f"- {m}" for m in digest["memos"][:3])
        )
    if not lines:
        lines.append(
            f"### {labels['paper_overview']}\n"
            + labels["pages_line"].format(pages=digest["total_pages"])
        )
    return "\n\n".join(lines)


def _build_seed_connector_command(seed_doc_id: str, rel: Dict[str, Any]) -> Dict[str, Any]:
    other_id = rel["doc_id"]
    direction = rel.get("direction") or "undirected"
    if direction == "to_seed":
        from_id, to_id = other_id, seed_doc_id
    else:
        from_id, to_id = seed_doc_id, other_id
    return {
        "op": "connect_papers",
        "from_doc_id": from_id,
        "to_doc_id": to_id,
        "relation_type": rel.get("relation_type") or "related",
        "label": rel.get("label") or "Related",
        "explanation": rel.get("reason") or "",
    }


def _build_deterministic_fallback_commands(
    digests: List[Dict[str, Any]],
    signals: Dict[str, Any],
    *,
    include_notes: bool,
    include_relations: bool,
    include_matrix: bool,
    include_synthesis: bool,
    language: str = "en",
    seed_doc_id: Optional[str] = None,
    seed_related: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Pure Research Graph + metadata fallback so the board is always useful even if LLM output fails."""
    labels = _ui_labels(language)
    digest_by_id = {d["doc_id"]: d for d in digests}

    # Seed-centered deterministic layout: Zone 1 = Anchor Paper, Zones 2+ = Related papers grouped by relation source
    if seed_doc_id and seed_doc_id in digest_by_id:
        seed_d = digest_by_id[seed_doc_id]
        seed_rel_by_id = {r["doc_id"]: r for r in (seed_related or [])}
        commands: List[Dict[str, Any]] = [
            {
                "op": "set_title",
                "title": _clean_text(labels["seed_map_title"].format(title=seed_d["title"]), 96),
            },
            {
                "op": "create_zone",
                "zone_id": "z1",
                "title": labels["anchor_zone_title"],
                "color": "blue",
                "description": _clean_text(seed_d["title"], 180),
            },
            {"op": "add_paper", "zone_id": "z1", "doc_id": seed_doc_id},
        ]
        if include_notes:
            commands.append({
                "op": "add_paper_note",
                "doc_id": seed_doc_id,
                "title": _clean_text(seed_d["title"], 72),
                "content": _build_metadata_note_content(seed_d, language),
                "tags": ["anchor"] + (seed_d["categories"][:2] or seed_d["concepts"][:2]),
            })

        related_ids = [d["doc_id"] for d in digests if d["doc_id"] != seed_doc_id]
        lineage_bucket = [
            did for did in related_ids
            if (seed_rel_by_id.get(did) or {}).get("source") in {"citation", "cited_by", "user_link", "bib_coupling"}
        ]
        lineage_set = set(lineage_bucket)
        both_bucket = [
            did for did in related_ids
            if did not in lineage_set and (seed_rel_by_id.get(did) or {}).get("match_axis") == "both"
        ]
        both_set = set(both_bucket)
        domain_bucket = [
            did for did in related_ids
            if did not in lineage_set and did not in both_set and (seed_rel_by_id.get(did) or {}).get("match_axis") == "domain"
        ]
        domain_set = set(domain_bucket)
        method_bucket = [
            did for did in related_ids
            if did not in lineage_set and did not in both_set and did not in domain_set and (seed_rel_by_id.get(did) or {}).get("match_axis") == "method"
        ]
        method_set = set(method_bucket)
        other_bucket = [
            did for did in related_ids
            if did not in lineage_set and did not in both_set and did not in domain_set and did not in method_set
        ]

        zone_idx = 1
        seed_buckets: List[Tuple[str, str, List[str]]] = []
        if lineage_bucket:
            seed_buckets.append((labels["bucket_lineage"], "violet", lineage_bucket))
        if both_bucket:
            seed_buckets.append((labels["bucket_both"], "emerald", both_bucket))
        if domain_bucket:
            seed_buckets.append((labels["bucket_domain"], "amber", domain_bucket))
        if method_bucket:
            seed_buckets.append((labels["bucket_method"], "rose", method_bucket))
        if other_bucket:
            seed_buckets.append((labels["bucket_other"], "neutral", other_bucket))

        for label, color, member_ids in seed_buckets:
            zone_idx += 1
            zid = f"z{zone_idx}"
            commands.append({
                "op": "create_zone",
                "zone_id": zid,
                "title": f"{zone_idx}. {label}",
                "color": color,
                "description": labels["seed_bucket_desc"].format(count=len(member_ids)),
            })
            for did in member_ids:
                commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
                if include_notes:
                    d = digest_by_id[did]
                    commands.append({
                        "op": "add_paper_note",
                        "doc_id": did,
                        "title": _clean_text(d["title"], 72),
                        "content": _build_metadata_note_content(d, language),
                        "tags": d["categories"][:2] or d["concepts"][:2],
                    })

        if include_relations:
            for did in related_ids:
                rel = seed_rel_by_id.get(did) or {
                    "doc_id": did,
                    "relation_type": "related",
                    "direction": "from_seed",
                    "label": labels["related_label"],
                    "reason": "",
                }
                commands.append(_build_seed_connector_command(seed_doc_id, rel))

        if include_matrix and digests:
            cols = list(labels["matrix_cols"])
            rows = [
                [
                    _clean_text(d["title"], 70),
                    d["year"] or "-",
                    ", ".join(d["concepts"][:3]) or ", ".join(d["categories"][:2]) or "-",
                    _clean_text(d["summary"] or "-", 140),
                ]
                for d in digests
            ]
            commands.append({
                "op": "add_matrix",
                "title": labels["anchor_matrix_title"],
                "columns": cols,
                "rows": rows,
            })

        if include_synthesis and digests:
            commands.append({
                "op": "add_synthesis",
                "title": labels["anchor_synth_title"],
                "content": (
                    f"### {labels['related_paper_summary_heading']}\n"
                    + labels["anchor_synth_line"].format(title=seed_d["title"], count=len(related_ids))
                ),
            })
        return commands

    docs_stub = [{"id": d["doc_id"], "metadata": {"title": d["title"], "categories": d["categories"]}} for d in digests]
    clusters = _discover_candidate_clusters(docs_stub, signals, max_papers=len(digests), language=language)

    commands: List[Dict[str, Any]] = []
    commands.append({
        "op": "set_title",
        "title": labels["board_title"].format(count=len(digests)),
    })

    assigned: Set[str] = set()
    zone_idx = 0
    for cluster in clusters:
        members = [did for did in cluster["doc_ids"] if did in digest_by_id and did not in assigned]
        if not members:
            continue
        zone_idx += 1
        zid = f"z{zone_idx}"
        commands.append({
            "op": "create_zone",
            "zone_id": zid,
            "title": f"{zone_idx}. {cluster['label']}",
            "color": _normalize_zone_color(None, zone_idx - 1),
            "description": cluster["reason"],
        })
        for did in members:
            assigned.add(did)
            commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
            if include_notes:
                d = digest_by_id[did]
                commands.append({
                    "op": "add_paper_note",
                    "doc_id": did,
                    "title": _clean_text(d["title"], 72),
                    "content": _build_metadata_note_content(d, language),
                    "tags": d["categories"][:2] or d["concepts"][:2],
                })

    leftovers = [d["doc_id"] for d in digests if d["doc_id"] not in assigned]
    if leftovers:
        # Group leftovers by shared primary category when possible so zero-edge libraries still get clean zones
        by_category: Dict[str, List[str]] = {}
        uncategorized: List[str] = []
        for did in leftovers:
            cats = digest_by_id[did].get("categories") or []
            if cats:
                by_category.setdefault(str(cats[0]).strip(), []).append(did)
            else:
                uncategorized.append(did)

        grouped_buckets: List[Tuple[str, List[str]]] = []
        for cat_name, cat_ids in sorted(by_category.items(), key=lambda kv: (-len(kv[1]), kv[0])):
            if len(cat_ids) >= 2 or len(by_category) <= 3:
                grouped_buckets.append((cat_name, cat_ids))
            else:
                uncategorized.extend(cat_ids)
        if uncategorized:
            fallback_label = (
                labels["additional_papers"]
                if (zone_idx > 0 or grouped_buckets)
                else labels["selected_papers"]
            )
            grouped_buckets.append((fallback_label, uncategorized))

        for bucket_label, bucket_ids in grouped_buckets:
            zone_idx += 1
            zid = f"z{zone_idx}"
            commands.append({
                "op": "create_zone",
                "zone_id": zid,
                "title": f"{zone_idx}. {bucket_label}",
                "color": _normalize_zone_color(None, zone_idx - 1),
                "description": "",
            })
            for did in bucket_ids:
                commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
                if include_notes:
                    d = digest_by_id[did]
                    commands.append({
                        "op": "add_paper_note",
                        "doc_id": did,
                        "title": _clean_text(d["title"], 72),
                        "content": _build_metadata_note_content(d, language),
                        "tags": d["categories"][:2] or d["concepts"][:2],
                    })

    if include_relations:
        for edge in signals["edges"][:14]:
            commands.append({
                "op": "connect_papers",
                "from_doc_id": edge["from_doc_id"],
                "to_doc_id": edge["to_doc_id"],
                "relation_type": edge["relation_type"],
                "label": edge["label"],
                "explanation": edge["reason"],
            })

    if include_matrix and digests:
        cols = list(labels["matrix_cols"])
        rows = [
            [
                _clean_text(d["title"], 70),
                d["year"] or "-",
                ", ".join(d["concepts"][:3]) or ", ".join(d["categories"][:2]) or "-",
                _clean_text(d["summary"] or "-", 140),
            ]
            for d in digests
        ]
        commands.append({
            "op": "add_matrix",
            "title": labels["matrix_title"],
            "columns": cols,
            "rows": rows,
        })

    if include_synthesis and digests:
        synth_content = (
            f"### {labels['board_overview_heading']}\n"
            + labels["board_overview_body"].format(count=len(digests), signals=len(signals["edges"]))
        )
        commands.append({
            "op": "add_synthesis",
            "title": labels["synthesis_overview_title"],
            "content": synth_content,
        })

    return commands


async def stream_whiteboard_auto_build(
    username: str,
    *,
    prompt: str = "",
    scope: str = "auto",
    doc_ids: Optional[List[str]] = None,
    folder_id: Optional[str] = None,
    seed_doc_id: Optional[str] = None,
    existing_doc_ids: Optional[List[str]] = None,
    expand_board_related: bool = True,
    max_papers: int = DEFAULT_AUTO_BUILD_PAPERS,
    include_notes: bool = True,
    include_relations: bool = True,
    include_matrix: bool = True,
    include_synthesis: bool = True,
    include_external_recommendations: bool = False,
    language: Optional[str] = None,
    ui_locale: Optional[str] = None,
    relation_mode: str = "all",
    skeleton: bool = False,
    board_links: Optional[List[Dict[str, Any]]] = None,
) -> AsyncGenerator[Dict[str, Any], None]:
    """Stream validated declarative whiteboard commands over SSE.

    `skeleton=True` skips the LLM and emits only the deterministic Research Graph
    layout (zones, papers, connectors). `board_links` lists connectors already drawn
    on the board so the LLM explains them when filling a board in place.
    """
    from services.llm_client import stream_chat
    from services.processing_policy import ensure_documents_processing_allowed, has_local_only
    from services.rate_limiter import enforce_rate_limit

    resolved_lang, label_lang = _resolve_builder_languages(language, username=username, ui_locale=ui_locale)
    labels = _ui_labels(label_lang)
    active_seed_id = (seed_doc_id or "").strip() or None
    docs, signals, seed_related = _select_target_documents(
        username,
        scope=scope,
        doc_ids=doc_ids,
        folder_id=folder_id,
        seed_doc_id=active_seed_id,
        existing_doc_ids=existing_doc_ids,
        expand_board_related=expand_board_related,
        max_papers=max_papers,
        language=label_lang,
        relation_mode=relation_mode,
    )
    if not skeleton:
        ensure_documents_processing_allowed(docs, "whiteboard")
        enforce_rate_limit("chat", username)

    yield {
        "type": "stage",
        "stage": "collecting",
        "paper_count": len(docs),
        "signal_count": len(signals["edges"]),
        "message": (
            labels["stage_collecting_seed"].format(count=max(0, len(docs) - 1))
            if scope == "seed"
            else labels["stage_collecting_general"].format(count=len(docs), signals=len(signals["edges"]))
        ),
    }

    digests = await asyncio.to_thread(_collect_paper_digests, docs, signals)

    effective_seed = active_seed_id if scope == "seed" else None

    if skeleton:
        validator = _CommandValidator(
            digests,
            include_notes=False,
            include_relations=True,
            include_matrix=False,
            include_synthesis=False,
            include_external_recommendations=False,
            language=label_lang,
        )
        for raw_cmd in _build_deterministic_fallback_commands(
            digests,
            signals,
            include_notes=False,
            include_relations=True,
            include_matrix=False,
            include_synthesis=False,
            language=label_lang,
            seed_doc_id=effective_seed,
            seed_related=seed_related,
        ):
            for valid_cmd in validator.process(raw_cmd):
                yield {"type": "command", "command": valid_cmd}
        yield {"type": "done", "summary": {**validator.counts, "used_fallback": False, "skeleton": True}}
        return

    yield {
        "type": "stage",
        "stage": "analyzing",
        "paper_count": len(digests),
        "signal_count": len(signals["edges"]),
        "message": (
            labels["stage_analyzing_seed"].format(count=max(0, len(digests) - 1))
            if scope == "seed"
            else labels["stage_analyzing_general"].format(count=len(digests))
        ),
    }

    system_prompt, user_message = _build_auto_build_prompts(
        digests,
        signals["edges"],
        user_prompt=prompt,
        include_notes=include_notes,
        include_relations=include_relations,
        include_matrix=include_matrix,
        include_synthesis=include_synthesis,
        include_external_recommendations=include_external_recommendations,
        language=resolved_lang,
        seed_doc_id=effective_seed,
        seed_related=seed_related,
        relation_mode=relation_mode,
        board_links=board_links,
    )

    validator = _CommandValidator(
        digests,
        include_notes=include_notes,
        include_relations=include_relations,
        include_matrix=include_matrix,
        include_synthesis=include_synthesis,
        include_external_recommendations=include_external_recommendations,
        language=label_lang,
    )
    extractor = _IncrementalJsonExtractor()
    raw_chunks: List[str] = []
    emitted_any = False
    used_fallback = False
    llm_error: Optional[str] = None

    async def _finalize_command(cmd: Dict[str, Any]) -> Dict[str, Any]:
        if cmd.get("op") == "add_external_paper":
            # A local model saw local-only papers, so its suggestions must not reach OpenAlex.
            return await _enrich_external_paper_command(cmd, label_lang, lookup=not has_local_only(docs))
        return cmd

    try:
        async for token in stream_chat(
            system_prompt=system_prompt,
            history_messages=[{"role": "user", "content": user_message}],
            config_group="whiteboard",
        ):
            raw_chunks.append(token)
            for obj in extractor.feed(token):
                candidate_cmds = [obj] if obj.get("op") in ALLOWED_OPS else _expand_composite_blueprint(obj)
                for raw_cmd in candidate_cmds:
                    for valid_cmd in validator.process(raw_cmd):
                        emitted_any = True
                        yield {"type": "command", "command": await _finalize_command(valid_cmd)}
    except Exception as exc:
        llm_error = str(exc)
        logger.warning("Auto-whiteboard LLM stream failed (emitted_any=%s): %s", emitted_any, exc)

    # Layer 2 fallback: try parsing the full accumulated output if incremental extraction yielded nothing
    if not emitted_any and raw_chunks:
        full_text = "".join(raw_chunks).strip()
        cleaned = re.sub(r"^```(?:json|ndjson)?\s*", "", full_text)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
        try:
            parsed = json.loads(cleaned)
            recovered: List[Dict[str, Any]] = []
            if isinstance(parsed, list):
                recovered = [item for item in parsed if isinstance(item, dict)]
            elif isinstance(parsed, dict):
                recovered = [parsed] if parsed.get("op") in ALLOWED_OPS else _expand_composite_blueprint(parsed)
            for raw_cmd in recovered:
                for valid_cmd in validator.process(raw_cmd):
                    emitted_any = True
                    yield {"type": "command", "command": await _finalize_command(valid_cmd)}
        except Exception:
            pass

    # Layer 3 fallback: deterministic Research Graph layout if LLM produced 0 valid commands
    if not emitted_any:
        used_fallback = True
        yield {
            "type": "warning",
            "code": "llm_fallback_graph",
            "message": labels["warning_fallback"],
            "detail": llm_error or "",
        }
        fallback_cmds = _build_deterministic_fallback_commands(
            digests,
            signals,
            include_notes=include_notes,
            include_relations=include_relations,
            include_matrix=include_matrix,
            include_synthesis=include_synthesis,
            language=label_lang,
            seed_doc_id=effective_seed,
            seed_related=seed_related,
        )
        for raw_cmd in fallback_cmds:
            for valid_cmd in validator.process(raw_cmd):
                yield {"type": "command", "command": await _finalize_command(valid_cmd)}
        # In fallback mode, surface cached verified OpenAlex reading recommendations if requested
        if include_external_recommendations:
            try:
                from services.knowledge_graph import get_cached_reading_recommendations
                cached_recs = await get_cached_reading_recommendations(username, target_lang=resolved_lang) or []
            except Exception:
                cached_recs = []
            anchor_id = effective_seed or (digests[0]["doc_id"] if digests else None)
            for idx, rec in enumerate(cached_recs[:MAX_EXTERNAL_RECOMMENDATIONS], start=1):
                if not isinstance(rec, dict) or not rec.get("title"):
                    continue
                ext_raw = {
                    "op": "add_external_paper",
                    "ext_id": f"ext_{idx}",
                    "title": rec.get("title"),
                    "year": str(rec.get("year") or ""),
                    "summary": str(rec.get("reason") or ""),
                }
                for valid_cmd in validator.process(ext_raw):
                    final_cmd = await _finalize_command(valid_cmd)
                    yield {"type": "command", "command": final_cmd}
                    if include_relations and anchor_id and final_cmd.get("op") == "add_external_paper":
                        for conn_cmd in validator.process({
                            "op": "connect_papers",
                            "from_doc_id": anchor_id,
                            "to_doc_id": final_cmd["ext_id"],
                            "relation_type": "related",
                            "label": labels["rec_next_read"],
                            "explanation": str(rec.get("reason") or ""),
                        }):
                            yield {"type": "command", "command": conn_cmd}
    else:
        # Completeness safety net: place any selected paper the LLM skipped
        missing_docs = [d for d in digests if d["doc_id"] not in validator.placed_doc_ids]
        if missing_docs:
            target_zone = validator.zone_order[-1] if validator.zone_order else "z_extra"
            if target_zone not in validator.zone_set:
                for valid_cmd in validator.process({
                    "op": "create_zone",
                    "zone_id": target_zone,
                    "title": labels["additional_papers"],
                    "color": "neutral",
                }):
                    yield {"type": "command", "command": valid_cmd}
            for d in missing_docs:
                for valid_cmd in validator.process({"op": "add_paper", "zone_id": target_zone, "doc_id": d["doc_id"]}):
                    yield {"type": "command", "command": valid_cmd}
                if include_notes and d["doc_id"] not in validator.noted_doc_ids:
                    for valid_cmd in validator.process({
                        "op": "add_paper_note",
                        "doc_id": d["doc_id"],
                        "title": _clean_text(d["title"], 72),
                        "content": _build_metadata_note_content(d, label_lang),
                        "tags": d["categories"][:2] or d["concepts"][:2],
                    }):
                        yield {"type": "command", "command": valid_cmd}

        # In seed mode, guarantee every related paper (and external recommendation) connects to the anchor paper
        if include_relations and effective_seed:
            seed_rel_by_id = {r["doc_id"]: r for r in (seed_related or [])}
            for d in digests:
                did = d["doc_id"]
                if did == effective_seed:
                    continue
                if (effective_seed, did) in validator.seen_edges or (did, effective_seed) in validator.seen_edges:
                    continue
                rel = seed_rel_by_id.get(did) or {
                    "doc_id": did,
                    "relation_type": "related",
                    "direction": "from_seed",
                    "label": labels["related_label"],
                    "reason": "",
                }
                for valid_cmd in validator.process(_build_seed_connector_command(effective_seed, rel)):
                    yield {"type": "command", "command": valid_cmd}
            for ext_id in sorted(validator.external_ids):
                if (effective_seed, ext_id) in validator.seen_edges or (ext_id, effective_seed) in validator.seen_edges:
                    continue
                for valid_cmd in validator.process({
                    "op": "connect_papers",
                    "from_doc_id": effective_seed,
                    "to_doc_id": ext_id,
                    "relation_type": "related",
                    "label": labels["rec_paper_label"],
                    "explanation": labels["rec_paper_explanation"],
                }):
                    yield {"type": "command", "command": valid_cmd}
        # If relations requested in non-seed mode but LLM emitted none, supplement from Research Graph signals
        elif include_relations and validator.counts["connectors"] == 0 and signals["edges"]:
            for edge in signals["edges"][:10]:
                for valid_cmd in validator.process({
                    "op": "connect_papers",
                    "from_doc_id": edge["from_doc_id"],
                    "to_doc_id": edge["to_doc_id"],
                    "relation_type": edge["relation_type"],
                    "label": edge["label"],
                    "explanation": edge["reason"],
                }):
                    yield {"type": "command", "command": valid_cmd}

    yield {
        "type": "done",
        "summary": {
            **validator.counts,
            "used_fallback": used_fallback,
        },
    }
