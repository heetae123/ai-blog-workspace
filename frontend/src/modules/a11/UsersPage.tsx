import { useSearchParams } from 'react-router'
import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { useMe } from '../../shared/api/queries'
import { messageForCode } from '../../shared/api/messages'
import { formatDateTime } from '../../shared/format'
import { Banner, EmptyState, LoadingState } from '../../shared/ui/StateViews'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { getUsers, patchUser, type AccountItem, type UserPatch } from './api'
import { AdminError } from './Common'
import { ROLE_LABEL, adminErrorMessage } from './util'
import './a11.css'

interface Pending {
  user: AccountItem
  patch: UserPatch
}

function describe(p: Pending): { title: string; body: string; confirm: string; danger: boolean } {
  const who = p.user.email
  if (p.patch.active === false)
    return { title: '계정 비활성화', body: `${who} 계정을 비활성화합니다. 이 사용자는 즉시 로그아웃되고 다시 로그인할 수 없습니다.`, confirm: '비활성화', danger: true }
  if (p.patch.active === true)
    return { title: '계정 활성화', body: `${who} 계정을 다시 활성화합니다.`, confirm: '활성화', danger: false }
  if (p.patch.role === 'ADMIN')
    return { title: '관리자 권한 부여', body: `${who} 계정에 관리자 권한을 부여합니다. 모든 사용자 정보와 시스템 로그를 볼 수 있게 됩니다.`, confirm: '관리자로 변경', danger: true }
  return { title: '관리자 권한 해제', body: `${who} 계정을 일반 사용자로 바꿉니다.`, confirm: '일반 사용자로 변경', danger: true }
}

/** Server 409 text is shown as sent; known codes use the shared Korean wording. */
function patchError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return messageForCode(err.code) ?? err.message
  return adminErrorMessage(err)
}

export default function UsersPage() {
  const [params] = useSearchParams()
  const owner = params.get('owner')
  const me = useMe()
  const qc = useQueryClient()
  const [pending, setPending] = useState<Pending | null>(null)
  const [result, setResult] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const q = useInfiniteQuery({
    queryKey: ['a11', 'users'],
    queryFn: ({ pageParam, signal }) => getUsers(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const m = useMutation({
    mutationFn: (p: Pending) => patchUser(p.user.id, p.patch),
    onSuccess: async () => {
      setResult({ kind: 'success', text: '변경했습니다.' })
      await qc.invalidateQueries({ queryKey: ['a11', 'users'] })
    },
    onError: (err) => setResult({ kind: 'error', text: patchError(err) }),
    onSettled: () => setPending(null),
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const selected = owner && items.find(u=>u.id===owner)
  const selfId = me.data?.id
  const info = pending ? describe(pending) : null

  return (
    <div className="page a11-page">
      <h1 className="page-title">사용자 관리</h1>
      <p className="text page-lead">권한과 활성 상태를 바꿀 수 있습니다. 마지막 관리자는 바꿀 수 없고, 계정을 만들거나 지우는 기능은 없습니다.</p>
      {result && (
        <Banner kind={result.kind} onDismiss={() => setResult(null)}>
          {result.text}
        </Banner>
      )}
      {q.isPending && <LoadingState />}
      {q.isError && !q.data && <AdminError error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && items.length === 0 && <EmptyState title="등록된 사용자가 없습니다." />}
      {owner && <p className="a11-section hint">{selected ? '작업 소유자를 목록 맨 위에 표시했습니다.' : q.hasNextPage?'더 보기를 눌러 작업 소유자를 찾을 수 있습니다.':q.data?'작업 소유자를 찾지 못했습니다.':''}</p>}
      {items.length > 0 && (
        <ul className="a11-list" aria-label="사용자 목록">
          {(selected ? [selected,...items.filter(u=>u.id!==owner)] : items).map((u) => {
            const self = u.id === selfId
            return (
              <li key={u.id} className="card a11-item">
                <h2 className="a11-item-title">{u.email} {owner===u.id && <span className="badge badge-warn">작업 소유자</span>}</h2>
                <div className="a11-meta">
                  <span className={`badge ${u.role === 'ADMIN' ? 'badge-warn' : 'badge-muted'}`}>{ROLE_LABEL[u.role]}</span>
                  <span className={`badge ${u.active ? 'badge-ok' : 'badge-error'}`}>{u.active ? '사용 중' : '비활성'}</span>
                  {self && <span className="badge badge-muted">나</span>}
                </div>
                <dl className="rows">
                  <div className="row">
                    <dt>가입일</dt>
                    <dd>{formatDateTime(u.created_at)}</dd>
                  </div>
                  <div className="row">
                    <dt>마지막 로그인</dt>
                    <dd>{formatDateTime(u.last_login_at)}</dd>
                  </div>
                </dl>
                <div className="actions">
                  <button
                    type="button"
                    className="btn"
                    aria-label={`${u.email} ${u.role === 'ADMIN' ? '일반 사용자로 변경' : '관리자로 변경'}`}
                    onClick={() => setPending({ user: u, patch: { role: u.role === 'ADMIN' ? 'USER' : 'ADMIN' } })}
                  >
                    {u.role === 'ADMIN' ? '일반 사용자로 변경' : '관리자로 변경'}
                  </button>
                  {!(self && u.active) && (
                    <button
                      type="button"
                      className={`btn${u.active ? ' btn-danger' : ''}`}
                      aria-label={`${u.email} ${u.active ? '비활성화' : '활성화'}`}
                      onClick={() => setPending({ user: u, patch: { active: !u.active } })}
                    >
                      {u.active ? '비활성화' : '활성화'}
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
      {pending && info && (
        <ConfirmDialog
          title={info.title}
          onCancel={() => setPending(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setPending(null) },
            { label: info.confirm, kind: info.danger ? 'danger' : 'primary', disabled: m.isPending, onClick: () => m.mutate(pending) },
          ]}
        >
          <p className="text a11-wrap">{info.body}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
