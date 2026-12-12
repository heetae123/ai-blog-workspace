import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setRecoveryAdminOverride, type RecoveryAdmin } from '../../shared/recoveryAdmin'
import { account, installFakeApi, loggedInApi, renderApp } from '../../test/harness'

afterEach(() => {
  setRecoveryAdminOverride(null)
  vi.unstubAllGlobals()
})

function fakeAdmin(initial: number) {
  const state = { n: initial, cleared: [] as string[] }
  const admin: RecoveryAdmin = {
    count: async () => state.n,
    clear: async (userId) => {
      state.cleared.push(userId)
      state.n = 0
    },
    deletePost: async () => undefined,
  }
  setRecoveryAdminOverride(admin)
  return state
}

describe('A10-R05 "복구 기록 지우기" (16.5)', () => {
  it('A10-R05 shows the count, asks for confirmation, clears this user\'s records and shows the empty state', async () => {
    const state = fakeAdmin(3)
    installFakeApi(loggedInApi())
    renderApp({ path: '/settings/account' })
    const user = userEvent.setup()
    expect(await screen.findByText('보관된 복구 기록 3개')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '복구 기록 지우기' }))
    const dialog = await screen.findByRole('dialog', { name: '복구 기록을 지울까요?' })
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(state.cleared).toEqual([])
    await user.click(screen.getByRole('button', { name: '복구 기록 지우기' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '지우기' }))
    await waitFor(() => expect(state.cleared).toEqual([account.id]))
    expect(await screen.findByText('보관된 복구 기록이 없습니다.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '복구 기록 지우기' })).toBeDisabled()
  })
})
