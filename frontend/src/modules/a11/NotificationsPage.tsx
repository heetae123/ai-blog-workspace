import { useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { formatDayTime } from '../../shared/format'
import { safeInternalPath } from '../../shared/navigation'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Status, type StatusKind } from '../../shared/ui/Status'
import { getNotifications, markAllRead, markRead, type NotificationItem } from './api'
import { NOTIFICATION_KIND_LABEL, SEVERITY_LABEL } from './util'
import { errorMessage } from '../../shared/api/messages'
import './a11.css'

function noteKind(n: NotificationItem): StatusKind {
  if (n.severity === 'ERROR') return 'error'
  if (n.severity === 'WARNING') return 'warn'
  return n.kind === 'JOB_DONE' ? 'ok' : 'muted'
}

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
      <div className="page-head">
        <div>
          <h1 className="page-title">알림</h1>
          <p className="text page-lead a11-lead">
            {q.data ? (unread > 0 ? `읽지 않은 알림 ${unread}개` : '읽지 않은 알림이 없습니다.') : '작업 결과와 시스템 소식을 모아 보여 줍니다.'}
          </p>
        </div>
        <div className="actions">
          <div className="seg" role="group" aria-label="알림 걸러 보기">
            <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
              전체
            </button>
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
              읽지 않음
            </button>
          </div>
          <button type="button" className="btn btn-quiet" disabled={unread === 0 || all.isPending} onClick={() => all.mutate()}>
            모두 읽음으로 표시
          </button>
        </div>
      </div>
      {failure && (
        <Banner kind="error" onDismiss={() => setFailure(null)}>
          {failure}
        </Banner>
      )}
      {q.isPending && <LoadingState />}
      {q.isError && !q.data && <ErrorState error={q.error} onRetry={() => void q.refetch()} action={<Link className="btn btn-quiet a11-link" to="/">홈으로 이동</Link>} />}
      {q.data && items.length === 0 && (
        <EmptyState title={unreadOnly ? '읽지 않은 알림이 없습니다.' : '알림이 없습니다.'}>
          작업이 실패하거나 확인이 필요할 때 여기에 알려 드립니다.
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a11-notes" aria-label="알림 목록">
          {items.map((n) => {
            const target = n.target ? safeInternalPath(n.target, '') : ''
            return (
              <li key={n.id} className={`a11-note${n.read ? '' : ' is-unread'}`}>
                <Status kind={noteKind(n)}>
                  <span className="sr-only">{SEVERITY_LABEL[n.severity]}, </span>
                  {NOTIFICATION_KIND_LABEL[n.kind]}
                </Status>
                <div className="a11-note-main">
                  <h2 className="a11-item-title">{n.title}</h2>
                  <p className="a11-message">{n.message}</p>
                  <p className="hint">
                    <time dateTime={n.created_at}>{formatDayTime(n.created_at)}</time>
                    {!n.read && ' · 읽지 않음'}
                  </p>
                </div>
                <div className="actions a11-note-actions">
                  {!n.read && (
                    <button type="button" className="btn btn-link" aria-label={`${n.title} 읽음으로 표시`} disabled={one.isPending} onClick={() => one.mutate(n.id)}>
                      읽음으로 표시
                    </button>
                  )}
                  {target && (
                    <Link
                      className={n.read ? 'btn btn-quiet' : 'btn'}
                      to={target}
                      aria-label={`열기, ${n.title}`}
                      onClick={() => {
                        if (!n.read) one.mutate(n.id)
                      }}
                    >
                      열기
                    </Link>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn btn-link" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            더 보기
          </button>
        </div>
      )}
    </div>
  )
}
