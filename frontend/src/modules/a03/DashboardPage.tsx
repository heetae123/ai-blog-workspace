import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { getDashboard, type Post } from './api'
import { a03Keys, usePostPath } from './hooks'
import { NewPostDialog } from './NewPostDialog'
import { SetupChecklist } from './SetupChecklist'
import { postTitle } from './util'
import './a03.css'

const MAX_ITEMS = 5
const MAX_RESUME = 3

function PostLinks({ title, posts, empty, moreTo, max = MAX_ITEMS, toEditor = false }: { title: string; posts: readonly Post[]; empty: string; moreTo: string; max?: number; toEditor?: boolean }) {
  const postPath = usePostPath()
  const shown = posts.slice(0, max)
  return (
    <section className="card" aria-labelledby={`a03-dash-${moreTo}`}>
      <h2 id={`a03-dash-${moreTo}`} className="card-title">
        {title}
      </h2>
      {shown.length === 0 ? (
        <p className="text hint">{empty}</p>
      ) : (
        <ul className="a03-dash-list">
          {shown.map((p) => (
            <li key={p.id}>
              <Link className="a03-dash-link" to={toEditor ? postPath(p.id) : `/posts/${p.id}`}>
                <span className="a03-dash-title">{postTitle(p)}</span>
                <span className="hint">{formatDateTime(p.updated_at)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link className="btn btn-quiet" to={moreTo}>
        전체 보기
      </Link>
    </section>
  )
}

export default function DashboardPage() {
  const dash = useQuery({ queryKey: [...a03Keys.root, 'dashboard'], queryFn: ({ signal }) => getDashboard(signal) })
  const [creating, setCreating] = useState(false)
  const d = dash.data
  return (
    <div className="page">
      <h1 className="page-title">홈</h1>
      <p className="text page-lead">내 글의 현황과 이어서 작성할 글을 한눈에 봅니다.</p>
      <div className="actions a03-toolbar">
        <button type="button" className="btn" onClick={() => setCreating(true)}>
          새 글 쓰기
        </button>
      </div>
      <SetupChecklist dashboard={d} />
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
      {d && d.total === 0 && d.recent.length === 0 && (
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
      {d && (d.total > 0 || d.recent.length > 0) && (
        <>
          <dl className="a03-stats" aria-label="글 현황">
            <div className="card a03-stat">
              <dt>전체 글</dt>
              <dd>{d.total}</dd>
            </div>
            <div className="card a03-stat">
              <dt>작성 중</dt>
              <dd>{d.draft}</dd>
            </div>
            <div className="card a03-stat">
              <dt>현재 내용 발행됨</dt>
              <dd>{d.published_current}</dd>
            </div>
          </dl>
          <div className="a03-dash-grid">
            <PostLinks title="이어 쓰기" posts={d.drafts} empty="작성 중인 글이 없습니다." moreTo="/posts/drafts" max={MAX_RESUME} toEditor />
            <PostLinks title="최근 수정한 글" posts={d.recent} empty="최근 수정한 글이 없습니다." moreTo="/posts" />
          </div>
        </>
      )}
      {creating && <NewPostDialog onClose={() => setCreating(false)} />}
    </div>
  )
}
