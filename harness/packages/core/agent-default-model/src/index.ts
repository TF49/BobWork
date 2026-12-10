/**
 * Default model selection for an Agent without a session-specific selection.
 *
 * @module @deepseek-ai/dsh-agent-default-model
 */
import type {} from '@deepseek-ai/dsh-settings'

import type { Volatile } from '@deepseek-ai/cordis'

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-config-editor'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Default model selection for Agents created without an explicit model. */
    agentDefaultModel: AgentDefaultModelConfig
  }
}

/** Default model selection supplied by plugin configuration. */
export interface Config {
  /** Registered provider route. */
  provider: Volatile<string>
  /** Provider-owned model id. */
  model: Volatile<string>
  /** Adapter-owned reasoning effort; omission follows the provider default. */
  reasoningEffort: Volatile<string | undefined>
  /** Whether the person chose this default; a model chosen in a conversation then leaves it in place. */
  pinned: Volatile<boolean | undefined>
}

/** How {@link AgentDefaultModelConfig.saveSelection} treats a default the person pinned. */
export type DefaultModelSave =
  /** A model chosen in a conversation: it becomes the default unless one is pinned. */
  | 'follow'
  /** The person chose the default; models chosen in conversations leave it in place. */
  | 'pin'
  /** Replace the default and drop the pin, as when the pinned model is no longer offered. */
  | 'unpin'

/** Project stored settings onto the Agent-facing selection type. */
function selection(settings: { provider: string; model: string; reasoningEffort?: string }): ModelSelection {
  return {
    provider: settings.provider,
    model: settings.model,
    ...settings.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: brandString<ReasoningEffortId>(settings.reasoningEffort) },
  }
}

/**
 * Owns the default model selection independently of any Host or transport.
 * Each operation reads the owning Config references.
 */
export class AgentDefaultModelConfig extends Service {
  private saves: Promise<void> = Promise.resolve()

  static Config = z.object({
    provider: z.string().required().volatile(),
    model: z.string().required().volatile(),
    reasoningEffort: z.string().volatile(),
    pinned: z.boolean().volatile(),
  })

  constructor(private readonly ownerContext: Context, private config: Config) {
    super(ownerContext, 'agentDefaultModel')

    ownerContext.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ownerContext.fiber)) })
  }

  /**
   * Read the current default model selection.
   * @returns a detached provider, model, and optional reasoning selection.
   */
  currentSelection(): ModelSelection {
    const reasoningEffort = this.config.reasoningEffort.get()
    return selection({
      provider: this.config.provider.get(), model: this.config.model.get(),
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
    })
  }

  /**
   * Whether the person pinned the default, so models chosen in conversations leave it in place.
   * @returns true while a pinned default is saved.
   */
  isPinned(): boolean {
    return this.config.pinned.get() === true
  }

  /**
   * Save the complete default model selection. A deployment without a configuration
   * editor keeps its composition entry. Saves commit in submission order; a failed
   * save rejects its caller without blocking later saves. A `follow` save reads the
   * pin when its turn comes, so a pin saved just before it is respected.
   * @param next - resolved selection accepted by an entry point.
   * @param save - how the save treats a pinned default; `follow` leaves one in place.
   * @returns fulfillment after the optional profile write settles.
   */
  async saveSelection(next: ModelSelection, save: DefaultModelSave = 'follow'): Promise<void> {
    const entry = this.ownerContext.fiber.entry
    if (entry === undefined) return
    const editor = this.ctx.get('configEditor')
    if (editor === undefined) return
    const config = {
      provider: next.provider, model: next.model,
      ...next.reasoningEffort === undefined ? {} : { reasoningEffort: String(next.reasoningEffort) },
      ...save === 'pin' ? { pinned: true } : {},
    }
    const saved = this.saves.then(async () => {
      if (save === 'follow' && this.isPinned()) return
      await editor.edit(entry, () => config)
    })
    this.saves = saved.catch(() => {})
    await saved
  }
}

export default AgentDefaultModelConfig
