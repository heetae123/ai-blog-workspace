import { useId, useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { formatDateTime, formatDayTime } from '../../shared/format'
import { EmptyState, LoadingState } from '../../shared/ui/StateViews'
import { Status } from '../../shared/ui/Status'
import { getBackups, type BackupItem } from './api'
import { AdminError } from './Common'
import { BACKUP_STEP_LABEL, formatBytes, NOT_MEASURED } from './util'
import './a11.css'

const ENV_LABEL = { TEST: '테스트', STAGING: '스테이징', PROD: '운영' } as const
const RESTORE_LABEL = { NOT_TESTED: '안 함', PASSED: '통과', FAILED: '실패' } as const
const RESTORE_KIND = { NOT_TESTED: 'muted', PASSED: 'ok', FAILED: 'error' } as const

function BackupRow({ b }: { b: BackupItem }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const failed = b.state === 'FAILED'
  const step = b.error_code ? (BACKUP_STEP_LABEL[b.error_code] ?? b.error_code) : '알 수 없음'
  const measured = b.db_dump_bytes !== null || b.data_archive_bytes !== null
  return (
    <li className={open ? 'a11-tr is-open' : 'a11-tr'}>
      <Status kind={failed ? 'error' : 'ok'}>{failed ? '실패' : '성공'}</Status>
      <div className="a11-main">
        <h2 id={id}>{formatDayTime(b.started_at)}</h2>
        {failed && <p className="a11-wrap">실패한 단계: {step}</p>}
      </div>
      <span>
        <span className="a11-k">복원 시험</span> <Status kind={RESTORE_KIND[b.restore_test.state]}>{RESTORE_LABEL[b.restore_test.state]}</Status>
      </span>
      <span>
        <span className="a11-k">크기</span> {measured ? `DB ${formatBytes(b.db_dump_bytes)} · 데이터 ${formatBytes(b.data_archive_bytes)}` : NOT_MEASURED}
      </span>
      <span>
        <span className="a11-k">보관 매체</span> <span className="a11-wrap">{b.location_label || '지정 안 됨'}</span>
      </span>
      <button type="button" className="btn btn-link a11-row-toggle" aria-expanded={open} aria-describedby={id} onClick={() => setOpen(!open)}>
        {open ? '접기' : '자세히'}
      </button>
      {open && (
        <dl className="a11-facts">
          <div>
            <dt>시작 시각</dt>
            <dd>{formatDateTime(b.started_at)}</dd>
          </div>
          <div>
            <dt>끝난 시각</dt>
            <dd>{b.finished_at ? formatDateTime(b.finished_at) : '끝나지 않음'}</dd>
          </div>
          <div>
            <dt>보관 파일 수</dt>
            <dd>{b.data_file_count === null ? NOT_MEASURED : `${b.data_file_count}개`}</dd>
          </div>
          <div>
            <dt>복원 시험 시각</dt>
            <dd>
              {b.restore_test.tested_at ? formatDateTime(b.restore_test.tested_at) : '복원 시험 안 함'}
              {b.restore_test.target_environment && ` · ${ENV_LABEL[b.restore_test.target_environment]}`}
            </dd>
          </div>
          <div>
            <dt>암호화</dt>
            <dd>{b.encrypted ? '예' : '아니요'}</dd>
          </div>
          <div>
            <dt>환경</dt>
            <dd>{ENV_LABEL[b.environment]}</dd>
          </div>
          <div>
            <dt>앱 버전</dt>
            <dd>{b.app_version}</dd>
          </div>
        </dl>
      )}
    </li>
  )
}

export default function BackupsPage() {
  const q = useInfiniteQuery({
    queryKey: ['a11', 'backups'],
    queryFn: ({ pageParam, signal }) => getBackups(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const summary = q.data?.pages[0]?.summary
  const succeeded = items.filter(b=>b.state==='SUCCESS').length
  return (
    <div className="page a11-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">백업 기록</h1>
          <p className="page-lead">백업은 PC에서 실행하고, 이 화면은 결과만 보여 줍니다. PC가 꺼져 있던 동안은 실행되지 않습니다.</p>
        </div>
        <div className="actions">
          <Link className="btn btn-quiet" to="/admin/health">
            시스템 상태로 이동
          </Link>
          <button type="button" className="btn btn-quiet" disabled={q.isFetching} onClick={() => void q.refetch()}>
            {q.isFetching ? '새로 읽는 중…' : '새로고침'}
          </button>
        </div>
      </header>
      {q.isPending && <LoadingState />}
      {q.isError && <AdminError error={q.error} onRetry={() => void q.refetch()} />}
      {summary && (
        <section aria-labelledby="b-summary">
          <h2 id="b-summary" className="sr-only">
            최근 백업
          </h2>
          {summary.stale === true && (
            <p className="callout a11-wrap">마지막 성공 백업이 {summary.stale_after_hours}시간보다 오래되었습니다. 백업을 실행해 주세요.</p>
          )}
          <dl className="a11-strip">
            <div>
              <dt>마지막 성공</dt>
              <dd>{formatDayTime(summary.last_success_at)}</dd>
              {summary.stale === true && (
                <dd>
                  <Status kind="warn">오래됨</Status>
                </dd>
              )}
            </div>
            <div>
              <dt>마지막 시도</dt>
              <dd>{formatDayTime(summary.last_attempt_at)}</dd>
              <dd>
                {summary.state === 'UNKNOWN' ? <Status kind="muted">기록 없음</Status> : summary.state === 'FAILED' ? <Status kind="error">최근 백업 실패</Status> : <Status kind="ok">최근 백업 성공</Status>}
              </dd>
            </div>
            <div>
              <dt>마지막 복원 시험</dt>
              <dd>{summary.last_restore_test_at ? formatDayTime(summary.last_restore_test_at) : '복원 시험 안 함'}</dd>
            </div>
          </dl>
        </section>
      )}
      {q.data && items.length === 0 && (
        <EmptyState title="백업을 한 번도 기록하지 않았습니다.">
          운영 문서의 백업 절에 따라 PC에서 백업 스크립트를 실행하세요. 끝나면 이곳에서 성공 여부와 파일 크기, 복원 시험 결과를 확인할 수 있습니다.
        </EmptyState>
      )}
      {items.length > 0 && (
        <div className="a11-table a11-backups">
          <div className="a11-tr a11-th" aria-hidden="true">
            <span>결과</span>
            <span>시작 시각</span>
            <span>복원 시험</span>
            <span>크기</span>
            <span>보관 매체</span>
          </div>
          <ul aria-label="백업 목록">
            {items.map((b) => (
              <BackupRow key={b.id} b={b} />
            ))}
          </ul>
          <p className="hint a11-rate">
            <span>불러온 백업 {items.length}건의 성공률</span> <b>{((100 * succeeded) / items.length).toFixed(1)}%</b> <span>성공 {succeeded}건</span> <span>실패 {items.length - succeeded}건</span>
          </p>
        </div>
      )}
      {q.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn btn-quiet" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            더 보기
          </button>
        </div>
      )}
    </div>
  )
}
