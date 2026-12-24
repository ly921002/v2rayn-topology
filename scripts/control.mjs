import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SystemProxyController } from '../server/systemProxy.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')
const SERVER_ENTRY = path.join(PROJECT_ROOT, 'server', 'index.mjs')
const RUNTIME_FILE = path.join(os.tmpdir(), 'v2rayn-topology-runtime.json')
const BACKUP_FILE = path.join(os.tmpdir(), 'v2rayn-topology-system-proxy-backup.json')
const LOG_FILE = path.join(os.tmpdir(), 'v2rayn-topology.log')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readRuntime() {
  try {
    if (!fs.existsSync(RUNTIME_FILE)) return null
    return JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function removeRuntime() {
  try {
    if (fs.existsSync(RUNTIME_FILE)) fs.unlinkSync(RUNTIME_FILE)
  } catch {
    // ignore
  }
}

async function getHealth(url) {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) })
    if (!response.ok) return null
    const health = await response.json()
    return health?.name === 'v2rayn-topology' ? health : null
  } catch {
    return null
  }
}

function candidateUrls(extraPort) {
  const runtime = readRuntime()
  const urls = []
  const push = (value) => {
    if (value && !urls.includes(value)) urls.push(value)
  }
  if (runtime?.url) push(runtime.url)
  const ports = []
  if (extraPort) ports.push(Number(extraPort))
  if (runtime?.port) ports.push(Number(runtime.port))
  if (process.env.V2RAYN_TOPOLOGY_PORT) ports.push(Number(process.env.V2RAYN_TOPOLOGY_PORT))
  ports.push(4173)
  for (const port of ports) {
    if (Number.isInteger(port) && port > 0) push(`http://127.0.0.1:${port}`)
  }
  return urls
}

async function findRunning(extraPort) {
  const runtime = readRuntime()
  for (const url of candidateUrls(extraPort)) {
    const health = await getHealth(url)
    if (health) {
      const runtimeMatches = runtime?.url === url ? runtime : null
      return { url, health, runtime: runtimeMatches }
    }
  }
  return null
}

function openBrowser(url) {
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

function argValue(args, name) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && args[i + 1] !== undefined) return args[i + 1]
    if (args[i].startsWith(`--${name}=`)) return args[i].slice(name.length + 3)
  }
  return null
}

function readLogTail(lines = 20) {
  try {
    if (!fs.existsSync(LOG_FILE)) return ''
    const content = fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean)
    return content.slice(-lines).join('\n')
  } catch {
    return ''
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function processCommandLine(pid) {
  if (process.platform !== 'win32') {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ')
    } catch {
      return ''
    }
  }
  try {
    const script = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}' -ErrorAction SilentlyContinue).CommandLine`
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true
    })
    return String(result.stdout || '').trim()
  } catch {
    return ''
  }
}

function belongsToThisServer(pid) {
  const command = processCommandLine(pid)
  if (!command) return false
  const normalized = command.replace(/\\/g, '/').toLowerCase()
  return normalized.includes('server/index.mjs') || normalized.includes(SERVER_ENTRY.replace(/\\/g, '/').toLowerCase())
}

function killPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 6000 })
    } else {
      process.kill(pid, 'SIGTERM')
    }
    return true
  } catch {
    return false
  }
}

async function restoreStaleProxy() {
  try {
    const controller = new SystemProxyController({
      backupFile: BACKUP_FILE,
      logger: { log: () => {}, warn: () => {} }
    })
    const result = await controller.release({ silent: true })
    return { restored: Boolean(result?.restored), message: result?.message || '', error: result?.error || '' }
  } catch (error) {
    return { restored: false, message: '', error: error.message }
  }
}

async function startCommand(args) {
  const open = args.includes('--open')
  const forwardArgs = args.filter((token) => token !== '--open')
  const port = argValue(forwardArgs, 'port') || process.env.V2RAYN_TOPOLOGY_PORT || '4173'
  const hostArg = argValue(forwardArgs, 'host') || '127.0.0.1'
  const displayHost = hostArg === '0.0.0.0' || hostArg === '::' ? '127.0.0.1' : hostArg
  const url = `http://${displayHost}:${port}`

  const existingHealth = await getHealth(url)
  const existing = existingHealth ? { url, health: existingHealth, runtime: readRuntime() } : null
  if (existing) {
    console.log(`v2rayN 网络拓扑已在运行：${existing.url}`)
    if (open) openBrowser(existing.url)
    return 0
  }

  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true })
  const logFd = fs.openSync(LOG_FILE, 'a')
  try {
    fs.writeSync(logFd, `\n[${new Date().toISOString()}] 启动 v2rayN 网络拓扑\n`)
  } catch {
    // ignore log write failures
  }
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', SERVER_ENTRY, ...forwardArgs],
    {
      cwd: PROJECT_ROOT,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true
    }
  )
  child.unref()
  try {
    fs.closeSync(logFd)
  } catch {
    // ignore
  }

  let health = null
  let exited = false
  for (let i = 0; i < 70; i++) {
    await sleep(250)
    health = await getHealth(url)
    if (health) break
    if (child.exitCode !== null) {
      exited = true
      break
    }
  }
  if (!health) {
    console.error(`启动失败：未能连接到 ${url}`)
    if (!exited && child.pid) {
      // Clean up a hung child so a retry is not blocked by a half-started process.
      try {
        if (belongsToThisServer(child.pid)) killPid(child.pid)
      } catch {
        // ignore
      }
      await sleep(300)
      const restored = await restoreStaleProxy()
      if (restored.restored) console.error('已恢复被启动过程改动的系统代理。')
    }
    const tail = readLogTail(25)
    if (tail) console.error(`--- 最近日志（${LOG_FILE}）---\n${tail}`)
    return 1
  }

  console.log(`已启动 v2rayN 网络拓扑：${url}`)
  console.log(`PID: ${child.pid} ｜ 日志: ${LOG_FILE}`)
  const tap = health.tap
  if (tap?.enabled) console.log(`采集代理: ${tap.host}:${tap.port} → v2rayN ${tap.upstreamHost}:${tap.upstreamPort}`)
  const proxy = health.systemProxy
  if (proxy?.active) console.log(`系统代理已接管: ${proxy.original?.proxyServer || '原设置'} → ${proxy.appliedProxyServer}`)
  else if (proxy?.message) console.log(`系统代理: ${proxy.message}`)
  console.log('停止服务：双击 stop.cmd，或运行 npm run stop。')
  if (open) openBrowser(url)
  return 0
}

async function stopCommand() {
  const running = await findRunning()
  let stopped = false
  if (running) {
    console.log(`正在停止 ${running.url} …`)
    try {
      const response = await fetch(`${running.url}/api/shutdown`, {
        method: 'POST',
        signal: AbortSignal.timeout(3000)
      })
      if (response.ok) {
        for (let i = 0; i < 48; i++) {
          await sleep(250)
          if (!(await getHealth(running.url))) {
            stopped = true
            break
          }
        }
      }
    } catch {
      // fall through to cleanup/fallback
    }
  }

  let runtime = readRuntime()
  if (running?.runtime?.pid) runtime = { ...(runtime || {}), ...running.runtime }
  if (stopped) {
    // Wait briefly for the runtime file/backup to be cleaned by the server.
    for (let i = 0; i < 20 && fs.existsSync(RUNTIME_FILE); i++) await sleep(100)
    console.log('服务已停止，系统代理已恢复。')
    return 0
  }

  // API unavailable or did not come back down: recover proxy first, then end
  // the verified project process if it is still alive.
  const restored = await restoreStaleProxy()
  if (restored.restored) console.log('已从备份恢复系统代理。')
  else if (restored.error) console.error(`恢复系统代理失败：${restored.error}`)

  let killed = false
  if (runtime?.pid && isPidAlive(runtime.pid) && belongsToThisServer(runtime.pid)) {
    killed = killPid(runtime.pid)
    if (killed) {
      for (let i = 0; i < 20 && (await getHealth(runtime.url || 'http://127.0.0.1:4173')); i++) await sleep(150)
      console.log(`已结束运行中的进程 PID ${runtime.pid}。`)
    }
  }
  if (runtime && !isPidAlive(runtime.pid)) {
    removeRuntime()
  }
  if (running && !stopped && !killed) {
    console.error('无法停止正在运行的服务：/api/shutdown 无响应，且进程信息不匹配。请手动结束占用页面端口的 node 进程。')
    return 1
  }
  if (!running && !killed) {
    console.log('当前没有运行中的 v2rayN 网络拓扑服务。')
    if (restored.restored) console.log('已完成残留系统代理的恢复。')
  } else if (stopped || killed) {
    console.log('服务已停止。')
  }
  return 0
}

async function statusCommand() {
  const running = await findRunning()
  if (!running) {
    console.log('v2rayN 网络拓扑：未运行')
    if (fs.existsSync(BACKUP_FILE)) console.log('检测到残留的系统代理备份；运行 npm run stop 可恢复原系统代理。')
    return 0
  }
  const { url, health, runtime } = running
  console.log('v2rayN 网络拓扑：运行中')
  console.log(`地址: ${url}`)
  if (runtime?.pid) console.log(`PID: ${runtime.pid}`)
  console.log(`v2rayN: ${health.detected ? '已连接' : '未检测到'}`)
  if (health.tap?.enabled) {
    console.log(`采集代理: ${health.tap.host}:${health.tap.port} → ${health.tap.upstreamHost}:${health.tap.upstreamPort}`)
  } else {
    console.log(`采集代理: 未启用${health.tap?.error ? `（${health.tap.error}）` : ''}`)
  }
  const proxy = health.systemProxy
  if (proxy?.active) console.log(`系统代理: 已接管 ${proxy.appliedProxyServer}（原 ${proxy.original?.proxyServer || '—'}）`)
  else console.log(`系统代理: 未接管${proxy?.message ? `（${proxy.message}）` : ''}`)
  try {
    const snapshot = await fetch(`${url}/api/snapshot`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json())
    console.log(`活动连接: ${snapshot.connections?.length || 0}`)
  } catch {
    // ignore snapshot errors
  }
  return 0
}

async function main() {
  const [command = 'status', ...args] = process.argv.slice(2)
  if (command === 'start') return startCommand(args)
  if (command === 'stop') return stopCommand(args)
  if (command === 'status') return statusCommand()
  console.log('用法：node scripts/control.mjs <start|stop|status>')
  console.log('  start [--open] [其他参数传给 server/index.mjs]  后台启动服务')
  console.log('  stop                                            停止服务并恢复系统代理')
  console.log('  status                                          查看运行状态')
  return command === '--help' || command === '-h' ? 0 : 1
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`操作失败：${error.message}`)
    process.exitCode = 1
  })
