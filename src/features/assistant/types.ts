/**
 * features/assistant/types.ts — the assistant's own vocabulary.
 *
 * AssistantMessage/ToolCall/ToolResult are re-exported from types/assistant.ts
 * so a feature never reaches into types/ by two different names.
 */
import type { WriteTarget } from '@/api/writeTarget'
import type { ToolResult } from '@/types/assistant'
import type { WriteCommand } from '@/types/models'

export type { AssistantMessage, AssistantProvider, ToolCall, ToolResult } from '@/types/assistant'

/** 'read': no state change on the device or config; 'write': needs human confirmation (enforced by runtime). */
export type ToolClass = 'read' | 'write'
export type ToolDanger = 'none' | 'medium' | 'high'

export interface AssistantToolSpec {
  /** Same name as CoreC's MCP tool (`list_drivers`, `write_tag`, …). */
  name: string
  /** Human-readable label from the shared CoreC contract. */
  title?: string
  /** Sentence handed to the model verbatim as the tool description. */
  description: string
  /** JSON Schema for the arguments object. */
  schema: Record<string, unknown>
  /** Read/write classification; runtime requires confirmation for 'write'. */
  toolClass: ToolClass
  /** Shared contract risk tier; never sent as model-visible tool data. */
  danger?: ToolDanger
  /** Canonical CoreC route, retained for local contract-aware UI and audits. */
  rest?: { method: 'GET' | 'POST'; path: string }
  /** Resolve unit, route and normalized value before the operator sees a write. */
  prepare?: (args: Record<string, unknown>, target: WriteTarget) => Promise<WriteCommand>
  inspect?: (args: Record<string, unknown>, target: WriteTarget) => Promise<Record<string, unknown>>
  execute: (args: Record<string, unknown>, command?: WriteCommand) => Promise<ToolResult>
}
