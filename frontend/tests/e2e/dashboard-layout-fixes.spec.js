import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

const NOW = Date.now()
const minsAgo = m => new Date(NOW - m * 60_000).toISOString()

const RICH_DOCS = [
  {
    id: 'doc-1',
    filename: 'eegnet.pdf',
    total_pages: 15,
    created_at: minsAgo(600),
    document_mode: 'research',
    document_type: 'research_paper',
    translated_pages: [],
    metadata: {
      title: 'EEGNet: A Compact Convolutional Neural Network for EEG-based Brain-Computer Interfaces',
      categories: ['Other', 'Biomedical & Healthcare AI'],
      last_page: 9,
      last_read_at: minsAgo(6),
    },
  },
  {
    id: 'doc-2',
    filename: 'rag.pdf',
    total_pages: 19,
    created_at: minsAgo(700),
    document_mode: 'research',
    document_type: 'research_paper',
    translated_pages: [],
    metadata: {
      title: 'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks',
      categories: ['Retrieval-Augmented Generation', 'Natural Language Processing'],
      last_page: 1,
      last_read_at: minsAgo(18),
    },
  },
  {
    id: 'doc-3',
    filename: '3dgs.pdf',
    total_pages: 14,
    created_at: minsAgo(800),
    document_mode: 'research',
    document_type: 'research_paper',
    translated_pages: [],
    metadata: {
      title: '3D Gaussian Splatting for Real-Time Radiance Field Rendering',
      categories: ['Other', 'Computer Vision'],
      last_page: 1,
      last_read_at: minsAgo(360),
    },
  },
  {
    id: 'doc-4',
    filename: 'bitllm.pdf',
    total_pages: 12,
    created_at: minsAgo(900),
    document_mode: 'research',
    document_type: 'research_paper',
    translated_pages: [],
    metadata: {
      title: 'BIT-LLM: Brain Instruction Tuned LLM with Persistent Cross-Attention for fMRI-to-Text Decoding',
      categories: ['Model Fine-Tuning', 'Representation Learning', 'SuperLongCategoryWithoutSpaces_0123456789'],
      last_page: 3,
      last_read_at: minsAgo(400),
    },
  },
  {
    id: 'doc-5',
    filename: 'pc.pdf',
    total_pages: 22,
    created_at: minsAgo(1000),
    document_mode: 'research',
    document_type: 'research_paper',
    translated_pages: [],
    metadata: {
      title: 'Predictive Coding Approximates Backprop Along Arbitrary Computation Graphs SuperLongUnbreakableToken_ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      categories: ['Neuroscience', 'Machine Learning'],
      last_page: 10,
      last_read_at: minsAgo(500),
    },
  },
]

const RICH_QUESTIONS = Array.from({ length: 5 }, (_, i) => ({
  doc_id: RICH_DOCS[i].id,
  doc_title: RICH_DOCS[i].metadata.title,
  summary: `Question ${i + 1}: Explain the exact equilibrium convergence mechanism and SuperLongIdentifierWithoutAnySpaces_${'X'.repeat(40)} in section 2.${i + 1}?`,
  timestamp: minsAgo(10 + i * 25),
}))

const RICH_TIMELINE = Array.from({ length: 7 }, (_, i) => ({
  doc_id: RICH_DOCS[i % RICH_DOCS.length].id,
  doc_title: RICH_DOCS[i % RICH_DOCS.length].metadata.title,
  type: i % 3 === 0 ? 'read' : i % 3 === 1 ? 'question' : 'note',
  summary: i % 3 === 0 ? '' : `Timeline detail ${i + 1} with long token https://example.com/very/long/unbroken/path/${'a'.repeat(50)}`,
  timestamp: minsAgo(13 + i * 60),
}))

async function openRichDashboard(page, uiLayout) {
  await page.setViewportSize({ width: 1440, height: 960 })
  await mockBaseRoutes(page, { documents: RICH_DOCS, uiLayout })
  await page.route('**/api/library/dashboard', route => route.fulfill({
    json: {
      stats: {
        total_papers: 12,
        read_papers: 5,
        read_pages: 140,
        total_pages: 220,
        total_concepts: 28,
        total_questions: 175,
        total_notes: 24,
      },
      heatmap: [
        { concept_id: 1, name: 'Predictive Coding', paper_count: 4, question_count: 10, score: 14 },
        { concept_id: 2, name: 'Cross-Attention', paper_count: 3, question_count: 7, score: 10 },
        { concept_id: 3, name: 'EEGNet', paper_count: 2, question_count: 5, score: 7 },
      ],
      recent_questions: RICH_QUESTIONS,
      recent_notes: [],
      recent_papers: [],
    },
  }))
  await page.route('**/api/library/dashboard/insights', route => route.fulfill({
    json: {
      insights: [
        { type: 'gap_diagnosis', message: 'Insight 1: Equilibrium vs weight learning separation in predictive coding.' },
        { type: 'mentor_advice', message: 'Insight 2: Add short 3-line summaries right after reading each paper.' },
        { type: 'perspective', message: 'Insight 3: Connect DeepLIFT attribution with cross-attention conditioning.' },
        { type: 'encouragement', message: 'Insight 4: Consistent visual architecture questioning is building strong intuition.' },
      ],
    },
  }))
  await page.route('**/api/library/timeline', route => route.fulfill({
    json: { events: RICH_TIMELINE },
  }))
  await page.route('**/api/library/reading-stats*', route => route.fulfill({
    json: {
      total_seconds: 18400,
      total_seconds_by_day: { [new Date(NOW).toISOString().slice(0, 10)]: 3600 },
      total_seconds_by_category: { reading: 12000, ai_chat: 4400, compare: 2000 },
      paper_stats: [],
    },
  }))
  await page.route('**/api/library/reading-analytics/summary*', route => route.fulfill({
    json: {
      overall_avg_score: 84.5,
      paper_stats: {
        'doc-1': { reading_depth: 'Deep Reading' },
        'doc-2': { reading_depth: 'Reading' },
        'doc-3': { reading_depth: 'Browsing' },
      },
    },
  }))
  await page.route('**/api/library/graph', route => route.fulfill({
    json: {
      nodes: [
        { id: 'concept:1', type: 'concept', label: 'Predictive Coding' },
        { id: 'paper:doc-1', type: 'paper', label: 'EEGNet' },
        { id: 'concept:2', type: 'concept', label: 'Cross-Attention' },
      ],
      edges: [
        { source: 'concept:1', target: 'paper:doc-1' },
        { source: 'concept:1', target: 'concept:2' },
      ],
    },
  }))
  await gotoApp(page, { navigateToLibrary: false })
  await expect(page.locator('#page-dashboard.active .dash-card-recent-papers')).toBeVisible()
  await expect(page.locator('#page-dashboard.active .dash-insight-item')).toHaveCount(4)
}

for (const uiLayout of ['dock', 'arc', 'classic']) {
  test(`dashboard fixes in ${uiLayout} layout: dismiss resume card, no list bottom gap, no horizontal scroll, and footer with bottom gap`, async ({ page }) => {
    await openRichDashboard(page, uiLayout)

    const root = page.locator('#page-dashboard .dash-root')

    // 2. No big bottom gap inside Recent Papers, Recent Questions, Research Timeline
    for (const [cardSel, listSel] of [
      ['.dash-card-recent-papers', '.dash-paper-list'],
      ['.dash-card-questions', '.dash-question-list'],
      ['.dash-card-timeline', '.dash-timeline-list'],
    ]) {
      const metrics = await root.evaluate((el, [cSel, lSel]) => {
        const card = el.querySelector(cSel)
        const list = el.querySelector(lSel)
        const cardRect = card.getBoundingClientRect()
        const listRect = list.getBoundingClientRect()
        const cardStyle = getComputedStyle(card)
        const listStyle = getComputedStyle(list)
        const paddingBottom = parseFloat(cardStyle.paddingBottom) || 0
        const borderBottom = parseFloat(cardStyle.borderBottomWidth) || 0
        const innerBottom = cardRect.bottom - paddingBottom - borderBottom
        list.scrollLeft = 50
        return {
          bottomGap: innerBottom - listRect.bottom,
          scrollWidth: list.scrollWidth,
          clientWidth: list.clientWidth,
          overflowX: listStyle.overflowX,
          scrollLeftAfterAttempt: list.scrollLeft,
        }
      }, [cardSel, listSel])

      expect(metrics.bottomGap, `${uiLayout} ${cardSel} bottom gap`).toBeLessThanOrEqual(2)
      expect(metrics.scrollWidth, `${uiLayout} ${listSel} scrollWidth`).toBeLessThanOrEqual(metrics.clientWidth)
      expect(metrics.overflowX, `${uiLayout} ${listSel} overflow-x`).toBe('hidden')
      expect(metrics.scrollLeftAfterAttempt, `${uiLayout} ${listSel} scrollLeft`).toBe(0)
    }

    // 4. Footer exists and bottom cards have clear gap above footer / bottom
    const footer = root.locator('footer.dash-footer')
    await expect(footer).toBeVisible()
    await footer.scrollIntoViewIfNeeded()

    const bottomSpacing = await page.evaluate(() => {
      const outlet = document.querySelector('#page-outlet')
      const footerEl = document.querySelector('#page-dashboard footer.dash-footer')
      const graphCard = document.querySelector('#page-dashboard .dash-card-graph')
      outlet.scrollTop = outlet.scrollHeight
      const outletRect = outlet.getBoundingClientRect()
      const footerRect = footerEl.getBoundingClientRect()
      const cardRect = graphCard.getBoundingClientRect()
      return {
        gapCardToFooter: footerRect.top - cardRect.bottom,
        gapCardToViewportBottom: outletRect.bottom - cardRect.bottom,
        gapFooterToViewportBottom: outletRect.bottom - footerRect.bottom,
      }
    })
    expect(bottomSpacing.gapCardToViewportBottom, `${uiLayout} space below bottom card`).toBeGreaterThanOrEqual(40)
    if (uiLayout !== 'arc') {
      expect(bottomSpacing.gapCardToFooter, `${uiLayout} gap between bottom card and footer`).toBeGreaterThanOrEqual(20)
      expect(bottomSpacing.gapFooterToViewportBottom, `${uiLayout} bottom padding under footer`).toBeGreaterThanOrEqual(20)
    }

    // 1. Clicking X on Continue Reading card removes the empty card cleanly
    await page.evaluate(() => { document.querySelector('#page-outlet').scrollTop = 0 })
    const resume = root.locator('.dash-resume')
    await expect(resume).toBeVisible()
    await resume.hover()
    await resume.locator('[data-dismiss-resume]').click()

    if (uiLayout === 'dock' || uiLayout === 'arc') {
      await expect(resume).toBeHidden()
      const widths = await root.evaluate(el => {
        const canvas = el.querySelector('.dash-bento-canvas').getBoundingClientRect()
        const insights = el.querySelector('.dash-card-insights').getBoundingClientRect()
        return { canvasWidth: canvas.width, insightsWidth: insights.width }
      })
      expect(widths.insightsWidth).toBeGreaterThanOrEqual(widths.canvasWidth * 0.98)
    } else {
      await expect(resume.locator('[data-resume-content]')).toBeHidden()
    }
  })
}
