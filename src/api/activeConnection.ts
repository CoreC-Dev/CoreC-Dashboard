/**
 * Module-level active connection singleton（plain mutable reference）.
 *
 * The ConnectionProvider sets this when the user enters a `/corec/:id/*` route.
 * The API client and WebSocket layer read from it, so requests are scoped to
 * the current instance. React components that need to react to connection
 * state changes use the ConnectionContext instead.
 */

export interface ActiveConnection {
  instanceId: string
  baseUrl: string
  secret: string
  useProxy?: 'auto' | 'proxy' | 'direct'
}

let active: ActiveConnection | null = null
let generation = 0

/** An identical reconnect also invalidates outstanding approvals. */
export function getConnectionGeneration(): number {
  return generation
}

/** Set the active connection (called by ConnectionProvider on mount). */
export function setActiveConnection(conn: ActiveConnection | null): void {
  generation++
  active = conn && Object.freeze({ ...conn })
}

/** Get the current active connection (called by apiRequest / WebSocket). */
export function getActiveConnection(): ActiveConnection | null {
  return active
}
