/** The Session header's Save as skill button: it sends `/save-skill` into the Session. */
import { useState, type ReactNode } from 'react'
import { Button, IconSkillOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { NS } from './locales.ts'

/** What the button receives for its Session. */
export interface SaveSkillInjected {
  /** Send `/save-skill` into the Session; rejects when it was not sent. */
  readonly save: () => Promise<void>
}

/** Full props of the button. */
export type SaveSkillButtonProps = PropsRuntime<'conversation.session.header.utilities'> & PropsLocale<typeof NS> & InjectFace<SaveSkillInjected>

/**
 * Render the button once the Session is open; a failed send turns its tooltip into the failure.
 * @param props - the Session seats, the send operation, and localized copy.
 * @returns the button, or nothing before the Session opened.
 */
export function SaveSkillButton({ useSession, save, t }: SaveSkillButtonProps): ReactNode {
  const open = useSession(snapshot => snapshot.openState) === 'open'
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!open) return null
  const label = failed ? t('save.failed') : t('save.label')
  return (
    <Tooltip label={label} side="bottom" portal>
      <Button variant="ghost" size="sm" aria-label={label} disabled={busy} data-bob-save-skill=""
        icon={<IconSkillOutlineRegular size={16} />} onClick={() => {
          setBusy(true)
          setFailed(false)
          save().then(() => { setBusy(false) }, (_failed: unknown) => {
            // The Session shows its own prompt error; the button only says the command did not go out.
            setBusy(false)
            setFailed(true)
          })
        }} />
    </Tooltip>
  )
}
