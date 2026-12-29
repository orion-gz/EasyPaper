import { applyLanguageAttributes, t } from './i18n.js'
import { bindSlidingIndicator } from './interactiveUi.js'
import { formatTranslationHtml } from './textFormat.js'

export function buildTextAnchor(text, start, end, metadata = {}) {
  return { ...metadata, start, end, exact: text.slice(start, end), prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(end, end + 32) }
}

export function resolveTextAnchor(text, anchor) {
  const expectedStart = Number(anchor.start); const expectedEnd = Number(anchor.end)
  if (text.slice(expectedStart, expectedEnd) === anchor.exact) return { start: expectedStart, end: expectedEnd }
  if (!anchor.exact) return null
  const matches = []; let cursor = text.indexOf(anchor.exact)
  while (cursor >= 0) { matches.push(cursor); cursor = text.indexOf(anchor.exact, cursor + 1) }
  const contextual = matches.find(start => text.slice(Math.max(0, start - (anchor.prefix || '').length), start) === (anchor.prefix || '') && text.slice(start + anchor.exact.length, start + anchor.exact.length + (anchor.suffix || '').length) === (anchor.suffix || ''))
  const start = contextual ?? matches[0]
  return start == null ? null : { start, end: start + anchor.exact.length }
}

function rangeOffsets(range, root) {
  if (!root.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== root) return null
  const before = document.createRange(); before.selectNodeContents(root); before.setEnd(range.startContainer, range.startOffset)
  const through = document.createRange(); through.selectNodeContents(root); through.setEnd(range.endContainer, range.endOffset)
  return { start: before.toString().length, end: through.toString().length }
}

function rangeFromOffsets(root, offsets) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let position = 0, startNode, endNode, startOffset = 0, endOffset = 0
  while (walker.nextNode()) {
    const node = walker.currentNode; const next = position + node.length
    if (!startNode && offsets.start >= position && offsets.start <= next) { startNode = node; startOffset = offsets.start - position }
    if (offsets.end >= position && offsets.end <= next) { endNode = node; endOffset = offsets.end - position; break }
    position = next
  }
  if (!startNode || !endNode) return null
  const range = document.createRange(); range.setStart(startNode, startOffset); range.setEnd(endNode, endOffset)
  return range
}

function markRange(range, annotation) {
  const span = document.createElement('span'); span.className = annotation.type === 'underline' ? 'article-underline' : 'article-highlight'
  span.style.setProperty('--annotation-color', annotation.color || (annotation.type === 'underline' ? '#ef4444' : '#eab308'))
  span.dataset.annotationId = annotation.id || ''
  try { range.surroundContents(span) } catch { const fragment = range.extractContents(); span.appendChild(fragment); range.insertNode(span) }
}

function selectionContext(root) {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const start = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer
  const end = range.endContainer.nodeType === Node.TEXT_NODE ? range.endContainer.parentElement : range.endContainer
  const block = start?.closest?.('[data-block-id]')
  if (!block || block !== end?.closest?.('[data-block-id]')) return null
  const unit = block.closest('.article-unit'); const offsets = rangeOffsets(range, block)
  if (!unit || !offsets) return null
  return { range, block, unit, unitIndex: Number(unit.dataset.unitIndex), anchor: buildTextAnchor(block.textContent || '', offsets.start, offsets.end, { unit_id: unit.dataset.unitId, block_id: block.dataset.blockId }) }
}

function syncPanes(pair) {
  const panes = [...pair.querySelectorAll('.article-pane')]; let syncing = false
  panes.forEach((pane, index) => pane.addEventListener('scroll', () => {
    if (syncing) return; syncing = true
    const other = panes[1 - index]; const available = pane.scrollHeight - pane.clientHeight
    other.scrollTop = (available > 0 ? pane.scrollTop / available : 0) * Math.max(0, other.scrollHeight - other.clientHeight)
    requestAnimationFrame(() => { syncing = false })
  }))
}

function appendMemoCard(block, key, memo, renderMarkdown, onDeleteMemo) {
  const card = document.createElement('aside'); card.className = 'article-memo'; card.dataset.memoId = memo.id
  const content = document.createElement('div'); content.innerHTML = renderMarkdown(memo.content || '')
  const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Delete memo')
  remove.addEventListener('click', () => { onDeleteMemo(key, memo.id); card.remove() })
  card.append(content, remove); block.insertAdjacentElement('afterend', card)
}

function restoreResources(root, annotations, memos, renderMarkdown, onDeleteMemo) {
  for (const [key, items] of Object.entries(annotations || {})) {
    if (!key.startsWith('section_')) continue
    for (const annotation of items || []) {
      const anchor = annotation.anchor; const block = anchor && root.querySelector(`[data-block-id="${CSS.escape(anchor.block_id)}"]`)
      const offsets = block && resolveTextAnchor(block.textContent || '', anchor); const range = offsets && rangeFromOffsets(block, offsets)
      if (range) markRange(range, annotation)
    }
  }
  for (const [key, items] of Object.entries(memos || {})) {
    if (!key.startsWith('section_')) continue
    for (const memo of items || []) {
      const block = memo.anchor && root.querySelector(`[data-block-id="${CSS.escape(memo.anchor.block_id)}"]`)
      if (!block) continue
      appendMemoCard(block, key, memo, renderMarkdown, onDeleteMemo)
    }
  }
}

export async function mountArticleViewer(options) {
  const { readerFeatureEnabled = () => true, onReaderPreferences = () => () => {}, container, doc, manifest, sanitize, getTranslation, translationOptions, getTargetLang, loadAnnotations, saveAnnotations, loadMemos, saveMemos, renderMarkdown, labels, onCurrentUnit, onOutline, onCapture, onZoom = () => {} } = options
  const resolveTargetLang = () => (
    getTargetLang?.()
    || (typeof translationOptions === 'function' ? translationOptions()?.targetLang : translationOptions?.targetLang)
    || doc?.preferred_target_language
    || null
  )
  const root = document.createElement('article'); root.className = 'article-viewer'; root.style.setProperty('--article-zoom', '1')
  let sourceOnly = Boolean(options.sourceOnly)
  let sourceOnlyOpenTab = null
  const isCollapsedSourceOnly = () => sourceOnly && !sourceOnlyOpenTab
  const shouldSkipTranslation = () => sourceOnly
  root.classList.toggle('is-source-only', isCollapsedSourceOnly())
  const toolbar = document.createElement('div'); toolbar.className = 'article-toolbar'
  toolbar.innerHTML = `<div class="article-tabs" role="tablist"><button type="button" class="active" data-tab="snapshot">${labels.snapshot}</button><button type="button" data-tab="original">${labels.original}</button></div><label class="article-search"><span>${labels.search}</span><input type="search" autocomplete="off"></label><button type="button" data-zoom="out" aria-label="${labels.zoomOut}">−</button><button type="button" data-zoom="in" aria-label="${labels.zoomIn}">+</button><button type="button" data-capture>${labels.capture}</button><a class="btn btn-secondary" target="_blank" rel="noopener noreferrer">${labels.openOriginal}</a>`
  toolbar.querySelector('a').href = manifest.source_url
  bindSlidingIndicator(toolbar.querySelector('.article-tabs'), { variant: 'pill' })
  const snapshot = document.createElement('div'); snapshot.className = 'article-snapshot'
  const original = document.createElement('div'); original.className = 'article-original-site hidden'
  if (manifest.embed_allowed && new URL(manifest.source_url).protocol === 'https:') {
    const frame = document.createElement('iframe'); frame.sandbox = 'allow-scripts allow-forms allow-popups'; frame.referrerPolicy = 'no-referrer'; frame.title = labels.original; frame.src = manifest.source_url
    const fallback = document.createElement('p'); fallback.className = 'hidden'; fallback.textContent = labels.embedFailed
    const timer = setTimeout(() => fallback.classList.remove('hidden'), 8000); frame.addEventListener('load', () => clearTimeout(timer), { once: true }); original.append(frame, fallback)
  } else { const notice = document.createElement('p'); notice.textContent = labels.embedBlocked; original.appendChild(notice) }
  root.append(toolbar, snapshot, original)
  const blocks = new Map((manifest.blocks || []).map(block => [block.id, block]))
  for (const unit of manifest.units || []) {
    const pair = document.createElement('section'); pair.className = 'article-unit'; pair.id = unit.id; pair.dataset.unitId = unit.id; pair.dataset.unitIndex = unit.index
    const title = document.createElement('h2'); title.className = 'article-unit-title'; title.textContent = `${unit.index}. ${unit.title}`
    const source = document.createElement('div'); source.className = 'article-pane article-original'; source.innerHTML = sanitize(unit.block_ids.map(id => blocks.get(id)?.html || '').join(''))
    source.querySelectorAll('img[src^="assets/"]').forEach(image => { image.src = `/api/library/${encodeURIComponent(doc.id)}/article/${image.getAttribute('src')}` })
    const translation = document.createElement('div'); translation.className = 'article-pane article-translation'; translation.dataset.unitIndex = unit.index
    applyLanguageAttributes(translation, resolveTargetLang())
    if (options.createTranslationPanel) {
      const panel = options.createTranslationPanel(unit.index)
      const content = panel.querySelector(`#trans-content-${unit.index}`)
      if (content) content.textContent = labels.translationPending
      translation.append(panel)
    } else translation.textContent = labels.translationPending
    pair.append(title, source, translation); snapshot.appendChild(pair); syncPanes(pair)
  }
  container.replaceChildren(root); onOutline(manifest.toc || [])
  const deleteMemo = (key, id) => { const all = loadMemos(); all[key] = (all[key] || []).filter(item => item.id !== id); saveMemos(all) }
  restoreResources(root, loadAnnotations(), loadMemos(), renderMarkdown, deleteMemo)

  // The element of this same page a link points to, if the saved copy has it.
  const linkedElement = link => {
    let url, source; try { source = new URL(manifest.source_url); url = new URL(link.getAttribute('href'), source) } catch { return null }
    if (!url.hash || !snapshot.contains(link) || url.href.split('#')[0] !== source.href.split('#')[0]) return null
    try { return snapshot.querySelector(`#${CSS.escape(decodeURIComponent(url.hash.slice(1)))}`) } catch { return null }
  }
  const referencePreview = document.createElement('div'); referencePreview.className = 'article-reference-preview hidden'; document.body.appendChild(referencePreview)
  root.addEventListener('mouseover', event => {
    const link = event.target.closest('a[href]'); if (!link) return
    const target = linkedElement(link)
    if (target) { const copy = target.cloneNode(true); copy.removeAttribute('id'); referencePreview.replaceChildren(copy); referencePreview.classList.remove('hidden'); referencePreview.style.left = `${Math.min(event.clientX + 12, window.innerWidth - 380)}px`; referencePreview.style.top = `${Math.min(event.clientY + 12, window.innerHeight - 260)}px` }
  })
  root.addEventListener('mouseout', event => { if (event.target.closest('a[href]')) referencePreview.classList.add('hidden') })
  // Any other link leaves the app: opened in place it would replace the document tab.
  root.addEventListener('click', event => {
    const link = event.target.closest('a[href]'); if (!link) return
    const target = linkedElement(link)
    if (target) { event.preventDefault(); target.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
    else { link.target = '_blank'; link.rel = 'noopener noreferrer' }
  })

  const selectionTools = document.createElement('div'); selectionTools.className = 'article-selection-tools hidden'
  selectionTools.innerHTML = `<button type="button" data-action="highlight">${labels.highlight}</button><button type="button" data-action="underline">${labels.underline}</button><button type="button" data-action="memo">${labels.memo}</button><button type="button" data-action="remove">${labels.removeMark}</button>`; document.body.appendChild(selectionTools)
  for (const action of ['translate', 'explain']) {
    const button = document.createElement('button'); button.type = 'button'; button.dataset.action = action; button.dataset.i18n = `viewer:comfort.${action}`; button.textContent = t(button.dataset.i18n); selectionTools.prepend(button)
  }
  // The highlight or underline last clicked; the same popover then offers only its removal.
  let markedId = null
  const unsubscribePreferences = onReaderPreferences(() => { if (!readerFeatureEnabled('quickActions')) selectionTools.classList.add('hidden') })
  root.addEventListener('mouseup', event => {
    event.stopPropagation()
    setTimeout(() => { const context = selectionContext(root); markedId = context ? null : event.target.closest('[data-annotation-id]')?.dataset.annotationId || null; if (!markedId && (!context || !readerFeatureEnabled('quickActions'))) { selectionTools.classList.add('hidden'); return }; selectionTools.querySelectorAll('[data-action]').forEach(button => { button.hidden = (button.dataset.action === 'remove') !== Boolean(markedId) }); selectionTools.classList.remove('hidden'); selectionTools.style.left = `${event.clientX}px`; selectionTools.style.top = `${event.clientY + 8}px` }, 0)
  })
  selectionTools.addEventListener('mousedown', event => event.preventDefault())
  selectionTools.addEventListener('click', event => {
    const action = event.target.closest('[data-action]')?.dataset.action
    if (action === 'remove') {
      const all = loadAnnotations()
      for (const key of Object.keys(all)) all[key] = all[key].filter(item => item.id !== markedId)
      saveAnnotations(all)
      root.querySelectorAll(`[data-annotation-id="${CSS.escape(markedId)}"]`).forEach(mark => { const parent = mark.parentNode; mark.replaceWith(...mark.childNodes); parent.normalize() })
      selectionTools.classList.add('hidden')
      return
    }
    const context = selectionContext(root); if (!action || !context) return
    const key = `section_${context.unitIndex}`
    if (!readerFeatureEnabled('quickActions')) return
    if (action === 'translate' || action === 'explain') {
      options.onQuickAction?.(action, context.anchor.exact, context.unitIndex)
    } else if (action === 'memo') {
      const content = window.prompt(labels.memoPrompt)
      if (content?.trim()) {
        const all = loadMemos(); all[key] ||= []
        const memo = { id: crypto.randomUUID(), content: content.trim(), sentenceText: context.anchor.exact, anchor: context.anchor, createdAt: new Date().toISOString() }
        all[key].push(memo); saveMemos(all); appendMemoCard(context.block, key, memo, renderMarkdown, deleteMemo)
      }
    } else {
      const all = loadAnnotations(); all[key] ||= []; const annotation = { id: crypto.randomUUID(), type: action, text: context.anchor.exact, color: action === 'highlight' ? '#eab308' : '#ef4444', anchor: context.anchor, createdAt: new Date().toISOString() }; all[key].push(annotation); saveAnnotations(all); markRange(context.range, annotation)
    }
    selectionTools.classList.add('hidden'); window.getSelection()?.removeAllRanges()
  })

  let zoom = 1
  toolbar.addEventListener('click', event => {
    const tab = event.target.closest('[data-tab]')?.dataset.tab
    if (tab) { toolbar.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === tab)); snapshot.classList.toggle('hidden', tab !== 'snapshot'); original.classList.toggle('hidden', tab !== 'original') }
    const direction = event.target.closest('[data-zoom]')?.dataset.zoom
    if (direction) { zoom = Math.min(1.8, Math.max(.7, zoom + (direction === 'in' ? .1 : -.1))); root.style.setProperty('--article-zoom', String(zoom)); onZoom(zoom) }
    if (event.target.closest('[data-capture]')) {
      const unit = root.querySelector(`.article-unit[data-unit-index="${currentUnit}"]`) || root.querySelector('.article-unit')
      if (unit) import('html2canvas').then(({ default: html2canvas }) => html2canvas(unit, { backgroundColor: '#ffffff', useCORS: true, scale: Math.min(2, window.devicePixelRatio || 1) })).then(canvas => onCapture(canvas.toDataURL('image/png'), currentUnit)).catch(() => {})
    }
  })
  toolbar.querySelector('input').addEventListener('input', event => {
    const query = event.target.value.trim().toLocaleLowerCase(); root.querySelectorAll('.article-search-hit').forEach(node => node.classList.remove('article-search-hit'))
    if (!query) return
    root.querySelectorAll('[data-block-id]').forEach(block => { if ((block.textContent || '').toLocaleLowerCase().includes(query)) block.classList.add('article-search-hit') }); root.querySelector('.article-search-hit')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })
  let currentUnit = 1
  const visible = new Map()
  const lastTranslations = new Map()
  const attempted = new Set()
  const requests = new Map()
  const lifetime = new AbortController()
  let pollTimer = null
  let checkingJob = false
  let pollDelay = 3000

  async function loadVisible(index) {
    if (lifetime.signal.aborted || shouldSkipTranslation() || requests.has(index)) return
    const pane = visible.get(index)?.querySelector('.article-translation')
    if (!pane) return
    const content = pane.querySelector('.trans-page-content') || pane
    const previousChild = content.firstChild
    attempted.add(index)
    const request = new AbortController()
    requests.set(index, request)
    try {
      const data = await getTranslation(index, request.signal)
      if (request.signal.aborted || !data?.translation || content.firstChild !== previousChild) return
      const lang = data.target_lang || resolveTargetLang()
      applyLanguageAttributes(pane, lang)
      if (lastTranslations.get(index) !== data.translation) {
        // Plain text keeps its newlines as text; markup is only needed to draw code blocks.
        if (data.translation.includes('```')) content.innerHTML = formatTranslationHtml(data.translation)
        else content.textContent = data.translation
        lastTranslations.set(index, data.translation)
      }
    } catch (error) {
      if (!request.signal.aborted) console.warn('Article translation:', error)
    } finally {
      if (requests.get(index) === request) requests.delete(index)
    }
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const index = Number(entry.target.dataset.unitIndex)
      if (entry.isIntersecting) visible.set(index, entry.target)
      else {
        visible.delete(index)
        attempted.delete(index)
        requests.get(index)?.abort()
        requests.delete(index)
      }
    }
    const top = container.getBoundingClientRect().top
    const first = [...visible].sort((a, b) => a[0] - b[0]).find(([, unit]) => unit.getBoundingClientRect().bottom > top)
    if (first) {
      currentUnit = first[0]
      onCurrentUnit(currentUnit)
      if (!shouldSkipTranslation() && !attempted.has(currentUnit)) void loadVisible(currentUnit)
    }
    if (!shouldSkipTranslation()) {
      for (const index of visible.keys()) if (!attempted.has(index)) void loadVisible(index)
      schedulePoll()
    }
  }, { root: container, threshold: [0, .25, .5, .75] })
  root.querySelectorAll('.article-unit').forEach(unit => observer.observe(unit))

  function schedulePoll() {
    if (lifetime.signal.aborted || shouldSkipTranslation() || pollTimer !== null) return
    if (visible.size) {
      pollTimer = setTimeout(pollVisible, pollDelay)
    }
  }

  function pollVisible() {
    pollTimer = null
    if (!visible.size || shouldSkipTranslation()) return
    const missing = []
    for (const index of visible.keys()) {
      // A saved translation can change independently of the background job.
      if (lastTranslations.has(index)) void loadVisible(index)
      else missing.push(index)
    }
    if (!missing.length) pollDelay = Math.min(30000, pollDelay * 2)
    else if (!checkingJob) void pollMissing(missing)
    schedulePoll()
  }

  async function pollMissing(missing) {
    checkingJob = true
    try {
      const job = await options.getTranslationJob?.(lifetime.signal)
      if (lifetime.signal.aborted || shouldSkipTranslation()) return
      const running = job && options.isJobRunning(job)
      const complete = running && Array.isArray(job.completed_pages) ? new Set(job.completed_pages) : null
      for (const index of missing) {
        if (!complete || complete.has(index)) void loadVisible(index)
      }
      pollDelay = running ? 3000 : Math.min(30000, pollDelay * 2)
    } catch (error) {
      if (!lifetime.signal.aborted) console.warn('Article translation status:', error)
      pollDelay = Math.min(30000, pollDelay * 2)
    } finally {
      checkingJob = false
    }
  }
  return { root,
    setSourceOnly(enabled, { openTab = null } = {}) {
      if (lifetime.signal.aborted) return
      sourceOnly = Boolean(enabled)
      sourceOnlyOpenTab = openTab || null
      const collapsed = isCollapsedSourceOnly()
      root.classList.toggle('is-source-only', collapsed)
      if (shouldSkipTranslation()) {
        clearTimeout(pollTimer)
        pollTimer = null
        for (const request of requests.values()) request.abort()
        requests.clear()
        attempted.clear()
        return
      }
      pollDelay = 3000
      for (const index of visible.keys()) {
        if (!attempted.has(index)) void loadVisible(index)
      }
      schedulePoll()
    },
    invalidateTranslations() {
      if (lifetime.signal.aborted) return
      for (const request of requests.values()) request.abort()
      lastTranslations.clear()
      requests.clear()
      attempted.clear()
      const lang = resolveTargetLang()
      root.querySelectorAll('.article-translation').forEach(pane => {
        applyLanguageAttributes(pane, lang)
      })
      pollDelay = 3000
      clearTimeout(pollTimer)
      pollTimer = null
      if (!shouldSkipTranslation()) {
        for (const index of visible.keys()) void loadVisible(index)
        schedulePoll()
      }
    },
    setZoom(value) { zoom = value; root.style.setProperty('--article-zoom', String(zoom)); onZoom(zoom) },
    addPageMemo(page, content) {
      const block = root.querySelector(`.article-unit[data-unit-index="${page}"] [data-block-id]`)
      if (!block) return false
      const key = `section_${page}`
      const all = loadMemos()
      const memo = { id: crypto.randomUUID(), content, anchor: { block_id: block.dataset.blockId, exact: '', prefix: '', suffix: '' }, createdAt: new Date().toISOString() }
      ;(all[key] ||= []).push(memo)
      saveMemos(all); appendMemoCard(block, key, memo, renderMarkdown, deleteMemo)
      return true
    },
    destroy() {
      lifetime.abort()
      clearTimeout(pollTimer)
      for (const request of requests.values()) request.abort()
      observer.disconnect()
      unsubscribePreferences()
      selectionTools.remove()
      referencePreview.remove()
    } }
}
