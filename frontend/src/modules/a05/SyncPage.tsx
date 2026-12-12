import { Link } from 'react-router'
import { formatDateTime } from '../../shared/format'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { ConnectionNotice } from './DrivePage'
import { useDriveStatus, useHasRoute } from './hooks'
import { SYNC_BADGE, SYNC_LABEL } from './util'
import './a05.css'

export default function SyncPage() {
  const status = useDriveStatus()
  const hasJobs = useHasRoute('a09.jobs')
  const s = status.data
  const c = s?.counts
  return (
    <div className="page">
      <h1 className="page-title">저장 현황</h1>
      <p className="text page-lead">글이 Google Drive에 얼마나 저장되었는지 보여 줍니다. 수정한 글은 잠시 뒤 자동으로 저장됩니다.</p>
      {status.isPending && <LoadingState />}
      {status.isError && (
        <ErrorState
          error={status.error}
          onRetry={() => void status.refetch()}
          action={
            <Link className="btn btn-quiet" to="/storage/drive">
              Drive 설정으로 이동
            </Link>
          }
        />
      )}
      {s && <ConnectionNotice status={s} />}
      {s && (
        <section className="card a05-section" aria-labelledby="a05-sync-title">
          <h2 id="a05-sync-title" className="card-title">
            전체 상태{' '}
            <span className={`badge ${SYNC_BADGE[s.state]}`}>{SYNC_LABEL[s.state]}</span>
          </h2>
          {c ? (
            <dl className="a05-counts">
              <div className="a05-count">
                <dt>전체 글</dt>
                <dd>{c.posts}</dd>
              </div>
              <div className="a05-count">
                <dt>저장 완료</dt>
                <dd>{c.synced}</dd>
              </div>
              <div className="a05-count">
                <dt>저장 전</dt>
                <dd>{c.unsynced}</dd>
              </div>
              <div className="a05-count">
                <dt>저장하는 중</dt>
                <dd>{c.syncing}</dd>
              </div>
              <div className="a05-count">
                <dt>저장 실패</dt>
                <dd>{c.failed}</dd>
              </div>
              <div className="a05-count">
                <dt>확인 필요</dt>
                <dd>{c.review_required}</dd>
              </div>
            </dl>
          ) : (
            <p className="text hint">집계 정보를 아직 받지 못했습니다.</p>
          )}
          <p className="hint">마지막 저장 성공: {formatDateTime(s.last_synced_at)}</p>
          {(c?.failed ?? 0) + (c?.review_required ?? 0) > 0 && (
            <p className="text">
              실패했거나 확인이 필요한 글은 글 화면의 ‘Drive 저장 상태’에서 자세히 보고 처리할 수 있습니다.{' '}
              {hasJobs && <Link to="/jobs">작업 목록 열기</Link>}
            </p>
          )}
        </section>
      )}
    </div>
  )
}
