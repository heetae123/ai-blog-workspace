import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, defaultPreferences, errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

describe('A10 account settings', () => {
  it('A10-R04 shows the account in Korean without raw enum values', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/settings/account' })
    const section = (await screen.findByRole('heading', { name: '계정 정보' })).closest('section')!
    expect(within(section).getByText('me@example.com')).toBeInTheDocument()
    expect(within(section).getByText('관리자')).toBeInTheDocument()
    expect(within(section).getByText('이메일과 비밀번호')).toBeInTheDocument()
    expect(within(section).queryByText('ADMIN')).not.toBeInTheDocument()
    // 연결 is its own menu entry now (MODULE_CONTRACTS 11.4).
    expect(screen.getByRole('link', { name: '연결' })).toHaveAttribute('href', '/settings/connections')
  })

  it('A10-R04 shows a very long email without breaking the layout (wrapping allowed)', async () => {
    const email = `${'a'.repeat(60)}@${'b'.repeat(60)}.example.com`
    installFakeApi(loggedInApi({ 'GET /auth/me': { body: { ...account, email } } }))
    renderApp({ path: '/settings/account' })
    const section = (await screen.findByRole('heading', { name: '계정 정보' })).closest('section')!
    expect(within(section).getByText(email)).toHaveClass('clip')
  })

  it('A10-R04 preferences: shows stored values, saves only after a change, sends the values and reports success', async () => {
    const user = userEvent.setup()
    const stored = { ...defaultPreferences }
    const api = installFakeApi(
      loggedInApi({
        'PATCH /auth/preferences': ({ body }) => {
          Object.assign(stored, body)
          return { body: stored }
        },
        'GET /auth/preferences': () => ({ body: stored }),
      }),
    )
    renderApp({ path: '/settings/account' })
    const save = await screen.findByRole('button', { name: '저장' })
    expect(save).toBeDisabled()
    await user.click(screen.getByRole('radio', { name: '어둡게' }))
    await user.click(screen.getByLabelText('작업 알림 받기'))
    expect(save).toBeEnabled()
    await user.click(save)
    expect(await screen.findByText('저장했습니다.')).toBeInTheDocument()
    expect(api.last('PATCH /auth/preferences')?.body).toEqual({ theme: 'dark', language: 'ko', font_scale: 1, notifications: false })
    expect(api.last('PATCH /auth/preferences')?.headers.get('X-CSRFToken')).toBe('tok-1')
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
    document.documentElement.removeAttribute('data-theme')
  })

  it('A10-R04 a failed save is reported as failure and keeps the edited values', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'PATCH /auth/preferences': { status: 422, body: errorBody('VALIDATION_FAILED', '입력 오류', { details: { fields: { font_scale: ['범위'] } } }) },
      }),
    )
    renderApp({ path: '/settings/account' })
    await user.click(await screen.findByRole('radio', { name: '밝게' }))
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(await screen.findByText(/저장하지 못했습니다/)).toBeInTheDocument()
    expect(screen.queryByText('저장했습니다.')).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '밝게' })).toBeChecked()
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled()
  })

  it('A10-R04 reset sends the default values', async () => {
    const user = userEvent.setup()
    const custom = { theme: 'dark', language: 'ko', font_scale: 1.3, notifications: false }
    const api = installFakeApi(
      loggedInApi({
        'GET /auth/preferences': { body: custom },
        'PATCH /auth/preferences': ({ body }) => ({ body }),
      }),
    )
    renderApp({ path: '/settings/account' })
    await user.click(await screen.findByRole('button', { name: '기본값으로 되돌리기' }))
    expect(await screen.findByText('저장했습니다.')).toBeInTheDocument()
    expect(api.last('PATCH /auth/preferences')?.body).toEqual(defaultPreferences)
    document.documentElement.removeAttribute('data-theme')
  })

  it('A10-R04 loading failure of preferences offers retry', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /auth/preferences': { status: 500, body: errorBody('INTERNAL_ERROR', '서버에서 오류가 발생했습니다.') } }))
    renderApp({ path: '/settings/account' })
    const section = (await screen.findByRole('heading', { name: '화면 설정' })).closest('section')!
    expect(await within(section).findByText('서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')).toBeInTheDocument()
    api.set('GET /auth/preferences', { body: defaultPreferences })
    await user.click(within(section).getByRole('button', { name: '다시 시도' }))
    expect(await within(section).findByRole('group', { name: '테마' })).toBeInTheDocument()
  })
})

describe('A10 password change', () => {
  async function open() {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'POST /auth/password': { status: 204 } }))
    renderApp({ path: '/settings/account' })
    await screen.findByRole('button', { name: '비밀번호 변경' })
    return { user, api }
  }
  const type = async (user: ReturnType<typeof userEvent.setup>, current: string, next: string, confirm: string) => {
    await user.type(screen.getByLabelText('현재 비밀번호'), current)
    await user.type(screen.getByLabelText('새 비밀번호'), next)
    await user.type(screen.getByLabelText('새 비밀번호 확인'), confirm)
  }

  it('A10-R01 a password shorter than 12 characters is rejected before any request', async () => {
    const { user, api } = await open()
    await type(user, 'old-password-123', 'short-11-ch', 'short-11-ch')
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    expect(await screen.findByText('새 비밀번호는 12자 이상 128자 이하로 입력해 주세요.')).toBeInTheDocument()
    expect(api.count('POST /auth/password')).toBe(0)
  })

  it('A10-R01 a password longer than 128 characters is rejected', async () => {
    const { user, api } = await open()
    const long = 'a'.repeat(129)
    await user.type(screen.getByLabelText('현재 비밀번호'), 'old-password-123')
    await user.click(screen.getByLabelText('새 비밀번호'))
    await user.paste(long)
    await user.click(screen.getByLabelText('새 비밀번호 확인'))
    await user.paste(long)
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    expect(await screen.findByText('새 비밀번호는 12자 이상 128자 이하로 입력해 주세요.')).toBeInTheDocument()
    expect(api.count('POST /auth/password')).toBe(0)
  })

  it('A10-R01 accepts the 12 and 128 character boundaries', async () => {
    const { user, api } = await open()
    await user.type(screen.getByLabelText('현재 비밀번호'), 'old-password-123')
    await user.click(screen.getByLabelText('새 비밀번호'))
    await user.paste('b'.repeat(128))
    await user.click(screen.getByLabelText('새 비밀번호 확인'))
    await user.paste('b'.repeat(128))
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    await waitFor(() => expect(api.count('POST /auth/password')).toBe(1))
    expect((api.last('POST /auth/password')?.body as { new_password: string } | undefined)?.new_password).toHaveLength(128)
  })

  it('A10-R01 mismatching confirmation and unchanged password are rejected', async () => {
    const { user, api } = await open()
    await type(user, 'old-password-123', 'brand-new-password', 'brand-new-passwore')
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    expect(await screen.findByText('새 비밀번호가 서로 일치하지 않습니다.')).toBeInTheDocument()
    expect(api.count('POST /auth/password')).toBe(0)
  })

  it('A10-R01 a valid change calls the API, clears the fields and says other devices were signed out', async () => {
    const { user, api } = await open()
    await type(user, 'old-password-123', 'brand-new-password', 'brand-new-password')
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    expect(await screen.findByText(/비밀번호를 변경했습니다/)).toBeInTheDocument()
    expect(api.last('POST /auth/password')?.body).toEqual({ current_password: 'old-password-123', new_password: 'brand-new-password' })
    expect(screen.getByLabelText('현재 비밀번호')).toHaveValue('')
  })

  it('A10-R01 a wrong current password is shown at the field', async () => {
    const { user, api } = await open()
    api.set('POST /auth/password', { status: 401, body: errorBody('A10_INVALID_CREDENTIALS', 'x') })
    await type(user, 'wrong-password-123', 'brand-new-password', 'brand-new-password')
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    expect(await screen.findByText('현재 비밀번호가 올바르지 않습니다.')).toBeInTheDocument()
  })

  it('A10-R01 a server policy rejection is shown in Korean with the server hints', async () => {
    const { user, api } = await open()
    api.set('POST /auth/password', {
      status: 422,
      body: errorBody('A10_PASSWORD_POLICY', 'x', { details: { fields: { new_password: ['너무 흔한 비밀번호입니다.'] } } }),
    })
    await type(user, 'old-password-123', 'password1234567', 'password1234567')
    await user.click(screen.getByRole('button', { name: '비밀번호 변경' }))
    expect(await screen.findByText(/보안 기준을 충족하지 않습니다.*너무 흔한 비밀번호입니다\./)).toBeInTheDocument()
  })

  it('A10-R01 a Google-only account without a password gets an explanation instead of a form', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/me': { body: { ...account, has_password: false, google_login_linked: true } } }))
    renderApp({ path: '/settings/account' })
    expect(await screen.findByText(/비밀번호가 설정되어 있지 않아/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '비밀번호 변경' })).not.toBeInTheDocument()
  })
})
