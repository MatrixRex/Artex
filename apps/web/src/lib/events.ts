import type { ServerEvent } from './types'

type Listener = (e: ServerEvent) => void
const listeners = new Set<Listener>()
const statusListeners = new Set<(connected: boolean) => void>()
let ws: WebSocket | null = null
let connected = false

function setConnected(v: boolean) {
  connected = v
  for (const l of statusListeners) l(v)
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`)
  ws.onopen = () => setConnected(true)
  ws.onmessage = (m) => {
    const e = JSON.parse(m.data) as ServerEvent
    for (const l of listeners) l(e)
  }
  ws.onclose = () => {
    setConnected(false)
    setTimeout(connect, 1500)
  }
}

/** The one live connection to the studio server, shared by the whole app. */
export const serverEvents = {
  on(l: Listener) {
    if (!ws) connect()
    listeners.add(l)
    return () => void listeners.delete(l)
  },
  onStatus(l: (connected: boolean) => void) {
    if (!ws) connect()
    statusListeners.add(l)
    l(connected)
    return () => void statusListeners.delete(l)
  },
}
