import test from 'node:test'
import assert from 'node:assert/strict'
import { __test__ } from '../server/v2rayn.mjs'

test('v2rayN custom alias outbound tag is parsed and mapped back to the DB alias', () => {
  const parsed = __test__.parseCustomOutboundTag('5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle')
  assert.deepEqual(parsed, {
    profileId: '5365177941836548777',
    alias: '🇺🇸 US-vl-cdn-oracle',
    tag: '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle'
  })
  assert.equal(__test__.canonicalOutboundTag(parsed.tag), '🇺🇸 US-vl-cdn-oracle')
  assert.equal(__test__.parseCustomOutboundTag('proxy'), null)
  assert.equal(__test__.parseCustomOutboundTag('direct'), null)
  assert.equal(__test__.parseCustomOutboundTag('block'), null)
  assert.equal(__test__.parseCustomOutboundTag('my-custom-node'), null)
  assert.equal(__test__.canonicalOutboundTag('proxy'), 'proxy')
})

test('generated custom outbound signature matches the DB rule using the alias', () => {
  const match = { ip: ['geoip:telegram'], port: '' }
  const generatedTag = '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle'
  assert.equal(
    __test__.normalizedSignature(match, generatedTag),
    __test__.normalizedSignature(match, '🇺🇸 US-vl-cdn-oracle')
  )
  assert.equal(
    __test__.looseSignature(match, generatedTag),
    __test__.looseSignature(match, '🇺🇸 US-vl-cdn-oracle')
  )
  assert.notEqual(__test__.normalizedSignature(match, generatedTag), __test__.normalizedSignature(match, 'proxy'))
})

test('buildOutbounds strips the generated prefix and labels custom alias exit with the concrete alias', () => {
  const rawOutbounds = [
    { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'main.example', port: 443 }] } },
    { tag: 'direct', protocol: 'freedom' },
    { tag: 'block', protocol: 'blackhole' },
    {
      tag: '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle',
      protocol: 'vless',
      settings: { vnext: [{ address: 'alias.example', port: 8443 }] }
    }
  ]
  const rawRules = [
    { outboundTag: 'proxy', domain: ['geosite:google'] },
    { outboundTag: '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle', ip: ['geoip:telegram'] }
  ]
  const profile = { Remarks: '🇺🇸 Main-Node', Address: 'main.example', Port: 443 }
  const { outbounds, proxyTag } = __test__.buildOutbounds(rawOutbounds, profile, rawRules)
  assert.equal(proxyTag, 'proxy')
  const main = outbounds.find((item) => item.tag === 'proxy')
  assert.equal(main.label, '🇺🇸 Main-Node')
  assert.equal(main.customAlias, false)
  const direct = outbounds.find((item) => item.tag === 'direct')
  assert.equal(direct.label, '直连')
  assert.equal(direct.address, null)
  const block = outbounds.find((item) => item.tag === 'block')
  assert.equal(block.label, '拦截')
  const custom = outbounds.find((item) => item.customAlias)
  assert.ok(custom)
  assert.equal(custom.tag, '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle')
  assert.equal(custom.label, '🇺🇸 US-vl-cdn-oracle')
  assert.equal(custom.ruleNumber, 2)
  assert.equal(custom.ruleCode, '规则 #2')
  assert.equal(custom.alias, '🇺🇸 US-vl-cdn-oracle')
  assert.equal(custom.kind, 'proxy')
  assert.equal(custom.address, 'alias.example')
  assert.equal(custom.port, 8443)
  assert.equal(custom.label.includes('-proxy-'), false)
  assert.equal(custom.label.includes('5365177941836548777'), false)
})
