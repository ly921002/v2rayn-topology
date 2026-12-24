import test from 'node:test'
import assert from 'node:assert/strict'
import { buildHierarchy, calcTraffic, computeStats, toggleCollapsedSet } from '../public/topology-core.js'

const ROUTE = 'V4-绕过大陆(Whitelist)'
const NODE = '🇩🇪 DE-vl-cdn-Woiden'
const RULE_GOOGLE = 'Google: geosite:google'
const RULE_CN = '绕过中国域名: geosite:cn'
const RULE_MS = '微软: geosite:microsoft'

function conn({ id, outbound = NODE, route = ROUTE, rule, payload, host, destinationIP = '', upload = 0, download = 0 }) {
  return {
    id,
    metadata: { sourceIP: '127.0.0.1', sourcePort: 50000 + Number(id), host, destinationIP },
    chains: [outbound, route],
    rule,
    rulePayload: payload,
    upload,
    download
  }
}

const connections = [
  conn({ id: '1', rule: 'Google', payload: 'geosite:google', host: 'www.google.com', upload: 100, download: 900 }),
  conn({ id: '2', rule: 'Google', payload: 'geosite:google', host: 'www.google.com', upload: 50, download: 450 }),
  conn({ id: '3', outbound: '直连', rule: '绕过中国域名', payload: 'geosite:cn', host: 'www.baidu.com', upload: 20, download: 180 }),
  conn({ id: '4', outbound: '直连', rule: '绕过中国域名', payload: 'geosite:cn', host: 'www.baidu.com', upload: 30, download: 270 }),
  conn({ id: '5', outbound: '直连', rule: '微软', payload: 'geosite:microsoft', host: 'www.microsoft.com', upload: 10, download: 90 }),
  conn({ id: '6', outbound: '直连', rule: '绕过中国域名', payload: 'geosite:cn', host: 'www.qq.com', upload: 5, download: 45 })
]

test('default tree shows route → outbound → rule → visited domain, all expanded', () => {
  const hierarchy = buildHierarchy(connections, new Set())
  assert.equal(hierarchy.connections, 6)
  assert.equal(hierarchy.traffic, 2150)
  assert.equal(hierarchy.children.length, 1)

  const group = hierarchy.children[0]
  assert.equal(group.type, 'group')
  assert.equal(group.name, ROUTE)
  assert.equal(group.connections, 6)
  assert.equal(group.collapsed, false)
  assert.equal(group.children.length, 2)

  const [proxy, direct] = group.children
  assert.equal(proxy.type, 'proxy')
  assert.equal(proxy.name, NODE)
  assert.equal(proxy.connections, 2)
  assert.equal(proxy.traffic, 1500)
  assert.equal(proxy.collapsed, false)
  assert.equal(direct.name, '直连')
  assert.equal(direct.connections, 4)
  assert.equal(direct.traffic, 650)

  const googleRule = proxy.children[0]
  assert.equal(googleRule.type, 'rule')
  assert.equal(googleRule.name, RULE_GOOGLE)
  assert.equal(googleRule.connections, 2)
  assert.equal(googleRule.collapsed, false)
  assert.equal(googleRule.children.length, 1)

  const googleDomain = googleRule.children[0]
  assert.equal(googleDomain.type, 'domain')
  assert.equal(googleDomain.name, 'www.google.com')
  assert.equal(googleDomain.connections, 2, '多个连接到同一域名应聚合为一个域名节点')
  assert.equal(googleDomain.traffic, 1500)
  assert.equal(googleDomain.children, undefined)
  assert.equal(googleDomain._children, undefined)

  const cnRule = direct.children.find((node) => node.name === RULE_CN)
  assert.equal(cnRule.type, 'rule')
  assert.equal(cnRule.connections, 3)
  assert.equal(cnRule.traffic, 550)
  assert.deepEqual(cnRule.children.map((node) => node.name), ['www.baidu.com', 'www.qq.com'])
  assert.deepEqual(cnRule.children.map((node) => node.type), ['domain', 'domain'])
  assert.deepEqual(cnRule.children.map((node) => node.connections), [2, 1])
  assert.deepEqual(cnRule.children.map((node) => node.traffic), [500, 50])

  const msRule = direct.children.find((node) => node.name === RULE_MS)
  assert.equal(msRule.children.length, 1)
  assert.equal(msRule.children[0].name, 'www.microsoft.com')
  assert.equal(msRule.children[0].type, 'domain')
})

test('collapsing a routing scheme, outbound or rule hides its children', () => {
  let hierarchy = buildHierarchy(connections, new Set([`group-${ROUTE}`]))
  let group = hierarchy.children[0]
  assert.equal(group.collapsed, true)
  assert.equal(group.children, undefined)
  assert.equal(group._children.length, 2)

  hierarchy = buildHierarchy(connections, new Set([`proxy-${ROUTE}-${NODE}`]))
  let proxy = hierarchy.children[0].children[0]
  assert.equal(proxy.collapsed, true)
  assert.equal(proxy.children, undefined)
  assert.equal(proxy._children.length, 1)
  assert.equal(hierarchy.children[0].children[1].collapsed, false)

  const ruleId = `rule-${ROUTE}-${NODE}-${RULE_GOOGLE}`
  hierarchy = buildHierarchy(connections, new Set([ruleId]))
  const googleRule = hierarchy.children[0].children[0].children[0]
  assert.equal(googleRule.collapsed, true)
  assert.equal(googleRule.children, undefined)
  assert.equal(googleRule._children.length, 1)
  assert.equal(googleRule._children[0].name, 'www.google.com')
})

test('connections without a host fall back to the destination IP as domain leaf', () => {
  const hierarchy = buildHierarchy(
    [conn({ id: '9', outbound: '直连', rule: '绕过局域网IP', payload: 'geoip:private', host: '', destinationIP: '192.168.1.10' })],
    new Set()
  )
  const rule = hierarchy.children[0].children[0].children[0]
  assert.equal(rule.type, 'rule')
  assert.equal(rule.children[0].type, 'domain')
  assert.equal(rule.children[0].name, '192.168.1.10')
})

test('visited domains are normalized before aggregation', () => {
  const hierarchy = buildHierarchy(
    [
      conn({ id: '11', rule: 'Google', payload: 'geosite:google', host: 'WWW.Example.COM.' }),
      conn({ id: '12', rule: 'Google', payload: 'geosite:google', host: 'www.example.com' })
    ],
    new Set()
  )
  const domains = hierarchy.children[0].children[0].children[0].children
  assert.equal(domains.length, 1)
  assert.equal(domains[0].name, 'www.example.com')
  assert.equal(domains[0].connections, 2)
})

test('stats count unique domains, rules, routing schemes and outbounds', () => {
  assert.deepEqual(computeStats(connections), {
    domainCount: 4,
    ruleCount: 3,
    groupCount: 1,
    proxyCount: 2,
    totalTraffic: 2150
  })
  const stats = computeStats([
    ...connections,
    conn({ id: '7', outbound: '拦截', rule: '广告与遥测', payload: 'geosite:category-ads-all', host: 'doubleclick.net', upload: 5, download: 0 })
  ])
  assert.equal(stats.domainCount, 5)
  assert.equal(stats.ruleCount, 4)
  assert.equal(stats.groupCount, 1)
  assert.equal(stats.proxyCount, 3)
  assert.equal(stats.totalTraffic, 2155)
})

test('toggleCollapsedSet adds/removes node ids for every expandable level', () => {
  let set = toggleCollapsedSet(new Set(), 'group-route', false)
  assert.equal(set.has('group-route'), true)
  set = toggleCollapsedSet(set, 'proxy-node', false)
  assert.equal(set.has('proxy-node'), true)
  set = toggleCollapsedSet(set, 'rule-google', false)
  assert.equal(set.has('rule-google'), true)
  set = toggleCollapsedSet(set, 'rule-google', true)
  assert.equal(set.has('rule-google'), false)
  set = toggleCollapsedSet(set, 'group-route', true)
  assert.equal(set.has('group-route'), false)
})

test('calcTraffic matches Clash Party formatting', () => {
  assert.equal(calcTraffic(0), '0.00 B')
  assert.equal(calcTraffic(512), '512.0 B')
  assert.equal(calcTraffic(1024), '1.00 KB')
  assert.equal(calcTraffic(1536), '1.50 KB')
  assert.equal(calcTraffic(1024 * 1024), '1.00 MB')
  assert.equal(calcTraffic(3.5 * 1024 * 1024), '3.50 MB')
  assert.equal(calcTraffic(1.25 * 1024 ** 3), '1.25 GB')
  assert.equal(calcTraffic(922.25 * 1024 ** 3), '922.3 GB')
  assert.equal(calcTraffic(1024 ** 4), '1.00 TB')
})
