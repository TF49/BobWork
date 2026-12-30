// @vitest-environment jsdom
/** Long context in the model menu and under a turn: when it shows, what it says and what the switch does. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BobLongContextProjection, BobModelAccess } from '@deepseek-ai/dsh-bob-account/types'
import { LONG_CONTEXT_PANE, LongContextNote, LongContextOption, LongContextPane, type LongContextOptionProps } from '../src/client/LongContextOption.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const access: BobModelAccess = {
  status: 'ready', keysUrl: 'https://site.example/keys', models: 2,
  catalog: { claude: ['claude-opus-5-6'], gpt: ['gpt-6-sol'], chat: [] },
  providers: { claude: 'bob-claude', gpt: 'bob-gpt', chat: 'bob' },
  tiers: { 'gpt-6-sol': { inputLimit: 271_999, price: { currency: 'USD', unit: 'million-tokens', input: 2, output: 10, longInput: { above: 271_999, input: 4, output: 15 } } } },
  defaultModel: { provider: 'bob-gpt', model: 'gpt-6-sol', pinned: true },
}
const GPT = { provider: 'bob-gpt', model: 'gpt-6-sol' }
const CLAUDE = { provider: 'bob-claude', model: 'claude-opus-5-6' }
const t = ((name: keyof typeof en, values: Record<string, string | number> = {}): string =>
  Object.entries(values).reduce<string>((text, [field, value]) => text.replace(`{${field}}`, String(value)), en[name])) as LongContextOptionProps['t']

interface Scene {
  longContext?: BobLongContextProjection | undefined
  modelSelection?: object
  contextPressure?: object
  origin?: string
  addressed?: boolean
  locked?: boolean
  modelAccess?: () => Promise<BobModelAccess>
  setLongContext?: (enabled: boolean) => Promise<void>
}

async function mount(Component: (props: never) => unknown, scene: Scene = {}, extra: object = {}) {
  const values: Record<string, unknown> = {
    longContext: 'longContext' in scene ? scene.longContext : { enabled: false, overruns: [] },
    modelSelection: scene.modelSelection ?? { lastUsed: null, next: GPT },
    contextPressure: scene.contextPressure ?? {},
  }
  const props = {
    t, sessionId: 's1', locked: scene.locked ?? false, openPane: vi.fn(), reportFailure: vi.fn(), dismiss: vi.fn(),
    useProjection: (key: string, select: (value: unknown) => unknown = value => value) => select(values[key]),
    useSession: (select: (state: object) => unknown) => select({ subagent: scene.addressed === true ? {} : null }),
    useSessions: (select: (state: object) => unknown) => select({ byId: { s1: { origin: scene.origin } } }),
    getModelAccess: scene.modelAccess ?? vi.fn(async () => access),
    setLongContext: scene.setLongContext ?? vi.fn(async () => undefined),
    ...extra,
  }
  // The slot runtime supplies more props than these components read.
  const View = Component as (props: object) => ReturnType<typeof LongContextOption>
  await act(async () => { render(<View {...props} />) })
  return props
}

it('leads from the model menu to its settings and shows the choice', async () => {
  const props = await mount(LongContextOption)
  const row = screen.getByRole('menuitem')
  expect(row.textContent).toBe(`${en.longContext}${en.longContextOff}`)
  expect(row.getAttribute('data-model-menu-pane')).toBe(LONG_CONTEXT_PANE)
  fireEvent.click(row)
  expect(props.openPane).toHaveBeenCalledWith({ key: LONG_CONTEXT_PANE, title: en.longContext })
  cleanup()
  await mount(LongContextOption, { longContext: { enabled: true, overruns: [] }, locked: true })
  expect(screen.getByRole('menuitem').textContent).toContain(en.longContextOn)
  expect(screen.getByRole('menuitem').hasAttribute('disabled')).toBe(true)
})

it('uses the last model, then the default one, while no choice is recorded', async () => {
  await mount(LongContextOption, { modelSelection: { lastUsed: CLAUDE, next: null } })
  expect(screen.queryByRole('menuitem')).toBeNull()
  await mount(LongContextOption, { modelSelection: { lastUsed: null, next: null } })
  expect(screen.queryByRole('menuitem')).not.toBeNull()
})

it.each<[string, Scene]>([
  ['a model with one price', { modelSelection: { lastUsed: GPT, next: CLAUDE } }],
  ['the same model of another provider', { modelSelection: { lastUsed: null, next: { ...GPT, provider: 'openai' } } }],
  ['a subagent', { origin: 'subagent' }],
  ['an addressed subagent', { addressed: true }],
  ['a Host without the projection', { longContext: undefined }],
  ['an unreachable Host', { modelAccess: async () => { throw new Error('offline') } }],
])('stays hidden for %s', async (_name, scene) => {
  await mount(LongContextOption, scene)
  expect(screen.queryByRole('menuitem')).toBeNull()
})

it('names the limit and both prices beside the switch', async () => {
  const props = await mount(LongContextPane)
  expect(screen.getByText(t('longContextLimit', { limit: '272K' }))).toBeTruthy()
  expect(screen.getAllByRole('definition').map(node => node.textContent)).toEqual([
    t('longContextRate', { input: '$2', output: '$10' }), t('longContextRate', { input: '$4', output: '$15' }),
  ])
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: en.longContext })) })
  expect(props.setLongContext).toHaveBeenCalledWith(true)
  expect(props.reportFailure).not.toHaveBeenCalled()
})

it('leaves the prices out until the site gave them', async () => {
  await mount(LongContextPane, { modelAccess: async () => ({ ...access, tiers: { 'gpt-6-sol': { inputLimit: 272_000 } } }) })
  expect(screen.getByRole('switch')).toBeTruthy()
  expect(screen.queryByRole('definition')).toBeNull()
})

it('warns that closing a conversation past the limit costs one more request at the second price', async () => {
  const enabled = { enabled: true, overruns: [] }
  await mount(LongContextPane, { longContext: enabled, contextPressure: { pressureTokens: 400_000, projectedTokens: 300_400 } })
  expect(screen.getByText(t('longContextClosing', { used: '301K' }))).toBeTruthy()
  cleanup()
  await mount(LongContextPane, { longContext: enabled, contextPressure: { pressureTokens: 100_000 } })
  expect(screen.queryByText(/still billed at the second price/)).toBeNull()
})

it('reports a choice the Host did not record', async () => {
  const props = await mount(LongContextPane, { setLongContext: async () => { throw new Error('offline') } })
  await act(async () => { fireEvent.click(screen.getByRole('switch')) })
  expect(props.reportFailure).toHaveBeenCalledWith(en.longContextFailed)
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(false)
})

it('notes a turn that passed the limit, and no other', async () => {
  const longContext = { enabled: false, overruns: [{ turn: 3, tokens: 285_100, limit: 272_000 }] }
  await mount(LongContextNote, { longContext }, { turn: { turn: 3 } })
  expect(screen.getByText(t('longContextOverrun', { tokens: '286K', limit: '272K' }))).toBeTruthy()
  cleanup()
  await mount(LongContextNote, { longContext }, { turn: { turn: 2 } })
  await mount(LongContextNote, { longContext: undefined }, { turn: { turn: 3 } })
  expect(document.body.textContent).toBe('')
})
