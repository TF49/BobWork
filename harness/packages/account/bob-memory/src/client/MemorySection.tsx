/** Session panel section listing the memories of the Session's project, with add, edit, and delete. */

import { useEffect, useState, type ReactNode } from 'react'
import {
  HoverCard, HoverCardGroup, IconContextInjectionOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular, IconPlusOutlineRegular,
  IconTrashOutlineRegular, IconWarningOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { BobMemoryDraft, BobMemoryEdit, BobMemoryId, BobMemoryRecord } from '../types.ts'
import { MemoryDialog, type MemoryChangeResult } from './MemoryDialog.tsx'
import type { NS } from './locales.ts'
import type { createMemorySectionStore } from './section-store.ts'
import type { MemoryViews } from './source.ts'
import css from './MemorySection.module.css'

/** Operations and the mirrored lists the section receives. */
export interface MemorySectionInjected {
  readonly hooks: { readonly bobMemory: SnapshotStore<MemoryViews> }
  /** Watch a project directory's list until the returned release runs. */
  readonly watch: (directory: string) => () => void
  /** Add a memory the user wrote. */
  readonly save: (directory: string, draft: BobMemoryDraft) => Promise<MemoryChangeResult>
  /** Change a memory's title and text. */
  readonly edit: (directory: string, id: BobMemoryId, edit: BobMemoryEdit) => Promise<MemoryChangeResult>
  /** Move a memory to the archive; resolves whether it was removed. */
  readonly forget: (directory: string, id: BobMemoryId) => Promise<boolean>
}

/** Full props of the Memory section. */
export type MemorySectionProps =
  PropsRuntime<'conversation.session.panel.section'>
  & PropsRenderFactories
  & InjectFace<MemorySectionInjected>
  & PropsStore<ReturnType<typeof createMemorySectionStore>>
  & PropsLocale<typeof NS>

/** Full props of the count beside the section title. */
export type MemoryCountProps =
  PropsRuntime<'conversation.session.panel.section.actions'>
  & InjectFace<Pick<MemorySectionInjected, 'hooks'>>
  & PropsLocale<typeof NS>

/** Rows the list shows before its fold control holds the rest back. */
const FOLD_LIMIT = 5

/**
 * The Session's project directory: its current working directory, else the directory it was created in.
 * @param props - Session id and hooks.
 * @returns the directory, or undefined before it is known.
 */
function useDirectory({ sessionId, useProjection, useSessions }: Pick<MemorySectionProps, 'sessionId' | 'useProjection' | 'useSessions'>): string | undefined {
  const current = useProjection('workingDirectory')
  const createdIn = useSessions(snapshot => snapshot.byId[sessionId]?.cwd)
  return current ?? createdIn ?? undefined
}

/** One memory row: the title opens the editor, the menu edits or deletes, and the hover card shows the memory. */
function MemoryRow({ memory, edit, remove, renderFactorySlot, t }: {
  readonly memory: BobMemoryRecord
  readonly edit: () => void
  readonly remove: () => void
  readonly renderFactorySlot: MemorySectionProps['renderFactorySlot']
  readonly t: MemorySectionProps['t']
}): ReactNode {
  const [open, setOpen] = useState(false)
  const lines = [
    memory.content,
    t('details.meta', { kind: t(`kind.${memory.kind}`), origin: t(`origin.${memory.origin}`), date: memory.updatedAt.slice(0, 10) }),
    ...memory.keywords.length === 0 ? [] : [t('details.keywords', { keywords: memory.keywords.join(', ') })],
  ]
  return (
    <li className={css.item}>
      <HoverCard grouped disabled={open}
        content={renderFactorySlot('conversation.session.panel.details', { title: memory.title, lines })}
        anchor={(
          <div data-session-panel-row="" data-bob-memory-row={memory.id}>
            <button type="button" data-row-part="body" onClick={edit}>
              <span data-row-part="icon" aria-hidden="true"><IconContextInjectionOutlineRegular size={16} /></span>
              <span data-row-part="content">{memory.title}</span>
            </button>
            <span data-row-part="menu">
              <Menu open={open} onClose={() => { setOpen(false) }} portal align="end"
                anchor={(
                  <button type="button" aria-label={t('row.actions', { title: memory.title })} aria-haspopup="menu" aria-expanded={open}
                    onClick={() => { setOpen(!open) }}>
                    <IconEllipsisOutlineRegular size={16} />
                  </button>
                )}
                items={[
                  { id: 'edit', label: t('row.edit'), icon: <IconEditOutlineRegular size={14} /> },
                  { id: 'delete', label: t('row.delete'), icon: <IconTrashOutlineRegular size={14} />, danger: true },
                ]}
                onSelect={(id) => {
                  setOpen(false)
                  if (id === 'delete') remove()
                  else edit()
                }} />
            </span>
          </div>
        )} />
    </li>
  )
}

/**
 * Render the memories of the Session's project, newest change first. The list shows five rows and then a fold
 * control once that holds back two rows or more. An empty project shows a short explanation. Every list ends with
 * the row that adds a memory; a row's title opens its editor, and its menu edits or deletes it. Files the Host could
 * not read are counted on a warning row. The section renders nothing before the directory and its first list are known.
 * @param props - Session hooks, the fold store, memory operations, and copy.
 * @returns the section body, or null.
 */
export function MemorySection(props: MemorySectionProps): ReactNode {
  const { useBobMemory, useStore, actions, watch, save, edit, forget, renderFactorySlot, t } = props
  const directory = useDirectory(props)
  useEffect(() => directory === undefined ? undefined : watch(directory), [directory, watch])
  const view = useBobMemory(views => directory === undefined ? undefined : views[directory])
  const unfolded = useStore(state => state.unfolded)
  const [dialog, setDialog] = useState<{ readonly memory: BobMemoryRecord | undefined } | null>(null)
  const [deleteFailed, setDeleteFailed] = useState(false)
  if (directory === undefined || view === undefined || view.state === 'loading') return null
  const listing = view.listing
  const memories = listing?.memories ?? []
  const foldable = memories.length > FOLD_LIMIT + 1
  const shown = foldable && !unfolded ? memories.slice(0, FOLD_LIMIT) : memories
  const label = unfolded ? t('list.less') : t('list.more', { count: memories.length - FOLD_LIMIT })
  const unreadable = listing?.unreadable ?? []
  const remove = (memory: BobMemoryRecord): void => {
    setDeleteFailed(false)
    void forget(directory, memory.id).then((removed) => { setDeleteFailed(!removed) })
  }
  return (
    <div className={css.body} data-bob-memory-section="">
      {view.state === 'down' && <p className={css.note} role="status">{t('list.down')}</p>}
      {listing !== undefined && memories.length === 0 && <p className={css.note}>{t('list.empty')}</p>}
      {deleteFailed && <p className={`${css.note} ${css.error}`} role="alert">{t('deleteFailed')}</p>}
      <HoverCardGroup>
        <ul className={css.list}>
          {shown.map(memory => (
            <MemoryRow key={memory.id} memory={memory} renderFactorySlot={renderFactorySlot} t={t}
              edit={() => { setDialog({ memory }) }} remove={() => { remove(memory) }} />
          ))}
          {unreadable.length > 0 && (
            <li className={css.item}>
              <HoverCard grouped
                content={renderFactorySlot('conversation.session.panel.details', { lines: [t('list.unreadableDetail', { files: unreadable.join(', ') })] })}
                anchor={(
                  <div data-session-panel-row="" data-bob-memory-unreadable="">
                    <span data-row-part="body" tabIndex={0}>
                      <span data-row-part="icon" aria-hidden="true"><IconWarningOutlineRegular size={16} /></span>
                      <span data-row-part="content">{t('list.unreadable', { count: unreadable.length })}</span>
                    </span>
                  </div>
                )} />
            </li>
          )}
        </ul>
      </HoverCardGroup>
      {foldable && renderFactorySlot('conversation.session.panel.fold', {
        expanded: unfolded,
        label,
        name: t('list.foldName', { label }),
        onToggle: () => { actions.unfoldedSet(!unfolded) },
      })}
      <div data-session-panel-row="" data-bob-memory-add="">
        <button type="button" data-row-part="body" onClick={() => { setDialog({ memory: undefined }) }}>
          <span data-row-part="icon" aria-hidden="true"><IconPlusOutlineRegular size={16} /></span>
          <span data-row-part="content">{t('add')}</span>
        </button>
      </div>
      {dialog !== null && (
        <MemoryDialog memory={dialog.memory} t={t} close={() => { setDialog(null) }}
          submit={value => dialog.memory === undefined
            ? save(directory, { title: value.title, content: value.content, kind: value.kind, keywords: [] })
            : edit(directory, dialog.memory.id, { title: value.title, content: value.content })} />
      )}
    </div>
  )
}

/**
 * Render the number of memories beside the section title.
 * @param props - Session hooks and the mirrored lists.
 * @returns the count, or null without memories.
 */
export function MemoryCount(props: MemoryCountProps): ReactNode {
  const directory = useDirectory(props)
  const count = props.useBobMemory((views) => {
    const view = directory === undefined ? undefined : views[directory]
    return view === undefined || view.state === 'loading' ? 0 : view.listing?.memories.length ?? 0
  })
  return count === 0 ? null : <span className={css.count}>{count}</span>
}
