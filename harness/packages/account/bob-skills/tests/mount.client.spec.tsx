// @vitest-environment jsdom
/** The browser half: Remote mounting, the panel and header registrations, the page operations, and the Save as skill button. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { SAVE_SKILL_COMMAND } from '../src/client/command.ts'
import { zh } from '../src/client/locales.ts'
import { inject, mountSkills, PANEL_ID } from '../src/client/mount.ts'
import { SaveSkillButton, type SaveSkillButtonProps, type SaveSkillInjected } from '../src/client/SaveSkillButton.tsx'
import { SkillsIcon } from '../src/client/SkillsIcon.tsx'
import type { SkillsPageInjected } from '../src/client/SkillsPage.tsx'
import type { BobSkillInstallProgress, BobSkillInstallStep } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-bob-skills', descriptors: [] }
const SESSION = brandString<SessionId>('session')
const FAILED = { ok: false, error: new RemoteError('gateway/internal', 'connection lost', {}) }
const answered = (value: unknown) => Promise.resolve<unknown>({ ok: true, value })

const contexts: Context[] = []
afterEach(async () => {
  cleanup()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.doUnmock('@deepseek-ai/dsh-bob-skills/remote')
})

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  const unmount = vi.fn(() => Promise.resolve())
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    $mount(value: TypertRemoteContribution) {
      expect(value).toBe(contribution)
      return Promise.resolve(unmount)
    }
  }
  new TestRemote()
  const calls = {
    catalog: vi.fn(() => answered({ status: 'listed', skills: [], online: { status: 'no-key' } })),
    preview: vi.fn(() => Promise.resolve<unknown>(FAILED)),
    installSkill: vi.fn(async function* (_id: string, _version: string): AsyncGenerator<BobSkillInstallProgress> {
      yield { steps: [{ kind: 'files', name: 'a', state: 'running' }] }
      yield { steps: [{ kind: 'files', name: 'a', state: 'done' }], result: { status: 'current' } }
    }),
    removeSkill: vi.fn(() => answered({ status: 'not-installed' })),
    checkSkill: vi.fn(() => answered({ status: 'not-installed' })),
    repairCheck: vi.fn(() => answered({ status: 'repaired' })),
    userSkills: vi.fn(() => answered({ status: 'listed', skills: [] })),
    exportSkill: vi.fn(() => Promise.resolve<unknown>(FAILED)),
  }
  ctx.provide('remote.bobSkills', calls as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const send = vi.fn(async (_text: string) => {})
  const conversations = new Map<SessionId, { send: typeof send }>([[SESSION, { send }]])
  ctx.provide('sessions', {
    scope: (sessionId: SessionId) => {
      const conversation = conversations.get(sessionId)
      return conversation === undefined ? undefined : { get: (name: string) => name === 'conversation' ? conversation : undefined }
    },
  } as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'main': { kind: 'keyed', scope: 'root' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
  return { ctx, unmount, calls, send }
}

function pageFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & SkillsPageInjected {
  assert(typeof value.catalog === 'function')
}

function saveFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & SaveSkillInjected {
  assert(typeof value.save === 'function')
}

function page(ctx: Context): SkillsPageInjected {
  const entry = ctx.slots.entries('main')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  pageFace(face)
  return face
}

function saver(ctx: Context, sessionId: SessionId): SaveSkillInjected {
  const entry = ctx.slots.entries('conversation.session.header.utilities')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  // The header utilities slot injects per Session; its entry list types `inject` for every scope.
  const face = (entry.inject as (sessionId: SessionId) => Record<string, unknown>)(sessionId)
  saveFace(face)
  return face
}

it('registers the panel, the page and the header button, and withdraws them before the Remote', async () => {
  const b = await fixture()
  const dispose = await mountSkills(b.ctx, contribution)
  expect(inject).toEqual(['remote', 'slots', 'locale', 'sessions'])
  const [panel] = b.ctx.slots.entries('sidebar.panellist')
  expect([panel?.options.id, panel?.options.order, panel?.locale]).toEqual([PANEL_ID, 30, 'bobSkills'])
  expect((panel?.options.label as () => string)()).toBe('Skills')
  expect(b.ctx.slots.entries('main')[0]?.options.key).toBe(PANEL_ID)
  const [button] = b.ctx.slots.entries('conversation.session.header.utilities')
  expect([button?.options.id, button?.options.order]).toEqual(['bob-save-skill', -6])
  await dispose()
  for (const slot of ['sidebar.panellist', 'main', 'conversation.session.header.utilities'] as const) expect(b.ctx.slots.entries(slot)).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('passes Remote answers to the page and reduces failed calls', async () => {
  const b = await fixture()
  await mountSkills(b.ctx, contribution)
  const face = page(b.ctx)
  expect(await face.catalog(true)).toEqual({ status: 'listed', skills: [], online: { status: 'no-key' } })
  expect(b.calls.catalog).toHaveBeenCalledWith({ refresh: true })
  expect(await face.preview('a', '1.0.0')).toEqual({ status: 'error' })
  expect(b.calls.preview).toHaveBeenCalledWith('a', '1.0.0')
  expect(await face.remove('a')).toEqual({ status: 'not-installed' })
  expect(b.calls.removeSkill).toHaveBeenCalledWith('a')
  expect(await face.check('a')).toEqual({ status: 'not-installed' })
  expect(b.calls.checkSkill).toHaveBeenCalledWith('a')
  expect(await face.repair('a', 'signed-in')).toEqual({ status: 'repaired' })
  expect(b.calls.repairCheck).toHaveBeenCalledWith('a', 'signed-in')
  expect(await face.userSkills()).toEqual({ status: 'listed', skills: [] })
  expect(await face.exportSkill('a')).toEqual({ status: 'error' })
  expect(b.calls.exportSkill).toHaveBeenCalledWith('a')
})

it('passes each install update to the page and returns the result the stream ends with', async () => {
  const b = await fixture()
  await mountSkills(b.ctx, contribution)
  const face = page(b.ctx)
  const progress = vi.fn((_steps: readonly BobSkillInstallStep[]) => {})
  expect(await face.install('a', '1.0.0', progress)).toEqual({ status: 'current' })
  expect(b.calls.installSkill).toHaveBeenCalledWith('a', '1.0.0')
  expect(progress.mock.calls).toEqual([[[{ kind: 'files', name: 'a', state: 'running' }]], [[{ kind: 'files', name: 'a', state: 'done' }]]])
  b.calls.installSkill.mockImplementationOnce(async function* () {})
  expect(await face.install('a', '1.0.0', progress)).toEqual({ status: 'error' })
  b.calls.installSkill.mockImplementationOnce(async function* () {
    yield { steps: [{ kind: 'files', name: 'a', state: 'running' }] }
    throw new RemoteError('gateway/internal', 'connection lost', {})
  })
  expect(await face.install('a', '1.0.0', progress)).toEqual({ status: 'error' })
  expect(progress).toHaveBeenCalledTimes(3)
})

it('sends /save-skill into the Session the button belongs to', async () => {
  const b = await fixture()
  await mountSkills(b.ctx, contribution)
  await saver(b.ctx, SESSION).save()
  expect(b.send).toHaveBeenCalledWith(SAVE_SKILL_COMMAND)
  expect(SAVE_SKILL_COMMAND).toBe('/save-skill')
  await expect(saver(b.ctx, brandString<SessionId>('closed')).save()).rejects.toThrow('bob-skills: session closed has no conversation')
})

it('loads the browser entry through its generated Remote contribution', async () => {
  const b = await fixture()
  vi.doMock('@deepseek-ai/dsh-bob-skills/remote', () => ({ default: contribution }))
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  expect(browser.PANEL_ID).toBe(PANEL_ID)
  expect(browser.SAVE_SKILL_COMMAND).toBe(SAVE_SKILL_COMMAND)
  const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber
  expect(b.ctx.slots.entries('main')).toHaveLength(1)
  await fiber.dispose()
  expect(b.ctx.slots.entries('main')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('draws the sidebar icon at the requested size', () => {
  const { container } = render(<SkillsIcon {...{ size: 18 } as Parameters<typeof SkillsIcon>[0]} />)
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('18')
})

function button(openState: string, save: () => Promise<void>) {
  const props = { useSession: (select: (snapshot: { openState: string }) => unknown) => select({ openState }), save, t: makeTranslate(zh) }
  return render(<SaveSkillButton {...props as never as SaveSkillButtonProps} />)
}

it('shows the Save as skill button once the Session is open, and says when the command did not go out', async () => {
  expect(button('opening', async () => {}).container.innerHTML).toBe('')
  cleanup()
  const save = vi.fn(async () => {})
  button('open', save)
  fireEvent.click(screen.getByRole('button', { name: '保存为技能' }))
  expect(save).toHaveBeenCalledOnce()
  await waitFor(() => { expect(screen.getByRole('button', { name: '保存为技能' }).hasAttribute('disabled')).toBe(false) })
  save.mockRejectedValueOnce(new Error('closed'))
  fireEvent.click(screen.getByRole('button', { name: '保存为技能' }))
  expect(await screen.findByRole('button', { name: '没有发送成功，请重试。' })).toBeTruthy()
})
