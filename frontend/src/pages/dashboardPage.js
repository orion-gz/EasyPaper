import { documentUiCopy } from '../documentUiCopy.js'
// 대시보드 페이지 — 워크스페이스 셸의 #page-dashboard 컨테이너를 전담 렌더링한다.
// 모든 위젯은 실제 백엔드 데이터(/api/library/dashboard, /timeline, /library,
// /graph, /graph/recommendations, /library/reading-stats)에서 가져오거나 그
// 위에서 클라이언트단으로 정직하게 계산한 값만 사용한다 - 뒷받침할 데이터가
// 없는 지표(연구 점수 등)는 만들어내지 않고 통째로 생략했다(자세한 내용은
// 각 렌더 함수 주석 참고). 읽기 시간은 main.js의 읽기 시간 하트비트
// (뷰어/비교 화면이 보이고 포커스된 동안 적립 → 서버 전송)가 쌓은 실측치를
// fetchReadingTimeStats()로 가져온 것이다.
import './../styles/dashboard.css'
import '../styles/reading-history.css'
import { fetchLibraryDashboard, fetchDashboardInsights, fetchLibraryTimeline, fetchReadingRecommendations, fetchCachedReadingRecommendations, fetchLibrary, fetchLibraryGraph, fetchReadingTimeStats, fetchReadingAnalyticsSummary, loadView } from '../library.js'
import { icon } from '../icons.js'
import { partialLoadNotice, setStatusState, skel, skeletonLabel, skeletonLines } from '../statusState.js'
import { readPageCount, lastActivityIso, hasReadActivity, computeStreakDays, todayKey, addDaysKey, isWithinDaysLocal, isoToLocalDateKey, keyToLocalDate } from '../readPages.js'
import { periodStats, sumSecondsByDayRange, formatDuration, deltaDurationHtml, getCategoryLabel, CATEGORY_COLOR_VAR, CATEGORY_ORDER } from './readingHistoryPage.js'
import { formatTranslationHtml, applyKatexToElement } from '../textFormat.js'
import { applyLanguageAttributes, getLocale, t, formatNumber as intlFormatNumber, formatDate, formatRelativeTime } from '../i18n.js'
import { getModeSetting } from '../modeSettings.js'
import { enableAutoAnimateAll } from '../interactiveUi.js'

let renderGeneration = 0

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function emptyNote(text) {
  return `<p class="dash-empty-note">${escapeHtml(text)}</p>`
}

function formatNumber(n) {
  return intlFormatNumber(n || 0)
}

function resolveDashboardContentLang(documentMode = 'research') {
  try {
    return getModeSetting('targetLang', documentMode) || getLocale()
  } catch {
    return getLocale()
  }
}

function applyDashboardRecommendationLanguage(container, langCode) {
  if (!container) return
  container.querySelectorAll('.dash-rec-reason').forEach(node => {
    applyLanguageAttributes(node, langCode)
  })
}

function applyDashboardInsightsLanguage(root, insights, langCode) {
  const insightList = root?.querySelector('.dash-insight-list')
  if (!insightList) return
  const items = (insights || []).slice(0, 4)
  applyLanguageAttributes(insightList, langCode)
  insightList.querySelectorAll('.dash-insight-item').forEach((li, idx) => {
    const textEl = li.querySelector('span:last-child')
    const item = items[idx]
    const itemLang = item?.target_lang || (item?.message_code ? getLocale() : langCode)
    applyLanguageAttributes(textEl, itemLang)
  })
}

function relativeTimeKo(iso) {
  return iso ? formatRelativeTime(iso) : ''

}

function truncateLabel(s, n) {
  if (!s) return ''
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

// ── 통계 카드 ──────────────────────────────────────────────────────────
const STAT_DEFS = [
  { key: 'total_papers', label: '논문', iconName: 'bookOpen', weekly: (c7) => c7?.uploadedPapers || 0 },
  { key: 'read_papers', get label() { return t('dashboard:readPapers') }, iconName: 'checkCircle', weekly: (c7) => c7?.papersRead || 0 },
  { key: 'read_pages', label: '읽은 페이지', iconName: 'fileText', weekly: (c7, wp) => wp || 0 },
  // 개념은 생성 시각이 저장되지 않아 "이번 주 신규 개념 수"를 계산할 근거가
  // 없다 - 지어내지 않고 주간 델타 자체를 생략한다.
  { key: 'total_concepts', label: '개념', iconName: 'layers', weekly: null },
  { key: 'total_questions', label: '질문', iconName: 'messageCircle', weekly: (c7) => c7?.questions || 0 },
  { key: 'total_notes', label: '메모', iconName: 'edit3', weekly: (c7) => c7?.notes || 0 },
]

const GENERAL_STAT_DEFS = [
  { key: 'total_papers', label: '문서', iconName: 'bookOpen', weekly: (c7) => c7?.uploadedPapers || 0 },
  { key: 'read_papers', get label() { return t('dashboard:readDocuments') }, iconName: 'checkCircle', weekly: (c7) => c7?.papersRead || 0 },
  { key: 'read_pages', label: '읽은 페이지', iconName: 'fileText', weekly: (c7, wp) => wp || 0 },
  { key: 'total_questions', label: '질문', iconName: 'messageCircle', weekly: (c7) => c7?.questions || 0 },
  { key: 'total_notes', label: '메모', iconName: 'edit3', weekly: (c7) => c7?.notes || 0 },
]

function renderStatCard(def, value, curr7, weeklyPagesRead) {
  const delta = def.weekly ? def.weekly(curr7, weeklyPagesRead) : null
  const deltaHtml = delta === null ? '<span class="dash-stat-delta" aria-hidden="true"></span>' : `
    <div class="dash-stat-delta ${delta > 0 ? 'is-up' : ''}">
      ${delta > 0 ? icon('chevronUp', 11) : ''}
      <span>${t('dashboard:thisWeekDelta', { count: delta, value: delta > 0 ? `+${formatNumber(delta)}` : '0' })}</span>
    </div>
  `
  return `
    <div class="dash-stat-card">
      <div class="dash-stat-top">
        <div class="dash-stat-label">${escapeHtml(def.label)}</div>
      </div>
      <div class="dash-stat-value">${formatNumber(value)}</div>
      ${deltaHtml}
    </div>
  `
}

function renderStatGrid(stats, curr7, weeklyPagesRead, isGeneralDocumentMode = false) {
  const safeStats = stats || {}
  const definitions = isGeneralDocumentMode ? GENERAL_STAT_DEFS : STAT_DEFS
  return `
    <div class="dash-stat-grid">
      ${definitions.map(def => renderStatCard(def, safeStats[def.key], curr7, weeklyPagesRead)).join('')}
    </div>
  `
}

// ── AI 인사이트 ── services/knowledge_graph.get_ai_insights가 사용자의 최근
// 질문/메모 내용을 근거로 LLM(llm_client.generate_dashboard_insights, 지도교수
// 멘토 페르소나)을 호출해 이해도 진단/교수자 조언/관점 제시/근거 있는 격려를
// 생성한다(하루 단위로 캐싱 - 매일 최신화). LLM 호출이 실패하면 백엔드가
// 조용히 규칙 기반 지식 격차 감지 결과로 대체하므로, 프론트는 type이 둘 중
// 어느 체계든 적절한 아이콘만 골라주면 된다.
const INSIGHT_TYPE_ICON = {
  gap_diagnosis: 'helpCircle',
  mentor_advice: 'lightbulb',
  perspective: 'compare',
  encouragement: 'smile',
  low_question_concept: 'messageCircle',
  no_notes_paper: 'edit3',
}

// 카드 틀만 먼저 그리고 내용은 loadInsights가 채운다 - 캐시가 없는 날에는 LLM
// 응답까지 수십 초가 걸릴 수 있어 대시보드 전체가 기다리게 하지 않는다.
function renderInsightsCard() {
  return `
    <div class="dash-card dash-card-insights">
      <div class="dash-card-head"><h3>${icon('lightbulb', 15)}AI 인사이트</h3></div>
      <div data-insights-body></div>
    </div>
  `
}

function renderInsightItemsHtml(insights) {
  const items = (insights || []).slice(0, 4)
  return items.length === 0
    ? emptyNote('아직 표시할 인사이트가 없습니다. 논문을 더 읽고 질문/메모를 남기면 여기에 제안이 쌓입니다.')
    : `<ul class="dash-insight-list">${items.map(g => `
        <li class="dash-insight-item">
          <span class="dash-insight-icon">${icon(INSIGHT_TYPE_ICON[g.type] || 'lightbulb', 14)}</span>
          <span>${formatTranslationHtml(g.message)}</span>
        </li>`).join('')}</ul>`
}

async function loadInsights(body, contentLang) {
  try {
    await loadView(`insights:${contentLang}`, {
      load: async () => ({ data: (await fetchDashboardInsights()).insights || [] }),
      showPlaceholder: () => {
        body.innerHTML = skeletonLines(t('dashboard:insightsLoading'), ['100%', '86%', '94%', '72%', '90%', '58%'])
      },
      show: insights => {
        body.innerHTML = renderInsightItemsHtml(insights)
        applyKatexToElement(body.querySelector('.dash-insight-list'))
        applyDashboardInsightsLanguage(body, insights, contentLang)
      },
      showStale: err => console.error('Dashboard: insights could not be refreshed:', err),
    })
  } catch (err) {
    console.error('Dashboard: insights failed:', err)
    const note = document.createElement('div')
    // A TypeError is a lost connection; its browser text means nothing to the reader.
    setStatusState(note, err instanceof TypeError ? t('dashboard:insightsLoadFailed') : err.message, 'error',
      { action: { label: t('common:briefing.retry'), run: () => loadInsights(body, contentLang) } })
    body.replaceChildren(note)
  }
}

// ── 이번 주 활동 ── Reading History 통계 엔진과 동일한 주간 집계 데이터를 공유하여 시각화한다.
function renderWeeklyActivityCard(curr7, weeklyPagesRead, weeklySeconds, stats, readingStats, docs, isGeneralDocumentMode = false) {
  const safeDocs = Array.isArray(docs) ? docs : []
  const totalCompletedCount = stats?.read_papers ?? safeDocs.filter(d => d?.metadata?.read === true).length
  const totalSeconds = readingStats?.total_seconds || 0
  const rows = [
    { iconName: 'bookOpen', label: isGeneralDocumentMode ? t('dashboard:readDocuments') : t('dashboard:readPapers'), value: curr7?.papersRead || 0, total: totalCompletedCount, kind: 'count' },
    { iconName: 'fileText', label: '읽은 페이지', value: weeklyPagesRead || 0, total: stats?.total_pages || 0, kind: 'count' },
    { iconName: 'messageCircle', label: '질문', value: curr7?.questions || 0, total: stats?.total_questions || 0, kind: 'count' },
    { iconName: 'clock', label: '읽은 시간', value: weeklySeconds || 0, total: totalSeconds, kind: 'duration' },
  ]
  return `
    <div class="dash-card dash-card-weekly">
      <div class="dash-card-head">
        <h3>${icon('zap', 15)}이번 주 활동</h3>
        <span class="dash-card-tag">최근 7일</span>
      </div>
      <div class="dash-activity-list">
        ${rows.map(r => {
          const pct = r.total > 0 ? Math.min(100, Math.round((r.value / r.total) * 100)) : 0
          const valueText = r.kind === 'duration' ? `${formatDuration(r.value)} / ${formatDuration(r.total)}` : `${formatNumber(r.value)} / ${formatNumber(r.total)}`
          return `
            <div class="dash-activity-row">
              <div class="dash-activity-top">
                <span class="dash-activity-label">${icon(r.iconName, 13)}${escapeHtml(r.label)}</span>
                <span class="dash-activity-value">${valueText}</span>
              </div>
              <div class="dash-activity-track"><div class="dash-activity-fill" style="width:${pct}%"></div></div>
            </div>
          `
        }).join('')}
      </div>
    </div>
  `
}

// ── 연구 성과 & Reading Score ──
// 정독/스키밍 비율: paper_stats(논문별 최신 세션의 reading_depth)를 근거로 계산한다.
// determine_reading_depth()가 검증 페이지 비율 20% 이상일 때부터 'Reading' 단계를
// 부여하므로, 'Opened'/'Browsing'(검증 근거 부족)만 스키밍으로, 그 이상은 정독으로 분류한다.
function computeDepthRatio(analyticsSummary) {
  const paperStats = Object.values(analyticsSummary?.paper_stats || {})
  const total = paperStats.length
  if (total === 0) return null
  const skimCount = paperStats.filter(p => p.reading_depth === 'Opened' || p.reading_depth === 'Browsing').length
  const deepCount = total - skimCount
  const deepPct = Math.round((deepCount / total) * 100)
  return { deepCount, skimCount, deepPct, skimPct: 100 - deepPct }
}

const CONTRIB_WEEKS = 16

function buildActivityHeatmapModel(events, secondsByDay = {}) {
  const endKey = todayKey()
  const endDate = keyToLocalDate(endKey)
  const endDowMonday0 = (endDate.getDay() + 6) % 7
  const totalDays = (CONTRIB_WEEKS - 1) * 7 + endDowMonday0 + 1
  const startKey = addDaysKey(endKey, -(totalDays - 1))

  const eventCounts = new Map()
  for (const ev of events || []) {
    const k = isoToLocalDateKey(ev?.timestamp)
    if (k) eventCounts.set(k, (eventCounts.get(k) || 0) + 1)
  }

  const days = []
  let maxSignal = 0
  let activeDays = 0
  for (let i = 0; i < totalDays; i++) {
    const key = addDaysKey(startKey, i)
    const seconds = Math.max(0, Number(secondsByDay?.[key]) || 0)
    const evCount = eventCounts.get(key) || 0
    const signal = Math.round(seconds / 60) + evCount * 4
    if (seconds > 0 || evCount > 0) activeDays++
    if (signal > maxSignal) maxSignal = signal
    days.push({ key, seconds, evCount, signal, col: Math.floor(i / 7), row: i % 7 })
  }

  const b1 = Math.max(1, Math.ceil(maxSignal * 0.25))
  const b2 = Math.max(2, Math.ceil(maxSignal * 0.5))
  const b3 = Math.max(3, Math.ceil(maxSignal * 0.75))
  for (const d of days) {
    d.level = d.signal <= 0 ? 0 : d.signal <= b1 ? 1 : d.signal <= b2 ? 2 : d.signal <= b3 ? 3 : 4
  }

  const months = []
  for (const d of days) {
    const dt = keyToLocalDate(d.key)
    if (d.col === 0 && d.row === 0 || dt.getDate() === 1) {
      if (!months.length || d.col - months[months.length - 1].col >= 2) {
        months.push({ col: d.col, label: formatDate(dt, { month: 'short' }) })
      }
    }
  }

  return { days, months, weeks: CONTRIB_WEEKS, totalDays, activeDays }
}

function formatHeatmapDayReadout(day) {
  const dt = keyToLocalDate(day.key)
  const dateLabel = formatDate(dt, { month: 'short', day: 'numeric' })
  if (day.seconds > 0 && day.evCount > 0) {
    return t('dashboard:heatmapDaySummary', { date: dateLabel, duration: formatDuration(day.seconds), events: formatNumber(day.evCount) })
  }
  if (day.seconds > 0) {
    return t('dashboard:heatmapDayDurationOnly', { date: dateLabel, duration: formatDuration(day.seconds) })
  }
  if (day.evCount > 0) {
    return t('dashboard:heatmapDayEventsOnly', { date: dateLabel, events: formatNumber(day.evCount) })
  }
  return t('dashboard:heatmapNoActivity', { date: dateLabel })
}

function renderActivityHeatmapHtml(events, secondsByDay, score) {
  const model = buildActivityHeatmapModel(events, secondsByDay)
  const activePct = model.totalDays > 0 ? Math.round((model.activeDays / model.totalDays) * 100) : 0
  const defaultReadout = t('dashboard:activeDaysRatio', { days: model.totalDays, percent: activePct })
  const weekdayRows = [t('dashboard:weekdayMon'), '', t('dashboard:weekdayWed'), '', t('dashboard:weekdayFri'), '', '']
  const byRow = Array.from({ length: 7 }, () => Array(model.weeks).fill(null))
  for (const d of model.days) byRow[d.row][d.col] = d
  const lastIdx = Math.max(0, model.days.length - 1)

  const gridRowsHtml = byRow.map((cols, rowIdx) => `
    <div role="row" class="dash-contrib-row">
      ${cols.map((cell, colIdx) => {
        if (!cell) return `<span class="dash-contrib-cell is-future" data-empty aria-hidden="true"></span>`
        const idx = colIdx * 7 + rowIdx
        const readout = formatHeatmapDayReadout(cell)
        return `<span role="gridcell" class="dash-contrib-cell" data-index="${idx}" data-level="${cell.level}" data-readout="${escapeHtml(readout)}" tabindex="${idx === lastIdx ? '0' : '-1'}" aria-label="${escapeHtml(readout)}"></span>`
      }).join('')}
    </div>
  `).join('')

  return `
    <div class="dash-contrib" data-contrib-root data-default-readout="${escapeHtml(defaultReadout)}">
      <div class="dash-contrib-meta">
        <span class="dash-contrib-readout" data-contrib-readout aria-live="polite">${escapeHtml(defaultReadout)}</span>
        <span class="dash-contrib-score-inline" title="${escapeHtml(t('dashboard:readingScoreTitle'))}">
          <span class="dash-contrib-score-label">${escapeHtml(t('dashboard:readingScoreTitle'))}</span>
          <strong class="dash-contrib-score-num">${score > 0 ? score.toFixed(1) : '—'}</strong>
        </span>
      </div>
      <div class="dash-contrib-canvas" style="--contrib-weeks:${model.weeks}">
        <div class="dash-contrib-months" aria-hidden="true">
          ${model.months.map(m => `<span class="dash-contrib-month" style="--col:${m.col}">${escapeHtml(m.label)}</span>`).join('')}
        </div>
        <div class="dash-contrib-body">
          <div class="dash-contrib-weekdays" aria-hidden="true">
            ${weekdayRows.map(w => `<span class="dash-contrib-weekday">${escapeHtml(w)}</span>`).join('')}
          </div>
          <div role="grid" class="dash-contrib-grid" data-contrib-grid aria-label="${escapeHtml(t('dashboard:heatmapAriaLabel', { weeks: model.weeks }))}">
            ${gridRowsHtml}
          </div>
        </div>
      </div>
      <div class="dash-contrib-legend">
        <span class="dash-contrib-legend-text" aria-hidden="true">${escapeHtml(t('dashboard:heatmapLess'))}</span>
        <div class="dash-contrib-swatches" role="group" aria-label="${escapeHtml(t('dashboard:heatmapFilterGroupAriaLabel'))}">
          ${[0, 1, 2, 3, 4].map(lvl => `<button type="button" class="dash-contrib-swatch" data-level-key="${lvl}" data-level="${lvl}" aria-pressed="false" aria-label="${escapeHtml(t('dashboard:heatmapLevelFilter', { level: lvl }))}"></button>`).join('')}
        </div>
        <span class="dash-contrib-legend-text" aria-hidden="true">${escapeHtml(t('dashboard:heatmapMore'))}</span>
      </div>
    </div>
  `
}

function renderProgressSummaryCard(events, heatmap, weeklySeconds, prevWeeklySeconds, analyticsSummary, weeklyCategoryStats, docs = [], isGeneralDocumentMode = false, secondsByDay = null) {
  const streak = computeStreakDays(events)
  const focusTopic = heatmap[0]
  const recentDocument = docs
    .filter(d => hasReadActivity(d?.metadata))
    .sort((a, b) => new Date(lastActivityIso(b.metadata, b.created_at)) - new Date(lastActivityIso(a.metadata, a.created_at)))[0]
  const score = analyticsSummary?.overall_avg_score || 0.0
  const depthRatio = computeDepthRatio(analyticsSummary)

  const catTotal = CATEGORY_ORDER.reduce((s, c) => s + (weeklyCategoryStats?.[c] || 0), 0)
  const categoryMixHtml = catTotal === 0 ? '' : `
      <div class="dash-category-mix">
        <div class="dash-category-mix-head">활동 유형별 시간 분포</div>
        <div class="rh-mix-bar">
          ${CATEGORY_ORDER.map(c => {
            const seconds = weeklyCategoryStats[c] || 0
            const pct = catTotal ? (seconds / catTotal) * 100 : 0
            if (pct <= 0) return ''
            return `<div class="rh-mix-seg" style="width:${pct}%;background:var(${CATEGORY_COLOR_VAR[c]})" title="${escapeHtml(getCategoryLabel(c, isGeneralDocumentMode))}: ${formatDuration(seconds)}"></div>`
          }).join('')}
        </div>
        <div class="dash-category-mix-legend">
          ${CATEGORY_ORDER.map(c => {
            const seconds = weeklyCategoryStats[c] || 0
            const pct = catTotal ? Math.round((seconds / catTotal) * 100) : 0
            return `<span class="dash-category-mix-item"><i class="dash-mix-dot" style="background:var(${CATEGORY_COLOR_VAR[c]})"></i>${escapeHtml(getCategoryLabel(c, isGeneralDocumentMode))} ${pct}%</span>`
          }).join('')}
        </div>
      </div>
  `

  return `
    <div class="dash-card dash-card-progress">
      <div class="dash-card-head">
        <h3>${icon('award', 15)}활동 요약</h3>
      </div>
      ${renderActivityHeatmapHtml(events, secondsByDay, score)}
      ${depthRatio ? `
      <div class="dash-depth-ratio">
        <div class="dash-depth-ratio-bar">
          <div class="dash-depth-ratio-seg is-deep" style="width:${depthRatio.deepPct}%" title="${escapeHtml(t('dashboard:deepReadTitle', { count: formatNumber(depthRatio.deepCount) }))}"></div>
          <div class="dash-depth-ratio-seg is-skim" style="width:${depthRatio.skimPct}%" title="${escapeHtml(t('dashboard:skimReadTitle', { count: formatNumber(depthRatio.skimCount) }))}"></div>
        </div>
        <div class="dash-depth-ratio-legend">
          <span><i class="dash-depth-dot is-deep"></i>${escapeHtml(t('dashboard:deepReadLegend', { percent: depthRatio.deepPct, count: formatNumber(depthRatio.deepCount) }))}</span>
          <span><i class="dash-depth-dot is-skim"></i>${escapeHtml(t('dashboard:skimReadLegend', { percent: depthRatio.skimPct, count: formatNumber(depthRatio.skimCount) }))}</span>
        </div>
      </div>
      ` : ''}
      <div class="dash-summary-grid">
        <div class="dash-summary-box">
          <div class="dash-summary-value">${formatNumber(streak)}<span class="dash-summary-unit">일</span></div>
          <div class="dash-summary-label">${escapeHtml(isGeneralDocumentMode ? t('dashboard:documentReadingStreak') : t('dashboard:researchStreak'))}</div>
        </div>
        <div class="dash-summary-box">
          <div class="dash-summary-value dash-summary-value-text">${formatDuration(weeklySeconds)}</div>
          <div class="dash-summary-label">주간 읽기 시간</div>
          <div class="dash-summary-delta">${deltaDurationHtml(weeklySeconds, prevWeeklySeconds, t('dashboard:comparedLastWeek'))}</div>
        </div>
        <div class="dash-summary-box">
          <div class="dash-summary-value dash-summary-value-text">${isGeneralDocumentMode
            ? escapeHtml(truncateLabel(recentDocument?.metadata?.title || recentDocument?.filename || '—', 12))
            : (focusTopic ? escapeHtml(truncateLabel(focusTopic.name, 12)) : '—')}</div>
          <div class="dash-summary-label">${escapeHtml(isGeneralDocumentMode ? t('dashboard:recentDocuments') : t('dashboard:focusTopic'))}</div>
        </div>
      </div>
      ${categoryMixHtml}
    </div>
  `
}

// ── 최근 읽은 논문 ── 완독 표시(metadata.read)된 논문뿐 아니라 읽던 중인
// 논문(metadata.last_page - 뷰어의 책갈피 기능이 저장하는 마지막 읽은 페이지)도
// 함께 보여준다("최근 읽은" = 최근에 펼쳐본 논문). 퍼센트는 번역 진행률이 아니라
// last_page/total_pages로 계산한 실제 읽은 진행률이고, 완독 표시된 논문은
// 퍼센트 대신 "완료" 칩을 보여준다.
//
// 정렬/날짜 표시 기준: last_read_at(뷰어를 열거나 페이지를 넘길 때마다 갱신되는
// "마지막으로 읽은 시각") / read_at(완독 표시 시각) / created_at(업로드 시각)
// 중 가장 최근 값을 쓴다. read_at만 쓰면 완독 표시를 안 하고 읽던 중인 논문은
// 계속 created_at으로 떨어져, 방금 읽었어도 날짜가 업로드 시점("3일 전" 등)에
// 고정되어 보이는 문제가 있었다.


const resumeNoticeKey = 'easypaper:show-resume-notice'
let resumeNoticeDismissed = false

function renderResearchEntry(docs) {
  const byActivity = [...docs].sort((a, b) => Date.parse(lastActivityIso(b.metadata, b.created_at)) - Date.parse(lastActivityIso(a.metadata, a.created_at)))
  const ongoing = byActivity.find(doc => !doc.metadata?.read && Number.isInteger(doc.metadata?.last_page))
  const doc = ongoing || byActivity[0]
  if (!doc) return `<section class="dash-entry"><h2>${t('dashboard:firstPaper')}</h2><button type="button" class="btn btn-primary" data-add-pdf>${t('dashboard:addPdf')}</button></section>`
  const title = escapeHtml(doc.metadata?.title || doc.filename)
  const viewerHref = `#viewer?id=${encodeURIComponent(doc.id)}`
  const coverSrc = `/api/library/${encodeURIComponent(doc.id)}/cover`
  const cats = ((doc.metadata && doc.metadata.categories) || []).slice(0, 3)
  const catsHtml = cats.length
    ? `<div class="dash-resume-cats">${cats.map(c => `<span class="dash-resume-cat">${escapeHtml(c)}</span>`).join('')}</div>`
    : ''
  if (!ongoing) return `<section class="dash-entry dash-entry-card">
    <div class="dash-resume-lead">
      <img class="dash-resume-cover" src="${coverSrc}" alt="" loading="lazy" onerror="this.style.display='none'" />
      <div class="dash-resume-details">
        <span class="dash-resume-eyebrow">${escapeHtml(t('dashboard:recentPapers'))}</span>
        <h2>${title}</h2>
        ${catsHtml}
        <div class="dash-resume-meta">
          <span>${formatNumber(doc.total_pages || 0)}p</span>
          <span>${relativeTimeKo(lastActivityIso(doc.metadata, doc.created_at))}</span>
        </div>
      </div>
    </div>
    <a class="btn btn-primary" href="${viewerHref}">${t('dashboard:openPaper')}</a>
  </section>`

  const totalPages = Math.max(1, Number(ongoing.total_pages) || 1)
  const currentPage = Math.max(1, ongoing.metadata.last_page)
  const pct = Math.min(100, Math.round((currentPage / totalPages) * 100))
  const enabled = localStorage.getItem(resumeNoticeKey) !== 'false'
  const visible = enabled && !resumeNoticeDismissed
  return `<section class="dash-resume${visible ? '' : ' is-dismissed'}" data-resume-notice>
    <div class="dash-resume-controls">
      <label><input type="checkbox" data-show-resume ${enabled ? 'checked' : ''}> ${t('dashboard:showResumeNotice')}</label>
      <button type="button" class="btn btn-secondary" data-dismiss-resume aria-label="${t('dashboard:dismissResumeNotice')}" ${visible ? '' : 'hidden'}>${icon('x', 15)}</button>
    </div>
    <div class="dash-entry dash-resume-content" data-resume-content ${visible ? '' : 'hidden'}>
      <div class="dash-resume-lead">
        <img class="dash-resume-cover" src="${coverSrc}" alt="" loading="lazy" onerror="this.style.display='none'" />
        <div class="dash-resume-details">
          <span class="dash-resume-eyebrow">${escapeHtml(t('dashboard:resumePaper'))}</span>
          <h2>${title}</h2>
          ${catsHtml}
          <div class="dash-resume-meta">
            <span>${t('dashboard:entryPage', { page: currentPage })} / ${formatNumber(totalPages)}p</span>
            <span class="dash-resume-pct">${pct}%</span>
          </div>
          <div class="dash-activity-track small"><div class="dash-activity-fill" style="width:${pct}%"></div></div>
        </div>
      </div>
      <a class="btn btn-primary" href="${viewerHref}">${t('dashboard:resumePaper')}</a>
    </div>
  </section>`
}

function renderRecentPapersCard(docs, isGeneralDocumentMode = false) {
  const read = docs
    .filter(d => (d.metadata && d.metadata.read) || Number.isInteger(d.metadata?.last_page))
    .sort((a, b) => new Date(lastActivityIso(b.metadata, b.created_at)).getTime() - new Date(lastActivityIso(a.metadata, a.created_at)).getTime())
    .slice(0, 5)
  const items = read.length > 0
    ? read
    : [...docs]
      .sort((a, b) => new Date(lastActivityIso(b.metadata, b.created_at)).getTime() - new Date(lastActivityIso(a.metadata, a.created_at)).getTime())
      .slice(0, 4)

  return `
    <div class="dash-card dash-card-list dash-card-recent-papers">
      <div class="dash-card-head">
        <h3>${icon('bookOpen', 15)}${escapeHtml(isGeneralDocumentMode ? t('dashboard:recentDocuments') : t('dashboard:recentPapers'))}</h3>
        <a href="#" class="dash-link" data-nav="library">${t('dashboard:viewAll')}${icon('chevronRight', 14)}</a>
      </div>
      ${items.length === 0 ? emptyNote(isGeneralDocumentMode ? t('dashboard:noReadDocuments') : t('dashboard:noReadPapers')) : `
      <ul class="dash-paper-list">
        ${items.map(d => {
          const title = (d.metadata && d.metadata.title) || d.filename
          const isDone = d.metadata?.read === true
          const total = d.total_pages || 1
          const lastPage = d.metadata?.last_page
          const hasProgress = isDone || Number.isInteger(lastPage)
          const pct = isDone ? 100 : (Number.isInteger(lastPage) ? Math.min(100, Math.round((lastPage / total) * 100)) : 0)
          const cats = ((d.metadata && d.metadata.categories) || []).slice(0, 2)
          const progressHtml = isDone
            ? `<span class="dash-paper-done-chip">${icon('checkCircle', 12)}완료</span>`
            : hasProgress
              ? `
                <div class="dash-activity-track small"><div class="dash-activity-fill" style="width:${pct}%"></div></div>
                <span class="dash-paper-pct">${pct}%</span>
              `
              : `<span class="dash-paper-pages-chip">${formatNumber(d.total_pages || 0)}p</span>`
          return `
            <li class="dash-paper-item" data-doc-id="${escapeHtml(d.id)}" tabindex="0" role="button">
              <img class="dash-paper-cover" src="/api/library/${encodeURIComponent(d.id)}/cover" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
              <div class="dash-paper-info">
                <div class="dash-paper-title">${escapeHtml(title)}</div>
                <div class="dash-paper-meta">
                  <span>${cats.length ? escapeHtml(cats.join(' · ')) : ''}</span>
                  <span class="dash-paper-time">${relativeTimeKo(lastActivityIso(d.metadata, d.created_at))}</span>
                </div>
                <div class="dash-paper-progress-row">
                  ${progressHtml}
                </div>
              </div>
            </li>
          `
        }).join('')}
      </ul>`}
    </div>
  `
}

// ── 최근 질문 ── dashboard.recent_questions를 그대로 사용(이미 timeline에서
// type==='question'만 골라 최신순으로 내려준다).
function renderRecentQuestionsCard(list, isGeneralDocumentMode = false) {
  const items = (list || []).slice(0, 5)
  return `
    <div class="dash-card dash-card-list dash-card-questions">
      <div class="dash-card-head">
        <h3>${icon('messageCircle', 15)}최근 질문</h3>
        <a href="#" class="dash-link" data-nav="chats">${t('dashboard:viewAll')}${icon('chevronRight', 14)}</a>
      </div>
      ${items.length === 0 ? emptyNote('최근 질문이 없습니다.') : `
      <ul class="dash-question-list">
        ${items.map(q => `
          <li class="dash-question-item" data-doc-id="${escapeHtml(q.doc_id || '')}" title="${documentUiCopy('이 논문의 채팅으로 이동', isGeneralDocumentMode ? 'general' : 'research')}" tabindex="0" role="button">
            <span class="dash-question-icon">${icon('messageCircle', 13)}</span>
            <div class="dash-question-body">
              <div class="dash-question-text">${escapeHtml(q.summary || '')}</div>
              <div class="dash-question-meta">${escapeHtml(q.doc_title || '')}<span class="dash-dot">·</span>${relativeTimeKo(q.timestamp)}</div>
            </div>
          </li>
        `).join('')}
      </ul>`}
    </div>
  `
}

// ── AI 추천 논문 ── /library/graph/recommendations(전체 생성)는 LLM+OpenAlex를
// 여러 번 호출하는 무거운 엔드포인트라, 백엔드 주석과 기존 그래프 탭 구현이
// 그러듯 사용자가 버튼을 눌렀을 때만 새로 생성한다(불필요한 지연/비용 방지).
// 다만 이미 생성된 캐시가 있으면(/recommendations/cached, 유효기간 이내 조회만
// 하고 새로 생성하진 않는 가벼운 엔드포인트) 대시보드 진입 시 바로 보여줘,
// 캐시가 있는데도 매번 버튼을 눌러야 했던 문제를 없앤다.
function scholarSearchUrl(title) {
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(title || '')}`
}

const REC_DISPLAY_LIMIT = 10

function renderRecItemsHtml(recommendations) {
  return `
    <ul class="dash-rec-list">
      ${recommendations.slice(0, REC_DISPLAY_LIMIT).map(r => `
        <li class="dash-rec-item">
          <a href="${escapeHtml(scholarSearchUrl(r.title))}" target="_blank" rel="noopener noreferrer" class="dash-rec-title">${escapeHtml(r.title || '')}</a>
          ${r.year ? `<span class="dash-rec-year">${escapeHtml(String(r.year))}</span>` : ''}
          ${r.reason ? `<div class="dash-rec-reason">${escapeHtml(r.reason)}</div>` : ''}
        </li>
      `).join('')}
    </ul>
  `
}

function renderRecommendationsCard(cachedRecommendations) {
  const hasCached = Array.isArray(cachedRecommendations) && cachedRecommendations.length > 0
  return `
    <div class="dash-card dash-card-list dash-card-recs">
      <div class="dash-card-head">
        <h3>${icon('compass', 15)}AI 추천 논문</h3>
        <button type="button" class="dash-recs-head-btn ai-action-btn is-sm ${hasCached ? '' : 'is-hidden'}" data-recs-refresh-btn title="새로운 추천을 다시 받아옵니다">${icon('refreshCw', 13)}다시 생성</button>
      </div>
      <div class="dash-recs-body" data-recs-body>
        ${hasCached ? renderRecItemsHtml(cachedRecommendations) : `
          ${emptyNote('읽은 논문들을 바탕으로 다음에 읽으면 좋을 논문을 추천받아 보세요.')}
          <button type="button" class="dash-recs-btn ai-action-btn" data-recs-btn>${icon('compass', 14)}추천 받기</button>
        `}
      </div>
    </div>
  `
}

// ── 개념 히트맵 ── dashboard.heatmap(paper_count+question_count 합인 score
// 기준 정렬)을 그대로 타일로 표시하고, 색 진하기는 이 목록 안에서의
// 상대적 score로 정규화한다.
function renderHeatmapCard(heatmap) {
  const safeHeatmap = Array.isArray(heatmap) ? heatmap : []
  const maxScore = safeHeatmap.length ? Math.max(...safeHeatmap.map(h => h?.score || 0)) : 0
  return `
    <div class="dash-card dash-card-heatmap">
      <div class="dash-card-head">
        <h3>${icon('tag', 15)}개념 히트맵</h3>
        <a href="#" class="dash-link" data-nav="graph" data-subview="heatmap">${t('dashboard:viewAll')}${icon('chevronRight', 14)}</a>
      </div>
      ${safeHeatmap.length === 0 ? emptyNote('아직 추출된 개념이 없습니다.') : `
      <div class="dash-heat-grid">
        ${safeHeatmap.slice(0, 8).map(h => {
          const pct = maxScore > 0 ? Math.max(6, Math.round(((h?.score || 0) / maxScore) * 100)) : 6
          return `
            <div class="dash-heat-cell" data-node-id="concept:${escapeHtml(String(h?.concept_id || ''))}" title="${escapeHtml(h?.name || '')} · 논문 ${h?.paper_count || 0}편 · 질문 ${h?.question_count || 0}개 · 클릭하면 연구 그래프에서 보기" tabindex="0" role="button">
              <div class="dash-heat-swatch" style="--heat-pct:${pct}%"></div>
              <div class="dash-heat-label">${escapeHtml(h?.name || '')}</div>
              <div class="dash-heat-count">${formatNumber(h?.score || 0)}</div>
            </div>
          `
        }).join('')}
      </div>
      <div class="dash-heat-legend"><span>낮음</span><div class="dash-heat-legend-bar"></div><span>높음</span></div>
      `}
    </div>
  `
}

// ── 연구 타임라인(최근 7일) ── /library/timeline 이벤트를 그대로 시간순
// 미니 리스트로 보여준다.
const TIMELINE_TYPE_LABEL = { uploaded: '업로드', read: '읽음', browsed: '열람', question: '질문', note: '메모' }

function renderTimelineCard(events, isGeneralDocumentMode = false) {
  const safeEvents = Array.isArray(events) ? events : []
  const recent = safeEvents.filter(e => e && isWithinDaysLocal(e.timestamp, 7)).slice(0, 7)
  return `
    <div class="dash-card dash-card-timeline">
      <div class="dash-card-head">
        <h3>${icon('clock', 15)}${escapeHtml(isGeneralDocumentMode ? t('dashboard:documentActivityTimeline') : t('dashboard:researchTimeline'))}</h3>
        <a href="#" class="dash-link" data-nav="history">${t('dashboard:viewAll')}${icon('chevronRight', 14)}</a>
      </div>
      <div class="dash-card-tag dash-card-tag-inline">최근 7일</div>
      ${recent.length === 0 ? emptyNote('최근 7일간 활동이 없습니다.') : `
      <ul class="dash-timeline-list">
        ${recent.map(e => {
          const isDeleted = Boolean(e.is_deleted)
          return `
          <li class="dash-timeline-item dash-timeline-${escapeHtml(e.type || '')} ${isDeleted ? 'is-deleted' : ''}" data-doc-id="${escapeHtml(e.doc_id || '')}" data-type="${escapeHtml(e.type || '')}" data-is-deleted="${isDeleted ? 'true' : 'false'}" title="${documentUiCopy(isDeleted ? '삭제된 논문입니다' : '이 논문 열기', isGeneralDocumentMode ? 'general' : 'research')}" tabindex="0" role="button">
            <span class="dash-timeline-dot"></span>
            <div class="dash-timeline-body">
              <div class="dash-timeline-top">
                <span class="dash-timeline-type">${escapeHtml(TIMELINE_TYPE_LABEL[e.type] || e.type || '')}</span>
                <span class="dash-timeline-time">${relativeTimeKo(e.timestamp)}</span>
              </div>
              <div class="dash-timeline-title">
                ${escapeHtml(e.doc_title || '')}
                ${isDeleted ? '<span class="rh-deleted-badge">삭제됨</span>' : ''}
              </div>
              ${e.summary ? `<div class="dash-timeline-summary">${escapeHtml(e.summary)}</div>` : ''}
            </div>
          </li>
        `}).join('')}
      </ul>`}
    </div>
  `
}

// ── 연구 그래프 미리보기 ── /library/graph의 실제 노드/엣지에서, 개념
// 히트맵 1위 개념을 중심으로 직접 연결된 이웃(해당 개념을 가진 논문 =
// has_concept 엣지, 유사 개념 = similar_to 엣지)만 뽑아 작은 방사형
// SVG로 그린다. "추천 논문"은 아직 라이브러리에 없는 논문이라 그래프
// 노드 자체가 없으므로 범례에서 제외했다(실데이터 없는 항목은 만들지
// 않는다는 원칙).
function buildGraphPreview(graphData, heatmap) {
  if (!graphData || !Array.isArray(graphData.nodes) || !Array.isArray(graphData.edges) || !Array.isArray(heatmap) || !heatmap.length) return null
  const nodeById = new Map(graphData.nodes.map(n => [n?.id, n]).filter(([id]) => Boolean(id)))
  const top = heatmap.find(h => h && nodeById.has(`concept:${h.concept_id}`))
  if (!top) return null
  const centerId = `concept:${top.concept_id}`
  const center = nodeById.get(centerId)
  if (!center) return null

  const seen = new Set()
  const neighbors = []
  for (const e of graphData.edges) {
    if (!e || e.source === undefined || e.target === undefined) continue
    if (e.source !== centerId && e.target !== centerId) continue
    const otherId = e.source === centerId ? e.target : e.source
    if (seen.has(otherId)) continue
    const node = nodeById.get(otherId)
    if (!node || (node.type !== 'paper' && node.type !== 'concept')) continue
    seen.add(otherId)
    neighbors.push(node)
    if (neighbors.length >= 7) break
  }
  if (neighbors.length === 0) return null
  return { center, neighbors }
}

function renderMiniGraphSvg({ center, neighbors }) {
  const W = 280, H = 176
  const cx = W / 2, cy = H / 2 + 6
  const r = 66
  const n = neighbors.length
  const points = neighbors.map((node, i) => {
    const angle = (Math.PI * 2 * i) / n - Math.PI / 2
    return { node, x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) }
  })

  const lines = points.map(p => `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" class="dash-graph-edge" />`).join('')
  const nodesHtml = points.map(p => {
    const isPaper = p.node.type === 'paper'
    const labelY = p.y > cy ? p.y + 16 : p.y - 11
    return `
      <g class="dash-graph-node ${isPaper ? 'is-paper' : 'is-concept'}" data-node-id="${escapeHtml(p.node.id || '')}" tabindex="0" role="button">
        <title>${escapeHtml(p.node.label || '')} (클릭하면 연구 그래프에서 보기)</title>
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isPaper ? 8 : 6.5}" />
        <text x="${p.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle">${escapeHtml(truncateLabel(p.node.label, 13))}</text>
      </g>
    `
  }).join('')

  return `
    <svg class="dash-graph-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
      ${lines}
      ${nodesHtml}
      <g class="dash-graph-node is-center" data-node-id="${escapeHtml(center.id || '')}" tabindex="0" role="button">
        <title>${escapeHtml(center.label || '')} (클릭하면 연구 그래프에서 보기)</title>
        <circle cx="${cx}" cy="${cy}" r="13" />
        <text x="${cx}" y="${cy + 26}" text-anchor="middle" class="dash-graph-center-label">${escapeHtml(truncateLabel(center.label, 12))}</text>
      </g>
    </svg>
    <div class="dash-graph-legend">
      <span><i class="dash-legend-dot is-center"></i>현재 개념</span>
      <span><i class="dash-legend-dot is-paper"></i>연결된 논문</span>
      <span><i class="dash-legend-dot is-concept"></i>관련 개념</span>
    </div>
  `
}

function renderGraphPreviewCard(graphData, heatmap) {
  const preview = buildGraphPreview(graphData, heatmap)
  return `
    <div class="dash-card dash-card-graph">
      <div class="dash-card-head">
        <h3>${icon('network', 15)}연구 그래프 미리보기</h3>
        <a href="#" class="dash-link" data-nav="graph">${t('dashboard:viewGraph')}${icon('chevronRight', 14)}</a>
      </div>
      ${!preview ? emptyNote('아직 미리 볼 만큼 연결된 그래프 데이터가 없습니다.') : renderMiniGraphSvg(preview)}
    </div>
  `
}

function renderDashboardFooter(isGeneralDocumentMode = false) {
  const workspaceLabel = isGeneralDocumentMode
    ? t('navigation:generalDashboard')
    : t('navigation:researchDashboard')
  const links = isGeneralDocumentMode
    ? [
        { nav: 'library', label: t('navigation:library') },
        { nav: 'history', label: t('navigation:history') },
        { nav: 'chats', label: t('navigation:generalChats') },
        { nav: 'notes', label: t('navigation:generalNotes') },
      ]
    : [
        { nav: 'library', label: t('navigation:library') },
        { nav: 'history', label: t('navigation:history') },
        { nav: 'chats', label: t('navigation:chats') },
        { nav: 'notes', label: t('navigation:notes') },
        { nav: 'graph', label: t('navigation:graph') },
      ]
  return `
    <footer class="dash-footer">
      <div class="dash-footer-brand">
        <span class="dash-footer-name">EasyPaper</span>
        <span class="dash-footer-sep" aria-hidden="true">·</span>
        <span class="dash-footer-mode">${escapeHtml(workspaceLabel)}</span>
      </div>
      <nav class="dash-footer-nav" aria-label="${escapeHtml(t('navigation:dashboard'))}">
        ${links.map(link => `<a href="#${escapeHtml(link.nav)}" class="dash-footer-link" data-nav="${escapeHtml(link.nav)}">${escapeHtml(link.label)}</a>`).join('')}
        <button type="button" class="dash-footer-link" data-open-settings>${escapeHtml(t('navigation:settings'))}</button>
      </nav>
    </footer>
  `
}

// Research Graph 페이지(main.js의 renderLibraryGraphTab)가 로드된 뒤 이 키를
// 확인해서, 있으면 그 노드를 실제로 클릭한 것과 동일하게 선택하고(showGraphDetailPanel
// 호출 + 하이라이트) 지운다. main.js를 거치지 않고 URL만으로 넘기면 해시 라우터가
// 페이지 이름만 정확히 매칭하는 방식과 충돌하므로, 세션 스토리지로 핸드오프한다.
const GRAPH_FOCUS_NODE_KEY = 'easypaper_graph_focus_node'
function goToGraphNode(nodeId) {
  if (!nodeId) return
  sessionStorage.setItem(GRAPH_FOCUS_NODE_KEY, nodeId)
  location.hash = 'graph'
}

// ── 이벤트 바인딩 ──────────────────────────────────────────────────────
function attachHandlers(root, documentMode = 'research') {
  const notice = root.querySelector('[data-resume-notice]')
  if (notice) {
    const preference = notice.querySelector('[data-show-resume]')
    const dismiss = notice.querySelector('[data-dismiss-resume]')
    const content = notice.querySelector('[data-resume-content]')
    const updateVisibility = () => {
      const visible = preference.checked && !resumeNoticeDismissed
      content.hidden = dismiss.hidden = !visible
      notice.classList.toggle('is-dismissed', !visible)
    }
    preference.addEventListener('change', () => {
      localStorage.setItem(resumeNoticeKey, String(preference.checked))
      resumeNoticeDismissed = false
      updateVisibility()
    })
    dismiss.addEventListener('click', () => {
      resumeNoticeDismissed = true
      updateVisibility()
      if (preference.offsetParent !== null) preference.focus()
    })
    updateVisibility()
  }

  root.querySelector('[data-add-pdf]')?.addEventListener('click', () => document.getElementById('file-input')?.click())
  root.querySelector('[data-open-settings]')?.addEventListener('click', () => document.getElementById('sidebar-settings-btn')?.click())
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return
    const target = event.target.closest(".dash-paper-item, .dash-question-item, .dash-timeline-item, .dash-heat-cell, .dash-graph-node")
    if (!target) return
    event.preventDefault()
    target.click()
  })

  root.querySelectorAll('[data-nav]').forEach(elm => {
    elm.addEventListener('click', (ev) => {
      ev.preventDefault()
      const page = elm.dataset.nav
      const subview = elm.dataset.subview
      if (subview) {
        sessionStorage.setItem('easypaper_graph_subview', subview)
      }
      if (page) location.hash = page
    })
  })

  root.querySelectorAll('.dash-paper-item[data-doc-id]').forEach(elm => {
    elm.addEventListener('click', () => {
      const id = elm.dataset.docId
      if (id) location.hash = `viewer?id=${encodeURIComponent(id)}`
    })
  })

  // 최근 질문 → 논문 뷰어가 아니라 AI Chats의 채팅 드로어를 바로 연다
  // (aiChatsPage.js의 "대화" 버튼과 동일한 '#chat?id=' 해시 라우트 사용).
  root.querySelectorAll('.dash-question-item[data-doc-id]').forEach(elm => {
    elm.addEventListener('click', () => {
      const id = elm.dataset.docId
      if (id) location.hash = `chat?id=${encodeURIComponent(id)}`
    })
  })

  // 연구 타임라인 항목 → 해당 논문 열기.
  root.querySelectorAll('.dash-timeline-item[data-doc-id]').forEach(elm => {
    elm.addEventListener('click', () => {
      const id = elm.dataset.docId
      if (!id || elm.dataset.isDeleted === 'true') return
      location.hash = `viewer?id=${encodeURIComponent(id)}`
    })
  })

  // 개념 히트맵 타일 → 연구 그래프에서 해당 개념 노드를 선택된 상태로 연다.
  root.querySelectorAll('.dash-heat-cell[data-node-id]').forEach(elm => {
    elm.addEventListener('click', () => goToGraphNode(elm.dataset.nodeId))
  })

  // 연구 그래프 미리보기의 노드(중심 개념/이웃 논문·개념) → 연구 그래프에서 이어서 보기.
  root.querySelectorAll('.dash-graph-node[data-node-id]').forEach(elm => {
    elm.addEventListener('click', () => goToGraphNode(elm.dataset.nodeId))
  })

  // 일간 활동 히트맵 (21st.dev Activity Heatmap 패턴 — 키보드 그리드 탐색 & 레벨 필터 스와치)
  root.querySelectorAll('[data-contrib-root]').forEach(contribRoot => {
    const grid = contribRoot.querySelector('[data-contrib-grid]')
    const readout = contribRoot.querySelector('[data-contrib-readout]')
    const swatches = [...contribRoot.querySelectorAll('.dash-contrib-swatch')]
    if (!grid || !readout) return
    const defaultText = contribRoot.dataset.defaultReadout || ''
    const cells = [...grid.querySelectorAll('.dash-contrib-cell[data-index]')]
    let pinnedLevel = null

    const showReadout = (cell) => {
      readout.textContent = cell?.dataset?.readout || defaultText
    }
    const applyHighlight = (lvl) => {
      if (lvl === null || lvl === undefined) delete grid.dataset.highlight
      else grid.dataset.highlight = String(lvl)
    }

    grid.addEventListener('pointerover', (ev) => {
      const cell = ev.target.closest('.dash-contrib-cell[data-index]')
      if (cell) showReadout(cell)
    })
    grid.addEventListener('pointerleave', () => {
      const focused = grid.querySelector('.dash-contrib-cell[data-index]:focus')
      showReadout(focused || null)
    })
    grid.addEventListener('focusin', (ev) => {
      const cell = ev.target.closest('.dash-contrib-cell[data-index]')
      if (cell) showReadout(cell)
    })
    grid.addEventListener('focusout', (ev) => {
      if (!grid.contains(ev.relatedTarget)) showReadout(null)
    })
    grid.addEventListener('keydown', (ev) => {
      const active = ev.target.closest('.dash-contrib-cell[data-index]')
      if (!active || !cells.length) return
      const cur = Number(active.dataset.index)
      const moves = {
        ArrowUp: cur - 1,
        ArrowDown: cur + 1,
        ArrowLeft: cur - 7,
        ArrowRight: cur + 7,
        Home: 0,
        End: cells.length - 1,
      }
      if (!(ev.key in moves)) return
      ev.preventDefault()
      const nextIdx = Math.min(Math.max(moves[ev.key], 0), cells.length - 1)
      const target = grid.querySelector(`.dash-contrib-cell[data-index="${nextIdx}"]`)
      if (target) {
        cells.forEach(c => { c.tabIndex = c === target ? 0 : -1 })
        target.focus()
      }
    })

    swatches.forEach(btn => {
      const lvl = Number(btn.dataset.levelKey)
      btn.addEventListener('pointerenter', () => applyHighlight(lvl))
      btn.addEventListener('pointerleave', () => applyHighlight(pinnedLevel))
      btn.addEventListener('focus', () => applyHighlight(lvl))
      btn.addEventListener('blur', () => applyHighlight(pinnedLevel))
      btn.addEventListener('click', () => {
        pinnedLevel = pinnedLevel === lvl ? null : lvl
        swatches.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.levelKey) === pinnedLevel)))
        applyHighlight(pinnedLevel)
      })
    })
  })

  const recsCard = root.querySelector('.dash-card-recs')
  if (recsCard) {
    const recsBody = recsCard.querySelector('[data-recs-body]')
    const refreshBtn = recsCard.querySelector('[data-recs-refresh-btn]')

    const runRecsFetch = async (triggerBtn, force) => {
      if (triggerBtn) triggerBtn.disabled = true
      if (refreshBtn) refreshBtn.disabled = true

      recsBody.innerHTML = `${skeletonLabel(t('dashboard:recommendationsLoading'))}<ul class="dash-rec-list">${
        `<li class="dash-rec-item skel-stack">${skel('78%', 13)}${skel('94%', 11)}</li>`.repeat(3)}</ul>`
      try {
        const { recommendations } = await fetchReadingRecommendations({ force })
        if (!recommendations || recommendations.length === 0) {
          recsBody.innerHTML = emptyNote('추천할 만한 논문을 찾지 못했습니다.')
          if (refreshBtn) refreshBtn.classList.add('is-hidden')
          return
        }
        recsBody.innerHTML = renderRecItemsHtml(recommendations)
        applyDashboardRecommendationLanguage(recsBody, resolveDashboardContentLang(documentMode))
        if (refreshBtn) refreshBtn.classList.remove('is-hidden')
      } catch (err) {
        console.error('추천 논문 조회 실패:', err)
        recsBody.innerHTML = `<p class="dash-empty-note dash-error-note">${icon('alertTriangle', 16, 'aria-hidden="true"')} 추천 논문을 불러오지 못했습니다.</p>`
      } finally {
        if (triggerBtn) triggerBtn.disabled = false
        if (refreshBtn) refreshBtn.disabled = false
      }
    }

    if (refreshBtn) refreshBtn.addEventListener('click', () => runRecsFetch(refreshBtn, true))
    const recsBtn = recsBody?.querySelector('[data-recs-btn]')
    if (recsBtn) recsBtn.addEventListener('click', () => runRecsFetch(recsBtn, false))
  }
}

// Same asymmetric grid as the loaded dashboard, so nothing jumps when data lands.
function dashboardSkeletonHtml(isGeneral) {
  const statCard = `<div class="dash-stat-card">${skel('52%', 12)}${skel('38%', 22)}${skel('64%', 11)}</div>`
  const card = `<div class="dash-card skel-card"><div class="dash-card-head">${skel('42%', 15)}</div>
    <div class="skel-stack">${skel('100%')}${skel('86%')}${skel('94%')}${skel('72%')}${skel('90%')}</div></div>`
  return `
    <div class="dash-root ${isGeneral ? 'is-general' : ''}">
      ${skeletonLabel('대시보드를 불러오는 중…')}
      <div class="dash-hero-band">
        ${isGeneral ? '' : `<div class="dash-card skel-card">${skel('62%', 18)}${skel('40%', 12)}${skel('100%', 6)}</div>`}
        <div class="dash-stat-grid">${statCard.repeat(isGeneral ? 5 : 6)}</div>
      </div>
      <div class="dash-row dash-row-analytics">${card.repeat(2)}</div>
      <div class="dash-row dash-row-recent">${card.repeat(isGeneral ? 2 : 3)}</div>
    </div>`
}

// ── 진입점 ──────────────────────────────────────────────────────────
export async function renderDashboardPage(documentMode = 'research') {
  const el = document.getElementById('page-dashboard')
  if (!el) return
  const generation = ++renderGeneration
  const isGeneralDocumentMode = documentMode === 'general'
  const isCurrent = () => generation === renderGeneration && el.classList.contains('active')
    && document.body.dataset.workspaceMode === documentMode

  const retry = () => renderDashboardPage(documentMode)
  const load = async () => {
    let partial = false
    const optional = promise => promise.catch(err => { console.error('Dashboard: request failed:', err); partial = true; return null })
    const data = await Promise.all([
      isGeneralDocumentMode ? Promise.resolve(null) : optional(fetchLibraryDashboard()),
      optional(fetchLibraryTimeline()),
      fetchLibrary({ documentMode }),
      isGeneralDocumentMode ? Promise.resolve(null) : optional(fetchLibraryGraph()),
      optional(fetchReadingTimeStats(null, documentMode)),
      isGeneralDocumentMode ? Promise.resolve({ recommendations: null }) : fetchCachedReadingRecommendations().catch(() => ({ recommendations: null })),
      optional(fetchReadingAnalyticsSummary(null, documentMode)),
      optional(fetchReadingTimeStats(7, documentMode)),
    ])
    return { data, partial }
  }
  try {
    await loadView(`dashboard:${documentMode}`, {
      load,
      showPlaceholder: () => { el.innerHTML = dashboardSkeletonHtml(isGeneralDocumentMode) },
      show: (data, state) => { if (isCurrent()) drawDashboard(el, documentMode, data, { ...state, retry }) },
      showStale: () => {
        if (isCurrent()) el.querySelector('.dash-root')?.prepend(partialLoadNotice(retry, t('common:status.stale')))
      },
    })
  } catch (err) {
    console.error('Failed to load dashboard data:', err)
    if (isCurrent()) {
      el.innerHTML = '<div class="dash-error"></div>'
      setStatusState(el.querySelector('.dash-error'), '대시보드를 불러오지 못했습니다.', 'error', { action: { label: t('common:briefing.retry'), run: retry } })
    }
  }
}

function drawDashboard(el, documentMode, data, { partial, refreshed, retry }) {
  const isGeneralDocumentMode = documentMode === 'general'
  const [dashboard, timelineData, libraryData, graphData, readingStats, cachedRecs, analyticsSummary, weeklyReadingStats] = data
  // Cards that load by themselves are carried over, so a redraw neither restarts nor loses their request.
  const insightsBefore = refreshed ? el.querySelector('[data-insights-body]') : null
  const recsBefore = el.querySelector('.dash-card-recs:has(.skel)')
  try {
    const docs = (libraryData && Array.isArray(libraryData.documents)) ? libraryData.documents : []
    if (!isGeneralDocumentMode && Array.isArray(libraryData?.documents) && docs.length === 0) {
      el.innerHTML = `<div class="dash-root">${renderResearchEntry(docs)}${renderDashboardFooter(false)}</div>`
      attachHandlers(el)
      return
    }
    const visibleDocIds = new Set(docs.map(doc => doc.id))
    const events = ((timelineData && Array.isArray(timelineData.events)) ? timelineData.events : [])
      .filter(event => !isGeneralDocumentMode || !event.doc_id || visibleDocIds.has(event.doc_id))
    const stats = isGeneralDocumentMode ? {
      total_papers: docs.length,
      read_papers: docs.filter(doc => doc?.metadata?.read === true).length,
      read_pages: docs.reduce((total, doc) => total + readPageCount(doc), 0),
      total_pages: docs.reduce((total, doc) => total + (Number(doc?.total_pages) || 0), 0),
      total_questions: events.filter(event => event?.type === 'question').length,
      total_notes: events.filter(event => event?.type === 'note').length,
    } : ((dashboard && dashboard.stats) ? dashboard.stats : {})
    const heatmap = (dashboard && Array.isArray(dashboard.heatmap)) ? dashboard.heatmap : []
    const recentQuestions = isGeneralDocumentMode
      ? events.filter(event => event?.type === 'question')
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      : ((dashboard && Array.isArray(dashboard.recent_questions)) ? dashboard.recent_questions : [])

    const docsById = new Map(docs.map(d => [d.id, d]))
    const tKey = todayKey()
    const currStart7 = addDaysKey(tKey, -6)
    const currEnd7 = addDaysKey(tKey, 1)
    const prevStart7 = addDaysKey(tKey, -13)
    const prevEnd7 = currStart7

    const curr7 = periodStats(events, docsById, currStart7, currEnd7)
    const weeklySeconds = sumSecondsByDayRange(readingStats?.total_seconds_by_day, currStart7, currEnd7)
    const prevWeeklySeconds = sumSecondsByDayRange(readingStats?.total_seconds_by_day, prevStart7, prevEnd7)
    const weeklyPagesRead = curr7.pagesRead

    el.innerHTML = `
      <div class="dash-root ${isGeneralDocumentMode ? 'is-general' : ''}">
        <header class="dash-masthead">
          <div class="dash-masthead-title">
            <h1>${escapeHtml(t('navigation:dashboard'))}</h1>
          </div>
          <div class="dash-masthead-actions">
            <button type="button" class="btn btn-secondary dash-quick-lib" data-nav="library">${escapeHtml(t('navigation:library'))}${icon('chevronRight', 14)}</button>
            <button type="button" class="btn btn-primary dash-quick-upload" data-add-pdf>${icon('plus', 14)}${escapeHtml(t('dashboard:addPdf'))}</button>
          </div>
        </header>
        <div class="dash-bento-canvas">
          <div class="dash-hero-band">
            ${!isGeneralDocumentMode && docs.length ? renderResearchEntry(docs) : ''}
            ${renderStatGrid(stats, curr7, weeklyPagesRead, isGeneralDocumentMode)}
          </div>
          <div class="dash-row dash-row-analytics">
            ${renderProgressSummaryCard(events, heatmap, weeklySeconds, prevWeeklySeconds, analyticsSummary, weeklyReadingStats?.total_seconds_by_category, docs, isGeneralDocumentMode, readingStats?.total_seconds_by_day)}
            ${isGeneralDocumentMode ? renderWeeklyActivityCard(curr7, weeklyPagesRead, weeklySeconds, stats, readingStats, docs, isGeneralDocumentMode) : renderInsightsCard()}
          </div>
          <div class="dash-row dash-row-recent">
            ${renderRecentPapersCard(docs, isGeneralDocumentMode)}
            ${isGeneralDocumentMode ? renderRecentQuestionsCard(recentQuestions, isGeneralDocumentMode) : renderWeeklyActivityCard(curr7, weeklyPagesRead, weeklySeconds, stats, readingStats, docs, isGeneralDocumentMode)}
            ${isGeneralDocumentMode ? '' : renderRecentQuestionsCard(recentQuestions, isGeneralDocumentMode)}
          </div>
          ${isGeneralDocumentMode ? `
          <div class="dash-row dash-row-bottom">
            ${renderTimelineCard(events, isGeneralDocumentMode)}
          </div>
          ` : `
          <div class="dash-row dash-row-knowledge">
            ${renderTimelineCard(events, isGeneralDocumentMode)}
            ${renderRecommendationsCard(cachedRecs && cachedRecs.recommendations)}
          </div>
          <div class="dash-row dash-row-knowledge dash-row-knowledge-graph">
            ${renderHeatmapCard(heatmap)}
            ${renderGraphPreviewCard(graphData, heatmap)}
          </div>
          `}
        </div>
        ${renderDashboardFooter(isGeneralDocumentMode)}
      </div>
    `

    if (partial) el.querySelector('.dash-root').prepend(partialLoadNotice(retry))
    const contentLang = resolveDashboardContentLang(documentMode)
    applyDashboardRecommendationLanguage(el.querySelector('[data-recs-body]'), contentLang)
    enableAutoAnimateAll(['.dash-activity-list', '.dash-paper-list', '.dash-question-list', '.dash-timeline-list', '[data-recs-body]'], el)
    attachHandlers(el, documentMode)
    if (recsBefore) el.querySelector('.dash-card-recs')?.replaceWith(recsBefore)
    const insightsBody = el.querySelector('[data-insights-body]')
    if (insightsBody && insightsBefore) insightsBody.replaceWith(insightsBefore)
    else if (insightsBody) loadInsights(insightsBody, contentLang)
  } catch (renderErr) {
    console.error('Failed to render dashboard:', renderErr)
    el.innerHTML = `<div class="dash-error">${icon('alertTriangle', 20)}<p>대시보드를 불러오지 못했습니다.</p></div>`
  }
}
