import fs from 'node:fs'
import { isIP } from 'node:net'

/**
 * Minimal read-only reader for the protobuf datasets shipped with v2rayN
 * (`bin/geosite.dat` and `bin/geoip.dat`).
 *
 * v2rayN/Xray already ships these files. Loading only the categories that are
 * referenced by the active routing profile keeps memory bounded while still
 * matching rules such as `geosite:google` or `geoip:cn` accurately.
 */

function readVarint(buf, start) {
  let value = 0
  let multiplier = 1
  let pos = start
  while (pos < buf.length) {
    const byte = buf[pos++]
    value += (byte & 0x7f) * multiplier
    if ((byte & 0x80) === 0) return [value, pos]
    multiplier *= 128
    if (multiplier > Number.MAX_SAFE_INTEGER) break
  }
  throw new RangeError('invalid protobuf varint')
}

function* fields(buf) {
  let pos = 0
  while (pos < buf.length) {
    let tag
    ;[tag, pos] = readVarint(buf, pos)
    const field = Math.floor(tag / 8)
    const wire = tag & 7
    if (field === 0) break
    if (wire === 0) {
      let value
      ;[value, pos] = readVarint(buf, pos)
      yield [field, value]
    } else if (wire === 1) {
      if (pos + 8 > buf.length) break
      yield [field, buf.subarray(pos, pos + 8)]
      pos += 8
    } else if (wire === 2) {
      let len
      ;[len, pos] = readVarint(buf, pos)
      if (pos + len > buf.length) break
      yield [field, buf.subarray(pos, pos + len)]
      pos += len
    } else if (wire === 5) {
      if (pos + 4 > buf.length) break
      yield [field, buf.subarray(pos, pos + 4)]
      pos += 4
    } else {
      break
    }
  }
}

function normalizeHostname(host) {
  let value = String(host || '').trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  if (value.endsWith('.')) value = value.slice(0, -1)
  return value
}

function bytesToBigInt(buf) {
  let value = 0n
  for (const byte of buf) value = (value << 8n) | BigInt(byte)
  return value
}

export function parseIpAddress(input) {
  if (typeof input !== 'string') return null
  let value = input.trim()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  const zoneIndex = value.indexOf('%')
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex)
  const family = isIP(value)
  if (family === 4) {
    const parts = value.split('.').map(Number)
    return {
      family: 4,
      value: (BigInt(parts[0]) << 24n) | (BigInt(parts[1]) << 16n) | (BigInt(parts[2]) << 8n) | BigInt(parts[3])
    }
  }
  if (family === 6) return { family: 6, value: ipv6ToBigInt(value) }
  return null
}

function ipv6ToBigInt(input) {
  let value = input.toLowerCase()
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':')
    const octets = value
      .slice(lastColon + 1)
      .split('.')
      .map(Number)
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    value = `${value.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = value.split('::')
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : []
  const right = halves.length > 1 && halves[1] ? halves[1].split(':').filter(Boolean) : []
  const groups = halves.length > 1 ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left
  let result = 0n
  for (let i = 0; i < 8; i++) result = (result << 16n) | BigInt(parseInt(groups[i] || '0', 16))
  return result
}

function cidrToRange(bytes, prefix) {
  const bits = bytes.length === 4 ? 32 : 128
  const full = (1n << BigInt(bits)) - 1n
  const hostBits = BigInt(bits - Math.min(Math.max(prefix, 0), bits))
  const mask = full ^ ((1n << hostBits) - 1n)
  const base = bytesToBigInt(bytes)
  const start = base & mask
  const end = start | (full ^ mask)
  return [start, end]
}

function mergeRanges(ranges) {
  if (ranges.length === 0) return ranges
  ranges.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const merged = [ranges[0].slice()]
  for (let i = 1; i < ranges.length; i++) {
    const [start, end] = ranges[i]
    const last = merged[merged.length - 1]
    if (start <= last[1] + 1n) {
      if (end > last[1]) last[1] = end
    } else {
      merged.push([start, end])
    }
  }
  return merged
}

function rangeContains(ranges, value) {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const [start, end] = ranges[mid]
    if (value < start) hi = mid - 1
    else if (value > end) lo = mid + 1
    else return true
  }
  return false
}

const PRIVATE_CIDRS = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '::/128',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
  'ff00::/8'
]

function buildPrivateEntry() {
  const v4 = []
  const v6 = []
  for (const cidr of PRIVATE_CIDRS) {
    const [addr, prefixText] = cidr.split('/')
    const parsed = parseIpAddress(addr)
    if (!parsed) continue
    const prefix = Number(prefixText)
    const byteLength = parsed.family === 4 ? 4 : 16
    const bytes = Buffer.alloc(byteLength)
    let value = parsed.value
    for (let i = byteLength - 1; i >= 0; i--) {
      bytes[i] = Number(value & 0xffn)
      value >>= 8n
    }
    const range = cidrToRange(bytes, prefix)
    ;(parsed.family === 4 ? v4 : v6).push(range)
  }
  return { v4: mergeRanges(v4), v6: mergeRanges(v6), inverse: false }
}

export class GeoRepository {
  constructor({ geositePath, geoipPath } = {}) {
    this.geositePath = geositePath || null
    this.geoipPath = geoipPath || null
    this.errors = []
    this._siteIndex = null
    this._ipIndex = null
    this._siteCache = new Map()
    this._ipCache = new Map()
    this._privateFallback = buildPrivateEntry()
  }

  _buildIndex(file, label) {
    const index = new Map()
    if (!file) return index
    try {
      if (!fs.existsSync(file)) {
        this.errors.push(`${label}: ${file} 不存在`)
        return index
      }
      const raw = fs.readFileSync(file)
      for (const [field, entry] of fields(raw)) {
        if (field !== 1 || !Buffer.isBuffer(entry)) continue
        let code = null
        for (const [innerField, value] of fields(entry)) {
          if (innerField === 1 && Buffer.isBuffer(value)) {
            code = value.toString('utf8').trim().toUpperCase()
            break
          }
        }
        if (code) index.set(code, entry)
      }
    } catch (error) {
      this.errors.push(`${label}: ${error.message}`)
    }
    return index
  }

  _siteIndexMap() {
    if (!this._siteIndex) this._siteIndex = this._buildIndex(this.geositePath, 'geosite')
    return this._siteIndex
  }

  _ipIndexMap() {
    if (!this._ipIndex) this._ipIndex = this._buildIndex(this.geoipPath, 'geoip')
    return this._ipIndex
  }

  _parseSite(code, payload) {
    const matcher = {
      code,
      full: new Set(),
      suffix: new Set(),
      keywords: [],
      regexps: [],
      entries: 0
    }
    for (const [field, domainBuf] of fields(payload)) {
      if (field !== 2 || !Buffer.isBuffer(domainBuf)) continue
      let type = 0
      let value = ''
      for (const [innerField, innerValue] of fields(domainBuf)) {
        if (innerField === 1 && typeof innerValue === 'number') type = innerValue
        else if (innerField === 2 && Buffer.isBuffer(innerValue)) value = innerValue.toString('utf8')
      }
      value = value.trim().toLowerCase()
      if (!value) continue
      matcher.entries++
      if (type === 3) matcher.full.add(value)
      else if (type === 2) matcher.suffix.add(value)
      else if (type === 1) {
        try {
          matcher.regexps.push(new RegExp(value, 'i'))
        } catch {
          // Ignore expressions unsupported by the host JS engine.
        }
      } else {
        matcher.keywords.push(value)
      }
    }
    return matcher
  }

  _getSite(category) {
    const key = String(category || '').trim().toUpperCase()
    if (!key) return null
    if (this._siteCache.has(key)) return this._siteCache.get(key)
    const payload = this._siteIndexMap().get(key)
    const matcher = payload ? this._parseSite(key, payload) : null
    this._siteCache.set(key, matcher)
    return matcher
  }

  hasSite(category) {
    return Boolean(this._getSite(category))
  }

  matchSite(category, host) {
    const raw = String(category || '').trim()
    // Attribute filters (e.g. geosite:google@cn) are uncommon in v2rayN
    // generated profiles. Treat an unknown attribute-qualified key as no match
    // instead of silently widening it to the whole category.
    if (raw.includes('@')) return false
    const matcher = this._getSite(raw)
    if (!matcher) return false
    const name = normalizeHostname(host)
    if (!name) return false
    if (matcher.full.has(name)) return true
    let suffix = name
    while (suffix) {
      if (matcher.suffix.has(suffix)) return true
      const dot = suffix.indexOf('.')
      if (dot < 0) break
      suffix = suffix.slice(dot + 1)
    }
    for (const keyword of matcher.keywords) if (name.includes(keyword)) return true
    for (const regexp of matcher.regexps) {
      regexp.lastIndex = 0
      if (regexp.test(name)) return true
    }
    return false
  }

  _parseIp(code, payload) {
    const entry = { code, v4: [], v6: [], inverse: false, entries: 0 }
    for (const [field, value] of fields(payload)) {
      if (field === 1 && Buffer.isBuffer(value)) {
        // Some builds place the country code after CIDRs; index construction
        // already found it. Nothing to store here.
      } else if (field === 2 && Buffer.isBuffer(value)) {
        let ipBytes = null
        let prefix = 0
        for (const [innerField, innerValue] of fields(value)) {
          if (innerField === 1 && Buffer.isBuffer(innerValue)) ipBytes = innerValue
          else if (innerField === 2 && typeof innerValue === 'number') prefix = innerValue
        }
        if (!ipBytes || (ipBytes.length !== 4 && ipBytes.length !== 16)) continue
        const range = cidrToRange(ipBytes, prefix)
        ;(ipBytes.length === 4 ? entry.v4 : entry.v6).push(range)
        entry.entries++
      } else if (field === 3 && typeof value === 'number') {
        entry.inverse = Boolean(value)
      }
    }
    entry.v4 = mergeRanges(entry.v4)
    entry.v6 = mergeRanges(entry.v6)
    return entry
  }

  _getIp(category) {
    const key = String(category || '').trim().toUpperCase()
    if (!key) return null
    if (this._ipCache.has(key)) return this._ipCache.get(key)
    const payload = this._ipIndexMap().get(key)
    let matcher = payload ? this._parseIp(key, payload) : null
    if (!matcher && key === 'PRIVATE') matcher = this._privateFallback
    this._ipCache.set(key, matcher)
    return matcher
  }

  hasIp(category) {
    return Boolean(this._getIp(category))
  }

  matchIp(category, ip) {
    let raw = String(category || '').trim()
    let negate = false
    if (raw.startsWith('!')) {
      negate = true
      raw = raw.slice(1)
    }
    const matcher = this._getIp(raw)
    if (!matcher) return false
    const address = typeof ip === 'string' ? parseIpAddress(ip) : ip
    if (!address) return false
    let { family, value } = address
    if (family === 6 && value >= 0xffff00000000n && value <= 0xffffffffffffn) {
      family = 4
      value &= 0xffffffffn
    }
    // An IPv4 address never matches IPv6 data, and vice versa.
    const hit = family === 4 ? rangeContains(matcher.v4, value) : rangeContains(matcher.v6, value)
    const result = matcher.inverse ? !hit : hit
    return negate ? !result : result
  }

  diagnostics() {
    return {
      geositePath: this.geositePath,
      geoipPath: this.geoipPath,
      siteCategoriesLoaded: [...this._siteCache.keys()],
      ipCategoriesLoaded: [...this._ipCache.keys()],
      errors: [...this.errors]
    }
  }
}
