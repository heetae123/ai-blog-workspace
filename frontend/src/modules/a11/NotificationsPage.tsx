import { useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { safeInternalPath } from '../../shared/navigation'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { getNotifications, markAllRead, markRead } from './api'
import { NOTIFICATION_KIND_LABEL, SEVERITY_BADGE, SEVERITY_LABEL } from './util'
import { errorMessage } from '../../shared/api/messages'
import './a11.css'

export default function NotificationsPage() {
  const qc = useQueryClient()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const q = useInfiniteQuery({
    queryKey: ['notifications', 'list', unreadOnly],
    queryFn: ({ pageParam, signal }) => getNotifications(unreadOnly, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] })
  const one = useMutation({
    mutationFn: markRead,
    onSuccess: refresh,
    onError: (e) => setFailure(errorMessage(e)),
  })
  const all = useMutation({
    mutationFn: markAllRead,
    onSuccess: refresh,
    onError: (e) => setFailure(errorMessage(e)),
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const unread = q.data?.pages[0]?.unread_count ?? 0

  return (
    <div className="page a11-page">
      <h1 className="page-title">알림</h1>
      <p className="text page-lead">
        {q.data ? (unread > 0 ? `읽지 않은 알림 ${unread}개` : '읽지 않은 알림이 없습니다.') : '작업 결과와 시스템 소식을 모아 보여 줍니다.'}
      </p>
      {failure && (
        <Banner kind="error" onDismiss={() => setFailure(null)}>
          {failure}
        </Banner>
      )}
      <div className="actions a11-section">
        <button type="button" className="btn" aria-pressed={unreadOnly} onClick={() => setUnreadOnly((v) => !v)}>
          {unreadOnly ? '전체 알림 보기' : '읽지 않은 알림만 보기'}
        </button>
        <button type="button" className="btn" disabled={unread === 0 || all.isPending} onClick={() => all.mutate()}>
          모두 읽음으로 표시
        </button>
      </div>
      {q.isPending && <LoadingState />}
      {q.isError && !q.data && <ErrorState error={q.error} onRetry={() => void q.refetch()} action={<Link className="btn btn-quiet a11-link" to="/">홈으로 이동</Link>} />}
      {q.data && items.length === 0 && (
        <EmptyState title={unreadOnly ? '읽지 않은 알림이 없습니다.' : '알림이 없습니다.'}>
          작업이 실패하거나 확인이 필요할 때 여기에 알려 드립니다.
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a11-list a11-list-single" aria-label="알림 목록">
          {items.map((n) => {
            const target = n.target ? safeInternalPath(n.target, '') : ''
            return (
              <li key={n.id} className={`card a11-item${n.read ? '' : ' a11-item-unread'}`}>
                <div className="a11-meta">
                  <span className={`badge ${SEVERITY_BADGE[n.severity]}`}>{SEVERITY_LABEL[n.severity]}</span>
                  <span className="badge badge-muted">{NOTIFICATION_KIND_LABEL[n.kind]}</span>
                  {!n.read && <span className="badge badge-ok">읽지 않음</span>}
                  <span className="text">{formatDateTime(n.created_at)}</span>
                </div>
                <h2 className="a11-item-title">{n.title}</h2>
                <p className="a11-message">{n.message}</p>
                <div className="actions">
                  {target && (
                    <Link
                      className="btn a11-link"
                      to={target}
                      onClick={() => {
                        if (!n.read) one.mutate(n.id)
                      }}
                    >
                      열기
                    </Link>
                  )}
                  {!n.read && (
                    <button type="button" className="btn btn-quiet" aria-label={`${n.title} 읽음으로 표시`} disabled={one.isPending} onClick={() => one.mutate(n.id)}>
                      읽음으로 표시
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            더 보기
          </button>
        </div>
      )}
    </div>
  )
}
