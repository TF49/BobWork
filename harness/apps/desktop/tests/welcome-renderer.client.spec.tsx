// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Welcome } from '../src/client/WelcomePage.tsx'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import type { AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type {
  BobCaptchaAnswer, BobCaptchaChallenge, BobCaptchaVerification, BobFailure, BobLoginOptions, BobRememberedLogin, BobSignInResult,
} from '@deepseek-ai/dsh-bob-account/types'
import type { WelcomeAccountPage, WelcomeNotice } from '../src/welcome-api.ts'

const html = readFileSync(join(import.meta.dirname, '../renderer/welcome.html'), 'utf8')
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const signedOut: AccountView = { links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null }
const options = (captcha: BobLoginOptions['captcha']): BobLoginOptions => ({
  status: 'ready', passwordLogin: true, captcha,
  registerUrl: 'http://localhost/sign-up', resetPasswordUrl: 'http://localhost/forgot-password',
})
const puzzle = (captchaId: string): BobCaptchaChallenge => ({
  status: 'ready', captchaId, masterImage: 'data:image/png;base64,AA==', tileImage: 'data:image/png;base64,AA==',
  masterWidth: 300, masterHeight: 180, tileWidth: 50, tileHeight: 50, tileY: 40, expiresAt: Date.now() + 120_000,
})

function mount(language = 'zh-CN', takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined),
  rememberedLogin = vi.fn<() => Promise<BobRememberedLogin>>().mockResolvedValue({ username: null, remember: true })) {
  cleanup()
  const stopAccount = vi.fn()
  let puzzles = 0
  const api = {
    takeNotice,
    analytics: vi.fn(async (_event: string, _attributes: object) => {}),
    analyticsEnabled: async () => true,
    onAccountState: vi.fn((_listener: (state: AccountView) => void) => stopAccount),
    rememberedLogin,
    forgetLogin: vi.fn<() => Promise<BobRememberedLogin>>().mockResolvedValue({ username: null, remember: false }),
    loginOptions: vi.fn<() => Promise<BobLoginOptions | BobFailure>>().mockResolvedValue(options('none')),
    createCaptcha: vi.fn<() => Promise<BobCaptchaChallenge | BobFailure>>().mockImplementation(async () => puzzle(`puzzle-${String(++puzzles)}`)),
    verifyCaptcha: vi.fn<(answer: BobCaptchaAnswer) => Promise<BobCaptchaVerification>>().mockResolvedValue({ status: 'verified' }),
    signIn: vi.fn<(username: string, password: string, remember: boolean) => Promise<BobSignInResult>>().mockResolvedValue({ status: 'signed-in' }),
    submitTwoFactor: vi.fn<(code: string) => Promise<BobSignInResult>>().mockResolvedValue({ status: 'signed-in' }),
    abandonSignIn: vi.fn<() => Promise<AccountView>>().mockResolvedValue(signedOut),
    openAccountPage: vi.fn<(page: WelcomeAccountPage) => Promise<void>>().mockResolvedValue(undefined),
    ...resolveDesktopLocale(language),
  }
  const mounted = render(<Welcome api={api} />)
  const element = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
  const button = (selector: string) => element<HTMLButtonElement>(selector)
  const input = (selector: string) => element<HTMLInputElement>(selector)
  const hidden = (selector: string) => element(selector).hidden
  const fill = (username: string, password: string) => {
    fireEvent.change(input('#bob-username'), { target: { value: username } })
    fireEvent.change(input('#bob-password'), { target: { value: password } })
  }
  const submit = async () => { await act(async () => { fireEvent.submit(element('#sign-in-form')) }) }
  const error = () => document.querySelector('.bob-error:not([hidden])')?.textContent ?? ''
  const copy = () => {
    const heading = element('main').getAttribute('aria-labelledby')!
    const page = document.getElementById(heading)!.closest('.bob-page')!
    return [
      document.title, element<HTMLImageElement>('img.bob-logo').alt,
      ...[...page.querySelectorAll('h1, header p, .bob-slider-hint')].map(item => item.textContent),
      ...[...page.querySelectorAll('input')].map((item) => {
        if (item.type !== 'checkbox') return `${item.placeholder} [${item.type}]`
        return `${item.closest('label')!.textContent} [checkbox${item.checked ? ' checked' : ''}]`
      }),
      ...[...page.querySelectorAll('button')].map(item => `${item.textContent || item.getAttribute('aria-label')}${item.disabled ? ' [disabled]' : ''}`),
      '',
    ].join('\n')
  }
  /** Move the slider to its right end with the keyboard and confirm; sample times advance 50 ms per reading. */
  const slide = async () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 50))
    const handle = button('.bob-slider-handle')
    await act(async () => {
      fireEvent.keyDown(handle, { key: 'End' })
      fireEvent.keyDown(handle, { key: 'Enter' })
    })
  }
  return { document, api, button, input, hidden, fill, submit, error, copy, slide, unmount: mounted.unmount, stopAccount }
}

describe('desktop welcome presentation', () => {
  it.each(['zh-CN', 'en'])('renders the %s sign-in form', async (language) => {
    const view = mount(language)
    expect(view.document.documentElement.lang).toBe(language)
    expect(view.document.querySelector('img')!.getAttribute('src')).toBe('assets/bob-work-logo.svg')
    expect(view.document.activeElement).toBe(view.input('#bob-username'))
    expect(view.input('#bob-password').type).toBe('password')
    await expect(view.copy()).toMatchFileSnapshot(`./expected/welcome/${language}.expected.txt`)
  })

  it('asks for both fields before contacting the site', async () => {
    const view = mount()
    await view.submit()
    view.fill('user', '')
    await view.submit()
    view.fill('   ', 'secret')
    await view.submit()
    expect(view.error()).toBe(view.api.messages.bobFieldsRequired)
    expect(view.api.loginOptions).not.toHaveBeenCalled()
    expect(view.api.signIn).not.toHaveBeenCalled()
  })

  it('sends the trimmed username and the password once, then forgets the password', async () => {
    const view = mount()
    const answered = Promise.withResolvers<BobSignInResult>()
    view.api.signIn.mockReturnValue(answered.promise)
    view.fill('  user  ', ' secret ')
    await view.submit()
    await view.submit()
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('user', ' secret ', true)
    expect(view.button('#sign-in').disabled).toBe(true)
    expect(view.button('#sign-in').textContent).toBe(view.api.messages.bobSigningIn)
    expect(view.input('#bob-password').disabled).toBe(true)
    await act(async () => { answered.resolve({ status: 'signed-in' }) })
    expect(view.hidden('#done-page')).toBe(false)
    expect(view.hidden('#sign-in-form')).toBe(true)
    expect(view.input('#bob-password').value).toBe('')
    expect(view.document.body.textContent).not.toContain('secret')
  })

  it.each(['zh-CN', 'en'])('shows the %s slider puzzle and signs in with the recorded movement', async (language) => {
    const view = mount(language)
    view.api.loginOptions.mockResolvedValue(options('slide'))
    view.fill('user', 'secret')
    await view.submit()
    expect(view.hidden('#captcha-page')).toBe(false)
    expect(view.api.signIn).not.toHaveBeenCalled()
    expect(view.button('.bob-slider-handle').getAttribute('aria-valuemax')).toBe('250')
    await expect(view.copy()).toMatchFileSnapshot(`./expected/welcome/${language}-captcha.expected.txt`)
    await view.slide()
    expect(view.api.verifyCaptcha).toHaveBeenCalledOnce()
    const answer = view.api.verifyCaptcha.mock.calls[0]![0]
    // A keyboard answer names no pointing device, and a person's window does not report automation.
    expect(answer).toMatchObject({ captchaId: 'puzzle-1', x: 250, y: 40, interaction: 'keyboard', pointerType: '', automation: false })
    // The site requires a movement that starts at zero, ends at the answer, and whose sample times increase.
    expect(answer.trace[0]).toEqual({ x: 0, y: 0, t: 0 })
    expect(answer.trace.at(-1)).toMatchObject({ x: 250, y: 0 })
    expect(answer.trace.length).toBeGreaterThanOrEqual(2)
    expect(answer.trace.every((point, index) => index === 0 || point.t > answer.trace[index - 1]!.t)).toBe(true)
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('user', 'secret', true)
    expect(view.hidden('#done-page')).toBe(false)
  })

  it('does not treat a slider left at the start as an answer', async () => {
    const view = mount()
    view.api.loginOptions.mockResolvedValue(options('slide'))
    view.fill('user', 'secret')
    await view.submit()
    const handle = view.button('.bob-slider-handle')
    await act(async () => {
      fireEvent.keyDown(handle, { key: 'ArrowRight' })
      fireEvent.keyDown(handle, { key: 'Home' })
      fireEvent.keyDown(handle, { key: 'Enter' })
    })
    expect(view.api.verifyCaptcha).not.toHaveBeenCalled()
    expect(handle.getAttribute('aria-valuenow')).toBe('0')
  })

  it('replaces a refused puzzle with a new one and keeps the password for the next answer', async () => {
    const view = mount()
    view.api.loginOptions.mockResolvedValue(options('slide'))
    view.api.verifyCaptcha.mockResolvedValueOnce({ status: 'failed', code: 'rejected', message: '' })
    view.fill('user', 'secret')
    await view.submit()
    await view.slide()
    expect(view.error()).toBe(view.api.messages.bobCaptchaFailed)
    expect(view.api.createCaptcha).toHaveBeenCalledTimes(2)
    expect(view.api.signIn).not.toHaveBeenCalled()
    expect(view.hidden('#captcha-page')).toBe(false)
    await view.slide()
    expect(view.api.verifyCaptcha).toHaveBeenLastCalledWith(expect.objectContaining({ captchaId: 'puzzle-2' }))
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('user', 'secret', true)
  })

  it('returns to the puzzle when the site asks for one at sign-in', async () => {
    const view = mount()
    view.api.signIn.mockResolvedValueOnce({ status: 'captcha-required' })
    view.fill('user', 'secret')
    await view.submit()
    expect(view.hidden('#captcha-page')).toBe(false)
    expect(view.api.createCaptcha).toHaveBeenCalledOnce()
    await view.slide()
    expect(view.api.signIn).toHaveBeenCalledTimes(2)
    expect(view.hidden('#done-page')).toBe(false)
  })

  it('drops the unfinished sign-in on Back and ignores the puzzle that arrives late', async () => {
    const view = mount()
    const loading = Promise.withResolvers<BobCaptchaChallenge>()
    view.api.loginOptions.mockResolvedValue(options('slide'))
    view.api.createCaptcha.mockReturnValueOnce(loading.promise)
    view.fill('user', 'secret')
    await view.submit()
    expect(view.document.querySelector('.bob-puzzle-loading')!.textContent).toBe(view.api.messages.bobCaptchaLoading)
    fireEvent.click(view.button('#captcha-back'))
    expect(view.api.abandonSignIn).toHaveBeenCalledOnce()
    expect(view.hidden('#sign-in-form')).toBe(false)
    expect(view.input('#bob-password').value).toBe('secret')
    await act(async () => { loading.resolve(puzzle('late')) })
    expect(view.document.querySelector('.bob-slider-handle')).toBeNull()
    expect(view.hidden('#captcha-page')).toBe(true)
  })

  it.each(['zh-CN', 'en'])('asks for the %s second step and submits the trimmed code once', async (language) => {
    const view = mount(language)
    view.api.signIn.mockResolvedValue({ status: 'two-factor', expiresAt: Date.now() + 300_000 })
    view.fill('user', 'secret')
    await view.submit()
    expect(view.hidden('#two-factor-form')).toBe(false)
    expect(view.document.activeElement).toBe(view.input('#bob-code'))
    expect(view.input('#bob-password').value).toBe('')
    await expect(view.copy()).toMatchFileSnapshot(`./expected/welcome/${language}-two-factor.expected.txt`)
    const answered = Promise.withResolvers<BobSignInResult>()
    view.api.submitTwoFactor.mockReturnValue(answered.promise)
    fireEvent.change(view.input('#bob-code'), { target: { value: ' 123456 ' } })
    const submitCode = async () => { await act(async () => { fireEvent.submit(view.document.querySelector('#two-factor-form')!) }) }
    await submitCode()
    await submitCode()
    expect(view.api.submitTwoFactor).toHaveBeenCalledExactlyOnceWith('123456')
    expect(view.button('#two-factor-back').disabled).toBe(true)
    await act(async () => { answered.resolve({ status: 'signed-in' }) })
    expect(view.hidden('#done-page')).toBe(false)
  })

  it('keeps the second step for a wrong code and restarts from the form when the step expired', async () => {
    const view = mount()
    view.api.signIn.mockResolvedValue({ status: 'two-factor', expiresAt: Date.now() + 300_000 })
    view.fill('user', 'secret')
    await view.submit()
    const submitCode = async (value: string) => {
      fireEvent.change(view.input('#bob-code'), { target: { value } })
      await act(async () => { fireEvent.submit(view.document.querySelector('#two-factor-form')!) })
    }
    view.api.submitTwoFactor.mockResolvedValueOnce({ status: 'failed', code: 'rejected', message: 'Wrong code' })
    await submitCode('000000')
    expect(view.error()).toBe('Wrong code')
    expect(view.hidden('#two-factor-form')).toBe(false)
    view.api.submitTwoFactor.mockResolvedValueOnce({ status: 'failed', code: 'expired', message: '' })
    await submitCode('111111')
    expect(view.hidden('#sign-in-form')).toBe(false)
    expect(view.error()).toBe(view.api.messages.bobErrorExpired)
  })

  it.each<[BobFailure, (messages: ReturnType<typeof resolveDesktopLocale>['messages']) => string]>([
    [{ status: 'failed', code: 'rejected', message: 'Wrong username or password' }, () => 'Wrong username or password'],
    [{ status: 'failed', code: 'rejected', message: '' }, m => m.bobErrorRejected],
    [{ status: 'failed', code: 'network', message: '' }, m => m.bobErrorNetwork],
    [{ status: 'failed', code: 'rate-limited', message: '', retryAfterSeconds: 30 }, m => m.bobErrorRateLimited.replace('{seconds}', '30')],
    [{ status: 'failed', code: 'rate-limited', message: '' }, m => m.bobErrorRateLimitedLater],
  ])('reports a failed sign-in and leaves the form ready for another attempt: %o', async (failure, expected) => {
    const view = mount('en')
    view.api.signIn.mockResolvedValueOnce(failure)
    view.fill('user', 'secret')
    await view.submit()
    expect(view.error()).toBe(expected(view.api.messages))
    expect(view.input('#bob-username').getAttribute('aria-invalid')).toBe('true')
    expect(view.button('#sign-in').disabled).toBe(false)
    expect(view.input('#bob-password').value).toBe('secret')
    await view.submit()
    expect(view.api.signIn).toHaveBeenCalledTimes(2)
    expect(view.hidden('#done-page')).toBe(false)
  })

  it('refuses a site whose sign-in this window cannot complete', async () => {
    const view = mount()
    view.api.loginOptions.mockResolvedValueOnce(options('unsupported'))
    view.fill('user', 'secret')
    await view.submit()
    expect(view.error()).toBe(view.api.messages.bobErrorUnsupported)
    view.api.loginOptions.mockResolvedValueOnce({ ...options('none'), passwordLogin: false })
    await view.submit()
    expect(view.error()).toBe(view.api.messages.bobErrorUnsupported)
    view.api.loginOptions.mockRejectedValueOnce(new Error('closed'))
    await view.submit()
    expect(view.error()).toBe(view.api.messages.welcomeAuthFailed)
    expect(view.api.signIn).not.toHaveBeenCalled()
    expect(view.button('#sign-in').disabled).toBe(false)
  })

  it('opens the site pages through the main process', () => {
    const view = mount()
    fireEvent.click(view.button('#register'))
    fireEvent.click(view.button('#reset-password'))
    expect(view.api.openAccountPage.mock.calls).toEqual([['register'], ['reset-password']])
  })

  it('keeps visible copy in the shell dictionaries and denies network access', () => {
    expect([...html.matchAll(/>([^<]*\p{L}[^<]*)</gu)]).toEqual([])
    expect(html).toContain("default-src 'none'")
    expect(html).toContain("form-action 'none'")
    expect(html).toContain("img-src 'self' data:")
  })
})

describe('kept account name', () => {
  const kept = (login: BobRememberedLogin) => vi.fn<() => Promise<BobRememberedLogin>>().mockResolvedValue(login)
  const checkbox = (view: ReturnType<typeof mount>) => view.input('.bob-remember input')

  it('draws the check mark from artwork the page itself supplies', () => {
    const view = mount()
    const references = [...view.document.querySelectorAll('.bob-remember use')].map(use => use.getAttribute('href')!)
    expect(references).toHaveLength(1)
    expect(view.document.querySelector(`symbol${references[0]!}`)?.querySelectorAll('path')).toHaveLength(1)
  })

  it('fills in the name and asks only for the password', async () => {
    const view = mount('zh-CN', undefined, kept({ username: 'demo', remember: true }))
    await act(async () => {})
    expect(view.input('#bob-username').value).toBe('demo')
    expect(view.input('#bob-password').value).toBe('')
    expect(view.document.activeElement).toBe(view.input('#bob-password'))
    expect(checkbox(view).checked).toBe(true)
    fireEvent.change(view.input('#bob-password'), { target: { value: 'secret' } })
    await view.submit()
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('demo', 'secret', true)
  })

  it('removes the name as soon as the box is cleared, and signs in without keeping it', async () => {
    const view = mount('zh-CN', undefined, kept({ username: 'demo', remember: true }))
    await act(async () => {})
    await act(async () => { fireEvent.click(checkbox(view)) })
    expect(view.api.forgetLogin).toHaveBeenCalledOnce()
    expect(view.input('#bob-username').value).toBe('demo')
    fireEvent.change(view.input('#bob-password'), { target: { value: 'secret' } })
    await view.submit()
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('demo', 'secret', false)
  })

  it('keeps the box cleared for a person who declined before, and does not ask the Host again when it is set', async () => {
    const view = mount('zh-CN', undefined, kept({ username: null, remember: false }))
    await act(async () => {})
    expect(checkbox(view).checked).toBe(false)
    expect(view.document.activeElement).toBe(view.input('#bob-username'))
    await act(async () => { fireEvent.click(checkbox(view)) })
    expect(view.api.forgetLogin).not.toHaveBeenCalled()
    view.fill('user', 'secret')
    await view.submit()
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('user', 'secret', true)
  })

  it('does not replace what the person typed before the name arrived', async () => {
    const pending = Promise.withResolvers<BobRememberedLogin>()
    const view = mount('zh-CN', undefined, vi.fn(() => pending.promise))
    fireEvent.change(view.input('#bob-username'), { target: { value: 'other' } })
    await act(async () => { pending.resolve({ username: 'demo', remember: true }) })
    expect(view.input('#bob-username').value).toBe('other')
  })

  it('stays usable when the name cannot be read or removed', async () => {
    const view = mount('zh-CN', undefined, vi.fn<() => Promise<BobRememberedLogin>>().mockRejectedValue(new Error('closed')))
    view.api.forgetLogin.mockRejectedValue(new Error('closed'))
    await act(async () => {})
    await act(async () => { fireEvent.click(checkbox(view)) })
    view.fill('user', 'secret')
    await view.submit()
    expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('user', 'secret', false)
  })

  it('returns to the password field when the second step is left', async () => {
    const view = mount('zh-CN', undefined, kept({ username: 'demo', remember: true }))
    await act(async () => {})
    view.api.signIn.mockResolvedValue({ status: 'two-factor', expiresAt: Date.now() + 300_000 })
    fireEvent.change(view.input('#bob-password'), { target: { value: 'secret' } })
    await view.submit()
    fireEvent.click(view.button('#two-factor-back'))
    expect(view.document.activeElement).toBe(view.input('#bob-password'))
  })
})

it('shows the hand-over when the account reports a completed sign-in and releases the subscription on unmount', () => {
  const view = mount()
  const publish = view.api.onAccountState.mock.calls[0]![0]
  act(() => { publish(signedOut) })
  expect(view.hidden('#sign-in-form')).toBe(false)
  act(() => { publish({ ...signedOut, status: 'credential-stored',
    attempt: { id: 'completed' as NonNullable<AccountView['attempt']>['id'], phase: 'succeeded' } }) })
  expect(view.hidden('#done-page')).toBe(false)
  expect(view.hidden('#sign-in-form')).toBe(true)
  view.unmount()
  expect(view.stopAccount).toHaveBeenCalledOnce()
})

it.each(['zh-CN', 'en'])('keeps the expiry notice visible after returning to Welcome: %s', async (language) => {
  vi.useFakeTimers()
  try {
    const takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined).mockResolvedValueOnce('session-expired')
    const view = mount(language, takeNotice)
    await act(async () => {})
    const publish = view.api.onAccountState.mock.calls[0]![0]
    await act(async () => { publish(signedOut) })
    const notice = screen.getByRole('alert')
    expect(notice.textContent).toBe(view.api.messages.welcomeSessionExpired)
    await expect(`${notice.textContent}\n`).toMatchFileSnapshot(`./expected/welcome/${language}-expired.expected.txt`)
    expect(view.button('#sign-in').closest('[hidden]')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { publish(signedOut) })
    expect(screen.queryByRole('alert')).toBeNull()
    view.unmount()
    mount(language, takeNotice)
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  } finally { cleanup(); vi.useRealTimers() }
})

it.each(['zh-CN', 'en'])('says once that a startup recovery reset the credentials: %s', async (language) => {
  const takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined).mockResolvedValueOnce('credentials-reset')
  const view = mount(language, takeNotice)
  await act(async () => {})
  const notice = screen.getByRole('alert')
  expect(notice.textContent).toBe(view.api.messages.welcomeCredentialsReset)
  await expect(`${notice.textContent}\n`).toMatchFileSnapshot(`./expected/welcome/${language}-credentials-reset.expected.txt`)
  expect(view.button('#sign-in').closest('[hidden]')).toBeNull()
  view.unmount()
  mount(language, takeNotice)
  await act(async () => {})
  expect(screen.queryByRole('alert')).toBeNull()
})

it('does not infer a notification from a retained expired account snapshot', async () => {
  const view = mount()
  await act(async () => { view.api.onAccountState.mock.calls[0]![0](signedOut) })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('keeps the form usable when notification IPC fails', async () => {
  const view = mount('en', vi.fn<() => Promise<WelcomeNotice | undefined>>().mockRejectedValue(new Error('closed')))
  await act(async () => {})
  expect(screen.queryByRole('alert')).toBeNull()
  view.fill('user', 'secret')
  await view.submit()
  expect(view.api.signIn).toHaveBeenCalledExactlyOnceWith('user', 'secret', true)
})

it('ignores a notification received after its renderer unmounts', async () => {
  const pending = Promise.withResolvers<WelcomeNotice | undefined>()
  const view = mount('en', vi.fn<() => Promise<WelcomeNotice | undefined>>().mockReturnValue(pending.promise))
  view.unmount()
  mount('en')
  await act(async () => { pending.resolve('session-expired') })
  expect(screen.queryByRole('alert')).toBeNull()
})
