/**
 * Shorten a message that is too long to send whole: its full text goes to a file the agent can read, and the message
 * keeps the start, the end, and where the rest is.
 * @module dsh-bob-account/long-message
 */
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SpillRef } from '@deepseek-ai/dsh-spill'
import { characterTokens, estimateText } from './input-estimate.ts'

/** How {@link shortenMessage} cuts a message. */
export interface ShortenOptions {
  /** Tokens of one text the message keeps, half from its start and half from its end. */
  readonly keepTokens: number
  /** Save a full text; rejects when it cannot be stored. */
  readonly save: (text: string) => Promise<Pick<SpillRef, 'locator' | 'retrievalHint'>>
}

/** Number of leading characters that fit a token budget. */
function fitting(characters: readonly string[], budget: number): number {
  let used = 0
  const end = characters.findIndex((character) => {
    used += characterTokens(character)
    return used > budget
  })
  return end === -1 ? characters.length : end
}

/**
 * Shorten the long texts of a message; its other content stays.
 * @param message - the message.
 * @param options - how much stays, and where the full text goes.
 * @returns the shortened message under the same id, or the message itself when no text is longer than what may stay.
 */
export async function shortenMessage(message: UserMessage, options: ShortenOptions): Promise<UserMessage> {
  const { keepTokens, save } = options
  if (!message.content.some(block => block.type === 'text' && estimateText(block.text) > keepTokens)) return message
  const content: ContentBlock[] = []
  for (const block of message.content) {
    if (block.type !== 'text' || estimateText(block.text) <= keepTokens) {
      content.push(block)
      continue
    }
    const { locator, retrievalHint } = await save(block.text)
    // Whole code points, so that no cut splits a surrogate pair.
    const characters = Array.from(block.text)
    const head = fitting(characters, keepTokens / 2)
    const tail = characters.length - fitting(characters.toReversed(), keepTokens / 2)
    const notice = `（这条消息太长，这里省略了中间的 ${String(tail - head)} 个字符。全文已保存到 ${locator} 。${retrievalHint}）`
    content.push({ ...block, text: `${characters.slice(0, head).join('')}\n\n${notice}\n\n${characters.slice(tail).join('')}` })
  }
  return { ...message, content }
}
