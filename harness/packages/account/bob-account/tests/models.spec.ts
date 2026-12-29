/** Listed models are sorted onto the route whose protocol serves them. */
import { describe, expect, it } from 'vitest'
import { BOB_ROUTES, catalogOf, EMPTY_CATALOG, parseListedModels, preferredModel, routeOf, routeOutage, routeProfile } from '../src/models.ts'
import type { BobCatalog } from '../src/models.ts'

const all = ['openai', 'openai-response', 'anthropic']

describe('route of one listed model', () => {
  it.each([
    ['claude-sonnet-4-5', all, 'claude'],
    ['claude-opus-4-1', ['anthropic'], 'claude'],
    ['gpt-5', all, 'gpt'],
    ['o3-mini', ['openai', 'openai-response'], 'gpt'],
    ['gpt-5-codex', ['openai-response'], 'gpt'],
    ['gpt-4o', all, 'chat'],
    ['deepseek-chat', all, 'chat'],
    ['glm-4.6', ['openai'], 'chat'],
  ] as const)('%s offered over %j uses the %s route', (id, endpoints, kind) => {
    expect(routeOf({ id, endpoints })).toBe(kind)
  })

  it('falls back to a protocol the site offers when the family protocol is missing', () => {
    expect(routeOf({ id: 'claude-sonnet-4-5', endpoints: ['openai'] })).toBe('chat')
    expect(routeOf({ id: 'gpt-5', endpoints: ['openai'] })).toBe('chat')
    expect(routeOf({ id: 'deepseek-chat', endpoints: ['anthropic'] })).toBe('claude')
    expect(routeOf({ id: 'kimi-k2', endpoints: ['openai-response'] })).toBe('gpt')
  })

  it('chooses by family when the site lists no endpoint types', () => {
    expect(routeOf({ id: 'claude-haiku-4-5', endpoints: [] })).toBe('claude')
    expect(routeOf({ id: 'gpt-5', endpoints: [] })).toBe('gpt')
    expect(routeOf({ id: 'qwen-max', endpoints: [] })).toBe('chat')
  })

  it.each(['gpt-image-1', 'text-embedding-3-large', 'whisper-1', 'tts-1', 'bge-rerank-v2', 'sora-video', 'gpt-4o-realtime'])(
    'leaves out %s, which no chat route serves', (id) => {
      expect(routeOf({ id, endpoints: all })).toBeUndefined()
    },
  )

  it('leaves out a model offered only over an unknown protocol', () => {
    expect(routeOf({ id: 'gemini-2.5-pro', endpoints: ['gemini'] })).toBeUndefined()
  })
})

describe('catalog of a listing', () => {
  it('keeps listing order per route and drops duplicates, empty ids, and non-chat models', () => {
    expect(catalogOf([
      { id: 'gpt-5', endpoints: all },
      { id: 'claude-sonnet-4-5', endpoints: all },
      { id: '', endpoints: all },
      { id: 'deepseek-chat', endpoints: ['openai'] },
      { id: 'gpt-5', endpoints: all },
      { id: 'text-embedding-3-small', endpoints: ['openai'] },
      { id: 'claude-opus-4-1', endpoints: all },
    ])).toEqual({ claude: ['claude-sonnet-4-5', 'claude-opus-4-1'], gpt: ['gpt-5'], chat: ['deepseek-chat'] })
    expect(catalogOf([])).toEqual(EMPTY_CATALOG)
  })
})

describe('model a new conversation starts with', () => {
  it('prefers the newest Claude Sonnet, ignoring variant suffixes', () => {
    expect(preferredModel({
      claude: ['claude-opus-4-1', 'claude-sonnet-4', 'claude-sonnet-4-5', 'claude-sonnet-4-5-thinking'],
      gpt: ['gpt-5'], chat: ['deepseek-chat'],
    })).toEqual({ provider: 'bob-claude', model: 'claude-sonnet-4-5' })
  })

  it('falls through the family order, then to the first offered model', () => {
    expect(preferredModel({ claude: ['claude-opus-4-1'], gpt: ['gpt-5'], chat: [] })).toEqual({ provider: 'bob-claude', model: 'claude-opus-4-1' })
    expect(preferredModel({ claude: [], gpt: ['gpt-5', 'gpt-5.1'], chat: ['deepseek-chat'] })).toEqual({ provider: 'bob-gpt', model: 'gpt-5.1' })
    expect(preferredModel({ claude: [], gpt: [], chat: ['glm-4.6', 'deepseek-chat'] })).toEqual({ provider: 'bob', model: 'deepseek-chat' })
    expect(preferredModel({ claude: [], gpt: [], chat: ['mistral-large'] })).toEqual({ provider: 'bob', model: 'mistral-large' })
    expect(preferredModel(EMPTY_CATALOG)).toBeUndefined()
  })
})

describe('route profile', () => {
  const options = { origin: 'https://site.example', apiKeyEnv: 'BOB_API_KEY', reasoning: true, limits: new Map(), prices: new Map() }

  it('declares the price the site gives a model', () => {
    const price = { currency: 'CNY', unit: 'million-tokens', input: 21.9, output: 109.5 } as const
    const [priced, unpriced] = routeProfile('claude', ['claude-sonnet-4-5', 'claude-next'], { ...options, prices: new Map([['claude-sonnet-4-5', price]]) }).models!
    expect(priced?.price).toEqual(price)
    expect(unpriced?.price).toBeUndefined()
  })

  it('gives Anthropic clients the site origin and OpenAI clients its /v1 root', () => {
    expect(routeProfile('claude', ['claude-sonnet-4-5'], options)).toMatchObject({
      displayName: BOB_ROUTES.claude.displayName, api: 'anthropic-messages', baseURL: 'https://site.example', apiKeyEnv: 'BOB_API_KEY', billing: 'account',
    })
    expect(routeProfile('gpt', ['gpt-5'], options)).toMatchObject({ api: 'openai-responses', baseURL: 'https://site.example/v1' })
    expect(routeProfile('chat', ['glm-4.6'], options)).toMatchObject({
      api: 'openai-completions', baseURL: 'https://site.example/v1',
      compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens', promptCacheKeyMode: 'enabled' },
    })
  })

  it('names the conversation in the body field the site reads for each protocol', () => {
    expect(routeProfile('claude', ['claude-sonnet-4-5'], options).sessionMetadata).toBe(true)
    expect(routeProfile('gpt', ['gpt-5'], options)).not.toHaveProperty('sessionMetadata')
    expect(routeProfile('chat', ['glm-4.6'], options)).not.toHaveProperty('sessionMetadata')
    expect(routeProfile('chat', ['glm-4.6'], options).compat).toMatchObject({ promptCacheKeyMode: 'enabled' })
  })

  it('always sets max_tokens for Claude models, with a limit the model accepts when the catalog does not know it', () => {
    const models = routeProfile('claude', ['claude-3-haiku-custom', 'claude-3-5-sonnet-custom', 'claude-opus-4-custom', 'claude-next'], options).models!
    expect(models.every(model => typeof model.maxTokens === 'number' && model.maxTokens > 0)).toBe(true)
    expect(models.find(model => model.id === 'claude-next')!.maxTokens).toBe(64_000)
  })

  it('sends DeepSeek reasoning in the format DeepSeek requires on the chat route', () => {
    const [model] = routeProfile('chat', ['deepseek-chat'], options).models!
    expect(model).toMatchObject({
      id: 'deepseek-chat', reasoningEfforts: { off: null, high: 'high' },
      compat: { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true },
    })
  })

  it('declares no reasoning levels when reasoning is turned off for the route', () => {
    const profile = routeProfile('chat', ['deepseek-chat', 'glm-4.6'], { ...options, reasoning: false })
    expect(profile.models!.every(model => model.reasoningEfforts === undefined)).toBe(true)
  })

  it('takes the limits the site reports over the installed catalog and the route defaults', () => {
    const limits = new Map([
      ['claude-sonnet-4-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000 }],
      ['glm-4.6', { contextWindow: 1_000_000, maxOutputTokens: 131_072 }],
      ['small-model', { contextWindow: 32_768, maxOutputTokens: 8_192 }],
    ])
    const [claude] = routeProfile('claude', ['claude-sonnet-4-5'], { ...options, limits }).models!
    expect(claude).toMatchObject({ contextWindow: 1_000_000, maxTokens: 128_000 })
    const [glm, small, unlisted] = routeProfile('chat', ['glm-4.6', 'small-model', 'brand-new-model'], { ...options, limits }).models!
    // Other routes ask for the route default answer length, or less when the model writes less.
    expect(glm).toMatchObject({ id: 'glm-4.6', contextWindow: 1_000_000 })
    expect(glm!.maxTokens).toBeUndefined()
    expect(small).toEqual({ id: 'small-model', contextWindow: 32_768, maxTokens: 8_192 })
    expect(unlisted).toEqual({ id: 'brand-new-model' })
  })

  it('keeps the installed catalog window when the site reports none', () => {
    const [withSite] = routeProfile('claude', ['claude-sonnet-4-6'], { ...options, limits: new Map([['claude-sonnet-4-6', {}]]) }).models!
    const [withoutSite] = routeProfile('claude', ['claude-sonnet-4-6'], options).models!
    expect(withSite!.contextWindow).toBeGreaterThan(0)
    expect(withSite).toEqual(withoutSite)
  })

  it('keeps an unknown model with the route defaults', () => {
    const profile = routeProfile('chat', ['brand-new-model'], options)
    expect(profile.models).toEqual([{ id: 'brand-new-model' }])
    expect(profile).toMatchObject({ defaultContextWindow: 128_000, defaultMaxTokens: 16_384, defaultInput: ['text', 'image'] })
  })
})

it('reads the listed models with their usable limits and refuses a body without a list', () => {
  expect(parseListedModels({ data: [
    { id: 'claude-sonnet-4-5', supported_endpoint_types: ['anthropic', 7], context_length: 200_000, max_output_tokens: 0 },
    { id: 'deepseek-chat', context_length: '131072', max_output_tokens: 8_192 },
    { name: 'no id' }, null,
  ] })).toEqual([
    { id: 'claude-sonnet-4-5', endpoints: ['anthropic'], contextWindow: 200_000 },
    { id: 'deepseek-chat', endpoints: [], maxOutputTokens: 8_192 },
  ])
  expect(parseListedModels({ data: {} })).toBeUndefined()
  expect(parseListedModels('bad gateway')).toBeUndefined()
})

describe('route outage of a step whose Bob provider has no model', () => {
  const live: BobCatalog = { claude: ['claude-sonnet-4-5'], gpt: [], chat: ['deepseek-chat'] }

  it('ignores a provider that is not a Bob route', () => {
    expect(routeOutage('openai', EMPTY_CATALOG, { status: 'needs-attention' })).toBeUndefined()
  })

  it('passes a Bob route that still offers the model', () => {
    expect(routeOutage('bob', live, { status: 'ready' })).toBeUndefined()
    expect(routeOutage(BOB_ROUTES.claude.provider, live, { status: 'ready' })).toBeUndefined()
  })

  it('passes while model access is still being prepared', () => {
    expect(routeOutage('bob', EMPTY_CATALOG, { status: 'preparing' })).toBeUndefined()
  })

  it('asks for sign-in when the account is signed out', () => {
    expect(routeOutage('bob', EMPTY_CATALOG, { status: 'signed-out' }))
      .toEqual({ code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'Sign in to Bob API to run this model.' })
  })

  it('reports a group that is gone apart from an unusable key', () => {
    expect(routeOutage('bob', EMPTY_CATALOG, { status: 'needs-attention', reason: 'group-unavailable' })?.code).toBe('MODEL_GROUP_UNAVAILABLE')
    expect(routeOutage('bob', EMPTY_CATALOG, { status: 'needs-attention', reason: 'key-unusable' })?.code).toBe('AUTH')
    expect(routeOutage('bob', live, { status: 'needs-attention', reason: 'group-unavailable' })).toBeUndefined()
  })

  it('reports an unusable key, with the site message when there is one', () => {
    expect(routeOutage('bob', EMPTY_CATALOG, { status: 'needs-attention' }))
      .toEqual({ code: 'AUTH', message: 'The selected Bob API key cannot be used; choose another key in settings.' })
    expect(routeOutage('bob', EMPTY_CATALOG, { status: 'needs-attention', message: 'quota exhausted' }))
      .toEqual({ code: 'AUTH', message: 'The selected Bob API key cannot be used; choose another key in settings. (quota exhausted)' })
  })
})
