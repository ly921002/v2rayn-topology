import { detectV2rayNDir, loadV2rayNContext } from '../server/v2rayn.mjs'
import { GeoRepository } from '../server/geo.mjs'
import { RoutingEngine } from '../server/router.mjs'

function fail(message) {
  console.error(`✖ ${message}`)
  process.exitCode = 1
}

const dir = detectV2rayNDir(process.argv[2] || null)
if (!dir) {
  fail('未检测到 v2rayN，可用 node scripts/selftest.mjs <v2rayN目录> 指定。')
  process.exit(1)
}
console.log(`v2rayN 目录: ${dir}`)
const context = await loadV2rayNContext(dir)
console.log(`路由方案: ${context.activeRoute.name}`)
console.log(`当前节点: ${context.activeProfile.remarks}`)
console.log(`内核: ${context.core.name} ${context.core.version || ''}`)
console.log(`入站: ${context.inbound.protocol} ${context.inbound.listen}:${context.inbound.port}`)
console.log(`生成规则: ${context.routing.rules.length} 条，出站: ${context.outbounds.map((o) => `${o.tag}=${o.label}`).join(', ')}`)
const unmatched = context.routing.rules.filter((rule) => !rule.remark)
if (unmatched.length > 0) console.log(`未映射到数据库备注的规则: ${unmatched.map((rule) => rule.index).join(', ')}`)

const geo = new GeoRepository({ geositePath: context.files.geositePath, geoipPath: context.files.geoipPath })
const engine = new RoutingEngine({
  routing: context.routing,
  outbounds: context.outbounds,
  inboundTag: context.inbound.tag,
  geo
})

const cases = [
  ['www.google.com', null, 443, 'tcp'],
  ['www.baidu.com', null, 443, 'tcp'],
  ['www.microsoft.com', null, 443, 'tcp'],
  ['doubleclick.net', null, 443, 'tcp'],
  ['speed.cloudflare.com', null, 443, 'tcp'],
  ['t.me', null, 443, 'tcp'],
  ['example.com', null, 443, 'tcp'],
  [null, '8.8.8.8', 443, 'tcp'],
  [null, '110.242.68.66', 443, 'tcp'],
  [null, '223.5.5.5', 53, 'udp'],
  [null, '91.108.56.1', 443, 'tcp'],
  [null, '1.1.1.1', 443, 'tcp'],
  [null, '192.168.1.1', 80, 'tcp'],
  ['example.com', null, 443, 'udp']
]

const results = []
for (const [host, ip, port, network] of cases) {
  const result = engine.classify({ host, destIP: ip, destPort: port, network, sourceIP: '127.0.0.1' })
  const target = host || ip
  console.log(`${`${target}:${port}/${network}`.padEnd(32)} → [${String(result.index).padStart(2)}] ${result.ruleLabel} | ${result.outbound.kind}:${result.outbound.label} | ${result.rulePayload}`)
  results.push({ target, port, network, result, host, ip })
}

const get = (target, port, network = 'tcp') => results.find((item) => item.target === target && item.port === port && item.network === network)
if (geo.hasSite('GOOGLE') && geo.hasSite('CN') && geo.hasIp('CN')) {
  const baidu = get('www.baidu.com', 443)
  const google = get('www.google.com', 443)
  const globalRoute = /全球|Global/i.test(context.activeRoute.name)
  if (!google?.result.matched) fail('www.google.com 没有命中任何规则（应为代理）')
  if (google && google.result.outbound.kind !== 'proxy') fail('www.google.com 未走代理出口')
  if (!globalRoute && baidu && baidu.result.outbound.kind !== 'direct') fail('白名单/黑名单模式下 www.baidu.com 未走直连')
  if (baidu && baidu.result.outbound.kind === 'direct' && baidu.result.rulePayload !== 'geosite:cn') {
    fail(`www.baidu.com 直连但没命中 geosite:cn: ${baidu.result.rulePayload}`)
  }
} else {
  console.warn('⚠ geosite.dat/geoip.dat 缺少 GOOGLE/CN 类别，跳过地理数据断言。')
}

const diag = geo.diagnostics()
if (diag.errors.length > 0) fail(`地理数据解析错误: ${diag.errors.join('; ')}`)
console.log(`地理数据已加载: geosite ${diag.siteCategoriesLoaded.length} 类, geoip ${diag.ipCategoriesLoaded.length} 类${diag.errors.length ? `, 错误 ${diag.errors.length}` : ''}`)
if (!process.exitCode) console.log('✔ 配置、规则、geosite/geoip 解析与选路自检通过')
