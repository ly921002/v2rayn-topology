import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'
import { parseIpAddress } from './geo.mjs'

function normalizeHostname(host) {
  let value = String(host || '').trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  if (value.endsWith('.')) value = value.slice(0, -1)
  if (!value) return ''
  if (isIP(value)) return value
  const ascii = domainToASCII(value)
  return ascii || value
}

function asArray(value) {
  if (value === undefined || value === null || value === '') return []
  return Array.isArray(value) ? value : [value]
}

function compilePorts(spec) {
  if (spec === undefined || spec === null || spec === '') return null
  const ranges = []
  for (const rawPart of String(spec).split(',')) {
    const part = rawPart.trim()
    if (!part) continue
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part)
    if (rangeMatch) {
      let start = Number(rangeMatch[1])
      let end = Number(rangeMatch[2])
      if (start > end) [start, end] = [end, start]
      if (start >= 0 && end <= 65535) ranges.push([start, end])
    } else if (/^\d+$/.test(part)) {
      const port = Number(part)
      if (port >= 0 && port <= 65535) ranges.push([port, port])
    }
  }
  return ranges.length ? ranges : null
}

function portMatches(ranges, port) {
  if (!ranges) return true
  const numeric = Number(port)
  if (!Number.isFinite(numeric)) return false
  return ranges.some(([start, end]) => numeric >= start && numeric <= end)
}

function compileDomainEntries(list) {
  return asArray(list).map((rawEntry) => {
    const entry = String(rawEntry || '').trim()
    const colon = entry.indexOf(':')
    const prefix = colon > 0 ? entry.slice(0, colon).toLowerCase() : ''
    const value = colon > 0 ? entry.slice(colon + 1) : entry
    if (prefix === 'full') return { kind: 'full', value: value.toLowerCase() }
    if (prefix === 'domain') return { kind: 'domain', value: value.toLowerCase() }
    if (prefix === 'keyword') return { kind: 'keyword', value: value.toLowerCase() }
    if (prefix === 'regexp') {
      try {
        return { kind: 'regexp', value: value, regex: new RegExp(value, 'i') }
      } catch {
        return { kind: 'never' }
      }
    }
    if (prefix === 'geosite') return { kind: 'geosite', value }
    if (prefix === 'ext') return { kind: 'never' }
    // Xray treats an unprefixed domain value as a plain keyword.
    return { kind: 'keyword', value: entry.toLowerCase() }
  }).filter((entry) => entry && entry.kind !== 'never')
}

function compileIpEntry(rawEntry) {
  const entry = String(rawEntry || '').trim()
  if (!entry) return null
  if (entry.toLowerCase().startsWith('geoip:')) {
    return { kind: 'geoip', value: entry.slice(6) }
  }
  if (entry.toLowerCase().startsWith('ext:')) return null
  const [ipPartRaw, prefixPart] = entry.split('/')
  const ipPart = ipPartRaw.trim()
  const address = parseIpAddress(ipPart)
  if (!address) return null
  const bits = address.family === 4 ? 32 : 128
  let prefix = bits
  if (prefixPart !== undefined && prefixPart !== '') {
    prefix = Number(prefixPart)
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null
  }
  const fullMask = (1n << BigInt(bits)) - 1n
  const hostBits = BigInt(bits - prefix)
  const mask = hostBits === BigInt(bits) ? 0n : fullMask ^ ((1n << hostBits) - 1n)
  return { kind: 'cidr', family: address.family, net: address.value & mask, mask }
}

function compileIpEntries(list) {
  return asArray(list).map(compileIpEntry).filter(Boolean)
}

function normalizeAddress(address) {
  if (!address) return null
  if (address.family === 6 && address.value >= 0xffff00000000n && address.value <= 0xffffffffffffn) {
    return { family: 4, value: address.value & 0xffffffffn }
  }
  return address
}

function ipMatches(entries, ip, geo) {
  const address = normalizeAddress(typeof ip === 'string' ? parseIpAddress(ip) : ip)
  if (!address) return false
  for (const entry of entries) {
    if (entry.kind === 'geoip') {
      if (geo && geo.matchIp(entry.value, address)) return true
    } else if (entry.kind === 'cidr') {
      if (entry.family !== address.family) continue
      if ((address.value & entry.mask) === entry.net) return true
    }
  }
  return false
}

function domainMatches(entries, host, geo) {
  if (!host) return false
  const name = normalizeHostname(host)
  if (!name) return false
  for (const entry of entries) {
    if (entry.kind === 'geosite') {
      if (geo && geo.matchSite(entry.value, name)) return true
    } else if (entry.kind === 'full') {
      if (name === entry.value) return true
    } else if (entry.kind === 'domain') {
      if (name === entry.value || name.endsWith(`.${entry.value}`)) return true
    } else if (entry.kind === 'keyword') {
      if (name.includes(entry.value)) return true
    } else if (entry.kind === 'regexp') {
      entry.regex.lastIndex = 0
      if (entry.regex.test(name)) return true
    }
  }
  return false
}

function summarizeEntries(entries, prefix = '') {
  const values = entries.map((entry) => (prefix && !String(entry).includes(':') ? `${prefix}${entry}` : String(entry)))
  if (values.length === 0) return ''
  if (values.length === 1) return values[0]
  return `${values[0]} 等 ${values.length} 项`
}

export function describeRulePayload(rule) {
  const parts = []
  const match = rule?.match || rule || {}
  const domain = asArray(match.domain)
  const ip = asArray(match.ip)
  const protocols = asArray(match.protocol)
  const inboundTags = asArray(match.inboundTag)
  if (inboundTags.length > 0 && inboundTags.every((tag) => /dns/i.test(String(tag)))) {
    return `Xray 内置 DNS 分流 (${inboundTags.join(', ')})`
  }
  if (domain.length > 0) parts.push(summarizeEntries(domain))
  if (ip.length > 0) parts.push(summarizeEntries(ip))
  if (match.network) {
    if (match.port) parts.push(`${String(match.network).toLowerCase()}:${match.port}`)
    else parts.push(String(match.network).toLowerCase())
  } else if (match.port) {
    parts.push(`port:${match.port}`)
  }
  if (protocols.length > 0) parts.push(`protocol:${protocols.join(',')}`)
  if (inboundTags.length > 0) parts.push(`inbound:${inboundTags.join(',')}`)
  const source = asArray(match.source)
  if (source.length > 0) parts.push(`source:${summarizeEntries(source)}`)
  if (match.sourcePort) parts.push(`sourcePort:${match.sourcePort}`)
  return parts.length > 0 ? parts.join(' · ') : '全部流量'
}

function compileRule(rule, index) {
  const match = rule.match || rule
  const domains = compileDomainEntries(match.domain)
  const ips = compileIpEntries(match.ip)
  const sources = compileIpEntries(match.source)
  const protocols = asArray(match.protocol).map((item) => String(item).toLowerCase())
  const inboundTags = asArray(match.inboundTag).map((item) => String(item))
  const networks = String(match.network || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  const compiled = {
    index,
    raw: rule,
    remark: rule.label || rule.remark || '',
    sourceRemark: rule.remark || '',
    outboundTag: rule.outboundTag || '',
    domains,
    ips,
    sources,
    protocols,
    inboundTags,
    networks,
    ports: compilePorts(match.port),
    sourcePorts: compilePorts(match.sourcePort),
    payload: Object.prototype.hasOwnProperty.call(rule, 'payload') ? String(rule.payload ?? '') : describeRulePayload(rule)
  }
  compiled.hasDomain = compiled.domains.length > 0
  compiled.hasIp = compiled.ips.length > 0
  compiled.hasSource = compiled.sources.length > 0
  compiled.hasConditions = Boolean(
    compiled.hasDomain ||
      compiled.hasIp ||
      compiled.hasSource ||
      compiled.networks.length ||
      compiled.ports ||
      compiled.sourcePorts ||
      compiled.protocols.length ||
      compiled.inboundTags.length
  )
  return compiled
}

export class RoutingEngine {
  constructor({ routing, outbounds, inboundTag, geo = null }) {
    this.geo = geo
    this.routing = routing || { rules: [] }
    this.outbounds = Array.isArray(outbounds) && outbounds.length ? outbounds : [
      { tag: 'proxy', label: 'v2rayN', kind: 'proxy' }
    ]
    this.outboundByTag = new Map(this.outbounds.map((outbound) => [outbound.tag, outbound]))
    this.defaultInboundTag = inboundTag || 'socks'
    this.rules = (this.routing.rules || []).map((rule, index) => compileRule(rule, index))
  }

  _ruleMatches(rule, input) {
    if (rule.networks.length > 0) {
      const network = String(input.network || 'tcp').toLowerCase()
      if (!rule.networks.includes(network)) return false
    }
    if (rule.ports && !portMatches(rule.ports, input.destPort)) return false
    if (rule.sourcePorts && !portMatches(rule.sourcePorts, input.sourcePort)) return false
    if (rule.inboundTags.length > 0) {
      const inbound = String(input.inboundTag || this.defaultInboundTag)
      if (!rule.inboundTags.includes(inbound)) return false
    }
    if (rule.hasSource) {
      if (!input.sourceIP || !ipMatches(rule.sources, input.sourceIP, this.geo)) return false
    }
    if (rule.protocols.length > 0) {
      const facts = new Set((input.protocols || []).map((item) => String(item).toLowerCase()))
      if (!rule.protocols.some((protocol) => facts.has(protocol))) return false
    }
    if (rule.hasDomain) {
      const host = input.host || (input.destHost && !isIP(input.destHost) ? input.destHost : '')
      if (!domainMatches(rule.domains, host, this.geo)) return false
    }
    if (rule.hasIp) {
      let candidateIp = input.destIP || ''
      if (!candidateIp && input.destHost && isIP(input.destHost)) candidateIp = input.destHost
      if (!candidateIp || !ipMatches(rule.ips, candidateIp, this.geo)) return false
    }
    if (!rule.hasConditions) {
      // An empty field rule would be invalid in Xray; do not let it swallow all
      // traffic while reading an unexpected config.
      return false
    }
    return true
  }

  classify(input) {
    for (const rule of this.rules) {
      if (this._ruleMatches(rule, input)) {
        const outbound = this.outboundByTag.get(rule.outboundTag) || {
          tag: rule.outboundTag || 'unknown',
          label: rule.outboundTag || '未知出口',
          kind: 'other'
        }
        return {
          matched: true,
          rule,
          index: rule.index,
          outboundTag: outbound.tag,
          outbound,
          ruleLabel: rule.remark || `规则 #${rule.index + 1}`,
          rulePayload: rule.payload,
          ruleRemark: rule.sourceRemark || ''
        }
      }
    }
    const outbound = this.outbounds[0]
    return {
      matched: false,
      rule: null,
      index: -1,
      outboundTag: outbound.tag,
      outbound,
      ruleLabel: '默认路由',
      rulePayload: '未命中任何规则，使用第一个出站',
      ruleRemark: ''
    }
  }
}

export const __test__ = {
  compilePorts,
  compileDomainEntries,
  compileIpEntries,
  normalizeHostname,
  normalizeAddress
}
