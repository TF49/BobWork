/** Dialog that adds a memory to the project or changes the title and text of one. */

import { useId, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BobMemoryKind, BobMemoryRecord } from '../types.ts'
import type { NS } from './locales.ts'
import css from './MemorySection.module.css'

/** Why the Host refused a change, or `other` for any other failure. */
export type MemoryChangeFailure = 'MEMORY_INVALID' | 'MEMORY_SECRET' | 'MEMORY_FULL' | 'MEMORY_NOT_FOUND' | 'other'

/** Outcome of a save or edit request. */
export type MemoryChangeResult = { readonly ok: true } | { readonly ok: false; readonly failure: MemoryChangeFailure }

/** The fields the dialog submits. */
export interface MemoryDialogValue {
  readonly title: string
  readonly content: string
  readonly kind: BobMemoryKind
}

/** Props of the memory dialog. */
export interface MemoryDialogProps extends PropsLocale<typeof NS> {
  /** The memory to change, or undefined to add one. */
  readonly memory: BobMemoryRecord | undefined
  /** Send the change; the dialog closes when it is accepted. */
  readonly submit: (value: MemoryDialogValue) => Promise<MemoryChangeResult>
  /** Close the dialog without a change. */
  readonly close: () => void
}

/** Memory kinds in the order the type choice lists them. */
const KINDS: readonly BobMemoryKind[] = ['preference', 'convention', 'decision', 'fact']

/**
 * Render the dialog: a title field, a text field, and when adding, the memory type. A refused change keeps the dialog
 * open with the reason under the fields.
 * @param props - the memory, the submit and close operations, and copy.
 * @returns the dialog.
 */
export function MemoryDialog({ memory, submit, close, t }: MemoryDialogProps): ReactNode {
  const [title, setTitle] = useState(memory?.title ?? '')
  const [content, setContent] = useState(memory?.content ?? '')
  const [kind, setKind] = useState<BobMemoryKind>(memory?.kind ?? 'fact')
  const [failure, setFailure] = useState<MemoryChangeFailure | null>(null)
  const [busy, setBusy] = useState(false)
  const titleId = useId()
  const contentId = useId()
  const kindId = useId()
  const messageId = useId()
  const ready = !busy && title.trim() !== '' && content.trim() !== ''
  // The save button is disabled until the dialog is ready.
  const send = (): void => {
    setBusy(true)
    void submit({ title, content, kind }).then((result) => {
      setBusy(false)
      if (result.ok) close()
      else setFailure(result.failure)
    })
  }
  return (
    <Modal open onClose={close} title={t(memory === undefined ? 'dialog.addTitle' : 'dialog.editTitle')} closeLabel={t('dialog.close')}
      description={t('dialog.description')}
      footer={<>
        <Button variant="outline" onClick={close}>{t('dialog.cancel')}</Button>
        <Button variant="primary" disabled={!ready} onClick={send}>{t('dialog.save')}</Button>
      </>}>
      <div className={css.form} data-bob-memory-dialog="">
        <label className={css.label} htmlFor={titleId}>{t('dialog.title')}</label>
        <Input id={titleId} data-modal-autofocus className={clsx(css.field)} value={title} aria-describedby={messageId}
          onChange={(event) => { setTitle(event.target.value) }} />
        <label className={css.label} htmlFor={contentId}>{t('dialog.content')}</label>
        <textarea id={contentId} className={css.text} value={content} aria-describedby={messageId}
          onChange={(event) => { setContent(event.target.value) }} />
        {memory === undefined && (
          <>
            <span className={css.label} id={kindId}>{t('kind.label')}</span>
            <div className={css.kinds} role="radiogroup" aria-labelledby={kindId}>
              {KINDS.map(option => (
                <button key={option} type="button" role="radio" aria-checked={kind === option}
                  className={clsx(css.kind, kind === option && css.kindSelected)} onClick={() => { setKind(option) }}>
                  {t(`kind.${option}`)}
                </button>
              ))}
            </div>
          </>
        )}
        <p id={messageId} className={clsx(css.message, failure !== null && css.error)} role={failure === null ? undefined : 'alert'}>
          {failure === null ? '' : t(`reason.${failure}`)}
        </p>
      </div>
    </Modal>
  )
}
