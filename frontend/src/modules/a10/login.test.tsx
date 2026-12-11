import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, errorBody, installFakeApi, loggedOutApi, renderApp } from '../../test/harness'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function fill(user: ReturnType<typeof userEvent.setup>, email = 'me@example.com', password = 'correct-horse-battery') {
  await user.type(await screen.findByLabelText('이메일'), email)
  await user.type(screen.getByLabelText('비밀번호'), password)
}

describe('A10 login screen', () => {
  beforeEach(() => window.localStorage.clear())

  it('A10-R01 logs in with email and password, sends the CSRF token, refreshes it afterwards, and opens the workspace', async () => {
    const user = userEvent.setup()
    let csrfCalls = 0
    const api = installFakeApi(
      loggedOutApi({
        'GET /auth/csrf': () => ({ body: { csrf_token: `tok-${++csrfCalls}`, header_name: 'X-CSRFToken' } }),
        'POST /auth/login': { body: account },
      }),
    )
    const { router } = renderApp({ path: '/login' })
    await fill(user)
    api.set('GET /auth/me', { body: account })
    await user.click(screen.getByRole('button', { name: '로그인' }))

    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
    const login = api.last('POST /auth/login')!
    expect(login.body).toEqual({ email: 'me@example.com', password: 'correct-horse-battery' })
    expect(login.headers.get('X-CSRFToken')).toBe('tok-1')
    expect(api.count('GET /auth/csrf')).toBeGreaterThanOrEqual(2) // at start and again after login
    expect(router.state.location.pathname).toBe('/')
  })

  it('A10-R01 goes back to the page the user wanted (?next=)', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedOutApi({ 'POST /auth/login': { body: account } }))
    const { router } = renderApp({ path: '/login?next=%2Fsettings%2Faccount' })
    await fill(user)
    api.set('GET /auth/me', { body: account })
    api.set('GET /auth/preferences', { body: { theme: 'system', language: 'ko', font_scale: 1, notifications: true } })
    await user.click(screen.getByRole('button', { name: '로그인' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/account'))
  })

  it('A10-R01 ignores an external ?next= target', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedOutApi({ 'POST /auth/login': { body: account } }))
    const { router } = renderApp({ path: '/login?next=%2F%2Fevil.example%2Fx' })
    await fill(user)
    api.set('GET /auth/me', { body: account })
    await user.click(screen.getByRole('button', { name: '로그인' }))
    await screen.findByRole('heading', { name: '작업 공간' })
    expect(router.state.location.pathname).toBe('/')
  })

  it('A10-R01 wrong credentials show a Korean message, clear the password, and keep the form usable', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedOutApi({ 'POST /auth/login': { status: 401, body: errorBody('A10_INVALID_CREDENTIALS', 'Invalid credentials') } }),
    )
    renderApp({ path: '/login' })
    await fill(user)
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByText('이메일 또는 비밀번호가 올바르지 않습니다.')).toBeInTheDocument()
    expect(screen.getByLabelText('비밀번호')).toHaveValue('')
    expect(screen.getByLabelText('이메일')).toHaveValue('me@example.com')
    expect(screen.getByRole('button', { name: '로그인' })).toBeEnabled()
    expect(screen.queryByText(/A10_/)).not.toBeInTheDocument()
  })

  it('A10-R01 checks the form before sending anything', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedOutApi())
    renderApp({ path: '/login' })
    await user.click(await screen.findByRole('button', { name: '로그인' }))
    expect(await screen.findByText('이메일을 입력해 주세요.')).toBeInTheDocument()
    expect(screen.getByText('비밀번호를 입력해 주세요.')).toBeInTheDocument()
    await user.type(screen.getByLabelText('이메일'), 'not-an-email')
    await user.type(screen.getByLabelText('비밀번호'), 'x')
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByText('이메일 형식이 올바르지 않습니다.')).toBeInTheDocument()
    expect(api.count('POST /auth/login')).toBe(0)
  })

  it('A10-R01 rate limiting shows a countdown from Retry-After, blocks the button, then allows another try', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const api = installFakeApi(
      loggedOutApi({
        'POST /auth/login': { status: 429, body: errorBody('RATE_LIMITED', '요청이 너무 많습니다.', { retryable: true }), headers: { 'Retry-After': '90' } },
      }),
    )
    renderApp({ path: '/login' })
    await fill(user)
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByText(/1분 30초 뒤에 다시 시도할 수 있습니다/)).toBeInTheDocument()
    const blocked = screen.getByRole('button', { name: /후 다시 시도/ })
    expect(blocked).toBeDisabled()

    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })
    expect(screen.getByText(/1분 0초 뒤에 다시 시도할 수 있습니다/)).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    const again = await screen.findByRole('button', { name: '로그인' })
    expect(again).toBeEnabled()
    expect(api.count('POST /auth/login')).toBe(1)
  })

  it('A10-R01 a rate limit without Retry-After still blocks for a default time', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedOutApi({ 'POST /auth/login': { status: 429, body: errorBody('RATE_LIMITED', '요청이 너무 많습니다.', { retryable: true }) } }))
    renderApp({ path: '/login' })
    await fill(user)
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByText(/1분 0초 뒤에 다시 시도할 수 있습니다/)).toBeInTheDocument()
  })

  it('A10-R01 CSRF_FAILED fetches a fresh token and retries once automatically', async () => {
    const user = userEvent.setup()
    let attempts = 0
    const api = installFakeApi(
      loggedOutApi({
        'POST /auth/login': () => {
          attempts += 1
          return attempts === 1 ? { status: 403, body: errorBody('CSRF_FAILED', 'CSRF') } : { body: account }
        },
      }),
    )
    renderApp({ path: '/login' })
    await fill(user)
    api.set('GET /auth/me', { body: account })
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
    expect(api.count('POST /auth/login')).toBe(2)
  })

  it('A10-R01 when CSRF_FAILED persists the user sees a Korean message and can submit again', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedOutApi({ 'POST /auth/login': { status: 403, body: errorBody('CSRF_FAILED', 'CSRF') } }))
    renderApp({ path: '/login' })
    await fill(user)
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByText('보안 확인에 실패했습니다. 다시 시도해 주세요.')).toBeInTheDocument()
    expect(api.count('POST /auth/login')).toBe(2)
    expect(screen.getByRole('button', { name: '로그인' })).toBeEnabled()
  })

  it('A10-R01 a network failure is reported in Korean and the form stays usable', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedOutApi())
    renderApp({ path: '/login' })
    await fill(user)
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await user.click(screen.getByRole('button', { name: '로그인' }))
    expect(await screen.findByText('서버에 연결하지 못했습니다.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '로그인' })).toBeEnabled()
  })

  it('A10-R05 "Google로 로그인" is a top-level link to the login-only start endpoint', async () => {
    installFakeApi(loggedOutApi())
    renderApp({ path: '/login' })
    const link = await screen.findByRole('link', { name: 'Google로 로그인' })
    expect(link).toHaveAttribute('href', '/api/v1/auth/oauth/google_login/start')
  })

  it('A10-R05 the Google link carries a valid return path', async () => {
    installFakeApi(loggedOutApi())
    renderApp({ path: '/login?next=%2Fposts' })
    const link = await screen.findByRole('link', { name: 'Google로 로그인' })
    expect(link).toHaveAttribute('href', '/api/v1/auth/oauth/google_login/start?return_to=%2Fposts')
  })

  it.each([
    ['A10_GOOGLE_ACCOUNT_NOT_LINKED', /연결되어 있지 않습니다/],
    ['A10_OAUTH_STATE_INVALID', /만료되었거나 이미 사용/],
    ['A10_OAUTH_PROVIDER_DENIED', /거부/],
    ['A10_OAUTH_EXCHANGE_FAILED', /다시 시도/],
    ['A10_GOOGLE_EMAIL_UNVERIFIED', /이메일 인증/],
    ['A10_OAUTH_ORIGIN_MISMATCH', /등록된 주소/],
  ])('A10-R05 ?error=%s is shown as a Korean message', async (code, pattern) => {
    installFakeApi(loggedOutApi())
    renderApp({ path: `/login?error=${code}` })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(pattern)
    expect(alert).not.toHaveTextContent(code)
  })

  it('A10-R05 an unknown ?error= code gives a generic Korean message and can be dismissed', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedOutApi())
    const { router } = renderApp({ path: '/login?error=SOMETHING_NEW' })
    expect(await screen.findByText('로그인하지 못했습니다. 다시 시도해 주세요.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '닫기' }))
    expect(screen.queryByText('로그인하지 못했습니다. 다시 시도해 주세요.')).not.toBeInTheDocument()
    expect(router.state.location.search).toBe('')
  })
})
