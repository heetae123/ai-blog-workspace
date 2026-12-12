import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { listPostsForPicker } from './api'
import { pickerPublishLabel } from './util'

const EDITING_LABEL = { DRAFT: '작성 중', ACTIVE: '작성 완료' } as const

/** "Pick a post to publish": the way into the publish flow from the menu (no dead end without ?post_id). */
export function PostPicker() {
  const searchId = useId()
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300)
    return () => clearTimeout(t)
  }, [text])

  const list = useInfiniteQuery({
    queryKey: ['a07', 'picker', q],
    queryFn: ({ pageParam, signal }) => listPostsForPicker({ q, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []

  return (
    <section className="card a07-section" aria-labelledby="a07-picker-title">
      <h2 id="a07-picker-title" className="card-title">
        발행할 글 고르기
      </h2>
      <div className="field">
        <label htmlFor={searchId}>글 검색</label>
        <input id={searchId} type="search" value={text} placeholder="제목이나 내용으로 찾기" onChange={(e) => setText(e.target.value)} />
      </div>
      {list.isPending && <LoadingState />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && (
        <EmptyState
          title={q ? '검색 결과가 없습니다.' : '아직 글이 없습니다.'}
          action={
            q ? undefined : (
              <Link className="btn" to="/posts/new">
                새 글 쓰기
              </Link>
            )
          }
        >
          {q ? '다른 검색어로 찾아 보세요.' : '글을 먼저 쓰면 여기서 골라 발행할 수 있습니다.'}
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a07-picker-list" aria-label="발행할 수 있는 글">
          {items.map((p) => {
            const title = p.title.trim() === '' ? '제목 없음' : p.title
            const pub = pickerPublishLabel(p)
            return (
              <li key={p.id} className="a07-picker-item">
                <div className="a07-picker-main">
                  <p className="a07-picker-title a07-wrap">{title}</p>
                  <p className="a07-picker-badges">
                    <span className={`badge ${p.editing_state === 'DRAFT' ? 'badge-warn' : 'badge-ok'}`}>{EDITING_LABEL[p.editing_state]}</span>{' '}
                    <span className={`badge badge-${pub.kind}`}>{pub.text}</span>
                  </p>
                </div>
                {p.revision < 1 ? (
                  <span className="hint">저장된 내용이 없어 발행할 수 없습니다.</span>
                ) : (
                  <Link className="btn" to={`/publish/github?post_id=${p.id}`} aria-label={`${title} 발행하기`}>
                    발행하기
                  </Link>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn btn-quiet" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
    </section>
  )
}
