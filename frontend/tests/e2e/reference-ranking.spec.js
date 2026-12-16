import { test, expect } from '@playwright/test'
import { activeReader, gotoApp, mockBaseRoutes } from './helpers.js'

/** A PDF whose pages hold the given text runs: { x, y, size, text } with y from the top. */
function textPdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  pages.forEach((runs, i) => {
    const stream = runs.map(({ x, y, size = 12, text }) => (
      `BT /F1 ${size} Tf 1 0 0 1 ${x} ${792 - y} Tm (${text.replace(/[\\()]/g, '\\$&')}) Tj ET`)).join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`)
  })
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(pdf)
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf)
}

async function openPaper(page, { id = 'paper', pages, references }) {
  const doc = { id, filename: `${id}.pdf`, total_pages: pages.length, metadata: { title: 'Ranked paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route(`**/api/library/${id}/pdf`, route => route.fulfill({ contentType: 'application/pdf', body: textPdf(pages) }))
  await page.route(`**/api/library/${id}/references`, route => route.fulfill({ json: references }))
  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, id)
  return activeReader(page)
}

test('only smaller digits are superscript citations', async ({ page }) => {
  const reader = await openPaper(page, {
    pages: [[
      { x: 72, y: 100, text: 'We measured responses in humans' }, { x: 247.4, y: 95, size: 7, text: '1,2' },
      { x: 72, y: 130, text: 'and the layer called conv2 in our network.' },
    ], [
      { x: 72, y: 100, text: 'References' }, { x: 72, y: 130, text: '1. Gold, J. Signal but not noise. 1999.' },
      { x: 72, y: 150, text: '2. Lu, Z. L. External noise. 1998.' },
    ]],
    references: { references: { 1: 'Gold, J. Signal but not noise. 1999.', 2: 'Lu, Z. L. External noise. 1998.' }, style: 'superscript', start_page: 2 },
  })
  const markers = page => reader.locator(`.pdf-page-wrapper[data-page="${page}"] .citation-marker-box`)
  await expect(markers(1)).toHaveCount(2, { timeout: 15000 })
  expect(await markers(1).evaluateAll(boxes => boxes.map(box => box.dataset.refNum))).toEqual(['1', '2'])
  await expect(markers(2)).toHaveCount(2)
})
