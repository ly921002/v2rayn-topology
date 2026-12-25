import { calcTraffic } from './topology-core.js'

/**
 * D3 renderer adapted from Clash Party's NetworkTopologyCard. The geometry,
 * spacing, bezier links, node badges and collapse glyphs intentionally match
 * the upstream card; only the data semantics are adapted for v2rayN.
 */

export const THEME_COLORS = {
  dark: {
    root: '#a1a1aa',
    primary: '#006fee',
    secondary: '#9353d3',
    success: '#17c964',
    warning: '#f5a524',
    danger: '#f31260',
    foreground: '#ecedee'
  },
  light: {
    root: '#71717a',
    primary: '#006fee',
    secondary: '#7828c8',
    success: '#17c964',
    warning: '#f5a524',
    danger: '#f31260',
    foreground: '#11181c'
  }
}

function hexToRgba(hex, alpha) {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value
  const numeric = Number.parseInt(full, 16)
  const r = (numeric >> 16) & 255
  const g = (numeric >> 8) & 255
  const b = numeric & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function getNodeColors(themeName) {
  const palette = THEME_COLORS[themeName === 'light' ? 'light' : 'dark']
  return {
    root: { fill: palette.root, bg: hexToRgba(palette.root, 0.15) },
    domain: { fill: palette.primary, bg: hexToRgba(palette.primary, 0.15) },
    rule: { fill: palette.secondary, bg: hexToRgba(palette.secondary, 0.15) },
    group: { fill: palette.success, bg: hexToRgba(palette.success, 0.15) },
    proxy: { fill: palette.danger, bg: hexToRgba(palette.danger, 0.15) },
    baseContent: palette.foreground
  }
}

let measureCanvas = null
const widthCache = new Map()
function getTextWidth(text, font = '600 11px sans-serif') {
  const key = `${font}|${text}`
  if (widthCache.has(key)) return widthCache.get(key)
  if (!measureCanvas) measureCanvas = document.createElement('canvas')
  const ctx = measureCanvas.getContext('2d')
  if (!ctx) return text.length * 7
  ctx.font = font
  const width = ctx.measureText(text).width
  if (widthCache.size > 4000) widthCache.clear()
  widthCache.set(key, width)
  return width
}

export class TopologyChart {
  constructor({ svg, container, onToggle, compact = false }) {
    this.svg = svg
    this.container = container
    this.onToggle = onToggle
    this.compact = compact
    this.hierarchyData = null
    this.collapsedNodes = new Set()
    this.theme = 'dark'
    this.lastWidth = 0
    this.frame = null
    this.resizeObserver = null
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        const width = this.container.clientWidth
        if (width > 0 && Math.abs(width - this.lastWidth) > 1 && this.hierarchyData) {
          if (this.frame) cancelAnimationFrame(this.frame)
          this.frame = requestAnimationFrame(() => {
            this.frame = null
            this.render()
          })
        }
      })
      this.resizeObserver.observe(this.container)
    }
  }

  setData(hierarchyData, collapsedNodes, theme) {
    this.hierarchyData = hierarchyData
    this.collapsedNodes = collapsedNodes
    this.theme = theme
    this.render()
  }

  render() {
    const svgEl = this.svg
    const containerEl = this.container
    const hierarchyData = this.hierarchyData
    if (!svgEl || !containerEl) return
    const d3 = globalThis.d3
    if (!d3) return
    if (!hierarchyData || !hierarchyData.children || hierarchyData.children.length === 0) {
      d3.select(svgEl).selectAll('*').remove()
      return
    }

    d3.select(svgEl).selectAll('*').remove()

    const compact = this.compact
    const nodeHeight = compact ? 25 : 30
    const nodePaddingX = compact ? 11 : 16
    const nodeSpacingY = compact ? 38 : 50
    const levelGap = compact ? 24 : 40
    const topPadding = compact ? 12 : 25
    const leftPadding = compact ? 20 : 60
    const rightPadding = compact ? 20 : 40
    const bottomPadding = compact ? 18 : 40
    const minHeight = compact ? 140 : 400
    const childExtraWidth = compact ? 18 : 20
    const textFont = compact ? '600 10px sans-serif' : '600 11px sans-serif'
    const labelFontSize = compact ? '10px' : '11px'
    const badgeFontSize = compact ? '9px' : '10px'
    const collapseFontSize = compact ? '12px' : '14px'
    const collapseOffsetX = compact ? 10 : 12
    const strokeWidth = compact ? 1.6 : 2

    const root = d3.hierarchy(hierarchyData)
    const containerWidth = containerEl.clientWidth || 800
    this.lastWidth = containerWidth

    const treeLayout = d3.tree().nodeSize([nodeSpacingY, 100]).separation(() => 1)
    treeLayout(root)

    const nodeWidths = new Map()
    for (const d of root.descendants()) {
      if (d.data.type !== 'root') {
        const textWidth = getTextWidth(d.data.name, textFont)
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        nodeWidths.set(d.data.id, textWidth + nodePaddingX * 2 + (hasChildren ? childExtraWidth : 0))
      }
    }
    const getNodeWidth = (d) => nodeWidths.get(d.data.id) ?? 80

    const maxWidthPerLevel = new Map()
    root.descendants().forEach((d) => {
      if (d.data.type !== 'root') {
        const width = getNodeWidth(d)
        maxWidthPerLevel.set(d.depth, Math.max(maxWidthPerLevel.get(d.depth) ?? 0, width))
      }
    })

    const levelXOffset = new Map()
    let cumX = 0
    for (let depth = 1; depth <= maxWidthPerLevel.size; depth++) {
      const curW = maxWidthPerLevel.get(depth) ?? 100
      if (depth === 1) {
        cumX = curW / 2
      } else {
        const prevW = maxWidthPerLevel.get(depth - 1) ?? 100
        cumX += prevW / 2 + levelGap + curW / 2
      }
      levelXOffset.set(depth, cumX)
    }

    root.descendants().forEach((d) => {
      if (d.data.type !== 'root' && d.depth > 0) d.y = levelXOffset.get(d.depth) ?? d.y
    })

    let minX = Infinity
    let maxX = -Infinity
    root.each((d) => {
      if ((d.x ?? 0) < minX) minX = d.x ?? 0
      if ((d.x ?? 0) > maxX) maxX = d.x ?? 0
    })

    const treeHeight = maxX - minX + nodeSpacingY
    const actualHeight = Math.max(minHeight, treeHeight + topPadding + bottomPadding)

    let maxY = 0
    root.each((d) => {
      if (d.data.type !== 'root') {
        const rightEdge = (d.y ?? 0) + getNodeWidth(d) / 2
        if (rightEdge > maxY) maxY = rightEdge
      }
    })
    const actualWidth = Math.max(containerWidth, maxY + leftPadding + rightPadding)

    const svg = d3.select(svgEl).attr('width', actualWidth).attr('height', actualHeight)
    const g = svg
      .append('g')
      .attr('transform', `translate(${leftPadding}, ${-minX + nodeSpacingY / 2 + topPadding})`)

    const colors = getNodeColors(this.theme)

    const visibleLinks = root.links().filter((link) => link.source.data.type !== 'root')
    g.selectAll('.link')
      .data(visibleLinks)
      .join('path')
      .attr('class', 'link')
      .attr('d', (d) => {
        const src = d.source
        const tgt = d.target
        const sx = src.y + getNodeWidth(src) / 2
        const sy = src.x
        const tx = tgt.y - getNodeWidth(tgt) / 2
        const ty = tgt.x
        const mx = (sx + tx) / 2
        return `M${sx},${sy} C${mx},${sy} ${mx},${ty} ${tx},${ty}`
      })
      .attr('fill', 'none')
      .style('stroke', colors.baseContent)
      .attr('stroke-opacity', 0.3)
      .attr('stroke-width', (d) => Math.max(1, Math.min(4, d.target.data.connections / 5)))

    const nodes = g
      .selectAll('.node')
      .data(root.descendants().filter((d) => d.data.type !== 'root'))
      .join('g')
      .attr('class', 'node')
      .attr('transform', (d) => `translate(${d.y ?? 0},${d.x})`)
      .attr('tabindex', (d) => {
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        return hasChildren ? 0 : null
      })
      .attr('role', (d) => {
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        return hasChildren ? 'button' : null
      })
      .attr('aria-label', (d) => {
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        if (!hasChildren) return `${d.data.name}，${d.data.connections} connections，${calcTraffic(d.data.traffic)}`
        return `${d.data.name}，${d.data.connections} connections，${calcTraffic(d.data.traffic)}，点击${d.data.collapsed ? '展开' : '折叠'}`
      })
      .style('cursor', (d) => {
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        return hasChildren ? 'pointer' : 'default'
      })
      .on('click', (_event, d) => {
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        if (hasChildren) this.onToggle(d.data.id, d.data.collapsed ?? false)
      })
      .on('keydown', (event, d) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        const hasChildren = Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
        if (!hasChildren) return
        event.preventDefault()
        this.onToggle(d.data.id, d.data.collapsed ?? false)
      })

    nodes
      .append('text')
      .attr('dy', -nodeHeight / 2 - (compact ? 3 : 4))
      .attr('text-anchor', 'middle')
      .style('fill', (d) => colors[d.data.type].fill)
      .attr('font-size', badgeFontSize)
      .attr('font-weight', '500')
      .text((d) => `${d.data.connections}`)

    nodes
      .append('rect')
      .attr('x', (d) => -getNodeWidth(d) / 2)
      .attr('y', -nodeHeight / 2)
      .attr('width', (d) => getNodeWidth(d))
      .attr('height', nodeHeight)
      .attr('rx', 6)
      .style('fill', (d) => colors[d.data.type].bg)
      .style('stroke', (d) => colors[d.data.type].fill)
      .attr('stroke-width', strokeWidth)

    nodes
      .filter((d) =>
        Boolean(
          (d.data.children && d.data.children.length > 0) ||
            (d.data._children && d.data._children.length > 0)
        )
      )
      .append('text')
      .attr('x', (d) => getNodeWidth(d) / 2 - collapseOffsetX)
      .attr('dy', '0.35em')
      .attr('text-anchor', 'middle')
      .style('fill', (d) => colors[d.data.type].fill)
      .attr('font-size', collapseFontSize)
      .attr('font-weight', '700')
      .text((d) => (d.data.collapsed ? '+' : '−'))

    nodes
      .append('text')
      .attr('dy', '0.31em')
      .attr('text-anchor', 'middle')
      .style('fill', (d) => colors[d.data.type].fill)
      .attr('font-size', labelFontSize)
      .attr('font-weight', '600')
      .text((d) => d.data.name)

    nodes
      .append('title')
      .text((d) => `${d.data.name}\n${d.data.connections} connections\n${calcTraffic(d.data.traffic)}`)
  }

  destroy() {
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.resizeObserver) this.resizeObserver.disconnect()
    if (this.svg) {
      const d3 = globalThis.d3
      if (d3) d3.select(this.svg).selectAll('*').remove()
    }
  }
}

/**
 * Drag-to-pan inside the scroll container, matching the upstream card.
 */
export function bindPan(container) {
  let pan = null
  let suppressChartClick = false

  const onPointerDown = (event) => {
    if (event.button !== 0) return
    if (event.target && event.target.closest && event.target.closest('button')) return
    pan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startScrollLeft: container.scrollLeft,
      startScrollTop: container.scrollTop,
      moved: false
    }
  }
  const onPointerMove = (event) => {
    if (!pan || pan.pointerId !== event.pointerId) return
    const deltaX = event.clientX - pan.startX
    const deltaY = event.clientY - pan.startY
    if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 3 && !pan.moved) return
    if (!pan.moved) {
      try {
        container.setPointerCapture(event.pointerId)
      } catch {
        // ignore unsupported pointer capture
      }
    }
    pan.moved = true
    event.preventDefault()
    container.scrollLeft = pan.startScrollLeft - deltaX
    container.scrollTop = pan.startScrollTop - deltaY
  }
  const onPointerUp = (event) => {
    if (!pan || pan.pointerId !== event.pointerId) return
    suppressChartClick = pan.moved
    pan = null
    try {
      if (container.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    setTimeout(() => {
      suppressChartClick = false
    }, 60)
  }
  const onClickCapture = (event) => {
    if (!suppressChartClick) return
    event.preventDefault()
    event.stopPropagation()
    suppressChartClick = false
  }

  container.addEventListener('pointerdown', onPointerDown)
  container.addEventListener('pointermove', onPointerMove)
  container.addEventListener('pointerup', onPointerUp)
  container.addEventListener('pointercancel', onPointerUp)
  container.addEventListener('click', onClickCapture, true)
  return () => {
    container.removeEventListener('pointerdown', onPointerDown)
    container.removeEventListener('pointermove', onPointerMove)
    container.removeEventListener('pointerup', onPointerUp)
    container.removeEventListener('pointercancel', onPointerUp)
    container.removeEventListener('click', onClickCapture, true)
  }
}
