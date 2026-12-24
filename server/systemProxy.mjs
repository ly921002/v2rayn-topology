import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const IS_WINDOWS = process.platform === 'win32'
const REG_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const DEFAULT_BACKUP_FILE = path.join(os.tmpdir(), 'v2rayn-topology-system-proxy-backup.json')

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function effectiveTapHost(tapHost) {
  if (!tapHost || tapHost === '0.0.0.0' || tapHost === '::') return '127.0.0.1'
  return tapHost
}

/**
 * Replace only the local v2rayN inbound port inside a Windows ProxyServer value.
 * Handles values such as `127.0.0.1:10808`,
 * `http=127.0.0.1:10808;https=127.0.0.1:10808` and `http://127.0.0.1:10808`.
 * Non-local or differently-configured proxies are left untouched.
 */
export function rewriteProxyServer(server, upstreamPort, tapPort, tapHost = '127.0.0.1') {
  if (typeof server !== 'string' || !server.trim()) return { changed: false, server: server || '' }
  const upstream = Number(upstreamPort)
  const tap = Number(tapPort)
  if (!Number.isInteger(upstream) || !Number.isInteger(tap)) return { changed: false, server }
  const targetHost = effectiveTapHost(tapHost)
  let changed = false
  const pattern = /(^|[=;\s])((?:https?:\/\/|socks5h?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])):(\d+)(?=$|[;,\s])/gi
  const rewritten = server.replace(pattern, (match, prefix, hostPart, portText) => {
    if (Number(portText) !== upstream) return match
    changed = true
    return `${prefix}${hostPart}:${tap}`
  })
  const result = changed ? rewritten : server
  return { changed: changed && result !== server, server: result }
}

export function proxyServerPointsToTap(server, tapPort, tapHost = '127.0.0.1') {
  if (typeof server !== 'string' || !server.trim()) return false
  const tap = Number(tapPort)
  const targetHost = escapeRegExp(effectiveTapHost(tapHost))
  const pattern = new RegExp(
    `(^|[=;\\s])(?:https?:\\/\\/|socks5h?:\\/\\/)?(?:127\\.0\\.0\\.1|localhost|\\[::1\\]|${targetHost}):${tap}(?=$|[;,\\s])`,
    'i'
  )
  return pattern.test(server)
}

function runPowerShell(script, extraEnv = {}) {
  if (!IS_WINDOWS) return { ok: false, stdout: '', stderr: 'not windows' }
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
    env: { ...process.env, ...extraEnv }
  })
  if (result.error) return { ok: false, stdout: result.stdout || '', stderr: result.error.message }
  return { ok: result.status === 0, stdout: result.stdout || '', stderr: result.stderr || '' }
}

export function readSystemProxy() {
  if (!IS_WINDOWS) return { supported: false, proxyEnable: 0, proxyServer: '', proxyOverride: '' }
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$p = Get-ItemProperty -Path '${REG_KEY}' -ErrorAction Stop`,
    '[pscustomobject]@{ proxyEnable = [int]$p.ProxyEnable; proxyServer = [string]$p.ProxyServer; proxyOverride = [string]$p.ProxyOverride } | ConvertTo-Json -Compress'
  ].join('; ')
  const result = runPowerShell(script)
  if (!result.ok) throw new Error((result.stderr || '读取系统代理失败').trim().slice(0, 400))
  const text = result.stdout.replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}'
  const parsed = JSON.parse(text)
  return {
    supported: true,
    proxyEnable: Number(parsed.proxyEnable) ? 1 : 0,
    proxyServer: String(parsed.proxyServer || ''),
    proxyOverride: String(parsed.proxyOverride || '')
  }
}

export function writeSystemProxy({ proxyEnable, proxyServer }) {
  if (!IS_WINDOWS) return { ok: false, error: '仅 Windows 支持自动切换系统代理' }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$key = "' + REG_KEY + '"',
    "New-ItemProperty -Path $key -Name ProxyEnable -Value ([int]$env:TOPO_PROXY_ENABLE) -PropertyType DWord -Force | Out-Null",
    "if ($env:TOPO_PROXY_SERVER_PRESENT -eq '1') { New-ItemProperty -Path $key -Name ProxyServer -Value $env:TOPO_PROXY_SERVER -PropertyType String -Force | Out-Null }",
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class TopologyWinInet { [DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength); }'",
    '[TopologyWinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null',
    '[TopologyWinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null',
    "Write-Output 'OK'"
  ].join('; ')
  const result = runPowerShell(script, {
    TOPO_PROXY_ENABLE: proxyEnable ? '1' : '0',
    TOPO_PROXY_SERVER: String(proxyServer ?? ''),
    TOPO_PROXY_SERVER_PRESENT: proxyServer === undefined || proxyServer === null ? '0' : '1'
  })
  if (!result.ok || !result.stdout.includes('OK')) {
    return { ok: false, error: (result.stderr || '写入系统代理失败').trim().slice(0, 500) }
  }
  return { ok: true }
}

function readBackup(file) {
  try {
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed?.original || typeof parsed.appliedProxyServer !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

function writeBackup(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

function removeBackup(file) {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file)
  } catch {
    // ignore
  }
}

export class SystemProxyController {
  constructor({
    tapHost = '127.0.0.1',
    tapPort = 10809,
    upstreamPort = 10808,
    backupFile = DEFAULT_BACKUP_FILE,
    logger = console
  } = {}) {
    this.supported = IS_WINDOWS
    this.tapHost = effectiveTapHost(tapHost)
    this.tapPort = Number(tapPort)
    this.upstreamPort = Number(upstreamPort)
    this.backupFile = backupFile
    this.logger = logger
    this.active = false
    this.original = null
    this.appliedProxyServer = null
    this.current = null
    this.error = null
    this.message = ''
  }

  _readFresh() {
    try {
      const state = readSystemProxy()
      if (state.supported) {
        this.current = state
        this.error = null
      }
      return state
    } catch (error) {
      this.error = error.message
      return null
    }
  }

  async init() {
    if (!this.supported) {
      this.message = '仅 Windows 支持自动接管系统代理'
      return
    }
    const current = this._readFresh()
    if (!current) return
    const backup = readBackup(this.backupFile)
    if (!backup) return
    if (
      backup.original &&
      (current.proxyServer === backup.appliedProxyServer ||
        (Number(current.proxyEnable) === 1 && proxyServerPointsToTap(current.proxyServer, this.tapPort, this.tapHost)))
    ) {
      const restored = writeSystemProxy({
        proxyEnable: backup.original.proxyEnable,
        proxyServer: backup.original.proxyServer
      })
      if (restored.ok) {
        this.current = { ...current, proxyEnable: Number(backup.original.proxyEnable) ? 1 : 0, proxyServer: String(backup.original.proxyServer || '') }
        this.message = '检测到上次异常退出，已恢复系统代理'
        this.logger.warn?.(`[系统代理] ${this.message}：${backup.original.proxyServer}`)
        removeBackup(this.backupFile)
      }
    } else {
      // The user or another tool changed the proxy while this app was not running.
      removeBackup(this.backupFile)
    }
  }

  async autoTakeover() {
    if (!this.supported) return { ok: false, error: '仅 Windows 支持自动接管系统代理' }
    const current = this._readFresh()
    if (!current) return { ok: false, error: this.error || '读取系统代理失败' }
    if (Number(current.proxyEnable) !== 1 || !current.proxyServer) {
      this.message = `系统代理未启用（当前 ProxyEnable=${current.proxyEnable}），未自动接管`
      return { ok: false, skipped: true, error: this.message }
    }
    if (current.proxyServer === this.appliedProxyServer && this.active) {
      return { ok: true, active: true, already: true, message: this.message }
    }
    const rewritten = rewriteProxyServer(current.proxyServer, this.upstreamPort, this.tapPort, this.tapHost)
    if (!rewritten.changed) {
      if (proxyServerPointsToTap(current.proxyServer, this.tapPort, this.tapHost)) {
        this.message = `系统代理已指向采集端口 ${this.tapHost}:${this.tapPort}`
        return { ok: false, skipped: true, error: this.message }
      }
      this.message = `系统代理当前指向 ${current.proxyServer}，不是 v2rayN 入站端口 ${this.upstreamPort}，未自动接管`
      return { ok: false, skipped: true, error: this.message }
    }
    return this._apply(current, rewritten.server)
  }

  async takeOver({ automatic = false } = {}) {
    if (!this.supported) return { ok: false, active: false, error: '仅 Windows 支持接管系统代理' }
    const current = this._readFresh()
    if (!current) return { ok: false, active: false, error: this.error || '读取系统代理失败' }
    if (Number(current.proxyEnable) !== 1) {
      return {
        ok: false,
        active: false,
        error: 'Windows 系统代理当前未启用。请先在 v2rayN 或 Windows 设置中开启系统代理（指向 127.0.0.1:' + this.upstreamPort + '）后再试。'
      }
    }
    if (this.active && current.proxyServer === this.appliedProxyServer) {
      return { ok: true, active: true, already: true, message: this.message, original: this.original }
    }
    const rewritten = rewriteProxyServer(current.proxyServer, this.upstreamPort, this.tapPort, this.tapHost)
    if (!rewritten.changed) {
      return {
        ok: false,
        active: false,
        error:
          current.proxyServer && proxyServerPointsToTap(current.proxyServer, this.tapPort, this.tapHost)
            ? `系统代理已经指向采集端口 ${current.proxyServer}`
            : `系统代理当前为「${current.proxyServer || '未设置'}」，未发现本机 v2rayN 入站端口 ${this.upstreamPort}。请先把系统代理指向 127.0.0.1:${this.upstreamPort}，或手动把浏览器/应用的代理设为 ${this.tapHost}:${this.tapPort}。`
      }
    }
    return this._apply(current, rewritten.server)
  }

  _apply(current, targetProxyServer) {
    const original = {
      proxyEnable: Number(current.proxyEnable) ? 1 : 0,
      proxyServer: current.proxyServer,
      proxyOverride: current.proxyOverride
    }
    const backupSaved = writeBackup(this.backupFile, {
      original,
      appliedProxyServer: targetProxyServer,
      tapHost: this.tapHost,
      tapPort: this.tapPort,
      upstreamPort: this.upstreamPort,
      pid: process.pid,
      startedAt: new Date().toISOString()
    })
    const result = writeSystemProxy({ proxyEnable: original.proxyEnable, proxyServer: targetProxyServer })
    if (!result.ok) {
      if (backupSaved) removeBackup(this.backupFile)
      this.error = result.error
      return { ok: false, active: false, error: `写入系统代理失败：${result.error}` }
    }
    this.active = true
    this.original = original
    this.appliedProxyServer = targetProxyServer
    this.current = { ...current, proxyEnable: original.proxyEnable, proxyServer: targetProxyServer }
    this.error = null
    this.message = `系统代理已接管：${original.proxyServer} → ${targetProxyServer}`
    this.logger.log?.(`[系统代理] ${this.message}（服务正常退出时会自动恢复）`)
    return {
      ok: true,
      active: true,
      original,
      appliedProxyServer: targetProxyServer,
      message: this.message
    }
  }

  async release({ silent = false } = {}) {
    if (!this.supported) return { ok: true, active: false, restored: false }
    if (!this.active) {
      const backup = readBackup(this.backupFile)
      if (!backup) return { ok: true, active: false, restored: false }
      this.original = backup.original
      this.appliedProxyServer = backup.appliedProxyServer
    }
    const original = this.original
    const applied = this.appliedProxyServer
    if (!original || !applied) {
      this.active = false
      removeBackup(this.backupFile)
      return { ok: true, active: false, restored: false }
    }
    const current = this._readFresh()
    if (!current || current.proxyServer !== applied) {
      // Someone else changed the setting while we were running; do not
      // overwrite their choice with a stale value.
      this.active = false
      this.original = null
      this.appliedProxyServer = null
      removeBackup(this.backupFile)
      this.message = '检测到系统代理已被其他程序修改，未覆盖当前设置'
      return { ok: true, active: false, restored: false, message: this.message }
    }
    const result = writeSystemProxy({ proxyEnable: original.proxyEnable, proxyServer: original.proxyServer })
    if (!result.ok) {
      this.error = result.error
      return { ok: false, active: this.active, error: `恢复系统代理失败：${result.error}` }
    }
    this.active = false
    this.original = null
    this.appliedProxyServer = null
    this.error = null
    this.current = { ...current, proxyEnable: original.proxyEnable, proxyServer: original.proxyServer }
    removeBackup(this.backupFile)
    this.message = `系统代理已恢复：${original.proxyServer}`
    if (!silent) this.logger.log?.(`[系统代理] ${this.message}`)
    return { ok: true, active: false, restored: true, original, message: this.message }
  }

  getStatus({ refresh = false } = {}) {
    if (!this.supported) {
      return {
        supported: false,
        active: false,
        canTakeover: false,
        current: null,
        tap: { host: this.tapHost, port: this.tapPort },
        upstreamPort: this.upstreamPort,
        message: '仅 Windows 支持自动接管系统代理'
      }
    }
    if (refresh) this._readFresh()
    const current = this.current
    let canTakeover = Boolean(this.active)
    if (!this.active && current && Number(current.proxyEnable) === 1 && current.proxyServer) {
      canTakeover = rewriteProxyServer(current.proxyServer, this.upstreamPort, this.tapPort, this.tapHost).changed
    }
    return {
      supported: true,
      active: this.active,
      canTakeover,
      current: current
        ? { proxyEnable: current.proxyEnable, proxyServer: current.proxyServer }
        : null,
      original:
        this.active && this.original
          ? { proxyEnable: this.original.proxyEnable, proxyServer: this.original.proxyServer }
          : null,
      appliedProxyServer: this.appliedProxyServer,
      tap: { host: this.tapHost, port: this.tapPort },
      upstreamPort: this.upstreamPort,
      message: this.message,
      error: this.error
    }
  }
}

export const __test__ = { effectiveTapHost, readBackup, writeBackup, removeBackup }
