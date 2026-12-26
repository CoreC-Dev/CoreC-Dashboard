/**
 * features/assistant/tasks/configProposal.ts — draft, never apply.
 *
 * The model sees the secret-free projection of one target and returns
 * field-level changes bound to that projection's digest. A draft whose digest
 * no longer matches (the config changed underneath) is refused rather than
 * applied against a stale baseline; secrets are refused by the patch layer, not
 * by trusting the prompt.
 */
import { getConnectionGeneration } from '@/api/activeConnection'
import { getConfigProjection } from '@/api/endpoints'
import type { ProviderSendOptions } from '@/features/assistant/provider'
import { estimateChatRequestBytes, streamChat } from '@/features/assistant/provider'
import { classifyEndpoint, recordEgress } from '@/lib/aiEgress'
import { computeImpact, type ImpactedEntity } from '@/lib/configImpact'
import type { AiTaskRequest } from '@/types/aiTask'
import type { ConfigProjection } from '@/types/api'
import type { AssistantMessage, AssistantProvider } from '@/types/assistant'
import { type ConfigProposal, configProposalSchema } from '@/types/configProposal'

export interface ConfigProposalResult {
  proposal: ConfigProposal
  projection: ConfigProjection
  impacted: ImpactedEntity[]
}

const SYSTEM_PROMPT = `You draft configuration changes for an industrial data-acquisition system.
You receive the secret-free projection of one target: its structure, settings and tags, with credentials replaced by placeholders and listed in redacted.

Rules:
- Answer with one JSON object:
  {"config_digest": string, "target": {"kind": "driver"|"transport"|"rule"|"global", "name": string},
   "changes": [{"path": string, "before": <value>, "after": <value>, "reason": string, "confidence": "low"|"medium"|"high"}],
   "unknowns": [{"path": string, "question": string}],
   "risks": [{"kind": string, "detail": string}]}
- When no change is needed or the evidence is insufficient, return changes: []. Put missing information in unknowns. Never invent a change to fill the list.
- config_digest must be copied exactly from the projection you were given.
- path is a dotted path into the configuration, e.g. "drivers.plc1.settings.timeout" or "drivers.plc1.tags[0].address".
- Replace only an existing scalar leaf and include its scalar before/after values; never replace an object or array.
- Never propose a change to a credential, secret, password, token, auth header or key. If such a field must change, put it in unknowns and let the operator fill it in.
- Register addresses, byte order and write permissions cannot be inferred: if they are not in the projection, ask in unknowns instead of guessing.
- Do not include a change you cannot justify from the projection plus the operator's request.`

export async function runConfigProposal(
  request: AiTaskRequest,
  provider: AssistantProvider,
  options: { signal: AbortSignal; beforeSend?: ProviderSendOptions['beforeSend'] },
): Promise<ConfigProposalResult> {
  options.signal.throwIfAborted()
  const generation = getConnectionGeneration()
  const scoped = await getConfigProjection({
    scope: request.target.kind === 'driver' ? 'drivers' : scopeFor(request.target.kind),
    ...(request.target.kind === 'driver' ? { name: request.target.name } : {}),
  })
  options.signal.throwIfAborted()
  if (generation !== getConnectionGeneration())
    throw new DOMException('Connection changed', 'AbortError')
  const all = await getConfigProjection({ scope: 'all' })
  options.signal.throwIfAborted()
  if (all.config_digest !== scoped.config_digest) {
    throw new Error('the configuration changed while collecting dependency references; start again')
  }
  const expectedTarget =
    request.target.kind === 'config' ? { kind: 'global' as const, name: 'global' } : request.target
  if (
    expectedTarget.kind !== 'driver' &&
    expectedTarget.kind !== 'transport' &&
    expectedTarget.kind !== 'rule' &&
    expectedTarget.kind !== 'global'
  ) {
    throw new Error('configuration proposals require a configuration target')
  }
  const target = { kind: expectedTarget.kind, name: expectedTarget.name }
  const projection: ConfigProjection = {
    ...scoped,
    ...(scoped.drivers
      ? { drivers: scoped.drivers.filter((item) => item.name === target.name) }
      : {}),
    ...(scoped.transports
      ? { transports: scoped.transports.filter((item) => item.name === target.name) }
      : {}),
    ...(scoped.rules ? { rules: scoped.rules.filter((item) => item.name === target.name) } : {}),
  }
  // Only local dependency references survive; unrelated settings never enter the prompt.
  const references: ConfigProjection = {
    schema_version: all.schema_version,
    captured_at: all.captured_at,
    config_digest: all.config_digest,
    scope: 'all',
    redacted: [],
    drivers: (all.drivers ?? []).map(({ name, type, tags }) => ({
      name,
      type,
      tags: (tags ?? []).map((tag) => ({ name: tag.name })),
    })),
    transports: (all.transports ?? []).map(({ name, type, fallback }) => ({
      name,
      type,
      fallback,
    })),
    rules: (all.rules ?? []).map(({ name, match, action, target, targets }) => ({
      name,
      match,
      action,
      target,
      targets,
    })),
  }
  const root = target.kind === 'global' ? 'global' : `${target.kind}s.${target.name}`
  const impactContext = computeImpact(references, {
    config_digest: projection.config_digest,
    target,
    changes: [
      {
        path: `${root}.__scope`,
        before: null,
        after: null,
        reason: 'target dependency context',
        confidence: 'low',
      },
    ],
    unknowns: [],
    risks: [],
  })

  const messages: AssistantMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        target: request.target,
        request:
          request.instruction ??
          'Assess whether this target needs a change. No changes is a valid outcome.',
        projection,
        impact_context: {
          entities: impactContext,
          limits:
            'Conservative reference scan, not production rule-chain simulation. Explain only these known dependencies; do not invent additional affected entities.',
        },
      }),
    },
  ]

  const { host } = classifyEndpoint(provider.baseUrl)
  const bytes = estimateChatRequestBytes(provider, messages, [])
  let content: string
  try {
    const turn = await streamChat(provider, messages, [], () => {}, options.signal, {
      beforeSend: options.beforeSend,
    })
    content = turn.content
    recordEgress({
      at: new Date().toISOString(),
      taskId: request.taskId,
      host,
      kind: request.kind,
      bytes,
      evidenceIds: [],
      status: 'sent',
    })
  } catch (error) {
    recordEgress({
      at: new Date().toISOString(),
      taskId: request.taskId,
      host,
      kind: request.kind,
      bytes,
      evidenceIds: [],
      status: 'failed',
    })
    throw error
  }
  const proposal = configProposalSchema.parse(parseJson(content))
  if (
    proposal.target.kind !== expectedTarget.kind ||
    proposal.target.name !== expectedTarget.name
  ) {
    throw new Error('model returned a proposal for a different target')
  }

  if (proposal.config_digest !== projection.config_digest) {
    throw new Error(
      'the configuration changed while the draft was being produced; start again from the current state',
    )
  }
  return { proposal, projection: references, impacted: computeImpact(references, proposal) }
}

function scopeFor(kind: AiTaskRequest['target']['kind']): 'transports' | 'rules' | 'global' {
  switch (kind) {
    case 'transport':
      return 'transports'
    case 'rule':
      return 'rules'
    default:
      return 'global'
  }
}

function parseJson(raw: string): unknown {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim()
  return JSON.parse(trimmed)
}
