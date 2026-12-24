import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DOCS = path.join(ROOT, 'docs')
const BASE_URL = process.env.TOPOLOGY_URL || 'http://127.0.0.1:4173'

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean)
  return candidates.find((candidate) => fs.existsSync(candidate)) || null
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

async function waitFor(check, { timeout = 10000, interval = 100, label = 'condition' } = {}) {
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeout) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(interval)
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.nextId = 1
    this.pending = new Map()
    this.handlers = new Map()
    this.ws.addEventListener('message', (event) => {
      let message
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      if (message.id) {
        const pending = this.pending.get(message.id)
        if (!pending) return
        this.pending.delete(message.id)
        if (message.error) pending.reject(new Error(`${message.error.message || 'CDP error'} (${message.error.code})`))
        else pending.resolve(message.result)
      } else if (message.method) {
        for (const handler of this.handlers.get(message.method) || []) {
          try {
            handler(message.params)
          } catch {
            // listener errors are not protocol failures
          }
        }
      }
    })
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) {
        resolve()
        return
      }
      this.ws.addEventListener('open', () => resolve(), { once: true })
      this.ws.addEventListener('error', (event) => reject(new Error(`CDP WebSocket failed: ${event?.message || 'error'}`)), {
        once: true
      })
    })
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, [])
    this.handlers.get(method).push(handler)
    return () => {
      const list = this.handlers.get(method) || []
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    }
  }

  once(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const off = this.on(method, (params) => {
        clearTimeout(timer)
        off()
        resolve(params)
      })
      const timer = setTimeout(() => {
        off()
        reject(new Error(`Timed out waiting for CDP event ${method}`))
      }, timeout)
    })
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

async function waitForDevtools(profile) {
  const portFile = path.join(profile, 'DevToolsActivePort')
  return waitFor(
    async () => {
      if (!fs.existsSync(portFile)) return null
      const text = fs.readFileSync(portFile, 'utf8')
      const port = Number(text.split(/\r?\n/)[0])
      return Number.isInteger(port) && port > 0 ? port : null
    },
    { timeout: 12000, label: 'DevToolsActivePort' }
  )
}

async function main() {
  if (process.argv.includes('--check')) {
    console.log('检查本地页面：', BASE_URL)
  }
  const health = await fetch(`${BASE_URL}/api/health`).then((response) => response.json())
  assert(health.ok, '本地服务未运行：请先执行 npm start')
  const chrome = findChrome()
  assert(chrome, '未找到 Chrome / Edge，请设置 CHROME_PATH')

  fs.mkdirSync(DOCS, { recursive: true })
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'v2rayn-topology-ui-'))
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--no-proxy-server',
      '--disable-gpu',
      '--disable-lcd-text',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-extensions',
      '--disable-background-networking',
      '--force-device-scale-factor=1',
      '--window-size=1440,980',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank'
    ],
    { stdio: 'ignore', windowsHide: true }
  )

  let cdp = null
  const consoleErrors = []
  try {
    const port = await waitForDevtools(profile)
    const targets = await waitFor(
      async () => {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`)
        if (!response.ok) return null
        const list = await response.json()
        return list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl) || null
      },
      { timeout: 8000, label: 'page target' }
    )
    cdp = new CDP(targets.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Log.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false
    })
    cdp.on('Runtime.exceptionThrown', (params) => {
      const details = params?.exceptionDetails
      consoleErrors.push(`exception: ${details?.text || ''} ${details?.exception?.description || ''}`.trim())
    })
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') consoleErrors.push(`console.error: ${(params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ')}`)
    })
    cdp.on('Log.entryAdded', (params) => {
      if (params?.entry?.level === 'error') consoleErrors.push(`log.error: ${params.entry.text}`)
    })

    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true
      })
      if (result.exceptionDetails) {
        throw new Error(`page evaluation failed: ${result.exceptionDetails.text || ''} ${result.exceptionDetails.exception?.description || ''}`.trim())
      }
      return result.result.value
    }

    const navigate = async (url) => {
      const loaded = cdp.once('Page.loadEventFired', 12000)
      await cdp.send('Page.navigate', { url })
      await loaded
    }

    const waitPageReady = async ({ requireNodes = true } = {}) => {
      await waitFor(
        async () => {
          const metaReady = await evaluate("document.querySelector('#meta-core')?.textContent.trim() !== '—'")
          if (!metaReady) return false
          if (!requireNodes) return true
          return evaluate("document.querySelectorAll('#topology-svg .node').length > 0")
        },
        { timeout: 10000, label: requireNodes ? 'topology + meta ready' : 'meta ready' }
      )
      await sleep(350)
    }

    const state = () =>
      evaluate(`(() => {
        const nodes = [...document.querySelectorAll('#topology-svg .node')];
        const titles = nodes.map((g) => (g.querySelector('title')?.textContent || '').split('\\n')[0]);
        return {
          nodeCount: nodes.length,
          titles,
          stats: document.querySelector('#topology-stats').textContent,
          sourceLabel: document.querySelector('#source-label').textContent,
          sourceClass: document.querySelector('#source-badge').className,
          pauseTitle: document.querySelector('#pause-btn').title,
          pauseClass: document.querySelector('#pause-btn').className,
          emptyHidden: document.querySelector('#empty-state').hidden,
          chartHidden: document.querySelector('#chart-scroll').hidden,
          theme: document.documentElement.dataset.theme,
          modeLiveActive: document.querySelector('.mode-btn[data-mode="live"]').classList.contains('is-active'),
          modeDemoActive: document.querySelector('.mode-btn[data-mode="demo"]').classList.contains('is-active'),
          proxyPillHidden: document.querySelector('#proxy-toggle')?.classList.contains('is-hidden'),
          proxyPillActive: document.querySelector('#proxy-toggle')?.classList.contains('is-active'),
          proxyPillLabel: document.querySelector('#proxy-toggle-label')?.textContent || ''
        };
      })()`)

    const clickNode = (name) =>
      evaluate(`(() => {
        const nodes = [...document.querySelectorAll('#topology-svg .node')];
        const target = nodes.find((g) => (g.querySelector('title')?.textContent || '').split('\\n')[0] === ${JSON.stringify(name)});
        if (!target) return false;
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        return true;
      })()`)

    const screenshot = async (fileName) => {
      const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
      const file = path.join(DOCS, fileName)
      fs.writeFileSync(file, Buffer.from(result.data, 'base64'))
      return file
    }

    // ── 1. Demo mode initial render + dark preview ─────────────────────────
    await navigate(`${BASE_URL}/?mode=demo&theme=dark`)
    await waitPageReady()
    let view = await state()
    assert(view.theme === 'dark', `主题应为 dark，实际 ${view.theme}`)
    assert(view.modeDemoActive && !view.modeLiveActive, '演示按钮应处于激活状态')
    assert(view.sourceLabel === '演示数据', `演示徽标异常：${view.sourceLabel}`)
    assert(!view.chartHidden && view.emptyHidden, '图表应显示且空状态隐藏')
    if (health.systemProxy?.active) {
      assert(
        !view.proxyPillHidden && view.proxyPillActive && view.proxyPillLabel.includes('已接管'),
        `系统代理接管状态未反映到顶栏：hidden=${view.proxyPillHidden} active=${view.proxyPillActive} label=${view.proxyPillLabel}`
      )
    }
    const initialProxyPill = {
      expectedActive: Boolean(health.systemProxy?.active),
      hidden: view.proxyPillHidden,
      active: view.proxyPillActive,
      label: view.proxyPillLabel
    }
    assert(view.nodeCount === 24, `初始节点数应为 24（1 路由方案 + 3 出口 + 10 规则 + 10 域名），实际 ${view.nodeCount}`)
    assert(/10 域名/.test(view.stats) && /10 规则/.test(view.stats) && /1 路由方案/.test(view.stats) && /3 出口/.test(view.stats), `统计信息异常：${view.stats}`)
    assert(!/客户端|来源端口|来源 IP/.test(view.stats), '统计信息不应再包含客户端/来源 IP/来源端口')
    for (const expected of [
      'Google: geosite:google',
      'telegram域名: geosite:telegram',
      'cloudflare域名: geosite:cloudflare',
      '漏网之鱼: tcp,udp',
      '绕过中国域名: geosite:cn',
      '微软: geosite:microsoft',
      '绕过中国公共DNS域名: domain:alidns.com 等 5 项',
      '绕过局域网域名: geosite:private',
      '我的域名: domain:240713.xyz 等 7 项',
      '广告与遥测: geosite:category-ads-all 等 4 项'
    ]) {
      assert(view.titles.includes(expected), `初始拓扑缺少规则节点：${expected}`)
    }
    for (const expected of [
      'www.google.com',
      'web.telegram.org',
      'speed.cloudflare.com',
      'github.com',
      'www.baidu.com',
      'www.microsoft.com',
      'www.alidns.com',
      'router.local',
      'ljycn.dpdns.org',
      'doubleclick.net'
    ]) {
      assert(view.titles.includes(expected), `初始拓扑缺少访问域名节点：${expected}`)
    }
    const googleDomainTitle = await evaluate(`(() => {
      const nodes = [...document.querySelectorAll('#topology-svg .node')];
      const node = nodes.find((item) => (item.querySelector('title')?.textContent || '').split('\\n')[0] === 'www.google.com');
      return node?.querySelector('title')?.textContent || '';
    })()`)
    assert(googleDomainTitle.includes('2 connections'), `www.google.com 应聚合 2 条连接，实际提示：${googleDomainTitle}`)
    const legendText = await evaluate("document.querySelector('.legend').textContent.replace(/\\s+/g, ' ').trim()")
    assert(legendText.includes('访问域名') && !legendText.includes('来源 IP') && !legendText.includes('来源端口'), `图例应只保留访问域名：${legendText}`)
    const previewDark = await screenshot('preview-dark.png')

    // ── 2. Collapse and re-expand a rule to show/hide its visited domain ───
    assert(await clickNode('Google: geosite:google'), '未找到 Google 规则节点')
    await sleep(160)
    view = await state()
    assert(view.nodeCount === 23, `折叠 Google 规则后应有 23 个节点，实际 ${view.nodeCount}`)
    assert(!view.titles.includes('www.google.com'), '折叠规则后应隐藏该规则下的访问域名')
    assert(view.titles.includes('www.baidu.com'), '折叠单个规则不应隐藏其他规则的域名')
    assert(await clickNode('Google: geosite:google'), '未找到折叠后的 Google 规则节点')
    await sleep(160)
    view = await state()
    assert(view.nodeCount === 24, `重新展开 Google 规则后应恢复 24 个节点，实际 ${view.nodeCount}`)
    assert(view.titles.includes('www.google.com'), '重新展开规则后应再次显示访问域名')

    // ── 3. Pause freezes, resume continues ────────────────────────────────
    await evaluate("document.getElementById('pause-btn').click()")
    await sleep(180)
    view = await state()
    assert(view.pauseTitle.includes('恢复'), `暂停后按钮标题异常：${view.pauseTitle}`)
    assert(view.pauseClass.includes('is-paused'), '暂停后按钮应带 is-paused 类')
    assert(view.sourceLabel.includes('已暂停'), `暂停后来源徽标应显示已暂停：${view.sourceLabel}`)
    const frozenA = view.stats
    await sleep(1250)
    view = await state()
    assert(view.stats === frozenA, '暂停后流量统计不应变化')

    await evaluate("document.getElementById('pause-btn').click()")
    await sleep(180)
    view = await state()
    assert(view.pauseTitle.includes('暂停') && !view.pauseClass.includes('is-paused'), '恢复后按钮状态异常')
    let resumed = false
    let previous = view.stats
    for (let attempt = 0; attempt < 4 && !resumed; attempt++) {
      await sleep(1050)
      view = await state()
      if (view.stats !== previous) resumed = true
    }
    assert(resumed, '恢复后演示流量应继续变化')

    // ── 4. Collapse and re-expand routing scheme ───────────────────────────
    const routeName = await evaluate("document.querySelector('#meta-route').textContent")
    assert(routeName && routeName !== '—', '路由方案名称为空')
    assert(await clickNode(routeName), `未找到路由方案节点 ${routeName}`)
    await sleep(160)
    view = await state()
    assert(view.nodeCount === 1, `折叠路由方案后应只剩 1 个顶层节点，实际 ${view.nodeCount}`)
    assert(await clickNode(routeName), '无法再次点击折叠后的路由方案')
    await sleep(160)
    view = await state()
    assert(view.nodeCount === 24, `重新展开路由方案后应恢复 24 个节点（保持子节点展开状态），实际 ${view.nodeCount}`)

    // ── 5. Light theme preview (fresh reload) ─────────────────────────────
    await navigate(`${BASE_URL}/?mode=demo&theme=light`)
    await waitPageReady()
    view = await state()
    assert(view.theme === 'light', `主题应为 light，实际 ${view.theme}`)
    assert(view.nodeCount === 24, `浅色主题初始节点数应为 24，实际 ${view.nodeCount}`)
    const previewLight = await screenshot('preview-light.png')

    // ── 6. Live mode empty state (no tap traffic required) ─────────────────
    await navigate(`${BASE_URL}/?mode=live&theme=dark`)
    await waitPageReady({ requireNodes: false })
    const liveView = await evaluate(`(() => ({
      emptyHidden: document.querySelector('#empty-state').hidden,
      chartHidden: document.querySelector('#chart-scroll').hidden,
      emptyText: document.querySelector('#empty-text').textContent,
      emptySub: document.querySelector('#empty-sub').textContent,
      sourceLabel: document.querySelector('#source-label').textContent,
      stats: document.querySelector('#topology-stats').textContent,
      tap: document.querySelector('#meta-tap').textContent,
      sourceClass: document.querySelector('#source-badge').className,
      nodeCount: document.querySelectorAll('#topology-svg .node').length
    }))()`)
    if (!liveView.chartHidden) {
      assert(liveView.nodeCount > 0, '实时模式显示图表时应有拓扑节点')
    } else {
      assert(liveView.emptySub.length > 0, '实时空状态应展示采集代理指引')
    }

    // ── 7. Optional UI stop test (set TOPOLOGY_UI_TEST_STOP=1) ─────────────
    let stopUiCheck = null
    if (process.env.TOPOLOGY_UI_TEST_STOP === '1') {
      await navigate(`${BASE_URL}/?mode=demo&theme=dark`)
      await waitPageReady()
      await evaluate("document.getElementById('stop-service-btn').click()")
      await sleep(160)
      const armed = await evaluate(`(() => ({
        armed: document.getElementById('stop-service-btn').classList.contains('is-armed'),
        label: document.getElementById('stop-service-label').textContent
      }))()`)
      assert(armed.armed && armed.label.includes('确认停止'), `停止按钮未进入二次确认状态：${JSON.stringify(armed)}`)
      await evaluate("document.getElementById('stop-service-btn').click()")
      await waitFor(async () => evaluate("!document.getElementById('stopped-overlay').hidden"), {
        timeout: 6000,
        label: 'stopped overlay'
      })
      const stoppedMessage = await evaluate("document.getElementById('stopped-message').textContent")
      let healthDown = false
      for (let attempt = 0; attempt < 40 && !healthDown; attempt++) {
        await sleep(250)
        try {
          const response = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(700) })
          if (!response.ok) healthDown = true
        } catch {
          healthDown = true
        }
      }
      assert(healthDown, '停止服务后 /api/health 应不可用')
      let proxyRestored = null
      if (health.systemProxy?.supported) {
        const { readSystemProxy } = await import('../server/systemProxy.mjs')
        const expected = health.systemProxy.original?.proxyServer || health.systemProxy.current?.proxyServer
        proxyRestored = false
        for (let attempt = 0; attempt < 20 && !proxyRestored; attempt++) {
          await sleep(200)
          try {
            const current = readSystemProxy()
            proxyRestored = current.proxyServer === expected
          } catch {
            proxyRestored = false
          }
        }
        assert(proxyRestored, `停止服务后系统代理应恢复为 ${expected}`)
      }
      stopUiCheck = {
        armedBeforeConfirm: armed.armed,
        overlayVisible: true,
        message: stoppedMessage,
        healthDown,
        proxyRestored
      }
    }

    // Filter out expected 404s for optional favicon etc.; none should remain.
    const significantErrors = consoleErrors.filter(
      (line) => !/favicon|DevTools|Autofill|net::ERR_|Failed to load resource|EventSource/i.test(line)
    )
    assert(significantErrors.length === 0, `页面存在脚本错误：${significantErrors.join(' | ')}`)

    const result = {
      ok: true,
      checkedAt: new Date().toISOString(),
      initialNodeCount: 24,
      ruleCollapsedNodeCount: 23,
      ruleRestoredNodeCount: 24,
      collapsedGroupNodeCount: 1,
      restoredNodeCount: 24,
      pausedStable: true,
      resumedChanged: true,
      lightThemeOk: true,
      initialProxyPill,
      ...(stopUiCheck ? { stopUiCheck } : {}),
      consoleErrors: significantErrors,
      liveView: {
        emptyVisible: !liveView.emptyHidden,
        liveConnectionsVisible: !liveView.chartHidden,
        nodeCount: liveView.nodeCount,
        emptyText: liveView.emptyText,
        emptySub: liveView.emptySub,
        tap: liveView.tap,
        stats: liveView.stats,
        sourceLabel: liveView.sourceLabel
      },
      screenshots: [previewDark, previewLight]
    }
    fs.writeFileSync(path.join(DOCS, 'ui-check.json'), `${JSON.stringify(result, null, 2)}\n`)
    console.log(JSON.stringify(result, null, 2))
  } finally {
    cdp?.close()
    if (child.pid) {
      try {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      } catch {
        // ignore
      }
    }
    await sleep(300)
    try {
      fs.rmSync(profile, { recursive: true, force: true })
    } catch {
      // Chrome may keep a lock briefly; temp profile can be cleaned up later.
    }
  }
}

main().catch((error) => {
  console.error(`ui-check 失败：${error.message}`)
  process.exitCode = 1
})
