import type { BackupItem, Health } from './api'

/** One reading of the values the server reports only as "now". `t` is the browser time of the response. */
export interface Sample {
  t: number
  cpu: number | null
  memory: number | null
  db: number | null
}
export interface Point {
  t: number
  v: number | null
}
export interface ProcessRow {
  name: string
  state: 'OK' | 'STALE' | 'MISSING'
  /** Seconds since the newest signal; null when there never was one. */
  age: number | null
  live: number
}

const timeFormat = new Intl.DateTimeFormat('ko-KR', { timeStyle: 'short', timeZone: 'Asia/Seoul' })
/** Korean clock time (KST) of a reading. */
export const formatTime = (t: number) => timeFormat.format(t)

/** One hour at the 30 s refresh interval. */
export const MAX_SAMPLES = 120
/** Longer than this between two readings (hidden tab, failed requests) and the line is broken, not bridged. */
export const MAX_GAP_MS = 90_000

export function addSample(list: Sample[], h: Health, t: number): Sample[] {
  const last = list[list.length - 1]
  if (last && last.t >= t) return list
  return [...list, { t, cpu: h.cpu_pct, memory: h.memory_bytes, db: h.db_latency_ms }].slice(-MAX_SAMPLES)
}

/** Runs of neighbouring measured points; an unmeasured value or a long gap starts a new run. */
export function segments(points: Point[]): Array<Array<{ t: number; v: number }>> {
  const out: Array<Array<{ t: number; v: number }>> = []
  let run: Array<{ t: number; v: number }> = []
  for (const p of points) {
    const prev = run[run.length - 1]
    if (prev && (p.v === null || p.t - prev.t > MAX_GAP_MS)) {
      out.push(run)
      run = []
    }
    if (p.v !== null) run.push({ t: p.t, v: p.v })
  }
  if (run.length > 0) out.push(run)
  return out
}

/** Smallest 1/2/5 x 10^n that is >= value. */
export function niceMax(value: number, min: number): number {
  const v = Math.max(value, min)
  const base = 10 ** Math.floor(Math.log10(v))
  return ([1, 2, 5, 10].find((m) => m * base >= v) ?? 10) * base
}

/** niceMax in the unit (KB, MB, ...) the value is shown in, so that axis labels stay round. */
export function niceMaxBytes(value: number): number {
  const unit = 1024 ** Math.floor(Math.log(Math.max(value, 1)) / Math.log(1024))
  return niceMax(value / unit, 1) * unit
}

/**
 * One row per process. An instance that was replaced after a restart keeps its last signal for days, so a process
 * counts as stopped only when no instance of it is alive (same rule as the server's overall status).
 */
export function processRows(h: Health): ProcessRow[] {
  const rows = new Map<string, ProcessRow>()
  for (const p of h.processes) {
    const row = rows.get(p.name) ?? { name: p.name, state: 'STALE' as const, age: null, live: 0 }
    const ok = p.state === 'OK'
    rows.set(p.name, {
      name: p.name,
      state: ok || row.state === 'OK' ? 'OK' : 'STALE',
      age: row.age === null ? p.age_seconds : Math.min(row.age, p.age_seconds),
      live: row.live + (ok ? 1 : 0),
    })
  }
  for (const name of h.missing_processes) rows.set(name, { name, state: 'MISSING', age: null, live: 0 })
  return [...rows.values()]
}

/** Total size of one backup; null when it failed or any part was not measured. */
export function backupBytes(b: BackupItem): number | null {
  if (b.state !== 'SUCCESS' || b.db_dump_bytes === null || b.data_archive_bytes === null) return null
  return b.db_dump_bytes + b.data_archive_bytes
}
