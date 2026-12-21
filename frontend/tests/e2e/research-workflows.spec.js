import { test, expect } from '@playwright/test'
import { activeReader, gotoApp, mockBaseRoutes, SAMPLE_PDF_A, SAMPLE_PDF_CITATION } from './helpers.js'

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
  await page.locator('.doc-card[data-id="doc-1"]').click()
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
  await marker.press('Space')
  const tooltip = reader.locator('.citation-tooltip')
  await expect(tooltip).toBeVisible()
  await tooltip.locator('.citation-tooltip-copy-cite-btn').click()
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
