import test from 'node:test'
import assert from 'node:assert/strict'

import {
  addPaperToState,
  createEmptyBoardState,
  createHistoryManager,
  searchBoard,
  toggleGroupCoverCollapseInState,
} from '../src/whiteboard/whiteboardModel.js'
import {
  AI_APPEND_MARGIN_X,
  AI_GROUP_HEADER_MIN_W,
} from '../src/whiteboard/whiteboardAutoLayout.js'
import { createWhiteboardCommandExecutor } from '../src/whiteboard/whiteboardCommands.js'
import { buildBoardMarkdown } from '../src/whiteboard/whiteboardExport.js'

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function makeDoc(id, title, totalPages = 12) {
  return {
    id,
    filename: `${id}.pdf`,
    total_pages: totalPages,
    metadata: { title },
  }
}

test('addPaperToState supports collapsed cover-stack that 1-click expands cleanly', () => {
  const state = createEmptyBoardState()
  const doc = makeDoc('doc_a', 'Attention Is All You Need', 15)

  const { group, items } = addPaperToState(state, doc, {
    collapsed: true,
    allowLargeStack: true,
    stackWidth: 360,
  })
  assert.equal(group.collapsed, true)
  assert.equal(group.layoutMode, 'stack')
  assert.equal(items.length, 1)
  assert.equal(items[0].type, 'stack')
  assert.equal(items[0].pages.length, 15)
  assert.equal(items[0].w, 360)

  const expanded = toggleGroupCoverCollapseInState(state, group.id)
  assert.equal(expanded.group.collapsed, false)
  assert.equal(expanded.group.layoutMode, 'grid')
  assert.equal(expanded.items.length, 15)
})

test('whiteboard command executor produces collision-free 3-zone 8-paper layout with notes, links, matrix and synthesis', () => {
  const state = createEmptyBoardState()
  const docs = Array.from({ length: 8 }, (_, i) => makeDoc(`doc_${i + 1}`, `Paper ${i + 1}`, 10 + i))
  const papersById = new Map(docs.map(d => [d.id, d]))

  const executor = createWhiteboardCommandExecutor(state, {
    papersById,
    paperDisplayMode: 'cover-stack',
    originMode: 'origin',
  })

  const commands = [
    { op: 'set_title', title: 'Efficient Sequence Modeling Survey' },
    { op: 'create_zone', zone_id: 'z1', title: '1. Foundations', color: 'blue', description: 'Baseline models' },
    { op: 'add_paper', zone_id: 'z1', doc_id: 'doc_1' },
    { op: 'add_paper_note', doc_id: 'doc_1', title: 'Paper 1 Note', content: '### Core\nBaseline model.' },
    { op: 'add_paper', zone_id: 'z1', doc_id: 'doc_2' },
    { op: 'add_paper_note', doc_id: 'doc_2', title: 'Paper 2 Note', content: '### Core\nEarly variant.' },

    { op: 'create_zone', zone_id: 'z2', title: '2. IO-Aware Attention', color: 'violet' },
    { op: 'add_paper', zone_id: 'z2', doc_id: 'doc_3' },
    { op: 'add_paper_note', doc_id: 'doc_3', title: 'Paper 3 Note', content: '### Core\nSRAM tiling.' },
    { op: 'add_paper', zone_id: 'z2', doc_id: 'doc_4' },
    { op: 'add_paper_note', doc_id: 'doc_4', title: 'Paper 4 Note', content: '### Core\nFlashAttention-2.' },
    { op: 'add_paper', zone_id: 'z2', doc_id: 'doc_5' },
    { op: 'add_paper_note', doc_id: 'doc_5', title: 'Paper 5 Note', content: '### Core\nRing Attention.' },

    { op: 'create_zone', zone_id: 'z3', title: '3. Linear Alternatives', color: 'emerald' },
    { op: 'add_paper', zone_id: 'z3', doc_id: 'doc_6' },
    { op: 'add_paper_note', doc_id: 'doc_6', title: 'Paper 6 Note', content: '### Core\nMamba SSM.' },
    { op: 'add_paper', zone_id: 'z3', doc_id: 'doc_7' },
    { op: 'add_paper_note', doc_id: 'doc_7', title: 'Paper 7 Note', content: '### Core\nRWKV.' },
    { op: 'add_paper', zone_id: 'z3', doc_id: 'doc_8' },
    { op: 'add_paper_note', doc_id: 'doc_8', title: 'Paper 8 Note', content: '### Core\nHybrid SSM.' },

    { op: 'connect_papers', from_doc_id: 'doc_1', to_doc_id: 'doc_3', relation_type: 'extends', label: 'Solves HBM I/O', explanation: 'Eliminates N^2 HBM materialization via SRAM tiling.' },
    { op: 'connect_papers', from_doc_id: 'doc_1', to_doc_id: 'doc_6', relation_type: 'compares', label: 'Linear SSM', explanation: 'Replaces attention with input-dependent selective state space.' },
    { op: 'connect_papers', from_doc_id: 'doc_3', to_doc_id: 'doc_4', relation_type: 'extends', label: 'Better parallelism', explanation: 'Improves GPU occupancy across sequence length.' },
    // Duplicate reverse link must be deduplicated
    { op: 'connect_papers', from_doc_id: 'doc_3', to_doc_id: 'doc_1', relation_type: 'related', label: 'Dup' },

    {
      op: 'add_matrix',
      title: 'Architecture Comparison',
      columns: ['Paper', 'Method', 'Complexity', 'Limit'],
      rows: docs.map(d => [d.metadata.title, 'Method', 'O(N)', 'None']),
    },
    {
      op: 'add_synthesis',
      title: 'Synthesis Insights',
      content: '### Summary\n- Combine exact IO-aware kernels with linear state layers.',
    },
  ]

  for (const cmd of commands) {
    executor.applyCommand(cmd)
  }

  const summary = executor.getSummary()
  assert.equal(summary.suggestedTitle, 'Efficient Sequence Modeling Survey')
  assert.equal(summary.zones, 3)
  assert.equal(summary.papers, 8)
  assert.equal(summary.notes, 8)
  assert.equal(summary.connectors, 3)
  assert.equal(summary.hasMatrix, true)
  assert.equal(summary.hasSynthesis, true)

  // Verify zero pairwise overlap among all items
  const allItems = Object.values(state.items)
  assert.equal(allItems.length, 8 + 8 + 1 + 1)
  for (let i = 0; i < allItems.length; i++) {
    for (let j = i + 1; j < allItems.length; j++) {
      assert.equal(
        rectsOverlap(allItems[i], allItems[j]),
        false,
        `Items ${allItems[i].id} (${allItems[i].type}) and ${allItems[j].id} (${allItems[j].type}) overlapped`,
      )
    }
  }

  // Verify zero pairwise overlap among all zone frames
  const allFrames = Object.values(state.frames)
  assert.equal(allFrames.length, 3)
  for (let i = 0; i < allFrames.length; i++) {
    for (let j = i + 1; j < allFrames.length; j++) {
      assert.equal(rectsOverlap(allFrames[i], allFrames[j]), false, 'Zone frames overlapped')
    }
  }

  // Verify real rendered .wb-group-header boxes (~590px wide) NEVER overlap each other and stay inside their zone frame
  const headerRects = Object.values(state.groups).map(g => ({
    id: g.id,
    x: g.x,
    y: g.y,
    w: AI_GROUP_HEADER_MIN_W,
    h: 44,
  }))
  for (let i = 0; i < headerRects.length; i++) {
    for (let j = i + 1; j < headerRects.length; j++) {
      assert.equal(
        rectsOverlap(headerRects[i], headerRects[j]),
        false,
        `Group headers ${headerRects[i].id} and ${headerRects[j].id} overlapped`,
      )
    }
    const containingFrame = allFrames.find(
      f =>
        headerRects[i].x >= f.x &&
        headerRects[i].x + headerRects[i].w <= f.x + f.w &&
        headerRects[i].y >= f.y &&
        headerRects[i].y + headerRects[i].h <= f.y + f.h,
    )
    assert.ok(containingFrame, `Group header ${headerRects[i].id} overflowed its zone frame`)
  }

  // Verify compact cover-stack notes sit cleanly beside their paired paper card
  for (const note of allItems.filter(it => it.type === 'markdown' && it.sourceDocId)) {
    const paperCard = allItems.find(it => it.type === 'stack' && it.docId === note.sourceDocId)
    assert.ok(paperCard)
    assert.ok(note.x >= paperCard.x + paperCard.w, 'Paired note should sit to the right of compact cover card')
  }

  // Verify connector description search & Markdown export support
  const searchHits = searchBoard(state, 'SRAM tiling')
  assert.ok(searchHits.some(h => h.kind === 'connector'))

  const exportedMd = buildBoardMarkdown('Survey', state)
  assert.ok(exportedMd.includes('Eliminates N^2 HBM materialization via SRAM tiling.'))
})

test('append mode places new AI zones beside existing board content, reuses existing papers, and supports 1-step atomic undo', () => {
  const state = createEmptyBoardState()
  const doc1 = makeDoc('doc_1', 'Existing Paper', 6)
  const doc2 = makeDoc('doc_2', 'New Related Paper', 8)
  const papersById = new Map([[doc1.id, doc1], [doc2.id, doc2]])

  // User already placed doc_1 manually at x=0..440
  const { group: existingGroup } = addPaperToState(state, doc1, {
    originX: 0,
    originY: 0,
    collapsed: true,
    stackWidth: 400,
  })
  const history = createHistoryManager(20)
  history.reset(state)

  const executor = createWhiteboardCommandExecutor(state, {
    papersById,
    paperDisplayMode: 'first-pages',
    firstPagesCount: 3,
    reuseExistingPapers: true,
    originMode: 'append',
  })

  executor.applyCommand({ op: 'create_zone', zone_id: 'z1', title: '1. Related Work', color: 'amber' })
  executor.applyCommand({ op: 'add_paper', zone_id: 'z1', doc_id: 'doc_1' })
  executor.applyCommand({ op: 'add_paper_note', doc_id: 'doc_1', title: 'Existing Paper Note', content: 'Summary of doc_1' })
  executor.applyCommand({ op: 'add_paper', zone_id: 'z1', doc_id: 'doc_2' })
  executor.applyCommand({ op: 'add_paper_note', doc_id: 'doc_2', title: 'New Paper Note', content: 'Summary of doc_2' })
  executor.applyCommand({
    op: 'connect_papers',
    from_doc_id: 'doc_1',
    to_doc_id: 'doc_2',
    relation_type: 'supports',
    label: 'Validates theory',
    explanation: 'New paper empirically verifies doc_1 findings.',
  })

  const summary = executor.getSummary()
  assert.equal(summary.papers, 2)
  assert.equal(summary.newPapers, 1) // doc_1 reused, doc_2 newly added
  assert.equal(Object.keys(state.groups).length, 2)

  // New zone must sit strictly to the right of existing paper card
  const [zoneFrame] = Object.values(state.frames)
  assert.ok(zoneFrame.x >= 400 + AI_APPEND_MARGIN_X - 1)

  // Connector links existing group to new group
  const [conn] = Object.values(state.connectors)
  assert.equal(conn.from.targetType, 'group')
  assert.equal(conn.from.targetId, existingGroup.id)
  assert.equal(conn.description, 'New paper empirically verifies doc_1 findings.')

  // Atomic 1-step undo reverts the entire AI run cleanly
  history.push(state)
  const undone = history.undo()
  assert.equal(Object.keys(undone.frames).length, 0)
  assert.equal(Object.keys(undone.connectors).length, 0)
  assert.equal(Object.keys(undone.groups).length, 1)
  assert.ok(undone.groups[existingGroup.id])
})
