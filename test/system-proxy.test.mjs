import test from 'node:test'
import assert from 'node:assert/strict'
import { rewriteProxyServer, proxyServerPointsToTap } from '../server/systemProxy.mjs'

test('rewriteProxyServer rewrites only local v2rayN inbound ports', () => {
  assert.deepEqual(rewriteProxyServer('127.0.0.1:10808', 10808, 10809), { changed: true, server: '127.0.0.1:10809' })
  assert.deepEqual(rewriteProxyServer('localhost:10808', 10808, 10809), { changed: true, server: 'localhost:10809' })
  assert.deepEqual(rewriteProxyServer('http=127.0.0.1:10808;https=127.0.0.1:10808', 10808, 10809), {
    changed: true,
    server: 'http=127.0.0.1:10809;https=127.0.0.1:10809'
  })
  assert.deepEqual(rewriteProxyServer('socks=127.0.0.1:10808;http=127.0.0.1:10808', 10808, 10809), {
    changed: true,
    server: 'socks=127.0.0.1:10809;http=127.0.0.1:10809'
  })
  assert.deepEqual(rewriteProxyServer('http://127.0.0.1:10808', 10808, 10809), {
    changed: true,
    server: 'http://127.0.0.1:10809'
  })
})

test('rewriteProxyServer leaves unrelated proxies and ports untouched', () => {
  assert.deepEqual(rewriteProxyServer('127.0.0.1:7890', 10808, 10809), { changed: false, server: '127.0.0.1:7890' })
  assert.deepEqual(rewriteProxyServer('http=192.168.1.2:10808', 10808, 10809), {
    changed: false,
    server: 'http=192.168.1.2:10808'
  })
  assert.deepEqual(rewriteProxyServer('127.0.0.1:108080', 10808, 10809), {
    changed: false,
    server: '127.0.0.1:108080'
  })
  assert.deepEqual(rewriteProxyServer('', 10808, 10809), { changed: false, server: '' })
  assert.deepEqual(rewriteProxyServer('127.0.0.1:10809', 10808, 10809), { changed: false, server: '127.0.0.1:10809' })
})

test('proxyServerPointsToTap recognises tap endpoints in common ProxyServer formats', () => {
  assert.equal(proxyServerPointsToTap('127.0.0.1:10809', 10809), true)
  assert.equal(proxyServerPointsToTap('http=127.0.0.1:10809;https=127.0.0.1:10809', 10809), true)
  assert.equal(proxyServerPointsToTap('http://localhost:10809', 10809), true)
  assert.equal(proxyServerPointsToTap('127.0.0.1:10808', 10809), false)
  assert.equal(proxyServerPointsToTap('192.168.1.2:10809', 10809), false)
  assert.equal(proxyServerPointsToTap('', 10809), false)
})
