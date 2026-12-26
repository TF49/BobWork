/** Desktop welcome presentation: Bob API password sign-in. Every account operation stays behind the preload. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, SyntheticEvent } from 'react'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { ICON_SYMBOLS } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts'
import type {
  BobCaptchaAnswer, BobCaptchaChallenge, BobCaptchaTracePoint, BobErrorCode, BobFailure, BobPointerType,
} from '@deepseek-ai/dsh-bob-account/types'
import type { DesktopMessages } from '../locale.ts'
import type { WelcomeAccountPage, WelcomeApi, WelcomeNotice } from '../welcome-api.ts'

type Page = 'form' | 'captcha' | 'two-factor' | 'done'

/** Samples recorded of one slider movement; a longer movement keeps overwriting the last one. */
const TRACE_RECORDED = 4096
/** Samples sent with an answer, spread evenly over the recorded movement, as the site's own page sends them. */
const TRACE_SENT = 128
/** Tile travel of one PageUp, PageDown or Shift+arrow press, in puzzle-image pixels. */
const KEY_STRIDE = 10

/** Symbol the checkbox's check mark refers to. */
const CHECK_SYMBOL = 'dsw-icon-check-outline-regular'

/** Supplies the check mark's artwork: product icons only refer to a document symbol, and ui-theme's sprite is not mounted here. */
function CheckSymbol() {
  return <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
    <symbol id={CHECK_SYMBOL} dangerouslySetInnerHTML={{ __html: ICON_SYMBOLS[CHECK_SYMBOL] }} />
  </svg>
}

/** Text for a failed account operation; a refusal shows the site's own reason when it gave one. */
function failureText(m: DesktopMessages, failure: BobFailure): string {
  const text: Record<BobErrorCode, string> = {
    'network': m.bobErrorNetwork,
    'rate-limited': failure.retryAfterSeconds === undefined
      ? m.bobErrorRateLimitedLater
      : m.bobErrorRateLimited.replace('{seconds}', String(failure.retryAfterSeconds)),
    'rejected': failure.message === '' ? m.bobErrorRejected : failure.message,
    'protocol': m.bobErrorProtocol,
    'storage': m.bobErrorStorage,
    'busy': m.bobErrorBusy,
    'expired': m.bobErrorExpired,
    'unsupported': m.bobErrorUnsupported,
  }
  return text[failure.code]
}

/**
 * Reduce a recorded movement to the samples sent with the answer, keeping its first and last sample.
 * @param trace - the recorded movement.
 * @returns at most `TRACE_SENT` samples in their recorded order.
 */
function sampled(trace: readonly BobCaptchaTracePoint[]): BobCaptchaTracePoint[] {
  if (trace.length <= TRACE_SENT) return [...trace]
  const stride = (trace.length - 1) / (TRACE_SENT - 1)
  return Array.from({ length: TRACE_SENT }, (_, index) => trace[Math.round(index * stride)] as BobCaptchaTracePoint)
}

interface SliderMovement {
  readonly kind: BobCaptchaAnswer['interaction']
  readonly pointerType: BobPointerType
  /** `performance.now()` at the first sample. */
  readonly startedAt: number
  readonly originX: number
  readonly originY: number
  readonly trace: BobCaptchaTracePoint[]
}

/**
 * One slider puzzle. The person drags the handle, or moves it with the arrow keys and confirms with Enter; the
 * movement is recorded as it happens and handed to `onAnswer` once. Coordinates are puzzle-image pixels.
 * @param props.challenge - the puzzle to show.
 * @param props.disabled - true while an answer is being checked.
 * @param props.messages - localized copy.
 * @param props.onAnswer - receives the final position and the recorded movement.
 * @returns the puzzle image, its tile and the slider.
 */
function SlidePuzzle({ challenge, disabled, messages: m, onAnswer }: {
  challenge: BobCaptchaChallenge
  disabled: boolean
  messages: DesktopMessages
  onAnswer: (answer: BobCaptchaAnswer) => void
}) {
  const limit = Math.max(0, challenge.masterWidth - challenge.tileWidth)
  const [position, setPosition] = useState(0)
  const positionRef = useRef(0)
  const movement = useRef<SliderMovement | null>(null)
  const track = useRef<HTMLDivElement>(null)

  function move(x: number) {
    positionRef.current = x
    setPosition(x)
  }
  function begin(kind: SliderMovement['kind'], pointerType: BobPointerType = '', originX = 0, originY = 0) {
    // The site requires every movement to start at the left edge at time zero.
    move(0)
    movement.current = { kind, pointerType, startedAt: performance.now(), originX, originY, trace: [{ x: 0, y: 0, t: 0 }] }
  }
  function record(x: number, y: number) {
    const current = movement.current
    const last = current?.trace.at(-1)
    if (current === null || last === undefined) return
    const point = { x, y: Math.round(y), t: Math.round(performance.now() - current.startedAt) }
    // Sample times must increase; two samples of one millisecond keep the later position.
    if (point.t < last.t || point.t === 0) return
    if (point.t === last.t || current.trace.length === TRACE_RECORDED) {
      current.trace.splice(-1, 1, point)
      return
    }
    current.trace.push(point)
  }
  function reset() {
    movement.current = null
    move(0)
  }
  function finish() {
    const current = movement.current
    if (current === null) return
    const x = positionRef.current
    record(x, current.trace.at(-1)?.y ?? 0)
    movement.current = null
    // A release at the start, or before any sample was taken, is not an answer.
    if (x === 0 || current.trace.length < 2) {
      move(0)
      return
    }
    onAnswer({
      captchaId: challenge.captchaId, x, y: challenge.tileY, interaction: current.kind, pointerType: current.pointerType,
      // The site asks every client to say when a program operates the window; a person's drag reports false.
      automation: navigator.webdriver === true, trace: sampled(current.trace),
    })
  }

  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (disabled || !event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const { pointerType } = event
    begin('pointer', pointerType === 'mouse' || pointerType === 'touch' || pointerType === 'pen' ? pointerType : '', event.clientX, event.clientY)
  }
  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = movement.current
    if (current?.kind !== 'pointer' || track.current === null) return
    const travel = track.current.clientWidth - event.currentTarget.offsetWidth
    if (travel <= 0) return
    const x = Math.min(limit, Math.max(0, Math.round((event.clientX - current.originX) / travel * limit)))
    move(x)
    record(x, event.clientY - current.originY)
  }
  function pointerUp() {
    if (movement.current?.kind === 'pointer') finish()
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (movement.current?.kind === 'keyboard') finish()
      return
    }
    const stride = event.shiftKey ? KEY_STRIDE : 1
    const steps: Record<string, (x: number) => number> = {
      ArrowRight: x => x + stride, ArrowUp: x => x + stride, ArrowLeft: x => x - stride, ArrowDown: x => x - stride,
      PageUp: x => x + KEY_STRIDE, PageDown: x => x - KEY_STRIDE, Home: () => 0, End: () => limit,
    }
    const step = steps[event.key]
    if (step === undefined) return
    event.preventDefault()
    if (movement.current?.kind !== 'keyboard') begin('keyboard')
    const x = Math.min(limit, Math.max(0, step(positionRef.current)))
    move(x)
    record(x, 0)
  }

  const percent = (part: number, whole: number): string => `${String(whole === 0 ? 0 : part / whole * 100)}%`
  return <div className="bob-puzzle">
    <div className="bob-puzzle-image" style={{ aspectRatio: `${String(challenge.masterWidth)} / ${String(challenge.masterHeight)}` }}>
      <img className="bob-puzzle-master" src={challenge.masterImage} alt={m.bobCaptchaAlt} draggable={false} />
      <img className="bob-puzzle-tile" src={challenge.tileImage} alt="" draggable={false} style={{
        width: percent(challenge.tileWidth, challenge.masterWidth),
        left: percent(position, challenge.masterWidth),
        top: percent(challenge.tileY, challenge.masterHeight),
      }} />
    </div>
    <div ref={track} className="bob-slider">
      <p className="bob-slider-hint" aria-hidden="true">{disabled ? m.bobCaptchaVerifying : m.bobCaptchaHint}</p>
      <button className="bob-slider-handle" type="button" role="slider" disabled={disabled}
        aria-label={m.bobCaptchaSlider} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={position}
        style={{ left: `calc((100% - 44px) * ${String(limit === 0 ? 0 : position / limit)})` }}
        onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={reset}
        onKeyDown={keyDown}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  </div>
}

/**
 * Render the standalone sign-in flow: account form, slider puzzle, second step, and the hand-over to the workspace.
 * The password lives in this window's memory until the sign-in settles and is sent to the Host once per attempt.
 * @param props.api - isolated preload API; no stored credential reaches the renderer.
 * @returns the sign-in pages.
 */
export function Welcome({ api }: { api: WelcomeApi }) {
  const { messages: m } = api
  const [notice, setNotice] = useState<WelcomeNotice>()
  const [page, setPage] = useState<Page>('form')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState<BobCaptchaChallenge | null>(null)
  const [checking, setChecking] = useState(false)
  const credentials = useRef({ username: '', password: '' })
  const busyRef = useRef(false)
  const mounted = useRef(true)
  /** Advances whenever the person leaves a step; results of the step they left are dropped. */
  const revision = useRef(0)
  /** Whether the person changed the name or the checkbox; a kept name that arrives later no longer applies. */
  const edited = useRef(false)
  const usernameInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const codeInput = useRef<HTMLInputElement>(null)

  const stale = (current: number): boolean => !mounted.current || revision.current !== current
  function working(value: boolean) {
    busyRef.current = value
    setBusy(value)
  }

  useEffect(() => {
    mounted.current = true
    document.documentElement.lang = api.id
    document.title = m.welcomeTitle
    const takeNotice = (): void => {
      void api.takeNotice().then((notice) => {
        if (mounted.current && notice !== undefined) setNotice(notice)
      }).catch((_closedChannel: unknown) => {
        // A closed Welcome IPC channel must not interrupt the sign-in page.
      })
    }
    takeNotice()
    const stop = api.onAccountState((state) => {
      takeNotice()
      if (state.status === 'credential-stored' && state.attempt?.phase === 'succeeded') setPage('done')
    })
    return () => { mounted.current = false; stop() }
  }, [api, m.welcomeTitle])

  useEffect(() => {
    void api.rememberedLogin().then((login) => {
      if (!mounted.current || edited.current) return
      setRemember(login.remember)
      if (login.username === null) return
      credentials.current = { ...credentials.current, username: login.username }
      setUsername(login.username)
      passwordInput.current?.focus()
    }).catch((_unavailable: unknown) => {
      // Without the kept name the person types it; the sign-in itself does not depend on it.
    })
  }, [api])

  useEffect(() => {
    if (page === 'form') (credentials.current.username === '' ? usernameInput : passwordInput).current?.focus()
    else if (page === 'two-factor') codeInput.current?.focus()
  }, [page])

  useEffect(() => {
    if (challenge === null) return
    // The site stops accepting an answer at this time; the person gets a new puzzle instead of a certain refusal.
    const timer = setTimeout(() => { void loadPuzzle(revision.current) }, Math.max(0, challenge.expiresAt - Date.now()))
    return () => { clearTimeout(timer) }
  }, [challenge])

  async function loadPuzzle(current: number) {
    setChallenge(null)
    setChecking(true)
    try {
      const next = await api.createCaptcha()
      if (stale(current)) return
      if (next.status === 'failed') setError(failureText(m, next))
      else setChallenge(next)
    } catch {
      if (!stale(current)) setError(m.welcomeAuthFailed)
    } finally {
      if (!stale(current)) setChecking(false)
    }
  }

  async function signIn(current: number) {
    setPage('form')
    working(true)
    setError('')
    try {
      const result = await api.signIn(credentials.current.username.trim(), credentials.current.password, remember)
      if (stale(current)) return
      if (result.status === 'failed') {
        setError(failureText(m, result))
        return
      }
      if (result.status === 'captcha-required') {
        setPage('captcha')
        void loadPuzzle(current)
        return
      }
      // The password is no longer needed once the site accepted it.
      credentials.current = { username: credentials.current.username, password: '' }
      setPassword('')
      setCode('')
      setPage(result.status === 'two-factor' ? 'two-factor' : 'done')
    } catch {
      if (!stale(current)) setError(m.welcomeAuthFailed)
    } finally {
      if (!stale(current)) working(false)
    }
  }

  async function submitForm(event: SyntheticEvent) {
    event.preventDefault()
    if (busyRef.current) return
    if (credentials.current.username.trim() === '' || credentials.current.password === '') {
      setError(m.bobFieldsRequired)
      return
    }
    const current = ++revision.current
    working(true)
    setError('')
    let next: 'puzzle' | 'password' | undefined
    try {
      const options = await api.loginOptions()
      if (stale(current)) return
      if (options.status === 'failed') setError(failureText(m, options))
      else if (!options.passwordLogin || options.captcha === 'unsupported') setError(m.bobErrorUnsupported)
      else next = options.captcha === 'slide' ? 'puzzle' : 'password'
    } catch {
      if (!stale(current)) setError(m.welcomeAuthFailed)
    }
    if (stale(current)) return
    if (next === 'password') {
      await signIn(current)
      return
    }
    working(false)
    if (next === 'puzzle') {
      setPage('captcha')
      await loadPuzzle(current)
    }
  }

  async function answerPuzzle(answer: BobCaptchaAnswer) {
    const current = revision.current
    setChecking(true)
    setError('')
    let verified = false
    try {
      const result = await api.verifyCaptcha(answer)
      if (stale(current)) return
      if (result.status === 'verified') verified = true
      else setError(result.code === 'rejected' && result.message === '' ? m.bobCaptchaFailed : failureText(m, result))
    } catch {
      if (!stale(current)) setError(m.welcomeAuthFailed)
    }
    if (stale(current)) return
    if (verified) {
      setChecking(false)
      setChallenge(null)
      await signIn(current)
      return
    }
    // The site spends a puzzle on its first answer, right or wrong.
    await loadPuzzle(current)
  }

  async function submitCode(event: SyntheticEvent) {
    event.preventDefault()
    const value = code.trim()
    if (busyRef.current || value === '') return
    const current = revision.current
    working(true)
    setError('')
    try {
      const result = await api.submitTwoFactor(value)
      if (stale(current)) return
      if (result.status === 'signed-in') {
        setCode('')
        setPage('done')
      } else if (result.status === 'failed') {
        // An expired step cannot take another code; the person starts again from the password.
        if (result.code === 'expired') setPage('form')
        setError(failureText(m, result))
      } else setError(m.welcomeAuthFailed)
    } catch {
      if (!stale(current)) setError(m.welcomeAuthFailed)
    } finally {
      if (!stale(current)) working(false)
    }
  }

  function back() {
    revision.current++
    working(false)
    setChecking(false)
    setChallenge(null)
    setCode('')
    setError('')
    setPage('form')
    void api.abandonSignIn().catch((_closedChannel: unknown) => {
      // The Host drops an unfinished sign-in by itself when its puzzle proof or second step expires.
    })
  }

  const changeRemember = useCallback((next: boolean): void => {
    edited.current = true
    setRemember(next)
    if (next) return
    // On a shared computer the kept name disappears without another sign-in.
    void api.forgetLogin().catch((_unavailable: unknown) => {
      // The next completed sign-in applies the choice.
    })
  }, [api])

  function openPage(target: WelcomeAccountPage) {
    void api.openAccountPage(target).catch((_unavailable: unknown) => {
      // The site could not be reached for its page addresses; the form stays usable.
    })
  }

  const heading = page === 'form' ? 'sign-in-title' : page === 'captcha' ? 'captcha-title' : page === 'two-factor' ? 'two-factor-title' : 'done-title'
  const alert = <p className="bob-error" role="alert" hidden={error === ''}>{error}</p>
  const dismissNotice = useCallback((): void => { setNotice(undefined) }, [])

  return <>
    {notice !== undefined && <Toast text={notice === 'session-expired' ? m.welcomeSessionExpired : m.welcomeCredentialsReset} onDone={dismissNotice} />}
    <CheckSymbol />
    <div className="titlebar" aria-hidden="true" />
    <main className="welcome bob" aria-labelledby={heading}>
      <img className="bob-logo" src="assets/bob-work-logo.svg" alt={m.welcomeBrand} width="80" height="80" />
      <form id="sign-in-form" className="bob-page" hidden={page !== 'form'} noValidate aria-busy={busy} onSubmit={(event) => { void submitForm(event) }}>
        <header className="key-heading"><h1 id="sign-in-title">{m.bobSignInTitle}</h1><p>{m.bobSignInDescription}</p></header>
        <div className="bob-fields">
          <div className="key-field">
            <label className="visually-hidden" htmlFor="bob-username">{m.bobUsername}</label>
            <input ref={usernameInput} id="bob-username" type="text" autoComplete="username" autoCapitalize="off" spellCheck={false}
              placeholder={m.bobUsername} value={username} disabled={busy} aria-invalid={error !== ''}
              onChange={(event) => { edited.current = true; credentials.current = { ...credentials.current, username: event.target.value }; setUsername(event.target.value); setError('') }} />
          </div>
          <div className="key-field">
            <label className="visually-hidden" htmlFor="bob-password">{m.bobPassword}</label>
            <input ref={passwordInput} id="bob-password" type="password" autoComplete="current-password" autoCapitalize="off" spellCheck={false}
              placeholder={m.bobPassword} value={password} disabled={busy} aria-invalid={error !== ''}
              onChange={(event) => { credentials.current = { ...credentials.current, password: event.target.value }; setPassword(event.target.value); setError('') }} />
          </div>
          <Checkbox className="bob-remember" checked={remember} disabled={busy} label={m.bobRememberUsername} onChange={changeRemember} />
          {page === 'form' && alert}
        </div>
        <div className="actions">
          <button id="sign-in" className="primary" type="submit" disabled={busy}>
            {busy ? <><StateDot state="ongoing" size={16} className="welcome-loading" /><span>{m.bobSigningIn}</span></> : m.welcomeSignIn}
          </button>
        </div>
        <div className="bob-links">
          <button id="register" type="button" onClick={() => { openPage('register') }}>{m.bobRegister}</button>
          <button id="reset-password" type="button" onClick={() => { openPage('reset-password') }}>{m.bobForgotPassword}</button>
        </div>
      </form>
      <section id="captcha-page" className="bob-page" hidden={page !== 'captcha'}>
        <header className="key-heading"><h1 id="captcha-title">{m.bobCaptchaTitle}</h1></header>
        {challenge === null
          ? <div className="bob-puzzle-loading" role="status">{checking ? m.bobCaptchaLoading : ''}</div>
          : <SlidePuzzle key={challenge.captchaId} challenge={challenge} disabled={checking} messages={m} onAnswer={(answer) => { void answerPuzzle(answer) }} />}
        {page === 'captcha' && alert}
        <div className="bob-links">
          <button id="captcha-back" type="button" onClick={back}>{m.bobBack}</button>
          <button id="captcha-refresh" type="button" disabled={checking} onClick={() => { setError(''); void loadPuzzle(revision.current) }}>{m.bobCaptchaRefresh}</button>
        </div>
      </section>
      <form id="two-factor-form" className="bob-page" hidden={page !== 'two-factor'} noValidate aria-busy={busy} onSubmit={(event) => { void submitCode(event) }}>
        <header className="key-heading"><h1 id="two-factor-title">{m.bobTwoFactorTitle}</h1><p>{m.bobTwoFactorDescription}</p></header>
        <div className="bob-fields">
          <div className="key-field">
            <label className="visually-hidden" htmlFor="bob-code">{m.bobTwoFactorPlaceholder}</label>
            <input ref={codeInput} id="bob-code" type="text" inputMode="numeric" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false}
              placeholder={m.bobTwoFactorPlaceholder} value={code} disabled={busy} aria-invalid={error !== ''}
              onChange={(event) => { setCode(event.target.value); setError('') }} />
          </div>
          {page === 'two-factor' && alert}
        </div>
        <div className="actions">
          <button id="two-factor-submit" className="primary" type="submit" disabled={busy || code.trim() === ''}>
            {busy ? <StateDot state="ongoing" size={16} className="welcome-loading" /> : m.bobTwoFactorSubmit}
          </button>
        </div>
        <div className="bob-links">
          <button id="two-factor-back" type="button" disabled={busy} onClick={back}>{m.bobBack}</button>
        </div>
      </form>
      <section id="done-page" className="bob-page" hidden={page !== 'done'} aria-live="polite">
        <header className="key-heading"><h1 id="done-title">{m.bobSignedIn}</h1></header>
        <StateDot state="ongoing" size={20} className="welcome-loading" />
      </section>
    </main>
  </>
}
