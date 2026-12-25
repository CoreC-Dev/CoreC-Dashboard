export function instancePaths(id: string | undefined) {
  if (!id?.trim() || id === '.' || id === '..') return null

  const base = `/corec/${encodeURIComponent(id)}`
  const admin = `${base}/admin`
  const monitor = `${base}/monitor`
  const drivers = `${admin}/drivers`
  const transports = `${admin}/transports`
  const tags = `${monitor}/tags`

  return {
    admin,
    monitor,
    dashboard: `${monitor}/dashboard`,
    alerts: `${monitor}/alerts`,
    tags,
    tagExplorer: (driver: string, tag?: string) => {
      const path = `${tags}?driver=${encodeURIComponent(driver)}`
      return tag === undefined ? path : `${path}&tag=${encodeURIComponent(tag)}`
    },
    drivers,
    driver: (name: string) => `${drivers}/${encodeURIComponent(name)}`,
    transports,
    transport: (name: string) => `${transports}/${encodeURIComponent(name)}`,
    rules: `${admin}/rules`,
    config: `${admin}/config`,
    write: `${admin}/write`,
    topology: `${admin}/topology`,
    diagnostics: `${admin}/diagnostics`,
  }
}
