import test from 'node:test'
import assert from 'node:assert/strict'
import { isIP } from 'node:net'
import { parseIpAddress } from '../server/geo.mjs'
import { __test__, parseTlsClientHello, sniffClientData } from '../server/proxy.mjs'

function buildClientHello(host) {
  const hostBuffer = Buffer.from(host, 'ascii')
  const sniListLength = Buffer.alloc(2)
  sniListLength.writeUInt16BE(1 + 2 + hostBuffer.length)
  const sniData = Buffer.concat([sniListLength, Buffer.from([0]), Buffer.alloc(2), hostBuffer])
  sniData.writeUInt16BE(hostBuffer.length, 3)
  const extension = Buffer.concat([Buffer.from([0x00, 0x00]), Buffer.from([0x00, sniData.length]), sniData])
  const extensionsLength = Buffer.alloc(2)
  extensionsLength.writeUInt16BE(extension.length)
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]),
    Buffer.alloc(32),
    Buffer.from([0x00]), // session id length
    Buffer.from([0x00, 0x02, 0x13, 0x01]), // cipher suites
    Buffer.from([0x01, 0x00]), // compression methods
    extensionsLength,
    extension
  ])
  const handshake = Buffer.alloc(4 + body.length)
  handshake[0] = 0x01
  handshake.writeUIntBE(body.length, 1, 3)
  body.copy(handshake, 4)
  const record = Buffer.alloc(5 + handshake.length)
  record[0] = 0x16
  record[1] = 0x03
  record[2] = 0x01
  record.writeUInt16BE(handshake.length, 3)
  handshake.copy(record, 5)
  return record
}

test('parseAuthority handles hostnames, ports and bracketed IPv6', () => {
  assert.deepEqual(__test__.parseAuthority('www.google.com:443', 80), { host: 'www.google.com', port: 443 })
  assert.deepEqual(__test__.parseAuthority('example.com', 80), { host: 'example.com', port: 80 })
  assert.deepEqual(__test__.parseAuthority('[2001:db8::1]:8443', 443), { host: '2001:db8::1', port: 8443 })
  assert.deepEqual(__test__.parseAuthority('[2001:db8::1]', 443), { host: '2001:db8::1', port: 443 })
})

test('SOCKS5 target encoding and decoding for domain, IPv4 and IPv6', () => {
  const domain = __test__.encodeSocksTarget('example.com', 443)
  assert.deepEqual([...domain.subarray(0, 5)], [3, 11, 101, 120, 97])
  assert.equal(domain.length, 15)
  assert.equal(domain.readUInt16BE(13), 443)
  const request = Buffer.concat([Buffer.from([5, 1, 0]), domain])
  assert.deepEqual(__test__.readSocksTargetFromRequest(request), {
    host: 'example.com',
    isDomain: true,
    port: 443,
    length: 18
  })
  assert.equal(__test__.readSocksTargetFromRequest(request.subarray(0, 10)), null)

  const ipv4 = __test__.encodeSocksTarget('1.2.3.4', 80)
  assert.deepEqual([...ipv4], [1, 1, 2, 3, 4, 0, 80])
  const v4 = __test__.readSocksTargetFromRequest(Buffer.concat([Buffer.from([5, 1, 0]), ipv4]))
  assert.equal(v4.host, '1.2.3.4')
  assert.equal(v4.port, 80)

  const ipv6 = __test__.encodeSocksTarget('2001:db8::1', 443)
  assert.equal(ipv6.length, 19)
  assert.equal(ipv6[0], 4)
  const v6 = __test__.readSocksTargetFromRequest(Buffer.concat([Buffer.from([5, 1, 0]), ipv6]))
  assert.equal(isIP(v6.host), 6)
  assert.equal(parseIpAddress(v6.host).value, parseIpAddress('2001:db8::1').value)
  assert.equal(v6.port, 443)
})

test('HTTP proxy request parsing handles CONNECT and absolute-form GET', () => {
  const connectHead = Buffer.from('CONNECT www.google.com:443 HTTP/1.1\r\nHost: www.google.com:443\r\nProxy-Connection: keep-alive\r\n\r\n')
  const connect = __test__.hostFromHttpRequest(connectHead)
  assert.equal(connect.type, 'connect')
  assert.equal(connect.target, 'www.google.com:443')
  assert.deepEqual(connect.headers, ['Host: www.google.com:443', 'Proxy-Connection: keep-alive'])

  const getHead = Buffer.from('GET http://example.com:8080/a/b?x=1 HTTP/1.1\r\nHost: example.com:8080\r\nConnection: close\r\n\r\n')
  const get = __test__.hostFromHttpRequest(getHead)
  assert.equal(get.type, 'http')
  assert.equal(get.host, 'example.com')
  assert.equal(get.port, 8080)
  assert.equal(get.path, '/a/b?x=1')
  assert.equal(get.urlHost, 'example.com:8080')
  assert.equal(get.method, 'GET')

  const originHead = Buffer.from('POST /submit HTTP/1.1\r\nHost: example.org\r\nContent-Length: 0\r\n\r\n')
  const post = __test__.hostFromHttpRequest(originHead)
  assert.equal(post.type, 'http')
  assert.equal(post.host, 'example.org')
  assert.equal(post.port, 80)
  assert.equal(post.path, '/submit')
  assert.equal(__test__.hostFromHttpRequest(Buffer.from('garbage')), null)
})

test('TLS ClientHello SNI is extracted, incomplete records wait for more data', () => {
  const hello = buildClientHello('www.google.com')
  assert.deepEqual(parseTlsClientHello(hello), {
    done: true,
    isTls: true,
    protocol: 'tls',
    sni: 'www.google.com'
  })
  assert.deepEqual(parseTlsClientHello(hello.subarray(0, 12)), { done: false })
  assert.deepEqual(parseTlsClientHello(hello.subarray(0, 2)), { done: false })
  const noSni = buildClientHello('')
  assert.equal(parseTlsClientHello(noSni).sni, null)
  assert.deepEqual(parseTlsClientHello(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x40])), { done: false })
  assert.deepEqual(parseTlsClientHello(Buffer.from([0x16, 0x03, 0x01, 0xff, 0xff])), { done: true, isTls: false })
})

test('sniffClientData identifies TLS, partial HTTP, full HTTP Host and random payloads', () => {
  const hello = buildClientHello('accounts.google.com')
  assert.equal(sniffClientData(hello).sni, 'accounts.google.com')
  assert.equal(sniffClientData(hello.subarray(0, 24)).done, false)
  assert.deepEqual(sniffClientData(Buffer.from('GET / HTTP/1.1\r\nHost: example.com')), { done: false, isHttp: true })
  assert.deepEqual(sniffClientData(Buffer.from('GET / HTTP/1.1\r\nHost: example.com:8080\r\n\r\n')), {
    done: true,
    isHttp: true,
    protocol: 'http',
    sni: 'example.com'
  })
  assert.deepEqual(sniffClientData(Buffer.from('SSH-2.0-OpenSSH_9.0\r\n')), {
    done: true,
    isTls: false,
    isHttp: false
  })
})

test('SOCKS5 UDP datagrams and UDP ASSOCIATE reply encoding round-trip', () => {
  const domainPacket = __test__.encodeSocksUdpDatagram('example.com', 53, Buffer.from('dns-query'))
  const parsedDomain = __test__.parseSocksUdpDatagram(domainPacket)
  assert.equal(parsedDomain.host, 'example.com')
  assert.equal(parsedDomain.port, 53)
  assert.equal(parsedDomain.payload.toString(), 'dns-query')

  const ipv6Packet = __test__.encodeSocksUdpDatagram('2001:db8::1', 5353, Buffer.from('v6'))
  const parsedIpv6 = __test__.parseSocksUdpDatagram(ipv6Packet)
  assert.equal(parseIpAddress(parsedIpv6.host).value, parseIpAddress('2001:db8::1').value)
  assert.equal(parsedIpv6.port, 5353)
  assert.equal(parsedIpv6.payload.toString(), 'v6')

  const fragmented = Buffer.from(domainPacket)
  fragmented[2] = 1
  assert.equal(__test__.parseSocksUdpDatagram(fragmented), null)
  assert.equal(__test__.parseSocksUdpDatagram(domainPacket.subarray(0, 8)), null)
  assert.equal(__test__.parseSocksUdpDatagram(Buffer.from([1, 2, 3, 4])), null)

  assert.deepEqual([...__test__.encodeUdpAssociateReply('127.0.0.1', 55555)], [5, 0, 0, 1, 127, 0, 0, 1, 0xd9, 0x03])
  const reply6 = __test__.encodeUdpAssociateReply('::1', 443)
  assert.equal(reply6.length, 22)
  assert.equal(reply6[3], 4)
  assert.equal(reply6.readUInt16BE(20), 443)
})
