/**
 * Pure helpers for the compact desktop widget view.
 * Truncate display labels only; the backend connection data is untouched.
 */

export function shortenLabel(value, maxLength = 24) {
  const chars = Array.from(String(value ?? '').trim())
  if (chars.length <= maxLength) return chars.join('')
  return `${chars.slice(0, Math.max(1, maxLength - 1)).join('')}…`
}

export function prepareWidgetConnections(
  connections,
  { ruleLimit = 18, outboundLimit = 22, schemeLimit = 22, domainLimit = 30 } = {}
) {
  return (connections || []).map((conn) => {
    const chains = Array.isArray(conn.chains) ? conn.chains : []
    const outbound = chains[0] ?? 'Direct'
    const scheme = chains.length > 1 ? chains[1] ?? 'Direct' : outbound
    const host = conn.metadata?.host || conn.metadata?.destinationIP || ''
    return {
      ...conn,
      chains: [shortenLabel(outbound, outboundLimit), shortenLabel(scheme, schemeLimit)],
      rule: shortenLabel(conn.rule || 'Direct', ruleLimit),
      // The compact widget shows only the rule name (e.g. "Google"), not payload text.
      rulePayload: '',
      metadata: {
        ...conn.metadata,
        host: shortenLabel(host, domainLimit)
      }
    }
  })
}
