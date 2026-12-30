import { describe, expect, it } from 'vitest'
import { formatAcceptanceNotice, formatSwarmRoomsList, formatWaveNotice, parseSwarmImCommand } from '../src/im-bridge.ts'

describe('bob-swarm IM bridge', () => {
  it('parses Swarm commands and returns undefined for unrelated messages', () => {
    expect(parseSwarmImCommand('群聊')).toEqual({ kind: 'list' })
    expect(parseSwarmImCommand('rooms')).toEqual({ kind: 'list' })
    expect(parseSwarmImCommand('群发 2 @backend 修复登录接口')).toEqual({
      kind: 'send',
      index: 2,
      target: 2,
      text: '@backend 修复登录接口',
    })
    expect(parseSwarmImCommand('返工 1')).toEqual({ kind: 'rework', index: 1, target: 1 })
    expect(parseSwarmImCommand('停群 3')).toEqual({ kind: 'stop', index: 3, target: 3 })
    expect(parseSwarmImCommand('停止 1')).toBeUndefined()
    expect(parseSwarmImCommand('任务')).toBeUndefined()
  })

  it('formats room lists, wave notices, and acceptance notices', () => {
    const empty = formatSwarmRoomsList([])
    expect(empty).toContain('没有活跃的群聊')

    const list = formatSwarmRoomsList([
      { title: '全栈研发', mode: 'coordinator', status: 'running', memberCount: 3, hasFailedAcceptance: true },
    ])
    expect(list).toContain('1. 全栈研发')
    expect(list).toContain('待返工')

    expect(formatWaveNotice('全栈研发', 'completed', 4)).toContain('协作跳数 4')
    expect(formatAcceptanceNotice('全栈研发', {
      turn: 1,
      verdict: 'fail',
      summary: '缺少边界测试',
      failedChecks: [{ requirement: '单测', result: 'unmet', evidence: '无', sources: [] }],
      fixRound: 0,
      at: Date.now(),
    })).toContain('1 项待修复')
  })
})
