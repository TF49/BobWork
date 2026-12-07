/**
 * Validation of recorded acceptance events, shared by the Host's answer parsing and the browser's card.
 * @module dsh-bob-acceptance/outcome
 */
import { z } from 'zod'
import type { BobAcceptanceCheck, BobAcceptanceOutcome } from './types.ts'

const checkSchema = z.object({
  requirement: z.string(),
  result: z.enum(['met', 'partial', 'unmet', 'unknown']),
  evidence: z.string(),
  sources: z.array(z.string()),
}) satisfies z.ZodType<BobAcceptanceCheck>

/** Validation of a check's outcome. */
export const outcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('checked'), verdict: z.enum(['pass', 'partial', 'fail']), summary: z.string(), checks: z.array(checkSchema) }),
  z.object({ kind: z.literal('failed'), reason: z.enum(['invalid-answer', 'request-failed', 'timeout']) }),
  z.object({ kind: z.literal('skipped'), reason: z.literal('spending-cap') }),
]) satisfies z.ZodType<BobAcceptanceOutcome>

/** Validation of the fields of a recorded request that the card reads. */
export const requestFieldsSchema = z.object({
  turn: z.number().int().nonnegative(),
  timeoutMs: z.number().positive(),
})

/** Validation of a recorded result. */
export const resultSchema = z.object({ turn: z.number().int().nonnegative(), outcome: outcomeSchema })
