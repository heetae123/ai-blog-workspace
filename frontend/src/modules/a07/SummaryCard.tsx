import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Glyph } from '../../shared/ui/Glyph'
import { Status } from '../../shared/ui/Status'
import { formatDateTime } from '../../shared/format'
import { useSummary } from './hooks'
import { CONNECTION_KIND, CONNECTION_LABEL, OUTCOME_KIND, OUTCOME_LABEL, OPERATION_LABEL } from './util'

const COUNT_LABEL = [
  ['published_current', '최신 상태로 발행됨'],
  ['published_outdated', '발행 후 수정됨'],
  ['pr_open', 'PR 검토 대기'],
  ['pr_closed', 'PR 닫힘'],
  ['publishing', '처리하는 중'],
  ['failed', '실패'],
  ['review_required', '확인 필요'],
  ['unpublished', '철회됨'],
] as const

/** Publish overview (GET /publish/summary, database only), folded until the user asks for it. */
export function PublishSummaryCard({ open }: { open: boolean }) {
  const q = useSummary()
  const box = useRef<HTMLDetailsElement>(null)
  // Opened through the link "전체 발행 현황": bring it into view.
  useEffect(() => {
    if (open) box.current?.scrollIntoView?.()
  }, [open])
  return (
    <details ref={box} id="status" className="a07-fold a07-summary" open={open}>
      <summary>
        <span className="a07-fold-name">발행 현황 자세히</span>
        <Glyph name="chevron-down" />
      </summary>
      <section aria-label="GitHub 발행 현황">
      {q.isPending && <LoadingState />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <>
          <p className="text a07-wrap">
            <Status kind={CONNECTION_KIND[q.data.connection_status]}>{CONNECTION_LABEL[q.data.connection_status]}</Status>{' '}
            {q.data.destination ? `${q.data.destination.owner}/${q.data.destination.repo}@${q.data.destination.branch}` : '발행 대상이 아직 없습니다.'}
          </p>
          <dl className="a07-counts">
            {COUNT_LABEL.map(([k, label]) => (
              <div key={k} className="a07-count">
                <dt>{label}</dt>
                <dd>{q.data.counts[k]}</dd>
              </div>
            ))}
          </dl>
              <h3 className="a07-h3">최근 발행 기록</h3>
              {q.data.recent.length === 0 ? (
                <p className="hint">아직 발행 기록이 없습니다.</p>
              ) : (
                <ul className="a07-list">
                  {q.data.recent.map((e) => (
                    <li key={e.id} className="a07-item">
                      <Status kind={OUTCOME_KIND[e.outcome]}>{OUTCOME_LABEL[e.outcome]}</Status>
                      <span className="text a07-wrap">
                        {OPERATION_LABEL[e.operation]} · {e.title.trim() === '' ? '제목 없음' : e.title} · {formatDateTime(e.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
          <p className="hint">
            <Link className="btn btn-link" to="/publish/history">발행 이력 전체 보기</Link>
          </p>
        </>
      )}
      </section>
    </details>
  )
}
