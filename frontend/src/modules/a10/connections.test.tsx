import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'

const assign = vi.hoisted(() => vi.fn())
vi.mock('../../shared/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/navigation')>()),
  assignLocation: assign,
}))

const item = (provider: string, over: Record<string, unknown> = {}) => ({
  provider,
  connected: false,
  last_checked_at: null,
  status: 'NOT_CONNECTED',
  account_label: null,
  scopes: [],
  connected_at: null,
  error_code: null,
  ...over,
})
const page = (items: unknown[]) => ({ body: { items, next_cursor: null } })
const threeNotConnected = () => [item('GOOGLE_LOGIN'), item('GOOGLE_DRIVE'), item('GITHUB')]

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  assign.mockReset()
  window.localStorage.clear()
})

function card(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('li') as HTMLElement
}

describe('A10 connections', () => {
  it('A10-R03 lists the three providers with Korean status labels and no raw enum values', async () => {
    installFakeApi(
      loggedInApi({
        'GET /auth/connections': page([
          item('GOOGLE_LOGIN', { status: 'CONNECTED', connected: true, account_label: 'me@gmail.com', connected_at: '2026-12-01T00:00:00Z' }),
          item('GOOGLE_DRIVE', { status: 'REAUTH_REQUIRED', error_code: 'A10_CONNECTION_REAUTH_REQUIRED' }),
          item('GITHUB', { status: 'ERROR', error_code: 'EXTERNAL_SERVICE_ERROR' }),
        ]),
      }),
    )
    renderApp({ path: '/settings/connections' })
    await screen.findByRole('heading', { name: 'Google 로그인' })
    expect(within(card('Google 로그인')).getByText('연결됨')).toBeInTheDocument()
    expect(within(card('Google 로그인')).getByText('me@gmail.com')).toBeInTheDocument()
    expect(within(card('Google Drive')).getByText('다시 연결 필요')).toBeInTheDocument()
    expect(within(card('Google Drive')).getByText('연결이 만료되었습니다. 다시 연결해 주세요.')).toBeInTheDocument()
    expect(within(card('GitHub')).getByText('오류')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/REAUTH_REQUIRED|NOT_CONNECTED|GOOGLE_DRIVE|A10_/)
  })

  it('A10-R03 shows 연결 안 됨 with a connect button only', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': page(threeNotConnected()) }))
    renderApp({ path: '/settings/connections' })
    await screen.findByRole('heading', { name: 'GitHub' })
    expect(within(card('GitHub')).getByText('연결 안 됨')).toBeInTheDocument()
    expect(within(card('GitHub')).getByRole('button', { name: 'GitHub 연결' })).toBeInTheDocument()
    expect(within(card('GitHub')).queryByRole('button', { name: 'GitHub 연결 해제' })).not.toBeInTheDocument()
  })

  it('A10-R01 connecting Google Drive POSTs start with CSRF, then navigates the whole page to the authorization URL', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/google_drive/start': {
          body: { provider: 'GOOGLE_DRIVE', authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc', expires_at: '2026-12-12T01:00:00Z' },
        },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'Google Drive 연결' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=abc'))
    expect(api.last('POST /auth/connections/google_drive/start')?.headers.get('X-CSRFToken')).toBe('tok-1')
  })

  it('A10-R01 connecting GitHub uses its own start endpoint', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/github/start': { body: { provider: 'GITHUB', authorization_url: 'https://github.com/login/oauth/authorize?x=1', expires_at: '2026-12-12T01:00:00Z' } },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'GitHub 연결' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?x=1'))
    expect(api.count('POST /auth/connections/github/start')).toBe(1)
  })

  it('A10-R01 never navigates to a non-http authorization URL', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/github/start': { body: { provider: 'GITHUB', authorization_url: 'javascript:alert(1)', expires_at: '2026-12-12T01:00:00Z' } },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'GitHub 연결' }))
    expect(await screen.findByText(/연결을 시작하지 못했습니다/)).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()
  })

  it('A10-R01 a start failure is shown in Korean and the button is usable again', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/github/start': { status: 503, body: errorBody('A10_OAUTH_NOT_CONFIGURED', 'x') },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'GitHub 연결' }))
    expect(await screen.findByText(/아직 서버에 설정되지 않았습니다/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'GitHub 연결' })).toBeEnabled()
    expect(assign).not.toHaveBeenCalled()
  })

  it('A10-R01 linking Google login asks for the current password and sends it', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/google_login/start': { body: { provider: 'GOOGLE_LOGIN', authorization_url: 'https://accounts.google.com/auth?s=1', expires_at: '2026-12-12T01:00:00Z' } },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'Google 로그인 연결' }))
    const dialog = await screen.findByRole('dialog', { name: 'Google 로그인 연결' })
    expect(api.count('POST /auth/connections/google_login/start')).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '확인하고 연결' }))
    expect(within(dialog).getByText('현재 비밀번호를 입력해 주세요.')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('현재 비밀번호'), 'my-current-password')
    await user.click(within(dialog).getByRole('button', { name: '확인하고 연결' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/auth?s=1'))
    expect(api.last('POST /auth/connections/google_login/start')?.body).toEqual({ current_password: 'my-current-password' })
  })

  it('A10-R01 a wrong password for linking is reported inside the dialog and nothing navigates', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/google_login/start': { status: 401, body: errorBody('A10_INVALID_CREDENTIALS', 'x') },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'Google 로그인 연결' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('현재 비밀번호'), 'wrong')
    await user.click(within(dialog).getByRole('button', { name: '확인하고 연결' }))
    expect(await within(dialog).findByText('현재 비밀번호가 올바르지 않습니다.')).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('A10-R03 disconnect asks for confirmation; cancel sends nothing, confirm DELETEs and refreshes the list', async () => {
    const user = userEvent.setup()
    let connected = true
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/connections': () =>
          page([
            item('GOOGLE_LOGIN'),
            item('GOOGLE_DRIVE', connected ? { status: 'CONNECTED', connected: true, account_label: 'drive@gmail.com' } : {}),
            item('GITHUB'),
          ]),
        'DELETE /auth/connections/google_drive': () => {
          connected = false
          return { status: 204 }
        },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'Google Drive 연결 해제' }))
    let dialog = await screen.findByRole('dialog', { name: 'Google Drive 연결을 해제할까요?' })
    expect(within(dialog).getByText(/원본 파일은 삭제되지 않습니다/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(api.count('DELETE /auth/connections/google_drive')).toBe(0)

    await user.click(screen.getByRole('button', { name: 'Google Drive 연결 해제' }))
    dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: '연결 해제' }))
    expect(await screen.findByText('Google Drive 연결을 해제했습니다.')).toBeInTheDocument()
    expect(api.last('DELETE /auth/connections/google_drive')?.headers.get('X-CSRFToken')).toBe('tok-1')
    await waitFor(() => expect(within(card('Google Drive')).getByText('연결 안 됨')).toBeInTheDocument())
  })

  it('A10-R02 refusing to unlink the last login method is explained in Korean', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /auth/connections': page([item('GOOGLE_LOGIN', { status: 'CONNECTED', connected: true, account_label: 'me@gmail.com' }), item('GOOGLE_DRIVE'), item('GITHUB')]),
        'DELETE /auth/connections/google_login': { status: 409, body: errorBody('A10_LAST_LOGIN_METHOD', 'x') },
      }),
    )
    renderApp({ path: '/settings/connections' })
    await user.click(await screen.findByRole('button', { name: 'Google 로그인 연결 해제' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '연결 해제' }))
    expect(await screen.findByText(/비밀번호가 없는 계정은 Google 로그인 연결을 해제할 수 없습니다/)).toBeInTheDocument()
  })

  it('A10-R05 ?connected= shows a success banner, refreshes the list, and clears the URL', async () => {
    let connected = false
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/connections': () =>
          page([item('GOOGLE_LOGIN'), item('GOOGLE_DRIVE', connected ? { status: 'CONNECTED', connected: true, account_label: 'd@gmail.com' } : {}), item('GITHUB')]),
      }),
    )
    connected = true
    const { router } = renderApp({ path: '/settings/connections?connected=google_drive' })
    expect(await screen.findByText('Google Drive 연결이 완료되었습니다.')).toBeInTheDocument()
    await waitFor(() => expect(within(card('Google Drive')).getByText('연결됨')).toBeInTheDocument())
    expect(router.state.location.search).toBe('')
    expect(api.count('GET /auth/connections')).toBeGreaterThanOrEqual(1)
  })

  it.each([
    ['A10_OAUTH_PROVIDER_DENIED', 'github', /GitHub 연결에 실패했습니다\. 외부 서비스에서 권한 허용이 거부되었습니다/],
    ['A10_IDENTITY_ALREADY_LINKED', 'google_login', /Google 로그인 연결에 실패했습니다\. 이 Google 계정은 이미 다른 계정에 연결/],
    ['A10_OAUTH_SCOPE_INSUFFICIENT', 'google_drive', /Google Drive 연결에 실패했습니다\. 필요한 권한이 모두 허용되지 않았습니다/],
    ['A10_OAUTH_STATE_INVALID', 'github', /처음부터 다시 시도/],
    ['A10_OAUTH_EXCHANGE_FAILED', 'google_drive', /다시 시도/],
  ])('A10-R05 ?error=%s&provider=%s shows a Korean error banner', async (code, provider, pattern) => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': page(threeNotConnected()) }))
    const { router } = renderApp({ path: `/settings/connections?error=${code}&provider=${provider}` })
    const banner = await screen.findByText(pattern)
    expect(banner).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(code)
    expect(router.state.location.search).toBe('')
  })

  it('A10-R05 an unknown error code in the URL gives a generic Korean message', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': page(threeNotConnected()) }))
    renderApp({ path: '/settings/connections?error=SOMETHING_NEW&provider=github' })
    expect(await screen.findByText('GitHub 연결에 실패했습니다. 알 수 없는 오류가 발생했습니다.')).toBeInTheDocument()
  })

  it('A10-R03 a loading failure shows an error with retry and a way home', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /auth/connections': { status: 500, body: errorBody('INTERNAL_ERROR', 'x') } }))
    renderApp({ path: '/settings/connections' })
    expect(await screen.findByText(/서버에서 오류가 발생했습니다/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '홈으로 이동' })).toHaveAttribute('href', '/')
    api.set('GET /auth/connections', page(threeNotConnected()))
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('heading', { name: 'GitHub' })).toBeInTheDocument()
  })

  it('A10-R03 an empty list shows an explanation instead of a blank page', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': page([]) }))
    renderApp({ path: '/settings/connections' })
    expect(await screen.findByText('연결할 수 있는 외부 서비스가 없습니다.')).toBeInTheDocument()
  })
})

describe('A10 return_to', () => {
  it('shows a back link for a safe return_to and passes it when starting GitHub', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/connections': page(threeNotConnected()),
        'POST /auth/connections/github/start': { body: { provider: 'GITHUB', authorization_url: 'https://github.com/login/oauth/authorize?x=1', expires_at: '2026-12-12T01:00:00Z' } },
      }),
    )
    renderApp({ path: `/settings/connections?return_to=${encodeURIComponent('/publish/github?post_id=abc')}` })
    expect(await screen.findByRole('link', { name: '돌아가기' })).toHaveAttribute('href', '/publish/github?post_id=abc')
    await user.click(await screen.findByRole('button', { name: 'GitHub 연결' }))
    await waitFor(() => expect(api.last('POST /auth/connections/github/start')?.body).toEqual({ return_to: '/publish/github?post_id=abc' }))
  })

  it('ignores an unsafe return_to', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': page(threeNotConnected()) }))
    renderApp({ path: `/settings/connections?return_to=${encodeURIComponent('//evil.example')}` })
    await screen.findByRole('heading', { name: 'GitHub' })
    expect(screen.queryByRole('link', { name: '돌아가기' })).toBeNull()
  })
})
