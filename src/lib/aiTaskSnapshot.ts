import { SNAPSHOT_MAX_AGE_MS } from '@/types/aiTask'

/** Missing or malformed capture times cannot silently authorize old evidence. */
export function isDiagnosisSnapshotExpired(result: unknown, now = Date.now()): boolean {
  if (!result || typeof result !== 'object' || !('snapshot' in result)) return true
  const snapshot = result.snapshot
  if (!snapshot || typeof snapshot !== 'object' || !('captured_at' in snapshot)) return true
  const capturedAt =
    typeof snapshot.captured_at === 'string' ? Date.parse(snapshot.captured_at) : NaN
  return !Number.isFinite(capturedAt) || now - capturedAt > SNAPSHOT_MAX_AGE_MS
}
