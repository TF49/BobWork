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
import { SwarmTemplateEditor } from '../src/client/SwarmTemplateEditor.tsx'
import { emptySwarmState, type SwarmTemplate, type SwarmWorktreeDiffSummary } from '../src/types.ts'

afterEach(() => {
  cleanup()
})

function makeObservable<T>(initial: T): HostObservable<T> & { set(next: T): void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

const sampleTemplate: SwarmTemplate = {
  id: 'custom-ui-test',
  name: '测试模板',
  description: '说明',
  category: 'custom',
  mode: 'coordinator',
  maxFixRounds: 1,
  maxConcurrency: 3,
  leadPrompt: '主持',
  builtin: false,
  roles: [
    { slug: 'writer', displayName: '文案', color: '#f97316', roleSummary: '写文案', systemPrompt: '', writeAccess: 'inherit' },
  ],
}

describe('bob-swarm React UI stability & race protection', () => {
  it('keeps focus on slug input while editing a role slug', () => {
    const t = makeTranslate(zh)
    render(
      <SwarmTemplateEditor
        editorMode="new-template"
        initialTemplate={sampleTemplate}
        workspaces={[]}
        modelOptions={[]}
        busy={false}
        error={null}
        t={t}
        onCancel={vi.fn()}
        onSaveTemplate={vi.fn()}
      />,
    )

    const slugInput = screen.getByLabelText('slug') as HTMLInputElement
    slugInput.focus()
    expect(document.activeElement).toBe(slugInput)

    fireEvent.change(slugInput, { target: { value: 'writer-v2' } })
    expect(slugInput.value).toBe('writer-v2')
    expect(document.activeElement).toBe(slugInput)
  })

  it('shows Hub errors when editor is closed and validates before creating empty room sessions', async () => {
    const t = makeTranslate(zh)
    const createRoom = vi.fn(async () => ({ ok: true as const, sessionId: brandString<SessionId>('new-room') }))
    const sessionsList = makeObservable<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
    const sessionStatus = makeObservable<SessionStatusSnapshot>(new Map())

    const props = {
      listTemplates: vi.fn(async () => [sampleTemplate]),
      saveTemplate: vi.fn(async (tpl: SwarmTemplate) => ({ ok: true as const, value: tpl })),
      deleteTemplate: vi.fn(async () => ({ ok: false as const, message: '磁盘只读' })),
      exportTemplateSkill: vi.fn(async () => ({ ok: false as const, message: '导出失败' })),
      importTemplateJson: vi.fn(async () => ({ ok: false as const, message: 'JSON 损坏' })),
      listModels: vi.fn(async () => []),
      createRoom,
      openRoom: vi.fn(),
      sessionsList,
      sessionStatus,
      workspacesList: () => undefined,
      t,
    } satisfies Parameters<typeof SwarmHubPage>[0]

    render(<SwarmHubPage {...props} />)
    await screen.findByText('测试模板')

    // Deleting fails while editor is closed -> error must still be visible!
    fireEvent.click(screen.getByText('删除'))
    await screen.findByText(/磁盘只读/)

    // Open room creator and put a reserved slug -> client validation blocks createRoom!
    fireEvent.click(screen.getByText('使用模板创建'))
    const slugInput = screen.getByLabelText('slug')
    fireEvent.change(slugInput, { target: { value: 'all' } })
    fireEvent.click(screen.getByText('创建并进入群聊'))
    await screen.findByText(/保留名称/)
    expect(createRoom).not.toHaveBeenCalled()
  })

  it('protects in-flight draft edits, resets state across room switches, ignores stale diff responses, and requires discard confirmation', async () => {
    const t = makeTranslate(zh)
    const roomA = brandString<SessionId>('room-a')
    const roomB = brandString<SessionId>('room-b')

    const makeRoom = (title: string) => ({
      ...emptySwarmState(0),
      isRoom: true,
      title,
      isolation: 'worktree' as const,
      members: [
        {
          slug: 'dev',
          displayName: '开发',
          color: '#2563eb',
          roleSummary: '',
          systemPrompt: '',
          writeAccess: 'inherit' as const,
          worktree: { branch: `br-${title}`, path: `/wt/${title}`, baseRef: 'abc', status: 'active' as const },
        },
      ],
    })

    const sessionsList = makeObservable<SessionListState>({ ids: [], byId: {}, phase: 'ready',
      projectionsBySession: {
        [roomA]: { state: 'ready' as const, error: null, values: { bobSwarm: makeRoom('A') } },
        [roomB]: { state: 'ready' as const, error: null, values: { bobSwarm: makeRoom('B') } },
      },
    })
    const sessionStatus = makeObservable<SessionStatusSnapshot>(new Map())

    let resolveSend!: (val: { ok: true; value: { waveId: string; routedTo: string[]; mode: 'coordinator' } }) => void
    const sendRoomMessage = vi.fn(() => new Promise<{ ok: true; value: { waveId: string; routedTo: string[]; mode: 'coordinator' } }>((res) => { resolveSend = res }))

    let resolveDiffA!: (val: SwarmWorktreeDiffSummary[]) => void
    const listWorktreeDiffs = vi.fn((sid: SessionId) => {
      if (sid === roomA) {
        return new Promise<SwarmWorktreeDiffSummary[]>((res) => { resolveDiffA = res })
      }
      return Promise.resolve([{
        slug: 'dev',
        displayName: '开发',
        branch: 'br-B',
        path: '/wt/B',
        changedFiles: ['b.ts'],
        untrackedFiles: [],
        additions: 1,
        deletions: 0,
        diffPreview: '+from room B',
        clean: false,
        status: 'active' as const,
      }])
    })
    const discardMemberWorktree = vi.fn(async () => ({ ok: true as const }))

    const baseProps = {
      sessionsList,
      sessionStatus,
      sendRoomMessage,
      triggerAcceptanceRework: vi.fn(async () => ({ ok: true as const, value: { waveId: 'w', routedTo: [], mode: 'coordinator' as const } })),
      listWorktreeDiffs,
      mergeMemberWorktree: vi.fn(async () => ({ ok: true, message: 'ok' })),
      discardMemberWorktree,
      interruptMember: vi.fn(async () => ({ ok: true as const })),
      interruptWave: vi.fn(async () => ({ ok: true as const })),
      openMember: vi.fn(),
      openHub: vi.fn(),
      t,
    }

    const view = render(<SwarmRoomPanel {...(baseProps)} sessionId={roomA} />)

    // Type draft, send it, then keep editing while send is still in flight.
    const input = screen.getByPlaceholderText(/输入指令/) as HTMLInputElement
    fireEvent.change(input, { target: { value: '第一条消息' } })
    fireEvent.click(screen.getByText('发送'))
    fireEvent.change(input, { target: { value: '用户继续编辑的新草稿' } })
    await act(async () => {
      resolveSend({ ok: true, value: { waveId: 'w1', routedTo: ['lead'], mode: 'coordinator' } })
    })
    expect(input.value).toBe('用户继续编辑的新草稿')

    // Switch to room B BEFORE room A's diff request resolves.
    view.rerender(<SwarmRoomPanel {...(baseProps)} sessionId={roomB} />)
    await screen.findByText(/1 个文件/)
    await act(async () => {
      resolveDiffA([{
        slug: 'dev',
        displayName: '开发',
        branch: 'br-A',
        path: '/wt/A',
        changedFiles: ['stale-from-A.ts'],
        untrackedFiles: [],
        additions: 99,
        deletions: 99,
        diffPreview: '+STALE A',
        clean: false,
        status: 'active',
      }])
    })
    // Stale room A diff MUST NOT overwrite room B!
    expect(screen.queryByText(/99/)).toBeNull()
    expect(input.value).toBe('')

    // Clicking discard on unmerged changes must open inline confirmation first!
    fireEvent.click(screen.getByText('丢弃'))
    expect(discardMemberWorktree).not.toHaveBeenCalled()
    await screen.findByText(/确认永久丢弃/)
    fireEvent.click(screen.getByText('确认丢弃'))
    await waitFor(() => {
      expect(discardMemberWorktree).toHaveBeenCalledWith(roomB, 'dev', true)
    })
  })
})
