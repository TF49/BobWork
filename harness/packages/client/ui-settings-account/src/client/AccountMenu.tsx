/** Sidebar account launcher and locally authoritative sign-out action. */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Toast, Menu, IconEllipsisOutlineMedium, IconSettingsOutlineRegular, IconUserOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import { formatBalance } from './formatBalance.ts'
import type {} from './account-ui.ts'
import css from './AccountMenu.module.css'

/** Account launcher composed by the settings shell. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>

/** The signed-in label stays empty while the profile loads.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account menu launcher.
 */
export function AccountMenu({
  subscribeSessionExpired, subscribeModelSignInRequired, wide, settingsShortcut, openSettings, openOnboarding, settingsOpen,
  useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount, openPlatformPage, dismissLowBalance,
  showLogin, start, cancel, avatarFailed, t,
}: AccountMenuProps) {
  // The launcher outlives the panel, so a false-to-true edge is one Settings entry:
  // re-renders, section switches and tab switches inside one open must not read again.
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
  const account = useAccount(state => state)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const view = account.view
  const signedIn = view?.status === 'credential-stored'
  const [signInNotice, setSignInNotice] = useState(0)
  useEffect(() => subscribeModelSignInRequired?.(() => { setSignInNotice(value => value + 1) }), [subscribeModelSignInRequired])
  const [expiryNotice, setExpiryNotice] = useState(false)
  useEffect(() => subscribeSessionExpired?.(() => { setExpiryNotice(true) }), [subscribeSessionExpired])
  const profile = account.details?.profile
  const label = profile === undefined ? null : profile.status === 'ready'
    ? profile.value.name ?? profile.value.contact ?? t('signedIn') : t('signedIn')
  const wallet = account.details?.balance?.status === 'ready' ? account.details.balance.value[0] : undefined
  const balance = wallet === undefined ? undefined : formatBalance(wallet.balance, wallet.currency === 'CNY' ? '¥' : '$')
  const checkedAt = account.balanceCheckedAt === undefined ? undefined
    : t('balanceUpdatedAt', { time: new Date(account.balanceCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
  // The reminder's top-up request is released when the launcher unmounts, like the Settings page's.
  const releaseTopUp = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => { releaseTopUp.current?.(); releaseTopUp.current = undefined }, [])
  const topUp = (topUpUrl: string): void => {
    dismissLowBalance()
    if (openPlatformPage === undefined) {
      window.open(topUpUrl, '_blank', 'noopener,noreferrer')
      return
    }
    releaseTopUp.current?.()
    releaseTopUp.current = openPlatformPage('top-up', () => { releaseTopUp.current = undefined })
  }
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = useCallback(async (): Promise<void> => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()); setOpen(false) }
    catch (_error) { setSignOutImpact('unknown'); setOpen(false) }
    finally { setBusy(false) }
  }, [hasRunningAccountTasks])
  // The plugin's start publishes `loginFailed` before it rejects, so the dialog owns the report.
  const beginSignIn = useCallback((): void => { setOpen(false); void start().catch(() => undefined) }, [start])
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectMenuItem = useCallback((id: string): void => {
    if (id === 'settings') { setOpen(false); trigger.current?.focus(); openSettings() }
    else if (id === 'signin') beginSignIn()
    else void requestSignOut()
  }, [beginSignIn, openSettings, requestSignOut])
  const dismissSignInNotice = useCallback((): void => { setSignInNotice(0) }, [])
  const dismissExpiryNotice = useCallback((): void => { setExpiryNotice(false) }, [])
  const closeSignIn = useCallback((): void => { showLogin(false) }, [showLogin])
  const signInWithApiKey = useCallback((): void => { showLogin(false); openOnboarding('deepseek-official') }, [openOnboarding, showLogin])
  const closeSignOut = useCallback((): void => { setSignOutImpact(undefined) }, [])
  return <div className={css.root} data-inset={signedIn && wide}>
    {signInNotice > 0 && <Toast key={signInNotice} text={t('modelSignInRequired')} onDone={dismissSignInNotice} />}
    {expiryNotice && <Toast text={t('sessionExpired')} onDone={dismissExpiryNotice} />}
    {view?.status === 'credential-stored' && account.lowBalance !== undefined && <Toast
      text={t('lowBalance', { balance: formatBalance(account.lowBalance.balance, account.lowBalance.currency === 'CNY' ? '¥' : '$') })}
      actions={[{ label: t('topUp'), onClick: () => { topUp(view.links.topUpUrl) } }]} onDone={dismissLowBalance} />}
    <Menu open={open} side="top" portal autoFocus className={css.anchor} listClassName={signedIn ? undefined : css.signedOutMenu}
      anchor={<button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} data-signed-out={!signedIn} aria-label={t('menu')}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        {signedIn
          ? <span className={css.avatar} data-avatar-status={account.avatar?.status}>
            <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} />
          </span>
          : <IconEllipsisOutlineMedium size={14} />}
        {wide && (signedIn
          ? <span className={css.identity}>
            <span className={css.label}>{label}</span>
            {balance !== undefined && <span className={css.balance} title={checkedAt}>{balance}</span>}
          </span>
          : <span className={css.label}>{t('more')}</span>)}
      </button>}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />,
          ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
        ...(signedIn ? [{ id: 'signout', label: t('signOut'), icon: <LogoutIcon />, disabled: busy }]
          : [{ id: 'signin', label: t('signIn'), icon: <IconUserOutlineRegular size={14} /> }]),
      ]}
      onClose={closeMenu}
      onSelect={selectMenuItem} />
    {account.loginVisible && !account.onboarding && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} t={t}
      close={closeSignIn} useApiKey={signInWithApiKey} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={closeSignOut} t={t} />}
  </div>
}
