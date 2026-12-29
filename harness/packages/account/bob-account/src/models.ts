/**
 * Turn the models an account may call into pi-ai provider routes. Bob API serves every model over the protocol
 * its vendor speaks, so one key reaches three routes: Anthropic Messages, OpenAI Responses, and OpenAI Chat
 * Completions.
 *
 * @module dsh-bob-account/models
 */
import { builtinProviders, getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import type { BuiltinProvider } from '@earendil-works/pi-ai/providers/all'
import type { Api, Model, ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { PiAiModelProfile, PiAiProviderProfile, PiAiReasoningEfforts } from '@deepseek-ai/dsh-llm-pi-ai'
import { isRecord } from './http.ts'

/** The protocol family a model is served over. */
export type BobRouteKind = 'claude' | 'gpt' | 'chat'

/** Every route kind, in the order selectors list them. */
export const BOB_ROUTE_KINDS: readonly BobRouteKind[] = ['claude', 'gpt', 'chat']

/** Route key, display name and wire protocol of each kind. */
export const BOB_ROUTES: Readonly<Record<BobRouteKind, { readonly provider: string; readonly displayName: string; readonly api: string }>> = {
  claude: { provider: 'bob-claude', displayName: 'Bob API · Claude', api: 'anthropic-messages' },
  gpt: { provider: 'bob-gpt', displayName: 'Bob API · GPT', api: 'openai-responses' },
  chat: { provider: 'bob', displayName: 'Bob API', api: 'openai-completions' },
}

/** One model as the site lists it for a key. */
export interface BobListedModel {
  readonly id: string
  /** The site's endpoint types for the model (`openai`, `openai-response`, `anthropic`, ...); empty when it gave none. */
  readonly endpoints: readonly string[]
  /** The model's context window in tokens, when the site reports one. */
  readonly contextWindow?: number | undefined
  /** The longest answer the model writes, in tokens, when the site reports one. */
  readonly maxOutputTokens?: number | undefined
}

/** The limits the site reports for one model. */
export type BobModelLimits = Pick<BobListedModel, 'contextWindow' | 'maxOutputTokens'>

/** A token count the site reported: a positive whole number, or undefined for any other value. */
function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * Read the models the site lists for a key.
 * @param body - the response body of `GET /v1/models`.
 * @returns the models in the site's order, or undefined when the body is not a model list.
 */
export function parseListedModels(body: unknown): BobListedModel[] | undefined {
  const entries: unknown = isRecord(body) ? body.data : undefined
  if (!Array.isArray(entries)) return undefined
  return entries.flatMap((entry: unknown): BobListedModel[] => {
    if (!isRecord(entry) || typeof entry.id !== 'string') return []
    const endpoints = Array.isArray(entry.supported_endpoint_types) ? entry.supported_endpoint_types.filter((type): type is string => typeof type === 'string') : []
    const contextWindow = tokenCount(entry.context_length)
    const maxOutputTokens = tokenCount(entry.max_output_tokens)
    return [{
      id: entry.id, endpoints,
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxOutputTokens === undefined ? {} : { maxOutputTokens },
    }]
  })
}

/** Model ids per route kind, in listing order. */
export type BobCatalog = Readonly<Record<BobRouteKind, readonly string[]>>

/** A catalog offering nothing. */
export const EMPTY_CATALOG: BobCatalog = { claude: [], gpt: [], chat: [] }

/** English failure text of a key whose group the account can no longer use. */
export const GROUP_UNAVAILABLE_MESSAGE = 'The Bob API account can no longer use the group of the selected key; choose another key in settings, or change the key\'s group on the site.'
/** English failure text of a model the site does not offer to the key in its group. */
export const MODEL_NOT_OFFERED_MESSAGE = 'The group of the selected Bob API key does not offer this model; choose another model, or another key in settings.'

/** How a Bob-routed step must end when its provider serves no model. */
export interface RouteOutage {
  /** The failure code: the account is signed out, its key's group is gone, or its key cannot be used. */
  readonly code: 'ACCOUNT_SIGN_IN_REQUIRED' | 'MODEL_GROUP_UNAVAILABLE' | 'AUTH'
  /** English failure text; the chat view shows a localized message keyed by the code. */
  readonly message: string
}

/** The failure of a step whose account is signed out. */
export const SIGN_IN_REQUIRED: RouteOutage = { code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'Sign in to Bob API to run this model.' }

/**
 * Why a step routed to a Bob provider cannot run, when that provider currently offers no model. The routes are torn
 * down when the account signs out or its key becomes unusable (quota exhausted, disabled, or refused); without this
 * the step reaches the dispatch and fails with the internal `NO_ADAPTER` ("no adapter registered for provider ...").
 * @param provider - the provider the step selected.
 * @param catalog - the models each route kind currently offers.
 * @param access - the account's model-access status, with its reason and message when it needs attention.
 * @returns the failure the step should end with, or undefined when the route is live, the provider is not a Bob
 * route, or model access is still being prepared.
 */
export function routeOutage(
  provider: string,
  catalog: BobCatalog,
  access: { readonly status: string; readonly reason?: string; readonly message?: string },
): RouteOutage | undefined {
  const kind = BOB_ROUTE_KINDS.find(candidate => BOB_ROUTES[candidate].provider === provider)
  if (kind === undefined || catalog[kind].length > 0) return undefined
  if (access.status === 'signed-out') return SIGN_IN_REQUIRED
  if (access.status === 'needs-attention' && access.reason === 'group-unavailable') {
    return { code: 'MODEL_GROUP_UNAVAILABLE', message: GROUP_UNAVAILABLE_MESSAGE }
  }
  if (access.status === 'needs-attention') {
    const detail = access.message !== undefined && access.message !== '' ? ` (${access.message})` : ''
    return { code: 'AUTH', message: `The selected Bob API key cannot be used; choose another key in settings.${detail}` }
  }
  return undefined
}

/** Words in a model id that mark a model no chat route can serve. */
const NOT_CHAT = ['image', 'audio', 'video', 'embedding', 'asr', 'tts', 'whisper', 'dall-e', 'rerank', 'moderation', 'speech', 'realtime']

function prefersMessages(id: string): boolean {
  return /claude|anthropic|sonnet/u.test(id)
}

function prefersResponses(id: string): boolean {
  return /^(?:gpt-[5-9]|o[134](?:-|$))/u.test(id) || id.includes('codex')
}

/**
 * Choose the route that serves one listed model. The site's endpoint types say which protocols are possible; the
 * model's family chooses among them, because a relay channel may accept every protocol for every model.
 * @param model - the listed model.
 * @returns the route kind, or undefined for a model no chat route serves.
 */
export function routeOf(model: BobListedModel): BobRouteKind | undefined {
  const id = model.id.toLowerCase()
  if (NOT_CHAT.some(word => id.includes(word))) return undefined
  if (model.endpoints.length === 0) return prefersMessages(id) ? 'claude' : prefersResponses(id) ? 'gpt' : 'chat'
  const messages = model.endpoints.includes('anthropic')
  const responses = model.endpoints.includes('openai-response')
  const completions = model.endpoints.includes('openai')
  if (prefersMessages(id) && messages) return 'claude'
  if (prefersResponses(id) && responses) return 'gpt'
  if (completions) return 'chat'
  if (responses) return 'gpt'
  if (messages) return 'claude'
  return undefined
}

/**
 * Sort the listed models onto their routes.
 * @param models - the site's listing for one key.
 * @returns model ids per route kind, without duplicates.
 */
export function catalogOf(models: readonly BobListedModel[]): BobCatalog {
  const catalog: Record<BobRouteKind, string[]> = { claude: [], gpt: [], chat: [] }
  const seen = new Set<string>()
  for (const model of models) {
    if (model.id === '' || seen.has(model.id)) continue
    seen.add(model.id)
    const kind = routeOf(model)
    if (kind !== undefined) catalog[kind].push(model.id)
  }
  return catalog
}

/** Vendors whose installed entry describes a model best, first. */
const PREFERRED_VENDORS = ['anthropic', 'openai', 'google', 'deepseek', 'xai', 'zai', 'moonshotai', 'minimax']

/**
 * Installed pi-ai models by lowercase id. The site lists ids only, so capacity, modalities and reasoning levels
 * come from the installed entry of the same id when one exists.
 */
function installedModels(): Map<string, Model<Api>> {
  const index = new Map<string, Model<Api>>()
  const vendors = builtinProviders().map(provider => provider.id)
  const ordered = [...PREFERRED_VENDORS.filter(vendor => vendors.includes(vendor)), ...vendors.filter(vendor => !PREFERRED_VENDORS.includes(vendor))]
  for (const vendor of ordered) {
    for (const model of getBuiltinModels(vendor as BuiltinProvider) as Model<Api>[]) {
      const key = model.id.toLowerCase()
      if (!index.has(key)) index.set(key, model)
    }
  }
  return index
}

/** Suffixes a relay adds to an id to select a variant of the same model. */
const VARIANT_SUFFIX = /-(?:thinking|nothinking|high|medium|low|minimal|xhigh|max|search)$/u

function installedModel(index: ReadonlyMap<string, Model<Api>>, id: string): Model<Api> | undefined {
  const lower = id.toLowerCase()
  const bare = lower.slice(lower.lastIndexOf('/') + 1)
  return index.get(lower) ?? index.get(bare) ?? index.get(bare.replace(VARIANT_SUFFIX, ''))
}

/** Levels offered for a reasoning model whose installed entry spells none. */
const BUDGET_LEVELS: readonly ModelThinkingLevel[] = ['low', 'medium', 'high']

/** The selectable reasoning levels of one installed model, in the profile's spelling. */
function reasoningEfforts(model: Model<Api>): PiAiReasoningEfforts | undefined {
  if (!model.reasoning) return undefined
  const efforts: PiAiReasoningEfforts = {}
  const map = model.thinkingLevelMap
  if (map === undefined) {
    efforts.off = null
    for (const level of BUDGET_LEVELS) efforts[level] = level
    return efforts
  }
  // In the installed map null marks a level the model lacks and a string its wire spelling.
  if (map.off !== null) efforts.off = map.off ?? null
  let offered = false
  for (const [level, wire] of Object.entries(map) as [ModelThinkingLevel, string | null | undefined][]) {
    if (level === 'off' || typeof wire !== 'string' || wire === '') continue
    efforts[level] = wire
    offered = true
  }
  if (!offered) for (const level of BUDGET_LEVELS) if (map[level] !== null) { efforts[level] = level; offered = true }
  return offered ? efforts : undefined
}

/** Largest answer a Claude model the installed catalog does not describe accepts as `max_tokens`. */
function claudeMaxTokens(id: string): number {
  if (/claude-3-(?:opus|sonnet|haiku)/u.test(id)) return 4096
  if (/claude-3-5/u.test(id)) return 8192
  if (/opus-4(?:-[01])?(?:-\d{8})?$/u.test(id)) return 32_000
  return 64_000
}

/** Options of {@link routeProfile}. */
export interface RouteProfileOptions {
  /** Site origin. */
  readonly origin: string
  /** Credential reference of the model key. */
  readonly apiKeyEnv: string
  /** Whether models declare their reasoning levels; false serves every model without reasoning. */
  readonly reasoning: boolean
  /** The limits the site reported, by model id. They take precedence over the installed catalog. */
  readonly limits: ReadonlyMap<string, BobModelLimits>
  /** The price of each model for the key, by model id; a model without one shows no price. */
  readonly prices: ReadonlyMap<string, NonNullable<PiAiModelProfile['price']>>
}

/** Answer length every model of a route is asked for, unless its own limit is lower. */
const DEFAULT_MAX_TOKENS = 16_384

/**
 * Build the pi-ai profile of one route.
 * @param kind - the route kind.
 * @param ids - model ids the route serves.
 * @param options - site origin, key reference, reasoning choice, and the limits and prices the site reported.
 * @returns the complete profile.
 */
export function routeProfile(kind: BobRouteKind, ids: readonly string[], options: RouteProfileOptions): PiAiProviderProfile {
  const index = installedModels()
  const route = BOB_ROUTES[kind]
  const models = ids.map((id): PiAiModelProfile => {
    const known = installedModel(index, id)
    const site = options.limits.get(id)
    const lower = id.toLowerCase()
    const entry: PiAiModelProfile = { id }
    const price = options.prices.get(id)
    if (price !== undefined) entry.price = price
    if (known !== undefined) {
      entry.input = [...known.input]
      if (known.id.toLowerCase() === lower) entry.name = known.name
    }
    const contextWindow = site?.contextWindow ?? known?.contextWindow
    if (contextWindow !== undefined) entry.contextWindow = contextWindow
    // Anthropic Messages requires max_tokens, and refuses a value above the model's own limit.
    if (kind === 'claude') entry.maxTokens = site?.maxOutputTokens ?? known?.maxTokens ?? claudeMaxTokens(lower)
    else if (site?.maxOutputTokens !== undefined && site.maxOutputTokens < DEFAULT_MAX_TOKENS) entry.maxTokens = site.maxOutputTokens
    if (options.reasoning) {
      if (kind === 'chat' && lower.includes('deepseek')) {
        // DeepSeek refuses a tool-call follow-up that omits the reasoning text of the turn before it.
        entry.reasoningEfforts = { off: null, high: 'high' }
        entry.compat = { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true }
      } else if (known !== undefined) {
        const efforts = reasoningEfforts(known)
        if (efforts !== undefined) entry.reasoningEfforts = efforts
      }
    }
    return entry
  })
  return {
    displayName: route.displayName,
    apiKeyEnv: options.apiKeyEnv,
    api: route.api,
    // The account's balance pays, so a quota failure opens the account's top-up notice.
    billing: 'account',
    // Anthropic clients append /v1/messages themselves; OpenAI clients expect the /v1 root.
    baseURL: kind === 'claude' ? options.origin : `${options.origin}/v1`,
    defaultInput: ['text', 'image'],
    defaultContextWindow: kind === 'claude' ? 200_000 : 128_000,
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    // The site keeps a conversation on one upstream, where its prompt cache is, by the conversation named in the body:
    // `metadata.user_id` for Claude and `prompt_cache_key` for the others. GPT requests carry the key by default.
    ...kind === 'claude' ? { sessionMetadata: true } : {},
    // The relay forwards Chat Completions to many vendors; these are the fields all of them accept. The site drops
    // `prompt_cache_key` for the vendors whose requests it rebuilds.
    ...kind === 'chat' ? { compat: {
      supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' as const, promptCacheKeyMode: 'enabled' as const,
    } } : {},
    models,
  }
}

/** Model families tried in order when choosing the model a new conversation starts with. */
const DEFAULT_PREFERENCE: readonly RegExp[] = [/claude.*sonnet/u, /claude.*opus/u, /claude/u, /^gpt-[5-9]/u, /deepseek/u, /glm|kimi|qwen|doubao/u]

/**
 * Choose the model a new conversation starts with when the saved choice is not offered.
 * @param catalog - the offered models.
 * @returns route key and model id, or undefined when nothing is offered.
 */
export function preferredModel(catalog: BobCatalog): { provider: string; model: string } | undefined {
  const offered = BOB_ROUTE_KINDS.flatMap(kind => catalog[kind].map(model => ({ provider: BOB_ROUTES[kind].provider, model })))
  for (const family of DEFAULT_PREFERENCE) {
    const matches = offered.filter(entry => family.test(entry.model.toLowerCase()) && !VARIANT_SUFFIX.test(entry.model.toLowerCase()))
    // Ids of one family sort by version, so the last one names the newest.
    const newest = matches.sort((left, right) => left.model.localeCompare(right.model, 'en', { numeric: true })).at(-1)
    if (newest !== undefined) return newest
  }
  return offered[0]
}
