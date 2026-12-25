import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const CORE_VERSION_CACHE = new Map()
const BUILTIN_PROTOCOLS = new Set(['freedom', 'blackhole', 'dns', 'loopback'])
const BUILTIN_OUTBOUND_TAGS = new Set(['proxy', 'direct', 'block'])

/**
 * v2rayN 7.25.x turns a routing rule that targets a specific profile alias
 * into an extra Xray outbound tag of the form
 *   `${profileIndexId}-proxy-${profileRemarks}`
 * while guiNDB.db keeps only the alias (profileRemarks) on the rule.
 */
function parseCustomOutboundTag(tag) {
  const value = String(tag || '')
  if (BUILTIN_OUTBOUND_TAGS.has(value)) return null
  const match = /^(\d+)-proxy-(.+)$/s.exec(value)
  if (!match) return null
  return { profileId: match[1], alias: match[2], tag: value }
}

function canonicalOutboundTag(tag) {
  const parsed = parseCustomOutboundTag(tag)
  return parsed ? parsed.alias : String(tag || '')
}

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

function isV2rayNDirectory(dir) {
  if (!dir) return false
  try {
    return (
      fs.existsSync(path.join(dir, 'guiConfigs', 'guiNConfig.json')) ||
      fs.existsSync(path.join(dir, 'binConfigs', 'config.json'))
    )
  } catch {
    return false
  }
}

function knownCandidates() {
  const home = os.homedir()
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const candidates = []
  if (process.platform === 'win32') {
    for (const drive of ['D', 'C', 'E']) {
      candidates.push(`${drive}:\\v2rayN-windows-64`, `${drive}:\\v2rayN`, `${drive}:\\Tools\\v2rayN-windows-64`)
      candidates.push(`${drive}:\\Program Files\\v2rayN-windows-64`, `${drive}:\\Program Files\\v2rayN`)
    }
  }
  candidates.push(
    path.join(home, 'v2rayN-windows-64'),
    path.join(home, 'Desktop', 'v2rayN-windows-64'),
    path.join(home, 'Downloads', 'v2rayN-windows-64'),
    path.join(localAppData, 'v2rayN'),
    path.join(localAppData, 'Programs', 'v2rayN'),
    '/opt/v2rayN',
    '/usr/local/share/v2rayN'
  )
  return candidates
}

function runningV2rayNPaths() {
  if (process.platform !== 'win32') return []
  const script =
    "Get-Process v2rayN,xray -ErrorAction SilentlyContinue | Select-Object -First 4 -ExpandProperty Path"
  try {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true
    })
    if (result.status !== 0 || !result.stdout) return []
    const paths = []
    for (const line of result.stdout.split(/\r?\n/)) {
      const exe = line.trim()
      if (!exe) continue
      const dir = path.dirname(exe)
      paths.push(exe.toLowerCase().endsWith('xray.exe') ? path.dirname(dir) : dir)
      paths.push(path.dirname(dir))
    }
    return paths
  } catch {
    return []
  }
}

export function detectV2rayNDir(cliDir) {
  const candidates = []
  if (cliDir) candidates.push(cliDir)
  if (process.env.V2RAYN_HOME) candidates.push(process.env.V2RAYN_HOME)
  if (process.env.V2RAYN_PATH) candidates.push(process.env.V2RAYN_PATH)
  candidates.push(...runningV2rayNPaths())
  candidates.push(...knownCandidates())
  const seen = new Set()
  for (const raw of candidates) {
    if (!raw) continue
    const resolved = path.resolve(String(raw).replace(/^"|"$/g, ''))
    const key = resolved.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (isV2rayNDirectory(resolved)) return resolved
  }
  return null
}

function locateConfigFiles(dir) {
  const guiConfigPath = path.join(dir, 'guiConfigs', 'guiNConfig.json')
  const dbPath = path.join(dir, 'guiConfigs', 'guiNDB.db')
  const configCandidates = [
    path.join(dir, 'binConfigs', 'config.json'),
    path.join(dir, 'config.json')
  ]
  const configPath = configCandidates.find((candidate) => fs.existsSync(candidate)) || null
  return {
    configPath,
    guiConfigPath: fs.existsSync(guiConfigPath) ? guiConfigPath : null,
    dbPath: fs.existsSync(dbPath) ? dbPath : null,
    geositePath: fs.existsSync(path.join(dir, 'bin', 'geosite.dat'))
      ? path.join(dir, 'bin', 'geosite.dat')
      : null,
    geoipPath: fs.existsSync(path.join(dir, 'bin', 'geoip.dat'))
      ? path.join(dir, 'bin', 'geoip.dat')
      : null
  }
}

async function readDatabase(dbPath, selectedIndexId) {
  if (!dbPath) return { available: false, error: 'guiNDB.db 不存在', profile: null, route: null }
  let DatabaseSync
  try {
    ;({ DatabaseSync } = await import('node:sqlite'))
  } catch (error) {
    return { available: false, error: `当前 Node 不支持 node:sqlite: ${error.message}`, profile: null, route: null }
  }
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    let profile = null
    if (selectedIndexId) {
      profile = db
        .prepare(
          'SELECT IndexId, ConfigType, CoreType, Remarks, Address, Port, Network, StreamSecurity, IsSub, Subid, Sni FROM ProfileItem WHERE IndexId = ? LIMIT 1'
        )
        .get(String(selectedIndexId))
    }
    if (!profile) {
      profile = db
        .prepare(
          'SELECT IndexId, ConfigType, CoreType, Remarks, Address, Port, Network, StreamSecurity, IsSub, Subid, Sni FROM ProfileItem ORDER BY rowid DESC LIMIT 1'
        )
        .get()
    }
    const route = db
      .prepare('SELECT Id, Remarks, RuleSet, RuleNum, Enabled, IsActive, DomainStrategy FROM RoutingItem WHERE IsActive = 1 LIMIT 1')
      .get()
    const routeCount = db.prepare('SELECT COUNT(*) AS count FROM RoutingItem WHERE Enabled = 1').get()
    return {
      available: true,
      error: null,
      profile: profile ? { ...profile } : null,
      route: route ? { ...route } : null,
      routeCount: Number(routeCount?.count || 0)
    }
  } catch (error) {
    return { available: false, error: error.message, profile: null, route: null }
  } finally {
    try {
      db?.close()
    } catch {
      // ignore close failures on a read-only handle
    }
  }
}

function getCoreVersion(dir) {
  const candidates = [
    path.join(dir, 'bin', 'xray', 'xray.exe'),
    path.join(dir, 'bin', 'xray', 'xray'),
    path.join(dir, 'xray.exe')
  ]
  const exe = candidates.find((candidate) => fs.existsSync(candidate))
  if (!exe) return { name: 'Xray', version: null }
  let mtime = 0
  try {
    mtime = fs.statSync(exe).mtimeMs
  } catch {
    // ignore
  }
  const cached = CORE_VERSION_CACHE.get(exe)
  if (cached && cached.mtime === mtime) return cached.value
  let version = null
  try {
    const result = spawnSync(exe, ['version'], { encoding: 'utf8', timeout: 2500, windowsHide: true })
    const line = String(result.stdout || result.stderr || '').split(/\r?\n/)[0].trim()
    const match = /^Xray\s+([^\s]+)/i.exec(line)
    if (match) version = match[1]
  } catch {
    // ignore version probe failures
  }
  const value = { name: 'Xray', version }
  CORE_VERSION_CACHE.set(exe, { mtime, value })
  return value
}

function arrayOf(value) {
  if (value === undefined || value === null || value === '') return []
  return Array.isArray(value) ? value : [value]
}

function normalizeGeneratedMatch(raw) {
  return {
    network: raw.network ?? undefined,
    port: raw.port ?? undefined,
    domain: raw.domain ?? undefined,
    ip: raw.ip ?? undefined,
    source: raw.source ?? undefined,
    sourcePort: raw.sourcePort ?? undefined,
    inboundTag: raw.inboundTag ?? undefined,
    protocol: raw.protocol ?? undefined
  }
}

function normalizeDbMatch(raw) {
  return {
    network: raw.Network ?? raw.network ?? undefined,
    port: raw.Port ?? raw.port ?? undefined,
    domain: raw.Domain ?? raw.domain ?? undefined,
    ip: raw.Ip ?? raw.ip ?? undefined,
    source: raw.Source ?? raw.source ?? undefined,
    sourcePort: raw.SourcePort ?? raw.sourcePort ?? undefined,
    inboundTag: raw.InboundTag ?? raw.inboundTag ?? undefined,
    protocol: raw.Protocol ?? raw.protocol ?? undefined
  }
}

function normalizedSignature(match, outboundTag) {
  const network = String(match.network ?? '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .sort()
    .join(',')
  return [
    canonicalOutboundTag(outboundTag).toLowerCase(),
    String(match.port ?? ''),
    network,
    JSON.stringify(arrayOf(match.domain).map(String)),
    JSON.stringify(arrayOf(match.ip).map(String)),
    JSON.stringify(arrayOf(match.protocol).map((item) => String(item).toLowerCase())),
    JSON.stringify(arrayOf(match.inboundTag).map(String)),
    JSON.stringify(arrayOf(match.source).map(String))
  ].join('|')
}

function looseSignature(match, outboundTag) {
  return [
    canonicalOutboundTag(outboundTag).toLowerCase(),
    String(match.port ?? ''),
    String(match.network ?? '').toLowerCase(),
    JSON.stringify(arrayOf(match.domain).map(String)),
    JSON.stringify(arrayOf(match.ip).map(String))
  ].join('|')
}

function buildOutbounds(rawOutbounds, profile, rawRules = []) {
  const firstRuleByTag = new Map()
  rawRules.forEach((rule, index) => {
    const tag = rule?.outboundTag
    if (tag && !firstRuleByTag.has(tag)) firstRuleByTag.set(tag, index + 1)
  })
  const outbounds = []
  for (let index = 0; index < rawOutbounds.length; index++) {
    const raw = rawOutbounds[index] || {}
    const tag = raw.tag || `outbound-${index + 1}`
    const protocol = String(raw.protocol || '').toLowerCase()
    let kind = 'other'
    if (protocol === 'freedom') kind = 'direct'
    else if (protocol === 'blackhole') kind = 'block'
    else if (protocol === 'dns') kind = 'dns'
    else if (!BUILTIN_PROTOCOLS.has(protocol)) kind = 'proxy'
    const settings = raw.settings || {}
    const server = settings.vnext?.[0] || settings.servers?.[0] || null
    const parsedAlias = kind === 'proxy' ? parseCustomOutboundTag(tag) : null
    const ruleNumber = parsedAlias ? firstRuleByTag.get(tag) || null : null
    outbounds.push({
      tag,
      label: tag,
      kind,
      protocol,
      alias: parsedAlias?.alias || null,
      customAlias: Boolean(parsedAlias),
      ruleNumber,
      ruleCode: ruleNumber ? `规则 #${ruleNumber}` : null,
      address: server?.address || null,
      port: server?.port ?? null
    })
  }

  // Prefer the regular "proxy" outbound as the main selected node; custom
  // rule-target outbounds are additional, rule-specific exits.
  let proxyTag = outbounds.find((item) => item.kind === 'proxy' && !item.customAlias && item.tag === 'proxy')?.tag || null
  if (!proxyTag) proxyTag = outbounds.find((item) => item.kind === 'proxy' && !item.customAlias)?.tag || null
  if (!proxyTag) proxyTag = outbounds.find((item) => item.kind === 'proxy')?.tag || null

  for (const outbound of outbounds) {
    if (outbound.kind === 'direct') {
      outbound.label = '直连'
      outbound.address = null
      outbound.port = null
    } else if (outbound.kind === 'block') {
      outbound.label = '拦截'
      outbound.address = null
      outbound.port = null
    } else if (outbound.kind === 'dns') {
      outbound.label = 'DNS'
      outbound.address = null
      outbound.port = null
    } else if (outbound.kind === 'proxy') {
      if (outbound.customAlias) {
        // Strip the generated `${profileId}-proxy-` prefix and show the
        // concrete v2rayN profile alias (e.g. "🇺🇸 US-vl-cdn-oracle").
        outbound.label = outbound.alias || outbound.tag
      } else if (outbound.tag === proxyTag) {
        outbound.label = profile?.Remarks ? String(profile.Remarks).trim() : outbound.tag
        if (!outbound.address) outbound.address = profile?.Address || null
        if (outbound.port === null) outbound.port = profile?.Port ?? null
      } else {
        outbound.label = outbound.tag
      }
    }
  }
  return { outbounds, proxyTag }
}

function versionFromGui(guiConfig) {
  if (!guiConfig || typeof guiConfig !== 'object') return null
  const direct = guiConfig.Version || guiConfig.version
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  return null
}

export async function loadV2rayNContext(dir) {
  const files = locateConfigFiles(dir)
  if (!files.configPath) throw new Error(`在 ${dir} 中找不到 binConfigs/config.json 或 config.json`)
  const config = readJson(files.configPath)
  let guiConfig = {}
  if (files.guiConfigPath) {
    try {
      guiConfig = readJson(files.guiConfigPath)
    } catch {
      guiConfig = {}
    }
  }
  const db = await readDatabase(files.dbPath, guiConfig.IndexId)
  const rawOutbounds = Array.isArray(config.outbounds) ? config.outbounds : []
  const inbounds = Array.isArray(config.inbounds) ? config.inbounds : []
  // The client-facing mixed/socks inbound is normally first. Prefer one that is
  // not an internal DNS/module inbound.
  const primaryInbound =
    inbounds.find((inbound) => ['mixed', 'socks', 'http'].includes(String(inbound.protocol).toLowerCase())) ||
    inbounds[0] ||
    null
  const rawRules = Array.isArray(config.routing?.rules) ? config.routing.rules : []
  const { outbounds, proxyTag } = buildOutbounds(rawOutbounds, db.profile, rawRules)
  const dbRules = []
  let dbRuleParseError = null
  if (db.route?.RuleSet) {
    try {
      const parsed = JSON.parse(db.route.RuleSet)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && item.Enabled !== false && item.Enabled !== 0) {
            dbRules.push({ ...item, _match: normalizeDbMatch(item), _outboundTag: item.OutboundTag ?? item.outboundTag ?? '' })
          }
        }
      }
    } catch (error) {
      dbRuleParseError = error.message
    }
  }
  const usedDbRules = new Set()
  const rules = rawRules.map((rawRule, index) => {
    const match = normalizeGeneratedMatch(rawRule)
    const outboundTag = rawRule.outboundTag || ''
    const parsedCustomOutbound = parseCustomOutboundTag(outboundTag)
    const customAlias = Boolean(parsedCustomOutbound)
    let dbIndex = dbRules.findIndex(
      (candidate) =>
        !usedDbRules.has(candidate) &&
        normalizedSignature(candidate._match, candidate._outboundTag) === normalizedSignature(match, outboundTag)
    )
    if (dbIndex < 0) {
      dbIndex = dbRules.findIndex(
        (candidate) =>
          !usedDbRules.has(candidate) &&
          looseSignature(candidate._match, candidate._outboundTag) === looseSignature(match, outboundTag)
      )
    }
    let remark = ''
    let dbRuleId = null
    if (dbIndex >= 0) {
      const dbRule = dbRules[dbIndex]
      usedDbRules.add(dbRule)
      remark = String(dbRule.Remarks || '').trim()
      dbRuleId = dbRule.Id || null
    } else {
      const inboundTags = arrayOf(match.inboundTag)
      if (inboundTags.some((tag) => /dns/i.test(String(tag)))) remark = 'Xray 内置 DNS 规则'
    }
    return {
      index,
      outboundTag,
      remark,
      dbRuleId,
      customAlias,
      alias: parsedCustomOutbound?.alias || null,
      match,
      raw: rawRule
    }
  })
  const parseErrors = []
  if (dbRuleParseError) parseErrors.push(`RoutingItem.RuleSet 解析失败: ${dbRuleParseError}`)
  if (db.error) parseErrors.push(`SQLite: ${db.error}`)
  return {
    ok: true,
    dir,
    files,
    generatedAt: new Date().toISOString(),
    core: getCoreVersion(dir),
    v2rayNVersion: versionFromGui(guiConfig),
    inbound: primaryInbound
      ? {
          tag: primaryInbound.tag || 'socks',
          listen: primaryInbound.listen || '127.0.0.1',
          port: Number(primaryInbound.port || 10808),
          protocol: primaryInbound.protocol || 'mixed',
          sniffing: primaryInbound.sniffing || null
        }
      : { tag: 'socks', listen: '127.0.0.1', port: 10808, protocol: 'mixed', sniffing: null },
    outbounds,
    proxyTag,
    routing: {
      domainStrategy: config.routing?.domainStrategy || db.route?.DomainStrategy || 'AsIs',
      rules
    },
    activeRoute: {
      id: db.route?.Id || null,
      name: db.route?.Remarks ? String(db.route.Remarks).trim() : 'v2rayN 路由',
      enabledRuleCount: dbRules.length || rules.length,
      profileCount: db.routeCount ?? null,
      domainStrategy: config.routing?.domainStrategy || db.route?.DomainStrategy || 'AsIs'
    },
    activeProfile: db.profile
      ? {
          indexId: db.profile.IndexId || null,
          remarks: db.profile.Remarks ? String(db.profile.Remarks).trim() : String(proxyTag || 'v2rayN'),
          address: db.profile.Address || null,
          port: db.profile.Port ?? null,
          network: db.profile.Network || null,
          security: db.profile.StreamSecurity || null,
          configType: db.profile.ConfigType ?? null,
          source: 'guiNDB.db'
        }
      : {
          indexId: guiConfig.IndexId || null,
          remarks: String(proxyTag || 'v2rayN'),
          address: outbounds.find((item) => item.tag === proxyTag)?.address || null,
          port: outbounds.find((item) => item.tag === proxyTag)?.port || null,
          network: null,
          security: null,
          configType: null,
          source: 'generated config'
        },
    dbAvailable: db.available,
    warnings: parseErrors,
    configMtimeMs: (() => {
      try {
        return fs.statSync(files.configPath).mtimeMs
      } catch {
        return 0
      }
    })()
  }
}

export function publicMeta(context, extra = {}) {
  if (!context) {
    return {
      ok: false,
      detected: false,
      error: '未检测到 v2rayN，请用 --v2rayn-dir 指定安装目录',
      warnings: [],
      ...extra
    }
  }
  return {
    ok: true,
    detected: true,
    dir: context.dir,
    generatedAt: context.generatedAt,
    core: context.core,
    v2rayNVersion: context.v2rayNVersion,
    inbound: context.inbound,
    outbounds: context.outbounds,
    proxyTag: context.proxyTag,
    activeRoute: {
      name: context.activeRoute.name,
      enabledRuleCount: context.activeRoute.enabledRuleCount,
      profileCount: context.activeRoute.profileCount,
      domainStrategy: context.activeRoute.domainStrategy
    },
    activeProfile: {
      indexId: context.activeProfile.indexId,
      remarks: context.activeProfile.remarks,
      address: context.activeProfile.address,
      port: context.activeProfile.port,
      network: context.activeProfile.network,
      security: context.activeProfile.security,
      source: context.activeProfile.source
    },
    ruleCount: context.routing.rules.length,
    rules: context.routing.rules.map((rule) => ({
      index: rule.index,
      outboundTag: rule.outboundTag,
      remark: rule.remark || '',
      label: rule.label || '',
      alias: rule.alias || null,
      customAlias: Boolean(rule.customAlias)
    })),
    dbAvailable: context.dbAvailable,
    warnings: context.warnings,
    ...extra
  }
}

export const __test__ = {
  parseCustomOutboundTag,
  canonicalOutboundTag,
  normalizedSignature,
  looseSignature,
  buildOutbounds
}
