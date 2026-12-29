/**
 * Export utilities for Research Whiteboard:
 * - Structured Markdown Research Summary (.md)
 * - Individual Markdown Research Note (.md)
 * - JSON Board Snapshot (.json)
 * - High-Resolution PNG Compositor (.png)
 */

import {
  buildConnectorGeometry,
  computeContentBounds,
  itemNormalizedToWorld,
} from './whiteboardModel.js'

function safeFilename(name, ext) {
  const base = String(name || 'whiteboard')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'whiteboard'
  return `${base}.${ext}`
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function describeEndpoint(state, endpoint) {
  if (!endpoint) return 'Unknown'
  if (endpoint.targetType === 'group') {
    const grp = state.groups?.[endpoint.targetId]
    return grp?.title || grp?.filename || endpoint.targetId
  }
  if (endpoint.targetType === 'frame') {
    const frm = state.frames?.[endpoint.targetId]
    return `[Frame] ${frm?.title || endpoint.targetId}`
  }
  const item = state.items?.[endpoint.targetId]
  if (!item) return endpoint.targetId
  if (item.type === 'page') {
    const grp = item.groupId ? state.groups?.[item.groupId] : null
    return `${grp?.title || item.docId} (p.${item.pageNum})`
  }
  if (item.type === 'stack') {
    const grp = item.groupId ? state.groups?.[item.groupId] : null
    const pages = item.pages || []
    const range = pages.length ? `p.${pages[0]}-${pages[pages.length - 1]}` : ''
    return `${grp?.title || item.docId} (${range})`
  }
  if (item.type === 'markdown') return item.title || 'Markdown Note'
  if (item.type === 'sticky') return `Memo: ${(item.text || '').replace(/\s+/g, ' ').slice(0, 40)}`
  if (item.type === 'figure') return item.label || `Figure (p.${item.pageNum || '?'})`
  if (item.type === 'snippet') return item.label || `Snippet (p.${item.pageNum || '?'})`
  if (item.type === 'image') return item.title || 'Image'
  if (item.type === 'matrix') return item.title || 'Comparison Matrix'
  if (item.type === 'text') return (item.text || '').slice(0, 40)
  if (item.type === 'shape') return item.label || item.shape
  return item.id
}

export function buildBoardMarkdown(title, state) {
  const lines = []
  lines.push(`# ${title || 'Research Whiteboard'}`)
  lines.push('')
  lines.push(`> Exported from EasyPaper Research Whiteboard (${new Date().toISOString().slice(0, 10)})`)
  lines.push('')

  const groups = Object.values(state.groups || {})
  if (groups.length > 0) {
    lines.push('## Papers on Board')
    lines.push('')
    for (const grp of groups) {
      lines.push(`- **${grp.title || grp.filename || grp.docId}** (${grp.totalPages || '?'} pages · layout: \`${grp.layoutMode}\`)`)
    }
    lines.push('')
  }

  const frames = Object.values(state.frames || {})
  if (frames.length > 0) {
    lines.push('## Zones / Frames')
    lines.push('')
    for (const frame of frames) {
      const inside = Object.values(state.items || {}).filter(item => {
        const cx = item.x + item.w / 2
        const cy = item.y + item.h / 2
        return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h
      })
      lines.push(`### ${frame.title || 'Untitled Zone'}`)
      if (inside.length === 0) {
        lines.push('- _(empty)_')
      } else {
        for (const item of inside) {
          lines.push(`- ${describeEndpoint(state, { targetType: 'item', targetId: item.id })}`)
        }
      }
      lines.push('')
    }
  }

  const connectors = Object.values(state.connectors || {})
  if (connectors.length > 0) {
    lines.push('## Connections & Relationships')
    lines.push('')
    for (const conn of connectors) {
      const left = describeEndpoint(state, conn.from)
      const right = describeEndpoint(state, conn.to)
      const arrow = conn.arrow === 'both' ? '<-->' : conn.arrow === 'none' ? '---' : '-->'
      const rel = conn.relationType ? `[${conn.relationType}]` : ''
      const label = conn.label ? ` — ${conn.label}` : ''
      lines.push(`- ${left} ${arrow} ${right} ${rel}${label}`.trim())
      if (conn.description && String(conn.description).trim()) {
        lines.push(`  - ${String(conn.description).trim().replace(/\r?\n+/g, ' ')}`)
      }
    }
    lines.push('')
  }

  const mdNotes = Object.values(state.items || {}).filter(item => item.type === 'markdown')
  if (mdNotes.length > 0) {
    lines.push('## Research Notes (Markdown)')
    lines.push('')
    for (const note of mdNotes) {
      lines.push(`### ${note.title || 'Untitled Research Note'}`)
      if (Array.isArray(note.tags) && note.tags.length > 0) {
        lines.push(`_Tags: ${note.tags.map(tag => `#${tag}`).join(' ')}_`)
        lines.push('')
      }
      lines.push(note.content || '')
      lines.push('')
    }
  }

  const matrices = Object.values(state.items || {}).filter(item => item.type === 'matrix')
  if (matrices.length > 0) {
    lines.push('## Comparison Matrices')
    lines.push('')
    for (const mtx of matrices) {
      lines.push(`### ${mtx.title || 'Comparison Matrix'}`)
      lines.push('')
      const cols = Array.isArray(mtx.columns) && mtx.columns.length > 0 ? mtx.columns : ['Column']
      const escCell = val => String(val ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
      lines.push(`| ${cols.map(escCell).join(' | ')} |`)
      lines.push(`| ${cols.map(() => '---').join(' | ')} |`)
      for (const row of mtx.rows || []) {
        const padded = cols.map((_, idx) => escCell(row?.[idx] ?? ''))
        lines.push(`| ${padded.join(' | ')} |`)
      }
      lines.push('')
    }
  }

  const stickies = Object.values(state.items || {}).filter(item => item.type === 'sticky' && (item.text || '').trim())
  if (stickies.length > 0) {
    lines.push('## Sticky Notes')
    lines.push('')
    for (const sticky of stickies) {
      const text = sticky.text.trim().replace(/\n/g, '\n  ')
      lines.push(`- ${text}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

export function downloadBoardMarkdown(title, state) {
  const md = buildBoardMarkdown(title, state)
  triggerDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), safeFilename(title, 'md'))
}

export function downloadSingleMarkdownNote(item) {
  const heading = item.title ? `# ${item.title}\n\n` : ''
  const tagsLine = Array.isArray(item.tags) && item.tags.length > 0
    ? `> Tags: ${item.tags.map(tag => `#${tag}`).join(' ')}\n\n`
    : ''
  const md = `${heading}${tagsLine}${item.content || ''}\n`
  triggerDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), safeFilename(item.title || 'research-note', 'md'))
}

export function downloadBoardJson(title, state, viewport) {
  const payload = JSON.stringify({ title, viewport, state, exportedAt: new Date().toISOString() }, null, 2)
  triggerDownload(new Blob([payload], { type: 'application/json;charset=utf-8' }), safeFilename(title, 'json'))
}

const CANVAS_FONT_FAMILY = "Pretendard, 'Hiragino Sans', 'Yu Gothic UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK JP', 'Noto Sans Devanagari', system-ui, sans-serif"

const STICKY_BG = {
  amber: '#fef3c7',
  mint: '#d1fae5',
  sky: '#e0f2fe',
  rose: '#ffe4e6',
  violet: '#ede9fe',
  neutral: '#f4f4f5',
}

const FRAME_STROKE = {
  blue: '#3b82f6',
  emerald: '#10b981',
  amber: '#f59e0b',
  violet: '#8b5cf6',
  rose: '#f43f5e',
  neutral: '#71717a',
}

function wrapText(ctx, text, x, y, maxW, lineH, maxLines) {
  const paragraphs = String(text || '').split('\n')
  let cy = y
  let drawn = 0
  for (const para of paragraphs) {
    let line = ''
    for (const ch of para) {
      const candidate = line + ch
      if (ctx.measureText(candidate).width > maxW && line) {
        ctx.fillText(line, x, cy)
        cy += lineH
        drawn += 1
        if (drawn >= maxLines) return
        line = ch
      } else {
        line = candidate
      }
    }
    ctx.fillText(line, x, cy)
    cy += lineH
    drawn += 1
    if (drawn >= maxLines) return
  }
}

export async function downloadBoardPng({ title, state, worldElement, selectedItemIds = null }) {
  const filter = selectedItemIds && selectedItemIds.size > 0 ? [...selectedItemIds] : null
  const bounds = computeContentBounds(state, filter)
  if (!bounds) return false

  const pad = 64
  const rawW = bounds.w + pad * 2
  const rawH = bounds.h + pad * 2
  const maxDim = 4096
  const scale = Math.min(2, maxDim / Math.max(rawW, rawH, 1))
  const outW = Math.max(200, Math.round(rawW * scale))
  const outH = Math.max(200, Math.round(rawH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  const isLight = document.body.classList.contains('light-theme')

  ctx.fillStyle = isLight ? '#f8fafc' : '#111318'
  ctx.fillRect(0, 0, outW, outH)

  ctx.save()
  ctx.scale(scale, scale)
  ctx.translate(-bounds.x + pad, -bounds.y + pad)

  // 1. Frames
  for (const frame of Object.values(state.frames || {})) {
    if (filter) continue
    const stroke = FRAME_STROKE[frame.color] || FRAME_STROKE.blue
    ctx.save()
    ctx.fillStyle = isLight ? 'rgba(59,130,246,0.05)' : 'rgba(59,130,246,0.08)'
    ctx.strokeStyle = stroke
    ctx.lineWidth = 2
    ctx.setLineDash([8, 5])
    ctx.beginPath()
    ctx.roundRect(frame.x, frame.y, frame.w, frame.h, 12)
    ctx.fill()
    ctx.stroke()
    ctx.setLineDash([])
    ctx.fillStyle = isLight ? '#18181b' : '#f4f4f5'
    ctx.font = `600 15px ${CANVAS_FONT_FAMILY}`
    ctx.fillText(frame.title || '', frame.x + 14, frame.y + 24)
    ctx.restore()
  }

  // 2. Connectors
  for (const conn of Object.values(state.connectors || {})) {
    const geom = buildConnectorGeometry(state, conn)
    if (!geom) continue
    ctx.save()
    ctx.strokeStyle = conn.color && conn.color !== 'accent' ? conn.color : '#3b82f6'
    ctx.lineWidth = 2.2
    if (conn.strokeStyle === 'dashed') ctx.setLineDash([7, 5])
    const p2d = new Path2D(geom.path)
    ctx.stroke(p2d)
    ctx.setLineDash([])
    if (conn.label) {
      ctx.font = `600 12px ${CANVAS_FONT_FAMILY}`
      const tw = ctx.measureText(conn.label).width + 14
      ctx.fillStyle = isLight ? '#ffffff' : '#1e2028'
      ctx.strokeStyle = isLight ? '#d4d4d8' : '#3f3f46'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.roundRect(geom.labelX - tw / 2, geom.labelY - 12, tw, 24, 6)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = isLight ? '#18181b' : '#f4f4f5'
      ctx.textAlign = 'center'
      ctx.fillText(conn.label, geom.labelX, geom.labelY + 4)
    }
    ctx.restore()
  }

  // 3. Items ordered by zIndex
  const orderedItems = Object.values(state.items || {})
    .filter(item => !filter || filter.includes(item.id))
    .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0))

  for (const item of orderedItems) {
    ctx.save()
    if (item.type === 'page' || item.type === 'stack') {
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = isLight ? '#d4d4d8' : '#3f3f46'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 8)
      ctx.fill()
      ctx.stroke()
      const domCanvas = worldElement?.querySelector(`[data-item-id="${CSS.escape(item.id)}"] canvas.wb-page-canvas`)
      if (domCanvas && domCanvas.width > 0 && domCanvas.height > 0) {
        try {
          ctx.drawImage(domCanvas, item.x, item.y, item.w, item.h)
        } catch {}
      } else {
        ctx.fillStyle = '#71717a'
        ctx.font = `600 13px ${CANVAS_FONT_FAMILY}`
        const label = item.type === 'stack'
          ? `Stack (${(item.pages || []).length}p)`
          : `Page ${item.pageNum}`
        ctx.fillText(label, item.x + 14, item.y + 28)
      }
    } else if (item.type === 'figure') {
      ctx.fillStyle = isLight ? '#ffffff' : '#1b1d24'
      ctx.strokeStyle = isLight ? '#d4d4d8' : '#3f3f46'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 10)
      ctx.fill()
      ctx.stroke()
      const domImg = worldElement?.querySelector(`[data-item-id="${CSS.escape(item.id)}"] img.wb-figure-img`)
      if (domImg && domImg.complete && domImg.naturalWidth > 0) {
        try {
          ctx.drawImage(domImg, item.x + 8, item.y + 28, item.w - 16, item.h - 44)
        } catch {}
      }
    } else if (item.type === 'snippet') {
      ctx.fillStyle = isLight ? '#ffffff' : '#1b1d24'
      ctx.strokeStyle = isLight ? '#d4d4d8' : '#3f3f46'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 10)
      ctx.fill()
      ctx.stroke()
      const snpCanvas = worldElement?.querySelector(`[data-item-id="${CSS.escape(item.id)}"] canvas.wb-snippet-canvas`)
      if (snpCanvas && snpCanvas.width > 0 && snpCanvas.height > 0) {
        try {
          ctx.drawImage(snpCanvas, item.x + 6, item.y + 28, item.w - 12, Math.max(10, item.h - 36))
        } catch {}
      }
    } else if (item.type === 'image') {
      ctx.fillStyle = isLight ? '#ffffff' : '#1b1d24'
      ctx.strokeStyle = isLight ? '#d4d4d8' : '#3f3f46'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 10)
      ctx.fill()
      ctx.stroke()
      const domImg = worldElement?.querySelector(`[data-item-id="${CSS.escape(item.id)}"] img.wb-image-el`)
      if (domImg && domImg.complete && domImg.naturalWidth > 0) {
        try {
          ctx.drawImage(domImg, item.x + 6, item.y + 28, item.w - 12, Math.max(10, item.h - 34))
        } catch {}
      }
    } else if (item.type === 'matrix') {
      ctx.fillStyle = isLight ? '#ffffff' : '#1b1e27'
      ctx.strokeStyle = isLight ? '#cbd5e1' : '#334155'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 12)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc'
      ctx.font = `700 13px ${CANVAS_FONT_FAMILY}`
      ctx.fillText(item.title || 'Comparison Matrix', item.x + 14, item.y + 24)
      const cols = item.columns || []
      const rows = item.rows || []
      if (cols.length > 0) {
        const colW = (item.w - 20) / cols.length
        const headerY = item.y + 38
        ctx.fillStyle = isLight ? '#f1f5f9' : '#252936'
        ctx.fillRect(item.x + 10, headerY, item.w - 20, 26)
        ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0'
        ctx.font = `600 11.5px ${CANVAS_FONT_FAMILY}`
        cols.forEach((col, ci) => {
          ctx.fillText(String(col).slice(0, 18), item.x + 16 + ci * colW, headerY + 17)
        })
        ctx.font = `400 11px ${CANVAS_FONT_FAMILY}`
        rows.forEach((row, ri) => {
          const ry = headerY + 26 + ri * 28
          if (ry + 24 > item.y + item.h) return
          ctx.strokeStyle = isLight ? '#e2e8f0' : '#2e3444'
          ctx.beginPath()
          ctx.moveTo(item.x + 10, ry)
          ctx.lineTo(item.x + item.w - 10, ry)
          ctx.stroke()
          cols.forEach((_, ci) => {
            ctx.fillStyle = isLight ? '#334155' : '#cbd5e1'
            ctx.fillText(String(row?.[ci] ?? '').slice(0, 18), item.x + 16 + ci * colW, ry + 18)
          })
        })
      }
    } else if (item.type === 'sticky') {
      ctx.fillStyle = STICKY_BG[item.color] || STICKY_BG.amber
      ctx.strokeStyle = 'rgba(0,0,0,0.12)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 10)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#18181b'
      ctx.font = `500 13px ${CANVAS_FONT_FAMILY}`
      wrapText(ctx, item.text || '', item.x + 14, item.y + 28, item.w - 28, 20, Math.floor((item.h - 32) / 20))
    } else if (item.type === 'markdown') {
      ctx.fillStyle = isLight ? '#ffffff' : '#1b1e27'
      ctx.strokeStyle = isLight ? '#cbd5e1' : '#334155'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(item.x, item.y, item.w, item.h, 12)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc'
      ctx.font = `700 14px ${CANVAS_FONT_FAMILY}`
      ctx.fillText(item.title || 'Research Note', item.x + 14, item.y + 26)
      ctx.fillStyle = isLight ? '#334155' : '#cbd5e1'
      ctx.font = `400 12.5px ${CANVAS_FONT_FAMILY}`
      wrapText(ctx, item.content || '', item.x + 14, item.y + 48, item.w - 28, 18, Math.floor((item.h - 56) / 18))
    } else if (item.type === 'shape') {
      const strokeC = item.strokeColor || '#3b82f6'
      const fillC = item.fillColor || 'rgba(59,130,246,0.12)'
      ctx.fillStyle = fillC
      ctx.strokeStyle = strokeC
      ctx.lineWidth = item.strokeWidth || 2
      ctx.beginPath()
      if (item.shape === 'ellipse') {
        ctx.ellipse(item.x + item.w / 2, item.y + item.h / 2, item.w / 2, item.h / 2, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      } else if (item.shape === 'diamond') {
        ctx.moveTo(item.x + item.w / 2, item.y)
        ctx.lineTo(item.x + item.w, item.y + item.h / 2)
        ctx.lineTo(item.x + item.w / 2, item.y + item.h)
        ctx.lineTo(item.x, item.y + item.h / 2)
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
      } else if (item.shape === 'callout') {
        const bodyH = Math.max(24, item.h - 18)
        ctx.roundRect(item.x, item.y, item.w, bodyH, 10)
        ctx.fill()
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(item.x + 24, item.y + bodyH)
        ctx.lineTo(item.x + 14, item.y + item.h)
        ctx.lineTo(item.x + 42, item.y + bodyH)
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
      } else if (item.shape === 'arrow') {
        const cy = item.y + item.h / 2
        ctx.moveTo(item.x + 8, cy)
        ctx.lineTo(item.x + item.w - 14, cy)
        ctx.stroke()
        ctx.fillStyle = strokeC
        ctx.beginPath()
        ctx.moveTo(item.x + item.w - 4, cy)
        ctx.lineTo(item.x + item.w - 18, cy - 8)
        ctx.lineTo(item.x + item.w - 18, cy + 8)
        ctx.closePath()
        ctx.fill()
      } else if (item.shape === 'divider') {
        const cy = item.y + item.h / 2
        ctx.setLineDash([8, 6])
        ctx.moveTo(item.x + 4, cy)
        ctx.lineTo(item.x + item.w - 4, cy)
        ctx.stroke()
        ctx.setLineDash([])
      } else {
        ctx.roundRect(item.x, item.y, item.w, item.h, 8)
        ctx.fill()
        ctx.stroke()
      }
      if (item.label) {
        ctx.fillStyle = isLight ? '#18181b' : '#f4f4f5'
        ctx.font = `600 13px ${CANVAS_FONT_FAMILY}`
        ctx.textAlign = 'center'
        ctx.fillText(item.label, item.x + item.w / 2, item.y + item.h / 2 + 4)
      }
    } else if (item.type === 'text') {
      ctx.fillStyle = item.color || (isLight ? '#18181b' : '#f4f4f5')
      ctx.font = `600 ${item.fontSize || 18}px ${CANVAS_FONT_FAMILY}`
      wrapText(ctx, item.text || '', item.x + 4, item.y + (item.fontSize || 18), item.w - 8, (item.fontSize || 18) * 1.4, 20)
    }
    ctx.restore()
  }

  // 4. Strokes (world + item-anchored)
  for (const stroke of state.strokes || []) {
    if (!Array.isArray(stroke.points) || stroke.points.length === 0) continue
    let worldPts = stroke.points
    if (stroke.anchorItemId) {
      const anchor = state.items?.[stroke.anchorItemId]
      if (!anchor) continue
      if (filter && !filter.includes(anchor.id)) continue
      worldPts = stroke.points.map(pt => itemNormalizedToWorld(anchor, pt[0], pt[1]))
    }
    ctx.save()
    ctx.strokeStyle = stroke.color || '#ef4444'
    ctx.globalAlpha = stroke.opacity ?? (stroke.tool === 'highlighter' ? 0.36 : 1)
    ctx.lineWidth = stroke.width || (stroke.tool === 'highlighter' ? 16 : 3)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(worldPts[0][0], worldPts[0][1])
    for (let i = 1; i < worldPts.length; i++) {
      ctx.lineTo(worldPts[i][0], worldPts[i][1])
    }
    ctx.stroke()
    ctx.restore()
  }

  ctx.restore()

  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return false
  triggerDownload(blob, safeFilename(title, 'png'))
  return true
}
