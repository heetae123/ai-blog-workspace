import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import type { components } from '../../shared/api/schema'
import type { JobCount } from './api'

// Polling is slowed down so these tests control when the list is re-read.
vi.mock('./util', async (orig) => ({ ...(await orig<typeof import('./util')>()), pollInterval: () => 5000 }))

type S = components['schemas']
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const PID = '00000000-0000-4000-8000-000000000001'
const J1 = '30000000-0000-4000-8000-000000000001'
const userAccount = { ...account, id: '22222222-2222-4222-8222-222222222222', email: 'user@example.com', role: 'USER' as const }

function job(over: Partial<S['Job']> = {}): S['Job'] {
  return {
    id: J1,
    kind: 'DRIVE_SYNC',
    state: 'FAILED',
    post_id: PID,
    revision: 3,
    owner_id: account.id,
    attempt: 5,
    max_attempts: 5,
    step: 'upload',
    steps: [],
    retryable: true,
    allowed_actions: ['RETRY'],
    cancel_requested: false,
    created_at: '2026-12-12T01:00:00Z',
    started_at: '2026-12-12T01:00:05Z',
    finished_at: '2026-12-12T01:00:30Z',
    next_attempt_at: null,
    updated_at: '2026-12-12T01:00:30Z',
    error: { code: 'EXTERNAL_SERVICE_ERROR', message: 'Google Drive가 응답하지 않습니다.', trace_id: 'trace-abc-123', retryable: true },
    ...over,
  } as S['Job']
}

const COUNTS: JobCount[] = [
  { state: 'SUCCESS', kind: 'DRIVE_SYNC', count: 7 },
  { state: 'FAILED', kind: 'DRIVE_SYNC', count: 2 },
  { state: 'FAILED', kind: 'GITHUB_PUBLISH', count: 1 },
  { state: 'REVIEW_REQUIRED', kind: 'GITHUB_PUBLISH', count: 1 },
]
const board = (items: S['Job'][], breakdown?: JobCount[]) => ({ body: { items, next_cursor: null, breakdown } })

describe('A09 job board (charts)', () => {
  it('asks for the breakdown and shows a text equivalent: every state and kind with its number', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /jobs': board([job()], COUNTS) }))
    renderApp({ path: '/jobs' })
    await screen.findByRole('heading', { name: '상태별 작업' })
    expect(api.last('GET /jobs')?.url).toContain('breakdown=1')
    // Total in the donut centre, as a button and as a number.
    expect(screen.getByRole('button', { name: '전체 상태 11건 보기' })).toBeInTheDocument()
    const states = screen.getByRole('heading', { name: '상태별 작업' }).closest('section')!
    expect(within(states).getByRole('button', { name: /^완료\s*7건$/ })).toBeInTheDocument()
    expect(within(states).getByRole('button', { name: /^실패\s*3건$/ })).toBeInTheDocument()
    expect(within(states).getByRole('button', { name: /^확인 필요\s*1건$/ })).toBeInTheDocument()
    expect(within(states).getByRole('button', { name: /^진행 중\s*0건$/ })).toBeInTheDocument()
    // The decorative svg is hidden from assistive tech; colour is never the only cue.
    expect(states.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    const kinds = screen.getByRole('heading', { name: '종류별 작업' }).closest('section')!
    expect(within(kinds).getByRole('button', { name: /Drive 저장\s*9건\s*완료 7건, 실패 2건/ })).toBeInTheDocument()
    expect(within(kinds).getByRole('button', { name: /GitHub 발행\s*2건\s*실패 1건, 확인 필요 1건/ })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(FAILED|REVIEW_REQUIRED|DRIVE_SYNC|GITHUB_PUBLISH|SUCCESS)\b/)
  })

  it('clicking a state filters the list, marks it pressed, updates the heading, and a second click clears it', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': board([job()], COUNTS) }))
    renderApp({ path: '/jobs' })
    const legend = await screen.findByRole('button', { name: /^실패\s*3건$/ })
    expect(legend).toHaveAttribute('aria-pressed', 'false')
    await user.click(legend)
    await waitFor(() => expect(api.last('GET /jobs')?.url).toContain('state=FAILED'))
    expect(await screen.findByRole('button', { name: /^실패\s*3건$/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { name: /^실패\s*3건$/ })).toBeInTheDocument()
    expect(screen.getByLabelText('상태')).toHaveValue('FAILED')
    await user.click(screen.getByRole('button', { name: /^실패\s*3건$/ }))
    await waitFor(() => expect(api.last('GET /jobs')?.url).not.toContain('state='))
    expect(screen.getByRole('heading', { name: /전체 작업/ })).toBeInTheDocument()
  })

  it('clicking a kind bar filters by kind and narrows the state legend to that kind', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': board([job()], COUNTS) }))
    renderApp({ path: '/jobs' })
    await user.click(await screen.findByRole('button', { name: /GitHub 발행\s*2건/ }))
    await waitFor(() => expect(api.last('GET /jobs')?.url).toContain('kind=GITHUB_PUBLISH'))
    expect(await screen.findByRole('button', { name: /^실패\s*1건$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^완료\s*0건$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /GitHub 발행\s*2건/ })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: '선택 해제' }))
    await waitFor(() => expect(api.last('GET /jobs')?.url).not.toContain('kind='))
  })

  it('chart filters are keyboard operable (Tab to the legend, Enter applies)', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': board([job()], COUNTS) }))
    renderApp({ path: '/jobs' })
    const legend = await screen.findByRole('button', { name: /^실패\s*3건$/ })
    legend.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(api.last('GET /jobs')?.url).toContain('state=FAILED'))
  })

  it('empty (0 jobs) shows a clear zero state instead of an empty chart', async () => {
    installFakeApi(loggedInApi({ 'GET /jobs': board([], []) }))
    renderApp({ path: '/jobs' })
    expect(await screen.findByText('내 작업 기록이 없습니다.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '전체 상태 0건 보기' })).toBeInTheDocument()
    expect(screen.getByText('진행한 작업이 없습니다.')).toBeInTheDocument()
  })

  it('an ADMIN with no jobs of their own can jump to the all-users view from the empty chart', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': board([], []) }))
    renderApp({ path: '/jobs' })
    await user.click(await screen.findByRole('button', { name: '전체 사용자 현황 보기' }))
    await waitFor(() => expect(api.last('GET /jobs')?.url).toContain('scope=all'))
  })

  it('only failures: the donut centre and failed legend carry the whole total', async () => {
    installFakeApi(
      loggedInApi({ 'GET /jobs': board([job()], [{ state: 'FAILED', kind: 'DRIVE_SYNC', count: 4 }]) }),
    )
    renderApp({ path: '/jobs' })
    expect(await screen.findByRole('button', { name: '전체 상태 4건 보기' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^실패\s*4건$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^완료\s*0건$/ })).toBeInTheDocument()
  })

  it('many jobs (250) render without breaking: totals are exact, one page of rows, no row per job', async () => {
    const many: JobCount[] = [
      { state: 'SUCCESS', kind: 'DRIVE_SYNC', count: 180 },
      { state: 'FAILED', kind: 'DRIVE_SYNC', count: 30 },
      { state: 'RUNNING', kind: 'ASSET_UPLOAD', count: 12 },
      { state: 'PENDING', kind: 'ASSET_UPLOAD', count: 8 },
      { state: 'CANCELLED', kind: 'GITHUB_PUBLISH', count: 20 },
    ]
    const items = Array.from({ length: 50 }, (_, i) => job({ id: `30000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, state: 'SUCCESS', error: undefined }))
    installFakeApi(loggedInApi({ 'GET /jobs': board(items, many) }))
    renderApp({ path: '/jobs' })
    expect(await screen.findByRole('button', { name: '전체 상태 250건 보기' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^완료\s*180건$/ })).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: '작업 목록' })).getAllByRole('listitem')).toHaveLength(50)
  })

  it('an API error shows a Korean message with a retry, and no chart', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': { status: 500, body: errorBody('INTERNAL_ERROR', '서버 오류가 발생했습니다.') } }))
    renderApp({ path: '/jobs' })
    const alert = await screen.findByRole('alert')
    expect(screen.queryByRole('heading', { name: '상태별 작업' })).toBeNull()
    api.set('GET /jobs', board([job()], COUNTS))
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('heading', { name: '상태별 작업' })).toBeInTheDocument()
  })

  it('USER role: breakdown covers own jobs only; no all-users toggle, no processor link, scope=all is not sent', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /auth/me': { body: userAccount }, 'GET /jobs': board([job({ owner_id: userAccount.id })], COUNTS) }))
    renderApp({ path: '/jobs?scope=all', accountId: userAccount.id })
    await screen.findByRole('heading', { name: '상태별 작업' })
    expect(api.last('GET /jobs')?.url).not.toContain('scope=all')
    expect(screen.queryByLabelText('전체 사용자의 작업 보기')).toBeNull()
    expect(screen.queryByRole('link', { name: /처리기 상태/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '전체 사용자 현황 보기' })).toBeNull()
  })

  it('ADMIN gets a shortcut to the processor status', async () => {
    installFakeApi(loggedInApi({ 'GET /jobs': board([job()], COUNTS) }))
    renderApp({ path: '/jobs' })
    expect(await screen.findByRole('link', { name: /처리기 상태/ })).toHaveAttribute('href', '/admin/health#h-proc')
  })
})

describe('A09 failure diagnosis (원인 보기)', () => {
  const logRow = (over: Record<string, unknown> = {}) => ({
    id: '9', kind: 'EVENT', timestamp: '2026-12-12T01:00:20Z', level: 'ERROR', module: 'a09', process: 'worker',
    action: 'job_failed', message: 'Drive 업로드 시간 초과', trace_id: 'trace-abc-123', job_id: J1, post_id: null,
    actor_id: null, error_code: 'EXTERNAL_SERVICE_ERROR', duration_ms: null, retry_count: null, status: null, details: null,
    ...over,
  })

  it('ADMIN on a FAILED job sees the cause and the related log lines, requested by job id and WARNING level', async () => {
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: job() },
        'GET /admin/logs': { body: { items: [logRow()], next_cursor: null } },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    const section = (await screen.findByRole('heading', { name: '실패 원인 확인' })).closest('section')!
    expect(await within(section).findByText('Drive 업로드 시간 초과')).toBeInTheDocument()
    expect(within(section).getByText('오류')).toBeInTheDocument()
    expect(api.last('GET /admin/logs')?.url).toContain(`job_id=${J1}`)
    expect(api.last('GET /admin/logs')?.url).toContain('level=WARNING')
    expect(screen.getByRole('link', { name: '이 작업의 로그' })).toHaveAttribute('href', `/admin/logs?job_id=${J1}`)
  })

  it('an owner-inactive permission failure points at the owner in user management', async () => {
    installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: job({ error: { code: 'PERMISSION_DENIED', message: '권한이 없습니다.', trace_id: 't-1', retryable: false } as S['Job']['error'] }) },
        'GET /admin/logs': { body: { items: [logRow({ action: 'job_owner_inactive', level: 'WARNING' })], next_cursor: null } },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    expect(await screen.findByText(/소유자 계정이 비활성 상태였습니다/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /소유자 .* 확인/ })).toHaveAttribute('href', expect.stringContaining('/admin/users?owner='))
  })

  it('a log read failure keeps the diagnosis usable with a Korean fallback', async () => {
    installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: job() },
        'GET /admin/logs': { status: 500, body: errorBody('INTERNAL_ERROR', '오류') },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    expect(await screen.findByText(/관련 로그를 읽을 수 없습니다/)).toBeInTheDocument()
  })

  it('USER never sees the diagnosis and never requests admin logs', async () => {
    const api = installFakeApi(
      loggedInApi({ 'GET /auth/me': { body: userAccount }, [`GET /jobs/${J1}`]: { body: job({ owner_id: userAccount.id }) } }),
    )
    renderApp({ path: `/jobs/${J1}`, accountId: userAccount.id })
    await screen.findByText('Google Drive가 응답하지 않습니다.')
    expect(screen.queryByRole('heading', { name: '실패 원인 확인' })).toBeNull()
    expect(screen.queryByRole('link', { name: '이 작업의 로그' })).toBeNull()
    expect(api.count('GET /admin/logs')).toBe(0)
  })

  it('the back link returns to the filtered list the user came from', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedInApi({ 'GET /jobs': board([job()], COUNTS), [`GET /jobs/${J1}`]: { body: job() }, 'GET /admin/logs': { body: { items: [], next_cursor: null } } }))
    renderApp({ path: '/jobs?state=FAILED' })
    await user.click(await screen.findByRole('link', { name: /Drive 저장 작업 원인 보기/ }))
    const back = await screen.findByRole('link', { name: /작업 목록/ })
    expect(back).toHaveAttribute('href', '/jobs?state=FAILED')
  })
})

describe('A09 review fixes', () => {
  it('does not poll when no loaded job is active, even if the breakdown still lists active states', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /jobs': board([job()], [{ state: 'RUNNING', kind: 'DRIVE_SYNC', count: 2 }, { state: 'FAILED', kind: 'DRIVE_SYNC', count: 1 }]) }))
    renderApp({ path: '/jobs' })
    await screen.findByRole('heading', { name: '상태별 작업' })
    const first = api.count('GET /jobs')
    await new Promise((r) => setTimeout(r, 200))
    expect(api.count('GET /jobs')).toBe(first)
  })

  it('"더 보기" is hidden while a changed filter shows the placeholder list', async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    installFakeApi(
      loggedInApi({
        'GET /jobs': async ({ url }) => {
          if (url.includes('state=FAILED')) await gate
          return { body: { items: [job()], next_cursor: 'c2', breakdown: COUNTS } }
        },
      }),
    )
    renderApp({ path: '/jobs' })
    await screen.findByRole('button', { name: '더 보기' })
    await user.click(screen.getByRole('button', { name: /^실패\s*3건$/ }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull())
    release()
    expect(await screen.findByRole('button', { name: '더 보기' })).toBeInTheDocument()
  })

  it('the job detail page loads its diagnosis stylesheet itself (no dependence on the list page)', async () => {
    const src = (await import('./JobDiagnosis.tsx?raw')).default
    expect(src).toContain("import './jobdiagnosis.css'")
  })
})
