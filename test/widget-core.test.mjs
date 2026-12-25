import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareWidgetConnections, shortenLabel } from '../public/widget-core.js'

test('shortenLabel keeps short labels and truncates long values with ellipsis', () => {
  assert.equal(shortenLabel('www.google.com', 30), 'www.google.com')
  assert.equal(shortenLabel('绕过中国公共DNS域名', 8), '绕过中国公共D…')
  assert.equal(shortenLabel('🇺🇸 US-vl-cdn-oracle', 10), '🇺🇸 US-vl-…')
  assert.equal(shortenLabel('', 10), '')
  assert.equal(shortenLabel(null, 10), '')
})

test('prepareWidgetConnections shortens rule/scheme/outbound/domain while keeping metrics', () => {
  const source = [
    {
      id: 'c1',
      metadata: { host: 'config.immersivetranslate.com', sourceIP: '127.0.0.1', sourcePort: 51000, destinationPort: 443 },
      chains: ['🇺🇸 US-vl-cdn-oracle-very-long-name', 'V4-绕过大陆(Whitelist)'],
      rule: '绕过中国公共DNS域名很长的备注',
      rulePayload: 'domain:alidns.com 等 5 项',
      upload: 123,
      download: 456
    },
    {
      id: 'c2',
      metadata: { host: 'www.google.com' },
      chains: ['直连', 'V4-绕过大陆(Whitelist)'],
      rule: 'Google',
      rulePayload: 'geosite:google',
      upload: 1,
      download: 2
    }
  ]
  const prepared = prepareWidgetConnections(source, { ruleLimit: 10, outboundLimit: 12, schemeLimit: 14, domainLimit: 20 })
  assert.equal(prepared[0].rule, '绕过中国公共DNS…')
  assert.equal(prepared[0].rulePayload, '')
  assert.equal(prepared[0].chains[0].endsWith('…'), true)
  assert.equal(prepared[0].chains[1], 'V4-绕过大陆(White…')
  assert.equal(prepared[0].metadata.host, 'config.immersivetra…')
  assert.equal(prepared[0].upload, 123)
  assert.equal(prepared[0].download, 456)
  assert.equal(prepared[0].metadata.sourcePort, 51000)
  assert.equal(prepared[1].rule, 'Google')
  assert.equal(prepared[1].chains[0], '直连')
  assert.equal(prepared[1].metadata.host, 'www.google.com')
  // Original data must not be mutated.
  assert.equal(source[0].rule, '绕过中国公共DNS域名很长的备注')
  assert.equal(source[0].rulePayload, 'domain:alidns.com 等 5 项')
})
