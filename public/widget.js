import { buildHierarchy, calcTraffic, computeStats, toggleCollapsedSet } from './topology-core.js'
import { TopologyChart, bindPan } from './topology.js'
import { generateDemoConnections } from './demo.js'
import { prepareWidgetConnections } from './widget-core.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset.theme = theme

const els = {
  statusDot: $('widget-status-dot'),
  mode: $('widget-mode'),
  pin: $('widget-pin'),
  opacity: $('widget-opacity'),
  opacityLabel: $('widget-opacity-label'),
  minimize: $('widget-minimize'),
  close: $('widget-close'),
  stats: $('widget-stats'),
  pause: $('widget-pause'),
  pauseIcon: $('widget-pause-icon'),
  empty: $('widget-empty'),
  emptyTitle: $('widget-empty-title'),
  emptySub: $('widget-empty-sub'),
  chart: $('widget-chart'),
  svg: $('widget-svg'),
  footerNode: $('widget-node'),
  footerRoute: $('widget-route'),
  toast: $('widget-toast')
}

const state = {
  meta: null,
  liveConnections: [],
  demoConnections: [],
  mode: 'live',
  paused: false,
  frozenConnections: null,
  collapsedNodes: new Set(),
  sessionStart: Date.now(),
  eventSource: null,
  toastTimer: null,
  metaRefreshing: false,
  widget: {
    desktop: Boolean(window.desktopWidget),
    pinned: true,
    opacityPercent: 100
  }
}

let chart = null
let cleanupPan = null

function flash(message, duration = 1800) {
  if (!els.toast) return
  els.toast.textContent = message
  els.toast.classList.add('show')
  clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => els.toast.classList.remove('show'), duration)
}

function loadModePreference() {
  const queryMode = params.get('mode')
  if (queryMode === 'live' || queryMode === 'demo') return queryMode
  try {
    const saved = localStorage.getItem('v2rayn-widget-mode')
    if (saved === 'live' || saved === 'demo') return saved
  } catch {
    // ignore storage errors
  }
  return 'live'
}

function saveModePreference() {
  try {
    localStorage.setItem('v2rayn-widget-mode', state.mode)
  } catch {
    // ignore
  }
}

function regenerateDemo() {
  state.demoConnections = generateDemoConnections({
    now: Date.now(),
    meta: state.meta,
    sessionStart: state.sessionStart
  })
  if (state.mode === 'demo' && !state.paused) render()
}

function currentConnections() {
  if (state.paused && state.frozenConnections) return state.frozenConnections
  return state.mode === 'live' ? state.liveConnections : state.demoConnections
}

function updateModeUI() {
  const isDemo = state.mode === 'demo'
  els.mode.textContent = isDemo ? '演示' : '实时'
  els.mode.classList.toggle('is-demo', isDemo)
  els.mode.title = isDemo ? '当前显示演示数据，点击切换到实时' : '当前显示实时数据，点击切换到演示'
  els.mode.setAttribute('aria-label', els.mode.title)
  els.statusDot.classList.toggle('is-demo', isDemo)
  els.statusDot.classList.toggle('is-paused', state.paused)
}

function updatePauseUI() {
  const label = state.paused ? '恢复刷新' : '暂停刷新'
  els.pause.title = label
  els.pause.setAttribute('aria-label', label)
  els.pause.classList.toggle('is-paused', state.paused)
  els.pauseIcon.classList.toggle('icon-play', state.paused)
  els.pauseIcon.classList.toggle('icon-pause', !state.paused)
}

function renderEmpty(meta) {
  els.emptyTitle.textContent = '等待连接数据...'
  if (!meta) {
    els.emptySub.textContent = '正在连接本地采集服务...'
  } else if (!meta.tap?.enabled) {
    els.emptySub.textContent = meta.tap?.error || '采集代理未启动，可使用演示模式查看效果。'
  } else {
    els.emptySub.textContent = `流量经过 ${meta.tap.host}:${meta.tap.port} 时会实时显示在这里；也可以点击左上角「实时」切换到演示。`
  }
}

function render() {
  updateModeUI()
  updatePauseUI()
  const connections = currentConnections()
  const stats = computeStats(connections)
  els.stats.textContent = `${stats.domainCount} 域名 · ${stats.ruleCount} 规则 · ${stats.groupCount} 路由方案 · ${stats.proxyCount} 出口 · ${calcTraffic(stats.totalTraffic)}`

  if (connections.length === 0) {
    els.empty.hidden = false
    els.chart.hidden = true
    renderEmpty(state.meta)
    chart.setData(
      { id: 'root', name: 'Connections', type: 'root', connections: 0, traffic: 0, children: [] },
      new Set(),
      theme
    )
    return
  }

  els.empty.hidden = true
  els.chart.hidden = false
  const compactConnections = prepareWidgetConnections(connections, {
    ruleLimit: 18,
    outboundLimit: 22,
    schemeLimit: 22,
    domainLimit: 30
  })
  const hierarchy = buildHierarchy(compactConnections, state.collapsedNodes)
  chart.setData(hierarchy, state.collapsedNodes, theme)
}

function handleToggleNode(nodeId, isCollapsed) {
  state.collapsedNodes = toggleCollapsedSet(state.collapsedNodes, nodeId, isCollapsed)
  render()
}

function toggleMode() {
  state.mode = state.mode === 'live' ? 'demo' : 'live'
  saveModePreference()
  if (state.paused) {
    state.paused = false
    state.frozenConnections = null
  }
  state.collapsedNodes.clear()
  if (state.mode === 'demo') regenerateDemo()
  render()
}

function togglePause() {
  if (!state.paused) {
    state.frozenConnections = currentConnections()
    state.paused = true
  } else {
    state.paused = false
    state.frozenConnections = null
  }
  render()
}

function renderMeta(meta) {
  state.meta = meta
  const nodeName = meta?.activeProfile?.remarks || '—'
  const routeName = meta?.activeRoute?.name || '—'
  els.footerNode.textContent = nodeName
  els.footerNode.title = meta?.activeProfile?.remarks || ''
  els.footerRoute.textContent = routeName
  els.footerRoute.title = meta?.activeRoute?.name || ''
  if (state.mode === 'demo') regenerateDemo()
  else if (!state.paused) render()
}

function metaSignature(meta) {
  return JSON.stringify([
    meta?.detected,
    meta?.activeRoute?.name,
    meta?.activeProfile?.remarks,
    meta?.tap?.enabled,
    meta?.tap?.host,
    meta?.tap?.port,
    meta?.tap?.error
  ])
}

async function refreshMeta() {
  if (state.metaRefreshing) return
  state.metaRefreshing = true
  try {
    const response = await fetch('/api/meta', { cache: 'no-store' })
    if (!response.ok) return
    const meta = await response.json()
    if (metaSignature(meta) !== metaSignature(state.meta)) renderMeta(meta)
  } catch {
    // keep the last meta; SSE continues to update connections independently
  } finally {
    state.metaRefreshing = false
  }
}

function applySnapshot(snapshot) {
  state.liveConnections = Array.isArray(snapshot?.connections) ? snapshot.connections : []
  if (!state.paused) render()
}

function connectStream() {
  if (!('EventSource' in window)) return
  try {
    const source = new EventSource('/api/stream')
    state.eventSource = source
    source.addEventListener('snapshot', (event) => {
      try {
        applySnapshot(JSON.parse(event.data))
      } catch {
        // ignore malformed events
      }
    })
    source.onerror = () => {
      // EventSource reconnects automatically
    }
  } catch {
    // ignore EventSource construction errors
  }
}

async function loadInitial() {
  const [metaResult, snapshotResult] = await Promise.allSettled([
    fetch('/api/meta', { cache: 'no-store' }).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    }),
    fetch('/api/snapshot', { cache: 'no-store' }).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    })
  ])
  if (metaResult.status === 'fulfilled') renderMeta(metaResult.value)
  else renderMeta(null)
  if (snapshotResult.status === 'fulfilled') {
    state.liveConnections = Array.isArray(snapshotResult.value?.connections) ? snapshotResult.value.connections : []
  }
  render()
  connectStream()
}

/* ─── Desktop window controls ───────────────────────────────────────────── */

function applyDesktopState(widgetState) {
  if (!widgetState) return
  const pinned = widgetState.pinned !== false
  const opacityPercent = Math.min(100, Math.max(25, Math.round(Number(widgetState.opacityPercent) || 100)))
  state.widget.pinned = pinned
  state.widget.opacityPercent = opacityPercent
  els.pin.classList.toggle('is-active', pinned)
  els.pin.setAttribute('aria-pressed', String(pinned))
  els.pin.title = pinned ? '窗口已置顶（点击取消置顶）' : '置顶窗口'
  els.pin.setAttribute('aria-label', pinned ? '取消窗口置顶' : '置顶窗口')
  const value = String(opacityPercent)
  if (els.opacity.value !== value) els.opacity.value = value
  els.opacityLabel.textContent = `${opacityPercent}%`
}

async function initDesktopControls() {
  const api = window.desktopWidget
  if (api && typeof api.getState === 'function') {
    state.widget.desktop = true
    try {
      applyDesktopState(await api.getState())
    } catch {
      applyDesktopState({ pinned: true, opacityPercent: 100 })
    }
    if (typeof api.onState === 'function') {
      api.onState((nextState) => applyDesktopState(nextState))
    }
    els.pin.addEventListener('click', async () => {
      try {
        applyDesktopState(await api.setPinned(!state.widget.pinned))
      } catch {
        flash('置顶切换失败')
      }
    })
    els.opacity.addEventListener('input', () => {
      const percent = Number(els.opacity.value)
      els.opacityLabel.textContent = `${percent}%`
      Promise.resolve(api.setOpacity(percent))
        .then((nextState) => applyDesktopState(nextState))
        .catch(() => {})
    })
    els.minimize.addEventListener('click', () => api.minimize?.())
    els.close.addEventListener('click', () => api.close?.())
    return
  }

  // Opened directly in a normal browser: controls are decorative with a hint.
  state.widget.desktop = false
  els.pin.classList.add('is-active')
  els.pin.title = '置顶功能需在桌面小窗口中运行'
  els.pin.addEventListener('click', () => flash('置顶功能需通过 npm run desktop 启动桌面小窗口'))
  els.opacity.addEventListener('input', () => {
    els.opacityLabel.textContent = `${els.opacity.value}%`
    flash('透明度调节需在桌面小窗口中生效')
  })
  els.minimize.addEventListener('click', () => flash('最小化需在桌面小窗口中生效'))
  els.close.addEventListener('click', () => flash('关闭窗口需在桌面小窗口中生效'))
}

function init() {
  state.mode = loadModePreference()
  state.demoConnections = generateDemoConnections({
    now: Date.now(),
    meta: null,
    sessionStart: state.sessionStart
  })

  chart = new TopologyChart({
    svg: els.svg,
    container: els.chart,
    onToggle: handleToggleNode,
    compact: true
  })
  cleanupPan = bindPan(els.chart)

  els.mode.addEventListener('click', toggleMode)
  els.pause.addEventListener('click', togglePause)

  render()
  initDesktopControls()
  loadInitial()

  setInterval(() => {
    if (state.mode !== 'demo' || state.paused) return
    state.demoConnections = generateDemoConnections({
      now: Date.now(),
      meta: state.meta,
      sessionStart: state.sessionStart
    })
    render()
  }, 900)

  setInterval(() => {
    refreshMeta()
  }, 4000)
}

window.addEventListener('beforeunload', () => {
  state.eventSource?.close()
  cleanupPan?.()
  chart?.destroy()
})

init()
