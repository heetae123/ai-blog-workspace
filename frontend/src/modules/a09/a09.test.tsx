import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { setRecoveryAdminOverride, type RecoveryAdmin } from '../../shared/recoveryAdmin'
import type { components } from '../../shared/api/schema'

// Polling intervals are shortened so "keeps polling / stops at a resting state" can run in real time.
vi.mock('./util', async (orig) => ({ ...(await orig<typeof import('./util')>()), pollInterval: () => 40 }))

type S = components['schemas']
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())
afterEach(() => setRecoveryAdminOverride(null))

const PID = '00000000-0000-4000-8000-000000000001'
const J1 = '30000000-0000-4000-8000-000000000001'
const J2 = '30000000-0000-4000-8000-000000000002'
const J3 = '30000000-0000-4000-8000-000000000003'
const DEST = '40000000-0000-4000-8000-000000000001'
const TOKEN = 't'.repeat(43)
const CONFIRM_LABEL = /을\(를\) 그대로 입력하세요/

function job(over: Partial<S['Job']> = {}): S['Job'] {
  return {
    id: J1,
    kind: 'DRIVE_SYNC',
    state: 'SUCCESS',
    post_id: PID,
    revision: 3,
    owner_id: account.id,
    attempt: 1,
    max_attempts: 5,
    steps: [],
    retryable: false,
    allowed_actions: [],
    cancel_requested: false,
    created_at: '2026-12-12T01:00:00Z',
    started_at: '2026-12-12T01:00:05Z',
    finished_at: '2026-12-12T01:00:30Z',
    next_attempt_at: null,
    updated_at: '2026-12-12T01:00:30Z',
    ...over,
  } as S['Job']
}
const failed = (over: Partial<S['Job']> = {}) =>
  job({
    state: 'FAILED',
    step: 'upload',
    retryable: true,
    allowed_actions: ['RETRY'],
    error: { code: 'EXTERNAL_SERVICE_ERROR', message: 'Google Drive가 응답하지 않습니다.', trace_id: 'trace-abc-123', retryable: true },
    steps: [
      { name: 'load_snapshot', state: 'DONE', attempt: 1, finished_at: '2026-12-12T01:00:10Z' },
      { name: 'upload', state: 'FAILED', attempt: 5, finished_at: '2026-12-12T01:00:20Z' },
    ],
    ...over,
  })
const review = (over: Partial<NonNullable<S['Job']['review']>> = {}, jobOver: Partial<S['Job']> = {}) =>
  job({
    state: 'REVIEW_REQUIRED',
    allowed_actions: ['RESOLVE', 'CANCEL'],
    finished_at: null,
    review: {
      reason: 'EXTERNAL_MODIFIED',
      options: ['KEEP_MINE', 'ACCEPT_REMOTE', 'ABORT'],
      token: 'review-token-0123456789',
      message: 'Drive의 파일이 앱 밖에서 수정되었습니다.',
      requested_at: '2026-12-12T01:05:00Z',
      details: { local_revision: 3, remote_modified_at: '2026-12-12T00:59:00Z' } as unknown as Record<string, never>,
      ...over,
    },
    ...jobOver,
  })
const jobPage = (items: S['Job'][], next_cursor: string | null = null) => ({ body: { items, next_cursor } })

describe('A09 job list', () => {
  it('A09-R04 lists jobs with Korean state/kind/step labels, target links and no raw codes', async () => {
    installFakeApi(
      loggedInApi({
        'GET /jobs': jobPage([
          failed(),
          job({ id: J2, kind: 'GITHUB_PUBLISH', state: 'REVIEW_REQUIRED', allowed_actions: ['RESOLVE', 'CANCEL'], finished_at: null, review: review().review }),
          job({ id: J3, kind: 'POST_DELETE', state: 'SUCCESS' }),
        ]),
      }),
    )
    renderApp({ path: '/jobs' })
    await screen.findByRole('heading', { name: '작업 현황' })
    const list = await screen.findByRole('list', { name: '작업 목록' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(within(items[0]).getByText('Drive 저장')).toBeInTheDocument()
    expect(within(items[0]).getByText('실패')).toBeInTheDocument()
    expect(within(items[0]).getByText('업로드')).toBeInTheDocument()
    expect(within(items[0]).getByText('1/5')).toBeInTheDocument()
    expect(within(items[0]).getByRole('link', { name: /글 00000000/ })).toHaveAttribute('href', `/posts/${PID}/edit`)
    expect(within(items[1]).getByText('GitHub 발행')).toBeInTheDocument()
    expect(within(items[1]).getByText('확인 필요')).toBeInTheDocument()
    expect(within(items[1]).getByRole('link', { name: /GitHub 발행 작업/ })).toHaveAttribute('href', `/jobs/${J2}`)
    expect(within(items[2]).getByText('글 영구 삭제')).toBeInTheDocument()
    expect(within(items[2]).getByText(/삭제된 글/)).toBeInTheDocument()
    expect(within(items[2]).queryByRole('link', { name: /글 00000000/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/\b(FAILED|REVIEW_REQUIRED|DRIVE_SYNC|GITHUB_PUBLISH|POST_DELETE|SUCCESS)\b/)
  })

  it('A09-R04 state and kind filters go to the query string and the request; reset clears them', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': jobPage([]) }))
    renderApp({ path: '/jobs' })
    await screen.findByText('진행한 작업이 없습니다.')
    await user.selectOptions(screen.getByLabelText('상태'), 'FAILED')
    await user.selectOptions(screen.getByLabelText('종류'), 'GITHUB_PUBLISH')
    await waitFor(() => {
      const url = api.last('GET /jobs')?.url ?? ''
      expect(url).toContain('state=FAILED')
      expect(url).toContain('kind=GITHUB_PUBLISH')
      expect(url).toContain('limit=50')
    })
    expect(await screen.findByText('조건에 맞는 작업이 없습니다.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '필터 초기화' }))
    await waitFor(() => expect(screen.getByLabelText('상태')).toHaveValue(''))
    expect(screen.getByLabelText('종류')).toHaveValue('')
    expect(await screen.findByText('진행한 작업이 없습니다.')).toBeInTheDocument()
  })

  it('A09-R04 filters are read from the URL (deep link from a post)', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /jobs': jobPage([job()]) }))
    renderApp({ path: `/jobs?state=FAILED&post_id=${PID}` })
    await screen.findByRole('list', { name: '작업 목록' })
    expect(api.last('GET /jobs')?.url).toContain(`post_id=${PID}`)
    expect(api.last('GET /jobs')?.url).toContain('state=FAILED')
    expect(screen.getByLabelText('상태')).toHaveValue('FAILED')
  })

  it('A09-R04 "더 보기" loads the next cursor page and appends', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /jobs': ({ url }) => (url.includes('cursor=c2') ? jobPage([job({ id: J2, kind: 'VERSION_PRESERVE' })]) : jobPage([job()], 'c2')),
      }),
    )
    renderApp({ path: '/jobs' })
    await user.click(await screen.findByRole('button', { name: '더 보기' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: '작업 목록' })).getAllByRole('listitem')).toHaveLength(2))
    expect(within(screen.getByRole('list', { name: '작업 목록' })).getByText('버전 보존')).toBeInTheDocument()
    expect(api.calls.some((c) => c.url.includes('cursor=c2'))).toBe(true)
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull()
  })

  it('A09-R04 ADMIN sees the all-users toggle and it sends scope=all', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': jobPage([job()]) }))
    renderApp({ path: '/jobs' })
    const toggle = await screen.findByLabelText('전체 사용자의 작업 보기')
    expect(api.last('GET /jobs')?.url).not.toContain('scope=')
    await user.click(toggle)
    await waitFor(() => expect(api.last('GET /jobs')?.url).toContain('scope=all'))
    expect(await screen.findByText(/· 사용자 /)).toBeInTheDocument()
  })

  it('A09-R04 a USER has no scope toggle and a hand-typed scope=all is not sent', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /auth/me': { body: { ...account, role: 'USER' } }, 'GET /jobs': jobPage([job()]) }))
    renderApp({ path: '/jobs?scope=all' })
    await screen.findByRole('list', { name: '작업 목록' })
    expect(screen.queryByLabelText('전체 사용자의 작업 보기')).toBeNull()
    expect(api.calls.filter((c) => c.path === '/jobs').every((c) => !c.url.includes('scope='))).toBe(true)
  })

  it('A09-R04 error state offers a retry and an escape', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /jobs': { status: 503, body: errorBody('SERVICE_UNAVAILABLE', '일시 장애', { retryable: true }) } }))
    renderApp({ path: '/jobs' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('link', { name: '홈으로 이동' })).toBeInTheDocument()
    api.set('GET /jobs', jobPage([job()]))
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }))
    await screen.findByRole('list', { name: '작업 목록' })
  })

  it('A09-R04 keeps polling while a job is active and stops once every job rests', async () => {
    let n = 0
    const api = installFakeApi(
      loggedInApi({
        'GET /jobs': () => {
          n += 1
          return jobPage([n < 3 ? job({ state: 'RUNNING', finished_at: null, allowed_actions: ['CANCEL'] }) : job()])
        },
      }),
    )
    renderApp({ path: '/jobs' })
    const list = await screen.findByRole('list', { name: '작업 목록' })
    expect(within(list).getByText('진행 중')).toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByRole('list', { name: '작업 목록' })).getByText('완료')).toBeInTheDocument(), { timeout: 3000 })
    const settled = api.count('GET /jobs')
    expect(settled).toBeGreaterThanOrEqual(3)
    await new Promise((r) => setTimeout(r, 250))
    expect(api.count('GET /jobs')).toBe(settled)
  })

  it('A09-R04 the jobs menu entry is registered under the system group', async () => {
    installFakeApi(
      loggedInApi({ 'GET /jobs': jobPage([]), 'GET /jobs/summary': { body: { active: 0, failed: 2, review_required: 1, generated_at: '2026-12-12T01:00:00Z' } } }),
    )
    renderApp({ path: '/jobs' })
    const link = await screen.findByRole('link', { name: /작업 현황/ })
    expect(link).toHaveAttribute('href', '/jobs')
  })
})

describe('A09 job detail', () => {
  it('A09-R04 failed job: error message, trace id, Korean steps, retry through a confirmation', async () => {
    const user = userEvent.setup()
    let current = failed()
    const requeued = job({ state: 'PENDING', finished_at: null, allowed_actions: ['CANCEL'], attempt: 0, step: 'upload' })
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: () => ({ body: current }),
        [`POST /jobs/${J1}/retry`]: () => {
          current = requeued
          return { status: 202, body: requeued }
        },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByRole('heading', { name: /Drive 저장/ })
    expect(screen.getByText('Google Drive가 응답하지 않습니다.')).toBeInTheDocument()
    expect(screen.getByText('trace-abc-123')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '추적 ID 복사' })).toBeInTheDocument()
    expect(screen.getByText('저장할 내용 읽기')).toBeInTheDocument()
    expect(screen.getAllByText('업로드').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '취소' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/\b(EXTERNAL_SERVICE_ERROR|load_snapshot|FAILED)\b/)
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/같은 입력으로 다시 실행합니다/)).toBeInTheDocument()
    expect(api.count(`POST /jobs/${J1}/retry`)).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '다시 시도' }))
    await screen.findByText('다시 시도를 접수했습니다.')
    expect(api.count(`POST /jobs/${J1}/retry`)).toBe(1)
    expect(await screen.findByText('대기 중')).toBeInTheDocument()
  })

  it('A09-R04 retry can be dismissed without a request', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: failed() } }))
    renderApp({ path: `/jobs/${J1}` })
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.count(`POST /jobs/${J1}/retry`)).toBe(0)
  })

  it('A09-R04 cancelling a RUNNING job warns about external effects and shows "취소 요청됨"', async () => {
    const user = userEvent.setup()
    const running = job({ state: 'RUNNING', finished_at: null, allowed_actions: ['CANCEL'], step: 'upload' })
    let current = running
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: () => ({ body: current }),
        [`POST /jobs/${J1}/cancel`]: () => {
          current = { ...running, cancel_requested: true }
          return { body: current }
        },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await user.click(await screen.findByRole('button', { name: '취소' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/이미 외부에 반영된 내용은 되돌리지 않습니다/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '작업 취소' }))
    await screen.findAllByText('취소 요청됨')
    expect(api.count(`POST /jobs/${J1}/cancel`)).toBe(1)
    expect(api.last(`POST /jobs/${J1}/cancel`)?.headers.get('X-CSRFToken')).toBe('tok-1')
  })

  it('A09-R04 A09_INVALID_STATE on an action shows a Korean notice and re-reads the job', async () => {
    const user = userEvent.setup()
    const pending = job({ state: 'PENDING', finished_at: null, allowed_actions: ['CANCEL'] })
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: pending },
        [`POST /jobs/${J1}/cancel`]: { status: 409, body: errorBody('A09_INVALID_STATE', 'x', { details: { state: 'SUCCESS', allowed_actions: [] } }) },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await user.click(await screen.findByRole('button', { name: '취소' }))
    api.set(`GET /jobs/${J1}`, { body: job() })
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '작업 취소' }))
    await screen.findByText(/상태가 이미 바뀌어/)
    await waitFor(() => expect(screen.queryByRole('button', { name: '취소' })).toBeNull())
    expect(screen.getAllByText('완료').length).toBeGreaterThan(0)
  })

  it('A09-R04 REVIEW_REQUIRED: details table, kind-specific choices, irreversible ack, resolve request', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: review() },
        [`POST /jobs/${J1}/resolve`]: { status: 202, body: job({ state: 'PENDING', finished_at: null, allowed_actions: ['CANCEL'] }) },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText('외부에서 내용이 바뀌었습니다')
    expect(screen.getByText('Drive의 파일이 앱 밖에서 수정되었습니다.')).toBeInTheDocument()
    expect(screen.getByText('내 수정본')).toBeInTheDocument()
    expect(screen.getByText('외부 수정 시각')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Drive의 현재 파일 비교하기' })).toHaveAttribute('href', `/posts/${PID}/drive`)
    const keep = screen.getByLabelText('내 내용으로 덮어쓰기')
    expect(screen.getByLabelText('Drive 내용 가져오기')).toBeInTheDocument()
    expect(screen.getByLabelText('그만두기')).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: '선택 적용' })
    expect(submit).toBeDisabled()
    await user.click(keep)
    expect(submit).toBeDisabled()
    await user.click(screen.getByLabelText(/이 선택은 되돌릴 수 없습니다/))
    expect(submit).toBeEnabled()
    await user.click(submit)
    await screen.findByText(/선택을 적용했습니다/)
    const body = api.last(`POST /jobs/${J1}/resolve`)?.body as Record<string, string>
    expect(body.decision).toBe('KEEP_MINE')
    expect(body.review_token).toBe('review-token-0123456789')
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('A09-R04 ABORT needs no irreversible acknowledgement', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: review() },
        [`POST /jobs/${J1}/resolve`]: { status: 202, body: job({ state: 'CANCELLED' }) },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await user.click(await screen.findByLabelText('그만두기'))
    expect(screen.queryByLabelText(/이 선택은 되돌릴 수 없습니다/)).toBeNull()
    await user.click(screen.getByRole('button', { name: '작업 그만두기' }))
    await screen.findByText('작업을 그만두었습니다.')
    expect(api.last(`POST /jobs/${J1}/resolve`)?.body).toMatchObject({ decision: 'ABORT' })
  })

  it('A09-R04 POST_DELETE review shows the Drive-specific choice labels and Korean cause', async () => {
    installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: {
          body: review(
            {
              reason: 'PERMISSION_CHANGED',
              options: ['RETRY', 'ACCEPT_REMOTE', 'ABORT'],
              details: { target: 'DRIVE_FILES', cause: 'REAUTH_REQUIRED', version_count: 2, account_label: 'me@gmail.com' } as unknown as Record<string, never>,
            },
            { kind: 'POST_DELETE' },
          ),
        },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText('연결이나 권한을 확인해야 합니다')
    expect(screen.getByLabelText('Drive 파일은 남기고 삭제 마치기')).toBeInTheDocument()
    expect(screen.getByLabelText('다시 시도')).toBeInTheDocument()
    expect(screen.getByText('Drive 파일')).toBeInTheDocument()
    expect(screen.getByText('다시 연결 필요')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(DRIVE_FILES|REAUTH_REQUIRED)\b/)
  })

  it('A09-R04 A09_REVIEW_STALE explains, re-reads and shows the new review', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: { body: review() },
        [`POST /jobs/${J1}/resolve`]: { status: 409, body: errorBody('A09_REVIEW_STALE', 'stale') },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await user.click(await screen.findByLabelText('그만두기'))
    api.set(`GET /jobs/${J1}`, { body: review({ token: 'review-token-NEW-0123456', message: '새 확인 요청입니다.' }) })
    await user.click(screen.getByRole('button', { name: '작업 그만두기' }))
    await screen.findByText(/확인 요청의 내용이 그 사이 바뀌었습니다/)
    await screen.findByText('새 확인 요청입니다.')
  })

  it('A09-R04 polls while active and stops once the job reaches a resting state', async () => {
    let n = 0
    const api = installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: () => {
          n += 1
          return { body: n < 3 ? job({ state: 'RUNNING', finished_at: null, allowed_actions: ['CANCEL'], step: 'upload' }) : job() }
        },
      }),
    )
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText('진행 중')
    await waitFor(() => expect(screen.getAllByText('완료').length).toBeGreaterThan(0), { timeout: 3000 })
    const settled = api.count(`GET /jobs/${J1}`)
    expect(settled).toBeGreaterThanOrEqual(3)
    await new Promise((r) => setTimeout(r, 250))
    expect(api.count(`GET /jobs/${J1}`)).toBe(settled)
  })

  it('A09-R04 REVIEW_REQUIRED jobs are not polled', async () => {
    const api = installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: review() } }))
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText('외부에서 내용이 바뀌었습니다')
    await new Promise((r) => setTimeout(r, 200))
    expect(api.count(`GET /jobs/${J1}`)).toBe(1)
  })

  it('A09-R04 RETRYING shows the next attempt time; a blocked job links to the job it waits for', async () => {
    installFakeApi(
      loggedInApi({
        [`GET /jobs/${J1}`]: {
          body: job({
            state: 'RETRYING',
            finished_at: null,
            allowed_actions: ['CANCEL'],
            next_attempt_at: '2026-12-12T02:00:00Z',
            error: { code: 'RATE_LIMITED', message: '요청이 많아 잠시 뒤 다시 시도합니다.', trace_id: 'tr-1', retryable: true },
          }),
        },
        [`GET /jobs/${J2}`]: { body: job({ id: J2, state: 'PENDING', finished_at: null, allowed_actions: ['CANCEL'], blocked_by: J3 }) },
      }),
    )
    const { unmount } = renderApp({ path: `/jobs/${J1}` })
    await screen.findByText('다음 재시도')
    expect(screen.getAllByText('재시도 대기').length).toBeGreaterThan(0)
    unmount()
    renderApp({ path: `/jobs/${J2}` })
    expect(await screen.findByRole('link', { name: /앞선 작업 보기/ })).toHaveAttribute('href', `/jobs/${J3}`)
  })

  it('A09-R04 a finished POST_DELETE does not link to the deleted post', async () => {
    installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: job({ kind: 'POST_DELETE' }) } }))
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText(/글과 관련 데이터를 삭제했습니다/)
    expect(screen.queryByRole('link', { name: '대상 글 열기' })).toBeNull()
  })

  it('E2E-D1 a finished POST_DELETE links to the kept GitHub publication of the deleted post', async () => {
    installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: job({ kind: 'POST_DELETE', post_id: PID }) } }))
    renderApp({ path: `/jobs/${J1}` })
    expect(await screen.findByRole('link', { name: 'GitHub 발행물 확인·철회하기' })).toHaveAttribute('href', `/publish/github?post_id=${PID}`)
  })

  it("A09-R04 another user's job is a 404 notice with a way back", async () => {
    installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { status: 404, body: errorBody('NOT_FOUND', '없음') } }))
    renderApp({ path: `/jobs/${J1}` })
    expect(await screen.findByText(/다른 사용자의 작업이거나/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '작업 목록으로' })).toHaveAttribute('href', '/jobs')
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
  })
})

// ---------------------------------------------------------------- permanent delete screen (A09-R06)

const publication = (over: Partial<S['PublishStatus']> = {}): S['PublishStatus'] =>
  ({
    post_id: PID,
    title: '지울 글',
    post_exists: true,
    destination_id: DEST,
    state: 'PUBLISHED',
    operation: 'PUBLISH',
    revision: 3,
    published_revision: 3,
    outdated: false,
    path: '_posts/2026-12-12-hello.md',
    file_url: null,
    commit_sha: null,
    pr_number: null,
    pr_url: null,
    pr_state: null,
    job_id: null,
    remote_state: 'IN_SYNC',
    last_checked_at: null,
    version_preserved: null,
    removable_paths: ['_posts/2026-12-12-hello.md', 'assets/a.png'],
    other_destination_ids: [],
    deployment_state: 'NOT_APPLICABLE',
    updated_at: null,
    ...over,
  }) as S['PublishStatus']

function plan(over: Partial<S['PostDeletionPlan']> = {}): S['PostDeletionPlan'] {
  return {
    post_id: PID,
    title: '지울 글',
    revision: 3,
    trashed: true,
    unsynced: false,
    resume: false,
    drive: { files: 'PRESENT', connection_status: 'CONNECTED', version_count: 2 },
    publications: [],
    counts: { relations: 4, asset_usages: 5, exclusive_assets: 1, reference_links: 3 },
    blockers: [],
    confirm_token: TOKEN,
    expires_at: '2026-12-12T01:10:00Z',
    ...over,
  }
}

const deleteJob = job({ id: J1, kind: 'POST_DELETE', state: 'PENDING', finished_at: null, allowed_actions: ['CANCEL'] })

describe('A09 permanent delete screen', () => {
  it('A09-R06 shows what is removed and kept; submit stays disabled until the exact phrase is typed', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedInApi({ [`POST /posts/${PID}/deletion-plan`]: { body: plan() } }))
    renderApp({ path: `/posts/${PID}/delete` })
    await screen.findByRole('heading', { name: '글 영구 삭제' })
    await screen.findByText(/보존한 버전 2개/)
    expect(screen.getByText(/관계 4개/)).toBeInTheDocument()
    expect(screen.getByText(/이 글만 쓰던 자료 1개/)).toBeInTheDocument()
    expect(screen.getByText(/영구 삭제로는 지워지지 않습니다/)).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: '영구 삭제' })
    expect(submit).toBeDisabled()
    const input = screen.getByLabelText(CONFIRM_LABEL)
    await user.type(input, '영구 삭')
    expect(submit).toBeDisabled()
    await user.type(input, '제')
    expect(submit).toBeEnabled()
    await user.clear(input)
    await user.type(input, '영구삭제')
    expect(submit).toBeDisabled()
  })

  it('A09-R06 plan -> confirm -> 202 POST_DELETE with confirm_token -> goes to the job detail', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: { body: plan() },
        'POST /jobs': { status: 202, body: deleteJob },
        [`GET /jobs/${J1}`]: { body: deleteJob },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await user.type(await screen.findByLabelText(CONFIRM_LABEL), '영구 삭제')
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await waitFor(() => expect(api.count(`GET /jobs/${J1}`)).toBeGreaterThan(0))
    const body = api.last('POST /jobs')?.body as Record<string, unknown>
    expect(body).toMatchObject({ kind: 'POST_DELETE', post_id: PID, revision: 3, confirm_token: TOKEN })
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
    expect(api.count('POST /jobs')).toBe(1)
    expect(await screen.findByText('대기 중')).toBeInTheDocument()
  })

  it('A09-R06 GitHub unpublish is off by default; choosing it sends a separate GITHUB_UNPUBLISH with the removable paths after POST_DELETE', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: { body: plan({ publications: [publication()] }) },
        'POST /jobs': ({ body }) => ({ status: 202, body: (body as { kind: string }).kind === 'POST_DELETE' ? deleteJob : { ...deleteJob, id: J2, kind: 'GITHUB_UNPUBLISH' } }),
        [`GET /jobs/${J1}`]: { body: deleteJob },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    const box = await screen.findByRole('checkbox', { name: /GitHub 발행물도 삭제/ })
    expect(box).not.toBeChecked()
    expect(screen.getByText(/과거 기록\(commit\)에는 내용이 계속 남습니다/)).toBeInTheDocument()
    await user.click(box)
    await user.type(screen.getByLabelText(CONFIRM_LABEL), '영구 삭제')
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await waitFor(() => expect(api.count('POST /jobs')).toBe(2))
    const posts = api.calls.filter((c) => c.method === 'POST' && c.path === '/jobs').map((c) => c.body as Record<string, unknown>)
    expect(posts[0].kind).toBe('POST_DELETE')
    expect(posts[1]).toMatchObject({ kind: 'GITHUB_UNPUBLISH', post_id: PID, destination_id: DEST, approved_paths: ['_posts/2026-12-12-hello.md', 'assets/a.png'] })
    await screen.findByText('대기 중')
  })

  it('A09-R06 an unpublish that cannot be queued does not hide the accepted delete job', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: { body: plan({ publications: [publication()] }) },
        'POST /jobs': ({ body }) =>
          (body as { kind: string }).kind === 'POST_DELETE' ? { status: 202, body: deleteJob } : { status: 409, body: errorBody('DUPLICATE_REQUEST', 'dup') },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await user.click(await screen.findByRole('checkbox', { name: /GitHub 발행물도 삭제/ }))
    await user.type(screen.getByLabelText(CONFIRM_LABEL), '영구 삭제')
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await screen.findByRole('heading', { name: '영구 삭제를 접수했습니다' })
    expect(screen.getByText(/GitHub 발행물 삭제 1건은 접수하지 못했습니다/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '삭제 작업 보기' })).toHaveAttribute('href', `/jobs/${J1}`)
  })

  it('A09-R06 blockers: no token, submit disabled, link to the blocking job', async () => {
    installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: {
          body: plan({ confirm_token: null, expires_at: null, blockers: [{ code: 'PUBLISH_ACTIVE', message: 'x', job_id: J2 }] }),
        },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await screen.findByText('지금은 삭제할 수 없습니다')
    expect(screen.getByText(/GitHub 발행 작업이 진행 중/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /작업 보기/ })).toHaveAttribute('href', `/jobs/${J2}`)
    expect(screen.getByRole('button', { name: '영구 삭제' })).toBeDisabled()
    expect(screen.getByLabelText(CONFIRM_LABEL)).toBeDisabled()
  })

  it('A09-R06 a post that is not in the trash is blocked with a route back to the trash', async () => {
    installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: { body: plan({ trashed: false, confirm_token: null, expires_at: null, blockers: [{ code: 'NOT_TRASHED', message: 'x', job_id: null }] }) },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await screen.findByText(/먼저 글을 휴지통으로 옮겨 주세요/)
    expect(screen.getAllByRole('link', { name: '휴지통으로 이동' }).length).toBeGreaterThan(0)
  })

  it('A09-R06 A09_DELETE_CONFIRM_INVALID (expired token) refetches the plan, clears the input and explains', async () => {
    const user = userEvent.setup()
    let plans = 0
    const api = installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: () => {
          plans += 1
          return { body: plan({ confirm_token: plans === 1 ? TOKEN : 'n'.repeat(43) }) }
        },
        'POST /jobs': { status: 409, body: errorBody('A09_DELETE_CONFIRM_INVALID', 'expired') },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await user.type(await screen.findByLabelText(CONFIRM_LABEL), '영구 삭제')
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await screen.findByText(/삭제 확인 정보가 만료되었거나/)
    await waitFor(() => expect(api.count(`POST /posts/${PID}/deletion-plan`)).toBe(2))
    await waitFor(() => expect(screen.getByLabelText(CONFIRM_LABEL)).toHaveValue(''))
    await user.type(screen.getByLabelText(CONFIRM_LABEL), '영구 삭제')
    api.set('POST /jobs', { status: 202, body: deleteJob })
    api.set(`GET /jobs/${J1}`, { body: deleteJob })
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await waitFor(() => expect(api.last('POST /jobs')?.body).toMatchObject({ confirm_token: 'n'.repeat(43) }))
  })

  it('A09-R06 A09_POST_NOT_TRASHED (restored meanwhile) explains and re-reads the plan', async () => {
    const user = userEvent.setup()
    let plans = 0
    installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: () => {
          plans += 1
          return { body: plans === 1 ? plan() : plan({ trashed: false, confirm_token: null, expires_at: null, blockers: [{ code: 'NOT_TRASHED', message: 'x', job_id: null }] }) }
        },
        'POST /jobs': { status: 409, body: errorBody('A09_POST_NOT_TRASHED', 'not trashed') },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await user.type(await screen.findByLabelText(CONFIRM_LABEL), '영구 삭제')
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await screen.findByText('지금은 삭제할 수 없습니다')
    expect(screen.getAllByText(/휴지통으로 옮겨 주세요/).length).toBeGreaterThan(0)
  })

  it('A09-R06 A09_DELETE_BLOCKED explains and links to the job from details.job_id', async () => {
    const user = userEvent.setup()
    let plans = 0
    installFakeApi(
      loggedInApi({
        [`POST /posts/${PID}/deletion-plan`]: () => {
          plans += 1
          return { body: plans === 1 ? plan() : plan({ confirm_token: null, expires_at: null, blockers: [{ code: 'DELETE_ACTIVE', message: 'x', job_id: J2 }] }) }
        },
        'POST /jobs': { status: 409, body: errorBody('A09_DELETE_BLOCKED', 'blocked', { details: { reason: 'DELETE_ACTIVE', job_id: J2 } }) },
      }),
    )
    renderApp({ path: `/posts/${PID}/delete` })
    await user.type(await screen.findByLabelText(CONFIRM_LABEL), '영구 삭제')
    await user.click(screen.getByRole('button', { name: '영구 삭제' }))
    await screen.findByText(/진행 중인 발행 또는 삭제 작업이 있어/)
    const links = screen.getAllByRole('link', { name: /작업 보기/ })
    expect(links.some((l) => l.getAttribute('href') === `/jobs/${J2}`)).toBe(true)
  })

  it('A09-R06 unsynced content and resume are called out', async () => {
    installFakeApi(loggedInApi({ [`POST /posts/${PID}/deletion-plan`]: { body: plan({ unsynced: true, resume: true }) } }))
    renderApp({ path: `/posts/${PID}/delete` })
    await screen.findByText(/아직 Google Drive에 저장되지 않았습니다/)
    expect(screen.getByText(/이어서 마무리합니다/)).toBeInTheDocument()
  })

  it("A09-R06 someone else's or missing post is a 404 notice with an escape and no delete form", async () => {
    installFakeApi(loggedInApi({ [`POST /posts/${PID}/deletion-plan`]: { status: 404, body: errorBody('NOT_FOUND', 'x') } }))
    renderApp({ path: `/posts/${PID}/delete` })
    await screen.findByText(/글을 찾을 수 없습니다/)
    expect(screen.getByRole('link', { name: '휴지통으로 이동' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '영구 삭제' })).toBeNull()
  })
})

describe('A09-R06 recovery buffer cleanup after permanent delete (19.5)', () => {
  function fakeAdmin() {
    const deleted: Array<[string, string]> = []
    const admin: RecoveryAdmin = {
      count: async () => 0,
      clear: async () => undefined,
      deletePost: async (u, k) => {
        deleted.push([u, k])
      },
    }
    setRecoveryAdminOverride(admin)
    return deleted
  }

  it('A09-R06 a POST_DELETE that reached SUCCESS deletes this user\'s recovery record of that post', async () => {
    const deleted = fakeAdmin()
    installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: job({ kind: 'POST_DELETE', post_id: PID }) } }))
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText(/글과 관련 데이터를 삭제했습니다/)
    await waitFor(() => expect(deleted).toEqual([[account.id, PID]]))
  })

  it('A09-R06 a POST_DELETE that is still running or a different job kind keeps the recovery buffer', async () => {
    const deleted = fakeAdmin()
    installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: job({ kind: 'POST_DELETE', post_id: PID, state: 'RUNNING', finished_at: null, allowed_actions: ['CANCEL'], step: 'drive_trash' }) } }))
    renderApp({ path: `/jobs/${J1}` })
    await screen.findByText('진행 중')
    await new Promise((r) => setTimeout(r, 100))
    expect(deleted).toEqual([])
  })

  it('A09-R06 a finished DRIVE_SYNC does not touch the recovery buffer', async () => {
    const deleted = fakeAdmin()
    installFakeApi(loggedInApi({ [`GET /jobs/${J1}`]: { body: job() } }))
    renderApp({ path: `/jobs/${J1}` })
    await screen.findAllByText('완료')
    await new Promise((r) => setTimeout(r, 100))
    expect(deleted).toEqual([])
  })
})
