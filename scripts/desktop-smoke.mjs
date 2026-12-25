import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DOCS = path.join(ROOT, 'docs')
const SCREENSHOT = path.join(DOCS, 'preview-desktop.png')
const STATE_FILE = path.join(DOCS, 'desktop-check.json')
const PORT = Number(process.env.DESKTOP_SMOKE_PORT || 4273)
const TAP_PORT = Number(process.env.DESKTOP_SMOKE_TAP_PORT || 10829)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  fs.mkdirSync(DOCS, { recursive: true })
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'v2rayn-widget-smoke-'))
  for (const file of [SCREENSHOT, STATE_FILE]) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file)
    } catch {
      // ignore
    }
  }

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.WIDGET_USER_DATA_DIR = userData
  env.WIDGET_SMOKE_DELAY = process.env.WIDGET_SMOKE_DELAY || '2200'
  env.WIDGET_SMOKE_MODE = 'demo'

  const args = [
    '.',
    '--standalone',
    '--no-proxy-takeover',
    '--port',
    String(PORT),
    '--tap-port',
    String(TAP_PORT),
    '--mode',
    'demo',
    '--smoke-output',
    SCREENSHOT,
    '--smoke-state',
    STATE_FILE
  ]
  console.log('启动 Electron 桌面小窗口冒烟测试…')
  const child = spawn(electronPath, args, {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString()
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // ignore
      }
      resolve(124)
    }, 45000)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve(code ?? 1)
    })
  })

  await sleep(500)
  let state = null
  if (fs.existsSync(STATE_FILE)) {
    try {
      state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    } catch {
      state = null
    }
  }
  try {
    fs.rmSync(userData, { recursive: true, force: true })
  } catch {
    // ignore
  }

  if (exitCode !== 0 || !state?.ok) {
    console.error(`桌面小窗口冒烟测试失败（exit=${exitCode}）`)
    if (stdout.trim()) console.error(stdout.trim())
    if (stderr.trim()) console.error(stderr.trim())
    process.exitCode = 1
    return
  }

  const errors = []
  const dom = state.dom || {}
  const check = (condition, message) => {
    if (!condition) errors.push(message)
  }
  check(state.alwaysOnTop === true, '窗口初始应置顶')
  check(Math.abs(state.actualOpacity - 1) < 0.02, `窗口初始不透明度应为 1，实际 ${state.actualOpacity}`)
  check(dom.desktopBridge === true, 'preload 的 desktopWidget 桥接不可用')
  check(dom.stats.includes('10 域名') && dom.stats.includes('10 规则'), `统计文案异常：${dom.stats}`)
  check(!/来源 IP|来源端口/.test(dom.stats), '统计中不应出现来源 IP/来源端口')
  check(dom.nodeCount === 24, `紧凑拓扑节点数应为 24，实际 ${dom.nodeCount}`)
  for (const domain of ['www.google.com', 'www.baidu.com', 'speed.cloudflare.com', 'router.local']) {
    check((dom.domainTitles || []).includes(domain), `紧凑拓扑缺少访问域名：${domain}`)
  }
  check(dom.pinnedPressed === 'true', '初始置顶按钮状态应为 true')
  const act = state.interactions || {}
  check(act.afterUnpin?.pin === 'false', `点击置顶按钮后 aria-pressed 应变为 false：${JSON.stringify(act.afterUnpin)}`)
  check(act.alwaysOnTopAfterUnpin === false, '取消置顶后 BrowserWindow.isAlwaysOnTop() 应为 false')
  check(Math.abs(Number(act.actualOpacityAfterChange) - 0.65) < 0.03, `透明度 65% 未生效：${act.actualOpacityAfterChange}`)
  check(act.afterOpacity?.label === '65%', `透明度标签应显示 65%：${act.afterOpacity?.label}`)
  check(act.restoredPinned === true, '置顶状态未恢复')
  check(Math.abs(Number(act.restoredOpacity) - 1) < 0.02, `透明度未恢复：${act.restoredOpacity}`)
  check(fs.existsSync(SCREENSHOT) && fs.statSync(SCREENSHOT).size > 5000, '桌面预览截图未生成或为空')

  // Standalone backend must be released after the widget closes.
  let stillRunning = false
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(800) })
    stillRunning = response.ok
  } catch {
    stillRunning = false
  }
  check(!stillRunning, `桌面窗口关闭后内置服务仍监听 ${PORT}`)

  const summary = {
    ok: errors.length === 0,
    checkedAt: new Date().toISOString(),
    screenshot: SCREENSHOT,
    stateFile: STATE_FILE,
    errors,
    bounds: state.bounds,
    alwaysOnTop: state.alwaysOnTop,
    actualOpacity: state.actualOpacity,
    dom: {
      stats: dom.stats,
      nodeCount: dom.nodeCount,
      mode: dom.mode,
      footerNode: dom.footerNode,
      footerRoute: dom.footerRoute,
      desktopBridge: dom.desktopBridge
    },
    interactions: act
  }
  console.log(JSON.stringify(summary, null, 2))
  if (errors.length > 0) {
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(`desktop-smoke 失败：${error.message}`)
  process.exitCode = 1
})
