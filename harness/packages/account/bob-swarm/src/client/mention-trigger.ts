/**
 * Registers `@role` autocomplete candidates inside Swarm room Sessions via `ctx.inputTriggers`.
 * Silently skips non-room Sessions so ordinary chats keep their clean `@file` / `@session` menu.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  ClientSessionContext,
  InputTriggerCandidate,
  InputTriggerSource,
} from '@deepseek-ai/dsh-client-ui-input-trigger/client'

/**
 * Register the Swarm `@role` mention source if `inputTriggers` is mounted.
 * @param ctx - plugin context owning the registration.
 * @param sessions - client Session list supplying room projections.
 * @param sectionLabel - localized menu section title.
 * @param allMentionCopy - optional localized labels for whole-room delivery.
 * @returns disposer for the input source, inert when triggers are unavailable.
 */
export function registerSwarmMentionTrigger(
  ctx: ClientContext,
  sessions: ISessions,
  sectionLabel: () => string,
  allMentionCopy?: { readonly label: () => string; readonly description: () => string },
): () => void {
  const triggers = ctx.get('inputTriggers')
  if (triggers === undefined) return () => {}

  const source: InputTriggerSource = {
    trigger: '@',
    name: 'bob-swarm-role',
    candidates(session: ClientSessionContext, req): Promise<InputTriggerCandidate[]> {
      const projection = sessions.list.getSnapshot().projectionsBySession[session.sessionId]?.values.bobSwarm
      if (!projection?.isRoom) return Promise.resolve([])
      const needle = req.query.trim().toLowerCase()
      const section = sectionLabel()
      const matched = projection.members.filter((member) => {
        if (!needle) return true
        return member.slug.toLowerCase().includes(needle)
          || member.displayName.toLowerCase().includes(needle)
          || member.roleSummary.toLowerCase().includes(needle)
      })
      const rows: InputTriggerCandidate[] = matched.map(member => ({
        name: member.slug,
        label: `@${member.displayName}`,
        description: member.roleSummary,
        section,
        value: `@${member.slug}`,
      }))
      if (!needle || 'all'.includes(needle) || '全体'.includes(needle)) {
        rows.push({
          name: 'all',
          label: allMentionCopy?.label() ?? '@All members',
          description: allMentionCopy?.description() ?? 'Notify every member in this Swarm room',
          section,
          value: '@all',
        })
      }
      return Promise.resolve(rows)
    },
    matchEnter(session, line, signal, envelope) {
      const room = sessions.list.getSnapshot().projectionsBySession[session.sessionId]?.values.bobSwarm
      if (!room?.isRoom || envelope.attachments > 0) return Promise.resolve(undefined)
      const token = /^@([a-z][a-z0-9-]*)(?=\s|$)/u.exec(line)?.[1]
      if (!token || (token !== 'all' && !room.members.some(member => member.slug === token))) return Promise.resolve(undefined)
      signal.throwIfAborted()
      const sessionId = session.sessionId
      return Promise.resolve({
        claim: {
          name: 'bob-swarm-role', token: `@${token} `,
          async submit() {
            const response = await ctx.remote.bobSwarm.sendRoomMessage({ sessionId, text: line })
            return response.ok ? { kind: 'success' as const } : { kind: 'error' as const, text: response.error.message }
          },
        },
      })
    },
    onPick({ candidate }) {
      const mention = typeof candidate.value === 'string' ? candidate.value : `@${candidate.name}`
      return { text: `${mention} `, continue: false }
    },
  }

  return triggers.registerSource(source)
}
