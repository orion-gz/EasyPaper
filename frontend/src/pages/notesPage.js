// ── Notes 페이지 ──────────────────────────────────────────────────────
// 뷰어에서 남긴 메모/하이라이트/언더라인을 논문별로 모아 "읽기 전용"으로
// 보여준다. 이 페이지에서는 주석을 새로 만들거나 편집할 수 없다 - 오직
// 뷰어에서 이미 만든 것을 조회하고, 클릭하면 해당 논문 뷰어로 이동한다.
//
// 데이터 출처는 서버 snapshot이며 localStorage는 즉시 표시와 오프라인 작업
// 보존에 사용한다. 화면을 열 때 각 문서를 동기화한 결과를 집계한다.

import '../styles/notes.css'
import { fetchLibrary, fetchPrimer } from '../library.js'
import { putDocumentExternalNotes } from '../bibliographyApi.js'
import { deleteArtifactAPI, listArtifactsAPI, updateArtifactAPI } from '../api.js'
import { syncDocumentAnnotations } from '../annotationSync.js'
import { icon } from '../icons.js'
import { skel, skeletonLabel, skeletonLines } from '../statusState.js'
import { lastActivityIso } from '../readPages.js'
import { formatTranslationHtml, formatMarkdownLatexHtml, applyKatexToElement } from '../textFormat.js'
import { documentTypeLabel } from '../documentModes.js'
import { formatDate, formatRelativeTime as intlFormatRelativeTime, t } from '../i18n.js'
import { getModeSetting } from '../modeSettings.js'
import { bindAdaptiveBriefing, hasAdaptiveBriefing, renderAdaptiveBriefingHtml } from '../adaptiveBriefing.js'
import { briefVisualEnabled, mountBriefVisual } from '../briefVisual.js'
import { cleanupA2uiSurfaces, renderA2uiSurface } from '../a2ui/a2uiRenderer.js'
import { exportArtifactHtml, exportArtifactPng } from '../a2ui/artifactExport.js'
import { canExportArtifactPng, sortArtifactsPinnedFirst } from '../artifactsModel.js'
import { bindSlidingIndicator, enableAutoAnimate, animateDirectionalReveal, pulseIconPop } from '../interactiveUi.js'
import { installPaneResizer } from '../paneResizer.js'
import {
  buildPaperNotesSummary,
  normalizeExternalNotesList,
  upsertExternalNote,
  removeExternalNote,
  serializeExternalNotesPayload,
  renderDocumentNotesHtml,
  notesSubtabDirection,
} from '../documentNotes.js'

export { notesSubtabDirection }

let renderGeneration = 0
let artifactsLoadGeneration = 0
let artifactCountsGeneration = 0
let activeDocumentMode = 'research'

// Never pass a fallback string as the 2nd param of i18n's t().
const tr = (key, fallback, params) => {
  const val = params ? t(key, params) : t(key)
  if (!val || val === key) return fallback
  const bare = key.includes(':') ? key.split(':').slice(1).join(':') : key
  return val === bare ? fallback : val
}

function formatArtifactRelativeTime(isoString) {
  if (!isoString) return ''
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return ''
  const diffMs = Date.now() - date.getTime()
  const day = Math.floor(diffMs / 86_400_000)
  if (day >= 7) return formatDate(date, { year: 'numeric', month: 'short', day: 'numeric' })
  return intlFormatRelativeTime(date)
}

const artifactKindLabel = (kind) => (kind === 'sandbox_visual' ? 'HTML' : 'A2UI')

function artifactSourceLabel(sourceKind) {
  if (sourceKind === 'brief') return tr('chat:artifacts.sourceBrief', 'Brief')
  if (sourceKind === 'manual') return tr('chat:artifacts.sourceManual', '수동')
  if (sourceKind === 'chat_compare') return tr('chat:artifacts.sourceCompare', '비교 채팅')
  if (sourceKind === 'chat_graph') return tr('chat:artifacts.sourceGraph', '그래프 채팅')
  if (sourceKind === 'chat_whiteboard') return tr('chat:artifacts.sourceWhiteboard', '화이트보드')
  if (sourceKind === 'chat_paper2code') return tr('chat:artifacts.sourcePaper2Code', 'Paper2Code')
  return tr('chat:artifacts.sourceChat', '채팅')
}

const pngDisabledHint = () =>
  tr('chat:artifacts.pngDisabledSandbox', '보안 설정 또는 로컬 전용 문서에서는 PNG 내보내기를 사용할 수 없습니다')

const announceArtifactUpdated = (artifactId) =>
  document.dispatchEvent(new CustomEvent('easypaper:artifacts-updated', { detail: { artifactId, from: 'notesPage' } }))

function notesCopy(researchCopy, generalCopy) {
  return activeDocumentMode === 'general' ? generalCopy : researchCopy
}

// 뷰어의 플로팅 메모 색상 이름을 Notes 카드에서 사용하는 실제 accent 색상으로
// 맞춘다. default는 사용자가 설정한 앱 accent를 그대로 사용한다.
const MEMO_ACCENT_COLORS = {
  yellow: '#eab308',
  green: '#10b981',
  blue: '#3b82f6',
  red: '#f43f5e',
}

// 즐겨찾기는 서버에 저장되는 필드가 아니라 Library 페이지가 이미 쓰고 있는
// 로컬 전용 상태다(백엔드에 star/favorite 필드가 없음 - Library 리스킨 때 같은
// 이유로 로컬로 구현됨). 같은 localStorage 키를 그대로 읽고 써서 Library와
// Notes 양쪽에서 즐겨찾기 상태가 항상 동일하게 보이도록 한다.
const FAVORITES_KEY = 'easypaper_library_favorites'
function getFavoriteIds() {
  try { return new Set(JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]')) } catch { return new Set() }
}
function isFavoriteDoc(docId) { return getFavoriteIds().has(docId) }
function toggleFavoriteDoc(docId) {
  const ids = getFavoriteIds()
  if (ids.has(docId)) ids.delete(docId); else ids.add(docId)
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(Array.from(ids)))
  return ids.has(docId)
}

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ── 모듈 상태 (페이지를 재방문해도 마지막 선택/탭/검색어를 기억한다) ──
let allPapers = []          // PaperEntry[] - renderNotesPage()마다 새로 집계
let filterMode = 'all'      // 'all' | 'hasNotes' | 'read' | 'favorites'
let sortMode = 'recent'     // 'recent' | 'title' | 'uploaded'
let searchQuery = ''
let selectedDocId = null
let activeSubtab = 'summary' // 'summary' | 'document-notes' | 'artifacts' | 'memo' | 'highlight' | 'underline' | 'all'
let annotationSortMode = 'page-asc' // 'page-asc' | 'page-desc' | 'newest' | 'oldest'
let docNoteEditingId = null
let docNoteIsAdding = false
let docNoteSaving = false
let docNoteError = ''
let docNoteDraft = null
let docNoteSessionToken = 0
// 쓰던 문서 노트. 다른 논문으로 옮기거나 페이지를 떠나도 저장하거나 취소할 때까지 남긴다.
const keptDocNotes = new Map() // docId -> { isAdding, editingId, draft, error }
// docId -> { status: 'loading' | 'ready' | 'error', items: object[], loadGen: number }
const artifactsCache = new Map()
let confirmDialog = async () => true
let promptDialog = async () => null
let toastFn = () => {}

function resetDocNoteEditorState() {
  docNoteSessionToken += 1
  docNoteEditingId = null
  docNoteIsAdding = false
  docNoteSaving = false
  docNoteError = ''
  docNoteDraft = null
}

function stashDocNoteEditor() {
  // 저장 중인 노트는 결과를 받은 persistDocumentNotes가 처리한다.
  if (selectedDocId && !docNoteSaving && (docNoteIsAdding || docNoteEditingId)) {
    keptDocNotes.set(selectedDocId, { isAdding: docNoteIsAdding, editingId: docNoteEditingId, draft: docNoteDraft, error: docNoteError })
  }
  resetDocNoteEditorState()
}

function restoreDocNoteEditor() {
  const kept = keptDocNotes.get(selectedDocId)
  if (!kept) return
  keptDocNotes.delete(selectedDocId)
  docNoteIsAdding = kept.isAdding
  docNoteEditingId = kept.editingId
  docNoteDraft = kept.draft
  docNoteError = kept.error
}

// 요약(primer)은 문서당 LLM 호출 비용이 있으므로 탭을 실제로 열었을 때만
// 가져오고, 한 번 가져오면 페이지 재방문 동안 재사용한다.
// [docId, targetLang] -> { status: 'loading'|'ready'|'error', data?: object(primer 전체) }
const summaryCache = new Map()

function summaryCacheKey(docId, targetLang = getModeSetting('targetLang', activeDocumentMode)) {
  return JSON.stringify([docId, targetLang])
}

// ── localStorage 읽기 (main.js loadAnnotations/loadMemos와 동일한 키/형태) ──
function readLocalAnnotations(docId) {
  try {
    const raw = localStorage.getItem(`easypaper_annotations_${docId}`)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

function readLocalMemos(docId) {
  try {
    const raw = localStorage.getItem(`easypaper_memos_${docId}`)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

// 새 데이터는 createdAt을 사용하고, 구버전 메모는 `memo_${Date.now()}` ID에서
// 생성 시각을 역산한다. 구버전 하이라이트/언더라인은 시각 정보가 없으므로
// 저장 배열 순서를 생성순 정렬의 fallback으로 사용한다.
function memoTimestamp(memo) {
  const stored = memo && (memo.createdAt || memo.created_at)
  if (stored) {
    const d = new Date(stored)
    if (!isNaN(d.getTime())) return d
  }
  const m = /^memo_(\d+)/.exec(String((memo && memo.id) || ''))
  if (!m) return null
  const d = new Date(Number(m[1]))
  return isNaN(d.getTime()) ? null : d
}

function annotationTimestamp(annotation) {
  const stored = annotation && (annotation.createdAt || annotation.created_at)
  if (!stored) return null
  const d = new Date(stored)
  return isNaN(d.getTime()) ? null : d
}

function formatTs(d) {
  if (!d) return ''
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 논문 하나에 대한 메모/하이라이트/언더라인(page_<N>)과 문서 단위 external_notes를
// 독립적으로 집계한다.
function buildPaperEntry(doc) {
  const summary = buildPaperNotesSummary({ doc, annotationsByPage: readLocalAnnotations(doc.id), memosByPage: readLocalMemos(doc.id) })

  const meta = doc.metadata || {}
  const title = meta.title || doc.filename
  const author = meta.author || ''
  const categories = meta.categories || []
  const read = meta.read === true

  return {
    doc,
    title,
    author,
    categories,
    read,
    favorite: isFavoriteDoc(doc.id),
    counts: { ...summary.counts, artifacts: 0 },
    items: summary.items,
    externalNotes: summary.externalNotes,
    hasAnyNotes: summary.hasAnyNotes,
  }
}

function totalCount(entry) {
  return entry.counts.memo + entry.counts.highlight + entry.counts.underline
}

function entryHasNotes(entry) {
  return totalCount(entry) + (entry.counts.externalNotes || 0) > 0
}

// ── 좌측 논문 목록 ────────────────────────────────────────────────────
function timestamp(iso) {
  const value = new Date(iso || 0).getTime()
  return Number.isNaN(value) ? 0 : value
}

function comparePaperTitles(a, b) {
  return (a.title || '').localeCompare(b.title || '', 'ko')
}

function sortPapers(entries) {
  return entries.slice().sort((a, b) => {
    if (sortMode === 'title') return comparePaperTitles(a, b)

    const aDoc = a.doc || {}
    const bDoc = b.doc || {}
    const aIso = sortMode === 'uploaded'
      ? aDoc.created_at
      : lastActivityIso(aDoc.metadata || {}, aDoc.created_at)
    const bIso = sortMode === 'uploaded'
      ? bDoc.created_at
      : lastActivityIso(bDoc.metadata || {}, bDoc.created_at)
    return timestamp(bIso) - timestamp(aIso) || comparePaperTitles(a, b)
  })
}

export function getNotesAiContext() {
  return { selectedDocIds: selectedDocId ? [selectedDocId] : [], visibleDocIds: getFilteredPapers().map(e => e.doc.id) }
}

function emitAiContext() {
  document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))
}

function getFilteredPapers() {
  const q = searchQuery.trim().toLowerCase()
  const filtered = allPapers.filter(entry => {
    if (filterMode === 'hasNotes' && !entryHasNotes(entry)) return false
    if (filterMode === 'read' && !entry.read) return false
    if (filterMode === 'favorites' && !entry.favorite) return false
    if (!q) return true
    return entry.title.toLowerCase().includes(q) || (entry.author || '').toLowerCase().includes(q)
  })
  return sortPapers(filtered)
}

function renderThumb(docId, sizePx) {
  return `
    <div class="notes-thumb" style="--notes-thumb-size:${sizePx}px">
      <span class="notes-thumb-fallback">${icon('fileText', Math.round(sizePx * 0.42))}</span>
      <img class="notes-thumb-img" data-doc-id="${escapeHtml(docId)}" src="/api/library/${encodeURIComponent(docId)}/cover" alt="" loading="lazy" />
    </div>
  `
}

function renderPaperRow(entry) {
  const { doc, title, author, categories, counts, favorite } = entry
  const selected = doc.id === selectedDocId
  const metaLine = [author, categories[0]].filter(Boolean).join(' · ')
  return `
    <div class="notes-paper-row ${selected ? 'selected' : ''}" data-doc-id="${escapeHtml(doc.id)}" tabindex="0" role="button">
      ${renderThumb(doc.id, 40)}
      <div class="notes-paper-row-body">
        <div class="notes-paper-row-title">${escapeHtml(title)}</div>
        ${metaLine ? `<div class="notes-paper-row-meta">${escapeHtml(metaLine)}</div>` : ''}
        <div class="notes-paper-row-footer">
          <span class="document-type-chip ${escapeHtml(doc.document_mode || 'research')}">${escapeHtml(documentTypeLabel(null, doc.document_mode || 'research', doc.document_type || 'research_paper'))}</span>
          <div class="notes-paper-row-counts">
            <span class="notes-count-chip" title="하이라이트">${icon('highlighter', 12)}${counts.highlight}</span>
            <span class="notes-count-chip" title="${t('library:article.underline')}">${icon('underline', 12)}${counts.underline}</span>
            <span class="notes-count-chip" title="메모">${icon('edit3', 12)}${counts.memo}</span>
            <span class="notes-count-chip notes-count-chip-docnotes${counts.externalNotes ? '' : ' hidden'}" title="${escapeHtml(t('dashboard:notesDocumentNotesTab'))}">${icon('stickyNote', 12)}<span class="notes-count-chip-val">${counts.externalNotes || 0}</span></span>
          </div>
        </div>
      </div>
      <button type="button" class="notes-fav-btn ${favorite ? 'active' : ''}" data-fav-doc-id="${escapeHtml(doc.id)}" title="${favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}">
        ${icon('star', 15)}
      </button>
    </div>
  `
}

function renderPaperList(root) {
  const listEl = root.querySelector('.notes-paper-list-items')
  const countAllEl = root.querySelector('.notes-filter-count-all')
  const countHasNotesEl = root.querySelector('.notes-filter-count-hasnotes')
  const countReadEl = root.querySelector('.notes-filter-count-read')
  const countFavEl = root.querySelector('.notes-filter-count-fav')
  if (countAllEl) countAllEl.textContent = String(allPapers.length)
  if (countHasNotesEl) countHasNotesEl.textContent = String(allPapers.filter(entryHasNotes).length)
  if (countReadEl) countReadEl.textContent = String(allPapers.filter(e => e.read).length)
  if (countFavEl) countFavEl.textContent = String(allPapers.filter(e => e.favorite).length)

  const filtered = getFilteredPapers()
  // The panel reads the list from module state, so every path (empty search included) tells it.
  emitAiContext()
  if (!listEl) return

  if (filtered.length === 0) {
    const emptyText = allPapers.length === 0
      ? (activeDocumentMode === 'general' ? t('dashboard:notesNoSavedDocuments') : t('dashboard:notesNoSavedPapers'))
      : (activeDocumentMode === 'general' ? t('dashboard:notesNoMatchingDocuments') : t('dashboard:notesNoMatchingPapers'))
    listEl.innerHTML = `<div class="notes-empty">${icon('fileText', 24, 'aria-hidden="true"')}<p>${escapeHtml(emptyText)}</p></div>`
    return
  }
  const existingById = new Map(
    Array.from(listEl.querySelectorAll('.notes-paper-row[data-doc-id]'), row => [row.dataset.docId, row])
  )
  if (existingById.size > 0) {
    const keepIds = new Set(filtered.map(entry => entry.doc.id))
    for (const [id, row] of existingById) {
      if (!keepIds.has(id)) row.remove()
    }
    const temp = document.createElement('div')
    for (const entry of filtered) {
      let row = existingById.get(entry.doc.id)
      if (row) {
        row.classList.toggle('selected', entry.doc.id === selectedDocId)
        const favBtn = row.querySelector('.notes-fav-btn')
        if (favBtn) {
          favBtn.classList.toggle('active', entry.favorite)
          favBtn.title = entry.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'
        }
        const docNotesChip = row.querySelector('.notes-count-chip-docnotes')
        if (docNotesChip) {
          const extCount = entry.counts.externalNotes || 0
          docNotesChip.classList.toggle('hidden', extCount === 0)
          const valEl = docNotesChip.querySelector('.notes-count-chip-val')
          if (valEl) valEl.textContent = String(extCount)
        }
      } else {
        temp.innerHTML = renderPaperRow(entry)
        row = temp.firstElementChild
        if (row) bindThumbFallback(row)
      }
      if (row) listEl.appendChild(row)
    }
  } else {
    listEl.innerHTML = filtered.map(renderPaperRow).join('')
    bindThumbFallback(listEl)
  }
  enableAutoAnimate(listEl)
}

function bindThumbFallback(container) {
  container.querySelectorAll('.notes-thumb-img').forEach(img => {
    img.addEventListener('error', () => { img.style.display = 'none' }, { once: true })
  })
}

// ── 우측 상세 패널 ────────────────────────────────────────────────────
const SUBTABS = [
  { key: 'summary', get label() { return t('dashboard:notesBriefingTab') }, icon: 'lightbulb' },
  { key: 'document-notes', get label() { return t('dashboard:notesDocumentNotesTab') }, icon: 'stickyNote' },
  { key: 'artifacts', get label() { return tr('dashboard:notesArtifactsTab', '아티팩트') }, icon: 'sparkles' },
  { key: 'memo', label: '메모', icon: 'edit3' },
  { key: 'highlight', label: '하이라이트', icon: 'highlighter' },
  { key: 'underline', get label() { return t('library:article.underline') }, icon: 'underline' },
  { key: 'all', get label() { return t('dashboard:notesAllAnnotationsTab') }, icon: 'layers' },
]

function emptyMessage(key) {
  return {
    memo: activeDocumentMode === 'general' ? t('library:detail.emptyMemosDocument') : t('library:detail.emptyMemosPaper'),
    highlight: t('dashboard:notesEmptyHighlights'),
    underline: t('dashboard:notesEmptyUnderlines'),
    all: t('dashboard:notesEmptyAll'),
  }[key]
}

// 요약 탭: primer(읽기 전 브리핑)를 그대로 가져와 뷰어의 브리핑 모달과 같은
// 내용(핵심 한 줄, 스스로 답해볼 질문, 대표 Figure, 체크리스트, 연구 계보,
// 파인만 설명, 실험 흐름, 용어집)을 한 화면에 쭉 이어서 보여준다(Notes는
// 탭 하나짜리 읽기 전용 뷰라 모달처럼 소탭으로 나누지 않고 전부 스택한다).
// 관련 논문 그래프(citation_graph)는 클릭 시 다른 논문 뷰어로 이동하는
// 상호작용용 기능이라 "읽기 전용 열람"이라는 이 페이지 성격과 맞지 않아
// 제외한다. LLM 호출 비용이 있어 탭을 열 때만 fetchPrimer()를 호출하고
// summaryCache에 원본 데이터를 담아 재방문 시 재사용한다.
function primerHasAnyContent(data) {
  return !!(
    data.hook || data.lineage || data.feynman || data.figure ||
    (data.questions && data.questions.length) ||
    (data.checklist && data.checklist.length) ||
    (data.experiment_flow && data.experiment_flow.length) ||
    (data.glossary && data.glossary.length)
  )
}

function renderPrimerSection(_labelIcon, labelText, innerHtml) {
  return `
    <div class="notes-primer-section">
      <div class="primer-label">
        <span>${labelText}</span>
      </div>
      ${innerHtml}
    </div>
  `
}

function renderSummaryTabContent(docId) {
  const cached = summaryCache.get(summaryCacheKey(docId))
  if (!cached || cached.status === 'loading') {
    return skeletonLines('읽기 전 브리핑을 불러오는 중…', ['100%', '96%', '88%', '93%', '61%'])
  }
  if (cached.status === 'error') {
    return `<div class="notes-empty" role="alert">${icon('alertTriangle', 24, 'aria-hidden="true"')}<p>브리핑을 불러오지 못했습니다.</p><button type="button" class="notes-summary-retry">${t('common:briefing.retry')}</button></div>`
  }
  const data = cached.data || {}
  if (hasAdaptiveBriefing(data)) {
    const doc = allPapers.find(entry => entry.doc.id === docId)?.doc
    return `<div class="brief-visual"></div><div class="notes-primer-content primer-adaptive-sections">${renderAdaptiveBriefingHtml(data, {
      totalPages: doc?.total_pages, finished: doc?.metadata?.read === true, askable: Boolean(window.__easypaperAiPanel),
    })}</div>`
  }
  if (!primerHasAnyContent(data)) {
    return `<div class="notes-empty">${icon('fileText', 24, 'aria-hidden="true"')}<p>${notesCopy("이 논문에는 아직 생성된 브리핑이 없습니다.<br/>뷰어에서 논문을 열면 자동으로 생성됩니다.", "이 문서에는 아직 생성된 브리핑이 없습니다.<br/>뷰어에서 문서를 열면 자동으로 생성됩니다.")}</p></div>`
  }

  const parts = []

  if (data.hook) {
    parts.push(`
      <div class="primer-hook-section">
        <p class="primer-hook-text">${formatTranslationHtml(data.hook)}</p>
      </div>
    `)
  }

  const questions = data.questions || []
  if (questions.length) {
    parts.push(renderPrimerSection('helpCircle', '읽기 전에 스스로 답해보기',
      `<ol class="primer-list">${questions.map(q => `<li>${formatTranslationHtml(q)}</li>`).join('')}</ol>`))
  }

  if (data.figure) {
    parts.push(renderPrimerSection('image', '핵심 그림 먼저 보기',
      `<img class="primer-figure-img" src="/api/library/${encodeURIComponent(docId)}/primer-figure?ts=${Date.now()}" alt="${escapeHtml(t('dashboard:notesKeyFigureAlt'))}" />`))
  }

  const checklist = data.checklist || []
  if (checklist.length) {
    parts.push(renderPrimerSection('listChecks', '읽으면서 확인할 것',
      `<ul class="primer-checklist">${checklist.map(c => `<li>${formatTranslationHtml(c)}</li>`).join('')}</ul>`))
  }

  if (data.lineage) {
    parts.push(renderPrimerSection('activity', notesCopy('이 논문의 연구 계보', '문서 구조'),
      `<p class="primer-lineage-text">${formatTranslationHtml(data.lineage)}</p>`))
  }

  if (data.feynman) {
    parts.push(renderPrimerSection('smile', '파인만 기법으로 쉽게 이해하기',
      `<p class="primer-feynman-text">${formatTranslationHtml(data.feynman)}</p>`))
  }

  const flow = data.experiment_flow || []
  if (flow.length) {
    const stepsHtml = flow.map((step, i) => `
      <li class="primer-experiment-step">
        <div class="primer-experiment-step-num">${i + 1}</div>
        <div class="primer-experiment-step-body">
          <div class="primer-experiment-row"><span class="primer-experiment-tag">가설</span><span>${formatTranslationHtml(step.hypothesis)}</span></div>
          <div class="primer-experiment-row"><span class="primer-experiment-tag">방법</span><span>${formatTranslationHtml(step.method)}</span></div>
          <div class="primer-experiment-row"><span class="primer-experiment-tag">결과</span><span>${formatTranslationHtml(step.result)}</span></div>
        </div>
      </li>
    `).join('')
    parts.push(renderPrimerSection('flaskConical', '가설·실험·결과 흐름',
      `<ol class="primer-experiment-flow">${stepsHtml}</ol>`))
  }

  const glossary = data.glossary || []
  if (glossary.length) {
    const itemsHtml = glossary.map(g => `
      <details class="primer-glossary-item">
        <summary class="primer-glossary-term">${formatTranslationHtml(g.term)}</summary>
        <p class="primer-glossary-def">${formatTranslationHtml(g.definition)}</p>
      </details>
    `).join('')
    parts.push(renderPrimerSection('book', activeDocumentMode === 'general' ? t('dashboard:notesGlossaryDocument') : t('dashboard:notesGlossaryPaper'),
      `<div class="primer-glossary">${itemsHtml}</div>`))
  }

  return `<div class="brief-visual"></div><div class="notes-primer-content">${parts.join('')}</div>`
}

const openPage = (docId, page) => { location.hash = `viewer?${new URLSearchParams({ id: docId, page })}` }

let unmountBriefVisual = () => {}

// Runs after every render of the tab, so the picture of the previous paper stops waiting first.
function showBriefVisual(root) {
  unmountBriefVisual()
  unmountBriefVisual = () => {}
  const container = root.querySelector('.notes-tab-content .brief-visual')
  if (!container || !briefVisualEnabled(activeDocumentMode)) return
  const docId = selectedDocId
  unmountBriefVisual = mountBriefVisual(container, {
    docId,
    targetLang: getModeSetting('targetLang', activeDocumentMode),
    totalPages: allPapers.find(entry => entry.doc.id === docId)?.doc.total_pages,
    onJumpPage: page => openPage(docId, page),
  })
}

function ensureSummaryLoaded(root, docId) {
  const targetLang = getModeSetting('targetLang', activeDocumentMode)
  const cacheKey = summaryCacheKey(docId, targetLang)
  const cached = summaryCache.get(cacheKey)
  if (cached && (cached.status === 'ready' || cached.status === 'error')) return
  if (cached && cached.status === 'loading') return
  summaryCache.set(cacheKey, { status: 'loading' })
  fetchPrimer(docId, targetLang).then(data => {
    summaryCache.set(cacheKey, { status: 'ready', data })
  }).catch(err => {
    console.error('Failed to load notes briefing:', err)
    summaryCache.set(cacheKey, { status: 'error' })
  }).finally(() => {
    // 로드되는 동안 사용자가 다른 논문/탭으로 이동했을 수 있으니, 여전히
    // 같은 문서의 요약 탭을 보고 있을 때만 다시 그린다.
    if (selectedDocId === docId && activeSubtab === 'summary' && summaryCacheKey(docId) === cacheKey) {
      const contentEl = root.querySelector('.notes-tab-content')
      if (contentEl) {
        contentEl.innerHTML = renderSummaryTabContent(docId)
        applyKatexToElement(contentEl)
        showBriefVisual(root)
      }
    }
  })
}

function renderAnnotationCard(item) {
  const iconName = item.kind === 'memo' ? 'edit3' : item.kind === 'highlight' ? 'highlighter' : 'underline'
  const canExpand = item.text.trim().length > 220
  const tsHtml = item.ts ? `<span class="notes-card-ts">${escapeHtml(formatTs(item.ts))}</span>` : ''
  const style = item.color ? ` style="--notes-item-accent:${escapeHtml(item.color)}"` : ''
  const targetData = [
    `data-doc-id="${escapeHtml(item.docId)}"`,
    `data-page="${item.page}"`,
    `data-kind="${escapeHtml(item.kind)}"`,
    item.memoId ? `data-memo-id="${escapeHtml(item.memoId)}"` : '',
    Number.isInteger(item.startOffset) ? `data-start-offset="${item.startOffset}"` : '',
    Number.isInteger(item.endOffset) ? `data-end-offset="${item.endOffset}"` : '',
  ].filter(Boolean).join(' ')
  return `
    <div class="notes-annotation-card notes-card-${item.kind} ${canExpand ? 'notes-card-collapsible' : ''}"${style} ${targetData} role="link" tabindex="0" aria-label="${item.page}페이지 ${escapeHtml(item.kind)} 위치로 이동">
      <div class="notes-card-top">
        <span class="notes-card-badge">${icon(iconName, 12)}${item.isSection ? escapeHtml(t('dashboard:notesSectionRef', { number: item.page })) : `p. ${item.page}`}</span>
        ${tsHtml}
      </div>
      <div class="notes-card-text">${formatMarkdownLatexHtml(item.text)}</div>
      ${canExpand ? `<button type="button" class="notes-card-expand-btn">${icon('chevronDown', 12)}<span>${escapeHtml(t('dashboard:notesExpandCard'))}</span></button>` : ''}
    </div>
  `
}

function compareAnnotationItems(a, b) {
  if (annotationSortMode === 'page-asc' || annotationSortMode === 'page-desc') {
    const direction = annotationSortMode === 'page-asc' ? 1 : -1
    return direction * (a.page - b.page) || a.storageOrder - b.storageOrder
  }
  const aTime = a.ts ? a.ts.getTime() : null
  const bTime = b.ts ? b.ts.getTime() : null
  if (aTime !== null && bTime !== null && aTime !== bTime) {
    return annotationSortMode === 'newest' ? bTime - aTime : aTime - bTime
  }
  if (aTime !== null || bTime !== null) {
    return annotationSortMode === 'newest' ? (aTime !== null ? -1 : 1) : (aTime !== null ? 1 : -1)
  }
  return annotationSortMode === 'newest' ? b.storageOrder - a.storageOrder : a.storageOrder - b.storageOrder
}

function renderAnnotationSortControl() {
  return `
    <div class="notes-annotation-toolbar">
      <label for="notes-annotation-sort">주석 정렬</label>
      <div class="notes-annotation-sort-box">
        <select id="notes-annotation-sort" class="notes-annotation-sort-select" aria-label="주석 정렬 기준">
          <option value="page-asc"${annotationSortMode === 'page-asc' ? ' selected' : ''}>페이지 오름차순</option>
          <option value="page-desc"${annotationSortMode === 'page-desc' ? ' selected' : ''}>페이지 내림차순</option>
          <option value="newest"${annotationSortMode === 'newest' ? ' selected' : ''}>최근 생성순</option>
          <option value="oldest"${annotationSortMode === 'oldest' ? ' selected' : ''}>오래된 생성순</option>
        </select>
        <span class="notes-annotation-sort-icon">${icon('chevronDown', 12)}</span>
      </div>
    </div>
  `
}

function getPureSandboxComp(artifact) {
  const payload = artifact?.payload
  if (!payload || !Array.isArray(payload.components)) return null
  const rootComp = payload.components.find(c => c && c.id === payload.rootId)
  return rootComp?.type === 'SandboxVisual' ? rootComp : null
}

function updateArtifactsTabBadge(root, entry) {
  if (!root || !entry || selectedDocId !== entry.doc.id) return
  const countEl = root.querySelector('.notes-tab-btn[data-subtab="artifacts"] .notes-tab-count')
  if (countEl) countEl.textContent = String(entry.counts.artifacts || 0)
}

function allowSandboxForArtifact(artifact) {
  return Boolean(artifact) && !getModeSetting('disableSandboxChatVisuals', activeDocumentMode) && !artifact.local_only
}

function canExportPngForArtifact(artifact) {
  return canExportArtifactPng(artifact, {
    disableSandboxChatVisuals: Boolean(getModeSetting('disableSandboxChatVisuals', activeDocumentMode)),
  })
}

function renderArtifactCardShell(artifact) {
  const sandboxComp = getPureSandboxComp(artifact)
  const allowSandboxVisual = allowSandboxForArtifact(artifact)
  const pngAllowed = canExportPngForArtifact(artifact)
  const hasSandboxScript = Boolean(sandboxComp && allowSandboxVisual && String(sandboxComp?.js || '').trim())
  const canSandboxExpand = Boolean(sandboxComp && allowSandboxVisual)
  const isPinned = artifact.pin_order != null
  const titleText = artifact.title || tr('chat:artifacts.untitled', '제목 없는 아티팩트')
  const relTime = formatArtifactRelativeTime(artifact.updated_at || artifact.created_at)
  const showFooterCaption = Boolean(artifact.caption && (!sandboxComp || !allowSandboxVisual))
  return `
    <article class="notes-artifact-card${isPinned ? ' is-pinned' : ''}" data-artifact-id="${escapeHtml(artifact.id)}">
      <header class="notes-artifact-card-header">
        <div class="notes-artifact-card-heading">
          <div class="notes-artifact-card-title-row">
            <h4 class="notes-artifact-card-title" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</h4>
            <span class="notes-artifact-pill">${escapeHtml(artifactKindLabel(artifact.artifact_kind))}</span>
            <span class="notes-artifact-pill notes-artifact-pill--source">${escapeHtml(artifactSourceLabel(artifact.source_kind))}</span>
            ${artifact.local_only ? `<span class="notes-artifact-pill notes-artifact-pill--local">${escapeHtml(tr('chat:artifacts.localOnly', '로컬 전용'))}</span>` : ''}
          </div>
          ${relTime ? `<span class="notes-artifact-card-time">${escapeHtml(relTime)}</span>` : ''}
        </div>
        <div class="notes-artifact-card-actions">
          <button type="button" class="notes-artifact-btn${isPinned ? ' is-active' : ''}" data-artifact-action="pin" aria-pressed="${isPinned}" title="${escapeHtml(isPinned ? tr('chat:chats.menu.unpin', '고정 해제') : tr('chat:chats.menu.pin', '고정'))}">${icon('pin', 13)}<span>${escapeHtml(isPinned ? tr('chat:artifacts.pinned', '고정됨') : tr('chat:artifacts.pin', '고정'))}</span></button>
          <button type="button" class="notes-artifact-btn notes-artifact-btn--icon" data-artifact-action="rename" aria-label="${escapeHtml(tr('chat:chats.menu.rename', '이름 바꾸기'))}" title="${escapeHtml(tr('chat:chats.menu.rename', '이름 바꾸기'))}">${icon('edit3', 13)}</button>
          ${hasSandboxScript ? `<button type="button" class="notes-artifact-btn" data-artifact-action="reset">${icon('refreshCw', 13)}<span>${escapeHtml(tr('chat:a2ui.sandboxReset', '초기화'))}</span></button>` : ''}
          <button type="button" class="notes-artifact-btn" data-artifact-action="export-png"${pngAllowed ? '' : ` disabled aria-disabled="true" title="${escapeHtml(pngDisabledHint())}"`}>${icon('image', 13)}<span>${escapeHtml(tr('chat:artifacts.exportPng', 'PNG'))}</span></button>
          <button type="button" class="notes-artifact-btn" data-artifact-action="export-html">${icon('code', 13)}<span>${escapeHtml(tr('chat:artifacts.exportHtml', 'HTML'))}</span></button>
          ${canSandboxExpand ? `<button type="button" class="notes-artifact-btn" data-artifact-action="expand">${icon('expand', 13)}<span>${escapeHtml(tr('chat:a2ui.sandboxExpand', '크게 보기'))}</span></button>` : ''}
          <a class="notes-artifact-btn" href="#chats?artifact=${encodeURIComponent(artifact.id)}" title="${escapeHtml(tr('dashboard:notesArtifactOpenInChats', '아티팩트에서 열기'))}">${icon('externalLink', 13)}<span>${escapeHtml(tr('dashboard:notesArtifactOpenInChats', '아티팩트에서 열기'))}</span></a>
          <button type="button" class="notes-artifact-btn notes-artifact-btn--icon notes-artifact-btn--danger" data-artifact-action="delete" aria-label="${escapeHtml(tr('chat:chats.menu.delete', '삭제'))}" title="${escapeHtml(tr('chat:chats.menu.delete', '삭제'))}">${icon('trash2', 13)}</button>
        </div>
      </header>
      <div class="notes-artifact-card-body"></div>
      ${showFooterCaption ? `<footer class="notes-artifact-card-caption">${escapeHtml(artifact.caption)}</footer>` : ''}
    </article>
  `
}

function renderArtifactsTabContent(entry) {
  const cached = artifactsCache.get(entry.doc.id)
  if (!cached || cached.status === 'loading') {
    return `<div class="notes-artifacts-loading">${skeletonLabel(tr('common:status.loading', '아티팩트를 불러오는 중…'))}<div class="skel-stack" style="gap:12px">${skel('100%', 220)}${skel('100%', 180)}</div></div>`
  }
  if (cached.status === 'error') {
    return `<div class="notes-empty" role="alert">${icon('alertTriangle', 24, 'aria-hidden="true"')}<p>${escapeHtml(tr('chat:artifacts.loadError', '아티팩트를 불러오지 못했습니다'))}</p><button type="button" class="notes-summary-retry notes-artifacts-retry">${escapeHtml(tr('chat:artifacts.retry', '다시 시도'))}</button></div>`
  }
  const items = cached.items || []
  if (!items.length) {
    return `<div class="notes-empty">${icon('sparkles', 24, 'aria-hidden="true"')}<p>${escapeHtml(tr('dashboard:notesArtifactsEmpty', '이 문서에 저장된 아티팩트가 없습니다.'))}</p></div>`
  }
  return `<div class="notes-artifacts-list">${items.map(renderArtifactCardShell).join('')}</div>`
}

function mountArtifactCards(root, contentEl, entry) {
  if (!contentEl || !entry) return
  const cached = artifactsCache.get(entry.doc.id)
  if (!cached || cached.status !== 'ready') return
  const aiPanel = window.__easypaperAiPanel
  const canAskAgent = Boolean(aiPanel && typeof aiPanel.open === 'function')
  const itemsById = new Map((cached.items || []).map(item => [item.id, item]))

  contentEl.querySelectorAll('.notes-artifact-card[data-artifact-id]').forEach(cardEl => {
    const artifact = itemsById.get(cardEl.dataset.artifactId)
    const bodyEl = cardEl.querySelector('.notes-artifact-card-body')
    if (!artifact || !bodyEl) return
    const allowSandboxVisual = allowSandboxForArtifact(artifact)
    const linkedIds = Array.isArray(artifact.doc_ids) && artifact.doc_ids.length
      ? artifact.doc_ids
      : [entry.doc.id]
    const totalPagesByDoc = entry.doc?.total_pages ? { [entry.doc.id]: entry.doc.total_pages } : {}

    const surfaceEl = artifact.payload
      ? renderA2uiSurface(artifact.payload, {
          t,
          formatMarkdown: (md) => formatMarkdownLatexHtml(md),
          onRenderMath: (el) => applyKatexToElement(el),
          allowSandboxVisual,
          disableAgentActions: !canAskAgent,
          hideExportToolbar: true,
          onOpenArtifact: false,
          resolveDocTitle: (docId) => {
            const match = allPapers.find(p => p.doc.id === docId)
            return match ? match.title : null
          },
          sandboxBridgeContext: {
            allowedDocIds: new Set([...linkedIds, entry.doc.id]),
            totalPagesByDoc,
            defaultDocId: entry.doc.id,
          },
          onLocalAction: (action) => {
            if (!action || typeof action !== 'object') return
            if (action.name === 'jump_page' && action.page_num) {
              openPage(action.doc_id || entry.doc.id, action.page_num)
              return
            }
            if (action.name === 'open_document' && action.doc_id) {
              const pg = action.page_num ? `&page=${encodeURIComponent(action.page_num)}` : ''
              location.hash = `viewer?id=${encodeURIComponent(action.doc_id)}${pg}`
              return
            }
            if (action.name === 'compare_docs' && Array.isArray(action.doc_ids) && action.doc_ids.length >= 2) {
              location.hash = `compare?ids=${action.doc_ids.map(encodeURIComponent).join(',')}`
              return
            }
            if (action.name === 'copy_text' && action.text) {
              navigator.clipboard?.writeText?.(String(action.text)).catch(() => {})
              toastFn(tr('chat:a2ui.copiedText', '복사했습니다'), 'info')
            }
          },
          onAgentAction: canAskAgent
            ? (built) => {
                if (!built?.promptText) return false
                aiPanel.open({
                  target: { kind: 'document', id: entry.doc.id, label: entry.title },
                  promptOverride: built.promptText,
                  uiAction: built.uiAction || null,
                  send: true,
                })
                return true
              }
            : undefined,
        })
      : null

    if (surfaceEl) {
      bodyEl.appendChild(surfaceEl)
    } else {
      bodyEl.innerHTML = `<div class="notes-empty"><p>${escapeHtml(tr('chat:artifacts.renderError', '아티팩트를 표시할 수 없습니다'))}</p></div>`
    }
  })
}

function rerenderArtifactsTab(root, entry) {
  const contentEl = root.querySelector('.notes-tab-content')
  if (!contentEl || !entry || selectedDocId !== entry.doc.id || activeSubtab !== 'artifacts') return
  cleanupA2uiSurfaces(contentEl)
  contentEl.innerHTML = renderArtifactsTabContent(entry)
  mountArtifactCards(root, contentEl, entry)
  updateArtifactsTabBadge(root, entry)
}

function ensureArtifactsLoaded(root, docId, { force = false } = {}) {
  const cached = artifactsCache.get(docId)
  if (!force && cached?.status === 'ready') return
  if (!force && cached?.status === 'loading' && cached.loadGen === artifactsLoadGeneration) return
  const loadGen = ++artifactsLoadGeneration
  const pageGen = renderGeneration
  const modeSnapshot = activeDocumentMode
  artifactsCache.set(docId, { status: 'loading', items: cached?.items || [], loadGen })

  listArtifactsAPI({ doc_id: docId, include_payload: 1 })
    .then(data => {
      if (loadGen !== artifactsLoadGeneration || pageGen !== renderGeneration || modeSnapshot !== activeDocumentMode) return
      const items = sortArtifactsPinnedFirst(
        (data?.artifacts || []).filter(item => !item.document_mode || item.document_mode === modeSnapshot),
      )
      artifactsCache.set(docId, { status: 'ready', items, loadGen })
      const entry = allPapers.find(e => e.doc.id === docId)
      if (entry) {
        entry.counts.artifacts = items.length
        updateArtifactsTabBadge(root, entry)
      }
    })
    .catch(err => {
      if (loadGen !== artifactsLoadGeneration || pageGen !== renderGeneration || modeSnapshot !== activeDocumentMode) return
      console.error('Failed to load paper artifacts:', err)
      artifactsCache.set(docId, { status: 'error', items: [], loadGen })
    })
    .finally(() => {
      if (loadGen !== artifactsLoadGeneration || pageGen !== renderGeneration || modeSnapshot !== activeDocumentMode) return
      if (root.classList.contains('active') && selectedDocId === docId && activeSubtab === 'artifacts') {
        const entry = allPapers.find(e => e.doc.id === docId)
        if (entry) rerenderArtifactsTab(root, entry)
      }
    })
}

function syncArtifactsView(root, entry) {
  if (!root || !entry || activeSubtab !== 'artifacts') return
  const contentEl = root.querySelector('.notes-tab-content')
  const cached = artifactsCache.get(entry.doc.id)
  if (cached?.status === 'ready') {
    mountArtifactCards(root, contentEl, entry)
  } else {
    ensureArtifactsLoaded(root, entry.doc.id)
  }
}

async function hydrateArtifactCounts(root, isCurrent) {
  const countsGen = ++artifactCountsGeneration
  const modeSnapshot = activeDocumentMode
  try {
    const data = await listArtifactsAPI({ document_mode: modeSnapshot })
    if (countsGen !== artifactCountsGeneration || !isCurrent() || modeSnapshot !== activeDocumentMode) return
    const countByDoc = new Map()
    for (const artifact of data?.artifacts || []) {
      const uniqueDocs = new Set(artifact?.doc_ids || [])
      for (const docId of uniqueDocs) {
        countByDoc.set(docId, (countByDoc.get(docId) || 0) + 1)
      }
    }
    for (const entry of allPapers) {
      entry.counts.artifacts = countByDoc.get(entry.doc.id) || 0
    }
    const selected = allPapers.find(e => e.doc.id === selectedDocId)
    if (selected) updateArtifactsTabBadge(root, selected)
  } catch (err) {
    if (countsGen !== artifactCountsGeneration || !isCurrent()) return
    console.error('Notes page: failed to load artifact counts:', err)
  }
}

async function actOnNotesArtifact(root, entry, cardEl, artifact, action) {
  const docId = entry.doc.id
  const pageGen = renderGeneration
  const modeSnapshot = activeDocumentMode
  const isSameContext = () => pageGen === renderGeneration && modeSnapshot === activeDocumentMode
  const readCachedItems = () => {
    const cur = artifactsCache.get(docId)
    return cur?.status === 'ready' ? cur.items : null
  }
  try {
    if (action === 'reset') {
      cardEl.querySelector('.notes-artifact-card-body .a2ui-surface > .a2ui-sandbox-wrap .a2ui-sandbox-header .a2ui-sandbox-btn:not([aria-expanded])')?.click()
      return
    }
    if (action === 'expand') {
      cardEl.querySelector('.notes-artifact-card-body .a2ui-surface > .a2ui-sandbox-wrap .a2ui-sandbox-header .a2ui-sandbox-btn[aria-expanded]')?.click()
      return
    }
    if (action === 'export-png' || action === 'export-html') {
      if (action === 'export-png' && !canExportPngForArtifact(artifact)) {
        toastFn(pngDisabledHint(), 'info')
        return
      }
      if (!artifact.payload) {
        toastFn(tr('chat:artifacts.exportFailed', '내보내기에 실패했습니다'), 'error')
        return
      }
      const rootEl = cardEl.querySelector('.notes-artifact-card-body')
      if (action === 'export-png') {
        await exportArtifactPng({ surface: artifact.payload, title: artifact.title, rootEl })
      } else {
        await exportArtifactHtml({ surface: artifact.payload, title: artifact.title, rootEl })
      }
      return
    }
    if (action === 'pin') {
      const nextPinned = artifact.pin_order == null
      const res = await updateArtifactAPI(artifact.id, { pinned: nextPinned })
      announceArtifactUpdated(artifact.id)
      if (!isSameContext()) return
      const updated = res?.artifact ? { ...artifact, ...res.artifact } : { ...artifact, pin_order: nextPinned ? 0 : null }
      const cachedItems = readCachedItems()
      if (cachedItems) {
        const nextItems = sortArtifactsPinnedFirst(cachedItems.map(item => (item.id === artifact.id ? updated : item)))
        artifactsCache.set(docId, { ...artifactsCache.get(docId), items: nextItems })
      }
      if (root.classList.contains('active') && selectedDocId === docId && activeSubtab === 'artifacts') {
        rerenderArtifactsTab(root, entry)
      }
      return
    }
    if (action === 'rename') {
      const currentTitle = artifact.title || ''
      const title = await promptDialog({
        title: tr('chat:artifacts.renameTitle', '아티팩트 이름 바꾸기'),
        label: tr('chat:artifacts.renameLabel', '이름'),
        value: currentTitle,
        confirmText: tr('chat:chats.renameSave', '저장'),
      })
      if (!title || title === currentTitle) return
      const res = await updateArtifactAPI(artifact.id, { title })
      announceArtifactUpdated(artifact.id)
      if (!isSameContext()) return
      const updated = res?.artifact ? { ...artifact, ...res.artifact } : { ...artifact, title }
      const cachedItems = readCachedItems()
      if (cachedItems) {
        const nextItems = cachedItems.map(item => (item.id === artifact.id ? updated : item))
        artifactsCache.set(docId, { ...artifactsCache.get(docId), items: nextItems })
      }
      if (cardEl.isConnected) {
        const titleEl = cardEl.querySelector('.notes-artifact-card-title')
        if (titleEl) {
          titleEl.textContent = updated.title || currentTitle
          titleEl.title = updated.title || currentTitle
        }
      }
      return
    }
    if (action === 'delete') {
      const msg = tr('chat:artifacts.deleteConfirm', `"${artifact.title}" 아티팩트를 삭제할까요?`, { title: artifact.title })
      const ok = await confirmDialog(msg, {
        title: tr('chat:chats.menu.delete', '삭제'),
        confirmText: tr('chat:chats.menu.delete', '삭제'),
        cancelText: tr('dashboard:notesDocumentNotesCancel', '취소'),
      })
      if (!ok) return
      await deleteArtifactAPI(artifact.id)
      announceArtifactUpdated(artifact.id)
      if (!isSameContext()) return
      artifactCountsGeneration += 1
      const cachedItems = readCachedItems()
      if (cachedItems) {
        const nextItems = cachedItems.filter(item => item.id !== artifact.id)
        artifactsCache.set(docId, { ...artifactsCache.get(docId), items: nextItems })
        entry.counts.artifacts = nextItems.length
      } else {
        entry.counts.artifacts = Math.max(0, (entry.counts.artifacts || 0) - 1)
      }
      if (root.classList.contains('active') && selectedDocId === docId && activeSubtab === 'artifacts') {
        rerenderArtifactsTab(root, entry)
      } else {
        updateArtifactsTabBadge(root, entry)
      }
    }
  } catch (error) {
    if (isSameContext()) {
      toastFn(error?.message || tr('chat:artifacts.actionFailed', '작업을 완료하지 못했습니다'), 'error')
    }
  }
}

function renderTabContent(entry) {
  if (activeSubtab === 'summary') return renderSummaryTabContent(entry.doc.id)
  if (activeSubtab === 'artifacts') return renderArtifactsTabContent(entry)
  if (activeSubtab === 'document-notes') {
    return renderDocumentNotesHtml({
      notes: entry.externalNotes,
      editingId: docNoteEditingId,
      isAdding: docNoteIsAdding,
      draft: docNoteDraft,
      saving: docNoteSaving,
      errorText: docNoteError,
      t,
    })
  }
  const items = entry.items[activeSubtab] || []
  if (items.length === 0) {
    return `<div class="notes-empty">${icon('fileText', 24, 'aria-hidden="true"')}<p>${emptyMessage(activeSubtab)}</p></div>`
  }
  const sortedItems = items.slice().sort(compareAnnotationItems)
  return `${renderAnnotationSortControl()}<div class="notes-card-list">${sortedItems.map(renderAnnotationCard).join('')}</div>`
}

function subtabBadgeCount(entry, key) {
  if (key === 'all') return totalCount(entry)
  if (key === 'document-notes') return entry.counts.externalNotes || 0
  if (key === 'artifacts') return entry.counts.artifacts || 0
  return entry.counts[key]
}

function updateDetailSubtab(root, prevSubtab) {
  const detailEl = root.querySelector('.notes-detail')
  const entry = allPapers.find(e => e.doc.id === selectedDocId)
  const tabsEl = detailEl?.querySelector('.notes-tabs')
  const contentEl = detailEl?.querySelector('.notes-tab-content')
  if (!detailEl || !entry || detailEl.dataset.renderedDocId !== entry.doc.id || !tabsEl || !contentEl) {
    renderDetail(root)
    return
  }

  tabsEl.querySelectorAll('.notes-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.subtab === activeSubtab)
    const countEl = btn.querySelector('.notes-tab-count')
    if (countEl) countEl.textContent = String(subtabBadgeCount(entry, btn.dataset.subtab))
  })

  cleanupA2uiSurfaces(contentEl)
  contentEl.innerHTML = renderTabContent(entry)
  contentEl.scrollTop = 0
  applyKatexToElement(contentEl)
  enableAutoAnimate(contentEl.querySelector('.notes-card-list'))
  animateDirectionalReveal(contentEl, {
    direction: notesSubtabDirection(prevSubtab, activeSubtab),
    axis: 'x',
    distance: 12,
    duration: 210,
  })
  showBriefVisual(root)
  if (activeSubtab === 'summary') ensureSummaryLoaded(root, entry.doc.id)
  if (activeSubtab === 'artifacts') syncArtifactsView(root, entry)
  emitAiContext()
}

function renderDetail(root) {
  const detailEl = root.querySelector('.notes-detail')
  if (!detailEl) return

  cleanupA2uiSurfaces(detailEl)
  const entry = allPapers.find(e => e.doc.id === selectedDocId)
  if (!entry) {
    delete detailEl.dataset.renderedDocId
    detailEl.innerHTML = `
      <div class="notes-detail-empty">
        ${icon('fileText', 40)}
        <p>${escapeHtml(activeDocumentMode === 'general' ? t('dashboard:notesSelectDocumentPrompt') : t('dashboard:notesSelectPaperPrompt'))}<br/>${escapeHtml(t('dashboard:notesSelectPromptSub'))}</p>
      </div>
    `
    showBriefVisual(root)
    emitAiContext()
    return
  }

  detailEl.dataset.renderedDocId = entry.doc.id
  const metaLine = [entry.author, entry.categories.join(', ')].filter(Boolean).join(' · ')

  detailEl.innerHTML = `
    <div class="notes-paper-header">
      ${renderThumb(entry.doc.id, 56)}
      <div class="notes-paper-header-info">
        <h2 class="notes-paper-header-title">${escapeHtml(entry.title)}</h2>
        ${metaLine ? `<div class="notes-paper-header-meta">${escapeHtml(metaLine)}</div>` : ''}
      </div>
      <div class="notes-paper-header-actions">
        ${entry.read ? `<span class="notes-read-badge">${icon('checkCircle', 13)}읽음</span>` : ''}
        <button type="button" class="notes-fav-btn notes-fav-btn-lg ${entry.favorite ? 'active' : ''}" data-fav-doc-id="${escapeHtml(entry.doc.id)}" title="${entry.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}">
          ${icon('star', 15)}
        </button>
        <button type="button" class="notes-open-viewer-btn" data-doc-id="${escapeHtml(entry.doc.id)}">
          ${icon('externalLink', 13)}<span>뷰어에서 열기</span>
        </button>
      </div>
    </div>

    <div class="notes-tabs">
      ${SUBTABS.map(tab => `
        <button type="button" class="notes-tab-btn ${activeSubtab === tab.key ? 'active' : ''}" data-subtab="${tab.key}">
          ${icon(tab.icon, 13)}<span>${escapeHtml(tab.label)}</span>
          ${tab.key === 'summary' ? '' : `<span class="notes-tab-count">${subtabBadgeCount(entry, tab.key)}</span>`}
        </button>
      `).join('')}
    </div>

    <div class="notes-tab-content">${renderTabContent(entry)}</div>
  `
  bindThumbFallback(detailEl)
  applyKatexToElement(detailEl)
  bindSlidingIndicator(detailEl.querySelector('.notes-tabs'), { itemSelector: '.notes-tab-btn', variant: 'underline' })
  enableAutoAnimate(detailEl.querySelector('.notes-card-list'))

  showBriefVisual(root)
  if (activeSubtab === 'summary') ensureSummaryLoaded(root, entry.doc.id)
  if (activeSubtab === 'artifacts') syncArtifactsView(root, entry)
  emitAiContext()
}

// ── root는 재방문에도 유지된다. 교체되는 컨트롤은 매번, root 위임은 한 번만 등록한다. ──
const listenerRoots = new WeakSet()
function attachListeners(root) {
  const searchInput = root.querySelector('.notes-search-input')
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value
      renderPaperList(root)
    })
  }

  const sortSelect = root.querySelector('.notes-sort-select')
  if (sortSelect) {
    sortSelect.value = sortMode
    sortSelect.addEventListener('change', () => {
      sortMode = sortSelect.value
      renderPaperList(root)
    })
  }

  root.querySelectorAll('.notes-filter-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.filter
      if (mode === filterMode) return
      filterMode = mode
      root.querySelectorAll('.notes-filter-tab-btn').forEach(b => b.classList.toggle('active', b === btn))
      renderPaperList(root)
    })
  })
  bindSlidingIndicator(root.querySelector('.notes-filter-tabs'), { itemSelector: '.notes-filter-tab-btn', variant: 'pill' })

  if (listenerRoots.has(root)) return
  listenerRoots.add(root)

  root.addEventListener('click', (e) => {
    if (e.target.closest('.notes-artifacts-retry') && selectedDocId) {
      ensureArtifactsLoaded(root, selectedDocId, { force: true })
      const entry = allPapers.find(en => en.doc.id === selectedDocId)
      if (entry) rerenderArtifactsTab(root, entry)
      return
    }

    const artifactActionBtn = e.target.closest('[data-artifact-action]')
    if (artifactActionBtn && !artifactActionBtn.disabled) {
      const cardEl = artifactActionBtn.closest('.notes-artifact-card[data-artifact-id]')
      const entry = allPapers.find(en => en.doc.id === selectedDocId)
      const artifact = artifactsCache.get(selectedDocId)?.items?.find(item => item.id === cardEl?.dataset.artifactId)
      if (cardEl && entry && artifact) {
        const action = artifactActionBtn.dataset.artifactAction
        if (action === 'export-png' || action === 'export-html') {
          artifactActionBtn.disabled = true
          void actOnNotesArtifact(root, entry, cardEl, artifact, action).finally(() => {
            if (artifactActionBtn.isConnected) artifactActionBtn.disabled = false
          })
        } else {
          void actOnNotesArtifact(root, entry, cardEl, artifact, action)
        }
      }
      return
    }

    if (e.target.closest('.notes-summary-retry') && selectedDocId) {
      summaryCache.delete(summaryCacheKey(selectedDocId))
      renderDetail(root)
      return
    }

    // 즐겨찾기 별 토글 (목록 행/상세 헤더 공용) - 논문 선택보다 먼저 처리해서
    // 별을 눌러도 그 논문이 함께 선택되지 않도록 한다.
    const favBtn = e.target.closest('.notes-fav-btn')
    if (favBtn) {
      const docId = favBtn.dataset.favDocId
      if (docId) {
        const nowFav = toggleFavoriteDoc(docId)
        const entry = allPapers.find(en => en.doc.id === docId)
        if (entry) entry.favorite = nowFav
        renderPaperList(root)
        if (selectedDocId === docId) renderDetail(root)
        if (nowFav) {
          root.querySelectorAll(`.notes-fav-btn[data-fav-doc-id="${CSS.escape(docId)}"].active`).forEach(btn => {
            pulseIconPop(btn.querySelector('svg') || btn)
          })
        }
      }
      return
    }

    // 좌측 목록에서 논문 선택
    const row = e.target.closest('.notes-paper-row')
    if (row) {
      const docId = row.dataset.docId
      if (docId && docId !== selectedDocId) {
        stashDocNoteEditor()
        selectedDocId = docId
        restoreDocNoteEditor()
        renderPaperList(root)
        renderDetail(root)
      }
      return
    }

    // 우측 상세: 서브탭 전환
    const tabBtn = e.target.closest('.notes-tab-btn')
    if (tabBtn) {
      const key = tabBtn.dataset.subtab
      if (key && key !== activeSubtab) {
        const prev = activeSubtab
        activeSubtab = key
        updateDetailSubtab(root, prev)
      }
      return
    }

    // Document Notes 액션 (추가 / 편집 / 취소 / 삭제)
    const addDocNoteBtn = e.target.closest('.notes-doc-note-add-btn')
    if (addDocNoteBtn) {
      docNoteIsAdding = true
      docNoteEditingId = null
      docNoteError = ''
      docNoteDraft = { title: '', content_md: '' }
      renderDetail(root)
      root.querySelector('#notes-doc-note-title-input')?.focus()
      return
    }

    const editDocNoteBtn = e.target.closest('.notes-doc-note-edit-btn')
    if (editDocNoteBtn) {
      const noteId = editDocNoteBtn.dataset.noteId
      const entry = allPapers.find(en => en.doc.id === selectedDocId)
      const target = entry?.externalNotes.find(n => n.id === noteId)
      if (target) {
        docNoteIsAdding = false
        docNoteEditingId = target.id
        docNoteError = ''
        docNoteDraft = { title: target.title, content_md: target.content_md }
        renderDetail(root)
        root.querySelector('#notes-doc-note-content-input')?.focus()
      }
      return
    }

    const cancelDocNoteBtn = e.target.closest('.notes-doc-note-cancel-btn')
    if (cancelDocNoteBtn) {
      resetDocNoteEditorState()
      renderDetail(root)
      return
    }

    const deleteDocNoteBtn = e.target.closest('.notes-doc-note-delete-btn')
    if (deleteDocNoteBtn) {
      const noteId = deleteDocNoteBtn.dataset.noteId
      const entry = allPapers.find(en => en.doc.id === selectedDocId)
      const note = entry?.externalNotes.find(item => item.id === noteId)
      if (note && !docNoteSaving) void deleteDocumentNote(root, entry, note)
      return
    }

    const annotationSortSelect = e.target.closest('.notes-annotation-sort-select')
    if (annotationSortSelect) return

    // 카드 "더보기/접기" 토글 (뷰어 이동으로 전파되지 않도록 별도 처리)
    const expandBtn = e.target.closest('.notes-card-expand-btn')
    if (expandBtn) {
      const card = expandBtn.closest('.notes-annotation-card')
      if (!card) return
      const expanded = card.classList.toggle('expanded')
      expandBtn.innerHTML = `${icon(expanded ? 'chevronUp' : 'chevronDown', 12)}<span>${escapeHtml(expanded ? t('dashboard:notesCollapseCard') : t('dashboard:notesExpandCard'))}</span>`
      return
    }

    // 주석 카드 클릭 → 문서/페이지와 저장된 정확한 앵커를 함께 전달한다.
    const card = e.target.closest('.notes-annotation-card')
    if (card && card.dataset.docId) {
      openAnnotationInViewer(card)
      return
    }

    // "뷰어에서 열기" 버튼
    const openBtn = e.target.closest('.notes-open-viewer-btn')
    if (openBtn && openBtn.dataset.docId) {
      location.hash = 'viewer?id=' + encodeURIComponent(openBtn.dataset.docId)
    }
  })

  bindAdaptiveBriefing(root, {
    paper: () => {
      const { doc } = allPapers.find(entry => entry.doc.id === selectedDocId)
      return { id: doc.id, label: doc.metadata?.title || doc.filename }
    },
    panel: () => window.__easypaperAiPanel,
    onJumpPage: page => openPage(selectedDocId, page),
    onOpenPaper: docId => { location.hash = `viewer?${new URLSearchParams({ id: docId })}` },
  })

  root.addEventListener('change', (e) => {
    const select = e.target.closest('.notes-annotation-sort-select')
    if (!select) return
    annotationSortMode = select.value
    renderDetail(root)
  })

  root.addEventListener('input', (e) => {
    const form = e.target.closest('.notes-doc-note-form')
    if (!form) return
    docNoteDraft = {
      title: form.querySelector('.notes-doc-note-title-input').value,
      content_md: form.querySelector('.notes-doc-note-content-input').value,
    }
  })

  root.addEventListener('submit', (e) => {
    const form = e.target.closest('.notes-doc-note-form')
    if (!form) return
    e.preventDefault()
    if (docNoteSaving) return
    const entry = allPapers.find(en => en.doc.id === selectedDocId)
    if (!entry) return
    const titleInput = form.querySelector('.notes-doc-note-title-input')
    const contentInput = form.querySelector('.notes-doc-note-content-input')
    const title = titleInput?.value?.trim() || ''
    const contentMd = contentInput?.value?.trim() || ''
    docNoteDraft = { title: titleInput?.value || '', content_md: contentInput?.value || '' }
    if (!title && !contentMd) {
      docNoteError = t('dashboard:notesDocumentNotesRequired')
      renderDetail(root)
      root.querySelector('#notes-doc-note-content-input')?.focus()
      return
    }
    const editingNoteId = form.dataset.editingNoteId || ''
    const nextNotes = upsertExternalNote(entry.externalNotes, {
      id: editingNoteId || undefined,
      title,
      content_md: contentMd,
    })
    void persistDocumentNotes(root, entry, nextNotes)
  })

  root.addEventListener('dblclick', (e) => {
    const titleEl = e.target.closest('.notes-artifact-card-title')
    if (!titleEl) return
    const cardEl = titleEl.closest('.notes-artifact-card[data-artifact-id]')
    const entry = allPapers.find(en => en.doc.id === selectedDocId)
    const artifact = artifactsCache.get(selectedDocId)?.items?.find(item => item.id === cardEl?.dataset.artifactId)
    if (cardEl && entry && artifact) {
      void actOnNotesArtifact(root, entry, cardEl, artifact, 'rename')
    }
  })

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    if (e.target.closest('input, textarea')) return
    const row = e.target.closest(".notes-paper-row")
    if (row && !e.target.closest("button, select, a")) {
      e.preventDefault()
      row.click()
      return
    }
    const card = e.target.closest('.notes-annotation-card')
    if (!card || e.target.closest('button, select, a')) return
    e.preventDefault()
    openAnnotationInViewer(card)
  })
}

async function deleteDocumentNote(root, entry, note) {
  const title = note.title || t('dashboard:notesDocumentNotesUntitled')
  const label = t('dashboard:notesDocumentNotesDelete')
  const confirmed = await confirmDialog(t('dashboard:notesDocumentNotesDeleteConfirm', { title }), {
    title: label, confirmText: label, cancelText: t('dashboard:notesDocumentNotesCancel'),
  })
  if (confirmed && !docNoteSaving) await persistDocumentNotes(root, entry, removeExternalNote(entry.externalNotes, note.id), { closesEditor: false })
}

async function persistDocumentNotes(root, entry, nextNotes, { closesEditor = true } = {}) {
  const targetDocId = entry.doc.id
  const writing = docNoteIsAdding || docNoteEditingId
    ? { isAdding: docNoteIsAdding, editingId: docNoteEditingId, draft: docNoteDraft } : null
  const generation = renderGeneration
  const mutationToken = ++docNoteSessionToken
  const isSameGeneration = () => generation === renderGeneration && root.classList.contains('active')
  const isSameEditorSession = () => isSameGeneration() && selectedDocId === targetDocId && mutationToken === docNoteSessionToken

  docNoteSaving = true
  docNoteError = ''
  renderDetail(root)
  let error = ''
  try {
    const payload = serializeExternalNotesPayload(nextNotes)
    const known = Object.fromEntries(entry.externalNotes.map(note => [note.id, note.updated_at || '']))
    const result = await putDocumentExternalNotes(targetDocId, payload, known)
    const persisted = normalizeExternalNotesList(result?.external_notes ?? payload)
    entry.doc.metadata = result?.metadata || { ...(entry.doc.metadata || {}), external_notes: persisted }
    entry.externalNotes = persisted
    entry.counts.externalNotes = persisted.length
    entry.hasAnyNotes = entryHasNotes(entry)
  } catch (err) {
    error = err?.message || t('dashboard:notesDocumentNotesSaveFailed')
  }
  const stillWriting = Boolean(error) || !closesEditor
  if (isSameEditorSession()) {
    if (stillWriting) { docNoteSaving = false; docNoteError = error } else resetDocNoteEditorState()
  } else if (writing && stillWriting) {
    keptDocNotes.set(targetDocId, { ...writing, error })
    if (root.classList.contains('active') && selectedDocId === targetDocId && !docNoteIsAdding && !docNoteEditingId) {
      restoreDocNoteEditor()
      renderDetail(root)
    }
  }
  if (isSameGeneration()) {
    renderPaperList(root)
    if (selectedDocId === targetDocId && (mutationToken === docNoteSessionToken || (!docNoteIsAdding && !docNoteEditingId))) {
      renderDetail(root)
    }
  }
}

function openAnnotationInViewer(card) {
  const params = new URLSearchParams({ id: card.dataset.docId, page: card.dataset.page })
  if (card.dataset.kind) params.set('kind', card.dataset.kind)
  if (card.dataset.memoId) params.set('memoId', card.dataset.memoId)
  if (card.dataset.startOffset) params.set('start', card.dataset.startOffset)
  if (card.dataset.endOffset) params.set('end', card.dataset.endOffset)
  location.hash = `viewer?${params.toString()}`
}

function shellHtml() {
  return `
    <div class="notes-page-inner">
      <div class="notes-layout">
        <aside class="notes-sidebar">
          <div class="notes-sidebar-header">
            <h3>${escapeHtml(activeDocumentMode === 'general' ? t('dashboard:notesDocumentListTitle') : t('dashboard:notesPaperListTitle'))}</h3>
            <div class="list-header-picker">
              <select class="notes-sort-select" aria-label="${notesCopy("논문 정렬 기준", "문서 정렬 기준")}">
                <option value="recent">최근 읽은 순</option>
                <option value="title">제목순</option>
                <option value="uploaded">업로드순</option>
              </select>
            </div>
          </div>
          <div class="notes-search-box">
            ${icon('search', 14)}
            <input type="text" class="notes-search-input" placeholder="${notesCopy("논문 검색…", "문서 검색…")}" />
          </div>
          <div class="notes-filter-tabs">
            <button type="button" class="notes-filter-tab-btn active" data-filter="all">전체 <span class="notes-filter-count-all">0</span></button>
            <button type="button" class="notes-filter-tab-btn" data-filter="hasNotes">메모 있음 <span class="notes-filter-count-hasnotes">0</span></button>
            <button type="button" class="notes-filter-tab-btn" data-filter="read">읽음 <span class="notes-filter-count-read">0</span></button>
            <button type="button" class="notes-filter-tab-btn" data-filter="favorites">${icon('star', 12)} 즐겨찾기 <span class="notes-filter-count-fav">0</span></button>
          </div>
          <div class="notes-paper-list-items">
            ${skeletonLabel('불러오는 중…')}
            ${`<div class="skel-notes-row skel-card">${skel(40, 40)}<div class="skel-stack" style="flex:1">${skel('88%', 13)}${skel('56%', 11)}${skel('44%', 16)}</div></div>`.repeat(6)}
          </div>
        </aside>
        <div class="pane-resizer"></div>
        <section class="notes-detail">
          <div class="notes-paper-header">${skel(56, 56)}<div class="notes-paper-header-info skel-stack">${skel('62%', 18)}${skel('36%', 12)}</div></div>
          <div class="notes-tabs" style="padding-block:15px">${skel(64, 14).repeat(4)}</div>
          <div class="notes-tab-content skel-stack">${skel('100%')}${skel('94%')}${skel('97%')}${skel('82%')}${skel('90%')}${skel('58%')}</div>
        </section>
      </div>
    </div>
  `
}

// 저장해 둔 주석으로 목록을 먼저 보여준 뒤, 문서마다 서버와 맞추고 달라진 것만 다시 그린다.
async function syncPaperEntries(root, isCurrent) {
  const waiting = sortPapers(allPapers)
  const selected = waiting.findIndex(entry => entry.doc.id === selectedDocId)
  if (selected > 0) waiting.unshift(...waiting.splice(selected, 1))
  const worker = async () => {
    while (waiting.length && isCurrent()) {
      const entry = waiting.shift()
      try { await syncDocumentAnnotations(entry.doc.id) } catch { continue } // 오프라인: 저장해 둔 것을 그대로 쓴다.
      if (!isCurrent()) return
      const { items, counts } = buildPaperEntry(entry.doc)
      if (JSON.stringify(items) === JSON.stringify(entry.items)) continue
      Object.assign(entry, { items, counts: { ...counts, externalNotes: entry.counts.externalNotes, artifacts: entry.counts.artifacts } })
      entry.hasAnyNotes = entryHasNotes(entry)
      root.querySelector(`.notes-paper-row[data-doc-id="${CSS.escape(entry.doc.id)}"]`)?.remove()
      renderPaperList(root)
      if (entry.doc.id !== selectedDocId) continue
      if (entry.items[activeSubtab]) renderDetail(root)
      else root.querySelectorAll('.notes-tab-btn').forEach(button => { // 쓰는 중인 노트와 브리핑은 건드리지 않는다.
        const count = button.querySelector('.notes-tab-count')
        if (count) count.textContent = String(subtabBadgeCount(entry, button.dataset.subtab))
      })
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
}

document.addEventListener('easypaper:artifacts-updated', ({ detail }) => {
  if (detail?.from === 'notesPage') return
  artifactsCache.clear()
  const root = document.getElementById('page-notes')
  if (!root || !root.classList.contains('active')) return
  const generation = renderGeneration
  const isCurrent = () => generation === renderGeneration && root.classList.contains('active')
  void hydrateArtifactCounts(root, isCurrent)
  if (selectedDocId && activeSubtab === 'artifacts') {
    const entry = allPapers.find(en => en.doc.id === selectedDocId)
    ensureArtifactsLoaded(root, selectedDocId, { force: true })
    if (entry) rerenderArtifactsTab(root, entry)
  }
})

export function resetNotesPage() {
  renderGeneration += 1
  artifactsLoadGeneration += 1
  artifactCountsGeneration += 1
  unmountBriefVisual()
  unmountBriefVisual = () => {}
  const root = document.getElementById('page-notes')
  if (root) cleanupA2uiSurfaces(root)
  artifactsCache.clear()
  summaryCache.clear()
  keptDocNotes.clear()
  resetDocNoteEditorState()
  allPapers = []
  selectedDocId = null
}

window.addEventListener('lab-account-cleared', resetNotesPage)

export async function renderNotesPage(documentMode = 'research', { confirm, prompt, toast } = {}) {
  const root = document.getElementById('page-notes')
  if (!root) return
  for (const [key, cached] of summaryCache) {
    if (cached.status === 'error') summaryCache.delete(key)
  }
  const normalizedMode = documentMode === 'general' ? 'general' : 'research'
  if (normalizedMode !== activeDocumentMode) {
    artifactsLoadGeneration += 1
    artifactCountsGeneration += 1
    artifactsCache.clear()
  }
  const generation = ++renderGeneration
  activeDocumentMode = normalizedMode
  if (confirm) confirmDialog = confirm
  if (prompt) promptDialog = prompt
  if (toast) toastFn = toast
  stashDocNoteEditor()
  const isCurrent = () => generation === renderGeneration && root.classList.contains('active')

  cleanupA2uiSurfaces(root)
  root.innerHTML = shellHtml()
  attachListeners(root)
  installPaneResizer(root.querySelector('.notes-layout > .pane-resizer'), { pane: root.querySelector('.notes-sidebar'), storageKey: 'easypaper_notes_list_width' })

  let docs = []
  try {
    const data = await fetchLibrary({ documentMode })
    docs = data.documents || []
  } catch (err) {
    console.error('Notes page: failed to load library:', err)
    if (isCurrent()) {
      const listEl = root.querySelector('.notes-paper-list-items')
      if (listEl) listEl.innerHTML = `<div class="notes-empty" role="alert">${icon('alertTriangle', 24, 'aria-hidden="true"')}<p>${escapeHtml(activeDocumentMode === 'general' ? t('dashboard:notesLoadDocumentsFailed') : t('dashboard:notesLoadPapersFailed'))}</p></div>`
      root.querySelector('.notes-detail')?.replaceChildren()
    }
    return
  }

  if (!isCurrent()) return

  if (docs.length === 0) {
    allPapers = []
    selectedDocId = null
    renderPaperList(root)
    renderDetail(root)
    return
  }

  allPapers = docs.map(buildPaperEntry)

  if (!selectedDocId || !allPapers.some(e => e.doc.id === selectedDocId)) {
    selectedDocId = sortPapers(allPapers)[0].doc.id
  }

  // 필터 탭 활성 상태를 모듈 상태와 동기화(재방문 시 이전 필터 유지)
  root.querySelectorAll('.notes-filter-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === filterMode))
  const searchInput = root.querySelector('.notes-search-input')
  if (searchInput) searchInput.value = searchQuery

  restoreDocNoteEditor()
  renderPaperList(root)
  renderDetail(root)
  await Promise.all([
    hydrateArtifactCounts(root, isCurrent),
    syncPaperEntries(root, isCurrent),
  ])
}
