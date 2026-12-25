/**
 * In-memory registry for connections currently flowing through the local tap.
 * The renderer receives snapshots in the same shape Clash Party's topology
 * consumes (metadata / chains / rule / rulePayload / upload / download).
 */
export class ConnectionStore {
  constructor() {
    this.connections = new Map()
    this.nextId = 1
  }

  get size() {
    return this.connections.size
  }

  add(state) {
    state.id = `tap-${this.nextId++}`
    this.connections.set(state.id, state)
    return state
  }

  remove(id) {
    this.connections.delete(id)
  }

  snapshot({ engine = null, context = null, tap = null } = {}) {
    const routeName = context?.activeRoute?.name || '默认路由'
    const items = []
    for (const state of this.connections.values()) {
      let classification
      if (engine) {
        classification = engine.classify({
          host: state.sniffedHost || (state.destHost && !state.destIP ? state.destHost : ''),
          destHost: state.destHost,
          destIP: state.destIP,
          destPort: state.destPort,
          network: state.network,
          inboundTag: 'socks',
          protocols: state.protocols,
          sourceIP: state.sourceIP,
          sourcePort: state.sourcePort
        })
      } else {
        classification = {
          matched: false,
          index: -1,
          outboundTag: 'proxy',
          outbound: { tag: 'proxy', label: 'v2rayN', kind: 'proxy' },
          ruleLabel: '转发',
          rulePayload: `${state.sniffedHost || state.destHost || state.destIP}:${state.destPort}`
        }
      }
      const host = state.sniffedHost || state.destHost || state.destIP || ''
      items.push({
        id: state.id,
        metadata: {
          sourceIP: state.sourceIP,
          sourcePort: state.sourcePort,
          destinationIP: state.destIP || '',
          destinationPort: state.destPort,
          host,
          network: state.network || 'tcp',
          type: (state.network || 'tcp').toUpperCase(),
          inbound: state.inbound || 'tap',
          processPath: '',
          start: new Date(state.startedAt).toISOString()
        },
        upload: state.upload,
        download: state.download,
        chains: [classification.outbound?.label || 'v2rayN', routeName],
        rule: classification.ruleLabel,
        rulePayload: classification.rulePayload,
        extra: {
          outboundTag: classification.outboundTag,
          kind: classification.outbound?.kind || 'other',
          ruleIndex: classification.index,
          ruleRemark: classification.ruleRemark || '',
          matched: classification.matched,
          routeName,
          customOutbound: Boolean(classification.outbound?.customAlias),
          destHost: state.destHost || '',
          destIP: state.destIP || '',
          destPort: state.destPort,
          sniffedHost: state.sniffedHost || '',
          protocols: [...state.protocols],
          startedAt: state.startedAt,
          closed: state.closed
        }
      })
    }
    return {
      source: 'live',
      now: Date.now(),
      tap,
      connections: items
    }
  }
}
