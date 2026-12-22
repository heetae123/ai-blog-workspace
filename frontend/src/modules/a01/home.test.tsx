import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import type { ModuleRegistration } from '../../app/registry/types'
import { a01 } from './register'

// Stand-in for A10's login route (modules do not import each other).
const a10: ModuleRegistration = {
  id: 'a10',
  routes: [
    {
      id: 'a10.login',
      path: '/login',
      load: () => Promise.resolve({ default: () => <h1>시험용 로그인</h1> }),
      layout: 'bare',
      access: 'anonymous',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
  ],
}

const dashboardModule: ModuleRegistration = {
  id: 'a03',
  routes: [
    {
      id: 'a03.dashboard',
      path: '/dashboard',
      load: () => Promise.resolve({ default: () => <h1>시험용 대시보드</h1> }),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
  ],
}

function stubRoute(id: string, path: string) {
  return {
    id,
    path,
    load: () => Promise.resolve({ default: () => <h1>{id}</h1> }),
    layout: 'workspace' as const,
    access: 'authenticated' as const,
    roles: ['ADMIN', 'USER'] as const,
    enabled: true,
  }
}

const statusModules: ModuleRegistration[] = [
  { id: 'a05', routes: [stubRoute('a05.sync', '/storage/sync')] },
  { id: 'a07', routes: [stubRoute('a07.github', '/publish/github')] },
  { id: 'a09', routes: [stubRoute('a09.jobs', '/jobs')] },
]

const driveStatus = {
  connected: false,
  connection_status: 'NOT_CONNECTED',
  error_code: null,
  account_label: null,
  folder: { state: 'MISSING', id: null, name: null, web_url: null },
  state: 'NOT_SYNCED',
  last_checked_at: null,
  last_synced_at: null,
  counts: { posts: 4, synced: 1, unsynced: 3, syncing: 0, failed: 0, review_required: 0 },
}

const publishSummary = {
  connection_status: 'CONNECTED',
  destination: null,
  counts: { published_current: 2, published_outdated: 1, pr_open: 1, pr_closed: 0, publishing: 0, failed: 0, review_required: 0, unpublished: 5 },
  recent: [],
}

describe('A01 home', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('A01-R05 shows the registered dashboard page on / through the registry', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/', modules: [a01, a10, dashboardModule] })
    expect(await screen.findByRole('heading', { name: '시험용 대시보드' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '작업 공간' })).not.toBeInTheDocument()
  })

  it('A01-R05 falls back to the start screen when no dashboard is registered', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/', modules: [a01, a10] })
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
  })

  it('A01-R05 shows Drive, publish and job states for registered features, and what to check first', async () => {
    installFakeApi(
      loggedInApi({
        'GET /storage/drive/status': { body: driveStatus },
        'GET /publish/summary': { body: publishSummary },
        'GET /jobs/summary': { body: { active: 0, failed: 2, review_required: 1, generated_at: '2026-12-12T00:00:00Z' } },
      }),
    )
    renderApp({ path: '/', modules: [a01, a10, ...statusModules] })
    const drive = await screen.findByRole('region', { name: 'Google Drive' })
    expect(await within(drive).findByText('연결 안 됨')).toBeInTheDocument()
    expect(within(drive).getByText('저장 안 된 글', { exact: false })).toBeInTheDocument()
    expect(within(drive).getByRole('link', { name: '연결 관리' })).toHaveAttribute('href', '/settings/connections')
    const publish = screen.getByRole('region', { name: 'GitHub 발행' })
    expect(await within(publish).findByText('최신 2')).toBeInTheDocument()
    expect(within(publish).getByText('수정 후 미발행 1 · PR 검토 중 1')).toBeInTheDocument()
    expect(within(publish).queryByRole('link', { name: '연결 관리' })).not.toBeInTheDocument()
    const jobs = screen.getByRole('region', { name: '작업' })
    expect(await within(jobs).findByRole('link', { name: '실패한 작업' })).toHaveAttribute('href', '/jobs?state=FAILED')
    expect(screen.getByRole('heading', { name: '확인할 일 3건' })).toBeInTheDocument()
    expect(screen.getByText('발행한 뒤 고친 글 1개')).toBeInTheDocument()
    expect(screen.getByText('실패한 작업 2건')).toBeInTheDocument()
    expect(screen.getByText('확인이 필요한 작업 1건')).toBeInTheDocument()
  })

  it('A01-R05 hides a line whose API answers 404 and offers a retry on other errors', async () => {
    installFakeApi(
      loggedInApi({
        'GET /storage/drive/status': { status: 500, body: { code: 'INTERNAL_ERROR', message: 'x', trace_id: 't', retryable: true } },
        'GET /jobs/summary': { body: { active: 0, failed: 0, review_required: 0, generated_at: '2026-12-12T00:00:00Z' } },
      }),
    )
    renderApp({ path: '/', modules: [a01, a10, ...statusModules] })
    const drive = await screen.findByRole('region', { name: 'Google Drive' })
    expect(await within(drive).findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: '작업 목록' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'GitHub 발행' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /확인할 일/ })).not.toBeInTheDocument()
  })

  it('UX-11 an account without a post sees the setup steps, with the button on the first open step', async () => {
    installFakeApi(
      loggedInApi({
        'GET /dashboard': { body: { total: 0, draft: 0, published_current: 0, recent: [], drafts: [] } },
        'GET /auth/connections': { body: { items: [{ provider: 'GOOGLE_DRIVE', connected: true, status: 'CONNECTED' }], next_cursor: null } },
      }),
    )
    renderApp({ path: '/', modules: [a01, a10, dashboardModule] })
    expect(await screen.findByText('4단계 중 2단계')).toBeInTheDocument()
    const steps = within(screen.getByRole('region', { name: /처음 설정 순서/ })).getAllByRole('listitem')
    expect(steps).toHaveLength(4)
    expect(within(steps[0]).getByRole('heading', { name: /^Google Drive 연결\s*\(완료\)$/ })).toBeInTheDocument()
    expect(steps[1]).toHaveAttribute('aria-current', 'step')
    expect(within(steps[1]).getByRole('link', { name: 'GitHub 연결하기' })).toHaveAttribute('href', '/settings/connections')
    expect(within(steps[2]).queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '글 쓰기' })).toHaveAttribute('href', '/posts/new')
  })

  it('A01-R05 shows no status strip when none of those features is registered', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/', modules: [a01, a10] })
    await screen.findByRole('heading', { name: '작업 공간' })
    expect(screen.queryByRole('heading', { name: '연동과 작업 상태' })).not.toBeInTheDocument()
  })
})
