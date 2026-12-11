import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { LoadingState } from '../../shared/ui/StateViews'
import { getHealth, type Health } from './api'
import { AdminError } from './Common'
import { formatBytes, formatDuration, NOT_MEASURED, PROCESS_LABEL, STATUS_BADGE, STATUS_LABEL } from './util'
import './a11.css'

const WORKER_LABEL = { OK: '정상', FAILED: '응답 없음', UNKNOWN: '측정 불가' } as const
const DB_LABEL = { OK: '정상', FAILED: '연결 실패', UNKNOWN: '측정 불가' } as const
const PROVIDER = { GOOGLE_DRIVE: 'Google Drive', GITHUB: 'GitHub' } as const
const SCOPE_LABEL = { APP: '앱 프로세스 기준', CONTAINER: '컨테이너 기준', HOST: '서버 전체 기준' } as const
const BACKUP_STATE = { SUCCESS: '성공', FAILED: '실패', UNKNOWN: '기록 없음' } as const

function pct(v: number | null): string {
  return v === null ? NOT_MEASURED : `${v.toFixed(1)}%`
}

function useHealthQuery() {
  return useQuery({
    queryKey: ['a11', 'health'],
    queryFn: ({ signal }) => getHealth(signal),
    staleTime: 0,
    refetchInterval: (q) => (q.state.status === 'error' ? false : 30_000),
  })
}

function Issues({ h }: { h: Health }) {
  const issues: string[] = []
  if (h.db === 'FAILED') issues.push('데이터베이스에 연결하지 못했습니다.')
  if (h.processes.some((p) => p.state === 'STALE')) issues.push('응답이 끊긴 처리기가 있습니다.')
  if (h.missing_processes.length > 0) issues.push('아직 신호를 보낸 적 없는 처리기가 있습니다.')
  if (h.backup.state === 'FAILED') issues.push('최근 백업이 실패했습니다.')
  if (h.backup.stale === true) issues.push('최근 백업이 오래되었습니다.')
  if (h.log_sink.dropped > 0) issues.push(`로그 ${h.log_sink.dropped}건이 저장되지 못하고 버려졌습니다.`)
  if (issues.length === 0) return null
  return (
    <ul className="a11-wrap" aria-label="확인이 필요한 항목">
      {issues.map((i) => (
        <li key={i}>{i}</li>
      ))}
    </ul>
  )
}

export default function HealthPage() {
  const q = useHealthQuery()
  const h = q.data
  return (
    <div className="page a11-page">
      <h1 className="page-title">시스템 상태</h1>
      <p className="text page-lead">30초마다 자동으로 다시 읽습니다. 측정하지 못한 값은 0이 아니라 &quot;측정 불가&quot;로 표시합니다.</p>
      <div className="actions a11-section">
        <button type="button" className="btn" disabled={q.isFetching} onClick={() => void q.refetch()}>
          {q.isFetching ? '새로 읽는 중…' : '새로고침'}
        </button>
        <Link className="btn btn-quiet a11-link" to="/admin/logs?level=ERROR">
          오류 로그 보기
        </Link>
      </div>
      {q.isPending && <LoadingState />}
      {q.isError && <AdminError error={q.error} onRetry={() => void q.refetch()} />}
      {h && (
        <>
          <section className="card a11-section" aria-labelledby="h-overall">
            <div className="a11-head">
              <h2 id="h-overall" className="card-title">
                전체 상태
              </h2>
              <span className={`badge ${STATUS_BADGE[h.status]}`}>{STATUS_LABEL[h.status]}</span>
            </div>
            <Issues h={h} />
            <dl className="rows">
              <div className="row">
                <dt>확인 시각</dt>
                <dd>{formatDateTime(h.checked_at)}</dd>
              </div>
              <div className="row">
                <dt>환경 / 버전</dt>
                <dd>
                  {h.environment === 'PROD' ? '운영' : h.environment === 'STAGING' ? '스테이징' : '테스트'} · {h.version}
                </dd>
              </div>
            </dl>
          </section>

          <section className="card a11-section" aria-labelledby="h-db">
            <h2 id="h-db" className="card-title">
              데이터베이스
            </h2>
            <dl className="rows">
              <div className="row">
                <dt>연결</dt>
                <dd>{DB_LABEL[h.db]}</dd>
              </div>
              <div className="row">
                <dt>응답 시간</dt>
                <dd>{h.db_latency_ms === null ? NOT_MEASURED : `${h.db_latency_ms}ms`}</dd>
              </div>
            </dl>
          </section>

          <section className="card a11-section" aria-labelledby="h-proc">
            <div className="a11-head">
              <h2 id="h-proc" className="card-title">
                백그라운드 처리기
              </h2>
              <span className={`badge ${h.worker === 'OK' ? 'badge-ok' : h.worker === 'FAILED' ? 'badge-error' : 'badge-muted'}`}>
                작업 처리기 {WORKER_LABEL[h.worker]}
              </span>
            </div>
            {h.processes.length === 0 && h.missing_processes.length === 0 && <p className="text">기록된 처리기가 없습니다.</p>}
            <ul className="a11-list">
              {h.processes.map((p) => (
                <li key={`${p.name}-${p.instance}`} className="card a11-item">
                  <h3 className="a11-item-title">{PROCESS_LABEL[p.name] ?? p.name}</h3>
                  <div className="a11-meta">
                    <span className={`badge ${p.state === 'OK' ? 'badge-ok' : 'badge-warn'}`}>{p.state === 'OK' ? '정상' : '응답 끊김'}</span>
                  </div>
                  <dl className="rows">
                    <div className="row">
                      <dt>마지막 신호</dt>
                      <dd>
                        {formatDateTime(p.last_beat_at)} ({formatDuration(p.age_seconds)} 전)
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
              {h.missing_processes.map((name) => (
                <li key={`missing-${name}`} className="card a11-item">
                  <h3 className="a11-item-title">{PROCESS_LABEL[name] ?? name}</h3>
                  <div className="a11-meta">
                    <span className="badge badge-error">신호 없음</span>
                  </div>
                  <p className="text">한 번도 신호를 보낸 적이 없습니다. 실행 중인지 확인해 주세요.</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="card a11-section" aria-labelledby="h-queue">
            <h2 id="h-queue" className="card-title">
              작업 대기열
            </h2>
            <dl className="a11-stats">
              <div className="a11-stat">
                <dt>대기 중</dt>
                <dd>{h.queue.pending}</dd>
              </div>
              <div className="a11-stat">
                <dt>실행 중</dt>
                <dd>{h.queue.running}</dd>
              </div>
              <div className="a11-stat">
                <dt>재시도 대기</dt>
                <dd>{h.queue.retrying}</dd>
              </div>
              <div className="a11-stat">
                <dt>확인 필요</dt>
                <dd>{h.queue.review_required}</dd>
              </div>
              <div className="a11-stat">
                <dt>실패</dt>
                <dd>{h.queue.failed}</dd>
              </div>
            </dl>
            <p className="text">가장 오래 기다린 작업: {h.queue.oldest_pending_seconds === null ? '대기 중인 작업 없음' : formatDuration(h.queue.oldest_pending_seconds)}</p>
            {(h.queue.failed > 0 || h.queue.review_required > 0) && (
              <p className="text a11-wrap">실패했거나 확인이 필요한 작업이 있습니다.</p>
            )}
            <Link className="btn a11-link" to="/jobs?scope=all">
              전체 작업 보기
            </Link>
          </section>

          <section className="card a11-section" aria-labelledby="h-res">
            <h2 id="h-res" className="card-title">
              자원 사용 ({SCOPE_LABEL[h.scope]})
            </h2>
            <dl className="rows">
              <div className="row">
                <dt>CPU</dt>
                <dd>{pct(h.cpu_pct)}</dd>
              </div>
              <div className="row">
                <dt>메모리</dt>
                <dd>
                  {formatBytes(h.memory_bytes)}
                  {h.memory_limit_bytes !== null && ` / ${formatBytes(h.memory_limit_bytes)}`}
                </dd>
              </div>
              <div className="row">
                <dt>디스크 여유</dt>
                <dd>
                  {formatBytes(h.disk_free_bytes)}
                  {h.disk_total_bytes !== null && ` / 전체 ${formatBytes(h.disk_total_bytes)}`}
                </dd>
              </div>
              <div className="row">
                <dt>데이터 폴더 크기</dt>
                <dd>{formatBytes(h.data_dir_bytes)}</dd>
              </div>
            </dl>
          </section>

          <section className="card a11-section" aria-labelledby="h-backup">
            <h2 id="h-backup" className="card-title">
              백업과 로그 저장
            </h2>
            <dl className="rows">
              <div className="row">
                <dt>최근 백업</dt>
                <dd>
                  {BACKUP_STATE[h.backup.state]}
                  {h.backup.stale === true && ' · 오래됨'}
                </dd>
              </div>
              <div className="row">
                <dt>마지막 성공</dt>
                <dd>{formatDateTime(h.backup.last_success_at)}</dd>
              </div>
              <div className="row">
                <dt>로그 저장 방식</dt>
                <dd>{h.log_sink.mode === 'thread' ? '비동기 저장' : h.log_sink.mode === 'sync' ? '즉시 저장' : '저장 안 함'}</dd>
              </div>
              <div className="row">
                <dt>버려진 로그</dt>
                <dd>{h.log_sink.dropped}건</dd>
              </div>
            </dl>
            <Link className="btn btn-quiet a11-link" to="/admin/backups">
              백업 기록 보기
            </Link>
          </section>

          {h.connections.length > 0 && (
            <section className="card a11-section" aria-labelledby="h-conn">
              <h2 id="h-conn" className="card-title">
                외부 연결 현황 (사용자 수)
              </h2>
              <ul className="a11-list">
                {h.connections.map((c) => (
                  <li key={c.provider} className="card a11-item">
                    <h3 className="a11-item-title">{PROVIDER[c.provider]}</h3>
                    <dl className="rows">
                      <div className="row">
                        <dt>연결됨</dt>
                        <dd>{c.connected}</dd>
                      </div>
                      <div className="row">
                        <dt>다시 연결 필요</dt>
                        <dd>{c.reauth_required}</dd>
                      </div>
                      <div className="row">
                        <dt>오류</dt>
                        <dd>{c.error}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}
