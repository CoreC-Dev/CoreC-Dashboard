import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { getConfigProjection } from '@/api/endpoints'
import { jsonDeepEqual } from '@/lib/configHelpers'
import { reviewProposalChanges } from '@/lib/configPatch'
import { projectionQuery, reviewTarget } from '@/lib/configReview'
import { createRequestId } from '@/lib/randomId'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { useConfigDraftStore } from '@/stores/configDraftStore'
import { type ConfigStoreState, useConfigStore } from '@/stores/configStore'
import type { AiTaskRequest } from '@/types/aiTask'
import type { CoreCConfig } from '@/types/config'
import type { ConfigProposalResult } from '@/types/configProposal'

interface ReviewReceipt {
  id: string
  proposal: ConfigProposalResult['proposal']
  indexes: Set<number>
  instance: string
  baseline: CoreCConfig
  existing: string[]
  added: string[]
}

// History carries only an opaque handle. A replaced draft cannot inherit provenance.
const receipts = new WeakMap<CoreCConfig, ReviewReceipt>()
export function receiptFor(form: ConfigStoreState) {
  const receipt = form.workingConfig && receipts.get(form.workingConfig)
  if (
    form.dirty &&
    receipt &&
    receipt.baseline === form.savedConfig &&
    receipt.instance === getActiveConnection()?.instanceId
  )
    return receipt
}

/** List only paths, never pre-existing values from the operator's private draft. */
export function pendingPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (jsonDeepEqual(before, after)) return []
  if (
    !before ||
    !after ||
    typeof before !== 'object' ||
    typeof after !== 'object' ||
    Array.isArray(before) !== Array.isArray(after)
  )
    return [prefix]
  if (Array.isArray(before) && Array.isArray(after)) {
    const named = (items: unknown[]) =>
      items.every((v) => v && typeof v === 'object' && 'name' in v && typeof v.name === 'string')
    if (!named(before) || !named(after)) return [prefix]
    const old = new Map(before.map((v) => [v.name, v]))
    const next = new Map(after.map((v) => [v.name, v]))
    if (old.size !== before.length || next.size !== after.length) return [prefix]
    const order = jsonDeepEqual([...old.keys()], [...next.keys()]) ? [] : [prefix]
    return [
      ...order,
      ...Array.from(new Set([...old.keys(), ...next.keys()])).flatMap((key) =>
        pendingPaths(old.get(key), next.get(key), `${prefix}[${key}]`),
      ),
    ]
  }
  return Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).flatMap((key) =>
    pendingPaths(
      (before as Record<string, unknown>)[key],
      (after as Record<string, unknown>)[key],
      prefix ? `${prefix}.${key}` : key,
    ),
  )
}

export async function stageReview(
  request: AiTaskRequest,
  result: ConfigProposalResult,
  selected: Set<number>,
  generation: number,
  signal: AbortSignal,
) {
  const target = reviewTarget(request)
  const { proposal, projection: source } = result
  const form = useConfigStore.getState()
  const editor = useConfigDraftStore.getState()
  const { workingConfig, savedConfig: saved, workingETag, savedETag } = form
  const attempt = useAiTaskStore.getState().tasks[request.taskId]
  const validTask = () => {
    const connection = getActiveConnection()
    const latest = useAiTaskStore.getState().tasks[request.taskId]
    return (
      !signal.aborted &&
      generation === getConnectionGeneration() &&
      (result.generation === undefined || generation === result.generation) &&
      connection?.instanceId === request.instanceId &&
      connection.baseUrl === request.connectionId &&
      latest === attempt &&
      latest?.state === 'done' &&
      latest.result === result &&
      latest.request.instanceId === request.instanceId &&
      latest.request.connectionId === request.connectionId &&
      latest.request.kind === request.kind &&
      latest.request.target.kind === request.target.kind &&
      latest.request.target.name === request.target.name
    )
  }
  if (
    !target ||
    !validTask() ||
    target.kind !== proposal.target.kind ||
    target.name !== proposal.target.name
  )
    return 'wrongTarget'
  if (!saved || !workingConfig || workingETag !== savedETag) return 'draftChanged'
  if (!selected.size || proposal.config_digest !== source.config_digest) return 'stale'
  const current = await getConfigProjection(projectionQuery(target))
  if (!validTask()) return 'wrongTarget'
  const latest = useConfigStore.getState()
  if (
    latest.workingConfig !== workingConfig ||
    latest.savedConfig !== saved ||
    latest.workingETag !== workingETag ||
    latest.savedETag !== savedETag ||
    latest.savedYaml !== form.savedYaml ||
    useConfigDraftStore.getState() !== editor
  )
    return 'draftChanged'
  if (current.config_digest !== proposal.config_digest) return 'stale'
  const plans = reviewProposalChanges(workingConfig, target, proposal.changes, {
    source,
    current,
    saved,
  })
  const added: string[] = []
  for (const index of selected) {
    const plan = plans[index]
    if (!plan || plan.conflict) return 'conflict'
    added.push(`${plan.identity} · ${plan.keys.join('.')}`)
  }
  const existing = pendingPaths(saved, workingConfig)
  const changes = proposal.changes.filter((_, i) => selected.has(i))
  const outcome = latest.stageProposal({ ...proposal, changes }, target, { source, current })
  const staged = useConfigStore.getState()
  if (!staged.workingConfig || outcome?.applied !== selected.size) return 'conflict'
  const receipt = {
    id: createRequestId(),
    proposal,
    indexes: new Set(selected),
    instance: request.instanceId,
    baseline: saved,
    existing,
    added,
  }
  receipts.set(staged.workingConfig, receipt)
  return {
    undo: () => {
      if (
        getConnectionGeneration() !== generation ||
        useConfigStore.getState() !== staged ||
        useConfigDraftStore.getState() !== editor
      )
        return false
      useConfigStore.setState({ workingConfig, dirty: form.dirty })
      return true
    },
  }
}
