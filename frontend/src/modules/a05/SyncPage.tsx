import { Link } from 'react-router'
import { formatDayTime } from '../../shared/format'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Status, type StatusKind } from '../../shared/ui/Status'
import { ConnectionNotice } from './DrivePage'
import { useDriveStatus, useHasRoute } from './hooks'
import { SYNC_KIND, SYNC_LABEL } from './util'
import './a05.css'

const PARTS: readonly { key: 'synced' | 'waiting' | 'syncing' | 'failed' | 'review_required'; label: string; kind: StatusKind }[] = [
  { key: 'synced', label: '저장 완료', kind: 'ok' },
  { key: 'waiting', label: '저장 전', kind: 'muted' },
  { key: 'syncing', label: '저장하는 중', kind: 'run' },
  { key: 'failed', label: '저장 실패', kind: 'error' },
  { key: 'review_required', label: '확인 필요', kind: 'warn' },
]

export default function SyncPage() {
  const status = useDriveStatus()
  const hasJobs = useHasRoute('a09.jobs')
  const s = status.data
  const c = s?.counts
  // `unsynced` counts every post that is not on Drive yet, also those being stored or stuck: what is left is just waiting.
  const parts = c && { ...c, waiting: Math.max(0, c.unsynced - c.syncing - c.failed - c.review_required) }
  return (
    <div className="page">
      <h1 className="page-title">저장 현황</h1>
      <p className="text page-lead">수정한 글은 잠시 뒤 저절로 Drive에 저장됩니다.</p>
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
        <section aria-labelledby="a05-sync-title">
          <h2 id="a05-sync-title" className="a05-sync-title">
            {c ? (c.posts === 0 ? '아직 저장할 글이 없습니다' : `글 ${c.posts}개 중 ${c.synced}개가 Drive에 저장되어 있습니다`) : '집계 정보를 아직 받지 못했습니다'}
          </h2>
          <p className="hint a05-sync-sub">
            <Status kind={SYNC_KIND[s.state]}>{SYNC_LABEL[s.state]}</Status>
            <span>마지막 저장 성공: {formatDayTime(s.last_synced_at)}</span>
          </p>
          {parts && (
            <>
              {parts.posts > 0 && (
                <div className="a05-bar" aria-hidden="true">
                  {PARTS.filter((p) => parts[p.key] > 0).map((p) => (
                    <i key={p.key} className={`is-${p.key}`} style={{ flexGrow: parts[p.key] }} />
                  ))}
                </div>
              )}
              <dl className="lines a05-counts">
                {PARTS.map((p) => (
                  <div key={p.key}>
                    <dt>
                      <Status kind={parts[p.key] > 0 ? p.kind : 'muted'}>{p.label}</Status>
                    </dt>
                    <dd>{parts[p.key]}개</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {(c?.failed ?? 0) + (c?.review_required ?? 0) > 0 && (
            <div className="callout">
              <div>
                <h2 className="callout-title">저장하지 못한 글은 작업 목록에서 다시 시도할 수 있습니다</h2>
                <p>글마다 자세한 내용은 글 화면의 ‘Drive 저장 상태’에 있습니다.</p>
              </div>
              {hasJobs && (
                <Link className="btn" to="/jobs">
                  작업 목록 열기
                </Link>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
