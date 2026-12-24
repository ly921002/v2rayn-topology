import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DOCS = path.join(ROOT, 'docs')
const BASE_URL = process.env.TOPOLOGY_URL || 'http://127.0.0.1:4173'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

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
        if (message.error) pending.reject(new Error(message.error.message || 'CDP error'))
        else pending.resolve(message.result)
      } else if (message.method) {
        for (const handler of this.handlers.get(message.method) || []) handler(message.params)
      }
    })
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolve()
      this.ws.addEventListener('open', () => resolve(), { once: true })
      this.ws.addEventListener('error', () => reject(new Error('CDP WebSocket failed')), { once: true })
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
  }

  once(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const handler = (params) => {
        clearTimeout(timer)
        resolve(params)
      }
      this.on(method, handler)
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeout)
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

async function main() {
  const health = await fetch(`${BASE_URL}/api/health`).then((response) => response.json())
  assert(health.ok, '本地服务未运行')
  assert(health.tap?.enabled, '采集代理未启动')
  assert(health.systemProxy?.supported, '当前平台不支持系统代理验证')
  assert(health.systemProxy?.active, '系统代理未接管：请先正常启动 npm start（默认会自动接管），或点击页面顶栏的「接管系统代理」')
  const chrome = findChrome()
  assert(chrome, '未找到 Chrome / Edge，请设置 CHROME_PATH')

  fs.mkdirSync(DOCS, { recursive: true })
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'v2rayn-topology-live-'))
  // Deliberately do NOT pass --no-proxy-server: this run verifies the real
  // Windows system proxy path that a normal browser uses.
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-lcd-text',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-extensions',
      '--force-device-scale-factor=1',
      '--window-size=1440,1000',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank'
    ],
    { stdio: 'ignore', windowsHide: true }
  )

  let cdp = null
  let abortExpression = 'try { window.__lpAbort && window.__lpAbort.abort() } catch (e) {}'
  const consoleErrors = []
  try {
    const port = await waitFor(
      async () => {
        const file = path.join(profile, 'DevToolsActivePort')
        if (!fs.existsSync(file)) return null
        const value = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0])
        return Number.isInteger(value) && value > 0 ? value : null
      },
      { timeout: 12000, label: 'DevToolsActivePort' }
    )
    const target = await waitFor(
      async () => {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`)
        if (!response.ok) return null
        const list = await response.json()
        return list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null
      },
      { timeout: 8000, label: 'page target' }
    )
    cdp = new CDP(target.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Log.enable')
    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push(`exception: ${params?.exceptionDetails?.text || ''}`)
    })
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') consoleErrors.push(`console.error: ${(params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ')}`)
    })
    cdp.on('Log.entryAdded', (params) => {
      if (params?.entry?.level === 'error') consoleErrors.push(`log.error: ${params.entry.text}`)
    })
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })

    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'page evaluation failed')
      return result.result.value
    }

    const loaded = cdp.once('Page.loadEventFired', 12000)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?mode=live&theme=dark` })
    await loaded
    await waitFor(
      async () => (await evaluate("document.querySelector('#meta-core')?.textContent.trim() !== '—' && document.querySelector('#proxy-toggle')?.classList.contains('is-active')")),
      { timeout: 10000, label: 'live page and proxy pill' }
    )
    const pillLabel = await evaluate("document.querySelector('#proxy-toggle-label').textContent")
    assert(pillLabel.includes('已接管'), `顶栏未显示系统代理已接管：${pillLabel}`)

    const beforeStats = (await fetch(`${BASE_URL}/api/health`).then((r) => r.json())).tap.stats
    // Start a browser download and read its stream slowly so the connection
    // stays visible long enough for the live topology screenshot.
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        window.__lpAbort = new AbortController();
        window.__lp = (async () => {
          try {
            const response = await fetch('https://speed.cloudflare.com/__down?bytes=20000000', { signal: window.__lpAbort.signal });
            window.__lpStatus = response.status;
            const reader = response.body.getReader();
            let chunks = 0;
            while (chunks < 4) {
              const part = await reader.read();
              if (part.done) break;
              chunks++;
              await new Promise((resolve) => setTimeout(resolve, 900));
            }
          } catch (error) {
            window.__lpError = String(error);
          }
        })();
        return 'started';
      })()`,
      returnByValue: true
    })

    let liveConnection = null
    let snapshot = null
    const deadline = Date.now() + 12000
    while (Date.now() < deadline && !liveConnection) {
      snapshot = await fetch(`${BASE_URL}/api/snapshot`).then((response) => response.json())
      liveConnection = (snapshot.connections || []).find((conn) => /speed\.cloudflare\.com/i.test(conn.metadata?.host || '')) || null
      if (!liveConnection) await sleep(150)
    }
    if (!liveConnection) {
      const afterStats = (await fetch(`${BASE_URL}/api/health`).then((r) => r.json())).tap.stats
      const lpStatus = await evaluate('({ status: window.__lpStatus || null, error: window.__lpError || null })').catch(() => ({}))
      throw new Error(
        `没有观察到浏览器的实时连接（系统代理 ${health.systemProxy.current?.proxyServer}，tap 计数 ${JSON.stringify(beforeStats)} → ${JSON.stringify(afterStats)}，页面 fetch ${JSON.stringify(lpStatus)}）`
      )
    }

    await waitFor(
      async () =>
        evaluate("document.querySelectorAll('#topology-svg .node').length > 0 && document.querySelector('#source-label').textContent.includes('实时')"),
      { timeout: 5000, label: 'live topology nodes' }
    )
    await sleep(250)
    const dom = await evaluate(`(() => {
      const nodes = [...document.querySelectorAll('#topology-svg .node')];
      return {
        stats: document.querySelector('#topology-stats').textContent,
        sourceLabel: document.querySelector('#source-label').textContent,
        proxyPillLabel: document.querySelector('#proxy-toggle-label').textContent,
        nodeCount: nodes.length,
        titles: nodes.map((node) => (node.querySelector('title')?.textContent || '').split('\\n')[0])
      };
    })()`)
    await cdp.send('Runtime.evaluate', { expression: abortExpression })
    await sleep(350)
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    const previewPath = path.join(DOCS, 'preview-live.png')
    fs.writeFileSync(previewPath, Buffer.from(shot.data, 'base64'))

    const afterHealth = await fetch(`${BASE_URL}/api/health`).then((r) => r.json())
    const significantErrors = consoleErrors.filter((line) => !/favicon|net::ERR_ABORTED|AbortError/i.test(line))
    const result = {
      ok: true,
      checkedAt: new Date().toISOString(),
      systemProxy: {
        active: health.systemProxy.active,
        original: health.systemProxy.original?.proxyServer || null,
        current: health.systemProxy.current?.proxyServer || null,
        pillLabel: dom.proxyPillLabel
      },
      browserViaSystemProxy: true,
      connection: {
        id: liveConnection.id,
        host: liveConnection.metadata.host,
        destinationPort: liveConnection.metadata.destinationPort,
        rule: liveConnection.rule,
        rulePayload: liveConnection.rulePayload,
        chains: liveConnection.chains
      },
      page: dom,
      tapStats: { before: beforeStats, after: afterHealth.tap.stats },
      consoleErrors: significantErrors,
      screenshot: previewPath
    }
    fs.writeFileSync(path.join(DOCS, 'live-check.json'), `${JSON.stringify(result, null, 2)}\n`)
    console.log(JSON.stringify(result, null, 2))
  } finally {
    try {
      if (cdp) await cdp.send('Runtime.evaluate', { expression: abortExpression }).catch(() => {})
    } catch {
      // ignore
    }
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
      // ignore locked temp profile; removed by OS later
    }
  }
}

main().catch((error) => {
  console.error(`live-preview 失败：${error.message}`)
  process.exitCode = 1
})
