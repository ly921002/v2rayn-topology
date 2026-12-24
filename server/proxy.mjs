import net, { isIP } from 'node:net'
import dgram from 'node:dgram'
import { domainToASCII } from 'node:url'
import { parseIpAddress } from './geo.mjs'

const HANDSHAKE_TIMEOUT_MS = 12000
const MAX_HTTP_HEADER_BYTES = 64 * 1024
const MAX_SNIFF_BYTES = 16 * 1024
const UDP_FLOW_IDLE_MS = 60000

function normalizeRemote(address) {
  if (!address) return 'Unknown'
  return address.startsWith('::ffff:') ? address.slice(7) : address
}

function formatAuthorityHost(host) {
  let value = String(host || '').trim()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  return value
}

function parseAuthority(authority, defaultPort) {
  const value = String(authority || '').trim()
  if (!value) throw new Error('empty authority')
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end < 0) throw new Error('invalid IPv6 authority')
    const host = value.slice(1, end)
    const rest = value.slice(end + 1)
    const port = rest.startsWith(':') ? Number(rest.slice(1)) : defaultPort
    return { host, port }
  }
  const lastColon = value.lastIndexOf(':')
  if (lastColon > -1 && value.indexOf(':') === lastColon) {
    const port = Number(value.slice(lastColon + 1))
    if (Number.isFinite(port)) return { host: value.slice(0, lastColon), port }
  }
  return { host: value, port: defaultPort }
}

function readSome(socket, timeoutMs = HANDSHAKE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(Object.assign(new Error('handshake timeout'), { code: 'ETIMEDOUT' }))
    }, timeoutMs)
    const onData = (chunk) => {
      if (settled) return
      settled = true
      cleanup()
      // Pause after each chunk; the caller resumes through the next read.
      socket.pause()
      resolve(chunk)
    }
    const onError = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(Object.assign(new Error('socket closed during handshake'), { code: 'ECLOSED' }))
    }
    const cleanup = () => {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('end', onEnd)
      socket.off('close', onEnd)
    }
    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('end', onEnd)
    socket.once('close', onEnd)
    socket.resume()
  })
}

class HandshakeReader {
  constructor(socket) {
    this.socket = socket
    this.buffer = Buffer.alloc(0)
  }

  async ensure(need, timeoutMs = HANDSHAKE_TIMEOUT_MS) {
    if (typeof need === 'function') {
      while (!need(this.buffer)) await this._read(timeoutMs)
    } else {
      while (this.buffer.length < need) await this._read(timeoutMs)
    }
  }

  async _read(timeoutMs) {
    const chunk = await readSome(this.socket, timeoutMs)
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
  }

  consume(length) {
    const result = this.buffer.subarray(0, length)
    this.buffer = this.buffer.subarray(length)
    return result
  }

  takeAll() {
    const result = this.buffer
    this.buffer = Buffer.alloc(0)
    return result
  }
}

function encodedPort(port) {
  const value = Number(port)
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`invalid port: ${port}`)
  return Buffer.from([(value >> 8) & 0xff, value & 0xff])
}

function encodeSocksTarget(host, port) {
  const target = formatAuthorityHost(host)
  const family = isIP(target)
  let address
  if (family === 4) {
    address = Buffer.from([1, ...target.split('.').map(Number)])
  } else if (family === 6) {
    const parsed = parseIpAddress(target)
    const bytes = Buffer.alloc(16)
    let value = parsed.value
    for (let i = 15; i >= 0; i--) {
      bytes[i] = Number(value & 0xffn)
      value >>= 8n
    }
    address = Buffer.concat([Buffer.from([4]), bytes])
  } else {
    const ascii = domainToASCII(target) || target
    const encoded = Buffer.from(ascii, 'ascii')
    if (encoded.length > 255) throw new Error('destination domain is too long')
    address = Buffer.concat([Buffer.from([3, encoded.length]), encoded])
  }
  return Buffer.concat([address, encodedPort(port)])
}

function encodeIpv6Bytes(bytes) {
  const groups = []
  for (let i = 0; i < 8; i++) groups.push(bytes.readUInt16BE(i * 2).toString(16))
  return groups.join(':')
}

function encodeUdpAssociateReply(address, port) {
  const parsed = parseIpAddress(address)
  if (!parsed) throw new Error(`invalid UDP relay address: ${address}`)
  const bytes = Buffer.alloc(parsed.family === 4 ? 4 : 16)
  let value = parsed.value
  for (let i = bytes.length - 1; i >= 0; i--) {
    bytes[i] = Number(value & 0xffn)
    value >>= 8n
  }
  return Buffer.concat([Buffer.from([0x05, 0x00, 0x00, parsed.family === 4 ? 0x01 : 0x04]), bytes, encodedPort(port)])
}

function encodeSocksUdpDatagram(host, port, payload) {
  return Buffer.concat([Buffer.from([0x00, 0x00, 0x00]), encodeSocksTarget(host, port), payload])
}

function parseSocksUdpDatagram(buffer) {
  if (!buffer || buffer.length < 4) return null
  if (buffer[0] !== 0 || buffer[1] !== 0) return null
  if (buffer[2] !== 0) return null // fragmentation is not supported
  const target = readSocksTargetFromRequest(buffer)
  if (!target) return null
  return {
    host: target.host,
    isDomain: target.isDomain,
    port: target.port,
    payload: buffer.subarray(target.length)
  }
}

function normalizeUdpHost(host) {
  let value = formatAuthorityHost(host).toLowerCase()
  if (value.endsWith('.')) value = value.slice(0, -1)
  return value
}

function decodeSocksReply(buffer) {
  const rep = buffer[1]
  const atyp = buffer[3]
  if (atyp === 1) return 10
  if (atyp === 4) return 22
  if (atyp === 3) return 4 + 1 + buffer[4] + 2
  throw Object.assign(new Error('invalid SOCKS5 reply address type'), { code: 'EPROTO' })
}

function socksErrorReply(error) {
  switch (error?.code) {
    case 'ECONNREFUSED':
      return 0x05
    case 'ENETUNREACH':
      return 0x03
    case 'EHOSTUNREACH':
      return 0x04
    case 'ETIMEDOUT':
      return 0x06
    default:
      return 0x01
  }
}

async function connectThroughSocks(host, port, upstreamHost, upstreamPort) {
  const socket = net.connect({ host: upstreamHost, port: upstreamPort, allowHalfOpen: true })
  socket.setNoDelay(true)
  try {
    await new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.destroy()
        reject(Object.assign(new Error('upstream connect timeout'), { code: 'ETIMEDOUT' }))
      }, HANDSHAKE_TIMEOUT_MS)
      const onConnect = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.off('error', onError)
        resolve()
      }
      const onError = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.off('connect', onConnect)
        reject(error)
      }
      socket.once('connect', onConnect)
      socket.once('error', onError)
    })
    const reader = new HandshakeReader(socket)
    socket.write(Buffer.from([0x05, 0x01, 0x00]))
    await reader.ensure(2)
    const methodReply = reader.consume(2)
    if (methodReply[0] !== 0x05 || methodReply[1] !== 0x00) {
      throw Object.assign(new Error('upstream SOCKS5 did not accept no-auth'), { code: 'EPROTO' })
    }
    const request = Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), encodeSocksTarget(host, port)])
    socket.write(request)
    await reader.ensure(4)
    if (reader.buffer[3] === 3) await reader.ensure(5)
    const replyLength = decodeSocksReply(reader.buffer)
    await reader.ensure(replyLength)
    const reply = reader.consume(replyLength)
    if (reply[1] !== 0x00) {
      throw Object.assign(new Error(`upstream SOCKS5 connect failed (0x${reply[1].toString(16)})`), {
        code: 'ESOCKS',
        reply: reply[1]
      })
    }
    const leftover = reader.takeAll()
    socket.pause()
    if (leftover.length > 0) socket.unshift(leftover)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

async function openUdpAssociate(upstreamHost, upstreamPort) {
  const socket = net.connect({ host: upstreamHost, port: upstreamPort })
  socket.setNoDelay(true)
  try {
    await new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.destroy()
        reject(Object.assign(new Error('upstream UDP ASSOCIATE connect timeout'), { code: 'ETIMEDOUT' }))
      }, HANDSHAKE_TIMEOUT_MS)
      const onConnect = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.off('error', onError)
        resolve()
      }
      const onError = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.off('connect', onConnect)
        reject(error)
      }
      socket.once('connect', onConnect)
      socket.once('error', onError)
    })
    const reader = new HandshakeReader(socket)
    socket.write(Buffer.from([0x05, 0x01, 0x00]))
    await reader.ensure(2)
    const methodReply = reader.consume(2)
    if (methodReply[0] !== 0x05 || methodReply[1] !== 0x00) {
      throw Object.assign(new Error('upstream SOCKS5 did not accept no-auth for UDP'), { code: 'EPROTO' })
    }
    socket.write(Buffer.from([0x05, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))
    await reader.ensure(4)
    if (reader.buffer[3] === 3) await reader.ensure(5)
    const replyLength = decodeSocksReply(reader.buffer)
    await reader.ensure(replyLength)
    const reply = reader.consume(replyLength)
    if (reply[1] !== 0x00) {
      throw Object.assign(new Error(`upstream SOCKS5 UDP ASSOCIATE failed (0x${reply[1].toString(16)})`), {
        code: 'ESOCKS',
        reply: reply[1]
      })
    }
    const target = readSocksTargetFromRequest(reply)
    if (!target || !target.port) {
      throw Object.assign(new Error('upstream SOCKS5 UDP relay returned an invalid address'), { code: 'EPROTO' })
    }
    let relayHost = target.host
    if (relayHost === '0.0.0.0' || relayHost === '::' || relayHost === '0:0:0:0:0:0:0:0') relayHost = upstreamHost
    const leftover = reader.takeAll()
    socket.on('data', () => {})
    socket.resume()
    socket.on('error', () => {})
    return { socket, relayHost, relayPort: target.port, leftover }
  } catch (error) {
    socket.destroy()
    throw error
  }
}

function readSocksTargetFromRequest(buffer) {
  const atyp = buffer[3]
  if (atyp === 1) {
    if (buffer.length < 10) return null
    const host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`
    return { host, isDomain: false, port: buffer.readUInt16BE(8), length: 10 }
  }
  if (atyp === 4) {
    if (buffer.length < 22) return null
    return { host: encodeIpv6Bytes(buffer.subarray(4, 20)), isDomain: false, port: buffer.readUInt16BE(20), length: 22 }
  }
  if (atyp === 3) {
    if (buffer.length < 5) return null
    const len = buffer[4]
    const total = 5 + len + 2
    if (buffer.length < total) return null
    return {
      host: buffer.subarray(5, 5 + len).toString('utf8'),
      isDomain: true,
      port: buffer.readUInt16BE(5 + len),
      length: total
    }
  }
  throw Object.assign(new Error('unsupported SOCKS5 address type'), { code: 'EPROTO' })
}

export function parseTlsClientHello(buffer, wantHost = true) {
  if (!buffer || buffer.length < 3) return { done: false }
  if (buffer[0] !== 0x16 || buffer[1] !== 0x03) return { done: true, isTls: false }
  if (buffer.length < 5) return { done: false }
  const recordLength = buffer.readUInt16BE(3)
  if (recordLength < 4 || recordLength > 18432) return { done: true, isTls: false }
  if (buffer.length < 5 + recordLength) return { done: false }
  const record = buffer.subarray(5, 5 + recordLength)
  if (record[0] !== 0x01) return { done: true, isTls: true, protocol: 'tls', sni: null }
  let pos = 4
  if (record.length < pos + 2 + 32 + 1) return { done: true, isTls: true, protocol: 'tls', sni: null }
  pos += 2 + 32
  const sessionIdLength = record[pos]
  pos += 1 + sessionIdLength
  if (pos + 2 > record.length) return { done: true, isTls: true, protocol: 'tls', sni: null }
  const cipherLength = record.readUInt16BE(pos)
  pos += 2 + cipherLength
  if (pos + 1 > record.length) return { done: true, isTls: true, protocol: 'tls', sni: null }
  const compressionLength = record[pos]
  pos += 1 + compressionLength
  if (pos + 2 > record.length) return { done: true, isTls: true, protocol: 'tls', sni: null }
  const extensionsLength = record.readUInt16BE(pos)
  pos += 2
  const extensionsEnd = Math.min(record.length, pos + extensionsLength)
  while (pos + 4 <= extensionsEnd) {
    const type = record.readUInt16BE(pos)
    const length = record.readUInt16BE(pos + 2)
    pos += 4
    if (pos + length > extensionsEnd) break
    if (type === 0x0000 && wantHost) {
      let namePos = pos
      if (length >= 2) {
        const listLength = record.readUInt16BE(namePos)
        namePos += 2
        const listEnd = Math.min(pos + length, namePos + listLength)
        while (namePos + 3 <= listEnd) {
          const nameType = record[namePos]
          const nameLength = record.readUInt16BE(namePos + 1)
          namePos += 3
          if (namePos + nameLength > listEnd) break
          if (nameType === 0) {
            const value = record.subarray(namePos, namePos + nameLength).toString('ascii')
            if (value) return { done: true, isTls: true, protocol: 'tls', sni: value }
          }
          namePos += nameLength
        }
      }
    }
    pos += length
  }
  return { done: true, isTls: true, protocol: 'tls', sni: null }
}

export function sniffClientData(buffer) {
  if (!buffer || buffer.length === 0) return { done: false }
  if (buffer[0] === 0x16) return parseTlsClientHello(buffer)
  const prefix = buffer.subarray(0, Math.min(buffer.length, 12)).toString('latin1')
  if (/^(GET|POST|HEAD|PUT|OPTIONS|CONNECT|DELETE|PATCH|TRACE) /.test(prefix)) {
    const text = buffer.subarray(0, Math.min(buffer.length, MAX_SNIFF_BYTES)).toString('latin1')
    const headerEnd = text.indexOf('\r\n\r\n')
    if (headerEnd < 0) return { done: false, isHttp: true }
    let host = null
    const head = text.slice(0, headerEnd)
    const headerStart = head.indexOf('\r\n')
    if (headerStart >= 0) {
      const headerLines = head.slice(headerStart + 2).split('\r\n')
      for (const line of headerLines) {
        const colon = line.indexOf(':')
        if (colon <= 0) continue
        if (line.slice(0, colon).trim().toLowerCase() === 'host') {
          host = parseAuthority(line.slice(colon + 1).trim(), 80).host
          break
        }
      }
    }
    return { done: true, isHttp: true, protocol: 'http', sni: host }
  }
  return { done: true, isTls: false, isHttp: false }
}

function hostFromHttpRequest(buffer) {
  const text = buffer.toString('latin1')
  const end = text.indexOf('\r\n\r\n')
  if (end < 0) return null
  const lines = text.slice(0, end).split('\r\n')
  if (!lines[0]) return null
  const [method, target, version] = lines[0].split(/\s+/)
  if (!method || !target) return null
  if (method.toUpperCase() === 'CONNECT') {
    return { type: 'connect', method, target, version: version || 'HTTP/1.1', headers: lines.slice(1) }
  }
  let host
  let port = 80
  let path = target
  let url = null
  try {
    url = new URL(target)
  } catch {
    url = null
  }
  if (url && url.protocol === 'http:') {
    host = url.hostname
    port = Number(url.port || 80)
    path = `${url.pathname || '/'}${url.search || ''}`
  } else {
    if (target.startsWith('/')) path = target
    const hostHeader = lines.slice(1).find((line) => /^host\s*:/i.test(line))
    if (!hostHeader) return null
    const parsed = parseAuthority(hostHeader.slice(hostHeader.indexOf(':') + 1).trim(), 80)
    host = parsed.host
    port = parsed.port
  }
  if (!host) return null
  return {
    type: 'http',
    method,
    target,
    version: version || 'HTTP/1.1',
    headers: lines.slice(1),
    host,
    port,
    path,
    urlHost: url?.host || null
  }
}

export class TapProxy {
  constructor({ host = '127.0.0.1', port = 10809, upstreamHost = '127.0.0.1', upstreamPort = 10808, store, logger = console } = {}) {
    this.host = host
    this.port = port
    this.upstreamHost = upstreamHost
    this.upstreamPort = upstreamPort
    this.store = store
    this.logger = logger
    this.server = null
    this.sockets = new Set()
    this.stats = { accepted: 0, active: 0, socks: 0, http: 0, errors: 0 }
  }

  async start() {
    if (this.server) return this.address()
    this.server = net.createServer({ allowHalfOpen: true }, (socket) => {
      this.stats.accepted++
      this.sockets.add(socket)
      socket.once('close', () => {
        this.sockets.delete(socket)
        this.stats.active = Math.max(0, this.stats.active - 1)
      })
      this.stats.active++
      socket.setNoDelay(true)
      this._handleClient(socket).catch((error) => {
        this.stats.errors++
        if (error.code !== 'ECLOSED' && error.code !== 'ECONNRESET') {
          this.logger.warn?.(`[tap] ${error.code || ''} ${error.message}`.trim())
        }
        socket.destroy()
      })
    })
    this.server.on('error', (error) => {
      if (error.code !== 'EADDRINUSE') this.logger.error?.(`[tap] ${error.message}`)
    })
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        this.server.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        this.server.off('error', onError)
        resolve()
      }
      this.server.once('error', onError)
      this.server.once('listening', onListening)
      this.server.listen(this.port, this.host)
    })
    return this.address()
  }

  address() {
    const info = this.server?.address()
    if (!info || typeof info === 'string') return { host: this.host, port: this.port }
    return { host: info.address, port: info.port }
  }

  async close() {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    if (!this.server) return
    const server = this.server
    this.server = null
    await new Promise((resolve) => server.close(() => resolve()))
  }

  async _handleClient(client) {
    const reader = new HandshakeReader(client)
    try {
      await reader.ensure(1)
      const first = reader.buffer[0]
      if (first === 0x05) await this._handleSocks(client, reader)
      else await this._handleHttp(client, reader)
    } catch (error) {
      if (!client.destroyed) {
        try {
          client.end()
        } catch {
          client.destroy()
        }
      }
      throw error
    }
  }

  _createState({ client, host, port, inbound }) {
    const sourceIP = normalizeRemote(client.remoteAddress)
    const literal = isIP(formatAuthorityHost(host))
    const state = {
      id: null,
      sourceIP,
      sourcePort: client.remotePort || 0,
      destHost: formatAuthorityHost(host),
      destIP: literal ? formatAuthorityHost(host) : '',
      destPort: Number(port),
      sniffedHost: '',
      protocols: [],
      network: 'tcp',
      inbound,
      upload: 0,
      download: 0,
      startedAt: Date.now(),
      sniffDone: false,
      sniffBuffer: Buffer.alloc(0),
      closed: false
    }
    if (this.store) this.store.add(state)
    return state
  }

  _processClientChunk(state, chunk) {
    if (!state || state.sniffDone || !chunk || chunk.length === 0) return
    if (state.sniffBuffer.length + chunk.length > MAX_SNIFF_BYTES) {
      state.sniffDone = true
      state.sniffBuffer = Buffer.alloc(0)
      return
    }
    state.sniffBuffer = Buffer.concat([state.sniffBuffer, chunk])
    const result = sniffClientData(state.sniffBuffer)
    if (!result.done) return
    if (result.protocol && !state.protocols.includes(result.protocol)) state.protocols.push(result.protocol)
    if (result.sni && (!state.destHost || isIP(state.destHost))) state.sniffedHost = result.sni.toLowerCase()
    state.sniffDone = true
    state.sniffBuffer = Buffer.alloc(0)
  }

  _relay(client, upstream, state, initialClientData) {
    let clientClosed = false
    let upstreamClosed = false
    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      state.closed = true
      if (this.store) this.store.remove(state.id)
      if (initialClientData?.length) initialClientData = null
    }
    const maybeCleanup = () => {
      if (clientClosed && upstreamClosed) cleanup()
    }
    if (state) {
      client.on('data', (chunk) => {
        state.upload += chunk.length
        this._processClientChunk(state, chunk)
        if (!upstream.write(chunk)) client.pause()
      })
      upstream.on('data', (chunk) => {
        state.download += chunk.length
        if (!client.write(chunk)) upstream.pause()
      })
    } else {
      client.on('data', (chunk) => {
        if (!upstream.write(chunk)) client.pause()
      })
      upstream.on('data', (chunk) => {
        if (!client.write(chunk)) upstream.pause()
      })
    }
    client.on('drain', () => upstream.resume())
    upstream.on('drain', () => client.resume())
    client.on('end', () => {
      if (!upstream.writableEnded) upstream.end()
    })
    upstream.on('end', () => {
      if (!client.writableEnded) client.end()
    })
    client.on('error', () => {
      upstream.destroy()
    })
    upstream.on('error', () => {
      client.destroy()
    })
    client.on('close', () => {
      clientClosed = true
      if (!upstreamClosed && !upstream.writableEnded) upstream.destroy()
      maybeCleanup()
    })
    upstream.on('close', () => {
      upstreamClosed = true
      if (!clientClosed && !client.writableEnded) client.destroy()
      maybeCleanup()
    })
    client.resume()
    upstream.resume()
    if (initialClientData?.length) {
      if (state) {
        state.upload += initialClientData.length
        this._processClientChunk(state, initialClientData)
      }
      upstream.write(initialClientData)
    }
  }

  async _handleSocks(client, reader) {
    this.stats.socks++
    await reader.ensure(2)
    const version = reader.consume(1)[0]
    const methodCount = reader.consume(1)[0]
    if (version !== 0x05) throw Object.assign(new Error('not SOCKS5'), { code: 'EPROTO' })
    await reader.ensure(methodCount)
    const methods = reader.consume(methodCount)
    if (!methods.includes(0x00)) {
      client.write(Buffer.from([0x05, 0xff]))
      client.end()
      return
    }
    client.write(Buffer.from([0x05, 0x00]))
    await reader.ensure(4)
    const head = reader.buffer
    if (head[0] !== 0x05) throw Object.assign(new Error('invalid SOCKS5 request'), { code: 'EPROTO' })
    const cmd = head[1]
    if (cmd !== 0x01 && cmd !== 0x03) {
      client.write(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
      client.end()
      return
    }
    let target = readSocksTargetFromRequest(reader.buffer)
    while (!target) {
      const atyp = reader.buffer[3]
      let needed = 4
      if (atyp === 1) needed = 10
      else if (atyp === 4) needed = 22
      else if (atyp === 3) needed = reader.buffer.length >= 5 ? 5 + reader.buffer[4] + 2 : 5
      else throw Object.assign(new Error('unsupported SOCKS5 address type'), { code: 'EPROTO' })
      await reader.ensure(needed)
      target = readSocksTargetFromRequest(reader.buffer)
    }
    reader.consume(target.length)
    const initialClientData = reader.takeAll()
    if (cmd === 0x03) {
      await this._handleSocksUdp(client, target)
      return
    }
    // Keep the client paused until the relay takes over.
    let upstream
    try {
      upstream = await connectThroughSocks(target.host, target.port, this.upstreamHost, this.upstreamPort)
    } catch (error) {
      const reply = error.reply ?? socksErrorReply(error)
      try {
        client.write(Buffer.from([0x05, reply, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        client.end()
      } catch {
        client.destroy()
      }
      return
    }
    const state = this._createState({ client, host: target.host, port: target.port, inbound: 'socks5' })
    client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))
    this._relay(client, upstream, state, initialClientData)
  }

  _createUdpState({ sourceIP, sourcePort, destHost, destPort }) {
    const host = formatAuthorityHost(destHost)
    const literal = isIP(host)
    const state = {
      id: null,
      sourceIP,
      sourcePort: Number(sourcePort) || 0,
      destHost: host,
      destIP: literal ? host : '',
      destPort: Number(destPort),
      sniffedHost: '',
      protocols: [],
      network: 'udp',
      inbound: 'socks5-udp',
      upload: 0,
      download: 0,
      startedAt: Date.now(),
      sniffDone: true,
      sniffBuffer: Buffer.alloc(0),
      closed: false
    }
    if (this.store) this.store.add(state)
    return state
  }

  async _handleSocksUdp(client, requestedTarget) {
    let clientUdp = null
    let upstreamUdp = null
    let control = null
    let closed = false
    let clientEndpoint = null
    let resolveClosed
    const closedPromise = new Promise((resolve) => {
      resolveClosed = resolve
    })
    const flows = new Map()
    const cleanup = () => {
      if (closed) return
      closed = true
      for (const flow of flows.values()) {
        clearTimeout(flow.timer)
        if (flow.state && !flow.state.closed) {
          flow.state.closed = true
          if (this.store) this.store.remove(flow.state.id)
        }
      }
      flows.clear()
      try {
        clientUdp?.close()
      } catch {
        // ignore
      }
      try {
        upstreamUdp?.close()
      } catch {
        // ignore
      }
      try {
        control?.destroy()
      } catch {
        // ignore
      }
      try {
        if (!client.destroyed && !client.writableEnded) client.end()
      } catch {
        // ignore
      }
      resolveClosed()
    }
    const touchFlow = (key, flow) => {
      clearTimeout(flow.timer)
      flow.timer = setTimeout(() => {
        if (flows.get(key) !== flow) return
        flows.delete(key)
        if (flow.state && !flow.state.closed) {
          flow.state.closed = true
          if (this.store) this.store.remove(flow.state.id)
        }
      }, UDP_FLOW_IDLE_MS)
      if (typeof flow.timer.unref === 'function') flow.timer.unref()
    }
    const flowKey = (host, port) => `${normalizeUdpHost(host)}:${port}`
    try {
      const association = await openUdpAssociate(this.upstreamHost, this.upstreamPort)
      control = association.socket
      control.on('close', cleanup)
      control.on('end', cleanup)
      control.on('error', cleanup)

      const clientFamily = isIP(this.host) === 6 ? 'udp6' : 'udp4'
      clientUdp = dgram.createSocket(clientFamily)
      clientUdp.on('error', cleanup)
      await new Promise((resolve, reject) => {
        const onError = (error) => reject(error)
        clientUdp.once('error', onError)
        clientUdp.bind(0, this.host, () => {
          clientUdp.off('error', onError)
          resolve()
        })
      })
      const bound = clientUdp.address()
      let advertisedHost = bound.address
      if (advertisedHost === '0.0.0.0') advertisedHost = '127.0.0.1'
      else if (advertisedHost === '::') advertisedHost = '::1'
      client.write(encodeUdpAssociateReply(advertisedHost, bound.port))

      const upstreamFamily = isIP(association.relayHost) === 6 ? 'udp6' : 'udp4'
      upstreamUdp = dgram.createSocket(upstreamFamily)
      upstreamUdp.on('error', cleanup)
      await new Promise((resolve, reject) => {
        const onError = (error) => reject(error)
        upstreamUdp.once('error', onError)
        upstreamUdp.bind(0, () => {
          upstreamUdp.off('error', onError)
          resolve()
        })
      })

      clientUdp.on('message', (message, remote) => {
        if (closed) return
        if (!clientEndpoint) {
          clientEndpoint = { address: remote.address, port: remote.port }
        } else if (remote.address !== clientEndpoint.address || remote.port !== clientEndpoint.port) {
          return
        }
        const packet = parseSocksUdpDatagram(message)
        if (!packet) return
        const key = flowKey(packet.host, packet.port)
        let flow = flows.get(key)
        if (!flow) {
          const state = this._createUdpState({
            sourceIP: normalizeRemote(clientEndpoint.address),
            sourcePort: clientEndpoint.port,
            destHost: packet.host,
            destPort: packet.port
          })
          flow = { state, timer: null }
          flows.set(key, flow)
        }
        flow.state.upload += packet.payload.length
        touchFlow(key, flow)
        try {
          upstreamUdp.send(encodeSocksUdpDatagram(packet.host, packet.port, packet.payload), association.relayPort, association.relayHost)
        } catch {
          // A failed datagram is dropped; the flow still times out on its own.
        }
      })

      upstreamUdp.on('message', (message) => {
        if (closed || !clientEndpoint) return
        const packet = parseSocksUdpDatagram(message)
        if (!packet) return
        const key = flowKey(packet.host, packet.port)
        let flow = flows.get(key)
        if (!flow) {
          const state = this._createUdpState({
            sourceIP: normalizeRemote(clientEndpoint.address),
            sourcePort: clientEndpoint.port,
            destHost: packet.host,
            destPort: packet.port
          })
          flow = { state, timer: null }
          flows.set(key, flow)
        }
        flow.state.download += packet.payload.length
        touchFlow(key, flow)
        try {
          clientUdp.send(
            encodeSocksUdpDatagram(packet.host, packet.port, packet.payload),
            clientEndpoint.port,
            clientEndpoint.address
          )
        } catch {
          // ignore client UDP send failures; TCP control close will tear down
        }
      })

      client.on('error', cleanup)
      client.on('end', cleanup)
      client.on('close', cleanup)
      client.on('data', () => {})
      client.resume()
      await closedPromise
    } catch (error) {
      try {
        client.write(Buffer.from([0x05, socksErrorReply(error), 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        client.end()
      } catch {
        // ignore
      }
      cleanup()
    }
  }

  async _handleHttp(client, reader) {
    await reader.ensure((buffer) => buffer.indexOf('\r\n\r\n') >= 0 || buffer.length > MAX_HTTP_HEADER_BYTES)
    const headerEnd = reader.buffer.indexOf('\r\n\r\n')
    if (headerEnd < 0 || headerEnd + 4 > MAX_HTTP_HEADER_BYTES) {
      client.end('HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    const headBuffer = reader.consume(headerEnd + 4)
    const initialClientData = reader.takeAll()
    const parsed = hostFromHttpRequest(headBuffer)
    if (!parsed) {
      client.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    this.stats.http++
    if (parsed.type === 'connect') {
      let target
      try {
        target = parseAuthority(parsed.target, 443)
      } catch {
        client.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      let upstream
      try {
        upstream = await connectThroughSocks(target.host, target.port, this.upstreamHost, this.upstreamPort)
      } catch {
        client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      const state = this._createState({ client, host: target.host, port: target.port, inbound: 'http-connect' })
      client.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: v2rayN-topology-tap\r\n\r\n')
      this._relay(client, upstream, state, initialClientData)
      return
    }
    // Plain HTTP proxy request: tunnel one request/response pair to preserve
    // per-connection accounting without trying to parse an HTTP pipeline.
    let upstream
    try {
      upstream = await connectThroughSocks(parsed.host, parsed.port, this.upstreamHost, this.upstreamPort)
    } catch {
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    const filteredHeaders = parsed.headers.filter(
      (line) => !/^(proxy-connection|proxy-authorization|connection|keep-alive)\s*:/i.test(line)
    )
    if (!filteredHeaders.some((line) => /^host\s*:/i.test(line))) {
      filteredHeaders.unshift(`Host: ${parsed.urlHost || parsed.host}${parsed.port && parsed.port !== 80 ? `:${parsed.port}` : ''}`)
    }
    const requestHead = `${parsed.method} ${parsed.path} ${parsed.version}\r\n${filteredHeaders.join('\r\n')}\r\nConnection: close\r\n\r\n`
    const state = this._createState({ client, host: parsed.host, port: parsed.port, inbound: 'http-proxy' })
    state.upload += Buffer.byteLength(requestHead)
    upstream.write(requestHead)
    this._relay(client, upstream, state, initialClientData)
  }
}

export const __test__ = {
  parseAuthority,
  encodeSocksTarget,
  readSocksTargetFromRequest,
  hostFromHttpRequest,
  encodeSocksUdpDatagram,
  parseSocksUdpDatagram,
  encodeUdpAssociateReply
}
