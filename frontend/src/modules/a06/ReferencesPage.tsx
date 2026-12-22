import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../app/shell/icons'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import type { Reference, ReferenceType } from './api'
import { a06Keys, useReferenceList } from './hooks'
import { ReferenceCreateDialog, ReferenceDeleteDialog, ReferenceEditDialog } from './ReferenceDialogs'
import { ReferenceTarget, ReferenceTypeBadge } from './ReferenceParts'
import { REFERENCE_TYPE_LABEL } from './util'
import './a06.css'

type Notice = { kind: 'success' | 'info'; text: string }

export default function ReferencesPage() {
  const queryClient = useQueryClient()
  const [type, setType] = useState<ReferenceType | ''>('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Reference | null>(null)
  const [deleting, setDeleting] = useState<Reference | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)

  const list = useReferenceList({ q: q || undefined, type: type || undefined })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const filtered = Boolean(q || type)
  const refresh = () => queryClient.invalidateQueries({ queryKey: a06Keys.root })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setQ(search.trim())
  }

  return (
    <div className="page a06">
      <div className="page-head">
        <div>
          <h1 className="page-title">참고 자료</h1>
          <p className="text page-lead a06-lead">글을 쓸 때 참고한 웹 주소, 파일, Drive 문서를 모아 두고 글에 연결합니다.</p>
        </div>
        <button type="button" className="btn" onClick={() => setCreating(true)}>
          참고 자료 추가
        </button>
      </div>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}

      <div className="a06-tools">
        <form className="find" role="search" aria-label="참고 자료 찾기" onSubmit={submit}>
          <Glyph name="search" size={20} />
          <input type="search" aria-label="참고 자료 검색" placeholder="참고 자료 검색" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} />
          <button type="submit">검색</button>
        </form>
        <div className="pick">
          <label htmlFor="a06-rtype">종류</label>
          <select id="a06-rtype" value={type} onChange={(e) => setType(e.target.value as ReferenceType | '')}>
            <option value="">전체</option>
            {(Object.keys(REFERENCE_TYPE_LABEL) as ReferenceType[]).map((t) => (
              <option key={t} value={t}>
                {REFERENCE_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {list.isPending && <LoadingState />}
      {list.isError && (
        <ErrorState
          error={list.error}
          onRetry={() => void list.refetch()}
          action={
            <Link className="btn btn-quiet" to="/">
              홈으로
            </Link>
          }
        />
      )}
      {list.data && items.length === 0 && (
        <EmptyState
          title={filtered ? '조건에 맞는 참고 자료가 없습니다.' : '아직 참고 자료가 없습니다.'}
          action={
            filtered ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setQ('')
                  setSearch('')
                  setType('')
                }}
              >
                조건 지우기
              </button>
            ) : (
              <button type="button" className="btn" onClick={() => setCreating(true)}>
                참고 자료 추가
              </button>
            )
          }
        >
          {filtered ? '검색어나 종류를 바꿔 보세요.' : '웹 주소나 파일을 첫 참고 자료로 등록해 보세요.'}
        </EmptyState>
      )}
      {items.length > 0 && (
        <div className="a06-table">
          <div className="a06-ref a06-ref-head" aria-hidden="true">
            <span>제목</span>
            <span>종류</span>
            <span>여는 곳</span>
            <span>연결한 글</span>
            <span />
          </div>
          <ul className="a06-refs" aria-label="참고 자료 목록">
            {items.map((r) => (
              <li key={r.id} className="a06-ref">
                <div className="a06-ref-name">
                  <Icon name={r.type === 'DRIVE_FILE' ? 'drive' : r.type === 'FILE' ? 'posts' : 'reference'} />
                  <div>
                    <Link to={`/references/${r.id}`}>{r.title.trim() === '' ? '제목 없음' : r.title}</Link>
                    <span className="hint a06-wrap">{r.source || '출처 없음'}</span>
                  </div>
                </div>
                <ReferenceTypeBadge type={r.type} />
                <div className="a06-ref-target">
                  <ReferenceTarget reference={r} />
                </div>
                <span className={r.post_count > 0 ? '' : 'a06-none'}>
                  <span className="sr-only">연결한 글 </span>
                  {r.post_count > 0 ? `글 ${r.post_count}개` : '없음'}
                </span>
                <div className="actions">
                  <button type="button" className="btn btn-link" aria-label={`수정 ${r.title}`} onClick={() => setEditing(r)}>
                    수정
                  </button>
                  <button type="button" className="btn btn-link is-muted" aria-label={`삭제 ${r.title}`} onClick={() => setDeleting(r)}>
                    삭제
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {list.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn btn-link" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}

      {creating && (
        <ReferenceCreateDialog
          onClose={() => setCreating(false)}
          onSaved={async (r) => {
            setCreating(false)
            await refresh()
            setNotice({ kind: 'success', text: `‘${r.title}’ 참고 자료를 추가했습니다.` })
          }}
        />
      )}
      {editing && (
        <ReferenceEditDialog
          reference={editing}
          onClose={() => setEditing(null)}
          onSaved={async (r) => {
            setEditing(null)
            await refresh()
            setNotice({ kind: 'success', text: `‘${r.title}’ 참고 자료를 수정했습니다.` })
          }}
        />
      )}
      {deleting && (
        <ReferenceDeleteDialog
          reference={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={async () => {
            const title = deleting.title
            setDeleting(null)
            await refresh()
            setNotice({ kind: 'success', text: `‘${title}’ 참고 자료를 삭제했습니다.` })
          }}
        />
      )}
    </div>
  )
}
