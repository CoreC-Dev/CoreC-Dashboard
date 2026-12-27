import { getAlerts, getDriver, getPausedDrivers } from '@/api/endpoints'
import { assertCurrentTarget, type WriteTarget } from '@/api/writeTarget'
import { WriteFailure } from '@/lib/writeValidation'

/** Bind the independent confirmation card to a real occurrence or driver, not model prose. */
export async function inspectControl(
  name: string,
  args: Record<string, unknown>,
  target: WriteTarget,
) {
  assertCurrentTarget(target)
  const fail = () => new WriteFailure('unsent', 'cannotVerify')
  if (Object.keys(args).length !== 1) throw fail()
  if (name === 'ack_alert') {
    const { key } = args
    if (typeof key !== 'string' || !key.trim()) throw fail()
    const { alerts } = await getAlerts()
    assertCurrentTarget(target)
    const matches = alerts.filter((a) => a.key === key)
    const a = matches[0]
    if (matches.length !== 1 || a.acked || !Number.isFinite(Date.parse(a.first_fired))) throw fail()
    return {
      key,
      rule: a.rule,
      driver: a.driver,
      tag: a.tag,
      first_fired: a.first_fired,
      acked: a.acked,
    }
  }
  if (name !== 'pause_driver' && name !== 'resume_driver') throw fail()
  const driver = args.name
  if (typeof driver !== 'string' || !driver.trim() || driver === '.' || driver === '..')
    throw fail()
  const [d, list] = await Promise.all([getDriver(driver), getPausedDrivers()])
  assertCurrentTarget(target)
  if (
    d.name !== driver ||
    !d.type ||
    typeof d.type !== 'string' ||
    !Number.isInteger(d.state) ||
    typeof d.write_revision !== 'string' ||
    !d.write_revision.trim() ||
    !Array.isArray(list.paused) ||
    list.paused.some((p) => typeof p !== 'string')
  )
    throw fail()
  const paused = list.paused.includes(driver)
  if (paused !== (name === 'resume_driver')) throw fail()
  return { name: driver, type: d.type, state: d.state, paused, write_revision: d.write_revision }
}
