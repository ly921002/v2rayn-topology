import test from 'node:test'
import assert from 'node:assert/strict'
import { RoutingEngine, describeRulePayload, __test__ } from '../server/router.mjs'
import { parseIpAddress } from '../server/geo.mjs'

const outbounds = [
  { tag: 'proxy', label: 'DE Test Node', kind: 'proxy' },
  { tag: 'direct', label: '直连', kind: 'direct' },
  { tag: 'block', label: '拦截', kind: 'block' }
]

const fakeGeo = {
  matchSite(category, host) {
    if (category === 'google') return host === 'google.com' || host.endsWith('.google.com')
    if (category === 'cn') return host === 'cn' || host.endsWith('.cn')
    return false
  },
  matchIp(category, address) {
    const parsed = typeof address === 'string' ? parseIpAddress(address) : address
    if (category === 'private') {
      return parsed?.family === 4 && ((parsed.value >> 24n) === 10n || (parsed.value >> 16n) === 0xc0a8n)
    }
    if (category === 'cn') {
      return parsed?.family === 4 && (parsed.value >> 24n) === 110n
    }
    if (category === 'telegram') {
      return parsed?.family === 4 && (parsed.value >> 24n) === 91n
    }
    return false
  }
}

const routing = {
  rules: [
    { outboundTag: 'block', remark: '阻断udp443', network: 'udp', port: '443' },
    {
      outboundTag: 'proxy',
      remark: 'Google',
      domain: ['geosite:google', 'full:exact.example', 'domain:example.org', 'keyword:telemetry', 'regexp:^ads\\d+\\.example\\.net$']
    },
    { outboundTag: 'direct', remark: '局域网', ip: ['geoip:private', '10.20.0.0/16', '2001:db8::/32'] },
    { outboundTag: 'direct', remark: '中国IP', ip: ['geoip:cn'] },
    { outboundTag: 'direct', remark: '指定来源', source: ['192.168.0.0/16'], port: '80,443,8000-8100', network: 'tcp' },
    { outboundTag: 'proxy', remark: 'BT', protocol: ['bittorrent'] },
    { outboundTag: 'proxy', remark: 'DNS 模块', inboundTag: ['dns-module'] },
    { outboundTag: 'proxy', remark: '漏网之鱼', network: 'tcp,udp' }
  ]
}

function makeEngine(overrides = {}) {
  return new RoutingEngine({
    routing: overrides.routing || routing,
    outbounds: overrides.outbounds || outbounds,
    inboundTag: 'socks',
    geo: 'geo' in overrides ? overrides.geo : fakeGeo
  })
}

test('port, domain and route payload helpers compile expected forms', () => {
  const { compilePorts, compileDomainEntries, compileIpEntries, normalizeHostname } = __test__
  assert.deepEqual(compilePorts('80,443,8000-8100'), [[80, 80], [443, 443], [8000, 8100]])
  assert.deepEqual(compilePorts('8100-8000'), [[8000, 8100]])
  assert.equal(compilePorts(''), null)
  const domains = compileDomainEntries(['full:A.Example', 'domain:b.example', 'keyword:k', 'regexp:^x\\d+$', 'geosite:google', 'regexp:[', 'ext:file:tag'])
  assert.deepEqual(domains.map((entry) => entry.kind), ['full', 'domain', 'keyword', 'regexp', 'geosite'])
  assert.equal(normalizeHostname('WWW.Example.COM.'), 'www.example.com')
  const ips = compileIpEntries(['geoip:private', '10.0.0.0/8', '2001:db8::/32', 'invalid'])
  assert.deepEqual(ips.map((entry) => entry.kind), ['geoip', 'cidr', 'cidr'])
  assert.equal(ips[1].net, 0x0a000000n)
  assert.equal(ips[1].mask, 0xff000000n)
})

test('rule payload summarises large lists and DNS rules', () => {
  assert.equal(describeRulePayload({ match: { domain: ['geosite:google'] } }), 'geosite:google')
  assert.equal(
    describeRulePayload({ match: { domain: ['geosite:category-ads-all', 'geosite:category-ads', 'geosite:telemetry'] } }),
    'geosite:category-ads-all 等 3 项'
  )
  assert.equal(describeRulePayload({ match: { network: 'udp', port: '443' } }), 'udp:443')
  assert.equal(describeRulePayload({ match: { network: 'tcp,udp' } }), 'tcp,udp')
  assert.equal(describeRulePayload({ match: { inboundTag: ['direct-dns-1', 'dns-module'] } }), 'Xray 内置 DNS 分流 (direct-dns-1, dns-module)')
})

test('network + port rules match first and respect protocol/port', () => {
  const engine = makeEngine()
  let result = engine.classify({ host: 'www.google.com', destPort: 443, network: 'udp' })
  assert.equal(result.outbound.label, '拦截')
  assert.equal(result.ruleLabel, '阻断udp443')
  assert.equal(result.rulePayload, 'udp:443')
  result = engine.classify({ host: 'www.google.com', destPort: 443, network: 'tcp' })
  assert.equal(result.outbound.label, 'DE Test Node')
  assert.equal(result.ruleLabel, 'Google')
  assert.equal(result.rulePayload, 'geosite:google 等 5 项')
})

test('domain rule kinds: geosite, full, domain suffix, keyword and regexp', () => {
  const engine = makeEngine()
  const classify = (host, network = 'tcp') => engine.classify({ host, destPort: 443, network })
  for (const host of ['google.com', 'accounts.google.com', 'mail.google.com']) {
    assert.equal(classify(host).index, 1, host)
  }
  assert.equal(classify('notgoogle.com').index, 7)
  assert.equal(classify('exact.example').index, 1)
  assert.equal(classify('sub.exact.example').index, 7)
  assert.equal(classify('example.org').index, 1)
  assert.equal(classify('a.b.example.org').index, 1)
  assert.equal(classify('badexample.org').index, 7)
  assert.equal(classify('my-telemetry-host.io').index, 1)
  assert.equal(classify('ads12.example.net').index, 1)
  assert.equal(classify('xads12.example.net').index, 7)
  assert.equal(classify('WWW.GOOGLE.COM.').index, 1)
})

test('IP rules: literal CIDR, geoip, private, IPv4 and IPv6', () => {
  const engine = makeEngine()
  const classifyIp = (destIP, extra = {}) => engine.classify({ destIP, destPort: 443, network: 'tcp', ...extra })
  assert.equal(classifyIp('10.20.30.40').index, 2)
  assert.equal(classifyIp('11.20.30.40').index, 7)
  assert.equal(classifyIp('2001:db8::1').index, 2)
  assert.equal(classifyIp('2001:db9::1').index, 7)
  assert.equal(classifyIp('110.242.68.66').index, 3)
  assert.equal(classifyIp('8.8.8.8').index, 7)
  assert.equal(classifyIp('192.168.1.1', { destPort: 80 }).index, 2)
})

test('source, port, protocol and inbound conditions are ANDed across fields', () => {
  const engine = makeEngine()
  const atSourceRulePort = (extra) => engine.classify({ destIP: '8.8.8.8', destPort: 8000, network: 'tcp', ...extra })
  assert.equal(atSourceRulePort({ sourceIP: '192.168.1.5' }).index, 4)
  assert.equal(atSourceRulePort({ sourceIP: '192.168.1.5', destPort: 7000 }).index, 7)
  assert.equal(atSourceRulePort({ sourceIP: '172.16.0.1' }).index, 7)
  assert.equal(engine.classify({ destIP: '8.8.8.8', destPort: 6881, network: 'tcp', protocols: ['bittorrent'] }).index, 5)
  assert.equal(engine.classify({ destIP: '8.8.8.8', destPort: 6881, network: 'tcp' }).index, 7)
  assert.equal(engine.classify({ destIP: '8.8.8.8', destPort: 6881, network: 'tcp', inboundTag: 'dns-module' }).index, 6)
})

test('unmatched traffic falls back to the first outbound and empty rules do not swallow traffic', () => {
  const engine = makeEngine({ routing: { rules: [{ outboundTag: 'block', network: 'udp', port: '443' }] } })
  const result = engine.classify({ host: 'example.com', destPort: 443, network: 'tcp' })
  assert.equal(result.matched, false)
  assert.equal(result.index, -1)
  assert.equal(result.ruleLabel, '默认路由')
  assert.equal(result.outbound.tag, 'proxy')

  const weird = makeEngine({ routing: { rules: [{ outboundTag: 'direct', match: {} }] } })
  const fallback = weird.classify({ host: 'example.com', destPort: 443, network: 'tcp' })
  assert.equal(fallback.matched, false)
  assert.equal(fallback.outbound.tag, 'proxy')
})

test('destination domains and IPv4-mapped IPv6 literals are understood', () => {
  const engine = makeEngine()
  assert.equal(engine.classify({ destHost: 'www.google.com', destIP: '142.250.72.14', destPort: 443, network: 'tcp' }).index, 1)
  assert.equal(engine.classify({ destHost: '::ffff:10.0.0.5', destPort: 80, network: 'tcp' }).index, 2)
})

test('custom alias outbounds use the concrete alias and rules use the v2rayN rule remark', () => {
  const customEngine = new RoutingEngine({
    routing: {
      rules: [
        {
          outboundTag: '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle',
          remark: 'telegramIP',
          ip: ['geoip:telegram']
        },
        { outboundTag: 'proxy', remark: '漏网之鱼', network: 'tcp,udp' }
      ]
    },
    outbounds: [
      ...outbounds,
      {
        tag: '5365177941836548777-proxy-🇺🇸 US-vl-cdn-oracle',
        label: '🇺🇸 US-vl-cdn-oracle',
        kind: 'proxy',
        protocol: 'vless',
        alias: '🇺🇸 US-vl-cdn-oracle',
        customAlias: true,
        ruleNumber: 9,
        ruleCode: '规则 #9'
      }
    ],
    inboundTag: 'socks',
    geo: fakeGeo
  })
  const custom = customEngine.classify({ destIP: '91.108.56.1', destPort: 443, network: 'tcp' })
  assert.equal(custom.ruleLabel, 'telegramIP')
  assert.equal(custom.rulePayload, 'geoip:telegram')
  assert.equal(custom.ruleRemark, 'telegramIP')
  assert.equal(custom.outbound.label, '🇺🇸 US-vl-cdn-oracle')
  assert.equal(custom.outbound.label.includes('5365177941836548777-proxy-'), false)
  assert.equal(custom.outbound.alias, '🇺🇸 US-vl-cdn-oracle')
  assert.equal(custom.outbound.customAlias, true)

  const normal = customEngine.classify({ destHost: 'example.org', destPort: 443, network: 'tcp' })
  assert.equal(normal.ruleLabel, '漏网之鱼')
  assert.equal(normal.rulePayload, 'tcp,udp')
  assert.equal(normal.outbound.label, 'DE Test Node')
})
