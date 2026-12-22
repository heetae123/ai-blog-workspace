import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi, loggedInApi, renderApp, type Handler } from '../../test/harness'
import type { BackupItem, Health } from './api'
import { addSample, backupBytes, MAX_SAMPLES, niceMax, niceMaxBytes, processRows, segments, type Sample } from './healthScale'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const NOW = '2026-12-12T01:00:00Z'
const MB = 1024 ** 2

function proc(over: Partial<Health['processes'][number]> = {}): Health['processes'][number] {
  return { name: 'worker', instance: 'w1', state: 'OK', started_at: NOW, last_beat_at: NOW, age_seconds: 5, ...over }
}
function health(over: Partial<Health> = {}): Health {
  return {
    status: 'OK',
    environment: 'TEST',
    version: '1.0.0',
    db: 'OK',
    db_latency_ms: 3,
    worker: 'OK',
    processes: [proc()],
    missing_processes: [],
    queue: { pending: 2, running: 1, retrying: 0, review_required: 0, failed: 0, oldest_pending_seconds: 30 },
    connections: [],
    scope: 'CONTAINER',
    cpu_pct: 12.5,
    memory_bytes: 400 * MB,
    memory_limit_bytes: 2048 * MB,
    disk_total_bytes: 1000 * MB,
    disk_free_bytes: 250 * MB,
    data_dir_bytes: 2048,
    backup: { state: 'SUCCESS', last_success_at: NOW, last_restore_test_at: null, stale: false },
    log_sink: { mode: 'thread', dropped: 0 },
    checked_at: NOW,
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
    db_dump_bytes: 10 * MB,
    data_archive_bytes: 20 * MB,
    data_file_count: 3,
    encrypted: true,
    location_label: 'external-disk-1',
    error_code: null,
    restore_test: { state: 'NOT_TESTED', tested_at: null, target_environment: null },
    recorded_at: NOW,
    ...over,
  }
}
function open(h: Handler, backups: BackupItem[] | null = []) {
  const api = installFakeApi(
    loggedInApi({ 'GET /admin/health': h, ...(backups && { 'GET /admin/backups': { body: { items: backups, next_cursor: null } } }) }),
  )
  renderApp({ path: '/admin/health' })
  return api
}

describe('A11-R03 health chart data', () => {
  it('an unmeasured value or a long gap breaks the line instead of being bridged or drawn as 0', () => {
    const runs = segments([
      { t: 0, v: 1 },
      { t: 30_000, v: 2 },
      { t: 60_000, v: null },
      { t: 90_000, v: 3 },
      { t: 400_000, v: 4 },
    ])
    expect(runs.map((r) => r.map((p) => p.v))).toEqual([[1, 2], [3], [4]])
  })

  it('keeps one sample per reading, null stays null, and at most one hour', () => {
    let list: Sample[] = addSample([], health({ cpu_pct: null }), 1000)
    expect(list[0]).toEqual({ t: 1000, cpu: null, memory: 400 * MB, db: 3 })
    expect(addSample(list, health(), 1000)).toBe(list)
    for (let i = 2; i < 200; i += 1) list = addSample(list, health(), i * 1000)
    expect(list).toHaveLength(MAX_SAMPLES)
    expect(list[list.length - 1].t).toBe(199_000)
  })

  it('axis tops are round and never below the data', () => {
    expect(niceMax(4.2, 10)).toBe(10)
    expect(niceMax(12.5, 10)).toBe(20)
    expect(niceMax(230, 10)).toBe(500)
    expect(niceMaxBytes(160 * MB)).toBe(200 * MB)
    expect(niceMaxBytes(0)).toBe(1)
    expect(niceMaxBytes(1000 * MB)).toBe(1000 * MB)
  })

  it('a restarted process counts as alive although its old instance is stale; a fully stale one does not', () => {
    const stale = proc({ instance: 'old', state: 'STALE', age_seconds: 9000 })
    expect(processRows(health({ processes: [stale, proc()] }))).toEqual([{ name: 'worker', state: 'OK', age: 5, live: 1 }])
    expect(processRows(health({ processes: [stale], missing_processes: ['sync_scheduler'] }))).toEqual([
      { name: 'worker', state: 'STALE', age: 9000, live: 0 },
      { name: 'sync_scheduler', state: 'MISSING', age: null, live: 0 },
    ])
  })

  it('a failed or partly unmeasured backup has no size', () => {
    expect(backupBytes(backup())).toBe(30 * MB)
    expect(backupBytes(backup({ state: 'FAILED' }))).toBeNull()
    expect(backupBytes(backup({ data_archive_bytes: null }))).toBeNull()
  })
})

describe('A11-R03 health charts on the page', () => {
  it('collects readings: the chart summary covers both the first and the refreshed value', async () => {
    const user = userEvent.setup()
    const api = open({ body: health({ cpu_pct: 4 }) })
    expect(await screen.findByRole('img', { name: /^CPU 선 그래프.*최저 4%, 최고 4%/ })).toBeInTheDocument()
    api.set('GET /admin/health', { body: health({ cpu_pct: 35 }) })
    await user.click(screen.getByRole('button', { name: '새로고침' }))
    expect(await screen.findByRole('img', { name: /^CPU 선 그래프.*최근 측정 35%, 최저 4%, 최고 35%/ })).toBeInTheDocument()
  })

  it('draws no chart for a value that was never measured', async () => {
    open({ body: health({ cpu_pct: null }) })
    expect(await screen.findByRole('img', { name: /^메모리 선 그래프/ })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /^CPU 선 그래프/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'CPU' })).getByText('측정 불가')).toBeInTheDocument()
  })

  it('does not draw the zeros the server sends while the database is down', async () => {
    open({ body: health({ status: 'FAILED', db: 'FAILED', db_latency_ms: null, queue: { pending: 0, running: 0, retrying: 0, review_required: 0, failed: 0, oldest_pending_seconds: null } }) })
    const card = await screen.findByRole('region', { name: '작업 대기열' })
    expect(within(card).getByText('측정 불가')).toBeInTheDocument()
    expect(within(card).queryByText(/\d건/)).not.toBeInTheDocument()
  })

  it('no false alarm for an instance that was replaced after a restart', async () => {
    open({ body: health({ processes: [proc({ instance: 'old', state: 'STALE', age_seconds: 9000 }), proc()] }) })
    expect(await screen.findByText('작업 처리기')).toBeInTheDocument()
    expect(screen.queryByText('응답이 끊긴 처리기가 있습니다.')).not.toBeInTheDocument()
    expect(screen.queryByText('응답 끊김')).not.toBeInTheDocument()
  })

  it('shows backup sizes oldest first with failures in words, and reads the audited list only once', async () => {
    const user = userEvent.setup()
    const api = open({ body: health() }, [
      backup({ id: 'b2', state: 'FAILED', started_at: '2026-12-11T18:00:00Z', db_dump_bytes: null, data_archive_bytes: null }),
      backup({ id: 'b1', started_at: '2026-12-10T18:00:00Z' }),
    ])
    const items = within(await screen.findByRole('list', { name: /최근 백업 크기/ })).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('30.0 MB')
    expect(items[1]).toHaveTextContent('실패')
    const before = api.count('GET /admin/health')
    await user.click(screen.getByRole('button', { name: '새로고침' }))
    await waitFor(() => expect(api.count('GET /admin/health')).toBe(before + 1))
    expect(api.count('GET /admin/backups')).toBe(1)
  })

  it('a failing backup list leaves the rest of the page usable', async () => {
    open({ body: health() }, null)
    expect(await screen.findByText(/백업 크기를 불러오지 못했습니다/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /^CPU 선 그래프/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '백업 기록 보기' })).toHaveAttribute('href', '/admin/backups')
  })

  it('offers the same values as a table and switches back', async () => {
    const user = userEvent.setup()
    open({ body: health() }, [backup()])
    await screen.findByRole('list', { name: /최근 백업 크기/ })
    await user.click(screen.getByRole('button', { name: '표로 보기' }))
    expect(screen.queryByRole('img', { name: /선 그래프/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '지금 상태' })).getByRole('row', { name: /작업 대기열 대기 중 2, 실행 중 1/ })).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: /측정 기록/ })).getByRole('row', { name: /12\.5% 400\.0 MB 3ms/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '그래프로 보기' }))
    expect(screen.getByRole('img', { name: /^CPU 선 그래프/ })).toBeInTheDocument()
  })
})
