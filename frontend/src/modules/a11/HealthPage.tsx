import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { formatDateTime, formatDayTime } from '../../shared/format'
import { Status } from '../../shared/ui/Status'
import { LoadingState } from '../../shared/ui/StateViews'
import { getBackups, getHealth, type BackupItem, type Health } from './api'
import { AdminError } from './Common'
import { BarList, Columns, LineChart } from './HealthCharts'
import { addSample, backupBytes, formatTime, niceMax, niceMaxBytes, processRows, type ProcessRow, type Sample } from './healthScale'
import { ago, formatBytes, formatDuration, NOT_MEASURED, PROCESS_LABEL, STATUS_LABEL } from './util'
import { Processes } from './Processes'
import './a11.css'
import './health.css'

const DB_LABEL = { OK: '연결됨', FAILED: '연결 실패', UNKNOWN: NOT_MEASURED } as const
const WORKER_LABEL = { OK: '응답 중', FAILED: '응답 없음', UNKNOWN: NOT_MEASURED } as const
const STATUS_KIND = { OK: 'ok', DEGRADED: 'warn', FAILED: 'error' } as const
const PROVIDER = { GOOGLE_DRIVE: 'Google Drive', GITHUB: 'GitHub' } as const
const SCOPE_LABEL = { APP: '앱 프로세스 기준', CONTAINER: '컨테이너 기준', HOST: '서버 전체 기준' } as const
const BACKUP_STATE = { SUCCESS: '성공', FAILED: '실패', UNKNOWN: '기록 없음' } as const
const ENVIRONMENT = { PROD: '운영', STAGING: '스테이징', TEST: '테스트' } as const
const PROCESS_STATE = { OK: '정상', STALE: '응답 끊김', MISSING: '신호 없음' } as const
const BACKUP_COLUMNS = 7

const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' })

function pct(v: number | null): string {
  return v === null ? NOT_MEASURED : `${v.toFixed(1)}%`
}
function ms(v: number | null): string {
  return v === null ? NOT_MEASURED : `${v}ms`
}

/** Axis labels: "200 MB" and "0", not "200.0 MB" and "0 B". */
function axisBytes(v: number): string {
  return v === 0 ? '0' : formatBytes(v).replace('.0 ', ' ')
}

function useHealthQuery() {
  return useQuery({
    queryKey: ['a11', 'health'],
    queryFn: ({ signal }) => getHealth(signal),
    staleTime: 0,
    refetchInterval: (q) => (q.state.status === 'error' ? false : 30_000),
  })
}

/** Read once per visit: every read of the backup list leaves an audit record. */
function useRecentBackups(enabled: boolean) {
  return useQuery({
    queryKey: ['a11', 'health-backups'],
    queryFn: ({ signal }) => getBackups(undefined, signal),
    enabled,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
}

interface Issue {
  title: string
  detail?: string
}

function issuesOf(h: Health, rows: ProcessRow[]): Issue[] {
  const issues: Issue[] = []
  const name = (p: ProcessRow) => PROCESS_LABEL[p.name] ?? p.name
  const stale = rows.filter((p) => p.state === 'STALE')
  const missing = rows.filter((p) => p.state === 'MISSING')
  if (h.db === 'FAILED') issues.push({ title: '데이터베이스에 연결하지 못했습니다.' })
  if (stale.length > 0)
    issues.push({ title: '응답이 끊긴 처리기가 있습니다.', detail: `마지막 신호: ${stale.map((p) => `${name(p)} ${ago(p.age ?? 0)}`).join(', ')}. 실행 중인지 확인해 주세요.` })
  if (missing.length > 0) issues.push({ title: '아직 신호를 보낸 적 없는 처리기가 있습니다.', detail: `확인할 처리기: ${missing.map(name).join(', ')}` })
  if (h.backup.state === 'FAILED') issues.push({ title: '최근 백업이 실패했습니다.' })
  if (h.backup.stale === true) issues.push({ title: '최근 백업이 오래되었습니다.' })
  if (h.log_sink.dropped > 0) issues.push({ title: `로그 ${h.log_sink.dropped}건이 저장되지 못하고 버려졌습니다.` })
  if (h.queue.failed > 0 || h.queue.review_required > 0) issues.push({ title: '실패했거나 확인이 필요한 작업이 있습니다.' })
  return issues
}

/** One line for "is it all right now", and under it what needs a look. */
function Overall({ h, rows, issues }: { h: Health; rows: ProcessRow[]; issues: Issue[] }) {
  const alive = rows.filter((p) => p.state === 'OK').length
  return (
    <section className={`a11h-overall${issues.length > 0 ? ' a11h-attention' : ''}`} aria-labelledby="h-overall">
      <div className="a11h-overall-head">
        <h2 id="h-overall">전체 상태</h2>
        <Status kind={STATUS_KIND[h.status]}>{STATUS_LABEL[h.status]}</Status>
        <dl>
          <div>
            <dt>데이터베이스</dt>
            <dd>{DB_LABEL[h.db]}</dd>
          </div>
          <div>
            <dt>작업 처리기 상태</dt>
            <dd>{WORKER_LABEL[h.worker]}</dd>
          </div>
          <div>
            <dt>정상 처리기 수</dt>
            <dd>{h.db === 'OK' && rows.length > 0 ? `${alive}/${rows.length}` : '확인 불가'}</dd>
          </div>
        </dl>
      </div>
      {issues.length > 0 && (
        <ul className="a11-wrap" aria-label="확인이 필요한 항목">
          {issues.map((i) => (
            <li key={i.title}>
              <strong>{i.title}</strong>
              {i.detail && <span>{i.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Card({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="card a11h-card" aria-labelledby={id}>
      <div className="a11h-card-head">
        <h2 id={id}>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Now({ value, note }: { value: string; note: string }) {
  return (
    <p className="a11h-now">
      <strong>{value}</strong> <span>{note}</span>
    </p>
  )
}

function queueRows(q: Health['queue']) {
  return [
    { label: '대기 중', value: q.pending, state: 'PENDING' },
    { label: '실행 중', value: q.running, state: 'RUNNING' },
    { label: '재시도 대기', value: q.retrying, state: 'RETRYING' },
    { label: '확인 필요', value: q.review_required, state: 'REVIEW_REQUIRED', alert: true },
    { label: '실패', value: q.failed, state: 'FAILED', alert: true },
  ].map((r) => ({ ...r, to: `/jobs?scope=all&state=${r.state}` }))
}

function Disk({ h }: { h: Health }) {
  const { disk_total_bytes: total, disk_free_bytes: free } = h
  const used = total !== null && free !== null && total > 0 ? total - free : null
  return (
    <>
      <div className="a11h-pair">
        <span>전체 디스크</span>
        <b>{used === null || total === null ? NOT_MEASURED : `${formatBytes(used)} 사용 (${((used / total) * 100).toFixed(1)}%)`}</b>
      </div>
      {used !== null && total !== null && (
        <div className="a11h-meter" role="img" aria-label={`전체 디스크의 ${Math.round((used / total) * 100)}% 사용`}>
          <i style={{ width: `${(used / total) * 100}%` }} />
        </div>
      )}
      <p className="hint">
        {total === null ? '여유 ' : `${formatBytes(total)} 중 `}
        {formatBytes(free)}
        {total !== null && ' 남음'}
      </p>
      <div className="a11h-pair a11h-split">
        <span>데이터 폴더</span>
        <b>{formatBytes(h.data_dir_bytes)}</b>
      </div>
    </>
  )
}

function BackupChart({ items }: { items: BackupItem[] }) {
  const recent = items.slice(0, BACKUP_COLUMNS).reverse()
  if (recent.length === 0) return <p className="text">아직 백업 기록이 없습니다.</p>
  const max = niceMaxBytes(Math.max(1, ...recent.map((b) => backupBytes(b) ?? 0)))
  return (
    <Columns
      label="최근 백업 크기, 오래된 것부터"
      max={max}
      format={axisBytes}
      items={recent.map((b) => {
        const value = backupBytes(b)
        const note = b.state === 'FAILED' ? '실패' : NOT_MEASURED
        return { id: b.id, label: dayFormat.format(new Date(b.started_at)), value, note, title: `${formatDateTime(b.started_at)}: ${value === null ? note : formatBytes(value)}` }
      })}
    />
  )
}

function Charts({ h, samples, backups }: { h: Health; samples: Sample[]; backups: ReactNode }) {
  const top = (key: 'cpu' | 'memory' | 'db') => Math.max(0, ...samples.map((s) => s[key] ?? 0))
  const limit = h.memory_limit_bytes
  return (
    <div className="a11h-grid3">
      <Card id="h-cpu" title="CPU">
        <Now value={pct(h.cpu_pct)} note={`${SCOPE_LABEL[h.scope]}${h.cpu_pct !== null && h.cpu_pct > 100 ? ' · 1코어 초과' : ''}`} />
        <LineChart label="CPU" points={samples.map((s) => ({ t: s.t, v: s.cpu }))} max={niceMax(top('cpu'), 10)} format={(v) => `${Number(v.toFixed(1))}%`} />
      </Card>
      <Card id="h-mem" title="메모리">
        <Now value={formatBytes(h.memory_bytes)} note={limit === null ? '한도 미확인' : h.memory_bytes === null || limit === 0 ? `한도 ${formatBytes(limit)}` : `한도 ${formatBytes(limit)}의 ${((h.memory_bytes / limit) * 100).toFixed(1)}%`} />
        <LineChart
          label="메모리"
          points={samples.map((s) => ({ t: s.t, v: s.memory }))}
          max={limit ?? niceMaxBytes(top('memory'))}
          format={formatBytes}
          axisFormat={axisBytes}
          limitLabel={limit === null ? undefined : '한도'}
        />
      </Card>
      <Card id="h-db" title="데이터베이스 응답 시간">
        <Now value={ms(h.db_latency_ms)} note={h.db === 'OK' ? '연결 정상' : '연결되면 다시 표시합니다'} />
        <LineChart label="데이터베이스 응답 시간" points={samples.map((s) => ({ t: s.t, v: s.db }))} max={niceMax(top('db'), 10)} format={ms} />
      </Card>
      <Card
        id="h-queue"
        title="작업 대기열"
        aside={
          <Link className="a11h-link" to="/jobs?scope=all">
            전체 작업 보기
          </Link>
        }
      >
        {h.db === 'OK' ? (
          <>
            <BarList rows={queueRows(h.queue)} />
            <p className="hint a11h-foot">
              <span>{h.queue.oldest_pending_seconds === null ? '대기 중인 작업 없음' : `가장 오래 기다린 작업 ${formatDuration(h.queue.oldest_pending_seconds)}`}</span>
              {h.queue.failed + h.queue.review_required > 0 && <b>확인 필요·실패 {h.queue.failed + h.queue.review_required}건</b>}
            </p>
          </>
        ) : (
          // Without the database the server fills the counts with 0, which is not a measurement.
          <Now value={NOT_MEASURED} note="데이터베이스에 연결되면 다시 표시합니다" />
        )}
      </Card>
      <Processes h={h} />
      <Card id="h-disk" title="디스크">
        <Disk h={h} />
      </Card>
      {backups}
    </div>
  )
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td>{children}</td>
    </tr>
  )
}

/** The same values as text, for readers who cannot or do not want to read the charts. */
function Tables({ h, rows, samples, backups }: { h: Health; rows: ProcessRow[]; samples: Sample[]; backups: BackupItem[] }) {
  return (
    <>
      <section className="a11-section">
        <table className="a11h-table">
          <caption>지금 상태</caption>
          <tbody>
            <Row name="CPU">
              {pct(h.cpu_pct)} ({SCOPE_LABEL[h.scope]})
            </Row>
            <Row name="메모리">
              {formatBytes(h.memory_bytes)}
              {h.memory_limit_bytes !== null && ` / 한도 ${formatBytes(h.memory_limit_bytes)}`}
            </Row>
            <Row name="데이터베이스">
              {DB_LABEL[h.db]}, 응답 시간 {ms(h.db_latency_ms)}
            </Row>
            {rows.map((p) => (
              <Row key={p.name} name={PROCESS_LABEL[p.name] ?? p.name}>
                {PROCESS_STATE[p.state]}
                {p.age !== null && `, 마지막 신호 ${formatDuration(p.age)} 전`}
              </Row>
            ))}
            <Row name="작업 대기열">
              {h.db === 'OK'
                ? queueRows(h.queue)
                    .map((q) => `${q.label} ${q.value}`)
                    .join(', ')
                : NOT_MEASURED}
            </Row>
            <Row name="디스크 여유">
              {formatBytes(h.disk_free_bytes)}
              {h.disk_total_bytes !== null && ` / 전체 ${formatBytes(h.disk_total_bytes)}`}
            </Row>
            <Row name="데이터 폴더">{formatBytes(h.data_dir_bytes)}</Row>
            {backups.slice(0, BACKUP_COLUMNS).map((b) => {
              const size = backupBytes(b)
              return (
                <Row key={b.id} name={`백업 ${formatDateTime(b.started_at)}`}>
                  {b.state === 'FAILED' ? '실패' : `성공, ${formatBytes(size)}`}
                </Row>
              )
            })}
          </tbody>
        </table>
      </section>
      <section className="a11-section">
        <table className="a11h-table a11h-samples">
          <caption>측정 기록 (최신순)</caption>
          <thead>
            <tr>
              <th scope="col">시각</th>
              <th scope="col">CPU</th>
              <th scope="col">메모리</th>
              <th scope="col">DB 응답</th>
            </tr>
          </thead>
          <tbody>
            {[...samples].reverse().map((s) => (
              <tr key={s.t}>
                <th scope="row">{formatTime(s.t)}</th>
                <td>{pct(s.cpu)}</td>
                <td>{formatBytes(s.memory)}</td>
                <td>{ms(s.db)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  )
}

export default function HealthPage() {
  const q = useHealthQuery()
  const h = q.data
  const backups = useRecentBackups(h !== undefined && h.db !== 'FAILED')
  const [samples, setSamples] = useState<Sample[]>([])
  const [asTable, setAsTable] = useState(false)

  // The server keeps no history, so the page collects its own readings while it is open.
  // Set during render (React's "adjust state when data changes"): it runs once per new reading.
  if (h && (samples[samples.length - 1]?.t ?? 0) < q.dataUpdatedAt) setSamples(addSample(samples, h, q.dataUpdatedAt))

  const rows = h ? processRows(h) : []
  const issues = h ? issuesOf(h, rows) : []
  const backupItems = backups.data?.items ?? []
  return (
    <div className="page a11-page a11h">
      <header className="page-head">
        <div>
          <h1 className="page-title">시스템 상태</h1>
          <p className="page-lead">
            {q.isError ? '자동 갱신을 멈췄습니다. ' : '30초마다 저절로 다시 읽습니다. '}
            {h && `마지막 확인 ${formatDayTime(h.checked_at)}. `}
            {!asTable && samples[0] && `선 그래프는 이 화면을 연 ${formatTime(samples[0].t)}부터 쌓인 값입니다(최대 1시간).`}
          </p>
        </div>
        <div className="actions">
          {h && (
            <button type="button" className="btn btn-quiet" onClick={() => setAsTable((v) => !v)}>
              {asTable ? '그래프로 보기' : '표로 보기'}
            </button>
          )}
          <Link className="btn btn-quiet" to="/admin/logs?level=ERROR">
            오류 로그 보기
          </Link>
          <button type="button" className="btn btn-quiet" disabled={q.isFetching} onClick={() => void q.refetch()}>
            {q.isFetching ? '새로 읽는 중…' : '새로고침'}
          </button>
        </div>
      </header>
      {q.isPending && <LoadingState />}
      {q.isError && <AdminError error={q.error} onRetry={() => void q.refetch()} />}
      {h && (
        <>
          <Overall h={h} rows={rows} issues={issues} />
          {asTable ? (
            <Tables h={h} rows={rows} samples={samples} backups={backupItems} />
          ) : (
            <Charts
              h={h}
              samples={samples}
              backups={
                <Card
                  id="h-backup"
                  title="백업 크기"
                  aside={
                    <Link className="a11h-link" to="/admin/backups">
                      백업 기록 보기
                    </Link>
                  }
                >
                  <p className="hint">
                    최근 백업 {BACKUP_STATE[h.backup.state]}
                    {h.backup.stale === true && ' · 오래됨'} · 마지막 성공 {formatDayTime(h.backup.last_success_at)}
                  </p>
                  {backups.data && <BackupChart items={backupItems} />}
                  {backups.isError && <p className="text">백업 크기를 불러오지 못했습니다. 백업 기록 화면에서 확인해 주세요.</p>}
                </Card>
              }
            />
          )}
          <section className="a11h-etc" aria-label="외부 연결과 로그 저장">
            {h.connections.map((c) => (
              <p key={c.provider}>
                <b>{PROVIDER[c.provider]}</b> 연결됨 {c.connected}명 · 다시 연결 필요 {c.reauth_required}명 · 오류 {c.error}명 · 미연결 {c.not_connected}명
              </p>
            ))}
            <p>
              <b>로그 저장</b> {h.log_sink.mode === 'thread' ? '비동기 저장' : h.log_sink.mode === 'sync' ? '즉시 저장' : '저장 안 함'} · 버려진 로그 {h.log_sink.dropped}건 · <Link to="/admin/logs">시스템 로그 보기</Link>
            </p>
            <p>
              <b>환경</b> {ENVIRONMENT[h.environment]} · 버전 {h.version}
            </p>
          </section>
        </>
      )}
    </div>
  )
}
