/**
 * IM bridge helpers linking `bob-swarm` rooms with `bob-notify` (WeCom / Feishu / DingTalk).
 * Parses inbound remote-control commands (supporting both stable room IDs and list numbers)
 * and formats concise, redacted outbound group-robot notices.
 * @module @deepseek-ai/dsh-bob-swarm/im-bridge
 */

import type { BobSwarmProjection, SwarmAcceptanceRecord } from './types.ts'

/** Parsed remote command targeting Swarm rooms from DingTalk Stream IM messages. */
export type SwarmImCommand =
  | { readonly kind: 'list' }
  | { readonly kind: 'send'; readonly index?: number; readonly target: string | number; readonly text: string }
  | { readonly kind: 'stop'; readonly index?: number; readonly target: string | number }
  | { readonly kind: 'rework'; readonly index?: number; readonly target: string | number }

/** Lightweight snapshot of one active Swarm room used for IM formatting. */
export interface SwarmRoomBrief {
  readonly shortId?: string
  readonly title: string
  readonly mode: BobSwarmProjection['mode']
  readonly status: BobSwarmProjection['wave']['status']
  readonly memberCount: number
  readonly hasFailedAcceptance: boolean
}

function parseTargetRef(raw: string): { target: string | number; index?: number } | undefined {
  const token = raw.trim()
  if (token === '') return undefined
  if (/^\d+$/u.test(token)) {
    const num = Number(token)
    if (!Number.isInteger(num) || num < 1) return undefined
    return { target: num, index: num }
  }
  if (/^[a-zA-Z0-9_-]{4,64}$/u.test(token)) {
    return { target: token }
  }
  return undefined
}

/**
 * Parse a DingTalk / IM message into a Swarm remote command, or return `undefined`
 * so `bob-notify` falls through to its built-in `任务`/`停止` handlers.
 * Supports both list numbers (`群发 1 ...`) and stable room IDs (`群发 ab12cd34 ...`).
 * @param raw - unparsed inbound text.
 * @returns recognized room operation, or undefined for unrelated input.
 */
export function parseSwarmImCommand(raw: string): SwarmImCommand | undefined {
  const text = raw.trim()
  if (text === '') return undefined
  if (/^(群聊|群组|rooms?|swarm)$/iu.test(text)) {
    return { kind: 'list' }
  }
  const sendMatch = /^(?:群发|send)\s+([a-z0-9_-]+)\s+([\s\S]+)$/iu.exec(text)
  if (sendMatch !== null) {
    const parsed = parseTargetRef(sendMatch[1] ?? '')
    const body = sendMatch[2]?.trim() ?? ''
    if (parsed !== undefined && body !== '') {
      return parsed.index === undefined
        ? { kind: 'send', target: parsed.target, text: body }
        : { kind: 'send', index: parsed.index, target: parsed.target, text: body }
    }
  }
  const stopMatch = /^(?:停群|stop-room)\s+([a-z0-9_-]+)$/iu.exec(text)
  if (stopMatch !== null) {
    const parsed = parseTargetRef(stopMatch[1] ?? '')
    if (parsed !== undefined) {
      return parsed.index === undefined
        ? { kind: 'stop', target: parsed.target }
        : { kind: 'stop', index: parsed.index, target: parsed.target }
    }
  }
  const reworkMatch = /^(?:返工|rework)\s+([a-z0-9_-]+)$/iu.exec(text)
  if (reworkMatch !== null) {
    const parsed = parseTargetRef(reworkMatch[1] ?? '')
    if (parsed !== undefined) {
      return parsed.index === undefined
        ? { kind: 'rework', target: parsed.target }
        : { kind: 'rework', index: parsed.index, target: parsed.target }
    }
  }
  return undefined
}

const WAVE_LABELS: Record<BobSwarmProjection['wave']['status'], string> = {
  idle: '空闲',
  planning: '规划中',
  running: '执行中',
  needs_user: '等你确认',
  reviewing: '验收中',
  fixing: '返工中',
  completed: '已完成',
  aborted: '已中断',
  failed: '失败',
}

/**
 * Redact potential tokens, keys, or filesystem paths from outbound IM notices.
 * @param raw - unparsed inbound text.
 * @param maxChars - maximum notice excerpt length.
 * @returns bounded notice with sensitive fragments obscured.
 */
export function redactNoticeText(raw: string, maxChars = 160): string {
  const cleaned = raw
    .replace(/(?:sk|pk|tok|key|token)[-_][a-z0-9_-]{8,}/giu, '[已脱敏]')
    .replace(/(?:Bearer\s+)[a-z0-9._-]+/giu, 'Bearer [已脱敏]')
    .replace(/[A-Za-z]:\\[^\s]+/gu, '[本地路径]')
    .replace(/\/(?:Users|home|root|var|etc)\/[^\s]+/gu, '[本地路径]')
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned
}

/**
 * Format active Swarm rooms and command cheatsheet for IM reply.
 * @param rooms - active rooms visible to the command handler.
 * @returns room selectors and titles ready for IM delivery.
 */
export function formatSwarmRoomsList(rooms: readonly SwarmRoomBrief[]): string {
  if (rooms.length === 0) {
    return '当前没有活跃的群聊蜂群房间。'
  }
  const lines = rooms.map((room, idx) => {
    const modeLabel = room.mode === 'roundtable' ? '圆桌' : '统筹'
    const statusLabel = WAVE_LABELS[room.status]
    const accTag = room.hasFailedAcceptance ? ' · 待返工' : ''
    const idTag = room.shortId === undefined ? '' : ` [${room.shortId}]`
    return `${String(idx + 1)}. ${room.title}${idTag}（${modeLabel} · ${String(room.memberCount)}人 · ${statusLabel}${accTag}）`
  })
  const sampleTarget = rooms[0]?.shortId ?? '1'
  return [
    '当前活跃群聊：',
    ...lines,
    '',
    '可用指令（推荐使用稳定 ID 避免编号变化错位）：',
    `- 群发 ${sampleTarget} @角色 内容：向指定群聊派发消息`,
    `- 返工 ${sampleTarget}：触发指定群聊的验收返工`,
    `- 停群 ${sampleTarget}：中断指定群聊的当前波次`,
  ].join('\n')
}

/**
 * Format a concise outbound notice when a room wave settles.
 * @param roomTitle - display title of the owning room.
 * @param status - terminal wave outcome.
 * @param hops - relay count already consumed by this wave.
 * @returns short status update including the relay count.
 */
export function formatWaveNotice(
  roomTitle: string,
  status: 'completed' | 'aborted' | 'failed',
  hops: number,
): string {
  const headline = status === 'completed'
    ? '已完成本轮协作'
    : status === 'aborted'
      ? '已中断执行'
      : '本轮执行失败'
  const hopNote = hops > 0 ? `（协作跳数 ${String(hops)}）` : ''
  return `【Bob Swarm】群聊「${redactNoticeText(roomTitle, 40)}」${headline}${hopNote}`
}

/**
 * Format a concise, redacted outbound notice for delivery acceptance outcomes.
 * @param roomTitle - display title of the owning room.
 * @param record - delivery verdict and supporting evidence.
 * @returns verdict and remediation summary for the group robot.
 */
export function formatAcceptanceNotice(roomTitle: string, record: SwarmAcceptanceRecord): string {
  const label = record.verdict === 'pass' ? '通过' : record.verdict === 'partial' ? '部分通过' : '未通过'
  const failNote = record.failedChecks.length > 0 ? `（${String(record.failedChecks.length)} 项待修复）` : ''
  const skipNote = record.skippedReason === undefined ? '' : ` · 已跳过返工：${redactNoticeText(record.skippedReason, 40)}`
  const summary = redactNoticeText(record.summary, 120)
  return `【Bob Swarm】群聊「${redactNoticeText(roomTitle, 40)}」交付验收：${label}${failNote}${skipNote}${summary === '' ? '' : `\n${summary}`}`
}
