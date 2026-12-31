import { createPromptEditor } from './promptEditor.js'
import { createGlossarySettings } from './glossarySettings.js'
import { createMemorySettings } from './memorySettings.js'
import { renderOutlineTree } from './outlineTree.js'
import { createAnnotationAnchor, resolveAnnotationAnchor } from './annotationAnchor.js'
import { enhanceLibraryRow } from './libraryRowMenu.js'
import { isMac, libraryShortcut, nextItemIndex, uniqueFolderName } from './libraryShortcuts.js'
import { installCodeCopy, chatMessageText } from './chatCodeBlocks.js'
import { formatChatHtml as formatChatMarkup, extractSelectionText, sanitizeMarkedHtml } from './aiPanel/chatFormat.js'
import { installFieldFeedback } from './fieldFeedback.js'
import { setStatusState, skel, skeletonLabel, skeletonLines } from './statusState.js'
import { initializeLabModels } from './labModels.js'
import { activateAccountStorage } from './accountStorage.js'
import { initializeLabMode } from './labMode.js'
import { splitIntoSentences } from './sentenceBoundaries.js'
import { groupTextLines } from './pdfTextLayer.js'
import { installMemoAlignment, releaseMemoAlignment } from './memoAlignment.js'
import { createCaptureOverlayManager } from './captureOverlay.js'
import { renderPinnedCapture } from './pdfViewer.js'
import './styles/capture-overlay.css'
import { createReferenceRankingController, ensureCitationTooltipCopyActions, renderReferenceCards, renderRelatedReferences, setCitationAction } from './referenceRanking.js'
import { createOverleafActionGroup } from './citationCopy.js'
import { putDocumentUserTags } from './bibliographyApi.js'
import {
  buildCardUserTagsHtml,
  collectUserTagFilters,
  docMatchesUserTag,
  normalizeUserTagsList,
  renderDetailUserTagsSection,
  renderUserTagFilterChips,
} from './userTags.js'
import {
  copyBulkCiteForDocs,
  copyDocumentBibtex,
  copyDocumentCite,
  copyReferencesCitation,
  createResearchWorkflowsController,
  downloadBulkCitations,
  downloadDocumentCitation,
  downloadRelatedReferencesBib,
  openDetailBibliographyEditor,
  populateDetailQuickInfoBibliography,
} from './researchWorkflows.js'
import './styles/research-workflows.css'
import { createZoteroSettingsController } from './zoteroSettings.js'
import { createFigureExplanationController, renderFigureExplanations, renderFormattedInline, isExplainableFigureTarget, isUnnumberedEquationTarget, collectDirectFigureTargets, figureTargetKey } from './figureExplanation.js'
import { fetchReferenceRanking, runReferenceRanking, analyzeReference, fetchFigureExplanation, explainFigure } from './library.js'
import { installReaderPreferences, readerFeatureEnabled, onReaderPreferences } from './readerPreferences.js'
import { initializeDataTransfer } from './dataTransfer.js'
import { setBeforeServerDownload } from './desktopConnection.js'
import { isMinimalUi, setMinimalUi, MINIMAL_UI_KEY } from './minimalUi.js'
import './styles/minimal-ui.css'
import { applyTheme, selectedTheme, loadThemes, saveThemes, THEME_STORAGE_KEY } from './themes/themeEngine.js'
import { createThemeEditor } from './themes/themeEditor.js'
import { documentUiCopy } from './documentUiCopy.js'
import { createEasyEnglishController } from './easyEnglish.js'
import { createReadingClock, createReadingOutbox, isReadingWindowActive } from './readingHeartbeat.js'
import { createReaderCommandActions } from './readerCommandActions.js'
import { createWorkspaceTabs } from './workspaceTabs.js'
import { installAiPanel } from './aiPanel/aiPanel.js'
import { createDocumentAdapter } from './aiPanel/documentAdapter.js'
import { createGraphAdapter } from './aiPanel/graphAdapter.js'
import { PAGE_KINDS, createPageAdapter } from './aiPanel/pageAdapter.js'
import { createWhiteboardAdapter } from './aiPanel/whiteboardAdapter.js'
import { compareTarget, createCompareAdapter } from './aiPanel/compareAdapter.js'
import { createDocTitles } from './aiPanel/docTitles.js'
import { createPaper2CodeAdapter } from './aiPanel/paper2codeAdapter.js'
import { getWhiteboardAPI } from './whiteboard/whiteboardApi.js'
import { initializeDesktopWindow } from './desktopWindow.js'
import { initUiStyleSync } from './themes/uiStyleEngine.js'
import { initUiLayoutSync, loadUiLayout, saveUiLayout, UI_LAYOUT_STORAGE_KEY } from './themes/workspaceLayoutEngine.js'
import { installProximitySpotlight, installRangeProgressSync, syncRangeInputProgress, bindSlidingIndicator, enableAutoAnimate, withoutAutoAnimate, flipKeyedRebuild, prefersReducedMotion, pulseIconPop } from './interactiveUi.js'

initUiStyleSync(document)
initUiLayoutSync(document)
installProximitySpotlight(document)
installRangeProgressSync(document)
import { isDocumentRuntime, installDocumentRuntime, notifyWorkspace, syncParentAppearance } from './documentWorkspaceRuntime.js'
import { suspendPDFRendering, resumePDFRendering, renderPDFThumbnail, getPDFPageText, getPDFPageWidth, isActivelyScrolling, waitForScrollSettled } from './pdfViewer.js'
import { translationFeedback } from './translationFeedback.js'
import './style.css'
import './styles/status-states.css'
import { applyDesktopUpdate } from './desktopUpdate.js'
import { renderReleaseNotes, installReleaseNotesLinks } from './releaseNotes.js'
import './styles/release-notes.css'
import { pageCoordinates } from './pdfCoordinates.js'
import { mergePdfHighlightRects, mergePdfSentenceLineRects, mappedSentenceRange, sentenceCharParts, contiguousSentenceBounds, inSmallGap, fillUnmappedRanges, equationPieces, equationBlocks, equationDisplayRect, isFormulaText } from './pdfSentenceGeometry.js'
import './styles/shell.css'
import './styles/library-page.css'
import './styles/research-graph.css'
import "./styles/document-modes.css"
import './styles/ui-archetypes.css'
import './styles/viewer-minimal.css'
import './styles/components.css'
import './styles/motion.css'
import './styles/workspace-layouts.css'
import './styles/notifications.css'
import { marked } from 'marked'
import { createWorkspaceModeController } from "./workspaceModeController.js"
import { getModeSetting, normalizeSettingsMode, setModeSetting } from './modeSettings.js'
import { FocusModeController, isFocusKeyboardExcluded, visibleFocusRects } from './focusMode.js'
import { parseStructuredVocabulary, renderStructuredVocabulary } from "./vocabularyView.js"
import { defaultDocumentType, loadDocumentTypeOptions, saveDocumentTypeOptions, CURRENT_ONBOARDING_VERSION, ONBOARDING_VERSION_KEY, CURRENT_UPDATE_ONBOARDING_VERSION, UPDATE_ONBOARDING_VERSION_KEY, FEATURE_TOUR_PENDING_KEY } from "./documentModes.js"
import DOMPurify from 'dompurify'
import { mountArticleViewer } from './articleViewer.js'
import { uploadPDF, importURL, getArticleAPI, checkHealth, streamTranslation, getJobStatus, getPageTranslation, loginAPI, logoutAPI, checkAuthAPI, changeCredentialsAPI, getSkipLoginAPI, setSkipLoginAPI, getSystemSettingsAPI, saveSystemSettingsAPI, restartJobAPI, streamPullModelAPI, deleteModelAPI, clearTranslationCacheAPI, clearPagesCacheAPI, clearSingleDocCacheAPI, cancelJobAPI, triggerSystemUpdateAPI, getSystemUpdateStatusAPI, checkForUpdateAPI, streamPageInsightAPI, getOllamaStatusAPI, streamInstallOllamaAPI, fetchCliAvailability, getUpdateCheckConfigAPI, setUpdateCheckConfigAPI, getPostUpdateNoticeAPI, getUpdateDeveloperCommentAPI, getFullChangelogAPI, listConversationsAPI, fetchPdfParsersInfoAPI, installPdfParserAPI, uninstallPdfParserAPI, fetchDocumentTypesAPI, getWorkspaceSettingsAPI, patchWorkspaceSettingsAPI, patchDocumentClassificationAPI, getDocumentClassificationAPI, confirmDocumentClassificationAPI, estimateInsightJobAPI, startInsightJobAPI, getInsightJobStatusAPI, cancelInsightJobAPI, getLanguagesAPI, getLanguageSettingsAPI, saveLanguageSettingsAPI, getGlossaryAPI, saveGlossaryAPI, getMemoryAPI, patchDocumentLanguagesAPI, patchDocumentProcessingPolicyAPI, retryDocumentTaskAPI, cancelDocumentTaskAPI, createReparsePreviewAPI, getReparsePreviewAPI, applyReparsePreviewAPI, getDocumentChaptersAPI, getChapterSummaryAPI, getFullSummaryEstimateAPI, startFullSummaryAPI, getFullSummaryStatusAPI } from './api.js'
import { sourceMappingRects, getPageEquationPieces, refreshTextLayerGeometry, loadPDF, renderScrollView, scrollToPage, reRenderAll, clearPdfTextRecoveryCache, getScale, getTotalPages, getPDFOutline, getPDFPageDimensions, renderFigureCrop, renderRegionDataUrl } from './pdfViewer.js'
import { getPageCacheStats, clearAllPageCaches } from './pdfPageCache.js'
import { invalidateLibraryGetCache, loadView, fetchLibrary, fetchLibraryDoc, fetchLibraryFolders, createLibraryFolder, updateLibraryFolder, deleteLibraryFolder, moveLibraryDocuments, deleteLibraryDoc, fetchLibraryTranslation, fetchLibraryDocImages, resolveFigureReference, updateLibraryDocMetadata, updateLibraryDocTitle, updateLibraryTranslation, fetchLibraryTrash, restoreLibraryDoc, emptyLibraryTrash, deleteLibraryDocPermanently, searchLibrary, exportAnnotatedPdf, fetchLibraryReferences, resolveLibraryReference, fetchPrimer, regeneratePrimer, fetchLibraryBibliography, fetchLibraryGraph, fetchGraphNodeQuestions, searchGraphNodes, upsertLibraryGraphLink, deleteLibraryGraphLink, respondLibraryGraphSuggestion, resyncLibraryGraph, fetchReadingRecommendations, fetchCachedReadingRecommendations, fetchLibraryHeatmapMatrix, fetchLibraryGaps, sendReadingHeartbeat, fetchPaperTagOntology, updatePaperTags, reclassifyPaperTags } from './library.js'
import { ensureLocalResourceIds, hasPendingAnnotationSync, recordLocalResourceChange, syncDocumentAnnotations } from './annotationSync.js'
import { icon } from './icons.js'
import { mountHistoryNav } from './historyNav.js'
import { formatTranslationHtml, applyKatexToElement, linkPageCitations } from './textFormat.js'
import { prepareMemoMarkdown } from './memoMarkdown.js'
import { alignSentencesToText } from './sentenceAlignment.js'
import {
  clipRectToBounds,
  createSelectionRect,
  measureFixedCoordinateFrame,
  resolveDragSelection,
  toMarqueeStyleRect,
} from './library-selection.js'
import { globalAnalyticsTracker } from './readingAnalytics.js'
import { globalReadingTimeActivityTracker } from './readingTimeActivity.js'
import { compareDocsByLastRead } from './readPages.js'
import { findCitationMarkers, findReferenceEntryMarkers } from './citationMarkers.js'
import { buildScholarSearchUrl, extractCitationTitle } from './citationSearch.js'
import { applyLanguageAttributes, changeLocale, formatDate, formatNumber, getLocale, initI18n, loadFeatureNamespaces, loadNamespaces, t } from './i18n.js'
import { UI_LOCALES } from './locales/manifest.js'
import {
  browserTargetLanguage,
  resolveEffectiveReadingMode,
  saveUserLanguagePreferences,
  saveDocumentLanguageOverride,
} from './languagePreferences.js'
import { canRetryTranslationTask, isTranslationTaskRunning, shouldRetryFailedTranslationTask } from './translationTaskState.js'
import { applyUiScale, loadUiScale, saveUiScale, syncSelectValue, syncUiScaleControl } from './uiScale.js'
import { adaptiveBriefingSummary, bindAdaptiveBriefing, hasAdaptiveBriefing, renderAdaptiveBriefingHtml } from './adaptiveBriefing.js'
import { openExternalUrl } from './externalUrl.js'
import { classificationModalMarkup, recommendedClassification } from './classificationConfirmationView.js'
import { renderChapterSummaryHtml, renderFullSummaryHtml } from './chapterSummaryView.js'
import { classifyHeatmapConceptAxis, sortHeatmapMatrix } from './researchGraphModel.js'
import { createResearchGraphController } from './researchGraphController.js'
import { briefVisualEnabled, mountBriefVisual } from './briefVisual.js'
import { mountOrUpdateA2uiHost, createA2uiBuildingIndicator, cleanupA2uiSurfaces } from './a2ui/a2uiRenderer.js'
import { createToastController } from './toastController.js'
import { createNotificationCenter } from './notificationCenter.js'
import { createBackgroundTaskMonitor } from './backgroundTaskMonitor.js'
import { checkPaper2CodeEligibilityAndNotify, navigateToPaper2Code, PAPER2CODE_DOC_HANDOFF_KEY } from './paper2code/paper2codeNav.js'
import { getApiEffortTiers, normalizeApiEffort, formatEffortTierLabel, extractVariantEffort, findVariantForEffort } from './paper2code/paper2codeEffort.js'

let tabWorkspace = null
let aiPanel = null
let researchGraphController = null
let whiteboardPageModule = null
let notesPageModule = null
let readingHistoryPageModule = null
let paper2codePageModule = null
let aiChatsPageModule = null
let writingPageModule = null
let aiPanelAdapters = null
const confirmConversationDelete = (message, options) => showCustomConfirm(message, { title: t('chat:panel.deleteTitle'), confirmText: t('chat:panel.delete'), cancelText: t('chat:panel.cancel'), ...options })
// `#chat?id=<doc>`: the AI Chats page opens that paper's latest conversation on its next render.
let pendingChatDoc = null
let pendingChatArtifact = null
// The host owns shell policy; storage events also cover settings in reader frames.
function workspaceLayoutDesc(value) {
  if (value === 'classic') return { key: 'settings:customTheme.layoutClassicDesc', text: t('settings:customTheme.layoutClassicDesc') }
  if (value === 'arc') return { key: 'settings:customTheme.layoutArcDesc', text: t('settings:customTheme.layoutArcDesc') }
  if (value === 'minimal') return { key: 'settings:minimalUiDescription', text: t('settings:minimalUiDescription') }
  return { key: 'settings:customTheme.layoutDockDesc', text: t('settings:customTheme.layoutDockDesc') }
}
function syncWorkspaceLayoutControl() {
  const select = document.getElementById('setting-ui-layout')
  const desc = document.getElementById('setting-ui-layout-desc')
  const activeValue = isMinimalUi() ? 'minimal' : loadUiLayout()
  if (select) syncSelectValue(select, activeValue)
  if (desc) {
    const info = workspaceLayoutDesc(activeValue)
    desc.dataset.i18n = info.key
    desc.textContent = info.text
  }
}
function syncMinimalUi() {
  const enabled = isMinimalUi()
  document.body.classList.toggle('minimal-ui', enabled && !isDocumentRuntime)
  syncWorkspaceLayoutControl()
}
syncMinimalUi()
async function applyMinimalUi() {
  syncMinimalUi()
  if (isDocumentRuntime) return
  if (isMinimalUi()) stopLibraryGraphPolling()
  if (state.currentWorkspacePage === 'library' && tabWorkspace?.active?.kind === 'page') {
    Object.assign(workspaceLibraryState[workspaceModeController.getMode()], {
      tab: state.currentLibraryTab, category: activeCategoryFilter, userTag: activeUserTagFilter, status: activeStatusFilter,
      search: librarySearchInput?.value || '',
    })
  }
  closeLibraryDetailPanel()
  closeLibraryContextMenu()
  clearDocSelection()
  await tabWorkspace?.applyMinimal()
  window.dispatchEvent(new Event('resize'))
}
document.getElementById('setting-ui-layout')?.addEventListener('change', async event => {
  const next = event.target.value
  try {
    if (next === 'minimal') {
      setMinimalUi(true)
      await applyMinimalUi()
    } else {
      const wasMinimal = isMinimalUi()
      saveUiLayout(next)
      if (wasMinimal) {
        setMinimalUi(false)
        await applyMinimalUi()
      } else {
        syncWorkspaceLayoutControl()
        window.dispatchEvent(new Event('resize'))
      }
    }
  } catch (error) {
    syncMinimalUi()
    showToast(error.message, 'error')
  }
})
window.addEventListener('easypaper:ui-layout-changed', () => syncWorkspaceLayoutControl())
document.addEventListener('easypaper:locale-changed', () => syncWorkspaceLayoutControl())
window.addEventListener('storage', event => {
  if (event.key === MINIMAL_UI_KEY || event.key === null) applyMinimalUi().catch(error => showToast(error.message, 'error'))
  if (event.key === UI_LAYOUT_STORAGE_KEY || event.key === null) syncWorkspaceLayoutControl()
})

let documentLoadFailed = false
if (isDocumentRuntime) document.body.classList.add('document-workspace-runtime')

// Apply persisted colors before locale initialization reveals the document.
let themeEditor = null
const initialThemeMode = localStorage.getItem('easypaper_workspace_mode') === 'general' ? 'general' : 'research'
const initialThemeState = loadThemes()
applyTheme(document.body, selectedTheme(initialThemeMode, getModeSetting('theme', initialThemeMode) === 'light' ? 'light' : 'dark', initialThemeState))
try { if (!localStorage.getItem(THEME_STORAGE_KEY)) saveThemes(initialThemeState) } catch { /* Appearance still works when storage is unavailable. */ }
const i18nReady = initI18n()
i18nReady.then(installReaderPreferences)
onReaderPreferences(() => { if (!readerFeatureEnabled('quickActions')) hideSelectionMenu() })
if (!isDocumentRuntime) initializeDesktopWindow(i18nReady)
applyUiScale(loadUiScale())


// ── 글로벌 API 인터셉터 (인증 만료/실패 대응) ─────────
const originalFetch = window.fetch
window.fetch = async function (...args) {
  const response = await originalFetch(...args)
  if (response.status === 401) {
    const url = args[0]
    // 로그인/상태확인 API가 아니며 인증 만료 401 응답인 경우 로그인 화면으로 전환
    if (typeof url === 'string' && !url.includes('/api/auth/check') && !url.includes('/api/auth/login')) {
      showLogin()
      showToast('세션이 만료되었습니다. 다시 로그인해 주세요.', 'error')
    }
  }
  return response
}

// ── 상태 ──────────────────────────────────────────
const COMPARE_MIN_DOCS = 2
const COMPARE_MAX_DOCS = 5

const state = {
  currentLibraryTab: 'archive', // 'archive'(보관함) / 'trash'(휴지통) - Library 페이지 내부 상태
  previousLibraryTab: 'archive', // 휴지통 진입 전 이전 탭 기억용
  currentWorkspacePage: 'dashboard', // 'dashboard'/'library'/'history'/'chats'/'notes'/'graph' - 사이드바 최상위 페이지 상태
  currentDocId: null,
  currentDocMetadata: {},
  currentDocumentMode: "research",
  currentDocumentType: "research_paper",
  sourceLanguage: "auto",
  detectedSourceLanguage: "und",
  preferredTargetLanguage: null,
  defaultReadingMode: localStorage.getItem('easypaper_default_reading_mode') === 'source_only' ? 'source_only' : 'bilingual',
  readingModeOverride: null,
  effectiveReadingMode: 'bilingual',
  companionTabOpen: null,
  processingPolicy: "inherit",
  processingStatus: null,
  sessionId: null,
  filename: null,
  title: null,
  totalPages: 0,
  currentPage: 1,
  zoom: 1.5,
  syncScroll: true,
  translationCache: {},        // pageNum → 번역 텍스트
  translationWarnings: {},
  translationSentences: {},    // pageNum → 문장 매핑 데이터
  translatingPages: new Set(), // 현재 번역 중인 페이지 (폴링 중복 방지용)
  translatedPages: new Set(),  // 번역 완료된 페이지
  pollingTimer: null,          // 잡 폴링 타이머
  translationTaskId: null,     // 현재 영속 번역 작업 ID
  translationTaskStatus: null, // queued/running/partial_failed/...
  username: 'admin',           // 현재 로그인한 사용자명 저장
  availableOllamaModels: [],   // Ollama에서 설치된 모델 목록
  documentImages: [],          // 문서 내 이미지 좌표 목록
  documentHasFigureExplanations: false, // 캐시된 그림·표·수식 AI 설명 보유 여부
  referenceMap: {},            // 참고문헌 번호 -> 원문 텍스트 맵
  citationStyle: null,         // 서버가 판정한 본문 인용 방식: 'bracket' | 'superscript' | 'author-year' | null
  referencesStartPage: null,   // 참고문헌 목록이 시작하는 쪽(목록이 없으면 null)
  activeHighlightColor: '#eab308', // 기본 하이라이트 노란색
  activeUnderlineColor: '#ef4444',  // 기본 밑줄 빨간색
  isCropMode: false,           // 영역 캡처 모드 여부
  isSelectionDragging: false,   // 마우스 드래그 선택 중인지 여부
  pdfPageSentences: {},        // pageNum → sentenceRanges 보관용
  pdfPageElements: {},         // pageNum → elRanges 보관용
  cliAvailability: { antigravity: true, claude_code: true, codex: true },
  // PDF 원문 위에 마우스를 올려두면(드래그 없이) 700ms 뒤 자동으로 문장을 선택하고
  // 선택 메뉴(툴팁)를 띄우는 기능을 끌지 여부. true면 드래그로 직접 선택할 때만 뜬다.
  disableHoverTooltip: localStorage.getItem('easypaper_disable_hover_tooltip') === 'true',
  // 마지막으로 읽던 페이지를 자동 저장하고, 문서를 다시 열 때 그 위치로 이동하는
  // 책갈피 기능을 끌지 여부. true면 항상 1페이지부터 시작한다.
  disableBookmark: localStorage.getItem('easypaper_disable_bookmark') === 'true',
  // 번역 패널의 "키워드/단어", "요약" 탭을 끌지 여부(기본값 켜짐 - 다른 편의
  // 설정과 달리 토큰을 추가로 소모하는 기능이라 설정에서 끌 수 있게 함).
  disableInsights: getModeSetting('disableInsights', 'research'),
  // 본문 인용([1], (Smith, 2020) 등) 표기 호버 미리보기를 끌지 여부.
  disableCitationOverlay: getModeSetting('disableCitationOverlay', 'research'),
  // Figure/Table/수식 참조 표기 호버 미리보기를 끌지 여부.
  disableFigureOverlay: getModeSetting('disableFigureOverlay', 'research'),
  figureOverlayTrigger: getModeSetting('figureOverlayTrigger', 'research'),
  // 논문을 처음 열 때 뜨는 "읽기 전 브리핑" 게이팅 모달을 끌지 여부. 꺼도
  // 뷰어 툴바 버튼으로는 언제든 다시 열어볼 수 있다.
  disablePrimer: getModeSetting('disablePrimer', 'research'),
  // AI 답변 아래의 추천·관련 질문 생성을 끌지 여부.
  disableSuggestedQuestions: getModeSetting('disableSuggestedQuestions', 'research'),
  disableInteractiveChatWidgets: getModeSetting('disableInteractiveChatWidgets', 'research'),
  disableSandboxChatVisuals: getModeSetting('disableSandboxChatVisuals', 'research'),
  // 아래로 스크롤하면 상단 툴바를 자동으로 숨기고 위로 스크롤하면 다시 보여줄지
  // 여부. 다른 편의 설정과 달리 새로 추가하는 화면 동작이라 기본값은 꺼짐(false).
  toolbarAutoHide: localStorage.getItem('easypaper_toolbar_autohide') === 'true',
  // pageNum_kind(예: "3_keywords") → 생성된 텍스트. 탭 재방문 시 재요청 방지용 캐시.
  pageInsightCache: {}
}

// ── DOM 참조 ──────────────────────────────────────
const $ = (id) => document.getElementById(id)

let languageCatalog = []

function resetFixedPickerPanel(panel) {
  if (!panel) return
  panel.classList.remove('is-fixed-floating')
  panel.style.position = ''
  panel.style.top = ''
  panel.style.right = ''
  panel.style.bottom = ''
  panel.style.left = ''
  panel.style.maxWidth = ''
  panel.style.maxHeight = ''
}

function positionFixedPickerPanel(button, panel, container) {
  if (!button || !panel) return
  const btnRect = button.getBoundingClientRect()
  if (!btnRect.height && !btnRect.width) return

  panel.classList.add('is-fixed-floating')
  panel.style.position = 'fixed'
  panel.style.right = 'auto'
  panel.style.bottom = 'auto'
  panel.style.left = '0px'
  panel.style.top = '0px'
  panel.style.maxWidth = ''
  panel.style.maxHeight = ''

  // Measure CSS-px to viewport-px ratio so html zoom (UI scale) stays aligned.
  const origin = panel.getBoundingClientRect()
  panel.style.left = '100px'
  const ratio = (panel.getBoundingClientRect().left - origin.left) / 100 || 1
  panel.style.left = '0px'

  const margin = 8 * ratio
  const gap = 6 * ratio
  const maxViewportWidth = Math.max(160 * ratio, window.innerWidth - margin * 2)
  panel.style.maxWidth = `${Math.floor(maxViewportWidth / ratio)}px`

  const panelRect = panel.getBoundingClientRect()
  const panelWidth = Math.min(panelRect.width, maxViewportWidth)
  const left = Math.max(margin, Math.min(btnRect.right - panelWidth, window.innerWidth - panelWidth - margin))

  const spaceBelow = window.innerHeight - btnRect.bottom - gap - margin
  const spaceAbove = btnRect.top - gap - margin
  const openUpward = spaceBelow < Math.min(panelRect.height, 220 * ratio) && spaceAbove > spaceBelow
  const availableHeight = openUpward ? spaceAbove : spaceBelow
  const maxHeightPx = Math.max(120, Math.min(420, Math.floor(availableHeight / ratio)))
  panel.style.maxHeight = `${maxHeightPx}px`
  container?.classList.toggle('open-upward', openUpward)

  const finalHeight = panel.getBoundingClientRect().height
  const top = openUpward
    ? Math.max(margin, btnRect.top - gap - finalHeight)
    : Math.min(window.innerHeight - finalHeight - margin, btnRect.bottom + gap)

  panel.style.left = `${(left - origin.left) / ratio}px`
  panel.style.top = `${(top - origin.top) / ratio}px`
}

// Native select values and change events remain the source of truth while every
// dropdown presents the same button-and-popover pattern as the model picker.
class CustomSelectPicker {
  constructor(select) {
    if (!select || select.dataset.customSelectReady === 'true') return
    this.select = select
    select.dataset.customSelectReady = 'true'
    select._customSelectPicker = this
    this.container = document.createElement('div')
    this.container.className = 'provider-picker custom-select-picker'
    if (select.classList.contains('form-select') || select.classList.contains('folder-dialog-input')) {
      this.container.classList.add('picker-full-wrap')
    }
    select.parentNode.insertBefore(this.container, select)
    this.container.appendChild(select)
    select.classList.add('sr-only')
    select.setAttribute('aria-hidden', 'true')
    select.tabIndex = -1
    this.button = document.createElement('button')
    this.button.type = 'button'
    this.button.className = 'provider-picker-btn' + (this.container.classList.contains('picker-full-wrap') ? ' picker-full' : '')
    if (select.hasAttribute('aria-describedby')) this.button.setAttribute('aria-describedby', select.getAttribute('aria-describedby'))
    this.button.setAttribute('aria-haspopup', 'listbox')
    this.button.setAttribute('aria-expanded', 'false')
    const pickerId = select.id || 'custom-select-' + CustomSelectPicker.nextId++
    const explicitLabel = select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`) : null
    const wrappingLabel = select.closest('label')
    let labelId = ''
    if (explicitLabel && !explicitLabel.contains(this.container)) {
      if (!explicitLabel.id) explicitLabel.id = pickerId + '-label'
      labelId = explicitLabel.id
    } else if (wrappingLabel) {
      let labelTextEl = [...wrappingLabel.childNodes].find(node => node !== this.container && node.textContent?.trim())
      if (labelTextEl?.nodeType === Node.TEXT_NODE) {
        const span = document.createElement('span')
        span.textContent = labelTextEl.textContent
        wrappingLabel.replaceChild(span, labelTextEl)
        labelTextEl = span
      }
      if (labelTextEl?.nodeType === Node.ELEMENT_NODE) {
        if (!labelTextEl.id) labelTextEl.id = pickerId + '-label'
        labelId = labelTextEl.id
      }
      wrappingLabel.addEventListener('click', (event) => {
        if (!this.container.contains(event.target)) {
          event.preventDefault()
          this.button.focus()
          if (!this.container.classList.contains('open')) this.open()
        }
      })
    }
    const labelledBy = select.getAttribute('aria-labelledby') || labelId || ''
    this.button.setAttribute('aria-labelledby', [labelledBy, pickerId + '-picker-value'].filter(Boolean).join(' '))
    this.button.innerHTML = '<span id="' + pickerId + '-picker-value" class="picker-label"></span><span class="picker-arrow" aria-hidden="true">' + icon('chevronDown', 14) + '</span>'
    this.panel = document.createElement('div')
    this.panel.id = pickerId + '-picker-panel'
    this.panel.className = 'provider-picker-panel'
    this.panel.setAttribute('role', 'listbox')
    this.button.setAttribute('aria-controls', this.panel.id)
    this.container.append(this.button, this.panel)
    this.button.addEventListener('click', (event) => {
      event.stopPropagation()
      this.container.classList.contains('open') ? this.close() : this.open()
    })
    this.button.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.container.classList.contains('open')) {
        event.preventDefault()
        event.stopPropagation()
        this.close()
        return
      }
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
      event.preventDefault()
      this.open()
      const items = [...this.panel.querySelectorAll('.picker-model-item')]
      const selectedIndex = Math.max(0, items.findIndex(item => item.getAttribute('aria-selected') === 'true'))
      items[event.key === 'ArrowUp' ? Math.max(0, items.length - 1) : selectedIndex]?.focus()
    })
    select.addEventListener('change', () => this.refresh())
    this.observer = new MutationObserver(() => this.refresh())
    this.observer.observe(select, { attributes: true, childList: true, characterData: true, subtree: true })
    document.addEventListener('click', (event) => {
      if (!this.container.contains(event.target)) this.close()
    })
    this.refresh()
  }
  open() {
    document.querySelectorAll('.custom-select-picker.open .provider-picker-btn').forEach(button => {
      button.setAttribute('aria-expanded', 'false')
    })
    document.querySelectorAll('.provider-picker.open').forEach(picker => picker.classList.remove('open', 'open-upward'))
    this.container.classList.remove('open-upward')
    resetFixedPickerPanel(this.panel)
    this._cleanupFloating?.()
    this.rebuildPanel()
    this.container.classList.add('open')
    this.button.setAttribute('aria-expanded', 'true')
    const kebabMenu = this.container.closest('.kebab-menu')
    if (kebabMenu) {
      positionFixedPickerPanel(this.button, this.panel, this.container)
      const onScroll = () => this.close()
      const onResize = () => {
        if (!this.container.classList.contains('open')) { this._cleanupFloating?.(); return }
        positionFixedPickerPanel(this.button, this.panel, this.container)
      }
      kebabMenu.addEventListener('scroll', onScroll)
      window.addEventListener('resize', onResize)
      this._cleanupFloating = () => {
        kebabMenu.removeEventListener('scroll', onScroll)
        window.removeEventListener('resize', onResize)
        this._cleanupFloating = null
      }
      return
    }
    const btnRect = this.button.getBoundingClientRect()
    if (btnRect.height > 0) {
      const clipHost = this.button.closest('.onboarding-body, .modal-content, .tab-pane')
      const hostRect = clipHost ? clipHost.getBoundingClientRect() : { top: 8, bottom: window.innerHeight - 8 }
      const spaceBelow = hostRect.bottom - btnRect.bottom - 10
      const spaceAbove = btnRect.top - hostRect.top - 10
      if (spaceBelow < 210 && spaceAbove > spaceBelow) {
        this.container.classList.add('open-upward')
        this.panel.style.maxHeight = `${Math.max(120, Math.min(300, Math.floor(spaceAbove)))}px`
      } else {
        this.panel.style.maxHeight = `${Math.max(120, Math.min(320, Math.floor(spaceBelow)))}px`
      }
    }
  }
  close({ focus = false } = {}) {
    this._cleanupFloating?.()
    resetFixedPickerPanel(this.panel)
    this.container.classList.remove('open', 'open-upward')
    this.button.setAttribute('aria-expanded', 'false')
    if (focus) this.button.focus()
  }
  refresh() {
    const selected = this.select.selectedOptions[0]
    this.button.querySelector('.picker-label').textContent = selected?.textContent || ''
    this.button.title = this.select.getAttribute('aria-label') || selected?.textContent || ''
    this.button.disabled = this.select.disabled
    if (this.container.classList.contains('open')) this.rebuildPanel()
  }
  rebuildPanel() {
    this.panel.innerHTML = ''
    ;[...this.select.options].forEach(option => {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'picker-model-item custom-select-item' + (option.selected ? ' selected' : '')
      item.textContent = option.textContent
      item.dataset.value = option.value
      item.disabled = option.disabled
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(option.selected))
      item.addEventListener('click', (event) => {
        event.stopPropagation()
        if (this.select.value !== option.value) {
          this.select.value = option.value
          this.select.dispatchEvent(new Event('change', { bubbles: true }))
        }
        this.close({ focus: true })
      })
      item.addEventListener('keydown', (event) => {
        const items = [...this.panel.querySelectorAll('.picker-model-item')]
        const index = items.indexOf(item)
        let nextIndex = null
        if (event.key === 'ArrowDown') nextIndex = Math.min(items.length - 1, index + 1)
        else if (event.key === 'ArrowUp') nextIndex = Math.max(0, index - 1)
        else if (event.key === 'Home') nextIndex = 0
        else if (event.key === 'End') nextIndex = items.length - 1
        else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          this.close({ focus: true })
          return
        }
        if (nextIndex !== null) {
          event.preventDefault()
          items[nextIndex]?.focus()
        }
      })
      this.panel.appendChild(item)
    })
  }
}
CustomSelectPicker.nextId = 1

const UI_LOCALE_SELECT_IDS = ['login-ui-locale', 'onboarding-ui-locale', 'setting-ui-locale']

function populateUiLocaleControls(selectedLocale = getLocale()) {
  const locales = Object.values(UI_LOCALES)
  for (const id of UI_LOCALE_SELECT_IDS) {
    const select = $(id)
    if (!select) continue
    const matchesExisting = select.options.length === locales.length
      && locales.every((entry, idx) => select.options[idx].value === entry.code && select.options[idx].textContent === entry.nativeName)
    if (!matchesExisting) {
      select.replaceChildren(...locales.map(({ code, nativeName }) => {
        const option = document.createElement('option')
        option.value = code
        option.textContent = nativeName
        return option
      }))
    }
    syncSelectValue(select, selectedLocale)
  }
}

function enhanceSelects(root = document) {
  if (root.matches?.('select:not([data-native-select="true"])')) new CustomSelectPicker(root)
  root.querySelectorAll?.('select:not([data-custom-select-ready="true"]):not([data-native-select="true"])').forEach(select => new CustomSelectPicker(select))
}

populateUiLocaleControls()
enhanceSelects()
new MutationObserver(mutations => {
  mutations.forEach(mutation => mutation.addedNodes.forEach(node => {
    if (node.nodeType === Node.ELEMENT_NODE) enhanceSelects(node)
  }))
}).observe(document.body, { childList: true, subtree: true })

const documentLanguagePickers = ['document-source-lang', 'document-target-lang']
  .map(id => $(id)?._customSelectPicker)

function populateLanguageControls(settings = {}) {
  const sourceSelect = $('setting-source-lang')
  const targetSelect = $('setting-target-lang')
  const readingModeSelect = $('setting-default-reading-mode')
  const sourceValue = settings.default_source_language || localStorage.getItem('easypaper_default_source_language') || 'auto'
  const targetValue = settings.target_language || getModeSetting('targetLang', 'research')
  const readingModeValue = settings.default_reading_mode
    || state.defaultReadingMode
    || (localStorage.getItem('easypaper_default_reading_mode') === 'source_only' ? 'source_only' : 'bilingual')
  const options = languageCatalog.map(({ code, translation_key: key }) =>
    '<option value="' + code + '">' + t('common:' + key) + '</option>'
  ).join('')
  if (sourceSelect) {
    sourceSelect.innerHTML = '<option value="auto">' + t('common:language.auto') + '</option>' + options
    syncSelectValue(sourceSelect, sourceValue)
  }
  if (targetSelect) {
    targetSelect.innerHTML = options
    syncSelectValue(targetSelect, targetValue)
  }
  if (readingModeSelect) {
    syncSelectValue(readingModeSelect, readingModeValue)
  }
  const documentSource = $('document-source-lang')
  const documentTarget = $('document-target-lang')
  if (documentSource) {
    documentSource.innerHTML = '<option value="auto">' + t('common:language.auto') + '</option>' + options
    syncSelectValue(documentSource, state.sourceLanguage || 'auto')
  }
  if (documentTarget) {
    documentTarget.innerHTML = options
    syncSelectValue(documentTarget, state.preferredTargetLanguage || targetValue)
  }
  documentLanguagePickers.forEach(picker => picker?.refresh())
  renderDocumentLanguageStatus()
  syncAllTransBlocksSourceOnlyUi()
  populateUiLocaleControls(getLocale())
}

function languageDisplayName(code) {
  return t('common:language.' + code, { fallback: code })
}

function renderDocumentLanguageStatus() {
  const status = $('document-language-status')
  const controls = $('document-language-controls')
  if (!status || !controls) return
  controls.hidden = !state.sessionId
  status.hidden = !state.sessionId
  if (!state.sessionId) return
  const source = state.sourceLanguage === 'auto' ? state.detectedSourceLanguage : state.sourceLanguage
  const target = state.preferredTargetLanguage || getModeSetting('targetLang', state.currentDocumentMode)
  if (source === 'und') status.textContent = t('viewer:source.undetermined')
  else if (source === 'mul') status.textContent = t('viewer:source.multiple')
  else if (!languageCatalog.some(item => item.code === source)) {
    status.textContent = t('viewer:source.unsupportedCode', { language: source })
  } else if (source === target) {
    status.textContent = t('viewer:translation.sameLanguage')
  } else status.textContent = t('viewer:translation.pair', { source: languageDisplayName(source), target: languageDisplayName(target) })
}

function getResolvedSourceLanguage() {
  return state.sourceLanguage === 'auto'
    ? (state.detectedSourceLanguage || 'und')
    : (state.sourceLanguage || 'auto')
}

function isSameSourceAndTarget() {
  const src = String(getResolvedSourceLanguage() || '').trim().toLowerCase()
  const tgt = String(getTranslationOptions().targetLang || '').trim().toLowerCase()
  return Boolean(src && tgt && src !== 'auto' && src !== 'und' && src !== 'mul' && src === tgt)
}

function computeEffectiveReadingMode(docEffectiveReadingMode = undefined) {
  return resolveEffectiveReadingMode({
    docEffectiveReadingMode,
    readingModeOverride: state.readingModeOverride,
    defaultReadingMode: state.defaultReadingMode,
    resolvedSourceLanguage: getResolvedSourceLanguage(),
    targetLanguage: getTranslationOptions().targetLang,
  })
}

function syncTransCollapseButtons(collapsed) {
  const leftChevron = `<svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>`
  const rightChevron = `<svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>`
  const titleKey = collapsed ? 'common:legacy.ui.0287' : 'common:legacy.ui.0286'
  const titleText = collapsed ? t('common:legacy.ui.0287') : t('common:legacy.ui.0286')
  document.querySelectorAll('.trans-collapse-btn').forEach(b => {
    b.innerHTML = collapsed ? rightChevron : leftChevron
    b.dataset.i18nTitle = titleKey
    b.title = titleText
  })
}

function syncSourceOnlyToolbar() {
  const toolbar = $('source-only-toolbar')
  const readingModeKebabBtn = $('viewer-reading-mode-btn')
  const inSourceOnly = Boolean(state.sessionId) && state.effectiveReadingMode === 'source_only'
  if (toolbar) toolbar.hidden = !inSourceOnly
  if (readingModeKebabBtn) readingModeKebabBtn.hidden = !state.sessionId || inSourceOnly
  if (!inSourceOnly || !toolbar) return

  const resolvedSource = getResolvedSourceLanguage()
  const easyBtn = $('source-only-easy-english-btn')
  const summaryBtn = $('source-only-summary-btn')
  const keywordsBtn = $('source-only-keywords-btn')
  if (easyBtn) {
    easyBtn.hidden = resolvedSource !== 'en'
    easyBtn.setAttribute('aria-pressed', String(state.companionTabOpen === 'easy-english'))
  }
  if (summaryBtn) {
    summaryBtn.hidden = Boolean(state.disableInsights)
    summaryBtn.setAttribute('aria-pressed', String(state.companionTabOpen === 'summary'))
  }
  if (keywordsBtn) {
    keywordsBtn.hidden = Boolean(state.disableInsights)
    keywordsBtn.setAttribute('aria-pressed', String(state.companionTabOpen === 'keywords'))
  }
}

function populateTargetSwitcherOptions(switcher, resolvedSource) {
  if (!switcher) return
  const catalogKey = `${resolvedSource}:${getLocale()}:${languageCatalog.length}`
  if (switcher.dataset.catalogKey === catalogKey) {
    switcher.value = ''
    return
  }
  switcher.dataset.catalogKey = catalogKey
  const placeholder = `<option value="" disabled selected>${escapeHtml(t('viewer:sourceOnly.translateTo'))}</option>`
  const options = languageCatalog
    .filter(({ code }) => code.toLowerCase() !== String(resolvedSource || '').toLowerCase())
    .map(({ code, translation_key: key }) => `<option value="${escapeHtml(code)}">${escapeHtml(t('common:' + key))}</option>`)
    .join('')
  switcher.innerHTML = placeholder + options
  switcher.value = ''
  switcher.setAttribute('aria-label', t('viewer:sourceOnly.translateToAria'))
}

function setTransBlockActiveTabVisual(block, tab) {
  if (!block || !tab) return false
  const targetBtn = block.querySelector(`.trans-tab-btn[data-tab="${tab}"]`)
  if (!targetBtn || targetBtn.disabled || targetBtn.hidden || targetBtn.classList.contains('hidden')) return false
  const pageNum = Number(block.dataset.page)
  block.querySelectorAll('.trans-tab-btn').forEach(btn => {
    const selected = btn.dataset.tab === tab
    btn.classList.toggle('active', selected)
    btn.setAttribute('aria-selected', String(selected))
    btn.tabIndex = selected ? 0 : -1
  })
  block.querySelector(`#trans-content-${pageNum}`)?.classList.toggle('hidden', tab !== 'translation')
  block.querySelector(`#easy-english-content-${pageNum}`)?.classList.toggle('hidden', tab !== 'easy-english')
  block.querySelector(`#keywords-content-${pageNum}`)?.classList.toggle('hidden', tab !== 'keywords')
  block.querySelector(`#summary-content-${pageNum}`)?.classList.toggle('hidden', tab !== 'summary')
  const refreshBtn = block.querySelector('.trans-tab-refresh-btn')
  if (refreshBtn) {
    if (tab === 'translation' || tab === 'easy-english') {
      refreshBtn.classList.add('hidden')
    } else {
      refreshBtn.classList.remove('hidden')
      refreshBtn.dataset.tab = tab
    }
  }
  block._tabIndicator?.sync?.(true)
  return true
}

function syncTransBlockSourceOnlyUi(block) {
  if (!block) return
  const inSourceOnly = state.effectiveReadingMode === 'source_only'
  const sameLang = isSameSourceAndTarget()
  const hideTranslationTab = inSourceOnly || sameLang
  const resolvedSource = getResolvedSourceLanguage()
  const transTabBtn = block.querySelector('.trans-tab-btn[data-tab="translation"]')
  const transContent = block.querySelector('.trans-page-content')
  const switcher = block.querySelector('.trans-target-switcher')

  if (hideTranslationTab) {
    if (transTabBtn) {
      transTabBtn.classList.add('hidden')
      transTabBtn.hidden = true
      transTabBtn.tabIndex = -1
      if (transTabBtn.classList.contains('active')) {
        transTabBtn.classList.remove('active')
        transTabBtn.setAttribute('aria-selected', 'false')
        transContent?.classList.add('hidden')
      }
    }
  } else if (transTabBtn) {
    transTabBtn.classList.remove('hidden')
    transTabBtn.hidden = false
  }

  if (sameLang) {
    if (switcher) {
      populateTargetSwitcherOptions(switcher, resolvedSource)
      switcher.classList.remove('hidden')
      switcher.hidden = false
    }
  } else if (switcher) {
    switcher.classList.add('hidden')
    switcher.hidden = true
  }

  if (inSourceOnly && state.companionTabOpen && ['easy-english', 'summary', 'keywords'].includes(state.companionTabOpen)) {
    const activeTab = block.querySelector('.trans-tab-btn.active')
    if (!activeTab || activeTab.dataset.tab !== state.companionTabOpen) {
      setTransBlockActiveTabVisual(block, state.companionTabOpen)
    }
  } else if (!hideTranslationTab) {
    const activeTab = block.querySelector('.trans-tab-btn.active')
    if (!activeTab && transTabBtn) {
      setTransBlockActiveTabVisual(block, 'translation')
    }
  }
  block._tabIndicator?.sync?.(true)
}

function syncAllTransBlocksSourceOnlyUi() {
  viewerScrollContainer?.querySelectorAll('.trans-page-block').forEach(syncTransBlockSourceOnlyUi)
}

function syncVisibleCompanionTab(pageNum) {
  if (state.effectiveReadingMode !== 'source_only') return
  const tab = state.companionTabOpen
  if (!tab || !['easy-english', 'summary', 'keywords'].includes(tab)) return
  const block = $(`trans-block-${pageNum}`)
  if (!block) return
  const isAlreadyActive = block.querySelector(`.trans-tab-btn[data-tab="${tab}"]`)?.classList.contains('active')
  if (!isAlreadyActive || block.dataset.companionLoadedTab !== tab) {
    switchTransTab(pageNum, tab)
  }
}

function cancelActiveTranslationWork() {
  visibleTranslationTimers.forEach(timer => clearTimeout(timer))
  visibleTranslationTimers.clear()
  pageTranslationAborts.forEach(abort => abort())
  pageTranslationAborts.clear()
  if (state.pollingTimer) {
    clearInterval(state.pollingTimer)
    state.pollingTimer = null
  }
}

function applyReadingModeLayout() {
  const inSourceOnly = Boolean(state.sessionId) && state.effectiveReadingMode === 'source_only'
  document.body.classList.toggle('source-only-mode', inSourceOnly)
  const shouldCollapse = inSourceOnly ? !state.companionTabOpen : isTransPaneCollapsed
  document.body.classList.toggle('collapse-translation', shouldCollapse)
  syncTransCollapseButtons(shouldCollapse)
  syncSourceOnlyToolbar()
  syncAllTransBlocksSourceOnlyUi()
  if (inSourceOnly) {
    cancelActiveTranslationWork()
  }
  if (state.currentContentKind === 'html_article') {
    state.articleViewer?.setSourceOnly?.(inSourceOnly, { openTab: inSourceOnly ? state.companionTabOpen : null })
  }
}

function activateBilingualTranslation({ resetCache = false, expandPane = false } = {}) {
  if (!state.sessionId || state.effectiveReadingMode !== 'bilingual') return
  const sessionId = state.sessionId
  state.companionTabOpen = null
  if (expandPane && isTransPaneCollapsed) {
    isTransPaneCollapsed = false
    localStorage.setItem('trans-pane-collapsed', 'false')
  }
  if (resetCache) {
    state.pageInsightCache = {}
    state.translationCache = {}
    state.translationSentences = {}
    state.translationWarnings = {}
    state.translatedPages.clear()
    state.translatingPages.clear()
    viewerScrollContainer?.querySelectorAll('.trans-page-block').forEach(block => {
      delete block.dataset.companionLoadedTab
    })
  }
  applyReadingModeLayout()
  if (isSameSourceAndTarget()) return

  const activePage = state.currentPage || 1
  if (resetCache && state.currentContentKind !== 'html_article') {
    for (let i = 1; i <= state.totalPages; i++) {
      const contentEl = $(`trans-content-${i}`)
      const statusEl = $(`trans-status-${i}`)
      if (contentEl) contentEl.innerHTML = getTranslationPlaceholderHtml(i)
      if (statusEl) {
        statusEl.textContent = t('viewer:translation.waiting')
        statusEl.classList.remove('done')
      }
    }
  }
  viewerScrollContainer?.querySelectorAll('.trans-page-block').forEach(block => {
    setTransBlockActiveTabVisual(block, 'translation')
  })
  switchTransTab(activePage, 'translation')

  const mode = getEffectiveTranslationMode()
  if (state.currentContentKind === 'html_article') {
    state.articleViewer?.invalidateTranslations()
    if (mode === 'auto') {
      restartJobAPI(sessionId, getTranslationOptions()).catch(() => {})
    }
    return
  }

  if (!resetCache && state.translatedPages.size > 0) {
    const cachedActive = state.translationCache[activePage]
    if (cachedActive && cachedActive !== '__fetching__') {
      renderTransContent(activePage, cachedActive, true)
    }
    void prefetchCompletedTranslations(sessionId, scrollViewerGeneration, activePage)
  }

  if (mode === 'auto') {
    const hasAllTranslated = state.totalPages > 0 && state.translatedPages.size >= state.totalPages
    if (resetCache || !hasAllTranslated) {
      restartJobAPI(sessionId, getTranslationOptions())
        .then(() => { if (state.sessionId === sessionId && state.effectiveReadingMode === 'bilingual') startJobPolling(sessionId) })
        .catch(() => { if (state.sessionId === sessionId && state.effectiveReadingMode === 'bilingual') startJobPolling(sessionId) })
    } else {
      startJobPolling(sessionId)
    }
  } else {
    resumeVisibleTranslation()
  }
}

function openSourceOnlyCompanionTab(tab) {
  if (!state.sessionId || state.effectiveReadingMode !== 'source_only') return
  if (tab === 'easy-english' && getResolvedSourceLanguage() !== 'en') return
  if ((tab === 'summary' || tab === 'keywords') && state.disableInsights) return
  const activePage = state.currentPage || 1
  const currentBlock = $(`trans-block-${activePage}`)
  const isCurrentPageShowingTab = Boolean(
    currentBlock?.querySelector(`.trans-tab-btn[data-tab="${tab}"]`)?.classList.contains('active'),
  )
  if (state.companionTabOpen === tab && isCurrentPageShowingTab) {
    closeSourceOnlyCompanionPane()
    return
  }
  state.companionTabOpen = tab
  applyReadingModeLayout()
  switchTransTab(activePage, tab)
}

function closeSourceOnlyCompanionPane() {
  if (state.effectiveReadingMode !== 'source_only') return
  state.companionTabOpen = null
  applyReadingModeLayout()
}

async function setDocumentReadingMode(mode) {
  if (!state.sessionId) return
  if (mode === 'bilingual' && isSameSourceAndTarget()) {
    const fallbackTab = getResolvedSourceLanguage() === 'en'
      ? 'easy-english'
      : (!state.disableInsights ? 'summary' : null)
    state.companionTabOpen = fallbackTab || 'target-picker'
    applyReadingModeLayout()
    if (fallbackTab) switchTransTab(state.currentPage || 1, fallbackTab)
    const switcher = $(`trans-block-${state.currentPage || 1}`)?.querySelector('.trans-target-switcher')
    switcher?.focus()
    return
  }
  const saved = await saveDocumentLanguageOverride(
    state.sessionId,
    { readingMode: mode },
    patchDocumentLanguagesAPI,
  )
  state.readingModeOverride = 'reading_mode' in saved ? saved.reading_mode : mode
  state.effectiveReadingMode = computeEffectiveReadingMode(saved.effective_reading_mode)
  if (state.effectiveReadingMode === 'bilingual') {
    activateBilingualTranslation({ resetCache: false, expandPane: true })
    showToast(t('viewer:sourceOnly.disabled'), 'success')
  } else {
    state.companionTabOpen = null
    applyReadingModeLayout()
    showToast(t('viewer:sourceOnly.enabled'), 'info')
  }
}

async function switchTargetLanguageAndTranslate(nextTarget) {
  if (!state.sessionId || !nextTarget) return
  const saved = await saveDocumentLanguageOverride(
    state.sessionId,
    {
      sourceLanguage: state.sourceLanguage || 'auto',
      targetLanguage: nextTarget,
      readingMode: 'bilingual',
    },
    patchDocumentLanguagesAPI,
  )
  state.sourceLanguage = saved.source_language ?? state.sourceLanguage
  state.preferredTargetLanguage = saved.preferred_target_language ?? nextTarget
  state.readingModeOverride = 'reading_mode' in saved ? saved.reading_mode : 'bilingual'
  state.effectiveReadingMode = computeEffectiveReadingMode(saved.effective_reading_mode)
  populateLanguageControls()
  renderDocumentLanguageStatus()
  if (state.effectiveReadingMode === 'bilingual') {
    activateBilingualTranslation({ resetCache: true, expandPane: true })
  } else {
    state.companionTabOpen = null
    applyReadingModeLayout()
  }
  easyEnglishController?.schedule()
  syncReferenceRanking()
  showToast(t('viewer:language.saved'), 'success')
}

async function persistDocumentLanguageOverride() {
  if (!state.sessionId) return
  const wasSourceOnly = state.effectiveReadingMode === 'source_only'
  const prevSource = state.sourceLanguage
  const prevTarget = state.preferredTargetLanguage
  const source = $('document-source-lang')?.value || state.sourceLanguage || 'auto'
  const target = $('document-target-lang')?.value || state.preferredTargetLanguage || getModeSetting('targetLang', state.currentDocumentMode)
  const saved = await saveDocumentLanguageOverride(
    state.sessionId, { sourceLanguage: source, targetLanguage: target }, patchDocumentLanguagesAPI,
  )
  state.sourceLanguage = saved.source_language
  state.preferredTargetLanguage = saved.preferred_target_language
  if ('reading_mode' in saved) state.readingModeOverride = saved.reading_mode
  state.effectiveReadingMode = computeEffectiveReadingMode(saved.effective_reading_mode)
  const languageChanged = prevSource !== state.sourceLanguage || prevTarget !== state.preferredTargetLanguage
  renderDocumentLanguageStatus()
  if (wasSourceOnly && state.effectiveReadingMode === 'bilingual') {
    activateBilingualTranslation({ resetCache: languageChanged, expandPane: true })
  } else {
    if (state.effectiveReadingMode !== 'source_only') state.companionTabOpen = null
    state.pageInsightCache = {}
    applyReadingModeLayout()
  }
  easyEnglishController?.schedule()
  syncReferenceRanking()
  showToast(t('viewer:language.saved'), 'success')
}

async function persistLanguagePreferences({ syncReadingMode = true } = {}) {
  const source = $('setting-source-lang')?.value || localStorage.getItem('easypaper_default_source_language') || 'auto'
  const target = $('setting-target-lang')?.value || getModeSetting('targetLang', 'research')
  const defaultReadingMode = $('setting-default-reading-mode')?.value === 'source_only' ? 'source_only' : 'bilingual'
  state.defaultReadingMode = defaultReadingMode
  const saved = await saveUserLanguagePreferences(
    { uiLocale: getLocale(), sourceLanguage: source, targetLanguage: target, defaultReadingMode },
    { saveSettings: saveLanguageSettingsAPI, storage: localStorage },
  )
  if (syncReadingMode && state.sessionId && state.readingModeOverride == null) {
    const wasSourceOnly = state.effectiveReadingMode === 'source_only'
    state.effectiveReadingMode = computeEffectiveReadingMode()
    if (wasSourceOnly && state.effectiveReadingMode === 'bilingual') {
      activateBilingualTranslation({ resetCache: false, expandPane: false })
    } else {
      if (state.effectiveReadingMode !== 'source_only') state.companionTabOpen = null
      applyReadingModeLayout()
    }
  }
  showToast(t('settings:saved'), 'success')
  return saved
}

async function syncLanguageSettingsFromServer() {
  await loadNamespaces(['settings', 'errors'])
  const [catalog, settings] = await Promise.all([getLanguagesAPI(), getLanguageSettingsAPI()])
  languageCatalog = catalog.languages || []
  if (settings.ui_locale) await changeLocale(settings.ui_locale)
  localStorage.setItem('easypaper_default_source_language', settings.default_source_language || 'auto')
  const readingMode = settings.default_reading_mode === 'source_only' ? 'source_only' : 'bilingual'
  state.defaultReadingMode = readingMode
  localStorage.setItem('easypaper_default_reading_mode', readingMode)
  const resolvedTarget = settings.target_language
    ?? browserTargetLanguage(
      typeof navigator === 'undefined' ? [] : (navigator.languages?.length ? navigator.languages : [navigator.language].filter(Boolean)),
      languageCatalog.map(l => l.code),
    )
  if (resolvedTarget) {
    setModeSetting('targetLang', 'research', resolvedTarget)
    setModeSetting('targetLang', 'general', resolvedTarget)
  }
  if (settings.target_language == null && resolvedTarget && state.username) {
    saveLanguageSettingsAPI({
      ui_locale: getLocale(),
      default_source_language: settings.default_source_language || 'auto',
      target_language: resolvedTarget,
      default_reading_mode: readingMode,
    }).catch(() => {})
  }
  populateLanguageControls({ ...settings, target_language: resolvedTarget, default_reading_mode: readingMode })
  if (state.sessionId && state.readingModeOverride == null) {
    const wasSourceOnly = state.effectiveReadingMode === 'source_only'
    state.effectiveReadingMode = computeEffectiveReadingMode()
    if (wasSourceOnly && state.effectiveReadingMode === 'bilingual') {
      activateBilingualTranslation({ resetCache: false, expandPane: false })
    } else {
      applyReadingModeLayout()
    }
  }
}

async function handleLocaleSelector(event) {
  await changeLocale(event.target.value)
  populateLanguageControls()
  if (state.username && ['setting-ui-locale', 'onboarding-ui-locale'].includes(event.target.id)) await persistLanguagePreferences()
}


// ── 모달(.modal-overlay) 표시/숨김 공용 헬퍼 ──────────────────────
// `.hidden`(display:none)과 opacity/transform 트랜지션을 같은 클래스 토글로
// 동시에 바꾸면, 브라우저가 "opacity:0"인 시작 프레임을 그릴 기회가 없어
// 트랜지션 없이 그냥 툭 튀어나오거나 사라지는 깜빡임이 생긴다. display 전환과
// opacity/transform 전환을 두 단계(reflow 강제 → 다음 프레임에 클래스 적용)로
// 분리해 트랜지션이 실제로 재생되게 한다.
const modalTriggerElements = new WeakMap()
const modalCloseTimers = new WeakMap()
const modalFocusableSelector = [
  '[autofocus]:not([disabled]):not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)',
  'button:not([disabled]):not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)',
  'a[href]:not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)',
  'input:not([disabled]):not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)',
  'select:not([disabled]):not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)',
  'textarea:not([disabled]):not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)',
  '[tabindex]:not([tabindex="-1"]):not([aria-hidden="true"]):not(.sr-only)'
].join(',')

function openOverlayModal(modal) {
  if (!modal) return
  if (!modal.hasAttribute('role')) modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  const closeTimer = modalCloseTimers.get(modal)
  if (closeTimer !== undefined) {
    window.clearTimeout(closeTimer)
    modalCloseTimers.delete(modal)
  }
  const trigger = document.activeElement
  if (trigger instanceof HTMLElement && trigger !== document.body && !modal.contains(trigger)) {
    modalTriggerElements.set(modal, trigger)
  }
  modal.classList.remove('hidden')
  void modal.offsetWidth // 강제 리플로우: display:none 해제를 먼저 확정시킨다
  modal.classList.add('is-visible')
  window.requestAnimationFrame(() => {
    if (!modal.classList.contains('is-visible')) return
    const active = document.activeElement
    if (active instanceof HTMLElement && modal.contains(active) && active !== modal && active.getAttribute('aria-hidden') !== 'true' && !active.classList.contains('sr-only')) {
      return
    }
    const focusTarget = modal.querySelector(modalFocusableSelector)
    if (focusTarget instanceof HTMLElement) focusTarget.focus()
  })
}
function closeOverlayModal(modal) {
  if (!modal) return
  const previousTimer = modalCloseTimers.get(modal)
  if (previousTimer !== undefined) window.clearTimeout(previousTimer)
  modal.classList.remove('is-visible')
  const closeTimer = window.setTimeout(() => {
    modalCloseTimers.delete(modal)
    if (modal.classList.contains('is-visible')) return
    modal.classList.add('hidden')
    const trigger = modalTriggerElements.get(modal)
    // 닫히는 동안 다른 모달이 열렸다면(설정 → 온보딩 다시 보기) 그 모달 뒤로 포커스를 돌려놓지 않는다.
    const covered = Array.from(document.querySelectorAll('.modal-overlay.is-visible')).some(open => !open.contains(trigger))
    if (trigger?.isConnected && !covered) trigger.focus()
    modalTriggerElements.delete(modal)
  }, 300) // CSS 트랜지션(0.3s) 종료 후 display:none
  modalCloseTimers.set(modal, closeTimer)
}

// 열린 모달 안에서 Tab 순환을 유지한다. Escape 닫기는 각 모달의 기존
// 취소/닫기 로직이 담당하므로 데이터 상태 변경 경로를 우회하지 않는다.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab' || document.querySelector('.theme-dialog[open]')) return
  const openModals = Array.from(document.querySelectorAll('.modal-overlay.is-visible:not(.hidden)'))
  const modal = openModals.at(-1)
  if (!modal) return
  const focusable = Array.from(modal.querySelectorAll(modalFocusableSelector))
    .filter(element => element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true')
  if (!focusable.length) { event.preventDefault(); modal.focus(); return }
  const first = focusable[0]
  const last = focusable.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
})

function announceA11y(message) {
  if (!a11yLiveRegion || !message) return
  a11yLiveRegion.textContent = ''
  window.requestAnimationFrame(() => { a11yLiveRegion.textContent = message })
}

const loginScreen       = $('login-screen')
const loginForm         = $('login-form')
const loginUsername     = $('login-username')
const loginPassword     = $('login-password')
const loginRememberCheckbox = $('login-remember-checkbox')
const globalLogoutBtn   = $('global-logout-btn')
const globalSettingsBtn = $('global-settings-btn')
const settingsModal     = $('settings-modal')
const closeSettingsBtn  = $('close-settings-btn')
const cancelSettingsBtn = $('cancel-settings-btn')
const changeCredentialsForm = $('change-credentials-form')
const changeCurrentPassword = $('change-current-password')
const changeNewUsername     = $('change-new-username')
const changeNewPassword     = $('change-new-password')
const changeNewPasswordConfirm = $('change-new-password-confirm')
const settingSkipLoginCheckbox = $('setting-skip-login-checkbox')

// 첫 실행 온보딩은 완료하지 않은 사용자에게만 별도 청크로 로드한다.
let onboardingController = null

async function maybeShowOnboarding(force = false) {
  if (!force && (localStorage.getItem("easypaper_onboarding_seen") || Number(localStorage.getItem(ONBOARDING_VERSION_KEY) || 0) >= CURRENT_ONBOARDING_VERSION)) return false
  if (!onboardingController) {
    const { createOnboarding } = await import('./onboarding.js')
    onboardingController = createOnboarding({
      openOverlayModal, closeOverlayModal, refreshSystemSettings, showFeatureTour,
      providerConfig: PROVIDER_CONFIG,
      onWorkspaceSelected: async (mode) => {
        await patchWorkspaceSettingsAPI({ preferred_workspace_mode: mode })
        await workspaceModeController.setMode(mode, { persist: false })
      },
    })
  }
  onboardingController.maybeShowOnboarding({ restart: force })
  return true
}

$('restart-onboarding')?.addEventListener('click', () => {
  closeOverlayModal(settingsModal)
  maybeShowOnboarding(true)
})

// 기능 둘러보기(신규 사용자)와 업데이트 온보딩(기존 사용자의 새 기능 소개)은 같은 창을 쓴다. 업데이트 온보딩도 아직 보지 않은 버전일 때만 별도 청크로 로드한다.
let updateOnboardingController = null
// 업데이트 완료 안내가 떠 있으면 그 창을 닫은 뒤 새 기능 소개를 이어서 띄운다.
let afterUpdateCompleteClosed = null

async function loadUpdateOnboarding() {
  if (!updateOnboardingController) {
    const { createUpdateOnboarding } = await import('./updateOnboarding.js')
    updateOnboardingController = createUpdateOnboarding({
      openOverlayModal, closeOverlayModal, getMode: () => workspaceModeController.getMode(),
    })
  }
  return updateOnboardingController
}

async function showFeatureTour() {
  const tour = await loadUpdateOnboarding()
  localStorage.removeItem(FEATURE_TOUR_PENDING_KEY)
  tour.showFeatures(() => $('file-input').click())
}

async function maybeShowUpdateOnboarding(force = false) {
  // The Settings button (force) replays this release's slides only.
  const seen = force ? CURRENT_UPDATE_ONBOARDING_VERSION - 1 : Number(localStorage.getItem(UPDATE_ONBOARDING_VERSION_KEY) || 0)
  if (seen >= CURRENT_UPDATE_ONBOARDING_VERSION) return
  ;(await loadUpdateOnboarding()).show(seen)
}

$('restart-update-onboarding')?.addEventListener('click', () => {
  closeOverlayModal(settingsModal)
  maybeShowUpdateOnboarding(true)
})

// 탭 버튼 및 컨텐츠 영역

const tabBtns           = document.querySelectorAll('.tab-btn')
const tabPanes          = document.querySelectorAll('.tab-pane')

const settingsCategoryMeta = {
  'tab-lab': [() => 'Lab Mode', () => t('settings:labDescription')],
  'tab-integrations': [() => t('settings:categoryIntegrations'), () => t('settings:categoryIntegrationsDescription')],
  'tab-general': [() => t('settings:categoryGeneral'), () => t('settings:categoryGeneralDescription')],
  'tab-translation': [() => t('settings:categoryTranslation'), () => t('settings:categoryTranslationDescription')],
  'tab-viewer': [() => t('settings:categoryViewer'), () => t('settings:categoryViewerDescription')],
  'tab-shortcuts': [() => t('settings:categoryShortcuts'), () => t('settings:categoryShortcutsDescription')],
  'tab-automation': [() => t('settings:categoryAutomation'), () => t('settings:categoryAutomationDescription')],
  'tab-model': [() => t('settings:categoryModel'), () => t('settings:categoryModelDescription')],
  'tab-memory': [() => t('settings:categoryMemory'), () => t('settings:categoryMemoryDescription')],
  'tab-account': [() => t('settings:categoryAccount'), () => t('settings:categoryAccountDescription')],
  'tab-data-system': [() => t('settings:categoryDataSystem'), () => t('settings:categoryDataSystemDescription')],
  'tab-info': [() => t('settings:categoryInfo'), () => t('settings:categoryInfoDescription')],
}

function settingsCategoryBody(name) {
  return document.querySelector(`[data-settings-category-body="${name}"]`)
}

function moveSettingsGroup(controlId, destination) {
  const control = $(controlId)
  const group = control?.closest('.form-group')
  if (group && destination) destination.appendChild(group)
  return group
}

function initializeSettingsInformationArchitecture() {
  const translationBody = settingsCategoryBody('translation')
  const viewerBody = settingsCategoryBody('viewer')
  const automationBody = settingsCategoryBody('automation')
  const dataSystemBody = settingsCategoryBody('data-system')
  const settingsNav = document.querySelector('.settings-nav')
  const narrowSettingsViewport = window.matchMedia('(max-width: 720px)')
  const syncSettingsNavOrientation = () => {
    settingsNav?.setAttribute('aria-orientation', narrowSettingsViewport.matches ? 'horizontal' : 'vertical')
  }
  syncSettingsNavOrientation()
  narrowSettingsViewport.addEventListener?.('change', syncSettingsNavOrientation)

  const translationHeading = $('settings-translation-heading')?.closest('.settings-section-heading')
  if (translationHeading) translationBody?.appendChild(translationHeading)
  for (const id of ['setting-source-lang', 'setting-target-lang', 'setting-default-reading-mode', 'setting-trans-style', 'setting-translation-mode', 'setting-easy-english-mode', 'setting-ignore-math']) {
    moveSettingsGroup(id, translationBody)
  }
  moveSettingsGroup('setting-glossary', translationBody)
  moveSettingsGroup('setting-prompt-template', translationBody)
  $('tab-advanced')?.remove()

  const viewerHeading = $('setting-default-zoom')?.closest('.form-group')?.previousElementSibling
  if (viewerHeading?.classList.contains('settings-section-heading')) viewerBody?.appendChild(viewerHeading)
  for (const id of ['setting-default-zoom', 'setting-toolbar-position', 'setting-disable-hover-tooltip']) {
    moveSettingsGroup(id, viewerBody)
  }
  for (const id of ['setting-auto-generate-keywords', 'setting-disable-suggested-questions']) {
    moveSettingsGroup(id, automationBody)
  }
  moveSettingsGroup('clear-cache-btn', dataSystemBody)

  const rowControlIds = [
    'setting-ui-layout', 'setting-ui-locale', 'setting-ui-scale', 'setting-source-lang',
    'setting-target-lang', 'setting-default-reading-mode', 'setting-trans-style', 'setting-translation-mode', 'setting-easy-english-mode',
    'setting-default-zoom', 'setting-toolbar-position',
    'setting-ollama-host', 'setting-openai-key', 'setting-gemini-key',
    'setting-claude-key', 'setting-github-token', 'setting-openalex-mailto', 'change-current-password',
    'change-new-username', 'change-new-password', 'change-new-password-confirm',
    'setting-default-ai-provider', 'setting-pull-model-name',
  ]
  for (const id of rowControlIds) $(id)?.closest('.form-group')?.classList.add('settings-row')
  $('setting-pdf-parser-picker')?.closest('.form-group')?.classList.add('settings-row', 'settings-parser-row')
  for (const group of document.querySelectorAll('#settings-modal .form-group')) {
    if (Array.from(group.children).some(child => child.classList.contains('toggle-switch-group'))) {
      group.classList.add('settings-switch-section')
    }
  }

  $('clear-cache-btn')?.closest('.form-group')?.classList.add('settings-action-card')
  $('system-update-section')?.classList.add('settings-action-card')
  $('tauri-update-section')?.classList.add('settings-action-card')
  $('setting-skip-login-checkbox')?.closest('.form-group')?.classList.add('settings-action-card', 'settings-action-card-danger')
  for (const id of ['setting-glossary', 'setting-prompt-template']) $(id)?.closest('.form-group')?.classList.add('settings-stack-card')
  $('tab-info')?.querySelector('.form-group')?.classList.add('settings-action-card')
  $('change-credentials-form')?.querySelector('.form-actions')?.classList.add('settings-action-footer')

  for (const [paneId, [getTitle, getDescription]] of Object.entries(settingsCategoryMeta)) {
    const pane = $(paneId)
    const button = document.querySelector(`.settings-nav .tab-btn[data-tab="${paneId}"]`)
    if (!pane) continue
    pane.setAttribute('role', 'tabpanel')
    if (button?.id) pane.setAttribute('aria-labelledby', button.id)
    const header = document.createElement('header')
    header.className = 'settings-category-header'
    header.innerHTML = `<h3>${getTitle()}</h3><p>${getDescription()}</p>`
    const titleKey = button?.dataset.i18n
    if (titleKey) {
      header.querySelector('h3').dataset.i18n = titleKey
      header.querySelector('p').dataset.i18n = `${titleKey}Description`
    }
    pane.prepend(header)
  }

  // 정보 화면은 실행 환경과 관계없이 백엔드가 제공하는 동일한 버전과 변경
  // 이력을 보여준다. Tauri 패키지 버전은 데이터·시스템의 앱 업데이트 카드에만
  // 표시해 웹의 Git 버전/CHANGELOG 정보와 섞이지 않게 한다.
  const versionLabel = $('current-version-label')
  const infoBody = $('tab-info')?.querySelector('.modal-form')
  if (versionLabel && infoBody) {
    const versionCard = document.createElement('section')
    versionCard.className = 'settings-action-card settings-version-card'
    versionCard.innerHTML = `<div><strong data-i18n="settings:versionHistoryTitle">${t('settings:versionHistoryTitle')}</strong><p data-i18n="settings:versionHistoryDescription">${t('settings:versionHistoryDescription')}</p></div>`
    versionLabel.classList.add('settings-version-link')
    versionLabel.title = t('settings:versionHistoryTitle')
    versionCard.appendChild(versionLabel)
    infoBody.appendChild(versionCard)
  }
}

let zoteroSettingsController = null
const memorySettings = createMemorySettings($('tab-memory'), { load: getMemoryAPI })

function activateSettingsCategory(paneId, { focus = false } = {}) {
  const activeButton = Array.from(tabBtns).find(button => button.dataset.tab === paneId) || tabBtns[0]
  if (!activeButton) return
  tabBtns.forEach(button => {
    const active = button === activeButton
    button.classList.toggle('active', active)
    button.setAttribute('aria-selected', String(active))
    button.tabIndex = active ? 0 : -1
  })
  tabPanes.forEach(pane => {
    const active = pane.id === activeButton.dataset.tab
    pane.classList.toggle('active', active)
    pane.setAttribute('aria-hidden', String(!active))
  })
  if (focus) activeButton.focus()
  $('settings-modal')?.querySelector('.settings-content')?.scrollTo({ top: 0 })
  document.dispatchEvent(new CustomEvent('easypaper:settings-category-changed', { detail: { category: activeButton.dataset.tab } }))
  if (activeButton.dataset.tab === 'tab-info') refreshSettingsAppInfo()
  if (activeButton.dataset.tab === 'tab-data-system') void refreshPageBitmapCacheStatus()
  if (activeButton.dataset.tab === 'tab-integrations') void zoteroSettingsController?.onTabActivated()
  if (activeButton.dataset.tab === 'tab-memory') void memorySettings.refresh()
}

initializeSettingsInformationArchitecture()

// 설정 폼 및 엘리먼트
const settingsModeBadge = $('settings-mode-badge')
const settingsTranslationHeading = $('settings-translation-heading')
const settingsAutomationTitle = $('settings-automation-title')
const settingsKeywordsLabel = $('settings-keywords-label')
const settingsKeywordsDescription = $('settings-keywords-description')
const settingsReadingToolsLabel = $('settings-reading-tools-label')
const settingUiLocale = $('setting-ui-locale')
const settingUiScale = $('setting-ui-scale')
const settingSourceLang = $('setting-source-lang')
const settingTargetLang   = $('setting-target-lang')
const settingDefaultReadingMode = $('setting-default-reading-mode')
const settingTransStyle   = $('setting-trans-style')
const settingTranslationMode = $('setting-translation-mode')
let settingsTranslationModeContext = 'research'
const settingIgnoreMath   = $('setting-ignore-math')
const settingIgnoreTable  = $('setting-ignore-table')
const settingIgnoreRefs   = $('setting-ignore-refs')
const settingDefaultZoom  = $('setting-default-zoom')
const settingToolbarPosition = $('setting-toolbar-position')
const settingDisableHoverTooltip = $('setting-disable-hover-tooltip')
const settingFocusMode = $('setting-focus-mode')
const settingFocusBlur = $('setting-focus-blur')
const settingFocusDim = $('setting-focus-dim')
const settingFocusScale = $('setting-focus-scale')
const settingFocusHideOverlays = $('setting-focus-hide-overlays')
const settingFocusBlurValue = $('setting-focus-blur-value')
const settingFocusDimValue = $('setting-focus-dim-value')
const settingFocusScaleValue = $('setting-focus-scale-value')
const focusModeControls = $('focus-mode-controls')
const settingDisableBookmark = $('setting-disable-bookmark')
const settingDisableInsights = $('setting-disable-insights')
const settingDisableCitationOverlay = $('setting-disable-citation-overlay')
const settingDisableFigureOverlay = $('setting-disable-figure-overlay')
const settingFigureAutoExplain = $('setting-figure-auto-explain')
const settingReferenceAutoAnalysis = $('setting-reference-auto-analysis')
const settingFigureOverlayTrigger = $('setting-figure-overlay-trigger')
const settingDisablePrimer = $('setting-disable-primer')
const settingDisableSuggestedQuestions = $('setting-disable-suggested-questions')
const settingDisableA2uiWidgets = $('setting-disable-a2ui-widgets')
const settingDisableA2uiSandbox = $('setting-disable-a2ui-sandbox')
const settingA2uiSandboxOllamaNote = $('setting-a2ui-sandbox-ollama-note')
const settingToolbarAutoHide = $('setting-toolbar-autohide')
const settingAutoGenerateKeywords = $('setting-auto-generate-keywords')
const settingAutoGenerateSummaries = $('setting-auto-generate-summaries')
const settingAutoGenerateFigureExplanations = $('setting-auto-generate-figure-explanations')

for (const id of ['login-ui-locale', 'onboarding-ui-locale', 'setting-ui-locale']) {
  const selector = $(id)
  if (selector) selector.addEventListener('change', (event) => handleLocaleSelector(event).catch(console.error))
}
if (settingUiScale) {
  syncUiScaleControl(settingUiScale)
  settingUiScale.addEventListener('change', () => {
    const scale = saveUiScale(settingUiScale.value)
    syncSelectValue(settingUiScale, scale)
    applyUiScale(scale)
    schedulePdfGeometryRefresh()
    showToast(t('settings:uiScaleSaved'), 'success')
  })
}
document.addEventListener('easypaper:locale-changed', () => { populateUiLocaleControls(getLocale()); if (languageCatalog.length) populateLanguageControls(); renderDocumentLanguageStatus(); syncSourceOnlyToolbar(); updateMemosHideAllBtnUI() })
i18nReady.then(() => populateLanguageControls()).catch(console.error)
if (settingSourceLang) settingSourceLang.addEventListener('change', () => persistLanguagePreferences().catch(console.error))
if (settingTargetLang) settingTargetLang.addEventListener('change', () => persistLanguagePreferences({ syncReadingMode: false }).catch(console.error))
if (settingDefaultReadingMode) settingDefaultReadingMode.addEventListener('change', () => {
  syncSelectValue(settingDefaultReadingMode, settingDefaultReadingMode.value)
  persistLanguagePreferences().catch(error => showToast(error.message, 'error'))
})
for (const id of ['document-source-lang', 'document-target-lang']) {
  $(id)?.addEventListener('change', () => persistDocumentLanguageOverride().catch(error => showToast(error.message, 'error')))
}
$('reading-mode-toggle-btn')?.addEventListener('click', () => {
  setDocumentReadingMode('bilingual').catch(error => showToast(error.message, 'error'))
})
$('viewer-reading-mode-btn')?.addEventListener('click', () => {
  toolbarKebabMenu?.classList.add('hidden')
  setDocumentReadingMode('source_only').catch(error => showToast(error.message, 'error'))
})
$('source-only-toolbar')?.addEventListener('click', event => {
  const quickBtn = event.target.closest('.source-only-quick-btn[data-companion-tab]')
  if (!quickBtn) return
  openSourceOnlyCompanionTab(quickBtn.dataset.companionTab)
})
window.addEventListener('storage', event => {
  if (event.key === 'easypaper_default_reading_mode') {
    const wasSourceOnly = state.effectiveReadingMode === 'source_only'
    state.defaultReadingMode = event.newValue === 'source_only' ? 'source_only' : 'bilingual'
    if (settingDefaultReadingMode) syncSelectValue(settingDefaultReadingMode, state.defaultReadingMode)
    if (state.sessionId && state.readingModeOverride == null) {
      state.effectiveReadingMode = computeEffectiveReadingMode()
      if (wasSourceOnly && state.effectiveReadingMode === 'bilingual') {
        activateBilingualTranslation({ resetCache: false, expandPane: false })
      } else {
        if (state.effectiveReadingMode !== 'source_only') state.companionTabOpen = null
        applyReadingModeLayout()
      }
    }
  }
})
const viewerTopbar = $('viewer-topbar')
const clearCacheBtn       = $('clear-cache-btn')
const clearPagesCacheBtn  = $('clear-pages-cache-btn')
const clearPageBitmapCacheBtn = $('clear-page-bitmap-cache-btn')
const pageBitmapCacheStatus = $('page-bitmap-cache-status')

const settingOllamaHost    = $('setting-ollama-host')
const settingOpenAIKey     = $('setting-openai-key')
const settingGeminiKey     = $('setting-gemini-key')
const settingClaudeKey     = $('setting-claude-key')
const settingGithubToken   = $('setting-github-token')
const settingOpenAlexMailto = $('setting-openalex-mailto')
const settingTransSameAsDefault = $('setting-trans-same-as-default')
const settingAnalysisSameAsDefault = $('setting-analysis-same-as-default')
const settingChatSameAsDefault = $('setting-chat-same-as-default')
const settingLibrarySameAsDefault = $('setting-library-same-as-default')
const settingWhiteboardSameAsDefault = $('setting-whiteboard-same-as-default')
const settingPaper2CodeSameAsDefault = $('setting-paper2code-same-as-default')
const settingFigureSameAsDefault = $('setting-figure-same-as-default')

// (provider/model selects are now custom ProviderModelPicker instances – see below)

const settingPullModelName = $('setting-pull-model-name')
const settingPullModelBtn  = $('setting-pull-model-btn')
const pullModelProgressArea = $('pull-model-progress-area')
const pullStatusText       = $('pull-status-text')
const pullPctText          = $('pull-pct-text')
const pullProgressBar      = $('pull-progress-bar')
const pullModelSection     = $('pull-model-section')

const ollamaInstallSection  = $('ollama-install-section')
const ollamaInstallNotLocal = $('ollama-install-not-local')
const ollamaInstallPrompt   = $('ollama-install-prompt')
const ollamaInstallBtn      = $('ollama-install-btn')
const ollamaInstallProgressArea = $('ollama-install-progress-area')
const ollamaInstallLog      = $('ollama-install-log')

const libraryScreen     = $('library-screen')
const viewerScreen      = $('viewer-screen')
const fileInput         = $('file-input')
const libUploadBtn      = $('lib-upload-btn')
const libraryGrid       = $('library-grid')
const libraryCategoryFilters = $('library-category-filters')
const libraryUserTagFilters = $('library-user-tag-filters')
const libraryCategoryFilterToggle = $('library-category-filter-toggle')
const librarySearchInput = $('library-search-input')
const librarySearchClearBtn = $('library-search-clear-btn')
const librarySearchStatus = $('library-search-status')
const libraryFilterRow  = $('library-filter-row')
const libraryCountBadge = $('library-count-badge')
const libTabTrash       = $('lib-tab-trash')
const libEmptyTrashBtn  = $('lib-empty-trash-btn')
const librarySearchBox  = $('library-search-box')
const libraryAnnotationsSection = $('library-annotations-section')
const annotationSubtabMemo      = $('annotation-subtab-memo')
const annotationSubtabHighlight = $('annotation-subtab-highlight')
const annotationSubtabUnderline = $('annotation-subtab-underline')
const annotationList            = $('annotation-list')
const libraryGraphSection       = $('library-graph-section')
const libraryGraphRow           = $('library-graph-row')
const libraryGraphCanvas        = $('library-graph-canvas')
const libraryGraphResizer       = $('library-graph-resizer')
const libraryGraphDetailPanel   = $('library-graph-detail-panel')
const libraryGraphPendingBanner = $('library-graph-pending-banner')
const libraryGraphSearchInput   = $('library-graph-search-input')
const libraryGraphViewToggleGraph     = $('library-graph-view-toggle-graph')
const libraryGraphViewToggleHeatmap   = $('library-graph-view-toggle-heatmap')
const libraryGraphView         = $('library-graph-view')
const libraryHeatmapView       = $('library-heatmap-view')
const libraryHeatmapList       = $('library-heatmap-list')
const libraryRecommendationsBtn  = $('library-recommendations-btn')
const libraryRecommendationsList = $('library-recommendations-list')

// ── 워크스페이스 셸(사이드바/탑네비/페이지 라우팅) ────────────────
const appSidebar          = $('app-sidebar')
const sidebarToggleBtn    = $('sidebar-toggle-btn')
const sidebarNav          = $('app-sidebar-nav')
const sidebarSettingsBtn  = $('sidebar-settings-btn')
const sidebarLogoutBtn    = $('sidebar-logout-btn')
const workspacePageTitle  = $('workspace-page-title')
const pageOutlet          = $('page-outlet')
const workspaceLibraryState = {
  research: { tab: 'archive', category: 'ALL', userTag: null, status: 'all', search: '' },
  general: { tab: 'archive', category: 'ALL', userTag: null, status: 'all', search: '' },
}
let lastWorkspaceMode = 'research'
const workspaceModeController = createWorkspaceModeController({
  fetchDocumentTypes: fetchDocumentTypesAPI,
  getWorkspaceSettings: getWorkspaceSettingsAPI,
  patchWorkspaceSettings: patchWorkspaceSettingsAPI,
  showToast,
  onModeChange: async (mode) => {
    const outgoing = workspaceLibraryState[lastWorkspaceMode]
    outgoing.tab = state.currentLibraryTab
    outgoing.category = activeCategoryFilter
    outgoing.userTag = activeUserTagFilter
    outgoing.status = activeStatusFilter
    outgoing.search = state.currentWorkspacePage === 'library'
      ? (librarySearchInput?.value || '')
      : outgoing.search

    const incoming = workspaceLibraryState[mode]
    lastWorkspaceMode = mode
    applyModeTheme(mode)
    if (settingsModal && !settingsModal.classList.contains('hidden')) {
      syncModeSettings(mode)
    }
    state.currentLibraryTab = incoming.tab
    activeCategoryFilter = incoming.category
    activeUserTagFilter = incoming.userTag || null
    activeStatusFilter = incoming.status
    // 모드 전환은 열려 있던 문서를 재분류하지 않고 대상 워크스페이스 홈으로 이동한다.
    state.currentWorkspacePage = 'dashboard'
    if (tabWorkspace) {
      history.replaceState(null, '', location.pathname + location.search)
      await tabWorkspace.start(state.username, mode)
      return
    }
    if (libraryScreen?.classList.contains("active")) {
      await showWorkspacePage('dashboard', { pushState: false })
    }
  },
})

const libCompareToggleBtn   = $('lib-compare-toggle-btn')
const compareSelectBar      = $('compare-select-bar')
const compareSelectCount    = $('compare-select-count')
const compareSelectCancelBtn = $('compare-select-cancel-btn')
const compareSelectStartBtn = $('compare-select-start-btn')

// ── 단일 논문 대화 드로어 (AI Chats 목록에서 뷰어 없이 여는 우측 슬라이드 패널) ──

bindSlidingIndicator(document.querySelector('.settings-nav.modal-tabs'), { itemSelector: '.tab-btn', variant: 'pill' })

const docPreviewOverlay  = $('doc-preview-overlay')
const docPreviewClose    = $('doc-preview-close')
const docPreviewCoverImg = $('doc-preview-cover-img')
const docPreviewTitle    = $('doc-preview-title')
const docPreviewPages    = $('doc-preview-pages')
const docPreviewTags     = $('doc-preview-tags')
const docPreviewMeta     = $('doc-preview-meta')
const docPreviewOpenBtn  = $('doc-preview-open-btn')

// Google Drive Style Upload Popup references
const uploadPopup        = $('upload-popup')
const uploadPopupTitle   = $('upload-popup-title')
const uploadPopupMinimize = $('upload-popup-minimize')
const uploadPopupClose   = $('upload-popup-close')
const uploadPopupBody    = $('upload-popup-body')
const docTitle          = $('doc-title')
const viewerDocumentTypeChip = $("viewer-document-type-chip")
const docTitleEditBtn   = $('doc-title-edit-btn')
const pageInput         = $('page-input')
const pageTotal         = $('page-total')
const zoomInBtn         = $('zoom-in-btn')
const zoomOutBtn        = $('zoom-out-btn')
const zoomLabel         = $('zoom-level')
const syncScrollBtn     = $('sync-scroll-btn')
const exportBtn         = $('export-btn')
const memosHideAllBtn   = $('memos-hide-all-btn')
const translationScopeBtn = $('translation-scope-btn')
const retranslateBtn    = $('retranslate-btn')
const translateDocumentBtn = $('translate-document-btn')
const captureAreaBtn    = $('capture-area-btn')
const pinCaptureBtn = $('pin-capture-btn')
const cancelTransBtn    = $('cancel-trans-btn')
const resumeTransBtn    = $('resume-trans-btn')
// (viewer/chat pickers are now ProviderModelPicker instances – see below)
const backBtn           = $('back-btn')
const logoBtn           = $('logo-btn')
const viewerReadToggleBtn = $('viewer-read-toggle-btn')
const viewerScrollContainer = $('viewer-scroll-container')
let focusModeController = null
const progressMini          = $('translation-progress-mini')
const progressMiniBar       = $('progress-mini-bar')
const progressMiniText      = $('progress-mini-text')
const toast                 = $('toast')
const a11yLiveRegion        = $('a11y-live-region')
const toolbarKebabBtn       = $('toolbar-kebab-btn')
const toolbarKebabMenu      = $('toolbar-kebab-menu')
const viewerDocumentInfoBtn = $('viewer-document-info-btn')
const viewerDocumentInfoModal = $('viewer-document-info-modal')
const viewerDocumentInfoCloseBtn = $('viewer-document-info-close-btn')
const viewerDocumentInfoName = $('viewer-document-info-name')
const viewerDocumentInfoFilename = $('viewer-document-info-filename')

// AI Chat Sidebar DOM references
const chatToggleBtn      = $('chat-toggle-btn')
const chatSidebar        = $('chat-sidebar')
const chatResizer        = $('chat-resizer')
const chatCloseBtn       = $('chat-close-btn')
const floatingScrollNav  = $('floating-scroll-nav')
const outlineToggleBtn   = $('outline-toggle-btn')
const outlineSidebar     = $('outline-sidebar')
const outlineCloseBtn    = $('outline-close-btn')
const outlineContent     = $('outline-content')
const viewerPrimerBtn    = $('viewer-primer-btn')

// 읽기 전 브리핑(Reading Primer) 모달
const primerModal          = $('primer-modal')
const primerCloseBtn       = $('primer-close-btn')
const primerRegenerateBtn  = $('primer-regenerate-btn')
const primerLoading        = $('primer-loading')
const primerError          = $('primer-error')
const primerBody           = $('primer-body')
const primerAdaptiveSections = $('primer-adaptive-sections')
const primerTitle          = $('primer-title')
const primerEyebrow        = $('primer-eyebrow')
const primerHookSection    = $('primer-hook-section')
const primerHookText       = $('primer-hook-text')
const primerQuestionsSection = $('primer-questions-section')
const primerQuestions      = $('primer-questions')
const primerFigureSection  = $('primer-figure-section')
const primerFigureImg      = $('primer-figure-img')
const primerChecklistSection = $('primer-checklist-section')
const primerChecklist      = $('primer-checklist')
const primerTabsBar        = $('primer-tabs')
const primerLineageSection = $('primer-lineage-section')
const primerLineageText    = $('primer-lineage-text')
const primerFeynmanSection = $('primer-feynman-section')
const primerFeynmanText    = $('primer-feynman-text')
const primerExperimentSection = $('primer-experiment-section')
const primerExperimentFlow = $('primer-experiment-flow')
const primerGlossarySection = $('primer-glossary-section')
const primerGlossary       = $('primer-glossary')
const primerGraphSection   = $('primer-graph-section')
const primerGraph          = $('primer-graph')
const primerSkipBtn        = $('primer-skip-btn')
const primerContinueBtn    = $('primer-continue-btn')


// ── 설정 기본값 및 옵션 헬퍼 ──────────────────────────
function getActiveSettingsMode(documentMode = null) {
  if (documentMode) return normalizeSettingsMode(documentMode)
  if (state.sessionId) return normalizeSettingsMode(state.currentDocumentMode)
  return normalizeSettingsMode(document.body.dataset.workspaceMode)
}

function getTranslationOptions(documentMode = null) {
  const mode = getActiveSettingsMode(documentMode)
  return {
    targetLang: (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === mode && state.preferredTargetLanguage) || getModeSetting('targetLang', mode),
    style: getModeSetting('style', mode),
    ignoreMath: getModeSetting('ignoreMath', mode),
    ignoreTable: getModeSetting('ignoreTable', mode),
    ignoreRefs: getModeSetting('ignoreRefs', mode),
    sourceLang: state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === mode
      ? (state.sourceLanguage === "auto" ? state.detectedSourceLanguage : state.sourceLanguage)
      : (localStorage.getItem('easypaper_default_source_language') || 'auto')
  }
}

function getKeywordMode(documentMode = null) {
  return getModeSetting('keywordMode', getActiveSettingsMode(documentMode))
}

function getSummaryMode(documentMode = null) {
  return getModeSetting('summaryMode', getActiveSettingsMode(documentMode))
}

function getFigureExplanationMode(documentMode = null) {
  return getModeSetting('figureExplanationMode', getActiveSettingsMode(documentMode))
}

function applyModeViewerSettings(documentMode) {
  const mode = normalizeSettingsMode(documentMode)
  state.disableInsights = getModeSetting('disableInsights', mode)
  state.disableCitationOverlay = getModeSetting('disableCitationOverlay', mode)
  state.disableFigureOverlay = getModeSetting('disableFigureOverlay', mode)
  state.figureOverlayTrigger = getModeSetting('figureOverlayTrigger', mode)
  if (state.disableFigureOverlay) clearFigurePreviews()
  state.disablePrimer = getModeSetting('disablePrimer', mode)
  state.disableSuggestedQuestions = getModeSetting('disableSuggestedQuestions', mode)
  state.disableInteractiveChatWidgets = getModeSetting('disableInteractiveChatWidgets', mode)
  state.disableSandboxChatVisuals = getModeSetting('disableSandboxChatVisuals', mode)
  applyFocusModeSettings(mode)
}

function getActiveChatProviderName() {
  const pickerVal = settingChatPicker?.getValue?.() || chatSidebarPicker?.getValue?.()
  return String(pickerVal?.provider || '').trim().toLowerCase()
}

function isLocalSandboxWarningActive() {
  const pickerProvider = getActiveChatProviderName()
  if (pickerProvider === 'ollama' || pickerProvider === 'vllm') return true
  const engine = String(state.activeChatEngine || '').trim().toLowerCase()
  // vLLM maps chat_provider -> "openai" while exposing chat_engine === "vllm"
  if (pickerProvider === 'openai') {
    return engine === 'vllm'
  }
  if (!pickerProvider) {
    return engine === 'ollama' || engine === 'vllm' || Boolean(state.sandboxVisualLocalWarning)
  }
  return false
}

function updateActiveChatEngineFromProvider(provider) {
  const normalized = String(provider || '').trim().toLowerCase()
  state.activeChatEngine = normalized
  state.sandboxVisualLocalWarning = normalized === 'ollama' || normalized === 'vllm'
}

function getChatUiPreferences(modeOverride = null) {
  const mode = normalizeSettingsMode(modeOverride || state.currentDocumentMode || workspaceModeController?.getMode?.() || 'research')
  const enableUi = !getModeSetting('disableInteractiveChatWidgets', mode)
  const enableSandboxVisual = enableUi && !getModeSetting('disableSandboxChatVisuals', mode)
  return { enableUi, enableSandboxVisual }
}

function syncA2uiSettingsControls() {
  const widgetsEnabled = !getModeSetting('disableInteractiveChatWidgets', settingsTranslationModeContext)
  const sandboxEnabled = !getModeSetting('disableSandboxChatVisuals', settingsTranslationModeContext)
  const showLocalWarning = isLocalSandboxWarningActive()
  if (settingDisableA2uiWidgets) settingDisableA2uiWidgets.checked = widgetsEnabled
  if (settingDisableA2uiSandbox) {
    settingDisableA2uiSandbox.checked = sandboxEnabled
    settingDisableA2uiSandbox.disabled = !widgetsEnabled
  }
  if (settingA2uiSandboxOllamaNote) {
    settingA2uiSandboxOllamaNote.classList.toggle('hidden', !showLocalWarning)
  }
}

function dispatchA2uiLocalAction(action, surfaceContext = {}, triggerButton = null) {
  if (!action || typeof action !== 'object') return
  const surfaceKind = surfaceContext.surfaceKind || 'viewer'
  const fallbackDocId = surfaceContext.docId || (surfaceKind === 'viewer' ? state.sessionId : null)
  const targetDocId = action.doc_id || fallbackDocId

  if (action.name === 'jump_page') {
    const pageNum = Number(action.page_num)
    if (!Number.isInteger(pageNum) || pageNum < 1) return
    if (surfaceKind === 'viewer' && (!targetDocId || targetDocId === state.sessionId) && pageNum <= state.totalPages) {
      window.__easypaperDocument?.rememberReference()
      const sourceButton = viewerScrollContainer?.querySelector('.compact-reading-switch [data-side=source]')
      if (sourceButton?.offsetWidth) sourceButton.click()
      if (action.quote) locateTermInPdf(pageNum, action.quote, 1, null)
      else {
        clearLocatedPassage()
        scrollToPage(viewerScrollContainer, pageNum)
      }
      return
    }
    if (targetDocId) {
      const quoteSuffix = action.quote ? `&quote=${encodeURIComponent(String(action.quote).slice(0, 300))}&occurrence=1` : ''
      const hash = `#viewer?id=${encodeURIComponent(targetDocId)}&page=${encodeURIComponent(pageNum)}${quoteSuffix}`
      if (tabWorkspace) tabWorkspace.route(hash, { push: true })
      else location.hash = hash
    }
    return
  }

  if (action.name === 'open_document') {
    if (!targetDocId) return
    const pageSuffix = Number.isInteger(Number(action.page_num)) && Number(action.page_num) >= 1
      ? `&page=${encodeURIComponent(Number(action.page_num))}`
      : ''
    const hash = `#viewer?id=${encodeURIComponent(targetDocId)}${pageSuffix}`
    if (tabWorkspace) tabWorkspace.route(hash, { push: true })
    else location.hash = hash
    return
  }

  if (action.name === 'save_memo') {
    if (!targetDocId) return
    const pageNum = Math.max(1, Number(action.page_num) || (targetDocId === state.sessionId ? (state.currentPage || 1) : 1))
    const allMemosObj = loadMemos(targetDocId)
    const pageKey = `page_${pageNum}`
    const pageMemos = allMemosObj[pageKey] || []
    const titlePart = action.title ? `### ${action.title}\n` : ''
    const quotePart = action.quote ? `${String(action.quote).split('\n').map(l => `> ${l}`).join('\n')}\n\n` : ''
    const bodyPart = action.content && action.content !== action.quote ? String(action.content) : ''
    const memoContent = `${titlePart}${quotePart}${bodyPart}`.trim()
    if (!memoContent) return
    pageMemos.push({
      id: `memo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pageNum,
      sentenceIdx: 0,
      sentenceText: action.quote || action.title || '',
      content: memoContent,
      createdAt: new Date().toISOString(),
      x: 68,
      y: 12,
      source: 'chat-a2ui',
    })
    allMemosObj[pageKey] = pageMemos
    saveMemos(targetDocId, allMemosObj)
    if (targetDocId === state.sessionId && surfaceKind === 'viewer') {
      globalAnalyticsTracker.trackInteraction('memo', pageNum)
      renderPageMemos(pageNum)
    }
    if (triggerButton) {
      triggerButton.disabled = true
      triggerButton.textContent = t('chat:memo.createdAction')
    }
    showToast(
      targetDocId === state.sessionId
        ? t('chat:a2ui.memoSavedOpenViewer', { page: pageNum })
        : t('chat:a2ui.memoSaved'),
      'success',
    )
    return
  }

  if (action.name === 'copy_text' && action.text) {
    navigator.clipboard?.writeText(String(action.text))
      .then(() => showToast(t('chat:a2ui.copiedText'), 'success'))
      .catch(() => {})
    return
  }

  if (action.name === 'compare_docs' && Array.isArray(action.doc_ids) && action.doc_ids.length >= COMPARE_MIN_DOCS) {
    launchCompareByDocIds(action.doc_ids)
  }
}

function mountChatA2uiSurface(bubbleEl, uiSurface, surfaceContext = {}) {
  if (!bubbleEl || !uiSurface) return null
  const mode = normalizeSettingsMode(surfaceContext.mode || state.currentDocumentMode || workspaceModeController?.getMode?.() || 'research')
  const allowSandboxVisual = !getModeSetting('disableSandboxChatVisuals', mode)
  const allowedDocIds = Array.isArray(surfaceContext.allowedDocIds)
    ? new Set(surfaceContext.allowedDocIds.filter(Boolean))
    : (surfaceContext.docId ? new Set([surfaceContext.docId]) : new Set())
  const totalPagesByDoc = surfaceContext.totalPagesByDoc && typeof surfaceContext.totalPagesByDoc === 'object'
    ? surfaceContext.totalPagesByDoc
    : (surfaceContext.docId && surfaceContext.totalPages ? { [surfaceContext.docId]: Number(surfaceContext.totalPages) } : {})
  const rendered = mountOrUpdateA2uiHost(bubbleEl, uiSurface, {
    surfaceKind: surfaceContext.surfaceKind || 'viewer',
    formatMarkdown: (md) => formatChatHtml(md, surfaceContext.totalPages || 0),
    onRenderMath: (el) => applyKatexToElement(el),
    onLocalAction: (action, triggerBtn) => dispatchA2uiLocalAction(action, surfaceContext, triggerBtn),
    onAgentAction: surfaceContext.onAgentAction,
    resolveDocTitle: surfaceContext.resolveDocTitle,
    allowSandboxVisual,
    sandboxBridgeContext: {
      allowedDocIds,
      totalPagesByDoc,
      defaultDocId: surfaceContext.docId || null,
    },
    t,
  })
  if (rendered) applyKatexToElement(rendered)
  return rendered
}

function showInsightJobProgress(sessionId, kind, title) {
  const existing = document.querySelector(`[data-insight-job="${CSS.escape(sessionId)}:${CSS.escape(kind)}"]`)
  if (existing) return
  const modal = document.createElement('div')
  modal.className = 'insight-job-progress'
  modal.dataset.insightJob = `${sessionId}:${kind}`
  modal.setAttribute('role', 'status')
  modal.setAttribute('aria-live', 'polite')
  modal.innerHTML = `<strong>${escapeHtml(title)}</strong><span class="insight-job-progress-text">작업 준비 중…</span><div class="insight-job-progress-track"><i></i></div><div><button type="button" data-action="cancel">취소</button><button type="button" data-action="retry" class="hidden">실패 페이지 다시 시도</button><button type="button" data-action="close" class="hidden">닫기</button></div>`
  document.body.appendChild(modal)
  const text = modal.querySelector('.insight-job-progress-text')
  const bar = modal.querySelector('i')
  const cancel = modal.querySelector('[data-action="cancel"]')
  const retry = modal.querySelector('[data-action="retry"]')
  const close = modal.querySelector('[data-action="close"]')
  let stopped = false
  let currentTaskId = null
  async function poll() {
    if (stopped || !modal.isConnected) return
    try {
      const status = await getInsightJobStatusAPI(sessionId, kind)
      currentTaskId = status.task_id || currentTaskId
      const total = Math.max(1, status.eligible_pages || 0)
      const done = status.completed_pages || 0
      const pct = Math.min(100, Math.round((done / total) * 100))
      bar.style.width = `${pct}%`
      const retryLabel = status.status === 'retry_wait' && status.next_retry_at ? t('viewer:task.retryAt', { time: new Date(status.next_retry_at).toLocaleTimeString() }) : ''
      const errorLabel = status.last_error_code ? ` · ${status.last_error_code}` : ''
      text.textContent = `${done}/${status.eligible_pages || status.total_pages}페이지 · ${pct}%${status.failed_pages?.length ? ` · 실패 ${status.failed_pages.length}` : ''}${retryLabel}${errorLabel}`
      if (['completed', 'completed_with_errors', 'succeeded', 'partial_failed', 'failed', 'cancelled'].includes(status.status)) {
        stopped = true
        cancel.classList.add('hidden')
        close.classList.remove('hidden')
        retry.classList.toggle('hidden', !['completed_with_errors', 'partial_failed', 'failed'].includes(status.status))
        return
      }
    } catch (error) {
      text.textContent = error.message
    }
    setTimeout(poll, 1000)
  }
  cancel.addEventListener('click', async () => {
    cancel.disabled = true
    await cancelInsightJobAPI(sessionId, kind).catch(() => {})
    stopped = false
    poll()
  })
  retry.addEventListener('click', async () => {
    if (!currentTaskId) return
    retry.disabled = true
    try {
      await retryDocumentTaskAPI(currentTaskId)
      stopped = false
      retry.classList.add('hidden')
      cancel.disabled = false
      cancel.classList.remove('hidden')
      close.classList.add('hidden')
      poll()
    } catch (error) {
      text.textContent = error.message
    } finally {
      retry.disabled = false
    }
  })
  close.addEventListener('click', () => modal.remove())
  poll()
}

// 툴바 위치: 'top'(기본) / 'bottom' / 'left' / 'right'. body에 클래스로
// 반영하고, 나머지는 전부 CSS(.toolbar-pos-*)가 처리한다 - 위치별로
// .topbar/.panels/.outline-sidebar/.floating-scroll-nav 등의 레이아웃이
// 바뀐다.
const TOOLBAR_POSITIONS = ['top', 'bottom', 'left', 'right']
function getToolbarPosition() {
  const saved = localStorage.getItem('easypaper_toolbar_position')
  return TOOLBAR_POSITIONS.includes(saved) ? saved : 'top'
}
function applyToolbarPosition(pos) {
  TOOLBAR_POSITIONS.forEach(p => document.body.classList.remove(`toolbar-pos-${p}`))
  if (pos !== 'top') document.body.classList.add(`toolbar-pos-${pos}`)
}
applyToolbarPosition(getToolbarPosition())

const LONG_DOCUMENT_PAGE_THRESHOLD = 50

function getTranslationMode(documentMode = null) {
  return getModeSetting('translationMode', getActiveSettingsMode(documentMode))
}

function isLongDocument(totalPages = state.totalPages) {
  return Number(totalPages) >= LONG_DOCUMENT_PAGE_THRESHOLD
}

function getEffectiveTranslationMode(documentMode = state.currentDocumentMode, totalPages = state.totalPages) {
  const configuredMode = getTranslationMode(documentMode)
  return configuredMode === 'auto' && isLongDocument(totalPages) ? 'scroll' : configuredMode
}

function getTranslationPlaceholderHtml(pageNum) {
  if (getEffectiveTranslationMode() === 'pane') {
    return `<div class="manual-translation-prompt">
      <span>필요한 페이지만 직접 번역할 수 있습니다.</span>
      <button type="button" class="translate-page-btn ai-action-btn" data-page="${pageNum}">${icon('languages', 14, 'aria-hidden="true"')}이 페이지 번역하기</button>
    </div>`
  }
  if (getEffectiveTranslationMode() === 'auto') {
    return `<div class="trans-page-placeholder">${t('viewer:translation.startFromMenu')}</div>`
  }
  const message = isLongDocument()
    ? '페이지를 잠시 보고 있으면 자동으로 번역됩니다'
    : '스크롤하면 자동으로 번역됩니다'
  return `<div class="trans-page-placeholder">${message}</div>`
}

function syncModeSettings(documentMode) {
  settingsTranslationModeContext = normalizeSettingsMode(documentMode)
  const isGeneral = settingsTranslationModeContext === 'general'
  const options = getTranslationOptions(settingsTranslationModeContext)

  syncSelectValue(settingSourceLang, localStorage.getItem("easypaper_default_source_language") || "auto")
  syncSelectValue(settingTargetLang, options.targetLang)
  if (settingDefaultReadingMode) {
    syncSelectValue(settingDefaultReadingMode, state.defaultReadingMode || (localStorage.getItem('easypaper_default_reading_mode') === 'source_only' ? 'source_only' : 'bilingual'))
  }
  syncSelectValue(settingTransStyle, options.style)
  syncSelectValue(settingTranslationMode, getTranslationMode(settingsTranslationModeContext))
  syncSelectValue($('setting-easy-english-mode'), getModeSetting('easyEnglishMode', settingsTranslationModeContext))
  settingIgnoreMath.checked = options.ignoreMath
  settingIgnoreTable.checked = options.ignoreTable
  settingIgnoreRefs.checked = options.ignoreRefs
  settingAutoGenerateKeywords.checked = getKeywordMode(settingsTranslationModeContext) === 'auto'
  settingAutoGenerateSummaries.checked = getSummaryMode(settingsTranslationModeContext) === 'auto'
  if (settingAutoGenerateFigureExplanations) {
    settingAutoGenerateFigureExplanations.checked = getFigureExplanationMode(settingsTranslationModeContext) === 'auto'
  }
  settingDisableInsights.checked = !getModeSetting('disableInsights', settingsTranslationModeContext)
  settingDisableCitationOverlay.checked = !getModeSetting('disableCitationOverlay', settingsTranslationModeContext)
  settingDisableFigureOverlay.checked = !getModeSetting('disableFigureOverlay', settingsTranslationModeContext)
  if (settingFigureAutoExplain) {
    settingFigureAutoExplain.checked = getModeSetting('figureAutoExplain', settingsTranslationModeContext)
    settingFigureAutoExplain.disabled = !settingDisableFigureOverlay.checked
  }
  settingReferenceAutoAnalysis.checked = getModeSetting('referenceAutoAnalysis', settingsTranslationModeContext)
  syncSelectValue(settingFigureOverlayTrigger, getModeSetting('figureOverlayTrigger', settingsTranslationModeContext))
  settingFigureOverlayTrigger.disabled = !settingDisableFigureOverlay.checked
  settingDisablePrimer.checked = !getModeSetting('disablePrimer', settingsTranslationModeContext)
  settingDisableSuggestedQuestions.checked = !getModeSetting('disableSuggestedQuestions', settingsTranslationModeContext)
  syncA2uiSettingsControls()
  settingFocusMode.checked = getModeSetting('focusModeEnabled', settingsTranslationModeContext)
  settingFocusBlur.value = getModeSetting('focusBlurStrength', settingsTranslationModeContext)
  settingFocusDim.value = getModeSetting('focusDimOpacity', settingsTranslationModeContext)
  settingFocusScale.value = getModeSetting('focusScale', settingsTranslationModeContext)
  settingFocusHideOverlays.checked = getModeSetting('focusHideOverlays', settingsTranslationModeContext)
  syncFocusSettingsControls()
  updateAccentSettingsUI()

  settingsModeBadge.textContent = isGeneral ? '일반 문서 모드' : '연구 모드'
  settingsTranslationHeading.textContent = '번역'
  settingsAutomationTitle.textContent = t('settings:automationDocumentProcessing')
  settingsReadingToolsLabel.textContent = t('settings:viewerReadingTools')
  settingsKeywordsLabel.textContent = isGeneral ? '고급 어휘 자동 생성' : '키워드·단어 자동 생성'
  settingsKeywordsDescription.textContent = isGeneral
    ? '어려운 표현과 전문 용어를 페이지별로 정리합니다.'
    : '업로드 후 모든 페이지에 대해 백그라운드 생성합니다.'

  settingTransStyle.querySelector('option[value="academic"]').hidden = isGeneral
  settingTransStyle.querySelector('option[value="natural"]').hidden = !isGeneral
  document.querySelectorAll('[data-settings-mode-only="research"]').forEach(element => {
    element.classList.toggle('hidden', isGeneral)
  })
}

// ── 토스트 ────────────────────────────────────────
const toastController = createToastController({
  toastEl: toast,
  getDismissLabel: () => t('viewer:paper2codeToastDismiss') || 'Dismiss',
})
function showToast(msg, type = '') {
  toastController.showToast(msg, type)
}
function showActionToast(msg, options = {}) {
  toastController.showActionToast(msg, options)
}

// ── 우측 상단 백그라운드 작업 완료 알림 (3종 레이아웃 적응형) ──
const notificationCenter = !isDocumentRuntime
  ? createNotificationCenter({
      containerEl: $('bg-notifications'),
      getDismissLabel: () => t('common:notifications.dismiss') || 'Dismiss',
    })
  : null

if (notificationCenter && typeof window !== 'undefined') {
  window.__easypaperNotifications = notificationCenter
}

function getBackgroundVisibleContext() {
  const visibleTabs = tabWorkspace?.visibleTabs?.() || []
  const visibleDocIds = []
  const visiblePages = []
  if (visibleTabs.length) {
    for (const tab of visibleTabs) {
      if (tab.kind === 'document' && tab.target) visibleDocIds.push(tab.target)
      else if (tab.kind === 'page' && tab.target) visiblePages.push(tab.target)
    }
  } else {
    if (viewerScreen?.classList.contains('active') && state.sessionId) visibleDocIds.push(state.sessionId)
    if (libraryScreen?.classList.contains('active') && state.currentWorkspacePage) visiblePages.push(state.currentWorkspacePage)
  }
  let primerOpenDocId = null
  for (const docId of visibleDocIds) {
    try {
      const frame = document.querySelector(`iframe.workspace-document-frame[data-doc-id="${CSS.escape(docId)}"]`)
      const framePrimer = frame?.contentDocument?.getElementById('primer-modal')
      if (framePrimer && !framePrimer.classList.contains('hidden')) {
        primerOpenDocId = docId
        break
      }
    } catch {
      // Ignore inaccessible iframe
    }
  }
  if (!primerOpenDocId && primerModal && !primerModal.classList.contains('hidden') && state.sessionId) {
    primerOpenDocId = state.sessionId
  }
  const activeSettingsTab = settingsModal && !settingsModal.classList.contains('hidden')
    ? settingsModal.querySelector('.settings-nav .tab-btn.active')?.dataset?.tab
    : null
  return {
    visibleDocIds,
    visiblePages,
    primerOpenDocId,
    reparseModalOpen: Boolean(document.querySelector('.reparse-comparison-modal')),
    sideChat: aiPanel?.getVisibleConversation?.() || null,
    inlineChat: aiChatsPageModule?.getInlineChatVisibility?.() || null,
    paper2codeDocId: paper2codePageModule?.getPaper2CodeSelectedDocId?.() || null,
    whiteboardId: whiteboardPageModule?.getActiveWhiteboardId?.() || null,
    writingTool: writingPageModule?.getActiveWritingTool?.() || null,
    zoteroSettingsOpen: activeSettingsTab === 'tab-integrations',
  }
}

async function openReparsePreviewComparison(docId, previewId) {
  if (!docId || !previewId) return
  try {
    const [doc, preview] = await Promise.all([
      fetchLibraryDoc(docId).catch(() => ({ id: docId })),
      getReparsePreviewAPI(docId, previewId),
    ])
    if (preview?.status !== 'succeeded') {
      showToast(preview?.last_error_code || t('library:reparse.failed'), 'error')
      return
    }
    if (!await showReparseComparison(preview)) return
    const applied = await applyReparsePreviewAPI(docId, preview.id)
    libraryDetailDoc = {
      ...doc,
      content_revision: applied.content_revision,
      parser_engine: applied.parser_engine,
      parser_version: applied.parser_version,
      total_pages: applied.total_pages,
    }
    showToast(t('library:reparse.applied', { revision: applied.content_revision }), 'success')
    await renderLibrary()
  } catch (err) {
    showToast(err?.message || t('library:reparse.failed'), 'error')
  }
}

async function navigateFromBackgroundNotification(job) {
  if (!job) return
  const meta = job.meta || {}
  const docId = job.doc_id || meta.doc_id || null

  if (job.kind === 'chat') {
    const convId = meta.conversation_id || null
    const chatKind = meta.chat_kind || 'document'
    const targetId = meta.target || docId || ''
    const label = job.title || meta.conversation_title || targetId
    if (chatKind === 'document' && targetId) {
      openDocumentPage(targetId)
    } else if (chatKind === 'whiteboard' && (meta.board_id || targetId)) {
      const boardId = meta.board_id || targetId
      tabWorkspace?.route(`#whiteboard?board=${encodeURIComponent(boardId)}`, { push: true })
    } else if (chatKind === 'paper2code' && targetId) {
      tabWorkspace?.route(`#paper2code?doc=${encodeURIComponent(targetId)}`, { push: true })
    } else if (chatKind === 'graph') {
      tabWorkspace?.openPage('graph', { pushState: true })
    }
    if (aiPanel && targetId) {
      await aiPanel.open({
        target: { kind: chatKind, id: targetId, label },
        conversationId: convId || undefined,
        messageId: meta.answer_message_id ?? undefined,
      })
    } else if (convId) {
      tabWorkspace?.openPage('chats', { pushState: true })
    }
    return
  }

  if (job.kind === 'paper2code_generate' || job.kind === 'paper2code_full_example') {
    if (docId) {
      tabWorkspace?.route(`#paper2code?doc=${encodeURIComponent(docId)}`, { push: true })
      const mod = paper2codePageModule || await import('./pages/paper2codePage.js').catch(() => null)
      if (mod?.focusPaper2CodeTarget) {
        paper2codePageModule = mod
        await mod.focusPaper2CodeTarget(docId, job.kind === 'paper2code_full_example' ? 'full_example' : null)
      }
    } else {
      tabWorkspace?.openPage('paper2code', { pushState: true })
    }
    return
  }

  if (job.kind === 'whiteboard_auto_build' || job.kind === 'whiteboard_synthesize') {
    const boardId = meta.board_id || null
    if (boardId) tabWorkspace?.route(`#whiteboard?board=${encodeURIComponent(boardId)}`, { push: true })
    else tabWorkspace?.openPage('whiteboard', { pushState: true })
    return
  }

  if (job.kind === 'writing') {
    tabWorkspace?.openPage('writing', { pushState: true })
    const mod = writingPageModule || await import('./pages/writingPage.js').catch(() => null)
    if (mod) {
      writingPageModule = mod
      if (meta.tool) mod.openWritingTool?.(meta.tool, { jobId: job.id })
    }
    return
  }

  if (job.kind === 'reparse_preview') {
    if (docId && meta.preview_id) {
      await openReparsePreviewComparison(docId, meta.preview_id)
    } else {
      tabWorkspace?.openPage('library', { pushState: true })
    }
    return
  }

  if (job.kind === 'zotero_sync' || job.kind === 'zotero_local_import') {
    if (job.status === 'failed' || Number(meta.conflicts || 0) > 0) {
      void openSettingsCategory('tab-integrations')
    } else {
      tabWorkspace?.openPage('library', { pushState: true })
    }
    return
  }

  if (job.kind === 'primer' && docId) {
    openDocumentPage(docId)
    setTimeout(() => {
      try {
        const frame = document.querySelector(`iframe.workspace-document-frame[data-doc-id="${CSS.escape(docId)}"]`)
        frame?.contentDocument?.getElementById('viewer-primer-btn')?.click()
      } catch {
        // Ignore if viewer frame is still initializing
      }
    }, 450)
    return
  }

  if (docId) {
    openDocumentPage(docId, meta.page_num || null)
  } else {
    tabWorkspace?.openPage('library', { pushState: true })
  }
}

const backgroundTaskMonitor = !isDocumentRuntime && notificationCenter
  ? createBackgroundTaskMonitor({
      notificationCenter,
      getVisibleContext: getBackgroundVisibleContext,
      onNavigate: job => { void navigateFromBackgroundNotification(job) },
      onJobFinished: job => {
        document.dispatchEvent(new CustomEvent('easypaper:background-job-finished', { detail: job }))
        if (job.kind === 'chat' && job.meta?.conversation_id) {
          document.dispatchEvent(new CustomEvent('easypaper:conversation-updated', {
            detail: { id: job.meta.conversation_id, from: 'background-monitor' },
          }))
        }
        if (['translate', 'parse', 'web_import', 'zotero_sync', 'zotero_local_import'].includes(job.kind)) {
          invalidateLibraryGetCache()
          const visible = getBackgroundVisibleContext()
          if (visible.visiblePages.includes('library')) {
            void renderLibrary()
          }
        }
      },
    })
  : null

window.addEventListener('lab-account-cleared', () => {
  backgroundTaskMonitor?.stop({ clearHistory: true })
})

// ── AI 상태 확인 ──────────────────────────────────
async function checkAIStatus() {
  // 메인 업로드 화면이 제거되어 상태 표시를 생략합니다.
  return
}

// ── 화면 전환 ─────────────────────────────────────
function showLogin() {
  pauseReadingHeartbeat()
  backgroundTaskMonitor?.stop({ clearHistory: true })
  tabWorkspace?.hide()
  aiPanel?.reset()
  aiChatsPageModule?.resetAiChatsPage()
  notesPageModule?.resetNotesPage()
  invalidateLibraryGetCache() // the next account must not see this one's papers
  state.username = null
  notifyWorkspace('auth-expired')
  stopLibraryPolling()
  if (settingsModal && (!settingsModal.classList.contains('hidden') || settingsModal.classList.contains('is-visible'))) {
    clearParserInlineProgress()
    closeOverlayModal(settingsModal)
  }
  viewerScreen.classList.remove('active')
  libraryScreen.classList.remove('active')
  loginScreen.classList.add('active')
  // 글로벌 테마 토글 표시, 로그아웃 및 설정 버튼 숨김
  const globalToggle = $('global-theme-toggle')
  if (globalToggle) globalToggle.classList.remove('hidden')
  globalLogoutBtn.classList.add('hidden')
  globalSettingsBtn.classList.add('hidden')
}
function showViewer() {
  stopLibraryPolling()
  loginScreen.classList.remove('active')
  libraryScreen.classList.remove('active')
  chatSidebar?.classList.add('hidden')
  chatResizer?.classList.add('hidden')
  chatToggleBtn?.classList.remove('active')
  viewerScreen.classList.add('active')
  // 글로벌 테마 토글 숨김 (뷰어 상단바 테마 버튼 사용)
  const globalToggle = $('global-theme-toggle')
  if (globalToggle) globalToggle.classList.add('hidden')
}

function resetState() {
  resetImageWindow()
  clearPinnedCaptures()
  clearFigurePreviews()
  focusModeController?.clear()
  state.articleViewer?.destroy?.()
  state.articleViewer = null
  globalAnalyticsTracker.stopSession()
  // 폴링 중단
  if (state.pollingTimer) { clearInterval(state.pollingTimer); state.pollingTimer = null }
  easyEnglishController?.reset()
  Object.assign(state, {
    sessionId: null, filename: null, title: null, totalPages: 0, currentPage: 1,
    currentContentKind: 'pdf',
    readingModeOverride: null, effectiveReadingMode: 'bilingual', companionTabOpen: null,
    zoom: 1.5, translationCache: {}, translationWarnings: {}, translationSentences: {}, translatingPages: new Set(), translatedPages: new Set(), pollingTimer: null,
    activeHighlightColor: '#eab308', activeUnderlineColor: '#ef4444', isCropMode: false, documentImages: [], documentHasFigureExplanations: false, referenceMap: {},
    citationStyle: null, referencesStartPage: null
  })
  applyReadingModeLayout()
  if (typeof toggleCropMode === 'function') toggleCropMode(false)
  viewerScrollContainer.innerHTML = ''
  if (uploadPopup) uploadPopup.classList.add('hidden')
  progressMini.classList.add('hidden')

  if (chatSidebar) chatSidebar.classList.add('hidden')
  if (chatResizer) chatResizer.classList.add('hidden')
  if (chatToggleBtn) chatToggleBtn.classList.remove('active')
  hideOutlineSidebar()
}

// ── 드래그 앤 드롭 ────────────────────────────────
// libraryScreen에 직접 드래그 앤 드롭 이벤트 바인딩
if (libraryScreen) {
  const isWorkspaceTabDrag = (e) => Boolean(e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('text/x-easypaper-tab'))
  libraryScreen.addEventListener('dragover', (e) => {
    if (isWorkspaceTabDrag(e)) return
    e.preventDefault(); libraryScreen.classList.add('drag-over')
  })
  libraryScreen.addEventListener('dragleave', (e) => {
    if (isWorkspaceTabDrag(e)) return
    libraryScreen.classList.remove('drag-over')
  })
  libraryScreen.addEventListener('drop', (e) => {
    if (isWorkspaceTabDrag(e)) return
    libraryScreen.classList.remove('drag-over')
    if (e.defaultPrevented) return // a folder under the pointer already took this drop
    e.preventDefault()
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      beginClassifiedUpload(e.dataTransfer.files, activeLibraryFolderId)
    }
  })
}
fileInput.addEventListener('change', (e) => {
  if (e.target.files && e.target.files.length > 0) {
    const targetFolderId = state.currentWorkspacePage === 'library' ? activeLibraryFolderId : null
    beginClassifiedUpload(e.target.files, targetFolderId)
  }
})

// Resolves with the confirmed type, or null when the user postpones it. Postponing is only
// offered in the shell: a document tab cannot load its document without a confirmed type.
async function requireClassificationConfirmation(docId, docName = '') {
  let modal = document.getElementById('classification-confirmation-modal')
  if (!modal) {
    modal = document.createElement('div')
    modal.id = 'classification-confirmation-modal'
    modal.className = 'modal-overlay hidden'
    modal.setAttribute('aria-labelledby', 'classification-confirmation-title')
    modal.innerHTML = classificationModalMarkup()
    document.body.appendChild(modal)
  }
  const title = modal.querySelector('#classification-confirmation-title')
  const status = modal.querySelector('.classification-status')
  const reason = modal.querySelector('.classification-reason')
  const optionsRoot = modal.querySelector('.classification-options')
  const confirm = modal.querySelector('.confirm-btn')
  const later = modal.querySelector('.cancel-btn')
  title.textContent = [t('common:classification.title'), docName].filter(Boolean).join(' · ')
  confirm.textContent = t('common:classification.confirm')
  later.textContent = t('common:classification.later')
  later.classList.toggle('hidden', isDocumentRuntime)
  later.disabled = false
  status.textContent = t('common:classification.pending')
  reason.textContent = ''; optionsRoot.replaceChildren(); confirm.disabled = true
  // The workspace's opaque loading overlay covers this frame until a gate modal is announced.
  notifyWorkspace('gate-modal', { open: true })
  openOverlayModal(modal)

  return new Promise((resolve, reject) => {
    let stopped = false
    let selected = null
    const finish = (settle, value) => {
      // The modal is shared, so a late response must not touch the next document's dialog.
      if (stopped) return
      stopped = true
      closeOverlayModal(modal)
      notifyWorkspace('gate-modal', { open: false })
      settle(value)
    }
    const close = value => finish(resolve, value)
    const render = payload => {
      status.textContent = payload.status === 'failed'
        ? t('common:classification.failed')
        : t('common:classification.recommended')
      reason.textContent = payload.recommendation?.reason || (payload.error ? t('common:classification.manual') : '')
      selected = recommendedClassification(payload)
      optionsRoot.replaceChildren()
      payload.types.forEach(type => {
        const label = document.createElement('label')
        label.className = 'document-type-option'
        const input = document.createElement('input')
        input.type = 'radio'; input.name = 'confirmed-document-type'; input.value = type.value
        input.checked = type.mode === selected.document_mode && type.value === selected.document_type
        input.addEventListener('change', () => { selected = { document_mode: type.mode, document_type: type.value }; confirm.disabled = false })
        const copy = document.createElement('span')
        copy.innerHTML = `<strong>${escapeHtml(type.label)}</strong><small>${escapeHtml(type.description || '')}</small>`
        label.append(input, copy); optionsRoot.appendChild(label)
      })
      confirm.disabled = !selected
    }
    const poll = async () => {
      try {
        while (!stopped) {
          const payload = await getDocumentClassificationAPI(docId)
          if (stopped) return
          if (payload.status === 'confirmed') { close(payload.current); return }
          if (payload.status !== 'pending') { render(payload); return }
          await new Promise(done => setTimeout(done, 700))
        }
      } catch (error) { finish(reject, error) }
    }
    confirm.onclick = async () => {
      if (!selected) return
      confirm.disabled = later.disabled = true
      try { close(await confirmDocumentClassificationAPI(docId, selected)) }
      catch (error) { confirm.disabled = later.disabled = false; showToast(error.message, 'error') }
    }
    later.onclick = () => close(null)
    poll()
  })
}

// The library lists one workspace mode at a time, so documents added to the other mode are
// not on screen. Say where they are instead of switching the workspace under the user.
function announceOtherModeDocuments(documentModes) {
  const other = workspaceModeController.getMode() === 'general' ? 'research' : 'general'
  const count = documentModes.filter(mode => mode === other).length
  if (!count) return
  showActionToast(other === 'general' ? t('library:otherMode.general', { count }) : t('library:otherMode.research', { count }), {
    type: 'success',
    actionLabel: t('library:otherMode.open'),
    onAction: async () => {
      await workspaceModeController.setMode(other)
      await showLibraryScreen(true, 'library')
    },
  })
}

// ── 파일 처리 ─────────────────────────────────────
async function beginClassifiedUpload(files, targetFolderId = null) {
  const pdfFiles = Array.from(files).filter(file => file.name.toLowerCase().endsWith('.pdf'))
  if (pdfFiles.length === 0) {
    fileInput.value = ''
    showToast('PDF 파일만 업로드 가능합니다', 'error')
    return
  }
  const selected = await workspaceModeController.chooseUploadClassifications(pdfFiles)
  if (!selected) { fileInput.value = ''; return }
  await handleFiles(selected, targetFolderId)
}

function createUploadPopupRow(file) {
  const row = document.createElement('div')
  row.className = 'upload-item-row'
  row.innerHTML = `
    <div class="upload-item-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg></div>
    <div class="upload-item-info">
      <div class="upload-item-name"></div>
      <div class="upload-item-status">준비 중…</div>
      <div class="upload-item-progress-container"><div class="upload-item-progress-bar-wrap"><div class="upload-item-progress-bar"></div></div></div>
    </div>
    <div class="upload-item-circle-progress"><div class="spinner" style="width:15px;height:15px"></div><span class="upload-success-icon hidden" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span><span class="upload-error-icon hidden" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg></span></div>`
  row.querySelector('.upload-item-name').textContent = file.name
  return {
    element: row,
    status: row.querySelector('.upload-item-status'),
    bar: row.querySelector('.upload-item-progress-bar'),
    spinner: row.querySelector('.spinner'),
    success: row.querySelector('.upload-success-icon'),
    error: row.querySelector('.upload-error-icon'),
  }
}

async function handleFiles(uploadItems, targetFolderId = null) {
  const isLibraryActive = libraryScreen.classList.contains('active')
  uploadPopup.classList.remove('hidden', 'minimized')
  if (uploadPopupMinimize) uploadPopupMinimize.setAttribute('aria-expanded', 'true')
  uploadPopupBody.replaceChildren()

  const rows = uploadItems.map(({ file }) => {
    const row = createUploadPopupRow(file)
    uploadPopupBody.appendChild(row.element)
    return row
  })
  uploadPopupTitle.textContent = `파일 업로드 중 (0/${uploadItems.length})`

  let completedCount = 0
  const uploadResults = await Promise.all(uploadItems.map(async (item, index) => {
    const { file, classification } = item
    const row = rows[index]
    const rememberedTypeOptions = loadDocumentTypeOptions()[classification.documentType] || {}
    try {
      const result = await uploadPDF(file, {
        ...getTranslationOptions(classification.documentMode),
        ...rememberedTypeOptions,
        translationMode: getTranslationMode(classification.documentMode),
        keywordMode: getKeywordMode(classification.documentMode),
        summaryMode: getSummaryMode(classification.documentMode),
        figureExplanationMode: getFigureExplanationMode(classification.documentMode),
        documentMode: classification.documentMode,
        documentType: classification.documentType,
        classificationMethod: classification.classificationMethod,
      }, (pct, phase) => {
        row.bar.style.width = `${pct}%`
        row.status.textContent = phase === 'verifying'
          ? t('common:legacy.ui.0801')
          : (pct >= 100 || phase === 'processing' ? '분석 및 저장 중…' : `업로드 중… ${pct}%`)
      })
      if (targetFolderId) {
        try {
          await moveLibraryDocuments([result.session_id], targetFolderId)
        } catch {
          showToast(t('common:legacy.ui.0751'), 'warning')
        }
      }
      row.bar.style.width = '100%'
      row.status.textContent = '업로드 완료'
      row.spinner.classList.add('hidden')
      row.success.classList.remove('hidden')
      return { ...item, result, rememberedTypeOptions }
    } catch (error) {
      showToast(`"${file.name}" 업로드 실패: ${error.message}`, 'error')
      row.status.textContent = '업로드 실패'
      row.spinner.classList.add('hidden')
      row.error.classList.remove('hidden')
      return null
    } finally {
      completedCount++
      uploadPopupTitle.textContent = `파일 업로드 중 (${completedCount}/${uploadItems.length})`
    }
  }))

  const successes = uploadResults.filter(Boolean)
  fileInput.value = ''

  for (const uploaded of successes) {
    const { classification, result, rememberedTypeOptions } = uploaded
    let confirmedClassification = { document_mode: classification.documentMode, document_type: classification.documentType }
    if (classification.classificationMethod === 'ai') {
      try {
        confirmedClassification = await requireClassificationConfirmation(result.session_id, uploaded.file.name)
      } catch (error) {
        showToast(error.message, 'error')
        confirmedClassification = null
      }
      // Still pending: opening the document asks for the type again.
      if (!confirmedClassification) continue
    }
    result.document_mode = confirmedClassification.document_mode
    result.document_type = confirmedClassification.document_type
    result.classification_status = 'confirmed'
    const title = result.metadata?.title || result.filename
    if (isLongDocument(result.total_pages) && getTranslationMode(result.document_mode) === 'auto') {
      showToast('50페이지 이상 문서는 전체 자동 번역 대신 보는 페이지부터 번역됩니다.', 'info')
    }
    if (result.document_mode === 'general' && getKeywordMode(result.document_mode) === 'auto' && result.total_pages > 20) {
      const languageOptions = getTranslationOptions(result.document_mode)
      try {
        const estimate = await estimateInsightJobAPI(result.session_id, 'keywords', languageOptions.targetLang, languageOptions.sourceLang)
        const confirmed = await showCustomConfirm(
          `빈 페이지와 기존 캐시를 제외하고 최대 ${estimate.estimated_calls}회의 AI 호출이 예상됩니다. 전체 고급 어휘 생성을 시작할까요?`,
          { title: '장문 어휘 생성', confirmText: '생성 시작', danger: false },
        )
        if (confirmed) {
          await startInsightJobAPI(result.session_id, 'keywords', languageOptions.targetLang, languageOptions.sourceLang, true)
          showInsightJobProgress(result.session_id, 'keywords', `${title} · 고급 어휘`)
        }
      } catch (error) {
        // The upload itself is done: the remaining documents and the library still have to be updated.
        showToast(error.message, 'error')
      }
    }
    saveDocumentTypeOptions(result.document_type, { ...rememberedTypeOptions, ...getTranslationOptions(result.document_mode) })
  }
  if (successes.length) {
    patchWorkspaceSettingsAPI({ document_type_options: loadDocumentTypeOptions() }).catch(() => {
      showToast('문서 종류별 옵션을 서버에 저장하지 못했습니다.', 'warning')
    })
  }
  if (successes.length) invalidateLibraryGetCache()
  if (isLibraryActive && successes.length) await renderLibrary()

  if (successes.length > 0) {
    uploadPopupTitle.textContent = `업로드 완료 (${successes.length}/${uploadItems.length})`
    showToast(`${successes.length}개의 문서가 라이브러리에 추가되었습니다`, 'success')
    if (successes.length === uploadItems.length) setTimeout(() => uploadPopup.classList.add('hidden'), 1500)

    if (tabWorkspace) {
      tabWorkspace.invalidate()
      for (const { classification, result } of successes) {
        if (classification.classificationMethod !== 'ai') await tabWorkspace.openDocument({ ...result, id: result.session_id })
      }
      announceOtherModeDocuments(successes.filter(item => item.classification.classificationMethod === 'ai').map(item => item.result.document_mode))
      return
    }
    if (!isLibraryActive && uploadItems.length === 1 && successes.length === 1) {
      const { result } = successes[0]
      const title = result.metadata?.title || result.filename
      state.articleViewer?.destroy?.()
      state.articleViewer = null
      state.currentContentKind = 'pdf'
      state.sessionId = result.session_id
      state.sourceLanguage = result.source_language || 'auto'
      state.detectedSourceLanguage = result.detected_source_language || 'und'
      state.preferredTargetLanguage = result.preferred_target_language || null
      state.currentDocumentMode = result.document_mode || 'research'
      state.readingModeOverride = result.reading_mode_override ?? result.metadata?.reading_mode ?? null
      state.companionTabOpen = null
      state.effectiveReadingMode = computeEffectiveReadingMode(result.effective_reading_mode)
      state.easyEnglishRevision = result.content_revision || 1
      state.currentDocId = result.session_id
      applyReadingModeLayout()
      resetImageWindow()
      loadDocumentImages(result.session_id, 1)
      state.filename = result.filename
      state.totalPages = result.total_pages
      state.title = title
      history.pushState({ screen: 'viewer', docId: result.session_id }, '', `#viewer?id=${result.session_id}`)
      await loadPDF(`/api/pdf-file/${result.session_id}`)
      docTitle.textContent = title
      docTitle.title = result.filename
      pageTotal.textContent = `/ ${result.total_pages}`
      pageInput.max = result.total_pages
      pageInput.value = 1
      showViewer()
      await initScrollViewer()
      hideOutlineSidebar()
      await loadPDFOutline()
    } else if (!isLibraryActive) {
      await showLibraryScreen()
    }
  } else {
    uploadPopupTitle.textContent = '업로드 실패'
  }
}

// ── 스크롤 뷰어 초기화 ────────────────────────────
// ── 페이지 쌍 생성 ────────────────────────────────
function createPagePair(pageNum) {
  const pair = document.createElement('div')
  pair.className = 'page-pair'
  pair.dataset.page = pageNum

  // 좌측: PDF wrapper
  const pdfWrapper = document.createElement('div')
  pdfWrapper.className = 'pdf-page-wrapper'
  pdfWrapper.dataset.page = pageNum
  const dimensions = getPDFPageDimensions(pageNum)
  const initialHeight = dimensions.height * state.zoom
  pdfWrapper.style.minHeight = `${initialHeight}px`

  const pdfInner = document.createElement('div')
  pdfInner.className = 'pdf-page-inner'
  pdfInner.dataset.page = pageNum
  pdfInner.style.width = dimensions.width * state.zoom + 'px'
  pdfInner.style.height = initialHeight + 'px'
  pdfWrapper.appendChild(pdfInner)

  // 우측: 번역 블록
  const panel = document.createElement('div')
  panel.className = 'trans-page-block'
  panel.style.height = initialHeight + 'px'
  pair.append(pdfWrapper, panel)
  return pair
}

function createPageMemoToolbar(pageNum, hasMemos) {
  const memoToolbar = document.createElement('div')
  memoToolbar.className = 'page-memo-toolbar'
  memoToolbar.setAttribute('role', 'group')
  memoToolbar.setAttribute('aria-label', t('viewer:memoAlignment.pageAll'))
  const memoLabel = document.createElement('span')
  memoLabel.textContent = t('viewer:memoAlignment.pageAll')
  memoToolbar.append(memoLabel)
  for (const side of ['left', 'right']) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.pageMemoAlign = side
    button.className = 'floating-memo-align-btn'
    button.innerHTML = icon('panelLeft', 13, 'aria-hidden="true"')
    button.title = side === 'left' ? t('viewer:memoAlignment.pageLeft') : t('viewer:memoAlignment.pageRight')
    button.setAttribute('aria-label', button.title)
    button.disabled = !hasMemos
    button.addEventListener('click', event => {
      event.stopPropagation()
      const allMemos = loadMemos(state.sessionId)
      const pageMemos = allMemos[`page_${pageNum}`] || []
      if (!pageMemos.length) return
      for (const memo of pageMemos) memo.alignment = side
      saveMemos(state.sessionId, allMemos)
      renderPageMemos(pageNum)
    })
    memoToolbar.append(button)
  }
  return memoToolbar
}

const mountedPageTools = new Set()
let memoPageIndex = null
document.addEventListener('easypaper:resources-changed', () => { memoPageIndex = null })
window.addEventListener('storage', event => {
  if (!event.key || event.key === 'easypaper_memos_' + state.sessionId) memoPageIndex = null
})

function updatePageTools(first, last) {
  const start = Math.max(1, first - 1)
  const end = Math.min(state.totalPages, last + 1)
  const selection = window.getSelection()
  for (const page of mountedPageTools) {
    if (page >= start && page <= end) continue
    const pair = pagePairByNum.get(page)
    const panel = pair.querySelector('.trans-page-block')
    if (pair.contains(document.activeElement) || state.translatingPages.has(page) ||
        !panel.querySelector('[data-tab="translation"].active') ||
        (selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(pair))) continue
    panel._tabIndicator?.destroy()
    const shell = document.createElement('div')
    shell.className = 'trans-page-block'
    shell.style.height = panel.style.height
    panel.replaceWith(shell)
    pair.querySelector('.page-memo-toolbar')?.remove()
    mountedPageTools.delete(page)
  }
  for (let page = start; page <= end; page++) {
    const pair = pagePairByNum.get(page)
    if (!pair || mountedPageTools.has(page)) continue
    memoPageIndex ??= loadMemos(state.sessionId)
    const shell = pair.querySelector('.trans-page-block')
    const panel = createTransBlock(page)
    panel.style.height = shell.style.height
    shell.replaceWith(panel)
    pair.prepend(createPageMemoToolbar(page, Boolean(memoPageIndex['page_' + page]?.length)))
    mountedPageTools.add(page)
    const cached = state.translationCache[page]
    if (cached && cached !== '__fetching__') renderTransContent(page, cached, true)
  }
}

const visibleTranslationTimers = new Map()
const pageTranslationAborts = new Map()
let translationRevision = 0
let translationResetSession = null

function syncTranslationActions() {
  const auto = getTranslationMode() === 'auto'
  translateDocumentBtn?.classList.toggle('hidden', !auto)
  translationScopeBtn?.classList.toggle('hidden', !auto)
  if (!auto) resumeTransBtn.classList.add('hidden')
  for (let page = 1; page <= state.totalPages; page++) {
    if (state.translatedPages.has(page) || state.translatingPages.has(page)) continue
    const content = $(`trans-content-${page}`)
    if (content) content.innerHTML = getTranslationPlaceholderHtml(page)
  }
}

function resumeVisibleTranslation() {
  easyEnglishController?.schedule()
  if (state.effectiveReadingMode === 'source_only') return
  if (getEffectiveTranslationMode() === 'scroll') scheduleVisiblePageTranslation(state.currentPage)
}

function scheduleVisiblePageTranslation(pageNum) {
  if (state.effectiveReadingMode === 'source_only') return
  if (getEffectiveTranslationMode() !== 'scroll' || translationResetSession === state.sessionId) return
  const previousTimer = visibleTranslationTimers.get(pageNum)
  if (previousTimer) clearTimeout(previousTimer)

  if (!isLongDocument()) {
    translatePage(pageNum)
    return
  }

  const sessionId = state.sessionId
  const timer = setTimeout(() => {
    visibleTranslationTimers.delete(pageNum)
    if (state.sessionId !== sessionId || state.translatedPages.has(pageNum) || getEffectiveTranslationMode() !== 'scroll' || translationResetSession === sessionId) return

    const pagePair = viewerScrollContainer.querySelector(`.page-pair[data-page="${pageNum}"]`)
    if (!pagePair) return
    const pageRect = pagePair.getBoundingClientRect()
    const viewportRect = viewerScrollContainer.getBoundingClientRect()
    const visibleHeight = Math.max(0, Math.min(pageRect.bottom, viewportRect.bottom) - Math.max(pageRect.top, viewportRect.top))
    const visibilityRatio = visibleHeight / Math.max(1, Math.min(pageRect.height, viewportRect.height))
    if (visibilityRatio >= 0.5) translatePage(pageNum)
  }, 800)
  visibleTranslationTimers.set(pageNum, timer)
}

// ── 스크롤 뷰어 초기화 ────────────────────────────
let scrollViewerGeneration = 0
const pagePairByNum = new Map()
const pageWrapperByNum = new Map()

function getCachedPageWrapper(pageNum) {
  const cached = pageWrapperByNum.get(Number(pageNum))
  if (cached && cached.isConnected) return cached
  const found = viewerScrollContainer?.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`) || null
  if (found) pageWrapperByNum.set(Number(pageNum), found)
  return found
}

// Keep the same page pair and its PDF text map mounted while switching sides.
function installCompactReadingSwitch() {
  const controls = document.createElement('div')
  controls.className = 'compact-reading-switch'
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', t('viewer:readingPane.label'))
  const scroll = viewerScrollContainer
  function selectPane(side) {
    scroll.dataset.readingPane = side
    for (const button of controls.children) {
      button.setAttribute('aria-pressed', String(button.dataset.side === side))
    }
  }
  for (const side of ['source', 'translation']) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.side = side
    button.textContent = side === 'source' ? t('viewer:readingPane.source') : t('viewer:readingPane.translation')
    button.addEventListener('click', event => {
      event.stopPropagation()
      if (scroll.dataset.readingPane === side) return
      const pair = pagePairByNum.get(state.currentPage)
      const top = pair?.getBoundingClientRect().top
      if (side === 'translation' && isTransPaneCollapsed) pair?.querySelector('.trans-collapse-btn')?.click()
      selectPane(side)
      scroll.scrollLeft = 0
      if (!pair) return
      const selected = pair.querySelector('.active-mapped-sentence')
      if (selected) {
        const page = Number(pair.dataset.page)
        const matched = mappedSentenceRange(state.pdfPageSentences?.[page] || [], Number(selected.dataset.sentenceIdx))
        if (matched) applyActiveHighlight(page, matched)
        const target = side === 'translation' ? selected : pair.querySelector('.sentence-active-box')
        if (target) { target.scrollIntoView({ block: 'center', inline: 'nearest' }); return }
      }
      scroll.scrollTop += pair.getBoundingClientRect().top - top
    })
    controls.append(button)
  }
  scroll.prepend(controls)
  selectPane('source')
}

async function initScrollViewer() {
  easyEnglishController?.reset()
  viewerScrollContainer.innerHTML = ''
  installCompactReadingSwitch()
  mountedPageTools.clear()
  memoPageIndex = null
  pagePairByNum.clear()
  pageWrapperByNum.clear()
  visibleTranslationTimers.forEach(timer => clearTimeout(timer))
  visibleTranslationTimers.clear()

  if (state.sessionId) {
    readingTimeActivityTracker.reset('reading')
    tickReadingHeartbeat()
    globalAnalyticsTracker.startSession(state.sessionId, state.totalPages || 0)
  }

  if (!viewerScrollContainer.dataset.analyticsListenersAttached) {
    viewerScrollContainer.dataset.analyticsListenersAttached = 'true'

    let analyticsScrollFrame = null
    viewerScrollContainer.addEventListener('scroll', () => {
      if (analyticsScrollFrame !== null) return
      analyticsScrollFrame = requestAnimationFrame(() => {
        analyticsScrollFrame = null
        if (state.currentPage) {
          const curPageEl = getCachedPageWrapper(state.currentPage)
          globalAnalyticsTracker.trackScroll(state.currentPage, curPageEl, viewerScrollContainer, true, false)
        }
      })
    }, { passive: true })

    let lastAnalyticsScrollInteractionAt = 0
    const trackUserScrollInteraction = () => {
      const now = Date.now()
      if (now - lastAnalyticsScrollInteractionAt < 1000 || !state.currentPage) return
      lastAnalyticsScrollInteractionAt = now
      globalAnalyticsTracker.trackInteraction('scroll', state.currentPage)
    }
    viewerScrollContainer.addEventListener('wheel', trackUserScrollInteraction, { passive: true })
    viewerScrollContainer.addEventListener('touchmove', trackUserScrollInteraction, { passive: true })

    viewerScrollContainer.addEventListener('mouseup', () => {
      const sel = window.getSelection()
      if (sel && sel.toString().trim().length > 0) {
        globalAnalyticsTracker.trackInteraction('selection', state.currentPage)
      }
    })
  }

  // Build off-document in bounded batches so textbook-sized files do not
  // monopolize the main thread. A superseding open must not append stale pages.
  const sessionId = state.sessionId
  const generation = ++scrollViewerGeneration
  const totalPages = state.totalPages
  const batchSize = totalPages > 64 ? 48 : 16
  for (let start = 1; start <= totalPages; start += batchSize) {
    if (generation !== scrollViewerGeneration || state.sessionId !== sessionId) return
    const fragment = document.createDocumentFragment()
    for (let i = start; i < Math.min(start + batchSize, totalPages + 1); i++) {
      const pairEl = createPagePair(i)
      pagePairByNum.set(i, pairEl)
      const wrapperEl = pairEl.querySelector('.pdf-page-wrapper')
      if (wrapperEl) pageWrapperByNum.set(i, wrapperEl)
      fragment.appendChild(pairEl)
    }
    viewerScrollContainer.appendChild(fragment)
    if (start + batchSize <= totalPages) await new Promise(resolve => setTimeout(resolve, 0))
  }
  if (generation !== scrollViewerGeneration || state.sessionId !== sessionId) return

  updatePageTools(state.currentPage || 1, state.currentPage || 1)

  // In document workspace tabs, pre-calculate the initial fit-to-width zoom BEFORE
  // calling renderScrollView() the first time, so the document renders once at its
  // final size instead of visibly painting at zoom=1.5 and immediately re-rendering.
  if (isDocumentRuntime && viewerScrollContainer.clientWidth > 0) {
    try {
      const pageWidth = await getPDFPageWidth(state.currentPage || 1)
      if (generation !== scrollViewerGeneration || state.sessionId !== sessionId) return
      if (pageWidth > 0) {
        const scrollStyle = getComputedStyle(viewerScrollContainer)
        const pair = viewerScrollContainer.querySelector('.page-pair')
        const pairStyle = pair ? getComputedStyle(pair) : null
        const translation = pair?.querySelector('.trans-page-block')
        const parallel = translation && !document.body.classList.contains('collapse-translation') && getComputedStyle(translation).display !== 'none' && pairStyle?.flexDirection !== 'column'
        const horizontal = style => style ? ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0) : 0
        const gap = parseFloat(pairStyle?.columnGap) || 18
        const available = viewerScrollContainer.clientWidth - horizontal(scrollStyle) - horizontal(pairStyle) - 6 - (parallel ? gap : 0)
        const fitZoom = Math.max(0.5, Math.min(3, available / (pageWidth * (parallel ? 2 : 1))))
        if (Number.isFinite(fitZoom) && fitZoom > 0) {
          previewZoom(fitZoom)
          lastCommittedZoom = state.zoom
        }
      }
    } catch {}
  }

  // Position scroll container to the user's restored/starting page BEFORE starting
  // renderScrollView(), so the initial render priority targets the actual page the
  // user is reading (+/- 15 pages around it) instead of rendering page 1 first!
  if (state.currentPage > 1) {
    scrollToPage(viewerScrollContainer, state.currentPage, { instant: true })
  }

  await renderScrollView(viewerScrollContainer, state.zoom, { onPageVisible: handleReaderPageVisible, onWindowSettled: updatePageTools, initialPage: state.currentPage })
  if (generation !== scrollViewerGeneration || state.sessionId !== sessionId) return

  // 이미 번역 완료된 페이지들은 첫 화면이 뜬 뒤 백그라운드에서 미리 로드해 두어,
  // 위/아래로 스크롤할 때 번역 패널이 비어 있다가 뒤늦게 팝인되지 않게 한다.
  if (state.effectiveReadingMode !== 'source_only') {
    setTimeout(() => {
      if (generation === scrollViewerGeneration && state.sessionId === sessionId && state.effectiveReadingMode !== 'source_only') {
        void prefetchCompletedTranslations(sessionId, generation)
      }
    }, 120)

    // 백그라운드 잡 폴링 시작
    startJobPolling(state.sessionId)
  }
}

async function prefetchCompletedTranslations(sessionId, generation, centerPage = state.currentPage || 1) {
  const revision = translationRevision
  const radius = state.totalPages > 60 ? 15 : state.totalPages
  const pages = [...state.translatedPages]
    .filter(p => Number.isInteger(p) && p >= 1 && p <= state.totalPages && Math.abs(p - centerPage) <= radius)
    .sort((a, b) => Math.abs(a - centerPage) - Math.abs(b - centerPage))
  if (!pages.length) return
  for (const pageNum of pages) {
    if (generation !== scrollViewerGeneration || state.sessionId !== sessionId || revision !== translationRevision || state.effectiveReadingMode === 'source_only') return
    if (state.translationCache[pageNum]) continue
    state.translationCache[pageNum] = '__fetching__'
    try {
      const opts = getTranslationOptions()
      const res = await fetchLibraryTranslation(sessionId, pageNum, opts)
      if (generation !== scrollViewerGeneration || state.sessionId !== sessionId || revision !== translationRevision || state.effectiveReadingMode === 'source_only') {
        if (state.sessionId === sessionId && revision === translationRevision && state.translationCache[pageNum] === '__fetching__') {
          delete state.translationCache[pageNum]
        }
        return
      }
      state.translationCache[pageNum] = res.translation
      state.translationSentences[pageNum] = res.sentences || []
      state.translationWarnings[pageNum] = res.warnings || []
      renderTransContent(pageNum, res.translation, true)
    } catch {
      if (state.sessionId === sessionId && revision === translationRevision) {
        delete state.translationCache[pageNum]
      }
    }
    await new Promise(resolve => setTimeout(resolve, 16))
  }
}

// Keep translation loading and analytics active after fit/zoom rerenders.
async function handleReaderPageVisible(pageNum) {
  const revision = translationRevision
  if (translationResetSession === state.sessionId) return
  updatePageDisplay(pageNum)
  globalAnalyticsTracker.setCurrentPage(pageNum)
  const visiblePageEl = getCachedPageWrapper(pageNum)
  globalAnalyticsTracker.trackScroll(pageNum, visiblePageEl, viewerScrollContainer, true, false)

  const visibleSession = state.sessionId
  if (isActivelyScrolling()) await waitForScrollSettled()
  if (state.sessionId !== visibleSession || state.currentPage !== pageNum || revision !== translationRevision) return

  if (state.effectiveReadingMode === 'source_only') {
    syncVisibleCompanionTab(pageNum)
    return
  }

  // 페이지가 가시화되었을 때 번역 완료된 페이지인데 캐시가 없는 경우 레이지 로딩 적용
  if (state.translationCache[pageNum]) {
    if (state.translationCache[pageNum] !== '__fetching__') {
      renderTransContent(pageNum, state.translationCache[pageNum], true)
    }
  } else if (state.translatedPages.has(pageNum)) {
    state.translationCache[pageNum] = '__fetching__'
    const currentSessionId = state.sessionId
    try {
      const opts = getTranslationOptions()
      const res = await fetchLibraryTranslation(currentSessionId, pageNum, opts)
      if (state.sessionId !== currentSessionId || revision !== translationRevision) return
      state.translationCache[pageNum] = res.translation
      state.translationSentences[pageNum] = res.sentences || []
      state.translationWarnings[pageNum] = res.warnings || []
      // 패치하는 중에 사용자가 다른 세션으로 이동하지 않았는지 확인
      if (state.sessionId === currentSessionId) {
        renderTransContent(pageNum, res.translation, true)
      }
    } catch (err) {
      if (state.sessionId !== currentSessionId || revision !== translationRevision) return
      console.warn(`Failed to lazy load translation for page ${pageNum}:`, err)
      delete state.translationCache[pageNum]
      // 번역 로딩 실패 시 폴백 세그멘테이션 상태로 메모가 계속 숨겨져 있지
      // 않도록, 이미 그려진 문장 분할 기준으로 메모를 다시 그려준다.
      renderPageMemos(pageNum)
    }
  } else if (getEffectiveTranslationMode() === 'scroll') {
    // 번역 모드가 'scroll'이면 전체 문서 백그라운드 잡이 아예 시작되지
    // 않으므로, 스크롤로 보이게 된 페이지를 그때그때 개별 번역한다.
    scheduleVisiblePageTranslation(pageNum)
  }

  // 비동기 주변 페이지(±5페이지) 번역 프리페칭 및 미리 렌더링
  for (const delta of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
    const nearPage = pageNum + delta
    if (nearPage < 1 || nearPage > state.totalPages || state.translationCache[nearPage]) continue
    if (state.translatedPages.has(nearPage)) {
      state.translationCache[nearPage] = '__fetching__'
      const currentSessionId = state.sessionId
      const opts = getTranslationOptions()
      fetchLibraryTranslation(currentSessionId, nearPage, opts).then(res => {
        if (state.sessionId === currentSessionId && revision === translationRevision) {
          state.translationCache[nearPage] = res.translation
          state.translationSentences[nearPage] = res.sentences || []
          state.translationWarnings[nearPage] = res.warnings || []
          renderTransContent(nearPage, res.translation, true)
        }
      }).catch(() => {
        if (state.sessionId === currentSessionId && revision === translationRevision) {
          delete state.translationCache[nearPage]
          renderPageMemos(nearPage)
        }
      })
    } else if (delta === 1 && getEffectiveTranslationMode() === 'scroll' && !isLongDocument()) {
      // 다음 페이지도 미리 번역해둬 스크롤이 도착했을 때 바로 보이게 한다.
      translatePage(nearPage)
    }
  }
}

let isTransPaneCollapsed = false
let currentTransPaneWidth = 620
let hasLibraryStateInHistory = false

let easyEnglishController
function easyEnglish() {
  if (!easyEnglishController) easyEnglishController = createEasyEnglishController({
    root: viewerScrollContainer,
    setBusy: value => { state.easyEnglishGenerating = value },
    context: () => ({
      sessionId: state.sessionId, page: state.currentPage, revision: state.easyEnglishRevision || 1,
      language: state.sourceLanguage === 'auto' ? state.detectedSourceLanguage : state.sourceLanguage,
      mode: getModeSetting('easyEnglishMode', state.currentDocumentMode),
      active: Boolean(state.sessionId) && viewerScreen.classList.contains('active')
        && document.body.dataset.workspaceInactive !== 'true' && !document.hidden,
    }),
    sourceRoot: page => viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${page}"] .textLayer,.article-unit[data-unit-index="${page}"] .article-original`),
    sourceRects: (page, pair) => {
      if (!pair.source_mapping) return null
      if (pair.source_mapping.status !== 'exact') return null
      const canvas = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${page}"] canvas`)
      if (!canvas) return []
      const bounds = canvas.getBoundingClientRect()
      const sx = bounds.width / Number.parseFloat(canvas.style.width)
      const sy = bounds.height / Number.parseFloat(canvas.style.height)
      const areas = equationAreas(canvas.closest('.pdf-page-wrapper'), { width: bounds.width / sx, height: bounds.height / sy })
      return mergePdfSentenceLineRects(sourceMappingRects(page, pair.source_mapping), areas, true).map(rect => ({
        left: bounds.left + rect.left * sx, top: bounds.top + rect.top * sy,
        width: rect.width * sx, height: rect.height * sy,
      }))
    },
    revealSource: (page, box) => {
      // box and the bounds are viewport pixels; scrolling takes unzoomed CSS pixels.
      const zoom = Number(document.documentElement.style.zoom) || 1
      const article = viewerScrollContainer.querySelector(`.article-unit[data-unit-index="${page}"] .article-original`)
      if (article) {
        const pane = article.getBoundingClientRect()
        if (box.top < pane.top || box.top + box.height > pane.bottom) {
          article.scrollBy({ top: (box.top - pane.top - pane.height / 3) / zoom, behavior: 'smooth' })
        }
        article.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }
      const bounds = viewerScrollContainer.getBoundingClientRect()
      if (box.top < bounds.top || box.top + box.height > bounds.bottom) {
        viewerScrollContainer.scrollBy({ top: (box.top - bounds.top - bounds.height / 3) / zoom, behavior: 'smooth' })
      }
    },
  })
  return easyEnglishController
}

// ── 번역 블록 생성 ────────────────────────────────
function createTransBlock(pageNum) {
  const block = document.createElement('div')
  block.className = 'trans-page-block'
  block.id = `trans-block-${pageNum}`
  block.dataset.page = pageNum

  const leftChevron = `<svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>`
  const rightChevron = `<svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>`
  const collapsed = state.effectiveReadingMode === 'source_only' ? !state.companionTabOpen : isTransPaneCollapsed
  const chevron = collapsed ? rightChevron : leftChevron
  const btnTitle = collapsed ? t('common:legacy.ui.0287') : t('common:legacy.ui.0286')
  const btnTitleAttr = collapsed ? 'data-i18n-title="common:legacy.ui.0287"' : 'data-i18n-title="common:legacy.ui.0286"'
  const translationPlaceholder = getTranslationPlaceholderHtml(pageNum)

  block.innerHTML = `
    <div class="trans-page-label">
      <span>${icon('fileText', 13, 'style="vertical-align:-2px;margin-right:3px"')}${t('viewer:pageLabel', { page: pageNum })}</span>
      <span class="trans-page-status" id="trans-status-${pageNum}">${t('viewer:translation.waiting')}</span>
    </div>
    <div class="trans-tabs${state.disableInsights ? ' insights-off' : ''}" id="trans-tabs-${pageNum}">
      <button class="trans-tab-btn active" data-tab="translation">번역</button>
      <button class="trans-tab-btn" data-tab="easy-english">Easy English</button>
      <button class="trans-tab-btn insight-tab-btn" data-tab="keywords">${state.currentDocumentMode === "general" ? "고급 어휘·키워드" : "키워드·단어"}</button>
      <button class="trans-tab-btn insight-tab-btn" data-tab="summary">요약</button>
      <select class="trans-target-switcher hidden" data-native-select="true" aria-label="${escapeHtml(t('viewer:sourceOnly.translateToAria'))}" hidden></select>
      <button class="trans-tab-refresh-btn insight-tab-btn hidden" title="다시 생성">${icon('refreshCw', 12)}</button>
    </div>
    <div class="trans-page-content" id="trans-content-${pageNum}" dir="auto">
      ${translationPlaceholder}
    </div>
    <div class="trans-insight-content easy-english-content hidden" id="easy-english-content-${pageNum}" dir="ltr"></div>
    <div class="trans-insight-content hidden" id="keywords-content-${pageNum}" dir="auto"></div>
    <div class="trans-insight-content hidden" id="summary-content-${pageNum}" dir="auto"></div>
    <div class="trans-resizer-handle"></div>
    <button class="trans-collapse-btn" title="${escapeHtml(btnTitle)}" ${btnTitleAttr}>${chevron}</button>`

  const tabs = block.querySelector('.trans-tabs')
  // Avoid observing every offscreen translation tab while a long PDF opens.
  const installIndicator = () => { block._tabIndicator = bindSlidingIndicator(tabs, { itemSelector: '.trans-tab-btn', variant: 'underline' }) }
  if (!isLongDocument()) installIndicator()
  tabs.querySelectorAll('.trans-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!tabs.classList.contains('ui-sliding-host')) installIndicator()
      switchTransTab(pageNum, btn.dataset.tab)
    })
  })
  block.querySelector('.trans-target-switcher')?.addEventListener('change', (e) => {
    const nextTarget = e.currentTarget.value
    if (!nextTarget) return
    switchTargetLanguageAndTranslate(nextTarget).catch(err => showToast(err.message, 'error'))
  })
  block.querySelector('.trans-tab-refresh-btn').addEventListener('click', (e) => {
    const tab = e.currentTarget.dataset.tab
    if (tab) loadPageInsight(pageNum, tab, true)
  })
  // 키워드/단어 탭에서 용어 클릭 시 PDF 원문 해당 위치로 스크롤 + 하이라이트
  // (콘텐츠는 renderInsightContent가 반복적으로 innerHTML을 교체하므로, 개별
  // 용어 엘리먼트가 아니라 컨테이너에 위임 방식으로 한 번만 등록한다)
  const keywordsContentEl = block.querySelector(`#keywords-content-${pageNum}`)
  if (keywordsContentEl) {
    keywordsContentEl.addEventListener('click', (e) => {
      const termEl = e.target.closest('.insight-keyword-term')
      if (!termEl) return
      locateTermInPdf(pageNum, termEl.textContent, Number(termEl.dataset.occurrence || 1)).catch(err => {
        // async 함수 내부에서 예상 못한 예외가 나면 토스트 없이 조용히
        // 아무 반응도 없는 것처럼 보일 수 있으므로, 항상 사용자에게 알리고
        // 콘솔에도 원인을 남긴다.
        console.error('locateTermInPdf failed:', err)
        showToast('원문 위치를 찾는 중 오류가 발생했습니다.', 'warning')
      })
    })
  }
  tabs.setAttribute('role', 'tablist')
  tabs.querySelectorAll('.trans-tab-btn').forEach(button => {
    const tab = button.dataset.tab
    const panelId = tab === 'translation' ? `trans-content-${pageNum}` : `${tab}-content-${pageNum}`
    button.id = `trans-tab-${pageNum}-${tab}`
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-controls', panelId)
    button.setAttribute('aria-selected', String(tab === 'translation'))
    button.tabIndex = tab === 'translation' ? 0 : -1
    const pane = block.querySelector(`#${panelId}`)
    pane?.setAttribute('role', 'tabpanel')
    pane?.setAttribute('aria-labelledby', button.id)
  })
  tabs.addEventListener('keydown', event => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
    const buttons = [...tabs.querySelectorAll('.trans-tab-btn:not(:disabled)')].filter(button => !button.hidden && !button.classList.contains('hidden') && (!state.disableInsights || !button.classList.contains('insight-tab-btn')))
    const index = buttons.indexOf(document.activeElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next].click(); buttons[next].focus()
  })
  syncTransBlockSourceOnlyUi(block)
  queueMicrotask(() => easyEnglish().attach(pageNum, block))
  return block
}

// ── 번역 패널 탭 (번역 / 키워드·단어 / 요약) ─────────
function switchTransTab(pageNum, tab) {
  const block = $(`trans-block-${pageNum}`)
  if (!block) return
  const targetBtn = block.querySelector(`[data-tab="${tab}"]`)
  if (tab === 'easy-english' && targetBtn?.disabled) return
  if (tab === 'translation' && (targetBtn?.hidden || targetBtn?.classList.contains('hidden'))) return
  if (state.effectiveReadingMode === 'source_only' && ['easy-english', 'summary', 'keywords'].includes(tab)) {
    const tabChanged = state.companionTabOpen !== tab
    state.companionTabOpen = tab
    syncSourceOnlyToolbar()
    if (tabChanged) syncAllTransBlocksSourceOnlyUi()
    if (state.currentContentKind === 'html_article') {
      state.articleViewer?.setSourceOnly?.(true, { openTab: tab })
    }
  }
  block.dataset.companionLoadedTab = tab
  easyEnglishController?.clearHighlight()
  block.querySelectorAll('.trans-tab-btn').forEach(btn => {
    const selected = btn.dataset.tab === tab
    btn.classList.toggle('active', selected)
    btn.setAttribute('aria-selected', String(selected))
    btn.tabIndex = selected ? 0 : -1
  })
  $(`easy-english-content-${pageNum}`)?.classList.toggle('hidden', tab !== 'easy-english')
  if (tab === 'easy-english') {
    viewerScrollContainer.querySelectorAll('.pdf-highlight-overlay').forEach(overlay => {
      clearOverlayBoxes(overlay, 'sentence-hover-box', 'sentence-equation-box')
    })
    viewerScrollContainer.querySelectorAll('.sentence-highlight').forEach(node => node.classList.remove('sentence-highlight'))
    currentHoverPage = null
    currentHoverSentenceIdx = null
    if (sentenceHoverTimer) { clearTimeout(sentenceHoverTimer); sentenceHoverTimer = null }
    focusModeController?.clear()
    easyEnglish().open(pageNum)
  }

  const transContent = $(`trans-content-${pageNum}`)
  const keywordsContent = $(`keywords-content-${pageNum}`)
  const summaryContent = $(`summary-content-${pageNum}`)
  if (transContent) transContent.classList.toggle('hidden', tab !== 'translation')
  if (keywordsContent) keywordsContent.classList.toggle('hidden', tab !== 'keywords')
  if (summaryContent) summaryContent.classList.toggle('hidden', tab !== 'summary')

  const refreshBtn = block.querySelector('.trans-tab-refresh-btn')
  if (refreshBtn) {
    if (tab === 'translation' || tab === 'easy-english') {
      refreshBtn.classList.add('hidden')
    } else {
      refreshBtn.classList.remove('hidden')
      refreshBtn.dataset.tab = tab
    }
  }

  if (tab === 'keywords' || tab === 'summary') {
    loadPageInsight(pageNum, tab, false)
  }
}

// 설정에서 키워드/요약 탭을 켜고 끌 때, 이미 열려있는 뷰어의 탭 바에도 즉시 반영
function applyInsightsTabVisibility() {
  document.querySelectorAll('.trans-tabs').forEach(tabsEl => {
    tabsEl.classList.toggle('insights-off', state.disableInsights)
    if (state.disableInsights) {
      const pageNum = tabsEl.id.replace('trans-tabs-', '')
      const activeBtn = tabsEl.querySelector('.trans-tab-btn.active')
      if (activeBtn && ['keywords', 'summary'].includes(activeBtn.dataset.tab)) {
        switchTransTab(pageNum, 'translation')
      }
    }
  })
  syncSourceOnlyToolbar()
}

function loadPageInsight(pageNum, kind, force) {
  const contentEl = $(`${kind}-content-${pageNum}`)
  if (!contentEl || !state.sessionId) return

  const cacheKey = `${pageNum}_${kind}`
  if (!force && state.pageInsightCache[cacheKey] !== undefined) {
    renderInsightContent(contentEl, kind, state.pageInsightCache[cacheKey])
    return
  }

  contentEl.innerHTML = `<div class="trans-waiting"><div class="trans-wait-spinner"></div><span>${kind === 'keywords' ? '키워드' : '요약'} 생성 중…</span></div>`

  let buffer = ''
  const { targetLang, sourceLang } = getTranslationOptions()
  streamPageInsightAPI(
    state.sessionId, pageNum, kind, targetLang, sourceLang, force,
    (token) => { buffer += token },
    () => {
      state.pageInsightCache[cacheKey] = buffer
      renderInsightContent(contentEl, kind, buffer)
    },
    (err) => {
      contentEl.innerHTML = `<div class="trans-error">생성 실패: ${escapeHtml(err.message)}</div>`
    }
  )
}

// "키워드/단어" 응답을 "- **용어**: 뜻풀이" 줄 단위로 파싱해서 용어(term)와
// 뜻풀이(def)를 분리한다. 형식에 맞지 않는 줄(예: "해당 없음" 안내 문구)은
// 안내 텍스트로 그대로 표시한다.
// LLM이 프롬프트 지시를 무시하고 뜻풀이 끝에 "(GRE 수준 단어)", "(전문용어)" 같은
// 분류용 괄호 주석을 덧붙이는 경우가 있어(이미 캐시된 이전 응답 포함), 표시 전에
// 방어적으로 제거한다. 실제 뜻풀이 내용에 있는 일반 괄호 설명은 건드리지 않도록
// 알려진 분류 키워드가 포함된 "끝에 붙은" 괄호만 제거한다.
const INSIGHT_LABEL_SUFFIX_RE = /\s*[（(](?:GRE\s*수준|고급\s*수준|전문\s*용어|고유\s*명사)[^)）]*[)）]\s*$/i

function parseKeywordItems(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  const items = []
  for (const line of lines) {
    const m = line.match(/^[-*]?\s*\*\*(.+?)\*\*\s*[:：]\s*(.+)$/)
    if (m) {
      const def = m[2].trim().replace(INSIGHT_LABEL_SUFFIX_RE, '')
      items.push({ term: m[1].trim(), def })
    } else {
      items.push({ term: null, def: line.replace(/^[-*]\s*/, '') })
    }
  }
  return items
}

function renderInsightContent(contentEl, kind, text) {
  if (!text || !text.trim()) {
    contentEl.innerHTML = `<div class="trans-page-placeholder">내용이 없습니다.</div>`
    return
  }

  const targetLang = getTranslationOptions().targetLang

  if (kind === 'keywords') {
    const structured = parseStructuredVocabulary(text)
    if (structured) {
      contentEl.innerHTML = renderStructuredVocabulary(structured)
      contentEl.querySelectorAll('.insight-keyword-def').forEach(node => applyLanguageAttributes(node, targetLang))
      return
    }
    const items = parseKeywordItems(text)
    contentEl.innerHTML = `<div class="insight-keyword-list">${items.map(it => {
      if (!it.term) {
        return `<div class="insight-keyword-empty">${escapeHtml(it.def)}</div>`
      }
      return `
        <div class="insight-keyword-item">
          <span class="insight-keyword-term" title="클릭하면 원문에서 위치를 찾아줍니다">${escapeHtml(it.term)}</span>
          <span class="insight-keyword-def">${formatTranslationHtml(it.def)}</span>
        </div>`
    }).join('')}</div>`
    contentEl.querySelectorAll('.insight-keyword-def').forEach(node => applyLanguageAttributes(node, targetLang))
  } else {
    contentEl.innerHTML = `<div class="insight-summary-box">${formatTranslationHtml(text)}</div>`
    applyLanguageAttributes(contentEl.querySelector('.insight-summary-box'), targetLang)
  }

  applyKatexToElement(contentEl)
}

const TRANSLATING_HTML = `
    <div class="trans-waiting">
      <div class="trans-wait-spinner"></div>
      <span>번역 중…</span>
    </div>`

function isPageOnScreen(pageNum) {
  const pane = $(`trans-content-${pageNum}`)
  const rect = (pane?.closest('.page-pair, .article-unit') || pane)?.getBoundingClientRect()
  return !!rect && !document.hidden && rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight
}

// Shows the part of a page's translation that is written so far. renderTransContent() puts the finished one in its place.
function renderLiveTranslation(pageNum, text) {
  const contentEl = $(`trans-content-${pageNum}`)
  if (!contentEl || state.translatedPages.has(pageNum) || !isPageOnScreen(pageNum)) return
  if (isActivelyScrolling() && state.currentContentKind !== 'html_article') return
  let el = contentEl.querySelector('.trans-text.is-live')
  if (!el) {
    renderedTranslationContent.delete(contentEl)
    contentEl.innerHTML = TRANSLATING_HTML
    el = document.createElement('div')
    el.className = 'trans-text is-live'
    el.setAttribute('aria-busy', 'true')
    applyLanguageAttributes(el, getTranslationOptions().targetLang)
    contentEl.prepend(el)
  }
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) return
  el.innerHTML = formatTranslationHtml(text.replace(/\[(?:[sS]\d*(?::[A-Za-z]*)?)?$/, '')) // a sentence tag that is only half here
  applyKatexToElement(el)
}

// ── 페이지 번역 ───────────────────────────────────
// 번역 모드가 'scroll'이거나 'pane'에서 사용자가 버튼을 눌렀을 때, 페이지 하나를
// 그 자리에서 즉시 번역한다(/translate/{id}/{page}
// SSE 엔드포인트, 캐시가 있으면 즉시 반환). 완료되면 job-polling 경로와 동일하게
// state.translatedPages/translationCache/translationSentences를 채워 이후
// 다시 방문했을 때는 재번역 없이 캐시를 바로 쓴다.
function translatePage(pageNum) {
  if (translationResetSession === state.sessionId) return
  if (state.effectiveReadingMode === 'source_only') return
  if (state.translatingPages.has(pageNum) || state.translatedPages.has(pageNum)) return
  if (!state.sessionId) return

  const statusEl  = $(`trans-status-${pageNum}`)
  const contentEl = $(`trans-content-${pageNum}`)
  if (!contentEl) return
  state.translatingPages.add(pageNum)

  // 스피너 + 대기 상태 표시
  contentEl.innerHTML = TRANSLATING_HTML
  if (statusEl) statusEl.textContent = '번역 중…'

  const currentSessionId = state.sessionId
  const revision = translationRevision
  let buffer = ''
  let liveTimer = null
  const abort = streamTranslation(
    currentSessionId, pageNum, getTranslationOptions(),
    (token, cached, restart) => {
      buffer = restart ? token : buffer + token
      if (cached || liveTimer) return
      liveTimer = setTimeout(() => {
        liveTimer = null
        if (translationRevision === revision && state.sessionId === currentSessionId) renderLiveTranslation(pageNum, buffer)
      }, 150)
    },
    (cached, sentences, warnings = []) => {
      clearTimeout(liveTimer)
      if (translationRevision !== revision || state.sessionId !== currentSessionId) return
      pageTranslationAborts.delete(pageNum)
      state.translatingPages.delete(pageNum)
      if (state.sessionId !== currentSessionId) return
      state.translatedPages.add(pageNum)
      state.translationCache[pageNum] = buffer
      state.translationSentences[pageNum] = sentences || []
      state.translationWarnings[pageNum] = warnings
      renderTransContent(pageNum, buffer, false)
    },
    (err) => {
      clearTimeout(liveTimer)
      if (translationRevision !== revision || state.sessionId !== currentSessionId) return
      pageTranslationAborts.delete(pageNum)
      state.translatingPages.delete(pageNum)
      if (state.sessionId !== currentSessionId) return
      if (statusEl) statusEl.textContent = '번역 실패'
      contentEl.innerHTML = `<div class="manual-translation-prompt">
        <div class="trans-error" role="alert">번역 실패: ${escapeHtml(err.message)}</div>
        <button type="button" class="translate-page-btn ai-action-btn" data-page="${pageNum}">${icon('languages', 14, 'aria-hidden="true"')}${t('common:legacy.ui.0902')}</button>
      </div>`
    }
  )
  pageTranslationAborts.set(pageNum, abort)
}

const renderedTranslationContent = new WeakMap()

function renderTransContent(pageNum, text, cached = false) {
  const contentEl = $(`trans-content-${pageNum}`)
  const statusEl  = $(`trans-status-${pageNum}`)
  if (!contentEl) return

  if (isActivelyScrolling() && state.currentContentKind !== 'html_article') {
    const revision = translationRevision
    void waitForScrollSettled().then(() => {
      if (contentEl.isConnected && revision === translationRevision && state.translationCache[pageNum] === text) {
        renderTransContent(pageNum, text, cached)
      }
    })
    return
  }

  // IntersectionObserver의 현재 페이지 콜백은 스크롤 중 노출 비율이 바뀔 때마다
  // 여러 번 실행된다. 이미 같은 번역을 그린 상태에서 DOM을 다시 만들면 아래의
  // 재세그멘테이션 경로가 메모 카드까지 제거/재생성해 메모가 깜빡이거나 편집
  // 포커스를 잃는다. 캐시 배지만 제자리에서 동기화하고 기존 콘텐츠는 유지한다.
  if (
    renderedTranslationContent.has(contentEl) &&
    renderedTranslationContent.get(contentEl) === text &&
    contentEl.querySelector('.trans-text')
  ) {
    applyLanguageAttributes(contentEl.querySelector('.trans-text'), getTranslationOptions().targetLang)
    const badge = contentEl.querySelector('.cached-badge')
    if (cached && !badge) {
      const cachedBadge = document.createElement('div')
      cachedBadge.className = 'cached-badge'
      cachedBadge.textContent = '캐시'
      contentEl.prepend(cachedBadge)
    } else if (!cached && badge) {
      badge.remove()
    }
    if (statusEl) { statusEl.textContent = '완료'; statusEl.classList.add('done') }
    return
  }

  renderedTranslationContent.set(contentEl, text)
  contentEl.innerHTML = ''
  if (cached) {
    const badge = document.createElement('div')
    badge.className = 'cached-badge'
    badge.textContent = '캐시'
    contentEl.appendChild(badge)
  }
  for (const warning of (state.translationWarnings[pageNum] || [])) {
    const notice = document.createElement('div')
    notice.className = 'trans-warning'
    notice.setAttribute('role', 'status')
    notice.textContent = translationFeedback(warning)
    contentEl.prepend(notice)
  }
  const el = document.createElement('div')
  el.className = 'trans-text'
  applyLanguageAttributes(el, getTranslationOptions().targetLang)
  el.innerHTML = formatTranslationHtml(text)
  contentEl.appendChild(el)
  // KaTeX 로드된 경우 즉시 pending 수식 처리
  applyKatexToElement(el)

  // 문장 1대1 매칭을 위한 세그멘테이션 추가
  segmentElementIntoSentences(el, pageNum, 'trans-sentence')

  // PDF 텍스트 레이어가 이미 로드되어 있는 경우, 최신 문장 정렬 매핑을 바탕으로 재세그멘테이션 실행
  const textLayerDiv = document.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"] .textLayer`)
  if (textLayerDiv && state.sessionId) {
    const editing = textLayerDiv.closest('.pdf-page-wrapper')?.querySelector('.floating-memo-textarea')
    reRenderPageAnnotations(textLayerDiv, pageNum, { anchorsOnly: Boolean(editing) })
  } else if (textLayerDiv) {
    segmentElementIntoSentences(textLayerDiv, pageNum, 'pdf-sentence')
  }

  if (statusEl) { statusEl.textContent = '완료'; statusEl.classList.add('done') }
}

// ── 페이지 표시 업데이트 ──────────────────────────
function updatePageDisplay(pageNum) {
  if (pageNum === state.currentPage) return
  state.currentPage = pageNum
  if (imageWindow) loadDocumentImages(state.currentDocId, pageNum)
  easyEnglishController?.schedule()
  pageInput.value = pageNum
  scheduleSaveLastReadPage(pageNum)
}

// ── 마지막으로 읽던 위치(책갈피) 자동 저장 ─────────
// 스크롤 중 페이지가 바뀔 때마다 API를 호출하지 않도록 디바운스한다.
let saveLastReadPageTimer = null
let pendingLastReadPage = null
let lastReadPageSave = Promise.resolve()
function scheduleSaveLastReadPage(pageNum) {
  if (!state.currentDocId || state.disableBookmark) return
  if (saveLastReadPageTimer) clearTimeout(saveLastReadPageTimer)
  pendingLastReadPage = pageNum
  saveLastReadPageTimer = setTimeout(() => { void flushSaveLastReadPage() }, 1500)
}

// 뷰어를 나갈 때(뒤로가기 등) 위 디바운스가 아직 안 끝났으면 그대로 잊혀지진
// 않지만(setTimeout 자체는 계속 살아있음) 그 사이에 Dashboard/Library가 먼저
// 옛날 last_page로 렌더링을 끝내버린다 - "논문을 읽고 나오면 최근 읽은
// 논문이 업데이트 안 된다"는 원인이 이것이었다. 화면을 벗어나기 직전 대기
// 중인 저장을 즉시(await로) 끝내, 다음 화면이 최신 값을 읽어가게 한다.
async function flushSaveLastReadPage(force = false) {
  if (saveLastReadPageTimer === null && !force) return lastReadPageSave
  clearTimeout(saveLastReadPageTimer)
  saveLastReadPageTimer = null
  const docId = state.currentDocId
  const pageNum = pendingLastReadPage ?? state.currentPage
  pendingLastReadPage = null
  if (!docId || pageNum == null) return
  const metadata = { ...(!state.disableBookmark ? { last_page: pageNum } : {}), last_read_at: new Date().toISOString() }
  // A previous debounce may already be saving. Serialize so a slow older page
  // cannot overwrite the final position, and keep it alive when the tab closes.
  lastReadPageSave = lastReadPageSave.then(() => updateLibraryDocMetadata(docId, metadata)).catch(() => {})
  return lastReadPageSave
}

function updateProgressMini() {
  if (!state.totalPages) return
  const done = state.translatedPages.size
  const total = state.totalPages
  const isRunning = done < total
  updateProgressMiniRaw(done, total, isRunning)
}

function updateProgressMiniRaw(done, total, isRunning = true) {
  if (!total) return
  const pct = Math.round((done / total) * 100)

  if (pct >= 100 || !isRunning) {
    progressMini.classList.add('hidden')
  } else {
    progressMini.classList.remove('hidden')
    progressMiniBar.style.setProperty('--progress', `${pct}%`)
    progressMiniText.textContent = `${pct}%`
    progressMini.setAttribute('aria-label', t('viewer:translation.progress', { completed: done, total }))
  }
}

// ── 잡 폰링 ───────────────────────────────────────
function startJobPolling(sessionId) {
  if (state.effectiveReadingMode === 'source_only') return
  const revision = translationRevision
  if (state.pollingTimer) clearInterval(state.pollingTimer)

  // 완료된 페이지 수가 많거나 네트워크가 느리면 poll() 한 번의 실행이
  // 5초를 넘길 수 있는데, setInterval은 이전 실행이 끝났는지와 무관하게
  // 매번 새로 poll()을 호출한다. 그러면 두 호출이 같은 페이지에 대해
  // 동시에 getPageTranslation을 중복 요청/렌더링하게 되므로, 이전 poll()이
  // 아직 진행 중이면 이번 tick은 건너뛴다.
  let pollInFlight = false
  let livePage = null
  let liveTimer = null

  // The page the job is writing right now. It is looked at more often while the reader can see it.
  function showLivePage(job) {
    const options = getTranslationOptions()
    const wanted = job.options?.target_lang === options.targetLang && job.options.style === options.style &&
      job.options.ignore_math === options.ignoreMath && job.options.ignore_table === options.ignoreTable && job.options.ignore_refs === options.ignoreRefs
    const live = wanted && job.live_page && !state.translatingPages.has(job.live_page.page_num) ? job.live_page : null
    if (livePage && livePage !== live?.page_num && !state.translatedPages.has(livePage)) {
      const contentEl = $(`trans-content-${livePage}`)
      if (contentEl?.querySelector('.is-live')) contentEl.innerHTML = getTranslationPlaceholderHtml(livePage)
    }
    livePage = live?.page_num ?? null
    clearTimeout(liveTimer)
    if (!live) return
    renderLiveTranslation(livePage, live.text)
    if (isPageOnScreen(livePage)) liveTimer = setTimeout(() => { if (state.pollingTimer === timer) void poll() }, 1000)
  }

  async function poll() {
    if (!state.sessionId || state.sessionId !== sessionId || revision !== translationRevision) return
    if (pollInFlight) return
    pollInFlight = true
    try {
      const job = await getJobStatus(sessionId)
      if (!job || state.sessionId !== sessionId || revision !== translationRevision) return

      for (const pageNum of (job.completed_pages || [])) {
        if (state.translatedPages.has(pageNum)) continue
        const data = await getPageTranslation(sessionId, pageNum, getTranslationOptions())
        if (state.sessionId !== sessionId || revision !== translationRevision) return
        if (data?.translation) {
          state.translationCache[pageNum] = data.translation
          state.translationSentences[pageNum] = data.sentences || []
          state.translationWarnings[pageNum] = data.warnings || []
          state.translatedPages.add(pageNum)
          state.translatingPages.delete(pageNum)
          renderTransContent(pageNum, data.translation, false)
        }
      }

      showLivePage(job)

      state.translationTaskId = job.task_id || null
      state.translationTaskStatus = job.task_status || null
      const done  = (job.completed_pages || []).length
      const total = job.total_pages || state.totalPages
      const isRunning = isTranslationTaskRunning(job)
      updateProgressMiniRaw(done, total, isRunning)
      if (job.task_status === 'retry_wait') {
        progressMiniText.textContent = job.next_retry_at ? t('viewer:task.retryAt', { time: new Date(job.next_retry_at).toLocaleTimeString() }) : t('viewer:task.retryWaiting')
        progressMini.setAttribute('aria-label', `${job.last_error_code || t('viewer:task.transientError')} · ${progressMiniText.textContent}`)
      } else if (job.failed_pages?.length) {
        progressMiniText.textContent = t('viewer:task.failedPages', { count: job.failed_pages.length })
      }

      if (job.status === 'running' || job.task_status === 'retry_wait') {
        cancelTransBtn.classList.remove('hidden')
        resumeTransBtn.classList.add('hidden')
      } else {
        cancelTransBtn.classList.add('hidden')
        const canRetry = canRetryTranslationTask(job)
        resumeTransBtn.classList.toggle('hidden', !canRetry || getTranslationMode() !== 'auto')
        clearInterval(state.pollingTimer)
        state.pollingTimer = null
      }
    } finally {
      pollInFlight = false
    }
  }

  const timer = state.pollingTimer = setInterval(poll, 5000)
  poll()
}

// ── 스크롤 동기화 ─────────────────────────────────
function setupScrollSync() {
  // 단일 스크롤 영역으로 변경되어 스크롤 동기화가 불필요합니다.
}

syncScrollBtn.addEventListener('click', () => {
  state.syncScroll = !state.syncScroll
  syncScrollBtn.classList.toggle('active', state.syncScroll)
  showToast(state.syncScroll ? '스크롤 동기화 ON' : '스크롤 동기화 OFF')
})

// ── 페이지 점프 (숫자 입력 후 Enter) ─────────────
function commitPageInput() {
  const num = Math.max(1, Math.min(parseInt(pageInput.value, 10) || state.currentPage || 1, state.totalPages))
  pageInput.value = num
  return num
}
pageInput.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return
  scrollToPage(viewerScrollContainer, commitPageInput())
})
pageInput.addEventListener('blur', () => {
  const num = commitPageInput()
  if (num !== state.currentPage) scrollToPage(viewerScrollContainer, num)
})

// ── 우측 하단 floating 스크롤 내비게이션 (맨 위로/이전 페이지/다음 페이지/맨 아래로) ──
const scrollTopBtn      = $('scroll-top-btn')
const scrollPageUpBtn   = $('scroll-page-up-btn')
const scrollPageDownBtn = $('scroll-page-down-btn')
const scrollBottomBtn   = $('scroll-bottom-btn')

if (scrollTopBtn) {
  scrollTopBtn.addEventListener('click', () => scrollToPage(viewerScrollContainer, 1))
}
if (scrollBottomBtn) {
  scrollBottomBtn.addEventListener('click', () => scrollToPage(viewerScrollContainer, state.totalPages))
}
if (scrollPageUpBtn) {
  scrollPageUpBtn.addEventListener('click', () => {
    const target = Math.max(1, (parseInt(pageInput.value, 10) || 1) - 1)
    scrollToPage(viewerScrollContainer, target)
  })
}
if (scrollPageDownBtn) {
  scrollPageDownBtn.addEventListener('click', () => {
    const target = Math.min(state.totalPages, (parseInt(pageInput.value, 10) || 1) + 1)
    scrollToPage(viewerScrollContainer, target)
  })
}

// ── 줌 ────────────────────────────────────────────
// 클램핑 + 라벨 갱신만 즉시 수행하는 가벼운 버전. 핀치/휠 제스처처럼 짧은 시간에
// 값이 계속 바뀌는 상황에서, 매번 무거운 캔버스 재렌더링(reRenderAll)을 부르지
// 않고도 숫자 표시는 실시간으로 따라오게 하기 위해 분리했다.
function previewZoom(newZoom) {
  newZoom = Math.max(0.5, Math.min(3.0, newZoom))
  state.zoom = newZoom
  zoomLabel.textContent = `${Math.round(newZoom / 1.5 * 100)}%`
  return newZoom
}

// 제스처 도중에는 무거운 재렌더링(reRenderAll) 대신, 마지막으로 실제 렌더링된
// 배율(lastCommittedZoom) 대비 현재 미리보기 배율의 비율만큼 각 페이지에
// CSS transform(scale)을 걸어 그 자리에서 바로 확대/축소되는 것처럼 보이게
// 한다 - 캔버스를 다시 그리지 않아 비용이 거의 없고 즉각적이다. 제스처가
// 멈추면(디바운스) 실제로 새 배율로 재렌더링하고 transform은 원복한다.
let lastCommittedZoom = state.zoom
let zoomPreviewPages = null
let zoomGestureTimer = null
let zoomPreviewFrame = null
let displayedGestureZoom = null
let zoomPreviewTime = null
let zoomAnchor = null
// 미리보기가 목표 배율을 따라가는 시정수와, 마지막 입력 뒤 실제 배율로 다시 그리기까지의 대기 시간.
const ZOOM_EASE_MS = 30
const ZOOM_COMMIT_DELAY_MS = 150

function cancelZoomGesture() {
  clearTimeout(zoomGestureTimer)
  if (zoomPreviewFrame !== null) cancelAnimationFrame(zoomPreviewFrame)
  zoomGestureTimer = null
  zoomPreviewFrame = null
  displayedGestureZoom = null
  zoomPreviewTime = null
  zoomPreviewPages = null
  zoomAnchor = null
}

// 제스처 지점(커서/두 손가락 중심) 아래의 원문 위치를 기억해, 페이지들이
// 커지거나 줄어도 그 지점이 화면에서 움직이지 않게 한다.
function captureZoomAnchor(clientX, clientY) {
  const box = viewerScrollContainer.getBoundingClientRect()
  const y = Math.min(box.bottom, Math.max(box.top, clientY ?? box.top + box.height / 2))
  const pair = document.elementFromPoint(box.left + box.width / 2, y)?.closest('.page-pair')
    || viewerScrollContainer.querySelector(`.page-pair[data-page="${state.currentPage}"]`)
  const wrapper = pair?.querySelector('.pdf-page-wrapper')
  if (!wrapper) return null
  const rect = wrapper.getBoundingClientRect()
  // 번역 창처럼 커지지 않는 곳을 가리키면 원문의 가까운 가장자리를 기준으로 삼는다.
  // 버튼처럼 가리키는 지점이 없으면 가로 위치는 그대로 둔다.
  const x = clientX === undefined ? null : Math.min(rect.right, Math.max(rect.left, clientX))
  return { wrapper, x, y, fractionX: (x - rect.left) / rect.width, fraction: (y - rect.top) / rect.height }
}

function applyZoomPreviewTransform(previewValue) {
  const ratio = previewValue / lastCommittedZoom
  const growth = previewValue - lastCommittedZoom
  zoomPreviewPages ??= viewerScrollContainer.querySelectorAll('.pdf-page-wrapper')
  // 긴 문서에서 화면 밖 페이지까지 매 프레임 레이아웃을 바꾸면 프레임이 밀린다.
  // 기준 페이지 앞뒤로 화면을 덮는 범위만 미리 보고, 나머지는 커밋 때 맞춘다.
  const center = Number(zoomAnchor?.wrapper.dataset.page || state.currentPage) - 1
  const span = Math.ceil(viewerScrollContainer.clientHeight / (getPDFPageDimensions(center + 1).height * previewValue)) + 2
  for (let i = Math.max(0, center - span); i <= Math.min(zoomPreviewPages.length - 1, center + span); i++) {
    const w = zoomPreviewPages[i]
    const { width, height } = getPDFPageDimensions(i + 1)
    // 별도 레이어로 올려야 매 프레임 글자와 캔버스를 다시 그리지 않고 배율만 바꾼다.
    w.style.willChange = 'transform'
    w.style.transform = `scale(${ratio})`
    // transform은 레이아웃을 바꾸지 않으므로, 커밋 후와 같은 자리를 마진으로 미리
    // 차지해 카드 프레임과 번역 블록이 원문과 같은 프레임에 함께 커지게 한다.
    w.style.margin = `0 ${width * growth}px ${height * growth}px 0`
    const block = w.parentElement.querySelector(':scope > .trans-page-block')
    if (block) block.style.height = `${Math.floor(height * previewValue)}px`
  }
  keepZoomAnchor(zoomAnchor)
}

function keepZoomAnchor(anchor) {
  if (!anchor?.wrapper.isConnected) return false
  const rect = anchor.wrapper.getBoundingClientRect()
  const scale = viewerScrollContainer.getBoundingClientRect().width / viewerScrollContainer.offsetWidth || 1
  viewerScrollContainer.scrollTop += (rect.top + rect.height * anchor.fraction - anchor.y) / scale
  if (anchor.x !== null) viewerScrollContainer.scrollLeft += (rect.left + rect.width * anchor.fractionX - anchor.x) / scale
  return true
}

function clearZoomPreviewTransform() {
  focusModeController?.scheduleRender()
  viewerScrollContainer.querySelectorAll('.pdf-page-wrapper').forEach(w => {
    w.style.willChange = ''
    w.style.transform = ''
    w.style.margin = ''
  })
}

async function setZoom(newZoom) {
  if (state.currentContentKind === 'html_article' && state.articleViewer) {
    state.zoom = Math.max(0.5, Math.min(3, newZoom))
    state.articleViewer.setZoom(state.zoom)
    return
  }
  // 제스처 커밋은 미리보기가 끝까지 그려지지 못했어도 제스처 지점을 기준으로 복원한다.
  const gestureAnchor = zoomAnchor
  cancelZoomGesture()
  const anchorPage = state.currentPage
  const anchor = viewerScrollContainer.querySelector(`.page-pair[data-page="${anchorPage}"]`)
  const anchorOffset = anchor ? (viewerScrollContainer.getBoundingClientRect().top - anchor.getBoundingClientRect().top) / anchor.getBoundingClientRect().height : 0
  newZoom = previewZoom(newZoom)
  lastCommittedZoom = newZoom
  if (!state.sessionId) { clearZoomPreviewTransform(); return }
  focusModeController?.scheduleRender()
  const memoFocus = document.activeElement?.closest('.floating-memo') ? document.activeElement : null
  const memoSession = state.sessionId
  const detachedMemoCards = new Map()
  viewerScrollContainer.querySelectorAll('.page-pair').forEach(pair => {
    const pageNum = Number(pair.dataset.page)
    const wrapper = pair.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`)
    const cards = [...(wrapper?.querySelectorAll('.floating-memo') || [])]
    if (!cards.length) return
    zoomPreservedMemoPages.set(pageNum, state.sessionId)
    detachedMemoCards.set(pageNum, cards)
    releaseMemoAlignment(wrapper)
    cards.forEach(card => card.remove())
  })
  // 페이지 크기와 유지한 캔버스의 CSS 크기가 새 배율에 맞춰진 직후(같은 태스크,
  // 화면을 그리기 전) 미리보기를 지우고 메모와 스크롤 위치를 복원한다. 새 비트맵을
  // 기다린 뒤에 하면 그동안 새 크기에 미리보기 배율이 한 번 더 곱해져 보인다.
  let laidOut = false
  const finishLayout = () => {
    if (laidOut) return
    laidOut = true
    clearZoomPreviewTransform()
    for (const [pageNum, cards] of detachedMemoCards) {
      if (state.sessionId !== memoSession) {
        if (zoomPreservedMemoPages.get(pageNum) === memoSession) zoomPreservedMemoPages.delete(pageNum)
        continue
      }
      const wrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`)
      if (!wrapper) continue
      cards.forEach(card => wrapper.appendChild(card))
      installMemoAlignment(wrapper, loadMemos(state.sessionId)[`page_${pageNum}`] || [], () => state.pdfPageSentences?.[pageNum] || [], updateMemoConnectorLine)
      for (const memo of loadMemos(state.sessionId)[`page_${pageNum}`] || []) {
        updateMemoConnectorLine(wrapper, memo)
      }
    }
    if (state.sessionId !== memoSession) return
    if (memoFocus?.isConnected) memoFocus.focus({ preventScroll: true })
    if (keepZoomAnchor(gestureAnchor)) return
    const restoredAnchor = viewerScrollContainer.querySelector(`.page-pair[data-page="${anchorPage}"]`)
    if (restoredAnchor && Number.isFinite(anchorOffset)) {
      const scale = viewerScrollContainer.getBoundingClientRect().width / viewerScrollContainer.offsetWidth || 1
      const delta = (restoredAnchor.getBoundingClientRect().top - viewerScrollContainer.getBoundingClientRect().top) / scale
      viewerScrollContainer.scrollTo({ top: viewerScrollContainer.scrollTop + delta + restoredAnchor.offsetHeight * anchorOffset, behavior: 'instant' })
    }
  }
  try {
    await reRenderAll(viewerScrollContainer, newZoom, {
      onPageVisible: handleReaderPageVisible, onWindowSettled: updatePageTools, onLayout: finishLayout
    })
  } finally {
    finishLayout()
  }
  focusModeController?.scheduleRender()
}

zoomInBtn.addEventListener('click',  () => requestZoom(state.zoom + 0.2))
zoomOutBtn.addEventListener('click', () => requestZoom(state.zoom - 0.2))

// 버튼과 제스처는 previewZoom(라벨) + CSS transform(시각적 미리보기)으로 즉시
// 반응하다가, 입력이 잠시 멈추면(디바운스) 그 시점의 최종 값으로 실제
// 재렌더링을 한 번만 실행한다.
function animateZoomPreview(timestamp) {
  zoomPreviewFrame = null
  // 시간 기반 보간으로 휠 한 칸의 큰 배율 변화도 여러 프레임에 나누어 표시한다.
  // 입력 이벤트가 몰려도 DOM 쓰기는 화면 갱신당 한 번만 실행한다.
  const elapsed = zoomPreviewTime === null ? 16 : timestamp - zoomPreviewTime
  zoomPreviewTime = timestamp
  displayedGestureZoom += (state.zoom - displayedGestureZoom) * (1 - Math.exp(-elapsed / ZOOM_EASE_MS))
  const settled = prefersReducedMotion() || Math.abs(state.zoom - displayedGestureZoom) < 0.001
  if (settled) displayedGestureZoom = state.zoom
  applyZoomPreviewTransform(displayedGestureZoom)
  if (!settled) zoomPreviewFrame = requestAnimationFrame(animateZoomPreview)
}

function requestZoom(newZoom, clientX, clientY) {
  // 웹 문서는 CSS 변수 하나로 배율이 바뀌므로 미리보기 없이 바로 적용한다.
  if (state.currentContentKind === 'html_article') return setZoom(newZoom)
  const previousZoom = state.zoom
  newZoom = previewZoom(newZoom)
  if (newZoom === previousZoom) return
  // getScale()은 문서 열기/맞춤 배율 적용 이후에도 실제 캔버스 배율을 반환한다.
  if (displayedGestureZoom === null) {
    lastCommittedZoom = getScale()
    displayedGestureZoom = lastCommittedZoom
    zoomAnchor = captureZoomAnchor(clientX, clientY)
  }
  if (zoomPreviewFrame === null) {
    zoomPreviewTime = null
    zoomPreviewFrame = requestAnimationFrame(animateZoomPreview)
  }
  clearTimeout(zoomGestureTimer)
  if (pinchStartDist === null) {
    zoomGestureTimer = setTimeout(() => setZoom(state.zoom), ZOOM_COMMIT_DELAY_MS)
  }
}

// 트랙패드 핀치: 브라우저가 Ctrl+wheel 이벤트로 합성하며, 배율 s인 핀치를
// deltaY = -100 * ln(s)로 보낸다. 그대로 되돌려야 페이지가 손가락과 같은 속도로 커진다.
// 실제 Ctrl 키와 함께 굴린 휠은 같은 이벤트가 훨씬 큰 값으로 오므로 키 상태로 구분한다.
// 키 이벤트는 포커스가 있는 창에만 오므로, 셸과 나란히 연 문서들이 셸 창에 상태를 함께 둔다.
const shellWindow = isDocumentRuntime ? window.parent : window
const trackCtrlKey = (e) => { shellWindow.__easypaperCtrlHeld = Boolean(e.ctrlKey) }
window.addEventListener('keydown', trackCtrlKey, true)
window.addEventListener('keyup', trackCtrlKey, true)
window.addEventListener('blur', trackCtrlKey)
viewerScrollContainer.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return
  // 기본 동작(브라우저 페이지 전체 확대)을 막고 대신 뷰어 줌으로 처리한다.
  e.preventDefault()
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewerScrollContainer.clientHeight : 1)
  // 휠 한 칸이 한 번에 과도하게 확대/축소되지 않도록 이벤트당 변화를 약 1.35배로 제한한다.
  const growth = Math.max(-0.3, Math.min(0.3, -delta * (shellWindow.__easypaperCtrlHeld ? 0.003 : 0.01)))
  requestZoom(state.zoom * Math.exp(growth), e.clientX, e.clientY)
}, { passive: false })

// 터치스크린 핀치: 두 손가락 사이 거리 변화 비율만큼 확대/축소
let pinchStartDist = null
let pinchStartZoom = null
function getTouchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX
  const dy = touches[0].clientY - touches[1].clientY
  return Math.hypot(dx, dy)
}
viewerScrollContainer.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    clearTimeout(zoomGestureTimer)
    pinchStartDist = getTouchDistance(e.touches)
    pinchStartZoom = state.zoom
  }
}, { passive: true })
viewerScrollContainer.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2 && pinchStartDist) {
    e.preventDefault()
    const scale = getTouchDistance(e.touches) / pinchStartDist
    requestZoom(pinchStartZoom * scale, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2)
  }
}, { passive: false })
function finishTouchZoom(e) {
  if (e.touches.length < 2 && pinchStartDist !== null) {
    pinchStartDist = null
    pinchStartZoom = null
    // 손가락을 뗀 뒤 남은 보간이 끝난 다음 커밋해야 마지막 크기 변화가 튀지 않는다.
    if (displayedGestureZoom !== null) zoomGestureTimer = setTimeout(() => setZoom(state.zoom), ZOOM_COMMIT_DELAY_MS)
  }
}
viewerScrollContainer.addEventListener('touchend', finishTouchZoom)
viewerScrollContainer.addEventListener('touchcancel', finishTouchZoom)

// ── 내보내기 ──────────────────────────────────────
// 캐시에 로드되지 않은 번역 완료 페이지가 있다면 내보내기 전 비동기로 채워 넣는다
// (마크다운/PDF 내보내기가 공용으로 사용)
async function ensureAllTranslationsLoaded() {
  const missingPages = Array.from(state.translatedPages).filter(pageNum => {
    return !state.translationCache[pageNum] || state.translationCache[pageNum] === '__fetching__'
  })
  if (missingPages.length === 0) return

  showToast('전체 번역 데이터를 가져오는 중입니다…', 'info')
  const opts = getTranslationOptions()
  await Promise.all(missingPages.map(async (pageNum) => {
    try {
      const res = await fetchLibraryTranslation(state.sessionId, pageNum, opts)
      state.translationCache[pageNum] = res.translation
      state.translationSentences[pageNum] = res.sentences || []
      state.translationWarnings[pageNum] = res.warnings || []
    } catch (err) {
      console.warn(`Failed to fetch translation for page ${pageNum} during export:`, err)
    }
  }))
}

async function exportAsMarkdown() {
  await ensureAllTranslationsLoaded()

  const pages = Object.entries(state.translationCache)
    .filter(([_, text]) => text && text !== '__fetching__')
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([num, text]) => `## ${t('viewer:pageLabel', { page: num })}\n\n${text}`)
    .join('\n\n---\n\n')

  if (!pages) { showToast('번역된 페이지가 없습니다', 'error'); return }

  const blob = new Blob([`# ${state.filename}\n\n${pages}`], { type: 'text/markdown' })
  const url  = URL.createObjectURL(blob)
  const a    = document.createElement('a')
  const baseName = (state.filename || 'document').replace(/\.pdf$/i, '')
  a.href = url; a.download = `${baseName}${t('viewer:export.mdSuffix')}`; a.click()
  URL.revokeObjectURL(url)
  showToast('번역 파일을 다운로드했습니다', 'success')
}

// 하이라이트/밑줄/메모(브라우저 localStorage 보관)를 실제 PDF 주석으로 구워
// 넣고, 번역·메모 섹션을 이어붙인 PDF를 서버에서 생성해 내려받는다.
async function exportAsAnnotatedPdf() {
  if (!state.sessionId) return
  await ensureAllTranslationsLoaded()

  const annotations = loadAnnotations(state.sessionId)
  const memos = loadMemos(state.sessionId)
  const opts = getTranslationOptions()

  showToast('번역·주석이 포함된 PDF를 생성하는 중입니다. 잠시만 기다려주세요…', 'info')
  try {
    const blob = await exportAnnotatedPdf(state.sessionId, {
      annotations,
      memos,
      target_lang: opts.targetLang,
      ui_locale: getLocale(),
      style: opts.style,
      ignore_math: opts.ignoreMath,
      ignore_table: opts.ignoreTable,
      ignore_refs: opts.ignoreRefs,
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const baseName = (state.filename || 'document').replace(/\.pdf$/i, '')
    a.href = url
    a.download = blob.exportFilename || `${baseName}${t('viewer:export.pdfSuffix')}`
    a.click()
    URL.revokeObjectURL(url)
    showToast('PDF 파일을 다운로드했습니다', 'success')
  } catch (err) {
    showToast(err.message || 'PDF 내보내기 실패', 'error')
  }
}

// 내보내기 버튼 클릭 시 형식(마크다운/PDF)을 고르는 작은 드롭다운 메뉴
let exportFormatMenu = null

function createExportFormatMenu() {
  if (exportFormatMenu) return exportFormatMenu
  const menu = document.createElement('div')
  menu.id = 'export-format-menu'
  menu.className = 'selection-menu export-format-menu hidden'
  menu.innerHTML = `
    <button type="button" class="menu-btn export-format-item" data-format="md">
      ${icon('fileText', 15)}<span data-i18n="viewer:export.markdown">${escapeHtml(t('viewer:export.markdown'))}</span>
    </button>
    <button type="button" class="menu-btn export-format-item" data-format="pdf">
      ${icon('download', 15)}<span data-i18n="viewer:export.pdfAnnotated">${escapeHtml(t('viewer:export.pdfAnnotated'))}</span>
    </button>
    <button type="button" class="menu-btn export-format-item" data-format="obsidian-md">
      ${icon('fileText', 15)}<span data-i18n="viewer:obsidian.exportNote">${escapeHtml(t('viewer:obsidian.exportNote'))}</span>
    </button>
    <div class="export-format-divider" role="separator"></div>
    <button type="button" class="menu-btn export-format-item" data-format="copy-bibtex">
      ${icon('copy', 15)}<span data-i18n="viewer:citation.copyBibtex">${escapeHtml(t('viewer:citation.copyBibtex'))}</span>
    </button>
    <button type="button" class="menu-btn export-format-item" data-format="copy-cite">
      ${icon('code', 15)}<span data-i18n="viewer:citation.copyCite">${escapeHtml(t('viewer:citation.copyCite'))}</span>
    </button>
    <button type="button" class="menu-btn export-format-item" data-format="bibtex">
      ${icon('download', 15)}<span data-i18n="viewer:citation.exportBibtex">${escapeHtml(t('viewer:citation.exportBibtex'))}</span>
    </button>
    <button type="button" class="menu-btn export-format-item" data-format="ris">
      ${icon('download', 15)}<span data-i18n="viewer:citation.exportRis">${escapeHtml(t('viewer:citation.exportRis'))}</span>
    </button>
    <button type="button" class="menu-btn export-format-item" data-format="csl-json">
      ${icon('download', 15)}<span data-i18n="viewer:citation.exportCslJson">${escapeHtml(t('viewer:citation.exportCslJson'))}</span>
    </button>
  `
  document.body.appendChild(menu)
  exportFormatMenu = menu

  menu.querySelectorAll('.export-format-item').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      hideExportFormatMenu()
      const fmt = btn.dataset.format
      if (fmt === 'md') {
        exportAsMarkdown()
      } else if (fmt === 'pdf') {
        exportAsAnnotatedPdf()
      } else if (fmt === 'obsidian-md') {
        toolbarKebabMenu?.classList.add('hidden')
        toolbarKebabBtn?.setAttribute('aria-expanded', 'false')
        researchWorkflowsController.openObsidianExportModal({
          mode: 'single',
          docId: state.currentDocId,
          docTitle: docTitle?.textContent || '',
        })
      } else if (fmt === 'copy-bibtex') {
        void copyDocumentBibtex(state.currentDocId, { showToast, ns: 'viewer' })
      } else if (fmt === 'copy-cite') {
        void copyDocumentCite(state.currentDocId, { showToast, ns: 'viewer' })
      } else if (fmt === 'bibtex' || fmt === 'ris' || fmt === 'csl-json') {
        void downloadDocumentCitation(state.currentDocId, fmt, { showToast, ns: 'viewer' })
      }
    })
  })

  document.addEventListener('click', (e) => {
    if (exportFormatMenu && !exportFormatMenu.classList.contains('hidden') &&
        !exportFormatMenu.contains(e.target) && e.target !== exportBtn && !exportBtn.contains(e.target)) {
      hideExportFormatMenu()
    }
  })

  return menu
}

$('viewer-copy-bibtex-btn')?.addEventListener('click', (e) => {
  e.stopPropagation()
  toolbarKebabMenu?.classList.add('hidden')
  void copyDocumentBibtex(state.currentDocId, { showToast, ns: 'viewer' })
})

$('viewer-copy-cite-btn')?.addEventListener('click', (e) => {
  e.stopPropagation()
  toolbarKebabMenu?.classList.add('hidden')
  void copyDocumentCite(state.currentDocId, { showToast, ns: 'viewer' })
})

function hideExportFormatMenu() {
  if (exportFormatMenu) exportFormatMenu.classList.add('hidden')
}

exportBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  const menu = createExportFormatMenu()
  const isHidden = menu.classList.contains('hidden')
  if (!isHidden) { hideExportFormatMenu(); return }

  menu.classList.remove('hidden')
  const rect = exportBtn.getBoundingClientRect()
  const menuWidth = menu.offsetWidth || 210
  const idealLeft = rect.left + rect.width / 2 - menuWidth / 2 + window.scrollX
  const maxLeft = window.scrollX + document.documentElement.clientWidth - menuWidth - 8
  menu.style.left = `${Math.max(8, Math.min(idealLeft, maxLeft))}px`
  menu.style.top = `${rect.bottom + 8 + window.scrollY}px`
})

// ── 추가 메뉴(케밥): 번역 상태/모델, 번역 관리, 메모 숨기기, 테마 전환을 모아둔
// 드롭다운. 번역 모델 선택기(ProviderModelPicker)나 내보내기 형식 팝업처럼
// 메뉴 안에서 열리는 하위 팝업은 각자 자기 컨테이너에 상대 위치로 붙거나
// (모델 피커) document.body에 별도로 붙으므로(내보내기 팝업), 둘 다 케밥
// 메뉴 바깥 클릭으로 오인되어 메뉴가 먼저 닫혀버리는 문제 없이 자연스럽게
// 동작한다 - 모델 피커는 케밥 메뉴의 자손이라 outside-click 판정에서
// "안쪽"으로 처리되고, 내보내기 팝업은 형식을 실제로 골라야 바깥 클릭으로
// 잡혀 그때 케밥 메뉴도 함께 닫힌다.
if (toolbarKebabBtn && toolbarKebabMenu) {
  const getMenuItems = () => Array.from(toolbarKebabMenu.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), select:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'))
  const syncMenuState = () => toolbarKebabBtn.setAttribute('aria-expanded', String(!toolbarKebabMenu.classList.contains('hidden')))
  const closeMenu = (restoreFocus = false) => {
    toolbarKebabMenu.querySelectorAll('.provider-picker.open').forEach(p => {
      p.classList.remove('open', 'open-upward')
      resetFixedPickerPanel(p.querySelector('.provider-picker-panel'))
    })
    toolbarKebabMenu.classList.add('hidden')
    syncMenuState()
    if (restoreFocus) toolbarKebabBtn.focus()
  }
  new MutationObserver(syncMenuState).observe(toolbarKebabMenu, { attributes: true, attributeFilter: ['class'] })

  toolbarKebabBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    syncTranslationActions()
    const willOpen = toolbarKebabMenu.classList.contains('hidden')
    toolbarKebabMenu.classList.toggle('hidden')
    syncMenuState()
    if (willOpen) window.requestAnimationFrame(() => toolbarKebabMenu.querySelector('.kebab-menu-item:not(.hidden):not([hidden]):not([disabled])')?.focus())
  })

  toolbarKebabMenu.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.target.closest('.provider-picker-panel, .custom-select-picker.open, .provider-picker.open')) return
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const visibleItems = getMenuItems().filter(item => item.getClientRects().length > 0)
    if (!visibleItems.length) return
    event.preventDefault()
    if (event.key === 'Home') { visibleItems[0].focus(); return }
    if (event.key === 'End') { visibleItems.at(-1).focus(); return }
    const current = visibleItems.indexOf(document.activeElement)
    const delta = event.key === 'ArrowDown' ? 1 : -1
    const next = visibleItems[(Math.max(current, 0) + delta + visibleItems.length) % visibleItems.length]
    next?.focus()
  })

  document.addEventListener('click', (e) => {
    if (toolbarKebabMenu.classList.contains('hidden')) return
    if (toolbarKebabMenu.contains(e.target) || toolbarKebabBtn.contains(e.target)) return
    closeMenu()
  })
}

if (viewerDocumentInfoBtn && viewerDocumentInfoModal) {
  const closeViewerDocumentInfo = () => closeOverlayModal(viewerDocumentInfoModal)
  viewerDocumentInfoBtn.addEventListener('click', () => {
    if (viewerDocumentInfoName) viewerDocumentInfoName.textContent = state.title || state.filename || '-'
    if (viewerDocumentInfoFilename) viewerDocumentInfoFilename.textContent = state.filename || '-'
    toolbarKebabMenu?.classList.add('hidden')
    toolbarKebabBtn?.focus()
    openOverlayModal(viewerDocumentInfoModal)
  })
  viewerDocumentInfoCloseBtn?.addEventListener('click', closeViewerDocumentInfo)
  viewerDocumentInfoModal.addEventListener('click', event => {
    if (event.target === viewerDocumentInfoModal) closeViewerDocumentInfo()
  })
  viewerDocumentInfoModal.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeViewerDocumentInfo()
  })
}

const viewerClearCacheBtn = $('viewer-clear-cache-btn')
if (viewerClearCacheBtn) {
  viewerClearCacheBtn.addEventListener('click', async () => {
    toolbarKebabMenu?.classList.add('hidden')
    if (!state.sessionId) {
      showToast(documentUiCopy('열려있는 논문이 없습니다.', state.currentDocumentMode), 'error')
      return
    }
    const currentDocTitle = $('doc-title')?.textContent || documentUiCopy('현재 논문', state.currentDocumentMode)
    const ok = await showCustomConfirm(
      `"${currentDocTitle}"의 PDF 추출 캐시를 삭제할까요?\n현재 선택한 파서로 다시 파싱합니다. 엔진이 변경되면 기존 번역·분석 결과도 다시 생성해야 합니다.`,
      { title: '캐시 삭제', confirmText: '캐시 삭제', danger: true }
    )
    if (!ok) return
    try {
      const sessionId = state.sessionId
      await clearSingleDocCacheAPI(sessionId)
      // Keep both aligned memo lanes open when the viewer remounts.
      const memos = loadMemos(sessionId)
      for (const pageMemos of Object.values(memos)) {
        for (const memo of pageMemos) {
          if (memo.alignment === 'left' || memo.alignment === 'right') memo.collapsed = false
        }
      }
      saveMemos(sessionId, memos)
      showToast(t('viewer:cacheClearedReload'), 'success')
      setTimeout(() => window.location.reload(), 500)
    } catch (err) {
      showToast('캐시 삭제 실패: ' + err.message, 'error')
    }
  })
}

function showTranslationScopeDialog() {
  return new Promise(resolve => {
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'
    modal.innerHTML = `
      <div class="custom-confirm-modal translation-scope-modal">
        <div class="custom-confirm-modal-header">
          <span class="custom-confirm-modal-title">번역 범위 선택</span>
        </div>
        <div class="custom-confirm-modal-body">필요한 범위만 선택해 번역할 수 있습니다.</div>
        <div class="translation-scope-options">
          <button data-scope="current"><strong>현재 페이지</strong><span>${escapeHtml(t('viewer:translation.scopeCurrentDesc', { page: state.currentPage }))}</span></button>
          <button data-scope="remaining"><strong>남은 페이지</strong><span>${escapeHtml(t('viewer:translation.scopeRemainingDesc', { start: state.currentPage, end: state.totalPages }))}</span></button>
          <button data-scope="range"><strong>페이지 범위</strong><span>시작·끝 페이지를 직접 지정</span></button>
          <button data-scope="all"><strong>문서 전체</strong><span>${escapeHtml(t('viewer:translation.scopeAllDesc', { total: state.totalPages }))}</span></button>
        </div>
        <div class="custom-confirm-modal-footer">
          <button class="custom-confirm-btn cancel-btn">취소</button>
        </div>
      </div>`
    document.body.appendChild(modal)

    const close = value => {
      modal.classList.remove('active')
      setTimeout(() => { modal.remove(); resolve(value) }, 200)
    }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(null))
    modal.querySelectorAll('[data-scope]').forEach(button => {
      button.addEventListener('click', () => close(button.dataset.scope))
    })
    modal.addEventListener('click', event => { if (event.target === modal) close(null) })
    setTimeout(() => modal.classList.add('active'), 10)
  })
}

function parseTranslationPageRange(value) {
  const match = String(value || '').match(/^\s*(\d+)\s*[-~]\s*(\d+)\s*$/)
  if (!match) return null
  const startPage = Number.parseInt(match[1], 10)
  const endPage = Number.parseInt(match[2], 10)
  if (startPage < 1 || endPage < startPage || endPage > state.totalPages) return null
  return Array.from({ length: endPage - startPage + 1 }, (_, index) => startPage + index)
}

async function startScopedTranslation(pageNumbers, label) {
  const sessionId = state.sessionId
  const revision = translationRevision
  const pendingPages = pageNumbers.filter(pageNum => !state.translatedPages.has(pageNum))
  if (pendingPages.length === 0) {
    showToast('선택한 범위는 이미 번역되었습니다.', 'info')
    return
  }

  if (pendingPages.length >= LONG_DOCUMENT_PAGE_THRESHOLD) {
    const confirmed = await showCustomConfirm(
      `${label} ${pendingPages.length}페이지를 백그라운드에서 번역합니다. 계속하시겠습니까?\n작업은 언제든 중지하고 같은 범위부터 재개할 수 있습니다.`,
      { title: '긴 문서 번역', confirmText: '번역 시작', danger: false },
    )
    if (!confirmed) return
  }

  try {
    if (state.sessionId !== sessionId || revision !== translationRevision || translationResetSession || getTranslationMode() !== 'auto') return
    showToast(`${label} 번역 작업을 시작합니다.`, 'info')
    await restartJobAPI(sessionId, { ...getTranslationOptions(), pageNumbers: pendingPages })
    if (state.sessionId !== sessionId || revision !== translationRevision) return
    startJobPolling(sessionId)
    showToast(`${label} 번역이 시작되었습니다.`, 'success')
  } catch (err) {
    showToast(err.message || '번역 작업 시작 실패', 'error')
  }
}

translationScopeBtn?.addEventListener('click', async () => {
  toolbarKebabMenu?.classList.add('hidden')
  if (!state.sessionId || translationResetSession || getTranslationMode() !== 'auto') return
  const scope = await showTranslationScopeDialog()
  if (!scope) return

  if (scope === 'current') {
    translatePage(state.currentPage)
    return
  }

  let pageNumbers
  let label = '선택 범위'
  if (scope === 'remaining') {
    pageNumbers = Array.from({ length: state.totalPages - state.currentPage + 1 }, (_, index) => state.currentPage + index)
    label = '남은 페이지'
  } else if (scope === 'range') {
    const rawRange = await showCustomTextDialog({
      title: '페이지 범위 번역',
      label: `번역 범위 (예: 10-25, 전체 ${state.totalPages}페이지)`,
      value: `${state.currentPage}-${Math.min(state.currentPage + 9, state.totalPages)}`,
      confirmText: '범위 선택',
    })
    if (!rawRange) return
    pageNumbers = parseTranslationPageRange(rawRange)
    if (!pageNumbers) {
      showToast(`1-${state.totalPages} 사이의 올바른 범위를 입력해주세요.`, 'error')
      return
    }
    label = `${pageNumbers[0]}-${pageNumbers.at(-1)}페이지`
  } else {
    pageNumbers = Array.from({ length: state.totalPages }, (_, index) => index + 1)
    label = '문서 전체'
  }

  await startScopedTranslation(pageNumbers, label)
})

// 초기화는 서버 삭제 성공 후에만 화면에 반영한다.
async function resetViewerTranslations(sessionId) {
  if (translationResetSession || state.sessionId !== sessionId) return false
  translationResetSession = sessionId
  translationRevision++
  visibleTranslationTimers.forEach(timer => clearTimeout(timer))
  visibleTranslationTimers.clear()
  pageTranslationAborts.forEach(abort => abort())
  pageTranslationAborts.clear()
  clearInterval(state.pollingTimer)
  state.pollingTimer = null
  try {
    await clearTranslationCacheAPI(sessionId)
    if (state.sessionId !== sessionId) return false
    state.articleViewer?.invalidateTranslations()
    state.translationCache = {}
    state.translationSentences = {}
    state.translationWarnings = {}
    state.translatingPages.clear()
    state.translatedPages.clear()
    state.translationTaskId = null
    state.translationTaskStatus = null
    for (let i = 1; i <= state.totalPages; i++) {
      const contentEl = $(`trans-content-${i}`)
      const statusEl = $(`trans-status-${i}`)
      if (contentEl) contentEl.innerHTML = getTranslationPlaceholderHtml(i)
      if (statusEl) {
        statusEl.textContent = t('viewer:translation.waiting')
        statusEl.classList.remove('done')
      }
    }
    cancelTransBtn.classList.add('hidden')
    resumeTransBtn.classList.add('hidden')
    updateProgressMiniRaw(0, state.totalPages, false)
    return true
  } catch (err) {
    if (state.sessionId === sessionId) {
      state.translatingPages.clear()
      for (const [page, text] of Object.entries(state.translationCache)) {
        if (text === '__fetching__') delete state.translationCache[page]
      }
      syncTranslationActions()
      startJobPolling(sessionId)
    }
    throw err
  } finally {
    translationResetSession = null
  }
}

retranslateBtn.addEventListener('click', async () => {
  toolbarKebabMenu?.classList.add('hidden')
  const sessionId = state.sessionId
  if (!sessionId || translationResetSession) return
  const ok = await showCustomConfirm(t('viewer:translation.resetConfirm'), { title: t('viewer:translation.reset'), confirmText: '초기화', danger: true })
  if (!ok || state.sessionId !== sessionId) return
  try {
    if (!await resetViewerTranslations(sessionId)) return
    showToast(t('viewer:translation.resetDone'), 'success')
    resumeVisibleTranslation()
  } catch (err) {
    showToast(err.message, 'error')
  }
})

translateDocumentBtn?.addEventListener('click', async () => {
  toolbarKebabMenu?.classList.add('hidden')
  if (!state.sessionId || translationResetSession || getTranslationMode() !== 'auto') return
  await startScopedTranslation(Array.from({ length: state.totalPages }, (_, index) => index + 1), '문서 전체')
})

async function retranslateAfterModelChange() {
  if (!state.sessionId) return

  const mode = getEffectiveTranslationMode()
  const translatedPageNumbers = Array.from(state.translatedPages)
    .filter(pageNum => Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= state.totalPages)
    .sort((a, b) => a - b)
  const isFullDocumentTranslation = mode === 'auto'

  if (!isFullDocumentTranslation && translatedPageNumbers.length === 0) {
    showToast(t('modelChange.futureOnly'), 'info')
    return
  }

  const scopeMessage = isFullDocumentTranslation
    ? t('modelChange.fullConfirm')
    : t('modelChange.partialConfirm', { count: translatedPageNumbers.length })
  const ok = await showCustomConfirm(scopeMessage, {
    title: 'AI 변경으로 인한 재번역',
    confirmText: '재번역',
    danger: true,
  })
  if (!ok) return

  state.translationCache = {}
  state.translationSentences = {}
  state.translationWarnings = {}
  state.translatingPages.clear()
  state.translatedPages.clear()

  for (let i = 1; i <= state.totalPages; i++) {
    const contentEl = $(`trans-content-${i}`)
    const statusEl = $(`trans-status-${i}`)
    if (contentEl) contentEl.innerHTML = getTranslationPlaceholderHtml(i)
    if (statusEl) {
      statusEl.textContent = t('viewer:translation.waiting')
      statusEl.classList.remove('done')
    }
  }

  try {
    showToast('번역 캐시를 삭제하는 중…', 'info')
    await clearTranslationCacheAPI(state.sessionId)

    const options = getTranslationOptions()
    if (!isFullDocumentTranslation) options.pageNumbers = translatedPageNumbers
    showToast(t('legacy.ui.0277'), 'info')
    await restartJobAPI(state.sessionId, options)

    startJobPolling(state.sessionId)
    showToast(isFullDocumentTranslation ? t('legacy.ui.0280') : t('legacy.ui.0279'), 'success')
  } catch (err) {
    showToast(err.message, 'error')
  }
}

// ── 번역 중지하기 ──────────────────────────────────
cancelTransBtn.addEventListener('click', async () => {
  if (!state.sessionId) return

  const ok = await showCustomConfirm('현재 진행 중인 백그라운드 번역 작업을 중지하시겠습니까?', { title: '번역 작업 중지', confirmText: '중지', danger: true })
  if (ok) {
    try {
      showToast('번역 중지 요청 중…', 'info')
      await cancelJobAPI(state.sessionId)

      if (state.pollingTimer) {
        clearInterval(state.pollingTimer)
        state.pollingTimer = null
      }
      cancelTransBtn.classList.add('hidden')

      for (let i = 1; i <= state.totalPages; i++) {
        const statusEl = $(`trans-status-${i}`)
        if (statusEl && statusEl.textContent === '번역 중…') {
          statusEl.textContent = '대기 중 (중단됨)'
        }
      }

      showToast('번역 작업이 성공적으로 중지되었습니다.', 'success')
    } catch (err) {
      showToast(err.message, 'error')
    }
  }
})

// ── 번역 이어서 시작/재개하기 ──────────────────────────
resumeTransBtn.addEventListener('click', async () => {
  if (!state.sessionId) return

  try {
    const retryFailedTask = shouldRetryFailedTranslationTask(
      state.translationTaskId, state.translationTaskStatus,
    )
    showToast(retryFailedTask ? t('viewer:task.retryingFailed') : '중단된 지점부터 번역을 재개하는 중…', 'info')
    if (retryFailedTask) await retryDocumentTaskAPI(state.translationTaskId)
    else await restartJobAPI(state.sessionId, { ...getTranslationOptions(), resumeScope: true })
    startJobPolling(state.sessionId)
    showToast('번역이 이어서 재개되었습니다.', 'success')
  } catch (err) {
    showToast(err.message, 'error')
  }
})


// ── 뒤로 가기 ─────────────────────────────────────
backBtn.addEventListener('click', () => {
  showLibraryScreen()
})

if (logoBtn) {
  logoBtn.addEventListener('click', () => {
    showLibraryScreen()
  })
}

// ── 뷰어 내 독서 완료 토글 버튼 바인딩 ──
if (viewerReadToggleBtn) {
  viewerReadToggleBtn.addEventListener('click', async () => {
    if (!state.currentDocId) return
    const currentReadState = state.currentDocMetadata.read === true
    const nextReadState = !currentReadState
    const payload = { read: nextReadState }
    if (nextReadState) {
      payload.read_at = new Date().toISOString()
    } else {
      payload.read_at = null
    }

    try {
      await updateLibraryDocMetadata(state.currentDocId, payload)
      state.currentDocMetadata.read = nextReadState
      state.currentDocMetadata.read_at = payload.read_at
      viewerReadToggleBtn.classList.toggle('active', nextReadState)
      toolbarKebabMenu?.classList.add('hidden')
      const message = nextReadState ? documentUiCopy('읽은 논문으로 표시되었습니다.', state.currentDocumentMode) : '보관함으로 이동되었습니다.'
      if (nextReadState && state.currentDocumentMode === 'research' && viewerPrimerBtn && !state.disablePrimer) {
        showActionToast(message, { type: 'success', actionLabel: t('common:briefing.open'), onAction: () => viewerPrimerBtn.click() })
      } else {
        showToast(message, 'success')
      }
      await loadLibraryCount()
    } catch (err) {
      showToast('상태 변경 실패: ' + err.message, 'error')
    }
  })
}

// ── 논문 제목 수정 (Viewer 화면) ──────────────────
if (docTitleEditBtn) {
  docTitleEditBtn.addEventListener('click', () => {
    const oldTitle = state.title || state.filename || ''
    const input = document.createElement('input')
    input.type = 'text'
    input.value = oldTitle
    input.style.background = 'var(--bg-elevated)'
    input.style.border = '1px solid var(--accent-mid)'
    input.style.borderRadius = 'var(--radius-sm)'
    input.style.color = 'var(--text-primary)'
    input.style.fontSize = '14px'
    input.style.fontWeight = '600'
    input.style.padding = '2px 6px'
    input.style.outline = 'none'
    input.style.minWidth = '200px'
    input.style.maxWidth = '400px'

    docTitle.innerHTML = ''
    docTitle.appendChild(input)
    docTitleEditBtn.style.display = 'none'
    input.focus()
    input.select()

    let isSaving = false
    async function save() {
      if (isSaving) return
      isSaving = true
      const newTitle = input.value.trim()
      if (newTitle && newTitle !== oldTitle) {
        try {
          await updateLibraryDocTitle(state.sessionId, newTitle)
          state.title = newTitle
          docTitle.textContent = newTitle
          state.currentDocMetadata.title = newTitle
          showToast('제목이 변경되었습니다.', 'success')
        } catch (err) {
          showToast('제목 변경 실패: ' + err.message, 'error')
          docTitle.textContent = oldTitle
        }
      } else {
        docTitle.textContent = oldTitle
      }
      docTitleEditBtn.style.display = 'inline-flex'
    }

    input.addEventListener('keydown', async (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        await save()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        isSaving = true
        docTitle.textContent = oldTitle
        docTitleEditBtn.style.display = 'inline-flex'
      }
    })

    input.addEventListener('blur', async () => {
      setTimeout(async () => {
        if (!isSaving) {
          await save()
        }
      }, 100)
    })
  })
}

// ── 구분선 드래그 ─────────────────────────────────
const divider          = $('divider')
if (divider) {
  const pdfPanel         = $('pdf-panel')
  const translationPanel = $('translation-panel')
  const panels           = document.querySelector('.panels')
  let isDragging = false, startX = 0, startLeft = 0

  divider.addEventListener('mousedown', (e) => {
    isDragging = true; startX = e.clientX
    startLeft = pdfPanel.getBoundingClientRect().width
    divider.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  })
  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return
    const total = panels.getBoundingClientRect().width
    const newLeft = Math.max(300, Math.min(startLeft + e.clientX - startX, total - 300))
    const pct = (newLeft / total) * 100
    pdfPanel.style.flex = `0 0 ${pct}%`
    translationPanel.style.flex = `0 0 ${100 - pct}%`
  })
  document.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false
      divider.classList.remove('dragging')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  })
}

// ── 로그인 & 세션 검증 로직 ──────────────────────────
async function checkAuthentication() {
  const auth = await checkAuthAPI()
  if (auth && auth.status === 'authenticated') {
    if (!isDocumentRuntime && await activateAccountStorage(auth.account_id)) {
      location.reload()
      return
    }
    state.username = auth.username
    if (auth.must_change_password) {
      await loadFeatureNamespaces('settings')
      loginScreen.classList.remove('active')
      globalSettingsBtn.classList.remove('hidden')
      openOverlayModal(settingsModal)
      document.getElementById('settings-nav-account').click()
      changeNewUsername.value = auth.username
      changeNewUsername.readOnly = true
      changeCurrentPassword.focus()
      showToast(t('settings:passwordChangeRequired'), 'info')
      return
    }
    // Delivery belongs to the shell, not to a disposable document iframe.
    if (!isDocumentRuntime) {
      window.__easypaperReadingOutboxes ||= new Map()
      if (!window.__easypaperReadingOutboxes.has(auth.username)) {
        const outbox = createReadingOutbox({
          storage: localStorage, username: auth.username,
          send: (...args) => state.username === outbox.username ? sendReadingHeartbeat(...args) : Promise.resolve(false),
          onRename: username => { state.username = username },
          onSaved: () => {
            invalidateLibraryGetCache({ keepSnapshots: true })
            document.dispatchEvent(new Event('easypaper:reading-saved'))
          },
        })
        window.__easypaperReadingOutboxes.set(auth.username, outbox)
      }
    }
    readingOutbox = (isDocumentRuntime ? window.parent : window).__easypaperReadingOutboxes?.get(auth.username)
    void readingOutbox?.flush()
    await syncLanguageSettingsFromServer()
    loginScreen.classList.remove('active')
    if (isDocumentRuntime) {
      globalLogoutBtn.classList.add('hidden')
      globalSettingsBtn.classList.add('hidden')
      $('global-theme-toggle')?.classList.add('hidden')
      await syncParentAppearance()
    } else {
      globalLogoutBtn.classList.remove('hidden')
      globalSettingsBtn.classList.remove('hidden')
    }
    if (!isDocumentRuntime) {
      await workspaceModeController.initialize()
      lastWorkspaceMode = workspaceModeController.getMode()
      tabWorkspace ||= createWorkspaceTabs({
        mode: () => workspaceModeController.getMode(),
        toggleSidebar: () => setSidebarCollapsed(!appSidebar.classList.contains('collapsed')),
        toggleMode: () => {
          const next = workspaceModeController.getMode() === 'research' ? 'general' : 'research'
          const option = document.querySelector(`button[data-workspace-mode="${next}"]`)
          if (option && !option.hidden && !option.disabled) workspaceModeController.setMode(next)
        },
        pageLabel: page => workspaceModeController.getPageLabel(page),
        locale: getLocale,
        invalidateReadData: () => invalidateLibraryGetCache({ keepSnapshots: true }),
        toast: showToast, upload: openDocumentSourceModal, authExpired: showLogin,
        uploadFile: () => fileInput.click(),
        importUrl: () => $('document-source-web').click(),
        theme: scheme => { if (!scheme || document.body.classList.contains('light-theme') !== (scheme === 'light')) toggleTheme() },
        flushPage: async () => {
          if (state.currentWorkspacePage === 'graph') stopLibraryGraphPolling()
          if (state.currentWorkspacePage === 'library') {
            Object.assign(workspaceLibraryState[workspaceModeController.getMode()], {
              tab: state.currentLibraryTab, category: activeCategoryFilter, userTag: activeUserTagFilter, status: activeStatusFilter,
              search: librarySearchInput?.value || '', detail: libraryDetailDoc,
            })
          }
          await Promise.all([
            import('./pages/whiteboardPage.js').then(m => m.flushWhiteboardPage?.()).catch(() => {}),
            (state.currentWorkspacePage === 'paper2code' || Boolean(document.getElementById('page-paper2code')?.firstElementChild))
              ? import('./pages/paper2codePage.js').then(m => m.flushPaper2CodePage?.()).catch(() => {})
              : Promise.resolve(),
            flushSaveLastReadPage(),
            flushReadingHeartbeat(),
          ])
        },
        showPage: async (page, preserve, isCurrent, options = {}) => {
          loginScreen.classList.remove('active')
          libraryScreen.classList.add('active')
          viewerScreen.classList.remove('active')
          globalLogoutBtn.classList.add('hidden')
          globalSettingsBtn.classList.add('hidden')
          $('global-theme-toggle')?.classList.add('hidden')
          await renderWorkspacePage(page, { pushState: false, preserve, isCurrent, activePages: options.activePages, isFocused: options.isFocused, route: options.route })
          if (isCurrent()) startLibraryPolling()
        },
        focusPage: (page) => {
          if (!WORKSPACE_PAGES.includes(page)) return
          if (state.currentWorkspacePage === 'library' && page !== 'library') {
            const saved = workspaceLibraryState[workspaceModeController.getMode()]
            saved.tab = state.currentLibraryTab
            saved.category = activeCategoryFilter
            saved.userTag = activeUserTagFilter
            saved.status = activeStatusFilter
            saved.search = librarySearchInput?.value || ''
          }
          state.currentWorkspacePage = page
        },
        focusChanged: tab => aiPanel?.focusTab(tab),
        panelShortcut: event => aiPanel?.handleShortcut(event) || false,
        openChat: id => { pendingChatDoc = id || null },
        openArtifact: id => { pendingChatArtifact = id || null },
        openCompare: ids => openCompareChat(ids),
      })
      if (!$('minimal-shell-actions')) {
        const actions = document.createElement('div')
        actions.id = 'minimal-shell-actions'
        actions.className = 'minimal-shell-actions'
        for (const [target, glyph, label] of [['sidebar-settings-btn', 'settings', 'settings'], ['sidebar-theme-toggle-btn', 'sun', 'theme'], ['sidebar-logout-btn', 'logOut', 'logout']]) {
          const button = document.createElement('button')
          button.type = 'button'
          button.dataset.i18nAriaLabel = `navigation:${label}`
          button.setAttribute('aria-label', t(`navigation:${label}`))
          button.innerHTML = label === 'theme' ? $(target).querySelector('.sidebar-nav-icon').innerHTML : icon(glyph, 18)
          button.addEventListener('click', () => $(target)?.click())
          actions.append(button)
        }
        document.querySelector('.workspace-topnav-actions').append(actions)
      }
      const documentAdapter = createDocumentAdapter({ tabs: tabWorkspace, composerTools: aiPanelProvider, loadDocument: fetchLibraryDoc, saveQuoteImage: saveChatQuoteImage, quoteImageSource: chatQuoteImageSource, navigate: hash => { location.hash = hash } })
      const docTitle = createDocTitles(fetchLibraryDoc)
      aiPanelAdapters ||= { ...Object.fromEntries(PAGE_KINDS.map(kind => [kind, createPageAdapter({ kind, mode: () => workspaceModeController.getMode(), label: k => workspaceModeController.getPageLabel(k), context: () => pageAiContext(kind), composerTools: aiPanelProvider, navigate: hash => { location.hash = hash } })])), document: documentAdapter, compare: createCompareAdapter({ composerTools: aiPanelProvider, docTitle }), graph: createGraphAdapter({ graph: () => researchGraphController, composerTools: aiPanelProvider }), whiteboard: createWhiteboardAdapter({ board: () => whiteboardPageModule?.getWhiteboardAiContext() || null, loadBoard: getWhiteboardAPI, composerTools: aiPanelProvider, docTitle }), paper2code: createPaper2CodeAdapter({ page: () => paper2codePageModule?.getPaper2CodeAiContext() || null, composerTools: paper2codeAiProvider, modelSelection: () => paper2codeChatPicker.getValue(), navigate: hash => { location.hash = hash } }) }
      aiPanel ||= installAiPanel({ tabs: tabWorkspace, adapters: aiPanelAdapters, toast: showToast, confirm: confirmConversationDelete, openExternal: openExternalUrl })
      // Back/forward sit at the left end of the top bar.
      if (!$('workspace-history-nav')) mountHistoryNav(document.querySelector('.workspace-topnav'))
      await tabWorkspace.start(state.username, workspaceModeController.getMode())
    } else if (location.hash && location.hash.startsWith('#viewer?id=')) {
      // 뷰어로 바로 진입하는 경로라 라이브러리 화면이 렌더링되지 않으므로,
      // 안읽음 배지/휴지통 탭 표시는 별도로 한 번 조회해서 채워야 한다.
      await workspaceModeController.initialize()
      lastWorkspaceMode = workspaceModeController.getMode()
      await handleRouting()
      if (!isDocumentRuntime) await loadLibraryCount()
    } else {
      // showLibraryScreen() -> renderLibrary()가 이미 문서 목록을 받아와
      // 배지/휴지통 탭까지 갱신하므로, 여기서 loadLibraryCount()를 또 불러
      // GET /api/library(+trash)를 중복으로 쏠 필요가 없다. 앱 부팅 시마다
      // 라이브러리 목록을 사실상 두 번 불러오던 게 체감 로딩을 늘리던
      // 원인 중 하나였다.
      await workspaceModeController.initialize()
      lastWorkspaceMode = workspaceModeController.getMode()
      await showLibraryScreen()
    }
    applyModeTheme(workspaceModeController.getMode())
    if (isDocumentRuntime) {
      if (!documentLoadFailed && state.sessionId && !window.__easypaperDocument) installReaderWorkspaceRuntime()
      void refreshSystemSettings()
      return
    }
    await refreshSystemSettings()
    backgroundTaskMonitor?.start()
    // 첫 온보딩을 띄운 실행에서는 다른 소개를 자동으로 띄우지 않는다.
    const firstRunShown = await maybeShowOnboarding()
    // 신규 사용자는 변경점 대신 전체 기능 둘러보기를 본다. 설정을 마칠 때 열지 않았으면 다음 실행에 띄운다.
    // 예전 버전에서 올라온 기존 사용자만 그동안 쌓인 새 기능 소개를 모두 본다.
    if (firstRunShown && localStorage.getItem(UPDATE_ONBOARDING_VERSION_KEY) === null) {
      localStorage.setItem(UPDATE_ONBOARDING_VERSION_KEY, String(CURRENT_UPDATE_ONBOARDING_VERSION))
      localStorage.setItem(FEATURE_TOUR_PENDING_KEY, '1')
    }
    const showUpdateOnboarding = () => {
      if (firstRunShown) return
      if (localStorage.getItem(FEATURE_TOUR_PENDING_KEY)) showFeatureTour()
      else maybeShowUpdateOnboarding()
    }
    lastKnownServerBootId = auth.boot_id || lastKnownServerBootId
    systemUpdateAllowed = !isTauriDesktop && auth.is_admin !== false && auth.system_update_supported !== false
    if (systemUpdateSection) {
      systemUpdateSection.classList.toggle('hidden', !systemUpdateAllowed)
    }
    // 업데이트 직후(방금 재시작됨) 안내가 있으면 그것부터 먼저 보여주고, 없을
    // 때만 "새 업데이트가 있는지" 확인 - 두 팝업이 동시에 겹쳐 뜨지 않도록 함.
    // Tauri 데스크탑, Docker/읽기전용 Lab 배포, 비관리자 계정에서는 건너뛴다.
    if (!isTauriDesktop) {
      if (systemUpdateAllowed) {
        checkPostUpdateNoticeOnce().then((shown) => {
          if (shown) { afterUpdateCompleteClosed = showUpdateOnboarding; return }
          showUpdateOnboarding()
          maybeAutoCheckForUpdate()
        })
      } else showUpdateOnboarding()
    } else {
      showUpdateOnboarding()
      loadTauriAppVersion()
      maybeCheckTauriUpdateIfDue()
      startTauriUpdatePolling()
    }
  } else {
    showLogin()
  }
}

// 로그인 폼 제출 이벤트
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault()
  const username = loginUsername.value.trim()
  const password = loginPassword.value
  const remember = loginRememberCheckbox ? loginRememberCheckbox.checked : false
  try {
    await loginAPI(username, password, remember)
    showToast('로그인 성공!', 'success')
    loginPassword.value = ''
    await checkAuthentication()
    window.dispatchEvent(new Event('lab-mode-changed'))
  } catch (err) {
    showToast(err.message, 'error')
  }
})

// 로그아웃 버튼 클릭 이벤트
globalLogoutBtn.addEventListener('click', async () => {
  const ok = await showCustomConfirm('로그아웃 하시겠습니까?', { title: '로그아웃', confirmText: '로그아웃', danger: false })
  if (!ok) return
  try {
    await logoutAPI()
    window.dispatchEvent(new Event('lab-account-cleared'))
    showToast('로그아웃되었습니다.', 'success')
    showLogin()
  } catch (err) {
    showToast(err.message, 'error')
  }
})

// 휴지통 비우기 버튼 클릭 이벤트
if (libEmptyTrashBtn) {
  libEmptyTrashBtn.addEventListener('click', async () => {
    const documentMode = workspaceModeController.getMode()
    const ok = await showCustomConfirm(documentUiCopy('휴지통에 있는 모든 논문을 영구 삭제할까요?\n이 작업은 복구할 수 없습니다.', workspaceModeController.getMode()), {
      title: '휴지통 비우기',
      confirmText: '휴지통 비우기',
      danger: true
    })
    if (!ok) return
    try {
      await emptyLibraryTrash(documentMode)
      showToast('휴지통이 비워졌습니다.', 'success')
      await renderLibrary()
    } catch (err) {
      showToast('휴지통 비우기 실패: ' + err.message, 'error')
    }
  })
}

// ── 비밀번호 변경 모달 이벤트 ──────────────────────────
// ── Ollama 설정 새로고침 헬퍼 ──────────────────────────
// ── 시스템 설정 새로고침 헬퍼 ──────────────────────────
// ── Provider + Model 통합 선택 드롭다운 ─────────────────
const PROVIDER_CONFIG = [
  {
    id: 'antigravity', label: 'Antigravity', icon: icon('zap', 13),
    models: [
      // https://antigravity.google/docs/models and agy models (2026-12-27)
      // Excludes consumer-retired/enterprise-only models (Gemini 4 Argon, Gemini 3.8/3.7/3.6 Flash, Gemini 3.1 Pro)
      // and unsupported Claude Max effort variants.
      { value: 'gemini-4-neon-low', label: 'Neon · Low', group: 'Gemini 4 Neon' },
      { value: 'gemini-4-neon-medium', label: 'Neon · Medium', group: 'Gemini 4 Neon' },
      { value: 'gemini-4-neon-high', label: 'Neon · High', group: 'Gemini 4 Neon' },
      { value: 'gemini-4-neon-xhigh', label: 'Neon · xHigh', group: 'Gemini 4 Neon' },
      { value: 'gemini-4-carbon-low', label: 'Carbon · Low', group: 'Gemini 4 Carbon' },
      { value: 'gemini-4-carbon-medium', label: 'Carbon · Medium', group: 'Gemini 4 Carbon' },
      { value: 'gemini-4-carbon-high', label: 'Carbon · High', group: 'Gemini 4 Carbon' },
      { value: 'gemini-helium-low', label: 'Helium · Low', group: 'Gemini Helium' },
      { value: 'gemini-helium-medium', label: 'Helium · Medium', group: 'Gemini Helium' },
      { value: 'gemini-helium-high', label: 'Helium · High', group: 'Gemini Helium' },
      { value: 'gemini-helium-xhigh', label: 'Helium · xHigh', group: 'Gemini Helium' },
      { value: 'gemini-4-hydrogen-low', label: 'Hydrogen · Low', group: 'Gemini 4 Hydrogen' },
      { value: 'gemini-4-hydrogen-medium', label: 'Hydrogen · Medium', group: 'Gemini 4 Hydrogen' },
      { value: 'gemini-4-hydrogen-high', label: 'Hydrogen · High', group: 'Gemini 4 Hydrogen' },
      { value: 'gemini-4-hydrogen-xhigh', label: 'Hydrogen · xHigh', group: 'Gemini 4 Hydrogen' },
      { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', group: 'Orchestrator' },
      { value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', group: 'Orchestrator' },
      { value: 'Claude Sonnet 5.5 (Low)', label: 'Sonnet · Low', group: 'Claude Sonnet 5.5' },
      { value: 'Claude Sonnet 5.5 (Medium)', label: 'Sonnet · Medium', group: 'Claude Sonnet 5.5' },
      { value: 'Claude Sonnet 5.5 (High)', label: 'Sonnet · High', group: 'Claude Sonnet 5.5' },
      { value: 'Claude Opus 5.5 (Low)', label: 'Opus · Low', group: 'Claude Opus 5.5' },
      { value: 'Claude Opus 5.5 (Medium)', label: 'Opus · Medium', group: 'Claude Opus 5.5' },
      { value: 'Claude Opus 5.5 (High)', label: 'Opus · High', group: 'Claude Opus 5.5' },
    ]
  },
  {
    id: 'claude_code', label: 'Claude Code', icon: icon('terminal', 13),
    // https://code.claude.com/docs/en/model-config (2026-12-22)
    models: [
      { value: 'sonnet|low', label: 'Sonnet · Low', group: 'Sonnet 5.6' },
      { value: 'sonnet|medium', label: 'Sonnet · Medium', group: 'Sonnet 5.6' },
      { value: 'sonnet|high', label: 'Sonnet · High', group: 'Sonnet 5.6' },
      { value: 'sonnet|xhigh', label: 'Sonnet · xHigh', group: 'Sonnet 5.6' },
      { value: 'sonnet|max', label: 'Sonnet · Max', group: 'Sonnet 5.6' },
      { value: 'claude-fable-5-2|low', label: 'Fable · Low', group: 'Fable 5.2' },
      { value: 'claude-fable-5-2|medium', label: 'Fable · Medium', group: 'Fable 5.2' },
      { value: 'claude-fable-5-2|high', label: 'Fable · High', group: 'Fable 5.2' },
      { value: 'claude-fable-5-2|xhigh', label: 'Fable · xHigh', group: 'Fable 5.2' },
      { value: 'claude-fable-5-2|max', label: 'Fable · Max', group: 'Fable 5.2' },
      { value: 'claude-fable-5-1|low', label: 'Fable · Low', group: 'Fable 5.1' },
      { value: 'claude-fable-5-1|medium', label: 'Fable · Medium', group: 'Fable 5.1' },
      { value: 'claude-fable-5-1|high', label: 'Fable · High', group: 'Fable 5.1' },
      { value: 'claude-fable-5-1|xhigh', label: 'Fable · xHigh', group: 'Fable 5.1' },
      { value: 'claude-fable-5-1|max', label: 'Fable · Max', group: 'Fable 5.1' },
      { value: 'claude-fable-5|low', label: 'Fable · Low', group: 'Fable 5' },
      { value: 'claude-fable-5|medium', label: 'Fable · Medium', group: 'Fable 5' },
      { value: 'claude-fable-5|high', label: 'Fable · High', group: 'Fable 5' },
      { value: 'claude-fable-5|xhigh', label: 'Fable · xHigh', group: 'Fable 5' },
      { value: 'claude-fable-5|max', label: 'Fable · Max', group: 'Fable 5' },
      { value: 'opus|low', label: 'Opus · Low', group: 'Opus 5.6' },
      { value: 'opus|medium', label: 'Opus · Medium', group: 'Opus 5.6' },
      { value: 'opus|high', label: 'Opus · High', group: 'Opus 5.6' },
      { value: 'opus|xhigh', label: 'Opus · xHigh', group: 'Opus 5.6' },
      { value: 'opus|max', label: 'Opus · Max', group: 'Opus 5.6' },
      { value: 'claude-haiku-5-5|low', label: 'Haiku · Low', group: 'Haiku 5.5' },
      { value: 'claude-haiku-5-5|medium', label: 'Haiku · Medium', group: 'Haiku 5.5' },
      { value: 'claude-haiku-5-5|high', label: 'Haiku · High', group: 'Haiku 5.5' },
      { value: 'claude-haiku-5-5|xhigh', label: 'Haiku · xHigh', group: 'Haiku 5.5' },
      { value: 'claude-haiku-5-5|max', label: 'Haiku · Max', group: 'Haiku 5.5' },
    ]
  },
  {
    id: 'codex', label: 'Codex', icon: icon('code', 13),
    // https://developers.openai.com/codex/models (2026-12-22)
    // Excludes retired GPT-5.5 (2026-10-14) and removed GPT-5.6 Sol/Terra (2026-12-02).
    models: [
      { value: 'gpt-6.3-astra|low', label: 'GPT-6.3 Astra · Low', group: 'GPT-6.3 Astra' },
      { value: 'gpt-6.3-astra|medium', label: 'GPT-6.3 Astra · Medium', group: 'GPT-6.3 Astra' },
      { value: 'gpt-6.3-astra|high', label: 'GPT-6.3 Astra · High', group: 'GPT-6.3 Astra' },
      { value: 'gpt-6.3-astra|xhigh', label: 'GPT-6.3 Astra · xHigh', group: 'GPT-6.3 Astra' },
      { value: 'gpt-6.3-astra|max', label: 'GPT-6.3 Astra · Max', group: 'GPT-6.3 Astra' },
      { value: 'gpt-6.3-astra|ultra', label: 'GPT-6.3 Astra · Ultra', group: 'GPT-6.3 Astra' },
      { value: 'gpt-6.2-astra|low', label: 'GPT-6.2 Astra · Low', group: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-astra|medium', label: 'GPT-6.2 Astra · Medium', group: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-astra|high', label: 'GPT-6.2 Astra · High', group: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-astra|xhigh', label: 'GPT-6.2 Astra · xHigh', group: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-astra|max', label: 'GPT-6.2 Astra · Max', group: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-astra|ultra', label: 'GPT-6.2 Astra · Ultra', group: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-sol|low', label: 'GPT-6.2 Sol · Low', group: 'GPT-6.2 Sol' },
      { value: 'gpt-6.2-sol|medium', label: 'GPT-6.2 Sol · Medium', group: 'GPT-6.2 Sol' },
      { value: 'gpt-6.2-sol|high', label: 'GPT-6.2 Sol · High', group: 'GPT-6.2 Sol' },
      { value: 'gpt-6.2-sol|xhigh', label: 'GPT-6.2 Sol · xHigh', group: 'GPT-6.2 Sol' },
      { value: 'gpt-6.2-sol|max', label: 'GPT-6.2 Sol · Max', group: 'GPT-6.2 Sol' },
      { value: 'gpt-6.2-sol|ultra', label: 'GPT-6.2 Sol · Ultra', group: 'GPT-6.2 Sol' },
      // GPT-6.1 Terra
      { value: 'gpt-6.1-terra|low',    label: 'Terra · Low',    group: 'GPT-6.1 Terra' },
      { value: 'gpt-6.1-terra|medium', label: 'Terra · Medium', group: 'GPT-6.1 Terra' },
      { value: 'gpt-6.1-terra|high',   label: 'Terra · High',   group: 'GPT-6.1 Terra' },
      { value: 'gpt-6.1-terra|xhigh',  label: 'Terra · xHigh',  group: 'GPT-6.1 Terra' },
      { value: 'gpt-6.1-terra|max',    label: 'Terra · Max',    group: 'GPT-6.1 Terra' },
      { value: 'gpt-6.1-terra|ultra',  label: 'Terra · Ultra',  group: 'GPT-6.1 Terra' },
      // GPT-6.1 Sol
      { value: 'gpt-6.1-sol|low',    label: 'Sol · Low',    group: 'GPT-6.1 Sol' },
      { value: 'gpt-6.1-sol|medium', label: 'Sol · Medium', group: 'GPT-6.1 Sol' },
      { value: 'gpt-6.1-sol|high',   label: 'Sol · High',   group: 'GPT-6.1 Sol' },
      { value: 'gpt-6.1-sol|xhigh',  label: 'Sol · xHigh',  group: 'GPT-6.1 Sol' },
      { value: 'gpt-6.1-sol|max',    label: 'Sol · Max',    group: 'GPT-6.1 Sol' },
      { value: 'gpt-6.1-sol|ultra',  label: 'Sol · Ultra',  group: 'GPT-6.1 Sol' },
      // GPT-6 Astra
      { value: 'gpt-6-astra|low',    label: 'Astra · Low',    group: 'GPT-6 Astra' },
      { value: 'gpt-6-astra|medium', label: 'Astra · Medium', group: 'GPT-6 Astra' },
      { value: 'gpt-6-astra|high',   label: 'Astra · High',   group: 'GPT-6 Astra' },
      { value: 'gpt-6-astra|xhigh',  label: 'Astra · xHigh',  group: 'GPT-6 Astra' },
      { value: 'gpt-6-astra|max',    label: 'Astra · Max',    group: 'GPT-6 Astra' },
      { value: 'gpt-6-astra|ultra',  label: 'Astra · Ultra',  group: 'GPT-6 Astra' },
      // GPT-6 Sol
      { value: 'gpt-6-sol|low',    label: 'Sol · Low',    group: 'GPT-6 Sol' },
      { value: 'gpt-6-sol|medium', label: 'Sol · Medium', group: 'GPT-6 Sol' },
      { value: 'gpt-6-sol|high',   label: 'Sol · High',   group: 'GPT-6 Sol' },
      { value: 'gpt-6-sol|xhigh',  label: 'Sol · xHigh',  group: 'GPT-6 Sol' },
      { value: 'gpt-6-sol|max',    label: 'Sol · Max',    group: 'GPT-6 Sol' },
      { value: 'gpt-6-sol|ultra',  label: 'Sol · Ultra',  group: 'GPT-6 Sol' },
      // GPT-6 Luna
      { value: 'gpt-6-luna|low',    label: 'Luna · Low',    group: 'GPT-6 Luna' },
      { value: 'gpt-6-luna|medium', label: 'Luna · Medium', group: 'GPT-6 Luna' },
      { value: 'gpt-6-luna|high',   label: 'Luna · High',   group: 'GPT-6 Luna' },
      { value: 'gpt-6-luna|xhigh',  label: 'Luna · xHigh',  group: 'GPT-6 Luna' },
      { value: 'gpt-6-luna|max',    label: 'Luna · Max',    group: 'GPT-6 Luna' },
      // GPT-5.6 Luna
      { value: 'gpt-5.6-luna|low', label: 'Luna · Low', group: 'GPT-5.6 Luna' },
      { value: 'gpt-5.6-luna|medium', label: 'Luna · Medium', group: 'GPT-5.6 Luna' },
      { value: 'gpt-5.6-luna|high', label: 'Luna · High', group: 'GPT-5.6 Luna' },
      { value: 'gpt-5.6-luna|xhigh', label: 'Luna · xHigh', group: 'GPT-5.6 Luna' },
      { value: 'gpt-5.6-luna|max', label: 'Luna · Max', group: 'GPT-5.6 Luna' },
    ]
  },
  {
    id: 'ollama', label: 'Ollama', icon: icon('hardDrive', 13),
    models: [
      { value: 'qwen3.5:9b', label: 'qwen3.5 9b' },
      { value: 'llama3.1:8b', label: 'llama3.1 8b' },
      { value: 'gemma4:e4b', label: 'gemma4 e4b' },
      { value: 'gemma4:12b', label: 'gemma4 12b' },
      { value: 'qwen3.6:27b', label: 'qwen3.6 27b' },
      { value: 'qwen3.8:27b', label: 'qwen3.8 27b' },
      { value: 'qwen4:35b-a3b', label: 'qwen4 35b-a3b' },
      { value: 'muse-glimmer-1.5:30b', label: 'muse-glimmer-1.5 30b' },
      { value: 'mistral-small3.2:24b', label: 'mistral-small3.2 24b' },
      { value: 'phi4-reasoning:14b', label: 'phi4-reasoning 14b' },
      { value: 'deepseek-r1:8b', label: 'deepseek-r1 8b' },
      { value: 'custom_input', label: '직접 입력' }
    ]
  },
  {
    id: 'openai', label: 'OpenAI', icon: '✦',
    // Text-generation Chat Completions API models verified 2026-12-18:
    // https://developers.openai.com/api/docs/models
    // https://developers.openai.com/api/docs/deprecations
    // Excludes Responses-only Pro models and deprecated GPT-5/o3/GPT-4o/GPT-4.1 models.
    models: [
      { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
      { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
      { value: 'gpt-6-astra', label: 'GPT-6 Astra' },
      { value: 'gpt-6-sol', label: 'GPT-6 Sol' },
      { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
      { value: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
      { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
      { value: 'gpt-5.5', label: 'GPT-5.5' },
      { value: 'gpt-5.4', label: 'GPT-5.4' },
      { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
      { value: 'gpt-5.2', label: 'GPT-5.2' }
    ]
  },
  {
    id: 'claude', label: 'Anthropic Claude', icon: icon('cpu', 13),
    // https://platform.claude.com/docs/en/models/overview (2026-12-22)
    // https://platform.claude.com/docs/en/about-claude/model-deprecations
    // Excludes deprecated Claude Opus 4.5 and retired Claude Sonnet 4.5 / 4 / 3.x models.
    models: [
      { value: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
      { value: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
      { value: 'claude-fable-5', label: 'Claude Fable 5' },
      { value: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
      { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { value: 'claude-opus-5', label: 'Claude Opus 5' },
      { value: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
      { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { value: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
      { value: 'claude-opus-4-8', label: 'Claude Opus 4.8' },
      { value: 'claude-opus-4-7', label: 'Claude Opus 4.7' },
      { value: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
      { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
      { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' }
    ]
  },
  {
    id: 'gemini', label: 'Google Gemini', icon: icon('star', 13),
    // https://aistudio.google.com/docs/models (2026-12-21)
    // https://aistudio.google.com/docs/deprecations
    // Excludes deprecated Gemini 4 Argon (2026-12-15) and Gemini 3.1 Flash-Lite (2027-05-07).
    models: [
      { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
      { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
      { value: 'gemini-helium', label: 'Gemini Helium' },
      { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      { value: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
      { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
      { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (Preview)' },
      { value: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (Preview)' }
    ]
  }
]

let labModelCatalog = { enabled: false, models: [] }
window.addEventListener('lab-model-catalog', event => { labModelCatalog = event.detail })

class ProviderModelPicker {
  constructor(containerEl, { compact = false, defaultEffortOpen = false, enableApiEffort = false, initialProvider, initialModel, initialEffort, onChange } = {}) {
    if (!containerEl) {
      console.error('[ProviderModelPicker] containerEl is null, skipping init')
      return
    }
    this.container = containerEl
    this.compact = compact
    this.defaultEffortOpen = defaultEffortOpen
    this.enableApiEffort = Boolean(enableApiEffort)
    this.onChange = onChange || (() => {})
    this._provider = 'antigravity'
    this._model = 'gemini-4-hydrogen-medium'
    this._effortValue = null
    this._effortMode = null
    this._variants = []
    this._apiTiers = []
    this._build()
    if (initialProvider || initialModel || initialEffort !== undefined) {
      this.setValue(initialProvider, initialModel, initialEffort)
    } else {
      this._updateBtn()
    }
    this._bindClose()
    this._onLabCatalog = () => { this._updateBtn(); this.container.classList.remove('open') }
    this._onLocaleChanged = () => this._updateBtn()
    window.addEventListener('lab-model-catalog', this._onLabCatalog)
    document.addEventListener('easypaper:locale-changed', this._onLocaleChanged)
  }

  _build() {
    const c = this.container
    c.className = 'provider-picker' + (this.compact ? '' : ' picker-left picker-full-wrap')

    this._btn = document.createElement('button')
    this._btn.type = 'button'
    this._btn.className = 'provider-picker-btn' + (this.compact ? '' : ' picker-full')
    this._btn.innerHTML = `<span class="picker-icon"></span><span class="picker-label"></span><span class="picker-arrow" aria-hidden="true">${icon('chevronDown', 14)}</span>`

    this._panel = document.createElement('div')
    this._panel.className = 'provider-picker-panel'

    const dropdown = document.createElement('div')
    dropdown.className = 'provider-model-dropdown'
    dropdown.append(this._btn, this._panel)
    c.append(dropdown)
    this._effort = document.createElement('details')
    this._effort.className = 'picker-effort'
    this._effortSummary = document.createElement('summary')
    this._effortSummary.innerHTML = `<span class="picker-effort-chevron" aria-hidden="true">${icon('chevronRight', 13)}</span><span class="picker-effort-title"></span><span class="picker-effort-value"></span>`
    this._effortTitleEl = this._effortSummary.querySelector('.picker-effort-title')
    this._effortValueEl = this._effortSummary.querySelector('.picker-effort-value')
    this._effortBody = document.createElement('div')
    this._effortBody.className = 'picker-effort-body'
    this._effortTrackWrap = document.createElement('div')
    this._effortTrackWrap.className = 'picker-effort-slider-wrap'
    this._effortVisual = document.createElement('div')
    this._effortVisual.className = 'picker-effort-visual'
    this._effortVisual.setAttribute('aria-hidden', 'true')
    this._effortVisual.innerHTML = `<div class="picker-effort-track"><div class="picker-effort-fill"></div></div><div class="picker-effort-ticks"></div><div class="picker-effort-thumb"></div>`
    this._effortTicksEl = this._effortVisual.querySelector('.picker-effort-ticks')
    this._effortThumbEl = this._effortVisual.querySelector('.picker-effort-thumb')
    this._slider = document.createElement('input')
    this._slider.type = 'range'
    this._slider.min = '0'
    this._effortTrackWrap.append(this._effortVisual, this._slider)
    this._effortBody.append(this._effortTrackWrap)
    this._effort.append(this._effortSummary, this._effortBody)
    c.append(this._effort)
    this._effortSummary.addEventListener('click', () => {
      c.classList.remove('open', 'open-upward')
      resetFixedPickerPanel(this._panel)
      this._cleanupFloating?.()
    })
    this._effort.addEventListener('toggle', () => {
      if (this._effort.open) {
        c.classList.remove('open', 'open-upward')
        resetFixedPickerPanel(this._panel)
        this._cleanupFloating?.()
        this._syncEffortVisual(false)
        this._positionEffortPopover()
        this._bindEffortFloatingCleanup()
      } else {
        this._resetEffortPopover()
      }
    })
    this._slider.addEventListener('input', () => this._updateEffortCaption(true))
    this._slider.addEventListener('change', () => {
      if (this._effortMode === 'api') {
        this._effortValue = this._apiTiers[this._slider.valueAsNumber] || null
        this._updateEffortCaption()
        this.onChange(this._provider, this._model, this._effortValue)
      } else if (this._variants?.length) {
        this._model = this._variants[this._slider.valueAsNumber].value
        if (this.enableApiEffort) {
          this._effortValue = extractVariantEffort(this._variants[this._slider.valueAsNumber])
          this.onChange(this._provider, this._model, this._effortValue)
        } else {
          this.onChange(this._provider, this._model)
        }
      }
    })

    this._btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const isOpen = c.classList.contains('open')
      document.querySelectorAll('.provider-picker.open').forEach(p => {
        p.classList.remove('open', 'open-upward')
        resetFixedPickerPanel(p.querySelector('.provider-picker-panel'))
      })
      this._cleanupFloating?.()
      if (!isOpen) {
        this._effort.open = false
        this._rebuildPanel()
        c.classList.add('open')
        const kebabMenu = c.closest('.kebab-menu')
        if (kebabMenu) {
          positionFixedPickerPanel(this._btn, this._panel, c)
          const onScroll = () => {
            c.classList.remove('open', 'open-upward')
            resetFixedPickerPanel(this._panel)
            this._cleanupFloating?.()
          }
          const onResize = () => {
            if (!c.classList.contains('open')) { this._cleanupFloating?.(); return }
            positionFixedPickerPanel(this._btn, this._panel, c)
          }
          kebabMenu.addEventListener('scroll', onScroll)
          window.addEventListener('resize', onResize)
          this._cleanupFloating = () => {
            kebabMenu.removeEventListener('scroll', onScroll)
            window.removeEventListener('resize', onResize)
            this._cleanupFloating = null
          }
        }
      } else if (this.defaultEffortOpen && !this._effort.hidden) {
        this._effort.open = true
      }
    })
  }

  _rebuildPanel() {
    this._panel.innerHTML = ''
    if (labModelCatalog.enabled) {
      const models = [
        ...labModelCatalog.cliProviders.flatMap(provider => provider.models.map(model => ({ provider: provider.id, model: model.value, label: `${provider.label} · ${model.label}`, available: true }))),
        ...labModelCatalog.models.map(model => ({ ...model, label: `${model.name} · ${model.model} — ${model.state}` })),
      ]
      for (const model of models) {
        const button = document.createElement('button')
        button.type = 'button'; button.className = 'picker-model-item'; button.textContent = model.label
        button.disabled = !model.available
        button.onclick = async () => {
          try {
            const response = await fetch('/api/me/model-settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: model.provider, model: model.model, server_id: model.server_id || null }) })
            if (!response.ok) throw new Error((await response.json()).detail)
            labModelCatalog.preference = await response.json()
            window.dispatchEvent(new Event('lab-mode-changed'))
            this.container.classList.remove('open')
            if (!model.server_id) showToast(t('settings:labLoginRequired'), 'info')
          } catch (error) { showToast(error.message, 'error') }
        }
        this._panel.append(button)
      }
      return
    }

    // API Key가 입력되었거나 서버에 저장되었는지 확인
    const isKeyAvailable = el => Boolean(el && (el.value.trim() || (el.dataset.configured === 'true' && el.dataset.deleteRequested !== 'true')))
    const hasOpenAIKey = isKeyAvailable(settingOpenAIKey)
    const hasGeminiKey = isKeyAvailable(settingGeminiKey)
    const hasClaudeKey = isKeyAvailable(settingClaudeKey)
    const downloaded = state.availableOllamaModels || []

    // Ollama 다운로드 모델 매칭을 처리하기 위한 헬퍼 함수
    const isMatch = (installed, baseValue) => isOllamaModelMatch(installed, baseValue)


    // 지금 바로 사용 가능한(=키가 있거나, CLI가 감지됐거나, 모델이 받아져 있는) 공급자인지 여부
    const isProviderAvailable = (providerId) => {
      if (providerId === 'antigravity') return state.cliAvailability?.antigravity === true
      if (providerId === 'claude_code') return state.cliAvailability?.claude_code === true
      if (providerId === 'codex') return state.cliAvailability?.codex === true
      if (providerId === 'ollama') return downloaded.length > 0
      if (providerId === 'openai') return hasOpenAIKey
      if (providerId === 'gemini') return hasGeminiKey
      if (providerId === 'claude') return hasClaudeKey
      return false
    }

    let config = PROVIDER_CONFIG.filter(p => {
      // 뷰어/채팅 등 컴팩트 선택기에서는 사용 불가능한 CLI 공급자를 목록에서 아예 숨겨
      // 목록을 짧게 유지한다. 설정 화면에서는 아직 설정 전인 공급자도 볼 수 있어야
      // 하므로 숨기지 않고 아래에서 정렬 + "사용가능" 칩으로만 구분한다.
      if (!this.compact) return true
      if (p.id === 'antigravity') return state.cliAvailability?.antigravity !== false
      if (p.id === 'claude_code') return state.cliAvailability?.claude_code !== false
      if (p.id === 'codex') return state.cliAvailability?.codex !== false
      return true
    }).map(p => {
      if (p.id === 'ollama') {
        const baseModels = p.models
        if (this.compact) {
          // 뷰어 및 사이드바: 실제 다운로드된 모델만 띄움
          const activeModels = []
          const activeLabels = new Set()
          downloaded.forEach(m => {
            if (m === 'custom_input') return
            const base = baseModels.find(bm => isMatch(m, bm.value))
            const label = base ? base.label : m
            if (!activeLabels.has(label)) {
              activeLabels.add(label)
              activeModels.push({ value: m, label: label })
            }
          })
          return {
            ...p,
            models: activeModels
          }
        } else {
          // 설정창: 기본 제공 모델(설치 여부 표시) + 기타 다운로드된 모델 + 직접입력 옵션
          const modelsToShow = baseModels.map(bm => {
            if (bm.value === 'custom_input') {
              return bm
            }
            const isInstalled = downloaded.some(m => isMatch(m, bm.value))
            return {
              value: bm.value,
              label: `${bm.label} ${isInstalled ? '(설치됨)' : '(미설치 - 클릭 시 다운로드)'}`,
              installed: isInstalled
            }
          })
          downloaded.forEach(m => {
            if (!baseModels.some(bm => isMatch(m, bm.value))) {
              if (!modelsToShow.some(ts => isMatch(m, ts.value))) {
                modelsToShow.push({
                  value: m,
                  label: `${m} (설치됨)`,
                  installed: true
                })
              }
            }
          })
          return { ...p, models: modelsToShow }
        }
      }
      return p
    })

    if (this.compact) {
      // 뷰어에서는 API 키가 들어있는 공급업체만 띄우도록 필터링
      config = config.map(p => {
        if (p.id === 'openai' && !hasOpenAIKey) return { ...p, models: [] }
        if (p.id === 'gemini' && !hasGeminiKey) return { ...p, models: [] }
        if (p.id === 'claude' && !hasClaudeKey) return { ...p, models: [] }
        return p
      }).filter(p => p.models.length > 0)
    } else {
      // 설정 화면: 지금 바로 사용 가능한 공급자를 먼저 나열 (그룹 내 상대 순서는 유지)
      config = config
        .map(p => ({ ...p, available: isProviderAvailable(p.id) }))
        .sort((a, b) => (b.available - a.available))
    }

    config.forEach((prov, i) => {
      if (i > 0) {
        const div = document.createElement('div')
        div.className = 'picker-divider'
        this._panel.appendChild(div)
      }
      const group = document.createElement('div')
      group.className = 'picker-group'

      const header = document.createElement('div')
      header.className = 'picker-group-header'
      const availableChipHtml = prov.available ? `<span class="picker-available-chip">사용가능</span>` : ''
      header.innerHTML = `<span class="g-icon">${prov.icon}</span><span>${prov.label}</span>${availableChipHtml}`
      group.appendChild(header)

      const models = prov.models.length > 0 ? prov.models : [{ value: '', label: '모델 없음' }]
      const families = new Map()
      for (const model of models) {
        const key = model.group && model.label.includes(' · ') ? model.group : model.value
        if (!families.has(key)) families.set(key, [])
        families.get(key).push(model)
      }
      families.forEach(variants => {
        const selected = variants.find(v => this._provider === prov.id && this._model === v.value)
        const m = selected || variants.find(v => v.label.endsWith(' · Medium')) || variants[0]
        const item = document.createElement('div')
        item.className = 'picker-model-item' + (this._provider === prov.id && this._model === m.value ? ' selected' : '')
        item.style.position = 'relative'
        item.textContent = variants.length > 1 ? m.group : m.label
        if (m.value) {
          item.addEventListener('click', async (e) => {
            e.stopPropagation()

            // 직접 모델명 입력 추가 옵션 처리
            if (m.value === 'custom_input') {
              this.container.classList.remove('open')

              // 1. 설정 모달 열기
              await loadFeatureNamespaces('settings')
              if (settingsModal) {
                openOverlayModal(settingsModal)
              }

              // 2. 외부 진입 식별자(tab-model)를 유지해 AI·모델 카테고리 활성화
              activateSettingsCategory('tab-model')

              // 3. Ollama 다운로드 섹션 보이기 및 스크롤
              if (pullModelSection) {
                pullModelSection.classList.remove('hidden')
                setTimeout(() => {
                  pullModelSection.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }, 100)
              }

              // 4. 입력 텍스트 상자 포커싱
              if (settingPullModelName) {
                settingPullModelName.focus()
                settingPullModelName.style.outline = '2px solid var(--accent-mid)'
                setTimeout(() => {
                  settingPullModelName.style.outline = 'none'
                }, 1500)
              }
              showToast('아래 "Ollama 모델명 직접 입력"란에 모델명을 적고 다운로드 버튼을 눌러주세요.', 'info')
              return
            }

            // Ollama 미설치 모델 다운로드 처리
            if (prov.id === 'ollama' && !this.compact) {
              const isInstalled = downloaded.some(dm => isMatch(dm, m.value))
              if (!isInstalled) {
                const ok = await showCustomConfirm(`'${m.label.split(' ')[0]}' (${m.value}) 모델이 설치되어 있지 않습니다. 다운로드하시겠습니까?\n(설정 창 하단에서 다운로드 진행 상태를 보실 수 있습니다)`, { title: '모델 다운로드', confirmText: '다운로드', danger: false })
                if (ok) {
                  this.container.classList.remove('open')
                  settingPullModelName.value = m.value
                  settingPullModelBtn.click()
                }
                return
              }
            }

            this._provider = prov.id
            this._model = m.value
            if (this.enableApiEffort) {
              this._effortValue = this._syncEffortForSelection(prov.id, m.value, this._effortValue)
            }
            this._updateBtn()
            this.container.classList.remove('open')
            if (this.enableApiEffort) {
              this.onChange(prov.id, m.value, this._getEffectiveEffort())
            } else {
              this.onChange(prov.id, m.value)
            }
          })
        }
        group.appendChild(item)

      })
      this._panel.appendChild(group)
    })
  }

  _syncEffortForSelection(provider, model, preferredEffort) {
    const prov = PROVIDER_CONFIG.find(p => p.id === provider)
    const found = prov?.models.find(m => m.value === model)
    if (found && found.group && found.label.includes(' · ')) {
      return extractVariantEffort(found)
    }
    if (this.enableApiEffort) {
      return normalizeApiEffort(preferredEffort, getApiEffortTiers(provider, model))
    }
    return null
  }

  _getEffectiveEffort() {
    if (!this.enableApiEffort || labModelCatalog.enabled) return null
    if (this._effortMode === 'variant') {
      return extractVariantEffort(this._variants?.[this._slider.valueAsNumber])
    }
    if (this._effortMode === 'api') {
      return this._effortValue
    }
    return null
  }

  _positionEffortPopover() {
    if (!this._effort?.open || !this._effortSummary || !this._effortBody) return
    const triggerRect = this._effortSummary.getBoundingClientRect()
    if (!triggerRect.width && !triggerRect.height) return

    const body = this._effortBody
    body.classList.add('is-floating-popover')
    body.style.position = 'fixed'
    body.style.left = '0px'
    body.style.top = '0px'
    body.style.right = 'auto'
    body.style.bottom = 'auto'

    const origin = body.getBoundingClientRect()
    body.style.left = '100px'
    const ratio = (body.getBoundingClientRect().left - origin.left) / 100 || 1
    body.style.left = '0px'

    const minWidthPx = Math.max(216, Math.round(triggerRect.width / ratio))
    const maxViewportWidth = Math.max(180, Math.floor((window.innerWidth - 16 * ratio) / ratio))
    body.style.width = `${Math.min(minWidthPx, maxViewportWidth)}px`

    const rect = body.getBoundingClientRect()
    const margin = 8 * ratio
    const gap = 8 * ratio
    const left = Math.max(margin, Math.min(triggerRect.left, window.innerWidth - rect.width - margin))

    const spaceBelow = window.innerHeight - triggerRect.bottom - gap - margin
    const spaceAbove = triggerRect.top - gap - margin
    const openUpward = spaceBelow < rect.height && spaceAbove > spaceBelow
    this._effort.classList.toggle('is-popover-upward', openUpward)

    const top = openUpward
      ? Math.max(margin, triggerRect.top - gap - rect.height)
      : Math.min(window.innerHeight - rect.height - margin, triggerRect.bottom + gap)

    body.style.left = `${(left - origin.left) / ratio}px`
    body.style.top = `${(top - origin.top) / ratio}px`
  }

  _resetEffortPopover() {
    this._cleanupEffortFloating?.()
    if (!this._effortBody) return
    this._effort?.classList.remove('is-popover-upward')
    this._effortBody.classList.remove('is-floating-popover')
    this._effortBody.style.position = ''
    this._effortBody.style.left = ''
    this._effortBody.style.top = ''
    this._effortBody.style.right = ''
    this._effortBody.style.bottom = ''
    this._effortBody.style.width = ''
  }

  _bindEffortFloatingCleanup() {
    this._cleanupEffortFloating?.()
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && this._effort.open) {
        e.stopPropagation()
        this._effort.open = false
        this._effortSummary?.focus()
      }
    }
    const onResize = () => {
      if (!this._effort.open) { this._cleanupEffortFloating?.(); return }
      this._positionEffortPopover()
    }
    const onScroll = (e) => {
      if (!this._effort.open) { this._cleanupEffortFloating?.(); return }
      if (this._effortBody?.contains(e.target)) return
      this._positionEffortPopover()
    }
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    this._cleanupEffortFloating = () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
      this._cleanupEffortFloating = null
    }
  }

  _syncEffortVisual(animateStep = false) {
    if (!this._effortTrackWrap || !this._slider) return
    const max = Math.max(0, Number(this._slider.max || 0))
    const val = Math.max(0, Math.min(max, Number(this._slider.value || 0)))
    const ratio = max > 0 ? val / max : 0
    const pct = `${ratio * 100}%`
    this._effortTrackWrap.style.setProperty('--effort-ratio', String(ratio))
    this._effortTrackWrap.style.setProperty('--range-pct', pct)
    if (this._effortTicksEl) {
      const count = max + 1
      if (this._effortTicksEl.childElementCount !== count) {
        this._effortTicksEl.replaceChildren()
        for (let i = 0; i < count; i++) {
          const tick = document.createElement('span')
          tick.className = 'picker-effort-tick'
          this._effortTicksEl.append(tick)
        }
      }
      ;[...this._effortTicksEl.children].forEach((tick, i) => {
        tick.classList.toggle('is-passed', i <= val)
        tick.classList.toggle('is-current', i === val)
      })
    }
    if (animateStep && !prefersReducedMotion()) {
      if (this._effortThumbEl?.animate) {
        this._effortThumbEl.classList.remove('is-snapped')
        void this._effortThumbEl.offsetWidth
        this._effortThumbEl.classList.add('is-snapped')
      }
      if (this._effortValueEl?.animate) {
        this._effortValueEl.animate(
          [
            { opacity: 0.45, transform: 'translateY(3px) scale(0.94)' },
            { opacity: 1, transform: 'translateY(0) scale(1)' },
          ],
          { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        )
      }
    }
  }

  _updateEffortCaption(animateStep = false) {
    const rawTitle = t('settings:reasoningEffort')
    if (rawTitle === 'reasoningEffort' && !this._settingsNsRequested) {
      this._settingsNsRequested = true
      loadNamespaces(['settings']).then(() => this._updateBtn())
    }
    const title = rawTitle && rawTitle !== 'reasoningEffort' ? rawTitle : 'Reasoning effort'
    const level = this._effortMode === 'api'
      ? formatEffortTierLabel(this._apiTiers[this._slider.valueAsNumber])
      : this._variants[this._slider.valueAsNumber]?.label.split(' · ').pop() || ''
    const prevLevel = this._effortValueEl?.textContent
    if (this._effortTitleEl && this._effortValueEl) {
      this._effortTitleEl.textContent = title
      this._effortValueEl.textContent = level
      this._effortValueEl.hidden = !level
    } else {
      this._effortSummary.textContent = [title, level].filter(Boolean).join(' · ')
    }
    this._slider.setAttribute('aria-label', title)
    this._slider.setAttribute('aria-valuetext', level)
    syncRangeInputProgress(this._slider)
    this._syncEffortVisual(animateStep && prevLevel !== level)
  }

  _updateBtn() {
    this._effort.hidden = true
    this._effortMode = null
    this._variants = []
    this._apiTiers = []
    if (labModelCatalog.enabled) {
      this._btn.querySelector('.picker-label').textContent = labModelCatalog.preference?.model || t('settings:labChooseModel')
      return
    }
    const prov = PROVIDER_CONFIG.find(p => p.id === this._provider)
    const provIcon = prov ? prov.icon : '?'
    const provShort = prov ? (prov.label === 'Google Gemini' ? 'Gemini' : prov.label === 'Anthropic Claude' ? 'Claude' : prov.label.split(' ')[0]) : this._provider
    let modelLabel = this._model || '(선택 안 됨)'
    const found = prov?.models.find(m => m.value === this._model)
    if (found) {
      modelLabel = found.label.replace(' (설치됨)', '').replace(' (미설치 - 클릭 시 다운로드)', '')
      if (found.group && found.label.includes(' · ')) {
        this._effortMode = 'variant'
        this._variants = prov.models.filter(model => model.group === found.group)
        this._slider.max = String(this._variants.length - 1)
        this._slider.value = String(this._variants.indexOf(found))
        this._effort.hidden = false
        if (this.defaultEffortOpen) this._effort.open = true
        this._updateEffortCaption()
        modelLabel = found.group
      }
    }
    if (this.enableApiEffort && this._effortMode !== 'variant') {
      const tiers = getApiEffortTiers(this._provider, this._model)
      if (tiers.length > 0) {
        this._effortMode = 'api'
        this._apiTiers = tiers
        this._effortValue = normalizeApiEffort(this._effortValue, tiers)
        this._slider.max = String(tiers.length - 1)
        this._slider.value = String(tiers.indexOf(this._effortValue))
        this._effort.hidden = false
        if (this.defaultEffortOpen) this._effort.open = true
        this._updateEffortCaption()
      } else {
        this._effortValue = null
      }
    }
    this._btn.querySelector('.picker-icon').innerHTML = provIcon
    this._btn.querySelector('.picker-label').textContent = [provShort, modelLabel.replace(/\s*·\s*$/, '')].filter(Boolean).join(' · ')
    this._btn.title = `${prov ? prov.label : this._provider} / ${modelLabel}`
  }

  _bindClose() {
    this._onDocClick = (e) => {
      if (!this.container.contains(e.target)) {
        if (this.container.classList.contains('open')) {
          this.container.classList.remove('open', 'open-upward')
          resetFixedPickerPanel(this._panel)
          this._cleanupFloating?.()
        }
        if (this._effort?.open) {
          this._effort.open = false
        }
      } else if (this._effort?.open && !this._effort.contains(e.target)) {
        this._effort.open = false
      }
    }
    document.addEventListener('click', this._onDocClick)
  }

  destroy() {
    this._cleanupFloating?.()
    this._cleanupEffortFloating?.()
    if (this._onLabCatalog) window.removeEventListener('lab-model-catalog', this._onLabCatalog)
    if (this._onLocaleChanged) document.removeEventListener('easypaper:locale-changed', this._onLocaleChanged)
    if (this._onDocClick) document.removeEventListener('click', this._onDocClick)
    this.container?.replaceChildren()
  }

  getValue() {
    if (!this.enableApiEffort) {
      return { provider: this._provider, model: this._model }
    }
    if (labModelCatalog.enabled) {
      return {
        provider: labModelCatalog.preference?.provider || this._provider,
        model: labModelCatalog.preference?.model || this._model,
        effort: null,
      }
    }
    return {
      provider: this._provider,
      model: this._model,
      effort: this._getEffectiveEffort(),
    }
  }

  setValue(provider, model, effort) {
    this._provider = provider || 'antigravity'
    const prov = PROVIDER_CONFIG.find(p => p.id === this._provider)
    if (model) {
      this._model = model
    } else if (prov && prov.models.length > 0) {
      this._model = prov.models[0].value
    } else {
      this._model = ''
    }
    if (this.enableApiEffort) {
      if (prov && effort !== undefined && effort !== null) {
        const found = prov.models.find(m => m.value === this._model)
        if (found?.group && found.label.includes(' · ')) {
          const variants = prov.models.filter(m => m.group === found.group)
          const matched = findVariantForEffort(variants, effort)
          if (matched) this._model = matched.value
        }
      }
      this._effortValue = this._syncEffortForSelection(this._provider, this._model, effort)
    }
    this._updateBtn()
  }
}

function mountPaper2CodeModelPicker(containerEl, {
  compact = true,
  initialProvider,
  initialModel,
  initialEffort,
  enableApiEffort = true,
  onChange,
} = {}) {
  if (!containerEl) return null
  const chatVal = settingChatPicker?.getValue?.() || {}
  const defVal = settingDefaultAiPicker?.getValue?.() || {}
  const resolvedProvider = initialProvider || chatVal.provider || defVal.provider || 'antigravity'
  const resolvedModel = initialModel || (initialProvider ? undefined : (chatVal.model || defVal.model))
  const picker = new ProviderModelPicker(containerEl, {
    compact,
    enableApiEffort,
    initialProvider: resolvedProvider,
    initialModel: resolvedModel,
    initialEffort,
    onChange,
  })
  return {
    getValue: () => picker.getValue(),
    setValue: (provider, model, effort) => picker.setValue(provider, model, effort),
    destroy: () => picker.destroy(),
  }
}

// 뷰어용 2개와 설정 화면용 계층형 모델 선택기를 초기화한다.
const viewerTransPicker = new ProviderModelPicker($('viewer-trans-provider'), {
  compact: true,
  onChange: (provider, model) => changeProviderAndModel('trans', provider, model)
})

// Every AI panel conversation but Paper2Code's answers with the chat model, so they share this picker.
const aiPanelProvider = Object.assign(document.createElement('div'), { id: 'ai-panel-provider' })
const chatSidebarPicker = new ProviderModelPicker(aiPanelProvider, {
  compact: true,
  onChange: (provider, model) => changeProviderAndModel('chat', provider, model)
})

// The paper2code kind's composer tools: its own per-request picker with effort, seeded from the
// chat setting; a change stays with code chat and is not saved to settings.
const paper2codeAiProvider = Object.assign(document.createElement('div'), { id: 'ai-panel-paper2code-provider' })
const paper2codeChatPicker = new ProviderModelPicker(paper2codeAiProvider, { compact: true, enableApiEffort: true })
let whiteboardAiPicker = null

const _PDF_DOC_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>`
const _TRASH_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`

class PdfParserPicker {
  constructor(containerEl, { onChange } = {}) {
    if (!containerEl) return
    this.container = containerEl
    this.onChange = onChange || (() => {})
    this._selectedId = 'pymupdf'
    this._parsers = []
    this._build()
    this._bindClose()
  }

  _build() {
    const c = this.container
    c.className = 'provider-picker picker-left picker-full-wrap'

    this._btn = document.createElement('button')
    this._btn.type = 'button'
    this._btn.className = 'provider-picker-btn picker-full'
    this._btn.innerHTML = `<span class="picker-icon">${_PDF_DOC_SVG}</span><span class="picker-label">PyMuPDF (fitz) - [기본] (0 MB)</span><span class="picker-arrow" aria-hidden="true">${icon('chevronDown', 14)}</span>`

    this._panel = document.createElement('div')
    this._panel.className = 'provider-picker-panel'

    c.appendChild(this._btn)
    c.appendChild(this._panel)

    this._btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const isOpen = c.classList.contains('open')
      document.querySelectorAll('.provider-picker.open').forEach(p => p.classList.remove('open'))
      if (!isOpen) {
        this._rebuildPanel()
        c.classList.add('open')
      }
    })
  }

  setParsersData(parsers, currentId) {
    this._parsers = parsers || []
    if (currentId) this._selectedId = currentId
    this._updateBtn()
  }

  _rebuildPanel() {
    this._panel.innerHTML = ''
    const list = this._parsers.length > 0 ? this._parsers : Object.values(PARSER_FALLBACK_META)

    const group = document.createElement('div')
    group.className = 'picker-group'

    const header = document.createElement('div')
    header.className = 'picker-group-header'
    header.innerHTML = `<span class="g-icon">${_PDF_DOC_SVG}</span><span>PDF 파서 엔진 목록</span>`
    group.appendChild(header)

    list.forEach(p => {
      const item = document.createElement('div')
      item.className = 'picker-model-item' + (this._selectedId === p.id ? ' selected' : '')

      const badgeHtml = p.installed
        ? `<span class="picker-available-chip" style="margin-left:auto;">설치됨</span>`
        : `<span style="margin-left:auto;font-size:11px;color:var(--text-muted);">${p.size_info || '미설치'}</span>`

      item.innerHTML = `<div style="display:flex;align-items:center;width:100%;gap:8px;"><span>${p.name}</span>${badgeHtml}</div>`

      item.addEventListener('click', (e) => {
        e.stopPropagation()
        this._selectedId = p.id
        this._updateBtn()
        this.container.classList.remove('open')
        this.onChange(p.id)
      })
      group.appendChild(item)
    })

    this._panel.appendChild(group)
  }

  _updateBtn() {
    const p = (this._parsers && this._parsers.find(item => item.id === this._selectedId)) || PARSER_FALLBACK_META[this._selectedId] || PARSER_FALLBACK_META.pymupdf
    const label = p ? `${p.name} - ${p.installed ? '[설치됨]' : `[미설치 - ${p.size_info}]`}` : this._selectedId
    if (this._btn) {
      this._btn.querySelector('.picker-icon').innerHTML = _PDF_DOC_SVG
      this._btn.querySelector('.picker-label').textContent = label
    }
  }

  _bindClose() {
    document.addEventListener('click', (e) => {
      if (!this.container.contains(e.target)) {
        if (this.container.classList.contains('open')) {
          this.container.classList.remove('open')
          if (this.defaultEffortOpen && !this._effort.hidden) {
            this._effort.open = true
          }
        }
      }
    })
  }

  getValue() {
    return this._selectedId
  }

  setValue(val) {
    if (val) {
      this._selectedId = val
      this._updateBtn()
    }
  }
}

const settingDefaultAiPicker = new ProviderModelPicker($('setting-default-ai-provider'), {
  compact: false,
  onChange: () => { applyDefaultModelToChildren(); autoSaveSystemSettings() }
})

const settingTransPicker = new ProviderModelPicker($('setting-trans-provider'), {
  compact: false,
  onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() }
})

const settingChatPicker = new ProviderModelPicker($('setting-chat-provider'), {
  compact: false,
  onChange: (provider) => {
    updateActiveChatEngineFromProvider(provider)
    updateSettingsUIVisibility()
    autoSaveSystemSettings()
  }
})

const settingAnalysisPicker = new ProviderModelPicker($('setting-analysis-provider'), {
  compact: false,
  onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() }
})

const settingLibraryPicker = new ProviderModelPicker($('setting-library-provider'), {
  compact: false,
  onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() }
})

const settingWhiteboardPicker = new ProviderModelPicker($('setting-whiteboard-provider'), {
  compact: false,
  onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() }
})

const settingPaper2CodePicker = new ProviderModelPicker($('setting-paper2code-provider'), {
  compact: false,
  onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() }
})

const settingFigurePicker = new ProviderModelPicker($('setting-figure-provider'), {
  compact: false,
  onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() }
})

// marker와 mineru는 상충하는 transformers 버전이 필요하다. 서버 배포는 venv,
// Tauri 배포는 앱 데이터의 엔진별 패키지 폴더로 격리한다. Tauri에서는
// 어떤 엔진 전환도 앱을 재실행해 선택 엔진의 의존성만 로드한다.
let currentSavedPdfEngine = 'pymupdf'

// autoSaveSystemSettings 결과에 restarting이 담겨 있으면(설정 저장 API가
// 재시작이 트리거됐음을 알려준 것) 재시작 완료를 기다렸다가 새로고침한다.
async function maybeHandlePdfEngineRestart(res) {
  if (!res || !res.restarting) return false

  showToast(res.message || 'PDF 파서 엔진 적용을 위해 재시작합니다…', 'info')
  if (res.restart_mode === 'desktop_app' && isTauriDesktop) {
    try {
      // 앱 종료 이벤트에서 현재 sidecar를 정리한 뒤 새 프로세스를 시작한다.
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await new Promise(resolve => setTimeout(resolve, 500))
      await relaunch()
      return true
    } catch (err) {
      showToast('앱 재시작 실패: ' + (err.message || err), 'error')
      return false
    }
  }

  await waitForServerRestartAndReload()
  return true
}

const settingPdfParserPicker = new PdfParserPicker($('setting-pdf-parser-picker'), {
  onChange: async (selectedId) => {
    clearParserInlineProgress()
    updateParserCardInfo(selectedId)
    const parser = pdfParsersData.find(p => p.id === selectedId) || PARSER_FALLBACK_META[selectedId]
    // 설치된 파서만 즉시 엔진 변경 저장. 미설치 파서는 카드의 [패키지 설치] 버튼을 눌러야 함.
    if (parser && parser.installed) {
      const needsRestartWarning = selectedId !== currentSavedPdfEngine &&
        (isTauriDesktop || selectedId === 'mineru' || currentSavedPdfEngine === 'mineru')
      if (needsRestartWarning) {
        const ok = await showCustomConfirm(
          `[${parser.name}](으)로 전환하면 ${isTauriDesktop ? '앱' : '서버'}이 재시작됩니다(약 3~5초 소요). 지금 진행 중인 번역이 있다면 중단될 수 있습니다. 계속할까요?`,
          { title: 'PDF 파서 엔진 전환', confirmText: '전환 및 재시작', danger: true }
        )
        if (!ok) {
          settingPdfParserPicker.setParsersData(pdfParsersData, currentSavedPdfEngine)
          updateParserCardInfo(currentSavedPdfEngine)
          return
        }
      }
      const res = await autoSaveSystemSettings({ silent: needsRestartWarning, fields: { pdf_parser_engine: selectedId } })
      if (!res) {
        settingPdfParserPicker.setParsersData(pdfParsersData, currentSavedPdfEngine)
        updateParserCardInfo(currentSavedPdfEngine)
        return
      }
      currentSavedPdfEngine = selectedId
      const restarting = await maybeHandlePdfEngineRestart(res)
      if (!restarting) showToast(`PDF 파서 엔진이 [${parser.name}]로 설정되었습니다.`, 'success')
    }
  }
})

const modelSettingChildren = [
  { checkbox: settingTransSameAsDefault, picker: settingTransPicker, containerId: 'setting-trans-provider' },
  { checkbox: settingAnalysisSameAsDefault, picker: settingAnalysisPicker, containerId: 'setting-analysis-provider' },
  { checkbox: settingChatSameAsDefault, picker: settingChatPicker, containerId: 'setting-chat-provider' },
  { checkbox: settingLibrarySameAsDefault, picker: settingLibraryPicker, containerId: 'setting-library-provider' },
  { checkbox: settingWhiteboardSameAsDefault, picker: settingWhiteboardPicker, containerId: 'setting-whiteboard-provider' },
  { checkbox: settingPaper2CodeSameAsDefault, picker: settingPaper2CodePicker, containerId: 'setting-paper2code-provider' },
  { checkbox: settingFigureSameAsDefault, picker: settingFigurePicker, containerId: 'setting-figure-provider' },
]

function applyDefaultModelToChild(child) {
  const checked = !!(child.checkbox && child.checkbox.checked)
  if (checked) {
    const { provider, model } = settingDefaultAiPicker.getValue()
    child.picker.setValue(provider, model)
    if (child.picker === settingChatPicker && provider !== 'openai') {
      updateActiveChatEngineFromProvider(provider)
    } else if (child.picker === settingChatPicker && provider === 'openai' && state.activeChatEngine !== 'vllm') {
      updateActiveChatEngineFromProvider(provider)
    }
  }
  const container = $(child.containerId)
  if (container) {
    container.style.opacity = checked ? '0.5' : ''
    container.style.pointerEvents = checked ? 'none' : ''
  }
}

function applyDefaultModelToChildren() {
  modelSettingChildren.forEach(applyDefaultModelToChild)
  updateSettingsUIVisibility()
}

modelSettingChildren.forEach(child => {
  if (child.checkbox) {
    child.checkbox.addEventListener('change', () => {
      applyDefaultModelToChild(child)
      updateSettingsUIVisibility()
    })
  }
})

const POPULAR_MODELS = {} // kept for backward compat

function updateModelDropdown(provider, selectEl, customGroupEl, customInputEl, currentModel, availableOllamaModels = []) {
  selectEl.innerHTML = ''

  let models = []
  if (provider === 'ollama') {
    models = availableOllamaModels.map(m => ({ value: m, text: m }))
  } else if (POPULAR_MODELS[provider]) {
    models = [...POPULAR_MODELS[provider]]
  }

  models.forEach(m => {
    const opt = document.createElement('option')
    opt.value = m.value
    opt.textContent = m.text
    selectEl.appendChild(opt)
  })

  const customOpt = document.createElement('option')
  customOpt.value = 'custom'
  customOpt.textContent = '직접 입력…'
  selectEl.appendChild(customOpt)

  if (currentModel) {
    const found = models.some(m => m.value === currentModel)
    if (found) {
      selectEl.value = currentModel
      customGroupEl.classList.add('hidden')
      customInputEl.value = ''
    } else {
      selectEl.value = 'custom'
      customGroupEl.classList.remove('hidden')
      customInputEl.value = currentModel
    }
  } else {
    if (models.length > 0) {
      selectEl.value = models[0].value
      customGroupEl.classList.add('hidden')
      customInputEl.value = ''
    } else {
      selectEl.value = 'custom'
      customGroupEl.classList.remove('hidden')
      customInputEl.value = ''
    }
  }
}

function updateSettingsUIVisibility() {
  const defaultVal = settingDefaultAiPicker ? settingDefaultAiPicker.getValue() : { provider: 'antigravity' }
  const transVal = settingTransPicker ? settingTransPicker.getValue() : { provider: 'antigravity' }
  const chatVal = settingChatPicker ? settingChatPicker.getValue() : { provider: 'antigravity' }
  const analysisVal = settingAnalysisPicker ? settingAnalysisPicker.getValue() : chatVal
  const libraryVal = settingLibraryPicker ? settingLibraryPicker.getValue() : analysisVal
  const whiteboardVal = settingWhiteboardPicker ? settingWhiteboardPicker.getValue() : chatVal
  const paper2codeVal = settingPaper2CodePicker ? settingPaper2CodePicker.getValue() : analysisVal
  const figureVal = settingFigurePicker ? settingFigurePicker.getValue() : analysisVal

  const providers = new Set([defaultVal.provider, transVal.provider, chatVal.provider, analysisVal.provider, libraryVal.provider, whiteboardVal.provider, paper2codeVal.provider, figureVal.provider])

  // 1. Ollama 주소 (로컬 AI 사용 시) 표시 여부
  const hostGroup = $('setting-ollama-host-group')
  if (hostGroup) {
    hostGroup.style.display = providers.has('ollama') ? 'grid' : 'none'
  }
  syncA2uiSettingsControls()

  // 2. Ollama 모델 다운로드 섹션 표시 여부 (설치 여부에 따라 refreshOllamaInstallUI에서 최종 결정)
  if (providers.has('ollama')) {
    refreshOllamaInstallUI()
  } else {
    pullModelSection.classList.add('hidden')
    ollamaInstallSection.classList.add('hidden')
  }

  // 3. API Keys 섹션 표시 여부
  const keysSection = $('setting-apikeys-section')
  const openaiGroup = $('setting-openai-key-group')
  const geminiGroup = $('setting-gemini-key-group')
  const claudeGroup = $('setting-claude-key-group')
  const githubGroup = $('setting-github-token-group')

  let showSection = false

  if (openaiGroup) {
    if (providers.has('openai')) {
      openaiGroup.style.display = 'grid'
      showSection = true
    } else {
      openaiGroup.style.display = 'none'
    }
  }

  if (geminiGroup) {
    if (providers.has('gemini')) {
      geminiGroup.style.display = 'grid'
      showSection = true
    } else {
      geminiGroup.style.display = 'none'
    }
  }

  if (claudeGroup) {
    if (providers.has('claude')) {
      claudeGroup.style.display = 'grid'
      showSection = true
    } else {
      claudeGroup.style.display = 'none'
    }
  }

  if (githubGroup) {
    githubGroup.style.display = 'grid'
    showSection = true
  }

  if (keysSection) {
    keysSection.style.display = showSection ? 'block' : 'none'
  }
}

// Form values as last loaded or saved. Null until the stored settings are loaded: the form then only holds defaults.
let savedSystemSettings = null
let receivedSystemSettings = ''

async function refreshSystemSettings({ ifChanged = false } = {}) {
  try {
    const before = JSON.stringify(savedSystemSettings)
    const sys = await getSystemSettingsAPI()
    const received = JSON.stringify(sys)
    if (ifChanged) {
      // Keep input that is not saved yet, and a value this window saved while the answer was on its way.
      const unsaved = JSON.stringify(systemSettingsFromForm()) !== before || promptEditor.dirty()
      if (received === receivedSystemSettings || (savedSystemSettings && unsaved)) return
    }
    receivedSystemSettings = received

    state.availableOllamaModels = sys.available_models || []

    // CLI 기반 엔진(Antigravity/Claude Code/Codex)의 실제 설치 여부를 반영 -
    // 이전에는 이 값이 한 번도 갱신되지 않아 항상 기본값(전부 사용 가능)으로 남아있었음
    try {
      state.cliAvailability = await fetchCliAvailability()
    } catch (err) {
      console.warn('CLI 가용성 조회 실패:', err)
    }

    settingOllamaHost.value = sys.ollama_host || ''
    const keyInputs = { openai: settingOpenAIKey, gemini: settingGeminiKey, claude: settingClaudeKey, github: settingGithubToken }
    const keyPlaceholders = {
      openai: 'sk-...',
      gemini: 'AIzaSy...',
      claude: 'sk-ant-...',
      github: t('settings:githubTokenPlaceholder') || 'ghp_...',
    }
    Object.entries(keyInputs).forEach(([provider, input]) => {
      if (!input) return
      const status = sys.api_keys?.[provider] || { configured: false, masked: '' }
      input.value = ''
      input.dataset.configured = status.configured ? 'true' : 'false'
      input.dataset.deleteRequested = 'false'
      input.placeholder = status.configured
        ? t('settings:apiKeyConfigured', { masked: status.masked })
        : (keyPlaceholders[provider] || '')
      document.querySelector(`[data-api-key-delete="${provider}"]`)?.classList.toggle('hidden', !status.configured)
    })
    settingOpenAlexMailto.value = sys.openalex_mailto || ''

    const defaultProvider = sys.default_ai_provider || sys.trans_provider || 'antigravity'
    const defaultModel = sys.default_ai_model || sys.trans_model
    settingDefaultAiPicker.setValue(defaultProvider, defaultModel)
    viewerTransPicker.setValue(sys.trans_provider || defaultProvider, sys.trans_model || defaultModel)
    settingTransPicker.setValue(sys.trans_provider || 'antigravity', sys.trans_model)
    const whiteboardProvider = sys.whiteboard_provider || sys.chat_provider || 'antigravity'
    const whiteboardModel = sys.whiteboard_model || sys.chat_model
    const paper2codeProvider = sys.paper2code_provider || sys.analysis_provider || sys.chat_provider || 'antigravity'
    const paper2codeModel = sys.paper2code_model || sys.analysis_model || sys.chat_model
    const figureProvider = sys.figure_provider || sys.analysis_provider || sys.chat_provider || 'antigravity'
    const figureModel = sys.figure_model || sys.analysis_model || sys.chat_model

    chatSidebarPicker.setValue(sys.chat_provider || 'antigravity', sys.chat_model)
    paper2codeChatPicker.setValue(sys.chat_provider || 'antigravity', sys.chat_model)
    whiteboardAiPicker?.setValue(whiteboardProvider, whiteboardModel)
    settingChatPicker.setValue(sys.chat_provider || 'antigravity', sys.chat_model)
    settingAnalysisPicker.setValue(sys.analysis_provider || sys.chat_provider || 'antigravity', sys.analysis_model || sys.chat_model)
    settingLibraryPicker.setValue(
      sys.library_provider || sys.analysis_provider || sys.chat_provider || 'antigravity',
      sys.library_model || sys.analysis_model || sys.chat_model
    )
    settingWhiteboardPicker.setValue(whiteboardProvider, whiteboardModel)
    settingPaper2CodePicker.setValue(paper2codeProvider, paper2codeModel)
    settingFigurePicker.setValue(figureProvider, figureModel)

    const sameAsDefault = (provider, model) =>
      !!defaultModel && provider === defaultProvider && model === defaultModel
    settingTransSameAsDefault.checked = sameAsDefault(sys.trans_provider, sys.trans_model)
    settingAnalysisSameAsDefault.checked = sameAsDefault(sys.analysis_provider, sys.analysis_model)
    settingChatSameAsDefault.checked = sameAsDefault(sys.chat_provider, sys.chat_model)
    settingLibrarySameAsDefault.checked = sameAsDefault(sys.library_provider, sys.library_model)
    state.activeChatEngine = sys.chat_engine || sys.chat_provider || ''
    state.sandboxVisualLocalWarning = Boolean(sys.sandbox_visual_local_warning)
    if (settingWhiteboardSameAsDefault) settingWhiteboardSameAsDefault.checked = sameAsDefault(whiteboardProvider, whiteboardModel)
    if (settingPaper2CodeSameAsDefault) settingPaper2CodeSameAsDefault.checked = sameAsDefault(paper2codeProvider, paper2codeModel)
    if (settingFigureSameAsDefault) settingFigureSameAsDefault.checked = sameAsDefault(figureProvider, figureModel)
    applyDefaultModelToChildren()
    paper2codePageModule?.setPaper2CodeGenerationModel(settingPaper2CodePicker.getValue())

    promptEditor.load(sys)
    savedSystemSettings = systemSettingsFromForm()
    updateSettingsUIVisibility()
    renderOllamaInstalledModels()
    updateRecommendModelButtons()
    await refreshPdfParsersUI(sys.pdf_parser_engine || 'pymupdf')

  } catch (err) {
    console.warn('System settings load error:', err)
  }
}

// Another window of this browser announces its save; one on another device is noticed on return to this window.
let systemSettingsStale = false
function syncSystemSettings() {
  if (document.hidden || !window.innerWidth) return
  if (!systemSettingsStale && settingsModal.classList.contains('hidden')) return
  systemSettingsStale = false
  void refreshSystemSettings({ ifChanged: true })
}
window.addEventListener('focus', syncSystemSettings)
document.addEventListener('visibilitychange', syncSystemSettings)
window.addEventListener('storage', event => {
  if (event.key !== 'easypaper_easy_english_model_revision') return
  systemSettingsStale = true
  syncSystemSettings()
})

function renderOllamaInstalledModels() {
  const container = $('ollama-installed-models-list')
  if (!container) return

  const downloaded = state.availableOllamaModels || []
  const actualModels = downloaded.filter(m => m && m !== 'custom_input')

  if (actualModels.length === 0) {
    container.innerHTML = `<div style="font-size: 12px; color: var(--text-muted); padding: 4px 0;">설치된 Ollama 모델이 없습니다. 아래 추천 모델 또는 직접 입력으로 다운로드해 주세요.</div>`
    return
  }

  const defaultVal = settingDefaultAiPicker ? settingDefaultAiPicker.getValue() : {}
  const transVal = settingTransPicker ? settingTransPicker.getValue() : {}
  const chatVal = settingChatPicker ? settingChatPicker.getValue() : {}
  const analysisVal = settingAnalysisPicker ? settingAnalysisPicker.getValue() : {}
  const libraryVal = settingLibraryPicker ? settingLibraryPicker.getValue() : {}
  const whiteboardVal = settingWhiteboardPicker ? settingWhiteboardPicker.getValue() : {}
  const paper2codeVal = settingPaper2CodePicker ? settingPaper2CodePicker.getValue() : {}
  const figureVal = settingFigurePicker ? settingFigurePicker.getValue() : {}

  container.innerHTML = ''
  actualModels.forEach(modelName => {
    const row = document.createElement('div')
    row.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-sm); font-size: 12.5px; gap: 8px;'

    const activeGroups = [
      [t('settings:modelGroup.defaultShort'), defaultVal],
      [t('settings:modelGroup.translationShort'), transVal],
      [t('settings:modelGroup.chatShort'), chatVal],
      [t('settings:modelGroup.analysisShort'), analysisVal],
      [t('settings:modelGroup.libraryShort'), libraryVal],
      [t('settings:modelGroup.whiteboardShort'), whiteboardVal],
      ['Paper2Code', paper2codeVal],
      [t('settings:modelGroup.figureShort'), figureVal],
    ].filter(([, value]) => value.provider === 'ollama' && value.model === modelName)
      .map(([label]) => label)
    const inUseBadge = activeGroups.length
      ? `<span style="font-size: 10.5px; font-weight: 600; padding: 2px 6px; border-radius: 4px; background: rgba(74, 135, 181, 0.15); color: var(--accent-mid); margin-left: 6px; white-space: nowrap;">${escapeHtml(t('settings:modelGroup.inUse', { groups: activeGroups.join('/') }))}</span>`
      : ''

    const left = document.createElement('div')
    left.style.cssText = 'display: flex; align-items: center; gap: 4px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; flex: 1;'
    left.innerHTML = `<span style="font-weight: 600; color: var(--text-primary); font-family: var(--font-mono); overflow: hidden; text-overflow: ellipsis;">${escapeHtml(modelName)}</span>${inUseBadge}`

    const deleteBtn = document.createElement('button')
    deleteBtn.type = 'button'
    deleteBtn.className = 'btn btn-secondary'
    deleteBtn.style.cssText = 'padding: 4px 10px; font-size: 11.5px; color: var(--color-danger, #ef4444); border-color: rgba(239, 68, 68, 0.3); background: rgba(239, 68, 68, 0.05); display: inline-flex; align-items: center; gap: 4px; cursor: pointer; flex-shrink: 0; border-radius: var(--radius-sm); font-weight: 500;'
    deleteBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>삭제`

    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      const confirm = await showCustomConfirm(`'${modelName}' 모델을 삭제하시겠습니까?\n(저장 공간에서 해당 모델 파일이 영구 삭제됩니다)`, {
        title: 'Ollama 모델 삭제',
        confirmText: '삭제',
        danger: true
      })
      if (!confirm) return

      deleteBtn.disabled = true
      deleteBtn.textContent = '삭제 중…'
      try {
        await deleteModelAPI(modelName)
        showToast(`모델 '${modelName}'이(가) 성공적으로 삭제되었습니다.`, 'success')
        await refreshSystemSettings()
      } catch (err) {
        showToast(`삭제 실패: ${err.message}`, 'error')
        deleteBtn.disabled = false
        deleteBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>삭제`
      }
    })

    row.appendChild(left)
    row.appendChild(deleteBtn)
    container.appendChild(row)
  })
}

export function isOllamaModelMatch(installedName, targetName) {
  if (!installedName || !targetName) return false
  if (targetName === 'custom_input' || installedName === 'custom_input') return false

  const cleanInst = installedName.trim().toLowerCase()
  const cleanTarget = targetName.trim().toLowerCase()

  if (cleanInst === cleanTarget) return true

  // 태그 분리 (:latest 생략 케이스 대응)
  const [instBase, instTag = 'latest'] = cleanInst.split(':')
  const [targetBase, targetTag = 'latest'] = cleanTarget.split(':')

  return instBase === targetBase && instTag === targetTag
}

function updateRecommendModelButtons() {
  const downloaded = state.availableOllamaModels || []

  document.querySelectorAll('.recommend-model-btn').forEach(btn => {
    const model = btn.getAttribute('data-model')
    if (!model) return
    const isInstalled = downloaded.some(dm => isOllamaModelMatch(dm, model))
    const baseLabel = btn.textContent.replace(' (설치됨)', '')
    if (isInstalled) {
      btn.textContent = `${baseLabel} (설치됨)`
      btn.style.borderColor = 'rgba(74, 135, 181, 0.4)'
      btn.style.background = 'rgba(74, 135, 181, 0.1)'
      btn.style.color = 'var(--accent-mid)'
    } else {
      btn.textContent = baseLabel
      btn.style.borderColor = 'var(--border-strong)'
      btn.style.background = 'var(--bg-secondary)'
      btn.style.color = 'var(--text-primary)'
    }
  })
}



// ── PDF 파서 엔진 선택 및 동적 설치 UI 핸들러 ──────────────────
let pdfParsersData = []
let targetInstallParserId = null

const PARSER_FALLBACK_META = {
  pymupdf: { id: 'pymupdf', name: 'PyMuPDF (fitz)', installed: true, size_info: '0 MB', description: '기본 제공 파서 - 텍스트 중심 문서에서 초고속으로 작동합니다.', pros: '초고속 (몇 ms 내 처리), 별도 설치 필요 없음', cons: '2단 복잡 구조, 수식 텍스트 엉킴 발생 가능' },
  pdfplumber: { id: 'pdfplumber', name: 'pdfplumber', installed: false, size_info: '약 15 MB', description: 'Python 기반 파서 - 표(Table) 추출 및 텍스트 위치 정밀 추적에 강점.', pros: '표(Table) 파싱 우수, 정밀 좌표 추적', cons: '소폭 더 큼, 수식 OCR 미지정' },
  marker: { id: 'marker', name: 'Marker (AI Markdown)', installed: false, size_info: '약 2.5 GB', description: '딥러닝 비전/레이아웃 AI - 문서의 표와 2단 레이아웃을 분석합니다. 수식을 LaTeX로 바꾸려면 OCR이 필요합니다.', pros: '표와 2단 레이아웃 정밀 분석', cons: '최초 모델 설치 시 대용량 다운로드 필요' },
  mineru: { id: 'mineru', name: 'MinerU (Magic-PDF)', installed: false, size_info: '약 3.0 GB', description: 'OpenDataLab 학술 서적 및 복잡 레이아웃 전문 추출 파서.', pros: '복잡 서적, 수식, 다단 구조 추출 최강', cons: '최초 모델 설치 시 대용량 다운로드 필요' }
}

async function refreshPdfParsersUI(savedEngine) {
  try {
    const data = await fetchPdfParsersInfoAPI()
    pdfParsersData = data.parsers || []
    const currentEngine = savedEngine || data.current_engine || 'pymupdf'
    currentSavedPdfEngine = currentEngine

    if (typeof settingPdfParserPicker !== 'undefined' && settingPdfParserPicker) {
      settingPdfParserPicker.setParsersData(pdfParsersData, currentEngine)
    }

    updateParserCardInfo(currentEngine)
  } catch (err) {
    console.warn('PDF 파서 목록 로드 실패:', err)
    currentSavedPdfEngine = savedEngine || 'pymupdf'
    if (typeof settingPdfParserPicker !== 'undefined' && settingPdfParserPicker) {
      settingPdfParserPicker.setParsersData(Object.values(PARSER_FALLBACK_META), savedEngine || 'pymupdf')
    }
    updateParserCardInfo(savedEngine || 'pymupdf')
  }
}

function clearParserInlineProgress() {
  const inlineProgress = $('pdf-parser-inline-progress')
  const inlineLog = $('pdf-parser-inline-log')
  const inlineStatus = $('pdf-parser-inline-status')
  if (inlineProgress) inlineProgress.classList.add('hidden')
  if (inlineLog) inlineLog.textContent = ''
  if (inlineStatus) inlineStatus.innerHTML = ''
}

function updateParserCardInfo(engineId) {
  const cardName = $('pdf-parser-card-name')
  const cardDesc = $('pdf-parser-card-desc')
  const cardPros = $('pdf-parser-card-pros')
  const cardCons = $('pdf-parser-card-cons')
  const installRow = $('pdf-parser-install-row')
  const installBtn = $('pdf-parser-install-btn')
  const uninstallRow = $('pdf-parser-uninstall-row')
  const uninstallBtn = $('pdf-parser-uninstall-btn')

  const parser = pdfParsersData.find(p => p.id === engineId) || PARSER_FALLBACK_META[engineId] || PARSER_FALLBACK_META.pymupdf
  if (!parser) return

  // 설정 새로고침으로 설치 결과/로그를 지우지 않는다. 파서 선택 시 초기화한다.

  if (cardName) cardName.textContent = `${parser.name} ${parser.installed ? '(설치됨)' : `(${parser.size_info})`}`
  if (cardDesc) cardDesc.textContent = parser.description
  if (cardPros) cardPros.textContent = parser.pros
  if (cardCons) cardCons.textContent = parser.cons
  updateParserOcrNotice($('pdf-parser-card-ocr-notice'), parser)

  // 설치 버튼: pymupdf 제외, 미설치인 경우만 표시
  if (installRow) {
    if (parser.id !== 'pymupdf' && !parser.installed) {
      installRow.classList.remove('hidden')
    } else {
      installRow.classList.add('hidden')
    }
  }

  if (installBtn) {
    const newInstallBtn = installBtn.cloneNode(true)
    installBtn.parentNode.replaceChild(newInstallBtn, installBtn)
    newInstallBtn.addEventListener('click', () => {
      targetInstallParserId = parser.id
      openPdfParserInstallModal(parser)
    })
  }

  // 삭제 버튼: pymupdf 제외, 설치된 경우만 표시
  if (uninstallRow) {
    if (parser.id !== 'pymupdf' && parser.installed) {
      uninstallRow.classList.remove('hidden')
    } else {
      uninstallRow.classList.add('hidden')
    }
  }

  // 삭제 버튼 클릭 이벤트 연결 (매번 바인드 방지용 클론)
  if (uninstallBtn) {
    const newBtn = uninstallBtn.cloneNode(true)
    uninstallBtn.parentNode.replaceChild(newBtn, uninstallBtn)
    newBtn.addEventListener('click', async () => {
      const ok = await showCustomConfirm(`[${parser.name}] 파서 패키지를 가상환경(.venv)에서 삭제하시겠습니까?`, {
        title: '파서 패키지 삭제', confirmText: '삭제', danger: true
      })
      if (!ok) return
      try {
        showToast(`[${parser.name}] 패키지 삭제 진행 중…`, 'info')
        await uninstallPdfParserAPI(parser.id)
        showToast(`[${parser.name}] 패키지 삭제가 완료되었습니다.`, 'success')
        clearParserInlineProgress()
        await refreshSystemSettings()
      } catch (err) {
        showToast(`삭제 실패: ${err.message}`, 'error')
      }
    })
  }
}

// Marker가 OCR 없이 돌아갈 때의 안내. 해당하지 않는 파서면 숨긴다.
function updateParserOcrNotice(notice, parser) {
  const tool = parser?.ocr_missing_tool
  if (!notice) return
  notice.textContent = tool ? t('settings:parser.markerOcrOff', { tool }) : ''
  notice.classList.toggle('hidden', !tool)
}

function openPdfParserInstallModal(parser) {
  const modal = $('pdf-parser-install-modal')
  const introArea = $('pdf-parser-install-intro')
  const progressArea = $('pdf-parser-install-progress-area')
  const statusText = $('pdf-parser-install-status-text')
  const logElem = $('pdf-parser-install-log')
  const doneBtn = $('pdf-parser-install-done-btn')

  // 설정 카드 내부 인라인 엘리먼트
  const inlineProgressArea = $('pdf-parser-inline-progress')
  const inlineStatusText = $('pdf-parser-inline-status')
  const inlineLogElem = $('pdf-parser-inline-log')

  if (introArea) introArea.classList.add('hidden')
  if (progressArea) progressArea.classList.remove('hidden')
  if (inlineProgressArea) inlineProgressArea.classList.remove('hidden')

  if (logElem) logElem.textContent = ''
  if (inlineLogElem) inlineLogElem.textContent = ''
  if (doneBtn) doneBtn.classList.add('hidden')

  const initialMsg = `<svg class="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg><span>${escapeHtml(t('settings:parser.installing', { name: parser.name }))}</span>`
  if (statusText) statusText.innerHTML = initialMsg
  if (inlineStatusText) inlineStatusText.innerHTML = initialMsg

  openOverlayModal(modal)

  installPdfParserAPI(
    parser.id,
    (line) => {
      if (logElem) {
        logElem.textContent += line + '\n'
        logElem.scrollTop = logElem.scrollHeight
      }
      if (inlineLogElem) {
        inlineLogElem.textContent += line + '\n'
        inlineLogElem.scrollTop = inlineLogElem.scrollHeight
      }
    },
    async (successMsg) => {
      const succMsg = `<span class="parser-status-msg is-success"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span>${escapeHtml(t('settings:parser.installSuccess', { name: parser.name }))}</span></span>`
      if (statusText) statusText.innerHTML = succMsg
      if (inlineStatusText) inlineStatusText.innerHTML = succMsg
      if (doneBtn) doneBtn.classList.remove('hidden')
      const res = await autoSaveSystemSettings({ silent: true, fields: { pdf_parser_engine: parser.id } })
      if (!res) {
        await refreshSystemSettings()
        return
      }
      currentSavedPdfEngine = parser.id
      const restarting = await maybeHandlePdfEngineRestart(res)
      if (!restarting) await refreshSystemSettings()
    },
    (err) => {
      const errMsg = `<span class="parser-status-msg is-error"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><span>${escapeHtml(t('settings:parser.installError', { message: err.message || '' }))}</span></span>`
      if (statusText) statusText.innerHTML = errMsg
      if (inlineStatusText) inlineStatusText.innerHTML = errMsg
      if (doneBtn) doneBtn.classList.remove('hidden')
      showToast(t('settings:parser.installFailedToast', { name: parser.name, message: err.message || '' }), 'error')
    }
  )
}

const parserInstallCancelBtn = $('pdf-parser-install-cancel-btn')
const parserInstallCloseBtn = $('pdf-parser-install-close-btn')
const parserInstallModal = $('pdf-parser-install-modal')
const parserInstallDoneBtn = $('pdf-parser-install-done-btn')

if (parserInstallCancelBtn) {
  parserInstallCancelBtn.addEventListener('click', async () => {
    closeOverlayModal(parserInstallModal)
    await refreshSystemSettings()
  })
}

if (parserInstallCloseBtn) {
  parserInstallCloseBtn.addEventListener('click', async () => {
    closeOverlayModal(parserInstallModal)
    await refreshSystemSettings()
  })
}

if (parserInstallDoneBtn) {
  parserInstallDoneBtn.addEventListener('click', async () => {
    closeOverlayModal(parserInstallModal)
    await refreshSystemSettings()
  })
}

// ── Provider + Model 통합 변경 헬퍼 ──────────────────
async function changeProviderAndModel(type, newProvider, newModel) {
  try {
    await saveSystemSettingsAPI({ [`${type}_provider`]: newProvider, [`${type}_model`]: newModel || '' })
    localStorage.setItem('easypaper_easy_english_model_revision', String(Date.now()))
    easyEnglishController?.reset()
    easyEnglishController?.schedule()
    hideFigurePreviewTooltip()
    // sync settings pickers
    if (type === 'trans') {
      viewerTransPicker.setValue(newProvider, newModel)
      settingTransPicker.setValue(newProvider, newModel)
      if (settingTransSameAsDefault) settingTransSameAsDefault.checked = false
    } else if (type === 'paper2code') {
      settingPaper2CodePicker.setValue(newProvider, newModel)
      if (settingPaper2CodeSameAsDefault) settingPaper2CodeSameAsDefault.checked = false
    } else if (type === 'whiteboard') {
      whiteboardAiPicker?.setValue(newProvider, newModel)
      settingWhiteboardPicker.setValue(newProvider, newModel)
      if (settingWhiteboardSameAsDefault) settingWhiteboardSameAsDefault.checked = false
    } else {
      chatSidebarPicker.setValue(newProvider, newModel)
      settingChatPicker.setValue(newProvider, newModel)
      updateActiveChatEngineFromProvider(newProvider)
      if (settingChatSameAsDefault) settingChatSameAsDefault.checked = false
    }
    if (savedSystemSettings) {
      const form = systemSettingsFromForm()
      for (const key of [`${type}_provider`, `${type}_model`]) savedSystemSettings[key] = form[key]
    }
    applyDefaultModelToChildren()
    await checkAIStatus()
    const toastLabels = { trans: '번역', chat: '어시스턴트', paper2code: 'Paper2Code', whiteboard: t('settings:modelGroup.whiteboardShort') }
    showToast(`${toastLabels[type] || '어시스턴트'} AI가 변경되었습니다.`, 'success')
    if (type === 'trans' && state.sessionId) {
      await retranslateAfterModelChange()
    }
  } catch (err) {
    showToast(err.message, 'error')
    await refreshSystemSettings()
  }
}

// ── EasyPaper 설정 모달 이벤트 ──────────────────────────
async function openSettingsCategory(category = 'tab-general') {
  await loadFeatureNamespaces('settings')
  syncWorkspaceLayoutControl()
  syncUiScaleControl(settingUiScale)
  syncSelectValue(settingDefaultZoom, localStorage.getItem('easypaper_default_zoom') || '1.5')
  openOverlayModal(settingsModal)

  // 1. 요청된 설정 카테고리로 진입 (기본값: 일반)
  activateSettingsCategory(category)

  // 2. 일반 설정값 로드
  syncModeSettings(workspaceModeController.getMode())
  void glossarySettings.refresh()
  syncSelectValue(settingToolbarPosition, getToolbarPosition())
  // 아래 항목은 모드와 관계없는 공통 뷰어 설정이다.
  settingDisableHoverTooltip.checked = !state.disableHoverTooltip
  settingDisableBookmark.checked = !state.disableBookmark
  settingToolbarAutoHide.checked = state.toolbarAutoHide
  updateAccentSettingsUI()

  // 3. 시스템 설정값 로드 (백엔드 통신)
  await refreshSystemSettings()

  // 4. 계정 변경값 초기화
  changeCurrentPassword.value = ''
  changeNewUsername.value = state.username || 'admin'
  changeNewPassword.value = ''
  changeNewPasswordConfirm.value = ''

  // 5. 로그인 생략 설정값 로드
  if (settingSkipLoginCheckbox) {
    try {
      const { enabled } = await getSkipLoginAPI()
      settingSkipLoginCheckbox.checked = enabled
    } catch (err) {
      console.warn('로그인 생략 설정 로드 실패:', err)
    }
  }
}

globalSettingsBtn.addEventListener('click', event => {
  const requested = event.detail?.category
  const category = [...tabBtns].some(button => button.dataset.tab === requested) ? requested : 'tab-general'
  void openSettingsCategory(category)
})
document.addEventListener('easypaper:open-settings', event => {
  globalSettingsBtn.dispatchEvent(new CustomEvent('click', { detail: event.detail }))
})

closeSettingsBtn.addEventListener('click', () => {
  clearParserInlineProgress()
  closeOverlayModal(settingsModal)
})

settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) {
    clearParserInlineProgress()
    closeOverlayModal(settingsModal)
  }
})

// 카테고리 클릭 및 roving tabindex 키보드 내비게이션
tabBtns.forEach((btn, index) => {
  btn.addEventListener('click', () => activateSettingsCategory(btn.dataset.tab))
  btn.addEventListener('keydown', (event) => {
    const lastIndex = tabBtns.length - 1
    let nextIndex = null
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = index === lastIndex ? 0 : index + 1
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = index === 0 ? lastIndex : index - 1
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = lastIndex
    if (nextIndex === null) return
    event.preventDefault()
    activateSettingsCategory(tabBtns[nextIndex].dataset.tab, { focus: true })
  })
})

// (provider+model event listeners are now handled inside ProviderModelPicker instances)

// Ollama 미설치 시 설치 섹션과 모델 다운로드 섹션 중 무엇을 보여줄지 결정
let ollamaStatusCheckInFlight = false
async function refreshOllamaInstallUI() {
  if (ollamaStatusCheckInFlight) return
  ollamaStatusCheckInFlight = true
  try {
    const { installed, is_local } = await getOllamaStatusAPI()
    if (installed) {
      ollamaInstallSection.classList.add('hidden')
      pullModelSection.classList.remove('hidden')
    } else {
      pullModelSection.classList.add('hidden')
      ollamaInstallSection.classList.remove('hidden')
      ollamaInstallNotLocal.classList.toggle('hidden', is_local)
      ollamaInstallPrompt.classList.toggle('hidden', !is_local)
    }
  } catch (err) {
    console.warn('Ollama 상태 확인 실패:', err)
  } finally {
    ollamaStatusCheckInFlight = false
  }
}

// Ollama 설치
ollamaInstallBtn.addEventListener('click', () => {
  ollamaInstallBtn.disabled = true
  ollamaInstallBtn.textContent = '설치 중…'
  ollamaInstallProgressArea.classList.remove('hidden')
  ollamaInstallLog.textContent = ''

  showToast('Ollama 설치를 시작합니다. 다소 시간이 걸릴 수 있습니다.', 'info')

  streamInstallOllamaAPI(
    (data) => {
      if (data.line) {
        ollamaInstallLog.textContent += data.line + '\n'
        ollamaInstallLog.scrollTop = ollamaInstallLog.scrollHeight
      }
    },
    async () => {
      showToast('Ollama 설치가 완료되었습니다!', 'success')
      ollamaInstallBtn.disabled = false
      ollamaInstallBtn.textContent = 'Ollama 설치하기'
      ollamaInstallProgressArea.classList.add('hidden')
      await refreshOllamaInstallUI()
    },
    (err) => {
      showToast(`Ollama 설치 실패: ${err.message}`, 'error')
      ollamaInstallBtn.disabled = false
      ollamaInstallBtn.textContent = 'Ollama 설치하기'
    }
  )
})

// Ollama 모델 다운로드 (Pull)
settingPullModelBtn.addEventListener('click', () => {
  const modelName = settingPullModelName.value.trim()
  if (!modelName) {
    showToast('다운로드할 Ollama 모델명을 입력해주세요.', 'error')
    return
  }

  settingPullModelName.disabled = true
  settingPullModelBtn.disabled = true
  settingPullModelBtn.textContent = '다운로드 중…'
  pullModelProgressArea.classList.remove('hidden')
  pullStatusText.textContent = '다운로드 준비 중…'
  pullPctText.textContent = '0%'
  pullProgressBar.style.width = '0%'

  showToast(`${modelName} 모델 다운로드를 시작합니다. 시간이 걸릴 수 있습니다.`, 'info')

  const abortStream = streamPullModelAPI(
    modelName,
    (data) => {
      if (data.status) {
        pullStatusText.textContent = data.status
      }
      if (data.total && data.completed) {
        const pct = Math.round((data.completed / data.total) * 100) || 0
        pullProgressBar.style.width = `${pct}%`
        pullPctText.textContent = `${pct}%`
      }
    },
    async () => {
      showToast(`${modelName} 모델 다운로드가 완료되었습니다!`, 'success')
      settingPullModelName.disabled = false
      settingPullModelBtn.disabled = false
      settingPullModelBtn.textContent = '다운로드'
      pullModelProgressArea.classList.add('hidden')
      settingPullModelName.value = ''

      // 드롭다운 새로고침
      await refreshSystemSettings()
    },
    (err) => {
      showToast(`다운로드 실패: ${err.message}`, 'error')
      settingPullModelName.disabled = false
      settingPullModelBtn.disabled = false
      settingPullModelBtn.textContent = '다운로드'
      pullModelProgressArea.classList.add('hidden')
    }
  )
})

// 추천 모델 버튼 클릭 시 자동 입력 및 다운로드 시작
document.querySelectorAll('.recommend-model-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    const model = btn.dataset.model
    if (!model) return
    const downloaded = state.availableOllamaModels || []
    const isInstalled = downloaded.some(dm => isOllamaModelMatch(dm, model))
    if (isInstalled) {
      const ok = await showCustomConfirm(`'${model}' 모델은 이미 설치되어 있습니다. 다시 다운로드하시겠습니까?`, {
        title: '모델 재다운로드',
        confirmText: '다시 다운로드',
        danger: false
      })
      if (!ok) return
    }
    settingPullModelName.value = model
    settingPullModelBtn.click()
  })
})



// 일반 설정: 저장 버튼 없이 필드 변경 즉시 저장한다. 번역 결과에 영향을 주는
// 필드(대상 언어/문체/모드/제외 요소)가 바뀌면 기존과 동일하게 재번역을 제안하고,
// 줌/툴바 위치처럼 뷰어 표시에만 영향을 주는 필드는 저장 후 바로 적용만 한다.
$('setting-easy-english-mode')?.addEventListener('change', event => {
  setModeSetting('easyEnglishMode', settingsTranslationModeContext, event.target.value)
  easyEnglishController?.schedule()
})

function persistGeneralSettingsToStorage() {
  setModeSetting('targetLang', settingsTranslationModeContext, settingTargetLang.value)
  setModeSetting('style', settingsTranslationModeContext, settingTransStyle.value)
  setModeSetting('translationMode', settingsTranslationModeContext, settingTranslationMode.value)
  setModeSetting('keywordMode', settingsTranslationModeContext, settingAutoGenerateKeywords.checked ? 'auto' : 'manual')
  setModeSetting('summaryMode', settingsTranslationModeContext, settingAutoGenerateSummaries.checked ? 'auto' : 'manual')
  if (settingAutoGenerateFigureExplanations) {
    setModeSetting('figureExplanationMode', settingsTranslationModeContext, settingAutoGenerateFigureExplanations.checked ? 'auto' : 'manual')
  }
  setModeSetting('ignoreMath', settingsTranslationModeContext, settingIgnoreMath.checked)
  setModeSetting('ignoreTable', settingsTranslationModeContext, settingIgnoreTable.checked)
  setModeSetting('ignoreRefs', settingsTranslationModeContext, settingIgnoreRefs.checked)
  localStorage.setItem('easypaper_default_zoom', settingDefaultZoom.value)
  localStorage.setItem('easypaper_toolbar_position', settingToolbarPosition.value)
}

async function handleTranslationAffectingSettingChange(event) {
  persistGeneralSettingsToStorage()
  showToast(`${settingsTranslationModeContext === 'general' ? '일반 문서' : '연구'} 모드 설정이 저장되었습니다.`, 'success')
  if (!state.sessionId || normalizeSettingsMode(state.currentDocumentMode) !== settingsTranslationModeContext) return

  if (event?.target === settingTargetLang && !state.preferredTargetLanguage && state.readingModeOverride == null) {
    const wasSourceOnly = state.effectiveReadingMode === 'source_only'
    state.effectiveReadingMode = computeEffectiveReadingMode()
    if (wasSourceOnly && state.effectiveReadingMode === 'bilingual') {
      activateBilingualTranslation({ resetCache: true, expandPane: false })
      return
    }
    if (state.effectiveReadingMode !== 'source_only') state.companionTabOpen = null
    applyReadingModeLayout()
  }
  if (state.effectiveReadingMode === 'source_only') return

  syncTranslationActions()
  // 실행 방식 변경은 기존 번역을 유지하고 이후 트리거부터 즉시 적용한다.
  if (event?.target === settingTranslationMode) {
    const sessionId = state.sessionId
    visibleTranslationTimers.forEach(timer => clearTimeout(timer))
    visibleTranslationTimers.clear()
    if (getTranslationMode() !== 'auto') {
      try {
        await cancelJobAPI(sessionId)
      } catch (err) {
        showToast(err.message, 'error')
      }
    }
    if (state.sessionId === sessionId) resumeVisibleTranslation()
    return
  }

  const sessionId = state.sessionId
  const ok = await showCustomConfirm(t('viewer:translation.settingsResetConfirm'), { title: t('viewer:translation.reset'), confirmText: '초기화', danger: true })
  if (!ok || state.sessionId !== sessionId) return
  try {
    if (!await resetViewerTranslations(sessionId)) return
    if (getEffectiveTranslationMode() === 'auto') {
      await restartJobAPI(sessionId, getTranslationOptions())
      if (state.sessionId === sessionId) startJobPolling(sessionId)
    } else {
      resumeVisibleTranslation()
    }
  } catch (err) {
    showToast(err.message, 'error')
  }
}
;[settingTargetLang, settingTransStyle, settingTranslationMode, settingIgnoreMath, settingIgnoreTable, settingIgnoreRefs].forEach(el => {
  el.addEventListener('change', handleTranslationAffectingSettingChange)
})

settingDefaultZoom.addEventListener('change', () => {
  syncSelectValue(settingDefaultZoom, settingDefaultZoom.value)
  persistGeneralSettingsToStorage()
  showToast('일반 설정이 저장되었습니다.', 'success')
  const newZoom = parseFloat(settingDefaultZoom.value) || 1.5
  if (state.sessionId) {
    setZoom(newZoom)
  }
})

settingToolbarPosition.addEventListener('change', () => {
  persistGeneralSettingsToStorage()
  applyToolbarPosition(settingToolbarPosition.value)
  showToast('일반 설정이 저장되었습니다.', 'success')
})

// 뷰어 편의 설정: 번역 관련 설정이 아니므로 폼 제출(및 재번역 제안)과 무관하게
// 체크 즉시 저장하고 바로 적용한다.
settingDisableHoverTooltip.addEventListener('change', () => {
  state.disableHoverTooltip = !settingDisableHoverTooltip.checked
  localStorage.setItem('easypaper_disable_hover_tooltip', state.disableHoverTooltip)
})

settingDisableBookmark.addEventListener('change', () => {
  state.disableBookmark = !settingDisableBookmark.checked
  localStorage.setItem('easypaper_disable_bookmark', state.disableBookmark)
})

function readFocusModeSettings(mode = settingsTranslationModeContext) {
  return { enabled: getModeSetting('focusModeEnabled', mode), blurStrength: getModeSetting('focusBlurStrength', mode), dimOpacity: getModeSetting('focusDimOpacity', mode), scale: getModeSetting('focusScale', mode), hideOverlays: getModeSetting('focusHideOverlays', mode) }
}
function syncFocusSettingsControls() {
  const enabled = settingFocusMode.checked
  focusModeControls?.classList.toggle('hidden', !enabled)
  focusModeControls?.setAttribute('aria-hidden', String(!enabled))
  for (const control of [settingFocusBlur, settingFocusDim, settingFocusScale, settingFocusHideOverlays]) control.disabled = !enabled
  for (const slider of [settingFocusBlur, settingFocusDim, settingFocusScale]) syncRangeInputProgress(slider)
  settingFocusBlurValue.value = `${settingFocusBlur.value}px`
  settingFocusDimValue.value = `${settingFocusDim.value}%`
  settingFocusScaleValue.value = `${settingFocusScale.value}%`
}
function syncViewerFocusToggle() {
  const enabled = getModeSetting('focusModeEnabled', normalizeSettingsMode(state.currentDocumentMode))
  $('viewer-focus-toggle').setAttribute('aria-pressed', String(enabled))
}
function applyFocusModeSettings(mode) {
  focusModeController?.applySettings(readFocusModeSettings(mode))
  syncViewerFocusToggle()
}
function toggleViewerFocusMode() {
  if (!$('viewer-screen').classList.contains('active')) return
  const mode = normalizeSettingsMode(state.currentDocumentMode)
  const enabled = !getModeSetting('focusModeEnabled', mode)
  setModeSetting('focusModeEnabled', mode, enabled)
  applyFocusModeSettings(mode)
  if (settingsTranslationModeContext === mode) {
    settingFocusMode.checked = enabled
    syncFocusSettingsControls()
  }
}
$('viewer-focus-toggle').addEventListener('click', toggleViewerFocusMode)
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.repeat || event.isComposing
    || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
    || event.code !== 'KeyF' || isFocusKeyboardExcluded(event.target)
    || event.target?.isContentEditable
    || !$('viewer-screen').classList.contains('active')
    || document.querySelector('.modal-overlay:not(.hidden)')) return
  event.preventDefault()
  toggleViewerFocusMode()
})
function persistFocusModeSettings() {
  setModeSetting('focusModeEnabled', settingsTranslationModeContext, settingFocusMode.checked)
  setModeSetting('focusBlurStrength', settingsTranslationModeContext, settingFocusBlur.value)
  setModeSetting('focusDimOpacity', settingsTranslationModeContext, settingFocusDim.value)
  setModeSetting('focusScale', settingsTranslationModeContext, settingFocusScale.value)
  setModeSetting('focusHideOverlays', settingsTranslationModeContext, settingFocusHideOverlays.checked)
  syncFocusSettingsControls()
  if (normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) applyFocusModeSettings(settingsTranslationModeContext)
}
settingFocusMode.addEventListener('change', persistFocusModeSettings)
settingFocusHideOverlays.addEventListener('change', persistFocusModeSettings)
for (const control of [settingFocusBlur, settingFocusDim, settingFocusScale]) control.addEventListener('input', persistFocusModeSettings)

settingDisableInsights.addEventListener('change', () => {
  const disabled = !settingDisableInsights.checked
  setModeSetting('disableInsights', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disableInsights = disabled
    applyInsightsTabVisibility()
  }
})

// 이미 렌더링되어 있는 페이지들의 오버레이 레이어를 다시 그려 설정 변경을
// 즉시 반영한다 (renderXOverlayLayer는 항상 기존 박스를 지우고 나서 다시
// 그리므로, 꺼진 상태면 지우기만 하고 끝난다).
function refreshAllPageOverlays() {
  document.querySelectorAll('.textLayer').forEach(textLayerDiv => {
    const pageWrapper = textLayerDiv.closest('.pdf-page-wrapper')
    if (!pageWrapper) return
    const pageNum = parseInt(pageWrapper.dataset.page)
    renderCitationOverlayLayer(textLayerDiv, pageNum)
    renderFigureRefOverlayLayer(textLayerDiv, pageNum)
    renderDirectEquationTriggers(textLayerDiv, pageNum)
    renderDirectFigureTriggers(textLayerDiv, pageNum)
  })
}

settingDisableCitationOverlay.addEventListener('change', () => {
  const disabled = !settingDisableCitationOverlay.checked
  setModeSetting('disableCitationOverlay', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disableCitationOverlay = disabled
    refreshAllPageOverlays()
  }
})

settingDisableFigureOverlay.addEventListener('change', () => {
  const disabled = !settingDisableFigureOverlay.checked
  settingFigureOverlayTrigger.disabled = disabled
  if (settingFigureAutoExplain) settingFigureAutoExplain.disabled = disabled
  setModeSetting('disableFigureOverlay', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disableFigureOverlay = disabled
    if (disabled) clearFigurePreviews()
    refreshAllPageOverlays()
  }
})

settingFigureAutoExplain?.addEventListener('change', () => {
  setModeSetting('figureAutoExplain', settingsTranslationModeContext, settingFigureAutoExplain.checked)
  hideFigurePreviewTooltip()
})

settingReferenceAutoAnalysis.addEventListener('change', () => {
  setModeSetting('referenceAutoAnalysis', settingsTranslationModeContext, settingReferenceAutoAnalysis.checked)
  syncReferenceRanking()
})

settingFigureOverlayTrigger.addEventListener('change', () => {
  const trigger = settingFigureOverlayTrigger.value
  setModeSetting('figureOverlayTrigger', settingsTranslationModeContext, trigger)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.figureOverlayTrigger = trigger
    hideFigurePreviewTooltip()
    hideCitationTooltip()
  }
})

// Viewer tabs run in separate frames; apply overlay preferences without a reload.
window.addEventListener('storage', event => {
  if (!state.sessionId) return
  const mode = normalizeSettingsMode(state.currentDocumentMode)
  if (event.key === `easypaper_reference_auto_analysis_${mode}` || event.key === `easypaper_target_lang_${mode}`) syncReferenceRanking()
  if (event.key === `easypaper_figure_auto_explain_${mode}` || event.key === `easypaper_figure_explanation_mode_${mode}`) hideFigurePreviewTooltip()
  if (event.key === `easypaper_figure_overlay_trigger_${mode}`) {
    state.figureOverlayTrigger = getModeSetting('figureOverlayTrigger', mode)
    hideFigurePreviewTooltip()
    hideCitationTooltip()
  }
  if (event.key === `easypaper_disable_citation_overlay_${mode}`) {
    state.disableCitationOverlay = getModeSetting('disableCitationOverlay', mode)
    refreshAllPageOverlays()
  }
  if (event.key === `easypaper_disable_figure_overlay_${mode}`) {
    state.disableFigureOverlay = getModeSetting('disableFigureOverlay', mode)
    if (state.disableFigureOverlay) clearFigurePreviews()
    refreshAllPageOverlays()
  }
})

settingDisablePrimer.addEventListener('change', () => {
  const disabled = !settingDisablePrimer.checked
  setModeSetting('disablePrimer', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disablePrimer = disabled
  }
})

settingDisableSuggestedQuestions.addEventListener('change', () => {
  const disabled = !settingDisableSuggestedQuestions.checked
  setModeSetting('disableSuggestedQuestions', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disableSuggestedQuestions = disabled
  }
})

settingDisableA2uiWidgets?.addEventListener('change', () => {
  const disabled = !settingDisableA2uiWidgets.checked
  setModeSetting('disableInteractiveChatWidgets', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disableInteractiveChatWidgets = disabled
  }
  syncA2uiSettingsControls()
  document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))
})

settingDisableA2uiSandbox?.addEventListener('change', () => {
  const disabled = !settingDisableA2uiSandbox.checked
  setModeSetting('disableSandboxChatVisuals', settingsTranslationModeContext, disabled)
  if (state.sessionId && normalizeSettingsMode(state.currentDocumentMode) === settingsTranslationModeContext) {
    state.disableSandboxChatVisuals = disabled
  }
  syncA2uiSettingsControls()
  document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))
})

settingToolbarAutoHide.addEventListener('change', () => {
  state.toolbarAutoHide = settingToolbarAutoHide.checked
  localStorage.setItem('easypaper_toolbar_autohide', state.toolbarAutoHide)
  // 기능을 끄면 스크롤 위치와 무관하게 즉시 툴바를 다시 보여준다 - 꺼둔 채로
  // 숨겨진 상태가 남아있으면 툴바가 영영 안 보이는 것처럼 느껴질 수 있다.
  if (!state.toolbarAutoHide) setToolbarHidden(false)
})

function systemSettingsFromForm() {
  const { provider: defaultProvider, model: defaultModel } = settingDefaultAiPicker.getValue()
  let { provider: transProvider, model: transModel } = settingTransPicker.getValue()
  if (settingTransSameAsDefault && settingTransSameAsDefault.checked) {
    transProvider = defaultProvider
    transModel = defaultModel
  }
  let { provider: chatProvider, model: chatModel } = settingChatPicker.getValue()
  if (settingChatSameAsDefault && settingChatSameAsDefault.checked) {
    chatProvider = defaultProvider
    chatModel = defaultModel
  }
  let { provider: analysisProvider, model: analysisModel } = settingAnalysisPicker.getValue()
  if (settingAnalysisSameAsDefault && settingAnalysisSameAsDefault.checked) {
    analysisProvider = defaultProvider
    analysisModel = defaultModel
  }
  let { provider: libraryProvider, model: libraryModel } = settingLibraryPicker.getValue()
  if (settingLibrarySameAsDefault && settingLibrarySameAsDefault.checked) {
    libraryProvider = defaultProvider
    libraryModel = defaultModel
  }
  let { provider: whiteboardProvider, model: whiteboardModel } = settingWhiteboardPicker.getValue()
  if (settingWhiteboardSameAsDefault && settingWhiteboardSameAsDefault.checked) {
    whiteboardProvider = defaultProvider
    whiteboardModel = defaultModel
  }
  let { provider: paper2codeProvider, model: paper2codeModel } = settingPaper2CodePicker.getValue()
  if (settingPaper2CodeSameAsDefault && settingPaper2CodeSameAsDefault.checked) {
    paper2codeProvider = defaultProvider
    paper2codeModel = defaultModel
  }
  let { provider: figureProvider, model: figureModel } = settingFigurePicker.getValue()
  if (settingFigureSameAsDefault && settingFigureSameAsDefault.checked) {
    figureProvider = defaultProvider
    figureModel = defaultModel
  }

  return {
    ollama_host: settingOllamaHost ? settingOllamaHost.value.trim() : '',
    default_ai_provider: defaultProvider || 'antigravity',
    default_ai_model: defaultModel || '',
    trans_provider: transProvider || 'antigravity',
    trans_model: transModel || '',
    chat_provider: chatProvider || 'antigravity',
    chat_model: chatModel || '',
    analysis_provider: analysisProvider || chatProvider || 'antigravity',
    analysis_model: analysisModel || chatModel || '',
    library_provider: libraryProvider || analysisProvider || chatProvider || 'antigravity',
    library_model: libraryModel || analysisModel || chatModel || '',
    whiteboard_provider: whiteboardProvider || chatProvider || 'antigravity',
    whiteboard_model: whiteboardModel || chatModel || '',
    paper2code_provider: paper2codeProvider || analysisProvider || chatProvider || 'antigravity',
    paper2code_model: paper2codeModel || analysisModel || chatModel || '',
    figure_provider: figureProvider || analysisProvider || chatProvider || 'antigravity',
    figure_model: figureModel || analysisModel || chatModel || '',
    openai_api_key: settingOpenAIKey ? settingOpenAIKey.value.trim() : '',
    gemini_api_key: settingGeminiKey ? settingGeminiKey.value.trim() : '',
    claude_api_key: settingClaudeKey ? settingClaudeKey.value.trim() : '',
    github_token: settingGithubToken ? settingGithubToken.value.trim() : '',
    delete_openai_api_key: settingOpenAIKey?.dataset.deleteRequested === 'true',
    delete_gemini_api_key: settingGeminiKey?.dataset.deleteRequested === 'true',
    delete_claude_api_key: settingClaudeKey?.dataset.deleteRequested === 'true',
    delete_github_token: settingGithubToken?.dataset.deleteRequested === 'true',
    openalex_mailto: settingOpenAlexMailto ? settingOpenAlexMailto.value.trim() : '',
  }
}

// 모델 설정(시스템 설정) + 고급 설정(번역 프롬프트)은 저장 버튼 없이 값이 바뀌면 즉시
// 저장한다. 이 창에서 바뀐 필드만 보내므로, 다른 창이나 기기에서 그 사이 바꾼 값을
// 이 창의 오래된 폼 값으로 되돌리지 않는다. fields는 폼 비교와 관계없이 보낼 값이다.
async function autoSaveSystemSettings({ silent = false, fields = {} } = {}) {
  if (!savedSystemSettings) {
    // There is nothing to compare with, so saving now could store the form's defaults.
    await refreshSystemSettings()
    showToast(t('settings:notLoadedNotSaved'), 'error')
    return null
  }
  const settings = systemSettingsFromForm()
  const changed = Object.fromEntries(Object.entries(settings).filter(([key]) =>
    // A provider and its model only make sense together.
    [key, key.replace(/_provider$/, '_model'), key.replace(/_model$/, '_provider')]
      .some(name => settings[name] !== savedSystemSettings[name])))

  try {
    const res = await saveSystemSettingsAPI({ ...changed, ...fields })
    Object.assign(savedSystemSettings, changed)
    localStorage.setItem('easypaper_easy_english_model_revision', String(Date.now()))
    easyEnglishController?.reset()
    easyEnglishController?.schedule()
    hideFigurePreviewTooltip()
    // sync compact pickers
    if (settings.trans_model) viewerTransPicker.setValue(settings.trans_provider, settings.trans_model)
    if (settings.chat_model) chatSidebarPicker.setValue(settings.chat_provider, settings.chat_model)
    if (settings.whiteboard_model) whiteboardAiPicker?.setValue(settings.whiteboard_provider, settings.whiteboard_model)
    paper2codePageModule?.setPaper2CodeGenerationModel({ provider: settings.paper2code_provider, model: settings.paper2code_model })
    if (!silent) showToast('설정이 저장되었습니다.', 'success')
    checkAIStatus()
    return res
  } catch (err) {
    showToast(err.message, 'error')
    return null
  }
}

;[settingOllamaHost, settingOpenAIKey, settingGeminiKey, settingClaudeKey, settingGithubToken, settingOpenAlexMailto].forEach(el => {
  if (el) el.addEventListener('change', () => autoSaveSystemSettings())
})

;[settingOpenAIKey, settingGeminiKey, settingClaudeKey, settingGithubToken].forEach(input => {
  input?.addEventListener('input', () => { if (input.value.trim()) input.dataset.deleteRequested = 'false' })
})
document.querySelectorAll('[data-api-key-delete]').forEach(button => {
  button.addEventListener('click', async () => {
    const provider = button.dataset.apiKeyDelete
    const input = $(provider === 'github' ? 'setting-github-token' : `setting-${provider}-key`)
    if (!input) return
    input.value = ''
    input.dataset.deleteRequested = 'true'
    if (await autoSaveSystemSettings()) await refreshSystemSettings()
    else input.dataset.deleteRequested = 'false'
  })
})

;[settingAutoGenerateKeywords, settingAutoGenerateSummaries, settingAutoGenerateFigureExplanations].forEach(el => {
  if (el) el.addEventListener('change', () => {
    persistGeneralSettingsToStorage()
    if (el === settingAutoGenerateFigureExplanations) hideFigurePreviewTooltip()
    showToast('일반 설정이 저장되었습니다.', 'success')
  })
})

modelSettingChildren.forEach(child => {
  if (child.checkbox) child.checkbox.addEventListener('change', () => autoSaveSystemSettings())
})

const glossarySettings = createGlossarySettings($('setting-glossary'), {
  language: () => settingTargetLang.value, load: getGlossaryAPI, save: saveGlossaryAPI,
})
settingTargetLang.addEventListener('change', () => { void glossarySettings.refresh() })

const promptEditor = createPromptEditor($('setting-prompt-template'), t,
  prompt => autoSaveSystemSettings({ fields: prompt }),
  () => ({ ...getTranslationOptions(settingsTranslationModeContext), documentMode: settingsTranslationModeContext,
    documentType: state.currentDocumentType || 'research_paper' }))

// 시스템 자동 업데이트: 확인(check)과 실행(run)을 분리한다 - 확인해서 새
// 업데이트가 있을 때만 실행 버튼이 활성화되고, 확인 시 변경 로그를 함께
// 보여준다. (waitForServerRestartAndReload/renderChangelogList/
// formatVersionLabel은 이 파일 아래쪽에 정의되어 있지만 function 선언이라
// 호이스팅되어 여기서도 안전하게 쓸 수 있다.)
const systemUpdateCheckBtn = $('system-update-check-btn')
const systemUpdateRunBtn = $('system-update-run-btn')
const systemUpdateStatus = $('system-update-status')
const systemUpdateChangelogBox = $('system-update-changelog-box')
const systemUpdateVersionLine = $('system-update-version-line')
const systemUpdateChangelogList = $('system-update-changelog')
const systemUpdateDevComment = $('system-update-dev-comment')
const systemUpdateDevCommentText = $('system-update-dev-comment-text')

let pendingSystemUpdateAvailable = false

function resetSystemUpdateCheckState() {
  pendingSystemUpdateAvailable = false
  if (systemUpdateRunBtn) systemUpdateRunBtn.disabled = true
  if (systemUpdateChangelogBox) systemUpdateChangelogBox.classList.add('hidden')
  renderUpdateDeveloperComment(systemUpdateDevComment, systemUpdateDevCommentText, '')
}

// 이 섹션의 "업데이트 확인/실행"은 git pull + npm build + systemctl(또는 자체
// 프로세스) 재시작을 수행한다 - git 저장소 없이 인스톨러로 배포되는 Tauri
// 데스크탑 빌드에서는 애초에 동작할 수 없는 전제라 UI 자체를 숨긴다. 백엔드
// 라우트는 서버/Docker 배포에서 계속 써야 하므로 그대로 둔다(변경 없음).
// window.__TAURI_INTERNALS__는 Tauri v2 webview에서만 주입되는 전역 값이다.
const isTauriDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
let systemUpdateAllowed = !isTauriDesktop
let lastKnownServerBootId = null
const systemUpdateSection = $('system-update-section')
if (isTauriDesktop && systemUpdateSection) {
  systemUpdateSection.classList.add('hidden')
}

// ── 데스크탑(Tauri) 자체 업데이트: tauri-plugin-updater를 프론트에서 직접 호출한다.
// 기존에는 Rust 쪽 setup()에서 check()만 호출하고 결과를 로그에 남기는 게
// 전부라, 새 버전이 있어도 사용자에게 전달되거나 실제로 설치되는 경로가
// 전혀 없었다. updater:default 권한(check/download/install)과
// process:allow-restart 권한은 이미 capabilities/default.json에 있었으므로
// (스파이크 때 미리 넣어뒀던 것으로 보임) 프론트 바인딩만 연결하면 된다.
const tauriUpdateSection = $('tauri-update-section')
const tauriCurrentVersionLabel = $('tauri-current-version-label')
const tauriUpdateCheckBtn = $('tauri-update-check-btn')
const tauriUpdateInstallBtn = $('tauri-update-install-btn')
const tauriUpdateStatus = $('tauri-update-status')
const tauriUpdateNotesBox = $('tauri-update-notes-box')
const tauriUpdateVersionLine = $('tauri-update-version-line')
const tauriUpdateNotes = $('tauri-update-notes')
const tauriUpdateDevComment = $('tauri-update-dev-comment')
const tauriUpdateDevCommentText = $('tauri-update-dev-comment-text')
installReleaseNotesLinks(tauriUpdateNotes, openExternalUrl)
const settingTauriUpdateCheckInterval = $('setting-tauri-update-check-interval')

let pendingTauriUpdate = null
// 같은 버전으로는 팝업을 한 세션에 한 번만 띄운다 - "나중에"를 눌러도
// 주기적 재확인 때마다 같은 안내가 반복해서 뜨는 것을 막기 위함.
let lastNotifiedTauriUpdateVersion = null

// 데스크탑판 자동 업데이트 확인 주기 설정. 웹(git 기반) 배포판은 서버 쪽
// DB에 last_checked_at을 저장하지만(getUpdateCheckConfigAPI), 데스크탑은
// 사용자별 로컬 앱 설정이라 서버에 저장할 이유가 없어 localStorage를 쓴다.
const TAURI_UPDATE_CHECK_STORAGE_KEY = 'easypaper_tauri_update_check_interval'
const TAURI_UPDATE_LAST_CHECKED_STORAGE_KEY = 'easypaper_tauri_update_last_checked_at'

function getTauriUpdateCheckInterval() {
  return localStorage.getItem(TAURI_UPDATE_CHECK_STORAGE_KEY) || 'weekly'
}

if (settingTauriUpdateCheckInterval) {
  syncSelectValue(settingTauriUpdateCheckInterval, getTauriUpdateCheckInterval())
  settingTauriUpdateCheckInterval.addEventListener('change', () => {
    localStorage.setItem(TAURI_UPDATE_CHECK_STORAGE_KEY, settingTauriUpdateCheckInterval.value)
  })
  globalSettingsBtn.addEventListener('click', () => {
    syncSelectValue(settingTauriUpdateCheckInterval, getTauriUpdateCheckInterval())
  })
}

// 로그인 시 1회 체크로는 앱을 오래 켜둔 사용자가 새 버전을 놓칠 수 있어,
// 앱이 열려 있는 동안에도 재확인이 필요하다. 그렇다고 설정된 간격(매일/매주)
// 그대로 setInterval을 걸면 앱을 그 간격보다 짧게 켰다 껐다 하는 사용자는
// 영영 체크가 안 도는 문제가 생기므로, 웹의 maybeAutoCheckForUpdate와 동일한
// 방식을 쓴다 - 짧은 주기(1시간)로 깨어나 "마지막 확인 이후 설정된 간격이
// 지났는지"만 가볍게 확인하고, 지났을 때만 실제 업데이트 체크를 수행한다.
// checkAuthentication()이 (재로그인 등으로) 여러 번 실행될 수 있으므로
// 타이머가 중복 생성되지 않도록 항상 기존 것을 먼저 정리한다.
const TAURI_UPDATE_DUE_CHECK_TICK_MS = 60 * 60 * 1000 // 1시간
let tauriUpdatePollingTimer = null

async function maybeCheckTauriUpdateIfDue() {
  const interval = getTauriUpdateCheckInterval()
  if (interval === 'never') return
  const intervalMs = UPDATE_CHECK_INTERVAL_MS[interval] || UPDATE_CHECK_INTERVAL_MS.weekly
  const lastCheckedAt = Number(localStorage.getItem(TAURI_UPDATE_LAST_CHECKED_STORAGE_KEY) || 0)
  const dueNow = !lastCheckedAt || (Date.now() - lastCheckedAt) >= intervalMs
  if (!dueNow) return
  await checkTauriUpdate({ silent: true })
}

function startTauriUpdatePolling() {
  if (tauriUpdatePollingTimer) clearInterval(tauriUpdatePollingTimer)
  tauriUpdatePollingTimer = setInterval(maybeCheckTauriUpdateIfDue, TAURI_UPDATE_DUE_CHECK_TICK_MS)
}

if (isTauriDesktop && tauriUpdateSection) {
  tauriUpdateSection.classList.remove('hidden')
}

async function loadTauriAppVersion() {
  if (!isTauriDesktop || !tauriCurrentVersionLabel) return
  try {
    const { getVersion } = await import('@tauri-apps/api/app')
    const version = await getVersion()
    tauriCurrentVersionLabel.textContent = `현재 버전: v${version}`
  } catch (err) {
    console.warn('데스크탑 앱 버전 조회 실패:', err)
  }
}

function resetTauriUpdateState() {
  pendingTauriUpdate = null
  if (tauriUpdateInstallBtn) {
    tauriUpdateInstallBtn.disabled = true
    tauriUpdateInstallBtn.classList.add('hidden')
  }
  if (tauriUpdateNotesBox) tauriUpdateNotesBox.classList.add('hidden')
  renderUpdateDeveloperComment(tauriUpdateDevComment, tauriUpdateDevCommentText, '')
}

async function checkTauriUpdate({ silent = false } = {}) {
  if (!isTauriDesktop) return
  localStorage.setItem(TAURI_UPDATE_LAST_CHECKED_STORAGE_KEY, String(Date.now()))
  resetTauriUpdateState()
  if (!silent && tauriUpdateCheckBtn) {
    tauriUpdateCheckBtn.disabled = true
    tauriUpdateCheckBtn.innerHTML = icon('refreshCw', 13, 'style="vertical-align:-2px;margin-right:4px"') + '확인 중…'
  }
  if (!silent && tauriUpdateStatus) {
    tauriUpdateStatus.style.color = 'var(--text-secondary)'
    tauriUpdateStatus.textContent = ''
  }

  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const update = await check()
    if (update) {
      pendingTauriUpdate = update
      const developerComments = await fetchUpdateDeveloperCommentSafe({
        fromVersion: update.currentVersion,
        toVersion: update.version,
      })
      if (tauriUpdateVersionLine) {
        tauriUpdateVersionLine.textContent = `v${update.currentVersion} → v${update.version}`
      }
      if (tauriUpdateNotes) {
        renderReleaseNotes(tauriUpdateNotes, update.body)
      }
      if (tauriUpdateNotesBox) tauriUpdateNotesBox.classList.remove('hidden')
      renderUpdateDeveloperComment(tauriUpdateDevComment, tauriUpdateDevCommentText, developerComments)
      if (tauriUpdateInstallBtn) {
        tauriUpdateInstallBtn.disabled = false
        tauriUpdateInstallBtn.classList.remove('hidden')
      }
      if (tauriUpdateStatus) {
        tauriUpdateStatus.style.color = '#10b981'
        tauriUpdateStatus.textContent = '새 업데이트가 있습니다.'
      }
      // 백그라운드(로그인 직후/주기적 재확인) 체크일 때만 팝업으로 알림 -
      // 사용자가 설정 화면에서 직접 확인 버튼을 눌렀을 때는 이미 결과가
      // 그 자리에 보이므로 팝업까지 겹쳐 띄우지 않는다.
      if (silent && update.version !== lastNotifiedTauriUpdateVersion) {
        lastNotifiedTauriUpdateVersion = update.version
        showTauriUpdateAvailableModal(update, developerComments)
      }
    } else if (tauriUpdateStatus) {
      tauriUpdateStatus.style.color = 'var(--text-secondary)'
      tauriUpdateStatus.textContent = '이미 최신 버전입니다.'
    }
  } catch (err) {
    if (tauriUpdateStatus) {
      tauriUpdateStatus.style.color = '#ef4444'
      tauriUpdateStatus.textContent = '업데이트 확인 실패: ' + (err.message || err)
    }
  } finally {
    if (tauriUpdateCheckBtn) {
      tauriUpdateCheckBtn.disabled = false
      tauriUpdateCheckBtn.innerHTML = icon('checkCircle', 13, 'style="vertical-align:-2px;margin-right:4px"') + '업데이트 확인'
    }
  }
}

// 설정 화면과 "업데이트 발견" 팝업 양쪽에서 이 함수를 호출할 수 있으므로,
// 진행 상태를 두 위치의 상태 텍스트에 동시에 반영한다 (없는 쪽은 무시).
function setTauriUpdateStatusText(text, color = 'var(--text-secondary)') {
  ;[tauriUpdateStatus, updateAvailableStatus].forEach(el => {
    if (!el) return
    el.style.color = color
    el.textContent = text
  })
}

async function installTauriUpdate() {
  if (!pendingTauriUpdate) return
  const ok = await showCustomConfirm(
    `새 버전(v${pendingTauriUpdate.version})을 다운로드하고 설치한 뒤 앱을 재시작하시겠습니까?`,
    { title: '앱 업데이트', confirmText: '설치 후 재시작', danger: false }
  )
  if (!ok) return

  if (tauriUpdateInstallBtn) tauriUpdateInstallBtn.disabled = true
  if (tauriUpdateCheckBtn) tauriUpdateCheckBtn.disabled = true
  if (updateAvailableNowBtn) updateAvailableNowBtn.disabled = true
  if (updateAvailableLaterBtn) updateAvailableLaterBtn.disabled = true
  if (updateAvailableProgressArea) updateAvailableProgressArea.classList.remove('hidden')
  if (updateAvailableActions) updateAvailableActions.style.display = 'none'

  try {
    // 이 페이지 자체가 로컬 백엔드 sidecar(127.0.0.1:*)가 서빙하는 정적
    // 파일이라, 아래에서 sidecar를 죽이고 나면 그 시점까지 한 번도 로드된
    // 적 없는 청크(dynamic import)는 더 이상 네트워크로 가져올 수 없다.
    // relaunch()에 필요한 plugin-process는 지금까지 쓰인 적이 없으므로
    // sidecar를 죽이기 전에 미리 import해 브라우저가 청크를 확보해 두게
    // 한다 - 순서를 바꾸지 않으면 "Importing a module script failed" 오류로
    // 설치가 실패한다.
    const { relaunch } = await import('@tauri-apps/plugin-process')

    const { invoke } = await import('@tauri-apps/api/core')

    let downloadedBytes = 0
    let totalBytes = 0
    await applyDesktopUpdate(pendingTauriUpdate, {
      stopBackend: () => invoke('kill_backend_sidecar'),
      relaunch,
      onEvent: (event) => {
        switch (event.event) {
          case 'Started':
            totalBytes = event.data.contentLength || 0
            setTauriUpdateStatusText('다운로드 시작…')
            break
          case 'Progress':
            downloadedBytes += event.data.chunkLength
            setTauriUpdateStatusText(totalBytes
              ? `다운로드 중… ${Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))}%`
              : '다운로드 중…')
            break
          case 'Finished':
            setTauriUpdateStatusText('설치 중… 곧 앱이 재시작됩니다.')
            break
        }
      }
    })
  } catch (err) {
    setTauriUpdateStatusText('설치 실패: ' + (err.message || err), '#ef4444')
    if (tauriUpdateInstallBtn) tauriUpdateInstallBtn.disabled = false
    if (tauriUpdateCheckBtn) tauriUpdateCheckBtn.disabled = false
    if (updateAvailableNowBtn) updateAvailableNowBtn.disabled = false
    if (updateAvailableLaterBtn) updateAvailableLaterBtn.disabled = false
    if (updateAvailableActions) updateAvailableActions.style.display = 'flex'
  }
}

// 로그인 직후/주기적 백그라운드 체크에서 새 버전을 찾았을 때, 설정 화면까지
// 들어가지 않아도 알 수 있도록 "업데이트 발견" 팝업(update-available-modal)을
// 띄운다. 이 팝업은 원래 웹(git 기반) 배포판 전용이었는데, "지금 업데이트"
// 버튼 핸들러를 데스크탑 분기로 나눠 재사용한다.
function showTauriUpdateAvailableModal(update, developerComment = '') {
  if (!updateAvailableModal) return
  pendingTauriUpdate = update
  if (updateAvailableVersionLine) {
    updateAvailableVersionLine.textContent = `v${update.currentVersion} → v${update.version}`
  }
  if (updateAvailableChangelog) {
    const notes = document.createElement('li')
    renderReleaseNotes(notes, update.body)
    updateAvailableChangelog.replaceChildren(notes)
  }
  renderUpdateDeveloperComment(updateAvailableDevComment, updateAvailableDevCommentText, developerComment)
  if (updateAvailableProgressArea) updateAvailableProgressArea.classList.add('hidden')
  if (updateAvailableActions) updateAvailableActions.style.display = 'flex'
  if (updateAvailableNowBtn) updateAvailableNowBtn.disabled = false
  if (updateAvailableLaterBtn) updateAvailableLaterBtn.disabled = false
  openOverlayModal(updateAvailableModal)
}

if (tauriUpdateCheckBtn) {
  tauriUpdateCheckBtn.addEventListener('click', () => checkTauriUpdate())
}
if (tauriUpdateInstallBtn) {
  tauriUpdateInstallBtn.addEventListener('click', installTauriUpdate)
}

if (systemUpdateCheckBtn && !isTauriDesktop) {
  systemUpdateCheckBtn.addEventListener('click', async () => {
    systemUpdateCheckBtn.disabled = true
    systemUpdateCheckBtn.innerHTML = icon('refreshCw', 13, 'style="vertical-align:-2px;margin-right:4px"') + '확인 중…'
    resetSystemUpdateCheckState()
    if (systemUpdateStatus) { systemUpdateStatus.style.color = 'var(--text-secondary)'; systemUpdateStatus.textContent = '' }

    try {
      const result = await checkForUpdateAPI(getLocale())
      if (currentVersionLabel && result.current_version) {
        currentVersionLabel.textContent = `현재 버전: ${formatVersionLabel(result.current_version, result.current_version_date)}`
      }
      if (!result.ok) {
        systemUpdateStatus.style.color = '#ef4444'
        systemUpdateStatus.textContent = result.error || '업데이트 확인 실패'
      } else if (result.update_available) {
        pendingSystemUpdateAvailable = true
        if (systemUpdateVersionLine) {
          systemUpdateVersionLine.textContent = `${formatVersionLabel(result.current_version, result.current_version_date)} → ${formatVersionLabel(result.latest_version, result.latest_version_date)}`
        }
        renderChangelogList(systemUpdateChangelogList, result.changelog)
        if (systemUpdateChangelogBox) systemUpdateChangelogBox.classList.remove('hidden')
        renderUpdateDeveloperComment(systemUpdateDevComment, systemUpdateDevCommentText, result.developer_comments ?? result.developer_comment)
        if (systemUpdateRunBtn) systemUpdateRunBtn.disabled = false
        systemUpdateStatus.style.color = '#10b981'
        systemUpdateStatus.textContent = '새 업데이트가 있습니다.'
      } else {
        systemUpdateStatus.style.color = 'var(--text-secondary)'
        systemUpdateStatus.textContent = '이미 최신 버전입니다.'
      }
    } catch (err) {
      systemUpdateStatus.style.color = '#ef4444'
      systemUpdateStatus.textContent = err.message || '업데이트 확인 실패'
    } finally {
      systemUpdateCheckBtn.disabled = false
      systemUpdateCheckBtn.innerHTML = icon('checkCircle', 13, 'style="vertical-align:-2px;margin-right:4px"') + '업데이트 확인'
    }
  })
}

if (systemUpdateRunBtn && !isTauriDesktop) {
  systemUpdateRunBtn.addEventListener('click', async () => {
    if (!pendingSystemUpdateAvailable) return
    const ok = await showCustomConfirm('정말 GitHub 최신 코드로 자동 업데이트를 실행하시겠습니까?\n업데이트가 완료되면 서버가 자동으로 다시 시작되며 약 3~5초 동안 연결이 끊길 수 있습니다.', { title: '시스템 업데이트', confirmText: '업데이트', danger: true })
    if (!ok) return

    systemUpdateRunBtn.disabled = true
    if (systemUpdateCheckBtn) systemUpdateCheckBtn.disabled = true
    systemUpdateRunBtn.innerHTML = icon('refreshCw', 13, 'style="vertical-align:-2px;margin-right:4px"') + '업데이트 진행 중…'
    systemUpdateStatus.style.color = 'var(--text-secondary)'
    systemUpdateStatus.textContent = 'GitHub 코드 가져오는 중…'

    const restoreRunButtonsWithError = (msg) => {
      systemUpdateRunBtn.disabled = false
      if (systemUpdateCheckBtn) systemUpdateCheckBtn.disabled = false
      systemUpdateRunBtn.innerHTML = icon('download', 13, 'style="vertical-align:-2px;margin-right:4px"') + '최신 업데이트 실행'
      systemUpdateStatus.style.color = '#ef4444' // 빨간색
      systemUpdateStatus.textContent = msg || '업데이트 실패'
      showToast(msg || '업데이트 실패', 'error')
    }

    try {
      const res = await triggerSystemUpdateAPI()
      const prevBootId = res.boot_id || lastKnownServerBootId
      if (res.ok) {
        systemUpdateStatus.style.color = '#10b981' // 초록색
        systemUpdateStatus.textContent = '업데이트 성공! 서버 재시작을 기다리는 중…'
        showToast(res.message, 'success')
        await waitForServerRestartAndReload(prevBootId, { onFailure: restoreRunButtonsWithError })
      } else {
        restoreRunButtonsWithError(res.message)
      }
    } catch (err) {
      // 401/403/400/500 등 명확한 HTTP 에러는 서버 재시작이 아니라 요청 실패다.
      // 네트워크 단절(!err.status)이나 리버스 프록시 게이트웨이 타임아웃(502/504)만
      // 빌드 진행 중 또는 재기동 구간으로 간주해 상태 폴링으로 넘긴다.
      if (err?.status && err.status !== 502 && err.status !== 504) {
        restoreRunButtonsWithError(err.message)
        return
      }
      systemUpdateStatus.style.color = '#ef4444'
      systemUpdateStatus.textContent = '서버 재시작을 감지했습니다. 잠시 후 새로고침합니다…'
      showToast('서버 재기동을 감지했습니다. 잠시 후 새로고침합니다.', 'info')
      await waitForServerRestartAndReload(lastKnownServerBootId, { onFailure: restoreRunButtonsWithError })
    }
  })
}

// ── 자동 업데이트 확인 / 새 버전 안내 / 업데이트 완료 안내 ──────────────
const settingUpdateCheckInterval = $('setting-update-check-interval')
const currentVersionLabel = $('current-version-label')

const updateAvailableModal = $('update-available-modal')
const updateAvailableCloseBtn = $('update-available-close-btn')
const updateAvailableVersionLine = $('update-available-version-line')
const updateAvailableChangelog = $('update-available-changelog')
const updateAvailableDevComment = $('update-available-dev-comment')
const updateAvailableDevCommentText = $('update-available-dev-comment-text')
installReleaseNotesLinks(updateAvailableChangelog, openExternalUrl)
const updateAvailableProgressArea = $('update-available-progress-area')
const updateAvailableStatus = $('update-available-status')
const updateAvailableActions = $('update-available-actions')
const updateAvailableLaterBtn = $('update-available-later-btn')
const updateAvailableNowBtn = $('update-available-now-btn')

const updateCompleteModal = $('update-complete-modal')
const updateCompleteCloseBtn = $('update-complete-close-btn')
const updateCompleteVersionLine = $('update-complete-version-line')
const updateCompleteChangelog = $('update-complete-changelog')
const updateCompleteDevComment = $('update-complete-dev-comment')
const updateCompleteDevCommentText = $('update-complete-dev-comment-text')
const updateCompleteConfirmBtn = $('update-complete-confirm-btn')

const fullChangelogModal   = $('full-changelog-modal')
const fullChangelogCloseBtn = $('full-changelog-close-btn')
const fullChangelogLoading = $('full-changelog-loading')
const fullChangelogContent = $('full-changelog-content')
let fullChangelogMarkdown = ''

async function refreshSettingsAppInfo() {
  try {
    const info = await getFullChangelogAPI()
    fullChangelogMarkdown = info.content || ''
    if (currentVersionLabel && info.version) {
      currentVersionLabel.textContent = `현재 버전: ${formatVersionLabel(info.version, info.version_date)}`
    }
  } catch (err) {
    console.warn(t('settings:versionHistoryLoadFailed'), err)
  }
}

function closeFullChangelogModal() {
  if (fullChangelogModal) closeOverlayModal(fullChangelogModal)
}

if (fullChangelogCloseBtn) fullChangelogCloseBtn.addEventListener('click', closeFullChangelogModal)
if (fullChangelogModal) {
  fullChangelogModal.addEventListener('click', (e) => {
    if (e.target === fullChangelogModal) closeFullChangelogModal()
  })
}

const fullChangelogTrigger = currentVersionLabel
if (fullChangelogTrigger) {
  fullChangelogTrigger.addEventListener('click', async () => {
    if (!fullChangelogModal) return
    openOverlayModal(fullChangelogModal)
    fullChangelogLoading.classList.remove('hidden')
    fullChangelogContent.classList.add('hidden')
    fullChangelogContent.innerHTML = ''

    try {
      await refreshSettingsAppInfo()
      fullChangelogContent.innerHTML = fullChangelogMarkdown
        ? sanitizeMarkedHtml(marked.parse(fullChangelogMarkdown))
        : '<p>변경 이력을 찾을 수 없습니다.</p>'
    } catch (err) {
      fullChangelogContent.innerHTML = `<p>${escapeHtml(t('settings:changelog.loadFailed', { message: err.message || '' }))}</p>`
    } finally {
      fullChangelogLoading.classList.add('hidden')
      fullChangelogContent.classList.remove('hidden')
    }
  })
}

const UPDATE_CHECK_INTERVAL_MS = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
}

// 버전 해시 자체는 그대로 두고, 화면에는 날짜를 함께 보여줘 더 읽기 쉽게 함
function formatVersionLabel(sha, date) {
  if (!sha) return ''
  return date ? `${date} · ${sha}` : sha
}

function normalizeUpdateDeveloperComments(commentsOrText) {
  if (Array.isArray(commentsOrText)) {
    return commentsOrText
      .map(entry => {
        if (!entry || typeof entry !== 'object') return null
        const comment = typeof entry.comment === 'string' ? entry.comment.trim() : ''
        if (!comment) return null
        const rawVersion = typeof entry.version === 'string' ? entry.version.trim() : ''
        const version = rawVersion.replace(/^[vV]/, '')
        return { version, comment }
      })
      .filter(Boolean)
  }
  const normalized = typeof commentsOrText === 'string' ? commentsOrText.trim() : ''
  return normalized ? [{ version: '', comment: normalized }] : []
}

function renderUpdateDeveloperComment(boxEl, textEl, commentsOrText) {
  if (!boxEl || !textEl) return
  const entries = normalizeUpdateDeveloperComments(commentsOrText)
  textEl.replaceChildren()
  if (entries.length === 0) {
    boxEl.classList.add('hidden')
    return
  }
  if (entries.length === 1) {
    textEl.textContent = entries[0].comment
    boxEl.classList.remove('hidden')
    return
  }
  const listEl = document.createElement('ul')
  listEl.className = 'update-dev-comment-list'
  for (const entry of entries) {
    const itemEl = document.createElement('li')
    itemEl.className = 'update-dev-comment-item'
    if (entry.version) {
      const versionEl = document.createElement('span')
      versionEl.className = 'update-dev-comment-version'
      versionEl.textContent = `v${entry.version}`
      itemEl.appendChild(versionEl)
    }
    const bodyEl = document.createElement('span')
    bodyEl.className = 'update-dev-comment-item-text'
    bodyEl.textContent = entry.comment
    itemEl.appendChild(bodyEl)
    listEl.appendChild(itemEl)
  }
  textEl.appendChild(listEl)
  boxEl.classList.remove('hidden')
}

async function fetchUpdateDeveloperCommentSafe({ fromVersion = '', toVersion = '' } = {}) {
  try {
    const res = await getUpdateDeveloperCommentAPI(getLocale(), { fromVersion, toVersion })
    if (Array.isArray(res?.comments)) {
      return normalizeUpdateDeveloperComments(res.comments)
    }
    return normalizeUpdateDeveloperComments(res?.comment)
  } catch (_) {
    return []
  }
}

function renderChangelogList(ulEl, changelog) {
  if (!ulEl) return
  if (!changelog || changelog.length === 0) {
    ulEl.innerHTML = `<li style="font-size: 12.5px; color: var(--text-muted);">세부 변경 내역이 없습니다.</li>`
    return
  }
  ulEl.innerHTML = changelog.map(c => `
    <li style="display: flex; gap: 8px; font-size: 12.5px; color: var(--text-primary); line-height: 1.5;">
      <span style="color: var(--control-accent); flex-shrink: 0;">•</span>
      <span>${escapeHtml(c.subject)}</span>
    </li>
  `).join('')
}

// 설정 화면에서 자동 업데이트 확인 주기를 로드/저장
async function initUpdateCheckSettingUI() {
  if (!settingUpdateCheckInterval || !systemUpdateAllowed) return
  try {
    const cfg = await getUpdateCheckConfigAPI()
    syncSelectValue(settingUpdateCheckInterval, cfg.interval || 'weekly')
  } catch (err) {
    console.warn('업데이트 확인 설정 로드 실패:', err)
  }
}
globalSettingsBtn.addEventListener('click', initUpdateCheckSettingUI)

if (settingUpdateCheckInterval) {
  settingUpdateCheckInterval.addEventListener('change', async () => {
    try {
      await setUpdateCheckConfigAPI(settingUpdateCheckInterval.value)
      showToast('자동 업데이트 확인 설정이 저장되었습니다.', 'success')
    } catch (err) {
      showToast(err.message || '설정 저장 실패', 'error')
    }
  })
}

function closeUpdateAvailableModal() {
  if (updateAvailableModal) closeOverlayModal(updateAvailableModal)
}

function closeUpdateCompleteModal() {
  if (updateCompleteModal) closeOverlayModal(updateCompleteModal)
  const next = afterUpdateCompleteClosed
  afterUpdateCompleteClosed = null
  next?.()
}

if (updateAvailableCloseBtn) updateAvailableCloseBtn.addEventListener('click', closeUpdateAvailableModal)
if (updateAvailableLaterBtn) updateAvailableLaterBtn.addEventListener('click', closeUpdateAvailableModal)
if (updateAvailableModal) {
  updateAvailableModal.addEventListener('click', (e) => {
    if (e.target === updateAvailableModal) closeUpdateAvailableModal()
  })
}
if (updateCompleteCloseBtn) updateCompleteCloseBtn.addEventListener('click', closeUpdateCompleteModal)
if (updateCompleteConfirmBtn) updateCompleteConfirmBtn.addEventListener('click', closeUpdateCompleteModal)
if (updateCompleteModal) {
  updateCompleteModal.addEventListener('click', (e) => {
    if (e.target === updateCompleteModal) closeUpdateCompleteModal()
  })
}

// 서버가 실제로 새 프로세스(새 boot_id)로 재시작될 때까지 폴링한 뒤 새로고침한다.
// 이전 프로세스가 종료되기 전(1초 대기 구간 또는 프록시 504 타임아웃 후 백그라운드 빌드 중)에
// 200 OK를 반환하더라도 boot_id가 그대로면 조기 새로고침(Nginx 502 고착)하지 않고 계속 대기한다.
async function waitForServerRestartAndReload(previousBootId = null, { onFailure } = {}) {
  await new Promise(resolve => setTimeout(resolve, 2000))
  let maxAttempts = 30
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const auth = await checkAuthAPI()
      if (auth) {
        if (!previousBootId || !auth.boot_id || auth.boot_id !== previousBootId) {
          location.reload()
          return
        }
        const updateStatus = await getSystemUpdateStatusAPI()
        if (updateStatus) {
          if (updateStatus.in_progress && maxAttempts < 80) {
            maxAttempts = 80 // 의존성 설치 + 프론트엔드 장기 빌드 시 최대 약 2분 대기
          } else if (!updateStatus.in_progress && updateStatus.last_result && updateStatus.last_result.ok === false) {
            if (onFailure) onFailure(updateStatus.last_result.message)
            return
          }
        }
      }
    } catch (err) {
      // 아직 재시작 중 - 계속 폴링
    }
    await new Promise(resolve => setTimeout(resolve, 1500))
  }
  // 시간이 오래 걸려도 일단 새로고침을 시도해본다
  location.reload()
}

if (updateAvailableNowBtn) {
  updateAvailableNowBtn.addEventListener('click', async () => {
    // 데스크탑에서는 git pull이 아니라 tauri-plugin-updater 다운로드/설치/
    // 재시작 플로우를 그대로 재사용한다 (installTauriUpdate가 이 팝업의
    // 상태 표시도 함께 갱신함 - setTauriUpdateStatusText 참고).
    if (isTauriDesktop) {
      await installTauriUpdate()
      return
    }
    updateAvailableNowBtn.disabled = true
    if (updateAvailableLaterBtn) updateAvailableLaterBtn.disabled = true
    if (updateAvailableProgressArea) updateAvailableProgressArea.classList.remove('hidden')
    if (updateAvailableActions) updateAvailableActions.style.display = 'none'
    if (updateAvailableStatus) updateAvailableStatus.textContent = 'GitHub 코드 가져오는 중…'

    const restoreModalActionsWithError = (msg) => {
      if (updateAvailableStatus) updateAvailableStatus.textContent = msg || '업데이트 실패'
      showToast(msg || '업데이트 실패', 'error')
      updateAvailableNowBtn.disabled = false
      if (updateAvailableLaterBtn) updateAvailableLaterBtn.disabled = false
      if (updateAvailableActions) updateAvailableActions.style.display = 'flex'
    }

    try {
      const res = await triggerSystemUpdateAPI()
      const prevBootId = res.boot_id || lastKnownServerBootId
      if (res.ok) {
        if (updateAvailableStatus) updateAvailableStatus.textContent = '업데이트 성공! 서버 재시작을 기다리는 중…'
        await waitForServerRestartAndReload(prevBootId, { onFailure: restoreModalActionsWithError })
      } else {
        restoreModalActionsWithError(res.message)
      }
    } catch (err) {
      if (err?.status && err.status !== 502 && err.status !== 504) {
        restoreModalActionsWithError(err.message)
        return
      }
      if (updateAvailableStatus) updateAvailableStatus.textContent = '서버 재시작을 감지했습니다. 잠시 후 새로고침합니다…'
      await waitForServerRestartAndReload(lastKnownServerBootId, { onFailure: restoreModalActionsWithError })
    }
  })
}

// 설정된 주기(매일/매주)가 지났으면 원격 저장소를 확인해 새 버전이 있는지 확인하고,
// 있으면 변경 로그와 함께 안내 팝업을 띄운다. "사용 안 함"이면 절대 확인하지 않는다.
async function maybeAutoCheckForUpdate() {
  try {
    const cfg = await getUpdateCheckConfigAPI()
    syncSelectValue(settingUpdateCheckInterval, cfg.interval || 'weekly')
    if (cfg.interval === 'never') return

    const intervalMs = UPDATE_CHECK_INTERVAL_MS[cfg.interval] || UPDATE_CHECK_INTERVAL_MS.weekly
    const lastCheckedAt = cfg.last_checked_at ? new Date(cfg.last_checked_at).getTime() : 0
    const dueNow = !lastCheckedAt || (Date.now() - lastCheckedAt) >= intervalMs
    if (!dueNow) return

    const result = await checkForUpdateAPI(getLocale())
    if (currentVersionLabel && result.current_version) {
      currentVersionLabel.textContent = `현재 버전: ${formatVersionLabel(result.current_version, result.current_version_date)}`
    }
    if (!result.ok || !result.update_available) return

    if (updateAvailableVersionLine) {
      updateAvailableVersionLine.textContent = `${formatVersionLabel(result.current_version, result.current_version_date)} → ${formatVersionLabel(result.latest_version, result.latest_version_date)}`
    }
    renderChangelogList(updateAvailableChangelog, result.changelog)
    renderUpdateDeveloperComment(updateAvailableDevComment, updateAvailableDevCommentText, result.developer_comments ?? result.developer_comment)
    if (updateAvailableProgressArea) updateAvailableProgressArea.classList.add('hidden')
    if (updateAvailableActions) updateAvailableActions.style.display = 'flex'
    if (updateAvailableNowBtn) updateAvailableNowBtn.disabled = false
    if (updateAvailableLaterBtn) updateAvailableLaterBtn.disabled = false
    if (updateAvailableModal) openOverlayModal(updateAvailableModal)
  } catch (err) {
    console.warn('자동 업데이트 확인 실패:', err)
  }
}

// 직전 재시작으로 버전이 바뀌었다면(=방금 업데이트 적용됨) 변경 로그와 함께
// "업데이트 완료" 안내를 1회만 보여준다. 팝업을 실제로 띄웠는지(true/false)를
// 반환해, 호출부가 "새 업데이트 확인" 팝업과 동시에 겹쳐 뜨지 않게 조율한다.
async function checkPostUpdateNoticeOnce() {
  try {
    const notice = await getPostUpdateNoticeAPI(getLocale())
    if (currentVersionLabel && notice.version) {
      currentVersionLabel.textContent = `현재 버전: ${formatVersionLabel(notice.version, notice.version_date)}`
    }
    if (!notice.show) return false

    if (updateCompleteVersionLine) {
      updateCompleteVersionLine.textContent = `버전 ${formatVersionLabel(notice.version, notice.version_date)}로 업데이트되었습니다.`
    }
    renderChangelogList(updateCompleteChangelog, notice.changelog)
    renderUpdateDeveloperComment(updateCompleteDevComment, updateCompleteDevCommentText, notice.developer_comments ?? notice.developer_comment)
    if (updateCompleteModal) openOverlayModal(updateCompleteModal)
    return true
  } catch (err) {
    console.warn('업데이트 완료 안내 조회 실패:', err)
    return false
  }
}

async function refreshPageBitmapCacheStatus() {
  if (!pageBitmapCacheStatus) return
  try {
    const stats = await getPageCacheStats()
    const usedMb = ((stats.totalBytes || 0) / (1024 * 1024)).toFixed(1)
    const maxMb = Math.round((stats.maxBytes || 150 * 1024 * 1024) / (1024 * 1024))
    pageBitmapCacheStatus.textContent = t('settings:pageBitmapCache.usage', {
      usedMb,
      maxMb,
      pages: stats.pageCount || 0,
      docs: stats.docCount || 0,
    })
  } catch {
    pageBitmapCacheStatus.textContent = '0.0 MB / 150 MB'
  }
}

// 브라우저 PDF 렌더링 캐시(IndexedDB) 비우기
if (clearPageBitmapCacheBtn) {
  clearPageBitmapCacheBtn.addEventListener('click', async () => {
    const ok = await showCustomConfirm(
      t('settings:pageBitmapCache.confirmMessage'),
      {
        title: t('settings:pageBitmapCache.confirmTitle'),
        confirmText: t('settings:pageBitmapCache.confirmAction'),
        danger: true,
      }
    )
    if (!ok) return
    try {
      const prev = await clearAllPageCaches()
      const freedMb = ((prev?.totalBytes || 0) / (1024 * 1024)).toFixed(1)
      await refreshPageBitmapCacheStatus()
      showToast(
        t('settings:pageBitmapCache.clearedToast', {
          pages: prev?.pageCount || 0,
          freedMb,
        }),
        'success'
      )
    } catch (err) {
      showToast(err.message || t('settings:pageBitmapCache.clearFailed'), 'error')
    }
  })
}

// 로컬 캐시 비우기
clearCacheBtn.addEventListener('click', async () => {
  const ok = await showCustomConfirm('브라우저에 저장된 PDF 어노테이션(밑줄, 하이라이트) 정보 및 설정을 모두 초기화하시겠습니까?', { title: '캐시 및 설정 초기화', confirmText: '초기화', danger: true })
  if (ok) {
    await clearAllPageCaches().catch(() => {})
    Object.keys(localStorage).forEach(key => {
      if (key.startsWith('easypaper_')) {
        localStorage.removeItem(key)
      }
    })
    showToast('캐시가 초기화되었습니다.', 'success')
    closeOverlayModal(settingsModal)
    location.reload()
  }
})

// 서버 측 PDF 텍스트 추출 결과 캐시 비우기 (재시작 후 첫 열람 가속용 - 지워도
// 다음 열람 시 자동으로 다시 채워지므로 데이터 손실 없음)
if (clearPagesCacheBtn) {
  clearPagesCacheBtn.addEventListener('click', async () => {
    const ok = await showCustomConfirm('서버에 저장된 PDF 텍스트 추출 캐시를 모두 삭제하시겠습니까?\n현재 선택한 파서를 모든 PDF에 적용합니다. 엔진이 변경된 문서는 기존 번역·분석 결과도 다시 생성해야 합니다.', { title: '서버 캐시 비우기', confirmText: '삭제', danger: true })
    if (!ok) return
    try {
      const result = await clearPagesCacheAPI()
      const freedMb = ((result.freed_bytes || 0) / (1024 * 1024)).toFixed(1)
      showToast(`캐시 파일 ${result.cleared_files || 0}개를 삭제했습니다. (${freedMb}MB 확보)`, 'success')
    } catch (err) {
      showToast(err.message || '캐시 삭제에 실패했습니다.', 'error')
    }
  })
}

// 계정 및 비밀번호 변경 제출
changeCredentialsForm.addEventListener('submit', async (e) => {
  e.preventDefault()
  const currentPassword = changeCurrentPassword.value
  const newUsername = changeNewUsername.value.trim()
  const newPassword = changeNewPassword.value
  const newPasswordConfirm = changeNewPasswordConfirm.value

  if (newPassword !== newPasswordConfirm) {
    showToast('새 비밀번호와 비밀번호 확인이 일치하지 않습니다.', 'error')
    return
  }

  if (currentPassword === newPassword) {
    showToast('새 비밀번호는 현재 비밀번호와 다르게 설정해야 합니다.', 'error')
    return
  }

  try {
    const result = await changeCredentialsAPI(currentPassword, newUsername, newPassword)
    showToast(result.message || '아이디 및 비밀번호가 변경되었습니다.', 'success')
    const owner = isDocumentRuntime ? window.parent : window
    const oldUsername = readingOutbox?.username
    readingOutbox?.rename(newUsername)
    if (readingOutbox) {
      owner.__easypaperReadingOutboxes?.delete(oldUsername)
      owner.__easypaperReadingOutboxes?.set(newUsername, readingOutbox)
    }
    state.username = newUsername
    closeOverlayModal(settingsModal)
    await checkAuthentication()
  } catch (err) {
    showToast(err.message, 'error')
  }
})

// 로그인 생략 설정 토글 - 켤 때만 보안 영향(네트워크로 접근 가능한 누구나
// 인증 없이 쓸 수 있게 됨)을 다시 한번 확인받는다. 끌 때는 원래대로
// 로그인이 필요해지는 방향이라 별도 확인 없이 바로 적용한다.
if (settingSkipLoginCheckbox) {
  settingSkipLoginCheckbox.addEventListener('change', async () => {
    const wantsEnabled = settingSkipLoginCheckbox.checked
    if (wantsEnabled) {
      const ok = await showCustomConfirm(
        '이 서버에 네트워크로 접근 가능한 모든 사람이 로그인 없이 전체 기능을 쓸 수 있게 됩니다.\n여기에는 시스템 업데이트(서버 재시작)와 Ollama/CLI 원격 설치처럼 서버에 소프트웨어를 설치·재시작시킬 수 있는 관리 기능도 포함됩니다.\n다른 사람이 접근할 수 없는 개인 PC/로컬 환경에서만 켜세요.\n계속하시겠습니까?',
        { title: '로그인 생략 켜기', confirmText: '켜기', danger: true }
      )
      if (!ok) {
        settingSkipLoginCheckbox.checked = false
        return
      }
    }
    try {
      await setSkipLoginAPI(wantsEnabled)
      showToast(wantsEnabled ? '로그인 생략이 켜졌습니다.' : '로그인 생략이 꺼졌습니다.', 'success')
    } catch (err) {
      settingSkipLoginCheckbox.checked = !wantsEnabled
      showToast(err.message, 'error')
    }
  })
}

// ── 읽기 시간 하트비트 (Reading History의 "읽은 시간" 실측) ──────────────
// 뷰어/비교 화면이 화면에 보이고(Page Visibility) 창이 포커스된 동안만 5초
// 간격으로 "현재 컨텍스트"(문서 id + reading/chat/compare 카테고리)에 초를
// 실제 경과 시간을 적립하고, 전환/종료 시와 20초마다 서버로 보낸다. 단일 논문 뷰어에서는 사이드바의
// 열림 여부가 아니라 PDF/채팅 영역 중 사용자가 마지막으로 상호작용한 영역으로
// 분류하며, 60초 동안 상호작용이 없으면 유휴 상태로 보고 적립하지 않는다.
const READING_HEARTBEAT_TICK_SECONDS = 5
const READING_HEARTBEAT_FLUSH_MS = 20000
let readingOutbox
const readingRemainders = new Map()
const readingTimeActivityTracker = globalReadingTimeActivityTracker
const readingClock = createReadingClock({ record: (docId, category, ms) => {
  if (!readingOutbox) return
  const key = `${docId}|${category}`
  const total = (readingRemainders.get(key) || 0) + ms
  const seconds = Math.floor(total / 1000)
  readingRemainders.set(key, total - seconds * 1000)
  if (seconds) readingOutbox.record(docId, category, seconds)
} })

function recordReadingTimeInteraction(event) {
  if (document.body.dataset.workspaceInactive === 'true' || !viewerScreen?.classList.contains('active')) return
  const target = event.target
  const isChatInteraction = chatSidebar
    && !chatSidebar.classList.contains('hidden')
    && chatSidebar.contains(target)
    && !target.closest?.('#chat-close-btn')
  tickReadingHeartbeat()
  readingTimeActivityTracker.record(isChatInteraction ? 'chat' : 'reading')
  tickReadingHeartbeat()
}

// pointerdown은 클릭·선택·스크롤바 드래그·터치를, wheel/keydown/input은 각각
// 휠 스크롤·키보드 탐색·채팅 입력을 포착한다. scroll 이벤트는 답변 렌더링이나
// 페이지 복원 코드가 일으킨 자동 스크롤도 포함하므로 활동 근거로 사용하지 않는다.
for (const eventName of ['pointerdown', 'wheel', 'keydown', 'input']) {
  viewerScreen?.addEventListener(eventName, recordReadingTimeInteraction, { capture: true, passive: eventName === 'wheel' })
}

function isReadingTimeActive() {
  if (!isReadingWindowActive()) return false
  if (viewerScreen && viewerScreen.classList.contains('active') && state.sessionId) return true
  return false
}

function currentReadingContext() {
  if (viewerScreen && viewerScreen.classList.contains('active') && state.sessionId) {
    const category = readingTimeActivityTracker.getCategory({
      chatAvailable: Boolean(chatSidebar && !chatSidebar.classList.contains('hidden')),
    })
    if (!category) return null
    return { docIds: [state.sessionId], category, until: readingTimeActivityTracker.activeUntil() }
  }
  return null
}

function tickReadingHeartbeat() {
  readingClock.update(isReadingTimeActive() ? currentReadingContext() : null)
}

function flushReadingHeartbeat({ keepalive = false } = {}) {
  tickReadingHeartbeat()
  return readingOutbox?.flush({ keepalive }) || Promise.resolve()
}

function pauseReadingHeartbeat() {
  readingClock.update(null)
  void readingOutbox?.flush({ keepalive: true })
}

setInterval(tickReadingHeartbeat, READING_HEARTBEAT_TICK_SECONDS * 1000)
setInterval(flushReadingHeartbeat, READING_HEARTBEAT_FLUSH_MS)
window.addEventListener('beforeunload', () => {
  flushReadingHeartbeat({ keepalive: true })
  if (state.sessionId && hasPendingAnnotationSync(state.sessionId)) {
    syncAnnotationsNow(state.sessionId, { keepalive: true, refresh: false })
  }
  globalAnalyticsTracker.stopSession()
})
window.addEventListener('pagehide', () => {
  pauseReadingHeartbeat()
  if (state.sessionId && hasPendingAnnotationSync(state.sessionId)) {
    syncAnnotationsNow(state.sessionId, { keepalive: true, refresh: false })
  }
})
window.addEventListener('online', () => { void readingOutbox?.flush(); if (state.sessionId) syncAnnotationsNow(state.sessionId) })
window.addEventListener('blur', () => { if (!isReadingWindowActive()) pauseReadingHeartbeat() })
window.addEventListener('focus', tickReadingHeartbeat)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseReadingHeartbeat()
  else tickReadingHeartbeat()
  if (document.visibilityState === 'visible' && state.sessionId) syncAnnotationsNow(state.sessionId)
})

// ── 초기화 ────────────────────────────────────────
i18nReady.then(() => checkAuthentication()).catch(console.error)
checkAIStatus()
setInterval(checkAIStatus, 30000)

// ── 라이브러리 화면 ────────────────────────────────
// 이미 어딘가에서 fetchLibrary()로 받아온 문서 목록이 있을 때 그 결과로
// 배지만 갱신한다(추가 네트워크 요청 없음). renderLibrary()와
// loadLibraryCount() 양쪽에서 공유해서 쓰기 위해 분리했다 - 예전에는 이
// 배지 갱신 로직이 양쪽에 중복 구현되어 있어서, "보관함 표시/삭제/복원"
// 등 문서 하나를 조작할 때마다 renderLibrary()가 이미 새로 받아온 목록이
// 있는데도 loadLibraryCount()가 GET /api/library를 한 번 더(+휴지통까지)
// 쏴서 화면 갱신이 체감상 두 배로 느려졌었다.
function updateUnreadBadge(docs) {
  const unreadCount = docs.filter(doc => doc.metadata?.read !== true).length
  if (unreadCount > 0 && libraryCountBadge && state.currentLibraryTab !== 'trash') {
    libraryCountBadge.textContent = unreadCount
    libraryCountBadge.classList.remove('hidden')
  } else if (libraryCountBadge) {
    libraryCountBadge.classList.add('hidden')
  }
}

function updateTrashTabVisibility(trashDocs) {
  if (!libTabTrash) return
  const trashCount = trashDocs ? trashDocs.length : 0
  const countBadge = $('lib-tab-trash-count')
  if (countBadge) {
    if (trashCount > 0) {
      countBadge.textContent = trashCount
      countBadge.classList.remove('hidden')
    } else {
      countBadge.textContent = ''
      countBadge.classList.add('hidden')
    }
  }
  libTabTrash.title = `휴지통${trashCount > 0 ? ` (${trashCount}개 문서)` : ''}`
  libTabTrash.setAttribute('aria-label', libTabTrash.title)
  if (trashCount > 0 || state.currentLibraryTab === 'trash') {
    libTabTrash.classList.remove('hidden')
  } else {
    libTabTrash.classList.add('hidden')
  }
}

// 휴지통 탭 노출 여부/배지는 현재 보고 있는 탭이 무엇이든 항상 최신이어야
// 하는데, 그러려면 archive/history 탭을 보고 있을 때도 휴지통 목록을 별도로
// 조회해야 한다(현재 탭의 목록과는 다른 데이터라 재사용 불가). 화면
// 갱신을 막지 않도록 호출부에서 await 없이 백그라운드로 실행한다.
async function refreshTrashTabVisibility() {
  try {
    const trashData = await fetchLibraryTrash({ ...getTranslationOptions(workspaceModeController.getMode()), documentMode: workspaceModeController.getMode() })
    updateTrashTabVisibility(trashData.documents || [])
  } catch (err) {
    console.error('휴지통 개수 조회 실패:', err)
  }
}

// 라이브러리 화면이 아직 렌더링되지 않은 상태(예: 뷰어 화면)에서 배지만
// 갱신해야 할 때 쓰는, 처음부터 새로 fetch하는 버전. 라이브러리 화면이 이미
// 최신 목록을 렌더링해둔 상태라면 이 함수 대신 updateUnreadBadge()+
// refreshTrashTabVisibility()를 직접 쓰는 쪽이 중복 요청을 피할 수 있다.
async function loadLibraryCount() {
  try {
    const data = await fetchLibrary({ ...getTranslationOptions(workspaceModeController.getMode()), documentMode: workspaceModeController.getMode() })
    updateUnreadBadge(data.documents || [])
  } catch {}
  await refreshTrashTabVisibility()
}

// 탭 클릭 이벤트 리스너 등록
// Library 페이지 내부 탭(archive: 전체 / trash: 휴지통) 전환. 채팅/주석/그래프/히스토리는
// 더 이상 Library의 내부 탭이 아니라 사이드바의 독립된 최상위 페이지다 - showWorkspacePage() 참고.
function syncLibraryTabUI(activeTab, { resetFilters = true } = {}) {
  state.currentLibraryTab = activeTab
  if (resetFilters) {
    if (!isMinimalUi()) {
      activeCategoryFilter = 'ALL'
      activeUserTagFilter = null
      activeStatusFilter = 'all'
    }
  }
  closeLibraryDetailPanel()

  if (libTabTrash) {
    libTabTrash.classList.toggle('active', activeTab === 'trash')
    libTabTrash.setAttribute('aria-pressed', String(activeTab === 'trash'))
  }
  if (libEmptyTrashBtn) libEmptyTrashBtn.classList.toggle('hidden', activeTab !== 'trash')
  if (libUploadBtn) {
    libUploadBtn.classList.toggle('hidden', activeTab === 'trash')
    if (activeTab === 'trash') setLibraryAddMenuOpen(false)
  }
  if (libCompareToggleBtn) libCompareToggleBtn.classList.toggle('hidden', activeTab === 'trash')
  clearDocSelection()
}

function updateTabUI(activeTab) {
  syncLibraryTabUI(activeTab)
  renderLibrary()
}

if (libTabTrash) {
  libTabTrash.addEventListener('click', () => {
    if (state.currentLibraryTab === 'trash') {
      updateTabUI(state.previousLibraryTab || 'archive')
    } else {
      state.previousLibraryTab = state.currentLibraryTab
      updateTabUI('trash')
    }
  })
}

// 라이브러리 큰 카드/작은 카드/리스트 보기 전환 - 마지막 선택을 기억해 다음 방문에도 유지
const savedLibraryViewMode = localStorage.getItem('easypaper_library_view')
let libraryViewMode = ['card', 'compact', 'list'].includes(savedLibraryViewMode) ? savedLibraryViewMode : 'card'
function updateViewToggleUI() {
  document.querySelectorAll('.view-toggle-btn').forEach(btn => {
    const isActive = btn.dataset.view === libraryViewMode
    btn.classList.toggle('active', isActive)
    btn.setAttribute('aria-pressed', String(isActive))
  })
}
document.querySelectorAll('.view-toggle-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.view === libraryViewMode) return
    libraryViewMode = btn.dataset.view
    localStorage.setItem('easypaper_library_view', libraryViewMode)
    updateViewToggleUI()
    withoutAutoAnimate(libraryGrid, () => filterLibraryCards(currentLibraryDocs))
  })
})
updateViewToggleUI()

async function showLibraryScreen(shouldPushState = true, targetPage) {
  if (tabWorkspace) return tabWorkspace.openPage(targetPage || state.currentWorkspacePage || 'dashboard', { pushState: shouldPushState })
  if (isDocumentRuntime) { notifyWorkspace('navigate', `#${targetPage || 'library'}`); return }
  await loadFeatureNamespaces(targetPage === 'dashboard' ? 'dashboard' : targetPage === 'chats' ? 'chat' : 'library')
  // 뷰어에서 나가는 시점이므로, 아직 디바운스 대기 중인 "마지막으로 읽은
  // 페이지" 저장이 있으면 Dashboard/Library가 새 데이터를 가져오기 전에
  // 먼저 끝마친다 (스크롤 직후 바로 뒤로가기를 눌렀을 때 최근 읽은 논문
  // 카드가 갱신되지 않던 문제 수정).
  await flushSaveLastReadPage()
  hasLibraryStateInHistory = true
  loginScreen.classList.remove('active')
  viewerScreen.classList.remove('active')
  libraryScreen.classList.add('active')
  // 워크스페이스 화면(사이드바+탑네비)에서는 테마 토글/Settings/로그아웃이 전부
  // 사이드바 푸터에 있으므로, 로그인/비교 화면 전용인 플로팅 버튼 묶음은 통째로 숨긴다
  // (안 그러면 우측 상단에 뜬금없이 떠서 페이지 콘텐츠와 겹친다).
  const globalToggle = $('global-theme-toggle')
  if (globalToggle) globalToggle.classList.add('hidden')
  globalLogoutBtn.classList.add('hidden')
  globalSettingsBtn.classList.add('hidden')
  resetState()
  await showWorkspacePage(targetPage || state.currentWorkspacePage || 'dashboard', { pushState: shouldPushState })
  startLibraryPolling()
}

// ── 워크스페이스 셸: 사이드바 / 탑네비 / 최상위 페이지 라우팅 ──────────────
// 6개 페이지(Dashboard/Library/Reading History/AI Chats/Notes/Research Graph)는
// 각각 #page-<id> 섹션으로 존재하며, 사이드바 클릭이나 해시 변경 시 이 함수 하나로 전환한다.
const WORKSPACE_PAGES = ['dashboard', 'library', 'history', 'chats', 'notes', 'graph', 'whiteboard', 'paper2code', 'writing']
async function showWorkspacePage(pageId, options = {}) {
  if (tabWorkspace) return tabWorkspace.openPage(pageId, options)
  return renderWorkspacePage(pageId, options)
}
function isWorkspacePageVisible(pageId) {
  return state.currentWorkspacePage === pageId || Boolean(document.getElementById(`page-${pageId}`)?.classList.contains('active'))
}
// A page moving between its home and one of its items records the move as a history entry.
const workspacePageNavigator = () => tabWorkspace && (hash => tabWorkspace.route(hash, { push: true }))

function openDocumentPage(docId, pageNum) {
  const hash = `#viewer?id=${encodeURIComponent(docId)}${pageNum ? `&page=${encodeURIComponent(pageNum)}` : ''}`
  if (tabWorkspace) tabWorkspace.route(hash, { push: true })
  else location.hash = hash
}

function buildPaper2CodeHost(route = null) {
  return {
    route,
    navigate: workspacePageNavigator(),
    showToast,
    showCustomConfirm,
    mountModelPicker: mountPaper2CodeModelPicker,
    onAiTargetChange: () => aiPanel?.focusTab(tabWorkspace?.focusedTab?.()),
    onAiContextChange: () => aiPanel?.contextChanged(),
    // An editor quote opens the panel on this paper's Paper2Code conversation.
    openAiPanel: ({ quote }) => {
      const context = paper2codePageModule?.getPaper2CodeAiContext()
      if (context) aiPanel?.open({ target: { kind: 'paper2code', id: context.docId, label: context.title }, quote: { text: quote.code, ...quote } })
    },
    openDocumentPage,
    getDefaultGenerationModel: () => {
      if (labModelCatalog.enabled) {
        return {
          provider: labModelCatalog.preference?.provider || '',
          model: labModelCatalog.preference?.model || '',
          effort: null,
        }
      }
      const { provider, model } = settingPaper2CodePicker.getValue()
      return { provider: provider || 'antigravity', model: model || '', effort: null }
    },
    // The page's generation picker is the Paper2Code settings group's picker on that page.
    onGenerationModelChange: (provider, model) => changeProviderAndModel('paper2code', provider, model),
  }
}

async function renderWorkspacePage(pageId, { pushState = true, preserve = false, isCurrent = () => true, activePages = null, isFocused = true, route = null } = {}) {
  if (isMinimalUi() && !isDocumentRuntime) pageId = 'library'
  if (!WORKSPACE_PAGES.includes(pageId)) pageId = 'dashboard'
  const updateCurrent = isFocused !== false
  if (updateCurrent && state.currentWorkspacePage === 'graph' && pageId !== 'graph' && !(activePages instanceof Set && activePages.has('graph'))) {
    stopLibraryGraphPolling()
  }
  if (updateCurrent && state.currentWorkspacePage === 'library' && pageId !== 'library') {
    const saved = workspaceLibraryState[workspaceModeController.getMode()]
    saved.tab = state.currentLibraryTab
    saved.category = activeCategoryFilter
    saved.userTag = activeUserTagFilter
    saved.status = activeStatusFilter
    saved.search = librarySearchInput?.value || ''
  }
  if (workspaceModeController.getMode() === "general" && (pageId === "graph" || pageId === "whiteboard" || pageId === "paper2code" || pageId === "writing")) pageId = "dashboard"
  if (updateCurrent) state.currentWorkspacePage = pageId

  if (updateCurrent && sidebarNav) {
    sidebarNav.querySelectorAll('.sidebar-nav-item[data-page]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.page === pageId)
    })
  }
  if (activePages instanceof Set && activePages.size > 0) {
    document.querySelectorAll('.workspace-page').forEach(sec => {
      const id = sec.id.replace(/^page-/, '')
      sec.classList.toggle('active', activePages.has(id))
    })
  } else if (pageOutlet) {
    pageOutlet.querySelectorAll('.workspace-page').forEach(sec => {
      sec.classList.toggle('active', sec.id === `page-${pageId}`)
    })
  }
  if (updateCurrent && workspacePageTitle) {
    workspacePageTitle.textContent = workspaceModeController.getPageLabel(pageId)
  }

  if (pushState) {
    history.pushState({ screen: 'library', page: pageId }, '', `#${pageId}`)
  }

  // The page is already on screen, so restore its tab and filters before waiting: a click during the wait counts.
  if (pageId === 'library') {
    const saved = workspaceLibraryState[workspaceModeController.getMode()]
    state.currentLibraryTab = saved.tab
    activeCategoryFilter = saved.category
    activeUserTagFilter = saved.userTag || null
    activeStatusFilter = saved.status
    syncLibraryTabUI(saved.tab, { resetFilters: false })
  }
  await loadFeatureNamespaces(pageId === 'chats' ? 'chat' : pageId)
  if (!isCurrent()) return

  // Notes synchronizes annotations on entry; dashboard and history read fresh activity.
  if (preserve && !['library', 'chats', 'notes', 'dashboard', 'history'].includes(pageId)) {
    if (pageId === 'graph' && !isMinimalUi()) {
      researchGraphController?.onWorkspaceResume()
    } else if (pageId === 'paper2code' && !isMinimalUi()) {
      paper2codePageModule = await import('./pages/paper2codePage.js')
      if (isCurrent()) await paper2codePageModule.resumePaper2CodePage(buildPaper2CodeHost(route))
    } else if (pageId === 'whiteboard' && !isMinimalUi()) {
      whiteboardPageModule = await import('./pages/whiteboardPage.js')
      if (isCurrent()) await whiteboardPageModule.routeWhiteboardPage(route)
    }
    return
  }
  if (pageId === 'library') {
    const saved = workspaceLibraryState[workspaceModeController.getMode()]
    await renderLibrary({ useSnapshot: true })
    if (!isCurrent()) return
    if (librarySearchInput && saved.search) {
      librarySearchInput.value = saved.search
      librarySearchInput.dispatchEvent(new Event('input'))
    }
    if (preserve && saved.detail && !isMinimalUi()) openLibraryDetailPanel(saved.detail)
  } else if (pageId === 'chats') {
    aiChatsPageModule = await import('./pages/aiChatsPage.js')
    if (!isCurrent()) return
    const preselectDoc = pendingChatDoc
    const preselectArtifact = pendingChatArtifact
    pendingChatDoc = null
    pendingChatArtifact = null
    await aiChatsPageModule.renderAiChatsPage(workspaceModeController.getMode(), {
      adapters: aiPanelAdapters,
      toast: showToast,
      confirm: confirmConversationDelete,
      prompt: showCustomTextDialog,
      preselectDoc,
      preselectArtifact,
    })
  } else if (pageId === 'notes') {
    notesPageModule = await import('./pages/notesPage.js')
    if (!isCurrent()) return
    await notesPageModule.renderNotesPage(workspaceModeController.getMode(), {
      confirm: showCustomConfirm,
      prompt: showCustomTextDialog,
      toast: showToast,
    })
  } else if (pageId === 'graph') {
    await renderLibraryGraphTab()
  } else if (pageId === 'whiteboard') {
    whiteboardPageModule = await import('./pages/whiteboardPage.js')
    if (!isCurrent()) return
    await whiteboardPageModule.renderWhiteboardPage({
      mode: workspaceModeController.getMode(),
      route,
      navigate: workspacePageNavigator(),
      onAiTargetChange: () => aiPanel?.focusTab(tabWorkspace?.focusedTab?.()),
      onAiContextChange: () => aiPanel?.contextChanged(),
      showToast,
      showCustomConfirm,
      openDocumentPage,
      openCompareDocs: docIds => openCompareChat(docIds),
      getTranslationOptions: () => getTranslationOptions('research'),
      mountAiModelPicker: (containerEl) => {
        if (!containerEl) return null
        whiteboardAiPicker = new ProviderModelPicker(containerEl, {
          compact: true,
          onChange: (provider, model) => changeProviderAndModel('whiteboard', provider, model),
        })
        const { provider, model } = settingWhiteboardPicker.getValue()
        whiteboardAiPicker.setValue(provider, model)
        return whiteboardAiPicker
      },
    })
  } else if (pageId === 'paper2code') {
    paper2codePageModule = await import('./pages/paper2codePage.js')
    if (!isCurrent()) return
    await paper2codePageModule.renderPaper2CodePage(buildPaper2CodeHost(route))
  } else if (pageId === 'writing') {
    writingPageModule = await import('./pages/writingPage.js')
    if (!isCurrent()) return
    await writingPageModule.renderWritingPage({ showToast, openDocumentPage })
  } else if (pageId === 'dashboard') {
    const { renderDashboardPage } = await import('./pages/dashboardPage.js')
    if (!isCurrent()) return
    await renderDashboardPage(workspaceModeController.getMode())
  } else if (pageId === 'history') {
    readingHistoryPageModule = await import('./pages/readingHistoryPage.js')
    if (!isCurrent()) return
    await readingHistoryPageModule.renderReadingHistoryPage(workspaceModeController.getMode())
  }
}

// 사이드바 접기/펼치기 - 마지막 상태를 기억해 다음 방문에도 유지
const SIDEBAR_COLLAPSED_KEY = 'easypaper_sidebar_collapsed'
function setSidebarCollapsed(collapsed) {
  if (!appSidebar) return
  appSidebar.classList.toggle('collapsed', collapsed)
  // body에도 미러링해 body 레벨 요소의 좌측 오프셋이 따라오게 한다.
  document.body.classList.toggle('sidebar-collapsed', collapsed)
  localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? 'true' : 'false')
}
if (appSidebar) {
  setSidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true')
}
if (sidebarToggleBtn) {
  sidebarToggleBtn.setAttribute('aria-keyshortcuts', 'Control+B Meta+B')
  sidebarToggleBtn.addEventListener('click', () => {
    setSidebarCollapsed(!appSidebar.classList.contains('collapsed'))
  })
}

// 사이드바 네비게이션 아이콘을 icons.js 아이콘 라이브러리로 채운다 (이모지 사용 금지 원칙).
document.querySelectorAll('[data-icon]').forEach(el => {
  el.innerHTML = icon(el.dataset.icon, 18)
})

if (sidebarNav) {
  sidebarNav.querySelectorAll('.sidebar-nav-item[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      // library 탭 클릭 시 archive 탭으로 초기화는 showWorkspacePage 내부의
      // syncLibraryTabUI가 담당하므로 여기서 updateTabUI를 별도로 호출하지 않는다.
      // (updateTabUI → renderLibrary 가 fire-and-forget으로 실행되어
      //  showWorkspacePage → renderLibrary 와 동시에 돌면 태그 필터가 2배로 렌더링되는 Race Condition 발생)
      if (!tabWorkspace && state.currentWorkspacePage === btn.dataset.page) return
      showWorkspacePage(btn.dataset.page)
    })
  })
  bindSlidingIndicator(sidebarNav, { itemSelector: '.sidebar-nav-item', variant: 'sidebar' })
}

// 사이드바 Settings/로그아웃은 기존 로직(비밀번호 변경 모달 / 로그아웃)을 그대로
// 재사용한다 - 새 UI 진입점만 추가하고 동작 자체는 기존 global-settings-btn/
// global-logout-btn 클릭 핸들러에 위임한다.
if (sidebarSettingsBtn) sidebarSettingsBtn.addEventListener('click', () => globalSettingsBtn?.click())
const accountLogoutBtn = $('account-logout-btn')
if (sidebarLogoutBtn) sidebarLogoutBtn.addEventListener('click', () => globalLogoutBtn?.click())
if (accountLogoutBtn) accountLogoutBtn.addEventListener('click', () => globalLogoutBtn?.click())

let activeCategoryFilter = 'ALL'
let activeUserTagFilter = null
const LIBRARY_FILTERS_COLLAPSED_KEY = 'easypaper_library_category_filters_collapsed'
let libraryCategoryFiltersCollapsed = localStorage.getItem(LIBRARY_FILTERS_COLLAPSED_KEY) === 'true'

function updateLibraryCategoryFilterVisibility(
  hasCategories = libraryCategoryFilters?.childElementCount > 0,
  hasUserTags = libraryUserTagFilters?.childElementCount > 0,
) {
  if (!libraryCategoryFilters || !libraryCategoryFilterToggle) return
  const hasAny = Boolean(hasCategories || hasUserTags)
  libraryCategoryFilterToggle.classList.toggle('hidden', !hasAny)
  libraryCategoryFilters.classList.toggle('hidden', !hasCategories || libraryCategoryFiltersCollapsed)
  if (libraryUserTagFilters) {
    libraryUserTagFilters.classList.toggle('hidden', !hasUserTags || libraryCategoryFiltersCollapsed)
  }
  libraryCategoryFilterToggle.setAttribute('aria-expanded', String(!libraryCategoryFiltersCollapsed))
  libraryCategoryFilterToggle.setAttribute('aria-label', libraryCategoryFiltersCollapsed ? '카테고리 필터 펼치기' : '카테고리 필터 접기')
  libraryCategoryFilterToggle.title = libraryCategoryFiltersCollapsed ? '카테고리 필터 펼치기' : '카테고리 필터 접기'
  libraryCategoryFilterToggle.innerHTML = `${icon(libraryCategoryFiltersCollapsed ? 'chevronDown' : 'chevronUp', 13)}<span>${libraryCategoryFiltersCollapsed ? '필터 펼치기' : '필터 접기'}</span>`
}

// ── 여러 논문 비교 채팅: 라이브러리 선택 모드 ──────────────
// ── 라이브러리 논문 선택 모드 & 하단 플로팅 알약 툴바 ──
const selectedDocIds = new Set()

function getVisibleDocIds() {
  if (!libraryGrid) return []
  return [...new Set(Array.from(libraryGrid.querySelectorAll('.doc-card[data-id], .doc-list-row[data-id]'), el => el.dataset.id))]
}

function selectAllVisibleDocs() {
  replaceDocSelection(new Set([...selectedDocIds, ...getVisibleDocIds()]))
}

function toggleDocSelection(docId) {
  if (isMinimalUi()) return
  if (selectedDocIds.has(docId)) {
    selectedDocIds.delete(docId)
  } else {
    selectedDocIds.add(docId)
  }
  updateDocCardSelectionVisuals(docId)
  updateSelectToolbarUI()
}

function updateDocCardSelectionVisuals(docId) {
  const isSelected = selectedDocIds.has(docId)
  const els = document.querySelectorAll(`.doc-card[data-id="${CSS.escape(docId)}"], .doc-list-row[data-id="${CSS.escape(docId)}"]`)
  els.forEach(el => {
    el.classList.toggle('doc-card-selected', isSelected)
    const checkBtn = el.querySelector('.doc-card-check-btn')
    if (checkBtn) {
      checkBtn.classList.toggle('checked', isSelected)
      checkBtn.setAttribute('aria-pressed', String(isSelected))
      const checkLabel = isSelected ? '선택 해제' : '선택'
      checkBtn.title = checkLabel
      checkBtn.setAttribute('aria-label', checkLabel)
    }
  })
}

function clearDocSelection() {
  selectedDocIds.clear()
  libraryGrid?.classList.remove('selection-mode')
  document.querySelectorAll('.doc-card-selected').forEach(el => el.classList.remove('doc-card-selected'))
  document.querySelectorAll('.doc-card-check-btn.checked').forEach(el => {
    el.classList.remove('checked')
    el.setAttribute('aria-pressed', 'false')
    el.title = '선택'
    el.setAttribute('aria-label', '선택')
  })
  updateSelectToolbarUI()
}

function replaceDocSelection(nextIds) {
  if (isMinimalUi()) { clearDocSelection(); return }
  const affectedIds = new Set([...selectedDocIds, ...nextIds])
  selectedDocIds.clear()
  nextIds.forEach(id => selectedDocIds.add(id))
  affectedIds.forEach(id => updateDocCardSelectionVisuals(id))
  updateSelectToolbarUI()
}

function pageAiContext(kind) {
  if (kind === 'library') return { selectedDocIds: [...selectedDocIds], visibleDocIds: getVisibleDocIds() }
  if (kind === 'notes') return notesPageModule?.getNotesAiContext() || {}
  if (kind === 'history') return readingHistoryPageModule?.getReadingHistoryAiContext() || {}
  return {}
}

function updateSelectToolbarUI() {
  const count = selectedDocIds.size
  const toolbar = $('lib-select-toolbar')
  if (toolbar) renderSelectToolbar(toolbar, count)
  document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))
}

function renderSelectToolbar(toolbar, count) {
  const exportMenu = $('lib-select-export-menu')
  const exportBtnEl = $('lib-select-export-citations-btn')
  if (count > 0 && state.currentLibraryTab !== 'trash') {
    toolbar.classList.remove('hidden')
    const countEl = $('lib-select-count')
    if (countEl) countEl.textContent = t('library:selection.count', { count })

    const compareBtn = $('lib-select-compare-btn')
    if (compareBtn) compareBtn.disabled = (count < 2 || count > 5)

    const isGeneral = workspaceModeController.getMode() === 'general'
    $('lib-select-cite-btn')?.classList.toggle('hidden', isGeneral)
    $('lib-select-export-wrap')?.classList.toggle('hidden', isGeneral)

    const visibleIds = getVisibleDocIds()
    const allSelected = visibleIds.length > 0 && visibleIds.every(id => selectedDocIds.has(id))
    const selectAllBtn = $('lib-select-all-btn')
    if (selectAllBtn) selectAllBtn.textContent = allSelected ? '선택 해제' : '전체 선택'
  } else {
    toolbar.classList.add('hidden')
    exportMenu?.classList.add('hidden')
    exportBtnEl?.setAttribute('aria-expanded', 'false')
  }
}

async function runLibraryBatch(ids, action) {
  const results = await Promise.allSettled(ids.map(action))
  const failedIds = ids.filter((id, index) => results[index].status === 'rejected')
  const nextSelection = new Set(selectedDocIds)
  ids.forEach(id => nextSelection.delete(id))
  failedIds.forEach(id => nextSelection.add(id))
  replaceDocSelection(nextSelection)
  if (failedIds.length) {
    showToast(t('library:batch.failure', { success: ids.length - failedIds.length, failed: failedIds.length }),
      failedIds.length === ids.length ? 'error' : 'warning')
  }
  return failedIds.length === 0
}

function initSelectToolbarEvents() {
  $('lib-select-all-btn')?.addEventListener('click', () => {
    const visibleIds = getVisibleDocIds()
    const allSelected = visibleIds.length > 0 && visibleIds.every(id => selectedDocIds.has(id))
    if (allSelected) {
      clearDocSelection()
    } else {
      visibleIds.forEach(id => selectedDocIds.add(id))
      visibleIds.forEach(id => updateDocCardSelectionVisuals(id))
      updateSelectToolbarUI()
    }
  })

  $('lib-select-read-btn')?.addEventListener('click', async () => {
    if (selectedDocIds.size === 0) return
    const selectedDocsList = currentLibraryDocs.filter(d => selectedDocIds.has(d.id))
    const allRead = selectedDocsList.length > 0 && selectedDocsList.every(d => d.metadata?.read === true)
    const nextReadState = !allRead
    const payload = { read: nextReadState, read_at: nextReadState ? new Date().toISOString() : null }

    try {
      await Promise.all(Array.from(selectedDocIds).map(id => updateLibraryDocMetadata(id, payload)))
      showToast(nextReadState ? `${selectedDocIds.size}개 ${documentUiCopy('논문을', workspaceModeController.getMode())} 읽음으로 표시했습니다.` : `${selectedDocIds.size}개 ${documentUiCopy('논문', workspaceModeController.getMode())}의 완독 상태를 해제했습니다.`, 'success')
      clearDocSelection()
      await renderLibrary()
    } catch (err) {
      showToast('상태 변경 실패: ' + err.message, 'error')
    }
  })

  $('lib-select-fav-btn')?.addEventListener('click', async () => {
    if (selectedDocIds.size === 0) return
    const count = selectedDocIds.size
    selectedDocIds.forEach(id => toggleFavoriteDoc(id))
    showToast(`${count}개 ${documentUiCopy('논문', workspaceModeController.getMode())}의 북마크 상태가 변경되었습니다.`, 'success')
    clearDocSelection()
    await renderLibrary()
  })

  $('lib-select-cache-btn')?.addEventListener('click', async () => {
    if (selectedDocIds.size === 0) return
    const ids = Array.from(selectedDocIds)
    const count = ids.length
    const ok = await showCustomConfirm(`선택한 ${count}개 ${documentUiCopy('논문', workspaceModeController.getMode())}의 PDF 추출 캐시를 삭제할까요?\n현재 선택한 파서로 다시 파싱합니다. 엔진이 변경되면 기존 번역·분석 결과도 다시 생성해야 합니다.`, { title: 'PDF 캐시 삭제', confirmText: '캐시 삭제' })
    if (!ok) return
    try {
      const succeeded = await runLibraryBatch(ids, clearSingleDocCacheAPI)
      if (succeeded) showToast(`선택한 ${count}개 ${documentUiCopy('논문', workspaceModeController.getMode())}의 PDF 추출 캐시가 삭제되었습니다.`, 'success')
    } catch (err) {
      showToast('캐시 삭제 실패: ' + err.message, 'error')
    }
  })

  $('lib-select-compare-btn')?.addEventListener('click', () => {
    const ids = Array.from(selectedDocIds)
    if (ids.length < 2 || ids.length > 5) {
      showToast(documentUiCopy('논문 비교는 2~5개 논문을 선택했을 때만 가능합니다.', workspaceModeController.getMode()), 'warning')
      return
    }
    clearDocSelection()
    void openCompareChat(ids)
  })

  $('lib-select-cite-btn')?.addEventListener('click', (event) => {
    if (selectedDocIds.size === 0) return
    const docsById = new Map(currentLibraryDocs.map(d => [d.id, d]))
    void copyBulkCiteForDocs(selectedDocIds, docsById, { showToast, button: event.currentTarget })
  })

  const bulkExportBtn = $('lib-select-export-citations-btn')
  const bulkExportMenu = $('lib-select-export-menu')
  const closeBulkExportMenu = () => {
    bulkExportMenu?.classList.add('hidden')
    bulkExportBtn?.setAttribute('aria-expanded', 'false')
  }
  bulkExportBtn?.addEventListener('click', (event) => {
    event.stopPropagation()
    const willOpen = bulkExportMenu?.classList.contains('hidden')
    bulkExportMenu?.classList.toggle('hidden', !willOpen)
    bulkExportBtn.setAttribute('aria-expanded', String(Boolean(willOpen)))
  })
  bulkExportMenu?.querySelectorAll('.lib-select-export-item').forEach(itemBtn => {
    itemBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      closeBulkExportMenu()
      if (selectedDocIds.size === 0) return
      if (itemBtn.dataset.obsidianVault === 'selected') {
        researchWorkflowsController.openObsidianExportModal({
          mode: 'vault',
          scope: 'selected',
          selectedDocIds: Array.from(selectedDocIds),
        })
        return
      }
      void downloadBulkCitations(selectedDocIds, itemBtn.dataset.citationFormat || 'bibtex', { showToast })
    })
  })
  document.addEventListener('click', (event) => {
    if (bulkExportMenu && !bulkExportMenu.classList.contains('hidden') &&
        !bulkExportMenu.contains(event.target) && event.target !== bulkExportBtn && !bulkExportBtn?.contains(event.target)) {
      closeBulkExportMenu()
    }
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && bulkExportMenu && !bulkExportMenu.classList.contains('hidden')) {
      closeBulkExportMenu()
      bulkExportBtn?.focus()
    }
  })

  $('lib-select-delete-btn')?.addEventListener('click', async () => {
    if (selectedDocIds.size === 0) return
    const ids = Array.from(selectedDocIds)
    const count = ids.length
    const ok = await showCustomConfirm(`선택한 ${count}개 ${documentUiCopy('논문을', workspaceModeController.getMode())} 삭제할까요? (휴지통으로 이동합니다)`, { title: documentUiCopy('논문 삭제', workspaceModeController.getMode()), confirmText: '삭제', danger: true })
    if (!ok) return
    try {
      const trashed = []
      const succeeded = await runLibraryBatch(ids, async id => {
        await deleteLibraryDoc(id)
        trashed.push(id)
      })
      if (trashed.length) pushLibraryUndo({ kind: 'trash', ids: trashed })
      if (succeeded) showToast(`${count}개 ${documentUiCopy('논문이', workspaceModeController.getMode())} 휴지통으로 이동되었습니다.`, 'success')
      await renderLibrary()
    } catch {
      showToast('삭제 실패', 'error')
    }
  })

  $('lib-select-close-btn')?.addEventListener('click', () => {
    clearDocSelection()
  })

  if (libCompareToggleBtn) {
    libCompareToggleBtn.addEventListener('click', () => {
      if (selectedDocIds.size === 0) {
        libraryGrid?.classList.add('selection-mode')
        showToast(documentUiCopy('카드 우상단 체크 버튼을 눌러 비교할 논문을 선택하세요.', workspaceModeController.getMode()), 'info')
      } else if (selectedDocIds.size >= 2 && selectedDocIds.size <= 5) {
        const ids = Array.from(selectedDocIds)
        libraryGrid?.classList.remove('selection-mode')
        clearDocSelection()
        void openCompareChat(ids)
      } else {
        showToast(documentUiCopy('논문 비교는 2~5개 논문을 선택해야 합니다.', workspaceModeController.getMode()), 'warning')
      }
    })
  }
}

function initLibraryDragSelection() {
  const dragSurface = $('page-outlet')
  const filterRow = $('library-filter-row')
  if (!libraryGrid || !dragSurface || !filterRow) return
  let dragState = null
  let marquee = null

  const removeMarquee = () => {
    marquee?.remove()
    marquee = null
    document.body.classList.remove('library-marquee-selecting')
  }

  const finishDragSelection = (event, cancelled = false) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return
    if (cancelled) replaceDocSelection(dragState.baseIds)
    if (dragSurface.hasPointerCapture?.(event.pointerId)) {
      dragSurface.releasePointerCapture(event.pointerId)
    }
    dragState = null
    removeMarquee()
  }

  dragSurface.addEventListener('pointerdown', event => {
    if (isMinimalUi()) return
    const selectionTop = filterRow.getBoundingClientRect().bottom
    if (
      event.button !== 0 ||
      event.isPrimary === false ||
      (event.pointerType && event.pointerType !== 'mouse') ||
      state.currentWorkspacePage !== 'library' ||
      state.currentLibraryTab === 'trash' ||
      event.clientY < selectionTop ||
      event.target.closest('.doc-card, .doc-list-row, .library-folder-card, button, a, input, textarea, select')
    ) return

    const toggle = event.ctrlKey || event.metaKey
    const baseIds = new Set(selectedDocIds)
    if (!toggle) replaceDocSelection(new Set())
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseIds,
      toggle,
      active: false,
    }
    dragSurface.setPointerCapture?.(event.pointerId)
    event.preventDefault()
  })

  dragSurface.addEventListener('pointermove', event => {
    if (!dragState || event.pointerId !== dragState.pointerId) return
    const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY)
    if (!dragState.active && distance < 4) return
    if (!dragState.active) {
      dragState.active = true
      marquee = document.createElement('div')
      marquee.className = 'library-selection-marquee'
      marquee.setAttribute('aria-hidden', 'true')
      document.body.appendChild(marquee)
      document.body.classList.add('library-marquee-selecting')
      dragState.frame = measureFixedCoordinateFrame(marquee)
    }

    const selectionRect = createSelectionRect(
      dragState.startX,
      dragState.startY,
      event.clientX,
      event.clientY,
    )
    const marqueeStyle = toMarqueeStyleRect(selectionRect, dragState.frame)
    Object.assign(marquee.style, {
      left: `${marqueeStyle.left}px`,
      top: `${marqueeStyle.top}px`,
      width: `${marqueeStyle.width}px`,
      height: `${marqueeStyle.height}px`,
    })

    const gridRect = libraryGrid.getBoundingClientRect()
    const clipToGrid =
      gridRect.width > 0 &&
      gridRect.height > 0 &&
      getComputedStyle(libraryGrid).overflowY !== 'visible'
    const seenIds = new Set()
    const items = []
    for (const element of libraryGrid.querySelectorAll('.doc-card[data-id], .doc-list-row[data-id]')) {
      const id = element.dataset.id
      if (!id || seenIds.has(id)) continue
      seenIds.add(id)
      const rect = clipToGrid
        ? clipRectToBounds(element.getBoundingClientRect(), gridRect)
        : element.getBoundingClientRect()
      if (!rect) continue
      items.push({ id, rect })
    }
    replaceDocSelection(resolveDragSelection(
      dragState.baseIds,
      items,
      selectionRect,
      dragState.toggle,
    ))
    event.preventDefault()
  })

  dragSurface.addEventListener('pointerup', event => finishDragSelection(event))
  dragSurface.addEventListener('pointercancel', event => finishDragSelection(event, true))
  window.addEventListener('blur', () => {
    if (!dragState) return
    if (dragSurface.hasPointerCapture?.(dragState.pointerId)) {
      dragSurface.releasePointerCapture(dragState.pointerId)
    }
    replaceDocSelection(dragState.baseIds)
    dragState = null
    removeMarquee()
  })
}

initSelectToolbarEvents()
initLibraryDragSelection()


// ── 라이브러리 키보드 단축키 ──
// 키 배정은 libraryShortcuts.js에 있다. 대상은 포커스된 카드이고, 없으면 하나만 선택된 문서다.
const LIBRARY_ITEM_SELECTOR = '.library-folder-card, .doc-card[data-id], .doc-list-row[data-id]'
const LIBRARY_KEY_OWNERS = 'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], [role="tablist"], [role="listbox"], .ai-panel'
const LIBRARY_BLOCKING_LAYERS = '.modal-overlay:not(.hidden), .custom-confirm-modal-wrapper, .pending-pdfs-drawer[aria-hidden="false"], dialog[open]'
const TRASH_SHORTCUTS = new Set(['move', 'open', 'delete', 'back', 'forward', 'undo', 'clear'])

const libraryItemKey = item => item?.dataset.folderId || item?.dataset.id || null
const libraryItems = () => [...libraryGrid.querySelectorAll(LIBRARY_ITEM_SELECTOR)]

function focusedLibraryItem() {
  const active = document.activeElement
  return libraryGrid?.contains(active) ? active.closest(LIBRARY_ITEM_SELECTOR) : null
}

// False behind a document or another page, and while the other side of a split view is the active one.
function isLibraryPageActive() {
  const libraryPage = $('page-library')
  const pane = libraryPage.closest('.screen.active, .workspace-split-page-host:not([hidden])')
  return state.currentWorkspacePage === 'library' && libraryPage.classList.contains('active')
    && Boolean(pane) && (!pane.dataset.splitPane || pane.classList.contains('focused'))
}

function focusLibraryItem(key, options) {
  // Focusing a card also activates its side of a split view, so a redraw in the background must not do it.
  if (!key || !isLibraryPageActive()) return
  const item = libraryItems().find(element => libraryItemKey(element) === key)
  const target = item?.querySelector('.minimal-card-open') || item
  target?.focus(options)
}

// Redrawing the grid replaces its cards, so the focus moves to the new card of the same item.
function keepLibraryFocus(render) {
  const key = libraryItemKey(focusedLibraryItem())
  const result = render()
  focusLibraryItem(key, { preventScroll: true })
  return result
}

function moveLibraryFocus(key) {
  const items = libraryItems()
  if (!items.length) return false
  const columns = items.filter(item => item.offsetTop === items[0].offsetTop).length
  focusLibraryItem(libraryItemKey(items[nextItemIndex(key, items.indexOf(focusedLibraryItem()), items.length, columns)]))
  return true
}

if (isMac) document.querySelectorAll('#tab-shortcuts kbd[data-mac]').forEach(kbd => { kbd.textContent = kbd.dataset.mac })

document.addEventListener('keydown', async e => {
  if (e.defaultPrevented || e.isComposing || !isLibraryPageActive()) return
  const action = libraryShortcut(e)
  const active = document.activeElement
  if (!action || active?.closest(LIBRARY_KEY_OWNERS) || document.querySelector(LIBRARY_BLOCKING_LAYERS)) return
  const item = focusedLibraryItem()
  // Enter and Space press the focused button; only a focused card gives them to the library.
  if ((e.key === 'Enter' || e.key === ' ') && !e.altKey && !(item && active.matches(`${LIBRARY_ITEM_SELECTOR}, .minimal-card-open`))) return

  if (!docPreviewOverlay.classList.contains('hidden')) {
    if (action === 'preview') { e.preventDefault(); hideDocPreview() }
    return
  }
  if (libraryDetailDoc) {
    const button = { open: 'lib-detail-open-btn', rename: 'lib-detail-edit-btn', delete: 'lib-detail-delete-btn', info: 'lib-detail-close-btn' }[action]
    if (button) { e.preventDefault(); if (!e.repeat) $(button).click() }
    return
  }

  const inTrash = state.currentLibraryTab === 'trash'
  if (inTrash && !TRASH_SHORTCUTS.has(action)) return
  if (action === 'move') {
    if (moveLibraryFocus(e.key)) e.preventDefault()
    return
  }
  const folder = libraryFolders.find(candidate => candidate.id === item?.dataset.folderId) || null
  const targetDocId = item ? item.dataset.id : selectedDocIds.size === 1 ? [...selectedDocIds][0] : null
  const doc = currentLibraryDocs.find(candidate => candidate.id === targetDocId) || null
  if (action === 'clear') {
    clearDocSelection()
    libraryClipboard = null
    setLibraryAddMenuOpen(false)
    return
  }
  if (action === 'copy' && !selectedDocIds.size) return // leaves copying of page text alone
  if (action === 'paste' && !libraryClipboard) return
  e.preventDefault()
  if (e.repeat) return

  try {
    if (action === 'back') history.back()
    else if (action === 'forward') history.forward()
    // Backspace only steps through folders; it never leaves the library.
    else if (action === 'previous-folder') { if (history.state?.libraryFolderStep) history.back() }
    else if (action === 'parent') { if (activeLibraryFolderId) navigateLibraryFolder(folderPath(activeLibraryFolderId).at(-2)?.id) }
    else if (action === 'new-folder') await createFolderInline()
    else if (action === 'select-all') selectAllVisibleDocs()
    else if (action === 'undo') await undoLastLibraryAction()
    else if (action === 'open') {
      if (folder) navigateLibraryFolder(folder.id)
      else if (inTrash) item?.click() // explains that the document has to be restored first
      else if (doc) await openFromLibrary(doc)
    } else if (action === 'rename') {
      if (folder) startFolderRename(folder)
      else if (doc) libraryItems().find(element => element.dataset.id === doc.id)?.querySelector('.doc-edit-btn')?.click()
    } else if (action === 'info') {
      if (folder) showFolderInfoDialog(folder)
      else if (doc) openLibraryDetailPanel(doc)
    } else if (action === 'preview') {
      if (doc && !isMinimalUi()) showDocPreview(doc)
    } else if (action === 'delete') {
      const index = libraryItems().indexOf(item)
      if (selectedDocIds.size) $('lib-select-delete-btn')?.click()
      else if (folder) await requestDeleteFolder(folder)
      else if (doc && inTrash) item.querySelector('.doc-permanent-delete-btn')?.click()
      else if (doc) await deleteDocFromContextMenu(doc)
      // The next item takes the place of the deleted one.
      if (index >= 0 && document.activeElement === document.body) focusLibraryItem(libraryItemKey(libraryItems()[index] || libraryItems().at(-1)))
    } else if (action === 'cut') {
      if (selectedDocIds.size || doc) {
        const ids = selectedDocIds.size ? [...selectedDocIds] : [doc.id]
        libraryClipboard = { kind: 'documents', mode: 'cut', ids }
        showToast(`${ids.length}개 ${documentUiCopy('논문을', workspaceModeController.getMode())} 잘라냈습니다.`, 'info')
      } else if (folder) {
        libraryClipboard = { kind: 'folder', mode: 'cut', id: folder.id }
        showToast(`“${folder.name}” 폴더를 잘라냈습니다.`, 'info')
      }
    } else if (action === 'copy') {
      libraryClipboard = null
      showToast(documentUiCopy('논문은 한 폴더에만 둘 수 있습니다. 이동하려면 Ctrl/Cmd+X를 사용하세요.', workspaceModeController.getMode()), 'info')
    } else if (action === 'paste') await pasteLibraryClipboard()
  } catch (err) { showToast(err.message || '작업에 실패했습니다.', 'error') }
})

async function pasteLibraryClipboard() {
  try {
    if (libraryClipboard.mode === 'copy') throw new Error(documentUiCopy('논문 복사는 지원되지 않습니다. 이동하려면 잘라내기를 사용하세요.', workspaceModeController.getMode()))
    if (libraryClipboard.kind === 'folder') {
      const folder = libraryFolders.find(candidate => candidate.id === libraryClipboard.id)
      if (!folder) throw new Error('잘라낸 폴더를 찾을 수 없습니다.')
      if (folder.id === activeLibraryFolderId || folderDescendants(folder.id).has(activeLibraryFolderId)) throw new Error('폴더를 자기 자신 또는 하위 폴더에 붙여넣을 수 없습니다.')
      await moveFolderWithUndo(folder, activeLibraryFolderId)
    } else if (libraryClipboard.ids?.length) {
      await moveDocumentsWithUndo(libraryClipboard.ids, activeLibraryFolderId)
    }
    showToast('현재 폴더로 이동했습니다.', 'success')
    if (libraryClipboard.mode === 'cut') libraryClipboard = null
    await renderLibrary()
  } catch (err) { showToast(err.message || '붙여넣기 실패', 'error') }
}

// ── Library 재설계: 상태 필터 탭(전체/읽지 않음/읽는 중/완료/즐겨찾기) + 정렬 + 즐겨찾기 ──
// 즐겨찾기는 documents.metadata에 아직 star/favorite 개념이 없어(백엔드 스키마에
// 없음) 새 필드를 추가하지 않고 로컬 전용 편의 기능으로만 제공한다 - localStorage에만
// 저장되며 기기 간 동기화되거나 서버에 반영되지 않는다.
let activeStatusFilter = 'all' // 'all' | 'unread' | 'reading' | 'finished' | 'favorites'
let librarySortMode = localStorage.getItem('easypaper_library_sort') || 'recent' // 'recent' | 'last-read' | 'title' | 'progress'

const LIBRARY_FAVORITES_KEY = 'easypaper_library_favorites'
function getFavoriteIds() {
  try { return new Set(JSON.parse(localStorage.getItem(LIBRARY_FAVORITES_KEY) || '[]')) } catch { return new Set() }
}
function isFavoriteDoc(docId) { return getFavoriteIds().has(docId) }
function toggleFavoriteDoc(docId) {
  const ids = getFavoriteIds()
  if (ids.has(docId)) ids.delete(docId); else ids.add(docId)
  localStorage.setItem(LIBRARY_FAVORITES_KEY, JSON.stringify(Array.from(ids)))
  return ids.has(docId)
}

// 읽은 페이지(뷰어가 스크롤 위치를 저장하는 metadata.last_page - 책갈피 기능과
// 동일한 필드) 기준 진행률. 번역 진행률(translated_pages)은 "얼마나 번역했는지"일
// 뿐 "얼마나 읽었는지"가 아니라서 카드/대시보드의 기본 퍼센트로는 쓰지 않는다
// (번역 진행률은 뷰어 안의 번역 진행 표시에서만 쓴다).
function getLibraryReadProgress(doc) {
  if (doc.metadata?.read === true) return 100
  const lastPage = doc.metadata?.last_page
  const total = doc.total_pages || 1
  if (!Number.isInteger(lastPage) || lastPage <= 0) return 0
  return Math.min(100, Math.round((lastPage / total) * 100))
}

// 읽기 진행 상태 기준 분류: Unread=읽은 기록이 아예 없음, Reading=일부 페이지까지
// 읽었지만 아직 "읽음" 처리 전, Finished=완독 표시(metadata.read===true)됨.
function getLibraryDocStatus(doc) {
  const isRead = doc.metadata?.read === true
  if (isRead) return 'finished'
  if (getLibraryReadProgress(doc) <= 0) return 'unread'
  return 'reading'
}

const LIBRARY_STATUS_TABS = [
  { key: 'all', label: '전체' },
  { key: 'unread', label: '읽지 않음' },
  { key: 'reading', label: '읽는 중' },
  { key: 'finished', label: '완료' },
  { key: 'favorites', label: '즐겨찾기' },
]

function renderLibraryStatusTabs(docs) {
  const el = $('library-status-tabs')
  if (!el) return
  if (state.currentLibraryTab === 'trash') { el.innerHTML = ''; el.classList.add('hidden'); return }
  el.classList.remove('hidden')

  const favIds = getFavoriteIds()
  const counts = { all: docs.length, unread: 0, reading: 0, finished: 0, favorites: 0 }
  docs.forEach(doc => {
    counts[getLibraryDocStatus(doc)]++
    if (favIds.has(doc.id)) counts.favorites++
  })

  el.innerHTML = LIBRARY_STATUS_TABS.map(t => `
    <button type="button" class="lib-status-tab ${activeStatusFilter === t.key ? 'active' : ''}" data-status="${t.key}" aria-pressed="${activeStatusFilter === t.key}">
      <span>${t.label}</span><span class="lib-status-tab-count">${counts[t.key]}</span>
    </button>
  `).join('')
  el.querySelectorAll('.lib-status-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      if (activeStatusFilter === btn.dataset.status) return
      activeStatusFilter = btn.dataset.status
      filterLibraryCards(currentLibraryDocs)
      renderLibraryStatusTabs(currentLibraryDocs)
    })
  })
  bindSlidingIndicator(el, { itemSelector: '.lib-status-tab', variant: 'pill' })
}

function sortDocsByMode(docs) {
  const sorted = docs.slice()
  if (librarySortMode === 'title') {
    sorted.sort((a, b) => {
      const ta = (a.metadata?.title || a.filename || '').toLowerCase()
      const tb = (b.metadata?.title || b.filename || '').toLowerCase()
      return ta.localeCompare(tb)
    })
  } else if (librarySortMode === 'progress') {
    sorted.sort((a, b) => getLibraryReadProgress(b) - getLibraryReadProgress(a))
  } else if (librarySortMode === 'last-read') {
    sorted.sort(compareDocsByLastRead)
  } else {
    sorted.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
  }
  return sorted
}

// 전체 탭(activeStatusFilter === 'all')에서는 완료(읽음 표시) 논문을 정렬 기준과
// 무관하게 항상 맨 뒤로 보낸다 - "다 읽은 논문"이 최신순/진행률순 목록 사이에
// 섞여 새로 봐야 할 논문을 찾기 번거롭다는 피드백에 따른 것. 완료 탭을 직접 볼
// 때(activeStatusFilter === 'finished')는 원래 정렬 순서를 그대로 유지한다.
function sortLibraryDocs(docs) {
  if (isMinimalUi() || state.currentLibraryTab === 'trash' || activeStatusFilter !== 'all') {
    return sortDocsByMode(docs)
  }
  const unfinished = docs.filter(d => getLibraryDocStatus(d) !== 'finished')
  const finished = docs.filter(d => getLibraryDocStatus(d) === 'finished')
  return [...sortDocsByMode(unfinished), ...sortDocsByMode(finished)]
}

// Library 페이지의 새 UI 조각(상태 탭 / 정렬 드롭다운 / 상세 패널)은 index.html을
// 건드리지 않고 여기서 필요할 때 한 번만 삽입한다. renderLibrary()가 탭 전환/새로고침마다
// 다시 호출되므로 반드시 멱등이어야 한다(이미 삽입돼 있으면 아무것도 하지 않음).
// ── 폴더 트리 / Breadcrumb ───────────────────────────────────────────────────
let libraryFolders = []
let activeLibraryFolderId = null
let libraryClipboard = null
const libraryUndoStack = []
const FOLDER_COLORS = ['#6b7280', '#4f8ef7', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981']


function pushLibraryUndo(action) {
  libraryUndoStack.push(action)
  if (libraryUndoStack.length > 30) libraryUndoStack.shift()
}

async function trashDocumentWithUndo(docId) {
  await deleteLibraryDoc(docId)
  pushLibraryUndo({ kind: 'trash', ids: [docId] })
}

async function moveDocumentsWithUndo(docIds, folderId) {
  const entries = docIds.map(id => ({ id, folderId: currentLibraryDocs.find(doc => doc.id === id)?.folder_id || null }))
  await moveLibraryDocuments(docIds, folderId)
  if (entries.some(entry => entry.folderId !== folderId)) pushLibraryUndo({ kind: 'documents', entries })
  clearDocSelection()
}
async function moveFolderWithUndo(folder, parentId) {
  await updateLibraryFolder(folder.id, { parent_id: parentId, move: true })
  if ((folder.parent_id || null) !== parentId) pushLibraryUndo({ kind: 'folderMove', id: folder.id, parentId: folder.parent_id || null })
}
async function updateFolderWithUndo(folder, payload) {
  await updateLibraryFolder(folder.id, payload)
  const previous = {}
  if (payload.name !== undefined) previous.name = folder.name
  if (payload.color !== undefined) previous.color = folder.color
  pushLibraryUndo({ kind: 'folderUpdate', id: folder.id, payload: previous })
}
async function undoLastLibraryAction() {
  const action = libraryUndoStack.pop()
  if (!action) { showToast('되돌릴 작업이 없습니다.', 'info'); return }
  try {
    if (action.kind === 'documents') {
      const groups = new Map()
      action.entries.forEach(entry => { const key = entry.folderId || ''; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(entry.id) })
      for (const [folderId, ids] of groups) await moveLibraryDocuments(ids, folderId || null)
    } else if (action.kind === 'trash') {
      for (const id of action.ids) await restoreLibraryDoc(id)
    } else if (action.kind === 'folderMove') await updateLibraryFolder(action.id, { parent_id: action.parentId, move: true })
    else if (action.kind === 'folderUpdate') await updateLibraryFolder(action.id, action.payload)
    showToast('마지막 작업을 되돌렸습니다.', 'success')
    await renderLibrary()
  } catch (err) {
    const message = err.message || '실행 취소 실패'
    if (/찾을 수 없습니다/.test(message)) {
      showToast('삭제된 항목을 참조하는 실행 취소 기록을 건너뛰었습니다.', 'warning')
    } else {
      libraryUndoStack.push(action)
      showToast(message, 'error')
    }
  }
}

function folderPath(folderId) {
  const byId = new Map(libraryFolders.map(f => [f.id, f]))
  const path = []
  let current = folderId ? byId.get(folderId) : null
  while (current) { path.unshift(current); current = current.parent_id ? byId.get(current.parent_id) : null }
  return path
}
function folderDescendants(folderId) {
  const result = new Set([folderId]); let changed = true
  while (changed) { changed = false; for (const f of libraryFolders) if (f.parent_id && result.has(f.parent_id) && !result.has(f.id)) { result.add(f.id); changed = true } }
  return result
}
function setFolderDropTarget(el, folderId) {
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('folder-drop-target') })
  el.addEventListener('dragleave', () => el.classList.remove('folder-drop-target'))
  el.addEventListener('drop', async e => {
    e.preventDefault(); el.classList.remove('folder-drop-target')
    try {
      const raw = e.dataTransfer.getData('application/x-easypaper-item')
      if (!raw) {
        if (e.dataTransfer.files?.length) await beginClassifiedUpload(e.dataTransfer.files, folderId)
        return
      }
      const item = JSON.parse(raw)
      if (item.kind === 'document') await moveDocumentsWithUndo(item.ids, folderId)
      if (item.kind === 'folder') {
        if (item.id === folderId || folderDescendants(item.id).has(folderId)) throw new Error('폴더를 자기 자신 또는 하위 폴더로 옮길 수 없습니다.')
        const folder = libraryFolders.find(candidate => candidate.id === item.id)
        if (!folder) throw new Error('폴더를 찾을 수 없습니다.')
        await moveFolderWithUndo(folder, folderId)
      }
      showToast('이동했습니다.', 'success'); await renderLibrary()
    } catch (err) { showToast(err.message || '이동 실패', 'error') }
  })
}
function showCustomTextDialog({ title, label, value = '', confirmText = '확인' }) {
  return new Promise(resolve => {
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'
    modal.innerHTML = `<div class="custom-confirm-modal"><div class="custom-confirm-modal-header"><span class="custom-confirm-modal-title">${escapeHtml(title)}</span></div><div class="custom-confirm-modal-body"><label class="folder-dialog-label">${escapeHtml(label)}<input class="folder-dialog-input" value="${escapeHtml(value)}" maxlength="120" /></label></div><div class="custom-confirm-modal-footer"><button class="custom-confirm-btn cancel-btn">취소</button><button class="custom-confirm-btn confirm-btn primary-btn">${escapeHtml(confirmText)}</button></div></div>`
    document.body.appendChild(modal)
    const input = modal.querySelector('.folder-dialog-input')
    const close = result => { modal.classList.remove('active'); setTimeout(() => { modal.remove(); resolve(result) }, 200) }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(null))
    modal.querySelector('.confirm-btn').addEventListener('click', () => close(input.value.trim() || null))
    input.addEventListener('keydown', e => { if (e.key === 'Enter') close(input.value.trim() || null); if (e.key === 'Escape') close(null) })
    modal.addEventListener('click', e => { if (e.target === modal) close(null) })
    input.focus()
    input.select()
    setTimeout(() => modal.classList.add('active'), 10)
  })
}

function navigateLibraryFolder(folderId, { pushHistory = true } = {}) {
  const nextFolderId = folderId || null
  if (nextFolderId === activeLibraryFolderId && activeCategoryFilter === 'ALL' && !activeUserTagFilter) return
  clearDocSelection()
  const leftFolderId = activeLibraryFolderId
  activeLibraryFolderId = nextFolderId
  if (!isMinimalUi()) {
    activeCategoryFilter = 'ALL'
    activeUserTagFilter = null
  }
  if (pushHistory) {
    history.pushState(
      { ...(history.state || {}), screen: 'library', page: 'library', libraryFolderId: nextFolderId, libraryFolderStep: true },
      '',
      location.href,
    )
  }
  filterLibraryCards(currentLibraryDocs)
  renderFolderNavigation(currentLibraryDocs)
  focusLeftFolder(leftFolderId)
}

// Going up or back leaves the focus on the folder the user came from, as file explorers do.
function focusLeftFolder(folderId) {
  if (document.activeElement === document.body) focusLibraryItem(folderId)
}

function libraryRootLabel() {
  return workspaceModeController.getMode() === 'general' ? '전체 문서' : '전체 논문'
}

function renderFolderNavigation(docs) {
  const crumb = $('library-breadcrumb')
  if (!crumb) return
  const path = folderPath(activeLibraryFolderId)
  const rootLabel = libraryRootLabel()
  crumb.innerHTML = `<button data-folder-id="" class="library-breadcrumb-root">${icon('home', 14)}<span>${rootLabel}</span></button>${path.map((f, index) => `<span class="library-breadcrumb-separator">›</span><button data-folder-id="${escapeHtml(f.id)}" ${index === path.length - 1 ? 'aria-current="page"' : ''}>${icon('folder', 14)}<span>${escapeHtml(f.name)}</span></button>`).join('')}`
  crumb.querySelectorAll('button').forEach(el => {
    const id = el.dataset.folderId || null
    el.addEventListener('click', () => navigateLibraryFolder(id))
    setFolderDropTarget(el, id)
  })
}
// The folder exists right away under a default name, which can then be typed over in place.
async function createFolderInline() {
  const parentId = activeLibraryFolderId
  const siblings = libraryFolders.filter(folder => (folder.parent_id || null) === parentId)
  const name = uniqueFolderName(t('common:legacy.ui.0382'), siblings.map(folder => folder.name))
  try {
    const folder = await createLibraryFolder({ name, parent_id: parentId, color: FOLDER_COLORS[0] })
    libraryFolders.push(folder)
    // Search results and filters list documents only, so they would hide the new folder.
    if (librarySearchInput?.value) librarySearchClearBtn?.click()
    if (!isMinimalUi()) {
      activeCategoryFilter = 'ALL'
      activeUserTagFilter = null
      activeStatusFilter = 'all'
    }
    filterLibraryCards(currentLibraryDocs)
    renderLibraryStatusTabs(currentLibraryDocs)
    startFolderRename(folder)
  } catch (err) { showToast(err.message || '폴더 생성 실패', 'error') }
}

function startFolderRename(folder) {
  const card = libraryItems().find(item => item.dataset.folderId === folder.id)
  const nameEl = card?.querySelector('.folder-card-name')
  if (!nameEl || nameEl.querySelector('input')) return
  const input = document.createElement('input')
  input.className = 'folder-name-input'
  input.value = folder.name
  input.maxLength = 120
  input.setAttribute('aria-label', '폴더 이름')
  card.draggable = false // a drag inside the input selects text
  nameEl.replaceChildren(input)
  input.focus()
  input.select()

  let finished = false
  const finish = async save => {
    if (finished) return
    finished = true
    const name = input.value.trim()
    const renamed = save && name && name !== folder.name
    if (document.activeElement === input) card.focus()
    nameEl.textContent = renamed ? name : folder.name
    card.draggable = true
    if (!renamed) return
    try {
      await updateFolderWithUndo(folder, { name })
      // Updated in place: a redraw would flash the placeholder and end a rename already started on the next folder.
      folder.name = name
      card.setAttribute('aria-label', `${name} 폴더`)
      if (nameEl.title) nameEl.title = name
      if (card.isConnected) return
      const current = libraryFolders.find(candidate => candidate.id === folder.id)
      if (current) current.name = name
      if (!isLibrarySearchActive) filterLibraryCards(currentLibraryDocs)
    } catch (err) {
      nameEl.textContent = folder.name
      showToast(err.message || '폴더 이름 변경 실패', 'error')
    }
  }
  input.addEventListener('keydown', event => {
    event.stopPropagation()
    if (event.isComposing) return // this Enter only completes a Korean or Japanese syllable
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    void finish(event.key === 'Enter')
  })
  input.addEventListener('blur', () => { void finish(true) })
}

function showFolderInfoDialog(folder) {
  const tree = folderDescendants(folder.id)
  const documentCount = currentLibraryDocs.filter(doc => tree.has(doc.folder_id)).length
  const location = [`<span>${libraryRootLabel()}</span>`, ...folderPath(folder.parent_id).map(parent => `<span data-i18n-skip>${escapeHtml(parent.name)}</span>`)]
  const rows = [
    [t('library:folder.infoLocation'), location.join(' › ')],
    [t('library:folder.infoContents'), escapeHtml(`${t('library:document.count', { count: documentCount })} · ${t('library:folder.subfolderCount', { count: tree.size - 1 })}`)],
    [t('library:folder.infoCreated'), escapeHtml(formatDocAddedDate(folder.created_at))],
    [t('library:folder.infoModified'), escapeHtml(formatDocAddedDate(folder.updated_at))],
  ]
  const dialog = document.createElement('dialog')
  dialog.className = 'custom-confirm-modal folder-info-dialog'
  dialog.setAttribute('aria-labelledby', 'folder-info-title')
  dialog.setAttribute('closedby', 'any')
  dialog.innerHTML = `<div class="custom-confirm-modal-header" style="color:${escapeHtml(folder.color)}">${icon('folder', 20, 'fill="currentColor" stroke="none"')}<span id="folder-info-title" class="custom-confirm-modal-title" data-i18n-skip>${escapeHtml(folder.name)}</span></div>
    <dl class="lib-detail-quickinfo">${rows.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`).join('')}</dl>
    <div class="custom-confirm-modal-footer"><button type="button" class="custom-confirm-btn cancel-btn">닫기</button></div>`
  dialog.querySelector('button').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => dialog.remove())
  document.body.appendChild(dialog)
  dialog.showModal()
}
function showFolderColorDialog(currentColor) {
  return new Promise(resolve => {
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'
    modal.innerHTML = `<div class="custom-confirm-modal"><div class="custom-confirm-modal-header"><span class="custom-confirm-modal-title">폴더 색상</span></div><div class="custom-confirm-modal-body"><div class="folder-color-picker">${FOLDER_COLORS.map(color => `<button class="color-dot ${color === currentColor ? 'selected' : ''}" data-color="${color}" style="background:${color}" title="${color}"></button>`).join('')}<label class="folder-native-color" title="직접 색상 선택"><input type="color" value="${currentColor}"><span>+</span></label></div></div><div class="custom-confirm-modal-footer"><button class="custom-confirm-btn cancel-btn">취소</button></div></div>`
    document.body.appendChild(modal)
    const close = value => { modal.classList.remove('active'); setTimeout(() => { modal.remove(); resolve(value) }, 200) }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(null))
    modal.querySelectorAll('[data-color]').forEach(btn => btn.addEventListener('click', () => close(btn.dataset.color)))
    modal.querySelector('input[type="color"]').addEventListener('change', e => close(e.target.value))
    modal.addEventListener('click', e => { if (e.target === modal) close(null) })
    setTimeout(() => modal.classList.add('active'), 10)
  })
}

function showFolderContentsDeleteDialog(paperCount) {
  return new Promise(resolve => {
    const isGeneral = workspaceModeController.getMode() === 'general'
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'
    modal.innerHTML = `<div class="custom-confirm-modal"><div class="custom-confirm-modal-header"><span class="custom-confirm-modal-title">${escapeHtml(isGeneral ? t('library:folder.deleteContentsTitleDocument') : t('library:folder.deleteContentsTitlePaper'))}</span></div><div class="custom-confirm-modal-body">${escapeHtml(isGeneral ? t('library:folder.deleteContentsCountDocument', { count: paperCount }) : t('library:folder.deleteContentsCountPaper', { count: paperCount }))}<br>${escapeHtml(isGeneral ? t('library:folder.deleteContentsQuestionDocument') : t('library:folder.deleteContentsQuestionPaper'))}</div><div class="custom-confirm-modal-footer"><button class="custom-confirm-btn cancel-btn">취소</button><button class="custom-confirm-btn keep-btn">루트에 유지</button><button class="custom-confirm-btn confirm-btn">함께 휴지통으로 이동</button></div></div>`
    document.body.appendChild(modal)
    const close = value => { modal.classList.remove('active'); setTimeout(() => { modal.remove(); resolve(value) }, 200) }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(null))
    modal.querySelector('.keep-btn').addEventListener('click', () => close(false))
    modal.querySelector('.confirm-btn').addEventListener('click', () => close(true))
    modal.addEventListener('click', e => { if (e.target === modal) close(null) })
    setTimeout(() => modal.classList.add('active'), 10)
  })
}


async function requestDeleteFolder(folder) {
  const folderIds = folderDescendants(folder.id)
  const papersInTree = currentLibraryDocs.filter(doc => folderIds.has(doc.folder_id))
  const childFolderCount = folderIds.size - 1
  const paperCount = papersInTree.length
  const childFolderNotice = childFolderCount > 0 ? `\n하위 폴더 ${childFolderCount}개도 함께 삭제됩니다.` : ''
  const paperNotice = paperCount ? '' : documentUiCopy('\n포함된 논문은 없으며 논문에는 영향이 없습니다.', workspaceModeController.getMode())
  const ok = await showCustomConfirm(`“${folder.name}” 폴더를 삭제할까요?${childFolderNotice}${paperNotice}`, { title: '폴더 삭제', confirmText: '삭제', danger: true })
  if (!ok) return
  let deletePapers = false
  if (paperCount > 0) {
    const choice = await showFolderContentsDeleteDialog(paperCount)
    if (choice === null) return
    deletePapers = choice
  }
  await deleteLibraryFolder(folder.id, deletePapers, workspaceModeController.getMode())
  // A deleted folder cannot come back, and undo must not skip over it to an older action.
  libraryUndoStack.length = 0
  await renderLibrary()
}

let openFolderCardMenu = null

function closeFolderCardMenus() {
  // This also runs for PDF/translation scroll events. A closed library must
  // not scan and mutate every folder card on each frame of viewer scrolling.
  const menu = openFolderCardMenu
  if (!menu) return
  openFolderCardMenu = null
  menu.classList.add('hidden')
  const folderId = menu.dataset.folderId
  const ownerCard = folderId ? document.querySelector(`.library-folder-card[data-folder-id="${CSS.escape(folderId)}"]`) : null
  const actionGroup = ownerCard?.querySelector('.folder-card-cta')
  if (actionGroup && menu.parentElement !== actionGroup) {
    const openButton = actionGroup.querySelector('.folder-card-open-btn')
    actionGroup.insertBefore(menu, openButton)
  }
  menu.removeAttribute('style')
}

function positionFolderCardMenu(menu, trigger) {
  document.body.appendChild(menu)
  menu.classList.remove('hidden')
  const triggerRect = trigger.getBoundingClientRect()
  const menuWidth = menu.offsetWidth
  const menuHeight = menu.offsetHeight
  const left = Math.max(8, Math.min(triggerRect.right - menuWidth, window.innerWidth - menuWidth - 8))
  const belowTop = triggerRect.bottom + 6
  const top = belowTop + menuHeight <= window.innerHeight - 8 ? belowTop : Math.max(8, triggerRect.top - menuHeight - 6)
  menu.style.position = 'fixed'
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  menu.style.right = 'auto'
  menu.style.zIndex = 'var(--z-popover)'
}

function createFolderCard(folder) {
  const card = document.createElement('article')
  card.className = 'library-folder-card'
  card.draggable = true
  card.tabIndex = 0
  card.setAttribute('aria-label', `${folder.name} 폴더`)
  card.title = t('library:folder.keyHint', isMac
    ? { rename: 'Enter', info: 'Cmd+I', remove: 'Cmd+Delete' }
    : { rename: 'F2', info: 'Alt+Enter', remove: 'Delete' })
  card.dataset.folderId = folder.id
  card.style.setProperty('--folder-color', folder.color)
  const isListView = !isMinimalUi() && libraryViewMode === 'list'
  const paperCount = currentLibraryDocs.filter(doc => (doc.folder_id || null) === folder.id).length
  const childFolderCount = libraryFolders.filter(candidate => (candidate.parent_id || null) === folder.id).length
  const isGeneralMode = workspaceModeController.getMode() === 'general'
  const obsidianFolderItem = isGeneralMode
    ? ''
    : `<button data-action="export-obsidian">${escapeHtml(t('library:obsidian.exportFolderMenu'))}</button>`
  const menuHtml = `<button class="folder-card-menu" title="폴더 관리">${icon('moreVertical', 16)}</button><div class="folder-card-actions hidden"><button data-action="rename">이름 변경</button><button data-action="color">폴더 색상</button><button data-action="info">상세 정보</button>${obsidianFolderItem}<button data-action="delete">폴더 삭제</button></div>`

  const gridFolderMeta = childFolderCount > 0
    ? `${escapeHtml(t('library:document.count', { count: paperCount }))} · ${escapeHtml(t('library:folder.subfolderCount', { count: childFolderCount }))}`
    : escapeHtml(t('library:document.count', { count: paperCount }))

  card.innerHTML = isListView
    ? `<div class="folder-card-icon">${icon('folder', 18, 'fill="currentColor" stroke="none"')}</div>
      <div class="folder-card-name" title="${escapeHtml(folder.name)}" data-i18n-skip>${escapeHtml(folder.name)}</div>
      <div class="folder-card-meta">
        <span>${icon('fileText', 12)}${t('library:document.count', { count: paperCount })}</span>
        <span class="meta-dot"></span>
        <span>${icon('folder', 12)}${escapeHtml(t('library:folder.subfolderCount', { count: childFolderCount }))}</span>
      </div>
      <div class="folder-card-cta">
        <button class="folder-card-rename-btn" title="이름 변경">${icon('edit3', 14)}</button>
        ${menuHtml}
        <button class="folder-card-open-btn" title="폴더 열기">${icon('externalLink', 14)}</button>
      </div>`
    : `<div class="folder-card-icon">${icon('folder', 26, 'fill="currentColor" stroke="none"')}</div><div class="folder-card-body"><div class="folder-card-name" data-i18n-skip>${escapeHtml(folder.name)}</div><div class="folder-card-meta">${gridFolderMeta}</div></div>${menuHtml}`
  card.addEventListener('click', e => {
    if (e.target.closest('.folder-card-menu, .folder-card-rename-btn, .folder-card-open-btn') || card.querySelector('.folder-name-input')) return
    if (e.ctrlKey || e.metaKey) { card.focus(); return } // selects it for the keyboard without opening it
    navigateLibraryFolder(folder.id)
  })
  card.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-easypaper-item', JSON.stringify({ kind: 'folder', id: folder.id })); e.dataTransfer.effectAllowed = 'move' })
  setFolderDropTarget(card, folder.id)
  const menu = card.querySelector('.folder-card-actions')
  menu.dataset.folderId = folder.id
  const menuTrigger = card.querySelector('.folder-card-menu')
  menuTrigger.addEventListener('click', e => {
    e.stopPropagation()
    const shouldOpen = menu.classList.contains('hidden')
    closeFolderCardMenus()
    if (!shouldOpen) return
    openFolderCardMenu = menu
    if (isListView) positionFolderCardMenu(menu, menuTrigger)
    else menu.classList.remove('hidden')
  })
  card.querySelector('.folder-card-rename-btn')?.addEventListener('click', e => {
    e.stopPropagation()
    startFolderRename(folder)
  })
  card.querySelector('.folder-card-open-btn')?.addEventListener('click', e => {
    e.stopPropagation()
    navigateLibraryFolder(folder.id)
  })
  menu.addEventListener('click', async e => {
    e.stopPropagation()
    const action = e.target.dataset.action
    if (!action) return
    closeFolderCardMenus()
    try {
      if (action === 'rename') startFolderRename(folder)
      if (action === 'info') showFolderInfoDialog(folder)
      if (action === 'color') { const color = await showFolderColorDialog(folder.color); if (color && color !== folder.color) { await updateFolderWithUndo(folder, { color }); await renderLibrary() } }
      if (action === 'export-obsidian') {
        researchWorkflowsController.openObsidianExportModal({
          mode: 'vault',
          scope: 'folder',
          folderId: folder.id,
          folderName: folder.name,
        })
      }
      if (action === 'delete') await requestDeleteFolder(folder)
    } catch (err) { showToast(err.message || '폴더 변경 실패', 'error') }
  })
  return card
}
// ── 라이브러리 우클릭 메뉴 ────────────────────────────────────────────────
let libraryContextMenu = null

function closeLibraryContextMenu() {
  if (!libraryContextMenu) return
  const menu = libraryContextMenu
  const hadFocus = menu.contains(document.activeElement)
  libraryContextMenu = null
  menu.remove()
  if (hadFocus) focusLibraryItem(menu.dataset.itemKey, { preventScroll: true })
}

function libraryContextMenuItem(action, label, iconName, { danger = false } = {}) {
  return `<button type="button" class="library-context-menu-item${danger ? ' danger' : ''}" role="menuitem" data-action="${action}">${icon(iconName, 15)}<span>${label}</span></button>`
}

function positionLibraryContextMenu(menu, clientX, clientY) {
  const margin = 8
  const rect = menu.getBoundingClientRect()
  menu.style.left = `${Math.max(margin, Math.min(clientX, window.innerWidth - rect.width - margin))}px`
  menu.style.top = `${Math.max(margin, Math.min(clientY, window.innerHeight - rect.height - margin))}px`
}

async function deleteDocFromContextMenu(doc) {
  const displayTitle = doc.metadata?.title || doc.filename
  const ok = await showCustomConfirm(`"${displayTitle}"을 삭제할까요? (휴지통으로 이동합니다)`, { title: documentUiCopy('논문 삭제', workspaceModeController.getMode()), confirmText: '삭제', danger: true })
  if (!ok) return
  await trashDocumentWithUndo(doc.id)
  showToast('휴지통으로 이동되었습니다.', 'success')
  await renderLibrary()
}

async function clearDocCacheFromContextMenu(doc) {
  const displayTitle = doc.metadata?.title || doc.filename
  const ok = await showCustomConfirm(`"${displayTitle}"의 PDF 추출 캐시를 삭제할까요?\n현재 선택한 파서로 다시 파싱합니다. 엔진이 변경되면 기존 번역·분석 결과도 다시 생성해야 합니다.`, { title: 'PDF 캐시 삭제', confirmText: '캐시 삭제' })
  if (!ok) return
  await clearSingleDocCacheAPI(doc.id)
  showToast('PDF 추출 캐시가 삭제되었습니다.', 'success')
}

function showLibraryContextMenu(event, { doc = null, folder = null } = {}) {
  closeLibraryContextMenu()
  const menu = document.createElement('div')
  menu.className = 'library-context-menu'
  menu.dataset.itemKey = doc?.id || folder?.id || ''
  menu.setAttribute('role', 'menu')

  if (doc && state.currentLibraryTab === 'trash') {
    menu.innerHTML = [
      libraryContextMenuItem('restore', '복원', 'refreshCw'),
      '<div class="library-context-menu-separator" role="separator"></div>',
      libraryContextMenuItem('permanent-delete', '영구 삭제', 'trash2', { danger: true }),
    ].join('')
  } else if (doc) {
    menu.innerHTML = [
      libraryContextMenuItem('open', documentUiCopy('논문 열기', workspaceModeController.getMode()), 'externalLink'),
      libraryContextMenuItem('details', '상세 정보', 'info'),
      '<div class="library-context-menu-separator" role="separator"></div>',
      libraryContextMenuItem('select', selectedDocIds.has(doc.id) ? '선택 해제' : '선택', 'checkCircle'),
      libraryContextMenuItem('read', doc.metadata?.read === true ? '읽음 표시 해제' : '읽음으로 표시', 'bookOpen'),
      libraryContextMenuItem('favorite', isFavoriteDoc(doc.id) ? '즐겨찾기 해제' : '즐겨찾기', 'star'),
      '<div class="library-context-menu-separator" role="separator"></div>',
      libraryContextMenuItem('clear-cache', 'PDF 캐시 삭제', 'refreshCw'),
      libraryContextMenuItem('delete', '휴지통으로 이동', 'trash2', { danger: true }),
    ].join('')
  } else if (folder) {
    menu.innerHTML = [
      libraryContextMenuItem('open-folder', '폴더 열기', 'folder'),
      '<div class="library-context-menu-separator" role="separator"></div>',
      libraryContextMenuItem('rename-folder', '이름 변경', 'edit3'),
      libraryContextMenuItem('color-folder', '폴더 색상', 'edit3'),
      libraryContextMenuItem('info-folder', '상세 정보', 'info'),
      libraryContextMenuItem('delete-folder', '폴더 삭제', 'trash2', { danger: true }),
    ].join('')
  } else if (state.currentLibraryTab === 'trash') {
    menu.innerHTML = libraryContextMenuItem('empty-trash', '휴지통 비우기', 'trash2', { danger: true })
  } else {
    menu.innerHTML = [
      libraryContextMenuItem('add-paper', documentUiCopy('논문 추가', workspaceModeController.getMode()), 'fileText'),
      libraryContextMenuItem('add-folder', '폴더 추가', 'folder'),
      '<div class="library-context-menu-separator" role="separator"></div>',
      libraryContextMenuItem('select-all', '전체 선택', 'checkCircle'),
    ].join('')
  }

  if (isMinimalUi()) {
    menu.querySelectorAll('[data-action]').forEach(item => {
      if (['details', 'select', 'select-all', 'read', 'favorite', 'clear-cache'].includes(item.dataset.action)) item.remove()
    })
  }
  document.body.appendChild(menu)
  libraryContextMenu = menu
  positionLibraryContextMenu(menu, event.clientX, event.clientY)
  menu.querySelector('[role="menuitem"]')?.focus()

  menu.addEventListener('click', async clickEvent => {
    const action = clickEvent.target.closest('[data-action]')?.dataset.action
    if (!action) return
    closeLibraryContextMenu()
    try {
      if (action === 'open') await openFromLibrary(doc)
      else if (action === 'details') openLibraryDetailPanel(doc)
      else if (action === 'select') toggleDocSelection(doc.id)
      else if (action === 'read') {
        const nextRead = doc.metadata?.read !== true
        await updateLibraryDocMetadata(doc.id, { read: nextRead, read_at: nextRead ? new Date().toISOString() : null })
        await renderLibrary()
      } else if (action === 'favorite') {
        toggleFavoriteDoc(doc.id)
        await renderLibrary()
      } else if (action === 'clear-cache') await clearDocCacheFromContextMenu(doc)
      else if (action === 'delete') await deleteDocFromContextMenu(doc)
      else if (action === 'restore') {
        await restoreLibraryDoc(doc.id)
        showToast(documentUiCopy('논문을 복원했습니다.', workspaceModeController.getMode()), 'success')
        await renderLibrary()
      } else if (action === 'permanent-delete') {
        const ok = await showCustomConfirm(documentUiCopy('이 논문을 영구 삭제할까요? 이 작업은 되돌릴 수 없습니다.', workspaceModeController.getMode()), { title: documentUiCopy('논문 영구 삭제', workspaceModeController.getMode()), confirmText: '영구 삭제', danger: true })
        if (ok) {
          await deleteLibraryDocPermanently(doc.id)
          await renderLibrary()
        }
      } else if (action === 'open-folder') navigateLibraryFolder(folder.id)
      else if (action === 'rename-folder') startFolderRename(folder)
      else if (action === 'info-folder') showFolderInfoDialog(folder)
      else if (action === 'color-folder') {
        const color = await showFolderColorDialog(folder.color)
        if (color && color !== folder.color) {
          await updateFolderWithUndo(folder, { color })
          await renderLibrary()
        }
      } else if (action === 'delete-folder') await requestDeleteFolder(folder)
      else if (action === 'add-paper') fileInput.click()
      else if (action === 'add-folder') await createFolderInline()
      else if (action === 'select-all') selectAllVisibleDocs()
      else if (action === 'empty-trash') $('lib-empty-trash-btn')?.click()
    } catch (err) {
      showToast(err.message || '작업에 실패했습니다.', 'error')
    }
  })
}

function initLibraryContextMenu() {
  const surface = $('page-outlet')
  if (!surface) return
  surface.addEventListener('contextmenu', event => {
    if (state.currentWorkspacePage !== 'library') return
    const docElement = event.target.closest('.doc-card[data-id], .doc-list-row[data-id]')
    const folderElement = event.target.closest('.library-folder-card[data-folder-id]')
    const isLibraryArea = event.target === surface || event.target.closest('#page-library')
    if (!docElement && !folderElement && (!isLibraryArea || event.target.closest('input, textarea, select'))) return

    const doc = docElement ? currentLibraryDocs.find(item => item.id === docElement.dataset.id) : null
    const folder = folderElement ? libraryFolders.find(item => item.id === folderElement.dataset.folderId) : null
    event.preventDefault()
    showLibraryContextMenu(event, { doc, folder })
  })
  document.addEventListener('pointerdown', event => {
    if (libraryContextMenu && !event.target.closest('.library-context-menu')) closeLibraryContextMenu()
    if (!event.target.closest('.folder-card-menu, .folder-card-actions')) closeFolderCardMenus()
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      closeLibraryContextMenu()
      closeFolderCardMenus()
    }
  })
  surface.addEventListener('scroll', closeLibraryContextMenu)
  document.addEventListener('scroll', closeFolderCardMenus, true)
  window.addEventListener('resize', closeLibraryContextMenu)
  window.addEventListener('resize', closeFolderCardMenus)
}

initLibraryContextMenu()

function ensureLibraryFolderUI() {
  if ($('library-breadcrumb')) return
  librarySearchBox?.insertAdjacentHTML('beforebegin', `<div class="library-folder-header"><nav id="library-breadcrumb" class="library-breadcrumb" aria-label="폴더 경로"></nav></div>`)
}
let libraryChromeReady = false
function ensureLibraryChrome() {
  if (libraryChromeReady) return
  libraryChromeReady = true

  libraryCategoryFilterToggle?.addEventListener('click', () => {
    libraryCategoryFiltersCollapsed = !libraryCategoryFiltersCollapsed
    localStorage.setItem(LIBRARY_FILTERS_COLLAPSED_KEY, String(libraryCategoryFiltersCollapsed))
    updateLibraryCategoryFilterVisibility()
  })

  if (librarySearchBox && !$('library-status-tabs')) {
    librarySearchBox.insertAdjacentHTML('beforebegin', `
      <div class="library-toolbar-row">
        <div id="library-status-tabs" class="lib-status-tabs"></div>
      </div>
    `)
  }

  const viewToggleEl = $('library-view-toggle')
  if (viewToggleEl) {
    bindSlidingIndicator(viewToggleEl, { itemSelector: '.view-toggle-btn', variant: 'pill' })
  }
  document.querySelectorAll('.workspace-mode-switch').forEach(sw => {
    bindSlidingIndicator(sw, { itemSelector: 'button[data-workspace-mode]', variant: 'pill' })
  })
  if (viewToggleEl && !$('library-sort-select')) {
    viewToggleEl.insertAdjacentHTML('beforebegin', `
      <div class="lib-sort-dropdown">
        <select id="library-sort-select" class="lib-sort-select" title="정렬 기준">
          <option value="recent">최근 추가순</option>
          <option value="last-read">최근 읽은 순</option>
          <option value="title">제목순</option>
          <option value="progress">번역 진행률순</option>
        </select>
        <span class="lib-sort-dropdown-icon">${icon('chevronDown', 12)}</span>
      </div>
    `)
    const sortSelect = $('library-sort-select')
    if (sortSelect) {
      sortSelect.value = librarySortMode
      sortSelect.addEventListener('change', () => {
        librarySortMode = sortSelect.value
        localStorage.setItem('easypaper_library_sort', librarySortMode)
        filterLibraryCards(currentLibraryDocs)
      })
    }
  }

  ensureLibraryDetailPanel()
}

let libraryRenderGeneration = 0
let renderedLibraryView = null
// useSnapshot is for opening the page: it returns once the last list is on screen and refreshes it afterwards.
// After an edit the caller needs the new list, so the default waits for the server.
async function renderLibrary({ useSnapshot = false } = {}) {
  cancelLibrarySearch()
  const generation = ++libraryRenderGeneration
  const focusedKey = libraryItemKey(focusedLibraryItem()) // the loading placeholder removes the focused card
  const tab = state.currentLibraryTab
  const mode = workspaceModeController.getMode()
  // Reloading the list after an edit keeps the search and the open detail panel.
  const sameView = renderedLibraryView === `${mode}:${tab}`
  renderedLibraryView = `${mode}:${tab}`
  const keepSearch = sameView && isLibrarySearchActive
  const isCurrent = () => generation === libraryRenderGeneration
    && tab === state.currentLibraryTab && mode === workspaceModeController.getMode()
  // Library 페이지의 새 UI 조각(상태 탭/정렬 드롭다운/상세 패널)이 아직 없으면 삽입한다.
  ensureLibraryChrome()
  ensureLibraryFolderUI()
  if (!sameView) closeLibraryDetailPanel()
  // 상세 패널의 "관련 자료" 탭이 쓰는 지식 그래프 캐시도 목록을 새로 불러올 때 함께 무효화한다.
  libraryGraphCacheForDetail = null

  // 탭 전환 등으로 목록을 새로 불러올 때는 검색 상태를 초기화한다 - 검색
  // 결과가 다른 탭의 목록과 뒤섞여 보이는 것을 방지
  if (librarySearchInput) {
    if (!keepSearch) librarySearchInput.value = ''
    librarySearchInput.placeholder = workspaceModeController.getMode() === 'general'
      ? '문서 제목, 파일명, 번역된 내용 검색…'
      : '논문 제목, 파일명, 번역된 내용 검색…'
  }
  if (librarySearchClearBtn) librarySearchClearBtn.classList.toggle('hidden', !keepSearch)
  if (librarySearchStatus) librarySearchStatus.classList.add('hidden')
  // #library-filter-row의 display:flex는 CSS 클래스가 아닌 인라인 스타일로만
  // 선언되어 있어서, ''로 지우면(인라인 속성 제거) flex가 아니라 div의 기본값인
  // block으로 되돌아가 카테고리 태그/보기 전환 버튼이 옆으로 나란히 배치되지
  // 못하고 세로로 붙어버린다. 반드시 'flex'로 명시적으로 되돌려야 한다.
  if (libraryFilterRow) libraryFilterRow.style.display = keepSearch ? 'none' : 'flex'
  isLibrarySearchActive = keepSearch

  libraryGrid.classList.toggle('list-view', !isMinimalUi() && libraryViewMode === 'list')
  libraryGrid.classList.toggle('compact-view', !isMinimalUi() && libraryViewMode === 'compact')
  const options = { ...getTranslationOptions(mode), documentMode: mode }
  let onScreen
  const loading = loadView(`library:${tab}:${JSON.stringify(options)}`, {
    useSnapshot,
    load: async () => {
      // The progress polling keeps the shared list warm, so opening the page asks for a new one.
      const [list, folders] = await Promise.all(tab === 'trash'
        ? [fetchLibraryTrash(options)] : [fetchLibrary(options, { fresh: useSnapshot }), fetchLibraryFolders()])
      return { data: { documents: list.documents || [], folders: folders?.folders || [] } }
    },
    showPlaceholder: () => {
      libraryGrid.innerHTML = librarySkeletonHtml()
      libraryCategoryFilters.innerHTML = ''
      if (libraryUserTagFilters) {
        libraryUserTagFilters.replaceChildren()
        libraryUserTagFilters.classList.add('hidden')
      }
      updateLibraryCategoryFilterVisibility(false, false)
    },
    show: (data, { refreshed }) => { if (isCurrent()) return (onScreen = drawLibrary(data, refreshed)) },
    showStale: err => {
      console.error(err)
      if (isCurrent()) showToast(t('common:status.stale'), 'error')
    },
  }).then(() => { if (isCurrent()) refreshLibraryBadges() }).catch(err => {
    if (!isCurrent()) return
    console.error(err)
    const errorState = document.createElement('div')
    errorState.className = 'lib-empty'
    setStatusState(errorState, t('common:status.libraryError'), 'error', { action: { label: t('common:briefing.retry'), run: () => renderLibrary() } })
    libraryGrid.replaceChildren(errorState)
  })
  await (onScreen?.catch(() => {}) || loading) // a drawing error is reported by loading
  if (isCurrent() && document.activeElement === document.body) focusLibraryItem(focusedKey, { preventScroll: true })

  function refreshLibraryBadges() {
    // 휴지통 탭 노출 여부/배지도 여기서 함께 최신화한다 - 문서 하나를
    // 조작한 뒤(읽음 표시/삭제/복원 등) 호출부가 매번 loadLibraryCount()를
    // 별도로 또 호출해 GET /api/library(+trash)를 중복으로 쏘지 않도록.
    // 지금 보고 있는 탭이 마침 휴지통이면 drawLibrary가 받아온 목록을 그대로 쓰고,
    // 아니면 화면 갱신을 막지 않게 백그라운드로 별도 조회한다.
    researchWorkflowsController?.updateBadgeVisibility()
    if (tab === 'trash') return
    refreshTrashTabVisibility()
    if (mode !== 'general') void researchWorkflowsController?.refreshPendingImports({ silent: true })
  }

  async function drawLibrary({ documents: allDocs, folders }, refreshed) {
    if (tab !== 'trash') {
      libraryFolders = folders
      if (activeLibraryFolderId && !libraryFolders.some(f => f.id === activeLibraryFolderId)) {
        activeLibraryFolderId = null
        if (history.state?.screen === 'library' && history.state?.page === 'library') {
          history.replaceState({ ...history.state, libraryFolderId: null }, '', location.href)
        }
      }
      renderFolderNavigation(allDocs)
    }

    // 보관함 뱃지에는 안읽은 논문 개수 표시 (휴지통이 아닐 때만 적용하거나, archive 기준 개수 표시)
    updateUnreadBadge(allDocs)

    if (tab === 'trash') updateTrashTabVisibility(allDocs)

    // data는 위에서 이미 currentLibraryTab(archive: 전체 / trash: 휴지통)에 맞춰 조회됨
    const docs = allDocs

    // 상태 필터 탭(전체/읽지 않음/읽는 중/완료/즐겨찾기)은 카드가 하나도 없어도
    // 항상 최신 개수로 갱신한다(휴지통 탭에서는 renderLibraryStatusTabs 내부에서 숨김).
    renderLibraryStatusTabs(docs)

    // 연구 모드는 기존 학술 카테고리, 일반 모드는 문서 종류를 필터로 쓴다.
    const isGeneralLibrary = workspaceModeController.getMode() === 'general'
    let filterDefs
    if (isGeneralLibrary) {
      const types = Array.from(new Set(docs.map(doc => doc.document_type || 'other'))).sort()
      filterDefs = types.map(type => ({
        value: `type:${type}`,
        label: workspaceModeController.getTypeLabel('general', type),
        count: docs.filter(doc => (doc.document_type || 'other') === type).length,
      }))
    } else {
      const categoriesSet = new Set()
      docs.forEach(doc => (doc.metadata?.categories || []).forEach(cat => categoriesSet.add(cat.trim())))
      filterDefs = Array.from(categoriesSet).sort().map(category => ({
        value: category,
        label: category,
        count: docs.filter(doc => (doc.metadata?.categories || []).includes(category)).length,
      }))
    }

    if (activeCategoryFilter !== 'ALL' && !filterDefs.some(item => item.value === activeCategoryFilter)) {
      if (!isMinimalUi()) activeCategoryFilter = 'ALL'
    }
    libraryCategoryFilters.innerHTML = ''
    if (filterDefs.length > 0) {
      const allBtn = document.createElement('button')
      allBtn.type = 'button'
      allBtn.className = `category-filter-btn ${activeCategoryFilter === 'ALL' ? 'active' : ''}`
      allBtn.dataset.category = 'ALL'
      allBtn.setAttribute('aria-pressed', String(activeCategoryFilter === 'ALL'))
      allBtn.innerHTML = `${icon('book', 13, 'style="vertical-align:-2px;margin-right:3px"')}${escapeHtml(t('common:legacy.ui.0624'))} (${docs.length})`
      allBtn.addEventListener('click', () => {
        if (!isMinimalUi()) {
          activeCategoryFilter = 'ALL'
          activeUserTagFilter = null
        }
        filterLibraryCards(docs)
      })
      libraryCategoryFilters.appendChild(allBtn)

      filterDefs.forEach(item => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `category-filter-btn ${activeCategoryFilter === item.value ? 'active' : ''}`
        btn.dataset.category = item.value
        btn.setAttribute('aria-pressed', String(activeCategoryFilter === item.value))
        btn.innerHTML = `${icon(isGeneralLibrary ? 'fileText' : 'tag', 13, 'style="vertical-align:-2px;margin-right:3px"')}${escapeHtml(item.label)} (${item.count})`
        btn.addEventListener('click', () => {
          activeCategoryFilter = item.value
          filterLibraryCards(docs)
        })
        libraryCategoryFilters.appendChild(btn)
      })
    }
    const userTagDefs = renderLibraryUserTagFilters(docs)
    updateLibraryCategoryFilterVisibility(filterDefs.length > 0, userTagDefs.length > 0)

    if (isLibrarySearchActive) {
      // The grid holds search results: keep them, and use the new list when the search ends.
      currentLibraryDocs = docs
      if (!refreshed) await runLibrarySearch(librarySearchInput.value.trim(), librarySearchGeneration)
    } else if (refreshed) {
      withoutAutoAnimate(libraryGrid, () => filterLibraryCards(docs, { animateFlip: false }))
    } else {
      filterLibraryCards(docs)
    }
    if (!isCurrent() || !libraryDetailDoc) return
    const openDoc = docs.find(doc => doc.id === libraryDetailDoc.id)
    if (openDoc) libraryDetailDoc = openDoc
    else closeLibraryDetailPanel()
  }
}

// Placeholder items in the active view (card, compact, list or minimal) while the library loads.
// Item roots use skel-* classes so selectors for real cards (.doc-card, .doc-list-row) never match them.
function librarySkeletonHtml() {
  const thumb = `<div class="lib-card-thumb">${skel('100%', '100%')}</div>`
  let item
  if (isMinimalUi()) {
    item = `<div class="skel-doc-card skel-card" style="flex-direction:row;align-items:center;gap:12px;padding:14px">${thumb}
      <div class="skel-stack" style="flex:1">${skel('88%', 13)}${skel('54%', 13)}</div></div>`
  } else if (libraryViewMode === 'list') {
    item = `<div class="skel-doc-list-row skel-card">${skel('38%', 15)}${skel('72px', 20)}${skel('96px', 11)}
      <div style="margin-left:auto">${skel('88px', 30)}</div></div>`
  } else {
    item = `<div class="skel-doc-card skel-card"><div class="doc-card-zone">
      <div class="lib-card-top">${thumb}<div class="lib-card-top-body">${skel('92%', 13)}${skel('64%', 13)}${skel('72px', 20)}</div></div>
      <div class="skel-doc-meta">${skel('46%', 11)}</div></div>
      <div class="doc-card-footer">${skel('100%', 32)}</div></div>`
  }
  return skeletonLabel(t('common:status.loading')) + item.repeat(8)
}

// AI Chats/Notes 페이지(pages/aiChatsPage.js, pages/notesPage.js)와 Library 상세 패널이
// 공유해서 쓰는 시간 포맷 헬퍼. 예전에는 이 근처에 라이브러리 탭용 채팅/주석 목록
// 렌더링 함수들이 있었지만 각 페이지 전용 모듈로 옮겨졌다.
function formatChatSessionTime(isoString) {
  if (!isoString) return ''
  const d = new Date(isoString)
  if (Number.isNaN(d.getTime())) return ''
  return formatDate(d, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// ── 주석 조회 (메모 / 하이라이트 / 언더라인 목록) ───────────────────────
// 메모와 하이라이트/언더라인은 서버 DB가 아니라 문서(세션)별 localStorage에만
// 저장되므로(easypaper_memos_*, easypaper_annotations_*), 라이브러리 전체
// 문서 목록을 한 번 불러온 뒤 각 문서의 localStorage를 순회해 모아 보여준다.
// Notes 페이지(pages/notesPage.js)와 Library 상세 패널/Research Graph 노드 상세 패널이
// 공유해서 쓰는 텍스트 축약 헬퍼. 예전에는 이 근처에 라이브러리 탭용 주석 브라우저
// 렌더링 함수가 있었지만 Notes 전용 페이지 모듈로 옮겨졌다.
function truncateForList(text, maxLen) {
  if (!text) return ''
  const trimmed = text.trim()
  return trimmed.length > maxLen ? trimmed.substring(0, maxLen) + '...' : trimmed
}

// 그래프 탭 안의 "그래프/히트맵" 서브뷰 전환.
const GRAPH_SUBVIEWS = {
  graph:     { btn: () => libraryGraphViewToggleGraph,     el: () => libraryGraphView },
  heatmap:   { btn: () => libraryGraphViewToggleHeatmap,   el: () => libraryHeatmapView,   onShow: () => renderLibraryHeatmapView() },
}

function switchGraphSubView(view) {
  for (const [key, cfg] of Object.entries(GRAPH_SUBVIEWS)) {
    const btn = cfg.btn()
    const el = cfg.el()
    if (btn) btn.classList.toggle('active', key === view)
    if (el) el.classList.toggle('hidden', key !== view)
  }
  researchGraphController?.onSubViewChange(view)
  const cfg = GRAPH_SUBVIEWS[view]
  if (cfg && cfg.onShow) cfg.onShow()
}

for (const [view, cfg] of Object.entries(GRAPH_SUBVIEWS)) {
  const btn = cfg.btn()
  if (btn) btn.addEventListener('click', () => switchGraphSubView(view))
}

let rgLastHeatmapData = null
let rgHeatmapSortMode = 'default'
let rgHeatmapSortConceptId = null
let rgHeatmapAxisFilter = 'all' // 'all' | 'domain' | 'method'
let rgHeatmapSelectedCell = null // { docId, conceptId }
let rgHeatmapCompareDocIds = new Set()

async function launchCompareByDocIds(docIds) {
  const uniqueIds = [...new Set((docIds || []).filter(Boolean))].slice(0, COMPARE_MAX_DOCS)
  if (uniqueIds.length < COMPARE_MIN_DOCS) return
  researchGraphController?.exitFullscreenIfActive()
  await openCompareChat(uniqueIds)
}

// A compare conversation in the AI panel. A deleted paper keeps its place in the set;
// the server marks such a conversation read-only.
async function openCompareChat(ids) {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length < COMPARE_MIN_DOCS || unique.length > COMPARE_MAX_DOCS) return
  const docs = await Promise.all(unique.map(id => fetchLibraryDoc(id).then(
    doc => ({ id, title: doc.metadata?.title || doc.filename || id }),
    () => ({ id, title: t('chat:compare.deletedPaper') }),
  )))
  return aiPanel?.open({ target: compareTarget(docs) })
}

// Library, graph and AI Chats entry points open the paper's latest conversation in the AI panel.
function openDocumentChat(doc) {
  return aiPanel?.open({ target: { kind: 'document', id: doc.id, label: doc.metadata?.title || doc.filename } })
}

// The selected node's papers ride along with every graph question (see graphAdapter.js).
function openGraphAiPanel() {
  researchGraphController?.exitFullscreenIfActive()
  return aiPanel?.open({ target: { kind: 'graph', id: 'graph', label: t('chat:panel.targets.graph') } })
}

async function openGraphPaperChat(docId) {
  if (!docId) return
  researchGraphController?.exitFullscreenIfActive()
  try {
    await openDocumentChat(await fetchLibraryDoc(docId))
  } catch (err) {
    console.error('[ResearchGraph] Failed to open AI chat:', err)
    showToast('논문을 불러오지 못했습니다.', 'error')
  }
}

function jumpFromHeatmapToGraphNode(nodeId) {
  if (!nodeId) return
  switchGraphSubView('graph')
  requestAnimationFrame(() => {
    if (!isWorkspacePageVisible('graph') || !researchGraphController?.isMounted()) return
    researchGraphController.resize()
    focusGraphNodeById(nodeId)
  })
}

function rerenderHeatmapPreservingUi(focusSelector = null) {
  if (!libraryHeatmapList || !rgLastHeatmapData) return
  const prevScrollEl = libraryHeatmapList.querySelector('.rg-heatmap-scroll')
  const scrollLeft = prevScrollEl ? prevScrollEl.scrollLeft : 0
  const scrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0
  libraryHeatmapList.innerHTML = renderHeatmapMatrix(rgLastHeatmapData)
  const nextScrollEl = libraryHeatmapList.querySelector('.rg-heatmap-scroll')
  if (nextScrollEl) {
    nextScrollEl.scrollLeft = scrollLeft
    nextScrollEl.scrollTop = scrollTop
  }
  if (focusSelector) {
    libraryHeatmapList.querySelector(focusSelector)?.focus({ preventScroll: true })
  }
}

function renderHeatmapMatrix(rawData) {
  const rawConcepts = Array.isArray(rawData?.concepts) ? rawData.concepts : []
  const rawPaperIds = new Set((rawData?.papers || []).map(p => p.doc_id))
  for (const id of [...rgHeatmapCompareDocIds]) {
    if (!rawPaperIds.has(id)) rgHeatmapCompareDocIds.delete(id)
  }

  const axisCounts = { all: rawConcepts.length, domain: 0, method: 0 }
  for (const c of rawConcepts) {
    const ax = classifyHeatmapConceptAxis(c)
    if (ax === 'domain') axisCounts.domain += 1
    else if (ax === 'method') axisCounts.method += 1
  }
  if (rgHeatmapAxisFilter !== 'all' && axisCounts[rgHeatmapAxisFilter] === 0) {
    rgHeatmapAxisFilter = 'all'
  }

  const visibleRawConcepts = rgHeatmapAxisFilter === 'all'
    ? rawConcepts
    : rawConcepts.filter(c => classifyHeatmapConceptAxis(c) === rgHeatmapAxisFilter)

  if (
    rgHeatmapSortMode === 'concept' &&
    !visibleRawConcepts.some(c => String(c.concept_id) === String(rgHeatmapSortConceptId))
  ) {
    rgHeatmapSortMode = 'default'
    rgHeatmapSortConceptId = null
  }
  const data = sortHeatmapMatrix(rawData, {
    sortMode: rgHeatmapSortMode,
    sortConceptId: rgHeatmapSortConceptId,
    axisFilter: rgHeatmapAxisFilter,
  })
  const { concepts, papers, cells } = data
  const cellByKey = {}
  for (const c of cells) cellByKey[`${c.doc_id}:${c.concept_id}`] = c

  const activeConceptObj = rgHeatmapSortMode === 'concept' && rgHeatmapSortConceptId != null
    ? concepts.find(c => String(c.concept_id) === String(rgHeatmapSortConceptId))
    : null

  const headerCells = concepts.map(c => {
    const isSorted = activeConceptObj && String(activeConceptObj.concept_id) === String(c.concept_id)
    const axis = classifyHeatmapConceptAxis(c)
    const axisDot = (axis === 'domain' || axis === 'method')
      ? `<i class="rg-heatmap-axis-dot is-${axis}" aria-hidden="true"></i>`
      : ''
    const tip = t('common:researchGraph.heatmap.sortByConceptTooltip', { concept: c.name })
    return `<th class="rg-heatmap-col-head${isSorted ? ' is-sorted' : ''}" title="${escapeHtml(tip)}" aria-sort="${isSorted ? 'descending' : 'none'}"><button type="button" class="rg-heatmap-col-btn" data-sort-concept-id="${escapeHtml(String(c.concept_id))}" aria-label="${escapeHtml(tip)}"><span>${escapeHtml(c.name)}</span>${axisDot}</button></th>`
  }).join('')

  const bodyRows = papers.map(p => {
    const rowCells = concepts.map(c => {
      const cell = cellByKey[`${p.doc_id}:${c.concept_id}`]
      const val = cell ? Number(cell.score || 0) : 0
      const pct = Math.round(val * 100)
      const isZero = val < 0.05
      const isDark = val >= 0.55
      const hasQuestions = Boolean(cell && Number(cell.question_count || 0) > 0)
      const isPresent = Boolean(cell && cell.present)
      const isSortedCol = activeConceptObj && String(activeConceptObj.concept_id) === String(c.concept_id)
      const isSelectedCell =
        rgHeatmapSelectedCell &&
        rgHeatmapSelectedCell.docId === p.doc_id &&
        String(rgHeatmapSelectedCell.conceptId) === String(c.concept_id)
      const detail = cell
        ? t('common:researchGraph.heatmap.cellDetail', {
            paper: p.title,
            concept: c.name,
            score: val.toFixed(2),
            presence: cell.present
              ? t('common:researchGraph.heatmap.presencePresent')
              : t('common:researchGraph.heatmap.presenceAbsent'),
            questions: cell.question_count || 0,
          })
        : t('common:researchGraph.heatmap.cellNoRelation', { paper: p.title, concept: c.name })
      const classes = [
        'rg-heatmap-cell',
        isZero ? 'rg-heatmap-cell-zero' : '',
        isDark ? 'rg-heatmap-cell-dark' : '',
        isPresent ? 'rg-heatmap-cell-present' : '',
        isSortedCol ? 'is-sorted-col' : '',
        isSelectedCell ? 'is-selected-cell' : '',
      ].filter(Boolean).join(' ')
      const cellText = isZero ? '<span class="rg-heatmap-zero-mark">·</span>' : val.toFixed(2)
      const qDot = hasQuestions ? '<span class="rg-heatmap-qdot" aria-hidden="true"></span>' : ''
      return `<td class="${classes}" data-hm-cell-doc="${escapeHtml(p.doc_id)}" data-hm-cell-concept="${escapeHtml(String(c.concept_id))}" tabindex="0" role="button" aria-pressed="${isSelectedCell}" style="background:color-mix(in srgb, var(--control-accent) ${pct}%, var(--bg-elevated))" title="${escapeHtml(detail)}" aria-label="${escapeHtml(detail)}">${cellText}${qDot}</td>`
    }).join('')

    const domainLabel = String(p.domain || p.domains?.[0] || '').trim()
    const methodLabel = String(p.method || p.methods?.[0] || '').trim()
    const domainAll = (Array.isArray(p.domains) && p.domains.length ? p.domains : (domainLabel ? [domainLabel] : [])).join(', ')
    const methodAll = (Array.isArray(p.methods) && p.methods.length ? p.methods : (methodLabel ? [methodLabel] : [])).join(', ')
    const rowTitleParts = [p.title]
    if (domainAll) rowTitleParts.push(t('common:researchGraph.heatmap.axisDomainBadgeTitle', { label: domainAll }))
    if (methodAll) rowTitleParts.push(t('common:researchGraph.heatmap.axisMethodBadgeTitle', { label: methodAll }))
    const axisBadgesHtml = (domainLabel || methodLabel)
      ? `<div class="rg-heatmap-row-axes">${
          domainLabel
            ? `<span class="rg-heatmap-axis-pill is-domain" title="${escapeHtml(t('common:researchGraph.heatmap.axisDomainBadgeTitle', { label: domainAll }))}">${escapeHtml(truncateForList(domainLabel, 18))}</span>`
            : ''
        }${
          methodLabel
            ? `<span class="rg-heatmap-axis-pill is-method" title="${escapeHtml(t('common:researchGraph.heatmap.axisMethodBadgeTitle', { label: methodAll }))}">${escapeHtml(truncateForList(methodLabel, 18))}</span>`
            : ''
        }</div>`
      : (p.category ? `<span class="rg-heatmap-row-tag">${escapeHtml(p.category)}</span>` : '')

    return `
      <tr>
        <th class="rg-heatmap-row-head" data-doc-id="${escapeHtml(p.doc_id)}" title="${escapeHtml(rowTitleParts.join(' · '))}">
          <span class="rg-heatmap-row-title">${escapeHtml(truncateForList(p.title, 28))}</span>
          ${axisBadgesHtml}
        </th>
        ${rowCells}
      </tr>
    `
  }).join('')

  let cellInspectorHtml = ''
  if (rgHeatmapSelectedCell) {
    const selPaper = papers.find(p => p.doc_id === rgHeatmapSelectedCell.docId)
    const selConcept = concepts.find(c => String(c.concept_id) === String(rgHeatmapSelectedCell.conceptId))
    if (selPaper && selConcept) {
      const selCell = cellByKey[`${selPaper.doc_id}:${selConcept.concept_id}`]
      const selScore = selCell ? Number(selCell.score || 0).toFixed(2) : '0.00'
      const selDetail = selCell
        ? t('common:researchGraph.heatmap.cellDetail', {
            paper: selPaper.title,
            concept: selConcept.name,
            score: selScore,
            presence: selCell.present
              ? t('common:researchGraph.heatmap.presencePresent')
              : t('common:researchGraph.heatmap.presenceAbsent'),
            questions: selCell.question_count || 0,
          })
        : t('common:researchGraph.heatmap.cellNoRelation', { paper: selPaper.title, concept: selConcept.name })
      const selDomain = String(selPaper.domain || selPaper.domains?.[0] || '').trim()
      const selMethod = String(selPaper.method || selPaper.methods?.[0] || '').trim()
      const selAxesHtml = (selDomain || selMethod)
        ? `<div class="rg-heatmap-row-axes">${
            selDomain ? `<span class="rg-heatmap-axis-pill is-domain">${escapeHtml(selDomain)}</span>` : ''
          }${
            selMethod ? `<span class="rg-heatmap-axis-pill is-method">${escapeHtml(selMethod)}</span>` : ''
          }</div>`
        : ''
      cellInspectorHtml = `
        <div class="rg-heatmap-cell-inspector" aria-label="${escapeHtml(t('common:researchGraph.heatmap.cellInspectorTitle'))}">
          <div class="rg-heatmap-cell-inspector-info">
            <span class="rg-heatmap-cell-inspector-title">${escapeHtml(selPaper.title)} · ${escapeHtml(selConcept.name)}</span>
            ${selAxesHtml}
            <span class="rg-heatmap-cell-inspector-meta">${escapeHtml(selDetail)}</span>
          </div>
          <div class="rg-heatmap-cell-inspector-actions">
            <button type="button" class="rg-heatmap-mini-btn" data-doc-id="${escapeHtml(selPaper.doc_id)}">${icon('externalLink', 12)}<span>논문 열기</span></button>
            <button type="button" class="rg-heatmap-mini-btn" data-hm-open-chat="${escapeHtml(selPaper.doc_id)}">${icon('messageCircle', 12)}<span>${escapeHtml(t('common:researchGraph.actions.aiChat'))}</span></button>
            <button type="button" class="rg-heatmap-mini-btn" data-hm-graph-node="concept:${escapeHtml(String(selConcept.concept_id))}">${icon('network', 12)}<span>${escapeHtml(t('common:researchGraph.heatmap.openInGraph'))}</span></button>
          </div>
        </div>
      `
    }
  }

  const compareCount = rgHeatmapCompareDocIds.size
  const canCompare = compareCount >= COMPARE_MIN_DOCS && compareCount <= COMPARE_MAX_DOCS

  const axisFilterHtml = `
    <div class="rg-heatmap-axis-filter" role="group" aria-label="${escapeHtml(t('common:researchGraph.heatmap.axisFilterLabel'))}">
      <button type="button" class="rg-heatmap-axis-btn${rgHeatmapAxisFilter === 'all' ? ' is-active' : ''}" data-hm-axis-filter="all" aria-pressed="${rgHeatmapAxisFilter === 'all'}">${escapeHtml(t('common:researchGraph.heatmap.axisAll', { count: axisCounts.all }))}</button>
      <button type="button" class="rg-heatmap-axis-btn is-domain${rgHeatmapAxisFilter === 'domain' ? ' is-active' : ''}" data-hm-axis-filter="domain" aria-pressed="${rgHeatmapAxisFilter === 'domain'}"${axisCounts.domain === 0 ? ' disabled' : ''}><i class="rg-heatmap-axis-dot is-domain" aria-hidden="true"></i><span>${escapeHtml(t('common:researchGraph.heatmap.axisDomain', { count: axisCounts.domain }))}</span></button>
      <button type="button" class="rg-heatmap-axis-btn is-method${rgHeatmapAxisFilter === 'method' ? ' is-active' : ''}" data-hm-axis-filter="method" aria-pressed="${rgHeatmapAxisFilter === 'method'}"${axisCounts.method === 0 ? ' disabled' : ''}><i class="rg-heatmap-axis-dot is-method" aria-hidden="true"></i><span>${escapeHtml(t('common:researchGraph.heatmap.axisMethod', { count: axisCounts.method }))}</span></button>
    </div>
  `

  return `
    <div class="rg-heatmap">
      <div class="rg-heatmap-toolbar">
        <div class="rg-heatmap-heading">
          <h4>개념 히트맵</h4>
          <p>선택된 논문의 본문을 AI가 읽고, 각 개념을 얼마나 깊이 다루는지 0~1 관련도로 채점한 값입니다.</p>
        </div>
        <div class="rg-heatmap-toolbar-actions">
          ${axisFilterHtml}
          ${activeConceptObj ? `
            <span class="rg-heatmap-active-sort">
              <span>${escapeHtml(t('common:researchGraph.heatmap.sortedByConcept', { concept: activeConceptObj.name }))}</span>
              <button type="button" class="rg-heatmap-sort-reset" id="rg-heatmap-sort-reset-btn">${escapeHtml(t('common:researchGraph.heatmap.resetSort'))}</button>
            </span>
          ` : ''}
          <label class="rg-heatmap-sort-wrap">
            <span>${escapeHtml(t('common:researchGraph.heatmap.sortLabel'))}</span>
            <select id="rg-heatmap-sort-select" class="rg-filter-select rg-heatmap-sort-select">
              ${activeConceptObj ? `<option value="concept" selected hidden>${escapeHtml(t('common:researchGraph.heatmap.sortCustomOption', { concept: activeConceptObj.name }))}</option>` : ''}
              <option value="default"${rgHeatmapSortMode === 'default' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.heatmap.sortDefault'))}</option>
              <option value="cluster"${rgHeatmapSortMode === 'cluster' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.heatmap.sortCluster'))}</option>
              <option value="domain"${rgHeatmapSortMode === 'domain' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.heatmap.sortDomain'))}</option>
              <option value="method"${rgHeatmapSortMode === 'method' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.heatmap.sortMethod'))}</option>
            </select>
          </label>
          <button type="button" id="rg-heatmap-refresh-btn" class="rg-refresh-btn">${icon('refreshCw', 13)}<span>다시 계산</span></button>
        </div>
      </div>
      <div class="rg-heatmap-body">
        <div class="rg-heatmap-main">
          <div class="rg-heatmap-legend-row">
            <div class="rg-heatmap-legend">
              <span>낮음</span>
              <div class="rg-heatmap-legend-bar"></div>
              <span>높음</span>
            </div>
            <div class="rg-heatmap-legend-markers">
              <span class="rg-heatmap-legend-marker"><span class="rg-heatmap-legend-dot" aria-hidden="true"></span>${escapeHtml(t('common:researchGraph.heatmap.questionDotLegend'))}</span>
              <span class="rg-heatmap-legend-marker"><span class="rg-heatmap-legend-ring" aria-hidden="true"></span>${escapeHtml(t('common:researchGraph.heatmap.presentLegend'))}</span>
            </div>
          </div>
          <div class="rg-heatmap-scroll">
            <table class="rg-heatmap-table">
              <thead><tr><th class="rg-heatmap-corner"></th>${headerCells}</tr></thead>
              <tbody>${bodyRows}</tbody>
            </table>
          </div>
          ${cellInspectorHtml}
          <p class="rg-heatmap-caption">${escapeHtml(t('common:researchGraph.heatmap.caption', { papers: papers.length, concepts: concepts.length }))}</p>
        </div>
        <div class="rg-heatmap-side">
          <h4>${escapeHtml(t('common:researchGraph.heatmap.shownConcepts', { count: concepts.length }))}</h4>
          <div class="rg-heatmap-concept-chips">
            ${concepts.map(c => {
              const ax = classifyHeatmapConceptAxis(c)
              const dot = (ax === 'domain' || ax === 'method')
                ? `<i class="rg-heatmap-axis-dot is-${ax}" aria-hidden="true"></i>`
                : ''
              return `<button type="button" class="rg-heatmap-chip${ax === 'domain' || ax === 'method' ? ` is-${ax}` : ''}" data-hm-graph-node="concept:${escapeHtml(String(c.concept_id))}" title="${escapeHtml(t('common:researchGraph.heatmap.openInGraph'))}: ${escapeHtml(c.name)}">${dot}<span>${escapeHtml(c.name)}</span></button>`
            }).join('')}
          </div>
          <h4>${escapeHtml(t('common:researchGraph.heatmap.shownPapers', { count: papers.length }))}</h4>
          <ul class="rg-heatmap-paper-list">
            ${papers.map(p => `
              <li class="rg-heatmap-paper-row">
                <input type="checkbox" class="rg-heatmap-paper-check" data-hm-compare-doc="${escapeHtml(p.doc_id)}" aria-label="${escapeHtml(t('common:researchGraph.heatmap.selectForCompare'))}: ${escapeHtml(p.title)}"${rgHeatmapCompareDocIds.has(p.doc_id) ? ' checked' : ''}>
                <button type="button" class="rg-heatmap-paper-open-btn" data-doc-id="${escapeHtml(p.doc_id)}" title="${escapeHtml(p.title)}">${escapeHtml(truncateForList(p.title, 36))}</button>
              </li>
            `).join('')}
          </ul>
          ${compareCount > 0 ? `
            <button type="button" id="rg-heatmap-compare-btn" class="rg-detail-primary-btn rg-heatmap-compare-btn"${canCompare ? '' : ' disabled'}>${icon('compare', 13)}<span>${escapeHtml(t('common:researchGraph.heatmap.compareSelected', { count: compareCount }))}</span></button>
          ` : ''}
        </div>
      </div>
    </div>
  `
}

// force=true는 "다시 계산" 버튼용 - 서버 캐시(하루 단위)를 무시하고 LLM을
// 다시 호출하므로, 첫 로드보다 오래 걸릴 수 있다는 걸 로딩 문구로 알려준다.
async function renderLibraryHeatmapView(force = false) {
  if (!libraryHeatmapList) return
  libraryHeatmapList.innerHTML = force
    ? '<div class="lib-empty"><p>AI가 논문을 다시 읽고 채점하는 중입니다… (다소 시간이 걸릴 수 있어요)</p></div>'
    : '<div class="lib-empty"><p>불러오는 중…</p></div>'
  try {
    const data = await fetchLibraryHeatmapMatrix({ force })
    if (!isWorkspacePageVisible('graph')) return
    if (!data.concepts?.length || !data.papers?.length) {
      rgLastHeatmapData = null
      rgHeatmapAxisFilter = 'all'
      rgHeatmapSelectedCell = null
      rgHeatmapCompareDocIds.clear()
      libraryHeatmapList.innerHTML = '<div class="lib-empty"><p>아직 히트맵을 그릴 만큼 개념/논문 데이터가 쌓이지 않았습니다.</p></div>'
      return
    }
    rgLastHeatmapData = data
    libraryHeatmapList.innerHTML = renderHeatmapMatrix(data)
  } catch (err) {
    console.error('개념 히트맵 로드 실패:', err)
    libraryHeatmapList.innerHTML = `<div class="lib-empty" role="alert">${icon('alertTriangle', 24, 'aria-hidden="true"')}<p>히트맵을 불러오지 못했습니다</p></div>`
  }
}

// "다시 계산" 버튼, 열 정렬 클릭, 셀 인스펙터, 개념 칩 점프, 비교 선택은 매번
// innerHTML로 새로 그려지는 요소라 컨테이너에 위임 리스너를 한 번만 건다.
if (libraryHeatmapList) {
  libraryHeatmapList.addEventListener('change', (event) => {
    const selectEl = event.target.closest('#rg-heatmap-sort-select')
    if (selectEl && rgLastHeatmapData) {
      rgHeatmapSortMode = selectEl.value || 'default'
      rgHeatmapSortConceptId = null
      rerenderHeatmapPreservingUi('#rg-heatmap-sort-select')
      return
    }
    const checkEl = event.target.closest('[data-hm-compare-doc]')
    if (checkEl && rgLastHeatmapData) {
      const docId = checkEl.dataset.hmCompareDoc
      if (checkEl.checked) {
        if (rgHeatmapCompareDocIds.size >= COMPARE_MAX_DOCS) {
          checkEl.checked = false
          showToast(t('common:researchGraph.selection.hint'), 'info')
          return
        }
        rgHeatmapCompareDocIds.add(docId)
      } else {
        rgHeatmapCompareDocIds.delete(docId)
      }
      rerenderHeatmapPreservingUi(`[data-hm-compare-doc="${CSS.escape(docId)}"]`)
    }
  })
  libraryHeatmapList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const cellEl = event.target.closest('[data-hm-cell-doc]')
    if (!cellEl) return
    event.preventDefault()
    cellEl.click()
  })
  libraryHeatmapList.addEventListener('click', async (event) => {
    if (event.target.closest('#rg-heatmap-refresh-btn')) {
      renderLibraryHeatmapView(true)
      return
    }
    if (event.target.closest('#rg-heatmap-sort-reset-btn')) {
      rgHeatmapSortMode = 'default'
      rgHeatmapSortConceptId = null
      rerenderHeatmapPreservingUi('#rg-heatmap-sort-select')
      return
    }
    const axisBtn = event.target.closest('[data-hm-axis-filter]')
    if (axisBtn && rgLastHeatmapData) {
      const nextAxis = axisBtn.dataset.hmAxisFilter || 'all'
      if (nextAxis !== rgHeatmapAxisFilter) {
        rgHeatmapAxisFilter = nextAxis
        rerenderHeatmapPreservingUi(`[data-hm-axis-filter="${CSS.escape(nextAxis)}"]`)
      }
      return
    }
    if (event.target.closest('#rg-heatmap-compare-btn')) {
      await launchCompareByDocIds([...rgHeatmapCompareDocIds])
      return
    }
    const graphJumpBtn = event.target.closest('[data-hm-graph-node]')
    if (graphJumpBtn) {
      jumpFromHeatmapToGraphNode(graphJumpBtn.dataset.hmGraphNode)
      return
    }
    const chatBtn = event.target.closest('[data-hm-open-chat]')
    if (chatBtn) {
      await openGraphPaperChat(chatBtn.dataset.hmOpenChat)
      return
    }
    const sortColBtn = event.target.closest('[data-sort-concept-id]')
    if (sortColBtn && rgLastHeatmapData) {
      const cid = sortColBtn.dataset.sortConceptId
      if (rgHeatmapSortMode === 'concept' && String(rgHeatmapSortConceptId) === String(cid)) {
        rgHeatmapSortMode = 'default'
        rgHeatmapSortConceptId = null
      } else {
        rgHeatmapSortMode = 'concept'
        rgHeatmapSortConceptId = cid
      }
      rerenderHeatmapPreservingUi(`[data-sort-concept-id="${CSS.escape(cid)}"]`)
      return
    }
    const cellEl = event.target.closest('[data-hm-cell-doc]')
    if (cellEl && rgLastHeatmapData) {
      const docId = cellEl.dataset.hmCellDoc
      const conceptId = cellEl.dataset.hmCellConcept
      if (
        rgHeatmapSelectedCell &&
        rgHeatmapSelectedCell.docId === docId &&
        String(rgHeatmapSelectedCell.conceptId) === String(conceptId)
      ) {
        rgHeatmapSelectedCell = null
      } else {
        rgHeatmapSelectedCell = { docId, conceptId }
      }
      rerenderHeatmapPreservingUi(`[data-hm-cell-doc="${CSS.escape(docId)}"][data-hm-cell-concept="${CSS.escape(conceptId)}"]`)
      return
    }
    const target = event.target.closest('[data-doc-id]')
    const docId = target?.dataset.docId
    if (!docId) return
    try {
      const doc = await fetchLibraryDoc(docId)
      await openFromLibrary(doc)
    } catch (err) {
      console.error('히트맵에서 논문 열기 실패:', err)
      showToast('논문을 불러오지 못했습니다.', 'error')
    }
  })
}

// ============================================================
// Research Graph Controller — Obsidian 스타일 풀캔버스 실시간 탄성 물리 뷰어.
// ============================================================
researchGraphController = createResearchGraphController({
  $,
  escapeHtml,
  renderBoldText,
  truncateForList,
  bindSlidingIndicator,
  enableAutoAnimate,
  isMinimalUi,
  isWorkspacePageVisible,
  getFavoriteIds,
  isFavoriteDoc,
  toggleFavoriteDoc,
  loadMemos,
  loadAnnotations,
  getTranslationOptions,
  adaptiveBriefingSummary,
  showToast,
  openFromLibrary,
  openLibraryDetailPanel,
  openAnnotationTarget,
  openGraphPaperChat,
  openGraphAiPanel,
  launchCompareByDocIds,
  openWhiteboardForSeed: docId => {
    researchGraphController?.exitFullscreenIfActive()
    const hash = `#whiteboard?seed=${encodeURIComponent(docId)}`
    if (tabWorkspace) tabWorkspace.route(hash, { push: true })
    else location.hash = hash
  },
  switchGraphSubView,
  onHeatmapLocaleRefresh: () => {
    if (rgLastHeatmapData && libraryHeatmapList && !libraryHeatmapView?.classList.contains('hidden')) {
      libraryHeatmapList.innerHTML = renderHeatmapMatrix(rgLastHeatmapData)
    }
  },
  COMPARE_MIN_DOCS,
  COMPARE_MAX_DOCS,
  onAiContextChange: () => aiPanel?.contextChanged(),
  fetchLibraryGraph,
  fetchLibraryDoc,
  fetchGraphNodeQuestions,
  searchGraphNodes,
  upsertLibraryGraphLink,
  deleteLibraryGraphLink,
  respondLibraryGraphSuggestion,
  resyncLibraryGraph,
  fetchLibraryGaps,
  fetchPrimer,
  fetchReadingRecommendations,
  fetchCachedReadingRecommendations,
  fetchReferenceRanking,
  runReferenceRanking,
  resolveLibraryReference,
  importURL,
  invalidateLibraryGetCache,
  libraryGraphSection,
  libraryGraphView,
  libraryGraphRow,
  libraryGraphCanvas,
  libraryGraphDetailPanel,
  libraryGraphSearchInput,
  libraryGraphPendingBanner,
  libraryGraphViewToggleGraph,
  libraryGraphViewToggleHeatmap,
  libraryHeatmapList,
  libraryRecommendationsBtn,
  libraryRecommendationsList,
})

function stopLibraryGraphPolling() {
  researchGraphController?.stop()
}

function focusGraphNodeById(nodeId, options) {
  researchGraphController?.focusNodeById(nodeId, options)
}

async function renderLibraryGraphTab(options = {}) {
  return researchGraphController?.render(options)
}

// 메모/하이라이트/언더라인 항목을 클릭하면 해당 논문을 열고 해당 페이지로 이동한다.
// Notes 페이지(pages/notesPage.js)와 Library 상세 패널에서 공유해서 쓴다.
async function openAnnotationTarget(doc, pageNum) {
  openDocumentPage(doc.id, pageNum)
}

// The document may live in a tab of its own, so the page travels in the route.
let currentLibraryDocs = []

// ── 라이브러리 화면에서 번역 중인 문서의 진행률을 실시간으로 갱신 ──────────
// 뷰어 화면은 startJobPolling으로 진행률을 폴링하지만, 라이브러리 화면은
// renderLibrary()가 화면 진입/탭 전환 시 한 번만 스냅샷을 불러오기 때문에
// 별도로 라이브러리 화면이 활성 상태인 동안에만 도는 가벼운 폴링이 필요하다.
let libraryPollingTimer = null

function stopLibraryPolling() {
  if (libraryPollingTimer) { clearInterval(libraryPollingTimer); libraryPollingTimer = null }
}

function startLibraryPolling() {
  stopLibraryPolling()
  libraryPollingTimer = setInterval(refreshLibraryProgress, 4000)
}

async function refreshLibraryProgress() {
  if (!libraryScreen.classList.contains('active') || isLibrarySearchActive) return
  const inProgress = currentLibraryDocs.some(doc => (doc.translated_pages?.length || 0) < (doc.total_pages || 1))
  if (!inProgress) return

  const generation = libraryRenderGeneration
  const mode = workspaceModeController.getMode()
  const tab = state.currentLibraryTab
  try {
    const data = state.currentLibraryTab === 'trash'
      ? await fetchLibraryTrash({ ...getTranslationOptions(workspaceModeController.getMode()), documentMode: workspaceModeController.getMode() })
      : await fetchLibrary({ ...getTranslationOptions(workspaceModeController.getMode()), documentMode: workspaceModeController.getMode() })
    if (generation !== libraryRenderGeneration || mode !== workspaceModeController.getMode()
      || tab !== state.currentLibraryTab || isLibrarySearchActive) return
    const freshDocsById = new Map((data.documents || []).map(doc => [doc.id, doc]))

    currentLibraryDocs.forEach((doc, idx) => {
      const freshDoc = freshDocsById.get(doc.id)
      if (!freshDoc) return
      const oldTranslated = doc.translated_pages?.length || 0
      const newTranslated = freshDoc.translated_pages?.length || 0
      if (oldTranslated === newTranslated) return
      currentLibraryDocs[idx] = freshDoc
      const container = libraryGrid.querySelector(`:scope > [data-id="${freshDoc.id}"]`)
      if (container) updateDocItemProgress(container, freshDoc)
    })
  } catch (err) {
    console.error(err)
  }
}

// 카드 전체를 다시 그리지 않고 진행률 바/텍스트만 갱신 (카드/리스트 뷰 공용)
function updateDocItemProgress(container, doc) {
  const slot = container.querySelector('.doc-list-progress-slot')
  if (slot) slot.innerHTML = prepareDocItemHtml(doc).progressHtml
}

function renderLibraryUserTagFilters(docs) {
  if (!libraryUserTagFilters) return []
  const available = collectUserTagFilters(docs)
  if (activeUserTagFilter && !available.some(item => item.value.toLowerCase() === activeUserTagFilter.toLowerCase())) {
    activeUserTagFilter = null
  }
  return renderUserTagFilterChips(libraryUserTagFilters, {
    docs,
    activeUserTag: activeUserTagFilter,
    t,
    onToggleTag: (nextTag) => {
      const same = Boolean(nextTag && activeUserTagFilter && nextTag.toLowerCase() === activeUserTagFilter.toLowerCase())
      activeUserTagFilter = same ? null : (nextTag || null)
      filterLibraryCards(currentLibraryDocs)
    },
  })
}

function filterLibraryCards(docs, { animateFlip = true } = {}) {
  const render = () => {
    const category = isMinimalUi() ? 'ALL' : activeCategoryFilter
    const userTag = isMinimalUi() ? null : activeUserTagFilter
    const status = isMinimalUi() ? 'all' : activeStatusFilter
    // The numbers on the status tabs count every folder, so their lists do too.
    const hasGlobalFilter = category !== 'ALL' || Boolean(userTag)
      || (state.currentLibraryTab !== 'trash' && status !== 'all')
    currentLibraryDocs = docs
    libraryGrid.innerHTML = ''
    libraryGrid.classList.toggle('list-view', !isMinimalUi() && libraryViewMode === 'list')

    libraryGrid.classList.toggle('compact-view', !isMinimalUi() && libraryViewMode === 'compact')
    // Update filter buttons active class
    document.querySelectorAll('.category-filter-btn:not(.user-tag-filter-btn)').forEach(btn => {
      const isActive = btn.dataset.category === category
      btn.classList.toggle('active', isActive)
      btn.setAttribute('aria-pressed', String(isActive))
    })
    document.querySelectorAll('.user-tag-filter-btn').forEach(btn => {
      const isActive = Boolean(userTag && btn.dataset.userTag?.toLowerCase() === userTag.toLowerCase())
      btn.classList.toggle('active', isActive)
      btn.setAttribute('aria-pressed', String(isActive))
    })
    $('library-breadcrumb')?.classList.toggle('global-filter-active', hasGlobalFilter)

    // 카테고리/사용자 태그 칩은 폴더 경계를 무시한 전역 필터다. 필터가 없을 때만 현재 폴더를 적용한다.
    let filteredDocs = state.currentLibraryTab === 'trash' || hasGlobalFilter
      ? docs
      : docs.filter(doc => (doc.folder_id || null) === activeLibraryFolderId)

    if (category.startsWith('type:')) {
      const selectedType = category.slice(5)
      filteredDocs = filteredDocs.filter(doc => (doc.document_type || 'other') === selectedType)
    } else if (category !== 'ALL') {
      filteredDocs = filteredDocs.filter(doc => (doc.metadata?.categories || []).includes(category))
    }

    if (userTag) {
      filteredDocs = filteredDocs.filter(doc => docMatchesUserTag(doc, userTag))
    }

    // 상태 필터(전체/읽지 않음/읽는 중/완료/즐겨찾기) 적용 - 휴지통 탭에는 없는 개념이라 건너뛴다.
    if (state.currentLibraryTab !== 'trash' && status !== 'all') {
      const favIds = getFavoriteIds()
      filteredDocs = filteredDocs.filter(doc => (
        status === 'favorites' ? favIds.has(doc.id) : getLibraryDocStatus(doc) === status
      ))
    }

    filteredDocs = sortLibraryDocs(filteredDocs)

    const childFolders = state.currentLibraryTab === 'trash' || hasGlobalFilter
      ? []
      : libraryFolders.filter(folder => (folder.parent_id || null) === activeLibraryFolderId)
    if (filteredDocs.length === 0 && childFolders.length === 0) {
      const variant = state.currentLibraryTab === 'trash'
        ? 'trash'
        : (status !== 'all' ? status : (docs.length > 0 ? 'filtered' : 'library'))
      libraryGrid.appendChild(createEmptyState(variant)); return
    }

    if (childFolders.length > 0) {
      const folderShelf = document.createElement('div')
      folderShelf.className = 'library-folder-shelf'
      childFolders.forEach(folder => folderShelf.appendChild(createFolderCard(folder)))
      libraryGrid.appendChild(folderShelf)
    }
    const createItem = !isMinimalUi() && libraryViewMode === 'list' ? createDocListRow : createDocCard
    filteredDocs.forEach(doc => libraryGrid.appendChild(createItem(doc)))
  }
  const run = () => {
    keepLibraryFocus(render)
    document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))  // the panel's "N on screen" chip
  }
  if (!animateFlip || !libraryGrid) return run()
  return flipKeyedRebuild(libraryGrid, run, { itemSelector: '.doc-card[data-id], .doc-list-row[data-id]' })
}

// ── 라이브러리 전체 검색 (파일명/제목/카테고리 + 번역된 본문 텍스트) ──────
let isLibrarySearchActive = false
let librarySearchDebounceTimer = null
let librarySearchGeneration = 0

function cancelLibrarySearch() {
  clearTimeout(librarySearchDebounceTimer)
  librarySearchDebounceTimer = null
  librarySearchGeneration++
}

function renderLibrarySearchResults(docs, query) {
  libraryGrid.innerHTML = ''
  libraryGrid.classList.toggle('list-view', !isMinimalUi() && libraryViewMode === 'list')
  libraryGrid.classList.toggle('compact-view', !isMinimalUi() && libraryViewMode === 'compact')

  if (docs.length === 0) {
    const el = document.createElement('div')
    el.className = 'lib-empty'
    const subtitle = workspaceModeController.getMode() === 'general'
      ? '문서 제목, 파일명, 번역된 본문 내용을 검색합니다'
      : '논문 제목, 파일명, 번역된 본문 내용을 검색합니다'
    el.innerHTML = `<div class="lib-empty-icon" aria-hidden="true">${icon('search', 20)}</div>
      <p class="lib-empty-title">${escapeHtml(t('library:search.noResults', { query }))}</p>
      <p class="lib-empty-desc">${subtitle}</p>`
    libraryGrid.appendChild(el)
  } else {
    const createItem = !isMinimalUi() && libraryViewMode === 'list' ? createDocListRow : createDocCard
    docs.forEach(doc => libraryGrid.appendChild(createItem(doc)))
  }

  if (librarySearchStatus) {
    librarySearchStatus.textContent = t('library:search.resultCount', { query, count: docs.length })
    librarySearchStatus.classList.remove('hidden')
  }
  document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))
}

async function runLibrarySearch(query, generation) {
  const mode = workspaceModeController.getMode()
  const tab = state.currentLibraryTab
  const isCurrent = () => generation === librarySearchGeneration && isLibrarySearchActive
    && librarySearchInput.value.trim() === query
    && mode === workspaceModeController.getMode() && tab === state.currentLibraryTab
  try {
    const res = await searchLibrary(query, mode)
    // 디바운스 중 사용자가 입력을 더 바꿨을 수 있으므로, 지금 입력값과 다르면 버린다
    if (!isCurrent()) return
    keepLibraryFocus(() => renderLibrarySearchResults(res.documents || [], query))
  } catch (err) {
    if (!isCurrent()) return
    console.error(err)
    if (librarySearchStatus) {
      librarySearchStatus.textContent = '검색 중 오류가 발생했습니다.'
      librarySearchStatus.classList.remove('hidden')
    }
  }
}

function exitLibrarySearch() {
  cancelLibrarySearch()
  isLibrarySearchActive = false
  if (librarySearchStatus) librarySearchStatus.classList.add('hidden')
  if (libraryFilterRow) libraryFilterRow.style.display = 'flex'
  filterLibraryCards(currentLibraryDocs)
}

if (librarySearchInput) {
  librarySearchInput.addEventListener('keydown', event => {
    if (event.key === 'Escape' && librarySearchInput.value) {
      event.preventDefault()
      event.stopPropagation()
      librarySearchInput.value = ''
      librarySearchClearBtn?.classList.add('hidden')
      exitLibrarySearch()
    }
  })
  librarySearchInput.addEventListener('input', () => {
    const query = librarySearchInput.value.trim()
    if (librarySearchClearBtn) librarySearchClearBtn.classList.toggle('hidden', !query)
    cancelLibrarySearch()
    const generation = librarySearchGeneration

    if (!query) {
      if (isLibrarySearchActive) exitLibrarySearch()
      return
    }
    librarySearchDebounceTimer = setTimeout(() => {
      if (generation !== librarySearchGeneration || librarySearchInput.value.trim() !== query) return
      librarySearchDebounceTimer = null
      isLibrarySearchActive = true
      if (libraryFilterRow) libraryFilterRow.style.display = 'none'
      runLibrarySearch(query, generation)
    }, 300)
  })
}

if (librarySearchClearBtn) {
  librarySearchClearBtn.addEventListener('click', () => {
    librarySearchInput.value = ''
    librarySearchClearBtn.classList.add('hidden')
    exitLibrarySearch()
    librarySearchInput.focus()
  })
}

// variant: 'library'(보관함 전체가 비어 있음) | 'trash'(휴지통이 비어 있음) |
// 'unread' | 'reading' | 'finished' | 'favorites'(해당 상태 탭에 걸리는 문서가 없음) |
// 'filtered'(태그 필터 결과가 없음). 과거 boolean(isHistory) 시그니처와의 호환을 위해
// true도 'finished'로 취급한다.
const LIBRARY_EMPTY_STATE_VARIANTS = {
  trash:     { iconName: 'trash2',   title: '휴지통이 비어 있습니다', desc: '삭제한 논문이 여기에 표시됩니다' },
  unread:    { iconName: 'bookOpen', title: '읽지 않은 논문이 없습니다', desc: '모든 논문을 확인했네요' },
  reading:   { iconName: 'bookOpen', title: '읽는 중인 논문이 없습니다', desc: '번역이 진행 중인 논문이 여기에 표시됩니다' },
  finished:  { iconName: 'bookOpen', title: '읽은 논문이 없습니다', desc: '보관함에서 논문의 체크 아이콘을 눌러 읽음 처리해 보세요' },
  favorites: { iconName: 'star',     title: '즐겨찾기한 논문이 없습니다', desc: '카드의 별표 아이콘을 눌러 즐겨찾기에 추가해 보세요' },
  filtered:  { iconName: 'tag',      title: '조건에 맞는 논문이 없습니다', desc: '다른 필터를 선택해 보세요' },
  library:   { iconName: 'book',     title: '보관함에 저장된 논문이 없습니다', desc: '새 논문을 추가하거나 PDF를 업로드해 보세요' },
}
function createEmptyState(variant = 'library') {
  if (variant === true) variant = 'finished'
  if (variant === false) variant = 'library'
  const isLibraryDropzone = variant === 'library'
  const el = document.createElement('div')
  el.className = isLibraryDropzone ? 'lib-empty lib-empty-dropzone' : 'lib-empty'
  const c = LIBRARY_EMPTY_STATE_VARIANTS[variant] || LIBRARY_EMPTY_STATE_VARIANTS.library
  const emptyIconName = isLibraryDropzone ? 'upload' : c.iconName
  el.innerHTML = `<div class="lib-empty-icon" aria-hidden="true">${icon(emptyIconName, 20)}</div>
    <p class="lib-empty-title">${documentUiCopy(c.title, workspaceModeController.getMode())}</p>
    <p class="lib-empty-desc">${documentUiCopy(c.desc, workspaceModeController.getMode())}</p>`
  if (isLibraryDropzone) {
    const actionsWrap = document.createElement('div')
    actionsWrap.className = 'lib-empty-actions'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'status-action lib-empty-primary-btn'
    button.textContent = t('common:status.upload')
    button.addEventListener('click', () => fileInput.click())
    actionsWrap.append(button)
    const hint = document.createElement('p')
    hint.className = 'lib-empty-hint'
    hint.textContent = t('library:emptyDropHint')
    el.append(actionsWrap, hint)
    el.addEventListener('dragenter', e => { e.preventDefault(); el.classList.add('is-dragover') })
    el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('is-dragover') })
    el.addEventListener('dragleave', e => { if (!el.contains(e.relatedTarget)) el.classList.remove('is-dragover') })
    el.addEventListener('drop', () => el.classList.remove('is-dragover'))
  }
  return el
}


// created_at이 없거나 잘못된 문서는 'Invalid Date' 대신 대시를 보여준다.
function formatDocAddedDate(value) {
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? formatDate(date, { year: 'numeric', month: 'short', day: 'numeric' }) : '—'
}

// 카드/리스트 뷰 공용: 문서 데이터로부터 두 뷰가 함께 쓰는 마크업 조각을 미리 계산한다.
function prepareDocItemHtml(doc) {
  const pct = getLibraryReadProgress(doc)
  const isDone = doc.metadata?.read === true || pct >= 100
  const date = formatDocAddedDate(doc.created_at)

  const categories = doc.metadata?.categories || []
  const userTagsHtml = buildCardUserTagsHtml(doc, { maxShown: 2, escapeHtml, t })
  let tagsHtml = ''
  if (categories.length > 0 || userTagsHtml) {
    const shownCategories = categories.slice(0, 2)
    const hiddenCategoryCount = categories.length - shownCategories.length
    tagsHtml = `<div class="doc-card-tags">` +
      shownCategories.map(cat => `<span class="doc-card-tag" title="${escapeHtml(cat)}">${escapeHtml(cat)}</span>`).join('') +
      (hiddenCategoryCount > 0 ? `<span class="doc-card-tag doc-card-tag-count" title="${escapeHtml(t('library:tags.moreCount', { count: hiddenCategoryCount }))}">+${hiddenCategoryCount}</span>` : '') +
      userTagsHtml +
      `</div>`
  }

  const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
  const isRead = doc.metadata?.read === true

  let dateHtml = `<span class="doc-meta-chip">${date}</span>`
  if (isRead && doc.metadata?.read_at) {
    const readDateStr = formatDate(doc.metadata.read_at, { year: 'numeric', month: 'short', day: 'numeric' })
    dateHtml = `<span class="doc-meta-chip done">${escapeHtml(t('library:status.finishedDate', { date: readDateStr }))}</span>`
  }

  const isSelected = selectedDocIds.has(doc.id)
  const compareCheckHtml = ''

  const checkBtnHtml = state.currentLibraryTab === 'trash' ? '' : `
    <button type="button" class="doc-card-check-btn ${isSelected ? 'checked' : ''}" data-id="${doc.id}" aria-pressed="${isSelected}" title="${isSelected ? '선택 해제' : '선택'}" aria-label="${isSelected ? '선택 해제' : '선택'}">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="20 6 9 17 4 12"></polyline>
      </svg>
    </button>
  `


  const expandBtnHtml = state.currentLibraryTab === 'trash' ? '' : `
    <button type="button" class="doc-card-expand-btn" data-id="${doc.id}" title="미리보기" aria-label="미리보기">${icon('expand', 12, 'aria-hidden="true"')}</button>
  `

  let progressHtml = ''
  if (!isDone && pct > 0) {
    const lastPage = Number.isInteger(doc.metadata?.last_page) ? doc.metadata.last_page : 0
    const totalPages = doc.total_pages || 0
    progressHtml = `
      <div class="doc-card-progress-row">
        <div class="doc-progress-bar-wrap"><div class="doc-progress-bar" style="width:${pct}%"></div></div>
        <span>${lastPage}/${totalPages}p · ${pct}%</span>
      </div>
    `
  }

  const infoIcon = icon('info', 14, 'aria-hidden="true"')

  // ctaBtnHtml: 리스트 뷰용 - 자리를 적게 차지하는 아이콘 전용 정보 버튼
  // ctaBtnFullHtml: 카드 뷰용 - 우측 상세 패널을 여는 정보 버튼
  let iconActionsHtml = ''
  let ctaBtnHtml = ''
  let ctaBtnFullHtml = ''
  if (state.currentLibraryTab === 'trash') {
    iconActionsHtml = `
      <button class="doc-permanent-delete-btn" data-id="${doc.id}" title="영구 삭제">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/>
          <path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>
        </svg>
      </button>
    `
    ctaBtnHtml = `<button class="doc-restore-btn doc-cta-compact" data-id="${doc.id}" title="복원">${icon('refreshCw', 15)}</button>`
    ctaBtnFullHtml = `<button class="doc-restore-btn" data-id="${doc.id}"><span>복원</span>${icon('refreshCw', 15)}</button>`
  } else {
    iconActionsHtml = `
      <button type="button" class="doc-edit-btn" data-id="${doc.id}" title="제목 수정" aria-label="제목 수정">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4z"></path></svg>
      </button>
      <div class="doc-card-kebab-wrapper">
        <button type="button" class="doc-card-kebab-btn" data-id="${doc.id}" title="더보기" aria-label="더보기" aria-haspopup="menu" aria-expanded="false">
          ${icon('moreVertical', 14, 'aria-hidden="true"')}
        </button>
        <div class="doc-card-kebab-menu hidden" role="menu" data-id="${doc.id}">
          <button type="button" class="doc-card-kebab-item doc-card-delete-btn" role="menuitem" data-id="${doc.id}">
            ${icon('trash2', 13, 'aria-hidden="true"')}
            <span>삭제하기</span>
          </button>
          <button type="button" class="doc-card-kebab-item doc-card-clear-cache-btn" role="menuitem" data-id="${doc.id}">
            ${icon('refreshCw', 13, 'aria-hidden="true"')}
            <span>캐시 삭제</span>
          </button>
        </div>
      </div>
    `
    ctaBtnHtml = `<button type="button" class="doc-info-btn doc-cta-compact" data-id="${doc.id}" title="정보" aria-label="정보">${infoIcon}</button>`
    ctaBtnFullHtml = `<button type="button" class="doc-info-btn" data-id="${doc.id}" title="정보" aria-label="정보">${infoIcon}<span>정보</span></button>`
  }

  return { pct, isDone, categories, tagsHtml, displayTitle, isRead, dateHtml, checkBtnHtml, compareCheckHtml, expandBtnHtml, progressHtml, iconActionsHtml, ctaBtnHtml, ctaBtnFullHtml }
}

// 카드/리스트 뷰 공용: 위임 없이 각 아이템 컨테이너에 직접 붙는 이벤트 리스너를 등록한다.
let activeLibraryDragPreview = null

function removeLibraryDragPreview() {
  activeLibraryDragPreview?.remove()
  activeLibraryDragPreview = null
}

function createLibraryDragPreview(count) {
  removeLibraryDragPreview()
  const preview = document.createElement('div')
  preview.className = 'library-multi-drag-preview'
  preview.setAttribute('aria-hidden', 'true')
  const stackDepth = Math.min(count - 1, 3)
  preview.innerHTML = `${Array.from({ length: stackDepth }, (_, index) => `<span class="library-drag-stack-sheet" style="--stack-index:${index + 1}"></span>`).join('')}
    <div class="library-drag-stack-card">
      <span class="library-drag-stack-icon">${icon('fileText', 22)}</span>
      <span class="library-drag-stack-copy"><strong>${escapeHtml(workspaceModeController.getMode() === 'general' ? t('library:drag.documentCount', { count }) : t('library:drag.paperCount', { count }))}</strong><small>선택 항목 이동</small></span>
      <span class="library-drag-stack-count">${count}</span>
    </div>`
  document.body.appendChild(preview)
  activeLibraryDragPreview = preview
  return preview
}

function wireDocDragEvents(container, doc) {
  if (state.currentLibraryTab === 'trash') return
  container.draggable = true
  container.addEventListener('dragstart', e => {
    const ids = selectedDocIds.has(doc.id) ? Array.from(selectedDocIds) : [doc.id]
    e.dataTransfer.setData('application/x-easypaper-item', JSON.stringify({ kind: 'document', ids }))
    e.dataTransfer.effectAllowed = 'move'
    container.classList.add('doc-dragging')
    if (ids.length > 1) {
      const preview = createLibraryDragPreview(ids.length)
      e.dataTransfer.setDragImage(preview, 24, 24)
    }
  })
  container.addEventListener('dragend', () => {
    container.classList.remove('doc-dragging')
    removeLibraryDragPreview()
  })
}

// Ctrl/Cmd+click selects a document instead of opening it.
function isSelectionClick(event) {
  return (event.ctrlKey || event.metaKey) && !isMinimalUi() && state.currentLibraryTab !== 'trash'
}

// 클래스명(.doc-card-check-btn, .doc-info-btn 등)만 맞으면 어떤 레이아웃이든 동작한다.
function wireDocItemEvents(container, doc, displayTitle) {
  wireDocDragEvents(container, doc)
  if (!container.classList.contains('minimal-doc-card')) {
    container.tabIndex = 0
    container.setAttribute('role', 'group')
    container.setAttribute('aria-label', displayTitle)
  }
  if (selectedDocIds.has(doc.id)) {
    container.classList.add('doc-card-selected')
  }
  if (libraryDetailDoc?.id === doc.id) {
    container.classList.add('doc-card-active')
  }

  const checkBtn = container.querySelector('.doc-card-check-btn')
  if (checkBtn) {
    checkBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleDocSelection(doc.id)
    })
  }

  const typeFilterChip = container.querySelector('[data-document-type-filter]')
  if (typeFilterChip) {
    typeFilterChip.addEventListener('click', event => {
      event.stopPropagation()
      activeCategoryFilter = `type:${typeFilterChip.dataset.documentTypeFilter}`
      filterLibraryCards(currentLibraryDocs)
    })
  }

  const infoBtn = container.querySelector('.doc-info-btn')
  if (infoBtn) {
    infoBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (selectedDocIds.size > 0) {
        toggleDocSelection(doc.id)
        return
      }
      openLibraryDetailPanel(doc)
    })
  }


  const kebabBtn = container.querySelector('.doc-card-kebab-btn')
  const kebabMenu = container.querySelector('.doc-card-kebab-menu')
  if (kebabBtn && kebabMenu && container.classList.contains('minimal-doc-card')) {
    kebabBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const isHidden = kebabMenu.classList.contains('hidden')
      document.querySelectorAll('.doc-card-kebab-menu').forEach(m => {
        m.classList.add('hidden')
        m.parentElement.querySelector('.doc-card-kebab-btn')?.setAttribute('aria-expanded', 'false')
      })
      if (isHidden) {
        kebabMenu.classList.remove('hidden')
        kebabBtn.setAttribute('aria-expanded', 'true')
      }
    })
  }

  const cardDeleteBtn = container.querySelector('.doc-card-delete-btn, .doc-delete-btn')
  if (cardDeleteBtn) {
    cardDeleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      kebabMenu?.classList.add('hidden')
      const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
      const ok = await showCustomConfirm(`"${displayTitle}"을 삭제할까요? (휴지통으로 이동합니다)`, { title: documentUiCopy('논문 삭제', workspaceModeController.getMode()), confirmText: '삭제', danger: true })
      if (!ok) return
      try {
        await trashDocumentWithUndo(doc.id)
        showToast('휴지통으로 이동되었습니다.', 'success')
        await renderLibrary()
      } catch {
        showToast('삭제 실패', 'error')
      }
    })
  }

  const cardClearCacheBtn = container.querySelector('.doc-card-clear-cache-btn')
  if (cardClearCacheBtn) {
    cardClearCacheBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      kebabMenu?.classList.add('hidden')
      const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
      const ok = await showCustomConfirm(`"${displayTitle}"의 PDF 추출 캐시를 삭제할까요?\n현재 선택한 파서로 다시 파싱합니다. 엔진이 변경되면 기존 번역·분석 결과도 다시 생성해야 합니다.`, { title: 'PDF 캐시 삭제', confirmText: '캐시 삭제' })
      if (!ok) return
      try {
        await clearSingleDocCacheAPI(doc.id)
        showToast('PDF 추출 캐시가 삭제되었습니다.', 'success')
      } catch (err) {
        showToast('캐시 삭제 실패: ' + err.message, 'error')
      }
    })
  }


  const restoreBtn = container.querySelector('.doc-restore-btn')
  if (restoreBtn) {
    restoreBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      try {
        await restoreLibraryDoc(doc.id)
        showToast(documentUiCopy('논문이 복원되었습니다.', workspaceModeController.getMode()), 'success')
        await renderLibrary()
      } catch (err) {
        showToast('복원 실패: ' + err.message, 'error')
      }
    })
  }

  const permDeleteBtn = container.querySelector('.doc-permanent-delete-btn')
  if (permDeleteBtn) {
    permDeleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
      const ok = await showCustomConfirm(`"${displayTitle}"을 영구적으로 삭제할까요?\n이 작업은 되돌릴 수 없으며, 모든 번역 데이터 및 채팅 기록이 지워집니다.`, {
        title: documentUiCopy('논문 영구 삭제', workspaceModeController.getMode()),
        confirmText: '영구 삭제',
        danger: true
      })
      if (!ok) return
      try {
        await deleteLibraryDocPermanently(doc.id)
        showToast('영구 삭제되었습니다.', 'success')
        await renderLibrary()
      } catch (err) {
        showToast('삭제 실패: ' + err.message, 'error')
      }
    })
  }

  const editBtn = container.querySelector('.doc-edit-btn')
  if (editBtn) {
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const titleEl = container.querySelector('.doc-card-title, .doc-list-title')
      const oldTitle = displayTitle

      const input = document.createElement('input')
    input.type = 'text'
    input.value = oldTitle
    input.setAttribute('aria-label', t('settings:minimalRename'))
    const openControl = container.querySelector('.minimal-card-open[role=button]')
    if (openControl) {
      openControl.removeAttribute('role')
      openControl.removeAttribute('tabindex')
      openControl.removeAttribute('aria-label')
    }
    function restoreTitle() {
      const hadFocus = document.activeElement === input
      titleEl.textContent = oldTitle
      if (openControl) {
        openControl.setAttribute('role', 'button')
        openControl.setAttribute('tabindex', '0')
        openControl.setAttribute('aria-label', oldTitle)
        openControl.focus()
      } else if (hadFocus) container.focus()
    }
    input.style.width = '100%'
    input.style.padding = '4px 8px'
    input.style.background = 'var(--bg-elevated)'
    input.style.border = '1px solid var(--accent-mid)'
    input.style.borderRadius = 'var(--radius-sm)'
    input.style.color = 'var(--text-primary)'
    input.style.fontSize = '13px'
    input.style.fontWeight = '600'
    input.style.outline = 'none'

    titleEl.innerHTML = ''
    titleEl.appendChild(input)
    input.focus()
    input.select()

    let isSaving = false
    async function save() {
      if (isSaving) return
      isSaving = true
      const newTitle = input.value.trim()
      if (newTitle && newTitle !== oldTitle) {
        try {
          await updateLibraryDocTitle(doc.id, newTitle)
          showToast('제목이 변경되었습니다.', 'success')
          await renderLibrary()
        } catch (err) {
          showToast('제목 변경 실패: ' + err.message, 'error')
          restoreTitle()
        }
      } else {
        restoreTitle()
      }
    }

    input.addEventListener('keydown', async (ev) => {
      ev.stopPropagation()
      if (ev.isComposing) return // this Enter only completes a Korean or Japanese syllable
      if (ev.key === 'Enter') {
        ev.preventDefault()
        await save()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        isSaving = true
        restoreTitle()
      }
    })

    input.addEventListener('blur', async () => {
      setTimeout(async () => {
        if (!isSaving) {
          await save()
        }
      }, 100)
    })
  })
  }

  container.addEventListener('click', (e) => {
    if (e.target.closest('input, .doc-card-kebab-wrapper, .doc-edit-btn, .doc-info-btn, .doc-restore-btn, .doc-permanent-delete-btn, .doc-card-fav-btn, .doc-card-expand-btn')) return

    if (selectedDocIds.size > 0 || isSelectionClick(e)) {
      toggleDocSelection(doc.id)
      return
    }
    if (state.currentLibraryTab === 'trash') {
      showToast(documentUiCopy('휴지통에 있는 논문입니다. 복원 후 열 수 있습니다.', workspaceModeController.getMode()), 'warning')
      return
    }
    openFromLibrary(doc)
  })
}

function documentTypeChipHtml(doc) {
  const docMode = doc.document_mode || "research"
  const docType = doc.document_type || "research_paper"
  const label = workspaceModeController.getTypeLabel(docMode, docType)
  if (docMode === 'general' && state.currentWorkspacePage === 'library') {
    return `<button type="button" class="document-type-chip ${docMode}" data-document-type-filter="${escapeHtml(docType)}" title="${escapeHtml(t('library:filter.onlyType', { type: label }))}">${escapeHtml(label)}</button>`
  }
  return `<span class="document-type-chip ${docMode}" title="${escapeHtml(label)}">${escapeHtml(label)}</span>`
}

function processingBadgeHtml(doc) {
  const processing = doc?.processing || doc?.processingStatus
  if (!processing) return ''
  const label = processing.badge === 'local_only'
    ? t('library:privacy.localOnly')
    : processing.badge === 'local_processing' ? t('library:privacy.localProcessing') : t('library:privacy.externalTransfer')
  const itemLabels = {
    document_text: t('library:privacy.items.document_text'),
    chat_history: t('library:privacy.items.chat_history'),
    page_image: t('library:privacy.items.page_image'),
    document_metadata: t('library:privacy.items.document_metadata'),
    notes: t('library:privacy.items.notes'),
    document_file: t('library:privacy.items.document_file')
  }
  const items = (processing.transfer_items || []).map(item => itemLabels[item] || item).join(', ')
  const title = items ? t('library:privacy.transferItems', { items }) : label
  return `<span class="processing-badge ${escapeHtml(processing.badge)}" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`
}

function renderViewerProcessingBadge(processing) {
  const el = $('viewer-processing-badge')
  if (!el) return
  const wrapper = document.createElement('div')
  wrapper.innerHTML = processingBadgeHtml({ processing })
  const badge = wrapper.firstElementChild
  if (!badge) { el.className = 'processing-badge hidden'; el.textContent = ''; return }
  el.className = badge.className
  el.textContent = badge.textContent
  el.title = badge.title
}

function createMinimalDocCard(doc) {
  const displayTitle = doc.metadata?.title || doc.filename
  const trash = state.currentLibraryTab === 'trash'
  const card = document.createElement('div')
  card.className = 'doc-card minimal-doc-card'
  card.dataset.id = doc.id
  card.dataset.documentMode = doc.document_mode || 'research'
  card.innerHTML = `
    <div class="minimal-card-open" ${trash ? '' : 'role="button" tabindex="0"'} aria-label="${escapeHtml(displayTitle)}">
      <div class="lib-card-thumb"><img src="/api/library/${encodeURIComponent(doc.id)}/cover?v=2" alt="" loading="lazy"><div class="lib-card-thumb-fallback">${icon('fileText', 18)}</div></div>
      <div class="doc-card-title">${escapeHtml(displayTitle)}</div>
    </div>
    <div class="doc-card-kebab-wrapper">
      <button type="button" class="doc-card-kebab-btn" aria-label="${escapeHtml(t('settings:minimalActions'))}" aria-expanded="false">${icon('moreVertical', 16)}</button>
      <div class="doc-card-kebab-menu hidden">
        ${trash ? `<button class="doc-restore-btn">${t('settings:minimalRestore')}</button><button class="doc-permanent-delete-btn">${t('settings:minimalDeleteForever')}</button>` : `<button class="doc-edit-btn">${t('settings:minimalRename')}</button><button class="minimal-move-btn">${t('settings:minimalMove')}</button><button class="doc-card-delete-btn">${t('settings:minimalDelete')}</button>`}
      </div>
    </div>`
  card.querySelector('img').addEventListener('error', event => event.target.closest('.lib-card-thumb').classList.add('cover-fallback'))
  // Keep inline title editing and destructive actions on the shared code path.
  wireDocItemEvents(card, doc, displayTitle)
  card.querySelector('.minimal-card-open').addEventListener('keydown', event => {
    // Enter opens or renames, depending on the platform: see the library shortcuts.
    if (event.target !== event.currentTarget || event.key !== ' ') return
    event.preventDefault()
    if (!trash) openFromLibrary(doc)
  })
  card.querySelector('.minimal-card-open').addEventListener('click', event => {
    if (event.target.closest('input')) event.stopPropagation()
  })
  const menu = card.querySelector('.doc-card-kebab-menu')
  menu.addEventListener('click', () => {
    menu.classList.add('hidden')
    card.querySelector('.doc-card-kebab-btn').setAttribute('aria-expanded', 'false')
  }, true)
  card.addEventListener('keydown', event => {
    if (event.key === 'Escape') { menu.classList.add('hidden'); card.querySelector('.doc-card-kebab-btn').setAttribute('aria-expanded', 'false'); card.querySelector('.doc-card-kebab-btn').focus() }
  })
  card.querySelector('.minimal-move-btn')?.addEventListener('click', async event => {
    event.stopPropagation()
    menu.classList.add('hidden')
    const modal = document.createElement('div')
    modal.className = 'modal-overlay is-visible minimal-move-dialog'
    modal.innerHTML = `<div class="modal-content" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('settings:minimalMove'))}">
      <label for="minimal-move-folder">${t('settings:minimalMove')}</label><select id="minimal-move-folder" class="form-select"><option value="">${t('settings:minimalRoot')}</option>${libraryFolders.map(folder => `<option value="${escapeHtml(folder.id)}">${escapeHtml(folderPath(folder.id).map(item => item.name).join(' / '))}</option>`).join('')}</select>
      <button type="button" data-cancel>${t('settings:minimalCancel')}</button><button type="button" data-move>${t('settings:minimalMove')}</button></div>`
    document.body.append(modal)
    const select = modal.querySelector('select')
    select.value = doc.folder_id || ''
    enhanceSelects(modal)
    const picker = select._customSelectPicker
    picker.button.focus()
    const close = () => { modal.remove(); card.querySelector('.doc-card-kebab-btn').focus() }
    modal.querySelector('[data-cancel]').onclick = close
    modal.addEventListener('keydown', event => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if (event.key === 'Tab') {
        const controls = [picker.button, ...modal.querySelectorAll('[data-cancel], [data-move]')].filter(button => !button.disabled)
        const index = controls.indexOf(document.activeElement)
        event.preventDefault()
        picker.close()
        controls[(index + (event.shiftKey ? controls.length - 1 : 1)) % controls.length].focus()
      }
    })
    const moveButton = modal.querySelector('[data-move]')
    moveButton.onclick = async () => {
      moveButton.disabled = true
      try { await moveDocumentsWithUndo([doc.id], select.value || null); close(); await renderLibrary() }
      catch (error) { showToast(error.message, 'error') }
      finally { moveButton.disabled = false }
    }
  })
  return card
}

function createDocCard(doc) {
  if (isMinimalUi()) return createMinimalDocCard(doc)
  const d = prepareDocItemHtml(doc)
  const isFav = isFavoriteDoc(doc.id)
  const docMode = doc.document_mode || 'research'

  let cardProgressHtml = ''
  if (d.isDone) {
    cardProgressHtml = `
      <div class="lib-card-progress lib-card-progress-done">
        <span class="doc-meta-chip done">${icon('checkCircle', 11)}완료</span>
      </div>
    `
  } else if (d.pct > 0) {
    cardProgressHtml = `
      <div class="lib-card-progress">
        <div class="lib-card-progress-bar-wrap"><div class="lib-card-progress-bar" style="width:${d.pct}%"></div></div>
        <span class="lib-card-progress-pct">${d.pct}%</span>
      </div>
    `
  }

  // 즐겨찾기는 휴지통 문서에는 의미가 없어(체크/미리보기 버튼과 동일하게) 숨긴다.
  const favBtnHtml = state.currentLibraryTab === 'trash' ? '' : `
    <button class="doc-card-fav-btn ${isFav ? 'active' : ''}" data-id="${escapeHtml(doc.id)}" title="즐겨찾기">${icon('star', 14)}</button>
  `

  const card = document.createElement('div')
  card.className = 'doc-card'
  card.dataset.id = doc.id
  card.dataset.documentMode = docMode
  card.innerHTML = `
    ${d.compareCheckHtml}
    <div class="doc-card-zone">
      <div class="doc-card-zone-actions">
        ${d.expandBtnHtml}
        ${d.checkBtnHtml}
      </div>
      <div class="lib-card-top">
        <div class="lib-card-thumb">
          <img src="/api/library/${encodeURIComponent(doc.id)}/cover?v=2" alt="" loading="lazy" />
          <div class="lib-card-thumb-fallback">${icon('fileText', 18)}</div>
          ${favBtnHtml}
        </div>
        <div class="lib-card-top-body">
          <div class="doc-card-title" title="${escapeHtml(doc.filename)}">${escapeHtml(d.displayTitle)}</div>
          ${documentTypeChipHtml(doc)}
        </div>
      </div>
      ${d.tagsHtml}
      <div class="doc-card-meta">
        ${d.dateHtml}<span class="meta-dot"></span><span class="doc-meta-chip">${doc.total_pages || 0}p</span>
      </div>
      ${cardProgressHtml}
    </div>
    <div class="doc-card-footer">
      ${d.ctaBtnFullHtml}
      <div class="doc-icon-actions">${d.iconActionsHtml}</div>
    </div>`

  const thumbImg = card.querySelector('.lib-card-thumb img')
  if (thumbImg) {
    thumbImg.addEventListener('error', () => {
      thumbImg.closest('.lib-card-thumb')?.classList.add('cover-fallback')
    })
  }

  wireDocItemEvents(card, doc, d.displayTitle)
  enhanceLibraryRow(card, libraryRowMenuActions(doc, d.displayTitle))

  const expandBtn = card.querySelector('.doc-card-expand-btn')
  if (expandBtn) {
    expandBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      showDocPreview(doc)
    })
  }

  const favBtn = card.querySelector('.doc-card-fav-btn')
  if (favBtn) {
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const nowFav = toggleFavoriteDoc(doc.id)
      favBtn.classList.toggle('active', nowFav)
      if (nowFav) pulseIconPop(favBtn.querySelector('svg') || favBtn)
      renderLibraryStatusTabs(currentLibraryDocs)
    })
  }

  return card
}

// ============================================================
// 라이브러리 카드 상세 패널 (우측 드로어)
// 카드를 클릭하면 열리며, 표지/제목 + "논문 열기" 버튼 + 개요(AI 요약/기본 정보/태그)·
// 메모·AI 대화·관련 자료 탭을 보여준다. index.html은 건드리지 않고 이 함수들이
// 처음 필요할 때(ensureLibraryDetailPanel) 마크업을 직접 삽입한다.
// ============================================================
let libraryDetailDoc = null
let libraryDetailLoadedTabs = new Set()
let libraryDetailSummaryReqToken = 0
let libraryDetailBiblioReqToken = 0
let libraryGraphCacheForDetail = null // fetchLibraryGraph() 결과 캐시 - 패널을 열 때마다 다시 조회하지 않도록. renderLibrary()가 무효화한다.
const LIBRARY_DETAIL_TABS = ['overview', 'notes', 'questions', 'related']


function chooseReparseEngine(currentEngine) {
  const choices = (pdfParsersData || []).filter(parser => parser.installed && parser.id !== currentEngine)
  if (!choices.length && currentEngine !== 'pymupdf') {
    choices.push({ id: 'pymupdf', name: 'PyMuPDF' })
  }
  if (!choices.length) {
    showToast(t('library:reparse.noInstalled'), 'info')
    return Promise.resolve(null)
  }
  return new Promise(resolve => {
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'
    modal.innerHTML = `
      <div class="custom-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="reparse-engine-title">
        <div class="custom-confirm-modal-header">
          <span id="reparse-engine-title" class="custom-confirm-modal-title">${t('library:reparse.selectTitle')}</span>
        </div>
        <div class="custom-confirm-modal-body">
          <label class="folder-dialog-label">${t('library:reparse.selectLabel')}
            <select class="folder-dialog-input reparse-engine-select">
              ${choices.map(parser => `<option value="${escapeHtml(parser.id)}">${escapeHtml(parser.name || parser.id)}</option>`).join('')}
            </select>
          </label>
          <p class="parser-ocr-notice hidden" role="status"></p>
        </div>
        <div class="custom-confirm-modal-footer">
          <button class="custom-confirm-btn cancel-btn">${t('library:reparse.cancel')}</button>
          <button class="custom-confirm-btn confirm-btn primary-btn">${t('library:reparse.start')}</button>
        </div>
      </div>`
    document.body.appendChild(modal)
    const select = modal.querySelector('select')
    const showOcrNotice = () => updateParserOcrNotice(
      modal.querySelector('.parser-ocr-notice'), choices.find(parser => parser.id === select.value))
    select.addEventListener('change', showOcrNotice)
    showOcrNotice()
    const close = value => {
      modal.classList.remove('active')
      setTimeout(() => { modal.remove(); resolve(value) }, 180)
    }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(null))
    modal.querySelector('.confirm-btn').addEventListener('click', () => close(select.value))
    modal.addEventListener('keydown', event => { if (event.key === 'Escape') close(null) })
    modal.addEventListener('click', event => { if (event.target === modal) close(null) })
    select.focus()
    setTimeout(() => modal.classList.add('active'), 10)
  })
}

function showReparseComparison(preview) {
  return new Promise(resolve => {
    const current = preview.current_report || {}
    const candidate = preview.candidate_report || {}
    const impact = preview.impact || {}
    const problemPreviews = (candidate.pages || []).filter(page => page.issues?.length).slice(0, 5)
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'
    modal.innerHTML = `
      <div class="custom-confirm-modal reparse-comparison-modal" role="dialog" aria-modal="true" aria-labelledby="reparse-compare-title">
        <div class="custom-confirm-modal-header">
          <span id="reparse-compare-title" class="custom-confirm-modal-title">${t('library:reparse.compareTitle')}</span>
        </div>
        <div class="custom-confirm-modal-body">
          <div class="reparse-report-grid">
            <section><strong>${t('library:reparse.current')}</strong><span>${escapeHtml(current.parser_engine || '')}</span><span>${t('library:reparse.problemPages', { count: current.problem_page_count || 0 })}</span></section>
            <section><strong>${t('library:reparse.candidate')}</strong><span>${escapeHtml(candidate.parser_engine || '')}</span><span>${t('library:reparse.problemPages', { count: candidate.problem_page_count || 0 })}</span></section>
          </div>
          <div class="reparse-problem-previews">
            ${problemPreviews.map(page => `<article><strong>${escapeHtml(t('viewer:pageLabel', { page: page.page_num }))}</strong><small>${escapeHtml((page.issues || []).join(', '))}</small><p>${escapeHtml(page.preview || '')}</p></article>`).join('')}
          </div>
          <p>${escapeHtml(t('library:reparse.affected', {
            translations: impact.translations_to_regenerate || 0,
            insights: impact.insights_to_regenerate || 0,
            tasks: impact.running_tasks_to_cancel || 0,
          }))}</p>
          <p>${escapeHtml(t('library:reparse.preserved'))}</p>
        </div>
        <div class="custom-confirm-modal-footer">
          <button class="custom-confirm-btn cancel-btn">${t('library:reparse.cancel')}</button>
          <button class="custom-confirm-btn confirm-btn primary-btn">${t('library:reparse.apply')}</button>
        </div>
      </div>`
    document.body.appendChild(modal)
    const close = value => {
      modal.classList.remove('active')
      setTimeout(() => { modal.remove(); resolve(value) }, 180)
    }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(false))
    modal.querySelector('.confirm-btn').addEventListener('click', () => close(true))
    modal.addEventListener('keydown', event => { if (event.key === 'Escape') close(false) })
    modal.addEventListener('click', event => { if (event.target === modal) close(false) })
    modal.querySelector('.cancel-btn').focus()
    setTimeout(() => modal.classList.add('active'), 10)
  })
}

async function runDocumentReparseFlow(doc) {
  if (!pdfParsersData?.length) {
    const parserInfo = await fetchPdfParsersInfoAPI()
    pdfParsersData = parserInfo.parsers || []
  }
  await loadNamespaces(['settings'])
  const engine = await chooseReparseEngine(doc.parser_engine || 'pymupdf')
  if (!engine) return
  showToast(t('library:reparse.running'), 'info')
  let preview = await createReparsePreviewAPI(doc.id, engine)
  while (['queued', 'running'].includes(preview.status)) {
    await new Promise(resolve => setTimeout(resolve, 1000))
    preview = await getReparsePreviewAPI(doc.id, preview.id)
  }
  if (preview.status !== 'succeeded') {
    throw new Error(preview.last_error_code || t('library:reparse.failed'))
  }
  const visible = getBackgroundVisibleContext()
  const stillWatchingLibrary = visible.visiblePages.includes('library') || visible.visibleDocIds.includes(doc.id)
  if (!stillWatchingLibrary) return
  if (!await showReparseComparison(preview)) return
  const applied = await applyReparsePreviewAPI(doc.id, preview.id)
  libraryDetailDoc = {
    ...doc,
    content_revision: applied.content_revision,
    parser_engine: applied.parser_engine,
    parser_version: applied.parser_version,
    total_pages: applied.total_pages,
  }
  showToast(t('library:reparse.applied', { revision: applied.content_revision }), 'success')
  await renderLibrary()
}


function ensureLibraryDetailPanel() {
  if ($('lib-detail-panel')) return

  const openIconSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>'
  const closeIconSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'
  const moreIconSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>'

  document.body.insertAdjacentHTML('beforeend', `
    <div id="lib-detail-overlay" class="lib-detail-overlay"></div>
    <aside id="lib-detail-panel" class="lib-detail-panel" aria-hidden="true">
      <button id="lib-detail-close-btn" class="lib-detail-close-btn" title="닫기">${closeIconSvg}</button>
      <div class="lib-detail-hero">
        <div class="lib-detail-cover" id="lib-detail-cover">
          <img id="lib-detail-cover-img" alt="" />
          <div class="lib-detail-cover-fallback">${icon('fileText', 26)}</div>
        </div>
        <div class="lib-detail-title-block">
          <h2 id="lib-detail-title" class="lib-detail-title"></h2>
          <p id="lib-detail-subtitle" class="lib-detail-subtitle"></p>
          <div class="lib-detail-processing-row">
            <span id="lib-detail-processing-badge"></span>
            <label for="lib-detail-processing-policy">${t('library:privacy.policy')}</label>
            <select id="lib-detail-processing-policy">
              <option value="inherit">${t('library:privacy.inherit')}</option>
              <option value="local_only">${t('library:privacy.localOnly')}</option>
            </select>
          </div>
        </div>
      </div>
      <div class="lib-detail-actions">
        <button id="lib-detail-open-btn" class="lib-detail-open-btn">${openIconSvg}<span>논문 열기</span></button>
        <button id="lib-detail-fav-btn" class="lib-detail-icon-btn" title="즐겨찾기">${icon('star', 15)}</button>
        <button id="lib-detail-edit-btn" class="lib-detail-icon-btn" title="제목 수정">${icon('edit3', 14)}</button>
        <button id="lib-detail-more-btn" class="lib-detail-icon-btn" title="더보기">${moreIconSvg}</button>
        <div id="lib-detail-more-menu" class="lib-detail-more-menu hidden">
          <button id="lib-detail-classification-btn" class="lib-detail-more-item">${icon('layers', 13)}<span>문서 분류 변경</span></button>
          <button id="lib-detail-reparse-btn" class="lib-detail-more-item">${icon('refreshCw', 13)}<span>${t('library:reparse.menu')}</span></button>
          <button id="lib-detail-clear-cache-btn" class="lib-detail-more-item">${icon('refreshCw', 13)}<span>PDF 추출 캐시 삭제</span></button>
          <button id="lib-detail-delete-btn" class="lib-detail-more-item danger">${icon('trash2', 13)}<span>삭제 (휴지통으로 이동)</span></button>
        </div>

      </div>
      <div class="lib-detail-tabs">
        <button type="button" class="lib-detail-tab active" data-tab="overview">개요</button>
        <button type="button" class="lib-detail-tab" data-tab="notes">메모<span id="lib-detail-tab-count-notes" class="lib-detail-tab-count hidden"></span></button>
        <button type="button" class="lib-detail-tab" data-tab="questions">AI 대화<span id="lib-detail-tab-count-questions" class="lib-detail-tab-count hidden"></span></button>
        <button type="button" class="lib-detail-tab" data-tab="related">관련 자료<span id="lib-detail-tab-count-related" class="lib-detail-tab-count hidden"></span></button>
      </div>
      <div class="lib-detail-body">
        <section id="lib-detail-panel-overview" class="lib-detail-panel-section">
          <div class="lib-detail-summary-block">
            <h3>AI 요약</h3>
            <div id="lib-detail-summary-text" class="lib-detail-summary-text"></div>
          </div>
          <div class="lib-detail-quickinfo-block">
            <div class="lib-detail-section-heading">
              <h3>기본 정보</h3>
              <button type="button" id="lib-detail-bib-edit-btn" class="lib-detail-tag-action hidden">${escapeHtml(t('library:bibliography.editAction'))}</button>
            </div>
            <div id="lib-detail-citation-bar" class="hidden"></div>
            <dl id="lib-detail-quickinfo" class="lib-detail-quickinfo"></dl>
          </div>
          <div class="lib-detail-tags-block">
            <div class="lib-detail-tags-heading"><h3>태그</h3><div><button id="lib-detail-tags-edit-btn" class="lib-detail-tag-action">편집</button><button id="lib-detail-tags-ai-btn" class="lib-detail-tag-action ai-action-btn is-sm">${icon('tag', 13)}AI 재분류</button></div></div>
            <div id="lib-detail-tags" class="lib-detail-tags"></div>
          </div>
          <div class="lib-detail-user-tags-block">
            <div class="lib-detail-tags-heading"><h3 id="lib-detail-user-tags-heading">${escapeHtml(t('library:userTags.heading'))}</h3></div>
            <div id="lib-detail-user-tags" class="lib-detail-user-tags"></div>
            <form id="lib-detail-user-tag-form" class="lib-detail-user-tag-form">
              <input id="lib-detail-user-tag-input" class="lib-detail-user-tag-input" type="text" maxlength="64" autocomplete="off" list="lib-detail-user-tag-suggestions" placeholder="${escapeHtml(t('library:userTags.inputPlaceholder'))}" aria-label="${escapeHtml(t('library:userTags.inputAria'))}" />
              <datalist id="lib-detail-user-tag-suggestions"></datalist>
              <button type="submit" id="lib-detail-user-tag-add-btn" class="lib-detail-user-tag-add-btn">${escapeHtml(t('library:userTags.addBtn'))}</button>
            </form>
          </div>
        </section>
        <section id="lib-detail-panel-notes" class="lib-detail-panel-section hidden"></section>
        <section id="lib-detail-panel-questions" class="lib-detail-panel-section hidden"></section>
        <section id="lib-detail-panel-related" class="lib-detail-panel-section hidden"></section>
      </div>
    </aside>
  `)

  $('lib-detail-overlay')?.addEventListener('click', closeLibraryDetailPanel)
  $('lib-detail-close-btn')?.addEventListener('click', closeLibraryDetailPanel)

  document.querySelectorAll('#lib-detail-panel .lib-detail-tab').forEach(btn => {
    btn.addEventListener('click', () => switchLibraryDetailTab(btn.dataset.tab))
  })
  bindSlidingIndicator(document.querySelector('#lib-detail-panel .lib-detail-tabs'), {
    itemSelector: '.lib-detail-tab',
    variant: 'underline',
  })
  enableAutoAnimate($('lib-detail-panel-notes'))
  enableAutoAnimate($('lib-detail-panel-questions'))
  enableAutoAnimate($('lib-detail-panel-related'))

  $('lib-detail-open-btn')?.addEventListener('click', () => {
    if (!libraryDetailDoc) return
    const doc = libraryDetailDoc
    closeLibraryDetailPanel()
    openFromLibrary(doc)
  })

  $('lib-detail-fav-btn')?.addEventListener('click', () => {
    if (!libraryDetailDoc) return
    const nowFav = toggleFavoriteDoc(libraryDetailDoc.id)
    $('lib-detail-fav-btn')?.classList.toggle('active', nowFav)
    if (nowFav) pulseIconPop($('lib-detail-fav-btn')?.querySelector('svg') || $('lib-detail-fav-btn'))
    const cardFavBtn = libraryGrid.querySelector(`.doc-card-fav-btn[data-id="${CSS.escape(libraryDetailDoc.id)}"]`)
    if (cardFavBtn) cardFavBtn.classList.toggle('active', nowFav)
    renderLibraryStatusTabs(currentLibraryDocs)
  })

  $('lib-detail-edit-btn')?.addEventListener('click', () => {
    if (libraryDetailDoc) startLibraryDetailTitleEdit(libraryDetailDoc)
  })

  const moreBtn = $('lib-detail-more-btn')
  const moreMenu = $('lib-detail-more-menu')
  if (moreBtn && moreMenu) {
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      moreMenu.classList.toggle('hidden')
    })
    document.addEventListener('click', () => moreMenu.classList.add('hidden'))
  }

  $('lib-detail-classification-btn')?.addEventListener('click', async () => {
    if (!libraryDetailDoc) return
    const doc = libraryDetailDoc
    moreMenu?.classList.add('hidden')
    const selected = await workspaceModeController.chooseDocumentClassification(doc.document_mode || 'research')
    if (!selected || (selected.documentMode === (doc.document_mode || 'research') && selected.documentType === doc.document_type)) return
    const ok = await showCustomConfirm(
      '분류를 변경하면 이후 번역·개요·AI 정책이 새 문서 종류를 따릅니다. 기존 번역 또는 인사이트가 있으면 안전을 위해 변경되지 않습니다.',
      { title: '문서 분류 변경', confirmText: '분류 변경', danger: false },
    )
    if (!ok) return
    try {
      const updated = await patchDocumentClassificationAPI(doc.id, { document_mode: selected.documentMode, document_type: selected.documentType })
      invalidateLibraryGetCache()
      tabWorkspace?.invalidate()
      libraryDetailDoc = { ...doc, ...updated }
      closeLibraryDetailPanel()
      await workspaceModeController.setMode(selected.documentMode)
      await showLibraryScreen(true, 'library')
      showToast('문서 분류를 변경했습니다.', 'success')
    } catch (error) {
      showToast(error.message || '문서 분류 변경 실패', 'error')
    }
  })


  $('lib-detail-reparse-btn')?.addEventListener('click', async () => {
    if (!libraryDetailDoc) return
    const doc = libraryDetailDoc
    moreMenu?.classList.add('hidden')
    try {
      await runDocumentReparseFlow(doc)
    } catch (error) {
      showToast(error.message || t('library:reparse.failed'), 'error')
    }
  })

  $('lib-detail-clear-cache-btn')?.addEventListener('click', async () => {
    if (!libraryDetailDoc) return
    const doc = libraryDetailDoc
    const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
    moreMenu?.classList.add('hidden')
    const ok = await showCustomConfirm(`"${displayTitle}"의 PDF 추출 캐시를 삭제할까요?\n현재 선택한 파서로 다시 파싱합니다. 엔진이 변경되면 기존 번역·분석 결과도 다시 생성해야 합니다.`, { title: 'PDF 캐시 삭제', confirmText: '캐시 삭제' })
    if (!ok) return
    try {
      await clearSingleDocCacheAPI(doc.id)
      showToast('PDF 추출 캐시가 삭제되었습니다.', 'success')
    } catch (err) {
      showToast('캐시 삭제 실패: ' + err.message, 'error')
    }
  })

  $('lib-detail-delete-btn')?.addEventListener('click', async () => {

    if (!libraryDetailDoc) return
    const doc = libraryDetailDoc
    const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
    moreMenu?.classList.add('hidden')
    const ok = await showCustomConfirm(`"${displayTitle}"을 삭제할까요? (휴지통으로 이동합니다)`, { title: documentUiCopy('논문 삭제', workspaceModeController.getMode()), confirmText: '삭제', danger: true })
    if (!ok) return
    try {
      await trashDocumentWithUndo(doc.id)
      showToast('휴지통으로 이동되었습니다.', 'success')
      closeLibraryDetailPanel()
      await renderLibrary()
    } catch {
      showToast('삭제 실패', 'error')
    }
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('lib-detail-panel')?.classList.contains('open')) closeLibraryDetailPanel()
  })
}

function syncActiveLibraryDetailCard() {
  const activeId = libraryDetailDoc?.id || null
  document.querySelectorAll('#library-grid .doc-card-active').forEach(el => {
    if (!activeId || el.dataset.id !== activeId) el.classList.remove('doc-card-active')
  })
  if (!activeId || !libraryGrid) return
  libraryGrid.querySelectorAll(`.doc-card[data-id="${CSS.escape(activeId)}"], .doc-list-row[data-id="${CSS.escape(activeId)}"]`)
    .forEach(el => el.classList.add('doc-card-active'))
}

function openLibraryDetailPanel(doc) {
  if (isMinimalUi()) return
  ensureLibraryDetailPanel()
  libraryDetailDoc = doc
  syncActiveLibraryDetailCard()
  libraryDetailLoadedTabs = new Set(['overview'])

  const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
  const isGeneralDocument = (doc.document_mode || 'research') === 'general'
  const openLabel = $('lib-detail-open-btn')?.querySelector('span')
  if (openLabel) openLabel.textContent = isGeneralDocument ? '문서 열기' : '논문 열기'
  document.querySelector('#lib-detail-panel .lib-detail-tab[data-tab="related"]')?.classList.toggle('hidden', isGeneralDocument)
  document.querySelector('#lib-detail-panel .lib-detail-tags-block')?.classList.toggle('hidden', isGeneralDocument)
  const titleEl = $('lib-detail-title')
  if (titleEl) titleEl.textContent = displayTitle
  const subtitleEl = $('lib-detail-subtitle')
  if (subtitleEl) {
    const date = formatDocAddedDate(doc.created_at)
    subtitleEl.textContent = t('library:detail.subtitle', { date, pages: doc.total_pages || 1 })
  }
  const processingBadge = $('lib-detail-processing-badge')
  if (processingBadge) processingBadge.innerHTML = processingBadgeHtml(doc)
  const processingSelect = $('lib-detail-processing-policy')
  if (processingSelect) {
    processingSelect.value = doc.processing_policy || 'inherit'
    processingSelect.onchange = async () => {
      const previous = doc.processing_policy || 'inherit'
      processingSelect.disabled = true
      try {
        const processing = await patchDocumentProcessingPolicyAPI(doc.id, processingSelect.value)
        doc.processing_policy = processing.processing_policy
        doc.processing = processing
        if (processingBadge) processingBadge.innerHTML = processingBadgeHtml(doc)
        if (state.currentDocId === doc.id) {
          state.processingPolicy = processing.processing_policy
          state.processingStatus = processing
          renderViewerProcessingBadge(processing)
        }
        showToast(t('library:privacy.updated'), 'success')
        await renderLibrary()
      } catch (error) {
        processingSelect.value = previous
        showToast(error.message, 'error')
      } finally {
        processingSelect.disabled = false
      }
    }
  }

  const coverWrap = $('lib-detail-cover')
  const coverImg = $('lib-detail-cover-img')
  if (coverWrap && coverImg) {
    coverWrap.classList.remove('cover-fallback')
    coverImg.onerror = () => coverWrap.classList.add('cover-fallback')
    coverImg.src = `/api/library/${encodeURIComponent(doc.id)}/cover?v=2`
  }

  $('lib-detail-fav-btn')?.classList.toggle('active', isFavoriteDoc(doc.id))
  ;['notes', 'questions', 'related'].forEach(t => {
    const c = $(`lib-detail-tab-count-${t}`)
    if (c) { c.textContent = ''; c.classList.add('hidden') }
  })

  switchLibraryDetailTab('overview')
  loadLibraryDetailOverview(doc)

  $('lib-detail-overlay')?.classList.add('open')
  const panel = $('lib-detail-panel')
  if (panel) { panel.classList.add('open'); panel.setAttribute('aria-hidden', 'false') }
}

function closeLibraryDetailPanel() {
  if (!libraryDetailDoc) return
  libraryDetailDoc = null
  syncActiveLibraryDetailCard()
  libraryDetailSummaryReqToken++ // 진행 중이던 AI 요약 요청의 응답이 늦게 와도 화면에 반영되지 않도록 무효화
  libraryDetailBiblioReqToken++ // 진행 중이던 서지 정보 요청도 동일하게 무효화
  $('lib-detail-overlay')?.classList.remove('open')
  const panel = $('lib-detail-panel')
  if (panel) { panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true') }
  $('lib-detail-more-menu')?.classList.add('hidden')
}

function switchLibraryDetailTab(tab) {
  document.querySelectorAll('#lib-detail-panel .lib-detail-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab)
  })
  LIBRARY_DETAIL_TABS.forEach(t => {
    $(`lib-detail-panel-${t}`)?.classList.toggle('hidden', t !== tab)
  })
  if (!libraryDetailDoc) return
  if (!libraryDetailLoadedTabs.has(tab)) {
    libraryDetailLoadedTabs.add(tab)
    if (tab === 'notes') loadLibraryDetailNotes(libraryDetailDoc)
    else if (tab === 'questions') loadLibraryDetailQuestions(libraryDetailDoc)
    else if (tab === 'related') loadLibraryDetailRelated(libraryDetailDoc)
  }
}

// 카드의 제목 인라인 수정(wireDocItemEvents의 .doc-edit-btn 핸들러)과 동일한 방식으로,
// 패널 안에서도 제목을 바로 고칠 수 있게 한다.
function startLibraryDetailTitleEdit(doc) {
  const titleEl = $('lib-detail-title')
  if (!titleEl) return
  const oldTitle = titleEl.textContent

  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'lib-detail-title-input'
  input.value = oldTitle
  titleEl.replaceWith(input)
  input.focus()
  input.select()

  let isSaving = false
  async function save() {
    if (isSaving) return
    isSaving = true
    const newTitle = input.value.trim()
    if (newTitle && newTitle !== oldTitle) {
      try {
        await updateLibraryDocTitle(doc.id, newTitle)
        showToast('제목이 변경되었습니다.', 'success')
        titleEl.textContent = newTitle
        await renderLibrary()
        if ((doc.document_mode || 'research') === 'research') fetchLibraryBibliography(doc.id).then(biblio => {
          doc.metadata = { ...(doc.metadata || {}), bibliography: biblio }
          populateDetailQuickInfoBibliography(biblio, formatNumber)
        }).catch(() => {})
      } catch (err) {
        showToast('제목 변경 실패: ' + err.message, 'error')
        titleEl.textContent = oldTitle
      }
    } else {
      titleEl.textContent = oldTitle
    }
    input.replaceWith(titleEl)
  }
  input.addEventListener('keydown', async (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); await save() }
    else if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      isSaving = true
      titleEl.textContent = oldTitle
      input.replaceWith(titleEl)
    }
  })
  input.addEventListener('blur', () => { if (!isSaving) save() })
}

// 개요 탭: Quick Info/태그는 이미 갖고 있는 문서 데이터로 즉시 렌더링하고, AI 요약은
// 읽기 전 브리핑(primer)의 hook 텍스트를 재사용한다(백엔드에 별도 "요약" 필드는 없음).
// 아직 캐시가 없으면 생성에 시간이 걸릴 수 있어(fetchPrimer가 내부적으로 폴링), 패널을
// 닫거나 다른 논문으로 바꾼 뒤 응답이 와도 화면에 반영되지 않도록 요청 토큰으로 막는다.
async function openPaperTagEditor(doc) {
  const ontology = await fetchPaperTagOntology()
  const roles = ontology.roles || {}
  const current = doc.metadata?.paper_tags || {}
  const selected = {
    primary_topic: new Set((current.primary_topics || []).map(item => item.name || item)),
    domain: new Set((current.domains || []).map(item => item.name || item)),
    method: new Set((current.methods || []).map(item => item.name || item)),
  }
  const labels = { primary_topic: '핵심 주제', domain: '적용 분야', method: '방법' }
  const modal = document.createElement('div')
  modal.className = 'custom-confirm-modal-wrapper paper-tag-editor-wrap'
  modal.innerHTML = `<div class="custom-confirm-modal paper-tag-editor"><div class="custom-confirm-modal-header"><span class="custom-confirm-modal-title">${escapeHtml(workspaceModeController.getMode() === 'general' ? t('library:tags.editDocumentTitle') : t('library:tags.editPaperTitle'))}</span></div><div class="custom-confirm-modal-body paper-tag-editor-body">${Object.entries(roles).map(([role, names]) => `<fieldset class="paper-tag-fieldset"><legend>${labels[role] || role}</legend><div class="paper-tag-options">${names.map((name, index) => `<label><input type="checkbox" data-role="${role}" value="${escapeHtml(name)}" ${selected[role]?.has(name) ? 'checked' : ''}><span>${escapeHtml(name)}</span></label>`).join('')}</div></fieldset>`).join('')}</div><div class="custom-confirm-modal-footer"><button class="custom-confirm-btn cancel-btn">취소</button><button class="custom-confirm-btn confirm-btn primary-btn">저장</button></div></div>`
  document.body.appendChild(modal)
  return new Promise(resolve => {
    const close = result => { modal.classList.remove('active'); setTimeout(() => { modal.remove(); resolve(result) }, 200) }
    modal.querySelector('.cancel-btn').addEventListener('click', () => close(null))
    modal.addEventListener('click', e => { if (e.target === modal) close(null) })
    modal.querySelector('.confirm-btn').addEventListener('click', async () => {
      const payload = { primary_topics: [], domains: [], methods: [] }
      modal.querySelectorAll('input:checked').forEach(input => {
        const field = input.dataset.role === 'primary_topic' ? 'primary_topics' : input.dataset.role === 'domain' ? 'domains' : 'methods'
        payload[field].push(input.value)
      })
      if (!payload.primary_topics.length) { showToast('핵심 주제를 하나 이상 선택해 주세요.', 'warning'); return }
      try {
        const result = await updatePaperTags(doc.id, payload)
        close(result)
      } catch (err) { showToast(err.message || '태그 저장 실패', 'error') }
    })
    setTimeout(() => modal.classList.add('active'), 10)
  })
}

function renderStructuredPaperTags(metadata) {
  const tags = metadata?.paper_tags
  if (!tags) return (metadata?.categories || []).map(name => `<span class="lib-detail-tag">${escapeHtml(name)}</span>`).join('')
  const dedupeItems = lists => {
    const seen = new Set()
    const out = []
    for (const list of lists) {
      for (const item of list || []) {
        const name = String(item?.name || item || '').trim()
        if (!name || seen.has(name.toLowerCase())) continue
        seen.add(name.toLowerCase())
        out.push(item)
      }
    }
    return out
  }
  const groups = [
    ['핵심', tags.primary_topics || []],
    ['분야', dedupeItems([tags.domains, tags.subdomains])],
    ['방법', dedupeItems([tags.methods, tags.specific_methods])],
  ]
  return groups.flatMap(([label, items]) => items.map(item => {
    const name = item.name || item
    const evidence = item.evidence ? ` title="${escapeHtml(item.evidence)}"` : ''
    return `<span class="lib-detail-tag"${evidence}><small>${label}</small>${escapeHtml(name)}</span>`
  })).join('')
}

async function loadLibraryDetailOverview(doc) {
  const total = doc.total_pages || 1
  const translated = doc.translated_pages?.length || 0
  const pct = Math.round((translated / total) * 100)
  const status = getLibraryDocStatus(doc)
  const statusLabel = { unread: '읽지 않음', reading: '읽는 중', finished: '완료' }[status] || status
  const addedDate = formatDocAddedDate(doc.created_at)

  const isGeneralDocument = (doc.document_mode || 'research') === 'general'
  const citationBarEl = $('lib-detail-citation-bar')
  if (citationBarEl) {
    citationBarEl.replaceChildren()
    citationBarEl.classList.toggle('hidden', isGeneralDocument)
    if (!isGeneralDocument) {
      const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
      citationBarEl.append(createOverleafActionGroup({
        t,
        onCopyBibtex: btn => copyDocumentBibtex(doc, { showToast, button: btn }),
        onCopyCite: btn => copyDocumentCite(doc, { showToast, button: btn }),
        onDownloadBib: () => downloadDocumentCitation(doc.id, 'bibtex', { showToast }),
        onExportObsidian: () => researchWorkflowsController.openObsidianExportModal({
          mode: 'single',
          docId: doc.id,
          docTitle: displayTitle,
        }),
      }))
    }
  }
  const bibEditBtn = $('lib-detail-bib-edit-btn')
  if (bibEditBtn) {
    bibEditBtn.textContent = t('library:bibliography.editAction')
    bibEditBtn.classList.toggle('hidden', isGeneralDocument)
    bibEditBtn.onclick = () => {
      openDetailBibliographyEditor({
        doc,
        bibliography: doc.metadata?.bibliography || {},
        showToast,
        onSaved: result => {
          if (result?.metadata) doc.metadata = result.metadata
          else if (result?.bibliography) doc.metadata = { ...(doc.metadata || {}), bibliography: result.bibliography }
          const cached = currentLibraryDocs.find(item => item.id === doc.id)
          if (cached) cached.metadata = doc.metadata
          populateDetailQuickInfoBibliography(result?.bibliography || doc.metadata?.bibliography || {}, formatNumber)
        },
      })
    }
  }
  const quickInfoEl = $('lib-detail-quickinfo')
  if (quickInfoEl) {
    const commonInfo = `
      <dt>등록일</dt><dd>${escapeHtml(addedDate)}</dd>
      <dt>페이지</dt><dd>${total}p</dd>
      <dt>번역 진행률</dt><dd>${pct}%</dd>
      <dt>상태</dt><dd>${escapeHtml(statusLabel)}</dd>`
    quickInfoEl.innerHTML = isGeneralDocument
      ? `<dt>문서 종류</dt><dd>${escapeHtml(workspaceModeController.getTypeLabel('general', doc.document_type || 'other'))}</dd>${commonInfo}`
      : `<dt>${escapeHtml(t('library:bibliography.citekey'))}</dt><dd id="lib-detail-qi-citekey">불러오는 중…</dd>
         <dt>${escapeHtml(t('library:bibliography.authors'))}</dt><dd id="lib-detail-qi-authors">불러오는 중…</dd>
         <dt>${escapeHtml(t('library:bibliography.year'))}</dt><dd id="lib-detail-qi-year">불러오는 중…</dd>
         <dt>Venue</dt><dd id="lib-detail-qi-venue">불러오는 중…</dd>${commonInfo}
         <dt>DOI</dt><dd id="lib-detail-qi-doi">불러오는 중…</dd>
         <dt>ArXiv</dt><dd id="lib-detail-qi-arxiv">불러오는 중…</dd>
         <dt>Citations</dt><dd id="lib-detail-qi-citations">불러오는 중…</dd>`
  }
  // Venue/DOI/ArXiv/Citations는 문서 자체에 저장된 필드가 없어 OpenAlex 제목
  // 검색으로 채운다(서버가 첫 조회 때만 검색하고 이후엔 캐시 반환 - services/
  // reference_linker.py resolve_paper_metadata). 못 찾은 필드는 "—"로 표시하고
  // 지어내지 않는다.
  const myBiblioToken = ++libraryDetailBiblioReqToken
  if (!isGeneralDocument) fetchLibraryBibliography(doc.id).then(biblio => {
    if (myBiblioToken !== libraryDetailBiblioReqToken) return
    doc.metadata = { ...(doc.metadata || {}), bibliography: biblio }
    const cached = currentLibraryDocs.find(item => item.id === doc.id)
    if (cached) cached.metadata = { ...(cached.metadata || {}), bibliography: biblio }
    populateDetailQuickInfoBibliography(biblio, formatNumber)
  }).catch(err => {
    if (myBiblioToken !== libraryDetailBiblioReqToken) return
    console.error('서지 정보 로드 실패:', err)
    populateDetailQuickInfoBibliography(doc.metadata?.bibliography || {}, formatNumber)
  })

  const tagsEl = $('lib-detail-tags')
  if (!isGeneralDocument && tagsEl) {
    tagsEl.innerHTML = renderStructuredPaperTags(doc.metadata) || `<p class="lib-detail-empty" style="padding:0">지정된 태그가 없습니다.</p>`
  }
  const tagsEditBtn = $('lib-detail-tags-edit-btn')
  if (tagsEditBtn) tagsEditBtn.classList.toggle('hidden', isGeneralDocument)
  if (tagsEditBtn) tagsEditBtn.onclick = async () => {
    try {
      const result = await openPaperTagEditor(doc)
      if (!result) return
      doc.metadata = result.metadata
      libraryDetailDoc = doc
      loadLibraryDetailOverview(doc)
      showToast('태그를 저장했습니다.', 'success')
      await renderLibrary()
    } catch (err) { showToast(err.message || '태그 편집기를 열지 못했습니다.', 'error') }
  }
  const tagsAiBtn = $('lib-detail-tags-ai-btn')
  if (tagsAiBtn) tagsAiBtn.classList.toggle('hidden', isGeneralDocument)
  if (!isGeneralDocument && tagsAiBtn) tagsAiBtn.onclick = async () => {
    const ok = await showCustomConfirm('사용자 지정 태그를 최신 AI 분류 결과로 교체할까요?', { title: 'AI 태그 재분류', confirmText: '재분류', danger: false })
    if (!ok) return
    try {
      const result = await reclassifyPaperTags(doc.id)
      doc.metadata = result.metadata
      libraryDetailDoc = doc
      loadLibraryDetailOverview(doc)
      showToast('태그를 다시 분류했습니다.', 'success')
      await renderLibrary()
    } catch (err) { showToast(err.message || '태그 재분류 실패', 'error') }
  }

  const userTagsHeading = $('lib-detail-user-tags-heading')
  if (userTagsHeading) userTagsHeading.textContent = t('library:userTags.heading')
  const userTagAddBtn = $('lib-detail-user-tag-add-btn')
  if (userTagAddBtn) userTagAddBtn.textContent = t('library:userTags.addBtn')
  renderDetailUserTagsSection({
    listEl: $('lib-detail-user-tags'),
    formEl: $('lib-detail-user-tag-form'),
    inputEl: $('lib-detail-user-tag-input'),
    datalistEl: $('lib-detail-user-tag-suggestions'),
    doc,
    allDocs: currentLibraryDocs,
    showToast,
    t,
    onSaveTags: async (nextTags) => {
      const result = await putDocumentUserTags(doc.id, nextTags)
      const persistedTags = normalizeUserTagsList(result?.user_tags ?? nextTags)
      doc.metadata = result?.metadata || { ...(doc.metadata || {}), user_tags: persistedTags }
      const cached = currentLibraryDocs.find(item => item.id === doc.id)
      if (cached) cached.metadata = doc.metadata
      const userTagDefs = renderLibraryUserTagFilters(currentLibraryDocs)
      updateLibraryCategoryFilterVisibility(libraryCategoryFilters?.childElementCount > 0, userTagDefs.length > 0)
      if (isLibrarySearchActive) {
        const existingItem = Array.from(
          libraryGrid?.querySelectorAll('.doc-card[data-id], .doc-list-row[data-id]') || []
        ).find(el => el.dataset.id === doc.id)
        if (existingItem) {
          const createItem = !isMinimalUi() && libraryViewMode === 'list' ? createDocListRow : createDocCard
          existingItem.replaceWith(createItem(cached || doc))
        }
      } else {
        filterLibraryCards(currentLibraryDocs, { animateFlip: false })
      }
      showToast(t('library:userTags.saved'), 'success')
      return persistedTags
    },
  })

  const myToken = ++libraryDetailSummaryReqToken
  const summaryEl = $('lib-detail-summary-text')
  if (summaryEl) summaryEl.innerHTML = skeletonLines('AI 요약을 불러오는 중…')
  try {
    const targetLang = getTranslationOptions().targetLang
    const data = await fetchPrimer(doc.id, targetLang)
    if (myToken !== libraryDetailSummaryReqToken) return
    const text = adaptiveBriefingSummary(data) || data.hook || data.feynman || data.lineage || ''
    if (summaryEl) {
      summaryEl.innerHTML = text
        ? escapeHtml(text).replace(/\n/g, '<br>')
        : `<p class="lib-detail-summary-loading">아직 생성된 요약이 없습니다.</p>`
    }
  } catch (err) {
    if (myToken !== libraryDetailSummaryReqToken) return
    console.error('AI 요약 로드 실패:', err)
    if (summaryEl) summaryEl.innerHTML = `<p class="lib-detail-summary-error">${icon('alertTriangle', 16, 'aria-hidden="true"')} AI 요약을 불러오지 못했습니다.</p>`
  }
}

// 메모 탭: 서버 API가 아니라 문서별 localStorage(easypaper_memos_*)에서 바로 읽는다
// (loadMemos는 이미 메모/하이라이트 목록 화면(renderAnnotationsBrowser)이 쓰는 함수).
function loadLibraryDetailNotes(doc) {
  const section = $('lib-detail-panel-notes')
  const countEl = $('lib-detail-tab-count-notes')
  if (!section) return

  const memosByPage = loadMemos(doc.id)
  const items = []
  Object.keys(memosByPage).forEach(pageKey => {
    const pageNum = parseInt(pageKey.replace('page_', ''), 10)
    if (isNaN(pageNum)) return
    memosByPage[pageKey].forEach(memo => items.push({ pageNum, memo }))
  })
  items.sort((a, b) => String(b.memo.id).localeCompare(String(a.memo.id)))

  if (countEl) { countEl.textContent = String(items.length); countEl.classList.toggle('hidden', items.length === 0) }

  if (items.length === 0) {
    section.innerHTML = `<p class="lib-detail-empty">${escapeHtml((doc.document_mode || 'research') === 'general' ? t('library:detail.emptyMemosDocument') : t('library:detail.emptyMemosPaper'))}</p>`
    return
  }
  section.innerHTML = items.map((entry, i) => {
    const text = (entry.memo.content && entry.memo.content.trim()) || entry.memo.sentenceText || '(내용 없음)'
    return `
      <div class="lib-detail-list-item" data-idx="${i}">
        <div class="lib-detail-list-item-meta">${entry.pageNum}페이지</div>
        <div class="lib-detail-list-item-text">${escapeHtml(truncateForList(text, 90))}</div>
      </div>
    `
  }).join('')
  section.querySelectorAll('.lib-detail-list-item').forEach((item, i) => {
    item.addEventListener('click', () => {
      const entry = items[i]
      closeLibraryDetailPanel()
      openAnnotationTarget(doc, entry.pageNum)
    })
  })
}

// "질문" 탭: 문서별 질문 개수를 직접 세는 API/필드가 없어(메시지 단위 카운트는
// 제공되지 않음), 이 문서에 대해 나눈 AI 대화 목록으로 대체한다.
async function loadLibraryDetailQuestions(doc) {
  const section = $('lib-detail-panel-questions')
  const countEl = $('lib-detail-tab-count-questions')
  if (!section) return
  section.innerHTML = `<p class="lib-detail-empty">불러오는 중…</p>`
  try {
    const sessions = (await listConversationsAPI({ kind: 'document', target: doc.id })) || []
    if (countEl) { countEl.textContent = String(sessions.length); countEl.classList.toggle('hidden', sessions.length === 0) }
    if (sessions.length === 0) {
      section.innerHTML = `<p class="lib-detail-empty">${escapeHtml((doc.document_mode || 'research') === 'general' ? t('library:detail.emptyChatsDocument') : t('library:detail.emptyChatsPaper'))}</p>`
      return
    }
    section.innerHTML = sessions.map((s, i) => `
      <div class="lib-detail-list-item" data-idx="${i}">
        <div class="lib-detail-list-item-meta">${escapeHtml(formatChatSessionTime(s.last_message_at))}</div>
        <div class="lib-detail-list-item-text">${escapeHtml(s.title || '')}</div>
      </div>
    `).join('')
    section.querySelectorAll('.lib-detail-list-item').forEach(item => {
      item.addEventListener('click', async () => {
        try {
          closeLibraryDetailPanel()
          await aiPanel?.open({ target: { kind: 'document', id: doc.id, label: doc.metadata?.title || doc.filename }, conversationId: sessions[Number(item.dataset.idx)].id })
        } catch {
          showToast('대화를 열 수 없습니다.', 'error')
        }
      })
    })
  } catch (err) {
    console.error('AI 대화 목록 로드 실패:', err)
    section.innerHTML = `<p class="lib-detail-empty" style="color:var(--error)">대화 목록을 불러오지 못했습니다.</p>`
  }
}

// "관련 자료" 탭: 지식 그래프에서 이 논문(paper:{id}) 노드와 직접 연결된 이웃(인용/카테고리/
// 개념/메모/Figure)을 보여준다. 전체 그래프를 한 번만 불러와 캐시하고(renderLibrary가 무효화),
// 문서 하나마다 새 API를 만들지 않는다.
async function getLibraryGraphForDetail() {
  if (!libraryGraphCacheForDetail) {
    libraryGraphCacheForDetail = await fetchLibraryGraph()
  }
  return libraryGraphCacheForDetail
}

async function loadLibraryDetailRelated(doc) {
  const section = $('lib-detail-panel-related')
  const countEl = $('lib-detail-tab-count-related')
  if (!section) return
  section.innerHTML = `<p class="lib-detail-empty">불러오는 중…</p>`
  try {
    const graph = await getLibraryGraphForDetail()
    const nodeId = `paper:${doc.id}`
    const nodesById = new Map((graph.nodes || []).map(n => [n.id, n]))
    const neighborIds = new Set()
    ;(graph.edges || []).forEach(e => {
      if (e.source === nodeId) neighborIds.add(e.target)
      else if (e.target === nodeId) neighborIds.add(e.source)
    })
    const neighbors = Array.from(neighborIds).map(id => nodesById.get(id)).filter(Boolean)

    if (countEl) { countEl.textContent = String(neighbors.length); countEl.classList.toggle('hidden', neighbors.length === 0) }

    if (neighbors.length === 0) {
      section.innerHTML = `<p class="lib-detail-empty">아직 연결된 논문/개념이 없습니다.</p>`
      return
    }
    const typeLabel = { paper: '논문', concept: '개념', note: '메모', figure: 'Figure' }
    section.innerHTML = neighbors.map((n, i) => `
      <div class="lib-detail-list-item" data-idx="${i}">
        <div class="lib-detail-list-item-meta">${escapeHtml(typeLabel[n.type] || n.type || '')}</div>
        <div class="lib-detail-list-item-text">${escapeHtml(n.label || '')}</div>
      </div>
    `).join('')
    section.querySelectorAll('.lib-detail-list-item').forEach((item, i) => {
      item.addEventListener('click', async () => {
        const n = neighbors[i]
        if (n.type !== 'paper') return
        try {
          const targetDoc = await fetchLibraryDoc(n.id.replace('paper:', ''))
          closeLibraryDetailPanel()
          openLibraryDetailPanel(targetDoc)
        } catch {
          showToast('논문 정보를 불러오지 못했습니다.', 'error')
        }
      })
    })
  } catch (err) {
    console.error('관련 자료 로드 실패:', err)
    section.innerHTML = `<p class="lib-detail-empty" style="color:var(--error)">관련 정보를 불러오지 못했습니다.</p>`
  }
}

function libraryRowMenuActions(doc, displayTitle) {
  const docMode = doc.document_mode || 'research'
  if (docMode === 'general' || state.currentLibraryTab === 'trash') return {}
  return {
    onCopyBibtex: () => copyDocumentBibtex(doc, { showToast }),
    onCopyCite: () => copyDocumentCite(doc, { showToast }),
    onExportObsidian: () => researchWorkflowsController.openObsidianExportModal({
      mode: 'single',
      docId: doc.id,
      docTitle: displayTitle,
    }),
  }
}

function createDocListRow(doc) {
  const d = prepareDocItemHtml(doc)
  const docMode = doc.document_mode || 'research'

  // 리스트 뷰도 카드 뷰와 마찬가지로 최대 2개만 보여주고 나머지는 "+N"으로 요약한다.
  const listUserTagsHtml = buildCardUserTagsHtml(doc, { maxShown: 2, escapeHtml, t })
  let listTagsHtml = ''
  if (d.categories.length > 0 || listUserTagsHtml) {
    const shown = d.categories.slice(0, 2)
    const restCount = d.categories.length - shown.length
    listTagsHtml = `<div class="doc-card-tags">` +
      shown.map(cat => `<span class="doc-card-tag">${escapeHtml(cat)}</span>`).join('') +
      (restCount > 0 ? `<span class="doc-card-tag">+${restCount}</span>` : '') +
      listUserTagsHtml +
      `</div>`
  }

  const row = document.createElement('div')
  row.className = 'doc-list-row'
  row.dataset.id = doc.id
  row.dataset.documentMode = docMode
  row.innerHTML = `
    ${d.compareCheckHtml}
    ${d.checkBtnHtml}
    <div class="doc-list-title" title="${escapeHtml(doc.filename)}">${escapeHtml(d.displayTitle)}</div>
    ${documentTypeChipHtml(doc)}
    ${listTagsHtml}
    <div class="doc-card-meta">
      ${d.dateHtml}<span class="meta-dot"></span><span class="doc-meta-chip">${doc.total_pages || 0}p</span>
    </div>
    <div class="doc-list-progress-slot">${d.progressHtml}</div>
    <div class="doc-card-cta">
      <div class="doc-icon-actions">${d.iconActionsHtml}</div>
      ${d.ctaBtnHtml}
    </div>`
  wireDocItemEvents(row, doc, d.displayTitle)
  enhanceLibraryRow(row, libraryRowMenuActions(doc, d.displayTitle))
  return row
}

// ── 논문 미리보기(빠른 보기) 팝업 ──────────────────────────
let docPreviewCurrentDoc = null

function showDocPreview(doc) {
  docPreviewCurrentDoc = doc
  const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
  docPreviewTitle.textContent = displayTitle

  // 표지 이미지 생성 실패(손상된 PDF 등) 시 깨진 이미지 아이콘 대신 정돈된 문서 아이콘 플레이스홀더를 표시한다.
  const hero = docPreviewCoverImg.closest('.doc-preview-hero')
  docPreviewCoverImg.classList.remove('hidden')
  hero?.classList.remove('is-fallback')
  docPreviewCoverImg.onerror = () => {
    docPreviewCoverImg.classList.add('hidden')
    hero?.classList.add('is-fallback')
  }
  docPreviewCoverImg.src = `/api/library/${doc.id}/cover?v=2`
  docPreviewPages.textContent = `${doc.total_pages || 1}p`

  const categories = doc.metadata?.categories || []
  docPreviewTags.innerHTML = categories.map(cat => `<span>${escapeHtml(cat)}</span>`).join('')

  const date = formatDocAddedDate(doc.created_at)
  const translated = doc.translated_pages?.length || 0
  const total = doc.total_pages || 1
  docPreviewMeta.textContent = `등록 ${date} · 번역 ${translated}/${total}p`

  docPreviewOverlay.classList.remove('hidden')
}

function hideDocPreview() {
  docPreviewOverlay.classList.add('hidden')
  docPreviewCurrentDoc = null
}

if (docPreviewClose) docPreviewClose.addEventListener('click', hideDocPreview)
if (docPreviewOverlay) {
  docPreviewOverlay.addEventListener('click', (e) => {
    if (e.target === docPreviewOverlay) hideDocPreview()
  })
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && docPreviewOverlay && !docPreviewOverlay.classList.contains('hidden')) {
    hideDocPreview()
  }
})

if (docPreviewOpenBtn) {
  docPreviewOpenBtn.addEventListener('click', () => {
    const doc = docPreviewCurrentDoc
    if (!doc) return
    // 트랜지션 콜백에는 팝업을 닫는 즉각적인 DOM 변경만 넣는다 - openFromLibrary
    // 전체(PDF 로드 + 페이지 렌더링)를 콜백 안에 넣고 기다리면, 뷰 트랜지션이
    // "이후 상태" 스냅샷을 로딩이 다 끝날 때까지 못 찍어서 그 사이 화면이 멈춘
    // 것처럼 보이고 뷰어 진입이 오히려 훨씬 느리게 느껴진다. 팝업 닫힘만 짧게
    // 트랜지션으로 처리하고, 문서 로딩은 기존과 동일하게 곧장 진행해 원래의
    // 점진적 로딩 표시(스피너 등)가 그대로 보이도록 한다.
    if (document.startViewTransition) {
      document.startViewTransition(() => { hideDocPreview() })
    } else {
      hideDocPreview()
    }
    openFromLibrary(doc)
  })
}

// ── 읽기 전 브리핑(Reading Primer) 모달 ──────────────────────
// mode: 'gate'면 논문을 처음 열 때 뷰어 진입을 가로막는 형태로 뜨며
// (건너뛰기/읽으러 가기 둘 다 통과), 'toolbar'면 뷰어 툴바에서 언제든
// 다시 열어보는 형태로 뜬다(닫기 버튼 하나만 노출). 어느 모드든 모달이
// 닫히는 시점에 resolve되는 프로미스를 반환한다.
let primerResolve = null

function hidePrimerModal(result) {
  const wasGate = primerCurrentMode === 'gate'
  closeOverlayModal(primerModal)
  unmountPrimerVisual()
  if (wasGate) notifyWorkspace('gate-modal', { open: false })
  if (primerResolve) {
    const resolve = primerResolve
    primerResolve = null
    resolve(result)
  }
}

// 섹션이 계보/파인만 설명/실험 흐름/용어집/관련 논문까지 늘어나 세로로 나열하면
// 모달이 너무 길어지므로 탭 구조로 나눈다. 개요 탭은 항상 노출하고, 나머지
// 탭은 해당 데이터가 없으면(예: 논문이 새 용어를 안 만든 경우 용어집) 탭
// 버튼 자체를 숨겨 탭바가 지저분해지지 않게 한다.
function switchPrimerTab(tabName) {
  document.querySelectorAll('.primer-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName)
  })
  document.querySelectorAll('.primer-tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.dataset.panel === tabName)
  })
  $('primer-visual')?.classList.toggle('hidden', tabName !== 'overview')
}

function leavePrimerForPage(page) {
  if (primerCurrentMode === 'gate') return hidePrimerModal({ page })
  hidePrimerModal()
  dispatchA2uiLocalAction({ name: 'jump_page', page_num: page }, { surfaceKind: 'viewer', docId: primerCurrentDoc.id })
}

// This tab goes on with its own paper. The other one gets a tab, an address and an AI chat of its own.
function leavePrimerForPaper(docId) {
  hidePrimerModal()
  notifyWorkspace('navigate', `#viewer?id=${encodeURIComponent(docId)}`)
}

let unmountPrimerVisual = () => {}
let primerVisualDocId = null

// The picture follows the text, stays while the text is regenerated, and leaves with the modal.
function showPrimerVisual(doc) {
  if (!primerResolve || primerCurrentDoc !== doc || primerVisualDocId === doc.id) return
  if (!briefVisualEnabled(doc.document_mode || state.currentDocumentMode)) return
  unmountPrimerVisual()
  const unmount = mountBriefVisual($('primer-visual'), {
    docId: doc.id,
    targetLang: getTranslationOptions().targetLang,
    totalPages: doc.total_pages ?? state.totalPages,
    onJumpPage: leavePrimerForPage,
  })
  primerVisualDocId = doc.id
  unmountPrimerVisual = () => {
    unmount()
    primerVisualDocId = null
    unmountPrimerVisual = () => {}
  }
}

function togglePrimerTabButton(tabName, visible) {
  const btn = primerTabsBar && primerTabsBar.querySelector(`.primer-tab-btn[data-tab="${tabName}"]`)
  if (btn) btn.classList.toggle('hidden', !visible)
}

if (primerTabsBar) {
  primerTabsBar.addEventListener('click', (e) => {
    const btn = e.target.closest('.primer-tab-btn')
    if (!btn || btn.classList.contains('hidden')) return
    switchPrimerTab(btn.dataset.tab)
  })
}

// 브리핑 텍스트는 LLM이 LaTeX($...$)나 마크다운(**볼드** 등)을 섞어 반환할 수
// 있으므로, 번역창과 동일한 formatTranslationHtml/applyKatexToElement 파이프라인을
// 통해 렌더링한다(기존에는 textContent/escapeHtml로만 표시해 원문 그대로 노출됐다).
function renderPrimerRichText(el, text) {
  if (!el) return
  el.innerHTML = formatTranslationHtml(text)
  applyKatexToElement(el)
}

function renderPrimerLineage(data) {
  if (data.lineage) {
    renderPrimerRichText(primerLineageText, data.lineage)
    primerLineageSection.classList.remove('hidden')
  } else {
    primerLineageSection.classList.add('hidden')
  }
  togglePrimerTabButton('lineage', !!data.lineage)
}

function renderPrimerFeynman(data) {
  if (data.feynman) {
    renderPrimerRichText(primerFeynmanText, data.feynman)
    primerFeynmanSection.classList.remove('hidden')
  } else {
    primerFeynmanSection.classList.add('hidden')
  }
  togglePrimerTabButton('feynman', !!data.feynman)
}

function renderPrimerExperimentFlow(data) {
  const flow = data.experiment_flow || []
  if (flow.length === 0) {
    primerExperimentSection.classList.add('hidden')
    primerExperimentFlow.innerHTML = ''
    togglePrimerTabButton('experiment', false)
    return
  }
  primerExperimentFlow.innerHTML = flow.map((step, i) => `
    <li class="primer-experiment-step">
      <div class="primer-experiment-step-num">${i + 1}</div>
      <div class="primer-experiment-step-body">
        <div class="primer-experiment-row"><span class="primer-experiment-tag">가설</span><span>${formatTranslationHtml(step.hypothesis)}</span></div>
        <div class="primer-experiment-row"><span class="primer-experiment-tag">방법</span><span>${formatTranslationHtml(step.method)}</span></div>
        <div class="primer-experiment-row"><span class="primer-experiment-tag">결과</span><span>${formatTranslationHtml(step.result)}</span></div>
      </div>
    </li>
  `).join('')
  primerExperimentSection.classList.remove('hidden')
  togglePrimerTabButton('experiment', true)
  applyKatexToElement(primerExperimentFlow)
}

function renderPrimerGlossary(data) {
  const glossary = data.glossary || []
  if (glossary.length === 0) {
    primerGlossarySection.classList.add('hidden')
    primerGlossary.innerHTML = ''
    togglePrimerTabButton('glossary', false)
    return
  }
  primerGlossary.innerHTML = glossary.map(g => `
    <details class="primer-glossary-item">
      <summary class="primer-glossary-term">${formatTranslationHtml(g.term)}</summary>
      <p class="primer-glossary-def">${formatTranslationHtml(g.definition)}</p>
    </details>
  `).join('')
  primerGlossarySection.classList.remove('hidden')
  togglePrimerTabButton('glossary', true)
  applyKatexToElement(primerGlossary)
}

function renderPrimerCitationGraph(container, citationGraph) {
  const section = primerGraphSection
  const libraryMatches = (citationGraph && citationGraph.library) || []
  const externalMatches = (citationGraph && citationGraph.external) || []
  const nodes = [
    ...libraryMatches.map(m => ({ ...m, kind: 'library' })),
    ...externalMatches.map(m => ({ ...m, kind: 'external' })),
  ]
  if (nodes.length === 0) {
    section.classList.add('hidden')
    container.innerHTML = ''
    togglePrimerTabButton('graph', false)
    return
  }
  section.classList.remove('hidden')
  togglePrimerTabButton('graph', true)

  const width = 460, height = 280, cx = width / 2, cy = height / 2
  const nodeR = 40, centerR = 32
  const radius = Math.min(width, height) / 2 - nodeR - 4
  const angleStep = (2 * Math.PI) / nodes.length
  const positioned = nodes.map((n, i) => {
    const angle = -Math.PI / 2 + i * angleStep
    return { ...n, x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) }
  })

  const truncate = (s, n) => (s && s.length > n) ? `${s.slice(0, n)}…` : (s || '')
  let svg = `<svg viewBox="0 0 ${width} ${height}" class="primer-graph-svg">`
  for (const n of positioned) {
    svg += `<line x1="${cx}" y1="${cy}" x2="${n.x}" y2="${n.y}" class="primer-graph-edge" />`
  }
  svg += `<circle cx="${cx}" cy="${cy}" r="${centerR}" class="primer-graph-node primer-graph-node-center" />`
  svg += `<text x="${cx}" y="${cy}" class="primer-graph-node-text primer-graph-node-text-center">이 논문</text>`
  positioned.forEach((n, i) => {
    const cls = n.kind === 'library' ? 'primer-graph-node-library' : 'primer-graph-node-external'
    svg += `<g class="primer-graph-node-group" data-idx="${i}">`
    svg += `<circle cx="${n.x}" cy="${n.y}" r="${nodeR}" class="primer-graph-node ${cls}" />`
    svg += `<text x="${n.x}" y="${n.y}" class="primer-graph-node-text">${escapeHtml(truncate(n.title, 16))}</text>`
    svg += `</g>`
  })
  svg += `</svg>`
  container.innerHTML = svg

  container.querySelectorAll('.primer-graph-node-group').forEach(g => {
    g.addEventListener('click', () => {
      const n = positioned[parseInt(g.dataset.idx, 10)]
      if (n.kind === 'library') {
        leavePrimerForPaper(n.doc_id)
      } else if (n.url) {
        window.open(n.url, '_blank', 'noopener')
      }
    })
  })
}

function setPrimerModeCopy(isOverview) {
  const setSectionLabel = (section, value) => {
    const label = section?.querySelector('.primer-label span:last-child')
    if (label) label.textContent = value
  }
  const setTabLabel = (tab, value) => {
    const button = primerTabsBar?.querySelector(`[data-tab="${tab}"]`)
    if (button) button.textContent = value
  }
  const loadingText = primerLoading?.querySelector('p')
  const errorText = primerError?.querySelector('p')
  if (loadingText) loadingText.textContent = isOverview ? '문서 개요를 준비하고 있어요…' : '읽기 전 브리핑을 준비하고 있어요…'
  if (errorText) errorText.textContent = isOverview ? '문서 개요를 불러오지 못했습니다.' : '브리핑을 불러오지 못했습니다.'
  setSectionLabel(primerQuestionsSection, isOverview ? '문서 유형별 빠른 질문' : '읽기 전에 스스로 답해보기')
  setSectionLabel(primerChecklistSection, isOverview ? '전제 조건·주의사항·핵심 지표' : '읽으면서 확인할 것')
  setSectionLabel(primerLineageSection, isOverview ? '문서 구조' : '이 논문의 연구 계보')
  setSectionLabel(primerFeynmanSection, isOverview ? '핵심 내용' : '파인만 기법으로 쉽게 이해하기')
  setTabLabel('lineage', isOverview ? '문서 구조' : '계보')
  setTabLabel('feynman', isOverview ? '핵심 내용' : '쉽게 이해하기')
}

function renderPrimerContent(doc, data) {
  const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
  const primerLang = data?.target_lang || getTranslationOptions().targetLang
  const isAdaptive = hasAdaptiveBriefing(data)
  if (primerAdaptiveSections) {
    primerAdaptiveSections.classList.toggle('hidden', !isAdaptive)
    primerAdaptiveSections.innerHTML = isAdaptive ? renderAdaptiveBriefingHtml(data, {
      totalPages: doc.total_pages ?? state.totalPages, finished: doc.metadata?.read === true, askable: Boolean(shellAiPanel()),
    }) : ''
    if (isAdaptive) {
      applyLanguageAttributes(primerAdaptiveSections, primerLang)
      primerAdaptiveSections.querySelectorAll('.primer-adaptive-content').forEach(node => {
        applyLanguageAttributes(node, primerLang)
      })
    }
  }
  primerTabsBar?.classList.toggle('hidden', isAdaptive)
  document.querySelectorAll('.primer-tab-panel').forEach(panel => panel.classList.toggle('hidden', isAdaptive))
  if (isAdaptive) {
    $('primer-visual')?.classList.remove('hidden')
    primerTitle.textContent = displayTitle
    if (primerEyebrow) primerEyebrow.textContent = data.length_policy === 'long' ? t('common:briefing.sampledTitle') : t('common:briefing.title')
    applyKatexToElement(primerAdaptiveSections)
    return
  }
  const isOverview = data.document_overview === true
  setPrimerModeCopy(isOverview)
  primerTitle.textContent = displayTitle
  if (primerEyebrow) primerEyebrow.textContent = isOverview ? '문서 개요' : '읽기 전 브리핑'

  if (data.hook) {
    renderPrimerRichText(primerHookText, data.hook)
    applyLanguageAttributes(primerHookText, primerLang)
    primerHookSection.classList.remove('hidden')
  } else {
    primerHookSection.classList.add('hidden')
  }

  const questions = data.questions || []
  primerQuestions.innerHTML = questions.map(q => `<li>${formatTranslationHtml(q)}</li>`).join('')
  applyLanguageAttributes(primerQuestions, primerLang)
  primerQuestionsSection.classList.toggle('hidden', questions.length === 0)
  applyKatexToElement(primerQuestions)

  const checklist = data.checklist || []
  primerChecklist.innerHTML = checklist.map(c => `<li>${formatTranslationHtml(c)}</li>`).join('')
  applyLanguageAttributes(primerChecklist, primerLang)
  primerChecklistSection.classList.toggle('hidden', checklist.length === 0)
  applyKatexToElement(primerChecklist)

  if (data.figure) {
    primerFigureImg.src = `/api/library/${doc.id}/primer-figure?ts=${Date.now()}`
    primerFigureSection.classList.remove('hidden')
  } else {
    primerFigureSection.classList.add('hidden')
  }

  renderPrimerLineage(data)
  applyLanguageAttributes(primerLineageText, primerLang)
  renderPrimerFeynman(data)
  applyLanguageAttributes(primerFeynmanText, primerLang)
  renderPrimerExperimentFlow(data)
  applyLanguageAttributes(primerExperimentFlow, primerLang)
  renderPrimerGlossary(data)
  applyLanguageAttributes(primerGlossary, primerLang)
  renderPrimerCitationGraph(primerGraph, data.citation_graph)

  switchPrimerTab('overview')
}

// 재생성 버튼 클릭 시 현재 보고 있던 문서/모드로 다시 로드할 수 있도록 기억해둔다.
let primerCurrentDoc = null
let primerCurrentMode = 'gate'

function _loadPrimerInto(doc, dataPromise) {
  // 이미 캐시된 브리핑은 fetch가 수십~수백ms 안에 끝나는 경우가 많다. 그때마다
  // 로딩 화면을 곧장 띄웠다 지우면 눈 깜짝할 사이에 스피너가 번쩍이는 flicker로
  // 보인다. 응답이 실제로 늦어질 때만(200ms 초과) 로딩 상태를 노출한다.
  let settled = false
  const loadingTimer = window.setTimeout(() => {
    if (settled) return
    primerLoading.classList.remove('hidden')
    primerError.classList.add('hidden')
    primerBody.classList.add('hidden')
  }, 200)

  return dataPromise
    .then(data => {
      settled = true
      window.clearTimeout(loadingTimer)
      renderPrimerContent(doc, data)
      primerLoading.classList.add('hidden')
      primerError.classList.add('hidden')
      primerBody.classList.remove('hidden')
      showPrimerVisual(doc)
    })
    .catch(err => {
      settled = true
      window.clearTimeout(loadingTimer)
      console.error('브리핑 로드 실패:', err)
      primerLoading.classList.add('hidden')
      primerBody.classList.add('hidden')
      primerError.classList.remove('hidden')
    })
}

async function showPrimerModal(doc, { mode = 'gate' } = {}) {
  primerCurrentDoc = doc
  primerCurrentMode = mode
  if (isDocumentRuntime) await syncParentAppearance()
  if (mode === 'gate') notifyWorkspace('gate-modal', { open: true })
  return new Promise((resolve) => {
    primerResolve = resolve
    openOverlayModal(primerModal)
    primerSkipBtn.classList.toggle('hidden', mode !== 'gate')
    primerContinueBtn.textContent = mode === 'gate' ? '읽으러 가기' : '닫기'

    const targetLang = getTranslationOptions().targetLang
    const isOverview = (doc.document_mode || state.currentDocumentMode) === 'general'
    setPrimerModeCopy(isOverview)
    if (primerEyebrow) primerEyebrow.textContent = isOverview ? '문서 개요' : '읽기 전 브리핑'
    _loadPrimerInto(doc, fetchPrimer(doc.id, targetLang))
  })
}

async function regenerateCurrentPrimer() {
  if (!primerCurrentDoc || (primerRegenerateBtn && primerRegenerateBtn.disabled)) return
  const doc = primerCurrentDoc
  const targetLang = getTranslationOptions().targetLang

  if (primerRegenerateBtn) {
    primerRegenerateBtn.disabled = true
    primerRegenerateBtn.classList.add('is-loading')
  }
  try {
    await regeneratePrimer(doc.id, targetLang)
    await _loadPrimerInto(doc, fetchPrimer(doc.id, targetLang))
  } catch (err) {
    console.error('브리핑 재생성 실패:', err)
    primerLoading.classList.add('hidden')
    primerError.classList.remove('hidden')
  } finally {
    if (primerRegenerateBtn) {
      primerRegenerateBtn.disabled = false
      primerRegenerateBtn.classList.remove('is-loading')
    }
  }
}

if (primerAdaptiveSections) {
  bindAdaptiveBriefing(primerAdaptiveSections, {
    paper: () => ({ id: primerCurrentDoc.id, label: primerTitle.textContent }),
    panel: () => shellAiPanel(),
    onJumpPage: leavePrimerForPage,
    onOpenPaper: leavePrimerForPaper,
  })
}
if (primerRegenerateBtn) primerRegenerateBtn.addEventListener('click', regenerateCurrentPrimer)
if (primerCloseBtn) primerCloseBtn.addEventListener('click', hidePrimerModal)
if (primerSkipBtn) primerSkipBtn.addEventListener('click', hidePrimerModal)
if (primerContinueBtn) primerContinueBtn.addEventListener('click', hidePrimerModal)
if (primerModal) {
  primerModal.addEventListener('click', (e) => {
    if (e.target === primerModal) hidePrimerModal()
  })
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && primerModal && !primerModal.classList.contains('hidden')) {
    hidePrimerModal()
  }
})
if (viewerPrimerBtn) {
  viewerPrimerBtn.addEventListener('click', () => {
    if (!state.currentDocId) return
    showPrimerModal(
      { id: state.currentDocId, metadata: state.currentDocMetadata, filename: state.filename, document_mode: state.currentDocumentMode },
      { mode: 'toolbar' }
    )
  })
}

let imageWindow = null

function updateImageExtractIndicator(status = { state: 'idle' }) {
  const indicator = $('image-extract-indicator')
  if (!indicator) return
  const nextState = status.state || 'idle'
  const page = Number(status.page) || state.currentPage || 1
  const startPage = Number(status.start_page) || page
  const endPage = Number(status.end_page) || page
  const percent = Math.max(0, Math.min(100, Math.round(Number(status.percent) || 0)))
  const isRange = endPage > startPage

  let labelText
  if (nextState === 'running') {
    labelText = isRange
      ? t('viewer:extractDot.runningRange', { page, start: startPage, end: endPage, percent })
      : t('viewer:extractDot.runningSingle', { page, percent })
  } else if (nextState === 'stopping') {
    labelText = isRange
      ? t('viewer:extractDot.stoppingRange', { page, start: startPage, end: endPage, percent })
      : t('viewer:extractDot.stoppingSingle', { page, percent })
  } else if (nextState === 'error') {
    labelText = t('viewer:extractDot.error', { page, percent })
  } else {
    labelText = t('viewer:extractDot.idle')
  }

  indicator.dataset.state = nextState
  indicator.dataset.page = String(page)
  indicator.dataset.percent = String(percent)
  indicator.setAttribute('aria-label', labelText)

  const textEl = $('image-extract-tooltip-text')
  if (textEl) textEl.textContent = labelText

  const barWrap = $('image-extract-tooltip-bar-wrap')
  const bar = $('image-extract-tooltip-bar')
  if (barWrap && bar) {
    if (nextState === 'idle') {
      barWrap.classList.add('hidden')
      bar.style.width = '0%'
    } else {
      barWrap.classList.remove('hidden')
      bar.style.width = `${percent}%`
    }
  }
}

document.addEventListener('easypaper:locale-changed', () => {
  updateImageExtractIndicator(imageWindow?.activeExtract || { state: 'idle' })
})

function resetImageWindow() {
  clearTimeout(imageWindow?.timer)
  clearTimeout(imageWindow?.provisionalTimer)
  clearTimeout(imageWindow?.statusTransitionTimer)
  clearInterval(imageWindow?.progressTickTimer)
  if (imageWindow?.rafId) cancelAnimationFrame(imageWindow.rafId)
  imageWindow = null
  state.documentImages = []
  state.documentHasFigureExplanations = false
  updateImageExtractIndicator({ state: 'idle' })
}

function scheduleImageOverlayDomRefresh(windowState, docId, start, end) {
  windowState.dirtyStart = Math.min(windowState.dirtyStart ?? start, start)
  windowState.dirtyEnd = Math.max(windowState.dirtyEnd ?? end, end)

  const applyForLayer = (textLayerDiv, rangeStart, rangeEnd) => {
    const pageWrapper = textLayerDiv.closest('.pdf-page-wrapper')
    if (!pageWrapper) return
    const pageNum = parseInt(pageWrapper.dataset.page, 10)
    if (!Number.isFinite(pageNum)) return
    if (pageNum >= rangeStart && pageNum <= rangeEnd) {
      renderImageOverlayLayer(textLayerDiv, pageNum)
    }
    renderFigureRefOverlayLayer(textLayerDiv, pageNum)
    renderDirectEquationTriggers(textLayerDiv, pageNum)
    renderDirectFigureTriggers(textLayerDiv, pageNum)
  }

  if (!isActivelyScrolling()) {
    if (windowState.rafId) {
      cancelAnimationFrame(windowState.rafId)
      windowState.rafId = null
    }
    const rStart = windowState.dirtyStart
    const rEnd = windowState.dirtyEnd
    windowState.dirtyStart = undefined
    windowState.dirtyEnd = undefined
    document.querySelectorAll('.textLayer').forEach(textLayerDiv => {
      applyForLayer(textLayerDiv, rStart, rEnd)
    })
    return
  }

  if (windowState.awaitingSettle) return
  windowState.awaitingSettle = true
  void waitForScrollSettled().then(() => {
    windowState.awaitingSettle = false
    if (imageWindow !== windowState || state.currentDocId !== docId) return
    if (windowState.dirtyStart === undefined || windowState.dirtyEnd === undefined) return
    if (windowState.rafId) {
      cancelAnimationFrame(windowState.rafId)
      windowState.rafId = null
    }
    const rStart = windowState.dirtyStart
    const rEnd = windowState.dirtyEnd
    windowState.dirtyStart = undefined
    windowState.dirtyEnd = undefined
    const layers = Array.from(document.querySelectorAll('.textLayer'))
    let idx = 0
    const step = () => {
      windowState.rafId = null
      if (imageWindow !== windowState || state.currentDocId !== docId) return
      if (isActivelyScrolling()) {
        scheduleImageOverlayDomRefresh(windowState, docId, rStart, rEnd)
        return
      }
      const limit = Math.min(layers.length, idx + 2)
      for (; idx < limit; idx++) {
        if (layers[idx].isConnected) applyForLayer(layers[idx], rStart, rEnd)
      }
      if (idx < layers.length) {
        windowState.rafId = requestAnimationFrame(step)
      }
    }
    windowState.rafId = requestAnimationFrame(step)
  })
}

const MAX_PROVISIONAL_POLL_ATTEMPTS = 60

function _startExtractProgressTicker(windowState) {
  clearInterval(windowState.progressTickTimer)
  windowState.progressTickTimer = setInterval(() => {
    if (imageWindow !== windowState || !windowState.activeExtract || windowState.activeExtract.state !== 'running') {
      clearInterval(windowState.progressTickTimer)
      return
    }
    const info = windowState.activeExtract
    if (info.percent < 92) {
      info.percent = Math.min(92, info.percent + 3)
      const span = Math.max(1, info.end_page - info.start_page + 1)
      const offset = Math.min(span - 1, Math.floor((info.percent / 100) * span))
      info.page = info.start_page + offset
      updateImageExtractIndicator(info)
    }
  }, 450)
}

function loadDocumentImages(docId, page = state.currentPage) {
  if (!docId || state.currentDocId !== docId) return
  imageWindow ??= { loaded: new Set(), provisional: new Set(), pending: new Set(), pollAttempts: 0, activeExtract: null }
  const windowState = imageWindow
  if (windowState.target !== page) {
    windowState.pollAttempts = 0
  }
  windowState.target = page
  clearTimeout(windowState.timer)
  const margin = 2
  const minP = Math.max(1, page - margin)
  const maxP = Math.min(state.totalPages || page, page + margin)
  const hasPage = n => windowState.loaded.has(n) || windowState.provisional.has(n)
  const covered = hasPage(minP) && hasPage(maxP) && hasPage(page)
  if (covered) {
    const fullyLoaded = windowState.loaded.has(minP)
      && windowState.loaded.has(maxP)
      && windowState.loaded.has(page)
    if (fullyLoaded && windowState.pending.size === 0 && windowState.activeExtract?.state !== 'error') {
      clearInterval(windowState.progressTickTimer)
      windowState.activeExtract = null
      updateImageExtractIndicator({ state: 'idle' })
    }
    return
  }
  if (windowState.pending.size >= 2) return
  if ([...windowState.pending].some(center => Math.abs(center - page) <= 15)) return
  clearTimeout(windowState.provisionalTimer)

  // 이전 윈도우 추출이 진행 중일 때 다른 페이지 구간으로 이동하면 즉시 주황색(추출 중단 중) 표시
  if (
    windowState.activeExtract
    && windowState.activeExtract.state === 'running'
    && (page < windowState.activeExtract.start_page || page > windowState.activeExtract.end_page)
  ) {
    clearInterval(windowState.progressTickTimer)
    windowState.activeExtract = { ...windowState.activeExtract, state: 'stopping' }
    updateImageExtractIndicator(windowState.activeExtract)
  }

  const delay = isActivelyScrolling() ? 350 : 180
  windowState.timer = setTimeout(() => fetchImageWindow(docId, page, windowState), delay)
}

async function fetchImageWindow(docId, page, windowState) {
  if (windowState.pending.has(page)) return
  windowState.pending.add(page)
  const single = !windowState.loaded.has(page) && !windowState.provisional.has(page)
  let succeeded = false
  let isProvisional = false

  clearTimeout(windowState.statusTransitionTimer)
  const prevExtract = windowState.activeExtract
  const estStart = single ? page : Math.max(1, page - 4)
  const estEnd = single ? page : Math.min(state.totalPages || page, page + 4)
  const isSameWindowPoll = prevExtract
    && page >= prevExtract.start_page
    && page <= prevExtract.end_page

  windowState.activeExtract = {
    state: 'running',
    page: isSameWindowPoll ? prevExtract.page : page,
    start_page: isSameWindowPoll ? prevExtract.start_page : estStart,
    end_page: isSameWindowPoll ? prevExtract.end_page : estEnd,
    percent: isSameWindowPoll ? Math.max(15, prevExtract.percent) : 12,
  }
  updateImageExtractIndicator(windowState.activeExtract)
  _startExtractProgressTicker(windowState)

  try {
    const imgRes = await fetchLibraryDocImages(docId, page, single)
    if (imageWindow !== windowState || state.currentDocId !== docId) return
    succeeded = true
    const { start = 1, end = state.totalPages, images, provisional = false, extraction_status: serverStatus, has_figure_explanations: hasFigureExplanations } = imgRes
    if (hasFigureExplanations) state.documentHasFigureExplanations = true
    isProvisional = Boolean(provisional)
    for (let n = start; n <= end; n++) {
      if (isProvisional) {
        if (!windowState.loaded.has(n)) windowState.provisional.add(n)
      } else {
        windowState.loaded.add(n)
        windowState.provisional.delete(n)
      }
    }
    state.documentImages = state.documentImages.filter(img => img.page < start || img.page > end)
      .concat(images)

    // 이미 렌더링되어 있는 페이지들의 오버레이 레이어 갱신 (스크롤 중이면 정지 후 분할 렌더링)
    scheduleImageOverlayDomRefresh(windowState, docId, start, end)

    clearTimeout(windowState.provisionalTimer)
    if (serverStatus?.state === 'error') {
      clearInterval(windowState.progressTickTimer)
      windowState.activeExtract = {
        state: 'error',
        page: serverStatus.page || page,
        start_page: serverStatus.start_page || start,
        end_page: serverStatus.end_page || end,
        percent: serverStatus.percent || 0,
      }
      updateImageExtractIndicator(windowState.activeExtract)
    } else if (isProvisional && windowState.pollAttempts < MAX_PROVISIONAL_POLL_ATTEMPTS) {
      windowState.pollAttempts++
      const nextRunning = {
        state: 'running',
        page: serverStatus?.page || page,
        start_page: serverStatus?.start_page || start,
        end_page: serverStatus?.end_page || end,
        percent: Math.max(windowState.activeExtract?.percent || 15, serverStatus?.percent || 20),
      }
      if (serverStatus?.preempted) {
        updateImageExtractIndicator({
          state: 'stopping',
          page: serverStatus.stopped_page || prevExtract?.page || page,
          start_page: serverStatus.stopped_start_page || prevExtract?.start_page || start,
          end_page: serverStatus.stopped_end_page || prevExtract?.end_page || end,
          percent: serverStatus.stopped_percent || prevExtract?.percent || 30,
        })
        windowState.statusTransitionTimer = setTimeout(() => {
          if (imageWindow === windowState && state.currentDocId === docId) {
            windowState.activeExtract = nextRunning
            updateImageExtractIndicator(nextRunning)
            _startExtractProgressTicker(windowState)
          }
        }, 450)
      } else {
        windowState.activeExtract = nextRunning
        updateImageExtractIndicator(nextRunning)
        _startExtractProgressTicker(windowState)
      }
      windowState.provisionalTimer = setTimeout(() => {
        if (imageWindow === windowState && state.currentDocId === docId && windowState.pending.size === 0) {
          fetchImageWindow(docId, windowState.target || page, windowState)
        }
      }, 1200)
    } else {
      windowState.pollAttempts = 0
      clearInterval(windowState.progressTickTimer)
      // single=true 직후 주변 윈도우 요청이 곧바로 이어질 예정이면 running 유지, 아니면 완료 후 빈 dot(idle) 전환
      const willFollowUp = windowState.target !== page || single
      if (willFollowUp) {
        windowState.activeExtract = {
          state: 'running',
          page,
          start_page: start,
          end_page: end,
          percent: 45,
        }
        updateImageExtractIndicator(windowState.activeExtract)
      } else {
        updateImageExtractIndicator({ state: 'running', page, start_page: start, end_page: end, percent: 100 })
        windowState.activeExtract = null
        windowState.statusTransitionTimer = setTimeout(() => {
          if (imageWindow === windowState && windowState.pending.size === 0 && !windowState.activeExtract) {
            updateImageExtractIndicator({ state: 'idle' })
          }
        }, 350)
      }
    }
  } catch (e) {
    if (state.currentDocId !== docId) return
    console.warn("이미지 좌표 로드 실패:", e)
    clearInterval(windowState.progressTickTimer)
    windowState.activeExtract = {
      state: 'error',
      page,
      start_page: page,
      end_page: page,
      percent: windowState.activeExtract?.percent || 0,
    }
    updateImageExtractIndicator(windowState.activeExtract)
  } finally {
    windowState.pending.delete(page)
    if (imageWindow === windowState && (windowState.target !== page || (single && succeeded))) {
      loadDocumentImages(docId, windowState.target)
    }
  }
}

async function loadDocumentReferences(docId) {
  try {
    const refRes = await fetchLibraryReferences(docId)
    if (state.currentDocId !== docId) return
    state.referenceMap = refRes.references || {}
    state.citationStyle = refRes.style || null
    state.referencesStartPage = refRes.start_page || null
    openReferenceRanking()
    refreshCitationOverlays()
  } catch (e) {
    if (state.currentDocId !== docId) return
    console.warn("참고문헌 목록 로드 실패:", e)
    state.referenceMap = {}
    state.citationStyle = null
    state.referencesStartPage = null
    // The server may still hold a ranking, and it reads the list itself when asked for one. A saved
    // web page has no PDF (404) and so no list.
    openReferenceRanking(e.status !== 404)
  }
}

let highlightedReferences = []
const referenceRankingController = createReferenceRankingController({
  fetchRanking: fetchReferenceRanking,
  runRanking: runReferenceRanking,
  analyzeItem: analyzeReference,
  // A tab in the background waits until it is shown: turning the switch on must not rank every open paper at once.
  isAutomatic: () => getModeSetting('referenceAutoAnalysis', 'research') && document.body.dataset.workspaceInactive !== 'true',
  onChange: ({ top }) => {
    renderCitationTooltipRanking()
    renderRelatedReferencesPanel()
    if (top !== highlightedReferences) {
      highlightedReferences = top
      refreshCitationOverlays()
    }
  },
})
let referenceRankingLanguage = null

function openReferenceRanking(hasReferences = Object.keys(state.referenceMap || {}).length > 0) {
  if (normalizeSettingsMode(state.currentDocumentMode) !== 'research') return
  referenceRankingLanguage = getTranslationOptions().targetLang
  void referenceRankingController.open({ docId: state.currentDocId, targetLang: referenceRankingLanguage }, { hasReferences })
}

// After a change of the output language or of the automatic switch, and when a background tab is shown.
function syncReferenceRanking() {
  if (referenceRankingController.getState().status === 'idle') return
  if (getTranslationOptions().targetLang !== referenceRankingLanguage) openReferenceRanking()
  else referenceRankingController.schedule()
}

const relatedReferencesPanel = $('related-references-panel')
let relatedReferenceLinks = new Map()

function renderRelatedReferencesPanel() {
  renderRelatedReferences(relatedReferencesPanel, referenceRankingController.getState(), {
    t, refMap: state.referenceMap || {}, links: relatedReferenceLinks, scholarUrl: buildScholarSearchUrl,
    targetLang: referenceRankingLanguage || getTranslationOptions().targetLang,
    onRun: referenceRankingController.run, onJump: jumpToCitation,
    onOpenLibrary: id => openFromLibrary({ id }), onResolve: resolveRelatedReference,
    onDownloadBib: btn => downloadRelatedReferencesBib(state.currentDocId, { showToast, button: btn }),
    onCopyBibtex: (key, text, item, btn) => copyReferencesCitation(
      [{ key, text, item, linkUrl: relatedReferenceLinks.get(key)?.url }],
      'bibtex',
      { showToast, button: btn },
    ),
    onCopyCite: (key, text, item, btn) => copyReferencesCitation(
      [{ key, text, item, linkUrl: relatedReferenceLinks.get(key)?.url }],
      'cite',
      { showToast, button: btn },
    ),
  })
}
relatedReferencesPanel.addEventListener('click', event => {
  const anchor = event.target.closest('a[href]')
  if (!anchor || !isTauriDesktop) return
  event.preventDefault()
  openExternalUrl(anchor.href)
})
document.addEventListener('easypaper:locale-changed', () => { if (state.sessionId) renderRelatedReferencesPanel() })

async function resolveRelatedReference(key) {
  const links = relatedReferenceLinks
  links.set(key, 'loading')
  renderRelatedReferencesPanel()
  const result = await resolveLibraryReference(state.currentDocId, key).catch(() => null)
  links.set(key, result?.url ? result : null)
  if (links === relatedReferenceLinks) renderRelatedReferencesPanel()
}

// Shows where a reference is cited: scroll to the page, then centre its marker once the page is drawn.
let citationJump = 0
async function jumpToCitation(key, pageNum) {
  const jump = ++citationJump
  window.__easypaperDocument?.rememberReference()
  const sourceButton = viewerScrollContainer.querySelector('.compact-reading-switch [data-side=source]')
  if (sourceButton?.offsetWidth) sourceButton.click()
  scrollToPage(viewerScrollContainer, pageNum, { instant: true })
  for (let attempt = 0; attempt < 30 && jump === citationJump; attempt++) {
    const marker = [...viewerScrollContainer.querySelectorAll(`.pdf-page-wrapper[data-page="${pageNum}"] .citation-marker-box`)]
      .find(box => box.dataset.refNum.split(',').includes(key))
    if (marker) {
      marker.scrollIntoView({ block: 'center', behavior: 'instant' })
      marker.classList.add('citation-pulse')
      setTimeout(() => marker.classList.remove('citation-pulse'), 1600)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

// 이미 그려진 페이지의 인용 표시를 다시 만든다(목록이 늦게 도착했거나 표시 조건이 바뀐 경우).
function refreshCitationOverlays() {
  document.querySelectorAll('.textLayer').forEach(textLayerDiv => {
    const pageWrapper = textLayerDiv.closest('.pdf-page-wrapper')
    if (pageWrapper) renderCitationOverlayLayer(textLayerDiv, parseInt(pageWrapper.dataset.page))
  })
}

async function finishDocumentPreparation(doc, isCurrentOpen, { blocking = false } = {}) {
  let preparation = doc.preparation
  const notice = document.createElement('span')
  notice.id = 'viewer-preparation-status'
  notice.className = 'processing-badge'
  notice.setAttribute('role', 'status')
  notice.dataset.i18n = 'viewer:preparation.running'
  const updateNoticeProgress = prep => {
    const baseText = t('viewer:preparation.running')
    if (Number.isFinite(prep?.percent)) {
      const pageInfo = prep.total_pages > 0 && Number.isFinite(prep.current_page)
        ? ` (${prep.current_page}/${prep.total_pages})`
        : ''
      notice.textContent = `${baseText} · ${Math.round(prep.percent)}%${pageInfo}`
    } else {
      notice.textContent = baseText
    }
    if (blocking && isCurrentOpen()) {
      const rawPct = Number.isFinite(prep?.percent) ? prep.percent : 10
      const mappedPct = 15 + Math.round((Math.max(0, Math.min(100, rawPct)) / 100) * 55)
      notifyWorkspace('load-progress', {
        stage: 'extracting',
        percent: mappedPct,
        current: prep?.current_page,
        total: prep?.total_pages,
      })
    }
  }
  updateNoticeProgress(preparation)
  $('viewer-preparation-status')?.remove()
  $('viewer-topbar').querySelector('.topbar-left').append(notice)
  let failures = 0
  try {
    while (preparation.status === 'running') {
      await new Promise(resolve => setTimeout(resolve, blocking ? 600 : 1500))
      if (!isCurrentOpen()) return
      try {
        const response = await fetch(`/api/library/${encodeURIComponent(doc.id)}/preparation`)
        if (!response.ok) throw new Error(`Document preparation: HTTP ${response.status}`)
        preparation = await response.json()
        doc.preparation = preparation
        updateNoticeProgress(preparation)
        failures = 0
      } catch (error) {
        if (++failures >= 3) throw error
      }
    }
    if (!isCurrentOpen()) return
    if (preparation.status !== 'ready') throw new Error('Document preparation failed')
    state.detectedSourceLanguage = preparation.detected_source_language || state.detectedSourceLanguage
    state.effectiveReadingMode = computeEffectiveReadingMode()
    populateLanguageControls()
    applyReadingModeLayout()
    notice.remove()
    void loadDocumentImages(doc.id)
    void loadDocumentReferences(doc.id)
    if (!blocking) {
      void loadPDFOutline()
      // Do not interrupt an editor (including IME composition) to upgrade OCR.
      while (document.activeElement?.closest('.floating-memo')) {
        await new Promise(resolve => setTimeout(resolve, 150))
        if (!isCurrentOpen()) return
      }
      // Sentences that were loaded during the analysis have no places on the analysed pages yet.
      await Promise.all(Object.keys(state.translationSentences).map(async page => {
        const translation = await fetchLibraryTranslation(doc.id, page, getTranslationOptions()).catch(() => null)
        if (translation && isCurrentOpen()) state.translationSentences[page] = translation.sentences || []
      }))
      // Upgrade native PDF selection to OCR/layout text after analysis completes.
      if (isCurrentOpen()) {
        clearPdfTextRecoveryCache()
        await setZoom(state.zoom)
      }
    }
  } catch (error) {
    if (!isCurrentOpen()) return
    console.warn('Document preparation:', error)
    notice.dataset.i18n = 'viewer:preparation.failed'
    notice.textContent = t('viewer:preparation.failed')
    if (referenceRankingController.getState().status === 'idle') openReferenceRanking(true)
  } finally {
    if (!isCurrentOpen()) notice.remove()
  }
}

// location.hash 대입은 브라우저에 따라 popstate와 hashchange를 둘 다 발생시켜,
// 두 리스너가 각각 handleRouting()을 호출하면서 openFromLibrary가 같은 문서에
// 대해 중복 실행되는 경쟁 조건이 있었다(state.sessionId는 함수 맨 앞에서 동기적으로
// 설정되지만 viewerScreen이 active가 되는 시점은 그보다 한참 뒤라서, 두 번째 호출이
// 라우터의 "이미 열려있는 문서면 스킵" 가드를 통과해버림). 그 결과 채팅 히스토리가
// 두 번 렌더링되는 등의 중복 문제가 생겼다. 같은 문서를 여는 재진입 호출을 걸러낸다.
let docOpeningId = null
let documentOpenGeneration = 0

const annotationSyncTimers = new Map()
const annotationSyncInFlight = new Map()
let deferredAnnotationRefresh = false
let annotationSyncDelayNotified = false

function refreshSyncedAnnotationView(changedPages) {
  const active = document.activeElement
  if (active?.classList?.contains('floating-memo-textarea')) {
    deferredAnnotationRefresh = true
    return
  }
  deferredAnnotationRefresh = false
  viewerScrollContainer.querySelectorAll('.pdf-page-wrapper .textLayer[data-segmented]').forEach(textLayer => {
    const pageNum = Number(textLayer.closest('.pdf-page-wrapper').dataset.page)
    if (!changedPages || changedPages.has('page_' + pageNum)) reRenderPageAnnotations(textLayer, pageNum)
  })
  document.dispatchEvent(new CustomEvent('easypaper:annotations-synced'))
}

function getAnnotationViewFingerprint(docId) {
  const withoutVersions = data => Object.fromEntries(Object.entries(data).map(([pageKey, items]) => [
    pageKey,
    items.map(item => {
      const value = { ...item }
      delete value.version
      return value
    }),
  ]))
  const annotations = withoutVersions(loadAnnotations(docId))
  const memos = withoutVersions(loadMemos(docId))
  const keys = new Set([...Object.keys(annotations), ...Object.keys(memos)])
  return new Map(Array.from(keys, key => [key, JSON.stringify([annotations[key], memos[key]])]))
}

async function syncAnnotationsNow(docId, { keepalive = false, refresh = true } = {}) {
  if (!docId) return null
  if (!navigator.onLine && !keepalive) {
    if (!annotationSyncDelayNotified && state.sessionId === docId) {
      annotationSyncDelayNotified = true
      showToast(t('viewer:sync.delayed'), 'warning')
    }
    return null
  }
  const annotationViewBeforeSync = refresh && state.sessionId === docId
    ? getAnnotationViewFingerprint(docId)
    : null
  if (annotationSyncInFlight.has(docId)) return annotationSyncInFlight.get(docId)
  const promise = syncDocumentAnnotations(docId, { keepalive })
    .then(result => {
      annotationSyncDelayNotified = false
      document.dispatchEvent(new CustomEvent('easypaper:resources-changed'))
      const conflicts = [...result.annotations.conflicts, ...result.memos.conflicts]
      if (conflicts.length) showToast(t('viewer:sync.conflict'), 'warning')
      const annotationViewAfterSync = annotationViewBeforeSync === null
        ? null
        : getAnnotationViewFingerprint(docId)
      if (annotationViewBeforeSync && state.sessionId === docId) {
        const changed = new Set([...annotationViewBeforeSync.keys(), ...annotationViewAfterSync.keys()])
        for (const key of changed) {
          if (annotationViewBeforeSync.get(key) === annotationViewAfterSync.get(key)) changed.delete(key)
        }
        if (changed.size) refreshSyncedAnnotationView(changed)
      }
      if (hasPendingAnnotationSync(docId)) scheduleAnnotationSync(docId)
      return result
    })
    .catch(error => {
      console.warn('Annotation sync delayed; local queue retained:', error)
      if (!annotationSyncDelayNotified && state.sessionId === docId) {
        annotationSyncDelayNotified = true
        showToast(t('viewer:sync.delayed'), 'warning')
      }
      return null
    })
    .finally(() => annotationSyncInFlight.delete(docId))
  annotationSyncInFlight.set(docId, promise)
  return promise
}

function scheduleAnnotationSync(docId) {
  if (!docId) return
  clearTimeout(annotationSyncTimers.get(docId))
  annotationSyncTimers.set(docId, setTimeout(() => {
    annotationSyncTimers.delete(docId)
    syncAnnotationsNow(docId)
  }, 1000))
}

async function hydrateAnnotationsAndMemosFromServer(docId) {
  await syncAnnotationsNow(docId, { refresh: false })
}

async function triggerViewerPaper2CodeEligibilityCheck(doc, isCurrentOpen) {
  if (!doc?.id || (doc.document_mode || 'research') !== 'research') return
  try {
    await checkPaper2CodeEligibilityAndNotify({
      docId: doc.id,
      documentMode: doc.document_mode || 'research',
      locale: getLocale(),
      fetchEligibility: async (docId, locale) => {
        const qs = locale ? `?locale=${encodeURIComponent(locale)}` : ''
        const response = await fetch(`/api/paper2code/${encodeURIComponent(docId)}/eligibility${qs}`, { cache: 'no-store' })
        if (!response.ok) return null
        return response.json()
      },
      isCurrent: () => Boolean(
        isCurrentOpen?.()
        && state.sessionId === doc.id
        && viewerScreen.classList.contains('active')
        && (!isDocumentRuntime || document.body.dataset.workspaceInactive !== 'true')
      ),
      sessionStorage: window.sessionStorage,
      showActionToast,
      labels: {
        repoMsg: t('viewer:paper2codeToastRepo'),
        aiMsg: t('viewer:paper2codeToastAi'),
        actionOpen: t('viewer:paper2codeToastActionOpen'),
        actionSaved: t('viewer:paper2codeToastActionSaved'),
      },
      navigate: targetDocId => navigateToPaper2Code(targetDocId, {
        isDocumentRuntime,
        notifyWorkspace,
        tabWorkspace,
        setHash: hash => { location.hash = hash },
      }),
    })
  } catch (err) {
    console.warn('[Paper2Code] Eligibility check skipped:', err)
  }
}

async function openFromLibrary(doc, shouldPushState = true) {
  if (tabWorkspace) return tabWorkspace.openDocument(doc, shouldPushState)
  if (isDocumentRuntime && window.__easypaperDocument?.ready && state.sessionId !== doc.id) {
    notifyWorkspace('navigate', `#viewer?id=${encodeURIComponent(doc.id)}`)
    return
  }
  await Promise.all([loadFeatureNamespaces('viewer'), loadFeatureNamespaces('library')])
  if (docOpeningId === doc.id) return
  focusModeController?.clear()
  if (focusModeController) focusModeController.performanceFallback = false
  const myOpenGeneration = ++documentOpenGeneration
  const isCurrentOpen = () => myOpenGeneration === documentOpenGeneration
  $('viewer-preparation-status')?.remove()
  docOpeningId = doc.id
  try {
    const deferredExtraction = Boolean(doc.metadata?.extraction_deferred)
    if (deferredExtraction && !["marker", "mineru"].includes(doc.parser_engine) && doc.content_kind !== 'html_article' && doc.preparation && doc.preparation.status !== 'ready') {
      await finishDocumentPreparation(doc, isCurrentOpen, { blocking: true })
      if (!isCurrentOpen()) return
      if (doc.preparation?.status === 'ready' && doc.metadata) {
        delete doc.metadata.extraction_deferred
      }
    }
    if (doc.classification_status && doc.classification_status !== 'confirmed') {
      const confirmed = await requireClassificationConfirmation(doc.id)
      if (!confirmed) return
      doc.document_mode = confirmed.document_mode
      doc.document_type = confirmed.document_type
      doc.classification_status = 'confirmed'
    }
    state.articleViewer?.destroy?.()
    state.articleViewer = null
    state.currentContentKind = 'pdf'
    clearFigurePreviews()
    clearPinnedCaptures()
    const previousDocId = state.sessionId
    if (previousDocId && previousDocId !== doc.id && hasPendingAnnotationSync(previousDocId)) {
      syncAnnotationsNow(previousDocId, { keepalive: true, refresh: false })
    }
    if (shouldPushState) {
      history.pushState({ screen: 'viewer', docId: doc.id }, '', `#viewer?id=${doc.id}`)
    }
    easyEnglishController?.reset()
    state.easyEnglishRevision = doc.content_revision || 1
    state.sessionId  = doc.id
    allMemosHidden = loadAllMemosHiddenState(doc.id)
    updateMemosHideAllBtnUI()
    const preparing = doc.content_kind !== 'html_article' && doc.preparation && doc.preparation.status !== 'ready'
    relatedReferenceLinks = new Map()
    referenceRankingController.close()
    if (!preparing) {
      loadDocumentReferences(doc.id)
    }
    state.filename   = doc.filename
    resetImageWindow()
    state.currentDocId = doc.id
    state.currentDocMetadata = doc.metadata || {}
    state.currentContentKind = doc.content_kind || 'pdf'
    state.currentDocumentMode = doc.document_mode || "research"
    applyModeViewerSettings(state.currentDocumentMode)
    state.currentDocumentType = doc.document_type || "research_paper"
    state.sourceLanguage = doc.source_language || "auto"
    state.detectedSourceLanguage = doc.detected_source_language || "und"
    state.preferredTargetLanguage = doc.preferred_target_language || null
    state.readingModeOverride = doc.reading_mode_override ?? doc.metadata?.reading_mode ?? null
    state.companionTabOpen = null
    state.effectiveReadingMode = computeEffectiveReadingMode(doc.effective_reading_mode)
    state.processingPolicy = doc.processing_policy || "inherit"
    state.processingStatus = doc.processing || null
    populateLanguageControls()
    applyReadingModeLayout()

    // 읽기 전 브리핑 게이팅: 설정에서 껐거나 이미 이 문서의 브리핑을 본 적
    // 있으면 건너뛴다. primer_shown 필드 자체가 없는 구버전 문서(이 기능
    // 배포 전 업로드분)는 "이미 열람한 적 있는지"(독서완료 표시 또는 마지막
    // 읽던 페이지 존재)로 판단해, 이미 여러 번 읽은 논문에 갑자기 브리핑이
    // 뜨지 않도록 그 자리에서 primer_shown을 백필한다.
    let pdfOpen
    function startPdf() {
      pdfOpen ??= loadPDF('/api/library/' + doc.id + '/pdf', ({ loaded, total }) => {
        if (isCurrentOpen() && total > 0) notifyWorkspace('load-progress', { stage: 'loading', percent: 25 + Math.min(1, loaded / total) * 40 })
      })
      return pdfOpen
    }
    const isResearchDocument = (doc.document_mode || "research") === "research"
    if (outlineToggleBtn) outlineToggleBtn.title = isResearchDocument ? '논문 목차 보기' : '문서 목차 보기'
    if (viewerPrimerBtn) {
      viewerPrimerBtn.classList.toggle('hidden', isResearchDocument && state.disablePrimer)
      viewerPrimerBtn.title = isResearchDocument ? '읽기 전 브리핑 다시 보기' : '문서 개요 보기'
    }
    let briefPage // the page link the reader followed in the briefing
    if (!state.disablePrimer && isResearchDocument && !preparing) {
      const meta = state.currentDocMetadata
      const alreadyShown = meta.primer_shown === true
      if (!alreadyShown) {
        const alreadyOpenedBefore = meta.read === true || Number.isInteger(meta.last_page)
        if (alreadyOpenedBefore) {
          state.currentDocMetadata.primer_shown = true
          updateLibraryDocMetadata(doc.id, { primer_shown: true }).catch(() => {})
        } else {
          if (doc.content_kind !== 'html_article') void startPdf().catch(() => {})
          const gateResult = await showPrimerModal(doc, { mode: 'gate' })
          if (!isCurrentOpen()) return
          state.currentDocMetadata.primer_shown = true
          updateLibraryDocMetadata(doc.id, { primer_shown: true }).catch(() => {})
          briefPage = gateResult?.page
        }
      }
    }

    // 논문을 여는 시점 자체를 "마지막으로 읽은 시각"으로 기록한다(fire-and-forget).
    // 스크롤로 페이지가 바뀔 때만 last_read_at이 갱신되면, 열자마자 바로 나가거나
    // (이 fix 이전에 이미 last_page가 있던 예전 문서처럼) 페이지 이동이 없는
    // 경우 대시보드 "최근 읽은 논문"의 날짜가 계속 업로드 시각에 머물러 있었다.
    state.currentDocMetadata.last_read_at = new Date().toISOString()
    updateLibraryDocMetadata(doc.id, { last_read_at: state.currentDocMetadata.last_read_at }).catch(() => {})

    if (viewerReadToggleBtn) {
      const isRead = state.currentDocMetadata.read === true
      const readLabel = viewerReadToggleBtn.querySelector('.read-btn-text')
      if (readLabel) readLabel.textContent = isResearchDocument ? '독서 완료' : '읽기 완료'
      viewerReadToggleBtn.classList.toggle('active', isRead)
    }
    const displayTitle = (doc.metadata && doc.metadata.title) ? doc.metadata.title : doc.filename
    state.title      = displayTitle
    state.totalPages = doc.total_pages
    state.translationCache = {}
    state.translationSentences = {}
    state.translationWarnings = {}
    state.translatingPages = new Set()
    state.pageInsightCache = {}
    // 번역이 완료된 페이지 번호만 기록하고 번역본 로드는 lazy-load에 위임
    state.translatedPages  = new Set(doc.translated_pages || [])
    if (viewerDocumentTypeChip) {
      const docMode = doc.document_mode || "research"
      viewerDocumentTypeChip.className = `document-type-chip ${docMode}`
      viewerDocumentTypeChip.textContent = workspaceModeController.getTypeLabel(docMode, doc.document_type || "research_paper")
    }
    renderViewerProcessingBadge(doc.processing)

    if (doc.content_kind === "html_article") {
      await hydrateAnnotationsAndMemosFromServer(doc.id)
      if (!isCurrentOpen()) return
      docTitle.textContent = displayTitle
      docTitle.title = doc.filename
      pageTotal.textContent = `/ ${doc.total_units || doc.total_pages}`
      pageInput.max = doc.total_units || doc.total_pages
      pageInput.value = 1
      state.currentPage = 1
      showViewer()
      hideOutlineSidebar()
      notifyWorkspace('load-progress', { stage: 'rendering', percent: 70 })
      await renderArticleDocument(doc)
      if (activeViewerAnnotationTarget) await navigateToViewerAnnotation(activeViewerAnnotationTarget)
      if (briefPage > 1) scrollToPage(viewerScrollContainer, briefPage, { instant: true })
      void triggerViewerPaper2CodeEligibilityCheck(doc, isCurrentOpen)
      return
    }

    notifyWorkspace('load-progress', { stage: 'loading', percent: 25 })
    const loadedPages = await startPdf()
    if (!isCurrentOpen() || loadedPages === null) return
    docTitle.textContent  = displayTitle
    docTitle.title        = doc.filename
    pageTotal.textContent = `/ ${doc.total_pages}`
    pageInput.max   = doc.total_pages

    // 책갈피: 설정에서 끄지 않았고 마지막으로 읽던 위치가 저장되어 있으면 그 페이지로,
    // 아니면 1페이지로
    const savedLastPage = briefPage
      ?? (state.disableBookmark || !readerFeatureEnabled('restoreReading') ? null : doc.metadata?.last_page)
    const restorePage = (Number.isInteger(savedLastPage) && savedLastPage >= 1 && savedLastPage <= doc.total_pages)
      ? savedLastPage
      : 1
    pageInput.value = restorePage
    state.currentPage = restorePage
    if (doc.content_kind !== "html_article") loadDocumentImages(doc.id, restorePage)

    showViewer()
    hideOutlineSidebar()

    // PDF가 로드된 뒤에만 가능한 두 작업(페이지 렌더링, 목차 조회)은 서로 무관하므로
    // 병렬로 실행한다 - 이전에는 순차 실행이라 두 작업 시간이 그대로 더해졌었다.
    notifyWorkspace('load-progress', { stage: 'rendering', percent: 70 })
    void loadPDFOutline({ preparing })
    await initScrollViewer()
    if (!isCurrentOpen()) return
    if (restorePage > 1) {
      scrollToPage(viewerScrollContainer, restorePage, { instant: true })
    }
    if (preparing) {
      void finishDocumentPreparation(doc, isCurrentOpen).then(() => {
        if (doc.preparation?.status === 'ready') void triggerViewerPaper2CodeEligibilityCheck(doc, isCurrentOpen)
      })
    } else {
      void triggerViewerPaper2CodeEligibilityCheck(doc, isCurrentOpen)
    }
    if (!isCurrentOpen()) return

    void syncAnnotationsNow(doc.id)
  } catch (err) {
    console.error('논문 열기 실패:', err)
    if (isDocumentRuntime) showDocumentLoadError(err)
    showToast(documentUiCopy('논문을 불러오지 못했습니다.', state.currentDocumentMode), 'error')
  } finally {
    if (docOpeningId === doc.id) docOpeningId = null
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

// PDF 원문에서 볼드로 표시된 구간은 backend(pdf_parser.py의 _spans_to_bold_markdown)가
// 마크다운(**...**)으로 감싸서 넘겨준다 - Figure/Table 캡션, 참고문헌 원문 등
// 오버레이 툴팁에 원문 그대로의 볼드 서식을 되살릴 때 이 함수로 변환한다.
// (formatTranslationHtml과 동일하게 escapeHtml 이후에 ** -> <strong> 치환)
function renderBoldText(str) {
  return escapeHtml(str).replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')
}

// marked.parse()는 마크다운 소스에 섞인 raw HTML(<script>, onerror= 등)을 그대로
// 통과시킨다. AI 채팅 응답/메모/체인지로그처럼 우리가 직접 작성하지 않은 텍스트를
// marked로 렌더링한 뒤 innerHTML에 꽂아넣는 모든 지점에서는, 악성 PDF의
function setLibraryAddMenuOpen(open, { restoreFocus = false } = {}) {
  const wrap = document.querySelector('.lib-add-fab-wrap')
  if (!wrap) return
  wrap.classList.toggle('open', open)
  libUploadBtn.setAttribute('aria-expanded', String(open))
  const labelKey = open ? 'common:addMenu.close' : 'common:addMenu.open'
  const label = open ? t('common:addMenu.close') : t('common:addMenu.open')
  libUploadBtn.dataset.i18nAriaLabel = labelKey
  libUploadBtn.setAttribute('aria-label', label)
  if (!open && restoreFocus) libUploadBtn.focus({ preventScroll: true })
}
libUploadBtn.addEventListener('click', event => {
  const nextOpen = !document.querySelector('.lib-add-fab-wrap')?.classList.contains('open')
  setLibraryAddMenuOpen(nextOpen)
  if (nextOpen && event.detail === 0) {
    window.requestAnimationFrame(() => document.querySelector('#lib-add-menu [role="menuitem"]')?.focus())
  }
})
libUploadBtn.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    setLibraryAddMenuOpen(true)
    const items = [...document.querySelectorAll('#lib-add-menu [role="menuitem"]')]
    ;(event.key === 'ArrowUp' ? items.at(-1) : items[0])?.focus()
  }
})
document.getElementById('lib-add-menu')?.addEventListener('keydown', event => {
  const items = [...document.querySelectorAll('#lib-add-menu [role="menuitem"]')]
  if (!items.length) return
  const idx = items.indexOf(document.activeElement)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const next = (Math.max(idx, 0) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  } else if (event.key === 'Home') {
    event.preventDefault()
    items[0]?.focus()
  } else if (event.key === 'End') {
    event.preventDefault()
    items.at(-1)?.focus()
  } else if (event.key === 'Tab') {
    setLibraryAddMenuOpen(false)
  }
})
document.addEventListener('pointerdown', event => {
  const wrap = document.querySelector('.lib-add-fab-wrap')
  if (wrap?.classList.contains('open') && !wrap.contains(event.target)) {
    setLibraryAddMenuOpen(false)
  }
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const wrap = document.querySelector('.lib-add-fab-wrap')
  if (wrap?.classList.contains('open')) {
    event.stopPropagation()
    setLibraryAddMenuOpen(false, { restoreFocus: wrap.contains(document.activeElement) })
  }
})
$('lib-add-paper-btn')?.addEventListener('click', () => { setLibraryAddMenuOpen(false); openDocumentSourceModal() })
$('lib-add-folder-btn')?.addEventListener('click', () => { setLibraryAddMenuOpen(false); void createFolderInline() })

// Theme application is shared by settings, mode switches and document frames.
async function syncDesktopWindowTheme(isLight) {
  if (!isTauriDesktop) return
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    const win = getCurrentWindow()
    await win.setTheme(isLight ? 'light' : 'dark')
    await win.setBackgroundColor(getComputedStyle(document.body).getPropertyValue('--bg-base').trim())
  } catch (err) {
    console.warn('Desktop theme sync failed:', err)
  }
}
function updateThemeIcons(isLight) {
  document.querySelectorAll('.sun-icon').forEach(icon => icon.classList.toggle('hidden', !isLight))
  document.querySelectorAll('.moon-icon').forEach(icon => icon.classList.toggle('hidden', isLight))
}
function applyModeTheme(mode) {
  const normalized = normalizeSettingsMode(mode)
  const scheme = getModeSetting('theme', normalized) === 'light' ? 'light' : 'dark'
  applyTheme(document.body, selectedTheme(normalized, scheme, loadThemes()))
  updateThemeIcons(scheme === 'light')
  syncDesktopWindowTheme(scheme === 'light')
}
function toggleTheme() {
  const mode = workspaceModeController.getMode()
  const scheme = document.body.classList.contains('light-theme') ? 'dark' : 'light'
  try { setModeSetting('theme', mode, scheme) } catch { showToast(t('settings:customTheme.saveError'), 'error'); return }
  applyModeTheme(mode)
  themeEditor?.setMode(mode, scheme)
  showToast(scheme === 'light' ? t('settings:themeLightEnabled') : t('settings:themeDarkEnabled'), 'success')
}
function updateAccentSettingsUI() {
  if (isDocumentRuntime) return
  const host = $('setting-accent-swatches')
  if (!host) return
  themeEditor ||= createThemeEditor({ host, t, onApply: () => applyModeTheme(workspaceModeController.getMode()) })
  themeEditor.refreshLocale()
  themeEditor.setMode(settingsTranslationModeContext, getModeSetting('theme', settingsTranslationModeContext) === 'light' ? 'light' : 'dark')
}
document.addEventListener('easypaper:locale-changed', () => themeEditor?.refreshLocale())
for (const id of ['theme-toggle-btn', 'global-theme-toggle-btn', 'sidebar-theme-toggle-btn']) $(id)?.addEventListener('click', toggleTheme)
window.addEventListener('storage', event => {
  if (event.key === THEME_STORAGE_KEY || event.key === null || event.key?.startsWith('easypaper_theme_')) applyModeTheme(workspaceModeController.getMode())
})
applyModeTheme(workspaceModeController.getMode())

// ── PDF 텍스트 하이라이트 & 밑줄 (Annotation) 기능 ──────────────────

// 로컬 스토리지에서 어노테이션 정보 불러오기
function loadAnnotations(sessionId) {
  try {
    const data = localStorage.getItem(`easypaper_annotations_${sessionId}`)
    return ensureLocalResourceIds('annotations', sessionId, data ? JSON.parse(data) : {})
  } catch {
    return {}
  }
}

// 로컬 스토리지에 어노테이션 정보 저장하기
function saveAnnotations(sessionId, annotations) {
  if (!sessionId) return
  recordLocalResourceChange('annotations', sessionId, annotations)
  document.dispatchEvent(new CustomEvent('easypaper:resources-changed'))
  scheduleAnnotationSync(sessionId)
}

// textLayer 내 텍스트 전체에 대한 선택 위치(Character Offset) 구하기
function getPageTextOffset(range, textLayerDiv) {
  // A triple click ends the range on an element, not inside a text node, so
  // the offset is the length of the text before the boundary.
  const offsetAt = (container, offset) => {
    if (!textLayerDiv.contains(container)) return null
    const before = document.createRange()
    before.setStart(textLayerDiv, 0)
    before.setEnd(container, offset)
    return before.toString().length
  }
  return {
    startOffset: offsetAt(range.startContainer, range.startOffset),
    endOffset: offsetAt(range.endContainer, range.endOffset),
  }
}

function hexToRgba(hex, alpha) {
  if (!hex) return '';
  let cleanHex = hex.replace('#', '');
  if (cleanHex.length === 3) {
    cleanHex = cleanHex.split('').map(c => c + c).join('');
  }
  const num = parseInt(cleanHex, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Range 객체를 받아와 화면에 어노테이션(하이라이트/밑줄)을 실제로 렌더링하고 로컬에 저장
function applyAnnotationToRange(range, type, textLayerDiv, pageNum, color) {
  const offsets = getPageTextOffset(range, textLayerDiv)
  if (offsets.startOffset === null || offsets.endOffset === null) return

  const text = range.toString()
  const chosenColor = color || (type === 'highlight' ? state.activeHighlightColor : state.activeUnderlineColor)

  // PDF.js textLayer DOM은 native caret/드래그 계산에 그대로 사용되므로
  // 노드를 span으로 분할하지 않고 offset만 저장한 뒤 overlay에 표시한다.
  const annotations = loadAnnotations(state.sessionId)
  if (!annotations[`page_${pageNum}`]) {
    annotations[`page_${pageNum}`] = []
  }
  annotations[`page_${pageNum}`].push({
    type,
    text,
    startOffset: offsets.startOffset,
    endOffset: offsets.endOffset,
    textAnchor: createAnnotationAnchor(textLayerDiv.textContent || '', offsets.startOffset, offsets.endOffset),
    color: chosenColor,
    createdAt: new Date().toISOString()
  })
  saveAnnotations(state.sessionId, annotations)
  reRenderPageAnnotations(textLayerDiv, pageNum)
  globalAnalyticsTracker.trackInteraction(type, pageNum)
  showToast(type === 'highlight' ? t('viewer:annotation.highlightAdded') : t('viewer:annotation.underlineAdded'), 'success')
}

// 로컬 스토리지에 저장된 캐릭터 오프셋들로부터 어노테이션들을 복원하는 함수
function domOffsetsToVtmRange(textLayerDiv, vtm, startOffset, endOffset) {
  let currentPos = 0
  let charStart = null
  let charEnd = null
  const walker = document.createTreeWalker(textLayerDiv, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    const nextPos = currentPos + node.length
    const nr = vtm.nodeRanges.find(item => item.node === node)
    if (nr) {
      // A start on the border of two nodes belongs to the second one.
      if ((charStart === null || startOffset === currentPos) && startOffset >= currentPos && startOffset <= nextPos) {
        charStart = nr.start + Math.min(node.length, startOffset - currentPos)
      }
      if (charEnd === null && endOffset >= currentPos && endOffset <= nextPos) {
        charEnd = nr.start + Math.min(node.length, endOffset - currentPos)
      }
    }
    currentPos = nextPos
  }
  return charStart !== null && charEnd !== null && charStart < charEnd
    ? { charStart, charEnd }
    : null
}

function applyAnnotationsFromOffsets(textLayerDiv, annotations, pageNum) {
  const pageWrapper = textLayerDiv.closest(".pdf-page-wrapper")
  const overlay = pageWrapper ? getOrCreateOverlay(pageWrapper) : null
  if (!overlay) return
  overlay.querySelectorAll(".pdf-annotation-highlight, .pdf-annotation-underline").forEach(el => el.remove())
  if (!annotations || annotations.length === 0) return

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  if (!vtm) return
  const text = textLayerDiv.textContent || ''
  let changed = false
  annotations.forEach(ann => {
    const resolved = resolveAnnotationAnchor(text, ann)
    if (!resolved) return
    if (!ann.textAnchor || resolved.startOffset !== ann.startOffset || resolved.endOffset !== ann.endOffset) {
      Object.assign(ann, resolved, { textAnchor: createAnnotationAnchor(text, resolved.startOffset, resolved.endOffset) })
      changed = true
    }
    const vtmRange = domOffsetsToVtmRange(textLayerDiv, vtm, ann.startOffset, ann.endOffset)
    if (!vtmRange) return
    const rects = getSentenceRects(vtmRange, vtm, textLayerDiv)
    rects.forEach(rect => {
      const box = document.createElement("div")
      box.className = ann.type === "underline" ? "pdf-annotation-underline" : "pdf-annotation-highlight"
      box.style.left = rect.left + "px"
      box.style.top = rect.top + "px"
      box.style.width = rect.width + "px"
      box.style.height = rect.height + "px"
      if (ann.type === "underline") box.style.borderBottomColor = ann.color || "#ef4444"
      else box.style.backgroundColor = hexToRgba(ann.color || "#eab308", 0.4)
      box.dataset.startOffset = ann.startOffset
      box.dataset.endOffset = ann.endOffset
      box.dataset.vtmStart = vtmRange.charStart
      box.dataset.vtmEnd = vtmRange.charEnd
      box.dataset.annotationText = ann.text || vtm.fullText.substring(vtmRange.charStart, vtmRange.charEnd)
      overlay.appendChild(box)
    })
  })
  if (changed) {
    const saved = loadAnnotations(state.sessionId)
    saved[`page_${pageNum}`] = annotations
    saveAnnotations(state.sessionId, saved)
  }
  if (activeViewerAnnotationTarget?.page === pageNum) markViewerAnnotationTarget()
}

// PDF와 번역본의 문장 수 차이를 고려한 오프셋 기반 매핑 함수
function getMappedElementsAndIndices(target, pageNum, sentenceIdx) {
  let pdfIdx = -1;
  let transIdx = -1;
  let pdfElements = [];

  const transSpans = Array.from(viewerScrollContainer.querySelectorAll(`.trans-sentence[data-page="${pageNum}"]`));
  const pdfSpans = Array.from(viewerScrollContainer.querySelectorAll(`.pdf-sentence[data-page="${pageNum}"]`));

  if (sentenceIdx >= 10000) {
    pdfIdx = sentenceIdx;
    transIdx = -1;
    pdfElements = pdfSpans.filter(el => parseInt(el.dataset.sentenceIdx || '0', 10) === sentenceIdx);
    return { pdfIdx, transIdx, pdfElements };
  }

  if (transSpans.length === 0 || pdfSpans.length === 0) {
    return { pdfIdx, transIdx, pdfElements };
  }

  // 양측의 고유한 문장 인덱스 집합
  const transIdxSet = new Set(transSpans.map(s => parseInt(s.dataset.sentenceIdx || '0', 10)));
  const pdfIdxSet = new Set(pdfSpans.map(s => parseInt(s.dataset.sentenceIdx || '0', 10)));
  const pdfCount = pdfIdxSet.size;
  const transCount = transIdxSet.size;
  const maxPdfIdx = Math.max(...pdfIdxSet);
  const maxTransIdx = Math.max(...transIdxSet);

  // 만약 사전에 백엔드에서 정렬 매핑한 문장이 존재하면 1:1 직접 매핑을 적용합니다.
  const sentences = state.translationSentences && state.translationSentences[pageNum];
  if (sentences && sentences.length > 0) {
    // LLM에 의해 병합된 빈 번역 문장을 감지하여 상위 그룹 인덱스로 매핑
    const parentIdxMap = [];
    let lastActiveIdx = 0;
    for (let i = 0; i < sentences.length; i++) {
      if (sentences[i].trans && sentences[i].trans.trim()) {
        lastActiveIdx = i;
      }
      parentIdxMap[i] = lastActiveIdx;
    }
    let firstActiveIdx = sentences.findIndex(s => s.trans && s.trans.trim());
    if (firstActiveIdx === -1) firstActiveIdx = 0;
    for (let i = 0; i < firstActiveIdx; i++) {
      parentIdxMap[i] = firstActiveIdx;
    }

    const parentIdx = parentIdxMap[sentenceIdx] ?? sentenceIdx;
    pdfIdx = parentIdx;
    transIdx = parentIdx;

    // 동일한 그룹에 속하는 모든 PDF 엘리먼트 수집
    pdfElements = pdfSpans.filter(el => {
      const idx = parseInt(el.dataset.sentenceIdx || '0', 10);
      return parentIdxMap[idx] === parentIdx;
    });
    return { pdfIdx, transIdx, pdfElements };
  } else {
    // 기존 오프셋/비례식 알고리즘 폴백 (기존 캐시 대응)
    const diff = pdfCount - transCount;
    const absDiff = Math.abs(diff);

    if (absDiff === 0) {
      // 1:1 직접 매핑
      pdfIdx = Math.min(maxPdfIdx, sentenceIdx);
      transIdx = Math.min(maxTransIdx, sentenceIdx);
    } else if (absDiff <= 5) {
      // 오프셋 기반 매핑 (PDF와 번역본 중 어느 쪽이 더 많은지를 구분)
      if (diff > 0) {
        // PDF가 더 많음: PDF 앞에 데더 먹을 문장이 diff개 있다고 가정
        const offset = diff;
        if (target.classList.contains('trans-sentence')) {
          transIdx = sentenceIdx;
          pdfIdx = Math.min(maxPdfIdx, sentenceIdx + offset);
        } else {
          pdfIdx = sentenceIdx;
          transIdx = Math.max(0, Math.min(maxTransIdx, sentenceIdx - offset));
        }
      } else {
        // 번역본이 더 많음: 번역 앞에 데더 먹을 문장이 offset개 있다고 가정
        const offset = -diff; // transCount - pdfCount
        if (target.classList.contains('trans-sentence')) {
          transIdx = sentenceIdx;
          pdfIdx = Math.max(0, Math.min(maxPdfIdx, sentenceIdx - offset));
        } else {
          pdfIdx = sentenceIdx;
          transIdx = Math.min(maxTransIdx, sentenceIdx + offset);
        }
      }
    } else {
      // 큰 차이 → 비례(proportional) 매핑
      if (pdfCount <= 1 || transCount <= 1) {
        pdfIdx = 0;
        transIdx = 0;
      } else {
        const fraction = sentenceIdx / Math.max(target.classList.contains('trans-sentence') ? (transCount - 1) : (pdfCount - 1), 1);
        if (target.classList.contains('trans-sentence')) {
          transIdx = sentenceIdx;
          pdfIdx = Math.min(maxPdfIdx, Math.round(fraction * (pdfCount - 1)));
        } else {
          pdfIdx = sentenceIdx;
          transIdx = Math.min(maxTransIdx, Math.round(fraction * (transCount - 1)));
        }
      }
    }
  }

  // pdfIdx에 매핑되는 모든 PDF span 엘리먼트 수집 (비파괴 시스템에서는 빈 배열일 수 있음)
  pdfElements = pdfSpans.filter(el => parseInt(el.dataset.sentenceIdx || '0', 10) === pdfIdx);

  // VTM 브릿지: 가상 텍스트 맵에서 sentenceRange도 함께 반환하여 어노테이션 시스템 지원
  let sentenceRange = null;
  const vtmRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum];
  if (vtmRanges) {
    sentenceRange = vtmRanges.find(r => {
      const idx = r.sentenceIdx >= 10000 ? (r.originalSentenceIdx ?? r.sentenceIdx) : r.sentenceIdx;
      return idx === pdfIdx;
    }) || null;
  }

  return { pdfIdx, transIdx, pdfElements, sentenceRange };
}

// 커스텀 다이얼로그 확인 모달 유틸리티
function showCustomConfirm(message, { title = '확인', confirmText = '확인', cancelText = '취소', danger = true } = {}) {
  return new Promise((resolve) => {
    const trigger = document.activeElement
    let closing = false
    const modal = document.createElement('div')
    modal.className = 'custom-confirm-modal-wrapper'

    const iconHtml = danger
      ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`
      : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--accent-mid)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;

    const confirmBtnClass = danger ? 'custom-confirm-btn confirm-btn' : 'custom-confirm-btn confirm-btn primary-btn';

    modal.innerHTML = `
      <div class="custom-confirm-modal">
        <div class="custom-confirm-modal-header">
          ${iconHtml}
          <span class="custom-confirm-modal-title">${escapeHtml(title)}</span>
        </div>
        <div class="custom-confirm-modal-body">
          ${escapeHtml(message).replace(/\n/g, '<br>')}
        </div>
        <div class="custom-confirm-modal-footer">
          <button class="custom-confirm-btn cancel-btn">${escapeHtml(cancelText)}</button>
          <button class="${confirmBtnClass}">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `
    const dialog = modal.querySelector('.custom-confirm-modal')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', title)
    document.body.appendChild(modal)
    const cancelButton = modal.querySelector('.cancel-btn')
    const confirmButton = modal.querySelector('.confirm-btn')
    cancelButton.focus()

    const onKeyDown = (event) => {
      const dialogs = document.querySelectorAll('.custom-confirm-modal-wrapper')
      if (dialogs[dialogs.length - 1] !== modal) return
      event.stopPropagation()
      if (closing) {
        event.preventDefault()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        cleanup(false)
      } else if (event.key === 'Tab') {
        event.preventDefault()
        const next = document.activeElement === cancelButton
          ? confirmButton
          : document.activeElement === confirmButton
            ? cancelButton
            : event.shiftKey ? confirmButton : cancelButton
        next.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)

    // Trigger transition
    setTimeout(() => modal.classList.add('active'), 10)

    const cleanup = (value) => {
      if (closing) return
      closing = true
      modal.classList.remove('active')
      setTimeout(() => {
        modal.remove()
        document.removeEventListener('keydown', onKeyDown, true)
        if (trigger?.isConnected) trigger.focus()
        resolve(value)
      }, 200)
    }

    modal.querySelector('.cancel-btn').addEventListener('click', (e) => {
      e.stopPropagation()
      cleanup(false)
    })

    modal.querySelector('.confirm-btn').addEventListener('click', (e) => {
      e.stopPropagation()
      cleanup(true)
    })

    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        cleanup(false)
      }
    })
  })
}

// ── 채팅 인용 이미지 로컬 영속화 ─────────────────────────
// 채팅 메시지 자체(백엔드 DB)에는 "[인용된 이미지 (Page N)]" 같은 텍스트
// placeholder만 저장되고 실제 이미지(base64)는 저장되지 않는다 - 그 결과
// 새로고침/재접속 후 히스토리를 다시 불러오면 인용했던 이미지가 사라지고
// placeholder 텍스트만 남는 문제가 있었다. 이미지 자체는 여기(로컬
// 스토리지, annotations/memos와 동일한 문서별 키 패턴)에 별도 보관해두고,
// 히스토리 렌더링 시 메시지에 함께 저장해둔 참조 ID로 다시 찾아 복원한다
// (같은 브라우저에서 새로고침하는 일반적인 경우는 커버되고, 다른 기기/
// 브라우저에서 열거나 로컬 스토리지가 지워진 경우엔 기존과 동일하게
// placeholder만 보인다 - 완전한 서버측 보관은 이번 범위 밖).
const CHAT_QUOTE_IMAGE_MAX_ENTRIES = 20

function loadChatQuoteImages(sessionId) {
  if (!sessionId) return {}
  try {
    return JSON.parse(localStorage.getItem(`easypaper_chat_quote_images_${sessionId}`)) || {}
  } catch (e) {
    return {}
  }
}

function saveChatQuoteImage(sessionId, quoteId, base64Img) {
  if (!sessionId) return
  try {
    const images = loadChatQuoteImages(sessionId)
    images[quoteId] = base64Img
    // quoteId 자체에 타임스탬프가 앞에 붙어 있어 문자열 정렬 = 시간 순 정렬
    const keys = Object.keys(images).sort()
    if (keys.length > CHAT_QUOTE_IMAGE_MAX_ENTRIES) {
      keys.slice(0, keys.length - CHAT_QUOTE_IMAGE_MAX_ENTRIES).forEach(k => delete images[k])
    }
    localStorage.setItem(`easypaper_chat_quote_images_${sessionId}`, JSON.stringify(images))
  } catch (e) {
    console.warn('Failed to save quoted image locally:', e)
  }
}

function getChatQuoteImage(sessionId, quoteId) {
  if (!sessionId || !quoteId) return null
  return loadChatQuoteImages(sessionId)[quoteId] || null
}

// ── Floating Markdown Memo 관리 ─────────────────────────
function loadMemos(sessionId) {
  if (!sessionId) return {}
  const key = `easypaper_memos_${sessionId}`
  try {
    return ensureLocalResourceIds('memos', sessionId, JSON.parse(localStorage.getItem(key)) || {})
  } catch (e) {
    return {}
  }
}

function saveMemos(sessionId, memos) {
  if (!sessionId) return
  recordLocalResourceChange('memos', sessionId, memos)
  document.dispatchEvent(new CustomEvent('easypaper:resources-changed'))
  scheduleAnnotationSync(sessionId)
}

// ── 하이라이트/밑줄/메모 삭제 실행취소(Ctrl+Z) ──────────────────────
// 삭제 직후 일정 시간 안에는 Ctrl+Z로 되살릴 수 있도록 최근 삭제 내역을 스택으로 보관한다.
const ANNOTATION_UNDO_WINDOW_MS = 8000
let annotationUndoStack = []

// Write one memo back. The page's other memos come from storage, so memos
// synced from another device while a card is open are kept.
function saveMemo(pageNum, memo) {
  const memos = loadMemos(state.sessionId)
  const pageMemos = memos[`page_${pageNum}`] || []
  const index = pageMemos.findIndex(item => item.id === memo.id)
  if (index < 0) pageMemos.push(memo)
  else pageMemos[index] = memo
  memos[`page_${pageNum}`] = pageMemos
  saveMemos(state.sessionId, memos)
}

function removeMemo(pageNum, memo) {
  const memos = loadMemos(state.sessionId)
  memos[`page_${pageNum}`] = (memos[`page_${pageNum}`] || []).filter(item => item.id !== memo.id)
  saveMemos(state.sessionId, memos)
}

function pushAnnotationUndo(action) {
  annotationUndoStack.push({ ...action, expiresAt: Date.now() + ANNOTATION_UNDO_WINDOW_MS })
  if (annotationUndoStack.length > 20) annotationUndoStack.shift()
}

// 만료되지 않은 가장 최근 삭제 내역을 꺼낸다 (만료된 항목은 버리고 계속 탐색)
function popValidAnnotationUndo() {
  const now = Date.now()
  while (annotationUndoStack.length) {
    const action = annotationUndoStack.pop()
    if (action.expiresAt >= now) return action
  }
  return null
}

// 삭제됐던 어노테이션(하이라이트/밑줄) 배열을 스토리지에 되돌려 넣는다
function restoreAnnotationItems(pageNum, items) {
  if (!items || items.length === 0) return
  const annotations = loadAnnotations(state.sessionId)
  if (!annotations[`page_${pageNum}`]) annotations[`page_${pageNum}`] = []
  annotations[`page_${pageNum}`].push(...items)
  saveAnnotations(state.sessionId, annotations)
}

// 삭제됐던 메모 배열을 스토리지에 되돌려 넣는다 (연타 등으로 이미 복원된 항목은 건너뜀)
function restoreMemoItems(pageNum, memos) {
  if (!memos || memos.length === 0) return
  const allMemosObj = loadMemos(state.sessionId)
  const pageMemos = allMemosObj[`page_${pageNum}`] || []
  memos.forEach(m => {
    if (!pageMemos.some(pm => pm.id === m.id)) pageMemos.push(m)
  })
  allMemosObj[`page_${pageNum}`] = pageMemos
  saveMemos(state.sessionId, allMemosObj)
}

function undoLastAnnotationAction() {
  const action = popValidAnnotationUndo()
  if (!action) return false

  const pageWrapper = viewerScrollContainer && viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${action.pageNum}"]`)
  const textLayerDiv = pageWrapper && pageWrapper.querySelector('.textLayer')

  if (action.kind === 'annotation') {
    restoreAnnotationItems(action.pageNum, action.items)
    if (textLayerDiv) reRenderPageAnnotations(textLayerDiv, action.pageNum)
    const restoredMsg = action.items.length > 1
      ? t('viewer:annotation.selectionRestored')
      : (action.items[0].type === 'highlight' ? t('viewer:annotation.highlightRestored') : t('viewer:annotation.underlineRestored'))
    showToast(restoredMsg, 'success')
  } else if (action.kind === 'memo') {
    restoreMemoItems(action.pageNum, [action.memo])
    renderPageMemos(action.pageNum)
    showToast(t('viewer:memo.restored'), 'success')
  } else if (action.kind === 'clear') {
    restoreAnnotationItems(action.pageNum, action.items)
    restoreMemoItems(action.pageNum, action.memos)
    if (textLayerDiv) reRenderPageAnnotations(textLayerDiv, action.pageNum)
    else renderPageMemos(action.pageNum)
    showToast(t('viewer:annotation.deletedRestored'), 'success')
  }
  return true
}

document.addEventListener('keydown', (e) => {
  const isUndoCombo = (e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey
  if (!isUndoCombo || annotationUndoStack.length === 0) return

  // 텍스트 입력 중(메모 편집 등)에는 브라우저 기본 실행취소를 방해하지 않는다
  const active = document.activeElement
  const isEditableTarget = active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)
  if (isEditableTarget) return

  e.preventDefault()
  undoLastAnnotationAction()
})

// 툴바의 "전체 숨기기" 토글 - 개별 memo.hidden 필드와는 별개로, 문서를 보는 동안만
// 켜고 끄는 순수 화면 표시 상태(번역창 접기의 isTransPaneCollapsed와 동일한 패턴).
// 문서(세션)별로 마지막 상태를 기억해두되, 각 메모의 저장된 내용에는 손대지 않는다.
let allMemosHidden = false

function getAllMemosHiddenKey(sessionId) {
  return `easypaper_memos_all_hidden_${sessionId}`
}

function loadAllMemosHiddenState(sessionId) {
  if (!sessionId) return false
  return localStorage.getItem(getAllMemosHiddenKey(sessionId)) === 'true'
}

function updateMemosHideAllBtnUI() {
  if (!memosHideAllBtn) return
  memosHideAllBtn.classList.toggle('active', allMemosHidden)
  const titleKey = allMemosHidden ? 'viewer:memo.showAllHidden' : 'viewer:memo.hideAllTitle'
  const labelKey = allMemosHidden ? 'viewer:memo.showAllHidden' : 'viewer:memo.hideAll'
  memosHideAllBtn.dataset.i18nTitle = titleKey
  memosHideAllBtn.title = allMemosHidden
    ? t('viewer:memo.showAllHidden')
    : t('viewer:memo.hideAllTitle')
  const labelEl = memosHideAllBtn.querySelector('span')
  if (labelEl) {
    labelEl.dataset.i18n = labelKey
    labelEl.textContent = allMemosHidden ? t('viewer:memo.showAllHidden') : t('viewer:memo.hideAll')
  }
}

function redrawAllPageMemos() {
  document.querySelectorAll('.pdf-page-wrapper').forEach(wrapper => {
    const pageNum = parseInt(wrapper.dataset.page, 10)
    if (!isNaN(pageNum)) renderPageMemos(pageNum)
  })
}

if (memosHideAllBtn) {
  memosHideAllBtn.addEventListener('click', () => {
    allMemosHidden = !allMemosHidden
    if (state.sessionId) {
      localStorage.setItem(getAllMemosHiddenKey(state.sessionId), String(allMemosHidden))
    }
    updateMemosHideAllBtnUI()
    redrawAllPageMemos()
    showToast(allMemosHidden ? t('viewer:memo.allHidden') : t('viewer:memo.allShown'), 'info')
  })
}

function updateMemoConnectorLine(pageWrapper, memo) {
  let svg = pageWrapper.querySelector('.memo-connector-svg')
  if (!svg) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', 'memo-connector-svg')
    pageWrapper.appendChild(svg)
  }

  const isLight = document.body.classList.contains('light-theme')
  let strokeColor = 'var(--accent-mid)'
  const colorMode = memo.color || 'default'
  if (colorMode === 'yellow') strokeColor = isLight ? '#d97706' : '#f59e0b'
  else if (colorMode === 'green') strokeColor = isLight ? '#059669' : '#10b981'
  else if (colorMode === 'blue') strokeColor = isLight ? '#2563eb' : '#3b82f6'
  else if (colorMode === 'red') strokeColor = isLight ? '#e11d48' : '#f43f5e'

  let path = svg.getElementById(`connector_${memo.id}`)
  if (!path) {
    path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('id', `connector_${memo.id}`)
    path.setAttribute('stroke', strokeColor)
    path.setAttribute('stroke-width', '1.25')
    path.setAttribute('stroke-dasharray', '3,3')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('fill', 'none')
    path.setAttribute('opacity', '0.5')
    svg.appendChild(path)
  } else {
    path.setAttribute('stroke', strokeColor)
  }

  const sentenceIdx = memo.sentenceIdx
  const pageNum = parseInt(pageWrapper.dataset.page, 10)
  const pageRect = pageWrapper.getBoundingClientRect()

  // VTM 기반 앵커 좌표 계산 (비파괴 시스템 우선, 폴백은 .pdf-sentence 스팬)
  let anchorX = 0, anchorY = 0
  let foundCoords = false

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
  const textLayerForConn = pageWrapper.querySelector('.textLayer')

  if (vtm && sentenceRanges && textLayerForConn) {
    // 사용자가 실제로 드래그해서 선택한 범위(charStart/charEnd)가 저장돼 있으면
    // 그 범위의 시작점을 앵커로 쓰고, 없으면(드웰 호버 등) 문장 전체로 대체한다.
    const hasExplicitRange = memo.charStart != null && memo.charEnd != null
    const sRange = hasExplicitRange
      ? { charStart: memo.charStart, charEnd: memo.charEnd }
      : sentenceRanges.find(r => {
          const idx = r.sentenceIdx >= 10000 ? (r.originalSentenceIdx ?? r.sentenceIdx) : r.sentenceIdx
          return idx === sentenceIdx || r.sentenceIdx === sentenceIdx
        })
    if (sRange) {
      const rects = getSentenceRects(sRange, vtm, textLayerForConn)
      if (rects.length > 0) {
        anchorX = rects[0].left
        anchorY = rects[0].top + rects[0].height / 2
        foundCoords = true
      }
    }
  }

  if (!foundCoords) {
    const sentenceEl = pageWrapper.querySelector(`.pdf-sentence[data-sentence-idx="${sentenceIdx}"]`)
    if (sentenceEl) {
      const { pdfElements } = getMappedElementsAndIndices(sentenceEl, pageNum, sentenceIdx)
      const startEl = (pdfElements && pdfElements.length > 0) ? pdfElements[0] : sentenceEl
      if (startEl) {
        const startRect = startEl.getBoundingClientRect()
        anchorX = startRect.left - pageRect.left
        anchorY = startRect.top - pageRect.top + startRect.height / 2
        foundCoords = true
      }
    }
  }

  if (!foundCoords) {
    path.setAttribute('d', '')
    return
  }

  const memoEl = pageWrapper.querySelector(`.floating-memo[data-id="${memo.id}"]`)
  const cardRect = memoEl?.getBoundingClientRect()
  const wrapperRect = pageWrapper.getBoundingClientRect()
  const displayScale = wrapperRect.width / Math.max(1, pageWrapper.offsetWidth) || 1
  const memoLeft = cardRect ? (cardRect.left - wrapperRect.left) / displayScale : (memo.x / 100) * pageWrapper.offsetWidth
  const memoTop = cardRect ? (cardRect.top - wrapperRect.top) / displayScale : (memo.y / 100) * pageWrapper.offsetHeight
  const lane = memoEl?.closest('.memo-margin-scroll')
  const laneRect = lane?.getBoundingClientRect()
  path.style.display = !memoEl || (laneRect && (cardRect.bottom <= laneRect.top || cardRect.top >= laneRect.bottom)) ? 'none' : ''
  const memoWidth = memoEl ? memoEl.offsetWidth : (memo.width || 260)
  const memoHeight = memoEl ? memoEl.offsetHeight : 160

  const memoCenterX = memoLeft + memoWidth / 2
  const memoCenterY = memoTop + memoHeight / 2

  let targetX = memoCenterX
  let targetY = memoCenterY

  if (anchorX < memoLeft) {
    targetX = memoLeft
  } else if (anchorX > memoLeft + memoWidth) {
    targetX = memoLeft + memoWidth
  }

  if (anchorY < memoTop) {
    targetY = memoTop
  } else if (anchorY > memoTop + memoHeight) {
    targetY = memoTop + memoHeight
  }

  const cpX1 = anchorX + (targetX - anchorX) * 0.5
  const cpY1 = anchorY
  const cpX2 = anchorX + (targetX - anchorX) * 0.5
  const cpY2 = targetY
  path.setAttribute('d', `M ${anchorX} ${anchorY} C ${cpX1} ${cpY1}, ${cpX2} ${cpY2}, ${targetX} ${targetY}`)
}

function renderPageMemos(pageNum, { anchorsOnly = false } = {}) {
  const pageWrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`)
  if (!pageWrapper) return

  const pageMemos = loadMemos(state.sessionId)[`page_${pageNum}`] || []
  pageWrapper.closest('.page-pair')?.querySelectorAll('[data-page-memo-align]').forEach(button => {
    button.disabled = !pageMemos.length
  })
  if (!anchorsOnly) {
    const preserveSpace = !allMemosHidden && pageMemos.some(memo => !memo.hidden && (memo.alignment === 'left' || memo.alignment === 'right'))
    releaseMemoAlignment(pageWrapper, { preserveSpace })
    pageWrapper.querySelectorAll('.floating-memo').forEach(el => {
      el._memoResizeObserver?.disconnect()
      if (el._memoResizeSaveTimer) clearTimeout(el._memoResizeSaveTimer)
      el.remove()
    })
    const svg = pageWrapper.querySelector('.memo-connector-svg')
    if (svg) svg.innerHTML = ''
  }

  // Clear any existing sentence has-memo highlights (VTM 오버레이 및 폴백 스팬)
  const overlay = pageWrapper.querySelector('.pdf-highlight-overlay')
  if (overlay) {
    clearOverlayBoxes(overlay, 'sentence-memo-box')
  }
  pageWrapper.querySelectorAll('.pdf-sentence-has-memo').forEach(el => {
    el.classList.remove('pdf-sentence-has-memo', 'pdf-sentence-has-memo-hidden')
    Array.from(el.classList).forEach(cls => {
      if (cls.startsWith('color-')) el.classList.remove(cls)
    })
    delete el.dataset.memoId
  })

  // 폴백(VTM 미사용) 경로에서 숨겨진 메모의 하이라이트 클릭 시 다시 보이기.
  // .pdf-sentence 스팬은 이 함수가 다시 호출돼도 파괴/재생성되지 않고 그대로
  // 남아있는 요소라, 매번 element에 직접 리스너를 추가하면 재렌더링될 때마다
  // 리스너가 계속 쌓인다. 그래서 pageWrapper 하나당 한 번만 위임 리스너를 걸고,
  // 클릭 시점에 최신 memo 목록을 다시 읽어서 처리한다.
  if (!pageWrapper.dataset.memoRevealBound) {
    pageWrapper.dataset.memoRevealBound = '1'
    pageWrapper.addEventListener('click', (e) => {
      const target = e.target.closest('.pdf-sentence-has-memo-hidden')
      if (!target || !target.dataset.memoId) return
      e.stopPropagation()
      const pNum = parseInt(pageWrapper.dataset.page, 10)
      const allMemosObj = loadMemos(state.sessionId)
      const memos = allMemosObj[`page_${pNum}`] || []
      const targetMemo = memos.find(m => m.id === target.dataset.memoId)
      if (targetMemo) {
        targetMemo.hidden = false
        saveMemos(state.sessionId, allMemosObj)
        renderPageMemos(pNum)
      }
    })
  }

  if (!state.sessionId) return

  pageMemos.forEach(memo => {
    if (!Number.isFinite(memo.x)) memo.x = 10
    if (!Number.isFinite(memo.y)) memo.y = 10
    // 개별 "숨기기"(memo.hidden) 또는 툴바의 "전체 숨기기"(allMemosHidden) 중
    // 하나라도 켜져 있으면 카드는 그리지 않고 PDF 본문의 하이라이트만 남긴다.
    // 전체 숨기기는 순수 화면 표시 상태라 하이라이트를 클릭해도 개별 메모만
    // 되살아나지 않도록, "클릭해서 다시 보이기"는 개별 숨김에만 적용한다.
    const isHiddenIndividually = !!memo.hidden
    const isHidden = isHiddenIndividually || allMemosHidden

    const revealHiddenMemo = () => {
      memo.hidden = false
      saveMemo(pageNum, memo)
      renderPageMemos(pageNum)
    }

    // VTM 기반 메모 하이라이트 (비파괴 시스템) - 카드 표시 여부와 무관하게 항상 그린다
    const vtmForMemo = state.virtualTextMaps && state.virtualTextMaps[pageNum]
    const memoSentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
    let sentenceText = memo.sentenceText || ''

    if (vtmForMemo && memoSentenceRanges) {
      // 사용자가 실제로 드래그해서 선택한 범위(charStart/charEnd)가 저장돼 있으면
      // 그 범위를 그대로 쓰고, 없으면(드웰 호버 등 과거 방식) 문장 전체로 대체한다.
      const hasExplicitRange = memo.charStart != null && memo.charEnd != null
      const memoSRange = hasExplicitRange
        ? { charStart: memo.charStart, charEnd: memo.charEnd }
        : memoSentenceRanges.find(r => {
            const idx = r.sentenceIdx >= 10000 ? (r.originalSentenceIdx ?? r.sentenceIdx) : r.sentenceIdx
            return idx === memo.sentenceIdx
          })
      if (memoSRange) {
        sentenceText = vtmForMemo.fullText.substring(memoSRange.charStart, memoSRange.charEnd).trim()
        const memoTextLayer = pageWrapper.querySelector('.textLayer')
        if (memoTextLayer) {
          const memoOverlay = getOrCreateOverlay(pageWrapper)
          const memoRects = getSentenceRects(memoSRange, vtmForMemo, memoTextLayer)
          memoRects.forEach(r => {
            const box = document.createElement('div')
            const colorClass = `color-${memo.color || 'default'}`
            box.className = isHiddenIndividually
              ? `sentence-memo-box hidden-memo ${colorClass}`
              : `sentence-memo-box ${colorClass}`
            box.style.left = `${r.left}px`
            box.style.top = `${r.top}px`
            box.style.width = `${r.width}px`
            box.style.height = `${r.height}px`
            box.dataset.memoId = memo.id
            if (isHiddenIndividually) {
              box.title = t('viewer:memo.revealHidden')
              box.addEventListener('click', (e) => { e.stopPropagation(); revealHiddenMemo() })
            }
            memoOverlay.appendChild(box)
          })
        }
      }
    } else {
      // 폴백: .pdf-sentence 스팬 기반
      const sentenceEl = pageWrapper.querySelector(`.pdf-sentence[data-sentence-idx="${memo.sentenceIdx}"]`)
      if (sentenceEl) {
        sentenceText = sentenceEl.textContent.trim()
        const { pdfElements } = getMappedElementsAndIndices(sentenceEl, pageNum, memo.sentenceIdx)
        if (pdfElements) {
          pdfElements.forEach(el => {
            el.classList.add('pdf-sentence-has-memo', `color-${memo.color || 'default'}`)
            el.dataset.memoId = memo.id
            if (isHiddenIndividually) {
              // 클릭 시 되살리기는 pageWrapper에 위임된 리스너(위 참고)가 처리한다 -
              // 이 요소는 재렌더링 때마다 파괴되지 않고 남아있어 직접 리스너를
              // 달면 호출될 때마다 중복으로 쌓이기 때문
              el.classList.add('pdf-sentence-has-memo-hidden')
              el.dataset.memoId = memo.id
              el.title = t('viewer:memo.revealHidden')
            }
          })
        }
      }
    }

    if (isHidden || anchorsOnly) return

    // 높이를 저장한 기존 메모는 사용자가 직접 조절한 것으로 간주해 그대로
    // 복원한다. 높이 저장값이 없는 기존/신규 메모는 자동 크기 모드로 시작한다.
    let memoAutoSize = memo.autoSize === true
      || (memo.autoSize !== false && !Number.isFinite(memo.height))
    const memoEl = document.createElement('div')
    memoEl.className = `floating-memo color-${memo.color || 'default'}${memo.collapsed ? ' collapsed' : ''}${memoAutoSize ? ' auto-size' : ''}`
    memoEl._memoData = memo
    memoEl.setAttribute('data-id', memo.id)
    memoEl.style.left = `${memo.x}%`
    memoEl.style.top = `${memo.y}%`
    if (!memoAutoSize && Number.isFinite(memo.width)) memoEl.style.width = `${memo.width}px`
    if (!memoAutoSize && !memo.collapsed && Number.isFinite(memo.height)) memoEl.style.height = `${memo.height}px`

    let isEditing = !memo.content.trim()
    let memoEditStartContent = memo.content

    function persistMemoChange() {
      saveMemo(pageNum, memo)
    }

    function resizeTextareaToContent(textarea) {
      if (!memoAutoSize || !textarea) return
      textarea.style.height = '0px'
      textarea.style.height = `${textarea.scrollHeight}px`
    }

    function dispatchMemoTextareaInput(textarea) {
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    }

    function toggleMemoInlineFormat(textarea, prefix, suffix, placeholder) {
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const selected = textarea.value.slice(start, end)
      const lastFormat = textarea._memoLastInlineFormat
      if (lastFormat?.prefix === prefix
          && lastFormat.suffix === suffix
          && start === lastFormat.start + prefix.length
          && end === lastFormat.end - suffix.length
          && textarea.value.slice(lastFormat.start, lastFormat.end) === lastFormat.wrapped) {
        textarea.setRangeText(lastFormat.content, lastFormat.start, lastFormat.end, 'select')
        textarea.setSelectionRange(lastFormat.start, lastFormat.start + lastFormat.content.length)
        textarea._memoLastInlineFormat = null
        dispatchMemoTextareaInput(textarea)
        return
      }
      const directlyWrapped = start >= prefix.length
        && textarea.value.slice(start - prefix.length, start) === prefix
        && textarea.value.slice(end, end + suffix.length) === suffix
      if (selected.startsWith(prefix) && selected.endsWith(suffix)) {
        const content = selected.slice(prefix.length, -suffix.length)
        textarea.setRangeText(content, start, end, 'select')
        textarea.setSelectionRange(start, start + content.length)
        textarea._memoLastInlineFormat = null
      } else if (directlyWrapped) {
        textarea.setRangeText(selected, start - prefix.length, end + suffix.length, 'select')
        textarea.setSelectionRange(start - prefix.length, end - prefix.length)
        textarea._memoLastInlineFormat = null
      } else {
        // Safari/macOS에서는 Command 단축키 처리 뒤 선택 영역이 커서로 접힐 수
        // 있다. 이 경우에도 커서를 감싼 가장 가까운 Markdown 마커를 찾아
        // 중첩 마커를 추가하지 않고 기존 서식을 해제한다.
        const prefixStart = textarea.value.lastIndexOf(prefix, Math.max(0, start - prefix.length))
        const suffixStart = textarea.value.indexOf(suffix, end)
        const wrapsSelection = prefixStart !== -1
          && suffixStart !== -1
          && prefixStart + prefix.length <= start
          && suffixStart >= end
        if (wrapsSelection) {
          const contentStart = prefixStart + prefix.length
          const content = textarea.value.slice(contentStart, suffixStart)
          const selectionStart = Math.max(prefixStart, start - prefix.length)
          const selectionEnd = Math.max(selectionStart, end - prefix.length)
          textarea.setRangeText(content, prefixStart, suffixStart + suffix.length, 'select')
          textarea.setSelectionRange(selectionStart, Math.min(prefixStart + content.length, selectionEnd))
          textarea._memoLastInlineFormat = null
          dispatchMemoTextareaInput(textarea)
          return
        }
        const content = selected || placeholder
        const wrapped = prefix + content + suffix
        textarea.setRangeText(wrapped, start, end, 'select')
        textarea.setSelectionRange(start + prefix.length, start + prefix.length + content.length)
        textarea._memoLastInlineFormat = {
          prefix, suffix, start, end: start + wrapped.length, wrapped, content,
        }
      }
      dispatchMemoTextareaInput(textarea)
    }

    function memoSelectedLineRange(textarea) {
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
      const nextNewline = textarea.value.indexOf('\n', end)
      return [lineStart, nextNewline === -1 ? textarea.value.length : nextNewline]
    }

    function transformMemoLines(textarea, transform) {
      const [start, end] = memoSelectedLineRange(textarea)
      const lines = textarea.value.slice(start, end).split('\n')
      textarea.setRangeText(lines.map(transform).join('\n'), start, end, 'select')
      dispatchMemoTextareaInput(textarea)
    }

    function toggleMemoLinePrefix(textarea, createPrefix, pattern) {
      const [start, end] = memoSelectedLineRange(textarea)
      const lines = textarea.value.slice(start, end).split('\n')
      const remove = lines.every(line => !line.trim() || pattern.test(line))
      textarea.setRangeText(lines.map((line, index) => {
        pattern.lastIndex = 0
        if (remove) return line.replace(pattern, '$1')
        const indent = line.match(/^\s*/)[0]
        return indent + createPrefix(index) + line.slice(indent.length)
      }).join('\n'), start, end, 'select')
      dispatchMemoTextareaInput(textarea)
    }

    function applyMemoMarkdownShortcut(event, textarea) {
      const caret = textarea.selectionStart
      if (event.key === '[' && !event.ctrlKey && !event.metaKey && !event.altKey
          && caret === textarea.selectionEnd && textarea.value.slice(caret - 1, caret) === '[') {
        event.preventDefault()
        textarea.setRangeText('[]]', caret, caret, 'end')
        textarea.setSelectionRange(caret + 1, caret + 1)
        dispatchMemoTextareaInput(textarea)
        return 'handled'
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
          && caret === textarea.selectionEnd) {
        const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, caret - 1)) + 1
        const match = textarea.value.slice(lineStart, caret).match(/^(\s*)(?:(\d+)\.|([-+*])|(-\s+\[[ xX]\]))\s+(.*)$/)
        if (match) {
          event.preventDefault()
          if (!match[5].trim()) textarea.setRangeText('', lineStart, caret, 'end')
          else {
            const marker = match[2] ? String(Number(match[2]) + 1) + '.' : match[4] ? '- [ ]' : match[3]
            textarea.setRangeText('\n' + match[1] + marker + ' ', caret, caret, 'end')
          }
          dispatchMemoTextareaInput(textarea)
          return 'handled'
        }
      }
      if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        transformMemoLines(textarea, line => event.shiftKey
          ? (line.startsWith('  ') ? line.slice(2) : line.replace(/^ /, ''))
          : '  ' + line)
        return 'handled'
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        return 'cancel'
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return null
      if (event.key === 'Enter') {
        event.preventDefault()
        const [start, end] = memoSelectedLineRange(textarea)
        const line = textarea.value.slice(start, end)
        if (/^\s*-\s+\[[ xX]\]/.test(line)) {
          textarea.setRangeText(line.replace(/^(\s*-\s+\[)([ xX])(\])/, (_, before, mark, after) => (
            before + (mark === ' ' ? 'x' : ' ') + after
          )), start, end, 'end')
          dispatchMemoTextareaInput(textarea)
          return 'handled'
        }
        return 'finish'
      }
      const key = event.key.toLowerCase()
      let format = null
      if (!event.shiftKey && key === 'b') format = ['**', '**', t('viewer:memoFormat.placeholderBold')]
      else if (!event.shiftKey && key === 'i') format = ['*', '*', t('viewer:memoFormat.placeholderItalic')]
      else if (!event.shiftKey && key === 'k') format = ['[', '](url)', t('viewer:memoFormat.placeholderLink')]
      else if (!event.shiftKey && key === 'e') format = ['`', '`', t('viewer:memoFormat.placeholderCode')]
      else if (event.shiftKey && key === 'x') format = ['~~', '~~', t('viewer:memoFormat.placeholderStrikethrough')]
      else if (event.shiftKey && key === 'c') format = ['```\n', '\n```', t('viewer:memoFormat.placeholderCodeBlock')]
      if (format) {
        event.preventDefault()
        event.stopPropagation()
        toggleMemoInlineFormat(textarea, ...format)
        return 'handled'
      }
      if (event.shiftKey && event.code === 'Digit7') {
        event.preventDefault()
        toggleMemoLinePrefix(textarea, index => String(index + 1) + '. ', /^(\s*)\d+\.\s+/)
        return 'handled'
      }
      if (event.shiftKey && event.code === 'Digit8') {
        event.preventDefault()
        toggleMemoLinePrefix(textarea, () => '- ', /^(\s*)[-+*]\s+/)
        return 'handled'
      }
      if (event.shiftKey && key === 'l') {
        event.preventDefault()
        toggleMemoLinePrefix(textarea, () => '- [ ] ', /^(\s*)-\s+\[[ xX]\]\s+/)
        return 'handled'
      }
      if (event.shiftKey && event.code === 'Period') {
        event.preventDefault()
        toggleMemoLinePrefix(textarea, () => '> ', /^(\s*)>\s+/)
        return 'handled'
      }
      return null
    }

    function updateAutoSizeButton() {
      const button = memoEl.querySelector('.auto-size-btn')
      if (!button) return
      const label = memoAutoSize ? t('viewer:memo.useManualResize') : t('viewer:memo.autoResizeToContent')
      button.classList.toggle('active', memoAutoSize)
      button.setAttribute('aria-pressed', String(memoAutoSize))
      button.setAttribute('aria-label', label)
      button.title = label
      button.innerHTML = icon(memoAutoSize ? 'shrink' : 'expand', 12)
    }

    function setMemoAutoSize(enabled, { save = true } = {}) {
      if (memoAutoSize === enabled) return
      const currentWidth = memoEl.offsetWidth
      const currentHeight = memoEl.offsetHeight
      memoAutoSize = enabled
      memo.autoSize = enabled
      memoEl.classList.toggle('auto-size', enabled)
      if (enabled) {
        delete memo.width
        delete memo.height
        memoEl.style.width = ''
        memoEl.style.height = ''
        resizeTextareaToContent(memoEl.querySelector('.floating-memo-textarea'))
      } else {
        memo.width = currentWidth
        memo.height = currentHeight
        memoEl.style.width = `${currentWidth}px`
        memoEl.style.height = `${currentHeight}px`
      }
      updateAutoSizeButton()
      if (save) persistMemoChange()
      requestAnimationFrame(() => updateMemoConnectorLine(pageWrapper, memo))
    }

    const memoFormatLabels = {
      bold: t('viewer:memoFormat.bold'),
      italic: t('viewer:memoFormat.italic'),
      heading: t('viewer:memoFormat.heading'),
      list: t('viewer:memoFormat.list'),
      quote: t('viewer:memoFormat.quote'),
      code: t('viewer:memoFormat.code'),
      link: t('viewer:memoFormat.link'),
    }

    function updateMemoWordCount() {
      const plain = document.createElement('div')
      plain.innerHTML = sanitizeMarkedHtml(marked.parse(prepareMemoMarkdown(memo.content || '')))
      plain.querySelectorAll('br').forEach(el => el.replaceWith(' '))
      plain.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th').forEach(el => el.append(' '))
      const count = (plain.textContent.match(/[^\s]+/gu) || []).filter(word => /[\p{L}\p{N}]/u.test(word)).length
      memoEl.querySelector('.floating-memo-word-count').textContent = t('viewer:memoFormat.words', { count })
    }

    function updateCardContent() {
      const body = memoEl.querySelector('.floating-memo-body')
      const actions = memoEl.querySelector('.floating-memo-actions')
      updateMemoWordCount()

      if (isEditing) {
        const editor = document.createElement('textarea')
        editor.className = 'floating-memo-textarea'
        editor.placeholder = '메모를 입력하세요 (Markdown 및 LaTeX 지원)…'
        editor.value = memo.content || ''
        body.replaceChildren(editor)
        actions.innerHTML = `
          <button class="floating-memo-action-btn delete delete-btn" title="삭제">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        `

        const textarea = body.querySelector('.floating-memo-textarea')
        textarea.focus()
        resizeTextareaToContent(textarea)

        textarea.addEventListener('input', () => {
          memo.content = textarea.value
          updateMemoWordCount()
          resizeTextareaToContent(textarea)
          persistMemoChange()
          requestAnimationFrame(() => updateMemoConnectorLine(pageWrapper, memo))
        })

        textarea.addEventListener('keydown', (event) => {
          const action = applyMemoMarkdownShortcut(event, textarea)
          if (action === 'cancel') {
            memo.content = memoEditStartContent
            persistMemoChange()
            isEditing = false
            updateCardContent()
          } else if (action === 'finish') {
            isEditing = false
            updateCardContent()
          }
        })

        textarea.addEventListener('paste', (event) => {
          const pasted = event.clipboardData?.getData('text/plain')?.trim()
          const start = textarea.selectionStart
          const end = textarea.selectionEnd
          const selected = textarea.value.slice(start, end)
          if (!selected || !/^https?:\/\/\S+$/i.test(pasted || '')) return
          event.preventDefault()
          textarea.setRangeText('[' + selected + '](' + pasted + ')', start, end, 'end')
          dispatchMemoTextareaInput(textarea)
        })

        textarea.addEventListener('blur', () => {
          setTimeout(() => {
            const exists = memoEl.parentNode !== null
            const currentTextarea = memoEl.querySelector('.floating-memo-textarea')
            if (exists && isEditing && currentTextarea === textarea && document.activeElement !== textarea && !document.activeElement?.closest('.floating-memo-format-bar')) {
              isEditing = false
              updateCardContent()
              updateMemoConnectorLine(pageWrapper, memo)
              if (deferredAnnotationRefresh) {
                deferredAnnotationRefresh = false
                refreshSyncedAnnotationView()
              }
            }
          }, 150)
        })

        actions.querySelector('.delete-btn').addEventListener('mousedown', async (e) => {
          e.stopPropagation()
          e.preventDefault()
          const confirmDelete = await showCustomConfirm(t('viewer:memo.deleteConfirm'))
          if (confirmDelete) {
            removeMemo(pageNum, memo)
            pushAnnotationUndo({ kind: 'memo', pageNum, memo })

            // 본문의 선택 영역 및 고정 하이라이트 지우기
            applyActiveHighlight(null, null)
            window.getSelection().removeAllRanges()

            renderPageMemos(pageNum)
          }
        })
      } else {
        let renderedHtml = memo.content
        if (marked && typeof marked.parse === 'function') {
          try {
            renderedHtml = marked.parse(prepareMemoMarkdown(memo.content))
          } catch (e) {
            console.error("Markdown parsing failed:", e)
          }
        }
        body.innerHTML = `<div class="floating-memo-render">${sanitizeMarkedHtml(renderedHtml)}</div>`

        if (window.renderMathInElement) {
          try {
            window.renderMathInElement(body, {
              delimiters: [
                { left: '$$', right: '$$', display: true },
                { left: '$', right: '$', display: false },
                { left: '\\(', right: '\\)', display: false },
                { left: '\\[', right: '\\]', display: true }
              ],
              throwOnError: false
            })
          } catch (e) {
            console.warn("KaTeX rendering failed inside memo:", e)
          }
        }

        actions.innerHTML = `
          <button class="floating-memo-action-btn delete delete-btn" title="삭제">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        `

        actions.querySelector('.delete-btn').addEventListener('click', async (e) => {
          e.stopPropagation()
          const confirmDelete = await showCustomConfirm(t('viewer:memo.deleteConfirm'))
          if (confirmDelete) {
            removeMemo(pageNum, memo)
            pushAnnotationUndo({ kind: 'memo', pageNum, memo })

            // 본문의 선택 영역 및 고정 하이라이트 지우기
            applyActiveHighlight(null, null)
            window.getSelection().removeAllRanges()

            renderPageMemos(pageNum)
          }
        })
      }
    }

    const shortTitle = sentenceText
      ? (sentenceText.length > 20 ? sentenceText.substring(0, 20) + '...' : sentenceText)
      : 'Memo'

    memoEl.innerHTML = `
      <div class="floating-memo-header" tabindex="0" role="group" aria-label="${t('viewer:a11y.memoMove')}">
        <div class="floating-memo-heading">
          <div class="floating-memo-title" title="${escapeHtml(sentenceText)}">
            <span class="floating-memo-title-dot" aria-hidden="true"></span>
            <span class="floating-memo-title-text">${escapeHtml(shortTitle)}</span>
          </div>
          <div class="floating-memo-controls">
            <div class="floating-memo-actions"></div>
            <div class="floating-memo-toolbar">
              <div class="floating-memo-alignment" role="group" aria-label="${t('viewer:memoAlignment.label')}">
                ${['left', 'right'].map(side => `<button type="button" class="floating-memo-align-btn" data-memo-align="${side}" title="${side === 'left' ? t('viewer:memoAlignment.left') : t('viewer:memoAlignment.right')}" aria-label="${side === 'left' ? t('viewer:memoAlignment.left') : t('viewer:memoAlignment.right')}" aria-pressed="${memo.alignment === side}">${icon('panelLeft', 12, 'aria-hidden="true"')}<span>${side === 'left' ? t('viewer:memoAlignment.leftShort') : t('viewer:memoAlignment.rightShort')}</span></button>`).join('')}
              </div>
              <div class="floating-memo-toggles">
                <button type="button" class="floating-memo-action-btn collapse-btn" title="${memo.collapsed ? '메모 펼치기' : '메모 접기'}">
                  ${icon(memo.collapsed ? 'chevronDown' : 'chevronUp', 12)}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="floating-memo-body"></div>
      <div class="floating-memo-footer">
        <div class="floating-memo-format-bar" role="group" aria-label="${t('viewer:memoFormat.label')}">
          ${[
            ['bold', '<span class="memo-fmt-glyph memo-fmt-bold">B</span>'],
            ['italic', '<span class="memo-fmt-glyph memo-fmt-italic">I</span>'],
            ['heading', '<span class="memo-fmt-glyph memo-fmt-heading">H</span>'],
            ['list', '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.2" fill="currentColor" stroke="none"/></svg>'],
            ['quote', '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/></svg>'],
            ['code', '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>'],
            ['link', '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>'],
          ].map(([name, label]) => `<button type="button" data-memo-format="${name}" title="${memoFormatLabels[name]}" aria-label="${memoFormatLabels[name]}">${label}</button>`).join('')}
          <div class="floating-memo-color-picker">
            <button type="button" class="color-dot default ${!memo.color || memo.color === 'default' ? 'selected' : ''}" data-color="default" title="${t('viewer:a11y.defaultColor')}" aria-label="${t('viewer:a11y.color', { color: t('viewer:a11y.defaultColor') })}" aria-pressed="${String(!memo.color || memo.color === 'default')}"></button>
            <button type="button" class="color-dot yellow ${memo.color === 'yellow' ? 'selected' : ''}" data-color="yellow" title="${t('viewer:a11y.yellow')}" aria-label="${t('viewer:a11y.color', { color: t('viewer:a11y.yellow') })}" aria-pressed="${String(memo.color === 'yellow')}"></button>
            <button type="button" class="color-dot green ${memo.color === 'green' ? 'selected' : ''}" data-color="green" title="${t('viewer:a11y.green')}" aria-label="${t('viewer:a11y.color', { color: t('viewer:a11y.green') })}" aria-pressed="${String(memo.color === 'green')}"></button>
            <button type="button" class="color-dot blue ${memo.color === 'blue' ? 'selected' : ''}" data-color="blue" title="${t('viewer:a11y.blue')}" aria-label="${t('viewer:a11y.color', { color: t('viewer:a11y.blue') })}" aria-pressed="${String(memo.color === 'blue')}"></button>
            <button type="button" class="color-dot red ${memo.color === 'red' ? 'selected' : ''}" data-color="red" title="${t('viewer:a11y.red')}" aria-label="${t('viewer:a11y.color', { color: t('viewer:a11y.red') })}" aria-pressed="${String(memo.color === 'red')}"></button>
          </div>
          <button type="button" class="floating-memo-action-btn auto-size-btn${memoAutoSize ? ' active' : ''}" aria-pressed="${String(memoAutoSize)}">
            ${icon(memoAutoSize ? 'shrink' : 'expand', 11)}
          </button>
          <button type="button" class="floating-memo-action-btn hide-btn" title="메모 숨기기 (하이라이트만 표시)">
            ${icon('eyeOff', 11)}
          </button>
        </div>
        <span class="floating-memo-word-count"></span>
      </div>
      <button type="button" class="floating-memo-resize-handle" aria-label="${t('viewer:a11y.memoResize')}" title="${t('viewer:a11y.memoResize')}"></button>
    `

    updateAutoSizeButton()
    updateCardContent()

    memoEl.querySelectorAll('[data-memo-align]').forEach(button => {
      button.addEventListener('click', event => {
        event.stopPropagation()
        memo.alignment = button.dataset.memoAlign
        persistMemoChange()
        pageWrapper._scheduleMemoAlignment?.()
      })
    })
    function detachAlignment() {
      if (!['left', 'right'].includes(memo.alignment)) return
      const rect = memoEl.getBoundingClientRect()
      const origin = pageWrapper.getBoundingClientRect()
      memo.x = (rect.left - origin.left) / origin.width * 100
      memo.y = (rect.top - origin.top) / origin.height * 100
      const focused = memoEl.contains(document.activeElement) ? document.activeElement : null
      delete memo.alignment
      pageWrapper.append(memoEl)
      if (focused) focused.focus({ preventScroll: true })
      memoEl.style.left = `${memo.x}%`
      memoEl.style.top = `${memo.y}%`
      pageWrapper._scheduleMemoAlignment?.()
    }
    const autoSizeBtn = memoEl.querySelector('.auto-size-btn')
    memoEl.querySelectorAll('button').forEach(button => {
      button.addEventListener('mousedown', (event) => {
        event.stopPropagation()
        if (button.closest('.floating-memo-format-bar')) event.preventDefault()
      })
    })
    autoSizeBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      setMemoAutoSize(!memoAutoSize)
    })

    const collapseBtn = memoEl.querySelector('.collapse-btn')
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      memo.collapsed = !memo.collapsed
      persistMemoChange()

      memoEl.classList.toggle('collapsed', memo.collapsed)
      memoEl.style.height = memo.collapsed || memoAutoSize || !Number.isFinite(memo.height)
        ? ''
        : `${memo.height}px`
      collapseBtn.innerHTML = icon(memo.collapsed ? 'chevronDown' : 'chevronUp', 12)
      collapseBtn.title = memo.collapsed ? '메모 펼치기' : '메모 접기'
      setTimeout(() => updateMemoConnectorLine(pageWrapper, memo), 0)
    })

    const hideBtn = memoEl.querySelector('.hide-btn')
    hideBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      memo.hidden = true
      persistMemoChange()
      renderPageMemos(pageNum)
    })

    const formatBar = memoEl.querySelector('.floating-memo-format-bar')
    formatBar.addEventListener('mousedown', event => event.preventDefault())
    formatBar.addEventListener('focusout', event => {
      if (!formatBar.contains(event.relatedTarget)) {
        memoEl.querySelector('.floating-memo-textarea')?.dispatchEvent(new Event('blur'))
      }
    })
    formatBar.addEventListener('click', event => {
      const button = event.target.closest('[data-memo-format]')
      if (!button) return
      event.stopPropagation()
      if (!isEditing) {
        memoEditStartContent = memo.content
        isEditing = true
        updateCardContent()
      }
      const textarea = memoEl.querySelector('.floating-memo-textarea')
      textarea.focus()
      const format = button.dataset.memoFormat
      const inline = { bold: ['**', '**'], italic: ['*', '*'], code: ['`', '`'], link: ['[', '](url)'] }
      if (inline[format]) toggleMemoInlineFormat(textarea, ...inline[format], memoFormatLabels[format])
      else if (format === 'heading') toggleMemoLinePrefix(textarea, () => '## ', /^(\s*)#{1,6}\s+/)
      else if (format === 'list') toggleMemoLinePrefix(textarea, () => '- ', /^(\s*)[-+*]\s+/)
      else if (format === 'quote') toggleMemoLinePrefix(textarea, () => '> ', /^(\s*)>\s+/)
    })

    const body = memoEl.querySelector('.floating-memo-body')
    body.addEventListener('click', (e) => {
      if (isEditing) return
      if (e.target.closest('a')) return
      e.stopPropagation()
      memoEditStartContent = memo.content
      isEditing = true
      updateCardContent()
    })

    const colorDots = memoEl.querySelectorAll('.color-dot')
    colorDots.forEach(dot => {
      dot.addEventListener('click', (e) => {
        e.stopPropagation()
        const selectedColor = dot.getAttribute('data-color')

        memo.color = selectedColor
        persistMemoChange()

        // 카드뿐 아니라 원문 하이라이트(색상 클래스)도 함께 갱신되어야 하므로
        // 전체 재렌더링을 통해 두 경로(카드 UI + VTM/폴백 하이라이트)를 동기화한다
        renderPageMemos(pageNum)
      })
    })

    pageWrapper.appendChild(memoEl)

    // CSS 네이티브 resize를 사용하는 동안 연결선을 실시간으로 맞추고, 사용자가
    // 놓은 최종 크기를 메모 데이터에 저장해 문서를 다시 열어도 복원한다.
    if (window.ResizeObserver) {
      let observedWidth = memoEl.offsetWidth
      let observedHeight = memoEl.offsetHeight
      const resizeObserver = new ResizeObserver(entries => {
        const entry = entries[0]
        if (!entry || memo.collapsed) return
        const borderBox = entry.borderBoxSize?.[0]
        const nextWidth = Math.round(borderBox?.inlineSize ?? memoEl.offsetWidth)
        const nextHeight = Math.round(borderBox?.blockSize ?? memoEl.offsetHeight)
        if (nextWidth === observedWidth && nextHeight === observedHeight) return
        observedWidth = nextWidth
        observedHeight = nextHeight
        if (memoAutoSize) {
          updateMemoConnectorLine(pageWrapper, memo)
          return
        }
        memo.width = nextWidth
        memo.height = nextHeight
        updateMemoConnectorLine(pageWrapper, memo)

        if (memoEl._memoResizeSaveTimer) clearTimeout(memoEl._memoResizeSaveTimer)
        memoEl._memoResizeSaveTimer = setTimeout(() => {
          persistMemoChange()
          memoEl._memoResizeSaveTimer = null
        }, 250)
      })
      memoEl._memoResizeObserver = resizeObserver
      resizeObserver.observe(memoEl)
    }

    const resizeHandle = memoEl.querySelector('.floating-memo-resize-handle')
    resizeHandle.addEventListener('pointerdown', () => {
      setMemoAutoSize(false)
    })
    resizeHandle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
      event.preventDefault(); event.stopPropagation()
      setMemoAutoSize(false, { save: false })
      const step = event.shiftKey ? 20 : 4
      let width = memoEl.offsetWidth
      let height = memoEl.offsetHeight
      if (event.key === 'ArrowLeft') width -= step
      if (event.key === 'ArrowRight') width += step
      if (event.key === 'ArrowUp') height -= step
      if (event.key === 'ArrowDown') height += step
      width = Math.max(220, Math.min(520, width))
      height = Math.max(120, Math.min(Math.round(window.innerHeight * 0.75), height))
      memo.width = Math.round(width)
      memo.height = Math.round(height)
      memoEl.style.width = `${memo.width}px`
      memoEl.style.height = `${memo.height}px`
      updateMemoConnectorLine(pageWrapper, memo)
      persistMemoChange()
      announceA11y(t('viewer:a11y.memoSize', { width: memo.width, height: memo.height }))
    })

    const header = memoEl.querySelector('.floating-memo-header')
    header.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
      if (event.target !== header) return
      event.preventDefault(); event.stopPropagation()
      detachAlignment()
      const step = event.shiftKey ? 20 : 4
      const dxPct = step / Math.max(1, pageWrapper.offsetWidth) * 100
      const dyPct = step / Math.max(1, pageWrapper.offsetHeight) * 100
      if (event.key === 'ArrowLeft') memo.x -= dxPct
      if (event.key === 'ArrowRight') memo.x += dxPct
      if (event.key === 'ArrowUp') memo.y -= dyPct
      if (event.key === 'ArrowDown') memo.y += dyPct
      // Margin layouts can legitimately extend beyond the PDF's dimensions.
      // Preserve those coordinates when returning to free movement.
      memoEl.style.left = `${memo.x}%`
      memoEl.style.top = `${memo.y}%`
      updateMemoConnectorLine(pageWrapper, memo)
      persistMemoChange()
      announceA11y(t('viewer:a11y.memoPosition', { x: Math.round(memoEl.offsetLeft), y: Math.round(memoEl.offsetTop) }))
    })
    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('button, input, textarea, a')) return
      e.preventDefault(); e.stopPropagation()
      detachAlignment()
      const startMouseX = e.clientX
      const startMouseY = e.clientY
      const startX = memo.x
      const startY = memo.y

      const onMouseMove = (moveEvt) => {
        const dx = moveEvt.clientX - startMouseX
        const dy = moveEvt.clientY - startMouseY

        const dxPct = (dx / pageWrapper.offsetWidth) * 100
        const dyPct = (dy / pageWrapper.offsetHeight) * 100

        const newX = startX + dxPct
        const newY = startY + dyPct

        memo.x = newX
        memo.y = newY

        memoEl.style.left = `${newX}%`
        memoEl.style.top = `${newY}%`

        updateMemoConnectorLine(pageWrapper, memo)
      }

      const onMouseUp = () => {
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)
        persistMemoChange()
      }

      document.addEventListener('mousemove', onMouseMove)
      document.addEventListener('mouseup', onMouseUp)
    })

    setTimeout(() => {
      updateMemoConnectorLine(pageWrapper, memo)
    }, 50)
  })
  if (anchorsOnly) pageWrapper._scheduleMemoAlignment?.()
  else installMemoAlignment(pageWrapper, pageMemos, () => state.pdfPageSentences?.[pageNum] || [], updateMemoConnectorLine)
}

function createMemoFromQuotedAnswer(context, answer, button) {
  if (!state.sessionId || !context?.pageNum) return false
  const pageNum = Number(context.pageNum)
  const charStart = Number(context.charStart)
  const charEnd = Number(context.charEnd)
  if (!Number.isInteger(pageNum) || !Number.isInteger(charStart)
      || !Number.isInteger(charEnd) || charStart >= charEnd) return false

  const allMemosObj = loadMemos(state.sessionId)
  const pageKey = `page_${pageNum}`
  const pageMemos = allMemosObj[pageKey] || []
  const duplicate = pageMemos.some(memo =>
    memo.source === 'chat-answer'
    && memo.charStart === charStart
    && memo.charEnd === charEnd
    && memo.sourceQuestion === context.question
    && memo.sourceAnswer === answer
  )
  if (duplicate) {
    showToast(t('chat:memo.alreadyCreated'), 'info')
    return false
  }

  const sentenceRanges = state.pdfPageSentences?.[pageNum] || []
  const anchorRange = findSentenceAtChar(charStart, sentenceRanges)
    || findSentenceAtChar(Math.max(charStart, charEnd - 1), sentenceRanges)
  const sentenceIdx = anchorRange
    ? (anchorRange.sentenceIdx >= 10000 ? (anchorRange.originalSentenceIdx ?? 0) : anchorRange.sentenceIdx)
    : 0

  let x = 68
  let y = 12
  const pageWrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`)
  const vtm = state.virtualTextMaps?.[pageNum]
  const textLayer = pageWrapper?.querySelector('.textLayer')
  if (pageWrapper && vtm && textLayer) {
    const rects = getSentenceRects({ charStart, charEnd }, vtm, textLayer)
    if (rects.length) {
      const firstRect = rects[0]
      x = Math.min(Math.max(10, ((firstRect.left + firstRect.width / 2) / pageWrapper.offsetWidth) * 100), 70)
      y = Math.min(Math.max(10, ((firstRect.top + firstRect.height) / pageWrapper.offsetHeight) * 100 + 4), 85)
    }
  }

  const quotedBlock = String(context.quote || '').split('\n').map(line => `> ${line}`).join('\n')
  const content = `### ${t('chat:memo.quoteHeading')}\n${quotedBlock}\n\n### ${t('chat:memo.questionHeading')}\n${context.question}\n\n### ${t('chat:memo.answerHeading')}\n${answer}`
  pageMemos.push({
    id: `memo_${Date.now()}`,
    pageNum,
    sentenceIdx,
    sentenceText: context.quote,
    charStart,
    charEnd,
    content,
    createdAt: new Date().toISOString(),
    x,
    y,
    source: 'chat-answer',
    sourceQuestion: context.question,
    sourceAnswer: answer,
  })
  allMemosObj[pageKey] = pageMemos
  saveMemos(state.sessionId, allMemosObj)
  globalAnalyticsTracker.trackInteraction('memo', pageNum)
  renderPageMemos(pageNum)
  scrollToPage(viewerScrollContainer, pageNum)
  if (button) {
    button.disabled = true
    button.textContent = t('chat:memo.createdAction')
  }
  showToast(t('chat:memo.created'), 'success')
  return true
}

// explicitRange({charStart, charEnd})가 주어지면 사용자가 실제로 드래그해서 고른
// 정확한 범위로 메모를 만들고, 없으면(드웰 호버 등) 문장 전체 범위를 사용한다.
function createFloatingMemoForSentence(pageNum, sentenceIdx, explicitRange) {
  if (!state.sessionId) return

  const pageWrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`)
  if (!pageWrapper) return

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
  if (!vtm || !sentenceRanges) return

  const sRange = sentenceRanges.find(r => {
    const idx = r.sentenceIdx >= 10000 ? (r.originalSentenceIdx ?? r.sentenceIdx) : r.sentenceIdx
    return idx === sentenceIdx || r.sentenceIdx === sentenceIdx
  })
  if (!sRange) return

  const memoRange = explicitRange || { charStart: sRange.charStart, charEnd: sRange.charEnd }

  const sentenceText = vtm.fullText.substring(memoRange.charStart, memoRange.charEnd).trim()

  const textLayer = pageWrapper.querySelector('.textLayer')
  if (!textLayer) return

  const rects = getSentenceRects(memoRange, vtm, textLayer)
  if (rects.length === 0) return

  const firstRect = rects[0]
  const sentenceX = firstRect.left
  const sentenceY = firstRect.top

  const leftPct = Math.min(Math.max(10, ((sentenceX + firstRect.width / 2) / pageWrapper.offsetWidth) * 100), 70)
  const topPct = Math.min(Math.max(10, ((sentenceY + firstRect.height) / pageWrapper.offsetHeight) * 100 + 4), 85)

  const allMemosObj = loadMemos(state.sessionId)
  if (!allMemosObj[`page_${pageNum}`]) {
    allMemosObj[`page_${pageNum}`] = []
  }

  const newMemo = {
    id: `memo_${Date.now()}`,
    pageNum: pageNum,
    sentenceIdx: sentenceIdx,
    sentenceText: sentenceText,
    charStart: memoRange.charStart,
    charEnd: memoRange.charEnd,
    content: '',
    createdAt: new Date().toISOString(),
    x: leftPct,
    y: topPct
  }

  allMemosObj[`page_${pageNum}`].push(newMemo)
  saveMemos(state.sessionId, allMemosObj)
  globalAnalyticsTracker.trackInteraction('memo', pageNum)

  renderPageMemos(pageNum)
  pageWrapper.closest('.page-pair, .pdf-page-wrapper')
    .querySelector(`.floating-memo[data-id="${newMemo.id}"] .floating-memo-textarea`)?.focus({ preventScroll: true })
}

// ── 팝업 툴팁 선택 메뉴 관리 ──
let selectionMenu = null
let sentenceHoverTimer = null
let selectionMenuHideTimer = null

function createSelectionMenu() {
  if (selectionMenu) return selectionMenu

  const menu = document.createElement('div')
  menu.id = 'selection-menu'
  menu.className = 'selection-menu'
  menu.setAttribute('role', 'toolbar')
  menu.setAttribute('aria-label', t('viewer:comfort.quickActions'))
  menu.innerHTML = `
    <div class="menu-annotate-group">
      <!-- 하이라이트 그룹 -->
      <div class="expand-wrapper highlight-wrapper">
        <button type="button" class="menu-btn highlight-btn" title="하이라이트 (우클릭: 색상 변경)" aria-label="하이라이트 (우클릭: 색상 변경)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <div class="expand-colors highlight-colors">
          <button type="button" class="color-dot" data-color="#eab308" style="--dot-color: #eab308;" title="노랑" aria-label="노랑"></button>
          <button type="button" class="color-dot" data-color="#22c55e" style="--dot-color: #22c55e;" title="초록" aria-label="초록"></button>
          <button type="button" class="color-dot" data-color="#3b82f6" style="--dot-color: #3b82f6;" title="파랑" aria-label="파랑"></button>
          <button type="button" class="color-dot" data-color="#ec4899" style="--dot-color: #ec4899;" title="핑크" aria-label="핑크"></button>
        </div>
      </div>

      <!-- 밑줄 그룹 -->
      <div class="expand-wrapper underline-wrapper">
        <button type="button" class="menu-btn underline-btn" title="밑줄 (우클릭: 색상 변경)" aria-label="밑줄 (우클릭: 색상 변경)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3v7a6 6 0 0 0 12 0V3"/><line x1="4" y1="21" x2="20" y2="21"/></svg>
        </button>
        <div class="expand-colors underline-colors">
          <button type="button" class="color-dot" data-color="#ef4444" style="--dot-color: #ef4444;" title="빨강" aria-label="빨강"></button>
          <button type="button" class="color-dot" data-color="#f97316" style="--dot-color: #f97316;" title="주황" aria-label="주황"></button>
          <button type="button" class="color-dot" data-color="#3b82f6" style="--dot-color: #3b82f6;" title="파랑" aria-label="파랑"></button>
          <button type="button" class="color-dot" data-color="#a855f7" style="--dot-color: #a855f7;" title="보라" aria-label="보라"></button>
        </div>
      </div>

      <!-- 지우기 버튼 -->
      <button type="button" class="menu-btn clear-btn" title="지우기" aria-label="지우기">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
      </button>

      <!-- 메모 추가 버튼 -->
      <button type="button" class="menu-btn memo-btn" title="메모 추가" aria-label="메모 추가">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>
      </button>

      <div class="menu-divider" aria-hidden="true"></div>
    </div>
    <button type="button" class="menu-btn ask-ai-btn ai-action-btn is-sm" title="AI 어시스턴트에게 질문" aria-label="AI 어시스턴트에게 질문">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>
      <span>${t('viewer:selection.askAi')}</span>
    </button>
  `
  document.body.appendChild(menu)
  selectionMenu = menu

  menu.addEventListener('mouseenter', () => {
    if (selectionMenuHideTimer) {
      clearTimeout(selectionMenuHideTimer)
      selectionMenuHideTimer = null
    }
  })

  menu.addEventListener('mouseleave', () => {
    hideSelectionMenuWithDelay()
  })

  menu.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  const highlightBtn = menu.querySelector('.highlight-btn')
  const underlineBtn = menu.querySelector('.underline-btn')
  const highlightWrapper = menu.querySelector('.highlight-wrapper')
  const underlineWrapper = menu.querySelector('.underline-wrapper')

  function updateActiveColors() {
    highlightBtn.querySelector('svg').style.color = state.activeHighlightColor
    underlineBtn.querySelector('svg').style.color = state.activeUnderlineColor

    menu.querySelectorAll('.highlight-colors .color-dot').forEach(dot => {
      if (dot.dataset.color === state.activeHighlightColor) {
        dot.classList.add('selected')
      } else {
        dot.classList.remove('selected')
      }
    })
    menu.querySelectorAll('.underline-colors .color-dot').forEach(dot => {
      if (dot.dataset.color === state.activeUnderlineColor) {
        dot.classList.add('selected')
      } else {
        dot.classList.remove('selected')
      }
    })
  }

  // 컬러 서클 클릭 핸들러 바인딩 (클릭 시 마킹 즉시 적용 및 메뉴 닫기)
  menu.querySelectorAll('.highlight-colors .color-dot').forEach(dot => {
    dot.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      state.activeHighlightColor = dot.dataset.color
      updateActiveColors()
      handleAnnotate('highlight', state.activeHighlightColor)
    })
  })

  menu.querySelectorAll('.underline-colors .color-dot').forEach(dot => {
    dot.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      state.activeUnderlineColor = dot.dataset.color
      updateActiveColors()
      handleAnnotate('underline', state.activeUnderlineColor)
    })
  })

  const syncColorExpanded = () => {
    highlightBtn.setAttribute('aria-expanded', String(highlightWrapper.classList.contains('expanded')))
    underlineBtn.setAttribute('aria-expanded', String(underlineWrapper.classList.contains('expanded')))
  }
  syncColorExpanded()

  // 메인 아이콘 좌클릭: 활성화된 기존 색상으로 즉시 마킹 처리 적용
  highlightBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    handleAnnotate('highlight', state.activeHighlightColor)
  })

  // 메인 아이콘 우클릭 또는 ArrowDown: 색상 선택기 확장 토글
  highlightBtn.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    underlineWrapper.classList.remove('expanded')
    highlightWrapper.classList.toggle('expanded')
    syncColorExpanded()
  })
  highlightBtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation()
      underlineWrapper.classList.remove('expanded')
      highlightWrapper.classList.add('expanded')
      syncColorExpanded()
      window.requestAnimationFrame(() => highlightWrapper.querySelector('.color-dot')?.focus())
    }
  })

  // 메인 밑줄 좌클릭: 활성화된 기존 색상으로 즉시 마킹 처리 적용
  underlineBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    handleAnnotate('underline', state.activeUnderlineColor)
  })

  // 메인 밑줄 우클릭 또는 ArrowDown: 색상 선택기 확장 토글
  underlineBtn.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    highlightWrapper.classList.remove('expanded')
    underlineWrapper.classList.toggle('expanded')
    syncColorExpanded()
  })
  underlineBtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation()
      highlightWrapper.classList.remove('expanded')
      underlineWrapper.classList.add('expanded')
      syncColorExpanded()
      window.requestAnimationFrame(() => underlineWrapper.querySelector('.color-dot')?.focus())
    }
  })

  menu.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    const items = Array.from(menu.querySelectorAll('button:not([disabled])')).filter(btn => {
      const style = window.getComputedStyle(btn)
      return style.visibility !== 'hidden' && style.display !== 'none' && btn.getClientRects().length > 0
    })
    if (!items.length) return
    e.preventDefault()
    const idx = items.indexOf(document.activeElement)
    const next = items[(Math.max(idx, 0) + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length]
    next?.focus()
  })

  menu.querySelector('.clear-btn').addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    handleAnnotate('clear')
  })

  menu.querySelector('.memo-btn').addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation()

    const selection = window.getSelection()
    const hasActiveSelection = selection && !selection.isCollapsed && selection.rangeCount > 0

    // ── 케이스 1: 드웰(700ms hover) 선택 상태 ──
    if (!hasActiveSelection && state.hoverSelectedPageNum != null && state.hoverSelectedSentenceIdx != null) {
      createFloatingMemoForSentence(state.hoverSelectedPageNum, state.hoverSelectedSentenceIdx)
      hideSelectionMenu()
      return
    }

    // ── 케이스 2: 일반 드래그/텍스트 선택 상태 ──
    if (hasActiveSelection) {
      const range = selection.getRangeAt(0)
      let startEl = range.startContainer
      if (startEl.nodeType === 3) startEl = startEl.parentElement
      if (!startEl) { hideSelectionMenu(); return }

      const pageWrapper = startEl.closest('.pdf-page-wrapper')
      if (!pageWrapper) { hideSelectionMenu(); return }
      const pageNum = parseInt(pageWrapper.dataset.page, 10)
      if (isNaN(pageNum)) { hideSelectionMenu(); return }

      // VTM 기반: 실제로 드래그해서 선택한 범위 그대로 메모 하이라이트를 만든다.
      // (sentenceIdx는 기존 메모 조회/삭제 등 하위 로직 호환을 위한 소속 문장
      // 앵커일 뿐, 하이라이트 범위 자체는 selRange를 그대로 사용한다)
      const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
      const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
      if (vtm && sentenceRanges) {
        const selRange = getVtmCharRangeFromSelection(range, vtm)
        if (selRange) {
          const anchorSRange = findSentenceAtChar(selRange.charStart, sentenceRanges)
            || findSentenceAtChar(Math.max(selRange.charStart, selRange.charEnd - 1), sentenceRanges)
            || sentenceRanges[0]
          const sentenceIdx = anchorSRange.sentenceIdx >= 10000 ? (anchorSRange.originalSentenceIdx ?? 0) : anchorSRange.sentenceIdx
          createFloatingMemoForSentence(pageNum, sentenceIdx, selRange)
          hideSelectionMenu()
          return
        }
      }

      // 폴백: .pdf-sentence 스팬 기반 (하위 호환)
      let sentenceEl = startEl.closest('.pdf-sentence')
      if (!sentenceEl) {
        const common = range.commonAncestorContainer
        const commonEl = common.nodeType === 3 ? common.parentElement : common
        sentenceEl = commonEl && commonEl.closest('.pdf-sentence')
      }
      if (sentenceEl) {
        const sentenceIdx = parseInt(sentenceEl.dataset.sentenceIdx, 10)
        createFloatingMemoForSentence(pageNum, sentenceIdx)
      }
    }
    hideSelectionMenu()
  })

  menu.querySelector(".ask-ai-btn").addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation()
    const selection = window.getSelection()
    const nativeText = extractSelectionText(selection).trim()
    let text = nativeText
    let sourcePage = null
    let quoteRange = null
    if (nativeText && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0)
      const commonNode = range.commonAncestorContainer
      const commonEl = commonNode.nodeType === Node.ELEMENT_NODE ? commonNode : commonNode.parentElement
      const pageWrapper = commonEl?.closest(".textLayer")?.closest(".pdf-page-wrapper")
      sourcePage = pageWrapper ? Number.parseInt(pageWrapper.dataset.page, 10) : null
      const vtm = Number.isInteger(sourcePage) ? state.virtualTextMaps?.[sourcePage] : null
      quoteRange = vtm ? getVtmCharRangeFromSelection(range, vtm) : null
    } else if (state.hoverSelectedRange && state.hoverSelectedPageNum != null) {
      const vtm = state.virtualTextMaps && state.virtualTextMaps[state.hoverSelectedPageNum]
      text = vtm ? vtm.fullText.substring(state.hoverSelectedRange.charStart, state.hoverSelectedRange.charEnd).trim() : ""
      sourcePage = state.hoverSelectedPageNum
      quoteRange = state.hoverSelectedRange
    }
    if (text) askAIAssistant(text, {
      sourcePage: Number.isInteger(sourcePage) ? sourcePage : null,
      charStart: quoteRange?.charStart,
      charEnd: quoteRange?.charEnd,
    })
    if (selection) selection.removeAllRanges()
    hideSelectionMenu()
  })

  for (const [key, label, prompt] of [
    ['viewer:comfort.translate', t('viewer:comfort.translate'), () => t('viewer:comfort.translatePrompt', { language: getTranslationOptions().targetLang })],
    ['viewer:comfort.explain', t('viewer:comfort.explain'), () => t('viewer:comfort.explainPrompt')],
  ]) {
    const button = document.createElement('button')
    button.type = 'button'; button.className = 'menu-btn text-action-btn'; button.dataset.i18n = key; button.textContent = label
    button.addEventListener('click', () => askAiWithPrompt(() => menu.querySelector('.ask-ai-btn').click(), prompt()))
    menu.prepend(button)
  }
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); hideSelectionMenu(); viewerScrollContainer.focus() }
  })
  updateActiveColors()
  return menu
}

// ── 어노테이션(하이라이트/밑줄/메모) 마우스 호버 툴팁 관리 ──
let annHoverTooltip = null
let annHoverHideTimer = null
let activeHoveredSpan = null       // 하이라이트/밑줄 span (있을 때만) - 삭제 버튼의 대상
let activeHoveredPageNum = null
let activeHoveredSentenceIdx = null
let activeHoveredMemo = null       // 현재 호버 중인 위치에 이미 존재하는 메모 (있으면)
let activeHoveredText = ''

// 해당 페이지/문장에 이미 저장된 메모가 있는지 조회
function lookupMemoForSentence(pageNum, sentenceIdx) {
  if (pageNum == null || sentenceIdx == null || isNaN(sentenceIdx)) return null
  const allMemos = loadMemos(state.sessionId)
  const pageMemos = allMemos[`page_${pageNum}`] || []
  return pageMemos.find(m => m.sentenceIdx === sentenceIdx) || null
}

function findAnnotationOverlayAtPoint(pageNum, x, y) {
  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  if (!vtm) return null
  const charIdx = estimateCharIdxFromPoint(x, y, vtm)
  if (charIdx < 0) return null
  const pageWrapper = viewerScrollContainer.querySelector(".pdf-page-wrapper[data-page=\"" + pageNum + "\"]")
  if (!pageWrapper) return null
  return Array.from(pageWrapper.querySelectorAll(".pdf-annotation-highlight, .pdf-annotation-underline")).find(box => {
    const start = Number(box.dataset.vtmStart)
    const end = Number(box.dataset.vtmEnd)
    return Number.isFinite(start) && Number.isFinite(end) && charIdx >= start && charIdx < end
  }) || null
}

// 하이라이트/밑줄 overlay의 화면 위치로부터 소속 문장의 sentenceIdx를 역추적
function resolveSentenceIdxFromSpan(span, pageNum) {
  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
  const rect = span.getBoundingClientRect()
  const charIdx = vtm ? estimateCharIdxFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2, vtm) : -1
  const sRange = (charIdx >= 0 && sentenceRanges) ? findSentenceAtChar(charIdx, sentenceRanges) : null
  if (sRange) return sRange.sentenceIdx >= 10000 ? (sRange.originalSentenceIdx ?? 0) : sRange.sentenceIdx

  // 폴백: .pdf-sentence 스팬 기반
  const sentenceEl = span.closest('.pdf-sentence')
  if (sentenceEl) {
    const idx = parseInt(sentenceEl.dataset.sentenceIdx, 10)
    if (!isNaN(idx)) return idx
  }
  return null
}

// VTM 기반 sentenceRange의 뷰포트 상 경계 사각형 (메모 전용 호버 - 실제 span이 없을 때 툴팁 위치 계산용)
function getSentenceViewportRect(sentenceRange, vtm) {
  const nodeRanges = vtm.nodeRanges
  let startNode = null, startOff = 0, endNode = null, endOff = 0
  for (const nr of nodeRanges) {
    if (startNode === null && nr.end > sentenceRange.charStart) { startNode = nr.node; startOff = Math.max(0, sentenceRange.charStart - nr.start) }
    if (nr.start < sentenceRange.charEnd) { endNode = nr.node; endOff = Math.min(nr.node.length, sentenceRange.charEnd - nr.start) }
  }
  if (!startNode || !endNode) return null
  try {
    const r = document.createRange()
    r.setStart(startNode, startOff)
    r.setEnd(endNode, endOff)
    return r.getBoundingClientRect()
  } catch (e) { return null }
}

// 현재 컨텍스트(activeHoveredSpan/activeHoveredMemo)에 맞춰 버튼 표시 상태 갱신
function updateAnnHoverTooltipButtons(tooltip) {
  const deleteBtn = tooltip.querySelector('.delete-ann-btn')
  const dividers = tooltip.querySelectorAll('.menu-divider')

  // 삭제(하이라이트/밑줄) 버튼은 실제로 지울 대상이 있을 때만 노출
  if (deleteBtn) {
    deleteBtn.style.display = activeHoveredSpan ? '' : 'none'
  }
  if (dividers[0]) {
    dividers[0].style.display = activeHoveredSpan ? '' : 'none'
  }

  const memoBtn = tooltip.querySelector('.memo-ann-btn')
  if (memoBtn) {
    const hasMemo = !!activeHoveredMemo
    const memoLabel = hasMemo ? t('viewer:memo.deleteAction') : t('viewer:memo.addAction')
    memoBtn.title = memoLabel
    memoBtn.setAttribute('aria-label', memoLabel)
    memoBtn.classList.toggle('delete-ann-btn', hasMemo)
    memoBtn.innerHTML = hasMemo
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>'
  }
}

function createAnnHoverTooltip() {
  if (annHoverTooltip) return annHoverTooltip

  const tooltip = document.createElement('div')
  tooltip.id = 'ann-hover-tooltip'
  tooltip.className = 'selection-menu ann-hover-tooltip hidden'
  tooltip.setAttribute('role', 'toolbar')
  tooltip.setAttribute('aria-label', t('viewer:comfort.quickActions'))
  tooltip.innerHTML = `
    <button type="button" class="menu-btn delete-ann-btn" title="삭제" aria-label="삭제">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
    </button>
    <div class="menu-divider" aria-hidden="true"></div>
    <button type="button" class="menu-btn memo-ann-btn" title="메모 추가" aria-label="메모 추가">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>
    </button>
    <div class="menu-divider" aria-hidden="true"></div>
    <button type="button" class="menu-btn ask-ai-btn ask-ai-ann-btn ai-action-btn is-sm" title="AI 어시스턴트에게 질문" aria-label="AI 어시스턴트에게 질문">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>
      <span>${t('viewer:selection.askAi')}</span>
    </button>
  `
  document.body.appendChild(tooltip)
  annHoverTooltip = tooltip

  tooltip.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })

  tooltip.addEventListener('mouseenter', () => {
    if (annHoverHideTimer) {
      clearTimeout(annHoverHideTimer)
      annHoverHideTimer = null
    }
  })

  tooltip.addEventListener('mouseleave', () => {
    hideAnnHoverTooltipWithDelay()
  })

  tooltip.querySelector('.delete-ann-btn').addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation()
    if (!activeHoveredSpan) return

    const pageWrapper = activeHoveredSpan.closest('.pdf-page-wrapper')
    if (!pageWrapper) return
    const pageNum = parseInt(pageWrapper.dataset.page, 10)
    const textLayerDiv = pageWrapper.querySelector('.textLayer')
    if (!textLayerDiv) return

    // 마우스가 실제로 올라가 있던 span의 타입(하이라이트/밑줄)만 지운다 - 같은 범위에
    // 하이라이트와 밑줄이 중첩 적용된 경우, 겹치는 다른 타입까지 함께 지워지면 안 된다.
    const annType = activeHoveredSpan.classList.contains('pdf-annotation-highlight') ? 'highlight' : 'underline'

    // 어노테이션 스팬의 dataset에서 직접 오프셋 정보 추출
    const annStartOffset = parseInt(activeHoveredSpan.dataset.startOffset, 10)
    const annEndOffset   = parseInt(activeHoveredSpan.dataset.endOffset,   10)

    if (!isNaN(annStartOffset) && !isNaN(annEndOffset)) {
      // 직접 오프셋으로 삭제 (신뢰 경로)
      const annotations = loadAnnotations(state.sessionId)
      if (annotations[`page_${pageNum}`]) {
        const removed = []
        // 같은 타입이면서 범위가 겹치는 것들만 삭제
        annotations[`page_${pageNum}`] = annotations[`page_${pageNum}`].filter(ann => {
          if (ann.type !== annType) return true
          if (!resolveAnnotationAnchor(textLayerDiv.textContent || '', ann)) return true
          const isOverlapping = ann.startOffset < annEndOffset && ann.endOffset > annStartOffset
          if (isOverlapping) removed.push(ann)
          return !isOverlapping
        })
        if (removed.length > 0) {
          saveAnnotations(state.sessionId, annotations)
          pushAnnotationUndo({ kind: 'annotation', pageNum, items: removed })
          showToast(t('viewer:annotation.deleted'), 'success')
          reRenderPageAnnotations(textLayerDiv, pageNum)
        }
      }
    } else {
      // 폴백: VTM 기반 선택 범위 계산
      const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
      const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
      const annRect = activeHoveredSpan.getBoundingClientRect()
      const charIdx = vtm ? estimateCharIdxFromPoint(annRect.left + annRect.width / 2, annRect.top + annRect.height / 2, vtm) : -1
      const sRange = (charIdx >= 0 && sentenceRanges) ? findSentenceAtChar(charIdx, sentenceRanges) : null

      if (sRange && vtm) {
        // sentenceRange 전체 범위에 해당하는 textLayer offset 계산
        const nodeRanges = vtm.nodeRanges
        let startNode = null, startOff = 0, endNode = null, endOff = 0
        for (const nr of nodeRanges) {
          if (startNode === null && nr.end > sRange.charStart) { startNode = nr.node; startOff = Math.max(0, sRange.charStart - nr.start) }
          if (nr.start < sRange.charEnd) { endNode = nr.node; endOff = Math.min(nr.node.length, sRange.charEnd - nr.start) }
        }
        if (startNode && endNode) {
          try {
            const r = document.createRange()
            r.setStart(startNode, startOff)
            r.setEnd(endNode, endOff)
            const sentenceOffsets = getPageTextOffset(r, textLayerDiv)
            if (sentenceOffsets.startOffset !== null && sentenceOffsets.endOffset !== null) {
              const annotations = loadAnnotations(state.sessionId)
              if (annotations[`page_${pageNum}`]) {
                const removed = []
                annotations[`page_${pageNum}`] = annotations[`page_${pageNum}`].filter(ann => {
                  if (!resolveAnnotationAnchor(textLayerDiv.textContent || '', ann)) return true
                  if (ann.type !== annType) return true
                  const isOverlapping = ann.startOffset < sentenceOffsets.endOffset
                    && ann.endOffset > sentenceOffsets.startOffset
                  if (isOverlapping) removed.push(ann)
                  return !isOverlapping
                })
                if (removed.length > 0) {
                  saveAnnotations(state.sessionId, annotations)
                  pushAnnotationUndo({ kind: 'annotation', pageNum, items: removed })
                  showToast(t('viewer:annotation.deleted'), 'success')
                  reRenderPageAnnotations(textLayerDiv, pageNum)
                }
              }
            }
          } catch(err) { console.warn('Delete annotation fallback failed:', err) }
        }
      }
    }
    hideAnnHoverTooltip()
  })

  tooltip.querySelector('.memo-ann-btn').addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation()
    if (activeHoveredPageNum == null) { hideAnnHoverTooltip(); return }

    if (activeHoveredMemo) {
      // 이미 존재하는 메모 삭제
      removeMemo(activeHoveredPageNum, activeHoveredMemo)
      pushAnnotationUndo({ kind: 'memo', pageNum: activeHoveredPageNum, memo: activeHoveredMemo })
      showToast(t('viewer:memo.deleted'), 'success')
      renderPageMemos(activeHoveredPageNum)
    } else if (activeHoveredSentenceIdx != null && !isNaN(activeHoveredSentenceIdx)) {
      createFloatingMemoForSentence(activeHoveredPageNum, activeHoveredSentenceIdx)
    }
    hideAnnHoverTooltip()
  })

  tooltip.querySelector('.ask-ai-ann-btn').addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation()
    const text = activeHoveredSpan ? (activeHoveredSpan.dataset.annotationText || activeHoveredText) : activeHoveredText
    if (text) {
      askAIAssistant(text, {
        sourcePage: activeHoveredPageNum,
        charStart: state.hoverSelectedRange?.charStart,
        charEnd: state.hoverSelectedRange?.charEnd,
      })
    }
    hideAnnHoverTooltip()
  })

  return tooltip
}

// 공통 위치 계산/노출 로직 - span 기반(하이라이트/밑줄)과 메모 전용(문장 범위) 양쪽에서 사용
function positionAndShowAnnHoverTooltip(rect) {
  if (!rect) return
  const tooltip = createAnnHoverTooltip()
  updateAnnHoverTooltipButtons(tooltip)
  tooltip.classList.remove('hidden')

  const tooltipWidth = tooltip.offsetWidth || 110
  const tooltipHeight = tooltip.offsetHeight || 32

  const uiScale = Number(document.documentElement.style.zoom) || 1
  const maxLeft = Math.max(8, window.innerWidth / uiScale - tooltipWidth - 8 + window.scrollX)
  const left = Math.min(maxLeft, Math.max(8, (rect.left + rect.width / 2) / uiScale - tooltipWidth / 2 + window.scrollX))
  const top = Math.max(8, rect.top / uiScale - tooltipHeight - 6 + window.scrollY)

  tooltip.style.left = `${left}px`
  tooltip.style.top = `${top}px`
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && annHoverTooltip && !annHoverTooltip.classList.contains('hidden')) {
    annHoverTooltip.classList.add('hidden')
  }
})

// 하이라이트/밑줄 span 위에서 호버할 때 - 삭제 대상은 정확히 이 span의 타입으로 한정된다
function showAnnHoverTooltipForSpan(annSpan) {
  if (annHoverHideTimer) {
    clearTimeout(annHoverHideTimer)
    annHoverHideTimer = null
  }

  // 같은 span에 계속 머무는 동안엔 mousemove마다 재계산하지 않고 위치만 갱신
  if (activeHoveredSpan === annSpan) {
    positionAndShowAnnHoverTooltip(annSpan.getBoundingClientRect())
    return
  }

  const pageWrapper = annSpan.closest('.pdf-page-wrapper')
  const pageNum = pageWrapper ? parseInt(pageWrapper.dataset.page, 10) : null
  const sentenceIdx = (pageNum != null && !isNaN(pageNum)) ? resolveSentenceIdxFromSpan(annSpan, pageNum) : null

  activeHoveredSpan = annSpan
  activeHoveredPageNum = (pageNum != null && !isNaN(pageNum)) ? pageNum : null
  activeHoveredSentenceIdx = sentenceIdx
  activeHoveredMemo = lookupMemoForSentence(activeHoveredPageNum, sentenceIdx)
  activeHoveredText = annSpan.dataset.annotationText || annSpan.textContent.trim()

  positionAndShowAnnHoverTooltip(annSpan.getBoundingClientRect())
}

// 하이라이트/밑줄 없이 메모만 존재하는 문장 위에서 호버할 때
function showAnnHoverTooltipForMemoSentence(pageNum, sentenceRange, sentenceIdx, memo) {
  if (annHoverHideTimer) {
    clearTimeout(annHoverHideTimer)
    annHoverHideTimer = null
  }

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  const rect = vtm ? getSentenceViewportRect(sentenceRange, vtm) : null
  if (!rect) return

  activeHoveredSpan = null
  activeHoveredPageNum = pageNum
  activeHoveredSentenceIdx = sentenceIdx
  activeHoveredMemo = memo
  activeHoveredText = vtm ? vtm.fullText.substring(sentenceRange.charStart, sentenceRange.charEnd).trim() : ''

  positionAndShowAnnHoverTooltip(rect)
}

function hideAnnHoverTooltip() {
  if (annHoverTooltip) {
    annHoverTooltip.classList.add('hidden')
  }
  activeHoveredSpan = null
  activeHoveredPageNum = null
  activeHoveredSentenceIdx = null
  activeHoveredMemo = null
  activeHoveredText = ''
}

function hideAnnHoverTooltipWithDelay() {
  if (annHoverHideTimer) clearTimeout(annHoverHideTimer)
  annHoverHideTimer = setTimeout(() => {
    hideAnnHoverTooltip()
  }, 250)
}

function handleAnnotate(type, color) {
  const selection = window.getSelection();
  const hasActiveSelection = selection && !selection.isCollapsed && selection.rangeCount > 0;

  // 1. 일반 마우스 드래그 선택 대응 (최우선)
  if (hasActiveSelection) {
    const range = selection.getRangeAt(0);
    let textLayer = range.commonAncestorContainer;
    if (textLayer && textLayer.nodeType === 3) {
      textLayer = textLayer.parentElement || textLayer.parentNode;
    }
    const textLayerDiv = (textLayer && textLayer.nodeType === 1) ? textLayer.closest('.textLayer') : null;
    if (!textLayerDiv) return;

    const pageWrapper = textLayerDiv.closest('.pdf-page-wrapper');
    if (!pageWrapper) return;
    const pageNum = parseInt(pageWrapper.dataset.page, 10);

    if (type === 'clear') {
      clearAnnotationsInRange(range, textLayerDiv, pageNum);
    } else {
      applyAnnotationToRange(range, type, textLayerDiv, pageNum, color);
    }

    hideSelectionMenu();
    return;
  }

  // 2. 드웰(700ms hover) 선택 → native selection이 있으면 케이스 1이 처리
  //    native selection 없이 hoverSelected* 상태로만 도달한 경우 (이전 시스템 호환)
  if (state.hoverSelectedPdfElements && state.hoverSelectedPdfElements.length > 0) {
    const pageNum = state.hoverSelectedPageNum;
    const textLayerDiv = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"] .textLayer`);
    if (textLayerDiv) {
      state.hoverSelectedPdfElements.forEach(el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) {
          nodes.push(walker.currentNode);
        }
        if (nodes.length > 0) {
          const r = document.createRange();
          r.setStart(nodes[0], 0);
          r.setEnd(nodes[nodes.length - 1], nodes[nodes.length - 1].length);

          if (type === 'clear') {
            clearAnnotationsInRange(r, textLayerDiv, pageNum);
          } else {
            applyAnnotationToRange(r, type, textLayerDiv, pageNum, color);
          }
        }
      });
      window.getSelection().removeAllRanges();
      hideSelectionMenu();
      state.hoverSelectedPdfElements = null;
      return;
    }
  }

  // 3. 새 시스템: VTM 기반 hoverSelectedPageNum/SentenceIdx → native selection 사용
  if (state.hoverSelectedPageNum != null && state.hoverSelectedSentenceIdx != null) {
    const pageNum = state.hoverSelectedPageNum;
    const sentenceIdx = state.hoverSelectedSentenceIdx;
    const textLayerDiv = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"] .textLayer`);
    if (!textLayerDiv) return;

    const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
    const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum];
    if (!vtm || !sentenceRanges) return;

    const sRange = sentenceRanges.find(r => {
      const idx = r.sentenceIdx >= 10000 ? (r.originalSentenceIdx ?? r.sentenceIdx) : r.sentenceIdx;
      return idx === sentenceIdx || r.sentenceIdx === sentenceIdx;
    });
    if (!sRange) return;

    const { nodeRanges } = vtm;
    let startNode = null, startOff = 0, endNode = null, endOff = 0;
    for (const nr of nodeRanges) {
      if (startNode === null && nr.end > sRange.charStart) {
        startNode = nr.node;
        startOff  = Math.max(0, sRange.charStart - nr.start);
      }
      if (nr.start < sRange.charEnd) {
        endNode = nr.node;
        endOff  = Math.min(nr.node.length, sRange.charEnd - nr.start);
      }
    }
    if (startNode && endNode) {
      try {
        const r = document.createRange();
        r.setStart(startNode, startOff);
        r.setEnd(endNode, endOff);
        if (type === 'clear') {
          clearAnnotationsInRange(r, textLayerDiv, pageNum);
        } else {
          applyAnnotationToRange(r, type, textLayerDiv, pageNum, color);
        }
        window.getSelection().removeAllRanges();
        hideSelectionMenu();
        state.hoverSelectedPageNum = null;
        state.hoverSelectedSentenceIdx = null;
        state.hoverSelectedRange = null
      } catch(err) {
        console.warn('handleAnnotate VTM path failed:', err);
      }
    }
  }
}


// 선택된 range가 이미 존재하는 하이라이트/밑줄/메모와 겹치는지 확인 - 겹치는 게 없으면
// 지울 대상 자체가 없으므로 선택 메뉴의 "지우기" 버튼을 보여줄 필요가 없다.
function selectionOverlapsExistingAnnotation(range, textLayerDiv, pageNum) {
  const offsets = getPageTextOffset(range, textLayerDiv)
  if (offsets.startOffset === null || offsets.endOffset === null) return false

  const annotations = loadAnnotations(state.sessionId)
  const pageAnns = annotations[`page_${pageNum}`] || []
  const hasAnnotation = pageAnns.some(ann =>
    resolveAnnotationAnchor(textLayerDiv.textContent || '', ann)
    && ann.startOffset < offsets.endOffset && ann.endOffset > offsets.startOffset
  )
  if (hasAnnotation) return true

  const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
  const allMemos = loadMemos(state.sessionId)
  const pageMemos = allMemos[`page_${pageNum}`] || []
  const vtm = state.virtualTextMaps?.[pageNum]
  const selected = vtm && domOffsetsToVtmRange(textLayerDiv, vtm, offsets.startOffset, offsets.endOffset)
  if (sentenceRanges && selected && pageMemos.length > 0) {
    return sentenceRanges.some(sr => {
      if (!(sr.charStart < selected.charEnd && sr.charEnd > selected.charStart)) return false
      const idx = sr.sentenceIdx >= 10000 ? (sr.originalSentenceIdx ?? sr.sentenceIdx) : sr.sentenceIdx
      return pageMemos.some(m => m.sentenceIdx === idx)
    })
  }
  return false
}

function clearAnnotationsInRange(range, textLayerDiv, pageNum) {
  const offsets = getPageTextOffset(range, textLayerDiv)
  if (offsets.startOffset === null || offsets.endOffset === null) return

  // 하이라이트/밑줄 제거
  const annotations = loadAnnotations(state.sessionId)
  const removedAnnotations = []
  if (annotations[`page_${pageNum}`]) {
    annotations[`page_${pageNum}`] = annotations[`page_${pageNum}`].filter(ann => {
      if (!resolveAnnotationAnchor(textLayerDiv.textContent || '', ann)) return true
      const hasOverlap = !(ann.endOffset <= offsets.startOffset || ann.startOffset >= offsets.endOffset)
      if (hasOverlap) removedAnnotations.push(ann)
      return !hasOverlap
    })
  }

  // 선택 범위에 걸치는 문장의 메모도 함께 제거 ("지우기" 버튼은 지울 대상이 있을 때만
  // 노출되므로, 메모만 있던 선택이었다면 여기서도 실제로 지워져야 한다)
  const removedMemos = []
  const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum]
  const allMemosObj = loadMemos(state.sessionId)
  const pageMemos = allMemosObj[`page_${pageNum}`] || []
  // Sentence ranges index the virtual text map, not the text layer.
  const vtm = state.virtualTextMaps?.[pageNum]
  const selected = vtm && domOffsetsToVtmRange(textLayerDiv, vtm, offsets.startOffset, offsets.endOffset)
  if (sentenceRanges && selected && pageMemos.length > 0) {
    const overlappingSentenceIdxs = new Set(
      sentenceRanges
        .filter(sr => sr.charStart < selected.charEnd && sr.charEnd > selected.charStart)
        .map(sr => sr.sentenceIdx >= 10000 ? (sr.originalSentenceIdx ?? sr.sentenceIdx) : sr.sentenceIdx)
    )
    if (overlappingSentenceIdxs.size > 0) {
      allMemosObj[`page_${pageNum}`] = pageMemos.filter(m => {
        if (overlappingSentenceIdxs.has(m.sentenceIdx)) { removedMemos.push(m); return false }
        return true
      })
    }
  }

  if (removedAnnotations.length === 0 && removedMemos.length === 0) {
    window.getSelection().removeAllRanges()
    return
  }

  if (removedAnnotations.length > 0) saveAnnotations(state.sessionId, annotations)
  if (removedMemos.length > 0) saveMemos(state.sessionId, allMemosObj)
  pushAnnotationUndo({ kind: 'clear', pageNum, items: removedAnnotations, memos: removedMemos })
  showToast(t('viewer:annotation.selectionDeleted'), 'success')
  // 메모 재렌더링까지 포함한다
  reRenderPageAnnotations(textLayerDiv, pageNum)
  window.getSelection().removeAllRanges()
}

function reRenderPageAnnotations(textLayerDiv, pageNum, memoOptions) {
  const spans = textLayerDiv.querySelectorAll('.pdf-annotation-highlight, .pdf-annotation-underline')
  spans.forEach(span => {
    const parent = span.parentNode
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span)
    }
    parent.removeChild(span)
  })

  textLayerDiv.normalize()

  // 이전 버전이 만든 중첩 span을 정리한 뒤 VTM을 먼저 갱신한다.
  segmentPdfElements(textLayerDiv, pageNum)

  const annotations = loadAnnotations(state.sessionId)
  applyAnnotationsFromOffsets(textLayerDiv, annotations["page_" + pageNum] || [], pageNum)

  renderPageMemos(pageNum, memoOptions)
}

function showSelectionMenu(rect, showAnnotateGroup, hasExistingAnnotation = true) {
  if (!readerFeatureEnabled('quickActions')) return
  const menu = createSelectionMenu()
  menu.classList.remove('hidden')

  const annotateGroup = menu.querySelector('.menu-annotate-group')
  if (annotateGroup) {
    if (showAnnotateGroup) {
      annotateGroup.style.display = 'flex'
    } else {
      annotateGroup.style.display = 'none'
    }
  }

  // 선택 영역에 이미 하이라이트/밑줄/메모가 없으면 지울 대상이 없으므로 "지우기" 버튼을 숨긴다
  const clearBtn = menu.querySelector('.clear-btn')
  if (clearBtn) {
    clearBtn.style.display = hasExistingAnnotation ? '' : 'none'
  }

  const menuWidth = menu.offsetWidth || 120
  const menuHeight = menu.offsetHeight || 36

  const uiScale = Number(document.documentElement.style.zoom) || 1
  const left = (rect.left + rect.width / 2) / uiScale - menuWidth / 2 + window.scrollX
  const above = rect.top / uiScale - menuHeight - 8 + window.scrollY
  const top = above >= 8 ? above : rect.bottom / uiScale + 8 + window.scrollY

  menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth / uiScale - menuWidth - 8))}px`
  menu.style.top = `${Math.max(8, top)}px`
}

function hideSelectionMenu() {
  if (selectionMenu) {
    selectionMenu.classList.add('hidden')
    selectionMenu.querySelectorAll('.expand-wrapper').forEach(w => w.classList.remove('expanded'))
  }
  state.hoverSelectionDisabled = true
  if (sentenceHoverTimer) {
    clearTimeout(sentenceHoverTimer)
    sentenceHoverTimer = null
  }
  if (selectionMenuHideTimer) {
    clearTimeout(selectionMenuHideTimer)
    selectionMenuHideTimer = null
  }
}

function hideSelectionMenuWithDelay() {
  if (selectionMenuHideTimer) clearTimeout(selectionMenuHideTimer)
  selectionMenuHideTimer = setTimeout(() => {
    const selection = window.getSelection()
    if (selection) {
      selection.removeAllRanges()
    }
    hideSelectionMenu()
    state.hoverSelectedPdfElements = null
    state.hoverSelectedPageNum = null
    state.hoverSelectedSentenceIdx = null
    state.hoverSelectedRange = null
  }, 250)
}

// 통합 텍스트 선택 종료 감지 리스너
document.addEventListener('mouseup', (e) => {
  if (viewerScrollContainer) {
    viewerScrollContainer.classList.remove('selection-dragging');
  }
  setTimeout(() => {
    try {
      if (state.isCropMode) return
      if (e.target.closest('.pdf-figure-overlay') || (selectionMenu && selectionMenu.contains(e.target))) {
        return
      }
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || !selection.rangeCount) {
        state.hoverSelectedPdfElements = null
        hideSelectionMenu()
        return
      }

      const range = selection.getRangeAt(0)
      if (!range) {
        hideSelectionMenu()
        return
      }

      const selectedText = extractSelectionText(selection).trim()
      if (!selectedText) {
        hideSelectionMenu()
        return
      }

      let container = range.commonAncestorContainer
      if (!container) {
        hideSelectionMenu()
        return
      }

      if (container.nodeType === 3) {
        container = container.parentElement || container.parentNode
      }

      const isTextLayer = container && container.nodeType === 1 && container.closest('.textLayer')
      const isTransContent = container && container.nodeType === 1 && container.closest('.trans-page-content')
      // AI가 답변한 채팅 메시지(assistant)에서 선택한 내용도 인용해 후속 질문을
      // 할 수 있도록, 사용자 자신의 메시지는 제외하고 assistant 말풍선만 대상으로 함
      // The shell AI panel offers its own Ask AI over its answers.
      const isChatAssistantMsg = container && container.nodeType === 1 && container.closest('.chat-message.assistant .message-bubble') && !container.closest('#ai-panel')

      if (!isTextLayer && !isTransContent && !isChatAssistantMsg) {
        hideSelectionMenu()
        return
      }

      const rect = range.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        let hasExistingAnnotation = true
        if (isTextLayer) {
          const textLayerDiv = container.closest('.textLayer')
          const pageWrapper = textLayerDiv && textLayerDiv.closest('.pdf-page-wrapper')
          const pageNum = pageWrapper ? parseInt(pageWrapper.dataset.page, 10) : null
          if (textLayerDiv && pageNum != null && !isNaN(pageNum)) {
            hasExistingAnnotation = selectionOverlapsExistingAnnotation(range, textLayerDiv, pageNum)
          }
        }
        showSelectionMenu(rect, !!isTextLayer, hasExistingAnnotation)
      }
    } catch (err) {
      console.warn("Selection handler error:", err)
      hideSelectionMenu()
    }
  }, 20)
})

// Keyboard selection shares the pointer menu; Shift+F10 moves focus into it.
document.addEventListener('keyup', event => {
  if (!readerFeatureEnabled('quickActions') || event.isComposing) return
  if (!(event.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key))) return
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const node = range.commonAncestorContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement
  if (!element?.closest('.textLayer, .trans-page-content')) return
  showSelectionMenu(range.getBoundingClientRect(), Boolean(element.closest('.textLayer')))
})
document.addEventListener('keydown', event => {
  if (event.shiftKey && event.key === 'F10' && readerFeatureEnabled('quickActions') && selectionMenu && !selectionMenu.classList.contains('hidden')) {
    event.preventDefault(); selectionMenu.querySelector('button')?.focus()
  }
})

// Browser zoom and UI scale can change DOM font advances without a PDF rerender.
// Draw native selections as continuous line boxes without changing the Range,
// text nodes, copy offsets, or keyboard selection behaviour.
let pdfSelectionFrame = 0;
function schedulePdfSelectionOverlay() {
  if (pdfSelectionFrame) return;
  pdfSelectionFrame = requestAnimationFrame(() => {
    pdfSelectionFrame = 0;
    viewerScrollContainer.querySelectorAll('.sentence-selection-box').forEach(el => el.remove());
    viewerScrollContainer.querySelectorAll('.pdf-box-selection').forEach(el => el.classList.remove('pdf-box-selection'));
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const selected = selection.getRangeAt(0);
    for (const layer of viewerScrollContainer.querySelectorAll('.textLayer')) {
      if (!selected.intersectsNode(layer)) continue;
      const coordinates = pageCoordinates(layer.closest('.pdf-page-inner') || layer);
      const rects = [];
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!selected.intersectsNode(node)) continue;
        const part = document.createRange();
        part.selectNodeContents(node);
        if (selected.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(selected.startContainer, selected.startOffset);
        if (selected.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(selected.endContainer, selected.endOffset);
        if (!part.collapsed) {
          for (const rect of part.getClientRects()) {
            if (rect.width > 0 && rect.height > 0) rects.push(coordinates.rectToLocal(rect));
          }
        }
      }
      const pageWrapper = layer.closest('.pdf-page-wrapper');
      const boxes = mergePdfSentenceLineRects(rects, equationAreas(pageWrapper, coordinates));
      if (boxes.length) {
        const overlay = getOrCreateOverlay(pageWrapper);
        clearOverlayBoxes(overlay, 'sentence-hover-box', 'sentence-equation-box');
        renderSentenceOverlay(overlay, boxes, 'sentence-selection-box');
        layer.classList.add('pdf-box-selection');
      }
    }
  });
}
document.addEventListener('selectionchange', schedulePdfSelectionOverlay);

let pdfGeometryRefreshTimer
function schedulePdfGeometryRefresh() {
  clearTimeout(pdfGeometryRefreshTimer)
  pdfGeometryRefreshTimer = setTimeout(() => {
    geometryPreservedMemoPages.clear()
    viewerScrollContainer?.querySelectorAll('.pdf-page-wrapper').forEach(wrapper => {
      if (!wrapper.querySelector('.floating-memo')) return
      const pageNum = Number(wrapper.dataset.page)
      if (Number.isFinite(pageNum)) geometryPreservedMemoPages.add(pageNum)
    })
    refreshTextLayerGeometry((layer, pageNum) => {
      window.onTextLayerRendered(layer, pageNum)
      const sentences = state.pdfPageSentences?.[pageNum] || []
      if (currentHoverPage === pageNum) {
        const hovered = sentences.find(s => s.sentenceIdx === currentHoverSentenceIdx)
        if (hovered) applyHoverHighlight(pageNum, hovered)
      }
      if (activeHighlightPage === pageNum) {
        const active = sentences.find(s => s.sentenceIdx === activeHighlightSentenceIdx)
        if (active) applyActiveHighlight(pageNum, active)
      }
    })
    schedulePdfSelectionOverlay()
  }, 100)
}
window.addEventListener('resize', schedulePdfGeometryRefresh)
document.fonts.addEventListener('loadingdone', schedulePdfGeometryRefresh)

const zoomPreservedMemoPages = new Map()
const geometryPreservedMemoPages = new Set()

// PDF.js 텍스트 레이어 렌더 완료 콜백 등록
window.onTextLayerReleased = (textLayerDiv, pageNum) => {
  if (!textLayerDiv) return
  geometryPreservedMemoPages.delete(pageNum)
  delete state.virtualTextMaps?.[pageNum]
  delete state.pdfPageSentences?.[pageNum]
  if (zoomPreservedMemoPages.get(pageNum) === state.sessionId) return
  const memoWrapper = textLayerDiv.closest('.pdf-page-wrapper')
  if (memoWrapper) releaseMemoAlignment(memoWrapper, { preserveSpace: true })
  textLayerDiv.closest('.pdf-page-wrapper')?.querySelectorAll('.floating-memo').forEach(memo => {
    memo._memoResizeObserver?.disconnect()
    clearTimeout(memo._memoResizeSaveTimer)
    memo.remove()
  })
  textLayerDiv.closest('.pdf-page-wrapper')?.querySelector('.memo-connector-svg')?.remove()
}

window.onTextLayerRendered = (textLayerDiv, pageNum) => {
  focusModeController?.scheduleRender()
  // 문장 1대1 매칭을 위한 세그멘테이션 추가
  segmentElementIntoSentences(textLayerDiv, pageNum, 'pdf-sentence')

  const transBlock = $(`trans-content-${pageNum}`)
  if (transBlock) {
    const transTextEl = transBlock.querySelector('.trans-text:not(.is-live)')
    if (transTextEl && !transTextEl.dataset.segmented) {
      segmentElementIntoSentences(transTextEl, pageNum, 'trans-sentence')
    }
  }

  if (!state.sessionId) return
  // 하이라이트와 메모는 수식 영역을 보고 한 수식을 박스 하나로 그리므로 영역이 먼저 있어야 한다.
  renderDirectEquationTriggers(textLayerDiv, pageNum)
  const annotations = loadAnnotations(state.sessionId)
  if (annotations[`page_${pageNum}`]) {
    applyAnnotationsFromOffsets(textLayerDiv, annotations["page_" + pageNum], pageNum)
  }

  renderImageOverlayLayer(textLayerDiv, pageNum)
  renderCitationOverlayLayer(textLayerDiv, pageNum)
  renderFigureRefOverlayLayer(textLayerDiv, pageNum)
  renderDirectFigureTriggers(textLayerDiv, pageNum)

  // Keep existing memo cards mounted through fit/zoom rerenders so focus, DOM
  // state and keyboard actions survive. Recalculate their connector geometry.
  if (zoomPreservedMemoPages.get(pageNum) === state.sessionId || geometryPreservedMemoPages.delete(pageNum)) {
    zoomPreservedMemoPages.delete(pageNum)
    renderPageMemos(pageNum, { anchorsOnly: true })
    return
  }

  // 이미 번역된 적이 있는 페이지인데 아직 번역 문장 데이터(state.translationSentences)가
  // 로드되지 않았다면, 방금 위에서 실행한 세그멘테이션은 정규식 기반 폴백
  // (splitIntoSentences) 결과다. 번역 캐시가 로드되면 alignSentencesToText로 다시
  // 세그멘테이션되며 문장 인덱스가 달라질 수 있어, 지금 메모를 그리면 잘못된 위치에
  // 표시됐다가 번역 로딩 완료 시 원래 위치로 튀어 보인다. 이 경우엔 그리지 않고
  // renderTransContent → reRenderPageAnnotations에서 최종 위치로 한 번만 그리게 한다.
  const pendingRetranslationSegmentation =
    state.translatedPages.has(pageNum) &&
    (!Object.hasOwn(state.translationCache, pageNum) || state.translationCache[pageNum] === '__fetching__') &&
    !(state.translationSentences[pageNum] && state.translationSentences[pageNum].length)
  if (pendingRetranslationSegmentation) return

  // Bitmap-first rendering lets users open or edit a memo before native text arrives.
  // Refresh its anchors without replacing the mounted editor or losing its selection.
  const wrapper = textLayerDiv.closest('.pdf-page-wrapper')
  const preserveCards = wrapper?.querySelector('.floating-memo-textarea')
    || (!state.translationSentences[pageNum]?.length && wrapper?.querySelector('.floating-memo'))
  renderPageMemos(pageNum, { anchorsOnly: Boolean(preserveCards) })
}

function cropFigureFromCanvas(canvas, imgPercent) {
  const tempCanvas = document.createElement('canvas')
  try {
    const ctx = tempCanvas.getContext('2d')

    // Calculate raw pixels coordinates from percentages
    const leftPx = (imgPercent.left / 100) * canvas.width
    const topPx = (imgPercent.top / 100) * canvas.height
    const widthPx = (imgPercent.width / 100) * canvas.width
    const heightPx = (imgPercent.height / 100) * canvas.height

    tempCanvas.width = widthPx
    tempCanvas.height = heightPx

    ctx.drawImage(
      canvas,
      leftPx, topPx, widthPx, heightPx,
      0, 0, widthPx, heightPx
    )

    return tempCanvas.toDataURL('image/png')
  } finally {
    tempCanvas.width = tempCanvas.height = 0
  }
}

// 감지된 그림/표 오버레이 박스의 모서리 핸들을 드래그해 영역을 직접 조절할 수
// 있게 한다. 자동 감지 bbox가 실제 표/그림보다 너무 크거나 작게 잡히는
// 경우(레이아웃이 특이한 논문 등)가 있어, 캡처 전에 사용자가 직접 보정할
// 수 있어야 한다. imgPercent는 state.documentImages 안의 객체를 그대로
// 참조하므로, 여기서 좌표를 갱신하면 이후 클릭 시 크롭(cropFigureFromCanvas)과
// 참조 오버레이 미리보기(renderFigureCrop)에도 그대로 반영된다.
const _FIGURE_OVERLAY_MIN_SIZE_PCT = 3

// 드래그로 만들어진 면적 증가율(growthFactor)을 문서 내 다른 모든 그림/표/수식
// 오버레이에도 똑같이 적용한다. 서로 원본 비율(가로:세로)이 다른 박스들을 전부
// 같은 모양으로 맞추는 게 아니라, 각자 자기 비율은 그대로 유지한 채 "면적"만
// 같은 비율로 커지거나 작아지게 한다 - 여러 그림/표를 한꺼번에 대충 훑어봐야
// 하는 상황에서, 하나를 보기 편한 크기로 키우면 나머지도 비슷한 체감 크기로
// 같이 커지는 게 자연스럽기 때문.
function _propagateOverlayAreaGrowth(sourceImgPercent, growthFactor) {
  if (!Number.isFinite(growthFactor) || growthFactor <= 0 || growthFactor === 1) return

  const others = (state.documentImages || []).filter(img => img !== sourceImgPercent)
  others.forEach(img => {
    const ratio = img.height > 0 ? img.width / img.height : 1
    const newArea = img.width * img.height * growthFactor
    let newWidth = Math.sqrt(newArea * ratio)
    let newHeight = ratio > 0 ? newWidth / ratio : newWidth

    if (newWidth < _FIGURE_OVERLAY_MIN_SIZE_PCT || newHeight < _FIGURE_OVERLAY_MIN_SIZE_PCT) {
      const scaleUp = Math.max(_FIGURE_OVERLAY_MIN_SIZE_PCT / newWidth, _FIGURE_OVERLAY_MIN_SIZE_PCT / newHeight)
      newWidth *= scaleUp
      newHeight *= scaleUp
    }
    if (newWidth > 100 || newHeight > 100) {
      const scaleDown = Math.min(100 / newWidth, 100 / newHeight)
      newWidth *= scaleDown
      newHeight *= scaleDown
    }

    // 중심점을 고정한 채로 커지거나 작아지게 한다 (박스의 어느 한쪽 모서리가
    // 아니라 중앙을 기준으로 삼는 게, 드래그한 모서리가 없는 다른 박스들에는
    // 더 자연스럽다).
    const centerX = img.left + img.width / 2
    const centerY = img.top + img.height / 2
    let newLeft = centerX - newWidth / 2
    let newTop = centerY - newHeight / 2
    newLeft = Math.max(0, Math.min(newLeft, 100 - newWidth))
    newTop = Math.max(0, Math.min(newTop, 100 - newHeight))

    img.left = newLeft
    img.top = newTop
    img.width = newWidth
    img.height = newHeight
  })

  // 이미 화면에 렌더링되어 있는 페이지들의 오버레이를 갱신된 percentage로
  // 다시 그린다 (loadDocumentImages에서 쓰는 것과 동일한 패턴).
  document.querySelectorAll('.textLayer').forEach(otherTextLayerDiv => {
    const pageWrapper = otherTextLayerDiv.closest('.pdf-page-wrapper')
    if (pageWrapper) {
      renderImageOverlayLayer(otherTextLayerDiv, parseInt(pageWrapper.dataset.page))
    }
  })
}

function _attachFigureOverlayResizeHandles(overlay, imgPercent, inner) {
  const corners = ['nw', 'ne', 'sw', 'se']

  corners.forEach(pos => {
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = `pdf-figure-overlay-handle pdf-figure-overlay-handle-${pos}`
    handle.setAttribute('aria-label', t('viewer:a11y.imageResize'))

    // 핸들에서 시작된 클릭이 overlay의 click 리스너(크롭 트리거)까지
    // 버블링되지 않도록 막는다 - 드래그 없이 핸들만 클릭했을 때 의도치
    // 않게 캡처가 실행되는 것을 방지.
    handle.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })

    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      const stepPx = event.shiftKey ? 20 : 4
      const dx = (stepPx / Math.max(1, inner.offsetWidth)) * 100
      const dy = (stepPx / Math.max(1, inner.offsetHeight)) * 100
      const fixedX = pos.includes('w') ? imgPercent.left + imgPercent.width : imgPercent.left
      const fixedY = pos.includes('n') ? imgPercent.top + imgPercent.height : imgPercent.top
      let movingX = pos.includes('w') ? imgPercent.left : imgPercent.left + imgPercent.width
      let movingY = pos.includes('n') ? imgPercent.top : imgPercent.top + imgPercent.height
      if (event.key === 'ArrowLeft') movingX -= dx
      if (event.key === 'ArrowRight') movingX += dx
      if (event.key === 'ArrowUp') movingY -= dy
      if (event.key === 'ArrowDown') movingY += dy
      movingX = Math.max(0, Math.min(100, movingX))
      movingY = Math.max(0, Math.min(100, movingY))
      const width = Math.max(_FIGURE_OVERLAY_MIN_SIZE_PCT, Math.abs(movingX - fixedX))
      const height = Math.max(_FIGURE_OVERLAY_MIN_SIZE_PCT, Math.abs(movingY - fixedY))
      imgPercent.left = Math.max(0, Math.min(movingX < fixedX ? fixedX - width : fixedX, 100 - width))
      imgPercent.top = Math.max(0, Math.min(movingY < fixedY ? fixedY - height : fixedY, 100 - height))
      imgPercent.width = width
      imgPercent.height = height
      overlay.style.left = `${imgPercent.left}%`
      overlay.style.top = `${imgPercent.top}%`
      overlay.style.width = `${width}%`
      overlay.style.height = `${height}%`
      announceA11y(t('viewer:a11y.previewSize', { width: Math.round(overlay.offsetWidth), height: Math.round(overlay.offsetHeight) }))
    })

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()

      const containerRect = inner.getBoundingClientRect()
      // 드래그하는 동안 고정되어야 할 반대쪽 모서리 (예: nw를 끌면 se가 고정점)
      const fixedX = pos.includes('w') ? imgPercent.left + imgPercent.width : imgPercent.left
      const fixedY = pos.includes('n') ? imgPercent.top + imgPercent.height : imgPercent.top

      // 드래그 중인 이 박스는 자동 감지된 bbox를 실제 그림/표 모양에 맞게 사용자가
      // 직접 보정하는 용도이므로, 가로/세로를 마우스 이동량 그대로 독립적으로
      // 반영해 자유롭게(비율 고정 없이) 모양을 바꿀 수 있어야 한다. 대신 이 드래그로
      // 달라진 "면적 증가율"만 별도로 계산해 다른 오버레이들에 전파한다(아래 onUp).
      const startWidthPct = imgPercent.width
      const startHeightPct = imgPercent.height

      overlay.classList.add('resizing')
      document.body.style.userSelect = 'none'

      const onMove = (moveEvent) => {
        let mx = ((moveEvent.clientX - containerRect.left) / containerRect.width) * 100
        let my = ((moveEvent.clientY - containerRect.top) / containerRect.height) * 100
        mx = Math.max(0, Math.min(100, mx))
        my = Math.max(0, Math.min(100, my))

        let width = Math.max(_FIGURE_OVERLAY_MIN_SIZE_PCT, Math.abs(mx - fixedX))
        let height = Math.max(_FIGURE_OVERLAY_MIN_SIZE_PCT, Math.abs(my - fixedY))
        let left = mx < fixedX ? fixedX - width : fixedX
        let top = my < fixedY ? fixedY - height : fixedY

        left = Math.max(0, Math.min(left, 100 - width))
        top = Math.max(0, Math.min(top, 100 - height))

        imgPercent.left = left
        imgPercent.top = top
        imgPercent.width = width
        imgPercent.height = height

        overlay.style.left = `${left}%`
        overlay.style.top = `${top}%`
        overlay.style.width = `${width}%`
        overlay.style.height = `${height}%`
      }

      const onUp = () => {
        document.removeEventListener('mousemove', onMove)
        document.removeEventListener('mouseup', onUp)
        overlay.classList.remove('resizing')
        document.body.style.userSelect = ''

        const growthFactor = (imgPercent.width * imgPercent.height) / (startWidthPct * startHeightPct)
        _propagateOverlayAreaGrowth(imgPercent, growthFactor)
      }

      document.addEventListener('mousemove', onMove)
      document.addEventListener('mouseup', onUp)
    })

    overlay.appendChild(handle)
  })
}

function renderImageOverlayLayer(textLayerDiv, pageNum) {
  const pageImages = (state.documentImages || []).filter(img => img.page === pageNum)
  const inner = textLayerDiv.parentElement
  if (!inner) return

  // Remove existing layer if any
  const oldLayer = inner.querySelector('.pdf-image-overlay-layer')
  if (oldLayer) oldLayer.remove()

  if (pageImages.length === 0) return

  const layer = document.createElement('div')
  layer.className = 'pdf-image-overlay-layer'
  layer.style.position = 'absolute'
  layer.style.top = '0'
  layer.style.left = '0'
  layer.style.width = '100%'
  layer.style.height = '100%'
  layer.style.pointerEvents = 'none'
  layer.style.zIndex = '3'

  pageImages.forEach((imgPercent, idx) => {
    const overlay = document.createElement('div')
    overlay.className = 'pdf-figure-overlay'
    overlay.dataset.page = pageNum
    overlay.dataset.index = idx
    overlay.style.position = 'absolute'
    overlay.style.left = `${imgPercent.left}%`
    overlay.style.top = `${imgPercent.top}%`
    overlay.style.width = `${imgPercent.width}%`
    overlay.style.height = `${imgPercent.height}%`
    overlay.style.pointerEvents = 'auto'
    overlay.style.cursor = 'pointer'
    overlay.tabIndex = 0
    overlay.setAttribute('role', 'button')
    overlay.setAttribute('aria-label', t('viewer:a11y.imageOverlay'))
    overlay.addEventListener('keydown', (event) => {
      if (event.target === overlay && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault(); overlay.click()
      }
    })

    overlay.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      globalAnalyticsTracker.trackInteraction('figureClick', pageNum)

      // Clear text selection
      window.getSelection().removeAllRanges()

      const sessionId = state.sessionId
      // 감지된 박스를 클릭하면 곧장 채팅 인용으로 넣어 바로 질문을 타이핑할
      // 수 있게 한다 - 자유 드래그 캡처 도구(아래 initCropTool)와 동일한 패턴.
      toggleCropMode(false)
      try {
        let base64Img = await renderFigureCrop(pageNum, imgPercent, { targetWidthPx: 1400 })
        if (state.sessionId !== sessionId) return
        if (!base64Img) {
          const canvas = inner.querySelector('canvas')
          if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
            showToast("캡처에 실패했습니다.", "error")
            return
          }
          base64Img = cropFigureFromCanvas(canvas, imgPercent)
        }
        askAIAssistantImage(base64Img, pageNum)
      } catch (err) {
        console.error('Failed to crop figure:', err)
        showToast("캡처에 실패했습니다.", "error")
      }
    })

    _attachFigureOverlayResizeHandles(overlay, imgPercent, inner)

    layer.appendChild(overlay)
  })

  inner.appendChild(layer)
}

// 위첨자 인용("humans19–21")은 글자만 보면 "conv1" 같은 이름과 구분되지 않는다. 앞 글자보다
// 확실히 작은 글자일 때만 인용으로 인정한다.
function isSmallerThanPreviousGlyph(vtm, start) {
  const spanAt = index => vtm.spans.find(span => span.charStart <= index && index < span.charEnd)
  const previous = spanAt(start - 1)
  const current = spanAt(start)
  return !!previous && !!current && current.fontSize <= previous.fontSize * 0.85
}

// 본문 인용 표기 오버레이 - 참고문헌 목록에 실제로 존재하는 항목을 가리키는
// 표기만 클릭 가능하게 만든다(오탐/미매칭 표기까지 다 클릭되게 하면 클릭할
// 때마다 404 토스트만 뜨는 경험이 되므로).
function renderCitationOverlayLayer(textLayerDiv, pageNum) {
  const pageWrapper = textLayerDiv.closest('.pdf-page-wrapper')
  if (!pageWrapper) return

  const overlay = getOrCreateOverlay(pageWrapper)
  // Keep new markers detached until every range has been measured. Appending
  // each marker immediately forces layout again for the next range.
  const markers = document.createDocumentFragment()
  const previousMarkers = new Map()
  overlay.querySelectorAll('.citation-marker-box').forEach(marker => {
    previousMarkers.set(marker.dataset.markerKey, marker)
  })
  const removeOldMarkers = () => {
    for (const marker of previousMarkers.values()) {
      if (marker === citationTooltipBoxEl) hideCitationTooltip()
      marker.remove()
    }
  }
  const refMap = state.referenceMap || {}
  const vtm = state.virtualTextMaps?.[pageNum]
  const docId = state.currentDocId
  // With previews off only the related works are marked, and the marks do not respond to the pointer.
  const highlightOnly = !!state.disableCitationOverlay
  const { top, items } = referenceRankingController.getState()
  if ((highlightOnly && !top.length) || !Object.keys(refMap).length || !vtm?.fullText || !docId) {
    removeOldMarkers()
    return
  }

  // refKeys(여러 개일 수 있음)를 받아 하나의 오버레이 박스를 그린다. 툴팁에는
  // refMap에 실제로 존재하는 키의 원문을 전부 이어붙여 보여준다("[66-69]"
  // 같은 범위 인용이 여러 참고문헌을 한 번에 가리키는 경우를 위함).
  const addCitationBox = ({ start: charStart, end: charEnd, keys: validKeys }) => {
    const best = items[top.find(key => validKeys.includes(key))]
    if (highlightOnly && !best) return
    const references = validKeys.join(', ')
    const label = [
      highlightOnly ? `[${references}]` : t('viewer:a11y.citationTrigger', { references }),
      best && t('viewer:referenceRanking.topMarker', { rank: best.rank, score: best.score }),
    ].filter(Boolean).join(', ')
    const rects = getSentenceRects({ charStart, charEnd }, vtm, textLayerDiv)
    rects.forEach((r, index) => {
      const key = JSON.stringify([charStart, charEnd, validKeys, index, highlightOnly])
      const existing = previousMarkers.get(key)
      const box = existing || document.createElement('div')
      box.style.left   = `${r.left}px`
      box.style.top    = `${r.top}px`
      box.style.width  = `${r.width}px`
      box.style.height = `${r.height}px`
      box.classList.toggle('is-top-reference', !!best)
      box.setAttribute('aria-label', label)
      if (existing) {
        previousMarkers.delete(key)
        return
      }
      box.classList.add('citation-marker-box')
      box.dataset.markerKey = key
      box.dataset.refNum = validKeys.join(',')
      Object.assign(box.dataset, { focusPage: pageNum, focusStart: charStart, focusEnd: charEnd })
      if (highlightOnly) {
        box.classList.add('is-highlight-only')
        box.setAttribute('role', 'img')
        markers.appendChild(box)
        return
      }
      box.tabIndex = 0
      box.setAttribute('role', 'button')
      box.setAttribute('aria-haspopup', 'dialog')
      box.setAttribute('aria-expanded', 'false')
      box.addEventListener('mouseenter', () => {
        if (state.figureOverlayTrigger === 'hover') showCitationTooltip(docId, validKeys, state.referenceMap, box)
      })
      box.addEventListener('mouseleave', scheduleCitationTooltipHide)
      box.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault(); event.stopPropagation()
          showCitationTooltip(docId, validKeys, state.referenceMap, box, { focus: true })
        } else if (event.key === 'Escape') {
          event.preventDefault(); hideCitationTooltip(); box.focus()
        }
      })
      // 클릭도 항상 툴팁을 띄운다(호버가 없는 터치 기기 대응). 실제 마우스
      // 클릭은 브라우저가 클릭 직전에 mouseenter를 먼저 쏘므로, 여기서 굳이
      // "이미 열려 있으면 닫기" 토글을 넣으면 방금 호버가 연 툴팁을 클릭이
      // 곧바로 다시 닫아버리는 문제가 있어 단순히 show만 호출한다. 닫기는
      // 바깥 클릭/스크롤/mouseleave로 처리한다.
      box.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        globalAnalyticsTracker.trackInteraction('citationClick', pageNum)
        showCitationTooltip(docId, validKeys, state.referenceMap, box, { focus: state.figureOverlayTrigger === 'click' })
      })
      markers.appendChild(box)
    })
  }

  const style = state.citationStyle
  const citations = findCitationMarkers(vtm.fullText, {
    refMap, style, isSuperscript: start => isSmallerThanPreviousGlyph(vtm, start),
  })
  // 참고문헌 목록의 항목에도 오버레이를 걸어, 목록을 훑다가 바로 원문 링크를 열 수 있게 한다.
  const entries = state.referencesStartPage !== null && pageNum >= state.referencesStartPage
    ? findReferenceEntryMarkers(vtm.fullText, { refMap, style })
        .filter(entry => !citations.some(citation => entry.start < citation.end && citation.start < entry.end))
    : []
  ;[...citations, ...entries].forEach(addCitationBox)
  removeOldMarkers()
  overlay.appendChild(markers)
}

// 본문 중 "Figure 1", "Figs. 3-5", "Table 2", "Eq. (3)" 같은 표기를 감지해,
// 호버 시 실제 해당 그림/표/수식을 오버레이로 미리 보여준다(멀리 떨어진
// 페이지로 매번 스크롤해서 찾아보러 가야 하는 불편을 줄이기 위함). 인용 표기
// 오버레이와 동일한 원칙으로, 백엔드가 좌표+라벨을 뽑아낸(=documentImages에
// 실제로 존재하는) 대상을 가리키는 표기만 호버 가능한 박스로 그린다.
//
// 일부 논문은 Figure/Table/수식 번호를 아라비아 숫자 대신 로마 숫자(I, II, III...)로
// 매긴다(부록 표/수식에 흔함). backend(pdf_parser.py)의 _ROMAN_NUMERAL_RE와 동일한
// 표준 로마 숫자(1~3999) 검증 패턴 - "IVX" 같은 무효한 조합은 배제한다. 맨 앞의
// lookahead는 그룹이 전부 빈 문자열로 매칭되어 공백이 "로마 숫자"로 인정되는 것을 막는다.
// 한국어 학위논문은 "표 Ⅳ-1"처럼 한 글자짜리 로마 숫자(Ⅳ)를 장 번호로 쓴다.
const ROMAN_NUMERAL_SRC = '(?:(?=[MDCLXVI])M{0,4}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})|[Ⅰ-Ⅿ]+)'

// Preserve chapter and appendix numbers (4.18, S1, A.1) as complete labels.
const FIGURE_TABLE_NUM_SRC = `(?:(?:${ROMAN_NUMERAL_SRC}[.‐‑–—−:_-]|[A-Z][.‐‑–—−:_-]?)?\\d+(?:[.:_]\\d+)*|${ROMAN_NUMERAL_SRC}(?![a-zA-Z]))`
// 숫자 본체 하나: "(1)"처럼 괄호로 감싼 형태(Equation 표기에 흔함) 또는 맨 숫자.
const CHAPTER_FIGURE_NUM_SRC = `(?:${ROMAN_NUMERAL_SRC}[.．‐‑–—−:_-]|[A-Z][.．‐‑–—−:_-]?)?\\d+(?:[.．‐‑–—−:_-]\\d+)*`
const FIGURE_REF_NUMBER_SRC = `(?:${CHAPTER_FIGURE_NUM_SRC}|${ROMAN_NUMERAL_SRC}(?![A-Z]))`
const FIGURE_TABLE_NUM_CORE_SRC = `(?:\\(\\s*${FIGURE_REF_NUMBER_SRC}[a-z]?\\s*\\)|${FIGURE_REF_NUMBER_SRC})`
// Subfigure 접미사: 숫자 바로 뒤에 공백 없이 붙는 글자 하나("Fig. 2f", "Figure 5B")
// 또는 괄호로 묶인 글자 목록("Fig. 4(a,b,c)", "Fig. 2(a)"). 뒤에 글자/숫자가 더
// 이어지면("Fig. 2nd"의 "nd") 서수 등 참조와 무관한 단어의 일부일 수 있으므로
// 매칭하지 않는다(다음 문자가 알파벳/숫자가 아닐 때만 인정).
const FIGURE_TABLE_SUBFIG_SUFFIX_SRC =
  `(?:[a-zA-Z](?![a-zA-Z0-9]|\\.\\d)|\\s*\\(\\s*[a-zA-Z](?:\\s*[-–—,]\\s*[a-zA-Z])*\\s*\\))`
// 숫자 하나 + (있다면) subfigure 접미사. 접미사가 없다면 바로 뒤에 글자/숫자가
// 이어지면 안 된다("Fig 2nd"처럼 서수나 다른 단어의 일부인 경우를 배제).
const FIGURE_TABLE_NUM_ITEM_SRC =
  `${FIGURE_TABLE_NUM_CORE_SRC}(?!\\.\\d)(?:${FIGURE_TABLE_SUBFIG_SUFFIX_SRC}|(?![a-zA-Z0-9]))`
// 새 숫자를 잇는 느슨한 연결어(공백 허용): "Figs. 1 and 2", "Tables 1, 2", "Figs. 3-5".
const FIGURE_TABLE_DASH_SRC = `[-–—~∼〜～至到]`
const FIGURE_TABLE_AND_SRC = `[,、&]|and|과|와|및|[和与與とや]|および|及び?`
const FIGURE_TABLE_LOOSE_CONNECTOR_SRC = `\\s*(?:${FIGURE_TABLE_DASH_SRC}|${FIGURE_TABLE_AND_SRC})\\s*`
// subfigure 글자만 이어붙이는 빡빡한 연결어(공백 없음): "Fig. 6a,c"의 ",c",
// "Fig. 2a-d"의 "-d". 공백이 있으면("Fig. 3, a detailed...") 일반 문장의 일부일
// 가능성이 높으므로, subfigure 이어붙이기는 반드시 공백이 없는 경우만 인정한다.
// 이렇게 tight/loose를 구분해두면, subfigure 글자가 로마 숫자 알파벳(I/V/X/L/C/D/M)과
// 겹치는 경우("Fig. 3b,d,e"의 "d") 새 로마 숫자 대상이 아니라 subfigure로
// 해석하는 쪽을 우선할 수 있다 - 실제 로마 숫자 다중 나열(예: "Tables I and V")은
// 항상 공백이 있는 연결어를 쓰기 때문에 이 우선순위가 서로 충돌하지 않는다.
const FIGURE_TABLE_TIGHT_CONNECTOR_SRC = `[,\\-–—]`
const FIGURE_TABLE_BARE_LETTER_ITEM_SRC = `[a-zA-Z](?![a-zA-Z0-9]|\\.\\d)`
const FIGURE_TABLE_CONT_ITEM_SRC =
  `(?:${FIGURE_TABLE_TIGHT_CONNECTOR_SRC}${FIGURE_TABLE_BARE_LETTER_ITEM_SRC}` +
  `|${FIGURE_TABLE_LOOSE_CONNECTOR_SRC}${FIGURE_TABLE_NUM_ITEM_SRC})`
// 키워드 뒤에 \b를 둔 이유: "Tab"이 실제로는 "Table"/"Tablet" 같은 더 긴 단어의
// 일부인데, 뒤에 남은 글자(예: "Table tennis"의 "le")가 우연히 로마 숫자+subfigure
// 접미사로 파싱되어 "Tab"만 키워드로 잘못 채택되는 경우가 있다(Tables?가 실패하면
// 엔진이 Tabs? 같은 더 짧은 대안으로 백트래킹하기 때문). \b를 두면 "Tab"과 그
// 다음 글자 사이에 실제 단어 경계가 없는 이상 이 대안 자체가 거부된다.
// 맨 끝의 한글 단위는 "표 3개", "그림 2장", "표 1과 2020년"처럼 번호가 아니라 개수나
// 연도인 숫자를 참조에서 빼기 위한 것이다. 중국어·일본어 단위("图3个", "表2枚")도 같다.
// Chinese and Japanese words follow the text without a space ("如图1", "数式(3)"), so only the
// letters that make another word of them ("地図", "代表", "方式") are refused in front.
const FIGURE_TABLE_CJK_KEYWORD_SRC =
  `(?<![地構构意企附付版])[図图圖]|(?<![代発发發公年図图圖列別别附付])表|公式|方程式?|(?<![方形模様樣样正株格版程型])[数數]?式`
const FIGURE_TABLE_REF_RE = new RegExp(
  `((?<![\\p{L}\\p{N}])(?:Figures?\\b|Figs?\\b|그림|Tables?\\b|Tabs?\\b|표|Equations?\\b|Eqns?\\b|Eqs?\\b|수식|방정식|식)` +
  `|${FIGURE_TABLE_CJK_KEYWORD_SRC})[.．]?\\s*` +
  `(${FIGURE_TABLE_NUM_ITEM_SRC}(?:${FIGURE_TABLE_CONT_ITEM_SRC})*)` +
  `(?![.．‐‑–—−:_-]\\d|[A-Z0-9]|[개장종건년월일차배회명층점초분시쪽단]|가지|번째|[個个枚張张幅種种年月日頁页つ])`,
  'giu'
)

// Full-width text ("图１", "式（３）") is matched as its half-width twin; every offset stays the same.
function halfWidth(text) {
  return text.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
}

function normalizeFigureTableKind(keyword) {
  const kw = keyword.toLowerCase()
  if (/^(?:fig|그림|[図图圖])/.test(kw)) return 'Figure'
  if (/^(?:tab|표|表)/.test(kw)) return 'Table'
  return 'Equation'
}

// FIGURE_TABLE_REF_RE가 캡처한 payload(예: "6a,c", "3-5", "(4) and (5)")를
// 개별 Figure/Table/Equation 번호 목록으로 펼친다.
// - 숫자 뒤에 공백 없이 붙는 subfigure 접미사(글자, "(a,b,c)")는 무시한다
//   (backend가 여러 subfigure 패널을 하나의 bbox로 병합해 저장하므로
//   documentImages 매칭에는 상위 Figure 번호만 있으면 된다). 수식은 "(3a)"와 "(3b)"가
//   서로 다른 수식이므로 글자를 남긴다.
// - 빡빡한 연결어(공백 없는 ','/'-') 뒤에 오는 글자 하나는 새 숫자가 아니라
//   직전 숫자의 subfigure 이어붙이기로 보고 무시한다.
// - 공백이 있는 연결어(", "/" and "/" & ") 뒤에 오는 숫자는 새로운 대상이다.
// - 대시로 이어진 순수 아라비아 숫자 두 개("3-5")는 그 사이 숫자를 모두 포함하는
//   범위로 펼친다(로마 숫자 범위는 흔치 않아 지원하지 않음). 단수 키워드 뒤의
//   대시("Table 2-1", "그림 1-3")는 장 번호로 먼저 읽는다. asRange를 주면 단수
//   키워드여도 범위로 읽는다.
function parseFigureTableNumberList(payload, keyword, asRange = false) {
  const numbers = []
  let i = 0
  const s = payload.replace(/[‐‑−]/g, '-').replace(/．/g, '.')

  function matchHere(re) {
    re.lastIndex = i
    const m = re.exec(s)
    return (m && m.index === i) ? m : null
  }

  const readsChapters = !asRange && !/s$/i.test(keyword)
  const numberSource = readsChapters ? FIGURE_REF_NUMBER_SRC : FIGURE_TABLE_NUM_SRC
  const numCoreRe = new RegExp(`\\(?\\s*(${numberSource})([a-z](?=\\s*\\)))?\\s*\\)?`, 'iy')
  const subfigSkipRe = new RegExp(FIGURE_TABLE_SUBFIG_SUFFIX_SRC, 'iy')
  const tightConnRe = new RegExp(FIGURE_TABLE_TIGHT_CONNECTOR_SRC, 'y')
  const looseConnRe = new RegExp(`\\s*(?:(${FIGURE_TABLE_DASH_SRC})|${FIGURE_TABLE_AND_SRC})\\s*`, 'iy')
  const bareLetterRe = new RegExp(FIGURE_TABLE_BARE_LETTER_ITEM_SRC, 'y')

  function readNumber() {
    const m = matchHere(numCoreRe)
    if (!m) return null
    i += m[0].length
    const raw = m[1]
    let value = raw.normalize('NFKC').toUpperCase().replace(/[–—]/g, '-') // the label has "IV" for "Ⅳ"
    const sm = matchHere(subfigSkipRe) // subfigure 접미사는 건너뛰기만 함
    if (sm) i += sm[0].length
    const letter = m[2] || sm?.[0]
    if (letter?.length === 1 && normalizeFigureTableKind(keyword) === 'Equation') value += letter.toLowerCase()
    return { value, isNumeric: /\d$/.test(value) }
  }

  const first = readNumber()
  if (!first) return []
  numbers.push(first.value)
  let lastWasNumeric = first.isNumeric

  while (i < s.length) {
    const save = i
    // 1) 빡빡한 연결어 + subfigure 글자 (새 숫자로 추가하지 않고 건너뛴다)
    const tm = matchHere(tightConnRe)
    if (tm) {
      i += tm[0].length
      const bm = matchHere(bareLetterRe)
      if (bm) { i += bm[0].length; continue }
      i = save // 글자가 아니면 되돌리고 느슨한 연결어 시도로 넘어감
    }
    // 2) 느슨한 연결어 + 새 숫자
    const lm = matchHere(looseConnRe)
    if (lm) {
      const isDash = !!lm[1]
      i += lm[0].length
      const next = readNumber()
      if (next) {
        if (isDash && lastWasNumeric && next.isNumeric) {
          const startParts = numbers[numbers.length - 1].match(/^(.*?)(\d+)$/)
          const endParts = next.value.match(/^(.*?)(\d+)$/)
          const start = Number(startParts[2])
          const end = Number(endParts[2])
          const prefix = startParts[1]
          // Expand only within the same chapter; never truncate 4.18 to 4.
          if (prefix === endParts[1] && end >= start && end - start <= 50) {
            for (let n = start + 1; n <= end; n++) numbers.push(`${prefix}${n}`)
          } else {
            numbers.push(next.value)
          }
        } else {
          numbers.push(next.value)
        }
        lastWasNumeric = next.isNumeric
        continue
      }
      i = save
    }
    break
  }

  return numbers
}

function renderFigureRefOverlayLayer(textLayerDiv, pageNum) {
  const pageWrapper = textLayerDiv.closest('.pdf-page-wrapper')
  if (!pageWrapper) return

  const overlay = getOrCreateOverlay(pageWrapper)
  // Keep new markers detached until every range has been measured. Appending
  // each marker immediately forces layout again for the next range.
  const markers = document.createDocumentFragment()
  overlay.querySelectorAll('.figure-ref-marker-box').forEach(el => el.remove())
  if (state.disableFigureOverlay) return

  const images = state.documentImages || []
  const docId = state.currentDocId

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  if (!vtm || !vtm.fullText) return

  FIGURE_TABLE_REF_RE.lastIndex = 0
  let match
  const text = halfWidth(vtm.fullText)
  while ((match = FIGURE_TABLE_REF_RE.exec(text)) !== null) {
    // 로마 숫자 대안 분기는 lookahead만으로 빈 문자열 매칭을 완전히 막지 못해
    // "Table Introduction..."처럼 로마 숫자 글자로 시작하는 일반 단어도 숫자 그룹이
    // 빈 문자열로 매칭될 수 있다 - 이런 경우는 실제 참조 표기가 아니므로 건너뛴다.
    if (!match[2]) continue
    const kind = normalizeFigureTableKind(match[1])
    const find = n => images.find(img => img.label === `${kind} ${n}`)
    // "Eq. (3a)"의 a는 한 번호를 쓰는 수식의 첫 줄을 가리키기도 한다.
    const findTargets = list => list.map(n => find(n) || find(n.replace(/[a-z]$/, ''))).filter(Boolean)
    let numbers = parseFigureTableNumberList(match[2], match[1])
    let targets = findTargets(numbers)
    if (!targets.length) {
      // "표 1-3" can also mean 1 through 3. Trust that reading only when the document has all of them.
      const range = parseFigureTableNumberList(match[2], match[1], true)
      const rangeTargets = findTargets(range)
      if (Number(range[0]) < Number(range.at(-1)) && rangeTargets.length === range.length) {
        numbers = range
        targets = rangeTargets
      }
    }
    const labels = numbers.map(n => `${kind} ${n}`)
    if (!labels.length || (!targets.length && (kind !== 'Figure' || !docId))) continue

    const rects = getSentenceRects({ charStart: match.index, charEnd: match.index + match[0].length }, vtm, textLayerDiv)
    rects.forEach(r => {
      const box = document.createElement('div')
      box.className = 'figure-ref-marker-box'
      Object.assign(box.dataset, { focusPage: pageNum, focusStart: match.index, focusEnd: match.index + match[0].length })
      box.style.left   = `${r.left}px`
      box.style.top    = `${r.top}px`
      box.style.width  = `${r.width}px`
      box.style.height = `${r.height}px`
      box.tabIndex = 0
      box.setAttribute('role', 'button')
      box.setAttribute('aria-haspopup', 'dialog')
      box.setAttribute('aria-expanded', 'false')
      box.setAttribute('aria-label', t('viewer:a11y.figureTrigger', { label: labels.join(', ') }))
      box.addEventListener('mouseenter', () => {
        if (targets.length === labels.length && state.figureOverlayTrigger === 'hover' && !isActivelyScrolling()) {
          showFigurePreviewTooltip(targets, box)
        }
      })
      box.addEventListener('mouseleave', scheduleFigurePreviewTooltipHide)
      box.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault(); event.stopPropagation()
          activate(event, true)
        } else if (event.key === 'Escape') {
          event.preventDefault(); hideFigurePreviewTooltip(); box.focus()
        }
      })
      // 클릭 모드에서는 미리보기를 열고, 호버 모드에서는 첫 대상의 원문으로 이동한다.
      // 툴팁 안에서는 각 항목을 클릭해 개별 원문으로 이동할 수 있다.
      box.addEventListener('click', event => activate(event, false))
      async function activate(e, keyboard) {
        e.preventDefault()
        e.stopPropagation()
        window.getSelection().removeAllRanges()
        const interactionType = kind === 'Table' ? 'tableClick' : (kind === 'Equation' ? 'equationClick' : 'figureClick')
        globalAnalyticsTracker.trackInteraction(interactionType, pageNum)
        let resolved = targets
        if (kind === 'Figure' && targets.length < labels.length) {
          if (box.hasAttribute('aria-busy')) return
          box.setAttribute('aria-busy', 'true')
          showToast(t('viewer:figurePreview.searching', { label: labels.join(', ') }))
          try {
            resolved = []
            for (const label of labels) {
              const image = state.documentImages.find(item => item.label === label)
                || await resolveFigureReference(docId, label, pageNum)
              if (state.currentDocId !== docId) return
              if (image) {
                resolved.push(image)
                if (!state.documentImages.some(item => item.label === label && item.page === image.page)) {
                  state.documentImages.push(image)
                }
              }
            }
            if (!resolved.length) {
              showToast(t('viewer:figurePreview.notFound', { label: labels.join(', ') }), 'warning')
              return
            }
          } catch (error) {
            if (state.currentDocId === docId) showToast(error.message, 'error')
            return
          } finally {
            box.removeAttribute('aria-busy')
          }
        }
        if (keyboard || state.figureOverlayTrigger === 'click') {
          const anchor = box.isConnected ? box : pageWrapper.querySelector(
            `.figure-ref-marker-box[data-focus-start="${box.dataset.focusStart}"][data-focus-end="${box.dataset.focusEnd}"]`
          )
          if (anchor) showFigurePreviewTooltip(resolved, anchor, { focus: true })
        } else {
          hideFigurePreviewTooltip()
          window.__easypaperDocument?.rememberReference()
          scrollToPage(viewerScrollContainer, resolved[0].page)
        }
      }
      markers.appendChild(box)
    })
  }
  overlay.appendChild(markers)
  // Layout and late image metadata can replace the trigger while its preview is open.
  for (const preview of [...pinnedFigurePreviews, figurePreviewTooltipEl]) {
    const previous = preview?.previewAnchor
    if (!previous || previous.isConnected || Number(previous.dataset.focusPage) !== pageNum) continue
    const trigger = overlay.querySelector(
      `.figure-ref-marker-box[data-focus-start="${previous.dataset.focusStart}"][data-focus-end="${previous.dataset.focusEnd}"]`
    )
    if (!trigger) continue
    preview.previewAnchor = trigger
    if (figurePreviewBoxEl === previous) {
      figurePreviewBoxEl = trigger
      trigger.setAttribute('aria-expanded', 'true')
      focusModeController?.registerPreview(preview, trigger, hideFigurePreviewTooltip)
    }
  }
}

function equationsOverlap(a, b) {
  const vOverlap = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
  const hOverlap = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)
  if (vOverlap <= 0 || hOverlap <= 0) return false
  const minH = Math.max(0.1, Math.min(a.height, b.height))
  const minW = Math.max(0.1, Math.min(a.width, b.width))
  return (vOverlap / minH) >= 0.4 && (hOverlap / minW) >= 0.25
}

function collectDirectPageEquations(textLayerDiv, pageNum) {
  const results = []

  // 라벨 없는 이미지는 번호 없는 수식일 수도 있으므로 Figure/Table만 본다.
  const figures = (state.documentImages || []).filter(img => img.page === pageNum && /^(?:Figure|Table)\b/.test(img.label || ''))

  for (const img of (state.documentImages || [])) {
    if (img.page !== pageNum) continue
    if (typeof img.label !== 'string' || !/^Equation\s+\S/.test(img.label.trim())) continue
    if (!Number.isFinite(img.left) || !Number.isFinite(img.top) || !Number.isFinite(img.width) || !Number.isFinite(img.height)) continue
    results.push({ ...img })
  }

  // 문장 범위가 아니라 검출된 줄을 쓴다. 문장 경계는 줄을 자르고, 번역이 있는 쪽의 문장에는 수식 표시가 없다.
  // 링크, 표의 행, 차트 글자도 수학 기호 때문에 수식 줄로 잡히므로 뺀다.
  const vtm = state.virtualTextMaps?.[pageNum]
  const lines = vtm ? findDisplayEquationsFromVTM(vtm).filter(line => isFormulaText(line.text)) : []
  const layout = lines.length ? equationLayout(textLayerDiv, pageNum) : null
  if (layout) {
    const labelled = [...results]
    // 텍스트 레이어의 offset 크기는 회전된 쪽에서 가로세로가 바뀌므로 화면에 보이는 쪽 크기를 쓴다.
    // 그 밖의 쪽에서 이미 저장된 설명의 키가 달라지지 않도록 offset 크기처럼 정수로 맞춘다.
    const pw = Math.round(layout.width)
    const ph = Math.round(layout.height)
    // 큰 연산자의 위아래 첨자, 분수, 여러 행은 따로 떨어진 줄로 잡히므로 줄마다가 아니라 수식마다 박스를 만든다.
    const found = lines.map(line => layout.measure(line.start, line.end))
    for (const block of equationBlocks(found, layout.pieces)) {
      const padX = 0.8
      const padY = 0.6
      const left = Math.max(0, (block.left / pw) * 100 - padX)
      const top = Math.max(0, (block.top / ph) * 100 - padY)
      const right = Math.min(100, ((block.left + block.width) / pw) * 100 + padX)
      const bottom = Math.min(100, ((block.top + block.height) / ph) * 100 + padY)
      const width = Math.round((right - left) * 100) / 100
      const height = Math.round((bottom - top) * 100) / 100
      if (width < 3 || height < 0.8) continue
      const candidate = {
        page: pageNum,
        left: Math.round(left * 100) / 100,
        top: Math.round(top * 100) / 100,
        width,
        height,
        label: 'Equation',
        caption: null,
        unnumberedEquation: true,
        equationNumber: block.number,
      }
      // 번호가 있는 행은 높은 괄호 때문에 이웃 행과 겹쳐도 서로 다른 수식이다. 번호 있는 수식의 원본 박스는
      // 아래의 다른 수식까지 덮을 수 있으므로, 번호 없는 수식은 그릴 때 실제 수식 영역과 비교한다.
      if ([...(block.number ? labelled : results.slice(labelled.length)), ...figures].some(existing => equationsOverlap(existing, candidate))) continue
      results.push(candidate)
    }
  }

  return results
}

// 텍스트 레이어의 조각들과, 글자 범위의 사각형을 재는 measure.
function equationLayout(textLayerDiv, pageNum) {
  const vtm = state.virtualTextMaps?.[pageNum]
  const { width, height, rectToLocal } = pageCoordinates(textLayerDiv.closest('.pdf-page-inner') || textLayerDiv)
  if (!vtm || !(width > 0) || !(height > 0)) return null
  // 옆으로 누운 글자(차트의 축 제목 등)는 수식에서 뺀다. 조금 기운 스캔본의 글자는 남긴다.
  // 회전된 쪽에서는 쪽 각도를 더해야 화면에 보이는 각도가 된다.
  const pageAngle = Number(textLayerDiv.dataset.mainRotation) || 0
  const isUpright = el => Math.cos(((parseFloat(el.style.getPropertyValue('--rotate')) || 0) + pageAngle) * Math.PI / 180) > 0.5
  const runs = vtm.spans.filter(span => span.charStart !== undefined && isUpright(span.el)).map(span => ({
    start: span.charStart, end: span.charEnd,
    rect: { ...rectToLocal(span.el.getBoundingClientRect()), isCode: span.el.style.fontFamily.includes('monospace') },
  }))
  const measure = (start, end) => getSentenceRects({ charParts: [{ start, end }] }, vtm, textLayerDiv)
  return { pieces: equationPieces(vtm.fullText, runs, measure), measure, width, height }
}

// 화면에 그릴 수식 영역(%). 원본 박스에서 수식 번호("(2)")와 딸려 온 본문 줄을 뺀다.
// target 자체는 설명 캐시 키로 쓰이므로 바꾸지 않는다.
function equationDisplayRects(targets, textLayerDiv, pageNum) {
  const layout = equationLayout(textLayerDiv, pageNum)
  if (!layout) return targets
  const labels = targets.map(target => target.label)
  return targets.map(target => equationDisplayRect(target, labels, layout.pieces, layout.width, layout.height))
}

// 미리보기 크롭 영역. 참조 표기로 열면 수식이 있는 쪽이 화면에 없을 수 있어 PDF에서 바로 읽는다.
async function figurePreviewRegion(target) {
  if (figureTargetKind(target) !== 'equation') return target
  const text = await getPageEquationPieces(target.page).catch(() => null)
  if (!text) return target
  const labels = (state.documentImages || []).filter(img => img.page === target.page && typeof img.label === 'string').map(img => img.label)
  return equationDisplayRect(target, labels, text.pieces, text.width, text.height)
}

function renderDirectEquationTriggers(textLayerDiv, pageNum) {
  const pageWrapper = textLayerDiv?.closest('.pdf-page-wrapper')
  if (!pageWrapper) return
  const overlay = getOrCreateOverlay(pageWrapper)
  overlay.querySelectorAll('.pdf-equation-region').forEach(el => {
    if (el === activeHoveredEquationRegion) activeHoveredEquationRegion = null
    el.remove()
  })
  if (!state.currentDocId) return

  const equations = collectDirectPageEquations(textLayerDiv, pageNum)
  if (!equations.length) return

  const frag = document.createDocumentFragment()
  const displayRects = equationDisplayRects(equations, textLayerDiv, pageNum)
  const numbered = displayRects.filter((_, index) => !isUnnumberedEquationTarget(equations[index]))
  for (const [index, target] of equations.entries()) {
    const display = displayRects[index]
    // 원본 박스가 수식 중간에서 시작하면 앞부분이 번호 없는 수식으로 한 번 더 잡힌다.
    if (isUnnumberedEquationTarget(target) && numbered.some(rect => equationsOverlap(rect, display))) continue
    const region = document.createElement('div')
    region.className = 'pdf-equation-region'
    if (display.top < 4.5) region.classList.add('is-near-top')
    region.dataset.eqPage = String(pageNum)
    region.dataset.eqKey = figureTargetKey(target)
    region.style.left = `${display.left}%`
    region.style.top = `${display.top}%`
    region.style.width = `${display.width}%`
    region.style.height = `${display.height}%`
    region.dataset.right = display.right ?? display.left + display.width

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'pdf-equation-explain-btn'
    const displayLabel = isUnnumberedEquationTarget(target)
      ? t('viewer:figureExplanation.equationLabel')
      : target.label
    const ariaLabel = t('viewer:figureExplanation.explainEquationAria', { label: displayLabel })
    btn.setAttribute('aria-label', ariaLabel)
    btn.title = ariaLabel
    btn.dataset.eqPage = String(pageNum)
    btn.dataset.eqKey = figureTargetKey(target)
    btn.innerHTML = `${icon('sigma', 12, 'aria-hidden="true"')}<span>${escapeHtml(t('viewer:figureExplanation.explainEquationBtn'))}</span>`
    btn.addEventListener('pointerdown', event => {
      event.stopPropagation()
    })
    btn.addEventListener('mousedown', event => {
      event.stopPropagation()
    })
    btn.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      window.getSelection()?.removeAllRanges()
      hideSelectionMenu() // 클릭 직전에 시작된 문장 드웰도 함께 취소한다.
      globalAnalyticsTracker.trackInteraction('equationClick', pageNum)
      showFigurePreviewTooltip([target], btn, { focus: true, forceExplain: true })
    })
    region.appendChild(btn)
    frag.appendChild(region)
  }
  overlay.appendChild(frag)

  // Rebind open preview anchors if late image metadata replaced this page's equation buttons.
  for (const preview of [...pinnedFigurePreviews, figurePreviewTooltipEl]) {
    const previous = preview?.previewAnchor
    if (!previous || previous.isConnected || !previous.classList?.contains('pdf-equation-explain-btn')) continue
    if (Number(previous.dataset.eqPage) !== pageNum) continue
    const replacement = overlay.querySelector(`.pdf-equation-explain-btn[data-eq-key="${CSS.escape(previous.dataset.eqKey || '')}"]`)
      || overlay.querySelector('.pdf-equation-explain-btn')
    if (!replacement) continue
    preview.previewAnchor = replacement
    if (figurePreviewBoxEl === previous) {
      figurePreviewBoxEl = replacement
      replacement.setAttribute('aria-expanded', 'true')
    }
  }
}

let activeHoveredEquationRegion = null
function clearHoveredEquationRegion() {
  if (activeHoveredEquationRegion) {
    activeHoveredEquationRegion.classList.remove('is-hovered')
    activeHoveredEquationRegion = null
  }
}

// 영역은 텍스트 선택을 막지 않도록 pointer-events가 없어 좌표로 찾는다.
function equationRegionAtPoint(pageWrapper, x, y) {
  return [...pageWrapper.querySelectorAll('.pdf-equation-region')].find(region => {
    const rect = region.getBoundingClientRect()
    return x >= rect.left - 4 && x <= rect.right + 4 && y >= rect.top - 4 && y <= rect.bottom + 4
  }) || null
}

function updateDirectEquationHover(e) {
  if (state.isSelectionDragging || viewerScrollContainer?.classList.contains('crop-mode')) {
    clearHoveredEquationRegion()
    return
  }
  const directBtn = e.target?.closest?.('.pdf-equation-explain-btn')
  if (directBtn) {
    const region = directBtn.closest('.pdf-equation-region')
    if (region && region !== activeHoveredEquationRegion) {
      clearHoveredEquationRegion()
      region.classList.add('is-hovered')
      activeHoveredEquationRegion = region
    }
    return
  }
  const pageWrapper = e.target?.closest?.('.pdf-page-wrapper')
  if (!pageWrapper) {
    clearHoveredEquationRegion()
    return
  }
  let matched = equationRegionAtPoint(pageWrapper, e.clientX, e.clientY)
  if (!matched && activeHoveredEquationRegion && activeHoveredEquationRegion.closest('.pdf-page-wrapper') === pageWrapper) {
    const rect = activeHoveredEquationRegion.getBoundingClientRect()
    if (
      e.clientX >= rect.left - 4 && e.clientX <= rect.right + 4
      && e.clientY >= rect.top - 30 && e.clientY <= rect.bottom + 4
    ) {
      matched = activeHoveredEquationRegion
    }
  }
  if (matched !== activeHoveredEquationRegion) {
    clearHoveredEquationRegion()
    if (matched) {
      // 화면보다 긴 수식은 위쪽이 가려져 있어도 버튼이 보이는 곳에 오게 한다.
      const visible = pageCoordinates(matched).rectToLocal(viewerScrollContainer.getBoundingClientRect())
      matched.style.setProperty('--visible-top', `${visible.top + 8}px`)
      matched.classList.add('is-hovered')
      activeHoveredEquationRegion = matched
    }
  }
}

function renderDirectFigureTriggers(textLayerDiv, pageNum) {
  const pageWrapper = textLayerDiv?.closest('.pdf-page-wrapper')
  if (!pageWrapper) return
  const overlay = getOrCreateOverlay(pageWrapper)
  overlay.querySelectorAll('.pdf-figure-region').forEach(el => {
    if (el === activeHoveredFigureRegion) activeHoveredFigureRegion = null
    el.remove()
  })
  if (!state.currentDocId) return

  const figures = collectDirectFigureTargets(state.documentImages, pageNum)
  if (!figures.length) return

  const frag = document.createDocumentFragment()
  for (const target of figures) {
    const kind = figureTargetKind(target)
    const key = figureTargetKey(target)
    const region = document.createElement('div')
    region.className = 'pdf-figure-region'
    if (target.top < 4.5) region.classList.add('is-near-top')
    region.dataset.kind = kind
    region.dataset.figPage = String(pageNum)
    region.dataset.figKey = key
    region.style.left = `${target.left}%`
    region.style.top = `${target.top}%`
    region.style.width = `${target.width}%`
    region.style.height = `${target.height}%`

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'pdf-figure-explain-btn'
    const btnLabel = kind === 'table'
      ? t('viewer:figureExplanation.explainTableBtn')
      : t('viewer:figureExplanation.explainFigureBtn')
    const ariaLabel = t('viewer:figureExplanation.explainTargetAria', { label: target.label })
    btn.setAttribute('aria-label', ariaLabel)
    btn.title = ariaLabel
    btn.dataset.figPage = String(pageNum)
    btn.dataset.figKey = key
    btn.innerHTML = `${icon('messageSquare', 12, 'aria-hidden="true"')}<span>${escapeHtml(btnLabel)}</span>`
    btn.addEventListener('pointerdown', event => {
      event.stopPropagation()
    })
    btn.addEventListener('mousedown', event => {
      event.stopPropagation()
    })
    btn.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      window.getSelection()?.removeAllRanges()
      hideSelectionMenu()
      globalAnalyticsTracker.trackInteraction(kind === 'table' ? 'tableClick' : 'figureClick', pageNum)
      showFigurePreviewTooltip([target], btn, { focus: true, forceExplain: true })
    })
    region.appendChild(btn)
    frag.appendChild(region)
  }
  overlay.appendChild(frag)

  // Rebind open preview anchors if late image metadata replaced this page's figure/table buttons.
  for (const preview of [...pinnedFigurePreviews, figurePreviewTooltipEl]) {
    const previous = preview?.previewAnchor
    if (!previous || previous.isConnected || !previous.classList?.contains('pdf-figure-explain-btn')) continue
    if (Number(previous.dataset.figPage) !== pageNum) continue
    const replacement = overlay.querySelector(`.pdf-figure-explain-btn[data-fig-key="${CSS.escape(previous.dataset.figKey || '')}"]`)
      || overlay.querySelector('.pdf-figure-explain-btn')
    if (!replacement) continue
    preview.previewAnchor = replacement
    if (figurePreviewBoxEl === previous) {
      figurePreviewBoxEl = replacement
      replacement.setAttribute('aria-expanded', 'true')
    }
  }
}

let activeHoveredFigureRegion = null
function clearHoveredFigureRegion() {
  if (activeHoveredFigureRegion) {
    activeHoveredFigureRegion.classList.remove('is-hovered')
    activeHoveredFigureRegion = null
  }
}

function figureRegionAtPoint(pageWrapper, x, y) {
  let best = null
  let bestArea = Infinity
  for (const region of pageWrapper.querySelectorAll('.pdf-figure-region')) {
    const rect = region.getBoundingClientRect()
    if (x >= rect.left - 4 && x <= rect.right + 4 && y >= rect.top - 4 && y <= rect.bottom + 4) {
      const area = rect.width * rect.height
      if (area < bestArea) {
        bestArea = area
        best = region
      }
    }
  }
  return best
}

function updateDirectFigureHover(e) {
  if (state.isSelectionDragging || viewerScrollContainer?.classList.contains('crop-mode')) {
    clearHoveredFigureRegion()
    return
  }
  const directBtn = e.target?.closest?.('.pdf-figure-explain-btn')
  if (directBtn) {
    clearHoveredEquationRegion()
    const region = directBtn.closest('.pdf-figure-region')
    if (region && region !== activeHoveredFigureRegion) {
      clearHoveredFigureRegion()
      region.classList.add('is-hovered')
      activeHoveredFigureRegion = region
    }
    return
  }
  if (activeHoveredEquationRegion) {
    clearHoveredFigureRegion()
    return
  }
  const pageWrapper = e.target?.closest?.('.pdf-page-wrapper')
  if (!pageWrapper) {
    clearHoveredFigureRegion()
    return
  }
  let matched = figureRegionAtPoint(pageWrapper, e.clientX, e.clientY)
  if (!matched && activeHoveredFigureRegion && activeHoveredFigureRegion.closest('.pdf-page-wrapper') === pageWrapper) {
    const rect = activeHoveredFigureRegion.getBoundingClientRect()
    if (
      e.clientX >= rect.left - 4 && e.clientX <= rect.right + 4
      && e.clientY >= rect.top - 30 && e.clientY <= rect.bottom + 4
    ) {
      matched = activeHoveredFigureRegion
    }
  }
  if (matched !== activeHoveredFigureRegion) {
    clearHoveredFigureRegion()
    if (matched) {
      const visible = pageCoordinates(matched).rectToLocal(viewerScrollContainer.getBoundingClientRect())
      const maxTop = Math.max(2, matched.offsetHeight - 28)
      matched.style.setProperty('--visible-top', `${Math.min(visible.top + 8, maxTop)}px`)
      matched.classList.add('is-hovered')
      activeHoveredFigureRegion = matched
    }
  }
}

// ── Figure/Table/Equation 참조 호버 미리보기 툴팁 ──────────
let figurePreviewTooltipEl = null
let figurePreviewHideTimer = null
let figurePreviewBoxEl = null
const pinnedFigurePreviews = new Set()
let figurePreviewClickOpened = false
// 리사이즈 드래그 도중, 아직 커지지 않은 박스 경계를 커서가 순간적으로
// 벗어나 mouseleave가 튀는 경우가 있다 - 드래그 중엔 hide 스케줄 자체를
// 완전히 무시해 박스가 리사이즈 도중 사라지는 것을 막는다.
let figurePreviewIsResizing = false

// 이미지가 실제 그림/표보다 작아 보인다는 피드백에 따라, 참조 호버
// 미리보기 툴팁 자체를 사용자가 드래그로 키울 수 있게 한다. 한 번 조절한
// 크기는 localStorage에 저장해 다음 호버부터도 유지된다.
const _FIGURE_PREVIEW_SIZE_KEY = 'easypaper_figure_preview_size'
const _FIGURE_PREVIEW_MIN_WIDTH = 220
const _FIGURE_PREVIEW_MIN_HEIGHT = 140

function figureTargetKind(target) {
  if (!target) return 'figure'
  if (isUnnumberedEquationTarget(target) || /^eq(?:uation)?\b/i.test(String(target.label || '').trim())) return 'equation'
  if (/^tab(?:le)?\b/i.test(String(target.label || '').trim())) return 'table'
  return 'figure'
}

function figureKindIconName(kind) {
  if (kind === 'equation') return 'sigma'
  if (kind === 'table') return 'table2'
  if (kind === 'multi') return 'layers'
  return 'image'
}

function getOrCreateFigurePreviewTooltip() {
  if (figurePreviewTooltipEl) return figurePreviewTooltipEl
  const el = document.createElement('div')
  el.className = 'figure-preview-tooltip hidden'
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', t('viewer:a11y.figureTrigger', { label: '' }))
  el.innerHTML = `
    <div class="figure-preview-toolbar">
      <div class="figure-preview-header-lead">
        <span class="figure-preview-grip" aria-hidden="true">${icon('gripVertical', 13)}</span>
        <span class="figure-preview-kind-icon" aria-hidden="true">${icon('image', 14)}</span>
        <button type="button" class="figure-preview-drag" aria-label="${t('viewer:figurePreview.move')}" disabled></button>
      </div>
      <div class="figure-preview-header-actions">
        <button type="button" class="figure-preview-jump hidden"></button>
        <button type="button" class="figure-preview-pin" aria-pressed="false" aria-label="${t('viewer:figurePreview.pin')}" title="${t('viewer:figurePreview.pin')}">${icon('pin', 14)}</button>
        <button type="button" class="figure-preview-collapse hidden" aria-label="${t('viewer:figurePreview.collapse')}" title="${t('viewer:figurePreview.collapse')}" aria-expanded="true">${icon('chevronUp', 14)}</button>
        <button type="button" class="figure-preview-close" aria-label="${t('viewer:figurePreview.close')}" title="${t('viewer:figurePreview.close')}">${icon('x', 14)}</button>
      </div>
    </div>
    <div class="figure-preview-tooltip-items"></div>
    <button type="button" class="figure-preview-tooltip-resize-handle handle-nw" data-corner="nw" aria-label="${t('viewer:a11y.figureResize')}"></button>
    <button type="button" class="figure-preview-tooltip-resize-handle handle-ne" data-corner="ne" aria-label="${t('viewer:a11y.figureResize')}"></button>
    <button type="button" class="figure-preview-tooltip-resize-handle handle-se" data-corner="se" aria-label="${t('viewer:a11y.figureResize')}"></button>
    <button type="button" class="figure-preview-tooltip-resize-handle handle-sw" data-corner="sw" aria-label="${t('viewer:a11y.figureResize')}"></button>
  `
  document.body.appendChild(el)

  try {
    // 너비만 기억해둔다 - 높이까지 고정해서 복원하면, 이전에 열었던 그림/표와
    // 비율이 다른 대상을 열었을 때 옛 높이가 그대로 남아 이미지+캡션 아래로
    // 빈 여백이 생긴다. 높이는 항상 CSS(height: auto)에 맡겨 그 순간의
    // 콘텐츠 크기에 맞게 정해지도록 둔다.
    const saved = JSON.parse(localStorage.getItem(_FIGURE_PREVIEW_SIZE_KEY) || 'null')
    if (saved && saved.w >= _FIGURE_PREVIEW_MIN_WIDTH) {
      el.style.width = `${saved.w}px`
    }
  } catch {}

  el.addEventListener('mouseenter', () => {
    if (figurePreviewHideTimer) { clearTimeout(figurePreviewHideTimer); figurePreviewHideTimer = null }
    if (!pinnedFigurePreviews.has(el)) el.explanationController?.resumeAuto(0)
  })
  el.addEventListener('mouseleave', () => {
    if (!pinnedFigurePreviews.has(el)) scheduleFigurePreviewTooltipHide()
  })
  installFigurePreviewControls(el)
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    const trigger = el.previewAnchor
    closeFigurePreview(el)
    trigger?.focus()
  })
  // 여러 대상이 한 툴팁에 쌓여 있을 때, 특정 항목을 클릭하면 그 항목의
  // 페이지로 이동한다 (내용은 매번 innerHTML로 다시 그려지므로 이벤트
  // 위임으로 한 번만 등록해둔다).
  el.querySelector('.figure-preview-tooltip-items').addEventListener('click', (e) => {
    const itemEl = e.target.closest('.figure-preview-tooltip-item')
    if (!itemEl) return
    const target = el.previewTargets[parseInt(itemEl.dataset.idx, 10)]
    if (!target) return
    if (!pinnedFigurePreviews.has(el)) hideFigurePreviewTooltip()
    window.__easypaperDocument?.rememberReference()
    scrollToPage(viewerScrollContainer, target.page)
  })

  el.querySelectorAll('.figure-preview-tooltip-resize-handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return
      e.preventDefault()
      e.stopPropagation()
      handle.setPointerCapture?.(e.pointerId)

      const corner = handle.dataset.corner || 'se'
      const startX = e.clientX
      const startY = e.clientY
      const startWidth = el.offsetWidth
      const startHeight = el.offsetHeight
      const rect = el.getBoundingClientRect()
      const startLeft = rect.left
      const startTop = rect.top

      const loadedImgs = Array.from(el.querySelectorAll('.figure-preview-tooltip-img:not(.hidden)'))
      const startImagesHeight = loadedImgs.reduce((sum, img) => sum + img.getBoundingClientRect().height, 0)
      const chromeHeight = Math.max(0, startHeight - startImagesHeight)

      const maxAvailableW = corner.includes('w')
        ? Math.min(window.innerWidth * 0.9, 900, startLeft + startWidth - 8)
        : Math.min(window.innerWidth * 0.9, 900, window.innerWidth - startLeft - 8)
      const maxAvailableH = corner.includes('n')
        ? Math.min(window.innerHeight * 0.9, 900, startTop + startHeight - 8)
        : Math.min(window.innerHeight * 0.9, 900, window.innerHeight - startTop - 8)

      const maxWidth = Math.max(_FIGURE_PREVIEW_MIN_WIDTH, maxAvailableW)
      const maxHeight = Math.max(_FIGURE_PREVIEW_MIN_HEIGHT, maxAvailableH)

      el.classList.add('resizing')
      figurePreviewIsResizing = true
      if (figurePreviewHideTimer) { clearTimeout(figurePreviewHideTimer); figurePreviewHideTimer = null }

      const onMove = (moveEvent) => {
        const rawDx = moveEvent.clientX - startX
        const rawDy = moveEvent.clientY - startY
        const deltaX = corner.includes('e') ? rawDx : -rawDx
        const deltaY = corner.includes('s') ? rawDy : -rawDy

        const aspect = startWidth / Math.max(1, startHeight)
        let effectiveDelta = deltaX
        if (Math.abs(deltaY) > Math.abs(deltaX)) {
          effectiveDelta = deltaY * aspect
        }

        const newWidth = Math.max(_FIGURE_PREVIEW_MIN_WIDTH, Math.min(maxWidth, startWidth + effectiveDelta))
        const scale = startWidth > 0 ? newWidth / startWidth : 1
        const newHeight = Math.max(_FIGURE_PREVIEW_MIN_HEIGHT, Math.min(maxHeight, chromeHeight + startImagesHeight * scale))

        el.style.width = `${newWidth}px`
        el.style.height = `${newHeight}px`

        if (corner.includes('w')) {
          const newLeft = startLeft - (newWidth - startWidth)
          el.style.left = `${Math.max(8, newLeft)}px`
        }
        if (corner.includes('n')) {
          const newTop = startTop - (newHeight - startHeight)
          el.style.top = `${Math.max(8, newTop)}px`
        }
        focusModeController?.scheduleRender()
      }

      const onUp = () => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('lostpointercapture', onUp)
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        el.classList.remove('resizing')
        figurePreviewIsResizing = false
        el.style.height = ''
        localStorage.setItem(_FIGURE_PREVIEW_SIZE_KEY, JSON.stringify({ w: el.offsetWidth }))
        focusModeController?.scheduleRender()
        refreshFigurePreviewImagesIfWider(el)
      }

      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('lostpointercapture', onUp)
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
    })

    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
      event.preventDefault()
      const step = event.shiftKey ? 20 : 4
      const maxWidth = Math.min(window.innerWidth * 0.9, 900)
      const maxHeight = Math.min(window.innerHeight * 0.9, 900)
      let width = el.offsetWidth
      let height = el.offsetHeight
      if (event.key === 'ArrowLeft') width -= step
      if (event.key === 'ArrowRight') width += step
      if (event.key === 'ArrowUp') height -= step
      if (event.key === 'ArrowDown') height += step
      width = Math.round(Math.max(_FIGURE_PREVIEW_MIN_WIDTH, Math.min(maxWidth, width)))
      height = Math.round(Math.max(_FIGURE_PREVIEW_MIN_HEIGHT, Math.min(maxHeight, height)))
      el.style.width = `${width}px`
      el.style.height = `${height}px`
      localStorage.setItem(_FIGURE_PREVIEW_SIZE_KEY, JSON.stringify({ w: width }))
      announceA11y(t('viewer:a11y.previewSize', { width, height }))
      focusModeController?.scheduleRender()
      clearTimeout(el.previewResizeRefreshTimer)
      el.previewResizeRefreshTimer = setTimeout(() => {
        el.previewResizeRefreshTimer = null
        refreshFigurePreviewImagesIfWider(el)
      }, 150)
    })
  })

  el.explanationController = createFigureExplanationController({
    fetchResult: async (context, target) => {
      const result = await fetchFigureExplanation(context, target)
      if (result?.status === 'complete' && context?.docId === state.currentDocId) {
        state.documentHasFigureExplanations = true
      }
      return result
    },
    explain: async (context, target, force) => {
      const result = await explainFigure(context, target, force)
      if (result?.status === 'complete' && context?.docId === state.currentDocId) {
        state.documentHasFigureExplanations = true
      }
      return result
    },
    onChange: items => renderFigureExplanations(el, items, {
      t,
      targetLang: getTranslationOptions().targetLang,
      run: (key, force) => {
        if (el === figurePreviewTooltipEl && !pinnedFigurePreviews.has(el)) {
          figurePreviewClickOpened = true
          if (figurePreviewHideTimer) { clearTimeout(figurePreviewHideTimer); figurePreviewHideTimer = null }
        }
        return el.explanationController.run(key, force)
      },
      reposition: () => {
        if (el === figurePreviewTooltipEl && !pinnedFigurePreviews.has(el)) positionFigurePreviewTooltip()
      },
    }),
  })

  figurePreviewTooltipEl = el
  return el
}

function positionFigurePreviewTooltip() {
  if (!figurePreviewTooltipEl || !figurePreviewBoxEl) return
  // 사용자가 리사이즈 핸들을 드래그하는 도중에는 위치를 다시 계산하지 않는다 -
  // 그 사이 이미지 로딩이 끝나 재배치가 걸리면(아래 showFigurePreviewTooltip의
  // imgEl.onload) 커서 아래에서 박스가 튀어 리사이즈가 끊기는 문제가 있었다.
  if (figurePreviewTooltipEl.classList.contains('resizing')) return
  const rect = figurePreviewBoxEl.getBoundingClientRect()
  const tw = figurePreviewTooltipEl.offsetWidth || 280
  const th = figurePreviewTooltipEl.offsetHeight || 160
  let left = rect.left + rect.width / 2 - tw / 2
  left = Math.max(8, Math.min(left, window.innerWidth - tw - 8))
  let top = rect.top - th - 10
  if (top < 8) top = rect.bottom + 10
  top = Math.max(8, Math.min(top, window.innerHeight - th - 8))
  figurePreviewTooltipEl.style.left = `${left}px`
  figurePreviewTooltipEl.style.top = `${top}px`
  focusModeController?.scheduleRender()
}

function prepareFocusPreview(anchor) {
  if (!focusModeController?.settings.enabled) return true
  if (!anchor) return false
  const pageNum = Number(anchor.dataset.focusPage)
  const charStart = Number(anchor.dataset.focusStart)
  const range = state.pdfPageSentences?.[pageNum]?.find(range => charStart >= range.charStart && charStart < range.charEnd)
  if (!range) return false
  // Hovering a marker must resolve its sentence even when it covers the PDF
  // text layer. A pinned sentence remains authoritative.
  focusModeController.focus(focusRef(pageNum, range, charStart))
  return focusModeController.isPreviewAnchor(anchor)
}

function abortFigurePreviewCrop(tooltip) {
  if (!tooltip) return
  clearTimeout(tooltip.previewResizeRefreshTimer)
  tooltip.previewResizeRefreshTimer = null
  tooltip.previewCropController?.abort()
  tooltip.previewCropController = null
}

function getFigurePreviewDisplayWidth(tooltip) {
  const raw = tooltip?.offsetWidth || parseFloat(tooltip?.style?.width) || 380
  return Math.max(200, Math.round(raw - 28))
}

function renderFigurePreviewImages(tooltip, targets, requestId, { keepExisting = false } = {}) {
  abortFigurePreviewCrop(tooltip)
  const controller = new AbortController()
  tooltip.previewCropController = controller
  const displayWidth = getFigurePreviewDisplayWidth(tooltip)
  if (!keepExisting) tooltip.previewRenderedWidth = 0
  const itemsEl = tooltip.querySelector('.figure-preview-tooltip-items')
  if (!itemsEl) return

  let succeeded = 0
  targets.forEach(async (target, idx) => {
    const itemEl = itemsEl.querySelector(`.figure-preview-tooltip-item[data-idx="${idx}"]`)
    if (!itemEl) return
    const loadingEl = itemEl.querySelector('.figure-preview-tooltip-loading')
    const imgEl = itemEl.querySelector('.figure-preview-tooltip-img')
    try {
      const dataUrl = await renderFigureCrop(target.page, await figurePreviewRegion(target), {
        displayWidth,
        signal: controller.signal,
      })
      // 그 사이 다른 표기로 호버가 옮겨갔거나 툴팁이 닫혔으면 결과를 버린다
      if (
        controller.signal.aborted
        || requestId !== tooltip.previewRequestId
        || !tooltip.isConnected
        || tooltip.classList.contains('hidden')
      ) return
      if (!dataUrl) throw new Error('empty crop')
      const wasHidden = imgEl.classList.contains('hidden')
      const shouldReposition = !keepExisting || wasHidden
      imgEl.onload = shouldReposition
        ? () => {
          if (tooltip === figurePreviewTooltipEl && !pinnedFigurePreviews.has(tooltip)) {
            positionFigurePreviewTooltip()
          }
        }
        : null
      if (wasHidden || imgEl.src !== dataUrl) {
        imgEl.src = dataUrl
      }
      loadingEl.classList.add('hidden')
      imgEl.classList.remove('hidden')
      succeeded++
      if (succeeded === targets.length) {
        tooltip.previewRenderedWidth = Math.max(tooltip.previewRenderedWidth || 0, displayWidth)
      }
    } catch (e) {
      if (controller.signal.aborted) return
      console.warn('Failed to render figure/table/equation preview:', e)
      if (requestId !== tooltip.previewRequestId || !tooltip.isConnected) return
      if (!keepExisting || imgEl.classList.contains('hidden')) {
        loadingEl.classList.add('is-error')
        loadingEl.textContent = t('viewer:figurePreview.loadFailed')
      }
    }
  })
}

function refreshFigurePreviewImagesIfWider(tooltip) {
  if (!tooltip?.previewTargets?.length || tooltip.classList.contains('hidden')) return
  const nextDisplayWidth = getFigurePreviewDisplayWidth(tooltip)
  if (nextDisplayWidth <= (tooltip.previewRenderedWidth || 0) + 32) return
  renderFigurePreviewImages(tooltip, tooltip.previewTargets, tooltip.previewRequestId, { keepExisting: true })
}

// targets: documentImages 항목 배열(1개 이상 - "Figures 1 and 2"처럼 여러 개를
// 한 번에 가리키는 표기는 각각을 세로로 쌓아 보여준다)
async function showFigurePreviewTooltip(targets, boxEl, { focus = false, forceExplain = false } = {}) {
  // 텍스트 드래그 선택 중에 마우스가 마커 박스 위를 스쳐 지나가도(mouseenter)
  // 미리보기가 뜨지 않도록 막는다 - 다른 호버 오버레이들과 동일한 가드.
  if (state.isSelectionDragging) return
  if (!(forceExplain && boxEl?.dataset?.focusStart === undefined) && !prepareFocusPreview(boxEl)) {
    hideFigurePreviewTooltip()
    return
  }
  if (figurePreviewHideTimer) { clearTimeout(figurePreviewHideTimer); figurePreviewHideTimer = null }
  if (figurePreviewBoxEl && figurePreviewBoxEl !== boxEl) figurePreviewBoxEl.setAttribute('aria-expanded', 'false')
  figurePreviewBoxEl = boxEl
  boxEl?.setAttribute('aria-expanded', 'true')
  figurePreviewClickOpened = focus
  const tooltip = getOrCreateFigurePreviewTooltip()
  abortFigurePreviewCrop(tooltip)
  const requestId = tooltip.previewRequestId = (tooltip.previewRequestId || 0) + 1
  tooltip.previewTargets = targets
  tooltip.previewAnchor = boxEl
  const displayLabelFor = target => (isUnnumberedEquationTarget(target) ? t('viewer:figureExplanation.equationLabel') : target.label)
  const isMulti = targets.length > 1
  const headerKind = isMulti ? 'multi' : figureTargetKind(targets[0])
  tooltip.dataset.kind = headerKind
  tooltip.classList.toggle('is-multi', isMulti)
  tooltip.querySelector('.figure-preview-drag').textContent = targets.map(displayLabelFor).join(', ')
  const kindIconEl = tooltip.querySelector('.figure-preview-kind-icon')
  if (kindIconEl) kindIconEl.innerHTML = icon(figureKindIconName(headerKind), 14)
  const jumpBtn = tooltip.querySelector('.figure-preview-jump')
  if (jumpBtn) {
    const singleTarget = !isMulti ? targets[0] : null
    if (singleTarget && Number.isFinite(Number(singleTarget.page))) {
      const jumpLabel = t('viewer:capture.source', { page: singleTarget.page })
      jumpBtn.dataset.page = String(singleTarget.page)
      jumpBtn.setAttribute('aria-label', jumpLabel)
      jumpBtn.title = jumpLabel
      jumpBtn.innerHTML = `<span>p.${escapeHtml(String(singleTarget.page))}</span>${icon('arrowUpRight', 12, 'aria-hidden="true"')}`
      jumpBtn.classList.remove('hidden')
    } else {
      delete jumpBtn.dataset.page
      jumpBtn.classList.add('hidden')
    }
  }
  focusModeController?.registerPreview(tooltip, boxEl, hideFigurePreviewTooltip)
  const itemsEl = tooltip.querySelector('.figure-preview-tooltip-items')
  const autoExplainOnHover = forceExplain || getModeSetting('figureAutoExplain', state.currentDocumentMode)
  const showCachedOnly = !autoExplainOnHover && (
    getFigureExplanationMode(state.currentDocumentMode) === 'auto'
    || Boolean(state.documentHasFigureExplanations)
  )
  const manualOnly = !autoExplainOnHover && !showCachedOnly
  const hasDoc = Boolean(state.currentDocId)
  itemsEl.innerHTML = targets.map((target, idx) => {
    const displayLabel = displayLabelFor(target)
    const itemKind = figureTargetKind(target)
    return `
    <div class="figure-preview-tooltip-entry" data-idx="${idx}" data-kind="${itemKind}">
      <button type="button" class="figure-preview-tooltip-item" data-idx="${idx}" aria-label="${escapeHtml(t('viewer:a11y.figureItem', { label: displayLabel, page: target.page }))}">
        ${isMulti ? `<div class="figure-preview-tooltip-label"><span class="figure-preview-item-title">${icon(figureKindIconName(itemKind), 13, 'aria-hidden="true"')}<span>${escapeHtml(displayLabel)}</span></span><span class="figure-preview-item-page">p.${escapeHtml(String(target.page))}${icon('arrowUpRight', 11, 'aria-hidden="true"')}</span></div>` : ''}
        <div class="figure-preview-specimen">
          <div class="figure-preview-tooltip-loading"><span class="figure-preview-loading-inner">${icon('refreshCw', 13, 'class="figure-preview-loading-spin" aria-hidden="true"')}<span>불러오는 중…</span></span></div>
          <img class="figure-preview-tooltip-img hidden" alt="" />
        </div>
        ${target.caption ? '<div class="figure-preview-tooltip-caption"></div>' : ''}
      </button>
      ${hasDoc && isExplainableFigureTarget(target) ? `<div class="figure-preview-ai-slot" data-figure-key="${escapeHtml(figureTargetKey(target))}"></div>` : ''}
    </div>
  `
  }).join('')
  targets.forEach((target, idx) => {
    if (!target.caption) return
    const captionEl = itemsEl.querySelector(`.figure-preview-tooltip-item[data-idx="${idx}"] .figure-preview-tooltip-caption`)
    if (captionEl) renderFormattedInline(captionEl, target.caption)
  })

  tooltip.classList.remove('hidden')
  if (hasDoc) {
    const eligible = targets.filter(isExplainableFigureTarget)
    if (eligible.length) {
      tooltip.explanationController?.open(
        { docId: state.currentDocId, targetLang: getTranslationOptions().targetLang },
        eligible,
        {
          delay: forceExplain || focus || state.figureOverlayTrigger === 'click' ? 0 : 500,
          cacheOnly: showCachedOnly,
          manual: manualOnly,
        },
      )
    } else {
      tooltip.explanationController?.close()
    }
  } else {
    tooltip.explanationController?.close()
  }
  positionFigurePreviewTooltip()
  if (focus) window.requestAnimationFrame(() => itemsEl.querySelector('.figure-preview-tooltip-item')?.focus())

  renderFigurePreviewImages(tooltip, targets, requestId)
}

function hideFigurePreviewTooltip() {
  if (figurePreviewHideTimer) { clearTimeout(figurePreviewHideTimer); figurePreviewHideTimer = null }
  if (figurePreviewTooltipEl) {
    abortFigurePreviewCrop(figurePreviewTooltipEl)
    figurePreviewTooltipEl.explanationController?.close()
    figurePreviewTooltipEl.classList.add('hidden')
    figurePreviewTooltipEl.previewRequestId = (figurePreviewTooltipEl.previewRequestId || 0) + 1
  }
  figurePreviewClickOpened = false
  figurePreviewBoxEl?.setAttribute('aria-expanded', 'false')
  figurePreviewBoxEl = null
}

function scheduleFigurePreviewTooltipHide() {
  if (figurePreviewIsResizing || figurePreviewClickOpened || figurePreviewTooltipEl?.contains(document.activeElement)) return
  figurePreviewTooltipEl?.explanationController?.pauseAuto()
  if (figurePreviewHideTimer) clearTimeout(figurePreviewHideTimer)
  figurePreviewHideTimer = setTimeout(hideFigurePreviewTooltip, 220)
}

document.addEventListener('scroll', event => {
  if (figurePreviewTooltipEl?.contains(event.target)) return
  clearHoveredEquationRegion()
  clearHoveredFigureRegion()
  if (figurePreviewTooltipEl && !figurePreviewTooltipEl.classList.contains('hidden')) hideFigurePreviewTooltip()
}, true)

document.addEventListener('pointerdown', event => {
  if (
    figurePreviewTooltipEl?.contains(event.target)
    || figurePreviewBoxEl?.contains(event.target)
    || event.target?.closest?.('.pdf-equation-explain-btn, .pdf-figure-explain-btn')
  ) return
  hideFigurePreviewTooltip()
})

function closeFigurePreview(el) {
  if (pinnedFigurePreviews.delete(el)) {
    abortFigurePreviewCrop(el)
    el.explanationController?.close()
    el.remove()
  } else {
    hideFigurePreviewTooltip()
  }
}

function clearFigurePreviews() {
  hideFigurePreviewTooltip()
  for (const el of pinnedFigurePreviews) {
    abortFigurePreviewCrop(el)
    el.explanationController?.close()
    el.remove()
  }
  pinnedFigurePreviews.clear()
}

function installFigurePreviewControls(el) {
  const lead = el.querySelector('.figure-preview-header-lead')
  const drag = el.querySelector('.figure-preview-drag')
  const jump = el.querySelector('.figure-preview-jump')
  const pin = el.querySelector('.figure-preview-pin')
  const collapse = el.querySelector('.figure-preview-collapse')
  el.querySelector('.figure-preview-close').addEventListener('click', () => closeFigurePreview(el))
  jump?.addEventListener('click', () => {
    const page = Number(jump.dataset.page)
    if (!Number.isFinite(page)) return
    if (!pinnedFigurePreviews.has(el)) hideFigurePreviewTooltip()
    window.__easypaperDocument?.rememberReference()
    scrollToPage(viewerScrollContainer, page)
  })
  pin.addEventListener('click', () => {
    if (figurePreviewHideTimer) { clearTimeout(figurePreviewHideTimer); figurePreviewHideTimer = null }
    if (pinnedFigurePreviews.delete(el)) {
      // Return this panel to the single transient preview slot.
      hideFigurePreviewTooltip()
      if (figurePreviewTooltipEl && figurePreviewTooltipEl !== el) {
        abortFigurePreviewCrop(figurePreviewTooltipEl)
        figurePreviewTooltipEl.explanationController?.close()
        focusModeController?.unregisterPreview(figurePreviewTooltipEl)
        figurePreviewTooltipEl.remove()
      }
      figurePreviewTooltipEl = el
      figurePreviewBoxEl = el.previewAnchor
      figurePreviewClickOpened = true
      el.classList.remove('pinned', 'collapsed')
      el.previewAnchor?.setAttribute('aria-expanded', 'true')
      pin.setAttribute('aria-pressed', 'false')
      pin.setAttribute('aria-label', t('viewer:figurePreview.pin'))
      pin.title = t('viewer:figurePreview.pin')
      collapse.classList.add('hidden')
      collapse.setAttribute('aria-expanded', 'true')
      collapse.setAttribute('aria-label', t('viewer:figurePreview.collapse'))
      collapse.title = t('viewer:figurePreview.collapse')
      collapse.innerHTML = icon('chevronUp', 14)
      drag.disabled = true
      focusModeController?.registerPreview(el, el.previewAnchor, hideFigurePreviewTooltip)
      pin.focus()
      return
    }
    focusModeController?.unregisterPreview(el)
    pinnedFigurePreviews.add(el)
    el.classList.add('pinned')
    el.previewAnchor?.setAttribute('aria-expanded', 'false')
    figurePreviewTooltipEl = null
    figurePreviewBoxEl = null
    figurePreviewClickOpened = false
    pin.setAttribute('aria-pressed', 'true')
    pin.setAttribute('aria-label', t('viewer:figurePreview.unpin'))
    pin.title = t('viewer:figurePreview.unpin')
    collapse.classList.remove('hidden')
    drag.disabled = false
    drag.focus()
  })
  collapse.addEventListener('click', () => {
    const collapsed = el.classList.toggle('collapsed')
    collapse.setAttribute('aria-expanded', String(!collapsed))
    const label = collapsed ? t('viewer:figurePreview.expand') : t('viewer:figurePreview.collapse')
    collapse.setAttribute('aria-label', label)
    collapse.title = label
    collapse.innerHTML = icon(collapsed ? 'chevronDown' : 'chevronUp', 14)
  })
  const move = (left, top) => {
    el.style.left = `${Math.max(8, Math.min(left, window.innerWidth - el.offsetWidth - 8))}px`
    el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - el.offsetHeight - 8))}px`
  }
  const dragSurface = lead || drag
  dragSurface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !pinnedFigurePreviews.has(el)) return
    event.preventDefault()
    const rect = el.getBoundingClientRect()
    const startX = event.clientX, startY = event.clientY
    dragSurface.setPointerCapture(event.pointerId)
    const onMove = event => move(rect.left + event.clientX - startX, rect.top + event.clientY - startY)
    const onEnd = () => {
      dragSurface.removeEventListener('pointermove', onMove)
      dragSurface.removeEventListener('lostpointercapture', onEnd)
    }
    dragSurface.addEventListener('pointermove', onMove)
    dragSurface.addEventListener('lostpointercapture', onEnd)
  })
  drag.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    const rect = el.getBoundingClientRect(), step = event.shiftKey ? 20 : 4
    move(rect.left + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
      rect.top + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0))
  })
}

// ── 인용 표기 호버 툴팁: 참고문헌 원문 + 외부 링크 찾기 + Google Scholar 검색 ──
let citationTooltipEl = null
let citationTooltipHideTimer = null
let citationTooltipDocId = null
let citationTooltipReferences = []
let citationTooltipBoxEl = null
let citationTooltipPinned = false

function getOrCreateCitationTooltip() {
  if (citationTooltipEl) return citationTooltipEl
  const el = document.createElement('div')
  el.className = 'citation-tooltip hidden'
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', t('viewer:a11y.citationTrigger', { references: '' }))
  el.innerHTML = `
    <div class="citation-card-header"><strong class="citation-card-title"></strong><button type="button" class="citation-card-close">${icon('x', 15, 'aria-hidden="true"')}</button></div>
    <div class="citation-tooltip-text"></div>
    <div class="citation-tooltip-analysis"></div>
    <div class="citation-tooltip-result hidden"></div>
    <div class="citation-tooltip-scholar-results hidden"></div>
    <div class="citation-tooltip-actions">
      <button type="button" class="citation-tooltip-action-btn citation-tooltip-rank-btn" hidden></button>
      <button type="button" class="citation-tooltip-action-btn citation-tooltip-resolve-btn"></button>
      <button type="button" class="citation-tooltip-action-btn citation-tooltip-scholar-btn"></button>
    </div>
  `
  document.body.appendChild(el)

  el.addEventListener('mouseenter', () => {
    if (citationTooltipHideTimer) { clearTimeout(citationTooltipHideTimer); citationTooltipHideTimer = null }
  })
  el.addEventListener('mouseleave', scheduleCitationTooltipHide)
  // Resolving a reference can resize/reposition this dialog under the pointer.
  // Once interacted with, keep it open until Escape, outside click or scroll.
  el.addEventListener('click', () => {
    citationTooltipPinned = true
    if (citationTooltipHideTimer) { clearTimeout(citationTooltipHideTimer); citationTooltipHideTimer = null }
  }, true)
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    const trigger = citationTooltipBoxEl
    hideCitationTooltip()
    trigger?.focus()
  })
  el.querySelector('.citation-card-close').addEventListener('click', () => {
    const trigger = citationTooltipBoxEl
    hideCitationTooltip()
    trigger?.focus()
  })
  el.querySelector('.citation-tooltip-rank-btn').addEventListener('click', () => { void referenceRankingController.run() })
  el.querySelector('.citation-tooltip-resolve-btn').addEventListener('click', (e) => {
    e.stopPropagation()
    resolveCitationTooltip()
  })
  el.querySelector('.citation-tooltip-scholar-btn').addEventListener('click', (e) => {
    e.stopPropagation()
    const searchableRefs = citationTooltipReferences
      .map(ref => ({ ...ref, title: extractCitationTitle(ref.text) }))
      .filter(ref => ref.title)
    if (searchableRefs.length <= 1) {
      if (searchableRefs.length) openExternalUrl(buildScholarSearchUrl(searchableRefs[0].text))
      return
    }

    const scholarResultsEl = el.querySelector('.citation-tooltip-scholar-results')
    scholarResultsEl.className = 'citation-tooltip-scholar-results'
    scholarResultsEl.innerHTML = searchableRefs.map(ref =>
      `<div class="citation-tooltip-result-item"><span class="citation-tooltip-multi-key">[${escapeHtml(ref.key)}]</span><a href="${escapeHtml(buildScholarSearchUrl(ref.text))}" target="_blank" rel="noopener">${icon('externalLink', 12, 'style="vertical-align:-2px;margin-right:4px;flex-shrink:0"')}<span>${escapeHtml(ref.title)}</span></a></div>`
    ).join('')
    positionCitationTooltip()
  })
  // resolveCitationTooltip()이 innerHTML로 채워 넣는 "원문 링크 찾기" 결과의
  // <a> 태그는 그때그때 새로 생기므로, 매번 리스너를 다는 대신 이 안정적인
  // 부모 요소에 위임해서 한 번만 등록한다.
  el.addEventListener('click', (e) => {
    const anchor = e.target.closest('a[href]')
    if (anchor && isTauriDesktop) {
      e.preventDefault()
      openExternalUrl(anchor.href)
    }
  })

  citationTooltipEl = el
  return el
}

function positionCitationTooltip() {
  if (!citationTooltipEl || !citationTooltipBoxEl) return
  const rect = citationTooltipBoxEl.getBoundingClientRect()
  const tw = citationTooltipEl.offsetWidth || 300
  const th = citationTooltipEl.offsetHeight || 100
  let left = rect.left + rect.width / 2 - tw / 2
  left = Math.max(8, Math.min(left, window.innerWidth - tw - 8))
  let top = rect.top - th - 10
  if (top < 8) top = rect.bottom + 10
  top = Math.max(8, Math.min(top, window.innerHeight - th - 8))
  citationTooltipEl.style.left = `${left}px`
  citationTooltipEl.style.top = `${top}px`
  focusModeController?.scheduleRender()
}

// refKeys가 여러 개면(예: "[66-69]" 범위 인용, "(A, 2020; B, 2019)" 나열)
// 각 항목을 "[키] 원문" 형태로 구분해 전부 보여준다.
function buildCitationTooltipHtml(refKeys, refMap) {
  if (refKeys.length === 1) return renderBoldText(refMap[refKeys[0]] || '')
  return refKeys
    .map(k => `<div class="citation-tooltip-multi-item"><span class="citation-tooltip-multi-key">[${escapeHtml(k)}]</span> ${renderBoldText(refMap[k] || '')}</div>`)
    .join('\n')
}

function renderCitationTooltipRanking() {
  if (!citationTooltipBoxEl) return
  renderReferenceCards(citationTooltipEl.querySelector('.citation-tooltip-analysis'), citationTooltipReferences.map(ref => ref.key),
    referenceRankingController.getState(), {
      t,
      targetLang: referenceRankingLanguage || getTranslationOptions().targetLang,
      runButton: citationTooltipEl.querySelector('.citation-tooltip-rank-btn'),
      onAnalyze: referenceRankingController.analyze, reposition: positionCitationTooltip,
    })
}

function showCitationTooltip(docId, refKeys, refMap, boxEl, { focus = false } = {}) {
  // 텍스트 드래그 선택 중에 마우스가 마커 박스 위를 스쳐 지나가도(mouseenter)
  // 미리보기가 뜨지 않도록 막는다 - 다른 호버 오버레이들과 동일한 가드.
  if (state.isSelectionDragging) return
  if (!prepareFocusPreview(boxEl)) { hideCitationTooltip(); return }
  if (citationTooltipHideTimer) { clearTimeout(citationTooltipHideTimer); citationTooltipHideTimer = null }
  if (citationTooltipBoxEl && citationTooltipBoxEl !== boxEl) citationTooltipBoxEl.setAttribute('aria-expanded', 'false')
  if (citationTooltipBoxEl !== boxEl) citationTooltipPinned = false
  if (state.figureOverlayTrigger === 'click') citationTooltipPinned = true
  citationTooltipDocId = docId
  citationTooltipReferences = refKeys.map(key => ({ key, text: refMap[key] || '' }))
  citationTooltipBoxEl = boxEl
  boxEl?.setAttribute('aria-expanded', 'true')

  const tooltip = getOrCreateCitationTooltip()
  focusModeController?.registerPreview(tooltip, boxEl, hideCitationTooltip)
  tooltip.querySelector('.citation-card-title').textContent = refKeys.length === 1
    ? extractCitationTitle(refMap[refKeys[0]] || '') || t('viewer:citationCard.title')
    : t('viewer:citationCard.title')
  tooltip.querySelector('.citation-card-close').setAttribute('aria-label', t('viewer:citationCard.close'))
  tooltip.querySelector('.citation-tooltip-text').innerHTML = buildCitationTooltipHtml(refKeys, refMap)
  const resultEl = tooltip.querySelector('.citation-tooltip-result')
  resultEl.className = 'citation-tooltip-result hidden'
  resultEl.innerHTML = ''
  const scholarResultsEl = tooltip.querySelector('.citation-tooltip-scholar-results')
  scholarResultsEl.className = 'citation-tooltip-scholar-results hidden'
  scholarResultsEl.innerHTML = ''
  const resolveBtn = tooltip.querySelector('.citation-tooltip-resolve-btn')
  resolveBtn.disabled = false
  setCitationAction(resolveBtn, 'search', t('viewer:referenceRanking.resolve'), t('viewer:citationTooltip.findSourceLink'))
  const scholarBtn = tooltip.querySelector('.citation-tooltip-scholar-btn')
  const scholarLabel = refKeys.length > 1 ? t('viewer:citationTooltip.searchScholarEach') : t('viewer:citationTooltip.searchScholar')
  setCitationAction(scholarBtn, 'graduationCap', 'Scholar', scholarLabel)
  const buildHoverRefEntries = () => {
    const rankedItems = referenceRankingController.getState().items || {}
    return citationTooltipReferences.map(ref => ({
      key: ref.key,
      text: ref.text,
      item: rankedItems[ref.key] || null,
      linkUrl: relatedReferenceLinks.get(ref.key)?.url || '',
    }))
  }
  ensureCitationTooltipCopyActions(tooltip.querySelector('.citation-tooltip-actions'), {
    t,
    onCopyBibtex: btn => copyReferencesCitation(buildHoverRefEntries(), 'bibtex', { showToast, button: btn }),
    onCopyCite: btn => copyReferencesCitation(buildHoverRefEntries(), 'cite', { showToast, button: btn }),
  })

  tooltip.classList.remove('hidden')
  tooltip.querySelector('.citation-tooltip-analysis').replaceChildren()
  renderCitationTooltipRanking()
  positionCitationTooltip()
  if (focus) window.requestAnimationFrame(() => tooltip.querySelector('.citation-tooltip-resolve-btn')?.focus())
}

function hideCitationTooltip() {
  citationTooltipPinned = false
  if (citationTooltipHideTimer) { clearTimeout(citationTooltipHideTimer); citationTooltipHideTimer = null }
  if (citationTooltipEl) citationTooltipEl.classList.add('hidden')
  citationTooltipBoxEl?.setAttribute('aria-expanded', 'false')
  citationTooltipBoxEl = null
}

function scheduleCitationTooltipHide() {
  if (citationTooltipPinned || citationTooltipEl?.contains(document.activeElement)) return
  if (citationTooltipHideTimer) clearTimeout(citationTooltipHideTimer)
  citationTooltipHideTimer = setTimeout(hideCitationTooltip, 220)
}

async function resolveCitationTooltip() {
  if (!citationTooltipEl || !citationTooltipDocId || !citationTooltipReferences.length) return
  const resolveBtn = citationTooltipEl.querySelector('.citation-tooltip-resolve-btn')
  const resultEl = citationTooltipEl.querySelector('.citation-tooltip-result')
  if (resolveBtn.disabled) return

  const requestedDocId = citationTooltipDocId
  const requestedRefs = citationTooltipReferences.map(ref => ({ ...ref }))
  const isCurrentRequest = () => citationTooltipDocId === requestedDocId &&
    citationTooltipReferences.map(ref => ref.key).join('\u0000') === requestedRefs.map(ref => ref.key).join('\u0000')

  resolveBtn.disabled = true
  setCitationAction(resolveBtn, 'refreshCw', t('viewer:referenceRanking.resolving'), t('viewer:citationTooltip.findSourceLink'), 'class="spin"')

  try {
    const results = await Promise.all(requestedRefs.map(async ref => {
      try {
        return { ...ref, result: await resolveLibraryReference(requestedDocId, ref.key) }
      } catch (error) {
        console.warn(`Failed to resolve reference [${ref.key}]:`, error)
        return { ...ref, result: null, error: true }
      }
    }))

    if (!isCurrentRequest()) return

    const successes = results.filter(item => item.result && item.result.url)
    if (requestedRefs.length === 1 && successes.length) {
      const result = successes[0].result
      resultEl.className = 'citation-tooltip-result'
      const label = result.title ? `${result.title}${result.year ? ` (${result.year})` : ''}` : result.url
      resultEl.innerHTML = `<a href="${escapeHtml(result.url)}" target="_blank" rel="noopener">${icon('externalLink', 12, 'style="vertical-align:-2px;margin-right:4px;flex-shrink:0"')}<span>${escapeHtml(label)}</span></a>`
    } else if (requestedRefs.length > 1) {
      resultEl.className = `citation-tooltip-result${successes.length ? '' : ' citation-tooltip-result-empty'}`
      resultEl.innerHTML = results.map(({ key, result, error }) => {
        if (result && result.url) {
          const label = result.title ? `${result.title}${result.year ? ` (${result.year})` : ''}` : result.url
          return `<div class="citation-tooltip-result-item"><span class="citation-tooltip-multi-key">[${escapeHtml(key)}]</span><a href="${escapeHtml(result.url)}" target="_blank" rel="noopener">${icon('externalLink', 12, 'style="vertical-align:-2px;margin-right:4px;flex-shrink:0"')}<span>${escapeHtml(label)}</span></a></div>`
        }
        const message = error ? t('viewer:citationTooltip.lookupError') : t('viewer:citationTooltip.sourceNotFound')
        return `<div class="citation-tooltip-result-item citation-tooltip-result-empty"><span class="citation-tooltip-multi-key">[${escapeHtml(key)}]</span><span>${escapeHtml(message)}</span></div>`
      }).join('')
    } else {
      resultEl.className = 'citation-tooltip-result citation-tooltip-result-empty'
      resultEl.textContent = t('viewer:citationTooltip.sourceNotFoundTryScholar')
    }
  } catch (e) {
    console.warn('Failed to resolve references:', e)
    resultEl.className = 'citation-tooltip-result citation-tooltip-result-empty'
    resultEl.textContent = t('viewer:citationTooltip.lookupError')
  } finally {
    if (!isCurrentRequest()) return
    resolveBtn.disabled = false
    setCitationAction(resolveBtn, 'search', t('viewer:referenceRanking.resolve'), t('viewer:citationTooltip.findSourceLink'))
    positionCitationTooltip()
  }
}

// PDF 스크롤 중에는 인용 박스와 툴팁의 상대 위치가 계속 바뀌므로, 스크롤이
// 시작되면 곧바로 닫는다(매 스크롤 이벤트마다 재계산하는 것보다 훨씬 가볍다).
document.addEventListener('scroll', (event) => {
  // 참고문헌이 많아 툴팁 자체를 스크롤한 경우에는 열린 상태를 유지한다.
  if (citationTooltipEl && event.target && citationTooltipEl.contains(event.target)) return
  if (citationTooltipEl && !citationTooltipEl.classList.contains('hidden')) hideCitationTooltip()
}, true)

// 툴팁/인용 표기 바깥을 클릭하면 닫는다 - 호버가 없는 터치 기기에서 닫는
// 유일한 방법이라 필요하다.
document.addEventListener('click', (e) => {
  if (!citationTooltipEl || citationTooltipEl.classList.contains('hidden')) return
  // The path, not contains(): a pressed button may already be replaced by the state it started.
  if (e.composedPath().includes(citationTooltipEl)) return
  if (citationTooltipBoxEl && citationTooltipBoxEl.contains(e.target)) return
  hideCitationTooltip()
})

// ── Document tools card (notes / annotations); questions live in the shell AI panel ──
function toggleChatSidebar() {
  if (!state.sessionId) {
    showToast(documentUiCopy('논문을 먼저 업로드하거나 선택해주세요.', state.currentDocumentMode), 'error')
    return
  }
  const isHidden = chatSidebar.classList.toggle('hidden')
  if (chatResizer) chatResizer.classList.toggle('hidden', isHidden)
  chatToggleBtn.classList.toggle('active', !isHidden)
  if (isHidden) chatToggleBtn.focus()
}

function formatChatHtml(text, totalPages = state.totalPages, verification = null) {
  return formatChatMarkup(text, { totalPages, verification })
}

// 같은 브라우저에 보관한 인용 이미지를 먼저 쓰고, 없으면 서버에 저장된 사본을 요청한다.
function chatQuoteImageSource(sessionId) {
  return quoteId => getChatQuoteImage(sessionId, quoteId)
    || (sessionId ? `/api/library/${encodeURIComponent(sessionId)}/chat-image/${encodeURIComponent(quoteId)}` : null)
}

// 인용 이미지를 로컬/서버 어디서도 복원하지 못했을 때(<img onerror>에서 호출)
// 기존과 동일한 텍스트 placeholder로 자연스럽게 대체한다.
window.__quoteImgFallback = function(imgEl, pageInfoText) {
  const span = document.createElement('span')
  span.className = 'quote-body'
  span.style.fontSize = '11px'
  span.style.opacity = '0.85'
  span.innerHTML = `${icon('image', 12, 'style="vertical-align:-2px;margin-right:2px"')}${escapeHtml(pageInfoText)}`
  imgEl.replaceWith(span)
}

// A [p.N] citation in the shell AI panel opens its passage here.
function openEvidenceInViewer(citation) {
  const page = Number(citation.dataset.pageCitation)
  if (!Number.isInteger(page) || page < 1 || page > state.totalPages) return
  window.__easypaperDocument?.rememberReference()
  const sourceButton = viewerScrollContainer.querySelector('.compact-reading-switch [data-side=source]')
  if (sourceButton?.offsetWidth) sourceButton.click()
  const quote = citation.dataset.evidenceQuote
  const occurrence = Number(citation.dataset.evidenceOccurrence || 1)
  if (quote) locateTermInPdf(page, quote, occurrence, citation)
  else {
    clearLocatedPassage()
    scrollToPage(viewerScrollContainer, page)
  }
}

function initChatListeners() {
  // 도구 패널의 실측 폭을 --chat-sidebar-offset으로 반영해, 우측 하단
  // floating-scroll-nav가 패널과 겹치지 않고 뷰어 쪽으로 비켜서게 한다.
  if (chatSidebar) {
    new ResizeObserver(entries => {
      document.documentElement.style.setProperty('--chat-sidebar-offset', `${entries[0].contentRect.width}px`)
    }).observe(chatSidebar)
  }

  if (chatToggleBtn) {
    chatToggleBtn.addEventListener('click', toggleChatSidebar)
  }

  if (chatCloseBtn) {
    chatCloseBtn.addEventListener('click', toggleChatSidebar)
  }
  chatSidebar?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    if (!chatSidebar.classList.contains("hidden")) toggleChatSidebar()
  })


  const CHAT_DEFAULT_WIDTH = isDocumentRuntime ? 360 : 390
  const chatMaxWidth = () => Math.round(Math.min(isDocumentRuntime ? 480 : 800, window.innerWidth * 0.8))
  const applyChatWidth = (requestedWidth, { persist = false, announce = false } = {}) => {
    const width = Math.round(Math.max(isDocumentRuntime ? 300 : 280, Math.min(chatMaxWidth(), requestedWidth)))
    chatSidebar.style.width = `${width}px`
    chatResizer.setAttribute('aria-valuemax', String(chatMaxWidth()))
    chatResizer.setAttribute('aria-valuenow', String(width))
    if (persist) localStorage.setItem('easypaper_chat_sidebar_width', String(width))
    if (announce) announceA11y(t('viewer:a11y.panelWidth', { width }))
    return width
  }

  const savedWidth = Number(localStorage.getItem('easypaper_chat_sidebar_width'))
  if (chatResizer && chatSidebar) {
    applyChatWidth(Number.isFinite(savedWidth) && savedWidth > 0 ? savedWidth : CHAT_DEFAULT_WIDTH)
    let isDragging = false
    chatResizer.addEventListener('mousedown', (e) => {
      e.preventDefault()
      isDragging = true
      chatResizer.classList.add('dragging')
      chatSidebar.classList.add('resizing')
      if (floatingScrollNav) floatingScrollNav.classList.add('resizing')
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    })
    document.addEventListener('mousemove', (e) => {
      if (isDragging) applyChatWidth(window.innerWidth - e.clientX)
    })
    document.addEventListener('mouseup', () => {
      if (!isDragging) return
      isDragging = false
      chatResizer.classList.remove('dragging')
      chatSidebar.classList.remove('resizing')
      if (floatingScrollNav) floatingScrollNav.classList.remove('resizing')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      applyChatWidth(chatSidebar.offsetWidth, { persist: true })
    })
    chatResizer.addEventListener('keydown', (event) => {
      if (event.key === 'Home') {
        event.preventDefault(); applyChatWidth(CHAT_DEFAULT_WIDTH, { persist: true, announce: true }); return
      }
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      const step = event.shiftKey ? 40 : 10
      const direction = event.key === 'ArrowLeft' ? 1 : -1
      applyChatWidth(Number(chatResizer.getAttribute('aria-valuenow')) + direction * step, { persist: true, announce: true })
    })
  }

  // 지식 그래프 상세 패널 리사이저
  const GRAPH_DEFAULT_WIDTH = 260
  const graphMaxWidth = () => {
    const rowWidth = libraryGraphRow.getBoundingClientRect().width || 1028
    return Math.max(220, Math.round(Math.min(720, rowWidth * 0.7)))
  }
  const applyGraphWidth = (requestedWidth, { persist = false, announce = false } = {}) => {
    const width = Math.round(Math.max(220, Math.min(graphMaxWidth(), requestedWidth)))
    libraryGraphDetailPanel.style.width = `${width}px`
    libraryGraphResizer.setAttribute('aria-valuemax', String(graphMaxWidth()))
    libraryGraphResizer.setAttribute('aria-valuenow', String(width))
    if (persist) localStorage.setItem('easypaper_graph_detail_panel_width', String(width))
    if (announce) announceA11y(t('viewer:a11y.panelWidth', { width }))
    return width
  }
  const savedGraphPanelWidth = Number(localStorage.getItem('easypaper_graph_detail_panel_width'))
  if (libraryGraphResizer && libraryGraphDetailPanel && libraryGraphRow) {
    applyGraphWidth(Number.isFinite(savedGraphPanelWidth) && savedGraphPanelWidth > 0 ? savedGraphPanelWidth : GRAPH_DEFAULT_WIDTH)
    let isDraggingGraphPanel = false
    libraryGraphResizer.addEventListener('mousedown', (e) => {
      e.preventDefault()
      isDraggingGraphPanel = true
      libraryGraphResizer.classList.add('dragging')
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    })
    document.addEventListener('mousemove', (e) => {
      if (!isDraggingGraphPanel) return
      applyGraphWidth(libraryGraphRow.getBoundingClientRect().right - e.clientX)
    })
    document.addEventListener('mouseup', () => {
      if (!isDraggingGraphPanel) return
      isDraggingGraphPanel = false
      libraryGraphResizer.classList.remove('dragging')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      applyGraphWidth(libraryGraphDetailPanel.offsetWidth, { persist: true })
    })
    libraryGraphResizer.addEventListener('keydown', (event) => {
      if (event.key === 'Home') {
        event.preventDefault(); applyGraphWidth(GRAPH_DEFAULT_WIDTH, { persist: true, announce: true }); return
      }
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      const step = event.shiftKey ? 40 : 10
      const direction = event.key === 'ArrowLeft' ? 1 : -1
      applyGraphWidth(Number(libraryGraphResizer.getAttribute('aria-valuenow')) + direction * step, { persist: true, announce: true })
    })
  }
}

// AI Chat Sidebar 리스너 초기화 실행
initChatListeners()

// Inline "Ask AI" entry points quote into the shell AI panel when this reader runs in a tab.
const shellAiPanel = () => window.parent?.__easypaperAiPanel || null
const aiPanelTarget = () => ({ kind: 'document', id: state.sessionId, label: state.title || state.filename })

function askAIAssistant(text, { sourcePage = null, charStart = null, charEnd = null } = {}) {
  if (!state.sessionId) return showToast(documentUiCopy('논문을 먼저 업로드하거나 선택해주세요.', state.currentDocumentMode), 'error')
  return shellAiPanel()?.open({ target: aiPanelTarget(), quote: {
    text,
    sourcePage: Number.isInteger(sourcePage) && sourcePage > 0 ? sourcePage : null,
    charStart: Number.isInteger(charStart) ? charStart : null,
    charEnd: Number.isInteger(charEnd) ? charEnd : null,
  } })
}

function askAIAssistantImage(base64Img, pageNum) {
  if (!state.sessionId) return showToast(documentUiCopy('논문을 먼저 업로드하거나 선택해주세요.', state.currentDocumentMode), 'error')
  return shellAiPanel()?.open({ target: aiPanelTarget(), quote: { image: base64Img, page: pageNum } })
}

// Quote the selection, then ask a canned prompt: appended to a draft, sent when there is none.
async function askAiWithPrompt(quote, prompt) {
  const panel = shellAiPanel()
  if (!panel || panel.busy() || !state.sessionId) return
  const draft = panel.draft()
  await quote()
  await panel.open({ target: aiPanelTarget(), question: draft ? `${draft}\n${prompt}` : prompt, send: !draft })
}

if (viewerScrollContainer) {
  viewerScrollContainer.addEventListener('scroll', hideSelectionMenu);
}

window.addEventListener('resize', hideSelectionMenu);

// ── 스크롤 방향에 따른 상단 툴바 자동 숨김/표시 ─────────
// 설정에서 켜져 있을 때만: 아래로 스크롤하면 툴바를 위로 슬라이드시켜 숨기고,
// 위로 스크롤하면 다시 보여준다. 맨 위 근처(툴바 높이 이내)에서는 방향과
// 무관하게 항상 보이게 해, 페이지 맨 위로 돌아왔는데 툴바가 없는 어색한
// 상태를 방지한다.
function setToolbarHidden(hidden) {
  if (viewerTopbar) viewerTopbar.classList.toggle('toolbar-hidden', hidden)
  // body에도 반영해 .panels/.outline-sidebar 등이 툴바가 비운 공간만큼
  // CSS만으로 확장/축소되도록 한다 (아래 style.css의 body.toolbar-hidden 규칙 참고).
  document.body.classList.toggle('toolbar-hidden', hidden)
}

if (viewerScrollContainer && viewerTopbar) {
  let lastToolbarScrollTop = viewerScrollContainer.scrollTop
  const TOOLBAR_HIDE_THRESHOLD = 8   // 이보다 작은 이동은 잔떨림으로 보고 무시
  const TOOLBAR_TOP_ZONE = 64        // 이 안쪽이면 방향과 무관하게 항상 표시

  viewerScrollContainer.addEventListener('scroll', () => {
    if (!state.toolbarAutoHide) return

    const currentScrollTop = viewerScrollContainer.scrollTop
    const delta = currentScrollTop - lastToolbarScrollTop

    if (currentScrollTop <= TOOLBAR_TOP_ZONE) {
      setToolbarHidden(false)
      lastToolbarScrollTop = currentScrollTop
    } else if (delta > TOOLBAR_HIDE_THRESHOLD) {
      setToolbarHidden(true)
      lastToolbarScrollTop = currentScrollTop
    } else if (delta < -TOOLBAR_HIDE_THRESHOLD) {
      setToolbarHidden(false)
      lastToolbarScrollTop = currentScrollTop
    }
  })
}

// 문장 중간에 섞여 있는 짧은 인라인 수식 조각인지 휴리스틱으로 판단.
// findDisplayEquationsFromVTM은 줄 전체가 수식인 "독립 수식 줄"만 찾아내므로,
// "The extracted representation Fenc(Φmodal(...)) will..." 처럼 영문 산문 문장
// 한가운데에 끼어 있는 짧은 수식 조각은 isEquation으로 표시되지 않는다. 선택된
// 조각 자체가 그리스 문자/수학 기호 위주이고 영단어가 거의 없으면 수식으로 간주한다.
function looksLikeEquationFragment(text) {
  const t = text.trim();
  if (!t || t.length >= 100) return false;
  // 앞뒤가 모두 글자인 하이픈(영어 복합어 하이픈, 예: "state-of-the-art")은
  // 수학 기호로 치지 않는다 - findDisplayEquationsFromVTM과 동일한 이유.
  const hasMathSymbol = /[=<>+−⋅Ͱ-Ͽ∀-⋿*/×÷_\^\\]/.test(t)
    || /(?<![a-zA-Z])-(?![a-zA-Z])/.test(t);
  if (!hasMathSymbol) return false;
  const words = t.split(/\s+/);
  const engWordCount = words.filter(w => {
    const c = w.replace(/[^a-zA-Z]/g, '');
    return c.length >= 3 && !w.startsWith('\\');
  }).length;
  return engWordCount <= 2;
}

// 유니코드 수식 텍스트를 LaTeX 문법으로 변환하는 휴리스틱 헬퍼 함수
function convertRawTextToLatex(text, inline = false) {
  let clean = text.trim();

  // 그리스 문자 및 수학 기호 매핑
  const replacements = {
    'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\epsilon',
    'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta', 'ι': '\\iota', 'κ': '\\kappa',
    'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi', 'ο': 'o', 'π': '\\pi',
    'ρ': '\\rho', 'σ': '\\sigma', 'τ': '\\tau', 'υ': '\\upsilon', 'φ': '\\phi',
    'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
    'Α': 'A', 'Β': 'B', 'Γ': '\\Gamma', 'Δ': '\\Delta', 'Ε': 'E', 'Ζ': 'Z',
    'Η': 'H', 'Θ': '\\Theta', 'Ι': 'I', 'Κ': 'K', 'Λ': '\\Lambda', 'Μ': 'M',
    'Ν': 'N', 'Ξ': '\\Xi', 'Ο': 'O', 'Π': '\\Pi', 'Ρ': 'P', 'Σ': '\\Sigma',
    'Τ': 'T', 'Υ': '\\Upsilon', 'Φ': '\\Phi', 'Χ': 'X', 'Ψ': '\\Psi', 'Ω': '\\Omega',
    '−': '-', '–': '-', '—': '-',
    '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp',
    '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx',
    '≡': '\\equiv', '∝': '\\propto', '∞': '\\infty',
    '∈': '\\in', '∉': '\\notin', '⊂': '\\subset', '⊃': '\\supset',
    '⊆': '\\subseteq', '⊇': '\\supseteq', '∩': '\\cap', '∪': '\\cup',
    '∀': '\\forall', '∃': '\\exists', '∇': '\\nabla', '∂': '\\partial',
    '||': '\\parallel', '‖': '\\parallel'
  };

  for (const [key, value] of Object.entries(replacements)) {
    clean = clean.split(key).join(value);
  }

  // 다중 문자 수학 함수/상수 치환
  clean = clean.replace(/\bDKL\b/g, 'D_{\\text{KL}}');
  clean = clean.replace(/\bDKL\(/g, 'D_{\\text{KL}}(');
  clean = clean.replace(/\bEq\b/g, '\\mathbb{E}_q');
  clean = clean.replace(/\bEp\b/g, '\\mathbb{E}_p');
  clean = clean.replace(/\bE_([a-zA-Z\\]+)/g, '\\mathbb{E}_{$1}');
  clean = clean.replace(/\blog\b/g, '\\log');
  clean = clean.replace(/\bsin\b/g, '\\sin');
  clean = clean.replace(/\bcos\b/g, '\\cos');
  clean = clean.replace(/\btan\b/g, '\\tan');
  clean = clean.replace(/\bexp\b/g, '\\exp');

  // 아래첨자 자동 교정 (예: p\theta -> p_\theta)
  clean = clean.replace(/([a-zA-Z])(\\theta|\\phi|\\mu|\\sigma|\\alpha|\\beta|\\lambda)/g, '$1_$2');

  return inline ? `$ ${clean} $` : `$$ ${clean} $$`;
}

// ── LaTeX 스마트 클립보드 인터셉터 ────────────────────────────────────────
// VirtualTextMap 기반으로 선택 영역을 문장 범위로 역산하고,
// 수식 부분은 LaTeX($...$ / $$...$$)로 변환하여 클립보드에 쓰는 방식.
// 기존 .pdf-sentence DOM 분할에 의존하지 않습니다.

// 선택 영역과 텍스트 노드가 화면상 기하학적으로 겹치는지 감지.
// range.intersectsNode()는 DOM 트리 순서를 기준으로 판단하는데, 수식은 첨자·분수·
// 적분 기호 등이 PDF 콘텐츠 스트림 순서상 시각적 순서와 다르게 기록되는 경우가 흔해서
// DOM 순서 기반 판정은 선택 범위 밖의 노드까지 끌어들이거나(과다 포함) 반대로
// 선택 범위 안의 노드를 누락시킬 수 있다. 대신 실제 렌더링된 사각형끼리의 겹침으로 판단한다.
// 단순 "겹침"(rectsOverlap)은 줄간격이 촘촘한 학술 논문에서 바로 아래/위 줄의
// 사각형과 경계선이 살짝 스치기만 해도 참으로 판정되어 인접 줄의 텍스트까지
// 끌려 들어온다. 대신 노드 사각형의 중심점이 선택 사각형 "안"에 실제로 들어있는지로
// 판단하면 애매하게 스치는 인접 줄은 배제되고 실제로 선택된 줄만 남는다.
function rectContainsPoint(r, x, y) {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function getNodeClientRect(node) {
  try {
    const r = document.createRange();
    r.selectNode(node);
    const rects = r.getClientRects();
    return rects.length > 0 ? rects[0] : r.getBoundingClientRect();
  } catch (e) {
    return null;
  }
}

document.addEventListener('copy', (e) => {
  try {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    let startEl = range.startContainer;
    if (startEl.nodeType === 3) startEl = startEl.parentElement;
    if (!startEl) return;

    // PDF textLayer 내 복사인지 확인
    const textLayer = startEl.closest('.textLayer');
    if (!textLayer) return;

    const pageWrapper = startEl.closest('.pdf-page-wrapper');
    if (!pageWrapper) return;
    const pageNum = parseInt(pageWrapper.dataset.page, 10);
    if (isNaN(pageNum)) return;

    const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
    const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum];

    // VirtualTextMap 없이는 기본 텍스트 복사로 폴백 (브라우저 기본 동작 허용)
    if (!vtm || !sentenceRanges) return;

    // 1. 선택된 텍스트의 charStart/charEnd 계산 (nodeRanges 기반, 화면 좌표 겹침으로 판정)
    let selRects = Array.from(range.getClientRects()).filter(r => r.width > 0 || r.height > 0);
    if (selRects.length === 0) {
      const bounding = range.getBoundingClientRect();
      if (bounding.width > 0 || bounding.height > 0) selRects = [bounding];
    }
    if (selRects.length === 0) return;

    let selCharStart = Infinity, selCharEnd = 0;
    for (const nr of vtm.nodeRanges) {
      // 선택의 시작/끝 컨테이너는 브라우저가 이미 정확한 오프셋을 알려주므로 항상 포함한다.
      // PDF.js는 일반 본문을 한 줄 전체를 하나의 텍스트 노드로 렌더링하는 경우가 많아,
      // 그 줄의 일부만 드래그해도 노드 자체의 중심점은 선택 영역 바깥에 있을 수 있기
      // 때문에(노드 전체 폭 > 실제 선택 폭), 기하학적 필터를 시작/끝 노드에는 적용하지 않는다.
      const isBoundaryNode = nr.node === range.startContainer || nr.node === range.endContainer;
      if (!isBoundaryNode) {
        const nodeRect = getNodeClientRect(nr.node);
        if (!nodeRect || (nodeRect.width === 0 && nodeRect.height === 0)) continue;
        const cx = (nodeRect.left + nodeRect.right) / 2;
        const cy = (nodeRect.top + nodeRect.bottom) / 2;
        if (!selRects.some(r => rectContainsPoint(r, cx, cy))) continue;
      }

      const nodeStart = nr.node === range.startContainer ? range.startOffset : 0;
      const nodeEnd   = nr.node === range.endContainer   ? range.endOffset   : nr.node.length;
      const absStart  = nr.start + nodeStart;
      const absEnd    = nr.start + nodeEnd;
      if (absStart < selCharStart) selCharStart = absStart;
      if (absEnd   > selCharEnd)   selCharEnd   = absEnd;
    }
    if (selCharStart === Infinity || selCharEnd <= selCharStart) return;

    // 2. 선택 범위에 걸치는 sentenceRanges 수집
    const overlappingSentences = sentenceRanges.filter(r =>
      r.charStart < selCharEnd && r.charEnd > selCharStart
    );
    if (overlappingSentences.length === 0) return;

    // 3. 각 sentenceRange에 대해 선택된 텍스트 조각을 추출하고 수식 변환 적용
    // alignSentencesToText의 정렬 결과가 드물게 서로 겹치는 범위를 만들어낼 수 있는데
    // (예: 전역 검색 폴백이 이미 다른 문장이 차지한 구간보다 앞쪽에서 매칭되는 경우),
    // 그대로 두면 겹치는 부분의 텍스트가 두 번 복사된다. 겹치는 후보 중에서는 더
    // 넓은(구체적인) 범위를 우선 채택한다 - 폭이 1~2자뿐인 잔여 조각이 먼저 선택되어
    // 실제로 맞는 넓은 범위를 밀어내는 것을 방지하기 위함이다. 채택된 범위만 다시
    // 위치 순으로 정렬해 읽는 순서대로 이어붙인다.
    const candidates = overlappingSentences
      .flatMap(r => (r.sourceMapping ? r.charParts || [] : [{ start: r.charStart, end: r.charEnd }])
        .map(part => ({ r, partStart: Math.max(part.start, selCharStart), partEnd: Math.min(part.end, selCharEnd) })))
      .filter(c => c.partStart < c.partEnd)
      .sort((a, b) => (b.partEnd - b.partStart) - (a.partEnd - a.partStart));

    const kept = [];
    for (const c of candidates) {
      if (kept.some(k => c.partStart < k.partEnd && c.partEnd > k.partStart)) continue;
      kept.push(c);
    }
    kept.sort((a, b) => a.partStart - b.partStart);

    const parts = [];
    for (const { r, partStart, partEnd } of kept) {
      let text = vtm.fullText.substring(partStart, partEnd);

      if (r.isEquation) {
        // 수식: latexData 사용 또는 convertRawTextToLatex 폴백
        let latex = r.latexData || convertRawTextToLatex(text);

        // 수식 전체가 선택되었는지 여부에 따라 인라인/블록 구분
        const isFullEquation = (partStart <= r.charStart + 2 && partEnd >= r.charEnd - 2);
        if (isFullEquation) {
          // 전체 수식: 이미 $$...$$ 또는 $...$가 있으면 그대로, 없으면 $$ 감싸기
          if (!latex.startsWith('$')) latex = `$$\n${latex.trim()}\n$$`;
          parts.push('\n\n' + latex + '\n\n');
        } else {
          // 부분 수식: inline $...$ 포맷
          if (!latex.startsWith('$')) latex = `$ ${latex.trim()} $`;
          parts.push(' ' + latex + ' ');
        }
      } else if (looksLikeEquationFragment(text)) {
        // 산문 문장 중간에 섞인 짧은 인라인 수식 조각 (독립 수식 줄 감지에는 걸리지 않음)
        parts.push(' ' + convertRawTextToLatex(text, true) + ' ');
      } else {
        // 일반 텍스트: 그대로 사용
        parts.push(text);
      }
    }

    const result = parts.join('').trim();
    if (!result) return;

    e.clipboardData.setData('text/plain', result);
    e.preventDefault();
  } catch (err) {
    console.warn("Copy intercept failed:", err);
  }
});

document.addEventListener('mousedown', (e) => {
  if (e.target.closest('.pdf-equation-explain-btn, .pdf-figure-explain-btn')) return;
  state.isSelectionDragging = true;
  if (viewerScrollContainer) {
    viewerScrollContainer.classList.add('selection-dragging');
  }
  state.hoverSelectedPdfElements = null;
  state.hoverSelectedPageNum = null;
  state.hoverSelectedSentenceIdx = null;
  state.hoverSelectedRange = null
  if (sentenceHoverTimer) {
    clearTimeout(sentenceHoverTimer);
    sentenceHoverTimer = null;
  }
  if (e.target.closest(".pdf-figure-overlay")) return;
  if (e.target.closest(".textLayer")) {
    hideAnnHoverTooltip()
    viewerScrollContainer?.querySelectorAll(".pdf-highlight-overlay").forEach(overlay => {
      clearOverlayBoxes(overlay, "sentence-hover-box", "sentence-equation-box")
    })
    hideSelectionMenu()
  }
  if (selectionMenu && !selectionMenu.contains(e.target)) {
    setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        hideSelectionMenu();
      }
    }, 20);
  }
});

document.addEventListener('mouseup', () => {
  state.isSelectionDragging = false;
});


// ── Google Drive 스타일 업로드 팝업 제어 ──────────────────
if (uploadPopupMinimize) {
  uploadPopupMinimize.addEventListener('click', () => {
    const isMinimized = uploadPopup.classList.toggle('minimized')
    uploadPopupMinimize.setAttribute('aria-expanded', String(!isMinimized))
  })
}

if (uploadPopupClose) {
  uploadPopupClose.addEventListener('click', () => {
    uploadPopup.classList.add('hidden')
  })
}

// ── PDF-번역본 문장 1대1 매칭 및 하이라이트 ────────────────
// 문장 세그멘테이션(span 태그 생성)을 제거하고 순수 텍스트 노드로 원복합니다.
function clearSegmentation(container, className) {
  if (!container) return;
  container.querySelectorAll(`.${className}`).forEach(span => {
    if (span.classList.contains('katex-display-wrap') || span.classList.contains('katex-inline-wrap') || span.classList.contains('math-pending') || span.classList.contains('math-error')) {
      span.classList.remove(className);
      delete span.dataset.page;
      delete span.dataset.sentenceIdx;
      span.style.cursor = '';
    } else {
      const textNode = document.createTextNode(span.textContent);
      span.replaceWith(textNode);
    }
  });
  container.normalize();
  delete container.dataset.segmented;
}

function segmentElementIntoSentences(container, pageNum, className) {
  if (!container) return;

  // 이미 세그멘테이션이 적용되어 있다면 기존 세그멘테이션 원복 후 재수행
  if (container.dataset.segmented === 'true') {
    clearSegmentation(container, className);
  }

  if (className === 'pdf-sentence') {
    segmentPdfElements(container, pageNum);
  } else {
    segmentTransElements(container, pageNum);
  }
}



// alignSentencesToText는 ./sentenceAlignment.js 모듈에서 가져옵니다.


// ── PDF 텍스트 레이어 비파괴 가상 오버레이 기반 문장 매핑 시스템 ───────────────
//
// 설계 원칙:
//  1. Non-Invasive: PDF.js가 생성한 .textLayer 내의 <span>을 절대 쪼개거나 감싸지 않음
//  2. Virtual Coordinate Overlay: 하이라이트는 별도 .pdf-highlight-overlay div에 드로잉
//  3. Native Selection 보존: 브라우저 기본 텍스트 드래그/선택 완전 보존
//
// buildVirtualTextMap: textLayer 내부 스팬을 읽어 가상 텍스트 인덱스 맵 구성 (DOM 비수정)
function buildVirtualTextMap(container, pageNum) {
  const allElements = Array.from(container.querySelectorAll('span:not(.markedContent)')).filter(el => !el.querySelector('span'));
  if (allElements.length === 0) return null;

  // Overlay coordinates are local CSS pixels; client rects already include UI zoom.
  const coordinates = pageCoordinates(container.closest('.pdf-page-inner') || container);
  const pageWidth = coordinates.width || 600;

  // 줄 번호 필터링 + 노드 메타데이터 수집
  const spans = [];
  const lineNumbers = [];
  allElements.forEach(el => {
    const text = el.textContent.trim();
    // 텍스트가 없는(공백뿐이거나 빈) 요소는 건너뛴다. PDF.js가 줄마다 끼워 넣는
    // 빈 마커/공백 전용 스팬은 어차피 fullText에 아무 글자도 보태지 않는데,
    // getBoundingClientRect()가 0,0 같은 퇴화된 좌표를 반환하는 경우가 있어
    // 그대로 두면 줄 안의 최대 간격(gap) 계산이 이 가짜 좌표에 낚여 엉뚱한
    // 위치를 거터로 오판하게 만든다(실측: 실제 텍스트는 left=88부터 시작하는데
    // 빈 스팬이 left=0에 끼어들어 "0~88" 사이를 간격으로 오인).
    if (!text) return;
    const rect = coordinates.rectToLocal(el.getBoundingClientRect());
    const leftVal = rect.left;
    const topVal = rect.top;
    const style = getComputedStyle(el);
    const minFontSize = parseFloat(style.getPropertyValue('--min-font-size')) || 1;
    const fsVal = parseFloat(style.fontSize) / minFontSize || 10;
    const ratio     = leftVal / pageWidth;

    // 줄 번호: 3~4자리 숫자, 좌측 마진 8% 이내
    if (ratio < 0.08 && /^\d{3,4}$/.test(text)) {
      lineNumbers.push(el);
      return;
    }

    spans.push({ el, left: leftVal, top: topVal, width: rect.width, height: rect.height, fontSize: fsVal, isLineNumber: false });
  });

  // Finish geometry reads before changing any connected span's styles.
  for (const el of lineNumbers) {
    el.style.userSelect = 'none';
    el.style.webkitUserSelect = 'none';
    el.style.pointerEvents = 'none';
    el.classList.add('pdf-line-number-noise');
  }

  if (spans.length === 0) return null;

  // spans는 pdf.js가 만든 DOM 순서(=PDF 콘텐츠 스트림 순서) 그대로 담겨 있다. 2단
  // 논문이라도 LaTeX 등 조판 엔진은 왼쪽 컬럼 전체를 위에서 아래로 다 쓴 뒤에
  // 오른쪽 컬럼을 쓰므로, 이 순서 자체가 이미 올바른 읽기 순서다(실측 확인: 페이지
  // 앞쪽 수십 개 스팬이 전부 왼쪽 컬럼이고 top이 정확히 오름차순으로 이어지며,
  // 오른쪽 컬럼 내용은 전혀 섞여 있지 않았다). 예전에는 이 순서를 무시하고 top
  // 좌표만으로 전체를 다시 정렬한 뒤 거터를 추정해 좌/우로 재조립하는 로직을
  // 썼는데, 그 재정렬 자체가 왼쪽 컬럼 맨 아래 줄과 오른쪽 컬럼 맨 위 줄처럼 top이
  // 우연히 비슷한 두 스팬을 섞어버리는 원인이었다(수식·헤딩이 섞인 페이지에서
  // 특히 잦고, 기하학적 방법만으로는 "우연히 가까움"과 "진짜 같은 줄"을 구분할
  // 수 없었다). 따라서 원래 순서를 그대로 신뢰하고, "같은 시각적 줄"인지만 그
  // 순서를 따라가며 판정한다.
  const lineGroups = groupTextLines(spans);
  lineGroups.forEach((line, idx) => line.forEach(s => { s.lineIndex = idx; }));
  const sortedSpans = lineGroups.flat();

  // 줄간격 중앙값 및 폰트 크기 중앙값 계산
  const gaps = [];
  for (let i = 1; i < sortedSpans.length; i++) {
    if (sortedSpans[i].lineIndex === sortedSpans[i - 1].lineIndex) continue;
    const gap = sortedSpans[i].top - sortedSpans[i - 1].top;
    if (gap > 0) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 14;
  const paraGapThreshold = medianGap * 1.8;

  const fontSizes = sortedSpans.map(n => n.fontSize).sort((a, b) => a - b);
  const medianFontSize = fontSizes[Math.floor(fontSizes.length / 2)] || 10;
  const headerFsThreshold = medianFontSize * 1.15;

  // 텍스트 노드 수집 (KaTeX 등 제외)
  function collectTextNodes(el) {
    const nodes = [];
    function walk(node) {
      if (node.nodeType === 3) {
        if (node.nodeValue && node.nodeValue.trim()) nodes.push(node);
      } else if (
        node.nodeName !== 'SCRIPT' &&
        node.nodeName !== 'STYLE' &&
        !node.classList?.contains('katex') &&
        !node.classList?.contains('katex-display-wrap')
      ) {
        for (const child of node.childNodes) walk(child);
      }
    }
    walk(el);
    return nodes;
  }

  // fullText 구성 (DOM 수정 없이 가상 인덱스만 구성)
  let fullText = '';
  const nodeRanges = []; // { node, spanInfo, start, end }
  let prevTop = null;
  let prevFontSize = medianFontSize;

  for (let i = 0; i < sortedSpans.length; i++) {
    const spanInfo = sortedSpans[i];
    const { el, top, fontSize } = spanInfo;
    const textNodes = collectTextNodes(el);
    if (textNodes.length === 0) continue;

    if (fullText.length > 0) {
      const gap = prevTop !== null ? top - prevTop : 0;
      const isPrevHeader = prevFontSize > headerFsThreshold;
      const isCurrentHeader = fontSize > headerFsThreshold;
      const isLargeGap = gap > paraGapThreshold;
      const prevText = collectTextNodes(sortedSpans[i - 1].el).map(n => n.nodeValue).join('').trim();
      const isPrevSectionNum = /^(?:[IVXLCDM\d]+(?:\.[IVXLCDM\d]+)*\.?|[A-Z]\.?)$/i.test(prevText);

      const isNewLine = spanInfo.lineIndex !== sortedSpans[i - 1].lineIndex;
      if (isNewLine && !isPrevSectionNum && (isPrevHeader || isCurrentHeader || isLargeGap || gap < -50)) {
        if (!fullText.endsWith('\n\n')) fullText += '\n\n';
      } else {
        const prevChar = fullText[fullText.length - 1];
        const nextChar = textNodes[0].nodeValue[0];
        const prevSpan = sortedSpans[i - 1];
        const horizontalGap = !isNewLine && prevSpan ? spanInfo.left - (prevSpan.left + prevSpan.width) : Infinity;
        const isTouchingInLine = !isNewLine && horizontalGap <= Math.max(fontSize, prevFontSize) * 0.2;
        if (prevChar !== ' ' && nextChar !== ' ' && prevChar !== '\n' && !isTouchingInLine) fullText += ' ';
      }
    }

    spanInfo.charStart = fullText.length;
    for (let j = 0; j < textNodes.length; j++) {
      const node = textNodes[j];
      if (j > 0) {
        const prevChar = fullText[fullText.length - 1];
        const nextChar = node.nodeValue[0];
        if (prevChar !== ' ' && nextChar !== ' ') fullText += ' ';
      }
      const start = fullText.length;
      fullText += node.nodeValue;
      nodeRanges.push({ node, spanInfo, start, end: fullText.length });
    }
    spanInfo.charEnd = fullText.length;

    prevTop = top;
    prevFontSize = fontSize;
  }

  return { fullText, spans: sortedSpans, nodeRanges, pageNum };
}

// 독립 수식 검출 (VirtualTextMap 기반)
function findDisplayEquationsFromVTM(vtm) {
  const { fullText, spans } = vtm;
  const eqs = [];
  const lines = [];
  let currentLine = [];

  // top 값으로 줄 경계를 다시 판정하지 않는다: 2단 레이아웃에서는 좌단을 다 훑은 뒤
  // 우단으로 넘어가면서 top이 페이지 상단 값으로 되돌아가는데, 그 지점에서 직전 줄의
  // 늘어난 세로 구간(envelope) 안에 다음 컬럼의 첫 줄이 우연히 걸려버리면 두 컬럼
  //전체가 하나의 "줄"로 잘못 합쳐진다(실측: 문단 여러 개가 통째로 합쳐짐). 대신
  // buildVirtualTextMap이 이미 정확히 판정해 둔 lineIndex가 바뀔 때만 줄을 나눈다.
  let currentLineIndex = null;
  for (const spanInfo of spans) {
    if (spanInfo.charStart === undefined || spanInfo.charEnd === undefined) continue;
    if (currentLine.length === 0 || spanInfo.lineIndex === currentLineIndex) {
      currentLine.push(spanInfo);
    } else {
      lines.push(currentLine);
      currentLine = [spanInfo];
    }
    currentLineIndex = spanInfo.lineIndex;
  }
  if (currentLine.length > 0) lines.push(currentLine);

  for (const line of lines) {
    const lineText = line.map(s => fullText.substring(s.charStart, s.charEnd)).join(' ').trim();
    if (!lineText) continue;

    const hasEqNum = /[\(\[][\d\w\.]+[\]\)]\s*$/.test(lineText);
    // \uc77c\ubc18 ASCII \ud558\uc774\ud508(-)\uc740 \uc218\ud559 \uae30\ud638 \ud310\uc815\uc5d0\uc11c \ube7c\uace0, \uae00\uc790\ub85c \ub458\ub7ec\uc2f8\uc774\uc9c0 \uc54a\uc740
    // \uacbd\uc6b0\uc5d0\ub9cc(\uc608: "a - b", "x-1") \ubcc4\ub3c4\ub85c \uac80\uc0ac\ud55c\ub2e4. "state-of-the-art"\ucc98\ub7fc
    // \uc55e\ub4a4\uac00 \ubaa8\ub450 \uae00\uc790\uc778 \ud558\uc774\ud508\uc740 \uc601\uc5b4 \ubcf5\ud569\uc5b4 \ud558\uc774\ud508\uc77c \ubfd0\uc778\ub370, \uc774\ub97c \uc218\uc2dd \uae30\ud638\ub85c
    // \uc624\ud310\ud558\uba74 \uc774\ub7f0 \ub2e8\uc5b4\uac00 \ud3ec\ud568\ub41c \uc9e7\uc740 \uc904(\ud2b9\ud788 \uc904\ubc14\uafc8\uc73c\ub85c \ub2e8\uc5b4 \uc218\uac00 \uc801\uc5b4\uc9c0\ub294
    // \ub9c8\uc9c0\ub9c9 \uc904)\uc774 \uc218\uc2dd\uc73c\ub85c \uc798\ubabb \ubd84\ub958\ub418\uc5b4 \ubb38\uc7a5 \ubc94\uc704\uac00 \uc911\uac04\uc5d0 \uc798\ub824\ub098\uac04\ub2e4(\uc2e4\uce21).
    const hasMathSymbol = /[=<>+\u2212\u22c5\u2200-\u22ff*/\u00d7\u00f7_\^\\]/.test(lineText)
      || /(?<![a-zA-Z])-(?![a-zA-Z])/.test(lineText);
    const words = lineText.split(/\s+/);
    const engWordCount = words.filter(w => {
      const c = w.replace(/[^a-zA-Z]/g, '');
      return c.length >= 3 && !w.startsWith('\\');
    }).length;

    // The absence of English words is not evidence of a displayed equation.
    const proseLetters = [...lineText].filter(c => /\p{L}/u.test(c) && !/[\p{Script=Latin}\p{Script=Greek}]/u.test(c)).length;
    const hasMultilingualProse = proseLetters >= 3 || /\p{Script=Greek}{3,}/u.test(lineText);
    const isEquation = !hasMultilingualProse && hasMathSymbol && (
      (hasEqNum && engWordCount <= 6) ||
      (!hasEqNum && lineText.length < 150 && engWordCount <= 4)
    );
    if (isEquation) {
      const lineStart = Math.min(...line.map(s => s.charStart));
      const lineEnd   = Math.max(...line.map(s => s.charEnd));
      eqs.push({ start: lineStart, end: lineEnd, text: lineText });
    }
  }
  return eqs;
}

// 문장 범위로부터 오버레이의 로컬 CSS 좌표 Rects 계산 (스팬 바운딩 박스 기반 선형 보간으로
// 페이지당 수천 번의 range.getClientRects() 동기 리플로우 병목을 제거)
function sourceMappedRanges(sentences, vtm, container, pageNum) {
  const coordinates = pageCoordinates(container.closest('.pdf-page-inner') || container);
  const nodeGeometries = [];
  for (const nr of vtm.nodeRanges) {
    const len = nr.node.length;
    if (!len) continue;
    let rect = nr.spanInfo && nr.spanInfo.width > 0 && nr.spanInfo.height > 0
      ? { left: nr.spanInfo.left, top: nr.spanInfo.top, width: nr.spanInfo.width, height: nr.spanInfo.height }
      : null;
    if (!rect) {
      const r = getNodeClientRect(nr.node);
      if (r && r.width > 0 && r.height > 0) rect = coordinates.rectToLocal(r);
    }
    if (rect && rect.width > 0 && rect.height > 0) {
      nodeGeometries.push({
        start: nr.start,
        len,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        cy: rect.top + rect.height / 2,
      });
    }
  }
  const ranges = sentences.map(sentence => {
    const mapping = sentence.source_mapping || { status: 'unresolved', segments: [] };
    const boxes = sourceMappingRects(pageNum, mapping);
    const indices = [];
    if (boxes.length) {
      for (const ng of nodeGeometries) {
        const matchingBoxes = boxes.filter(b =>
          ng.cy >= b.top &&
          ng.cy <= b.top + b.height &&
          ng.left + ng.width >= b.left &&
          ng.left <= b.left + b.width
        );
        if (!matchingBoxes.length) continue;
        const step = ng.width / ng.len;
        for (let i = 0; i < ng.len; i++) {
          const x = ng.left + (i + 0.5) * step;
          if (matchingBoxes.some(b => x >= b.left && x <= b.left + b.width)) {
            indices.push(ng.start + i);
          }
        }
      }
    }
    const parts = [];
    for (const index of [...new Set(indices)].sort((a, b) => a - b)) {
      if (parts.length && parts.at(-1).end === index) parts.at(-1).end++;
      else parts.push({ start: index, end: index + 1 });
    }
    return { start: parts[0]?.start ?? -1, end: parts.at(-1)?.end ?? -1,
      text: sentence.src, sourceMapping: mapping, charParts: parts };
  });
  return fillUnmappedRanges(ranges, vtm.fullText, () => alignSentencesToText(vtm.fullText, sentences.map(s => s.src), pageNum));
}

function getSentenceRects(sentenceRange, vtm, containerEl) {
  const pageWrapper = containerEl.closest('.pdf-page-wrapper');
  const coordinates = pageCoordinates(containerEl.closest('.pdf-page-inner') || containerEl);
  const areas = equationAreas(pageWrapper, coordinates);
  if (sentenceRange.sourceMapping) {
    return mergePdfSentenceLineRects(sourceMappingRects(pageWrapper?.dataset.page, sentenceRange.sourceMapping), areas, true);
  }
  const { nodeRanges } = vtm;
  const mergedRects = [];

  for (const part of sentenceCharParts(sentenceRange)) {
    for (const nr of nodeRanges) {
      const overlapStart = Math.max(nr.start, part.start);
      const overlapEnd   = Math.min(nr.end, part.end);
      if (overlapStart >= overlapEnd) continue;

      const nodeOffsetStart = overlapStart - nr.start;
      const nodeOffsetEnd   = overlapEnd   - nr.start;

      try {
        const range = document.createRange();
        range.setStart(nr.node, nodeOffsetStart);
        range.setEnd(nr.node, nodeOffsetEnd);
        const rects = Array.from(range.getClientRects());

        for (const rect of rects) {
          if (rect.width < 1 || rect.height < 1) continue;
          const r = coordinates.rectToLocal(rect);
          mergedRects.push(r);
        }
      } catch (e) { /* 범위 생성 실패 시 무시 */ }
    }

  }
  // 글자 범위로 고른 강조(드래그, 저장한 하이라이트)는 고른 만큼만 칠한다.
  return mergePdfSentenceLineRects(mergedRects, areas, sentenceRange.sentenceIdx !== undefined);
}

// 쪽에 그려 둔 수식 영역을 오른쪽의 수식 번호까지 넓힌 것. 한 수식의 강조를 박스 하나로 합칠 때 쓴다.
function equationAreas(pageWrapper, { left = 0, top = 0, width, height }) {
  return [...pageWrapper?.querySelectorAll('.pdf-equation-region') ?? []].map(({ style, dataset }) => ({
    left: left + parseFloat(style.left) / 100 * width,
    top: top + parseFloat(style.top) / 100 * height,
    width: (dataset.right - parseFloat(style.left)) / 100 * width,
    formulaWidth: parseFloat(style.width) / 100 * width,
    height: parseFloat(style.height) / 100 * height,
  }));
}

// 오버레이 레이어에 하이라이트 상자를 드로잉
function renderSentenceOverlay(overlayEl, rects, boxClass) {
  for (const r of rects) {
    const box = document.createElement('div');
    box.className = boxClass;
    box.style.left   = `${r.left}px`;
    box.style.top    = `${r.top}px`;
    box.style.width  = `${r.width}px`;
    box.style.height = `${r.height}px`;
    overlayEl.appendChild(box);
  }
}

// 오버레이 레이어에서 특정 클래스 상자들만 제거
function clearOverlayBoxes(overlayEl, ...classes) {
  if (!overlayEl) return;
  classes.forEach(cls => {
    overlayEl.querySelectorAll(`.${cls}`).forEach(b => b.remove());
  });
}

// 오버레이 레이어를 반환 (없으면 생성)
function getOrCreateOverlay(pageWrapper) {
  let overlay = pageWrapper.querySelector('.pdf-highlight-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'pdf-highlight-overlay';
    // .pdf-page-wrapper 내에서 canvas/textLayer와 동일한 절대 좌표계
    const inner = pageWrapper.querySelector(".pdf-page-inner") || pageWrapper;
    inner.appendChild(overlay);
  }
  return overlay;
}

// 키워드/단어 탭에서 용어를 클릭하면 PDF 원문에서 그 단어를 찾아 스크롤 + 펄스
// 하이라이트(citation 클릭 시 사용하는 것과 동일한 패턴 재사용)
// 문자열에서 영숫자/한글/한자/그리스 문자만 남기고 소문자화 - PDF 원문 추출 텍스트는
// 줄바꿈으로 끊긴 하이픈 단어, 공백 간격 등이 LLM이 본 정제된 텍스트와 다를 수 있어
// (alignSentencesToText와 동일한 방식) 순수 문자만 비교해야 안정적으로 매칭된다.
const INSIGHT_MATCH_CHAR_RE = /[a-zA-Z0-9ㄱ-힝一-鿿Ͱ-Ͽ]/

// 줌 변경 시 모든 페이지의 캔버스/텍스트 레이어가 파괴되고 뷰포트에 들어온
// 페이지만 지연 재렌더링되므로, 화면 밖으로 스크롤되어 있던 페이지의
// virtualTextMaps는 이미 DOM에서 제거된(detached) 노드를 계속 참조하게 된다.
// 그 상태로는 하이라이트 좌표를 계산할 수 없으므로 유효성을 먼저 확인한다.
function isVtmFresh(vtm) {
  return !!(vtm && vtm.nodeRanges && vtm.nodeRanges.length > 0 && document.contains(vtm.nodeRanges[0].node))
}

let passageRequest = 0
let passageFeedback = null
function clearLocatedPassage() {
  passageRequest++
  viewerScrollContainer?.querySelectorAll('.sentence-located-box').forEach(box => box.remove())
  passageFeedback?.remove()
  passageFeedback = null
}

viewerScrollContainer?.addEventListener('click', clearLocatedPassage, true)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') clearLocatedPassage()
})

async function locateTermInPdf(pageNum, term, occurrence = 1, citation = null) {
  clearLocatedPassage()
  const request = passageRequest
  const pw = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`)
  function reportMissingPassage() {
    if (request !== passageRequest) return
    pw?.scrollIntoView({ block: 'start', inline: 'nearest' })
    const message = t('viewer:sourceLocation.missing', { page: pageNum, quote: term })
    if (citation?.isConnected) {
      passageFeedback = document.createElement('span')
      passageFeedback.className = 'source-location-feedback'
      passageFeedback.setAttribute('role', 'status')
      passageFeedback.textContent = message
      citation.after(passageFeedback)
    } else {
      showToast(message, 'warning')
    }
  }
  if (!pw) {
    reportMissingPassage()
    return
  }

  let vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
  if (!isVtmFresh(vtm)) {
    // 페이지로 스크롤해 지연 렌더링을 트리거한 뒤, 텍스트 레이어 재생성 및
    // 재세그멘테이션이 끝나 virtualTextMaps가 갱신될 때까지 잠시 대기한다.
    pw.scrollIntoView({ block: 'start', inline: 'nearest' })
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100))
      if (request !== passageRequest || !pw.isConnected) return
      vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
      if (isVtmFresh(vtm)) break
    }
  }

  if (!isVtmFresh(vtm)) {
    reportMissingPassage()
    return
  }

  const fullText = vtm.fullText
  const cleanToRaw = []
  let cleanText = ''
  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i]
    if (INSIGHT_MATCH_CHAR_RE.test(ch)) {
      cleanToRaw.push(i)
      cleanText += ch.toLowerCase()
    }
  }

  let cleanTerm = ''
  for (const ch of term.trim()) {
    if (INSIGHT_MATCH_CHAR_RE.test(ch)) cleanTerm += ch.toLowerCase()
  }

  let cleanIdx = -1
  let searchFrom = 0
  for (let index = 0; index < Math.max(1, occurrence); index++) {
    cleanIdx = cleanTerm ? cleanText.indexOf(cleanTerm, searchFrom) : -1
    if (cleanIdx === -1) break
    searchFrom = cleanIdx + cleanTerm.length
  }
  if (cleanIdx === -1) {
    reportMissingPassage()
    return
  }

  const rawStart = cleanToRaw[cleanIdx]
  const rawEnd = cleanToRaw[cleanIdx + cleanTerm.length - 1] + 1

  const textLayer = pw.querySelector('.textLayer')
  if (!textLayer) {
    reportMissingPassage()
    return
  }
  const rects = getSentenceRects({ charStart: rawStart, charEnd: rawEnd }, vtm, textLayer)
  if (rects.length === 0) {
    reportMissingPassage()
    return
  }

  const overlay = getOrCreateOverlay(pw)
  renderSentenceOverlay(overlay, rects, 'sentence-located-box')
  overlay.querySelector('.sentence-located-box')?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

// 메인 진입점: buildVirtualTextMap → alignSentencesToText → state 저장 → 메모 오버레이 렌더링
function segmentPdfElements(container, pageNum) {
  try {
    // 기존 DOM 분할 스팬 제거 (이전 버전 호환)
    container.querySelectorAll('.pdf-sentence').forEach(span => {
      const parent = span.parentNode;
      if (parent) {
        while (span.firstChild) parent.insertBefore(span.firstChild, span);
        parent.removeChild(span);
      }
    });
    container.normalize();

    // 1. 가상 텍스트 맵 구축 (DOM 비수정)
    const vtm = buildVirtualTextMap(container, pageNum);
    if (!vtm || vtm.nodeRanges.length === 0) return;

    const { fullText, nodeRanges } = vtm;

    // 2. 문장 정렬 매핑
    let sentenceRanges;
    const sentences = state.translationSentences && state.translationSentences[pageNum];
    if (sentences && sentences.length > 0) {
      const srcSents = sentences.map(s => s.src);
      sentenceRanges = sentences.some(s => s.source_mapping)
        ? sourceMappedRanges(sentences, vtm, container, pageNum)
        : alignSentencesToText(fullText, srcSents, pageNum);
    } else {
      sentenceRanges = splitIntoSentences(fullText);
    }
    if (sentenceRanges.length === 0) return;

    // 3. 독립 수식 검출 및 sentenceIdx 부여
    const displayEqs = findDisplayEquationsFromVTM(vtm);
    sentenceRanges.forEach((r, idx) => { r.sentenceIdx = idx; r.charStart = r.start; r.charEnd = r.end; });

    // displayEqs(기하학적으로 검출된 수식 줄)와 sentenceRanges(번역 문장 정렬 결과)는
    // 서로 완전히 다른 방식으로 계산된 범위라 경계가 정확히 일치하는 경우가 드물고,
    // 대부분 부분적으로만 겹친다. "완전히 포함" 관계만 처리하면 실제로는 수식인
    // 구간의 상당수가 그냥 지나쳐져 isEquation이 설정되지 않으므로, 겹치는 부분이
    // 조금이라도 있으면 그 교집합만 수식으로 잘라내는 일반화된 겹침 처리로 바꾼다.
    let currentRanges = [...sentenceRanges];
    for (const eq of displayEqs) {
      const nextRanges = [];
      for (const sent of currentRanges) {
        // 이미 앞선 eq에서 수식으로 잘려나온 조각은 다시 잘라내지 않는다.
        // 그렇지 않으면 두 수식 줄의 정렬 경계가 서로 살짝 겹칠 때 아주 짧은(1~2자)
        // 잔여 조각이 다음 eq와 또 겹쳐 잘못된(이전) 수식의 latexData를 물려받는다.
        if (sent.isEquation || sent.sourceMapping) {
          nextRanges.push(sent);
          continue;
        }
        const overlapStart = Math.max(sent.charStart, eq.start);
        const overlapEnd   = Math.min(sent.charEnd, eq.end);
        if (overlapStart >= overlapEnd) {
          nextRanges.push(sent);
          continue;
        }
        if (sent.charStart < overlapStart) {
          nextRanges.push({ ...sent, charEnd: overlapStart, end: overlapStart, text: fullText.substring(sent.charStart, overlapStart) });
        }
        nextRanges.push({
          start: overlapStart, end: overlapEnd, charStart: overlapStart, charEnd: overlapEnd,
          sentenceIdx: 10000 + overlapStart, originalSentenceIdx: sent.sentenceIdx,
          text: fullText.substring(overlapStart, overlapEnd), isEquation: true, lineText: eq.text
        });
        if (sent.charEnd > overlapEnd) {
          nextRanges.push({ ...sent, charStart: overlapEnd, start: overlapEnd, text: fullText.substring(overlapEnd, sent.charEnd) });
        }
      }
      currentRanges = nextRanges.filter(r => r.sourceMapping || r.charStart < r.charEnd);
    }
    sentenceRanges = currentRanges;

    // 4. 수식 LaTeX 데이터 설정 (클립보드 복사용)
    sentenceRanges.forEach(r => {
      if (r.isEquation && r.originalSentenceIdx !== undefined) {
        const origIdx = r.originalSentenceIdx;
        const sents = state.translationSentences && state.translationSentences[pageNum];
        if (sents && sents[origIdx]) {
          const transText = sents[origIdx].trans || '';
          const srcText   = sents[origIdx].src   || '';
          const mathMatches = transText.match(/\$\$[\s\S]*?\$\$|\$[\s\S]*?\$/g)
                           || srcText.match(/\$\$[\s\S]*?\$\$|\$[\s\S]*?\$/g);
          r.latexData = mathMatches ? mathMatches.join(' ') : srcText;
        }
      }
    });

    // 5. state에 가상 텍스트 맵 및 문장 범위 저장
    if (!state.virtualTextMaps)   state.virtualTextMaps   = {};
    if (!state.pdfPageSentences)  state.pdfPageSentences  = {};
    state.virtualTextMaps[pageNum]  = vtm;
    state.pdfPageSentences[pageNum] = sentenceRanges;
    container.dataset.segmented = 'true';

    // 6. 오버레이 레이어 생성 (pageWrapper 기준)
    const pageWrapper = container.closest('.pdf-page-wrapper');
    if (pageWrapper) {
      const overlay = getOrCreateOverlay(pageWrapper);
      clearOverlayBoxes(overlay, 'sentence-hover-box', 'sentence-active-box', 'sentence-memo-box', 'sentence-equation-box', 'sentence-pulse-box');
    }
  } catch (err) {
    console.warn(`segmentPdfElements failed for p.${pageNum}:`, err);
  }
}

// 번역본용 문장 쪼개기
// HTML의 헤더(h2~h4) 및 <br><br> 개행 태그를 기준으로 문단(\n\n) 처리
function segmentTransElements(container, pageNum) {
  try {
    const textNodes = [];
    const nodeParagraphBreak = [];

    function walk(node, isFirstInBlock) {
      if (node.nodeType === 3) {
        if (node.nodeValue && node.nodeValue.trim()) {
          textNodes.push(node);
          nodeParagraphBreak.push(isFirstInBlock);
          return true;
        }
        return false;
      } else if (
        node.nodeName === 'SCRIPT' ||
        node.nodeName === 'STYLE'
      ) {
        return false;
      } else if (
        node.classList?.contains('katex-display-wrap') ||
        node.classList?.contains('katex-inline-wrap') ||
        node.classList?.contains('math-pending') ||
        node.classList?.contains('math-error')
      ) {
        // 수식 블록은 단일 원자 노드로 수집하여 쪼개짐 방지
        textNodes.push(node);
        nodeParagraphBreak.push(isFirstInBlock);
        return true;
      } else {
        const isBlock = ['H2', 'H3', 'H4', 'H5', 'H6', 'P', 'DIV', 'BLOCKQUOTE', 'LI'].includes(node.nodeName);
        let firstChild = true;
        let hadText = false;

        for (let i = 0; i < node.childNodes.length; i++) {
          const child = node.childNodes[i];

          if (child.nodeName === 'BR') {
            // 연속된 <br> 태그가 감지되면 단락 나눔으로 판정
            const next = node.childNodes[i + 1];
            if (next && next.nodeName === 'BR') {
              firstChild = true;
              i++; // 다음 BR 건너뜀
            }
            continue;
          }

          const childFirst = isBlock ? firstChild : isFirstInBlock;
          const childHadText = walk(child, childFirst && !hadText);
          if (childHadText) {
            hadText = true;
            firstChild = false;
          }
        }
        return hadText;
      }
    }

    walk(container, false);

    if (textNodes.length === 0) return;

    let fullText = '';
    const nodeRanges = [];
    for (let i = 0; i < textNodes.length; i++) {
      const node = textNodes[i];
      if (i > 0) {
        if (nodeParagraphBreak[i]) {
          if (!fullText.endsWith('\n\n')) {
            fullText += '\n\n';
          }
        } else {
          const prevChar = fullText[fullText.length - 1];
          let nextChar = ' ';
          if (node.nodeType === 3) {
            nextChar = node.nodeValue ? node.nodeValue[0] : ' ';
          }
          if (prevChar !== ' ' && nextChar !== ' ' && prevChar !== '\n') {
            fullText += ' ';
          }
        }
      }
      const start = fullText.length;
      let nodeText = '';
      if (node.nodeType === 3) {
        nodeText = node.nodeValue || '';
      } else {
        // 수식 기호 복원 ($...$ 또는 $$...$$) - 안전하게 디코딩
        let formula = '';
        try {
          formula = decodeURIComponent(node.dataset.formula || '');
        } catch (e) {
          formula = node.dataset.formula || '';
        }
        const display = node.dataset.display === 'true';
        const delim = display ? '$$' : '$';
        nodeText = delim + formula + delim;
      }
      fullText += nodeText;
      nodeRanges.push({ node, start, end: fullText.length });
    }

    let sentenceRanges;
    const sentences = state.translationSentences && state.translationSentences[pageNum];
    if (sentences && sentences.length > 0) {
      const transSents = sentences.map(s => s.trans);
      sentenceRanges = alignSentencesToText(fullText, transSents, pageNum);
    } else {
      sentenceRanges = splitIntoSentences(fullText);
    }

    for (const range of nodeRanges) {
      const parent = range.node.parentNode;
      if (!parent) continue;

      if (range.node.nodeType === 3) {
        const segments = [];
        for (let i = 0; i < sentenceRanges.length; i++) {
          const sent = sentenceRanges[i];
          const start = Math.max(range.start, sent.start);
          const end = Math.min(range.end, sent.end);
          if (start < end) {
            segments.push({
              sentenceIdx: i,
              startInNode: start - range.start,
              endInNode: end - range.start,
              text: range.node.nodeValue.substring(start - range.start, end - range.start),
            });
          }
        }

        if (segments.length === 0) continue;

        const fragment = document.createDocumentFragment();
        let lastIdx = 0;
        segments.sort((a, b) => a.startInNode - b.startInNode);

        for (const seg of segments) {
          if (seg.startInNode > lastIdx) {
            fragment.appendChild(document.createTextNode(
              range.node.nodeValue.substring(lastIdx, seg.startInNode)
            ));
          }

          const span = document.createElement('span');
          span.className = 'trans-sentence';
          span.dataset.page = pageNum;
          span.dataset.sentenceIdx = seg.sentenceIdx;
          span.textContent = seg.text;
          span.style.cursor = 'pointer';

          fragment.appendChild(span);
          lastIdx = seg.endInNode;
        }

        if (lastIdx < range.node.nodeValue.length) {
          fragment.appendChild(document.createTextNode(
            range.node.nodeValue.substring(lastIdx)
          ));
        }

        parent.replaceChild(fragment, range.node);
      } else {
        // 수식 엘리먼트 자체를 1:1 매칭 문장 스팬으로 마킹
        // 단순 앞선 경계 겹침 대신, 문자 범위 교집합(intersection)이 가장 큰 문장 매치
        let matchedIdx = -1;
        let maxOverlap = 0;
        for (let i = 0; i < sentenceRanges.length; i++) {
          const sent = sentenceRanges[i];
          const overlap = Math.max(0, Math.min(range.end, sent.end) - Math.max(range.start, sent.start));
          if (overlap > maxOverlap) {
            maxOverlap = overlap;
            matchedIdx = i;
          }
        }

        if (matchedIdx !== -1) {
          range.node.classList.add('trans-sentence');
          range.node.dataset.page = pageNum;
          range.node.dataset.sentenceIdx = matchedIdx;
          range.node.style.cursor = 'pointer';
        }
      }
    }

    container.dataset.segmented = 'true';
  } catch (err) {
    console.error("Translation segmentation error:", err);
  }
}

// ── 오버레이 기반 문장 호버/클릭 이벤트 시스템 ──────────────────────────────
// 설계: pdf-sentence DOM 클래스 조작 대신, 좌표 기반 hit-test로 문장 감지 후
//       .pdf-highlight-overlay 에 하이라이트 상자를 드로잉합니다.

// 현재 호버 중인 페이지/문장 인덱스
let currentHoverPage = null;
let currentHoverSentenceIdx = null;
// Wheel scrolling moves sentences under a stationary pointer and still emits
// mouseover/mouseout. Suspend decorative hover work until scrolling settles.
let viewerHoverPausedUntil = 0;
function isViewerScrolling() { return !focusModeController?.settings.enabled && performance.now() < viewerHoverPausedUntil; }
function markViewerScrolling() {
  // Focus mode owns scrolling/revealing its current sentence separately.
  if (focusModeController?.settings.enabled) return;
  const alreadyScrolling = isViewerScrolling();
  viewerHoverPausedUntil = performance.now() + 150;
  if (alreadyScrolling) return;
  hideSelectionMenu();
  hideAnnHoverTooltip();
  viewerScrollContainer.querySelectorAll('.sentence-highlight').forEach(el => el.classList.remove('sentence-highlight'));
  viewerScrollContainer.querySelectorAll('.pdf-highlight-overlay').forEach(overlay => {
    clearOverlayBoxes(overlay, 'sentence-hover-box', 'sentence-equation-box');
  });
  currentHoverPage = null;
  currentHoverSentenceIdx = null;
}
viewerScrollContainer?.addEventListener('wheel', event => {
  if (!event.ctrlKey) markViewerScrolling();
}, { passive: true, capture: true });
viewerScrollContainer?.addEventListener('scroll', markViewerScrolling, { passive: true, capture: true });

function annotateHoveredSentence(type) {
  if (currentHoverPage == null || currentHoverSentenceIdx == null || !state.sessionId) return
  const pageNum = currentHoverPage
  const sentence = mappedSentenceRange(state.pdfPageSentences?.[pageNum] || [], currentHoverSentenceIdx)
  const vtm = state.virtualTextMaps?.[pageNum]
  const textLayer = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"] .textLayer`)
  if (!sentence || !vtm || !textLayer) return
  const bounds = contiguousSentenceBounds(sentence, vtm.fullText)
  if (!bounds) return
  const range = createDomRangeFromVtmRange(vtm, bounds.start, bounds.end)
  if (!range || range.collapsed) return
  if (type === 'memo') {
    const sentenceIdx = sentence.sentenceIdx >= 10000 ? (sentence.originalSentenceIdx ?? sentence.sentenceIdx) : sentence.sentenceIdx
    createFloatingMemoForSentence(pageNum, sentenceIdx, { charStart: sentence.charStart, charEnd: sentence.charEnd })
  } else if (type === 'highlight' || type === 'underline') {
    applyAnnotationToRange(range, type, textLayer, pageNum)
  }
  hideSelectionMenu()
}
// 현재 클릭 고정 중인 active 하이라이트
let activeHighlightPage = null;
let activeHighlightSentenceIdx = null;

// VirtualTextMap에서 특정 문자 위치에 해당하는 sentenceRange를 이진 탐색
// alignSentencesToText는 아주 드물게 서로 겹치는 두 문장 범위를 만들어낼 수 있다
// (전역/프리픽스 폴백 검색이 이미 다른 문장이 차지한 구간보다 앞에서 매칭되는 경우).
// 겹치는 두 범위 중 더 넓은 쪽이 먼저 반환되면, 실제로는 무관한 옆 문장까지 포함한
// 범위가 호버/드웰선택에 그대로 쓰여서 화면상 서로 떨어진 두 위치가 함께 강조되거나
// 선택되는 것처럼 보인다. charIdx를 포함하는 후보가 여럿이면 그 중 가장 좁은(가장
// 구체적인) 범위를 골라, 옆 문장의 여분 영역을 끌고 오지 않도록 한다.
function findSentenceAtChar(charIdx, sentenceRanges) {
  if (!sentenceRanges || sentenceRanges.length === 0) return null;
  let best = null;
  for (const r of sentenceRanges) {
    if (r.sourceMapping) {
      if (r.charParts?.some(part => charIdx >= part.start && charIdx < part.end)) return r;
      continue;
    }
    if (charIdx >= r.charStart && charIdx < r.charEnd) {
      if (!best || (r.charEnd - r.charStart) < (best.charEnd - best.charStart)) {
        best = r;
      }
    }
  }
  return best ?? sentenceRanges.find(r => r.sourceMapping && inSmallGap(r, charIdx)) ?? null;
}

// 마우스 위치로부터 대략적인 charIdx를 추정 (caretRangeFromPoint 또는 비율 계산 폴백)
// caret은 글자 사이의 위치라서 글자의 오른쪽 절반에서는 다음 글자를 가리킨다. 드래그 범위의 경계에만 쓴다.
function estimateCharIdxFromPoint(x, y, vtm, { caret = false } = {}) {
  // 방법 1: caretRangeFromPoint / caretPositionFromPoint
  // 단, caretRangeFromPoint는 마우스 바로 아래가 아닌 인접 스팬이나 다른 줄의
  // 텍스트 노드로 스냅될 수 있으므로, 반환된 노드의 실제 바운딩 박스 근처에
  // 포인터가 있을 때만 신뢰한다.
  let node = null, offset = 0;
  if (document.caretRangeFromPoint) {
    const cr = document.caretRangeFromPoint(x, y);
    if (cr) { node = cr.startContainer; offset = cr.startOffset; }
  } else if (document.caretPositionFromPoint) {
    const cp = document.caretPositionFromPoint(x, y);
    if (cp) { node = cp.offsetNode; offset = cp.offset; }
  }

  if (node && node.nodeType === 3) {
    const nr = vtm.nodeRanges.find(r => r.node === node);
    if (nr) {
      const rect = getNodeClientRect(nr.node);
      if (!rect || (x >= rect.left - 8 && x <= rect.right + 8 && y >= rect.top - 6 && y <= rect.bottom + 6)) {
        return nr.start + (caret ? offset : letterAtCaret(nr.node, offset, x, y));
      }
    }
  }

  // 방법 2: 마우스 근처 nodeRange(또는 같은 줄의 인접 스팬 사이 간격)에서 비율로 추정
  let closestGapIdx = -1;
  let closestGapDist = Infinity;
  for (const nr of vtm.nodeRanges) {
    try {
      const range = document.createRange();
      range.selectNode(nr.node);
      const rect = range.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        // 비례폭 글꼴·ligature에서는 스팬 폭을 글자 수로 균등 분할할 수 없다.
        // 문자별 상대 비율을 캐시해 UI 배율 변경 후에도 현재 rect로 caret을 찾는다.
        if (!vtm.charRectCache) vtm.charRectCache = new WeakMap();
        let charRects = vtm.charRectCache.get(nr.node);
        if (!charRects) {
          charRects = [];
          for (let i = 0; i < nr.node.length; i++) {
            const charRange = document.createRange();
            charRange.setStart(nr.node, i);
            charRange.setEnd(nr.node, i + 1);
            const charRect = charRange.getBoundingClientRect();
            if (charRect.width > 0 || charRect.height > 0) charRects.push({ offset: i, left: (charRect.left - rect.left) / rect.width, width: charRect.width / rect.width });
          }
          vtm.charRectCache.set(nr.node, charRects);
        }
        let best = null;
        let bestDistance = Infinity;
        for (const item of charRects) {
          const centerX = rect.left + (item.left + item.width / 2) * rect.width;
          const distance = Math.abs(x - centerX);
          if (distance < bestDistance) { best = item; bestDistance = distance; }
        }
        if (best) return nr.start + best.offset + (caret && x > rect.left + (best.left + best.width / 2) * rect.width ? 1 : 0);
        return nr.start;
      }
      // 같은 줄 내 기호/수식 스팬 사이의 좁은 빈틈에 마우스가 위치한 경우
      if (rect.width > 0 && rect.height > 0 && y >= rect.top - 4 && y <= rect.bottom + 4) {
        const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
        if (dx <= Math.max(rect.height * 1.5, 18) && dx < closestGapDist) {
          closestGapDist = dx;
          closestGapIdx = x < rect.left ? nr.start : Math.max(nr.start, nr.end - 1);
        }
      }
    } catch(e) { /* no-op */ }
  }
  return closestGapIdx;
}

// caret 앞뒤의 두 글자 중 포인터 아래에 있는 글자
function letterAtCaret(node, offset, x, y) {
  if (offset === 0) return 0
  if (offset >= node.length) return node.length - 1
  const range = document.createRange()
  range.setStart(node, offset - 1)
  range.setEnd(node, offset)
  const { left, right, top, bottom } = range.getBoundingClientRect()
  return x >= left && x <= right && y >= top && y <= bottom ? offset - 1 : offset
}

// DOM Range(사용자가 실제로 드래그해서 선택한 범위)의 시작/끝 지점을 VTM
// 문자 인덱스로 변환한다. 문장 전체가 아니라 사용자가 고른 정확한 부분 범위를
// 그대로 보존하기 위한 용도 - estimateCharIdxFromPoint는 한 지점만 다루므로
// range의 시작과 끝 각각에 대해 호출한다.
function getVtmCharRangeFromSelection(range, vtm) {
  function resolveOffset(node, offset, isEnd) {
    if (node.nodeType === 3) {
      const nr = vtm.nodeRanges.find(r => r.node === node);
      if (nr) return nr.start + Math.min(offset, nr.node.length);
    }
    // 폴백: 텍스트 노드에 직접 매핑되지 않는 경계(예: 필터링된 노드, 요소 경계) -
    // 해당 지점의 화면 좌표로 근사한다.
    const boundary = range.cloneRange();
    boundary.collapse(!isEnd);
    let rect = boundary.getClientRects()[0];
    if (!rect) {
      const el = node.nodeType === 3 ? node.parentElement : node;
      rect = el ? el.getBoundingClientRect() : null;
    }
    if (!rect) return -1;
    return estimateCharIdxFromPoint(rect.left, rect.top + rect.height / 2, vtm, { caret: true });
  }

  const startIdx = resolveOffset(range.startContainer, range.startOffset, false);
  const endIdx = resolveOffset(range.endContainer, range.endOffset, true);
  if (startIdx < 0 || endIdx < 0 || startIdx === endIdx) return null;

  return { charStart: Math.min(startIdx, endIdx), charEnd: Math.max(startIdx, endIdx) };
}

// 오버레이에 호버 하이라이트를 그리고 번역 문장에 클래스를 적용
function applyHoverHighlight(pageNum, sentenceRange) {
  const wholeSentence = mappedSentenceRange(state.pdfPageSentences?.[pageNum] || [],
    sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx) || sentenceRange;
  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
  if (!vtm) return;

  const pageWrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`);
  if (!pageWrapper) return;

  const textLayer = pageWrapper.querySelector('.textLayer');
  if (!textLayer) return;

  const overlay = getOrCreateOverlay(pageWrapper);
  clearOverlayBoxes(overlay, 'sentence-hover-box', 'sentence-equation-box');

  const rects = getSentenceRects(wholeSentence, vtm, textLayer);
  const boxClass = sentenceRange.isEquation && wholeSentence.charStart === sentenceRange.charStart && wholeSentence.charEnd === sentenceRange.charEnd
    ? 'sentence-equation-box'
    : 'sentence-hover-box';
  renderSentenceOverlay(overlay, rects, boxClass);

  // 번역 패널 하이라이트 (trans-sentence DOM 방식은 유지)
  viewerScrollContainer.querySelectorAll('.sentence-highlight').forEach(el => el.classList.remove('sentence-highlight'));
  const sentenceIdx = sentenceRange.sentenceIdx >= 10000 ? (sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx) : sentenceRange.sentenceIdx;
  viewerScrollContainer.querySelectorAll(
    `.trans-sentence[data-page="${pageNum}"][data-sentence-idx="${sentenceIdx}"]`
  ).forEach(el => el.classList.add('sentence-highlight'));
}

// 오버레이에 active 하이라이트를 그리고 번역 문장에 active 클래스를 적용
function applyActiveHighlight(pageNum, sentenceRange) {
  // 기존 active 하이라이트 클리어
  viewerScrollContainer.querySelectorAll('.pdf-page-wrapper').forEach(pw => {
    const ov = pw.querySelector('.pdf-highlight-overlay');
    if (ov) clearOverlayBoxes(ov, 'sentence-active-box', 'sentence-pulse-box');
  });
  viewerScrollContainer.querySelectorAll('.active-mapped-sentence').forEach(el => el.classList.remove('active-mapped-sentence'));

  if (!sentenceRange || !pageNum) return;
  sentenceRange = mappedSentenceRange(state.pdfPageSentences?.[pageNum] || [],
    sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx) || sentenceRange;

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
  const pageWrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`);
  if (!vtm || !pageWrapper) return;

  const textLayer = pageWrapper.querySelector('.textLayer');
  if (!textLayer) return;

  const overlay = getOrCreateOverlay(pageWrapper);
  const rects = getSentenceRects(sentenceRange, vtm, textLayer);
  renderSentenceOverlay(overlay, rects, 'sentence-active-box');

  const sentenceIdx = sentenceRange.sentenceIdx >= 10000 ? (sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx) : sentenceRange.sentenceIdx;
  viewerScrollContainer.querySelectorAll(
    `.trans-sentence[data-page="${pageNum}"][data-sentence-idx="${sentenceIdx}"]`
  ).forEach(el => el.classList.add('active-mapped-sentence'));
}

// PDF textLayer 위에서 마우스 위치로 sentenceRange 감지
function detectSentenceAtMouse(e) {
  const el = e.target;
  const pageWrapper = el.closest('.pdf-page-wrapper');
  if (!pageWrapper) return null;

  const textLayer = el.closest('.textLayer');
  if (!textLayer) return null;

  const pageNum = parseInt(pageWrapper.dataset.page, 10);
  if (isNaN(pageNum)) return null;

  const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
  const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum];
  if (!vtm || !sentenceRanges) return null;

  const charIdx = estimateCharIdxFromPoint(e.clientX, e.clientY, vtm);
  if (charIdx < 0) return null;

  const sRange = findSentenceAtChar(charIdx, sentenceRanges);
  return sRange ? { pageNum, sentenceRange: sRange, charIdx } : null;
}

// 700ms 드웰 후 문장 전체를 자동 선택하고 선택 메뉴 표시하는 헬퍼
function createDomRangeFromVtmRange(vtm, charStart, charEnd) {
  let startNode = null, startOff = 0, endNode = null, endOff = 0
  for (const nr of vtm.nodeRanges) {
    if (startNode === null && nr.end > charStart) {
      startNode = nr.node
      startOff = Math.max(0, charStart - nr.start)
    }
    if (nr.start < charEnd) {
      endNode = nr.node
      endOff = Math.min(nr.node.length, charEnd - nr.start)
    }
  }
  if (!startNode || !endNode) return null
  try {
    const range = document.createRange()
    range.setStart(startNode, startOff)
    range.setEnd(endNode, endOff)
    return range
  } catch (e) {
    return null
  }
}

// hover는 시각적 overlay와 내부 범위만 갱신한다. native Selection은 사용자의
// 실제 드래그에만 맡겨 hover 직후에도 caret이 끊기지 않게 한다.
const legacyFocusPartsCache = new WeakMap()
function legacyFocusParts(pageNum, sentenceIdx) {
  if (!focusModeController?.settings.enabled) return []
  const pair = state.translationSentences?.[pageNum]?.[sentenceIdx]
  if (!pair || pair.source_mapping || !/[。！？]/.test(pair.src || '')) return []
  const vtm = state.virtualTextMaps?.[pageNum]
  const whole = mappedSentenceRange(state.pdfPageSentences?.[pageNum] || [], sentenceIdx)
  if (!vtm || !whole) return []
  let cache = legacyFocusPartsCache.get(vtm)
  if (!cache) { cache = new Map(); legacyFocusPartsCache.set(vtm, cache) }
  const key = JSON.stringify([pair.src, pair.trans, whole.charStart, whole.charEnd])
  const cached = cache.get(sentenceIdx)
  if (cached?.key === key) return cached.parts
  const source = splitIntoSentences(pair.src)
  const translated = splitIntoSentences(pair.trans || '')
  const parts = source.length < 2 ? [] : alignSentencesToText(vtm.fullText.slice(whole.charStart, whole.charEnd), source.map(s => s.text), pageNum)
    .map((range, partIdx) => ({ partIdx, charStart: whole.charStart + range.start,
      charEnd: whole.charStart + range.end,
      translation: source.length === translated.length ? translated.slice(0, partIdx + 1).map(s => s.text) : null }))
  cache.set(sentenceIdx, { key, parts })
  return parts
}

// Keep cached sentence IDs (and annotations) stable; subdivision is view-only.
function focusRef(pageNum, sentenceRange, charIdx = sentenceRange.charStart) {
  const sentenceIdx = sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx
  const parts = sentenceRange.isEquation ? [] : legacyFocusParts(pageNum, sentenceIdx)
  // OCR whitespace between sentences must not briefly restore paragraph focus.
  const part = parts.find(part => charIdx < part.charEnd) || parts.at(-1)
  return { pageNum, sentenceIdx: sentenceRange.sentenceIdx, partIdx: part ? part.partIdx : undefined,
    revealTranslation: true, element: viewerScrollContainer.querySelector(`.trans-sentence[data-page="${pageNum}"][data-sentence-idx="${sentenceIdx}"]`) || viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`) }
}

function translationFocusPartRects(elements, texts) {
  let fullText = ''
  const nodes = []
  for (const element of elements) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = fullText.length
      fullText += node.nodeValue
      nodes.push({ node, start, end: fullText.length })
    }
    fullText += ' '
  }
  const matched = alignSentencesToText(fullText, texts).at(-1)
  if (!matched) return []
  const rects = []
  for (const entry of nodes) {
    const start = Math.max(entry.start, matched.start), end = Math.min(entry.end, matched.end)
    if (start >= end) continue
    const range = document.createRange()
    range.setStart(entry.node, start - entry.start); range.setEnd(entry.node, end - entry.start)
    rects.push(...range.getClientRects())
  }
  return rects
}

function translationFocusRef(pageNum, sentenceIdx, element, event) {
  const ref = { pageNum, sentenceIdx, element }
  const elements = [...viewerScrollContainer.querySelectorAll(`.trans-sentence[data-page="${pageNum}"][data-sentence-idx="${sentenceIdx}"]`)]
  const part = legacyFocusParts(pageNum, sentenceIdx).find(part => part.translation
    && translationFocusPartRects(elements, part.translation).some(r => event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom))
  return part ? { ...ref, partIdx: part.partIdx } : ref
}

function focusPairRects(ref) {
  const sourceRects = []
  const sentenceRanges = state.pdfPageSentences?.[ref.pageNum] || []
  let sentenceRange = mappedSentenceRange(sentenceRanges, ref.sentenceIdx)
    || sentenceRanges.find(range => range.sentenceIdx === ref.sentenceIdx)
  const part = ref.partIdx !== undefined ? legacyFocusParts(ref.pageNum, ref.sentenceIdx)[ref.partIdx] : null
  if (part) sentenceRange = { ...sentenceRange, charStart: part.charStart, charEnd: part.charEnd, charParts: [{ start: part.charStart, end: part.charEnd }] }
  const vtm = state.virtualTextMaps?.[ref.pageNum]
  if (sentenceRange?.sourceMapping) {
    const canvas = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${ref.pageNum}"] canvas`)
    if (canvas) {
      const bounds = canvas.getBoundingClientRect()
      const scaleX = bounds.width / Number.parseFloat(canvas.style.width)
      const scaleY = bounds.height / Number.parseFloat(canvas.style.height)
      sourceRects.push(...sourceMappingRects(ref.pageNum, sentenceRange.sourceMapping).map(rect => ({
        left: bounds.left + rect.left * scaleX, top: bounds.top + rect.top * scaleY,
        width: rect.width * scaleX, height: rect.height * scaleY,
      })))
    }
  } else if (sentenceRange && vtm) {
    for (const part of sentenceCharParts(sentenceRange)) {
      for (const nr of vtm.nodeRanges) {
        const start = Math.max(nr.start, part.start), end = Math.min(nr.end, part.end)
        if (start >= end) continue
        try { const range = document.createRange(); range.setStart(nr.node, start - nr.start); range.setEnd(nr.node, end - nr.start); sourceRects.push(...range.getClientRects()) } catch (_) {}
      }
    }
  }
  const idx = ref.sentenceIdx >= 10000 ? (sentenceRange?.originalSentenceIdx ?? ref.sentenceIdx) : ref.sentenceIdx
  let translationRects = []
  viewerScrollContainer.querySelectorAll(`.trans-sentence[data-page="${ref.pageNum}"][data-sentence-idx="${idx}"]`).forEach(element => translationRects.push(...visibleFocusRects(element)))
  if (part?.translation) {
    const elements = [...viewerScrollContainer.querySelectorAll(`.trans-sentence[data-page="${ref.pageNum}"][data-sentence-idx="${idx}"]`)]
    const selected = translationFocusPartRects(elements, part.translation)
    // Preserve clipping from scrollable translation panes.
    translationRects = selected.flatMap(r => translationRects.map(v => ({
      left: Math.max(r.left, v.left), top: Math.max(r.top, v.top),
      right: Math.min(r.right, v.right), bottom: Math.min(r.bottom, v.bottom),
    }))).filter(r => r.right > r.left && r.bottom > r.top)
      .map(r => ({ ...r, width: r.right - r.left, height: r.bottom - r.top }))
  }
  // Focus crops, blur openings and tint must share the same continuous source
  // lines as hover highlights. Keep viewport coordinates for the fixed layer.
  const sourceCanvas = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${ref.pageNum}"] canvas`)
  const areas = sourceCanvas ? equationAreas(sourceCanvas.closest('.pdf-page-wrapper'), sourceCanvas.getBoundingClientRect()) : []
  const sourceLineRects = mergePdfSentenceLineRects(sourceRects, areas, true).map(rect => ({
    ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height,
  }))
  return { sourceRange: sentenceRange, sourceRects: sourceLineRects, translationRects, sourceCanvas, elements: Array.from(viewerScrollContainer.querySelectorAll(`.trans-sentence[data-page="${ref.pageNum}"][data-sentence-idx="${idx}"]`)) }
}

function listFocusSentences() {
  const result = []
  for (let pageNum = 1; pageNum <= state.totalPages; pageNum++) {
    const seen = new Set()
    for (const sentenceRange of state.pdfPageSentences?.[pageNum] || []) {
      if (sentenceRange.sentenceIdx >= 10000 || seen.has(sentenceRange.sentenceIdx)) continue
      seen.add(sentenceRange.sentenceIdx)
      const parts = legacyFocusParts(pageNum, sentenceRange.sentenceIdx)
      if (parts.length) parts.forEach(part => result.push(focusRef(pageNum, sentenceRange, part.charStart)))
      else result.push(focusRef(pageNum, sentenceRange))
    }
  }
  return result
}

focusModeController = new FocusModeController({ root: viewerScrollContainer, resolvePair: focusPairRects, listSentences: listFocusSentences, announce: key => announceA11y({ focusActive: t('viewer:a11y.focusActive'), focusPinned: t('viewer:a11y.focusPinned'), focusMoved: t('viewer:a11y.focusMoved') }[key]), notifyFallback: () => showToast(t('viewer:focus.performanceFallback'), 'info') })

// 드웰이 메뉴를 띄우지 못하고 끊겼으면, 같은 문장에서 마우스가 다시 움직일 때 이어서 시작한다.
let dwellInterrupted = false
function startDwellSelection(pageNum, sentenceRange) {
  sentenceRange = mappedSentenceRange(state.pdfPageSentences?.[pageNum] || [],
    sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx) || sentenceRange;
  if (sentenceHoverTimer) { clearTimeout(sentenceHoverTimer); sentenceHoverTimer = null }

  dwellInterrupted = false
  sentenceHoverTimer = setTimeout(() => {
    sentenceHoverTimer = null
    if (state.isSelectionDragging) return
    // 수식·그림·표 위에서는 문장 메뉴가 직접 설명 버튼을 덮으므로 띄우지 않는다.
    if (activeHoveredEquationRegion || activeHoveredFigureRegion) { dwellInterrupted = true; return }
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return

    const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum]
    if (!vtm) return
    const bounds = contiguousSentenceBounds(sentenceRange, vtm.fullText)
    if (!bounds) return
    const range = createDomRangeFromVtmRange(vtm, bounds.start, bounds.end)
    if (!range) return

    state.hoverSelectedPageNum = pageNum
    state.hoverSelectedSentenceIdx = sentenceRange.sentenceIdx
    state.hoverSelectedRange = { charStart: sentenceRange.charStart, charEnd: sentenceRange.charEnd }

    const pw = viewerScrollContainer.querySelector(".pdf-page-wrapper[data-page=\"" + pageNum + "\"]")
    const textLayerDiv = pw && pw.querySelector(".textLayer")
    const hasExistingAnnotation = textLayerDiv
      ? selectionOverlapsExistingAnnotation(range, textLayerDiv, pageNum)
      : true
    const rect = range.getBoundingClientRect()
    showSelectionMenu(rect, true, hasExistingAnnotation)
  }, 700)
}

if (viewerScrollContainer) {
  // mousemove: 드래그 상태 추적 + PDF textLayer 위에서 hover 감지
  viewerScrollContainer.addEventListener('mousemove', (e) => {
    // 드래그 상태 추적
    if (e.buttons === 0) {
      state.isSelectionDragging = false;
      viewerScrollContainer.classList.remove('selection-dragging');
    }
    state.hoverSelectionDisabled = false;

    if (state.isSelectionDragging || isViewerScrolling()) return;
    if (focusModeController.isPreviewAnchor(e.target.closest('[data-focus-start]'))) {
      focusModeController.cancelLeave();
      return;
    }

    // overlay는 pointer-events:none으로 native 드래그를 방해하지 않는다.
    // 주석 hover 대상은 아래에서 textLayer 문자 위치로 판정한다.
    let annSpan = null;

    // 번역 패널 호버는 mouseover로 처리됨 (기존 trans-sentence 방식 유지)
    if (e.target.closest('.trans-page-block')) {
      clearHoveredEquationRegion()
      clearHoveredFigureRegion()
      const element = e.target.closest('.trans-sentence')
      if (element) {
        focusModeController.focus(translationFocusRef(Number(element.dataset.page), Number(element.dataset.sentenceIdx), element, e))
        if (!element.classList.contains('sentence-highlight')) handleViewerMouseOver(e);
      }
      return;
    }

    // PDF textLayer 위 문장 감지
    updateDirectEquationHover(e);
    updateDirectFigureHover(e);
    const referenceMarker = e.target.closest('.citation-marker-box, .figure-ref-marker-box')
    if (referenceMarker && focusModeController.settings.enabled) {
      prepareFocusPreview(referenceMarker)
      return
    }
    const detected = detectSentenceAtMouse(e);
    if (!detected) {
      focusModeController.leave()
      // textLayer 밖으로 나가면 호버 클리어
      if (currentHoverPage !== null) {
        const pw = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${currentHoverPage}"]`);
        if (pw) {
          const ov = pw.querySelector('.pdf-highlight-overlay');
          if (ov) clearOverlayBoxes(ov, 'sentence-hover-box', 'sentence-equation-box');
        }
        viewerScrollContainer.querySelectorAll('.sentence-highlight').forEach(el => el.classList.remove('sentence-highlight'));
        currentHoverPage = null;
        currentHoverSentenceIdx = null;
        if (sentenceHoverTimer) { clearTimeout(sentenceHoverTimer); sentenceHoverTimer = null; }
      }
      if (!annSpan) hideAnnHoverTooltipWithDelay();
      return;
    }

    const { pageNum, sentenceRange } = detected;
    const hoverSentenceIdx = sentenceRange.originalSentenceIdx ?? sentenceRange.sentenceIdx;
    annSpan = findAnnotationOverlayAtPoint(pageNum, e.clientX, e.clientY);
    if (annSpan) showAnnHoverTooltipForSpan(annSpan);
    const isSame = (currentHoverPage === pageNum && currentHoverSentenceIdx === hoverSentenceIdx);

    // 하이라이트/밑줄 span 위가 아니면서 해당 문장에 메모가 있는 경우 - 메모 전용 호버 툴팁 노출
    // (메모는 pointer-events:none 오버레이로 그려지므로 span hover로는 감지할 수 없어 문장 단위로 감지)
    // isSame일 때는 이미 같은 문장에 대해 처리했으므로 매 mousemove마다 다시 조회하지 않는다.
    if (!annSpan && !isSame) {
      const sentenceIdx = hoverSentenceIdx;
      const memo = lookupMemoForSentence(pageNum, sentenceIdx);
      if (memo) {
        showAnnHoverTooltipForMemoSentence(pageNum, sentenceRange, sentenceIdx, memo);
      } else {
        hideAnnHoverTooltipWithDelay();
      }
    }

    if (isSame) {
      if (dwellInterrupted && !annSpan) startDwellSelection(pageNum, sentenceRange)
      focusModeController.focus(focusRef(pageNum, sentenceRange, detected.charIdx))
      return
    }

    // 이전 페이지 호버 클리어
    if (currentHoverPage !== null && currentHoverPage !== pageNum) {
      const pw = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${currentHoverPage}"]`);
      if (pw) {
        const ov = pw.querySelector('.pdf-highlight-overlay');
        if (ov) clearOverlayBoxes(ov, 'sentence-hover-box', 'sentence-equation-box');
      }
    }

    currentHoverPage = pageNum;
    currentHoverSentenceIdx = hoverSentenceIdx;
    focusModeController.focus(focusRef(pageNum, sentenceRange, detected.charIdx));

    applyHoverHighlight(pageNum, sentenceRange);

    // 700ms 드웰 선택 (뷰어 설정에서 꺼져있지 않은 경우에만)
    if (!annSpan && !state.hoverSelectionDisabled && !state.disableHoverTooltip) {
      startDwellSelection(pageNum, sentenceRange);
    }
  });

  // mouseover: trans-sentence 호버 처리 (기존 방식 유지)
  function handleViewerMouseOver(e) {
    if (state.isSelectionDragging || isViewerScrolling()) return;
    try {
      const annSpan = e.target.closest('.pdf-annotation-highlight, .pdf-annotation-underline');
      if (annSpan) showAnnHoverTooltipForSpan(annSpan);

      const transSent = e.target.closest('.trans-sentence');
      if (!transSent) return;

      const pageWrapper = transSent.closest('.trans-page-block');
      if (!pageWrapper) return;
      const pageNum = parseInt(pageWrapper.dataset.page, 10);
      if (isNaN(pageNum)) return;
      const sentenceIdx = parseInt(transSent.dataset.sentenceIdx, 10);
      if (isNaN(sentenceIdx)) return;
      focusModeController.focus(translationFocusRef(pageNum, sentenceIdx, transSent, e));
      focusModeController.cancelLeave();

      // 번역 패널 호버 → PDF 오버레이 하이라이트
      // 볼드(**...**) 등으로 한 문장이 여러 DOM 노드에 걸쳐 쪼개진 경우, 같은
      // sentenceIdx를 가진 .trans-sentence 조각이 여러 개 존재한다 - 커서 아래
      // 조각 하나만 하이라이트하면 문장의 나머지 조각이 하이라이트되지 않으므로,
      // 같은 문장에 속한 조각을 전부 찾아 함께 하이라이트한다.
      viewerScrollContainer.querySelectorAll('.sentence-highlight').forEach(el => el.classList.remove('sentence-highlight'));
      pageWrapper.querySelectorAll(`.trans-sentence[data-sentence-idx="${sentenceIdx}"]`).forEach(el => el.classList.add('sentence-highlight'));

      const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum];
      if (sentenceRanges) {
        const sRange = mappedSentenceRange(sentenceRanges, sentenceIdx);
        if (sRange) {
          const pw = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`);
          if (pw) {
            const ov = getOrCreateOverlay(pw);
            clearOverlayBoxes(ov, 'sentence-hover-box', 'sentence-equation-box');
            const textLayer = pw.querySelector('.textLayer');
            if (textLayer) {
              const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
              if (vtm) {
                const rects = getSentenceRects(sRange, vtm, textLayer);
                renderSentenceOverlay(ov, rects, 'sentence-hover-box');
              }
            }
          }
        }
      }
    } catch(err) { /* no-op */ }
  }
  viewerScrollContainer.addEventListener('mouseover', handleViewerMouseOver);

  // mouseout: 호버 클리어
  viewerScrollContainer.addEventListener('mouseout', (e) => {
    if (state.isSelectionDragging || isViewerScrolling()) return;
    try {
      const annSpan = e.target.closest('.pdf-annotation-highlight, .pdf-annotation-underline');
      if (annSpan) {
        if (!e.relatedTarget || !e.relatedTarget.closest('#ann-hover-tooltip')) {
          hideAnnHoverTooltipWithDelay();
        }
      }
      // trans-sentence mouseout 처리
      const transSent = e.target.closest('.trans-sentence');
      if (transSent && !e.relatedTarget?.closest('.trans-sentence')) {
        focusModeController.leave();
        viewerScrollContainer.querySelectorAll('.sentence-highlight').forEach(el => el.classList.remove('sentence-highlight'));
        if (currentHoverPage !== null) {
          const pw = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${currentHoverPage}"]`);
          if (pw) {
            const ov = pw.querySelector('.pdf-highlight-overlay');
            if (ov) clearOverlayBoxes(ov, 'sentence-hover-box', 'sentence-equation-box');
          }
        }
      }
    } catch (err) { /* no-op */ }
  });
  viewerScrollContainer.addEventListener('mouseleave', () => {
    clearHoveredEquationRegion()
    clearHoveredFigureRegion()
    // 지나친 문장의 드웰이 남아 있으면 마우스가 옮겨 간 미리보기 뒤에 문장 메뉴가 뜬다.
    if (sentenceHoverTimer) { clearTimeout(sentenceHoverTimer); sentenceHoverTimer = null; dwellInterrupted = true }
  });

  // 클릭: PDF textLayer 클릭 → active 하이라이트 + 번역 스크롤
  //        trans-sentence 클릭 → PDF 스크롤
  viewerScrollContainer.addEventListener('click', (e) => {
    try {
      state.hoverSelectionDisabled = true;
      if (sentenceHoverTimer) { clearTimeout(sentenceHoverTimer); sentenceHoverTimer = null; }

      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;

      // ── trans-sentence 클릭 ──
      const transSent = e.target.closest('.trans-sentence');
      if (transSent) {
        const pageWrapper = transSent.closest('.trans-page-block');
        if (!pageWrapper) return;
        const pageNum = parseInt(pageWrapper.dataset.page, 10);
        if (isNaN(pageNum)) return;
        const sentenceIdx = parseInt(transSent.dataset.sentenceIdx, 10);
        if (focusModeController.settings.enabled) { focusModeController.togglePin(translationFocusRef(pageNum, sentenceIdx, transSent, e)); transSent.setAttribute('aria-pressed', String(focusModeController.pinned)); }
        if (isNaN(sentenceIdx)) return;

        const sentenceRanges = state.pdfPageSentences && state.pdfPageSentences[pageNum];
        if (!sentenceRanges) return;

        const sRange = mappedSentenceRange(sentenceRanges, sentenceIdx);
        if (!sRange) return;

        applyActiveHighlight(pageNum, sRange);

        // PDF 영역으로 스크롤
        const vtm = state.virtualTextMaps && state.virtualTextMaps[pageNum];
        const pw = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${pageNum}"]`);
        if (vtm && pw) {
          const textLayer = pw.querySelector('.textLayer');
          if (textLayer) {
            const rects = getSentenceRects(sRange, vtm, textLayer);
            if (rects.length > 0) {
              // 해당 pageWrapper가 뷰포트에 없으면 스크롤
              pw.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });

              // pulse 애니메이션
              const overlay = getOrCreateOverlay(pw);
              renderSentenceOverlay(overlay, rects, 'sentence-pulse-box');
              setTimeout(() => clearOverlayBoxes(overlay, 'sentence-pulse-box'), 900);
            }
          }
        }
        return;
      }

      // ── PDF textLayer 클릭 ──
      if (!e.target.closest('.textLayer')) {
        // 비어있는 곳 클릭 → active 클리어
        applyActiveHighlight(null, null);
        return;
      }

      const detected = detectSentenceAtMouse(e);

      // 수식 클릭은 '수식 설명' 버튼과 같다. 번역 쪽으로 스크롤하면 미리보기가 닫히므로 문장 동작은 하지 않는다.
      const equationRegion = equationRegionAtPoint(e.target.closest('.pdf-page-wrapper'), e.clientX, e.clientY);
      const focusSettings = focusModeController.settings;
      if (equationRegion && !(focusSettings.enabled && focusSettings.hideOverlays)) {
        const explainBtn = equationRegion.querySelector('.pdf-equation-explain-btn');
        if (focusSettings.enabled && detected) {
          // Focus 모드는 고정된 문장에 속한 미리보기만 남기므로 수식의 문장을 고정하고 버튼을 그 문장에 묶는다.
          const { pageNum, sentenceRange, charIdx } = detected;
          Object.assign(explainBtn.dataset, { focusPage: pageNum, focusStart: charIdx, focusEnd: charIdx + 1 });
          const ref = focusRef(pageNum, sentenceRange, charIdx);
          if (!focusModeController.pinned || !focusModeController.sameRef(ref, focusModeController.current)) focusModeController.togglePin(ref);
        }
        explainBtn.click();
        return;
      }

      if (!detected) {
      focusModeController.leave()
        applyActiveHighlight(null, null);
        return;
      }

      const { pageNum, sentenceRange } = detected;
      if (focusModeController.settings.enabled) focusModeController.togglePin(focusRef(pageNum, sentenceRange, detected.charIdx));
      applyActiveHighlight(pageNum, sentenceRange);
      activeHighlightPage = pageNum;
      activeHighlightSentenceIdx = sentenceRange.sentenceIdx;

      // 번역 패널로 스크롤
      // 볼드 등으로 문장이 여러 조각으로 쪼개져 있을 수 있으므로 같은
      // sentenceIdx를 가진 조각을 모두 찾아 함께 펄스 처리한다.
      const transIdx = sentenceRange.sentenceIdx >= 10000 ? (sentenceRange.originalSentenceIdx ?? -1) : sentenceRange.sentenceIdx;
      if (transIdx >= 0) {
        const matches = viewerScrollContainer.querySelectorAll(
          `.trans-sentence[data-page="${pageNum}"][data-sentence-idx="${transIdx}"]`
        );
        if (matches.length > 0) {
          matches[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
          matches.forEach(match => {
            match.classList.add('sentence-pulse');
            setTimeout(() => match.classList.remove('sentence-pulse'), 1000);
          });
        }
      }
    } catch (err) {
      console.warn("click handler failed:", err);
    }
  });
}

// ── 영역 캡처 모드 (Manual Crop Tool) ──────────────────
let cropPurpose = 'question'
let captureGeneration = 0
let capturePending = false
const captureOverlays = createCaptureOverlayManager({
  host: viewerScreen, t,
  goToPage: page => scrollToPage(viewerScrollContainer, page),
  restoreFocus: () => pinCaptureBtn?.focus(),
})
function clearPinnedCaptures() {
  captureGeneration++
  setCapturePending(false)
  captureOverlays.clear()
  toggleCropMode(false)
}
function setCapturePending(pending) {
  capturePending = pending
  pinCaptureBtn.disabled = pending
  pinCaptureBtn.setAttribute('aria-busy', String(pending))
  $('capture-status').textContent = pending ? t('viewer:capture.loading') : ''
}
async function pinSelectedRegion(pageNum, region) {
  const generation = captureGeneration
  const sessionId = state.sessionId
  toggleCropMode(false)
  setCapturePending(true)
  try {
    const blob = await renderPinnedCapture(pageNum, region)
    if (generation !== captureGeneration || sessionId !== state.sessionId) return
    if (!captureOverlays.add(blob, pageNum)) showToast(t('viewer:capture.limit'), 'info')
  } catch (error) {
    if (generation === captureGeneration) showToast(t('viewer:capture.error'), 'error')
  } finally {
    if (generation === captureGeneration) setCapturePending(false)
  }
}
let keyboardCrop = null
function startKeyboardCrop() {
  const page = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${state.currentPage}"] .pdf-page-inner`)
  if (!page) { toggleCropMode(false); return }
  cropPageEl = page
  cropOverlay = document.createElement('div')
  cropOverlay.className = 'pdf-crop-overlay'
  cropOverlay.tabIndex = 0
  cropOverlay.setAttribute('role', 'group')
  cropOverlay.setAttribute('aria-label', t('viewer:capture.selection'))
  cropOverlay.setAttribute('aria-describedby', 'capture-selection-help')
  page.appendChild(cropOverlay)
  keyboardCrop = { left: 0.1, top: 0.1, width: 0.4, height: 0.2 }
  showToast(t('viewer:capture.keyboardHelp'), 'info')
  const update = () => {
    for (const [key, value] of Object.entries(keyboardCrop)) cropOverlay.style[key] = `${value * 100}%`
    $('capture-status').textContent = t('viewer:capture.selectionPosition', Object.fromEntries(Object.entries(keyboardCrop).map(([key, value]) => [key, Math.round(value * 100)])))
    cropOverlay.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  }
  cropOverlay.addEventListener('keydown', event => {
    if (!keyboardCrop) return
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      void pinSelectedRegion(Number(page.closest('.pdf-page-wrapper').dataset.page), { ...keyboardCrop })
      return
    }
    const dx = event.key === 'ArrowRight' ? 0.01 : event.key === 'ArrowLeft' ? -0.01 : 0
    const dy = event.key === 'ArrowDown' ? 0.01 : event.key === 'ArrowUp' ? -0.01 : 0
    if (!dx && !dy) return
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) {
      keyboardCrop.width = Math.max(0.02, Math.min(1 - keyboardCrop.left, keyboardCrop.width + dx))
      keyboardCrop.height = Math.max(0.02, Math.min(1 - keyboardCrop.top, keyboardCrop.height + dy))
    } else {
      keyboardCrop.left = Math.max(0, Math.min(1 - keyboardCrop.width, keyboardCrop.left + dx))
      keyboardCrop.top = Math.max(0, Math.min(1 - keyboardCrop.height, keyboardCrop.top + dy))
    }
    update()
  })
  update()
  cropOverlay.focus({ preventScroll: true })
}
let isCropping = false
let cropStart = { x: 0, y: 0 }
let cropOverlay = null
let cropPageEl = null

let suppressCropClick = false
window.addEventListener('mousedown', () => { suppressCropClick = false }, true)
window.addEventListener('click', event => {
  if (!suppressCropClick && cropPurpose === 'question' && event.target.closest('.pdf-figure-overlay')) return
  if (!suppressCropClick && !(state.isCropMode && event.target.closest('.pdf-page-inner'))) return
  suppressCropClick = false
  event.preventDefault()
  event.stopImmediatePropagation()
}, true)

function initCropTool() {
  const container = viewerScrollContainer
  if (!container) return

  container.addEventListener('mousedown', (e) => {
    if (!state.isCropMode || e.button !== 0) return
    if (cropPurpose === 'question' && e.target.closest('.pdf-figure-overlay')) return
    const pageInner = e.target.closest('.pdf-page-inner')
    if (!pageInner) return

    e.preventDefault()
    e.stopImmediatePropagation()
    if (keyboardCrop) { keyboardCrop = null; cropOverlay?.remove(); cropOverlay = null }

    isCropping = true
    cropPageEl = pageInner

    const rect = pageInner.getBoundingClientRect()
    cropStart.x = e.clientX - rect.left
    cropStart.y = e.clientY - rect.top

    cropOverlay = pageInner.querySelector('.pdf-crop-overlay')
    if (!cropOverlay) {
      cropOverlay = document.createElement('div')
      cropOverlay.className = 'pdf-crop-overlay'
      pageInner.appendChild(cropOverlay)
    }

    const local = pageCoordinates(pageInner).rectToLocal({ left: e.clientX, top: e.clientY, width: 0, height: 0 })
    cropOverlay.style.left = `${local.left}px`
    cropOverlay.style.top = `${local.top}px`
    cropOverlay.style.width = '0px'
    cropOverlay.style.height = '0px'
    cropOverlay.style.display = 'block'
  }, true)

  document.addEventListener('mousemove', (e) => {
    if (!state.isCropMode || !isCropping || !cropPageEl || !cropOverlay) return

    const rect = cropPageEl.getBoundingClientRect()
    const currentX = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
    const currentY = Math.max(0, Math.min(rect.height, e.clientY - rect.top))

    const left = Math.min(cropStart.x, currentX)
    const top = Math.min(cropStart.y, currentY)
    const width = Math.abs(cropStart.x - currentX)
    const height = Math.abs(cropStart.y - currentY)

    const local = pageCoordinates(cropPageEl).rectToLocal({ left: rect.left + left, top: rect.top + top, width, height })
    cropOverlay.style.left = `${local.left}px`
    cropOverlay.style.top = `${local.top}px`
    cropOverlay.style.width = `${local.width}px`
    cropOverlay.style.height = `${local.height}px`
  })

  document.addEventListener('mouseup', async (e) => {
    if (!state.isCropMode || !isCropping || !cropPageEl || !cropOverlay) return
    isCropping = false
    suppressCropClick = true

    const rect = cropPageEl.getBoundingClientRect()
    const currentX = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
    const currentY = Math.max(0, Math.min(rect.height, e.clientY - rect.top))

    const left = Math.min(cropStart.x, currentX)
    const top = Math.min(cropStart.y, currentY)
    const width = Math.abs(cropStart.x - currentX)
    const height = Math.abs(cropStart.y - currentY)

    cropOverlay.style.display = 'none'

    if (width < 10 || height < 10) {
      cropPageEl = null
      return
    }

    const wrapper = cropPageEl.closest('.pdf-page-wrapper')
    const pageNum = wrapper ? parseInt(wrapper.dataset.page) : 1

    const region = {
      left: left / rect.width, top: top / rect.height,
      width: width / rect.width, height: height / rect.height,
    }
    if (cropPurpose === 'pin') {
      await pinSelectedRegion(pageNum, region)
      return
    }

    const sessionId = state.sessionId
    const pageEl = cropPageEl
    cropPageEl = null
    toggleCropMode(false)
    try {
      let base64Img = await renderRegionDataUrl(pageNum, region)
      if (state.sessionId !== sessionId) return
      if (!base64Img) {
        const canvas = pageEl.querySelector('canvas')
        if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
          showToast(t('viewer:capture.error'), 'error')
          return
        }
        const dprScaleX = canvas.width / rect.width
        const dprScaleY = canvas.height / rect.height

        const leftPx = left * dprScaleX
        const topPx = top * dprScaleY
        const widthPx = width * dprScaleX
        const heightPx = height * dprScaleY

        const tempCanvas = document.createElement('canvas')
        try {
          const ctx = tempCanvas.getContext('2d')
          tempCanvas.width = widthPx
          tempCanvas.height = heightPx

          ctx.drawImage(
            canvas,
            leftPx, topPx, widthPx, heightPx,
            0, 0, widthPx, heightPx
          )

          base64Img = tempCanvas.toDataURL('image/png')
        } finally {
          tempCanvas.width = tempCanvas.height = 0
        }
      }
      askAIAssistantImage(base64Img, pageNum)
    } catch (err) {
      console.error("Manual crop failed:", err)
      showToast(t('viewer:capture.error'), 'error')
    }
  })
}

function toggleCropMode(forceState, purpose = cropPurpose) {
  cropPurpose = purpose
  state.isCropMode = forceState !== undefined ? forceState : !state.isCropMode

  if (state.isCropMode) {
    viewerScrollContainer.classList.add('crop-mode')
    captureAreaBtn?.classList.toggle('active', cropPurpose === 'question')
    pinCaptureBtn?.classList.toggle('active', cropPurpose === 'pin')
    pinCaptureBtn?.setAttribute('aria-pressed', String(cropPurpose === 'pin'))
    showToast(cropPurpose === 'pin' ? t('viewer:capture.select') : t('viewer:capture.questionSelect'), 'info')
  } else {
    viewerScrollContainer.classList.remove('crop-mode')
    captureAreaBtn?.classList.remove('active')
    pinCaptureBtn?.classList.remove('active')
    pinCaptureBtn?.setAttribute('aria-pressed', 'false')
    isCropping = false
    keyboardCrop = null
    $('capture-status').textContent = ''
    cropPageEl = null
    cropOverlay = null
    document.querySelectorAll('.pdf-crop-overlay').forEach(el => el.remove())
  }
}

// 영역 캡처 버튼 리스너 등록
if (captureAreaBtn) {
  captureAreaBtn.addEventListener('click', () => {
    if (!state.sessionId) {
      showToast(documentUiCopy("논문을 먼저 업로드하거나 선택해주세요.", state.currentDocumentMode), "error")
      return
    }
    toggleCropMode(!(state.isCropMode && cropPurpose === 'question'), 'question')
  })
}

pinCaptureBtn?.addEventListener('click', event => {
  if (!state.sessionId || !viewerScrollContainer.querySelector('.pdf-page-inner')) {
    showToast(t('viewer:capture.pdfRequired'), 'info')
    return
  }
  if (capturePending) { showToast(t('viewer:capture.loading'), 'info'); return }
  if (captureOverlays.full) { showToast(t('viewer:capture.limit'), 'info'); return }
  toggleCropMode(!(state.isCropMode && cropPurpose === 'pin'), 'pin')
  if (state.isCropMode && event.detail === 0) startKeyboardCrop()
})
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !state.isCropMode) return
  event.preventDefault()
  event.stopImmediatePropagation()
  const button = cropPurpose === 'pin' ? pinCaptureBtn : captureAreaBtn
  toggleCropMode(false)
  button?.focus()
}, true)
window.addEventListener('blur', () => { if (state.isCropMode) toggleCropMode(false) })

// 캡처 툴 초기화 실행
initCropTool()

// ── 번역 창 접기 및 너비 크기 조절 (드래그/버튼 연동) ──────────────────────
function updateTransPaneWidth(newWidth) {
  currentTransPaneWidth = Math.max(320, Math.min(newWidth, 820))
  document.documentElement.style.setProperty('--trans-pane-width', `${currentTransPaneWidth}px`)
  localStorage.setItem('trans-pane-width', currentTransPaneWidth)
}

// 드래그 리사이저 핸들 조작 바인딩 (이벤트 위임)
let isResizingTrans = false
let resizerStartX = 0
let resizerStartWidth = 0

viewerScrollContainer.addEventListener('mousedown', (e) => {
  const handle = e.target.closest('.trans-resizer-handle')
  if (!handle) return
  if (e.target.closest('.trans-collapse-btn')) return // 접기 버튼 클릭은 무시
  if (isTransPaneCollapsed) return // 접혀있는 상태에서는 드래그 금지

  isResizingTrans = true
  resizerStartX = e.clientX
  resizerStartWidth = currentTransPaneWidth
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  document.body.classList.add('resizing-trans')
})

function triggerMemosRedraw() {
  document.querySelectorAll('.pdf-page-wrapper').forEach(wrapper => {
    const pageNum = parseInt(wrapper.dataset.page, 10)
    if (!isNaN(pageNum)) {
      const allMemos = loadMemos(state.sessionId)
      const pageMemos = allMemos[`page_${pageNum}`] || []
      pageMemos.forEach(memo => {
        updateMemoConnectorLine(wrapper, memo)
      })
    }
  })
}

document.addEventListener('mousemove', (e) => {
  if (!isResizingTrans) return
  // 우측에 배치되어 있으므로 오른쪽으로 당기면(dx가 양수) 커지고, 왼쪽으로 밀면 작아짐
  const dx = e.clientX - resizerStartX
  updateTransPaneWidth(resizerStartWidth + dx)
  triggerMemosRedraw()
})

document.addEventListener('mouseup', () => {
  if (isResizingTrans) {
    isResizingTrans = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    document.body.classList.remove('resizing-trans')
  }
})

window.addEventListener('resize', triggerMemosRedraw)

// 페이지 번역 및 인라인 접기/펴기 버튼 클릭 이벤트 바인딩 (이벤트 위임)
viewerScrollContainer.addEventListener('click', (e) => {
  const translateBtn = e.target.closest('.translate-page-btn')
  if (translateBtn) {
    e.stopPropagation()
    const pageNum = Number.parseInt(translateBtn.dataset.page, 10)
    if (state.effectiveReadingMode === 'source_only') {
      setDocumentReadingMode('bilingual').catch(err => showToast(err.message, 'error'))
      return
    }
    if (Number.isInteger(pageNum)) translatePage(pageNum)
    return
  }

  const btn = e.target.closest('.trans-collapse-btn')
  if (!btn) return
  e.stopPropagation()

  if (state.effectiveReadingMode === 'source_only') {
    if (state.companionTabOpen) {
      closeSourceOnlyCompanionPane()
    } else {
      const fallbackTab = getResolvedSourceLanguage() === 'en'
        ? 'easy-english'
        : (!state.disableInsights ? 'summary' : null)
      if (fallbackTab) openSourceOnlyCompanionTab(fallbackTab)
    }
    return
  }

  isTransPaneCollapsed = !isTransPaneCollapsed
  document.body.classList.toggle('collapse-translation', isTransPaneCollapsed)
  localStorage.setItem('trans-pane-collapsed', isTransPaneCollapsed)
  syncTransCollapseButtons(isTransPaneCollapsed)

  showToast(isTransPaneCollapsed ? '번역 창이 접혔습니다.' : '번역 창이 펼쳐졌습니다.', 'info')

});

// 초기 로드 시 localStorage 상태 복원 및 초기화 실행
(function initTransPaneControls() {
  const savedCollapsed = localStorage.getItem('trans-pane-collapsed') === 'true'
  const savedWidth = parseInt(localStorage.getItem('trans-pane-width')) || 620

  updateTransPaneWidth(savedWidth)

  if (savedCollapsed) {
    isTransPaneCollapsed = true
    document.body.classList.add('collapse-translation')
  }
})()

// ── 해시 라우팅 및 뒤로가기 제어 ──────────────────────
function viewerAnnotationTargetFromParams(params) {
  const page = parseInt(params.get('page'), 10)
  if (!Number.isInteger(page) || page < 1) return null
  const toOptionalInt = (key) => {
    const raw = params.get(key)
    if (raw === null) return null
    const value = parseInt(raw, 10)
    return Number.isInteger(value) && value >= 0 ? value : null
  }
  return {
    page,
    kind: params.get('kind') || null,
    memoId: params.get('memoId') || null,
    startOffset: toOptionalInt('start'),
    endOffset: toOptionalInt('end'),
    quote: params.get('quote') || null,
    occurrence: Math.max(1, parseInt(params.get('occurrence'), 10) || 1),
  }
}

let activeViewerAnnotationTarget = null

function markViewerAnnotationTarget() {
  if (!activeViewerAnnotationTarget) return null
  const targetEl = findViewerAnnotationElement(activeViewerAnnotationTarget)
  if (!targetEl) return null
  viewerScrollContainer.querySelectorAll('[data-viewer-note-jump-target="true"]').forEach(el => {
    delete el.dataset.viewerNoteJumpTarget
  })
  targetEl.dataset.viewerNoteJumpTarget = 'true'
  targetEl.classList.add('viewer-note-jump-target')
  setTimeout(() => targetEl.classList.remove('viewer-note-jump-target'), 1800)
  return targetEl
}

function findViewerAnnotationElement(target) {
  const pageWrapper = viewerScrollContainer.querySelector(`.pdf-page-wrapper[data-page="${target.page}"]`)
  if (!pageWrapper) return null
  if (target.memoId) {
    const memoId = CSS.escape(target.memoId)
    return pageWrapper.querySelector(`.sentence-memo-box[data-memo-id="${memoId}"]`)
      || pageWrapper.querySelector(`.pdf-sentence-has-memo[data-memo-id="${memoId}"]`)
      || pageWrapper.querySelector(`.floating-memo[data-id="${memoId}"]`)
  }
  if ((target.kind === 'highlight' || target.kind === 'underline') && target.startOffset !== null) {
    const className = target.kind === 'highlight' ? 'pdf-annotation-highlight' : 'pdf-annotation-underline'
    return Array.from(pageWrapper.querySelectorAll(`.${className}[data-start-offset]`)).find(el => {
      if (Number(el.dataset.startOffset) !== target.startOffset) return false
      return target.endOffset === null || Number(el.dataset.endOffset) === target.endOffset
    }) || null
  }
  return null
}

async function navigateToViewerAnnotation(target) {
  if (!target || target.page > state.totalPages) return
  window.__easypaperDocument?.rememberReference()
  activeViewerAnnotationTarget = target
  const section = viewerScrollContainer.querySelector(`.article-unit[data-unit-index="${target.page}"]`)
  if (section) {
    const memo = target.memoId && section.querySelector(`[data-memo-id="${CSS.escape(target.memoId)}"]`)
    ;(memo || section).scrollIntoView({ block: memo ? 'center' : 'start', behavior: 'instant' })
    return
  }
  scrollToPage(viewerScrollContainer, target.page, { instant: true })
  if (target.quote) {
    await locateTermInPdf(target.page, target.quote, target.occurrence)
    return
  }

  const hasExactAnchor = target.memoId || target.startOffset !== null
  if (!hasExactAnchor) return
  const deadline = Date.now() + 4000
  let targetEl = findViewerAnnotationElement(target)
  while (!targetEl && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50))
    targetEl = findViewerAnnotationElement(target)
  }
  if (!targetEl) return

  targetEl = markViewerAnnotationTarget() || targetEl
  targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
}

async function handleRouting() {
  if (tabWorkspace) return tabWorkspace.route(location.hash)
  if (isDocumentRuntime && window.__easypaperDocument?.ready) {
    const requestedId = new URLSearchParams(location.hash.split('?')[1]).get('id')
    if (!location.hash.startsWith('#viewer?') || requestedId !== state.sessionId) { notifyWorkspace('navigate', location.hash); return }
  }
  try {
    const hash = location.hash
    console.log("[Router] handleRouting triggered. Current hash:", hash)

    if (hash.startsWith('#viewer?id=')) {
      const params = new URLSearchParams(hash.slice('#viewer?'.length))
      const docId = params.get('id')
      const annotationTarget = viewerAnnotationTargetFromParams(params)
      activeViewerAnnotationTarget = annotationTarget
      if (docId) {
        if (state.sessionId === docId && viewerScreen.classList.contains('active')) {
          console.log("[Router] Viewer already active for document:", docId)
          if (annotationTarget) await navigateToViewerAnnotation(annotationTarget)
          return
        }
        console.log("[Router] Routing to viewer for document:", docId)
        notifyWorkspace('load-progress', { stage: 'metadata', percent: 10 })
        const doc = await fetchLibraryDoc(docId)
        if (doc) {
          await openFromLibrary(doc, false)
          if (annotationTarget && state.sessionId === docId) await navigateToViewerAnnotation(annotationTarget)
          return
        }
      }
      location.hash = 'library'
    } else if (hash.startsWith('#compare?ids=')) {
      const ids = (hash.split('?ids=')[1] || '').split(',').map(decodeURIComponent)
      location.hash = 'library'
      await openCompareChat(ids)
    } else if (hash.startsWith('#chat?id=')) {
      // A paper's latest conversation opens inside the AI Chats page.
      pendingChatDoc = new URLSearchParams(hash.slice('#chat?'.length)).get('id')
      location.hash = 'chats'
    } else {
      let rawPage = hash.replace('#', '') || 'dashboard'
      const queryIdx = rawPage.indexOf('?')
      let subviewParam = null
      let paper2codeDocParam = null
      let whiteboardSeedParam = null
      let artifactParam = null
      if (queryIdx !== -1) {
        const queryStr = rawPage.slice(queryIdx + 1)
        rawPage = rawPage.slice(0, queryIdx)
        const params = new URLSearchParams(queryStr)
        subviewParam = params.get('subview') || params.get('view')
        if (rawPage === 'paper2code') paper2codeDocParam = params.get('doc')
        if (rawPage === 'whiteboard') whiteboardSeedParam = params.get('seed')
        if (rawPage === 'chats') artifactParam = params.get('artifact')
      }
      if (rawPage === 'heatmap') {
        rawPage = 'graph'
        subviewParam = 'heatmap'
      }
      if (subviewParam) {
        sessionStorage.setItem('easypaper_graph_subview', subviewParam)
      }
      if (paper2codeDocParam) {
        sessionStorage.setItem(PAPER2CODE_DOC_HANDOFF_KEY, paper2codeDocParam)
      }
      if (whiteboardSeedParam) {
        sessionStorage.setItem('easypaper_whiteboard_seed', whiteboardSeedParam)
      }
      if (rawPage === 'chats' && artifactParam) {
        if (!viewerScreen.classList.contains('active') && libraryScreen.classList.contains('active') && state.currentWorkspacePage === 'chats' && aiChatsPageModule?.openArtifactInChats) {
          const opened = await aiChatsPageModule.openArtifactInChats(artifactParam)
          if (opened) return
        }
        pendingChatArtifact = artifactParam
      }
      const pageId = rawPage
      if (pageId === 'library' && history.state?.screen === 'library' && history.state?.page === 'library') {
        activeLibraryFolderId = history.state.libraryFolderId || null
        if (!isMinimalUi()) {
          activeCategoryFilter = 'ALL'
          activeUserTagFilter = null
        }
      }
      console.log("[Router] Routing to workspace page:", pageId, "Viewer active:", viewerScreen.classList.contains('active'), "Library active:", libraryScreen.classList.contains('active'))
      if (viewerScreen.classList.contains('active') || !libraryScreen.classList.contains('active')) {
        await showLibraryScreen(false, WORKSPACE_PAGES.includes(pageId) ? pageId : 'dashboard')
      } else if (WORKSPACE_PAGES.includes(pageId) && (state.currentWorkspacePage !== pageId || subviewParam || paper2codeDocParam || whiteboardSeedParam || artifactParam)) {
        await showWorkspacePage(pageId, { pushState: false })
      }
    }
  } catch (err) {
    console.error("[Router] Error in handleRouting:", err)
    if (isDocumentRuntime) showDocumentLoadError(err)
  }
}

window.addEventListener('popstate', (e) => {
  console.log("[Router] popstate fired. state:", e.state)
  const isLibraryHistory = e.state?.screen === 'library' && e.state?.page === 'library'
  const isLegacyLibraryRoot = !e.state?.screen && location.hash === '#library'
  if (isLibraryHistory || isLegacyLibraryRoot) {
    const requestedFolderId = e.state?.libraryFolderId || null
    const canValidateFolder = state.currentWorkspacePage === 'library'
    const leftFolderId = activeLibraryFolderId
    const folderExists = !requestedFolderId || !canValidateFolder || libraryFolders.some(folder => folder.id === requestedFolderId)
    activeLibraryFolderId = folderExists ? requestedFolderId : null
    if (requestedFolderId && !folderExists) {
      history.replaceState({ ...(e.state || {}), screen: 'library', page: 'library', libraryFolderId: null }, '', location.href)
    }
    if (!isMinimalUi()) {
      activeCategoryFilter = 'ALL'
      activeUserTagFilter = null
    }
    clearDocSelection()
    if (state.currentWorkspacePage === 'library') {
      filterLibraryCards(currentLibraryDocs)
      renderFolderNavigation(currentLibraryDocs)
      focusLeftFolder(leftFolderId)
    }
  }
  handleRouting()
})

window.addEventListener('hashchange', () => {
  console.log("[Router] hashchange fired")
  handleRouting()
})

// ── 논문 목차(Outline) 제어 및 바인딩 ─────────────────
async function loadPDFOutline({ preparing = false } = {}) {
  if (!outlineContent) return
  const docId = state.sessionId
  const generation = documentOpenGeneration
  const isCurrent = () => state.sessionId === docId && documentOpenGeneration === generation
  outlineContent.innerHTML = '<div style="font-size:12px; color:var(--text-muted); text-align:center; padding:20px;">목차 로드 중…</div>'

  // AI summary buttons keep their sparkles icon across label changes.
  const setAiLabel = (button, label) => { button.innerHTML = icon('alignLeft', 14, 'aria-hidden="true"'); button.append(label) }
  const waitForSummary = async (chapter, button, result) => {
    button.disabled = true
    setAiLabel(button, t('viewer:chapter.summarizing'))
    try {
      let response = await getChapterSummaryAPI(state.sessionId, chapter.id)
      while (response.status !== 'completed') {
        if (['failed', 'cancelled'].includes(response.status)) throw new Error(t('viewer:chapter.taskFailed'))
        await new Promise(resolve => setTimeout(resolve, 1200))
        response = await getChapterSummaryAPI(state.sessionId, chapter.id)
      }
      result.hidden = false
      result.innerHTML = renderChapterSummaryHtml(response.summary, { title: chapter.title, keyPoints: t('viewer:chapter.keyPoints'), terms: t('viewer:chapter.terms'), limitations: t('viewer:chapter.limitations') })
      const chapterSummaryLang = response?.target_lang || response?.summary?.target_lang || getTranslationOptions().targetLang
      applyLanguageAttributes(result, chapterSummaryLang)
      result.querySelectorAll('.outline-summary-detail').forEach(node => applyLanguageAttributes(node, chapterSummaryLang))
      setAiLabel(button, t('viewer:chapter.viewAgain'))
    } catch (error) {
      showToast(error.message || t('viewer:chapter.failed'), 'error')
      setAiLabel(button, t('viewer:chapter.retry'))
    } finally { button.disabled = false }
  }

  try {
    const [outline, chapterData] = await Promise.all([
      getPDFOutline(),
      preparing ? Promise.resolve({ status: 'preparing', chapters: [] })
        : getDocumentChaptersAPI(state.sessionId).catch(() => ({ status: 'unavailable', chapters: [] })),
    ])
    if (!isCurrent()) return
    outlineContent.innerHTML = ''

    if (chapterData.status === 'available') {
      if (outline?.length) renderOutlineTree(outlineContent, outline, page => scrollToPage(viewerScrollContainer, page))
      const fullButton = document.createElement('button')
      fullButton.type = 'button'; fullButton.className = 'btn btn-secondary outline-full-summary-btn ai-action-btn is-sm'
      setAiLabel(fullButton, t('viewer:chapter.full'))
      const cancelFullButton = document.createElement('button')
      cancelFullButton.type = 'button'; cancelFullButton.className = 'btn btn-secondary outline-full-summary-cancel-btn'; cancelFullButton.hidden = true
      cancelFullButton.textContent = t('viewer:chapter.cancel')
      let activeFullTaskId = null
      let fullCancelRequested = false
      cancelFullButton.addEventListener('click', async () => {
        if (!activeFullTaskId) return
        cancelFullButton.disabled = true
        try {
          await cancelDocumentTaskAPI(activeFullTaskId)
          fullCancelRequested = true
          showToast(t('viewer:chapter.cancelled'), 'info')
        }
        catch (error) { showToast(error.message || t('viewer:chapter.cancelFailed'), 'error'); cancelFullButton.disabled = false }
      })
      fullButton.addEventListener('click', async () => {
        fullCancelRequested = false
        try {
          const estimate = await getFullSummaryEstimateAPI(state.sessionId)
          const accepted = await showCustomConfirm(
            t('viewer:chapter.fullConfirm', { count: estimate.chapter_count, missing: estimate.missing_chapter_count, calls: estimate.estimated_llm_calls, tokens: estimate.estimated_input_tokens.toLocaleString() }),
            { title: t('viewer:chapter.fullTitle'), confirmText: t('viewer:chapter.fullStart'), danger: false },
          )
          if (!accepted) return
          fullButton.disabled = true; setAiLabel(fullButton, t('viewer:chapter.fullRunning'))
          let status = await startFullSummaryAPI(state.sessionId)
          activeFullTaskId = status.task_id || null
          cancelFullButton.hidden = !activeFullTaskId
          cancelFullButton.disabled = false
          while (status.status !== 'completed') {
            if (['failed', 'cancelled'].includes(status.status)) throw new Error(t('viewer:chapter.fullTaskFailed'))
            await new Promise(resolve => setTimeout(resolve, 1500))
            status = await getFullSummaryStatusAPI(state.sessionId)
          }
          const panel = document.createElement('div'); panel.className = 'outline-summary-result'
          panel.innerHTML = renderFullSummaryHtml(status.summary, { title: t('viewer:chapter.fullTitle'), keyPoints: t('viewer:chapter.keyPoints'), connections: t('viewer:chapter.connections'), limitations: t('viewer:chapter.limitations') })
          const fullSummaryLang = status?.target_lang || status?.summary?.target_lang || getTranslationOptions().targetLang
          applyLanguageAttributes(panel, fullSummaryLang)
          panel.querySelectorAll('.outline-summary-detail').forEach(node => applyLanguageAttributes(node, fullSummaryLang))
          fullButton.after(panel); setAiLabel(fullButton, t('viewer:chapter.fullView'))
        } catch (error) {
          if (!fullCancelRequested) showToast(error.message || t('viewer:chapter.fullFailed'), 'error')
          setAiLabel(fullButton, t('viewer:chapter.retry'))
        } finally {
          fullButton.disabled = false; cancelFullButton.hidden = true; activeFullTaskId = null; fullCancelRequested = false
        }
      })
      outlineContent.append(fullButton, cancelFullButton)
      chapterData.chapters.forEach(chapter => {
        const row = document.createElement('div'); row.className = 'outline-chapter-row'
        const nav = document.createElement('button'); nav.type = 'button'; nav.className = 'outline-item depth-0'
        nav.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${escapeHtml(chapter.title)}</span><small class="outline-chapter-pages">${chapter.start_page}–${chapter.end_page}</small>`
        nav.addEventListener('click', () => scrollToPage(viewerScrollContainer, chapter.start_page))
        nav.title = t('viewer:goToPage', { page: chapter.start_page })
        const summary = document.createElement('button'); summary.type = 'button'; summary.className = 'outline-summary-btn ai-action-btn is-sm'
        setAiLabel(summary, chapter.summary_status === 'completed' ? t('viewer:chapter.view') : t('viewer:chapter.summarize'))
        const result = document.createElement('div'); result.className = 'outline-summary-result'; result.hidden = true
        summary.addEventListener('click', () => waitForSummary(chapter, summary, result))
        row.append(nav, summary, result); outlineContent.appendChild(row)
      })
      return
    }

    const infoMsg = document.createElement('div')
    infoMsg.style.cssText = 'font-size:11px; color:var(--text-muted); padding:4px 10px 12px; border-bottom:1px solid var(--border); margin-bottom:8px; line-height:1.4;'
    infoMsg.innerHTML = `${icon('info', 12, 'style="vertical-align:-2px;margin-right:3px"')}${t('viewer:outline.noToc')} ${t('viewer:chapter.unavailable')}`
    if (!outline?.length) outlineContent.appendChild(infoMsg)
    const flat = outline?.length ? outline : Array.from({ length: state.totalPages }, (_, index) => ({ title: t('viewer:pageLabel', { page: index + 1 }), pageNum: index + 1 }))
    renderOutlineTree(outlineContent, flat, page => scrollToPage(viewerScrollContainer, page))
  } catch (err) {
    if (!isCurrent()) return
    console.error('Outline load error:', err)
    outlineContent.innerHTML = '<div style="font-size:12px; color:var(--error); text-align:center; padding:20px;">목차 로드 실패</div>'
  }
}

function hideOutlineSidebar({ restoreFocus = false } = {}) {
  if (outlineSidebar) {
    outlineSidebar.classList.add('hidden')
    if (outlineToggleBtn) {
      outlineToggleBtn.classList.remove('active')
      outlineToggleBtn.setAttribute('aria-expanded', 'false')
      if (restoreFocus) outlineToggleBtn.focus()
    }
  }
}

function showOutlineSidebar({ focusContent = false } = {}) {
  if (outlineSidebar) {
    outlineSidebar.classList.remove('hidden')
    if (outlineToggleBtn) {
      outlineToggleBtn.classList.add('active')
      outlineToggleBtn.setAttribute('aria-expanded', 'true')
    }
    // 포인터로 열 때 메모 textarea를 강제로 blur시키면 메모 렌더링 전환과
    // 패널 애니메이션이 겹쳐 깜빡인다. 키보드로 연 경우에만 탐색 위치를 옮긴다.
    if (focusContent) window.requestAnimationFrame(() => outlineContent?.querySelector('.outline-item:not(:disabled)')?.focus())
  }
}

// 목차 이벤트 바인딩
if (outlineToggleBtn) {
  outlineToggleBtn.setAttribute('aria-controls', 'outline-sidebar')
  outlineToggleBtn.setAttribute('aria-expanded', 'false')
  outlineToggleBtn.addEventListener('mousedown', (event) => {
    // 편집 중인 메모 위로 목차를 여는 포인터 동작은 textarea의 포커스를
    // 유지한다. 버튼의 click은 그대로 발생하므로 패널 토글에는 영향이 없다.
    if (outlineSidebar?.classList.contains('hidden')
        && document.activeElement?.classList.contains('floating-memo-textarea')) {
      event.preventDefault()
    }
  })
  outlineToggleBtn.addEventListener('click', (event) => {
    console.log("[Outline] Toggle button clicked. Sidebar:", outlineSidebar, "ToggleBtn:", outlineToggleBtn)
    if (!outlineSidebar) {
      showToast('목차 사이드바를 찾을 수 없습니다.', 'error')
      return
    }
    if (outlineSidebar.classList.contains('hidden')) {
      showOutlineSidebar({ focusContent: event.detail === 0 })
    } else {
      hideOutlineSidebar()
    }
  })
} else {
  console.error("[Outline] outlineToggleBtn is null!")
}
if (outlineCloseBtn) {
  outlineCloseBtn.addEventListener('click', () => hideOutlineSidebar({ restoreFocus: true }))
  outlineSidebar?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); hideOutlineSidebar({ restoreFocus: true }) }
  })
}

// ── 번역 문장 더블클릭 수동 수정 (Inline Edit) ──────
if (viewerScrollContainer) {
  viewerScrollContainer.addEventListener('dblclick', (e) => {
    const span = e.target.closest('.trans-sentence')
    if (!span) return

    e.preventDefault()
    e.stopPropagation()

    const pageNum = parseInt(span.dataset.page)
    const sentenceIdx = parseInt(span.dataset.sentenceIdx)
    if (isNaN(pageNum) || isNaN(sentenceIdx)) return

    const sessionId = state.sessionId
    const sentence = state.translationSentences?.[pageNum]?.[sentenceIdx]
    const originalText = sentence?.trans
    if (!originalText) return

    // Bold text and formulas split one sentence into several elements. Edit the
    // source text of the whole sentence in one box and hide the pieces meanwhile.
    const pieces = [...$(`trans-content-${pageNum}`).querySelectorAll(`.trans-sentence[data-sentence-idx="${sentenceIdx}"]`)]
    const editor = document.createElement('span')
    editor.className = 'inline-editing'
    editor.contentEditable = 'true'
    editor.textContent = originalText
    pieces[0].before(editor)
    pieces.forEach(piece => { piece.hidden = true })
    editor.focus()

    // 포커스 시 텍스트 맨 뒤에 캐럿 배치
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)

    let finished = false

    async function finishEdit(commit) {
      if (finished) return
      finished = true
      editor.contentEditable = 'false'
      const newText = editor.textContent.trim()
      const restore = () => {
        editor.remove()
        pieces.forEach(piece => { piece.hidden = false })
      }
      if (!commit || !newText || newText === originalText) return restore()

      try {
        const translation = state.translationCache[pageNum]
        if (!translation?.includes(originalText)) throw new Error('Edited sentence is no longer in the translation')
        const updated = translation.replace(originalText, () => newText)
        const sentences = state.translationSentences[pageNum].map((item, index) => (
          index === sentenceIdx ? { ...item, trans: newText } : item
        ))
        await updateLibraryTranslation(sessionId, pageNum, { translation: updated, sentences }, getTranslationOptions())
        showToast('문장 번역이 수정되어 저장되었습니다.', 'success')
        restore()
        if (state.sessionId !== sessionId || state.translationCache[pageNum] !== translation) return
        state.translationSentences[pageNum] = sentences
        state.translationCache[pageNum] = updated
        renderTransContent(pageNum, updated)
      } catch (err) {
        console.error("Failed to save edited translation:", err)
        showToast('번역 수정 저장 실패', 'error')
        restore()
      }
    }

    editor.addEventListener('keydown', (evt) => {
      if (evt.isComposing) return
      if (evt.key === 'Enter') {
        evt.preventDefault()
        finishEdit(true)
      } else if (evt.key === 'Escape') {
        evt.preventDefault()
        finishEdit(false)
      }
    })

    editor.addEventListener('blur', () => {
      finishEdit(true)
    })
  })
}

function setModalVisible(modal, visible, focusTarget = null) {
  if (!modal) return
  if (visible) {
    openOverlayModal(modal)
    // At once, not in the next frame: each modal handles Escape itself, so a key pressed before the focus arrives is lost.
    focusTarget?.focus()
  } else {
    closeOverlayModal(modal)
  }
}

const researchWorkflowsController = createResearchWorkflowsController({
  getActiveFolderId: () => (state.currentWorkspacePage === 'library' ? activeLibraryFolderId : null),
  getWorkspaceMode: () => workspaceModeController.getMode(),
  getCurrentLibraryTab: () => state.currentLibraryTab,
  setModalVisible,
  refreshLibrary: async () => {
    invalidateLibraryGetCache()
    if (libraryScreen.classList.contains('active')) await renderLibrary()
  },
  showToast,
})

zoteroSettingsController = createZoteroSettingsController({
  setModalVisible,
  showToast,
  showConfirm: (message, opts) => showCustomConfirm(message, opts),
  refreshLibrary: async () => {
    invalidateLibraryGetCache()
    if (libraryScreen.classList.contains('active')) await renderLibrary()
  },
  refreshPendingImports: opts => researchWorkflowsController.refreshPendingImports(opts),
})

$('lib-obsidian-export-btn')?.addEventListener('click', () => {
  const folder = activeLibraryFolderId
    ? libraryFolders.find(item => item.id === activeLibraryFolderId)
    : null
  researchWorkflowsController.openObsidianExportModal({
    mode: 'vault',
    selectedDocIds: Array.from(selectedDocIds),
    folderId: folder?.id || null,
    folderName: folder?.name || '',
  })
})

function openDocumentSourceModal() {
  const isGeneral = workspaceModeController.getMode() === 'general'
  const citationCard = $('document-source-citation')
  if (citationCard) {
    citationCard.classList.toggle('hidden', isGeneral)
    citationCard.disabled = isGeneral
  }
  $('document-source-modal')?.querySelector('.document-source-modal-content')?.classList.toggle('has-three-sources', !isGeneral)
  $('document-source-modal')?.querySelector('.document-source-body')?.classList.toggle('has-three-sources', !isGeneral)
  setModalVisible($('document-source-modal'), true, $('document-source-local'))
}

function closeDocumentSourceModal() { setModalVisible($('document-source-modal'), false) }
function closeUrlImportModal() { setModalVisible($('url-import-modal'), false) }

$('document-source-close')?.addEventListener('click', closeDocumentSourceModal)
$('document-source-local')?.addEventListener('click', () => { closeDocumentSourceModal(); fileInput.click() })
$('document-source-web')?.addEventListener('click', () => {
  closeDocumentSourceModal()
  setModalVisible($('url-import-modal'), true, $('url-import-input'))
})
$('document-source-citation')?.addEventListener('click', () => {
  closeDocumentSourceModal()
  researchWorkflowsController.openCitationImportModal('identifier')
})
$('url-import-close')?.addEventListener('click', closeUrlImportModal)
$('url-import-cancel')?.addEventListener('click', closeUrlImportModal)

for (const modal of [$('document-source-modal'), $('url-import-modal')].filter(Boolean)) {
  modal.addEventListener('click', event => { if (event.target === modal) setModalVisible(modal, false) })
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); setModalVisible(modal, false); return }
    if (event.key !== 'Tab') return
    const focusable = [...modal.querySelectorAll('button:not([disabled]),input:not([disabled])')]
      .filter(el => !el.classList.contains('hidden') && el.offsetParent !== null)
    if (!focusable.length) return
    const first = focusable[0], last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  })
}

$('url-import-form')?.addEventListener('submit', async event => {
  event.preventDefault()
  const input = $('url-import-input')
  const error = $('url-import-error')
  const url = input.value.trim()
  if (!input.checkValidity()) { input.reportValidity(); return }
  error.classList.add('hidden')
  input.removeAttribute('aria-invalid')
  const selected = await workspaceModeController.chooseUploadClassifications([{ name: new URL(url).hostname }])
  if (!selected?.length) return
  closeUrlImportModal()
  const classification = selected[0].classification
  const targetFolderId = state.currentWorkspacePage === 'library' ? activeLibraryFolderId : null
  uploadPopup.classList.remove('hidden', 'minimized')
  if (uploadPopupMinimize) uploadPopupMinimize.setAttribute('aria-expanded', 'true')
  uploadPopupBody.replaceChildren()
  const row = createUploadPopupRow({ name: url })
  uploadPopupBody.appendChild(row.element)
  uploadPopupTitle.textContent = t('library:import.running')
  try {
    const remembered = loadDocumentTypeOptions()[classification.documentType] || {}
    const result = await importURL(url, { ...getTranslationOptions(classification.documentMode), ...remembered, translationMode: getTranslationMode(classification.documentMode), keywordMode: getKeywordMode(classification.documentMode), summaryMode: getSummaryMode(classification.documentMode), figureExplanationMode: getFigureExplanationMode(classification.documentMode), documentMode: classification.documentMode, documentType: classification.documentType, classificationMethod: classification.classificationMethod, fullDocument: $('url-import-full')?.checked }, (_pct, phase) => {
      const labels = { checking: t('library:import.checking'), downloading: t('library:import.downloading'), complete: t('library:import.analyzed') }
      row.status.textContent = labels[phase] || t('library:import.processing')
      row.bar.style.width = `${_pct}%`
    })
    const confirmed = classification.classificationMethod === 'ai'
      ? await requireClassificationConfirmation(result.session_id, result.metadata?.title || result.filename)
      : null
    if (targetFolderId) await moveLibraryDocuments([result.session_id], targetFolderId)
    row.spinner.classList.add('hidden'); row.success.classList.remove('hidden')
    row.status.textContent = t('library:import.complete'); row.bar.style.width = '100%'
    uploadPopupTitle.textContent = t('library:import.complete')
    showToast(t('library:import.added'), 'success')
    input.value = ''
    invalidateLibraryGetCache()
    if (libraryScreen.classList.contains('active')) await renderLibrary()
    announceOtherModeDocuments([confirmed?.document_mode || classification.documentMode])
  } catch (err) {
    row.spinner.classList.add('hidden'); row.error.classList.remove('hidden')
    row.status.textContent = err.message; uploadPopupTitle.textContent = t('library:import.failed')
    error.textContent = err.message; error.classList.remove('hidden')
    input.setAttribute('aria-invalid', 'true')
    setModalVisible($('url-import-modal'), true, error)
  }
})

async function renderArticleDocument(doc) {
  easyEnglishController?.reset()
  state.easyEnglishRevision = doc.content_revision || 1
  state.articleViewer?.destroy?.()
  state.articleViewer = null
  const manifest = await getArticleAPI(doc.id)
  state.currentContentKind = 'html_article'
  state.zoom = 1
  state.articleViewer = await mountArticleViewer({
    container: viewerScrollContainer, doc, manifest, readerFeatureEnabled, onReaderPreferences,
    sourceOnly: state.effectiveReadingMode === 'source_only',
    sanitize: html => DOMPurify.sanitize(html, { ADD_ATTR: ['data-block-id', 'data-original-url'] }),
    createTranslationPanel: page => createTransBlock(page),
    getTranslation: (page, signal) => getPageTranslation(doc.id, page, getTranslationOptions(doc.document_mode || 'research'), signal),
    getTargetLang: () => getTranslationOptions(doc.document_mode || 'research').targetLang,
    getTranslationJob: signal => getJobStatus(doc.id, signal),
    isJobRunning: isTranslationTaskRunning,
    loadAnnotations: () => loadAnnotations(doc.id), saveAnnotations: value => saveAnnotations(doc.id, value),
    loadMemos: () => loadMemos(doc.id), saveMemos: value => saveMemos(doc.id, value),
    renderMarkdown: value => sanitizeMarkedHtml(marked.parse(value)),
    labels: {
      snapshot: t('library:article.snapshot'), original: t('library:article.original'), search: t('library:article.search'),
      zoomOut: t('library:article.zoomOut'), zoomIn: t('library:article.zoomIn'), openOriginal: t('library:article.openOriginal'),
      embedFailed: t('library:article.embedFailed'), embedBlocked: t('library:article.embedBlocked'),
      translationPending: t('library:article.translationPending'), highlight: t('library:article.highlight'),
      underline: t('library:article.underline'), removeMark: t('library:article.removeMark'), memo: t('library:article.memo'), memoPrompt: t('library:article.memoPrompt'), capture: t('library:article.capture'),
    },
    onZoom: zoom => { state.zoom = zoom; zoomLabel.textContent = `${Math.round(zoom * 100)}%` },
    onCurrentUnit: index => { state.currentPage = index; pageInput.value = index; syncVisibleCompanionTab(index); easyEnglishController?.schedule() },
    onQuickAction: (action, text, page) => askAiWithPrompt(() => askAIAssistant(text, { sourcePage: page }), action === 'translate' ? t('viewer:comfort.translatePrompt', { language: getTranslationOptions().targetLang }) : t('viewer:comfort.explainPrompt')),
    onCapture: (dataUrl, index) => askAIAssistantImage(dataUrl, index),
    onOutline: items => {
      outlineContent?.replaceChildren()
      for (const item of items) {
        const button = document.createElement('button'); button.type = 'button'; button.className = `outline-item depth-${Math.min(3, Number(item.level) || 0)}`; button.textContent = item.title
        button.addEventListener('click', () => viewerScrollContainer.querySelector(`#${CSS.escape(item.unit_id)}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
        outlineContent?.appendChild(button)
      }
    },
  })
  applyReadingModeLayout()
}


// A reader owns its state, DOM, worker, streams and annotation queue.
function installReaderWorkspaceRuntime() {
  const commandActions = createReaderCommandActions({
    state, toast: showToast, loadMemos, saveMemos, renderPageMemos,
    revealMemos: () => { if (allMemosHidden) memosHideAllBtn.click() },
    aiPanel: () => shellAiPanel(), aiTarget: () => aiPanelTarget(),
    confirm: message => showCustomConfirm(message),
    promptMemo: () => showCustomTextDialog({ title: t('viewer:commands.memo'), label: t('viewer:commands.memoPrompt') }),
  })
  installDocumentRuntime({
    state, toast: showToast, commandActions,
    memos: () => loadMemos(state.sessionId),
    annotations: () => loadAnnotations(state.sessionId),
    thumbnail: renderPDFThumbnail,
    pageWidth: () => state.currentContentKind === 'html_article' ? null : getPDFPageWidth(state.currentPage),
    pageText: (page, signal) => Boolean(viewerScrollContainer.querySelector('.article-unit'))
      ? Promise.resolve(viewerScrollContainer.querySelector(`.article-unit[data-unit-index="${page}"] .article-original`)?.textContent || '')
      : getPDFPageText(page, signal),
    translationCollapsed: () => document.body.classList.contains('collapse-translation'),
    setTranslationCollapsed: value => {
      if (state.effectiveReadingMode === 'source_only') {
        if (value) closeSourceOnlyCompanionPane()
        return
      }
      if (isTransPaneCollapsed !== value) viewerScrollContainer.querySelector('.trans-collapse-btn')?.click()
    },
    goToPage: page => {
      const unit = viewerScrollContainer.querySelector(`.article-unit[data-unit-index="${page}"]`)
      if (unit) unit.scrollIntoView({ block: 'start', behavior: 'instant' })
      else scrollToPage(viewerScrollContainer, page, { instant: true })
    },
    navigateAnnotation: navigateToViewerAnnotation,
    annotateHoveredSentence,
    aiContext: () => ({
      docId: state.sessionId, title: state.title || state.filename, currentPage: state.currentPage, totalPages: state.totalPages,
      contentKind: state.currentContentKind, documentMode: state.currentDocumentMode,
      suggestedQuestions: !state.disableSuggestedQuestions,
    }),
    openEvidence: openEvidenceInViewer,
    createMemoFromAnswer: (context, answer) => createMemoFromQuotedAnswer(context, answer),
    openAiPanel: opts => shellAiPanel()?.open({ target: aiPanelTarget(), ...opts }),
    navigateHash: async hash => {
      const target = viewerAnnotationTargetFromParams(new URLSearchParams(hash.split('?')[1]))
      if (target) await navigateToViewerAnnotation(target)
    },
    zoom: setZoom,
    uiScale: scale => { applyUiScale(scale); syncSelectValue(settingUiScale, scale); schedulePdfGeometryRefresh() },
    setPanels: ({ panel, outline }) => {
      if (outline) showOutlineSidebar(); else hideOutlineSidebar()
      chatSidebar.classList.toggle('hidden', !panel)
      chatResizer.classList.toggle('hidden', !panel)
      chatToggleBtn.classList.toggle('active', panel)
    },
    finish: () => globalAnalyticsTracker.stopSession(),
    attention: active => {
      if (active) tickReadingHeartbeat()
      else pauseReadingHeartbeat()
    },
    flush: async () => {
      await Promise.all([flushSaveLastReadPage(isReadingTimeActive()), flushReadingHeartbeat({ keepalive: true }), globalAnalyticsTracker.sendHeartbeat()])
      if (hasPendingAnnotationSync(state.sessionId)) {
        // Mutations are already persisted locally; server availability must not
        // block workspace navigation. Retry uses the existing durable queue.
        void syncAnnotationsNow(state.sessionId, { keepalive: true, refresh: false })
      }
    },
    suspend: () => { clearPinnedCaptures(); pauseReadingHeartbeat(); easyEnglishController?.clearHighlight(); focusModeController?.clear(); suspendPDFRendering(); globalAnalyticsTracker.sendHeartbeat() },
    resume: async () => {
      readingTimeActivityTracker.reset('reading')
      tickReadingHeartbeat()
      // A closed runtime can be reopened while its final save is still pending.
      if (!globalAnalyticsTracker.isTracking) void globalAnalyticsTracker.startSession(state.sessionId, state.totalPages || 0)
      applyModeViewerSettings(state.currentDocumentMode)
      await resumePDFRendering()
      easyEnglishController?.schedule()
      syncReferenceRanking()
    },
  })
}

function showDocumentLoadError(error) {
  documentLoadFailed = true
  if (error?.status === 404 || error?.status === 403) { notifyWorkspace('unavailable'); return }
  notifyWorkspace('status', { busy: false, error: true })
  const panel = document.createElement('div')
  panel.className = 'workspace-load-error'
  panel.setAttribute('role', 'alert')
  const text = document.createElement('p')
  text.textContent = t('navigation:tabs.loadError')
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = t('navigation:tabs.retry')
  retry.addEventListener('click', () => location.reload())
  const badge = document.createElement('span')
  badge.className = 'status-state-icon'
  badge.setAttribute('aria-hidden', 'true')
  badge.innerHTML = icon('alertTriangle', 24)
  retry.prepend(document.createRange().createContextualFragment(icon('refreshCw', 16)))
  panel.append(badge, text, retry)
  viewerScreen.replaceChildren(panel)
  viewerScreen.classList.add('active')
}

const flushBeforeDataTransfer = async () => {
  await flushReadingHeartbeat()
  await globalAnalyticsTracker.sendHeartbeat()
  await globalAnalyticsTracker.syncOfflineQueue()
  if (state.sessionId) await syncAnnotationsNow(state.sessionId)
}
setBeforeServerDownload(flushBeforeDataTransfer)
initializeDataTransfer({ confirmImport: message => showCustomConfirm(message, {
  title: t('settings:dataTransfer.title'),
  confirmText: t('settings:dataTransfer.import'),
  cancelText: t('common:legacy.ui.0701'),
  danger: false,
}), beforeExport: flushBeforeDataTransfer })

initializeLabMode(PROVIDER_CONFIG.filter(provider => ['codex', 'claude_code', 'antigravity'].includes(provider.id)))
initializeLabModels(PROVIDER_CONFIG.filter(provider => ['codex', 'claude_code', 'antigravity'].includes(provider.id)))

installCodeCopy(document)
installFieldFeedback(document.getElementById('settings-modal'))
