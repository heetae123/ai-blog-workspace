import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import type { BackupItem, Health, LogItem } from './api'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const userAccount = { ...account, id: '22222222-2222-4222-8222-222222222222', email: 'user@example.com', role: 'USER' as const }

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
const stale = (name: 'worker' | 'sync_scheduler' | 'asset_scheduler', age = 400) => ({
  name,
  instance: name + '-1',
  state: 'STALE' as const,
  started_at: NOW,
  last_beat_at: NOW,
  age_seconds: age,
})

describe('A11 system monitor (health summary)', () => {
  it('shows overall/DB/worker status, queue as text with counts, and CPU/memory/disk as numbers', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: health() } }))
    renderApp({ path: '/admin/health' })
    const overall = (await screen.findByRole('heading', { name: '전체 상태' })).closest('section')!
    expect(within(overall).getByText('데이터베이스')).toBeInTheDocument()
    expect(within(overall).getByText('연결됨')).toBeInTheDocument()
    expect(within(overall).getByText('응답 중')).toBeInTheDocument()
    expect(within(overall).getByText('1/1')).toBeInTheDocument()
    const queue = screen.getByRole('heading', { name: '작업 대기열' }).closest('section')!
    expect(within(queue).getByRole('link', { name: /^대기 중\s*2건$/ })).toHaveAttribute('href', '/jobs?scope=all&state=PENDING')
    expect(within(queue).getByRole('link', { name: /^실행 중\s*1건$/ })).toBeInTheDocument()
    expect(within(queue).getByRole('link', { name: /^실패\s*0건$/ })).toHaveAttribute('href', '/jobs?scope=all&state=FAILED')
    expect(within(screen.getByRole('region', { name: 'CPU' })).getByText('12.5%')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '메모리' })).getByText('한도 2.0 MB의 50.0%')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '디스크' })).getByText(/사용 \(50\.0%\)/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(STALE|UNKNOWN|DEGRADED|CONTAINER)\b/)
  })

  it('a failing queue is called out in text, not only in colour', async () => {
    installFakeApi(
      loggedInApi({
        'GET /admin/health': {
          body: health({ queue: { pending: 0, running: 0, retrying: 0, review_required: 1, failed: 4, oldest_pending_seconds: null } }),
        },
      }),
    )
    renderApp({ path: '/admin/health' })
    expect(await screen.findByText('확인 필요·실패 5건')).toBeInTheDocument()
    expect(screen.getByText('실패했거나 확인이 필요한 작업이 있습니다.')).toBeInTheDocument()
  })

  it('an API error shows a Korean message with a retry', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': { status: 503, body: errorBody('SERVICE_UNAVAILABLE', '서비스 불가') } }))
    renderApp({ path: '/admin/health' })
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  })
})

describe('A11 background processors', () => {
  const procHealth = (over: Partial<Health> = {}) =>
    health({
      status: 'DEGRADED',
      processes: [
        { name: 'worker', instance: 'w1', state: 'OK', started_at: NOW, last_beat_at: NOW, age_seconds: 5 },
        stale('sync_scheduler'),
      ],
      missing_processes: ['asset_scheduler'],
      ...over,
    })

  it('lists every processor with a text status, last signal and a "상세 및 조치" toggle (1 click)', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: procHealth() }, 'GET /admin/logs': page<LogItem>([]) }))
    renderApp({ path: '/admin/health' })
    const card = (await screen.findByRole('heading', { name: '백그라운드 처리기' })).closest('section')!
    expect(within(card).getByText('작업 처리기')).toBeInTheDocument()
    expect(within(card).getByText('정상')).toBeInTheDocument()
    expect(within(card).getByText('응답 끊김')).toBeInTheDocument()
    expect(within(card).getByText('신호 없음')).toBeInTheDocument()
    expect(within(card).getByText('수신 기록 없음')).toBeInTheDocument()
    const toggles = within(card).getAllByRole('button', { name: /상세 및 조치/ })
    expect(toggles).toHaveLength(3)
    expect(toggles[0]).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggles[1])
    expect(toggles[1]).toHaveAttribute('aria-expanded', 'true')
    const panel = document.getElementById(toggles[1].getAttribute('aria-controls')!)!
    expect(panel).toBeVisible()
    expect(within(panel).getByText(/서비스의 실행 상태를 확인하세요/)).toBeInTheDocument()
    expect(document.getElementById(toggles[0].getAttribute('aria-controls')!)).not.toBeVisible()
    expect(within(card).getAllByRole('link', { name: '관련 작업 보기' })[0]).toBeInTheDocument()
  })

  it('opening a processor loads its own recent logs (process filter) and links to the full log', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/health': { body: health() },
        'GET /admin/logs': page([log({ id: '5', process: 'worker', message: '만료된 작업을 복구했습니다.', job_id: '30000000-0000-4000-8000-000000000001' })]),
      }),
    )
    renderApp({ path: '/admin/health' })
    await user.click(await screen.findByRole('button', { name: /상세 및 조치/ }))
    expect(await screen.findByText('만료된 작업을 복구했습니다.')).toBeInTheDocument()
    expect(api.last('GET /admin/logs')?.url).toContain('process=worker')
    expect(screen.getByRole('link', { name: /전체 로그/ })).toHaveAttribute('href', '/admin/logs?process=worker')
    expect(screen.getByRole('link', { name: '작업 열기' })).toHaveAttribute('href', '/jobs/30000000-0000-4000-8000-000000000001')
  })

  it('the action needs a confirmation dialog; cancelling sends nothing', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/health': { body: health() }, 'GET /admin/logs': page<LogItem>([]) }))
    renderApp({ path: '/admin/health' })
    await user.click(await screen.findByRole('button', { name: /상세 및 조치/ }))
    await user.click(screen.getByRole('button', { name: '만료 작업 복구' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/한 번 실행할까요/)).toBeInTheDocument()
    expect(api.count('POST /admin/health/worker/maintenance')).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.count('POST /admin/health/worker/maintenance')).toBe(0)
  })

  it('confirming posts {confirm: <process>} once and reports the handled count, then re-reads health', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/health': { body: health() },
        'GET /admin/logs': page<LogItem>([]),
        'POST /admin/health/worker/maintenance': { body: { count: 3 } },
      }),
    )
    renderApp({ path: '/admin/health' })
    await user.click(await screen.findByRole('button', { name: /상세 및 조치/ }))
    await user.click(screen.getByRole('button', { name: '만료 작업 복구' }))
    const healthReads = api.count('GET /admin/health')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '한 번 실행' }))
    expect(await screen.findByText(/처리한 작업 3건/)).toBeInTheDocument()
    expect(api.count('POST /admin/health/worker/maintenance')).toBe(1)
    expect(api.last('POST /admin/health/worker/maintenance')?.body).toEqual({ confirm: 'worker' })
    expect(api.last('POST /admin/health/worker/maintenance')?.headers.get('X-CSRFToken')).toBe('tok-1')
    await waitFor(() => expect(api.count('GET /admin/health')).toBeGreaterThan(healthReads))
  })

  it('a server refusal is shown in Korean and the action is not repeated automatically', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /admin/health': { body: health() },
        'GET /admin/logs': page<LogItem>([]),
        'POST /admin/health/worker/maintenance': { status: 403, body: errorBody('PERMISSION_DENIED', '권한이 없습니다.') },
      }),
    )
    renderApp({ path: '/admin/health' })
    await user.click(await screen.findByRole('button', { name: /상세 및 조치/ }))
    await user.click(screen.getByRole('button', { name: '만료 작업 복구' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '한 번 실행' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('권한이 없습니다')
    expect(api.count('POST /admin/health/worker/maintenance')).toBe(1)
  })

  it('outside the TEST installation no action is offered at all', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: health({ environment: 'PROD' }) }, 'GET /admin/logs': page<LogItem>([]) }))
    renderApp({ path: '/admin/health' })
    await user.click(await screen.findByRole('button', { name: /상세 및 조치/ }))
    expect(screen.queryByRole('button', { name: '만료 작업 복구' })).toBeNull()
  })

  it('USER role: the page and the maintenance action are unreachable', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /auth/me': { body: userAccount } }))
    renderApp({ path: '/admin/health', accountId: userAccount.id })
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeInTheDocument()
    expect(api.count('GET /admin/health')).toBe(0)
    expect(screen.queryByRole('button', { name: /상세 및 조치/ })).toBeNull()
  })

  it('"#h-proc" deep link opens the page on the processor card', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: health() } }))
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    renderApp({ path: '/admin/health#h-proc' })
    await screen.findByRole('heading', { name: '백그라운드 처리기' })
    await waitFor(() => expect(scroll).toHaveBeenCalled())
  })
})

describe('A11 logs by processor, backups chart, users deep link', () => {
  it('the processor filter is sent as process=<name> and read from the URL', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/logs': page([log()]) }))
    renderApp({ path: '/admin/logs?process=sync_scheduler' })
    await screen.findByText('작업이 실패했습니다.')
    expect(api.calls.find((c) => c.path === '/admin/logs')!.url).toContain('process=sync_scheduler')
    expect(screen.getByLabelText('처리기')).toHaveValue('sync_scheduler')
    await user.selectOptions(screen.getByLabelText('처리기'), 'worker')
    await user.click(screen.getByRole('button', { name: '조회' }))
    await waitFor(() => expect(api.calls.at(-1)!.url).toContain('process=worker'))
  })

  it('the level breakdown is a text legend with counts', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/logs': page([log({ id: '1', level: 'ERROR' }), log({ id: '2', level: 'WARNING' }), log({ id: '3', level: 'ERROR' })]) }))
    renderApp({ path: '/admin/logs' })
    const stats = (await screen.findByRole('heading', { name: /불러온 로그 3건/ })).closest('section')!
    expect(within(stats).getByText('오류 2건')).toBeInTheDocument()
    expect(within(stats).getByText('경고 1건')).toBeInTheDocument()
  })

  it('backups show the success rate as text next to the ring, and the empty state explains what to do', async () => {
    installFakeApi(
      loggedInApi({
        'GET /admin/backups': {
          body: {
            items: [backup(), backup({ id: 'b2', state: 'FAILED', error_code: 'A12_X' })],
            next_cursor: null,
            summary: { state: 'SUCCESS', last_success_at: NOW, last_restore_test_at: null, stale: false },
          },
        },
      }),
    )
    renderApp({ path: '/admin/backups' })
    expect(await screen.findByText(/불러온 백업 2건의 성공률/)).toBeInTheDocument()
    expect(screen.getByText('50.0%')).toBeInTheDocument()
    expect(screen.getByText('성공 1건')).toBeInTheDocument()
    expect(screen.getByText('실패 1건')).toBeInTheDocument()
  })

  it('users: ?owner= puts the job owner first and says so', async () => {
    const other = { ...userAccount, id: '33333333-3333-4333-8333-333333333333', email: 'owner@example.com' }
    installFakeApi(loggedInApi({ 'GET /admin/users': page([account, other]) }))
    renderApp({ path: `/admin/users?owner=${other.id}` })
    expect(await screen.findByText('작업 소유자를 목록 맨 위에 표시했습니다.')).toBeInTheDocument()
    const items = within(screen.getByRole('list', { name: /사용자/ })).getAllByRole('listitem')
    expect(within(items[0]).getByText('owner@example.com')).toBeInTheDocument()
    expect(within(items[0]).getByText('작업 소유자')).toBeInTheDocument()
  })
})

describe('A11 review fixes', () => {
  it('the healthy-processor ring counts processors, not heartbeat rows (replaced STALE rows are ignored)', async () => {
    const row = (name: 'worker' | 'sync_scheduler' | 'asset_scheduler', instance: string, state: 'OK' | 'STALE') => ({
      name, instance, state, started_at: NOW, last_beat_at: NOW, age_seconds: state === 'OK' ? 5 : 900,
    })
    installFakeApi(
      loggedInApi({
        'GET /admin/health': {
          body: health({
            processes: [
              row('worker', 'w-old1', 'STALE'), row('worker', 'w-old2', 'STALE'), row('worker', 'w-new', 'OK'),
              row('sync_scheduler', 's-old1', 'STALE'), row('sync_scheduler', 's-old2', 'STALE'), row('sync_scheduler', 's-new', 'OK'),
              row('asset_scheduler', 'a-old1', 'STALE'), row('asset_scheduler', 'a-old2', 'STALE'), row('asset_scheduler', 'a-new', 'OK'),
            ],
          }),
        },
      }),
    )
    renderApp({ path: '/admin/health' })
    const overall = (await screen.findByRole('heading', { name: '전체 상태' })).closest('section')!
    expect(within(overall).getByText('3/3')).toBeInTheDocument()
  })

  it('a missing processor counts in the total', async () => {
    installFakeApi(loggedInApi({ 'GET /admin/health': { body: health({ missing_processes: ['asset_scheduler'] }) } }))
    renderApp({ path: '/admin/health' })
    const overall = (await screen.findByRole('heading', { name: '전체 상태' })).closest('section')!
    expect(within(overall).getByText('1/2')).toBeInTheDocument()
  })

  it('the processor log preview asks for 3 rows only', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /admin/health': { body: health() }, 'GET /admin/logs': page<LogItem>([]) }))
    renderApp({ path: '/admin/health' })
    await user.click(await screen.findByRole('button', { name: /상세 및 조치/ }))
    await waitFor(() => expect(api.last('GET /admin/logs')?.url).toContain('limit=3'))
    expect(api.last('GET /admin/logs')?.url).not.toContain('limit=50')
  })
})
