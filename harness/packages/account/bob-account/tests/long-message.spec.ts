import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SpillLocator } from '@deepseek-ai/dsh-spill'
import { describe, expect, it, vi } from 'vitest'
import { estimateText } from '../src/input-estimate.ts'
import { shortenMessage } from '../src/long-message.ts'

const message = (...content: ContentBlock[]) => createUserMessage({ content, source: { kind: 'user' } })
const text = (value: string): ContentBlock => ({ type: 'text', text: value })
const store = () => vi.fn(async (_text: string) => ({ locator: SpillLocator('/spill/message.txt'), retrievalHint: 'Use read.' }))
const texts = (content: readonly ContentBlock[]): string[] => content.map(block => block.type === 'text' ? block.text : block.type)

describe('shortenMessage', () => {
  it('leaves a message alone whose texts may stay', async () => {
    const save = store()
    const short = message(text('word'.repeat(1000)), text('字'.repeat(1000)))
    expect(await shortenMessage(short, { keepTokens: 1000, save })).toBe(short)
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps both ends, says where the rest is, and stores the whole text', async () => {
    const save = store()
    const long = `start ${'字'.repeat(5000)} end`
    const original = message(text('above'), text(long))
    const shortened = await shortenMessage(original, { keepTokens: 1000, save })
    expect(save.mock.calls).toEqual([[long]])
    expect(shortened).toMatchObject({ id: original.id, role: 'user', source: { kind: 'user' } })
    const [first, cut] = texts(shortened.content) as [string, string]
    expect(first).toBe('above')
    expect(cut).toMatch(/^start 字+\n\n（这条消息太长，这里省略了中间的 (\d+) 个字符。全文已保存到 \/spill\/message\.txt 。Use read\.）\n\n字+ end$/u)
    const [head, , tail] = cut.split('\n\n') as [string, string, string]
    expect(estimateText(head) + estimateText(tail)).toBeLessThanOrEqual(1002)
    expect(Array.from(head + tail).length + Number(/的 (\d+) 个/u.exec(cut)?.[1])).toBe(Array.from(long).length)
  })

  it('cuts between whole characters', async () => {
    const shortened = await shortenMessage(message(text('🙂'.repeat(9001))), { keepTokens: 1001, save: store() })
    expect(texts(shortened.content)[0]).toMatch(/^(?:🙂)+\n\n（.+）\n\n(?:🙂)+$/u)
  })

  it('passes on a failure to store the text', async () => {
    const save = vi.fn(async () => { throw new Error('disk full') })
    await expect(shortenMessage(message(text('字'.repeat(5000))), { keepTokens: 1000, save })).rejects.toThrow('disk full')
  })
})
