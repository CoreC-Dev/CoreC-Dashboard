/**
 * features/assistant/tasks/configProposal.ts — draft, never apply.
 *
 * The model sees the secret-free projection of one target and returns
 * field-level changes bound to that projection's digest. A draft whose digest
 * no longer matches (the config changed underneath) is refused rather than
 * applied against a stale baseline; secrets are refused by the patch layer, not
 * by trusting the prompt.
 */
import { getConfigProjection } from '@/api/endpoints'
import { streamChat } from '@/features/assistant/provider'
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
- config_digest must be copied exactly from the projection you were given.
- path is a dotted path into the configuration, e.g. "drivers.plc1.settings.timeout" or "drivers.plc1.tags[0].address".
- Never propose a change to a credential, secret, password, token, auth header or key. If such a field must change, put it in unknowns and let the operator fill it in.
- Register addresses, byte order and write permissions cannot be inferred: if they are not in the projection, ask in unknowns instead of guessing.
- Do not include a change you cannot justify from the projection plus the operator's request.`

export async function runConfigProposal(
  request: AiTaskRequest,
  provider: AssistantProvider,
  options: { signal: AbortSignal; instruction?: string },
): Promise<ConfigProposalResult> {
  const projection = await getConfigProjection({
    scope: request.target.kind === 'driver' ? 'drivers' : scopeFor(request.target.kind),
    ...(request.target.kind === 'driver' ? { name: request.target.name } : {}),
  })

  const messages: AssistantMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        target: request.target,
        request: options.instruction ?? 'Draft the change this target needs.',
        projection,
      }),
    },
  ]

  const turn = await streamChat(provider, messages, [], () => {}, options.signal)
  const proposal = configProposalSchema.parse(parseJson(turn.content))

  if (proposal.config_digest !== projection.config_digest) {
    throw new Error(
      'the configuration changed while the draft was being produced; start again from the current state',
    )
  }
  return { proposal, projection, impacted: computeImpact(projection, proposal) }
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
