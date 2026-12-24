import { buildHierarchy, calcTraffic, computeStats, toggleCollapsedSet } from './topology-core.js'
import { TopologyChart, bindPan } from './topology.js'
import { generateDemoConnections } from './demo.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)

const els = {
  modeButtons: [...document.querySelectorAll('.mode-btn')],
  themeToggle: $('theme-toggle'),
  themeIcon: $('theme-toggle')?.querySelector('.icon'),
  proxyToggle: $('proxy-toggle'),
  proxyLabel: $('proxy-toggle-label'),
  stopBtn: $('stop-service-btn'),
  stopLabel: $('stop-service-label'),
  stoppedOverlay: $('stopped-overlay'),
  stoppedMessage: $('stopped-message'),
  stats: $('topology-stats'),
  pauseBtn: $('pause-btn'),
  pauseIcon: $('pause-icon'),
  emptyState: $('empty-state'),
  emptyText: $('empty-text'),
  emptySub: $('empty-sub'),
  chartScroll: $('chart-scroll'),
  svg: $('topology-svg'),
  sourceBadge: $('source-badge'),
  sourceLabel: $('source-label'),
  captureInfo: $('capture-info'),
  metaNode: $('meta-node'),
  metaNodeSub: $('meta-node-sub'),
  metaRoute: $('meta-route'),
  metaRouteSub: $('meta-route-sub'),
  metaCore: $('meta-core'),
  metaCoreSub: $('meta-core-sub'),
  metaTap: $('meta-tap'),
  metaTapSub: $('meta-tap-sub'),
  copyTap: $('copy-tap'),
  copyIcon: $('copy-icon'),
  toast: $('toast')
}

const state = {
  meta: null,
  liveConnections: [],
  demoConnections: [],
  mode: 'demo',
  autoMode: true,
  paused: false,
  frozenConnections: null,
  collapsedNodes: new Set(),
  theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  demoSessionStart: Date.now(),
  eventSource: null,
  toastTimer: null,
  copyTimer: null,
  metaRefreshing: false,
  proxyBusy: false,
  stopArmed: false,
  stopTimer: null,
  stopBusy: false,
  stopped: false
}

let chart = null
let cleanupPan = null

/* ─── Theme ─────────────────────────────────────────────────────────────── */

function applyTheme(theme, persist = true) {
  state.theme = theme === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.theme = state.theme
  if (persist && !params.has('theme')) {
    try {
      localStorage.setItem('v2rayn-topology-theme', state.theme)
    } catch {
      // ignore private-mode storage failures
    }
  }
  if (els.themeIcon) {
    els.themeIcon.classList.toggle('icon-sunny', state.theme === 'dark')
    els.themeIcon.classList.toggle('icon-moon', state.theme === 'light')
  }
  if (els.themeToggle) {
    const nextLabel = state.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'
    els.themeToggle.title = nextLabel
    els.themeToggle.setAttribute('aria-label', nextLabel)
  }
  if (chart) render()
}

/* ─── Mode, pause, demo ticker ──────────────────────────────────────────── */

function saveMode(mode) {
  try {
    localStorage.setItem('v2rayn-topology-mode', mode)
  } catch {
    // ignore
  }
}

function setMode(mode, { manual = false } = {}) {
  const next = mode === 'live' ? 'live' : 'demo'
  if (state.mode === next) {
    if (manual) {
      state.autoMode = false
      saveMode(next)
    }
    return
  }
  state.mode = next
  if (manual) {
    state.autoMode = false
    saveMode(next)
  }
  if (state.paused) {
    state.paused = false
    state.frozenConnections = null
  }
  state.collapsedNodes.clear()
  if (next === 'demo') regenerateDemo()
  render()
}

function regenerateDemo() {
  state.demoConnections = generateDemoConnections({
    now: Date.now(),
    meta: state.meta,
    sessionStart: state.demoSessionStart
  })
  if (state.mode === 'demo' && !state.paused) render()
}

function togglePause() {
  if (!state.paused) {
    const current = currentConnections()
    state.frozenConnections = current
    state.paused = true
  } else {
    state.paused = false
    state.frozenConnections = null
  }
  render()
}

function currentConnections() {
  if (state.paused && state.frozenConnections) return state.frozenConnections
  return state.mode === 'live' ? state.liveConnections : state.demoConnections
}

/* ─── Rendering ─────────────────────────────────────────────────────────── */

function updatePauseButton() {
  if (!els.pauseBtn) return
  els.pauseBtn.classList.toggle('is-paused', state.paused)
  const label = state.paused ? '恢复刷新' : '暂停刷新'
  els.pauseBtn.title = label
  els.pauseBtn.setAttribute('aria-label', label)
  els.pauseIcon.classList.toggle('icon-play', state.paused)
  els.pauseIcon.classList.toggle('icon-pause', !state.paused)
}

function renderStats(stats) {
  els.stats.innerHTML = [
    `<span>${stats.domainCount} 域名</span>`,
    '<span class="stat-sep">·</span>',
    `<span>${stats.ruleCount} 规则</span>`,
    '<span class="stat-sep">·</span>',
    `<span>${stats.groupCount} 路由方案</span>`,
    '<span class="stat-sep">·</span>',
    `<span>${stats.proxyCount} 出口</span>`,
    '<span class="stat-sep">·</span>',
    `<span>${calcTraffic(stats.totalTraffic)}</span>`
  ].join('')
}

function tapLabel(tap) {
  return `${tap.host}:${tap.port}`
}

function renderEmptyState() {
  const meta = state.meta
  const live = state.mode === 'live'
  els.emptyText.textContent = '等待连接数据...'
  if (!live) {
    els.emptySub.textContent = '演示数据暂时不可用。'
    return
  }
  if (!meta) {
    els.emptySub.textContent = '正在读取 v2rayN 配置与采集状态...'
    return
  }
  if (!meta.detected) {
    els.emptySub.textContent = `${meta.error || '未检测到 v2rayN'}；可通过 --v2rayn-dir 指定 v2rayN 目录后重新启动。`
    return
  }
  const tap = meta.tap
  if (tap?.enabled) {
    els.emptySub.textContent = meta.systemProxy?.active
      ? `系统代理已接管到 ${tapLabel(tap)}，打开或刷新任意网页就会产生实时连接；如果已有应用单独设置了代理，也请指向 ${tapLabel(tap)}。`
      : `将应用代理指向 ${tapLabel(tap)}（HTTP / SOCKS5），或点击顶部「接管系统代理」，真实请求会实时出现在这里；v2rayN 原有入站 ${meta.inbound?.listen || '127.0.0.1'}:${meta.inbound?.port || 10808} 保持不变。`
  } else {
    els.emptySub.textContent = `采集代理未启动：${meta.tap?.error || '请检查端口占用后重新启动'}。`
  }
}

function renderFooter(connections) {
  const tap = state.meta?.tap
  let badgeClass = 'is-demo'
  let badgeLabel = '演示数据'
  let info = ''
  if (state.mode === 'demo') {
    badgeClass = 'is-demo'
    badgeLabel = state.paused ? '演示数据 · 已暂停' : '演示数据'
    info = '使用当前 v2rayN 配置名称生成的示例流量，不会经过真实代理。'
  } else if (state.paused) {
    badgeClass = 'is-live'
    badgeLabel = '实时数据 · 已暂停'
    info = `当前视图已冻结，点击播放恢复实时刷新（已捕获 ${connections.length} 条活动连接）。`
  } else if (tap?.enabled) {
    badgeClass = 'is-live'
    badgeLabel = '实时监控中'
    info = `采集代理 ${tapLabel(tap)} → v2rayN ${tap.upstreamHost}:${tap.upstreamPort} · 当前 ${connections.length} 条活动连接${state.meta?.systemProxy?.active ? ' · 系统代理已接管' : ''}。`
  } else {
    badgeClass = 'is-idle'
    badgeLabel = '实时 · 采集未启动'
    info = state.meta?.tap?.error ? `采集代理错误：${state.meta.tap.error}` : '正在等待采集代理...'
  }
  els.sourceBadge.className = `source-badge ${badgeClass}`
  els.sourceLabel.textContent = badgeLabel
  els.captureInfo.textContent = info
}

function renderSystemProxy(meta) {
  if (!els.proxyToggle) return
  const proxy = meta?.systemProxy
  const visible = Boolean(proxy?.supported && (proxy.active || proxy.canTakeover))
  els.proxyToggle.classList.toggle('is-hidden', !visible)
  if (!visible) return
  els.proxyToggle.classList.toggle('is-active', Boolean(proxy.active))
  els.proxyToggle.setAttribute('aria-pressed', String(Boolean(proxy.active)))
  els.proxyLabel.textContent = proxy.active ? '系统代理已接管' : '接管系统代理'
  if (proxy.active) {
    const original = proxy.original?.proxyServer || '原设置'
    els.proxyToggle.title = `当前系统代理 ${proxy.appliedProxyServer}，点击恢复为 ${original}`
  } else {
    els.proxyToggle.title = `将系统代理 ${proxy.current?.proxyServer || ''} 切换为 ${proxy.tap?.host}:${proxy.tap?.port}，让浏览器流量直接进入实时拓扑`
  }
}

function renderMeta(meta) {
  if (!meta) return
  state.meta = meta
  renderSystemProxy(meta)
  const detected = Boolean(meta.detected)
  if (!detected) {
    const reason = meta.error || '未检测到 v2rayN 安装目录'
    els.metaNode.textContent = '未检测到 v2rayN'
    els.metaNode.title = reason
    els.metaNodeSub.textContent = '可用 --v2rayn-dir 指定安装目录'
    els.metaRoute.textContent = '—'
    els.metaRouteSub.textContent = reason
    els.metaCore.textContent = '—'
    els.metaCoreSub.textContent = '—'
  } else {
    const profile = meta.activeProfile || {}
    const proxyOutbound = (meta.outbounds || []).find((item) => item.tag === meta.proxyTag)
    const nodeName = profile.remarks || proxyOutbound?.label || 'v2rayN'
    els.metaNode.textContent = nodeName
    els.metaNode.title = nodeName
    const nodeParts = []
    if (proxyOutbound?.protocol) nodeParts.push(String(proxyOutbound.protocol).toUpperCase())
    if (profile.network) nodeParts.push(String(profile.network).toUpperCase())
    if (profile.security) nodeParts.push(String(profile.security).toUpperCase())
    if (nodeParts.length === 0 && profile.address) nodeParts.push(`${profile.address}${profile.port ? `:${profile.port}` : ''}`)
    els.metaNodeSub.textContent = nodeParts.join(' · ') || '—'
    els.metaNodeSub.title = els.metaNodeSub.textContent

    const route = meta.activeRoute || {}
    els.metaRoute.textContent = route.name || '—'
    els.metaRoute.title = route.name || ''
    const routeParts = []
    if (route.enabledRuleCount !== undefined) routeParts.push(`${route.enabledRuleCount} 条启用规则`)
    if (route.domainStrategy) routeParts.push(`域名策略 ${route.domainStrategy}`)
    els.metaRouteSub.textContent = routeParts.join(' · ') || '—'
    els.metaRouteSub.title = els.metaRouteSub.textContent

    const core = meta.core || {}
    els.metaCore.textContent = `${core.name || 'Xray'}${core.version ? ` ${core.version}` : ''}`
    els.metaCore.title = els.metaCore.textContent
    const inbound = meta.inbound || {}
    els.metaCoreSub.textContent = `${inbound.protocol || 'mixed'} 入站 · ${inbound.listen || '127.0.0.1'}:${inbound.port || 10808}`
    els.metaCoreSub.title = els.metaCoreSub.textContent
  }

  const tap = meta.tap || {}
  if (tap.enabled) {
    els.metaTap.textContent = tapLabel(tap)
    els.metaTap.title = `HTTP / SOCKS5 采集代理 ${tapLabel(tap)} → ${tap.upstreamHost}:${tap.upstreamPort}`
    els.metaTapSub.textContent = `→ ${tap.upstreamHost}:${tap.upstreamPort} · HTTP / SOCKS5`
    els.metaTapSub.title = els.metaTapSub.textContent
    els.copyTap.classList.remove('is-hidden')
    els.copyTap.disabled = false
  } else {
    els.metaTap.textContent = '未启用'
    els.metaTap.title = tap.error || '采集代理未启动'
    els.metaTapSub.textContent = tap.error || '采集代理未启动，仅可查看演示模式'
    els.metaTapSub.title = els.metaTapSub.textContent
    els.copyTap.classList.add('is-hidden')
    els.copyTap.disabled = true
  }
  if (state.mode === 'demo') regenerateDemo()
  else render()
}

function render() {
  updatePauseButton()
  for (const button of els.modeButtons) {
    const active = button.dataset.mode === state.mode
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-pressed', String(active))
  }

  const connections = currentConnections()
  renderStats(computeStats(connections))
  renderFooter(connections)

  if (connections.length === 0) {
    els.emptyState.hidden = false
    els.chartScroll.hidden = true
    renderEmptyState()
    chart.setData(
      { id: 'root', name: 'Connections', type: 'root', connections: 0, traffic: 0, children: [] },
      new Set(),
      state.theme
    )
    return
  }

  els.emptyState.hidden = true
  els.chartScroll.hidden = false
  const hierarchyData = buildHierarchy(connections, state.collapsedNodes)
  chart.setData(hierarchyData, state.collapsedNodes, state.theme)
}

/* ─── Data sources ──────────────────────────────────────────────────────── */

function applySnapshot(snapshot, { initial = false } = {}) {
  state.liveConnections = Array.isArray(snapshot?.connections) ? snapshot.connections : []
  if (
    state.meta &&
    snapshot?.meta &&
    (snapshot.meta.nodeName !== state.meta.activeProfile?.remarks ||
      snapshot.meta.routeName !== state.meta.activeRoute?.name)
  ) {
    refreshMeta()
  }
  if (state.autoMode) {
    if (state.liveConnections.length > 0 && !state.paused && state.mode !== 'live') {
      state.autoMode = false
      state.mode = 'live'
      state.collapsedNodes.clear()
      if (!initial) showToast('检测到实时流量，已自动切换到实时拓扑')
      render()
      return
    }
    if (initial && state.liveConnections.length === 0) {
      state.mode = 'demo'
    }
  }
  if (!state.paused) render()
}

function metaSignature(meta) {
  return JSON.stringify([
    meta?.detected,
    meta?.activeProfile?.remarks,
    meta?.activeProfile?.network,
    meta?.activeProfile?.security,
    meta?.activeRoute?.name,
    meta?.activeRoute?.enabledRuleCount,
    meta?.core?.version,
    meta?.tap?.enabled,
    meta?.tap?.host,
    meta?.tap?.port,
    meta?.tap?.error,
    meta?.systemProxy?.supported,
    meta?.systemProxy?.active,
    meta?.systemProxy?.canTakeover,
    meta?.systemProxy?.current?.proxyServer,
    meta?.systemProxy?.appliedProxyServer,
    meta?.systemProxy?.original?.proxyServer,
    meta?.systemProxy?.message,
    meta?.systemProxy?.error
  ])
}

async function refreshMeta() {
  if (state.stopped) return
  if (state.metaRefreshing) return
  state.metaRefreshing = true
  try {
    const response = await fetch('/api/meta', { cache: 'no-store' })
    if (!response.ok) return
    const meta = await response.json()
    if (metaSignature(meta) !== metaSignature(state.meta)) renderMeta(meta)
  } catch {
    // keep the previous metadata; SSE will keep the topology updated independently
  } finally {
    state.metaRefreshing = false
  }
}

function connectStream() {
  if (!('EventSource' in window)) return
  try {
    const source = new EventSource('/api/stream')
    state.eventSource = source
    let first = true
    source.addEventListener('snapshot', (event) => {
      try {
        const snapshot = JSON.parse(event.data)
        applySnapshot(snapshot, { initial: first })
        first = false
      } catch {
        // ignore malformed event
      }
    })
    source.onerror = () => {
      // EventSource reconnects automatically; the UI keeps the last snapshot.
    }
  } catch {
    // ignore EventSource construction errors (e.g. file:// pages)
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
  if (metaResult.status === 'fulfilled') {
    renderMeta(metaResult.value)
  } else {
    renderMeta({
      ok: false,
      detected: false,
      error: '无法连接到本地服务（请通过 npm start 提供的地址访问）',
      tap: { enabled: false, error: '本地服务未响应' }
    })
  }
  if (snapshotResult.status === 'fulfilled') {
    applySnapshot(snapshotResult.value, { initial: true })
  }
  connectStream()
}

/* ─── Toast + clipboard + interactions ──────────────────────────────────── */

function showToast(message, duration = 2200) {
  if (!els.toast) return
  els.toast.textContent = message
  els.toast.classList.add('show')
  clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => {
    els.toast.classList.remove('show')
  }, duration)
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall back to a temporary textarea below
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function handleToggleNode(nodeId, isCollapsed) {
  state.collapsedNodes = toggleCollapsedSet(state.collapsedNodes, nodeId, isCollapsed)
  render()
}

function disarmStopButton() {
  state.stopArmed = false
  clearTimeout(state.stopTimer)
  if (els.stopBtn) {
    els.stopBtn.classList.remove('is-armed')
    els.stopBtn.title = '停止服务并恢复系统代理'
    els.stopBtn.setAttribute('aria-label', '停止服务并恢复系统代理')
  }
  if (els.stopLabel) els.stopLabel.textContent = ''
}

async function handleStopButton() {
  if (state.stopBusy || state.stopped) return
  if (!state.stopArmed) {
    state.stopArmed = true
    els.stopBtn?.classList.add('is-armed')
    if (els.stopLabel) els.stopLabel.textContent = '确认停止'
    if (els.stopBtn) {
      els.stopBtn.title = '再次点击确认停止服务并恢复系统代理'
      els.stopBtn.setAttribute('aria-label', '再次点击确认停止服务')
    }
    showToast('再次点击电源按钮确认停止服务（系统代理将恢复）', 3200)
    clearTimeout(state.stopTimer)
    state.stopTimer = setTimeout(disarmStopButton, 3500)
    return
  }

  clearTimeout(state.stopTimer)
  state.stopBusy = true
  state.stopArmed = false
  if (els.stopBtn) {
    els.stopBtn.classList.remove('is-armed')
    els.stopBtn.classList.add('is-busy')
  }
  if (els.stopLabel) els.stopLabel.textContent = '停止中…'
  try {
    const response = await fetch('/api/shutdown', { method: 'POST' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    await response.json().catch(() => null)
    state.stopped = true
    state.eventSource?.close()
    state.eventSource = null
    if (els.stoppedOverlay) els.stoppedOverlay.hidden = false
    if (els.stoppedMessage) els.stoppedMessage.textContent = '正在停止服务并恢复系统代理，释放页面与采集端口…'
    setTimeout(() => {
      if (els.stoppedMessage) {
        els.stoppedMessage.textContent = '服务已停止；系统代理已恢复为原设置，采集端口与页面端口已释放。'
      }
    }, 900)
  } catch {
    state.stopBusy = false
    els.stopBtn?.classList.remove('is-busy')
    disarmStopButton()
    showToast('停止服务失败：请确认服务是否仍在运行', 3200)
  }
}

async function toggleSystemProxy() {
  if (state.proxyBusy) return
  const proxy = state.meta?.systemProxy
  if (!proxy?.supported) return
  state.proxyBusy = true
  els.proxyToggle?.classList.add('is-busy')
  try {
    const action = proxy.active ? 'release' : 'takeover'
    const response = await fetch(`/api/system-proxy/${action}`, { method: 'POST' })
    const data = await response.json().catch(() => ({ ok: false, error: '服务返回了无法解析的数据' }))
    if (data.status && state.meta) state.meta = { ...state.meta, systemProxy: data.status }
    if (data.ok) {
      showToast(
        action === 'takeover'
          ? data.message || '已接管系统代理，刷新网页即可产生实时流量'
          : data.message || '已恢复系统代理'
      )
    } else {
      showToast(data.error || '系统代理切换失败', 3600)
    }
    renderSystemProxy(state.meta)
    if (chart) render()
    refreshMeta()
  } catch {
    showToast('无法连接到本地服务，系统代理未更改', 3200)
  } finally {
    state.proxyBusy = false
    els.proxyToggle?.classList.remove('is-busy')
  }
}

function bindEvents() {
  for (const button of els.modeButtons) {
    button.addEventListener('click', () => setMode(button.dataset.mode, { manual: true }))
  }
  els.themeToggle?.addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'))
  els.pauseBtn?.addEventListener('click', togglePause)
  els.proxyToggle?.addEventListener('click', toggleSystemProxy)
  els.stopBtn?.addEventListener('click', handleStopButton)
  els.copyTap?.addEventListener('click', async () => {
    const tap = state.meta?.tap
    if (!tap?.enabled) return
    const text = tapLabel(tap)
    const ok = await copyText(text)
    if (!ok) {
      showToast('复制失败，请手动复制地址')
      return
    }
    els.copyIcon.classList.remove('icon-copy')
    els.copyIcon.classList.add('icon-check')
    els.copyTap.classList.add('is-copied')
    clearTimeout(state.copyTimer)
    state.copyTimer = setTimeout(() => {
      els.copyIcon.classList.add('icon-copy')
      els.copyIcon.classList.remove('icon-check')
      els.copyTap.classList.remove('is-copied')
    }, 1600)
    showToast(`已复制采集代理地址 ${text}`)
  })
}

/* ─── Init ──────────────────────────────────────────────────────────────── */

function init() {
  const queryMode = params.get('mode')
  let savedMode = null
  try {
    savedMode = localStorage.getItem('v2rayn-topology-mode')
  } catch {
    savedMode = null
  }
  if (queryMode === 'live' || queryMode === 'demo') {
    state.mode = queryMode
    state.autoMode = false
  } else if (savedMode === 'live' || savedMode === 'demo') {
    state.mode = savedMode
    state.autoMode = false
  } else {
    state.mode = 'demo'
    state.autoMode = true
  }

  state.demoConnections = generateDemoConnections({
    now: Date.now(),
    meta: null,
    sessionStart: state.demoSessionStart
  })

  chart = new TopologyChart({
    svg: els.svg,
    container: els.chartScroll,
    onToggle: handleToggleNode
  })
  cleanupPan = bindPan(els.chartScroll)
  bindEvents()
  applyTheme(state.theme, false)
  render()

  setInterval(() => {
    if (state.stopped) return
    if (state.mode !== 'demo') return
    state.demoConnections = generateDemoConnections({
      now: Date.now(),
      meta: state.meta,
      sessionStart: state.demoSessionStart
    })
    if (!state.paused) render()
  }, 900)

  setInterval(() => {
    refreshMeta()
  }, 3000)

  loadInitial()
}

window.addEventListener('beforeunload', () => {
  state.eventSource?.close()
  cleanupPan?.()
  chart?.destroy()
})

init()
