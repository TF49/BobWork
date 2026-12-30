// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { zh } from '../src/client/locales.ts'
import { SwarmHubPage } from '../src/client/SwarmHubPage.tsx'
import { SwarmRoomPanel } from '../src/client/SwarmRoomPanel.tsx'
import { emptySwarmState, type SwarmTemplate, type SwarmWorktreeDiffSummary } from '../src/types.ts'

afterEach(() => {
  cleanup()
})

function makeObservable<T>(initial: T): HostObservable<T> {
  return {
    getSnapshot: () => initial,
    subscribe: () => () => {},
  }
}

const sampleTemplateA: SwarmTemplate = {
  id: 'tpl-a',
  name: '模板A',
  description: 'A',
  category: 'custom',
  mode: 'coordinator',
  maxFixRounds: 1,
  maxConcurrency: 2,
  leadPrompt: '',
  builtin: false,
  roles: [{ slug: 'dev', displayName: '开发', color: '#2563eb', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
}

const sampleTemplateB: SwarmTemplate = {
  ...sampleTemplateA,
  id: 'tpl-b',
  name: '模板B',
}

describe('Round 2 UI regressions', () => {
  it('[P1-09/P2-11] requires discard confirmation for dirty merged worktrees, handles confirm-required errors, and displays inspect errors', async () => {
    const t = makeTranslate(zh)
    const roomId = brandString<SessionId>('room-wt-merged')
    const sessionsList = makeObservable<SessionListState>({ ids: [], byId: {}, phase: 'ready',
      projectionsBySession: {
        [roomId]: {
          state: 'ready' as const, error: null, values: {
            bobSwarm: {
              ...emptySwarmState(0),
              isRoom: true,
              title: 'WT群',
              isolation: 'worktree',
              members: [
                {
                  slug: 'dev',
                  displayName: '开发',
                  color: '#2563eb',
                  roleSummary: '',
                  systemPrompt: '',
                  writeAccess: 'inherit',
                  worktree: { branch: 'br-dev', path: '/wt/dev', baseRef: 'abc', status: 'merged' },
                },
                {
                  slug: 'qa',
                  displayName: '测试',
                  color: '#10b981',
                  roleSummary: '',
                  systemPrompt: '',
                  writeAccess: 'inherit',
                  worktree: { branch: 'br-qa', path: '/wt/qa', baseRef: 'def', status: 'active' },
                },
              ],
            },
          },
        },
      },
    })

    const diffs: SwarmWorktreeDiffSummary[] = [
      {
        slug: 'dev',
        displayName: '开发',
        branch: 'br-dev',
        path: '/wt/dev',
        status: 'merged',
        changedFiles: ['post-merge-edit.ts'],
        untrackedFiles: [],
        additions: 3,
        deletions: 1,
        diffPreview: '+edit after merge',
        clean: false,
      },
      {
        slug: 'qa',
        displayName: '测试',
        branch: 'br-qa',
        path: '/wt/qa',
        status: 'active',
        changedFiles: [],
        untrackedFiles: [],
        additions: 0,
        deletions: 0,
        diffPreview: '',
        clean: true,
        error: '权限拒绝',
      },
    ]

    const discardMemberWorktree = vi.fn(async () => ({ ok: true as const }))
    render(
      <SwarmRoomPanel
        {...({
          sessionId: roomId,
          sessionsList,
          sessionStatus: makeObservable<SessionStatusSnapshot>(new Map()),
          sendRoomMessage: vi.fn(),
          triggerAcceptanceRework: vi.fn(),
          listWorktreeDiffs: vi.fn(async () => diffs),
          mergeMemberWorktree: vi.fn(async () => ({ ok: true, message: 'ok' })),
          discardMemberWorktree,
          interruptMember: vi.fn(),
          interruptWave: vi.fn(),
          openMember: vi.fn(),
          openHub: vi.fn(),
          t,
        })}
      />,
    )

    // Broken member `qa` is NOT hidden and shows its inspect error.
    await screen.findByText(/对比失败：权限拒绝/)

    // Dirty merged worktree MUST still prompt confirmation before discarding!
    const discardButtons = screen.getAllByText('丢弃')
    fireEvent.click(discardButtons[0]!)
    expect(discardMemberWorktree).not.toHaveBeenCalled()
    await screen.findByText(/确认永久丢弃 @dev/)
    fireEvent.click(screen.getByText('确认丢弃'))
    await waitFor(() => {
      expect(discardMemberWorktree).toHaveBeenCalledWith(roomId, 'dev', true)
    })
  })

  it.each(['success', 'error'])('isolates stale saveTemplate %s from the newly opened editor', async (outcome) => {
    const t = makeTranslate(zh)
    let resolveSaveA!: (val: { ok: true; value: SwarmTemplate } | { ok: false; message: string }) => void
    const saveTemplate = vi.fn(() => new Promise<Parameters<typeof resolveSaveA>[0]>((res) => {
      resolveSaveA = res
    }))

    render(
      <SwarmHubPage
        {...({
          listTemplates: vi.fn(async () => [sampleTemplateA, sampleTemplateB]),
          saveTemplate,
          deleteTemplate: vi.fn(),
          exportTemplateSkill: vi.fn(),
          importTemplateJson: vi.fn(),
          listModels: vi.fn(async () => []),
          createRoom: vi.fn(),
          openRoom: vi.fn(),
          sessionsList: makeObservable<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
          sessionStatus: makeObservable<SessionStatusSnapshot>(new Map()),
          workspacesList: () => undefined,
          t,
        } satisfies Parameters<typeof SwarmHubPage>[0])}
      />,
    )

    await screen.findByText('模板A')
    const editButtons = screen.getAllByText('编辑')
    fireEvent.click(editButtons[0]!) // open A
    fireEvent.click(screen.getByText('保存模板')) // start saving A

    // While saving A, close and open B.
    fireEvent.click(screen.getByText('取消'))
    fireEvent.click(screen.getAllByText('编辑')[1]!)
    expect(screen.getByDisplayValue('模板B').getAttribute('value')).toBe('模板B')

    // Now stale save A resolves -> editor B MUST stay open!
    await act(async () => {
      resolveSaveA(outcome === 'success' ? { ok: true, value: sampleTemplateA } : { ok: false, message: 'stale-save' })
    })
    expect(screen.getByDisplayValue('模板B')).toBeDefined()
    expect(screen.queryByText(/stale-save/)).toBeNull()
  })

  it('[P2-14] prevents A -> B -> A quick room switch from letting first visit A overwrite second visit A', async () => {
    const t = makeTranslate(zh)
    const roomA = brandString<SessionId>('room-aba-a')
    const roomB = brandString<SessionId>('room-aba-b')

    const makeSessionRoom = (title: string) => ({
      state: 'ready' as const, error: null, values: {
        bobSwarm: {
          ...emptySwarmState(0),
          isRoom: true,
          title,
          isolation: 'worktree' as const,
          members: [{
            slug: 'dev',
            displayName: '开发',
            color: '#2563eb',
            roleSummary: '',
            systemPrompt: '',
            writeAccess: 'inherit' as const,
            worktree: { branch: `br-${title}`, path: `/wt/${title}`, baseRef: 'abc', status: 'active' as const },
          }],
        },
      },
    })

    const sessionsList = makeObservable<SessionListState>({ ids: [], byId: {}, phase: 'ready',
      projectionsBySession: {
        [roomA]: makeSessionRoom('A'),
        [roomB]: makeSessionRoom('B'),
      },
    })

    const diffResolvers: Array<(val: SwarmWorktreeDiffSummary[]) => void> = []
    const listWorktreeDiffs = vi.fn(() => new Promise<SwarmWorktreeDiffSummary[]>((res) => { diffResolvers.push(res) }))

    const baseProps = {
      sessionsList,
      sessionStatus: makeObservable<SessionStatusSnapshot>(new Map()),
      sendRoomMessage: vi.fn(),
      triggerAcceptanceRework: vi.fn(),
      listWorktreeDiffs,
      mergeMemberWorktree: vi.fn(),
      discardMemberWorktree: vi.fn(),
      interruptMember: vi.fn(),
      interruptWave: vi.fn(),
      openMember: vi.fn(),
      openHub: vi.fn(),
      t,
    }

    const view = render(<SwarmRoomPanel {...baseProps} sessionId={roomA} />) // visit 1 (A)
    view.rerender(<SwarmRoomPanel {...baseProps} sessionId={roomB} />) // visit 2 (B)
    view.rerender(<SwarmRoomPanel {...baseProps} sessionId={roomA} />) // visit 3 (A again)

    expect(diffResolvers.length).toBeGreaterThanOrEqual(3)
    // Resolve visit 3 (fresh A) first with 2 files.
    await act(async () => {
      diffResolvers[diffResolvers.length - 1]!([{
        slug: 'dev', displayName: '开发', branch: 'br-A', path: '/wt/A', status: 'active',
        changedFiles: ['fresh1.ts', 'fresh2.ts'], untrackedFiles: [], additions: 2, deletions: 0, diffPreview: '', clean: false,
      }])
    })
    await screen.findByText(/2 个文件/)

    // Now resolve visit 1 (stale A) with 77 files -> MUST be ignored!
    await act(async () => {
      diffResolvers[0]!([{
        slug: 'dev', displayName: '开发', branch: 'br-A', path: '/wt/A', status: 'active',
        changedFiles: ['stale.ts'], untrackedFiles: [], additions: 77, deletions: 0, diffPreview: '', clean: false,
      }])
    })
    expect(screen.queryByText(/77/)).toBeNull()
    expect(screen.getByText(/2 个文件/)).toBeDefined()
  })
})
