import dgram from 'node:dgram'
import net from 'node:net'

const API = process.env.TOPOLOGY_API || 'http://127.0.0.1:4173'
const TAP_HOST = process.env.TAP_HOST || '127.0.0.1'
const TAP_PORT = Number(process.env.TAP_PORT || 10809)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readReply(socket, buffer, needed) {
  return new Promise((resolve, reject) => {
    let data = buffer
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('SOCKS5 TCP reply timeout'))
    }, 6000)
    const onData = (chunk) => {
      data = Buffer.concat([data, chunk])
      if (data.length >= needed) {
        cleanup()
        socket.pause()
        resolve(data)
      }
    }
    const onError = (error) => {
      cleanup()
      reject(error)
    }
    const cleanup = () => {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onError)
    }
    socket.on('data', onData)
    socket.once('error', onError)
    socket.resume()
  })
}

function parseSocksTarget(data) {
  const atyp = data[3]
  if (atyp === 1) return { host: `${data[4]}.${data[5]}.${data[6]}.${data[7]}`, port: data.readUInt16BE(8), length: 10 }
  if (atyp === 3) {
    const len = data[4]
    return { host: data.subarray(5, 5 + len).toString('utf8'), port: data.readUInt16BE(5 + len), length: 5 + len + 2 }
  }
  throw new Error(`unexpected address type ${atyp}`)
}

function encodeUdpPacket(host, port, payload) {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    throw new Error('UDP self-test only encodes IPv4 here')
  }
  return Buffer.concat([Buffer.from([0, 0, 0, 1, ...parts, (port >> 8) & 0xff, port & 0xff]), payload])
}

function parseUdpPacket(packet) {
  if (!packet || packet.length < 10 || packet[0] !== 0 || packet[1] !== 0 || packet[2] !== 0) return null
  if (packet[3] !== 1) return null
  return {
    host: `${packet[4]}.${packet[5]}.${packet[6]}.${packet[7]}`,
    port: packet.readUInt16BE(8),
    payload: packet.subarray(10)
  }
}

async function main() {
  const health = await fetch(`${API}/api/health`).then((response) => response.json()).catch(() => null)
  if (!health?.ok) throw new Error(`服务未运行：${API}`)
  if (!health.tap?.enabled) throw new Error('采集代理未启用')

  // Local UDP echo target. Going through v2rayN's freedom outbound should work
  // for loopback targets in the default direct-private rule.
  const echo = dgram.createSocket('udp4')
  await new Promise((resolve) => echo.bind(0, '127.0.0.1', resolve))
  const echoPort = echo.address().port
  echo.on('message', (message, remote) => echo.send(Buffer.concat([Buffer.from('echo:'), message]), remote.port, remote.address))

  const clientUdp = dgram.createSocket('udp4')
  await new Promise((resolve) => clientUdp.bind(0, '127.0.0.1', resolve))
  const clientPort = clientUdp.address().port
  const control = net.connect({ host: TAP_HOST, port: TAP_PORT })
  control.setNoDelay(true)
  await new Promise((resolve, reject) => {
    control.once('connect', resolve)
    control.once('error', reject)
  })

  try {
    control.write(Buffer.from([5, 1, 0]))
    let reply = await readReply(control, Buffer.alloc(0), 2)
    if (reply[0] !== 5 || reply[1] !== 0) throw new Error('SOCKS5 no-auth handshake failed')
    control.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]))
    reply = await readReply(control, reply.subarray(2), 4)
    let offset = 0
    if (reply[0] !== 5) throw new Error('invalid UDP ASSOCIATE reply')
    if (reply[1] !== 0) throw new Error(`UDP ASSOCIATE rejected with code 0x${reply[1].toString(16)}`)
    const relay = parseSocksTarget(reply)
    control.pause()

    const payload = Buffer.from(`udp-topology-${Date.now()}`)
    const responsePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        clientUdp.off('message', onMessage)
        reject(new Error('UDP response timeout'))
      }, 6000)
      const onMessage = (message) => {
        clearTimeout(timer)
        clientUdp.off('message', onMessage)
        resolve(message)
      }
      clientUdp.on('message', onMessage)
    })
    clientUdp.send(encodeUdpPacket('127.0.0.1', echoPort, payload), relay.port, relay.host)
    const response = await responsePromise
    const parsed = parseUdpPacket(response)
    if (!parsed) throw new Error('invalid UDP response header')
    if (parsed.payload.toString() !== `echo:${payload}`) throw new Error(`unexpected UDP payload: ${parsed.payload}`)

    // Give the snapshot one SSE/aggregation tick, then verify the UDP flow.
    let entry = null
    for (let attempt = 0; attempt < 20 && !entry; attempt++) {
      const snapshot = await fetch(`${API}/api/snapshot`).then((r) => r.json())
      entry = snapshot.connections.find(
        (conn) => conn.metadata.type === 'UDP' && conn.metadata.destinationPort === echoPort && conn.metadata.sourcePort === clientPort
      )
      if (!entry) await sleep(120)
    }
    if (!entry) throw new Error('UDP flow did not appear in /api/snapshot')
    if (entry.upload < payload.length) throw new Error('UDP upload byte counter was not updated')
    if (entry.download < parsed.payload.length) throw new Error('UDP download byte counter was not updated')
    if (entry.chains[0] !== '直连') throw new Error(`127.0.0.1 UDP 应命中直连，实际为 ${entry.chains[0]}（${entry.rule}）`)
    console.log('UDP flow:', {
      id: entry.id,
      host: entry.metadata.host,
      destPort: entry.metadata.destinationPort,
      rule: entry.rule,
      outbound: entry.chains[0],
      upload: entry.upload,
      download: entry.download
    })

    control.destroy()
    await sleep(450)
    const after = await fetch(`${API}/api/snapshot`).then((r) => r.json())
    const leftover = after.connections.find((conn) => conn.id === entry.id)
    if (leftover) throw new Error('UDP flow was not removed after closing the control connection')
    console.log('✔ SOCKS5 UDP ASSOCIATE 采集、选路、计数与控制连接关闭清理全部通过')
  } finally {
    try {
      control.destroy()
    } catch {
      // ignore
    }
    try {
      clientUdp.close()
    } catch {
      // ignore
    }
    try {
      echo.close()
    } catch {
      // ignore
    }
  }
}

main().catch((error) => {
  console.error(`udp-selftest 失败：${error.message}`)
  process.exitCode = 1
})
