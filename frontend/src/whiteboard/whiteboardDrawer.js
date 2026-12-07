/**
 * Collapsible left Paper Library Drawer for Research Whiteboard.
 * Lists user's research papers with search/folder/filter controls,
 * initial placement presets (horizontal / vertical / N-grid / N-stack),
 * drag-and-drop onto canvas, quick-add button, and on-board badges.
 */

import { icon } from '../icons.js'
import { t } from '../i18n.js'
import {
  MAX_PAGE_GAP,
  MIN_PAGE_GAP,
  PAGE_GAP,
  clampGroupCountN,
  clampPageGap,
} from './whiteboardModel.js'

const DRAWER_OPEN_KEY = 'easypaper_wb_drawer_open'
const PRESET_KEY = 'easypaper_wb_drop_preset'
const FAVORITES_KEY = 'easypaper_library_favorites'

function getLocalFavoriteIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]')
    return new Set(Array.isArray(arr) ? arr : [])
  } catch {
    return new Set()
  }
}

export function loadDropPreset() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PRESET_KEY) || '{}')
    return {
      layoutMode: ['horizontal', 'vertical', 'grid', 'stack'].includes(parsed.layoutMode) ? parsed.layoutMode : 'grid',
      countN: clampGroupCountN(parsed.countN || 5),
      pageGap: clampPageGap(parsed.pageGap),
    }
  } catch {
    return { layoutMode: 'grid', countN: 5, pageGap: PAGE_GAP }
  }
}

function saveDropPreset(preset) {
  try {
    localStorage.setItem(PRESET_KEY, JSON.stringify(preset))
  } catch {}
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function createWhiteboardDrawer({
  container,
  onQuickAdd,
  onFocusPaper,
  onPresetChange,
  onToggle,
}) {
  let isOpen = localStorage.getItem(DRAWER_OPEN_KEY) !== 'false'
  let preset = loadDropPreset()
  let papers = []
  let folders = []
  let placedDocIds = new Set()
  let searchQuery = ''
  let activeFilter = 'all' // 'all' | 'favorite' | 'onboard'
  let selectedFolderId = ''

  const root = document.createElement('aside')
  root.className = 'wb-drawer' + (isOpen ? ' open' : '')
  root.setAttribute('aria-label', t('whiteboard:drawer.ariaLabel'))
  root.innerHTML = `
    <div class="wb-drawer-header">
      <div class="wb-drawer-title-row">
        <span class="wb-drawer-title">${escapeHtml(t('whiteboard:drawer.title'))}</span>
        <span class="wb-drawer-count" id="wb-drawer-count">0</span>
      </div>
      <button type="button" class="wb-icon-btn wb-drawer-close-btn" title="${escapeHtml(t('whiteboard:drawer.collapse'))}" aria-label="${escapeHtml(t('whiteboard:drawer.collapse'))}">
        ${icon('chevronLeft', 16)}
      </button>
    </div>

    <div class="wb-drawer-preset-section">
      <div class="wb-preset-label-row">
        <span class="wb-preset-label">${escapeHtml(t('whiteboard:drawer.dropPreset'))}</span>
        <span class="wb-preset-free-hint">${escapeHtml(t('whiteboard:drawer.freeMoveHint'))}</span>
      </div>
      <div class="wb-preset-segmented" role="radiogroup" aria-label="${escapeHtml(t('whiteboard:drawer.dropPreset'))}">
        <button type="button" class="wb-preset-btn" data-layout="horizontal" title="${escapeHtml(t('whiteboard:layout.horizontal'))}">
          ${icon('columns', 13)}
          <span>${escapeHtml(t('whiteboard:layout.horizontalShort'))}</span>
        </button>
        <button type="button" class="wb-preset-btn" data-layout="vertical" title="${escapeHtml(t('whiteboard:layout.vertical'))}">
          ${icon('rows', 13)}
          <span>${escapeHtml(t('whiteboard:layout.verticalShort'))}</span>
        </button>
        <button type="button" class="wb-preset-btn" data-layout="grid" title="${escapeHtml(t('whiteboard:layout.grid'))}">
          ${icon('grid', 13)}
          <span>${escapeHtml(t('whiteboard:layout.gridShort'))}</span>
        </button>
        <button type="button" class="wb-preset-btn" data-layout="stack" title="${escapeHtml(t('whiteboard:layout.stack'))}">
          ${icon('layers', 13)}
          <span>${escapeHtml(t('whiteboard:layout.stackShort'))}</span>
        </button>
      </div>
      <div class="wb-preset-count-row" id="wb-preset-count-row">
        <label class="wb-preset-count-label" for="wb-preset-count-input">${escapeHtml(t('whiteboard:drawer.pagesPerGroup'))}</label>
        <div class="wb-stepper">
          <button type="button" class="wb-stepper-btn" data-count-step="-1" aria-label="${escapeHtml(t('whiteboard:drawer.decreaseCount'))}">−</button>
          <input type="number" id="wb-preset-count-input" class="wb-stepper-input" min="2" max="20" value="${preset.countN}" />
          <button type="button" class="wb-stepper-btn" data-count-step="1" aria-label="${escapeHtml(t('whiteboard:drawer.increaseCount'))}">+</button>
        </div>
      </div>
      <div class="wb-preset-count-row" id="wb-preset-gap-row">
        <label class="wb-preset-count-label" for="wb-preset-gap-input">${escapeHtml(t('whiteboard:drawer.pageGap'))}</label>
        <div class="wb-stepper">
          <button type="button" class="wb-stepper-btn" data-gap-step="-8" aria-label="${escapeHtml(t('whiteboard:drawer.decreaseGap'))}">−</button>
          <input type="number" id="wb-preset-gap-input" class="wb-stepper-input wb-stepper-input-wide" min="${MIN_PAGE_GAP}" max="${MAX_PAGE_GAP}" step="4" value="${preset.pageGap}" />
          <button type="button" class="wb-stepper-btn" data-gap-step="8" aria-label="${escapeHtml(t('whiteboard:drawer.increaseGap'))}">+</button>
        </div>
      </div>
    </div>

    <div class="wb-drawer-search-section">
      <div class="wb-drawer-search-wrap">
        <span class="wb-drawer-search-icon">${icon('search', 14)}</span>
        <input type="search" class="wb-drawer-search-input" placeholder="${escapeHtml(t('whiteboard:drawer.searchPlaceholder'))}" aria-label="${escapeHtml(t('whiteboard:drawer.searchPlaceholder'))}" />
      </div>
      <div class="wb-drawer-filter-row">
        <div class="wb-drawer-filter-chips" role="tablist">
          <button type="button" class="wb-filter-chip active" data-filter="all">${escapeHtml(t('whiteboard:drawer.filterAll'))}</button>
          <button type="button" class="wb-filter-chip" data-filter="favorite">${escapeHtml(t('whiteboard:drawer.filterFavorite'))}</button>
          <button type="button" class="wb-filter-chip" data-filter="onboard">${escapeHtml(t('whiteboard:drawer.filterOnBoard'))}</button>
        </div>
        <select class="wb-drawer-folder-select" aria-label="${escapeHtml(t('whiteboard:drawer.folderFilter'))}">
          <option value="">${escapeHtml(t('whiteboard:drawer.allFolders'))}</option>
        </select>
      </div>
    </div>

    <div class="wb-drawer-list" id="wb-drawer-paper-list"></div>
  `
  container.appendChild(root)

  const countBadge = root.querySelector('#wb-drawer-count')
  const closeBtn = root.querySelector('.wb-drawer-close-btn')
  const presetBtns = root.querySelectorAll('.wb-preset-btn')
  const countRow = root.querySelector('#wb-preset-count-row')
  const countInput = root.querySelector('#wb-preset-count-input')
  const gapInput = root.querySelector('#wb-preset-gap-input')
  const searchInput = root.querySelector('.wb-drawer-search-input')
  const filterChips = root.querySelectorAll('.wb-filter-chip')
  const folderSelect = root.querySelector('.wb-drawer-folder-select')
  const listEl = root.querySelector('#wb-drawer-paper-list')

  function syncPresetUI() {
    presetBtns.forEach(btn => {
      const active = btn.dataset.layout === preset.layoutMode
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-checked', String(active))
    })
    const needsN = preset.layoutMode === 'grid' || preset.layoutMode === 'stack'
    countRow.classList.toggle('muted', !needsN)
    countInput.value = String(preset.countN)
    gapInput.value = String(preset.pageGap)
    saveDropPreset(preset)
    onPresetChange?.({ ...preset })
  }

  presetBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      preset.layoutMode = btn.dataset.layout
      syncPresetUI()
    })
  })
  root.querySelectorAll('[data-count-step]').forEach(btn => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.countStep) || 0
      preset.countN = clampGroupCountN(preset.countN + delta)
      syncPresetUI()
    })
  })
  countInput.addEventListener('change', () => {
    preset.countN = clampGroupCountN(countInput.value)
    syncPresetUI()
  })
  root.querySelectorAll('[data-gap-step]').forEach(btn => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.gapStep) || 0
      preset.pageGap = clampPageGap(preset.pageGap + delta)
      syncPresetUI()
    })
  })
  gapInput.addEventListener('change', () => {
    preset.pageGap = clampPageGap(gapInput.value)
    syncPresetUI()
  })

  closeBtn.addEventListener('click', () => setOpen(false))

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim().toLowerCase()
    renderList()
  })

  filterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      activeFilter = chip.dataset.filter
      filterChips.forEach(c => c.classList.toggle('active', c === chip))
      renderList()
    })
  })

  folderSelect.addEventListener('change', () => {
    selectedFolderId = folderSelect.value
    renderList()
  })

  function filteredPapers() {
    const localFavorites = activeFilter === 'favorite' ? getLocalFavoriteIds() : null
    return papers.filter(doc => {
      if (activeFilter === 'favorite' && !localFavorites?.has(doc.id) && !doc.metadata?.favorite && !doc.metadata?.bookmarked) return false
      if (activeFilter === 'onboard' && !placedDocIds.has(doc.id)) return false
      if (selectedFolderId && (doc.folder_id || '') !== selectedFolderId) return false
      if (searchQuery) {
        const title = (doc.metadata?.title || '').toLowerCase()
        const filename = (doc.filename || '').toLowerCase()
        const authors = `${doc.metadata?.author || ''} ${doc.metadata?.authors || ''}`.toLowerCase()
        const cats = (doc.metadata?.categories || []).join(' ').toLowerCase()
        if (!title.includes(searchQuery) && !filename.includes(searchQuery) && !authors.includes(searchQuery) && !cats.includes(searchQuery)) {
          return false
        }
      }
      return true
    })
  }

  function renderList() {
    const items = filteredPapers()
    countBadge.textContent = String(items.length)
    listEl.replaceChildren()

    if (items.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'wb-drawer-empty'
      empty.innerHTML = `
        <div class="wb-drawer-empty-icon">${icon('bookOpen', 22)}</div>
        <p>${escapeHtml(papers.length === 0 ? t('whiteboard:drawer.noPapers') : t('whiteboard:drawer.noMatches'))}</p>
      `
      listEl.appendChild(empty)
      return
    }

    const frag = document.createDocumentFragment()
    for (const doc of items) {
      const title = doc.metadata?.title || doc.filename || doc.id
      const pages = Number(doc.total_pages || 1)
      const isPlaced = placedDocIds.has(doc.id)
      const year = doc.metadata?.year || doc.metadata?.bibliography?.year || ''
      const card = document.createElement('div')
      card.className = 'wb-drawer-paper' + (isPlaced ? ' is-placed' : '')
      card.draggable = true
      card.dataset.docId = doc.id

      card.innerHTML = `
        <div class="wb-drawer-paper-thumb">
          <img src="/api/library/${encodeURIComponent(doc.id)}/cover" alt="" loading="lazy" onerror="this.style.display='none'" />
          <span class="wb-drawer-paper-thumb-fallback">${icon('fileText', 16)}</span>
        </div>
        <div class="wb-drawer-paper-meta">
          <div class="wb-drawer-paper-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
          <div class="wb-drawer-paper-sub">
            <span>${escapeHtml(t('whiteboard:drawer.pagesCount', { count: pages }))}</span>
            ${year ? `<span>· ${escapeHtml(String(year))}</span>` : ''}
            ${isPlaced ? `<button type="button" class="wb-placed-badge" title="${escapeHtml(t('whiteboard:drawer.focusOnBoard'))}">${escapeHtml(t('whiteboard:drawer.onBoardBadge'))}</button>` : ''}
          </div>
        </div>
        <button type="button" class="wb-drawer-add-btn" title="${escapeHtml(t('whiteboard:drawer.addToBoard'))}" aria-label="${escapeHtml(t('whiteboard:drawer.addToBoard'))}">
          ${icon('plus', 14)}
        </button>
      `

      card.addEventListener('dragstart', event => {
        card.classList.add('dragging')
        event.dataTransfer.effectAllowed = 'copy'
        event.dataTransfer.setData('application/x-easypaper-wb-doc', JSON.stringify({
          docId: doc.id,
          layoutMode: preset.layoutMode,
          countN: preset.countN,
          pageGap: preset.pageGap,
        }))
        event.dataTransfer.setData('text/plain', title)
      })
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging')
      })

      card.querySelector('.wb-drawer-add-btn').addEventListener('click', event => {
        event.stopPropagation()
        onQuickAdd?.(doc, { ...preset })
      })

      const placedBtn = card.querySelector('.wb-placed-badge')
      if (placedBtn) {
        placedBtn.addEventListener('click', event => {
          event.stopPropagation()
          onFocusPaper?.(doc.id)
        })
      }

      frag.appendChild(card)
    }
    listEl.appendChild(frag)
  }

  function renderFolderOptions() {
    const prev = selectedFolderId
    folderSelect.innerHTML = `<option value="">${escapeHtml(t('whiteboard:drawer.allFolders'))}</option>`
    for (const folder of folders) {
      const opt = document.createElement('option')
      opt.value = folder.id
      opt.textContent = folder.name
      folderSelect.appendChild(opt)
    }
    folderSelect.value = folders.some(f => f.id === prev) ? prev : ''
    selectedFolderId = folderSelect.value
    folderSelect.hidden = folders.length === 0
  }

  function setOpen(nextOpen) {
    isOpen = Boolean(nextOpen)
    root.classList.toggle('open', isOpen)
    try { localStorage.setItem(DRAWER_OPEN_KEY, String(isOpen)) } catch {}
    onToggle?.(isOpen)
  }

  syncPresetUI()

  return {
    element: root,
    isOpen: () => isOpen,
    setOpen,
    toggle: () => setOpen(!isOpen),
    getPreset: () => ({ ...preset }),
    setPapers(nextPapers, nextFolders = []) {
      papers = Array.isArray(nextPapers) ? nextPapers.filter(d => (d.content_kind || 'pdf') === 'pdf') : []
      folders = Array.isArray(nextFolders) ? nextFolders : []
      renderFolderOptions()
      renderList()
    },
    setPlacedDocIds(nextSet) {
      placedDocIds = nextSet instanceof Set ? nextSet : new Set(nextSet || [])
      renderList()
    },
  }
}
