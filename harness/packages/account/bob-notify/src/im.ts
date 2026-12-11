/** Group robot webhooks of WeCom, Feishu, and DingTalk: address checks, masking, signing, and text messages. */
import { createHmac } from 'node:crypto'
import type { BobNotifyImKind } from './types.ts'

/** One saved group robot with its address and secret. */
export interface ImTarget {
  readonly id: string
  readonly kind: BobNotifyImKind
  readonly url: string
  readonly secret?: string
}

/** Hosts and path of each platform's robot API, and where its webhook carries the token. */
const PLATFORMS: Readonly<Record<BobNotifyImKind, { hosts: readonly string[]; path: RegExp; token: (url: URL) => string | null }>> = {
  wecom: { hosts: ['qyapi.weixin.qq.com'], path: /^\/cgi-bin\/webhook\/send$/, token: url => url.searchParams.get('key') },
  feishu: {
    hosts: ['open.feishu.cn', 'open.larksuite.com'],
    path: /^\/open-apis\/bot\/v2\/hook\/[^/]+$/,
    token: url => url.pathname.slice(url.pathname.lastIndexOf('/') + 1),
  },
  dingtalk: { hosts: ['oapi.dingtalk.com'], path: /^\/robot\/send$/, token: url => url.searchParams.get('access_token') },
}

/**
 * Read a webhook address of one platform's robot API.
 * @param kind - the platform.
 * @param address - the address as the person pasted it.
 * @returns the parsed address, or undefined when it is not an HTTPS webhook of that platform with a token.
 */
export function parseWebhook(kind: BobNotifyImKind, address: string): URL | undefined {
  let url: URL
  try {
    url = new URL(address.trim())
  } catch (_invalid) {
    // An address that does not parse is not a webhook.
    return undefined
  }
  const platform = PLATFORMS[kind]
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== ''
    || !platform.hosts.includes(url.hostname) || !platform.path.test(url.pathname)) return undefined
  const token = platform.token(url)
  return token === null || token.trim() === '' ? undefined : url
}

/**
 * Describe a saved robot without its token.
 * @param target - the robot.
 * @returns the webhook's host and the last four characters of its token.
 */
export function maskAddress(target: ImTarget): string {
  const url = new URL(target.url)
  // A saved address passed parseWebhook, so it has a token.
  const token = PLATFORMS[target.kind].token(url) as string
  return `${url.hostname} · …${token.slice(-4)}`
}

/** A robot API that refused a message or could not be reached. */
export class ImPushError extends Error {
  override readonly name = 'ImPushError'
}

/**
 * Send one text message to a group robot.
 * @param target - the robot.
 * @param text - the message.
 * @param options - time limit of the request in milliseconds and the current time in milliseconds for signing.
 * @throws {ImPushError} when the API answers with an error or a request failure.
 */
export async function pushText(target: ImTarget, text: string, options: { timeoutMs: number; now: number }): Promise<void> {
  const url = new URL(target.url)
  let body: Record<string, unknown>
  switch (target.kind) {
    case 'wecom':
      body = { msgtype: 'text', text: { content: text } }
      break
    case 'feishu': {
      const timestamp = String(Math.floor(options.now / 1000))
      body = {
        msg_type: 'text', content: { text },
        ...target.secret === undefined ? {} : { timestamp, sign: createHmac('sha256', `${timestamp}\n${target.secret}`).update('').digest('base64') },
      }
      break
    }
    case 'dingtalk':
      if (target.secret !== undefined) {
        const timestamp = String(options.now)
        url.searchParams.set('timestamp', timestamp)
        url.searchParams.set('sign', createHmac('sha256', target.secret).update(`${timestamp}\n${target.secret}`).digest('base64'))
      }
      body = { msgtype: 'text', text: { content: text } }
      break
  }
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs), redirect: 'error',
    })
  } catch (error: unknown) {
    throw new ImPushError(error instanceof Error ? error.message : String(error), { cause: error })
  }
  const answer = await response.text()
  if (!response.ok) throw new ImPushError(`HTTP ${String(response.status)}`)
  const failure = refusal(answer)
  if (failure !== undefined) throw new ImPushError(failure)
}

/** The error a robot API reports in its answer: `errcode` and `errmsg`, or Feishu's `code` and `msg`. */
function refusal(answer: string): string | undefined {
  let value: unknown
  try {
    value = JSON.parse(answer)
  } catch (_notJson) {
    // Each robot API answers JSON; another answer is not an acknowledgment.
    return 'unexpected answer'
  }
  if (typeof value !== 'object' || value === null) return 'unexpected answer'
  const fields = value as Record<string, unknown>
  const code = fields.errcode ?? fields.code
  if (code === 0) return undefined
  const message = fields.errmsg ?? fields.msg
  return typeof message === 'string' && message !== '' ? message : `error ${String(code)}`
}
