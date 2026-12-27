/**
 * types/aiTask.ts — the vocabulary for one-shot AI tasks.
 *
 * A task is a bounded unit of work started from a page (diagnose this driver,
 * draft this config change, generate rule cases, brief these alerts). It is not
 * a chat session: the request fixes the instance and the target at creation
 * time, and the result is a structured payload an operator accepts or ignores.
 */
import { z } from 'zod'
import type { EvidenceReview } from '@/types/evidenceReview'

export const AI_TASK_KINDS = ['diagnose', 'config-proposal', 'rule-cases', 'briefing'] as const
export type AiTaskKind = (typeof AI_TASK_KINDS)[number]

export const AI_TASK_TARGET_KINDS = [
  'driver',
  'transport',
  'tag',
  'alert',
  'config',
  'rule',
] as const
export type AiTaskTargetKind = (typeof AI_TASK_TARGET_KINDS)[number]

/** A bounded observation window; RFC 3339 timestamps. */
export const aiTaskWindowSchema = z
  .object({
    since: z.iso.datetime({ offset: true }),
    until: z.iso.datetime({ offset: true }),
  })
  .refine((window) => Date.parse(window.since) < Date.parse(window.until), {
    message: 'observation window must end after it starts',
  })

export const BRIEFING_MAX_WINDOW_MS = 24 * 60 * 60 * 1000

export const aiTaskRequestSchema = z
  .object({
    taskId: z.string().min(1),
    kind: z.enum(AI_TASK_KINDS),
    /** Fixed at creation: an instance switch must not retarget a running task. */
    instanceId: z.string().min(1),
    /** Fixed at creation for the same reason as instanceId. */
    connectionId: z.string().min(1),
    target: z.object({
      kind: z.enum(AI_TASK_TARGET_KINDS),
      name: z.string().min(1),
    }),
    window: aiTaskWindowSchema.optional(),
    /** Operator intent and exact rule source have independent budgets. */
    evidenceOnly: z.boolean().optional(),
    ruleExpression: z
      .string()
      .refine(
        (value) => new TextEncoder().encode(value).length <= 16 * 1024,
        'Rule expression exceeds 16 KiB',
      )
      .optional(),
    instruction: z.string().max(2000).optional(),
    createdAt: z.string().min(1),
  })
  .superRefine((request, context) => {
    if (request.kind !== 'briefing') return
    if (request.target.kind !== 'alert') {
      context.addIssue({
        code: 'custom',
        path: ['target'],
        message: 'briefing requires an alert target',
      })
    }
    if (
      !request.window ||
      Date.parse(request.window.until) - Date.parse(request.window.since) > BRIEFING_MAX_WINDOW_MS
    ) {
      context.addIssue({
        code: 'custom',
        path: ['window'],
        message: 'briefing requires a window of at most 24 hours',
      })
    }
  })

export type AiTaskRequest = z.infer<typeof aiTaskRequestSchema>
export type AiTaskWindow = z.infer<typeof aiTaskWindowSchema>

/**
 * running: in flight; done: result available; error: the call failed;
 * cancelled: the operator stopped it or left the instance;
 * stale: finished, but for an instance that is no longer active — readable,
 * not actionable.
 */
export type AiTaskState = 'running' | 'done' | 'error' | 'cancelled' | 'stale'

/** One answered follow-up: the question asked and the model's bounded answer. */
export interface AiTaskAnswer {
  question: string
  answer: EvidenceReview
  askedAt: string
}

export interface AiTaskRecord {
  request: AiTaskRequest
  state: AiTaskState
  /** Follow-ups spent; the panel allows MAX_FOLLOW_UPS per task. */
  followUps: number
  /** Answers in the order they were asked. */
  answers?: AiTaskAnswer[]
  result?: unknown
  error?: string
  followUpError?: string | null
  startedAt: string
  finishedAt?: string
}

/** A follow-up is a single bounded question about the task's own result. */
export const MAX_FOLLOW_UPS = 3

/** Older snapshots require explicit approval or a refreshed diagnosis. */
export const SNAPSHOT_MAX_AGE_MS = 5 * 60 * 1000

/** Results carry the window they were built from, so callers can show limits. */
export interface AiTaskEvidenceMeta {
  capturedAt: string
  window?: AiTaskWindow
  truncated: boolean
  unavailable: string[]
}
