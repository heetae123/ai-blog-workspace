import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { ids, post } from './fixtures'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const conn = (provider: 'GOOGLE_DRIVE' | 'GITHUB', connected: boolean) => ({ provider, connected, status: connected ? 'CONNECTED' : 'NOT_CONNECTED', label: null })
const connections = (drive: boolean, github: boolean) => ({ body: { items: [conn('GOOGLE_DRIVE', drive), conn('GITHUB', github)], next_cursor: null } })
const dashboard = (over: { published_current?: number; revision?: number } = {}) => ({
  body: {
    total: 1,
    draft: 1,
    published_current: over.published_current ?? 0,
    recent: [post({ id: ids.p1, title: '첫 글', revision: over.revision ?? 0 })],
    drafts: [],
  },
})

const checklist = () => screen.findByRole('region', { name: '처음 설정 순서' })
const stepOf = (list: HTMLElement, label: string) => within(list).getByText(label).closest('li') as HTMLElement

describe('A03 home setup checklist (MODULE_CONTRACTS 11.4)', () => {
  it('is hidden when all four steps are done', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /auth/connections': connections(true, true), 'GET /dashboard': dashboard({ published_current: 1, revision: 2 }) }))
    renderApp({ path: '/' })
    await screen.findByText('전체 글')
    await vi.waitFor(() => expect(api.count('GET /auth/connections')).toBe(1))
    expect(screen.queryByRole('region', { name: '처음 설정 순서' })).not.toBeInTheDocument()
  })

  it('lists the steps in order, marks finished ones and links only the next step', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': connections(true, false), 'GET /dashboard': dashboard() }))
    renderApp({ path: '/' })
    const list = await checklist()
    const labels = within(list).getAllByRole('listitem').map((li) => li.querySelector('.a03-setup-label')?.textContent)
    expect(labels).toEqual(['Google Drive 연결', 'GitHub 연결', '첫 글 저장', '첫 발행'])
    expect(within(stepOf(list, 'Google Drive 연결')).getByText('완료')).toBeInTheDocument()
    const github = stepOf(list, 'GitHub 연결')
    expect(github).toHaveAttribute('aria-current', 'step')
    expect(within(github).getByText('할 일')).toBeInTheDocument()
    expect(within(github).getByRole('link', { name: 'GitHub 연결하기' })).toHaveAttribute('href', '/settings/connections')
    expect(within(list).getAllByRole('link')).toHaveLength(1)
  })

  it('first post and first publish come from the dashboard', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/connections': connections(true, true), 'GET /dashboard': dashboard({ revision: 1 }) }))
    renderApp({ path: '/' })
    const list = await checklist()
    expect(within(stepOf(list, '첫 글 저장')).getByText('완료')).toBeInTheDocument()
    const publish = stepOf(list, '첫 발행')
    expect(within(publish).getByText('할 일')).toBeInTheDocument()
    expect(within(publish).getByRole('link', { name: '발행하러 가기' })).toHaveAttribute('href', '/publish/github')
  })

  it('a failing /auth/connections marks only the two connection steps as not checkable', async () => {
    installFakeApi(
      loggedInApi({ 'GET /auth/connections': { status: 503, body: errorBody('SERVICE_UNAVAILABLE', 'x') }, 'GET /dashboard': dashboard({ revision: 1 }) }),
    )
    renderApp({ path: '/' })
    const list = await checklist()
    expect(within(stepOf(list, 'Google Drive 연결')).getByText('확인할 수 없음')).toBeInTheDocument()
    expect(within(stepOf(list, 'GitHub 연결')).getByText('확인할 수 없음')).toBeInTheDocument()
    expect(within(stepOf(list, '첫 글 저장')).getByText('완료')).toBeInTheDocument()
    expect(within(stepOf(list, '첫 발행')).getByText('할 일')).toBeInTheDocument()
    // the next step is the first one we know to be open
    expect(within(stepOf(list, '첫 발행')).getByRole('link', { name: '발행하러 가기' })).toBeInTheDocument()
  })
})
