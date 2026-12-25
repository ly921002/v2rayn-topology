import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron'
import { createRuntime } from '../server/index.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const APP_ROOT = path.resolve(__dirname, '..')

if (process.env.WIDGET_USER_DATA_DIR) {
  try {
    app.setPath('userData', path.resolve(process.env.WIDGET_USER_DATA_DIR))
  } catch {
    // ignore
  }
}
app.setName('v2rayN网络拓扑')
if (process.platform === 'win32') app.setAppUserModelId('com.ly921002.v2rayn-topology')

const DEFAULT_CONFIG = {
  pinned: true,
  opacityPercent: 100,
  theme: 'dark',
  width: 760,
  height: 600
}
const MIN_WIDTH = 420
const MIN_HEIGHT = 320

let win = null
let runtime = null
let externalBackend = false
let backendUrl = ''
let config = null
let configFile = ''
let saveTimer = null
let cleaningUp = false
let cleanedUp = false
let smokeOutput = null
let smokeStateFile = null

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

function clamp(value, min, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return min
  return Math.min(max, Math.max(min, numeric))
}

function loadConfig() {
  configFile = path.join(app.getPath('userData'), 'widget-config.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''))
    config = { ...DEFAULT_CONFIG, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
  } catch {
    config = { ...DEFAULT_CONFIG }
  }
  config.pinned = config.pinned !== false
  config.opacityPercent = Math.round(clamp(config.opacityPercent, 25, 100))
  config.width = Math.round(clamp(config.width, MIN_WIDTH, 2400))
  config.height = Math.round(clamp(config.height, MIN_HEIGHT, 1800))
  config.theme = config.theme === 'light' ? 'light' : 'dark'
}

function persistConfig() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!configFile || !config) return
  try {
    fs.mkdirSync(path.dirname(configFile), { recursive: true })
    fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  } catch {
    // preference persistence is best-effort
  }
}

function schedulePersist() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    persistConfig()
  }, 250)
}

function getWindowState() {
  return {
    pinned: Boolean(config?.pinned),
    opacityPercent: config?.opacityPercent ?? 100,
    theme: config?.theme || 'dark',
    platform: process.platform,
    externalBackend
  }
}

function publishState() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('widget:state', getWindowState())
  }
}

function trustedSender(event) {
  return Boolean(win && !win.isDestroyed() && event.sender === win.webContents)
}

function registerIpc() {
  ipcMain.handle('widget:get-state', (event) => (trustedSender(event) ? getWindowState() : null))
  ipcMain.handle('widget:set-pinned', (event, pinned) => {
    if (!trustedSender(event)) return null
    config.pinned = Boolean(pinned)
    if (win && !win.isDestroyed()) {
      try {
        win.setAlwaysOnTop(config.pinned, config.pinned ? 'floating' : 'normal')
      } catch {
        // ignore
      }
    }
    persistConfig()
    publishState()
    return getWindowState()
  })
  ipcMain.handle('widget:set-opacity', (event, percent) => {
    if (!trustedSender(event)) return null
    config.opacityPercent = Math.round(clamp(percent, 25, 100))
    if (win && !win.isDestroyed()) {
      try {
        win.setOpacity(config.opacityPercent / 100)
      } catch {
        // ignore platforms without setOpacity support
      }
    }
    schedulePersist()
    publishState()
    return getWindowState()
  })
  ipcMain.handle('widget:minimize', (event) => {
    if (!trustedSender(event)) return false
    win?.minimize()
    return true
  })
  ipcMain.handle('widget:close', (event) => {
    if (!trustedSender(event)) return false
    win?.close()
    return true
  })
}

async function probeExistingBackend(port) {
  const url = `http://127.0.0.1:${port}`
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1200) })
    if (!response.ok) return null
    const health = await response.json()
    return health?.name === 'v2rayn-topology' ? health : null
  } catch {
    return null
  }
}

function computeWindowBounds() {
  const primary = screen.getPrimaryDisplay().workArea
  const width = Math.min(Math.max(config.width, MIN_WIDTH), primary.width)
  const height = Math.min(Math.max(config.height, MIN_HEIGHT), primary.height)
  let x = Number(config.x)
  let y = Number(config.y)
  let visible = false
  if (Number.isFinite(x) && Number.isFinite(y)) {
    visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      return x + 80 > area.x && x < area.x + area.width - 80 && y + 60 > area.y && y < area.y + area.height - 60
    })
  }
  if (!visible) {
    x = Math.round(primary.x + primary.width - width - 24)
    y = Math.round(primary.y + 24)
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
}

async function startBackend(args) {
  const port = toPort(args.port ?? process.env.V2RAYN_TOPOLOGY_PORT, 4173)
  const tapPort = toPort(args['tap-port'] ?? process.env.V2RAYN_TOPOLOGY_TAP_PORT, 10809)
  const baseUrl = `http://127.0.0.1:${port}`
  const standalone = Boolean(args.standalone)
  if (!standalone) {
    const existing = await probeExistingBackend(port)
    if (existing) {
      externalBackend = true
      backendUrl = baseUrl
      return
    }
  }
  const serverArgs = ['--port', String(port), '--tap-port', String(tapPort)]
  if (args['upstream-port']) serverArgs.push('--upstream-port', String(args['upstream-port']))
  if (args['upstream-host']) serverArgs.push('--upstream-host', String(args['upstream-host']))
  if (args['v2rayn-dir']) serverArgs.push('--v2rayn-dir', String(args['v2rayn-dir']))
  if (args['no-proxy-takeover']) serverArgs.push('--no-proxy-takeover')
  if (args['no-reload']) serverArgs.push('--no-reload')
  runtime = await createRuntime(serverArgs)
  runtime.onShutdown = () => {
    app.quit()
  }
  await runtime.start()
  externalBackend = false
  backendUrl = runtime.url
}

function createWindow(args) {
  const bounds = computeWindowBounds()
  win = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    alwaysOnTop: config.pinned,
    title: 'v2rayN 网络拓扑',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  win.setMenu(null)
  try {
    win.setAlwaysOnTop(config.pinned, config.pinned ? 'floating' : 'normal')
  } catch {
    // ignore
  }
  try {
    win.setOpacity(config.opacityPercent / 100)
  } catch {
    // ignore
  }

  const query = new URLSearchParams()
  query.set('theme', config.theme)
  const mode = args.mode || process.env.WIDGET_SMOKE_MODE
  if (mode === 'demo' || mode === 'live') query.set('mode', mode)
  win.loadURL(`${backendUrl}/widget.html?${query.toString()}`)

  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return
    win.show()
    try {
      win.setAlwaysOnTop(config.pinned, config.pinned ? 'floating' : 'normal')
      win.setOpacity(config.opacityPercent / 100)
    } catch {
      // ignore
    }
    win.webContents.send('widget:state', getWindowState())
    if (smokeOutput) runSmokeCapture()
  })

  const saveBounds = () => {
    if (!win || win.isDestroyed() || win.isMinimized()) return
    const b = win.getBounds()
    config.x = b.x
    config.y = b.y
    config.width = b.width
    config.height = b.height
    schedulePersist()
  }
  win.on('move', saveBounds)
  win.on('resize', saveBounds)
  win.on('closed', () => {
    saveBounds()
    persistConfig()
    win = null
  })
}

async function runSmokeCapture() {
  const delay = Number(process.env.WIDGET_SMOKE_DELAY || 2200)
  await new Promise((resolve) => setTimeout(resolve, delay))
  try {
    if (!win || win.isDestroyed()) throw new Error('window was destroyed before capture')
    const image = await win.webContents.capturePage()
    fs.mkdirSync(path.dirname(smokeOutput), { recursive: true })
    fs.writeFileSync(smokeOutput, image.toPNG())
    const dom = await win.webContents.executeJavaScript(`(() => ({
      title: document.title,
      stats: document.querySelector('#widget-stats')?.textContent || '',
      mode: document.querySelector('#widget-mode')?.textContent || '',
      nodeCount: document.querySelectorAll('#widget-svg .node').length,
      domainTitles: [...document.querySelectorAll('#widget-svg .node title')].map((el) => (el.textContent || '').split('\\n')[0]),
      pinnedPressed: document.querySelector('#widget-pin')?.getAttribute('aria-pressed'),
      opacityValue: document.querySelector('#widget-opacity')?.value,
      opacityLabel: document.querySelector('#widget-opacity-label')?.textContent,
      footerNode: document.querySelector('#widget-node')?.textContent,
      footerRoute: document.querySelector('#widget-route')?.textContent,
      desktopBridge: Boolean(window.desktopWidget)
    }))()`)
    const initial = {
      ok: true,
      bounds: win.getBounds(),
      alwaysOnTop: win.isAlwaysOnTop(),
      opacityPercent: config.opacityPercent,
      actualOpacity: win.getOpacity(),
      frameless: true,
      transparent: true,
      externalBackend,
      dom,
      screenshot: smokeOutput,
      capturedAt: new Date().toISOString()
    }

    // Exercise the real renderer → preload → IPC path: unpin, set opacity to
    // 65%, verify native window state, then restore pin and full opacity.
    const interaction = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const pin = document.querySelector('#widget-pin');
      const opacity = document.querySelector('#widget-opacity');
      const before = { pin: pin.getAttribute('aria-pressed'), opacity: opacity.value };
      pin.click();
      await sleep(180);
      const afterUnpin = { pin: pin.getAttribute('aria-pressed'), title: pin.title };
      opacity.value = '65';
      opacity.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(220);
      const afterOpacity = { value: opacity.value, label: document.querySelector('#widget-opacity-label').textContent };
      return { before, afterUnpin, afterOpacity };
    })()`)
    const alwaysOnTopAfterUnpin = win.isAlwaysOnTop()
    const actualOpacityAfterChange = win.getOpacity()
    await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const pin = document.querySelector('#widget-pin');
      const opacity = document.querySelector('#widget-opacity');
      pin.click();
      await sleep(150);
      opacity.value = '100';
      opacity.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(200);
      return true;
    })()`)
    const state = {
      ...initial,
      interactions: {
        ...interaction,
        alwaysOnTopAfterUnpin,
        actualOpacityAfterChange,
        restoredPinned: win.isAlwaysOnTop(),
        restoredOpacity: win.getOpacity(),
        restoredOpacityPercent: config.opacityPercent
      }
    }
    if (smokeStateFile) {
      fs.mkdirSync(path.dirname(smokeStateFile), { recursive: true })
      fs.writeFileSync(smokeStateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    }
    console.log(`WIDGET_SMOKE ${JSON.stringify(state)}`)
  } catch (error) {
    console.error(`WIDGET_SMOKE_ERROR ${error.message}`)
    process.exitCode = 1
  } finally {
    app.quit()
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  registerIpc()

  app.whenReady().then(async () => {
    const args = parseArgs(process.argv.slice(app.isPackaged ? 1 : 2))
    smokeOutput = args['smoke-output'] ? path.resolve(String(args['smoke-output'])) : null
    smokeStateFile = args['smoke-state'] ? path.resolve(String(args['smoke-state'])) : null
    if (smokeOutput) {
      try {
        await app.whenReady()
      } catch {
        // already ready
      }
    }
    loadConfig()
    if (args.width) config.width = Math.round(clamp(args.width, MIN_WIDTH, 2400))
    if (args.height) config.height = Math.round(clamp(args.height, MIN_HEIGHT, 1800))
    try {
      await startBackend(args)
      createWindow(args)
    } catch (error) {
      console.error(`[desktop] 启动失败：${error.message}`)
      if (smokeOutput) {
        try {
          if (smokeStateFile) {
            fs.mkdirSync(path.dirname(smokeStateFile), { recursive: true })
            fs.writeFileSync(smokeStateFile, `${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`, 'utf8')
          }
        } catch {
          // ignore
        }
      } else {
        dialog.showErrorBox('v2rayN 网络拓扑启动失败', error.message)
      }
      app.quit()
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && backendUrl) createWindow({})
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', (event) => {
    if (cleanedUp) return
    if (runtime) {
      event.preventDefault()
      if (cleaningUp) return
      cleaningUp = true
      Promise.resolve(runtime.stop())
        .catch(() => {})
        .finally(() => {
          runtime = null
          cleaningUp = false
          cleanedUp = true
          app.quit()
        })
    } else {
      persistConfig()
      cleanedUp = true
    }
  })

  app.on('will-quit', () => {
    persistConfig()
  })
}
