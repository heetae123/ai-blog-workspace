import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useCategories } from '../../shared/api/queries'
import { formatShortDate } from '../../shared/format'
import { categoryLabel, EDITING_LABEL, postTitle, publishLabel } from '../../shared/posts'
import { Glyph } from '../../shared/ui/Glyph'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Status } from '../../shared/ui/Status'
import { listPosts, type Post } from './api'
import { a07Keys } from './hooks'

/** Choose the post to publish without leaving this screen. */
export function PublishPicker() {
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const categories = useCategories()
  const list = useInfiniteQuery({
    queryKey: a07Keys.posts(q),
    queryFn: ({ pageParam, signal }) => listPosts({ q: q || undefined, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const search = (e: FormEvent) => {
    e.preventDefault()
    setQ(text.trim())
  }

  return (
    <section aria-labelledby="a07-pick-title">
      <h2 id="a07-pick-title" className="a07-h2">
        발행할 글 고르기
      </h2>
      <form className="find" role="search" onSubmit={search}>
        <Glyph name="search" size={20} />
        <input type="search" aria-label="발행할 글 검색" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} placeholder="제목이나 내용으로 찾기" />
        <button type="submit">검색</button>
      </form>
      {list.isPending && <LoadingState />}
      {list.isError && items.length === 0 && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && items.length === 0 && (
        <p className="text a07-none">
          {q ? `‘${q}’에 맞는 글이 없습니다.` : '아직 쓴 글이 없습니다.'}{' '}
          {q ? (
            <button
              type="button"
              className="btn btn-link"
              onClick={() => {
                setText('')
                setQ('')
              }}
            >
              검색 지우기
            </button>
          ) : (
            <Link className="btn btn-link" to="/posts/new">
              새 글 쓰기
            </Link>
          )}
        </p>
      )}
      {items.length > 0 && (
        <ul className="a07-picks" aria-label="발행할 글">
          {items.map((p) => (
            <Row key={p.id} post={p} category={categoryLabel(p.category_id, categories.data ?? [])} />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <button type="button" className="btn btn-link" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
          {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
        </button>
      )}
      {list.isFetchNextPageError && (
        <p className="field-error" role="alert">
          글을 더 불러오지 못했습니다. 다시 눌러 주세요.
        </p>
      )}
    </section>
  )
}

function Row({ post, category }: { post: Post; category: string }) {
  const publish = publishLabel(post)
  const title = postTitle(post)
  const label = post.published_revision === null ? '발행하기' : publish.kind === 'warn' ? '다시 발행' : '발행 상태'
  return (
    <li className="a07-pick">
      <div className="a07-pick-main">
        <h3 className="a07-pick-title">{title}</h3>
        <p className="hint">
          {category} · {formatShortDate(post.updated_at)} 수정
        </p>
      </div>
      {post.revision < 1 ? (
        <p className="hint">저장된 내용이 없어 발행할 수 없습니다</p>
      ) : (
        <>
          <span className="a07-pick-states">
            <Status kind={post.editing_state === 'DRAFT' ? 'now' : 'ok'}>{EDITING_LABEL[post.editing_state]}</Status>
            <Status kind={publish.kind} title={publish.text}>
              {publish.short}
            </Status>
          </span>
          <Link className="btn btn-next" to={`/publish/github?post_id=${post.id}`} aria-label={`${label}, ${title}`}>
            {label}
          </Link>
        </>
      )}
    </li>
  )
}
