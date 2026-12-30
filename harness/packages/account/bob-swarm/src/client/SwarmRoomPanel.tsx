/**
 * Session panel Swarm section: Needs You alert banner, four-state member kanban board,
 * per-role `bob-usage` cost breakdown, acceptance rework loop banner,
 * quick `@role` dispatch input, and room timeline with folded silent passes.
 * Resets transient state on room switches, guards async requests against stale responses,
 * preserves in-flight draft edits, and requires inline confirmation before discarding unmerged worktrees.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { TeamProjection, TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  BobSwarmProjection,
  SendRoomMessageReceipt,
  SendRoomMessageRequest,
  SwarmMemberRecord,
  SwarmMemberStatus,
  SwarmRoomMessage,
  SwarmWorktreeDiffSummary,
} from '../types.ts'
import type { NS } from './locales.ts'
import { aggregateRoleCosts, formatSwarmMoney, type SwarmTaskCostSnapshot } from './role-costs.ts'
import css from './SwarmRoomPanel.module.css'

type SendResult = { ok: true; value: SendRoomMessageReceipt } | { ok: false; message: string }
type VoidActionResult = { ok: true } | { ok: false; code?: string; message: string }

/** Host callbacks injected into the Session panel Swarm section. */
export interface SwarmRoomPanelInjected {
  readonly sendRoomMessage: (request: SendRoomMessageRequest) => Promise<SendResult>
  readonly triggerAcceptanceRework: (sessionId: SessionId) => Promise<SendResult>
  readonly listWorktreeDiffs: (sessionId: SessionId) => Promise<SwarmWorktreeDiffSummary[]>
  readonly mergeMemberWorktree: (sessionId: SessionId, slug: string) => Promise<{ ok: boolean; message: string }>
  readonly discardMemberWorktree: (sessionId: SessionId, slug: string, confirmDiscard?: boolean) => Promise<VoidActionResult | void>
  readonly watchTaskCost?: (sessionId: SessionId, onCost: (cost: SwarmTaskCostSnapshot) => void) => () => void
  readonly interruptMember: (sessionId: SessionId, slug: string) => Promise<VoidActionResult | void>
  readonly interruptWave: (sessionId: SessionId) => Promise<VoidActionResult | void>
  readonly openMember: (parentSessionId: SessionId, childSessionId: SessionId) => void
  readonly openHub: () => void
  readonly sessionsList: HostObservable<SessionListState>
  readonly sessionStatus: HostObservable<SessionStatusSnapshot>
}

export type SwarmRoomPanelProps =
  PropsRuntime<'conversation.session.panel.section'>
  & InjectFace<SwarmRoomPanelInjected>
  & PropsLocale<typeof NS>

export type SwarmRoomBadgeProps =
  PropsRuntime<'conversation.session.panel.section.actions'>
  & InjectFace<Pick<SwarmRoomPanelInjected, 'sessionsList' | 'sessionStatus'>>
  & PropsLocale<typeof NS>

type Translate = SwarmRoomPanelProps['t']

type MemberRow = {
  readonly member: SwarmMemberRecord
  readonly status: SwarmMemberStatus
  readonly taskSubject?: string
}

const STATUS_ORDER: Record<SwarmMemberStatus, number> = {
  needs_you: 0,
  working: 1,
  done: 2,
  idle: 3,
}

function useObservable<T>(source: HostObservable<T>): T {
  return useSyncExternalStore(
    listener => source.subscribe(listener),
    () => source.getSnapshot(),
    () => source.getSnapshot(),
  )
}

function taskMatchesMember(task: TeamTaskView, member: SwarmMemberRecord): boolean {
  if (member.sessionId !== undefined && task.ownerId === member.sessionId) return true
  return task.ownerName === member.slug
}

function deriveMemberRows(
  room: BobSwarmProjection,
  statuses: SessionStatusSnapshot,
  team: TeamProjection | undefined,
): MemberRow[] {
  const rows: MemberRow[] = room.members.map((member) => {
    const statusInfo = member.sessionId === undefined ? undefined : statuses.get(member.sessionId)
    const activeTask = team?.tasks.find(t => t.status === 'in_progress' && taskMatchesMember(t, member))
    const doneTask = team?.tasks.find(t => t.status === 'completed' && taskMatchesMember(t, member))
    const wave = room.wave
    const waveActive = wave.activeSlugs?.includes(member.slug) === true
    const waveDone = wave.completedSlugs?.includes(member.slug) === true || wave.skippedSlugs?.includes(member.slug) === true
    const repliedInWave = wave.waveId !== '' && room.messages.some(m =>
      m.author.kind === 'member'
      && m.author.slug === member.slug
      && m.waveId === wave.waveId
      && m.disposition === 'reply')

    let status: SwarmMemberStatus = 'idle'
    if (statusInfo?.pendingInteraction !== undefined) {
      status = 'needs_you'
    } else if (statusInfo?.running === true || waveActive) {
      status = 'working'
    } else if (activeTask !== undefined && (wave.status === 'running' || wave.status === 'fixing')) {
      status = 'working'
    } else if (waveDone || doneTask !== undefined || repliedInWave) {
      status = 'done'
    }
    return {
      member,
      status,
      ...(activeTask?.subject === undefined ? {} : { taskSubject: activeTask.subject }),
    }
  })
  return rows.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status])
}

type TimelineGroup =
  | { readonly kind: 'message'; readonly message: SwarmRoomMessage }
  | { readonly kind: 'pass-group'; readonly key: string; readonly passes: readonly SwarmRoomMessage[] }

function groupTimeline(messages: readonly SwarmRoomMessage[]): TimelineGroup[] {
  const groups: TimelineGroup[] = []
  let buffer: SwarmRoomMessage[] = []
  const flush = (): void => {
    const first = buffer[0]
    if (first === undefined) return
    groups.push({ kind: 'pass-group', key: `pass-${first.id}`, passes: buffer })
    buffer = []
  }
  for (const message of messages) {
    if (message.disposition === 'pass') {
      buffer.push(message)
      continue
    }
    flush()
    groups.push({ kind: 'message', message })
  }
  flush()
  return groups
}

function authorLabel(author: SwarmRoomMessage['author'], t: Translate): string {
  switch (author.kind) {
    case 'user': return t('author.user')
    case 'lead': return t('author.lead')
    case 'system': return t('author.system')
    case 'member': return `${author.displayName} (@${author.slug})`
  }
}

interface MemberCardProps {
  readonly sessionId: SessionId
  readonly member: SwarmMemberRecord
  readonly status: SwarmMemberStatus
  readonly taskSubject?: string
  readonly costText?: string
  readonly t: Translate
  readonly onMention: (slug: string) => void
  readonly onOpenMember: (parentSessionId: SessionId, childSessionId: SessionId) => void
  readonly onInterrupt: (slug: string) => void
}

function MemberCard({
  sessionId,
  member,
  status,
  taskSubject,
  costText,
  t,
  onMention,
  onOpenMember,
  onInterrupt,
}: MemberCardProps): ReactNode {
  const handleMention = useCallback(() => {
    onMention(member.slug)
  }, [member.slug, onMention])
  const handleOpen = useCallback(() => {
    if (member.sessionId !== undefined) onOpenMember(sessionId, member.sessionId)
  }, [member.sessionId, onOpenMember, sessionId])
  const handleStop = useCallback(() => {
    onInterrupt(member.slug)
  }, [member.slug, onInterrupt])

  const cardClass = status === 'needs_you'
    ? `${css.memberCard} ${css.memberNeedsYou}`
    : status === 'working'
      ? `${css.memberCard} ${css.memberWorking}`
      : css.memberCard
  const stateClass = status === 'needs_you'
    ? `${css.memberState} ${css.memberStateNeedsYou}`
    : status === 'working'
      ? `${css.memberState} ${css.memberStateWorking}`
      : status === 'done'
        ? `${css.memberState} ${css.memberStateDone}`
        : css.memberState

  return (
    <div className={cardClass}>
      <div className={css.memberTop}>
        <span className={css.memberName}>
          <span className={css.dot} style={{ background: member.color }} />
          <span>{member.displayName}</span>
          <span className={css.memberSlug}>@{member.slug}</span>
        </span>
        <span className={stateClass}>{t(`status.${status}`)}</span>
      </div>
      {taskSubject !== undefined && <div className={css.memberTask}>{taskSubject}</div>}
      <div className={css.memberActions}>
        <button type="button" className={css.miniBtn} onClick={handleMention}>
          {t('member.mention')}
        </button>
        {member.sessionId !== undefined && (
          <button type="button" className={css.miniBtn} onClick={handleOpen}>
            {t('member.chat')}
          </button>
        )}
        {(status === 'working' || status === 'needs_you') && member.sessionId !== undefined && (
          <button type="button" className={css.miniBtn} onClick={handleStop}>
            {t('member.stop')}
          </button>
        )}
        {costText !== undefined && <span className={css.memberCost}>{costText}</span>}
      </div>
    </div>
  )
}

interface PassFoldItemProps {
  readonly groupKey: string
  readonly passes: readonly SwarmRoomMessage[]
  readonly expanded: boolean
  readonly t: Translate
  readonly onToggle: (key: string) => void
}

interface WorktreeRowProps {
  readonly item: SwarmWorktreeDiffSummary
  readonly expanded: boolean
  readonly merging: boolean
  readonly discarding: boolean
  readonly lockedByRun: boolean
  readonly confirmingDiscard: boolean
  readonly t: Translate
  readonly onToggleDiff: (slug: string) => void
  readonly onMerge: (slug: string) => void
  readonly onRequestDiscard: (item: SwarmWorktreeDiffSummary) => void
  readonly onConfirmDiscard: (slug: string) => void
  readonly onCancelDiscard: () => void
}

function WorktreeRow({
  item,
  expanded,
  merging,
  discarding,
  lockedByRun,
  confirmingDiscard,
  t,
  onToggleDiff,
  onMerge,
  onRequestDiscard,
  onConfirmDiscard,
  onCancelDiscard,
}: WorktreeRowProps): ReactNode {
  const handleToggle = useCallback(() => { onToggleDiff(item.slug) }, [item.slug, onToggleDiff])
  const handleMerge = useCallback(() => { onMerge(item.slug) }, [item.slug, onMerge])
  const handleRequestDiscard = useCallback(() => { onRequestDiscard(item) }, [item, onRequestDiscard])
  const handleConfirmDiscard = useCallback(() => { onConfirmDiscard(item.slug) }, [item.slug, onConfirmDiscard])
  const totalFiles = item.changedFiles.length + item.untrackedFiles.length
  const locked = merging || discarding || lockedByRun

  return (
    <div className={css.worktreeItem}>
      <div className={css.memberTop}>
        <span className={css.memberName}>
          <span>{item.displayName}</span>
          <span className={css.memberSlug}>@{item.slug}</span>
        </span>
        <span className={css.worktreeStats}>
          {item.error !== undefined
            ? t('worktree.inspectError', { message: item.error })
            : item.clean
              ? (item.status === 'merged' ? t('worktree.merged') : t('worktree.clean'))
              : `${t('worktree.files', { count: totalFiles })} +${String(item.additions)}/-${String(item.deletions)}`}
        </span>
      </div>
      {item.error !== undefined && (
        <div role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 }}>{item.error}</div>
      )}
      {lockedByRun && <div className={css.memberCost}>{t('worktree.runningLocked')}</div>}
      <div className={css.memberActions}>
        {item.error === undefined && !item.clean && (
          <>
            <button type="button" className={css.miniBtn} onClick={handleToggle}>
              {expanded ? t('worktree.hideDiff') : t('worktree.viewDiff')}
            </button>
            <button type="button" className={css.miniBtn} disabled={locked} onClick={handleMerge}>
              {merging ? t('worktree.merging') : t('worktree.merge')}
            </button>
          </>
        )}
        <button type="button" className={css.miniBtn} disabled={locked} onClick={handleRequestDiscard}>
          {discarding ? t('worktree.discarding') : t('worktree.discard')}
        </button>
      </div>
      {confirmingDiscard && (
        <div className={css.needsYouBanner} role="alert">
          <span>{t('worktree.confirmDiscard', { slug: item.slug })}</span>
          <div className={css.memberActions}>
            <button type="button" className={css.miniBtn} disabled={locked} onClick={handleConfirmDiscard}>
              {t('worktree.confirmDiscardBtn')}
            </button>
            <button type="button" className={css.miniBtn} disabled={locked} onClick={onCancelDiscard}>
              {t('worktree.cancelDiscardBtn')}
            </button>
          </div>
        </div>
      )}
      {expanded && item.diffPreview !== '' && <pre className={css.diffPre}>{item.diffPreview}</pre>}
    </div>
  )
}

function PassFoldItem({ groupKey, passes, expanded, t, onToggle }: PassFoldItemProps): ReactNode {
  const handleToggle = useCallback(() => {
    onToggle(groupKey)
  }, [groupKey, onToggle])

  return (
    <div className={css.passFold}>
      <button type="button" className={css.passToggle} onClick={handleToggle}>
        <span>{t('timeline.passFolded', { count: passes.length })}</span>
        <span>{expanded ? t('timeline.passCollapse') : t('timeline.passExpand')}</span>
      </button>
      {expanded && (
        <div className={css.passList}>
          {passes.map(pass => (
            <div key={pass.id}>
              {authorLabel(pass.author, t)}: {pass.content}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Title-bar badge beside the Swarm section heading showing Needs You / active member counts. */
export function SwarmRoomBadge({ sessionId, sessionsList, sessionStatus, t }: SwarmRoomBadgeProps): ReactNode {
  const list = useObservable(sessionsList)
  const statuses = useObservable(sessionStatus)
  const room = list.projectionsBySession[sessionId]?.values.bobSwarm
  if (!room?.isRoom) return null
  const rows = deriveMemberRows(room, statuses, undefined)
  const needsYou = rows.filter(r => r.status === 'needs_you').length
  const working = rows.filter(r => r.status === 'working').length
  if (needsYou > 0) {
    return (
      <span className={`${css.headerBadge} ${css.headerBadgeNeedsYou}`}>
        {t('badge.needsYou', { count: needsYou })}
      </span>
    )
  }
  if (working > 0) {
    return <span className={css.headerBadge}>{t('badge.working', { count: working })}</span>
  }
  return <span className={css.headerBadge}>{t(`section.wave.${room.wave.status}`)}</span>
}

/** Body of the Swarm section inside the Session right panel. */
export function SwarmRoomPanel(
  props: Pick<SwarmRoomPanelProps, keyof SwarmRoomPanelInjected | 't' | 'sessionId'>,
): ReactNode {
  const {
    sessionId,
    sessionsList,
    sessionStatus,
    sendRoomMessage,
    triggerAcceptanceRework,
    listWorktreeDiffs,
    mergeMemberWorktree,
    discardMemberWorktree,
    watchTaskCost,
    interruptMember,
    interruptWave,
    openMember,
    openHub,
    t,
  } = props
  const list = useObservable(sessionsList)
  const statuses = useObservable(sessionStatus)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [reworking, setReworking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [taskCost, setTaskCost] = useState<SwarmTaskCostSnapshot | null>(null)
  const [expandedPassKeys, setExpandedPassKeys] = useState<ReadonlySet<string>>(new Set())
  const [worktrees, setWorktrees] = useState<readonly SwarmWorktreeDiffSummary[]>([])
  const [wtLoading, setWtLoading] = useState(false)
  const [mergingSlug, setMergingSlug] = useState<string | null>(null)
  const [discardingSlug, setDiscardingSlug] = useState<string | null>(null)
  const [confirmDiscardSlug, setConfirmDiscardSlug] = useState<string | null>(null)
  const [expandedDiffSlugs, setExpandedDiffSlugs] = useState<ReadonlySet<string>>(new Set())

  const activeSessionRef = useRef<SessionId>(sessionId)
  // Monotonic visit token prevents A -> B -> A quick switches from applying stale responses from the first visit to A.
  const roomVisitRef = useRef(0)
  const mountedRef = useRef(true)
  const worktreeReqSeq = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Reset all transient per-room state whenever the user switches to a different Session.
  useEffect(() => {
    activeSessionRef.current = sessionId
    roomVisitRef.current += 1
    worktreeReqSeq.current += 1
    setDraft('')
    setSending(false)
    setReworking(false)
    setError(null)
    setTaskCost(null)
    setExpandedPassKeys(new Set())
    setWorktrees([])
    setWtLoading(false)
    setMergingSlug(null)
    setDiscardingSlug(null)
    setConfirmDiscardSlug(null)
    setExpandedDiffSlugs(new Set())
  }, [sessionId])

  const projectionValues = list.projectionsBySession[sessionId]?.values
  const room = projectionValues?.bobSwarm
  const team = projectionValues?.agentTeam
  const isRoom = room?.isRoom === true

  useEffect(() => {
    if (!isRoom || watchTaskCost === undefined) {
      setTaskCost(null)
      return undefined
    }
    const targetSession = sessionId
    const visitId = roomVisitRef.current
    return watchTaskCost(targetSession, (cost) => {
      if (mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visitId) {
        setTaskCost(cost)
      }
    })
  }, [isRoom, sessionId, watchTaskCost])

  const rows = useMemo(
    () => (room?.isRoom ? deriveMemberRows(room, statuses, team) : []),
    [room, statuses, team],
  )
  const groups = useMemo(
    () => (room?.isRoom ? groupTimeline(room.messages.slice(-40)) : []),
    [room],
  )
  const roleCosts = useMemo(
    () => (room?.isRoom && taskCost !== null
      ? aggregateRoleCosts(taskCost, sessionId, room.members, room.removedMembers)
      : null),
    [room, sessionId, taskCost],
  )

  const handleDispatch = useCallback(async (): Promise<void> => {
    const sentText = draft.trim()
    if (!sentText || sending) return
    const targetSession = sessionId
    const visitId = roomVisitRef.current
    const isCurrentVisit = (): boolean =>
      mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visitId
    setSending(true)
    setError(null)
    try {
      const res = await sendRoomMessage({ sessionId: targetSession, text: sentText })
      if (!isCurrentVisit()) return
      if (!res.ok) {
        setError(res.message)
      } else {
        // Only clear the draft if the user has not edited it while sending.
        setDraft(prev => (prev.trim() === sentText ? '' : prev))
      }
    } catch (err: unknown) {
      if (isCurrentVisit()) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (isCurrentVisit()) {
        setSending(false)
      }
    }
  }, [draft, sendRoomMessage, sending, sessionId])

  const handleRework = useCallback((): void => {
    if (reworking) return
    const targetSession = sessionId
    const visitId = roomVisitRef.current
    const isCurrentVisit = (): boolean =>
      mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visitId
    void (async () => {
      setReworking(true)
      setError(null)
      try {
        const res = await triggerAcceptanceRework(targetSession)
        if (!isCurrentVisit()) return
        if (!res.ok) setError(res.message)
      } catch (err: unknown) {
        if (isCurrentVisit()) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (isCurrentVisit()) {
          setReworking(false)
        }
      }
    })()
  }, [reworking, sessionId, triggerAcceptanceRework])

  const handleDraftChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setDraft(event.target.value)
  }, [])

  const handleDraftKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void handleDispatch()
    }
  }, [handleDispatch])

  const handleSendClick = useCallback((): void => {
    void handleDispatch()
  }, [handleDispatch])

  const handleMention = useCallback((slug: string): void => {
    setDraft(prev => `${prev.trim() ? `${prev.trim()} ` : ''}@${slug} `)
  }, [])

  const handleInterruptMember = useCallback((slug: string): void => {
    const targetSession = sessionId
    const visit = roomVisitRef.current
    void (async () => {
      try {
        const res = await interruptMember(targetSession, slug)
        if (res && !res.ok && mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visit) {
          setError(res.message)
        }
      } catch (err: unknown) {
        if (mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visit) {
          setError(err instanceof Error ? err.message : String(err))
        }
      }
    })()
  }, [interruptMember, sessionId])

  const handleStopWave = useCallback((): void => {
    const targetSession = sessionId
    const visit = roomVisitRef.current
    void (async () => {
      try {
        const res = await interruptWave(targetSession)
        if (res && !res.ok && mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visit) {
          setError(res.message)
        }
      } catch (err: unknown) {
        if (mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visit) {
          setError(err instanceof Error ? err.message : String(err))
        }
      }
    })()
  }, [interruptWave, sessionId])

  const togglePass = useCallback((key: string): void => {
    setExpandedPassKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const worktreeSig = room?.isRoom === true
    ? room.members.map(m => `${m.slug}:${m.worktree?.branch ?? ''}:${m.worktree?.status ?? ''}:${m.worktree?.lastMergedTree ?? ''}`).join('|')
    : ''
  const hasWorktreeMembers = room?.isRoom === true
    && (room.isolation === 'worktree' || room.members.some(m => m.worktree !== undefined))

  const refreshWorktrees = useCallback((): void => {
    if (!hasWorktreeMembers) return
    const targetSession = sessionId
    const visitId = roomVisitRef.current
    const reqId = worktreeReqSeq.current + 1
    worktreeReqSeq.current = reqId
    const isFresh = (): boolean =>
      mountedRef.current
      && activeSessionRef.current === targetSession
      && roomVisitRef.current === visitId
      && worktreeReqSeq.current === reqId
    void (async () => {
      setWtLoading(true)
      try {
        const diffs = await listWorktreeDiffs(targetSession)
        if (isFresh()) {
          setWorktrees(diffs)
        }
      } catch (err: unknown) {
        if (isFresh()) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (isFresh()) {
          setWtLoading(false)
        }
      }
    })()
  }, [hasWorktreeMembers, listWorktreeDiffs, sessionId])

  useEffect(() => {
    if (hasWorktreeMembers) refreshWorktrees()
    else setWorktrees([])
  }, [hasWorktreeMembers, worktreeSig, refreshWorktrees])

  const handleToggleDiff = useCallback((slug: string): void => {
    setExpandedDiffSlugs((prev) => {
      const next = new Set(prev)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      return next
    })
  }, [])

  const handleMergeWorktree = useCallback((slug: string): void => {
    const targetSession = sessionId
    const visitId = roomVisitRef.current
    const isCurrentVisit = (): boolean =>
      mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visitId
    void (async () => {
      setMergingSlug(slug)
      setError(null)
      try {
        const res = await mergeMemberWorktree(targetSession, slug)
        if (!isCurrentVisit()) return
        if (!res.ok) setError(res.message)
        refreshWorktrees()
      } catch (err: unknown) {
        if (isCurrentVisit()) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (isCurrentVisit()) {
          setMergingSlug(null)
        }
      }
    })()
  }, [mergeMemberWorktree, refreshWorktrees, sessionId])

  const executeDiscard = useCallback((slug: string, confirmDiscard: boolean): void => {
    const targetSession = sessionId
    const visitId = roomVisitRef.current
    const isCurrentVisit = (): boolean =>
      mountedRef.current && activeSessionRef.current === targetSession && roomVisitRef.current === visitId
    void (async () => {
      setDiscardingSlug(slug)
      setError(null)
      try {
        const res = await discardMemberWorktree(targetSession, slug, confirmDiscard)
        if (!isCurrentVisit()) return
        if (res && !res.ok) {
          if (res.code === 'bobSwarm/confirm-required' && !confirmDiscard) {
            setConfirmDiscardSlug(slug)
          }
          setError(res.message)
        } else {
          setConfirmDiscardSlug(null)
        }
        refreshWorktrees()
      } catch (err: unknown) {
        if (isCurrentVisit()) {
          const message = err instanceof Error ? err.message : String(err)
          if (!confirmDiscard && message.includes('未合并改动')) {
            setConfirmDiscardSlug(slug)
          }
          setError(message)
        }
      } finally {
        if (isCurrentVisit()) {
          setDiscardingSlug(null)
        }
      }
    })()
  }, [discardMemberWorktree, refreshWorktrees, sessionId])

  const handleRequestDiscard = useCallback((item: SwarmWorktreeDiffSummary): void => {
    // Always base discard confirmation on current net dirtiness (never skip because of historical `status === 'merged'`).
    if (!item.clean || item.error !== undefined) {
      setConfirmDiscardSlug(item.slug)
      return
    }
    executeDiscard(item.slug, false)
  }, [executeDiscard])

  const handleConfirmDiscard = useCallback((slug: string): void => {
    executeDiscard(slug, true)
  }, [executeDiscard])

  const handleCancelDiscard = useCallback((): void => {
    setConfirmDiscardSlug(null)
  }, [])

  const needsYouRows = rows.filter(r => r.status === 'needs_you')
  const firstNeedsYouChild = needsYouRows[0]?.member.sessionId
  const handleOpenNeedsYou = useCallback((): void => {
    if (firstNeedsYouChild !== undefined) openMember(sessionId, firstNeedsYouChild)
  }, [firstNeedsYouChild, openMember, sessionId])

  if (!room?.isRoom) {
    return (
      <div className={css.nonRoom}>
        <span>{t('nonRoom.hint')}</span>
        <Button size="sm" variant="outline" onClick={openHub}>{t('nonRoom.openHub')}</Button>
      </div>
    )
  }

  const anyWorking = rows.some(r => r.status === 'working') || room.wave.status === 'running' || room.wave.status === 'fixing'
  const workingSlugSet = new Set(rows.filter(r => r.status === 'working' || r.status === 'needs_you').map(r => r.member.slug))
  const acceptance = room.lastAcceptance
  const acceptanceClass = acceptance?.verdict === 'pass'
    ? `${css.acceptanceBar} ${css.acceptancePass}`
    : acceptance !== undefined
      ? `${css.acceptanceBar} ${css.acceptanceFail}`
      : css.acceptanceBar

  return (
    <div className={css.body}>
      {needsYouRows.length > 0 && (
        <div className={css.needsYouBanner} role="alert">
          <span>{t('needsYou.banner', { count: needsYouRows.length })}</span>
          {firstNeedsYouChild !== undefined && (
            <Button size="sm" variant="outline" onClick={handleOpenNeedsYou}>
              {t('needsYou.action')}
            </Button>
          )}
        </div>
      )}

      <div className={css.metaRow}>
        <div className={css.metaLeft}>
          <span className={css.statusPill}>{t(`mode.${room.mode}`)}</span>
          <span className={css.statusPill}>{t(`section.wave.${room.wave.status}`)}</span>
          {room.wave.hops > 0 && (
            <span className={css.statusPill}>{t('wave.hops', { hops: room.wave.hops })}</span>
          )}
          {roleCosts !== null && roleCosts.total > 0 && (
            <span className={css.statusPill}>
              {t('cost.total', { cost: formatSwarmMoney(roleCosts.total, roleCosts.currency, roleCosts.estimated) })}
            </span>
          )}
        </div>
        {anyWorking && (
          <button type="button" className={css.miniBtn} onClick={handleStopWave}>
            {t('wave.stopAll')}
          </button>
        )}
      </div>

      {roleCosts !== null && (roleCosts.leadTotal > 0 || roleCosts.removedTotal > 0 || roleCosts.unknownTotal > 0) && (
        <div className={css.metaLeft}>
          {roleCosts.leadTotal > 0 && (
            <span className={css.memberCost}>
              {t('cost.lead', { cost: formatSwarmMoney(roleCosts.leadTotal, roleCosts.currency, roleCosts.estimated) })}
            </span>
          )}
          {roleCosts.removedTotal > 0 && (
            <span className={css.memberCost}>
              {t('cost.removed', { cost: formatSwarmMoney(roleCosts.removedTotal, roleCosts.currency, roleCosts.estimated) })}
            </span>
          )}
          {roleCosts.unknownTotal > 0 && (
            <span className={css.memberCost}>
              {t('cost.unknown', { cost: formatSwarmMoney(roleCosts.unknownTotal, roleCosts.currency, roleCosts.estimated) })}
            </span>
          )}
        </div>
      )}

      <div className={css.kanban}>
        {rows.map(({ member, status, taskSubject }) => {
          const memberCost = roleCosts?.bySlug[member.slug]
          const costText = memberCost !== undefined && memberCost > 0 && roleCosts !== null
            ? formatSwarmMoney(memberCost, roleCosts.currency, roleCosts.estimated)
            : undefined
          return (
            <MemberCard
              key={member.slug}
              sessionId={sessionId}
              member={member}
              status={status}
              {...taskSubject === undefined ? {} : { taskSubject }}
              {...costText === undefined ? {} : { costText }}
              t={t}
              onMention={handleMention}
              onOpenMember={openMember}
              onInterrupt={handleInterruptMember}
            />
          )
        })}
      </div>

      {acceptance !== undefined && (
        <div className={acceptanceClass}>
          <div className={css.acceptanceTop}>
            <span className={css.acceptanceTitle}>
              {t('acceptance.title')} · {t(`acceptance.verdict.${acceptance.verdict}`)}
              {acceptance.failedChecks.length > 0
                ? ` (${t('acceptance.failedCount', { count: acceptance.failedChecks.length })})`
                : ''}
            </span>
            {room.maxFixRounds > 0 && (
              <span className={css.memberCost}>
                {t('acceptance.round', { round: room.taskFixRounds, max: room.maxFixRounds })}
              </span>
            )}
          </div>
          {acceptance.summary !== '' && <div className={css.acceptanceSummary}>{acceptance.summary}</div>}
          {acceptance.verdict !== 'pass' && (
            <div className={css.memberActions}>
              <Button size="sm" variant="outline" disabled={reworking} onClick={handleRework}>
                {reworking ? t('acceptance.reworking') : t('acceptance.rework')}
              </Button>
            </div>
          )}
        </div>
      )}

      {hasWorktreeMembers && (
        <div className={css.worktreeSection}>
          <div className={css.worktreeHeader}>
            <span>{t('worktree.title')}</span>
            <button type="button" className={css.miniBtn} disabled={wtLoading} onClick={refreshWorktrees}>
              {wtLoading ? t('worktree.loading') : t('worktree.refresh')}
            </button>
          </div>
          {worktrees.length === 0 ? (
            <div className={css.memberCost}>{t('worktree.empty')}</div>
          ) : (
            worktrees.map(item => (
              <WorktreeRow
                key={item.slug}
                item={item}
                expanded={expandedDiffSlugs.has(item.slug)}
                merging={mergingSlug === item.slug}
                discarding={discardingSlug === item.slug}
                lockedByRun={workingSlugSet.has(item.slug)}
                confirmingDiscard={confirmDiscardSlug === item.slug}
                t={t}
                onToggleDiff={handleToggleDiff}
                onMerge={handleMergeWorktree}
                onRequestDiscard={handleRequestDiscard}
                onConfirmDiscard={handleConfirmDiscard}
                onCancelDiscard={handleCancelDiscard}
              />
            ))
          )}
        </div>
      )}

      <div className={css.dispatch}>
        <div className={css.dispatchRow}>
          <div className={css.dispatchInput}>
            <Input
              value={draft}
              onChange={handleDraftChange}
              placeholder={t('dispatch.placeholder')}
              onKeyDown={handleDraftKeyDown}
            />
          </div>
          <Button size="sm" disabled={sending || draft.trim() === ''} onClick={handleSendClick}>
            {sending ? t('dispatch.sending') : t('dispatch.send')}
          </Button>
        </div>
        {error !== null && <div role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 }}>{error}</div>}
      </div>

      <div className={css.timeline}>
        <p className={css.timelineTitle}>{t('timeline.title')}</p>
        {groups.length === 0 && <div className={css.nonRoom}>{t('timeline.empty')}</div>}
        {groups.map((group) => {
          if (group.kind === 'pass-group') {
            return (
              <PassFoldItem
                key={group.key}
                groupKey={group.key}
                passes={group.passes}
                expanded={expandedPassKeys.has(group.key)}
                t={t}
                onToggle={togglePass}
              />
            )
          }
          const msg = group.message
          return (
            <div key={msg.id} className={css.msg}>
              <div className={css.msgAuthor}>{authorLabel(msg.author, t)}</div>
              <div className={css.msgBody}>{msg.content}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
