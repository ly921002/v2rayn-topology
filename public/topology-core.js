/**
 * Tree construction and stats for the network topology card.
 *
 * Layout follows Clash Party's NetworkTopologyCard, adapted for v2rayN:
 *   routing scheme → outbound/node → matched rule → visited website domain
 *
 * Rules and domains are expanded by default so the requested destination
 * domain is visible immediately. Routing schemes, outbounds and rules can all
 * be collapsed by clicking them.
 */

function visitedDomain(conn) {
  const raw = conn.metadata?.host || conn.metadata?.destinationIP || ''
  const normalized = String(raw).trim().toLowerCase().replace(/\.$/, '')
  return normalized || '未知域名'
}

export function buildHierarchy(connections, collapsedNodes) {
  const groupsMap = new Map()

  for (const conn of connections) {
    const domain = visitedDomain(conn)
    const ruleType = conn.rule || 'Direct'
    const fullRule = conn.rulePayload ? `${ruleType}: ${conn.rulePayload}` : ruleType
    const chains = conn.chains || []
    const proxy = chains[0] ?? 'Direct'
    const group = chains.length > 1 ? chains[1] ?? 'Direct' : chains[0] ?? 'Direct'
    const traffic = (conn.download || 0) + (conn.upload || 0)

    if (!groupsMap.has(group)) {
      groupsMap.set(group, {
        data: { id: `group-${group}`, name: group, type: 'group', connections: 0, traffic: 0 },
        proxies: new Map()
      })
    }
    const groupEntry = groupsMap.get(group)
    if (!groupEntry) continue
    groupEntry.data.connections++
    groupEntry.data.traffic += traffic

    if (!groupEntry.proxies.has(proxy)) {
      groupEntry.proxies.set(proxy, {
        data: {
          id: `proxy-${group}-${proxy}`,
          name: proxy,
          type: 'proxy',
          connections: 0,
          traffic: 0
        },
        rules: new Map()
      })
    }
    const proxyEntry = groupEntry.proxies.get(proxy)
    if (!proxyEntry) continue
    proxyEntry.data.connections++
    proxyEntry.data.traffic += traffic

    if (!proxyEntry.rules.has(fullRule)) {
      proxyEntry.rules.set(fullRule, {
        data: {
          id: `rule-${group}-${proxy}-${fullRule}`,
          name: fullRule,
          type: 'rule',
          connections: 0,
          traffic: 0
        },
        domains: new Map()
      })
    }
    const ruleEntry = proxyEntry.rules.get(fullRule)
    if (!ruleEntry) continue
    ruleEntry.data.connections++
    ruleEntry.data.traffic += traffic

    if (!ruleEntry.domains.has(domain)) {
      ruleEntry.domains.set(domain, {
        id: `domain-${group}-${proxy}-${fullRule}-${domain}`,
        name: domain,
        type: 'domain',
        connections: 0,
        traffic: 0
      })
    }
    const domainNode = ruleEntry.domains.get(domain)
    if (!domainNode) continue
    domainNode.connections++
    domainNode.traffic += traffic
  }

  const rootChildren = []

  function applyCollapse(node) {
    const isCollapsed = collapsedNodes.has(node.id)
    if (isCollapsed && node.children && node.children.length > 0) {
      return { ...node, _children: node.children, children: undefined, collapsed: true }
    }
    return { ...node, collapsed: false }
  }

  groupsMap.forEach((groupEntry) => {
    const groupChildren = []
    const groupNode = { ...groupEntry.data, children: groupChildren }

    groupEntry.proxies.forEach((proxyEntry) => {
      const proxyChildren = []
      const proxyNode = { ...proxyEntry.data, children: proxyChildren }

      proxyEntry.rules.forEach((ruleEntry) => {
        const domainNodes = Array.from(ruleEntry.domains.values())
        const ruleNode = applyCollapse({ ...ruleEntry.data, children: domainNodes })
        proxyChildren.push(ruleNode)
      })

      groupChildren.push(applyCollapse(proxyNode))
    })

    rootChildren.push(applyCollapse(groupNode))
  })

  return {
    id: 'root',
    name: 'Connections',
    type: 'root',
    connections: connections.length,
    traffic: connections.reduce((sum, conn) => sum + (conn.download || 0) + (conn.upload || 0), 0),
    children: rootChildren
  }
}

export function computeStats(connections) {
  const domains = new Set()
  const rules = new Set()
  const groups = new Set()
  const proxies = new Set()
  for (const conn of connections) {
    domains.add(visitedDomain(conn))
    rules.add(conn.rule || 'Direct')
    const chains = conn.chains || []
    proxies.add(chains[0] ?? 'Direct')
    groups.add(chains.length > 1 ? chains[1] ?? 'Direct' : chains[0] ?? 'Direct')
  }
  return {
    domainCount: domains.size,
    ruleCount: rules.size,
    groupCount: groups.size,
    proxyCount: proxies.size,
    totalTraffic: connections.reduce((sum, conn) => sum + (conn.download || 0) + (conn.upload || 0), 0)
  }
}

export function toggleCollapsedSet(previous, nodeId, isCurrentlyCollapsed) {
  const next = new Set(previous)
  if (isCurrentlyCollapsed) next.delete(nodeId)
  else next.add(nodeId)
  return next
}

function formatNumString(num) {
  let str = num.toFixed(2)
  if (str.length <= 5) return str
  if (str.length === 6) {
    str = num.toFixed(1)
    return str
  }
  return Math.round(num).toString()
}

export function calcTraffic(byte) {
  if (!Number.isFinite(byte) || byte <= 0) return '0.00 B'
  if (byte < 1024) return `${formatNumString(byte)} B`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} KB`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} MB`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} GB`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} TB`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} PB`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} EB`
  byte /= 1024
  if (byte < 1024) return `${formatNumString(byte)} ZB`
  byte /= 1024
  return `${formatNumString(byte)} YB`
}
