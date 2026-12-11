import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { linkReference, unlinkReference } from './api'
import { a06Keys, usePostInfo, usePostReferences, useReferenceList } from './hooks'
import { ReferenceTarget, ReferenceTypeBadge } from './ReferenceParts'
import { a06Error, isNotFound } from './util'
import './a06.css'

type Notice = { kind: 'success' | 'error'; text: string }

export default function PostReferencesPage() {
  const { postId = '' } = useParams()
  const queryClient = useQueryClient()
  const post = usePostInfo(postId)
  const linked = usePostReferences(postId)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const library = useReferenceList({ q: q || undefined }, Boolean(post.data))
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  if (post.isPending) return <div className="page a06"><LoadingState /></div>
  if (post.isError || !post.data) {
    return (
      <div className="page a06">
        <ErrorState
          error={post.error}
          message={isNotFound(post.error) ? '글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.' : undefined}
          onRetry={isNotFound(post.error) ? undefined : () => void post.refetch()}
          action={
            <Link className="btn btn-quiet" to="/posts">
              게시글 목록으로
            </Link>
          }
        />
      </div>
    )
  }

  const title = post.data.title.trim() === '' ? '제목 없음' : post.data.title
  const linkedItems = linked.data?.pages.flatMap((p) => p.items) ?? []
  const linkedIds = new Set(linkedItems.map((r) => r.id))
  const libraryItems = (library.data?.pages.flatMap((p) => p.items) ?? []).filter((r) => !linkedIds.has(r.id))
  const refresh = () => queryClient.invalidateQueries({ queryKey: [...a06Keys.root, 'post-refs'] })

  const run = async (id: string, work: () => Promise<void>, success: string) => {
    setBusyId(id)
    setNotice(null)
    try {
      await work()
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: [...a06Keys.root, 'references'] })])
      setNotice({ kind: 'success', text: success })
    } catch (err) {
      setNotice({ kind: 'error', text: a06Error(err) })
    } finally {
      setBusyId(null)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setQ(search.trim())
  }

  return (
    <div className="page a06">
      <p>
        <Link className="btn btn-quiet" to={`/posts/${postId}`}>
          글로 돌아가기
        </Link>
      </p>
      <h1 className="page-title">참고 자료 연결</h1>
      <p className="text page-lead a06-wrap">‘{title}’ 글에 참고한 자료를 묶어 둡니다. 연결은 글 본문에 나타나지 않고 발행되지도 않습니다.</p>
      {post.data.trashed && <Banner kind="info">휴지통에 있는 글입니다. 연결을 바꾸려면 먼저 글을 복원해 주세요.</Banner>}
      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}

      <section className="card a06-section" aria-label="연결된 자료">
        <h2 className="card-title">연결된 자료</h2>
        {linked.isPending && <LoadingState />}
        {linked.isError && <ErrorState error={linked.error} onRetry={() => void linked.refetch()} />}
        {linked.data && linkedItems.length === 0 && <EmptyState title="아직 연결된 자료가 없습니다.">아래 ‘자료 보관함’에서 골라 연결해 보세요.</EmptyState>}
        {linkedItems.length > 0 && (
          <ul className="a06-linklist" aria-label="연결된 자료 목록">
            {linkedItems.map((r) => (
              <li key={r.id} className="a06-linkrow">
                <div className="a06-linkrow-main">
                  <Link to={`/references/${r.id}`} className="a06-card-link">
                    {r.title.trim() === '' ? '제목 없음' : r.title}
                  </Link>
                  <div className="a06-meta">
                    <ReferenceTypeBadge type={r.type} />
                  </div>
                  <p className="text">
                    <ReferenceTarget reference={r} />
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-label={`연결 해제 ${r.title}`}
                  disabled={busyId === r.id || post.data.trashed}
                  onClick={() => void run(r.id, () => unlinkReference(postId, r.id), `‘${r.title}’ 연결을 해제했습니다. 자료는 보관함에 남아 있습니다.`)}
                >
                  연결 해제
                </button>
              </li>
            ))}
          </ul>
        )}
        {linked.hasNextPage && (
          <div className="actions">
            <button type="button" className="btn" onClick={() => void linked.fetchNextPage()}>
              더 보기
            </button>
          </div>
        )}
      </section>

      <section className="card a06-section" aria-label="자료 보관함">
        <h2 className="card-title">자료 보관함에서 추가</h2>
        <form className="a06-filters" role="search" aria-label="보관함 자료 찾기" onSubmit={submit}>
          <div className="field">
            <label htmlFor="a06-pq">보관함 검색</label>
            <div className="a06-search-row">
              <input id="a06-pq" type="search" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} />
              <button type="submit" className="btn">
                검색
              </button>
            </div>
          </div>
        </form>
        {library.isPending && <LoadingState />}
        {library.isError && <ErrorState error={library.error} onRetry={() => void library.refetch()} />}
        {library.data && libraryItems.length === 0 && (
          <EmptyState
            title={q ? '조건에 맞는 자료가 없습니다.' : '연결할 수 있는 자료가 없습니다.'}
            action={
              <Link className="btn" to="/references">
                참고 자료 만들기
              </Link>
            }
          >
            {q ? '검색어를 바꿔 보세요.' : '이미 모두 연결했거나 보관함이 비어 있습니다.'}
          </EmptyState>
        )}
        {libraryItems.length > 0 && (
          <ul className="a06-linklist" aria-label="보관함 자료 목록">
            {libraryItems.map((r) => (
              <li key={r.id} className="a06-linkrow">
                <div className="a06-linkrow-main">
                  <span className="a06-wrap">{r.title.trim() === '' ? '제목 없음' : r.title}</span>
                  <div className="a06-meta">
                    <ReferenceTypeBadge type={r.type} />
                    {r.source && <span className="hint a06-wrap">{r.source}</span>}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label={`연결 ${r.title}`}
                  disabled={busyId === r.id || post.data.trashed}
                  onClick={() => void run(r.id, () => linkReference(postId, r.id), `‘${r.title}’을(를) 글에 연결했습니다.`)}
                >
                  연결
                </button>
              </li>
            ))}
          </ul>
        )}
        {library.hasNextPage && (
          <div className="actions">
            <button type="button" className="btn" disabled={library.isFetchingNextPage} onClick={() => void library.fetchNextPage()}>
              더 보기
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
