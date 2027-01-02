import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, gotoApp, mockBaseRoutes, SAMPLE_PDF_A, SAMPLE_PDF_CITATION } from './helpers.js'

const BIB_VASWANI = `@inproceedings{vaswani2017attention,
  title = {{Attention Is All You Need}},
  author = {Ashish Vaswani and Noam Shazeer},
  year = {2017},
  booktitle = {NeurIPS}
}`

const BIB_DEVLIN = `@inproceedings{devlin2019bert,
  title = {{BERT: Pre-training of Deep Bidirectional Transformers}},
  author = {Jacob Devlin and Ming-Wei Chang},
  year = {2019},
  booktitle = {NAACL}
}`

function makeDoc(id, title, bib) {
  return {
    id,
    filename: `${id}.pdf`,
    total_pages: 4,
    translated_pages: [1, 2],
    created_at: '2026-01-10T00:00:00Z',
    document_mode: 'research',
    document_type: 'research_paper',
    metadata: { title, bibliography: bib },
  }
}

test('library row menu, detail bibliography editor, and bulk selection citation actions work end-to-end', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const doc1 = makeDoc('doc-1', 'Attention Is All You Need', {
    citekey: 'vaswani2017attention',
    citekey_locked: false,
    entry_type: 'inproceedings',
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani', 'Noam Shazeer'],
    year: 2017,
    venue: 'NeurIPS',
    doi: '10.48550/arXiv.1706.03762',
    arxiv_id: '1706.03762',
    citation_count: 120000,
  })
  const doc2 = makeDoc('doc-2', 'BERT Pre-training', {
    citekey: 'devlin2019bert',
    citekey_locked: false,
    entry_type: 'inproceedings',
    title: 'BERT Pre-training',
    authors: ['Jacob Devlin'],
    year: 2019,
    venue: 'NAACL',
  })

  await mockBaseRoutes(page, { documents: [doc1, doc2] })

  let patchPayload = null
  let exportPayload = null
  await page.route('**/api/library/doc-1/citation*', route => route.fulfill({
    status: 200,
    contentType: 'application/x-bibtex; charset=utf-8',
    headers: { 'Content-Disposition': 'attachment; filename="vaswani2017attention.bib"' },
    body: BIB_VASWANI,
  }))
  await page.route('**/api/library/doc-1/bibliography*', route => {
    if (route.request().method() === 'PATCH') {
      patchPayload = route.request().postDataJSON()
      if (patchPayload.citekey === 'duplicate2019') {
        return route.fulfill({
          status: 409,
          json: { detail: { code: 'citation_citekey_duplicate', params: { citekey: 'duplicate2019' } } },
        })
      }
      const nextLocked = Object.hasOwn(patchPayload, 'citekey')
        ? Boolean(patchPayload.citekey)
        : Boolean(doc1.metadata.bibliography.citekey_locked)
      const updatedBib = { ...doc1.metadata.bibliography, ...patchPayload, citekey_locked: nextLocked }
      doc1.metadata = { ...doc1.metadata, bibliography: updatedBib }
      return route.fulfill({ json: { status: 'success', bibliography: updatedBib, metadata: doc1.metadata } })
    }
    return route.fulfill({ json: doc1.metadata.bibliography })
  })
  await page.route('**/api/library/doc-1/primer*', route => route.fulfill({ json: { status: 'ready', hook: 'Transformer architecture summary.' } }))
  await page.route('**/api/library/export-citations', route => {
    exportPayload = route.request().postDataJSON()
    const ext = exportPayload.format === 'ris' ? 'ris' : exportPayload.format === 'csl-json' ? 'json' : 'bib'
    const body = exportPayload.format === 'ris'
      ? 'TY  - CONF\nTI  - Attention Is All You Need\nER  -'
      : `${BIB_VASWANI}\n\n${BIB_DEVLIN}`
    return route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      headers: { 'Content-Disposition': `attachment; filename="selected.${ext}"` },
      body,
    })
  })

  await gotoApp(page)

  // 1. Row menu Copy BibTeX & Copy \cite{}
  await page.getByRole('button', { name: '리스트 보기' }).click()
  const row1 = page.locator('.doc-list-row[data-id="doc-1"]')
  await row1.locator('.doc-card-kebab-btn').click()
  await page.locator('.library-row-action-menu:visible .doc-card-copy-bibtex-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('@inproceedings{vaswani2017attention,')

  await row1.locator('.doc-card-kebab-btn').click()
  await page.locator('.library-row-action-menu:visible .doc-card-copy-cite-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{vaswani2017attention}')

  // 2. Detail panel bibliography display, Overleaf copy, duplicate citekey error & edit save
  await page.getByRole('button', { name: '큰 카드 보기' }).click()
  await page.locator('.doc-card[data-id="doc-1"] .doc-info-btn').click()
  await expect(page.locator('#lib-detail-panel.open')).toBeVisible()
  await expect(page.locator('#lib-detail-qi-citekey')).toContainText('vaswani2017attention')
  await page.locator('#lib-detail-citation-bar .overleaf-copy-cite-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{vaswani2017attention}')

  // Editing venue alone must NOT send citekey or silently lock an unlocked citekey
  await page.locator('#lib-detail-bib-edit-btn').click()
  await expect(page.locator('#bibliography-edit-modal')).toBeVisible()
  await page.locator('#bib-edit-venue').fill('NeurIPS 2017')
  await page.locator('#bibliography-edit-save-btn').click()
  await expect(page.locator('#bibliography-edit-modal')).toHaveCount(0)
  expect(Object.hasOwn(patchPayload, 'citekey')).toBe(false)
  expect(patchPayload.venue).toBe('NeurIPS 2017')
  await expect(page.locator('#lib-detail-qi-venue')).toContainText('NeurIPS 2017')
  await expect(page.locator('#lib-detail-qi-citekey .lib-detail-citekey-lock')).toHaveCount(0)

  // Explicitly editing citekey handles 409 duplicate error inline, then sends citekey and locks it
  await page.locator('#lib-detail-bib-edit-btn').click()
  await expect(page.locator('#bibliography-edit-modal')).toBeVisible()
  await page.locator('#bib-edit-citekey').fill('duplicate2019')
  await page.locator('#bibliography-edit-save-btn').click()
  await expect(page.locator('#bibliography-edit-error')).toBeVisible()
  await expect(page.locator('#bibliography-edit-error')).toContainText('duplicate2019')

  await page.locator('#bib-edit-citekey').fill('vaswani2017transformer')
  await page.locator('#bibliography-edit-save-btn').click()
  await expect(page.locator('#bibliography-edit-modal')).toHaveCount(0)
  expect(patchPayload.citekey).toBe('vaswani2017transformer')
  await expect(page.locator('#lib-detail-qi-citekey')).toContainText('vaswani2017transformer')
  await expect(page.locator('#lib-detail-qi-citekey .lib-detail-citekey-lock')).toBeVisible()
  await page.locator('#lib-detail-close-btn').click()

  // 3. Multi-select bulk Copy \cite{k1,k2} & Export RIS download
  await page.locator('.doc-card[data-id="doc-1"] .doc-card-check-btn').click()
  await page.locator('.doc-card[data-id="doc-2"] .doc-card-check-btn').click()
  await expect(page.locator('#lib-select-toolbar')).toBeVisible()
  await page.locator('#lib-select-cite-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{vaswani2017transformer,devlin2019bert}')

  await page.locator('#lib-select-export-citations-btn').click()
  await expect(page.locator('#lib-select-export-menu')).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await page.locator('#lib-select-export-menu [data-citation-format="ris"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('selected.ris')
  expect(exportPayload).toEqual({ doc_ids: ['doc-1', 'doc-2'], scope: 'selected', format: 'ris' })
})

test('DOI/arXiv import, BibTeX upload, and Pending PDFs drawer attach/retry/delete flow', async ({ page }) => {
  const docs = []
  let pending = []

  await mockBaseRoutes(page, { documents: docs })
  await page.route('**/api/library/pending-imports', route => route.fulfill({
    json: { pending_imports: pending, total: pending.length },
  }))
  await page.route('**/api/library/import-identifier', route => {
    const body = route.request().postDataJSON()
    if (body.identifier === '10.1000/paywalled') {
      const item = {
        id: 'pend-1',
        source: 'doi',
        title: 'Paywalled Study on Reasoning',
        status: 'awaiting_pdf',
        error_code: 'oa_pdf_not_found',
        bibliography: {
          citekey: 'smith2025paywalled',
          title: 'Paywalled Study on Reasoning',
          authors: ['Jane Smith'],
          year: 2025,
          doi: '10.1000/paywalled',
        },
      }
      pending = [item]
      return route.fulfill({ json: { status: 'pending_pdf', pending_import_id: 'pend-1', bibliography: item.bibliography } })
    }
    return route.fulfill({ status: 400, json: { detail: { code: 'invalid_identifier' } } })
  })
  await page.route('**/api/library/import-citations', route => {
    const item2 = {
      id: 'pend-2',
      source: 'bibtex',
      title: 'Queued BibTeX Entry',
      status: 'awaiting_pdf',
      bibliography: { citekey: 'doe2024queued', title: 'Queued BibTeX Entry', year: 2024 },
    }
    pending = [...pending, item2]
    return route.fulfill({
      json: {
        imported: [],
        enriched: [],
        pending_pdfs: [{ pending_import_id: 'pend-2', citekey: 'doe2024queued', title: 'Queued BibTeX Entry' }],
        skipped: [],
        errors: [],
      },
    })
  })
  await page.route('**/api/library/pending-imports/pend-1/fetch-oa', route => {
    pending = pending.map(p => (p.id === 'pend-1' ? { ...p, status: 'failed', error_code: 'oa_pdf_not_found' } : p))
    return route.fulfill({
      json: { status: 'failed', pending_import_id: 'pend-1', error_code: 'oa_pdf_not_found', pending_import: pending[0] },
    })
  })
  await page.route('**/api/library/pending-imports/pend-1/attach-pdf', route => {
    pending = pending.filter(p => p.id !== 'pend-1')
    const promoted = makeDoc('doc-promoted', 'Paywalled Study on Reasoning', { citekey: 'smith2025paywalled', title: 'Paywalled Study on Reasoning', year: 2025 })
    docs.push(promoted)
    return route.fulfill({ json: { status: 'imported', doc_id: 'doc-promoted', bibliography: promoted.metadata.bibliography, document: promoted } })
  })
  await page.route('**/api/library/pending-imports/pend-2', route => {
    if (route.request().method() === 'DELETE') {
      pending = pending.filter(p => p.id !== 'pend-2')
      return route.fulfill({ json: { status: 'deleted', pending_import_id: 'pend-2' } })
    }
    return route.fallback()
  })

  await gotoApp(page)
  await expect(page.locator('#lib-pending-pdfs-btn')).toBeHidden()
  await expect(page.locator('#pending-pdfs-drawer')).toHaveAttribute('inert', '')
  await expect(page.locator('#pending-pdfs-drawer')).toHaveAttribute('aria-hidden', 'true')

  // 1. Open Add Document -> DOI/arXiv/BibTeX card -> submit paywalled DOI -> Pending PDFs badge shows 1
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await page.locator('#document-source-citation').click()
  await expect(page.locator('#citation-import-modal')).toBeVisible()
  await page.locator('#identifier-import-input').fill('10.1000/paywalled')
  await page.locator('#identifier-import-submit').click()
  await expect(page.locator('#citation-import-modal')).toBeHidden()
  await expect(page.locator('#lib-pending-pdfs-btn')).toBeVisible()
  await expect(page.locator('#lib-pending-pdfs-count')).toHaveText('1')

  // 2. Upload .bib file via second tab -> verify file input is keyboard-reachable via Tab
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await page.locator('#document-source-citation').click()
  await page.locator('#citation-import-tab-file').click()
  await page.locator('#citation-import-tab-file').focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('#citations-file-input')).toBeFocused()
  await page.locator('#citations-file-input').setInputFiles({
    name: 'refs.bib',
    mimeType: 'application/x-bibtex',
    buffer: Buffer.from(BIB_VASWANI),
  })
  await expect(page.locator('#citations-file-import-submit')).toBeEnabled()
  await page.locator('#citations-file-import-submit').click()
  await expect(page.locator('#citations-file-import-status')).toBeVisible()
  await expect(page.locator('#lib-pending-pdfs-count')).toHaveText('2')

  // 3. Open Pending PDFs drawer -> verify inert cleared & Tab trap -> Retry OA -> Attach PDF -> Remove last & close safely
  await page.locator('.citation-import-open-pending-btn').click()
  const drawer = page.locator('#pending-pdfs-drawer')
  await expect(drawer).toHaveClass(/open/)
  await expect(drawer).not.toHaveAttribute('inert', '')
  await expect(drawer).toHaveAttribute('aria-hidden', 'false')
  await expect(page.locator('#pending-pdfs-close-btn')).toBeFocused()
  await expect(page.locator('.pending-pdf-card')).toHaveCount(2)

  // Shift+Tab from first control wraps to last button inside drawer; Tab from last wraps back to close button
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('.pending-pdf-card[data-pending-id="pend-2"] .pending-pdf-delete-btn')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('#pending-pdfs-close-btn')).toBeFocused()

  const card1 = page.locator('.pending-pdf-card[data-pending-id="pend-1"]')
  await card1.locator('.pending-pdf-retry-oa-btn').click()
  await expect(card1.locator('.pending-pdf-error')).toBeVisible()

  await card1.locator('input[type="file"]').setInputFiles({
    name: 'paywalled.pdf',
    mimeType: 'application/pdf',
    buffer: SAMPLE_PDF_A,
  })
  await expect(page.locator('.pending-pdf-card')).toHaveCount(1)
  await expect(page.locator('.doc-card[data-id="doc-promoted"]')).toBeVisible()

  await page.locator('.pending-pdf-card[data-pending-id="pend-2"] .pending-pdf-delete-btn').click()
  await expect(page.locator('.pending-pdf-card')).toHaveCount(0)
  await expect(page.locator('#lib-pending-pdfs-btn')).toBeHidden()

  // Closing drawer after removing last item restores focus outside drawer (to visible #lib-upload-btn) and re-applies inert
  await page.keyboard.press('Escape')
  await expect(drawer).not.toHaveClass(/open/)
  await expect(drawer).toHaveAttribute('aria-hidden', 'true')
  await expect(drawer).toHaveAttribute('inert', '')
  await expect(page.locator('#lib-upload-btn')).toBeFocused()
})

test('document source modal traps Tab focus cleanly in General Mode when citation source is hidden', async ({ page }) => {
  await mockBaseRoutes(page, { workspaceSettings: { preferred_workspace_mode: 'general' } })
  await gotoApp(page)
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await expect(page.locator('#document-source-modal')).toBeVisible()
  await expect(page.locator('#document-source-citation')).toBeHidden()
  await expect(page.locator('#document-source-local')).toBeFocused()

  // Tab from #document-source-web must wrap back to #document-source-close (skipping hidden citation card)
  await page.locator('#document-source-web').focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('#document-source-close')).toBeFocused()

  // Shift+Tab from #document-source-close must wrap back to #document-source-web
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#document-source-web')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('#document-source-modal')).toBeHidden()
})

test('viewer kebab/export menu, citation hover card, and Related Work sidebar copy & download BibTeX', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const doc = makeDoc('doc-viewer', 'Transformer Survey', {
    citekey: 'survey2026transformer',
    title: 'Transformer Survey',
    year: 2026,
  })
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-viewer/pdf', route => route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    body: SAMPLE_PDF_CITATION,
  }))
  await page.route('**/api/library/doc-viewer/references', route => route.fulfill({
    json: { references: { '1': 'A. Vaswani, N. Shazeer. Attention Is All You Need. NeurIPS, 2017.' } },
  }))
  await page.route('**/api/library/doc-viewer/reference-ranking*', route => route.fulfill({
    json: {
      status: 'complete',
      target_lang: 'ko',
      top: ['1'],
      items: {
        1: {
          score: 96,
          rank: 1,
          relation: 'uses',
          reason: 'Core architecture foundation.',
          concepts: ['self-attention'],
          pages: [1],
          entry_page: 1,
          text: 'A. Vaswani, N. Shazeer. Attention Is All You Need. NeurIPS, 2017.',
        },
      },
    },
  }))
  await page.route('**/api/library/doc-viewer/citation*', route => {
    const fmt = new URL(route.request().url()).searchParams.get('format') || 'bibtex'
    if (fmt === 'ris') {
      return route.fulfill({
        status: 200,
        contentType: 'application/x-research-info-systems; charset=utf-8',
        headers: { 'Content-Disposition': 'attachment; filename="survey2026transformer.ris"' },
        body: 'TY  - JOUR\nTI  - Transformer Survey\nER  -',
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/x-bibtex; charset=utf-8',
      headers: { 'Content-Disposition': 'attachment; filename="survey2026transformer.bib"' },
      body: '@article{survey2026transformer,\n  title = {{Transformer Survey}},\n  year = {2026}\n}',
    })
  })
  await page.route('**/api/library/doc-viewer/related-references/export*', route => route.fulfill({
    status: 200,
    contentType: 'application/x-bibtex; charset=utf-8',
    headers: { 'Content-Disposition': 'attachment; filename="survey2026transformer-references.bib"' },
    body: BIB_VASWANI,
  }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-viewer' })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen.active')).toBeVisible()

  // 1. Viewer kebab Copy BibTeX & Copy \cite{} + Export menu RIS download
  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#viewer-copy-bibtex-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('@article{survey2026transformer,')

  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#viewer-copy-cite-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{survey2026transformer}')

  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#export-btn').click()
  await expect(reader.locator('#export-format-menu')).toBeVisible()
  const risDownloadPromise = page.waitForEvent('download')
  await reader.locator('#export-format-menu [data-format="ris"]').click()
  const risDownload = await risDownloadPromise
  expect(risDownload.suggestedFilename()).toBe('survey2026transformer.ris')

  // 2. Citation hover card 1-click Copy BibTeX & Copy \cite{}
  const marker = reader.locator('.citation-marker-box').first()
  await expect(marker).toBeVisible()
  await marker.focus()
  // Focusing scrolls the marker into view, and a scroll closes the card, so let it happen first
  await evaluateReader(page, () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await marker.press('Space')
  const tooltip = reader.locator('.citation-tooltip')
  await expect(tooltip).toBeVisible()
  const copyCite = tooltip.locator('.citation-tooltip-copy-cite-btn')
  await copyCite.click()
  // The check mark takes the place of the icon and leaves again.
  const check = copyCite.locator('.citation-action-check')
  await expect(check).toHaveCSS('opacity', '1')
  await expect(copyCite).toHaveText('\\cite{}')
  await expect(check).toHaveCSS('opacity', '0')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{vaswani2017attention}')
  await tooltip.locator('.citation-tooltip-copy-bibtex-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('@misc{vaswani2017attention,')
  await page.keyboard.press('Escape')

  // 3. Related Work sidebar 1-click Copy BibTeX, Copy \cite{}, and Download references.bib
  await reader.locator('#outline-toggle-btn').click()
  await reader.locator('[data-navigation="references"]').click()
  const panel = reader.locator('#related-references-panel')
  const firstRef = panel.locator('.related-reference').first()
  await expect(firstRef).toBeVisible()
  await firstRef.locator('.related-reference-copy-cite-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{vaswani2017attention}')
  await firstRef.locator('.related-reference-copy-bibtex-btn').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('@misc{vaswani2017attention,')

  const bibDownloadPromise = page.waitForEvent('download')
  await panel.locator('.related-references-download-bib-btn').click()
  const bibDownload = await bibDownloadPromise
  expect(bibDownload.suggestedFilename()).toBe('survey2026transformer-references.bib')
})

test('library freeform user_tags chips, inline add/remove, and tag filter stay separate from ontology categories', async ({ page }) => {
  const doc1 = {
    ...makeDoc('doc-tag-1', 'Attention Is All You Need', { citekey: 'vaswani2017attention', title: 'Attention Is All You Need', year: 2017 }),
    metadata: {
      title: 'Attention Is All You Need',
      categories: ['Transformers'],
      paper_tags: { primary_topics: [{ name: 'Transformers' }], domains: [], methods: [] },
      user_tags: ['to-read'],
      bibliography: { citekey: 'vaswani2017attention', title: 'Attention Is All You Need', year: 2017 },
    },
  }
  const doc2 = {
    ...makeDoc('doc-tag-2', 'BERT Pre-training', { citekey: 'devlin2019bert', title: 'BERT Pre-training', year: 2019 }),
    metadata: {
      title: 'BERT Pre-training',
      categories: ['to-read'], // Same string in ontology categories must NOT satisfy user_tags filter
      user_tags: ['baseline'],
      bibliography: { citekey: 'devlin2019bert', title: 'BERT Pre-training', year: 2019 },
    },
  }

  await mockBaseRoutes(page, { documents: [doc1, doc2] })
  await page.route('**/api/library/doc-tag-1/primer*', route => route.fulfill({ json: { status: 'ready', hook: 'Summary.' } }))

  const putTagPayloads = []
  await page.route('**/api/library/doc-tag-1/user-tags', route => {
    const body = route.request().postDataJSON()
    putTagPayloads.push(body)
    doc1.metadata = { ...doc1.metadata, user_tags: body.tags }
    return route.fulfill({ json: { status: 'success', user_tags: body.tags, metadata: doc1.metadata } })
  })

  await gotoApp(page)

  // 1. User tag filter chips render separately from ontology categories and filter strictly by metadata.user_tags
  const userTagBar = page.locator('#library-user-tag-filters')
  await expect(userTagBar).toBeVisible()
  const toReadFilter = userTagBar.locator('.user-tag-filter-btn[data-user-tag="to-read"]')
  await expect(toReadFilter).toBeVisible()
  await toReadFilter.click()
  await expect(page.locator('.doc-card[data-id="doc-tag-1"]')).toBeVisible()
  await expect(page.locator('.doc-card[data-id="doc-tag-2"]')).toHaveCount(0)

  // Toggle off restores both cards
  await toReadFilter.click()
  await expect(page.locator('.doc-card[data-id="doc-tag-2"]')).toBeVisible()

  // 2. Detail panel inline add & remove updates metadata.user_tags without mutating ontology paper_tags/categories
  await page.locator('.doc-card[data-id="doc-tag-1"] .doc-info-btn').click()
  await expect(page.locator('#lib-detail-panel.open')).toBeVisible()
  await expect(page.locator('#lib-detail-tags')).toContainText('Transformers')
  await expect(page.locator('#lib-detail-user-tags .lib-detail-user-tag-chip[data-user-tag="to-read"]')).toBeVisible()

  await page.locator('#lib-detail-user-tag-input').fill('must-cite')
  await page.locator('#lib-detail-user-tag-add-btn').click()
  await expect(page.locator('#lib-detail-user-tags .lib-detail-user-tag-chip[data-user-tag="must-cite"]')).toBeVisible()
  expect(putTagPayloads.at(-1)).toEqual({ tags: ['to-read', 'must-cite'] })
  await expect(userTagBar.locator('.user-tag-filter-btn[data-user-tag="must-cite"]')).toBeVisible()
  await expect(page.locator('#lib-detail-tags')).toContainText('Transformers')

  // Remove 'to-read' tag inline
  await page.locator('#lib-detail-user-tags .lib-detail-user-tag-chip[data-user-tag="to-read"] .lib-detail-user-tag-remove').click()
  await expect(page.locator('#lib-detail-user-tags .lib-detail-user-tag-chip[data-user-tag="to-read"]')).toHaveCount(0)
  expect(putTagPayloads.at(-1)).toEqual({ tags: ['must-cite'] })
  expect(doc1.metadata.categories).toEqual(['Transformers'])
  expect(doc1.metadata.paper_tags.primary_topics[0].name).toBe('Transformers')
})

test('Notes page Document Notes renders and edits external_notes independently of page_<N> memos', async ({ page }) => {
  const doc = {
    ...makeDoc('doc-ext-notes', 'Imported Zotero Paper', { citekey: 'zotero2026paper', title: 'Imported Zotero Paper', year: 2026 }),
    metadata: {
      title: 'Imported Zotero Paper',
      author: 'Ada Lovelace',
      external_notes: [
        {
          id: 'note_z1',
          source: 'zotero',
          title: 'Zotero Child Note',
          content_md: 'Initial takeaway from Zotero.',
          zotero_key: 'ZK_9001',
          updated_at: '2026-12-20T10:00:00Z',
        },
      ],
    },
  }

  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-ext-notes/annotations*', route => route.fulfill({
    json: { annotations: {}, memos: {}, revision: 1 },
  }))
  await page.route('**/api/library/doc-ext-notes/primer*', route => route.fulfill({
    json: { status: 'ready', hook: 'Briefing summary.' },
  }))

  const savedExternalNotePayloads = []
  await page.route('**/api/library/doc-ext-notes/external-notes', route => {
    const body = route.request().postDataJSON()
    savedExternalNotePayloads.push(body)
    doc.metadata = { ...doc.metadata, external_notes: body.notes }
    return route.fulfill({ json: { status: 'success', external_notes: body.notes, metadata: doc.metadata } })
  })

  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
  await expect(page.locator('#page-notes.active')).toBeVisible()

  // Paper has 0 page memos, yet appears under "Has notes" filter because of external_notes
  await expect(page.locator('.notes-filter-count-hasnotes')).toHaveText('1')
  await page.locator('.notes-filter-tab-btn[data-filter="hasNotes"]').click()
  await expect(page.locator('.notes-paper-row[data-doc-id="doc-ext-notes"]')).toBeVisible()

  // Memo tab still shows 0 page memos; Document Notes tab shows 1 Zotero note
  const docNotesTab = page.locator('.notes-tab-btn[data-subtab="document-notes"]')
  await expect(docNotesTab.locator('.notes-tab-count')).toHaveText('1')
  await expect(page.locator('.notes-tab-btn[data-subtab="memo"] .notes-tab-count')).toHaveText('0')

  await docNotesTab.click()
  const zoteroCard = page.locator('.notes-doc-note-card[data-note-id="note_z1"]')
  await expect(zoteroCard).toBeVisible()
  await expect(zoteroCard).toHaveAttribute('data-note-source', 'zotero')
  await expect(zoteroCard).toContainText('Zotero Child Note')
  await expect(zoteroCard).toContainText('Initial takeaway from Zotero.')

  // Edit imported Zotero note -> preserves source='zotero' and zotero_key='ZK_9001'
  await zoteroCard.locator('.notes-doc-note-edit-btn').click()
  await page.locator('#notes-doc-note-title-input').fill('Edited Zotero Note')
  await page.locator('#notes-doc-note-content-input').fill('Updated **Zotero** takeaway.')
  await page.locator('.notes-doc-note-save-btn').click()
  await expect(page.locator('.notes-doc-note-card[data-note-id="note_z1"]')).toContainText('Edited Zotero Note')
  expect(savedExternalNotePayloads.at(-1).notes[0]).toMatchObject({
    id: 'note_z1',
    source: 'zotero',
    zotero_key: 'ZK_9001',
    title: 'Edited Zotero Note',
    content_md: 'Updated **Zotero** takeaway.',
  })

  // Add a manual document note -> count increments to 2
  await page.locator('.notes-doc-note-add-btn').click()
  await page.locator('#notes-doc-note-title-input').fill('Manual Follow-up')
  await page.locator('#notes-doc-note-content-input').fill('Check ablation table.')
  await page.locator('.notes-doc-note-save-btn').click()
  await expect(docNotesTab.locator('.notes-tab-count')).toHaveText('2')
  await expect(page.locator('.notes-doc-note-card[data-note-source="manual"]')).toContainText('Manual Follow-up')

  // Delete the manual note -> count returns to 1 and Zotero note remains intact
  await page.locator('.notes-doc-note-card[data-note-source="manual"] .notes-doc-note-delete-btn').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(docNotesTab.locator('.notes-tab-count')).toHaveText('1')
  await expect(page.locator('.notes-doc-note-card[data-note-id="note_z1"]')).toBeVisible()
})

test('Obsidian single .md and vault .zip export modal works from Library and Viewer', async ({ page }) => {
  const doc1 = makeDoc('doc-obs-1', 'Attention Is All You Need', { citekey: 'vaswani2017attention', title: 'Attention Is All You Need', year: 2017 })
  const doc2 = makeDoc('doc-obs-2', 'BERT Pre-training', { citekey: 'devlin2019bert', title: 'BERT Pre-training', year: 2019 })
  await mockBaseRoutes(page, { documents: [doc1, doc2] })
  await page.route('**/api/library/doc-obs-1/primer*', route => route.fulfill({ json: { status: 'ready', hook: 'Summary.' } }))
  await page.route('**/api/library/doc-obs-1/pdf', route => route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    body: SAMPLE_PDF_A,
  }))

  const singlePayloads = []
  const vaultPayloads = []
  await page.route('**/api/library/doc-obs-1/export-obsidian', route => {
    singlePayloads.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'text/markdown; charset=utf-8',
      headers: { 'Content-Disposition': 'attachment; filename="vaswani2017attention.md"' },
      body: '---\ncitekey: vaswani2017attention\n---\n# Attention Is All You Need\n',
    })
  })
  await page.route('**/api/library/export-obsidian', route => {
    vaultPayloads.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/zip',
      headers: { 'Content-Disposition': 'attachment; filename="easypaper-obsidian-vault.zip"' },
      body: Buffer.from('PK\x05\x06' + '\x00'.repeat(18)),
    })
  })

  await gotoApp(page)

  // 1. Library toolbar Obsidian button opens vault modal with keyboard Tab trap & Escape close
  await page.locator('#lib-obsidian-export-btn').click()
  const modal = page.locator('#obsidian-export-modal')
  await expect(modal).toBeVisible()
  await expect(page.locator('#obsidian-scope-research')).toBeChecked()
  await page.locator('#obsidian-export-submit').focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('#obsidian-export-close')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#obsidian-export-submit')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()

  // 2. Default card view kebab menu includes single-paper Obsidian (.md) export action
  const card1 = page.locator('.doc-card[data-id="doc-obs-1"]')
  await card1.locator('.doc-card-kebab-btn').click()
  const cardObsidianItem = page.locator('.library-row-action-menu:visible .doc-card-export-obsidian-btn')
  await expect(cardObsidianItem).toBeVisible()
  await cardObsidianItem.click()
  await expect(modal).toBeVisible()
  await expect(page.locator('#obsidian-export-scope-group')).toBeHidden()
  const cardMenuDownloadPromise = page.waitForEvent('download')
  await page.locator('#obsidian-export-submit').click()
  const cardMenuDownload = await cardMenuDownloadPromise
  expect(cardMenuDownload.suggestedFilename()).toBe('vaswani2017attention.md')
  expect(singlePayloads.at(-1)).toMatchObject({ include_translation: false })
  await expect(modal).toBeHidden()

  // 3. Library Detail Panel -> Single paper Obsidian (.md) export with include_translation toggle
  await card1.locator('.doc-info-btn').click()
  await expect(page.locator('#lib-detail-panel.open')).toBeVisible()
  await page.locator('#lib-detail-citation-bar .overleaf-obsidian-btn').click()
  await expect(modal).toBeVisible()
  await expect(page.locator('#obsidian-export-scope-group')).toBeHidden()
  await expect(page.locator('#obsidian-preserve-folders-wrap')).toBeHidden()
  await expect(page.locator('#obsidian-include-bibtex-wrap')).toBeHidden()
  await page.locator('#obsidian-include-translation').check()
  const singleDownloadPromise = page.waitForEvent('download')
  await page.locator('#obsidian-export-submit').click()
  const singleDownload = await singleDownloadPromise
  expect(singleDownload.suggestedFilename()).toBe('vaswani2017attention.md')
  expect(singlePayloads.at(-1)).toMatchObject({ include_translation: true })
  await expect(modal).toBeHidden()
  await page.locator('#lib-detail-close-btn').click()

  // 4. Multi-select bulk export -> Vault (.zip) export with preserve_folders / include_bibtex / include_translation toggles
  await page.locator('.doc-card[data-id="doc-obs-1"] .doc-card-check-btn').click()
  await page.locator('.doc-card[data-id="doc-obs-2"] .doc-card-check-btn').click()
  await page.locator('#lib-select-export-citations-btn').click()
  await page.locator('#lib-select-export-menu [data-obsidian-vault="selected"]').click()
  await expect(modal).toBeVisible()
  await expect(page.locator('#obsidian-scope-selected')).toBeChecked()
  await expect(page.locator('#obsidian-preserve-folders')).toBeChecked()
  await expect(page.locator('#obsidian-include-bibtex')).toBeChecked()
  await page.locator('#obsidian-preserve-folders').uncheck()
  await page.locator('#obsidian-include-translation').check()
  const vaultDownloadPromise = page.waitForEvent('download')
  await page.locator('#obsidian-export-submit').click()
  const vaultDownload = await vaultDownloadPromise
  expect(vaultDownload.suggestedFilename()).toBe('easypaper-obsidian-vault.zip')
  expect(vaultPayloads.at(-1)).toMatchObject({
    scope: 'selected',
    doc_ids: ['doc-obs-1', 'doc-obs-2'],
    preserve_folders: false,
    include_bibtex: true,
    include_translation: true,
  })
  await expect(modal).toBeHidden()

  // 3. Viewer export menu -> Single paper Obsidian (.md) export modal
  await page.evaluate(() => { location.hash = '#viewer?id=doc-obs-1' })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen.active')).toBeVisible()
  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#export-btn').click()
  await expect(reader.locator('#export-format-menu')).toBeVisible()
  await reader.locator('#export-format-menu [data-format="obsidian-md"]').click()
  await expect(reader.locator('#obsidian-export-modal')).toBeVisible()
  const viewerDownloadPromise = page.waitForEvent('download')
  await reader.locator('#obsidian-export-submit').click()
  const viewerDownload = await viewerDownloadPromise
  expect(viewerDownload.suggestedFilename()).toBe('vaswani2017attention.md')
  expect(singlePayloads.at(-1)).toMatchObject({ include_translation: false })
})

async function findVisibleHangul(page, { reader = false, selectors = null } = {}) {
  const evaluate = reader
    ? (fn, arg) => evaluateReader(page, fn, arg)
    : (fn, arg) => page.evaluate(fn, arg)
  return evaluate(rootSelectors => {
    const hangulRe = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/
    const excluded = '[dir="auto"], [data-i18n-skip], .pdf-page, .translation-content, .chat-message-content, .memo-content'
    const roots = rootSelectors
      ? rootSelectors.flatMap(sel => {
        const matches = [...document.querySelectorAll(sel)]
        return matches.length ? matches : [{ __missingSelector: sel }]
      })
      : [document.body]
    const isVisible = element => {
      if (!element) return false
      const style = getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
    }
    const findings = []
    for (const root of roots) {
      if (root?.__missingSelector) {
        findings.push(`MISSING_ROOT:${root.__missingSelector}`)
        continue
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node
      while ((node = walker.nextNode())) {
        const parent = node.parentElement
        const value = node.nodeValue.replace(/\s+/g, ' ').trim()
        if (parent && isVisible(parent) && !parent.closest(excluded) && hangulRe.test(value) && value !== '한국어') {
          findings.push(value)
        }
      }
      const attrTargets = [
        ...(root.matches?.('[title], [placeholder], [aria-label]') ? [root] : []),
        ...root.querySelectorAll('[title], [placeholder], [aria-label]'),
      ]
      for (const element of attrTargets) {
        if (!isVisible(element) || element.closest(excluded)) continue
        for (const attribute of ['title', 'placeholder', 'aria-label']) {
          const value = element.getAttribute(attribute) || ''
          if (hangulRe.test(value)) findings.push(`${attribute}: ${value}`)
        }
      }
    }
    return [...new Set(findings)]
  }, selectors)
}

const NON_KOREAN_TRACK2_LOCALES = [
  {
    locale: 'en',
    pendingLabel: 'Pending PDFs',
    docNotesLabel: 'Document Notes',
    integrationsLabel: 'Integrations',
    zoteroTitle: 'Zotero Web API v3 Sync',
    conflictTitle: 'Zotero Sync Conflicts',
    conflictVenueLabel: 'Venue',
  },
  {
    locale: 'ja',
    pendingLabel: '保留PDF',
    docNotesLabel: '文書ノート',
    integrationsLabel: '連携',
    zoteroTitle: 'Zotero Web API v3 同期',
    conflictTitle: 'Zotero同期の競合を解決',
    conflictVenueLabel: '会議・ジャーナル',
  },
  {
    locale: 'zh-Hans',
    pendingLabel: '待补 PDF',
    docNotesLabel: '文档笔记',
    integrationsLabel: '集成',
    zoteroTitle: 'Zotero Web API v3 同步',
    conflictTitle: 'Zotero 同步冲突解决',
    conflictVenueLabel: '会议 / 期刊',
  },
]

for (const cfg of NON_KOREAN_TRACK2_LOCALES) {
  test(`Track 2 UI surfaces render cleanly in ${cfg.locale} with zero Korean Hangul leakage`, async ({ page }) => {
    const doc = {
      ...makeDoc('doc-t2-i18n', 'Attention Is All You Need', {
        citekey: 'vaswani2017attention',
        citekey_locked: true,
        entry_type: 'inproceedings',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        year: 2017,
        venue: 'NeurIPS',
        doi: '10.48550/arXiv.1706.03762',
        arxiv_id: '1706.03762',
        citation_count: 120000,
      }),
      metadata: {
        title: 'Attention Is All You Need',
        author: 'Ashish Vaswani',
        user_tags: ['to-read'],
        external_notes: [
          {
            id: 'note_i18n_1',
            source: 'zotero',
            title: 'Zotero Reading Note',
            content_md: 'Key transformer takeaway.',
            zotero_key: 'ZK_101',
            updated_at: '2026-12-20T10:00:00Z',
          },
        ],
        bibliography: {
          citekey: 'vaswani2017attention',
          citekey_locked: true,
          entry_type: 'inproceedings',
          title: 'Attention Is All You Need',
          authors: ['Ashish Vaswani', 'Noam Shazeer'],
          year: 2017,
          venue: 'NeurIPS',
          doi: '10.48550/arXiv.1706.03762',
          arxiv_id: '1706.03762',
          citation_count: 120000,
        },
      },
    }

    const pendingItems = [
      {
        id: 'pend-i18n-1',
        source: 'doi',
        title: 'Paywalled Reasoning Benchmark',
        status: 'failed',
        error_code: 'oa_pdf_not_found',
        bibliography: {
          citekey: 'smith2026benchmark',
          title: 'Paywalled Reasoning Benchmark',
          authors: ['Jane Smith'],
          year: 2026,
          doi: '10.1000/benchmark',
        },
      },
    ]

    const zoteroConnection = {
      configured: true,
      user_id: '555123',
      library_type: 'user',
      group_ids: ['9001'],
      allow_group_folder_push: false,
      enabled: true,
      auto_sync_interval_min: 15,
      remote_delete_policy: 'trash',
      local_delete_policy: 'unlink_only',
      prefer_local_api: true,
      sync_notes: true,
      sync_tags: true,
      sync_auto_tags: false,
      push_ai_tags: false,
      sync_collections: true,
      sync_pdfs: true,
      last_library_version: 12,
      group_versions: {},
      last_synced_at: '2026-12-21T05:00:00Z',
      last_status: 'ok',
      last_error: null,
      backoff_until: null,
      updated_at: '2026-12-21T05:00:00Z',
      has_api_key: true,
      credential_storage: { available: true },
      local_api_available: true,
      delegated_to_remote: false,
      open_conflicts_count: 2,
    }

    const zoteroConflicts = [
      {
        id: 'conf-i18n-field',
        entity_type: 'item',
        local_id: 'doc-t2-i18n',
        doc_title: 'Attention Is All You Need',
        zotero_library: 'user:555123',
        zotero_key: 'ITEM_01',
        conflict_kind: 'field_edit',
        base: { bibliography: { title: 'Attention', venue: 'arXiv', year: 2017 }, user_tags: ['nlp'] },
        local: { bibliography: { title: 'Attention Is All You Need', venue: 'NeurIPS', year: 2017 }, user_tags: ['nlp', 'core'] },
        remote: { bibliography: { title: 'Attention Is All You Need (Zotero)', venue: 'NIPS', year: 2017 }, user_tags: ['nlp', 'zotero'] },
        status: 'open',
        resolution: null,
        created_at: '2026-12-21T05:00:00Z',
        resolved_at: null,
      },
      {
        id: 'conf-i18n-note',
        entity_type: 'note',
        local_id: 'doc-t2-i18n',
        doc_title: 'Attention Is All You Need',
        zotero_library: 'user:555123',
        zotero_key: 'NOTE_01',
        conflict_kind: 'note_edit',
        base: { note_hash: 'h0' },
        local: { html: '<p>Local managed note summary</p>', hash: 'h1' },
        remote: { html: '<p>Remote Zotero note summary</p>', markdown: 'Remote Zotero note summary', hash: 'h2' },
        status: 'open',
        resolution: null,
        created_at: '2026-12-21T05:01:00Z',
        resolved_at: null,
      },
    ]

    await mockBaseRoutes(page, {
      documents: [doc],
      languageSettings: { ui_locale: cfg.locale, default_source_language: 'auto', target_language: cfg.locale === 'zh-Hans' ? 'zh-CN' : cfg.locale },
    })
    await page.route('**/api/library/pending-imports', route => route.fulfill({
      json: { pending_imports: pendingItems, total: pendingItems.length },
    }))
    await page.route('**/api/library/doc-t2-i18n/primer*', route => route.fulfill({
      json: { status: 'ready', hook: 'Transformer overview.' },
    }))
    await page.route('**/api/library/doc-t2-i18n/annotations*', route => route.fulfill({
      json: { annotations: {}, memos: {}, revision: 1 },
    }))
    await page.route('**/api/library/doc-t2-i18n/bibliography*', route => {
      if (route.request().method() === 'PATCH') {
        return route.fulfill({
          status: 409,
          json: { detail: { code: 'citation_citekey_duplicate', params: { citekey: 'dup2026' } } },
        })
      }
      return route.fulfill({ json: doc.metadata.bibliography })
    })
    await page.route('**/api/library/doc-t2-i18n/pdf', route => route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: SAMPLE_PDF_CITATION,
    }))
    await page.route('**/api/library/doc-t2-i18n/references', route => route.fulfill({
      json: { references: { '1': 'A. Vaswani, N. Shazeer. Attention Is All You Need. NeurIPS, 2017.' } },
    }))
    await page.route('**/api/library/doc-t2-i18n/reference-ranking*', route => route.fulfill({
      json: {
        status: 'complete',
        target_lang: 'en',
        top: ['1'],
        items: {
          1: {
            score: 95,
            rank: 1,
            relation: 'uses',
            reason: 'Core architecture.',
            concepts: ['self-attention'],
            pages: [1],
            entry_page: 1,
            text: 'A. Vaswani, N. Shazeer. Attention Is All You Need. NeurIPS, 2017.',
          },
        },
      },
    }))
    await page.route('**/api/zotero/connection*', route => route.fulfill({ json: zoteroConnection }))
    await page.route('**/api/zotero/conflicts?*', route => route.fulfill({
      json: { conflicts: zoteroConflicts, count: zoteroConflicts.length },
    }))
    await page.route('**/api/zotero/sync', route => route.fulfill({
      json: {
        pulled: 2,
        pushed: 1,
        merged: 0,
        pending_pdfs: 1,
        conflicts_opened: 2,
        excluded_local_only: 1,
        errors: [],
      },
    }))
    await page.route('**/api/zotero/local/status', route => route.fulfill({
      json: { available: true, zotero_version: '7.0.15' },
    }))
    await page.route('**/api/zotero/local/collections', route => route.fulfill({
      json: {
        collections: [{ key: 'C1', name: 'Transformers', parent_collection: null, num_items: 4 }],
      },
    }))

    await gotoApp(page)
    await expect(page.locator('html')).toHaveAttribute('lang', cfg.locale)

    // 1. Library toolbar, Pending PDFs badge, user_tags filter bar, card kebab menu, bulk citation bar
    await expect(page.locator('#lib-pending-pdfs-btn')).toContainText(cfg.pendingLabel)
    await expect(page.locator('#library-user-tag-filters')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, {
      selectors: ['#lib-pending-pdfs-btn', '#lib-obsidian-export-btn', '#library-user-tag-filters', '.doc-card[data-id="doc-t2-i18n"]'],
    })).toEqual([])

    await page.locator('.doc-card[data-id="doc-t2-i18n"] .doc-card-kebab-btn').click()
    await expect(page.locator('.library-row-action-menu:visible')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['.library-row-action-menu'] })).toEqual([])
    await page.keyboard.press('Escape')

    await page.locator('.doc-card[data-id="doc-t2-i18n"] .doc-card-check-btn').click()
    await page.locator('#lib-select-export-citations-btn').click()
    await expect(page.locator('#lib-select-export-menu')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, {
      selectors: ['#lib-select-cite-btn', '#lib-select-export-wrap'],
    })).toEqual([])
    await page.locator('#lib-select-close-btn').click()

    // 2. Detail panel (bibliography, Overleaf bar, user_tags) + Bibliography Edit modal + duplicate error
    await page.locator('.doc-card[data-id="doc-t2-i18n"] .doc-info-btn').click()
    await expect(page.locator('#lib-detail-panel.open')).toBeVisible()
    await expect(page.locator('#lib-detail-qi-citekey')).toContainText('vaswani2017attention')
    await expect.poll(() => findVisibleHangul(page, {
      selectors: ['#lib-detail-citation-bar', '#lib-detail-bib-edit-btn', '#lib-detail-quickinfo', '.lib-detail-user-tags-block'],
    })).toEqual([])

    await page.locator('#lib-detail-bib-edit-btn').click()
    await expect(page.locator('#bibliography-edit-modal')).toBeVisible()
    await page.locator('#bib-edit-citekey').fill('dup2026')
    await page.locator('#bibliography-edit-save-btn').click()
    await expect(page.locator('#bibliography-edit-error')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#bibliography-edit-modal'] })).toEqual([])
    await page.locator('#bibliography-edit-modal .close-btn').click()
    await expect(page.locator('#bibliography-edit-modal')).toHaveCount(0)
    await page.locator('#lib-detail-close-btn').click()

    // 3. Add Document source modal + Citation Import modal (both tabs) + Pending PDFs drawer
    await page.locator('#lib-upload-btn').click()
    await page.locator('#lib-add-paper-btn').click()
    await expect(page.locator('#document-source-modal')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#document-source-modal'] })).toEqual([])

    await page.locator('#document-source-citation').click()
    await expect(page.locator('#citation-import-modal')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#citation-import-modal'] })).toEqual([])
    await page.locator('#citation-import-tab-file').click()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#citation-import-modal'] })).toEqual([])
    await page.keyboard.press('Escape')

    await page.locator('#lib-pending-pdfs-btn').click()
    await expect(page.locator('#pending-pdfs-drawer.open')).toBeVisible()
    await expect(page.locator('.pending-pdf-card[data-pending-id="pend-i18n-1"] .pending-pdf-error')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#pending-pdfs-drawer'] })).toEqual([])
    await page.keyboard.press('Escape')

    // 4. Obsidian export modal
    await page.locator('#lib-obsidian-export-btn').click()
    await expect(page.locator('#obsidian-export-modal')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#obsidian-export-modal'] })).toEqual([])
    await page.keyboard.press('Escape')

    // 5. Notes page -> Document Notes tab & Add Note editor form
    await page.locator('.sidebar-nav-item[data-page="notes"]').click()
    await expect(page.locator('#page-notes.active')).toBeVisible()
    const docNotesTab = page.locator('.notes-tab-btn[data-subtab="document-notes"]')
    await expect(docNotesTab).toContainText(cfg.docNotesLabel)
    await docNotesTab.click()
    await expect(page.locator('.notes-doc-note-card[data-note-id="note_i18n_1"]')).toBeVisible()
    await page.locator('.notes-doc-note-add-btn').click()
    await expect(page.locator('.notes-doc-note-form')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, {
      selectors: ['.notes-tab-btn[data-subtab="document-notes"]', '.notes-document-notes-section'],
    })).toEqual([])

    // 6. Settings -> Integrations -> Zotero + Local API + Sync summary + Conflict Resolver modal
    await page.locator('#sidebar-settings-btn').click()
    await expect(page.locator('#settings-nav-integrations')).toContainText(cfg.integrationsLabel)
    await page.locator('#settings-nav-integrations').click()
    await expect(page.locator('#tab-integrations')).toBeVisible()
    await expect(page.locator('#zotero-section-heading')).toHaveText(cfg.zoteroTitle)
    await page.locator('#zotero-sync-now-btn').click()
    await expect(page.locator('#zotero-sync-summary')).toBeVisible()
    await page.locator('#zotero-local-check-btn').click()
    await expect(page.locator('#zotero-local-collections-list')).toContainText('Transformers')
    await expect.poll(() => findVisibleHangul(page, {
      selectors: ['#settings-nav-integrations', '#tab-integrations'],
    })).toEqual([])

    await page.locator('#zotero-open-conflicts-btn').click()
    const conflictModal = page.locator('#zotero-conflict-modal')
    await expect(conflictModal).toBeVisible()
    await expect(conflictModal.locator('#zotero-conflict-modal-title')).toHaveText(cfg.conflictTitle)
    await expect(conflictModal.locator('.zotero-conflict-card')).toHaveCount(2)
    await expect(conflictModal.locator('.zotero-conflict-card[data-conflict-id="conf-i18n-field"]')).toContainText(cfg.conflictVenueLabel)
    await expect(conflictModal.locator('.zotero-conflict-card[data-conflict-id="conf-i18n-note"] .zotero-conflict-note-hint')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, { selectors: ['#zotero-conflict-modal'] })).toEqual([])
    await page.keyboard.press('Escape')
    await page.locator('#close-settings-btn').click()

    // 7. Viewer Track 2 surfaces: kebab Copy BibTeX / \cite{}, Export menu, Related Work sidebar
    await page.evaluate(() => { location.hash = '#viewer?id=doc-t2-i18n' })
    const reader = activeReader(page)
    await expect(reader.locator('#viewer-screen.active')).toBeVisible()
    await reader.locator('#toolbar-kebab-btn').click()
    await reader.locator('#export-btn').click()
    await expect(reader.locator('#export-format-menu')).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, {
      reader: true,
      selectors: ['#viewer-copy-bibtex-btn', '#viewer-copy-cite-btn', '#export-format-menu'],
    })).toEqual([])
    await page.keyboard.press('Escape')
    await reader.locator('#outline-toggle-btn').click()
    await reader.locator('[data-navigation="references"]').click()
    await expect(reader.locator('#related-references-panel .related-reference').first()).toBeVisible()
    await expect.poll(() => findVisibleHangul(page, {
      reader: true,
      selectors: ['#related-references-panel'],
    })).toEqual([])
  })
}

test('search results survive user-tag edit, invalid chat time does not throw, identifier aria-invalid clears, pending drawer restores focus, and modal Tab does not double-fire', async ({ page }) => {
  const docAttn = makeDoc('doc-attn', 'Attention Is All You Need', {
    citekey: 'vaswani2017attention',
    entry_type: 'inproceedings',
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani'],
    year: 2017,
    venue: 'NeurIPS',
  })
  const docOther = makeDoc('doc-other', 'Diffusion Models Beat GANs', {
    citekey: 'dhariwal2021diffusion',
    entry_type: 'inproceedings',
    title: 'Diffusion Models Beat GANs',
    authors: ['Prafulla Dhariwal'],
    year: 2021,
    venue: 'NeurIPS',
  })
  let pendingItems = [
    {
      id: 'pend-focus-1',
      source: 'zotero_web',
      title: 'Pending Paper One',
      bibliography: { citekey: 'one2024pending', title: 'Pending Paper One', year: 2024 },
      status: 'awaiting_pdf',
      tags: [],
    },
    {
      id: 'pend-focus-2',
      source: 'zotero_web',
      title: 'Pending Paper Two',
      bibliography: { citekey: 'two2024pending', title: 'Pending Paper Two', year: 2024 },
      status: 'awaiting_pdf',
      tags: [],
    },
  ]

  await mockBaseRoutes(page, {
    documents: [docAttn, docOther],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/library/search*', route => route.fulfill({
    json: { documents: [docAttn] },
  }))
  await page.route('**/api/library/doc-attn/primer*', route => route.fulfill({
    json: { status: 'ready', hook: 'Self-attention overview.' },
  }))
  await page.route('**/api/library/doc-attn/bibliography*', route => route.fulfill({
    json: docAttn.metadata.bibliography,
  }))
  await page.route('**/api/library/doc-attn/user-tags', route => {
    const body = route.request().postDataJSON()
    docAttn.metadata = { ...docAttn.metadata, user_tags: body.tags || [] }
    return route.fulfill({
      json: { status: 'success', user_tags: docAttn.metadata.user_tags, metadata: docAttn.metadata },
    })
  })
  await page.route('**/api/conversations*', route => route.fulfill({
    json: {
      conversations: [
        { id: 'conv-bad-ts', title: 'Malformed Timestamp Chat', last_message_at: 'not-a-valid-date' },
      ],
    },
  }))
  await page.route('**/api/library/import-identifier', route => route.fulfill({
    status: 400,
    json: { detail: { code: 'invalid_identifier', fallback: 'Invalid DOI or arXiv identifier.' } },
  }))
  await page.route('**/api/library/pending-imports', route => route.fulfill({
    json: { pending_imports: pendingItems, total: pendingItems.length },
  }))
  await page.route('**/api/library/pending-imports/*', route => {
    if (route.request().method() === 'DELETE') {
      const id = route.request().url().split('/').pop()
      pendingItems = pendingItems.filter(p => p.id !== id)
      return route.fulfill({ json: { status: 'deleted', pending_import_id: id } })
    }
    return route.fallback()
  })

  await gotoApp(page)

  // 1. Active library search must stay intact when editing user tags on a search result
  await page.locator('#library-search-input').fill('Attention')
  await expect(page.locator('#library-search-status')).toBeVisible()
  await expect(page.locator('#library-grid .doc-card')).toHaveCount(1)
  await expect(page.locator('#library-grid .doc-card[data-id="doc-attn"]')).toBeVisible()

  await page.locator('#library-grid .doc-card[data-id="doc-attn"] .doc-info-btn').click()
  await expect(page.locator('#lib-detail-panel.open')).toBeVisible()
  await page.locator('#lib-detail-user-tag-input').fill('Transformers')
  await page.locator('#lib-detail-user-tag-add-btn').click()
  await expect(page.locator('#lib-detail-user-tags')).toContainText('Transformers')
  await expect(page.locator('#library-search-status')).toBeVisible()
  await expect(page.locator('#library-grid .doc-card')).toHaveCount(1)
  await expect(page.locator('#library-grid .doc-card[data-id="doc-attn"]')).toContainText('Transformers')

  // 2. Invalid chat timestamp in detail Questions tab renders cleanly without RangeError
  await page.locator('#lib-detail-panel .lib-detail-tab[data-tab="questions"]').click()
  await expect(page.locator('#lib-detail-panel-questions')).toContainText('Malformed Timestamp Chat')
  await page.locator('#lib-detail-close-btn').click()
  await page.locator('#library-search-clear-btn').click()

  // 3. #identifier-import-input clears aria-invalid on input and on modal reopen
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await page.locator('#document-source-citation').click()
  const citationModal = page.locator('#citation-import-modal')
  await expect(citationModal).toBeVisible()
  const idInput = page.locator('#identifier-import-input')
  await idInput.fill('bad-identifier')
  await page.locator('#identifier-import-submit').click()
  await expect(idInput).toHaveAttribute('aria-invalid', 'true')
  await idInput.type('1')
  await expect(idInput).not.toHaveAttribute('aria-invalid', 'true')

  // Re-trigger aria-invalid, close & reopen modal -> clearImportStatuses clears aria-invalid
  await page.locator('#identifier-import-submit').click()
  await expect(idInput).toHaveAttribute('aria-invalid', 'true')

  // 4. Tab wrapping inside #citation-import-modal does not double-fire via global modal handler
  const citLastBtn = page.locator('#identifier-import-submit')
  await citLastBtn.focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('#citation-import-close')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(citLastBtn).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(citationModal).not.toHaveClass(/is-visible/)
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await page.locator('#document-source-citation').click()
  await expect(idInput).not.toHaveAttribute('aria-invalid', 'true')
  await page.keyboard.press('Escape')

  // 5. Tab wrapping inside #obsidian-export-modal (with radio buttons) does not double-fire
  await page.locator('#lib-obsidian-export-btn').click()
  const obsModal = page.locator('#obsidian-export-modal')
  await expect(obsModal).toBeVisible()
  await page.locator('#obsidian-export-submit').focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('#obsidian-export-close')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#obsidian-export-submit')).toBeFocused()
  await page.keyboard.press('Escape')

  // 6. Removing cards inside #pending-pdfs-drawer restores focus to next card button, then close button
  await page.locator('#lib-pending-pdfs-btn').click()
  const drawer = page.locator('#pending-pdfs-drawer')
  await expect(drawer).toHaveClass(/open/)
  await expect(drawer.locator('.pending-pdf-card')).toHaveCount(2)

  await drawer.locator('.pending-pdf-card').first().locator('.pending-pdf-delete-btn').click()
  await expect(drawer.locator('.pending-pdf-card')).toHaveCount(1)
  await expect(drawer.locator('.pending-pdf-card').first().locator('.pending-pdf-attach-btn')).toBeFocused()

  await drawer.locator('.pending-pdf-card').first().locator('.pending-pdf-delete-btn').click()
  await expect(drawer.locator('.pending-pdf-card')).toHaveCount(0)
  await expect(page.locator('#pending-pdfs-close-btn')).toBeFocused()
})
