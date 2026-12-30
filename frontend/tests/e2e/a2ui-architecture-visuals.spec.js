import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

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

test('SandboxVisual built-in window.easypaper.viz 3D tensor stage and SVG flow helper render interactive animations cleanly', async ({ page }) => {
  const viz3dSurface = {
    version: '1.0',
    surfaceId: 'viz_3d_runtime_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [{
      id: 'root',
      type: 'SandboxVisual',
      title: 'EEGNet 3D Tensor Flow Simulator',
      caption: 'Drag to orbit 3D tensors and adjust F1/T sliders',
      height: 440,
      html: `
        <div class="ep-stack">
          <div class="ep-toolbar">
            <button id="v-3d" type="button" class="ep-btn is-active">3D</button>
            <button id="v-2d" type="button" class="ep-btn">2D</button>
            <span id="stage-readout" class="ep-badge ep-badge--accent">F1=4 · T=128</span>
          </div>
          <div class="ep-card ep-stack" style="gap:6px">
            <div class="ep-slider-row"><label for="f1">F1</label><input id="f1" type="range" min="2" max="8" value="4"><span id="f1-val" class="ep-slider-val">4</span></div>
          </div>
          <div class="ep-stage"><canvas id="c3d" style="width:100%;height:240px"></canvas></div>
          <div class="ep-stage" style="padding:8px">
            <svg id="flow-svg" viewBox="0 0 240 40" style="width:100%;height:auto;display:block">
              <path data-ep-flow d="M 12 20 C 80 4, 160 36, 228 20" fill="none" stroke="var(--ep-accent)" stroke-width="2" class="ep-edge-flow"/>
            </svg>
          </div>
        </div>`,
      css: '',
      js: `
        const canvas = document.getElementById('c3d');
        const sl = document.getElementById('f1');
        const val = document.getElementById('f1-val');
        const readout = document.getElementById('stage-readout');
        const stage = window.easypaper.viz.create3DStage(canvas, { yaw: -0.45, pitch: 0.34, worldWidth: 460 });
        document.getElementById('v-2d').addEventListener('click', () => stage.setView(0, 0, 1.05));
        document.getElementById('v-3d').addEventListener('click', () => stage.setView(-0.45, 0.34, 1.0));
        sl.addEventListener('input', () => {
          val.textContent = sl.value;
          readout.textContent = 'F1=' + sl.value + ' · T=128';
        });
        stage.startLoop((t) => {
          const f1 = Number(sl.value);
          stage.begin();
          stage.box({ id: 'in', x: -150, y: 0, z: 0, w: 42, h: 64, d: 14, slices: 1, color: 'muted', label: 'Input', sublabel: '(1,64,128)' });
          stage.box({ id: 'c1', x: -30, y: 0, z: 0, w: 42, h: 64, d: 16 + f1 * 6, slices: Math.min(6, f1), color: 'accent', label: 'Temporal Conv', sublabel: '(' + f1 + ',64,128)', active: true });
          stage.box({ id: 'c2', x: 105, y: 0, z: 0, w: 28, h: 36, d: 20 + f1 * 6, fillRatio: 0.72, color: 'info', label: 'Depthwise', sublabel: '(' + (f1 * 2) + ',1,32)' });
          stage.sphere({ id: 'out', x: 190, y: 0, z: 0, r: 16, color: 'success', label: 'Softmax' });
          stage.edge({ from: 'in', to: 'c1', color: 'accent', label: '1×64', active: true });
          stage.kernelScan({ from: 'in', to: 'c1', u: 0.45, v: 0.55, kw: 0.36, kh: 0.36, color: 'warning', label: 'Σ w·x = +1.18' });
          stage.weightLinks({ from: 'c1', to: 'c2', weights: [0.82, -0.45, 0.64], showValues: true });
          stage.edge({ from: 'c2', to: 'out', color: 'success', label: 'Dense' });
          stage.render(t);
        });
        window.easypaper.viz.animateSvgFlow(document.getElementById('flow-svg'), { speed: 0.4 });
      `,
    }],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  const conversation = { id: 'conv_viz_3d', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Show 3D EEGNet', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Interactive 3D EEGNet visual.', content_revision: 1, stale: false, evidence: [], ui: viz3dSurface },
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
  const canvas = frame.locator('#c3d')
  await expect(canvas).toBeVisible()
  await page.waitForTimeout(250)

  // Canvas actually painted non-transparent 3D tensor pixels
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
  await frame.locator('#f1').fill('8')
  await frame.locator('#f1').dispatchEvent('input')
  await expect(frame.locator('#stage-readout')).toHaveText('F1=8 · T=128')
  await expect(wrap.locator('.a2ui-sandbox-error')).toHaveClass(/hidden/)
})
