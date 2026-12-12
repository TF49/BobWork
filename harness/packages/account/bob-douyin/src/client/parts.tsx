/** Pieces the tabs of the Douyin page share: failure handling, the status tag, pictures, choice menus and notes. */

import { useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconChevronDownOutlineRegular, IconPlayOutlineRegular, IconUserOutlineRegular, Menu, Tag, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DouyinFailure, DouyinWorkStatus } from '../types.ts'
import type { NS } from './locales.ts'
import css from './DouyinPage.module.css'

/** The page's translate seat. */
export type T = PropsLocale<typeof NS>['t']

/** A failed Remote call, which the page reports like the service's own failures. */
export interface CallFailed {
  readonly status: 'error'
}

/** Why an operation did nothing: the service's answer, or the failed call. */
export type Failure = DouyinFailure | CallFailed

/** An answer of the Douyin service, or `error` when the call itself failed. */
export type DouyinResult<V> = V | Failure

const FAILURES = new Set<string>(['not-found', 'unavailable', 'exists', 'invalid', 'error'])

/**
 * Whether an answer is a failure rather than a result.
 * @param result - the answer.
 * @returns true for a service failure or a failed call.
 */
export function isFailure<V extends object>(result: DouyinResult<V>): result is Failure {
  return 'status' in result && typeof result.status === 'string' && FAILURES.has(result.status)
}

/**
 * The sentence for a failed operation.
 * @param failure - the failure.
 * @param t - the page's copy.
 * @returns the localized sentence.
 */
export function failureText(failure: Failure, t: T): string {
  return failure.status === 'invalid' ? t('failure.invalid', { message: failure.message }) : t(`failure.${failure.status}`)
}

/** A line reporting an action's outcome. */
export interface Note {
  readonly text: string
  readonly failed: boolean
}

/**
 * Render an action's outcome below its controls.
 * @param props - the outcome, if any.
 * @returns the line, or nothing.
 */
export function NoteLine({ note }: { readonly note: Note | undefined }): ReactNode {
  if (note === undefined) return null
  return <p className={note.failed ? css.error : css.notice} role={note.failed ? 'alert' : 'status'}>{note.text}</p>
}

const TONES: Readonly<Record<DouyinWorkStatus, TagTone>> = {
  queued: 'neutral', downloading: 'info', transcribing: 'info', analyzing: 'info', done: 'success', failed: 'danger',
}

/**
 * Render where a work stands.
 * @param props - the work's status and the page's copy.
 * @returns the status tag.
 */
export function StatusTag({ status, t }: { readonly status: DouyinWorkStatus; readonly t: T }): ReactNode {
  return <Tag tone={TONES[status]}>{t(`status.${status}`)}</Tag>
}

/**
 * Render a cover or an avatar that Douyin served. Douyin's addresses expire and refuse foreign referrers, so the
 * image loads without a referrer and a failed load shows the placeholder glyph instead.
 * @param props - the address, whether it is a work's cover or a creator's avatar, and the size class.
 * @returns the image, or the placeholder.
 */
export function Picture({ src, kind, className }: {
  readonly src: string | undefined
  readonly kind: 'video' | 'user'
  readonly className: string | undefined
}): ReactNode {
  const [broken, setBroken] = useState(false)
  if (src === undefined || broken) {
    return (
      <span className={clsx(className, css.pictureEmpty)} data-picture={kind} aria-hidden="true">
        {kind === 'video' ? <IconPlayOutlineRegular size={16} /> : <IconUserOutlineRegular size={16} />}
      </span>
    )
  }
  return <img className={className} src={src} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => { setBroken(true) }} />
}

/** One choice of a {@link ChoiceMenu}. */
export interface Choice<V extends string> {
  readonly id: V
  readonly label: string
}

/**
 * Render a menu button that picks one value, or every value when `allLabel` is given.
 * @param props - the control's name, the choices, the current value, and the change callback.
 * @returns the button and its menu.
 */
export function ChoiceMenu<V extends string>({ name, allLabel, value, choices, disabled, change, t }: {
  /** What the control chooses, as its accessible name. */
  readonly name: string
  /** The choice of every value; absent when a value must be chosen. */
  readonly allLabel?: string
  readonly value: V | undefined
  readonly choices: readonly Choice<V>[]
  readonly disabled?: boolean
  readonly change: (value: V | undefined) => void
  readonly t: T
}): ReactNode {
  const [open, setOpen] = useState(false)
  const shown = choices.find(choice => choice.id === value)?.label ?? allLabel ?? value ?? ''
  const items = allLabel === undefined ? choices : [{ id: '', label: allLabel }, ...choices]
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} portal align="start" selectedId={value ?? ''}
      anchor={(
        <Button size="sm" variant="outline" aria-label={t('choice.value', { name, value: shown })} aria-haspopup="menu"
          aria-expanded={open} disabled={disabled} onClick={() => { setOpen(!open) }}>
          {shown}
          <IconChevronDownOutlineRegular size={12} />
        </Button>
      )}
      items={items}
      onSelect={(id) => {
        setOpen(false)
        change(choices.find(choice => choice.id === id)?.id)
      }} />
  )
}
