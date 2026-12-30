import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp, multipagePdf, SAMPLE_PDF_A } from './helpers.js'

const docA = {
  id: 'a2ui-doc-a', filename: 'paper-a.pdf', total_pages: 4,
  created_at: '2026-01-01T00:00:00Z', metadata: { title: 'Sparse Attention Paper' },
  translated_pages: [], document_mode: 'research', document_type: 'research_paper',
  source_language: 'en', detected_source_language: 'en', preferred_target_language: 'ko',
  processing_policy: 'inherit', content_revision: 1,
}

test('ArchitectureDiagram supports 2D/3D isometric view, forward-pass playback stepping, hover path tracing, and expand modal', async ({ page }) => {
  const richArchSurface = {
    version: '1.0',
    surfaceId: 'rich_arch_e2e_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'arch',
    dataModel: {},
    components: [{
      id: 'arch',
      type: 'ArchitectureDiagram',
      title: 'EEGNet Signal Flow Architecture',
      direction: 'TB',
      nodes: [
        { id: 'inp', label: 'EEG Input', shape: '(1, 64, 128)', kind: 'input', detail: '128Hz EEG epoch with C channels and T samples.', page_num: 1, doc_id: docA.id },
        { id: 'tconv', label: 'Temporal Conv2D', shape: '(8, 64, 128)', kind: 'module', stack: 'F1=8', detail: 'Learns F1 frequency filters along time axis.', page_num: 2, doc_id: docA.id },
        { id: 'dconv', label: 'Depthwise Spatial', shape: '(16, 1, 128)', kind: 'attention', stack: 'D=2', detail: 'Learns spatial filters per temporal feature map.', page_num: 2, doc_id: docA.id },
        { id: 'pool', label: 'AvgPool + Separable', shape: '(16, 1, 4)', kind: 'data', detail: 'Temporal downsampling and pointwise mixing.', page_num: 3, doc_id: docA.id },
        { id: 'out', label: 'Dense + Softmax', shape: '(4)', kind: 'output', detail: 'Outputs class probabilities over N classes.', page_num: 3, doc_id: docA.id },
      ],
      edges: [
        { from: 'inp', to: 'tconv', label: '1×64' },
        { from: 'tconv', to: 'dconv', label: 'C×1' },
        { from: 'dconv', to: 'pool', label: 'ELU + Pool' },
        { from: 'tconv', to: 'pool', label: 'Skip', style: 'dashed' },
        { from: 'pool', to: 'out', label: 'Flatten' },
      ],
    }],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  const conversation = { id: 'conv_rich_arch', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Show EEGNet architecture', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Here is the interactive architecture.', content_revision: 1, stale: false, evidence: [], ui: richArchSurface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, docA.id)
  await expect(page.locator('.workspace-document-frame:not([hidden])').contentFrame().locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel')).toBeVisible()

  const arch = page.locator('#ai-panel-messages .a2ui-arch').first()
  await expect(arch).toBeVisible()

  // Typed node glyphs, connection ports, animated flow overlays, and pulse dots exist
  expect(await arch.locator('.a2ui-arch-node-icon').count()).toBeGreaterThanOrEqual(4)
  expect(await arch.locator('.a2ui-arch-port').count()).toBeGreaterThanOrEqual(8)
  await expect(arch.locator('.a2ui-arch-edge-flow')).toHaveCount(5)
  await expect(arch.locator('.a2ui-arch-pulse')).toHaveCount(5)

  // Toggle 3D isometric view mode
  const btn3d = arch.locator('.a2ui-arch-seg-btn[data-view="3d"]')
  await btn3d.click()
  await expect(arch).toHaveClass(/is-3d/)
  await expect(btn3d).toHaveAttribute('aria-pressed', 'true')

  // Forward-pass stepping highlights active layer and updates inspector
  await arch.locator('.a2ui-arch-step-btn').nth(1).click()
  await expect(arch.locator('.a2ui-arch-step-badge')).toHaveText('1 / 5')
  await expect(arch.locator('.a2ui-arch-node[data-node-id="inp"]')).toHaveClass(/is-active-step/)
  await expect(arch.locator('.a2ui-arch-detail-name')).toHaveText('EEG Input')

  await arch.locator('.a2ui-arch-step-btn').nth(1).click()
  await expect(arch.locator('.a2ui-arch-step-badge')).toHaveText('2 / 5')
  await expect(arch.locator('.a2ui-arch-node[data-node-id="tconv"]')).toHaveClass(/is-active-step/)

  // Hovering a node traces connected path and dims unrelated bypass edge
  await arch.locator('.a2ui-arch-node[data-node-id="dconv"]').hover()
  await expect(arch.locator('.a2ui-arch-edge-group[data-from="tconv"][data-to="pool"]')).toHaveClass(/is-dimmed/)
  await expect(arch.locator('.a2ui-arch-edge-group[data-from="tconv"][data-to="dconv"]')).toHaveClass(/is-edge-connected/)

  // Expand modal opens wider viewport dialog preserving 3D mode and closes on Escape
  const inlineBox = await arch.boundingBox()
  await arch.locator('.a2ui-arch-expand-btn').click()
  const modalOverlay = page.locator('.a2ui-arch-modal-overlay')
  await expect(modalOverlay).toBeVisible()
  const modalArch = modalOverlay.locator('.a2ui-arch--modal')
  await expect(modalArch).toHaveClass(/is-3d/)
  const modalBox = await modalArch.boundingBox()
  expect(modalBox.width).toBeGreaterThan(inlineBox.width * 1.4)

  await page.keyboard.press('Escape')
  await expect(modalOverlay).toHaveCount(0)
})

test('SandboxVisual built-in window.easypaper.viz setupCanvas, theme, and animateSvgFlow render custom interactive visuals cleanly', async ({ page }) => {
  const vizCanvasSurface = {
    version: '1.0',
    surfaceId: 'viz_canvas_runtime_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [{
      id: 'root',
      type: 'SandboxVisual',
      title: 'EEGNet Bandpass Filter Simulator',
      caption: 'Adjust bandpass frequency to see real-time waveform filtering',
      height: 360,
      html: `
        <div class="ep-stack">
          <div class="ep-toolbar">
            <span id="stage-readout" class="ep-badge ep-badge--accent">10 Hz</span>
          </div>
          <div class="ep-card ep-stack" style="gap:6px">
            <div class="ep-slider-row"><label for="freq">Freq</label><input id="freq" type="range" min="4" max="24" value="10"><span id="freq-val" class="ep-slider-val">10</span></div>
          </div>
          <div class="ep-stage"><canvas id="c-wave" style="width:100%;height:190px"></canvas></div>
          <div class="ep-stage" style="padding:8px">
            <svg id="flow-svg" viewBox="0 0 240 40" style="width:100%;height:auto;display:block">
              <path data-ep-flow d="M 12 20 C 80 4, 160 36, 228 20" fill="none" stroke="var(--ep-accent)" stroke-width="2" class="ep-edge-flow"/>
            </svg>
          </div>
        </div>`,
      css: '',
      js: `
        const sl = document.getElementById('freq');
        const val = document.getElementById('freq-val');
        const readout = document.getElementById('stage-readout');
        const cv = window.easypaper.viz.setupCanvas(document.getElementById('c-wave'));
        sl.addEventListener('input', () => {
          val.textContent = sl.value;
          readout.textContent = sl.value + ' Hz';
        });
        cv.startLoop((ctx, { width, height, t, theme }) => {
          ctx.clearRect(0, 0, width, height);
          const f = Number(sl.value);
          ctx.fillStyle = theme.accent;
          ctx.fillRect(16, 16, Math.max(40, width - 32), 20);
          ctx.strokeStyle = theme.success;
          ctx.lineWidth = 3;
          ctx.beginPath();
          for (let x = 16; x < width - 16; x += 3) {
            const y = height * 0.62 + Math.sin((x / 40) * (f / 4) + t * 3) * 32;
            x === 16 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
          }
          ctx.stroke();
        });
        window.easypaper.viz.animateSvgFlow(document.getElementById('flow-svg'), { speed: 0.4 });
      `,
    }],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  const conversation = { id: 'conv_viz_canvas', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Show EEGNet signal filter', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Interactive EEGNet filter visual.', content_revision: 1, stale: false, evidence: [], ui: vizCanvasSurface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await page.click('#page-chats .aic-row')
  await expect(page.locator('#ai-panel-inline')).toBeVisible()

  const wrap = page.locator('#ai-panel-inline-messages .a2ui-sandbox-wrap').first()
  await expect(wrap).toBeVisible()
  await expect(wrap.locator('.a2ui-sandbox-error')).toHaveClass(/hidden/)

  const frame = page.frameLocator('#ai-panel-inline-messages iframe.a2ui-sandbox-frame').first()
  const canvas = frame.locator('#c-wave')
  await expect(canvas).toBeVisible()
  await page.waitForTimeout(250)

  // Canvas actually painted non-transparent waveform pixels
  const nonEmptyPixels = await canvas.evaluate((el) => {
    const ctx = el.getContext('2d')
    const data = ctx.getImageData(0, 0, el.width, el.height).data
    let count = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count++
    return count
  })
  expect(nonEmptyPixels).toBeGreaterThan(2000)

  // animateSvgFlow spawned animated flow dot on SVG path
  await expect(frame.locator('#flow-svg .ep-flow-dot')).toHaveCount(1)

  // Slider updates live readout cleanly without triggering sandbox error
  await frame.locator('#freq').fill('18')
  await frame.locator('#freq').dispatchEvent('input')
  await expect(frame.locator('#stage-readout')).toHaveText('18 Hz')
  await expect(wrap.locator('.a2ui-sandbox-error')).toHaveClass(/hidden/)
})

test('Brief modal renders thesis-first SandboxVisual with setupCanvas, theme(), animateSvgFlow, and working page jump', async ({ page }) => {
  const briefDoc = {
    ...docA,
    id: 'brief_thesis_doc',
    total_pages: 4,
    metadata: { title: 'EEGNet Paper', primer_shown: true },
  }
  const briefText = {
    schema_version: 3,
    headline: 'EEGNet briefing summary',
    sections: [{ id: 'research_question', title: 'Question', kind: 'prose', content: 'How EEGNet compacts BCI decoding.' }],
  }
  const briefVisualPayload = {
    status: 'ready',
    visual: {
      version: '1.0',
      surfaceId: 'brief-visual-brief_thesis_doc',
      rootId: 'root',
      dataModel: {},
      components: [{
        id: 'root',
        type: 'SandboxVisual',
        title: 'EEGNet: Temporal + Spatial Filter',
        height: 360,
        html: `
          <div class="ep-stack">
            <div class="ep-toolbar" style="justify-content:space-between">
              <div class="ep-segmented" role="group">
                <button type="button" class="ep-btn is-active" data-freq="10">Motor (10 Hz)</button>
                <button type="button" class="ep-btn" data-freq="16">SSVEP (16 Hz)</button>
              </div>
              <div class="ep-row">
                <select id="b-mult" class="ep-select"><option value="2" selected>D=2</option><option value="4">D=4</option></select>
                <label class="ep-check"><input id="b-dw" type="checkbox" checked><span>Depthwise</span></label>
                <input id="b-note" class="ep-input" type="text" value="C3,Cz,C4" style="width:88px">
                <button type="button" class="ep-cite" data-ep-page="3">p. 3</button>
              </div>
            </div>
            <div class="ep-stage"><canvas id="brief-cv" style="width:100%;height:160px"></canvas></div>
            <div class="ep-grid">
              <div class="ep-kpi">
                <span class="ep-kpi-label">Active Mode</span>
                <output id="brief-hz" class="ep-kpi-value">10 Hz · D=2 · DW</output>
                <div class="ep-bar"><div id="brief-bar" class="ep-bar-fill ep-bar-fill--success" style="width:12%"></div></div>
              </div>
              <table class="ep-table"><thead><tr><th>Ch</th><th>Filter</th></tr></thead><tbody><tr><td id="brief-ch-cell">C3,Cz,C4</td><td id="brief-mode-cell">Depthwise</td></tr></tbody></table>
            </div>
            <div class="ep-stage" style="padding:6px">
              <svg id="brief-svg" viewBox="0 0 220 36" style="width:100%;height:auto;display:block">
                <path data-ep-flow d="M 10 18 Q 110 2, 210 18" fill="none" stroke="var(--ep-accent)" stroke-width="2"/>
              </svg>
            </div>
          </div>`,
        css: '',
        js: `
          let freq = 10;
          const mult = document.getElementById('b-mult');
          const dw = document.getElementById('b-dw');
          const note = document.getElementById('b-note');
          const hz = document.getElementById('brief-hz');
          const bar = document.getElementById('brief-bar');
          const chCell = document.getElementById('brief-ch-cell');
          const modeCell = document.getElementById('brief-mode-cell');
          const btns = Array.from(document.querySelectorAll('.ep-segmented .ep-btn'));
          function sync() {
            hz.textContent = freq + ' Hz · D=' + mult.value + ' · ' + (dw.checked ? 'DW' : 'Dense');
            bar.style.width = dw.checked ? '12%' : '100%';
            chCell.textContent = note.value;
            modeCell.textContent = dw.checked ? 'Depthwise' : 'Dense';
          }
          btns.forEach(b => b.addEventListener('click', () => {
            freq = Number(b.dataset.freq);
            btns.forEach(x => x.classList.toggle('is-active', x === b));
            sync();
          }));
          mult.addEventListener('change', sync);
          dw.addEventListener('change', sync);
          note.addEventListener('input', sync);
          sync();
          const cv = window.easypaper.viz.setupCanvas(document.getElementById('brief-cv'));
          cv.startLoop((ctx, { width, height, t, theme }) => {
            ctx.clearRect(0, 0, width, height);
            ctx.fillStyle = theme.accent;
            ctx.fillRect(14, 14, Math.max(40, width - 28), 18);
            ctx.strokeStyle = dw.checked ? theme.success : theme.warning;
            ctx.lineWidth = 3;
            ctx.beginPath();
            for (let x = 14; x < width - 14; x += 3) {
              const y = height * 0.62 + Math.sin((x / 36) * (freq / 4) + t * 2.5) * 28;
              x === 14 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
            }
            ctx.stroke();
          });
          window.easypaper.viz.animateSvgFlow(document.getElementById('brief-svg'), { speed: 0.4 });
        `,
      }],
    },
  }

  await mockBaseRoutes(page, { documents: [briefDoc] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(4) }))
  await page.route('**/api/library/*/primer?*', route => route.fulfill({ json: briefText }))
  await page.route('**/api/library/*/brief-visual**', route => route.fulfill({ json: briefVisualPayload }))
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_onboarding_seen', '1')
    localStorage.setItem('easypaper_onboarding_version', '1')
  })

  await page.goto(`/index.html#viewer?id=${briefDoc.id}`)
  const reader = activeReader(page)
  await reader.locator('#viewer-screen:not(.document-workspace-loading) #viewer-primer-btn').click({ timeout: 20_000 })
  await expect(reader.locator('#primer-body')).toContainText('EEGNet briefing summary')

  const wrap = reader.locator('.brief-visual .a2ui-sandbox-wrap')
  await expect(wrap).toBeVisible()
  await expect(wrap.locator('.a2ui-sandbox-error')).toHaveClass(/hidden/)

  const frame = reader.locator('.brief-visual iframe.a2ui-sandbox-frame').contentFrame()
  const canvas = frame.locator('#brief-cv')
  await expect(canvas).toBeVisible()
  await page.waitForTimeout(250)

  const nonEmptyPixels = await canvas.evaluate((el) => {
    const ctx = el.getContext('2d')
    const data = ctx.getImageData(0, 0, el.width, el.height).data
    let count = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count++
    return count
  })
  expect(nonEmptyPixels).toBeGreaterThan(1500)
  await expect(frame.locator('#brief-svg .ep-flow-dot')).toHaveCount(1)

  // Diverse I/O controls (segmented mode button, dropdown, checkbox, text input) all update live outputs
  await frame.getByRole('button', { name: 'SSVEP (16 Hz)' }).click()
  await frame.locator('#b-mult').selectOption('4')
  await frame.locator('#b-dw').uncheck()
  await frame.locator('#b-note').fill('O1,Oz,O2')
  await expect(frame.locator('#brief-hz')).toHaveText('16 Hz · D=4 · Dense')
  await expect(frame.locator('#brief-ch-cell')).toHaveText('O1,Oz,O2')
  await expect(frame.locator('#brief-mode-cell')).toHaveText('Dense')

  // Clicking p. 3 closes Brief modal and jumps viewer to page 3
  await frame.getByRole('button', { name: 'p. 3' }).click()
  await expect(reader.locator('#primer-modal')).toBeHidden()
  await expect(reader.locator('#page-input')).toHaveValue('3')
})
