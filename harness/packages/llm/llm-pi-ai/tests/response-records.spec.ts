/** Answered inference calls are reported once their streams end, with status, response headers and usage. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as PiAi from '../src/index.ts'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'response-record-fixture': true
  }
}

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

async function harness(baseURL: string): Promise<Context> {
  vi.stubEnv('PI_RESPONSE_KEY', 'fixture-key')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { deepseek: { apiKeyEnv: 'PI_RESPONSE_KEY', baseURL } } })
  return ctx
}

it('reports a streamed answer with its session, purpose, response headers and last usage', async () => {
  const server = await mockServer([{ events: textEvents, headers: { 'x-oneapi-request-id': 'fixture-request' } }])
  const ctx = await harness(server.url)
  const seen: PiAi.PiAiResponseRecord[] = []
  ctx.on('llm-pi-ai/response', (record) => { seen.push(record) })
  const result = await assemble(ctx, {
    model: 'deepseek-flash', messages: [], sessionId: brandString<SessionId>('fixture-session'), purpose: 'response-record-fixture',
  })
  expect(result.finish).toEqual({ kind: 'stop' })
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({
    provider: 'deepseek', model: 'deepseek-flash', baseURL: server.url, sessionId: 'fixture-session', purpose: 'response-record-fixture',
    status: 200, usage: { inputTokens: 3, outputTokens: 1 },
  })
  expect(seen[0]?.headers['x-oneapi-request-id']).toBe('fixture-request')
})

it('reports no refused call, and a failing listener neither fails the call nor stops the other listeners', async () => {
  const server = await mockServer([
    { status: 400, body: '{"error":{"message":"fixture refusal"}}', headers: { 'x-oneapi-request-id': 'refused' } },
    { events: textEvents },
  ])
  const ctx = await harness(server.url)
  const seen: PiAi.PiAiResponseRecord[] = []
  const warn = vi.spyOn(ctx.logger, 'warn')
  ctx.on('llm-pi-ai/response', () => { throw new Error('fixture listener failure') })
  ctx.on('llm-pi-ai/response', async () => { throw new Error('fixture async listener failure') })
  ctx.on('llm-pi-ai/response', (record) => { seen.push(record) })
  expect((await assemble(ctx, { model: 'deepseek-flash', messages: [] })).finish).toMatchObject({ kind: 'error' })
  expect(seen).toEqual([])
  expect((await assemble(ctx, { model: 'deepseek-flash', messages: [] })).finish).toEqual({ kind: 'stop' })
  expect(seen).toHaveLength(1)
  expect(seen[0]).not.toHaveProperty('sessionId')
  expect(seen[0]).not.toHaveProperty('purpose')
  expect(warn).toHaveBeenCalledWith('llm-pi-ai: a response listener failed: %s', expect.objectContaining({ message: 'fixture listener failure' }))
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith('llm-pi-ai: a response listener failed: %s', expect.objectContaining({ message: 'fixture async listener failure' }))
  })
})

it('reports nothing for a call that got no answer', async () => {
  const ctx = await harness('http://127.0.0.1:9')
  const seen: PiAi.PiAiResponseRecord[] = []
  ctx.on('llm-pi-ai/response', (record) => { seen.push(record) })
  const result = await assemble(ctx, { model: 'deepseek-flash', messages: [], maxTokens: 8 })
  expect(result.finish).toMatchObject({ kind: 'error' })
  expect(seen).toEqual([])
})
