import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, activeReader, gotoApp, mockBaseRoutes, waitForReaderReady } from './helpers.js'

const TYPES = [
  { value: 'research_paper', mode: 'research', label: '연구 논문', description: '' },
  { value: 'thesis', mode: 'research', label: '학위 논문', description: '' },
  { value: 'manual', mode: 'general', label: '매뉴얼', description: '' },
]

// The upload endpoint stores `doc`; the classification stays pending until the first poll.
async function setup(page, { status = 'pending', documents = [], folders = [] } = {}) {
  const doc = {
    id: 'doc-ai', filename: 'sample-a.pdf', total_pages: 1, metadata: { title: 'Sample A' }, translated_pages: [],
    document_mode: 'research', document_type: 'research_paper', classification_status: status, created_at: '2026-01-01T00:00:00Z',
  }
  const confirmations = []
  let polls = 0
  await mockBaseRoutes(page, { documents, folders })
  await page.route('**/api/library?*', route => {
    const mode = new URL(route.request().url()).searchParams.get('document_mode') || 'research'
    const listed = documents.filter(item => item.document_mode === mode)
    return route.fulfill({ json: { documents: listed, total: listed.length } })
  })
  await page.route('**/api/library/doc-ai/pdf', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/upload?*', route => {
    doc.classification_status = new URL(route.request().url()).searchParams.get('classification_method') === 'ai' ? 'pending' : 'confirmed'
    documents.push(doc)
    return route.fulfill({ status: 202, json: { session_id: doc.id } })
  })
  await page.route('**/api/upload/*/status', route => route.fulfill({ json: { status: 'succeeded', result: { ...doc, session_id: doc.id } } }))
  await page.route('**/api/library/doc-ai/classification', route => route.fulfill({ json: {
    status: ++polls === 1 ? 'pending' : 'needs_confirmation',
    recommendation: { document_mode: 'research', document_type: 'research_paper', reason: '초록과 참고문헌이 있습니다.' },
    current: { document_mode: 'research', document_type: 'research_paper' }, types: TYPES,
  } }))
  await page.route('**/api/library/doc-ai/classification/confirm', route => {
    const payload = route.request().postDataJSON()
    confirmations.push(payload)
    Object.assign(doc, payload, { classification_status: 'confirmed' })
    return route.fulfill({ json: { status: 'confirmed', ...payload } })
  })
  return { doc, documents, confirmations }
}

async function upload(page, choose, names = ['sample-a.pdf']) {
  await page.locator('#file-input').setInputFiles(names.map(name => ({ name, mimeType: 'application/pdf', buffer: SAMPLE_PDF_A })))
  await expect(page.locator('#document-type-modal')).toBeVisible()
  await choose()
}

test('AI 분류 업로드는 라이브러리에서 분류를 확정하고 문서로 이동하지 않는다', async ({ page }) => {
  const { confirmations } = await setup(page)
  await gotoApp(page)
  await upload(page, () => page.locator('#document-type-ai-btn').click())

  const modal = page.locator('#classification-confirmation-modal')
  await expect(modal).toBeVisible()
  await expect(modal.locator('#classification-confirmation-title')).toContainText('sample-a.pdf')
  await modal.locator('.document-type-option', { hasText: '학위 논문' }).click()
  await modal.locator('.confirm-btn').click()

  await expect(modal).toBeHidden()
  await expect(page.locator('#library-grid')).toContainText('Sample A')
  await expect(page.locator('#upload-popup-title')).toContainText('업로드 완료')
  expect(confirmations).toEqual([{ document_mode: 'research', document_type: 'thesis' }])
  await expect(page.locator('.workspace-document-frame')).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe('#library')
})

test('분류를 나중으로 미뤄도 라이브러리에 남고 문서를 열 때 다시 확정한다', async ({ page }) => {
  const { confirmations } = await setup(page)
  await gotoApp(page)
  await upload(page, () => page.locator('#document-type-ai-btn').click())
  await page.locator('#classification-confirmation-modal .cancel-btn').click()
  await expect(page.locator('#classification-confirmation-modal')).toBeHidden()
  await expect(page.locator('#library-grid')).toContainText('Sample A')
  await expect(page.locator('.workspace-document-frame')).toHaveCount(0)
  expect(confirmations).toEqual([])

  await page.evaluate(() => { location.hash = '#viewer?id=doc-ai' })
  await expect(activeReader(page).locator('#classification-confirmation-modal .confirm-btn')).toBeEnabled()
  // The shell's opaque loading overlay must not cover the dialog inside the document frame.
  await expect(page.locator('.workspace-document-loading:not([hidden])')).toHaveCount(0)
  await expect(activeReader(page).locator('#classification-confirmation-modal .cancel-btn')).toBeHidden()
  await activeReader(page).locator('#classification-confirmation-modal .confirm-btn').click()
  await waitForReaderReady(page)
  expect(confirmations).toHaveLength(1)
})

test('직접 분류한 업로드는 기존처럼 바로 문서를 연다', async ({ page }) => {
  await setup(page)
  await gotoApp(page)
  await upload(page, async () => {
    await page.locator('#document-type-options button').first().click()
    await page.locator('#document-type-confirm-btn').click()
  })
  await waitForReaderReady(page)
  await expect(page.locator('#classification-confirmation-modal')).toHaveCount(0)
})

test('여러 문서를 AI로 분류하면 문서마다 차례로 확정한다', async ({ page }) => {
  const { confirmations } = await setup(page)
  await gotoApp(page)
  const ai = page.locator('#document-type-ai-btn')
  await upload(page, async () => {
    await ai.click()
    await expect(page.locator('#document-upload-summary')).toContainText('second.pdf')
    await ai.click()
  }, ['first.pdf', 'second.pdf'])

  const modal = page.locator('#classification-confirmation-modal')
  await expect(modal.locator('#classification-confirmation-title')).toContainText('first.pdf')
  await modal.locator('.confirm-btn').click()
  await expect(modal.locator('#classification-confirmation-title')).toContainText('second.pdf')
  await modal.locator('.confirm-btn').click()
  await expect(modal).toBeHidden()
  expect(confirmations).toHaveLength(2)
  await expect(page.locator('.workspace-document-frame')).toHaveCount(0)
})

test('다른 모드로 확정하면 현재 화면을 유지하고 해당 라이브러리로 가는 안내를 띄운다', async ({ page }) => {
  await setup(page)
  await gotoApp(page)
  await upload(page, () => page.locator('#document-type-ai-btn').click())
  const modal = page.locator('#classification-confirmation-modal')
  await modal.locator('.document-type-option', { hasText: '매뉴얼' }).click()
  await modal.locator('.confirm-btn').click()

  const action = page.locator('#toast .toast-action-btn')
  await expect(page.locator('#toast')).toContainText('일반 문서 라이브러리')
  await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'research')
  await expect(page.locator('#library-grid')).not.toContainText('Sample A')
  await action.click()
  await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'general')
  await expect(page.locator('#library-grid')).toContainText('Sample A')
  await expect(page.locator('.workspace-document-frame')).toHaveCount(0)
})

test('폴더 위에 놓은 PDF는 분류를 고른 뒤 그 폴더에 한 번만 업로드한다', async ({ page }) => {
  const folder = { id: 'folder-a', username: 'admin', parent_id: null, name: 'Inbox', color: '#8b5cf6', sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
  await setup(page, { folders: [folder] })
  const moves = []
  let uploads = 0
  page.on('request', request => { if (request.url().includes('/api/upload?')) uploads++ })
  await page.route('**/api/library/documents/move', route => {
    moves.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: 'ok' } })
  })
  await gotoApp(page)
  const card = page.locator('.library-folder-card[data-folder-id="folder-a"]')
  await expect(card).toBeVisible()
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['%PDF-1.4'], 'dropped.pdf', { type: 'application/pdf' }))
    return data
  })
  await card.dispatchEvent('dragover', { dataTransfer })
  await card.dispatchEvent('drop', { dataTransfer })

  await expect(page.locator('#document-upload-summary')).toContainText('dropped.pdf')
  await page.locator('#document-type-ai-btn').click()
  const modal = page.locator('#classification-confirmation-modal')
  await modal.locator('.confirm-btn').click()
  await expect(modal).toBeHidden()
  expect(moves).toEqual([{ doc_ids: ['doc-ai'], folder_id: 'folder-a' }])
  expect(uploads).toBe(1)
  await expect(page.locator('#library-screen')).not.toHaveClass(/drag-over/)
})

test('웹 문서를 다른 모드로 확정해도 같은 안내를 띄운다', async ({ page }) => {
  const { doc, documents } = await setup(page)
  await page.route('**/api/import-url', route => {
    documents.push(doc)
    return route.fulfill({ json: { ...doc, session_id: doc.id } })
  })
  await gotoApp(page)
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await page.locator('#document-source-web').click()
  await page.locator('#url-import-input').fill('https://example.test/guide')
  await page.locator('#url-import-form').press('Enter')
  await page.locator('#document-type-ai-btn').click()
  const modal = page.locator('#classification-confirmation-modal')
  await modal.locator('.document-type-option', { hasText: '매뉴얼' }).click()
  await modal.locator('.confirm-btn').click()
  await expect(page.locator('#toast')).toContainText('일반 문서 라이브러리')
  await expect(page.locator('#toast .toast-action-btn')).toBeVisible()
})
