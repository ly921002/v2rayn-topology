import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { GeoRepository } from './geo.mjs'
import { RoutingEngine } from './router.mjs'
import { detectV2rayNDir, loadV2rayNContext, publicMeta } from './v2rayn.mjs'
import { ConnectionStore } from './store.mjs'
import { TapProxy } from './proxy.mjs'
import { SystemProxyController } from './systemProxy.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PROJECT_ROOT = path.resolve(__dirname, '..')
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public')
const RUNTIME_FILE = path.join(os.tmpdir(), 'v2rayn-topology-runtime.json')

const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).version
  } catch {
    return '1.0.0'
  }
})()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const equal = token.indexOf('=')
    if (equal > 0) {
      args[token.slice(2, equal)] = token.slice(equal + 1)
      continue
    }
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next
      i++
    } else {
      args[key] = true
    }
  }
  return args
}

function toPort(value, fallback) {
  const numeric = Number(value)
  return Number.isInteger(numeric) && numeric > 0 && numeric <= 65535 ? numeric : fallback
}

function fileSignature(file) {
  try {
    const stat = fs.statSync(file)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return '-'
  }
}

function contextSignature(context) {
  const files = context?.files || {}
  return [files.configPath, files.guiConfigPath, files.dbPath].map(fileSignature).join('|')
}

function openInBrowser(url) {
  try {
    let command
    let args
    if (process.platform === 'win32') {
      command = 'rundll32'
      args = ['url.dll,FileProtocolHandler', url]
    } else if (process.platform === 'darwin') {
      command = 'open'
      args = [url]
    } else {
      command = 'xdg-open'
      args = [url]
    }
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // Opening the browser is a convenience only.
  }
}

function writeRuntimeFile(data) {
  try {
    fs.writeFileSync(RUNTIME_FILE, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  } catch {
    // The runtime file is only used by the optional start/stop helper.
  }
}

function removeRuntimeFile(pid = process.pid) {
  try {
    if (!fs.existsSync(RUNTIME_FILE)) return
    const data = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'))
    if (!pid || data?.pid === pid) fs.unlinkSync(RUNTIME_FILE)
  } catch {
    // ignore
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(body)
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  let relative
  try {
    relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname)
  } catch {
    res.writeHead(400).end('Bad Request')
    return
  }
  const filePath = path.resolve(PUBLIC_DIR, `.${relative}`)
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden')
    return
  }
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    stat = null
  }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not Found')
    return
  }
  const headers = {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  }
  res.writeHead(200, headers)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  fs.createReadStream(filePath)
    .on('error', () => res.destroy())
    .pipe(res)
}

export async function createRuntime(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  const host = String(args.host || '127.0.0.1')
  const port = toPort(args.port ?? process.env.V2RAYN_TOPOLOGY_PORT, 4173)
  const tapHost = String(args['tap-host'] || '127.0.0.1')
  const tapPort = toPort(args['tap-port'] ?? process.env.V2RAYN_TOPOLOGY_TAP_PORT, 10809)
  const upstreamPortOverride = args['upstream-port'] ? toPort(args['upstream-port'], null) : null
  const upstreamHost = String(args['upstream-host'] || '127.0.0.1')
  const explicitDir = args['v2rayn-dir'] ? String(args['v2rayn-dir']) : null
  const disableTap = Boolean(args['no-tap'])
  const disableReload = Boolean(args['no-reload'])
  const disableProxyTakeover = Boolean(args['no-proxy-takeover'])
  const shouldOpen = Boolean(args.open)

  const store = new ConnectionStore()
  const runtime = {
    state: {
      dir: null,
      context: null,
      engine: null,
      geo: null,
      signature: '',
      lastError: null,
      lastErrorSignature: null,
      warnings: [],
      tapError: null
    },
    store,
    tap: null,
    proxyController: null,
    onShutdown: null,
    server: null,
    sseClients: new Set(),
    intervals: []
  }

  const log = (...parts) => console.log(`[v2rayN拓扑]`, ...parts)
  const warn = (...parts) => console.warn(`[v2rayN拓扑]`, ...parts)

  async function reloadContext({ force = false, announce = false } = {}) {
    try {
      if (!runtime.state.dir) {
        runtime.state.dir = detectV2rayNDir(explicitDir)
      }
      if (!runtime.state.dir) {
        if (!runtime.state.lastError) warn('未检测到 v2rayN 安装目录；页面将以演示模式运行，可用 --v2rayn-dir 指定。')
        runtime.state.lastError = '未检测到 v2rayN 安装目录'
        return false
      }
      const current = runtime.state.context
      const nextSignature = current
        ? [current.files.configPath, current.files.guiConfigPath, current.files.dbPath].map(fileSignature).join('|')
        : null
      if (!force && current && nextSignature === runtime.state.signature) return true
      if (!force && runtime.state.lastErrorSignature && runtime.state.lastErrorSignature === nextSignature) return false
      const context = await loadV2rayNContext(runtime.state.dir)
      if (!runtime.state.geo) {
        runtime.state.geo = new GeoRepository({
          geositePath: context.files.geositePath,
          geoipPath: context.files.geoipPath
        })
      }
      const engine = new RoutingEngine({
        routing: context.routing,
        outbounds: context.outbounds,
        inboundTag: context.inbound.tag,
        geo: runtime.state.geo
      })
      runtime.state.context = context
      runtime.state.engine = engine
      runtime.state.signature = contextSignature(context)
      runtime.state.lastError = null
      runtime.state.lastErrorSignature = null
      runtime.state.warnings = [...(context.warnings || [])]
      if (runtime.tap && !upstreamPortOverride) {
        runtime.tap.upstreamPort = context.inbound.port
        if (runtime.proxyController) runtime.proxyController.upstreamPort = context.inbound.port
      }
      if (announce || !current) {
        log(
          `已连接 v2rayN：${context.activeRoute.name} → ${context.activeProfile.remarks}（${context.core.name} ${context.core.version || ''}，${context.routing.rules.length} 条生成规则）`
        )
      }
      return true
    } catch (error) {
      const signature = runtime.state.dir
        ? [path.join(runtime.state.dir, 'binConfigs', 'config.json'), path.join(runtime.state.dir, 'guiConfigs', 'guiNConfig.json'), path.join(runtime.state.dir, 'guiConfigs', 'guiNDB.db')].map(fileSignature).join('|')
        : '-'
      runtime.state.lastErrorSignature = signature
      runtime.state.lastError = error.message
      if (force || !runtime.state.context) warn(`读取 v2rayN 配置失败：${error.message}`)
      return false
    }
  }

  function getTapInfo() {
    const address = runtime.tap?.address() || { host: tapHost, port: tapPort }
    return {
      enabled: Boolean(runtime.tap) && !runtime.state.tapError,
      host: address.host,
      port: address.port,
      upstreamHost: runtime.tap?.upstreamHost || upstreamHost,
      upstreamPort: runtime.tap?.upstreamPort || runtime.state.context?.inbound.port || upstreamPortOverride || 10808,
      protocols: ['http', 'https', 'socks5'],
      network: 'tcp',
      stats: runtime.tap?.stats || { accepted: 0, active: 0, socks: 0, http: 0, errors: 0 },
      error: runtime.state.tapError
    }
  }

  function getSystemProxyStatus(refresh = false) {
    if (!runtime.proxyController) {
      return {
        supported: process.platform === 'win32',
        active: false,
        canTakeover: false,
        current: null,
        tap: { host: tapHost, port: runtime.tap?.address().port || tapPort },
        upstreamPort: runtime.tap?.upstreamPort || runtime.state.context?.inbound.port || upstreamPortOverride || 10808,
        message: runtime.state.tapError ? '采集代理未启动，无法接管系统代理' : '采集代理未启动',
        error: runtime.state.tapError || null
      }
    }
    return runtime.proxyController.getStatus({ refresh })
  }

  function getMeta() {
    const geo = runtime.state.geo?.diagnostics() || { errors: [], siteCategoriesLoaded: [], ipCategoriesLoaded: [] }
    const warnings = [...runtime.state.warnings]
    if (runtime.state.lastError) warnings.push(runtime.state.lastError)
    if (runtime.state.tapError) warnings.push(`采集代理未启动：${runtime.state.tapError}`)
    for (const error of geo.errors) warnings.push(error)
    return publicMeta(runtime.state.context, {
      version: VERSION,
      tap: getTapInfo(),
      systemProxy: getSystemProxyStatus(false),
      capture: {
        tcp: true,
        udp: true,
        httpProxy: true,
        socks5: true,
        note: 'TCP（HTTP 代理 / CONNECT / SOCKS5）与 SOCKS5 UDP ASSOCIATE 流量会被实时统计；绕过采集代理的连接不在本次统计内。'
      },
      geo: {
        siteCategoriesLoaded: geo.siteCategoriesLoaded.length,
        ipCategoriesLoaded: geo.ipCategoriesLoaded.length,
        errors: geo.errors
      },
      warnings
    })
  }

  function buildSnapshot() {
    const snapshot = store.snapshot({
      engine: runtime.state.engine,
      context: runtime.state.context,
      tap: getTapInfo()
    })
    snapshot.meta = {
      routeName: runtime.state.context?.activeRoute?.name || '默认路由',
      nodeName: runtime.state.context?.activeProfile?.remarks || 'v2rayN',
      detected: Boolean(runtime.state.context)
    }
    return snapshot
  }

  function broadcastSnapshot() {
    if (runtime.sseClients.size === 0) return
    const payload = `event: snapshot\ndata: ${JSON.stringify(buildSnapshot())}\n\n`
    for (const res of runtime.sseClients) {
      if (res.writableEnded || res.destroyed) {
        runtime.sseClients.delete(res)
        continue
      }
      try {
        res.write(payload)
      } catch {
        runtime.sseClients.delete(res)
      }
    }
  }

  async function handleRequest(req, res) {
    let url
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    } catch {
      res.writeHead(400).end('Bad Request')
      return
    }
    const pathname = url.pathname
    if (pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        name: 'v2rayn-topology',
        version: VERSION,
        now: Date.now(),
        detected: Boolean(runtime.state.context),
        tap: getTapInfo(),
        systemProxy: getSystemProxyStatus(false)
      })
      return
    }
    if (pathname === '/api/shutdown') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
        return
      }
      const body = JSON.stringify({
        ok: true,
        stopping: true,
        message: '服务正在停止，系统代理会自动恢复'
      })
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(body, () => {
        setTimeout(() => {
          try {
            const stopHandler = typeof runtime.onShutdown === 'function' ? runtime.onShutdown : () => runtime.stop()
            Promise.resolve(stopHandler()).catch(() => {})
          } catch {
            // ignore
          }
        }, 30)
      })
      return
    }
    if (pathname === '/api/system-proxy' && req.method === 'GET') {
      sendJson(res, 200, getSystemProxyStatus(true))
      return
    }
    if (pathname === '/api/system-proxy/takeover' || pathname === '/api/system-proxy/release') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
        return
      }
      if (!runtime.proxyController) {
        sendJson(res, 409, {
          ok: false,
          error: runtime.state.tapError || '采集代理未启动，无法接管系统代理'
        })
        return
      }
      try {
        const result = pathname.endsWith('/takeover')
          ? await runtime.proxyController.takeOver({ automatic: false })
          : await runtime.proxyController.release()
        sendJson(res, result.ok ? 200 : 409, {
          ...result,
          status: runtime.proxyController.getStatus()
        })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error.message, status: runtime.proxyController.getStatus() })
      }
      return
    }
    if (pathname === '/api/meta') {
      sendJson(res, 200, getMeta())
      return
    }
    if (pathname === '/api/snapshot') {
      res.setHeader('Cache-Control', 'no-store')
      sendJson(res, 200, buildSnapshot())
      return
    }
    if (pathname === '/api/stream') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      res.write(': connected\n\n')
      res.write(`event: snapshot\ndata: ${JSON.stringify(buildSnapshot())}\n\n`)
      runtime.sseClients.add(res)
      req.on('close', () => {
        runtime.sseClients.delete(res)
      })
      return
    }
    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: 'API 不存在' })
      return
    }
    serveStatic(req, res, pathname)
  }

  runtime.start = async () => {
    await reloadContext({ force: true, announce: true })
    if (!runtime.tap && !disableTap) {
      runtime.tap = new TapProxy({
        host: tapHost,
        port: tapPort,
        upstreamHost,
        upstreamPort: upstreamPortOverride || runtime.state.context?.inbound.port || 10808,
        store,
        logger: { warn, error: warn }
      })
      try {
        const address = await runtime.tap.start()
        log(`采集代理已启动：http://${address.host}:${address.port}（SOCKS5/HTTP）→ ${runtime.tap.upstreamHost}:${runtime.tap.upstreamPort}`)
      } catch (error) {
        const message =
          error.code === 'EADDRINUSE'
            ? `采集代理端口 ${tapHost}:${tapPort} 已被占用。可用 --tap-port ${tapPort < 65535 ? tapPort + 1 : 10810} 换一个端口，或结束占用该端口的进程；页面仍可使用（演示模式）。`
            : error.message
        runtime.state.tapError = message
        runtime.tap = null
        warn(`采集代理启动失败：${message}`)
      }
    }
    if (runtime.tap) {
      const tapAddress = runtime.tap.address()
      runtime.proxyController = new SystemProxyController({
        tapHost: tapAddress.host || tapHost,
        tapPort: tapAddress.port || tapPort,
        upstreamPort: runtime.tap.upstreamPort,
        logger: { log, warn }
      })
      await runtime.proxyController.init()
    }
    runtime.server = http.createServer((req, res) => {
      handleRequest(req, res).catch((error) => {
        warn('HTTP 处理错误：', error.message)
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: error.message })
        else res.destroy()
      })
    })
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          runtime.server.off('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          runtime.server.off('error', onError)
          resolve()
        }
        runtime.server.once('error', onError)
        runtime.server.once('listening', onListening)
        runtime.server.listen(port, host)
      })
    } catch (error) {
      let message = error.message
      if (error.code === 'EADDRINUSE') {
        const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
        let existingInstance = false
        try {
          const response = await fetch(`http://${localHost}:${port}/api/health`, {
            signal: AbortSignal.timeout(800)
          })
          if (response.ok) {
            const health = await response.json()
            existingInstance = health?.name === 'v2rayn-topology'
          }
        } catch {
          existingInstance = false
        }
        if (existingInstance) {
          message = `页面端口 ${host}:${port} 已被另一个 v2rayn-topology 实例占用，它已经在运行。直接打开 http://${localHost}:${port} 即可，无需重复启动；或先结束旧实例（占用的进程）再运行。`
        } else {
          const nextTapPort = tapPort < 65535 ? tapPort + 1 : 10810
          message = `页面端口 ${host}:${port} 已被其他程序占用。请用 npm start -- --port ${port < 65535 ? port + 1 : 4174}${disableTap ? '' : ` --tap-port ${nextTapPort}`} 换一组端口启动，或结束占用该端口的进程。`
        }
      }
      const server = runtime.server
      runtime.server = null
      try {
        server?.close()
      } catch {
        // ignore
      }
      await runtime.stop().catch(() => {})
      throw new Error(message)
    }
    runtime.server.on('error', (error) => warn(`HTTP 服务器错误：${error.message}`))
    const address = runtime.server.address()
    const actualPort = typeof address === 'object' && address ? address.port : port
    runtime.url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`
    log(`页面已启动：${runtime.url}（Ctrl+C 退出）`)
    log(`实时采集用法：curl -x http://${tapHost}:${tapPort} https://www.google.com/generate_204  或  curl --socks5-hostname ${tapHost}:${tapPort} https://example.com`)
    if (runtime.proxyController && !disableProxyTakeover) {
      try {
        const takeover = await runtime.proxyController.autoTakeover()
        if (takeover?.ok) {
          // SystemProxyController already logs the successful takeover.
        } else if (takeover?.skipped) {
          if (runtime.proxyController.message) log(`[系统代理] ${runtime.proxyController.message}`)
        } else if (takeover?.error) {
          warn(`自动接管系统代理失败：${takeover.error}`)
        }
      } catch (error) {
        warn(`自动接管系统代理失败：${error.message}`)
      }
    }
    writeRuntimeFile({
      pid: process.pid,
      url: runtime.url,
      host,
      port: actualPort,
      tapHost: runtime.tap?.address().host || tapHost,
      tapPort: runtime.tap?.address().port || tapPort,
      upstreamPort: runtime.tap?.upstreamPort || runtime.state.context?.inbound.port || upstreamPortOverride || 10808,
      v2raynDir: runtime.state.dir || null,
      startedAt: new Date().toISOString()
    })
    if (shouldOpen) openInBrowser(runtime.url)
    runtime.intervals.push(setInterval(broadcastSnapshot, 450))
    runtime.intervals.push(
      setInterval(() => {
        for (const res of runtime.sseClients) {
          if (!res.writableEnded && !res.destroyed) {
            try {
              res.write(': ping\n\n')
            } catch {
              runtime.sseClients.delete(res)
            }
          }
        }
      }, 15000)
    )
    if (!disableReload) {
      runtime.intervals.push(
        setInterval(() => {
          reloadContext({ force: false }).catch(() => {})
        }, 1800)
      )
    }
    return runtime
  }

  runtime.stop = async () => {
    for (const interval of runtime.intervals) clearInterval(interval)
    runtime.intervals = []
    if (runtime.proxyController) {
      try {
        const released = await runtime.proxyController.release()
        if (released.ok === false) warn(released.error || '恢复系统代理失败')
        else runtime.proxyController = null
      } catch (error) {
        warn(`恢复系统代理失败：${error.message}`)
      }
    }
    for (const res of runtime.sseClients) {
      try {
        res.end()
      } catch {
        // ignore
      }
    }
    runtime.sseClients.clear()
    if (runtime.server) {
      const server = runtime.server
      runtime.server = null
      await new Promise((resolve) => server.close(() => resolve()))
    }
    if (runtime.tap) {
      await runtime.tap.close()
      runtime.tap = null
    }
    removeRuntimeFile()
  }

  return runtime
}

async function main() {
  const runtime = await createRuntime(process.argv.slice(2))
  await runtime.start()
  let stopping = false
  const stop = async (code = 0) => {
    if (stopping) return
    stopping = true
    try {
      await runtime.stop()
    } finally {
      process.exit(code)
    }
  }
  process.on('SIGINT', () => stop(0))
  process.on('SIGTERM', () => stop(0))
  process.on('SIGHUP', () => stop(0))
  if (process.platform === 'win32') process.on('SIGBREAK', () => stop(0))
  process.on('exit', () => {
    try {
      runtime.proxyController?.release({ silent: true })
    } catch {
      // exit handlers must stay synchronous and quiet
    }
    removeRuntimeFile()
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`[v2rayN拓扑] 启动失败：${error.message}`)
    process.exit(1)
  })
}
