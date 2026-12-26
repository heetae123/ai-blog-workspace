import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useDashboard } from '../../shared/api/queries'
import { ASK_ROUTE_ID } from '../../shared/ask'
import { formatDateTime, formatShortDate } from '../../shared/format'
import { AskBox } from '../../shared/ui/AskBox'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import type { Category, Post } from './api'
import { useCategories, useHasRoute, useNextStep } from './hooks'
import { NewPostDialog } from './NewPostDialog'
import { EditingStatus, NextStepLink, PublishStatus, SyncStatus } from './PostRow'
import { categoryLabel, postTitle } from './util'
import './a03.css'

const MAX_ITEMS = 5

function Meta({ post, categories }: { post: Post; categories: readonly Category[] }) {
  return (
    <span className="hint" title={formatDateTime(post.updated_at)}>
      {categoryLabel(post.category_id, categories)} · {formatShortDate(post.updated_at)} 수정
    </span>
  )
}

function Hero({ post, categories }: { post: Post; categories: readonly Category[] }) {
  const next = useNextStep()(post)
  const draft = post.editing_state === 'DRAFT'
  return (
    <section className="a03-hero" aria-label={draft ? '마지막으로 쓰던 글' : '마지막으로 고친 글'}>
      <div className="a03-hero-text">
        <p className="a03-hero-label">{draft ? '마지막으로 쓰던 글' : '마지막으로 고친 글'}</p>
        <h2 className="a03-hero-title">
          <Link to={`/posts/${post.id}`}>{postTitle(post)}</Link>
        </h2>
        <p className="a03-hero-states">
          <Meta post={post} categories={categories} />
          <EditingStatus post={post} />
          <SyncStatus post={post} full />
          <PublishStatus post={post} />
        </p>
      </div>
      <Link className="btn a03-hero-go" to={next.to}>
        {next.label}
      </Link>
    </section>
  )
}

function PostLinks({ title, more, posts, categories, end }: { title: string; more: ReactNode; posts: readonly Post[]; categories: readonly Category[]; end: (post: Post) => ReactNode }) {
  return (
    <section className="a03-dash-section" aria-label={title}>
      <div className="a03-dash-head">
        <h2>{title}</h2>
        {more}
      </div>
      <ul className="a03-dash-list">
        {posts.map((p) => (
          <li key={p.id}>
            <div className="a03-main">
              <Link className="a03-dash-title" to={`/posts/${p.id}`}>
                {postTitle(p)}
              </Link>
              <Meta post={p} categories={categories} />
            </div>
            {end(p)}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The home page's post part (A01 renders it on `/` and adds the side column). The root and its blocks are laid out by
 * A01's grid there (`.a01-home`) and simply stack on /dashboard.
 */
export default function DashboardPage() {
  const dash = useDashboard()
  const categories = useCategories()
  const canAsk = useHasRoute(ASK_ROUTE_ID)
  const [creating, setCreating] = useState(false)
  const d = dash.data
  const cats = categories.data ?? []
  const last = d?.drafts[0] ?? d?.recent[0]
  const drafts = d?.drafts.slice(1, MAX_ITEMS) ?? []
  // A post is listed once: what is above is left out here.
  const above = new Set([last?.id, ...drafts.map((p) => p.id)])
  const recent = d?.recent.filter((p) => !above.has(p.id)).slice(0, MAX_ITEMS) ?? []
  return (
    <div className="page a03-home">
      <div className="page-head a03-home-head">
        <h1 className="page-title">홈</h1>
        {d && last && (
          <ul className="a03-counts" aria-label="글 현황">
            <li>
              <Link to="/posts">
                전체 글 <b>{d.total}</b>
              </Link>
            </li>
            <li>
              <Link to="/posts/drafts">
                작성 중 <b>{d.draft}</b>
              </Link>
            </li>
            <li>
              현재 내용 발행됨 <b>{d.published_current}</b>
            </li>
          </ul>
        )}
      </div>
      {last && canAsk && <AskBox />}
      {last && <Hero post={last} categories={cats} />}
      <div className="a03-home-main">
        {dash.isPending && <LoadingState />}
        {dash.isError && (
          <ErrorState
            error={dash.error}
            onRetry={() => void dash.refetch()}
            action={
              <Link className="btn btn-quiet" to="/posts">
                게시글 목록으로
              </Link>
            }
          />
        )}
        {d && !last && (
          <EmptyState
            title="아직 글이 없습니다."
            action={
              <button type="button" className="btn" onClick={() => setCreating(true)}>
                첫 글 쓰기
              </button>
            }
          >
            새 글을 쓰거나 Markdown 파일을 가져와 시작하세요.
          </EmptyState>
        )}
        {d && drafts.length > 0 && (
          <PostLinks
            title="작성 중인 다른 글"
            posts={drafts}
            categories={cats}
            more={
              <Link className="btn btn-link" to="/posts/drafts">
                작성 중 {d.draft}개 모두 보기
              </Link>
            }
            end={(p) => <NextStepLink post={p} />}
          />
        )}
        {recent.length > 0 && (
          <PostLinks
            title="최근 수정한 글"
            posts={recent}
            categories={cats}
            more={
              <Link className="btn btn-link" to="/posts">
                전체 글 보기
              </Link>
            }
            end={(p) => (p.editing_state === 'DRAFT' ? <EditingStatus post={p} /> : <PublishStatus post={p} />)}
          />
        )}
      </div>
      {creating && <NewPostDialog onClose={() => setCreating(false)} />}
    </div>
  )
}
