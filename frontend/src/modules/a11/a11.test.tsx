import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import type { BackupItem, Health, LogItem, NotificationItem } from './api'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const userAccount = { ...account, id: '22222222-2222-4222-8222-222222222222', email: 'user@example.com', role: 'USER' as const }
const forbidden = { status: 403, body: errorBody('PERMISSION_DENIED', '권한이 없습니다.') }

const NOW = '2026-12-12T01:00:00Z'
function health(over: Partial<Health> = {}): Health {
  return {
    status: 'OK',
    environment: 'TEST',
    version: '1.0.0',
    db: 'OK',
    db_latency_ms: 3,
    worker: 'OK',
    processes: [{ name: 'worker', instance: 'w1', state: 'OK', started_at: NOW, last_beat_at: NOW, age_seconds: 5 }],
    missing_processes: [],
    queue: { pending: 2, running: 1, retrying: 0, review_required: 0, failed: 0, oldest_pending_seconds: 30 },
    connections: [],
    scope: 'CONTAINER',
    cpu_pct: 12.5,
    memory_bytes: 1048576,
    memory_limit_bytes: 2097152,
    disk_total_bytes: 1000000000,
    disk_free_bytes: 500000000,
    data_dir_bytes: 2048,
    backup: { state: 'SUCCESS', last_success_at: NOW, last_restore_test_at: null, stale: false },
    log_sink: { mode: 'thread', dropped: 0 },
    checked_at: NOW,
    ...over,
  }
}
function log(over: Partial<LogItem> = {}): LogItem {
  return {
    id: '1',
    kind: 'EVENT',
    timestamp: NOW,
    level: 'ERROR',
    module: 'a09',
    process: 'worker',
    action: 'job.failed',
    message: '작업이 실패했습니다.',
    trace_id: 'trace-abc',
    job_id: null,
    post_id: null,
    actor_id: null,
    error_code: 'A09_X',
    duration_ms: null,
    retry_count: null,
    status: null,
    details: null,
    ...over,
  }
}
function note(over: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 'n1',
    kind: 'JOB_FAILED',
    title: 'GitHub 발행 실패',
    message: '발행하지 못했습니다.',
    read: false,
    read_at: null,
    created_at: NOW,
    severity: 'ERROR',
    target: '/jobs/abc',
    ...over,
  }
}
function backup(over: Partial<BackupItem> = {}): BackupItem {
  return {
    id: 'b1',
    environment: 'TEST',
    state: 'SUCCESS',
    started_at: NOW,
    finished_at: NOW,
    app_version: '1.0.0',
    git_commit: null,
    db_dump_bytes: 1024,
    data_archive_bytes: 2048,
    data_file_count: 3,
    encrypted: true,
    location_label: 'external-disk-1',
    error_code: null,
    restore_test: { state: 'NOT_TESTED', tested_at: null, target_environment: null },
    recorded_at: NOW,
    ...over,
  }
}
const page = <T,>(items: T[], next: string | null = null) => ({ body: { items, next_cursor: next } })

describe('A11-R01 role visibility', () => {
  it('A11-R01 ADMIN sees all admin menus and the notification menu', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: health() } }))
    renderApp({ path: '/admin/health' })
    await screen.findByRole('heading', { name: '시스템 상태' })
    for (const name of ['시스템 로그', '시스템 상태', '사용자 관리', '백업 기록', '알림']) {
      expect(screen.getAllByRole('link', { name: new RegExp(name) }).length).toBeGreaterThan(0)
    }
  })

  it('A11-R01 USER has no admin menus and a direct URL shows the no-permission state with a way back', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /auth/me': { body: userAccount } }))
    renderApp({ path: '/admin/users', accountId: userAccount.id })
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '홈으로 이동' })).toHaveAttribute('href', '/')
    expect(screen.queryByRole('link', { name: '사용자 관리' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '시스템 로그' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /알림/ }).length).toBeGreaterThan(0)
    expect(api.count('GET /admin/users')).toBe(0)
  })

  it('A11-R01 a 403 from the server on health shows the permission message with a way home and no retry', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': forbidden }))
    renderApp({ path: '/admin/health' })
    expect(await screen.findByText(/볼 권한이 없습니다/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '홈으로 이동' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
  })
})

describe('A11-R03 health', () => {
  it('A11-R03 OK: overall status, process state, queue, link to all jobs, no raw codes', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: health() } }))
    renderApp({ path: '/admin/health' })
    const overall = (await screen.findByRole('heading', { name: '전체 상태' })).closest('section')!
    expect(within(overall).getByText('정상')).toBeInTheDocument()
    expect(screen.getByText('작업 처리기')).toBeInTheDocument()
    expect(screen.getByText('컨테이너 기준', { exact: false })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '전체 작업 보기' })).toHaveAttribute('href', '/jobs?scope=all')
    expect(screen.queryByText('OK')).not.toBeInTheDocument()
    expect(screen.queryByText('DEGRADED')).not.toBeInTheDocument()
  })

  it('A11-R03 STALE and missing processes are shown with text and degrade the overall status', async () => {
    installFakeApi(
      loggedInApi({
        'GET /admin/health': {
          body: health({
            status: 'DEGRADED',
            worker: 'FAILED',
            processes: [{ name: 'worker', instance: 'w1', state: 'STALE', started_at: NOW, last_beat_at: NOW, age_seconds: 400 }],
            missing_processes: ['sync_scheduler'],
            queue: { pending: 0, running: 0, retrying: 0, review_required: 2, failed: 3, oldest_pending_seconds: null },
          }),
        },
      }),
    )
    renderApp({ path: '/admin/health' })
    expect(await screen.findByText('주의 필요')).toBeInTheDocument()
    expect(screen.getByText('응답 끊김')).toBeInTheDocument()
    expect(screen.getByText('신호 없음')).toBeInTheDocument()
    expect(screen.getByText('동기화 스케줄러')).toBeInTheDocument()
    expect(screen.getByText('응답이 끊긴 처리기가 있습니다.')).toBeInTheDocument()
    expect(screen.getByText('실패했거나 확인이 필요한 작업이 있습니다.')).toBeInTheDocument()
    expect(screen.getByText(/대기 중인 작업 없음/)).toBeInTheDocument()
  })

  it('A11-R03 DB failure and unmeasured values show 측정 불가, never 0', async () => {
    installFakeApi(
      loggedInApi({
        'GET /admin/health': {
          body: health({
            status: 'FAILED',
            db: 'FAILED',
            db_latency_ms: null,
            worker: 'UNKNOWN',
            processes: [],
            cpu_pct: null,
            memory_bytes: null,
            memory_limit_bytes: null,
            disk_total_bytes: null,
            disk_free_bytes: null,
            data_dir_bytes: null,
            scope: 'APP',
          }),
        },
      }),
    )
    renderApp({ path: '/admin/health' })
    expect(await screen.findByText('장애')).toBeInTheDocument()
    expect(screen.getByText('연결 실패')).toBeInTheDocument()
    expect(screen.getAllByText('측정 불가').length).toBeGreaterThanOrEqual(5)
    expect(screen.queryByText('0.0%')).not.toBeInTheDocument()
    expect(screen.getByText('데이터베이스에 연결하지 못했습니다.')).toBeInTheDocument()
  })

  it('A11-R03 refresh button reloads, and a failure shows a retry', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/health': { status: 503, body: errorBody('SERVICE_UNAVAILABLE', '서비스 불가') } }))
    renderApp({ path: '/admin/health' })
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    api.set('GET /admin/health', { body: health() })
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('heading', { name: '전체 상태' })).toBeInTheDocument()
    const before = api.count('GET /admin/health')
    await user.click(screen.getByRole('button', { name: '새로고침' }))
    await waitFor(() => expect(api.count('GET /admin/health')).toBe(before + 1))
  })
})

describe('A11-R02 logs', () => {
  it('A11-R02 lists logs with Korean labels, wraps and collapses a long message, formats details', async () => {
    const user = userEvent.setup()
    const long = '긴메시지'.repeat(80)
    installFakeApi(
      loggedInApi({
        'GET /admin/logs': page([log({ message: long, details: { exc_type: 'ValueError', changes: { role: { from: 'USER', to: 'ADMIN' } } } as unknown as LogItem['details'] })]),
      }),
    )
    renderApp({ path: '/admin/logs' })
    const msg = await screen.findByText(long)
    expect(msg).toHaveClass('a11-message-clamped')
    expect(screen.getByText('오류')).toBeInTheDocument()
    expect(screen.queryByText('ERROR')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '자세히 보기' }))
    expect(msg).not.toHaveClass('a11-message-clamped')
    expect(screen.getByText('exc_type')).toBeInTheDocument()
    expect(screen.getByText('ValueError')).toBeInTheDocument()
    expect(screen.getByText('changes.role.to')).toBeInTheDocument()
    expect(screen.queryByText(/\{"exc_type"/)).not.toBeInTheDocument()
  })

  it('E2E-D4 job log details show Korean labels instead of raw kind/state codes', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /admin/logs': page([
          log({ message: 'Drive 저장 작업: 실패', details: { kind: 'DRIVE_SYNC', state: 'FAILED', attempt: 2, review_reason: 'EXTERNAL_MODIFIED' } as unknown as LogItem['details'] }),
        ]),
      }),
    )
    renderApp({ path: '/admin/logs' })
    await screen.findByText('Drive 저장 작업: 실패')
    await user.click(screen.getByRole('button', { name: '자세히 보기' }))
    expect(screen.getByText('작업 종류')).toBeInTheDocument()
    expect(screen.getByText('Drive 저장')).toBeInTheDocument()
    expect(screen.getByText('실패')).toBeInTheDocument()
    expect(screen.getByText('외부에서 내용이 바뀜')).toBeInTheDocument()
    expect(screen.queryByText('DRIVE_SYNC')).not.toBeInTheDocument()
    expect(screen.queryByText('FAILED')).not.toBeInTheDocument()
  })

  it('A11-R02 filters are sent to the API (level, module, trace id, error code, KST range) and clearing resets', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/logs': page([log()]) }))
    renderApp({ path: '/admin/logs' })
    await screen.findByText('작업이 실패했습니다.')
    await user.selectOptions(screen.getByLabelText('수준 (이 이상)'), 'WARNING')
    await user.type(screen.getByLabelText('모듈'), 'a09')
    await user.type(screen.getByLabelText('추적 ID'), 'trace-abc')
    await user.type(screen.getByLabelText('오류 코드'), 'A09_X')
    await user.type(screen.getByLabelText('시작 시각 (한국 시간)'), '2026-12-01T09:00')
    await user.click(screen.getByRole('button', { name: '조회' }))
    await waitFor(() => expect(api.calls.at(-1)!.url).toContain('level=WARNING'))
    const url = api.calls.at(-1)!.url
    expect(url).toContain('module=a09')
    expect(url).toContain('trace_id=trace-abc')
    expect(url).toContain('error_code=A09_X')
    expect(decodeURIComponent(url)).toContain('from=2026-12-01T09:00:00+09:00')
    await user.click(screen.getByRole('button', { name: '조건 지우기' }))
    await waitFor(() => expect(api.calls.at(-1)!.url).not.toContain('level='))
  })

  it('A11-R02 level link from health and clicking a trace id filters by it', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/logs': page([log()]) }))
    renderApp({ path: '/admin/logs?level=ERROR' })
    await screen.findByText('작업이 실패했습니다.')
    expect(api.calls.find((c) => c.path === '/admin/logs')!.url).toContain('level=ERROR')
    await user.click(screen.getByRole('button', { name: '자세히 보기' }))
    await user.click(screen.getByRole('button', { name: 'trace-abc' }))
    await waitFor(() => expect(api.calls.at(-1)!.url).toContain('trace_id=trace-abc'))
    expect(api.calls.at(-1)!.url).not.toContain('level=')
  })

  it('A11-R02 cursor paging appends the next page with the cursor', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/logs': ({ url }) =>
          url.includes('cursor=c2') ? page([log({ id: '2', message: '두 번째' })]).body && { body: { items: [log({ id: '2', message: '두 번째' })], next_cursor: null } } : { body: { items: [log({ message: '첫 번째' })], next_cursor: 'c2' } },
      }),
    )
    renderApp({ path: '/admin/logs' })
    await screen.findByText('첫 번째')
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    expect(await screen.findByText('두 번째')).toBeInTheDocument()
    expect(screen.getByText('첫 번째')).toBeInTheDocument()
    expect(api.calls.at(-1)!.url).toContain('cursor=c2')
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument()
  })

  it('A11-R02 a 422 shows a restart message and restart works', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/logs': { status: 422, body: errorBody('VALIDATION_FAILED', '검증 실패') } }))
    renderApp({ path: '/admin/logs' })
    expect(await screen.findByText(/이어 보기 위치가 올바르지 않습니다/)).toBeInTheDocument()
    api.set('GET /admin/logs', page([log({ message: '복구됨' })]))
    await user.click(screen.getByRole('button', { name: '처음부터 다시 조회' }))
    expect(await screen.findByText('복구됨')).toBeInTheDocument()
  })

  it('A11-R02 empty result shows an empty state', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/logs': page([]) }))
    renderApp({ path: '/admin/logs' })
    expect(await screen.findByText('조건에 맞는 로그가 없습니다.')).toBeInTheDocument()
  })

  it('A11-R02 job id links to the job and 403 shows the permission message', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/logs': page([log({ job_id: 'job-1' })]) }))
    const { unmount } = renderApp({ path: '/admin/logs' })
    await userEvent.setup().click(await screen.findByRole('button', { name: '자세히 보기' }))
    expect(screen.getByRole('link', { name: '작업 열기' })).toHaveAttribute('href', '/jobs/job-1')
    unmount()
    installFakeApi(loggedInApi({ 'GET /admin/logs': forbidden }))
    renderApp({ path: '/admin/logs' })
    expect(await screen.findByText(/볼 권한이 없습니다/)).toBeInTheDocument()
  })
})

describe('A11-R02 logs: event labels and default view', () => {
  const routine = (id: string) => log({ id, level: 'INFO', action: 'http_request', message: 'http_request', status: 200, error_code: null })

  it('A11-R02 developer event names read as Korean labels with the raw name as small secondary text', async () => {
    installFakeApi(
      loggedInApi({
        'GET /admin/logs': page([
          log({ id: 'a', level: 'INFO', action: 'job_claimed', message: 'job_claimed', error_code: null }),
          log({ id: 'b', level: 'INFO', action: 'job_success', message: 'job_success', error_code: null }),
          log({ id: 'c', level: 'INFO', action: 'convert_convert', message: 'converter_call op=convert ok=True', error_code: null }),
          log({ id: 'd', level: 'WARNING', action: 'heartbeat_failed', message: 'heartbeat_failed', error_code: null }),
          log({ id: 'e', level: 'ERROR', action: 'job.failed', message: 'Drive 저장 작업: 실패' }),
        ]),
      }),
    )
    renderApp({ path: '/admin/logs' })
    expect(await screen.findByText('작업 시작')).toBeInTheDocument()
    expect(screen.getByText('작업 완료')).toBeInTheDocument()
    expect(screen.getByText('변환기 호출')).toBeInTheDocument()
    expect(screen.getByText('생존 신호 기록 실패')).toBeInTheDocument()
    expect(screen.getAllByText('job_claimed')).toHaveLength(1)
    expect(screen.getByText('convert_convert · converter_call op=convert ok=True')).toBeInTheDocument()
    // A message that is already human text stays as it is.
    expect(screen.getByText('Drive 저장 작업: 실패')).toBeInTheDocument()
  })

  it('A11-R02 routine http_request records are hidden by default and shown when "요청 기록 숨기기" is off', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/logs': page([routine('r1'), routine('r2'), log({ id: 'x', message: '서버 오류가 났습니다.' })]),
      }),
    )
    renderApp({ path: '/admin/logs' })
    await screen.findByText('서버 오류가 났습니다.')
    expect(screen.queryByText('HTTP 요청')).not.toBeInTheDocument()
    expect(screen.getByText('요청 기록 2건을 숨겼습니다.', { exact: false })).toBeInTheDocument()
    const box = screen.getByLabelText('요청 기록 숨기기')
    expect(box).toBeChecked()
    await user.click(box)
    await user.click(screen.getByRole('button', { name: '조회' }))
    expect(await screen.findAllByText('HTTP 요청')).toHaveLength(2)
    expect(api.calls.at(-1)!.url).not.toContain('requests')
  })

  it('A11-R02 an http_request error (WARNING+) stays visible, and URL query filters still work with the default', async () => {
    const api = installFakeApi(
      loggedInApi({ 'GET /admin/logs': page([log({ id: 'e1', level: 'ERROR', action: 'http_request', message: 'http_request', status: 500 })]) }),
    )
    renderApp({ path: '/admin/logs?level=WARNING&module=a09' })
    expect(await screen.findByText('HTTP 요청')).toBeInTheDocument()
    const url = api.calls.find((c) => c.path === '/admin/logs')!.url
    expect(url).toContain('level=WARNING')
    expect(url).toContain('module=a09')
  })
})

describe('A11-R01 users', () => {
  const other = { ...account, id: '33333333-3333-4333-8333-333333333333', email: 'other@example.com', role: 'USER' as const }
  const list = () => page([account, other])

  it('A11-R01 lists users with Korean labels, hides self deactivation', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/users': list() }))
    renderApp({ path: '/admin/users' })
    await screen.findByText('other@example.com')
    expect(screen.getByRole('button', { name: 'other@example.com 비활성화' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'me@example.com 비활성화' })).not.toBeInTheDocument()
    expect(screen.queryByText('ADMIN')).not.toBeInTheDocument()
    expect(screen.getByText('(나)')).toBeInTheDocument()
  })

  it('A11-R01 role change needs confirmation then sends PATCH and refreshes', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/users': list(),
        'PATCH /admin/users/33333333-3333-4333-8333-333333333333': { body: { ...other, role: 'ADMIN' } },
      }),
    )
    renderApp({ path: '/admin/users' })
    await user.click(await screen.findByRole('button', { name: 'other@example.com 관리자로 변경' }))
    expect(screen.getByRole('dialog', { name: '관리자 권한 부여' })).toBeInTheDocument()
    expect(api.count('PATCH /admin/users/33333333-3333-4333-8333-333333333333')).toBe(0)
    await user.click(screen.getByRole('button', { name: '관리자로 변경' }))
    expect(await screen.findByText('변경했습니다.')).toBeInTheDocument()
    expect(api.last('PATCH /admin/users/33333333-3333-4333-8333-333333333333')?.body).toEqual({ role: 'ADMIN' })
    expect(api.count('GET /admin/users')).toBe(2)
  })

  it('A11-R01 cancel in the confirmation sends nothing', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/users': list() }))
    renderApp({ path: '/admin/users' })
    await user.click(await screen.findByRole('button', { name: 'other@example.com 비활성화' }))
    await user.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false)
  })

  it('A11-R01 A10_LAST_ADMIN conflict shows the Korean message', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /admin/users': page([account, { ...other, role: 'ADMIN' as const }]),
        'PATCH /admin/users/33333333-3333-4333-8333-333333333333': { status: 409, body: errorBody('A10_LAST_ADMIN', '서버 문구') },
      }),
    )
    renderApp({ path: '/admin/users' })
    await user.click(await screen.findByRole('button', { name: 'other@example.com 비활성화' }))
    await user.click(screen.getByRole('button', { name: '비활성화' }))
    expect(await screen.findByText('마지막 관리자 계정은 변경할 수 없습니다.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('A11-R01 another 409 shows the server message as is', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /admin/users': list(),
        'PATCH /admin/users/33333333-3333-4333-8333-333333333333': { status: 409, body: errorBody('SOME_CONFLICT', '다른 관리자가 먼저 바꿨습니다.') },
      }),
    )
    renderApp({ path: '/admin/users' })
    await user.click(await screen.findByRole('button', { name: 'other@example.com 비활성화' }))
    await user.click(screen.getByRole('button', { name: '비활성화' }))
    expect(await screen.findByText('다른 관리자가 먼저 바꿨습니다.')).toBeInTheDocument()
  })

  it('A11-R01 inactive user can be re-activated', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/users': page([account, { ...other, active: false }]),
        'PATCH /admin/users/33333333-3333-4333-8333-333333333333': { body: other },
      }),
    )
    renderApp({ path: '/admin/users' })
    expect(await screen.findByText('비활성')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'other@example.com 활성화' }))
    await user.click(screen.getByRole('button', { name: '활성화' }))
    await waitFor(() => expect(api.last('PATCH /admin/users/33333333-3333-4333-8333-333333333333')?.body).toEqual({ active: true }))
  })

  it('A11-R01 403 on the list shows the permission message', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/users': forbidden }))
    renderApp({ path: '/admin/users' })
    expect(await screen.findByText(/볼 권한이 없습니다/)).toBeInTheDocument()
  })
})

describe('A11-R04 backups', () => {
  const summary = { state: 'SUCCESS', last_success_at: NOW, last_attempt_at: NOW, last_restore_test_at: null, stale: false, stale_after_hours: 36 }

  it('A11-R04 shows summary, items, and 복원 시험 안 함', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/backups': { body: { items: [backup()], next_cursor: null, summary } } }))
    renderApp({ path: '/admin/backups' })
    expect(await screen.findByText('최근 백업 성공')).toBeInTheDocument()
    expect(screen.getAllByText('복원 시험 안 함').length).toBeGreaterThan(0)
    expect(screen.getByText('external-disk-1')).toBeInTheDocument()
    expect(screen.queryByText('오래됨')).not.toBeInTheDocument()
    expect(screen.getByText(/PC가 꺼져 있던 동안/)).toBeInTheDocument()
  })

  it('A11-R04 stale summary is flagged with text', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/backups': { body: { items: [backup()], next_cursor: null, summary: { ...summary, stale: true } } } }))
    renderApp({ path: '/admin/backups' })
    expect(await screen.findByText('오래됨')).toBeInTheDocument()
    expect(screen.getByText(/36시간보다 오래되었습니다/)).toBeInTheDocument()
  })

  it('A11-R04 failed run shows the failed step in Korean, empty state distinguishes no records', async () => {
    installFakeApi(
      loggedInApi({
        'GET /admin/backups': { body: { items: [backup({ state: 'FAILED', error_code: 'PG_DUMP_FAILED' })], next_cursor: null, summary: { ...summary, state: 'FAILED' } } },
      }),
    )
    const { unmount } = renderApp({ path: '/admin/backups' })
    expect(await screen.findByText('최근 백업 실패')).toBeInTheDocument()
    expect(screen.getByText(/DB 덤프 단계/)).toBeInTheDocument()
    unmount()
    installFakeApi(
      loggedInApi({
        'GET /admin/backups': { body: { items: [], next_cursor: null, summary: { ...summary, state: 'UNKNOWN', last_success_at: null, last_attempt_at: null, stale: null } } },
      }),
    )
    renderApp({ path: '/admin/backups' })
    expect(await screen.findByText('백업을 한 번도 기록하지 않았습니다.')).toBeInTheDocument()
    expect(screen.getAllByText('기록 없음').length).toBeGreaterThan(0)
  })

  it('A11-R04 error shows retry and 403 is a permission message', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/backups': { status: 500, body: errorBody('INTERNAL_ERROR', '오류') } }))
    const { unmount } = renderApp({ path: '/admin/backups' })
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    unmount()
    installFakeApi(loggedInApi({ 'GET /admin/backups': forbidden }))
    renderApp({ path: '/admin/backups' })
    expect(await screen.findByText(/볼 권한이 없습니다/)).toBeInTheDocument()
  })
})

describe('A11-R04 notifications', () => {
  it('A11-R04 lists notifications with unread count, marks one read, and links to the target', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /notifications': { body: { items: [note(), note({ id: 'n2', title: '백업 실패', read: true, read_at: NOW, target: null, kind: 'BACKUP' })], next_cursor: null, unread_count: 1 } },
        'POST /notifications/n1/read': { status: 204 },
      }),
    )
    renderApp({ path: '/notifications' })
    expect(await screen.findByText('GitHub 발행 실패')).toBeInTheDocument()
    expect(screen.getByText('읽지 않은 알림 1개')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '열기, GitHub 발행 실패' })).toHaveAttribute('href', '/jobs/abc')
    expect(screen.queryByText('JOB_FAILED')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'GitHub 발행 실패 읽음으로 표시' }))
    await waitFor(() => expect(api.count('POST /notifications/n1/read')).toBe(1))
    expect(api.last('POST /notifications/n1/read')?.headers.get('X-CSRFToken')).toBe('tok-1')
  })

  it('A11-R04 read-all sends the request and refreshes the list', async () => {
    const user = userEvent.setup()
    let unread = 2
    const api = installFakeApi(
      loggedInApi({
        'GET /notifications': () => ({ body: { items: [note({ read: unread === 0 })], next_cursor: null, unread_count: unread } }),
        'POST /notifications/read-all': () => {
          unread = 0
          return { status: 204 }
        },
      }),
    )
    renderApp({ path: '/notifications' })
    await user.click(await screen.findByRole('button', { name: '모두 읽음으로 표시' }))
    await waitFor(() => expect(api.count('POST /notifications/read-all')).toBe(1))
    expect(await screen.findByText('읽지 않은 알림이 없습니다.', { selector: 'p.page-lead' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '모두 읽음으로 표시' })).toBeDisabled()
  })

  it('A11-R04 the unread badge shows in the menu and header from unread_count', async () => {
    installFakeApi(loggedInApi({ 'GET /notifications': { body: { items: [], next_cursor: null, unread_count: 4 } } }))
    renderApp({ path: '/notifications' })
    expect((await screen.findAllByLabelText(/읽지 않은 알림 4개/)).length).toBeGreaterThan(0)
  })

  it('A11-R04 unread-only filter requests unread=true', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /notifications': { body: { items: [], next_cursor: null, unread_count: 0 } } }))
    renderApp({ path: '/notifications' })
    await user.click(await screen.findByRole('button', { name: '읽지 않음' }))
    await waitFor(() => expect(api.calls.at(-1)!.url).toContain('unread=true'))
    expect(await screen.findByText('읽지 않은 알림이 없습니다.', { selector: 'p.state-title' })).toBeInTheDocument()
  })

  it('A11-R04 empty state, and USER can open notifications', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/me': { body: userAccount }, 'GET /notifications': { body: { items: [], next_cursor: null, unread_count: 0 } } }))
    renderApp({ path: '/notifications' })
    expect(await screen.findByText('알림이 없습니다.')).toBeInTheDocument()
  })

  it('A11-R04 load error shows retry, an unsafe target gets no link, and a failed mark shows an error', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /notifications': { status: 500, body: errorBody('INTERNAL_ERROR', '오류') } }))
    renderApp({ path: '/notifications' })
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    api.set('GET /notifications', { body: { items: [note({ target: 'https://evil.example/x' })], next_cursor: null, unread_count: 1 } })
    api.set('POST /notifications/n1/read', { status: 404, body: errorBody('NOT_FOUND', '없음') })
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await screen.findByText('GitHub 발행 실패')
    expect(screen.queryByRole('link', { name: /^열기/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'GitHub 발행 실패 읽음으로 표시' }))
    expect(await screen.findByText('요청한 대상을 찾을 수 없습니다.')).toBeInTheDocument()
  })
})
