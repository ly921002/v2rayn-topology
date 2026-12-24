/**
 * Deterministic demo traffic used when no live connection has been captured
 * yet (or when the user explicitly chooses the 演示 tab). Counts and traffic
 * evolve slowly so pause/resume and collapse interactions can be tried without
 * touching real proxy configuration.
 */

function mulberry32(seed) {
  let state = seed >>> 0
  return function random() {
    state += 0x6d2b79f5
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function fallbackRoute(meta) {
  return meta?.activeRoute?.name || 'V4-绕过大陆(Whitelist)'
}

function fallbackNode(meta) {
  return meta?.activeProfile?.remarks || '🇩🇪 DE-vl-cdn-Woiden'
}

const BASE_CONNECTIONS = [
  {
    key: 'google-1',
    outbound: 'proxy',
    rule: 'Google',
    payload: 'geosite:google',
    sourcePort: 52841,
    destPort: 443,
    host: 'www.google.com',
    baseUpload: 18420,
    baseDownload: 782340,
    upRate: 620,
    downRate: 48200
  },
  {
    key: 'google-2',
    outbound: 'proxy',
    rule: 'Google',
    payload: 'geosite:google',
    sourcePort: 52844,
    destPort: 443,
    host: 'www.google.com',
    baseUpload: 9280,
    baseDownload: 314880,
    upRate: 190,
    downRate: 12400
  },
  {
    key: 'telegram',
    outbound: 'proxy',
    rule: 'telegram域名',
    payload: 'geosite:telegram',
    sourcePort: 53120,
    destPort: 443,
    host: 'web.telegram.org',
    baseUpload: 41280,
    baseDownload: 1250320,
    upRate: 1380,
    downRate: 94600
  },
  {
    key: 'cloudflare',
    outbound: 'proxy',
    rule: 'cloudflare域名',
    payload: 'geosite:cloudflare',
    sourcePort: 54231,
    destPort: 443,
    host: 'speed.cloudflare.com',
    baseUpload: 15420,
    baseDownload: 438720,
    upRate: 420,
    downRate: 26400
  },
  {
    key: 'final',
    outbound: 'proxy',
    rule: '漏网之鱼',
    payload: 'tcp,udp',
    sourcePort: 53677,
    destPort: 443,
    host: 'github.com',
    baseUpload: 24760,
    baseDownload: 590320,
    upRate: 740,
    downRate: 28600
  },
  {
    key: 'cn-1',
    outbound: 'direct',
    rule: '绕过中国域名',
    payload: 'geosite:cn',
    sourcePort: 50122,
    destPort: 443,
    host: 'www.baidu.com',
    baseUpload: 6840,
    baseDownload: 96240,
    upRate: 120,
    downRate: 3800
  },
  {
    key: 'cn-2',
    outbound: 'direct',
    rule: '绕过中国域名',
    payload: 'geosite:cn',
    sourcePort: 50188,
    destPort: 443,
    host: 'www.baidu.com',
    baseUpload: 12360,
    baseDownload: 224800,
    upRate: 280,
    downRate: 7600
  },
  {
    key: 'microsoft',
    outbound: 'direct',
    rule: '微软',
    payload: 'geosite:microsoft',
    sourcePort: 54902,
    destPort: 443,
    host: 'www.microsoft.com',
    baseUpload: 8120,
    baseDownload: 152360,
    upRate: 90,
    downRate: 2400
  },
  {
    key: 'dns-domain',
    outbound: 'direct',
    rule: '绕过中国公共DNS域名',
    payload: 'domain:alidns.com 等 5 项',
    sourcePort: 56310,
    destPort: 443,
    host: 'www.alidns.com',
    baseUpload: 4320,
    baseDownload: 68420,
    upRate: 60,
    downRate: 1800
  },
  {
    key: 'lan-domain',
    outbound: 'direct',
    rule: '绕过局域网域名',
    payload: 'geosite:private',
    sourcePort: 57104,
    destPort: 8080,
    host: 'router.local',
    baseUpload: 2180,
    baseDownload: 36400,
    upRate: 40,
    downRate: 640
  },
  {
    key: 'my-domain',
    outbound: 'direct',
    rule: '我的域名',
    payload: 'domain:240713.xyz 等 7 项',
    sourcePort: 58412,
    destPort: 443,
    host: 'ljycn.dpdns.org',
    baseUpload: 3260,
    baseDownload: 28460,
    upRate: 30,
    downRate: 420
  },
  {
    key: 'ads',
    outbound: 'block',
    rule: '广告与遥测',
    payload: 'geosite:category-ads-all 等 4 项',
    sourcePort: 59921,
    destPort: 443,
    host: 'doubleclick.net',
    baseUpload: 680,
    baseDownload: 0,
    upRate: 0,
    downRate: 0
  }
]

const START_OFFSETS = {
  'google-1': 0,
  'google-2': 4,
  telegram: 2,
  cloudflare: 6,
  final: 1,
  'cn-1': 3,
  'cn-2': 7,
  microsoft: 5,
  'dns-domain': 6,
  'lan-domain': 9,
  'my-domain': 10,
  ads: 8
}

export function generateDemoConnections({ now = Date.now(), meta = null, sessionStart = now } = {}) {
  const routeName = fallbackRoute(meta)
  const nodeName = fallbackNode(meta)
  const elapsedSeconds = Math.max(0, (now - sessionStart) / 1000)
  const tick = Math.floor(elapsedSeconds / 0.8)
  const random = mulberry32(0x51a7 + tick * 7919)
  const outboundLabels = {
    proxy: nodeName,
    direct: '直连',
    block: '拦截'
  }
  return BASE_CONNECTIONS.map((definition, index) => {
    const jitter = 0.82 + random() * 0.36
    const upload = Math.round((definition.baseUpload + definition.upRate * elapsedSeconds) * jitter)
    const download = Math.round((definition.baseDownload + definition.downRate * elapsedSeconds) * jitter)
    const startedAt = sessionStart + (START_OFFSETS[definition.key] ?? index) * 1000
    return {
      id: `demo-${definition.key}`,
      metadata: {
        sourceIP: '127.0.0.1',
        sourcePort: definition.sourcePort,
        destinationIP: /^\d+\.\d+\.\d+\.\d+$/.test(definition.host) ? definition.host : '',
        destinationPort: definition.destPort,
        host: definition.host,
        network: 'tcp',
        type: 'TCP',
        inbound: 'socks5',
        processPath: '',
        start: new Date(startedAt).toISOString()
      },
      upload,
      download,
      chains: [outboundLabels[definition.outbound], routeName],
      rule: definition.rule,
      rulePayload: definition.payload,
      extra: {
        demo: true,
        outboundTag: definition.outbound === 'proxy' ? 'proxy' : definition.outbound,
        kind: definition.outbound,
        routeName,
        destHost: definition.host,
        destIP: /^\d+\.\d+\.\d+\.\d+$/.test(definition.host) ? definition.host : '',
        destPort: definition.destPort,
        startedAt
      }
    }
  })
}

export const __demo__ = { fallbackRoute, fallbackNode, BASE_CONNECTIONS }
