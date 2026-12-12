import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { listPosts, patchPost, restorePost, trashPost, type EditingState, type Post, type PostFilters, type PostSort } from './api'
import { a03Keys, useCategories, useHasRoute, useTags } from './hooks'
import { NewPostDialog } from './NewPostDialog'
import { PostCard } from './PostCard'
import { a03Error, postTitle } from './util'
import './a03.css'

export type ListMode = 'all' | 'drafts' | 'trash'

const TITLES: Record<ListMode, string> = { all: '게시글', drafts: '작성 중인 글', trash: '휴지통' }

const SORT_LABEL: Record<Exclude<PostSort, 'RELEVANCE'>, string> = {
  UPDATED_DESC: '최근 수정순',
  CREATED_DESC: '만든 순',
  TITLE_ASC: '제목순',
}

interface UiFilters {
  category_id: string
  tag_id: string
  favorite: boolean
  archived: boolean
  editing_state: '' | EditingState
  sort: '' | PostSort
}
const NO_FILTERS: UiFilters = { category_id: '', tag_id: '', favorite: false, archived: false, editing_state: '', sort: '' }

const SORTS: readonly PostSort[] = ['UPDATED_DESC', 'CREATED_DESC', 'TITLE_ASC', 'RELEVANCE']

/** Filters live in the URL (`?category=<id>&tag=<id>...`) so a list view can be shared and back/forward restore it. */
function readFilters(sp: URLSearchParams): { q: string; ui: UiFilters } {
  const state = sp.get('state')
  const sort = sp.get('sort')
  return {
    q: sp.get('q') ?? '',
    ui: {
      category_id: sp.get('category') ?? '',
      tag_id: sp.get('tag') ?? '',
      favorite: sp.get('favorite') === '1',
      archived: sp.get('archived') === '1',
      editing_state: state === 'DRAFT' || state === 'ACTIVE' ? state : '',
      sort: SORTS.find((x) => x === sort) ?? '',
    },
  }
}

export function PostList({ mode }: { mode: ListMode }) {
  const queryClient = useQueryClient()
  const hasPurge = useHasRoute('a09.post-delete')
  const categories = useCategories()
  const tags = useTags()
  const [sp, setSp] = useSearchParams()
  const { q: appliedQ, ui } = readFilters(sp)
  const [searchText, setSearchText] = useState(appliedQ)
  // Keep the box in step with the URL (back/forward, reset) by adjusting state during render, not in an effect.
  const [syncedQ, setSyncedQ] = useState(appliedQ)
  if (syncedQ !== appliedQ) {
    setSyncedQ(appliedQ)
    setSearchText(appliedQ)
  }
  const setParams = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setSp(next)
  }
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Post | null>(null)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const filters: PostFilters = {
    q: appliedQ || undefined,
    category_id: ui.category_id || undefined,
    tag_id: ui.tag_id || undefined,
    favorite: ui.favorite ? true : undefined,
    archived: ui.archived ? true : undefined,
    trashed: mode === 'trash' ? true : undefined,
    editing_state: mode === 'drafts' ? 'DRAFT' : ui.editing_state || undefined,
    sort: ui.sort === 'RELEVANCE' && !appliedQ ? undefined : ui.sort || undefined,
  }
  const list = useInfiniteQuery({
    queryKey: [...a03Keys.root, 'posts', mode, filters],
    queryFn: ({ pageParam, signal }) => listPosts(filters, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const filtering = appliedQ !== '' || JSON.stringify(ui) !== JSON.stringify(NO_FILTERS)

  const refresh = () => queryClient.invalidateQueries({ queryKey: a03Keys.root })

  const submitSearch = (e: FormEvent) => {
    e.preventDefault()
    setParams({ q: searchText.trim() })
  }
  const resetAll = () => {
    setSearchText('')
    setSp(new URLSearchParams())
  }
  const run = async (post: Post, work: () => Promise<unknown>, success: string) => {
    setBusyId(post.id)
    setNotice(null)
    try {
      await work()
      await refresh()
      setNotice({ kind: 'success', text: success })
    } catch (err) {
      setNotice({ kind: 'error', text: a03Error(err) })
    } finally {
      setBusyId(null)
    }
  }
  const confirmDelete = async () => {
    const post = deleting
    setDeleting(null)
    if (post) await run(post, () => trashPost(post.id), `‘${postTitle(post)}’ 글을 휴지통으로 옮겼습니다. 휴지통에서 복원할 수 있습니다.`)
  }

  const cats = categories.data ?? []
  const topLevel = cats.filter((c) => c.parent_id === null)
  const catOptions = topLevel.flatMap((c) => [c, ...cats.filter((k) => k.parent_id === c.id)])

  return (
    <div className="page">
      <h1 className="page-title">{TITLES[mode]}</h1>
      {mode === 'trash' ? (
        <p className="text page-lead">휴지통의 글은 수정할 수 없고, 복원하면 다시 목록에 나타납니다. Google Drive와 GitHub에 있는 파일은 지워지지 않습니다.</p>
      ) : (
        <div className="actions a03-toolbar">
          <button type="button" className="btn" onClick={() => setCreating(true)}>
            새 글 쓰기
          </button>
          <Link className="btn btn-quiet" to="/posts/import">
            Markdown 파일 가져오기
          </Link>
          {mode === 'all' && (
            <Link className="btn btn-quiet" to="/posts/trash">
              휴지통 보기
            </Link>
          )}
        </div>
      )}

      <form className="a03-search" role="search" onSubmit={submitSearch}>
        <label htmlFor="a03-q" className="a03-label">
          제목·본문·태그 검색
        </label>
        <div className="a03-search-row">
          <input id="a03-q" type="search" maxLength={100} value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="검색어를 입력하세요" />
          <button type="submit" className="btn">
            검색
          </button>
        </div>
      </form>

      <div className="a03-filters">
        <div className="field">
          <label htmlFor="a03-f-cat">분류</label>
          <select id="a03-f-cat" value={ui.category_id} onChange={(e) => setParams({ category: e.target.value })}>
            <option value="">모든 분류</option>
            {catOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.parent_id ? `ㄴ ${c.name}` : c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="a03-f-tag">태그</label>
          <select id="a03-f-tag" value={ui.tag_id} onChange={(e) => setParams({ tag: e.target.value })}>
            <option value="">모든 태그</option>
            {(tags.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        {mode === 'all' && (
          <div className="field">
            <label htmlFor="a03-f-state">작성 상태</label>
            <select id="a03-f-state" value={ui.editing_state} onChange={(e) => setParams({ state: e.target.value })}>
              <option value="">전체</option>
              <option value="DRAFT">작성 중</option>
              <option value="ACTIVE">작성 완료</option>
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="a03-f-sort">정렬</label>
          <select id="a03-f-sort" value={ui.sort} onChange={(e) => setParams({ sort: e.target.value })}>
            <option value="">{appliedQ ? '기본 (관련도순)' : '기본 (최근 수정순)'}</option>
            {(Object.keys(SORT_LABEL) as (keyof typeof SORT_LABEL)[]).map((k) => (
              <option key={k} value={k}>
                {SORT_LABEL[k]}
              </option>
            ))}
            {appliedQ && <option value="RELEVANCE">관련도순</option>}
          </select>
        </div>
        {mode !== 'trash' && (
          <>
            <div className="field field-check">
              <input id="a03-f-fav" type="checkbox" checked={ui.favorite} onChange={(e) => setParams({ favorite: e.target.checked ? '1' : null })} />
              <label htmlFor="a03-f-fav">즐겨찾기만 보기</label>
            </div>
            <div className="field field-check">
              <input id="a03-f-arch" type="checkbox" checked={ui.archived} onChange={(e) => setParams({ archived: e.target.checked ? '1' : null })} />
              <label htmlFor="a03-f-arch">보관한 글만 보기</label>
            </div>
          </>
        )}
      </div>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}

      {list.isPending && <LoadingState label="글 목록을 불러오는 중…" />}
      {list.isError && (
        <ErrorState
          error={list.error}
          onRetry={() => void list.refetch()}
          action={
            filtering ? (
              <button type="button" className="btn btn-quiet" onClick={resetAll}>
                검색·필터 초기화
              </button>
            ) : (
              <Link className="btn btn-quiet" to="/">
                홈으로 이동
              </Link>
            )
          }
        />
      )}
      {list.data && items.length === 0 && (
        <EmptyState
          title={
            filtering
              ? '조건에 맞는 글이 없습니다.'
              : mode === 'trash'
                ? '휴지통이 비어 있습니다.'
                : mode === 'drafts'
                  ? '작성 중인 글이 없습니다.'
                  : '아직 글이 없습니다.'
          }
          action={
            filtering ? (
              <button type="button" className="btn" onClick={resetAll}>
                검색·필터 초기화
              </button>
            ) : mode === 'trash' ? (
              <Link className="btn" to="/posts">
                게시글 목록으로
              </Link>
            ) : (
              <button type="button" className="btn" onClick={() => setCreating(true)}>
                새 글 쓰기
              </button>
            )
          }
        >
          {filtering ? '검색어나 필터를 바꿔 보세요.' : mode === 'all' ? '새 글을 쓰거나 Markdown 파일을 가져와 시작하세요.' : undefined}
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a03-list" aria-label={`${TITLES[mode]} 목록`}>
          {items.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              categories={cats}
              tags={tags.data ?? []}
              actions={
                mode === 'trash' ? (
                  <>
                  <button
                    type="button"
                    className="btn"
                    disabled={busyId === post.id}
                    onClick={() => void run(post, () => restorePost(post.id), `‘${postTitle(post)}’ 글을 복원했습니다.`)}
                  
                  aria-label={`복원 ${postTitle(post)}`}>
                    복원
                  </button>
                  {hasPurge && (
                    <Link className="btn btn-quiet" to={`/posts/${post.id}/delete`} aria-label={`영구 삭제 ${postTitle(post)}`}>
                      영구 삭제
                    </Link>
                  )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-quiet"
                      aria-pressed={post.favorite}
                      disabled={busyId === post.id}
                      onClick={() => void run(post, () => patchPost(post.id, { favorite: !post.favorite }), post.favorite ? '즐겨찾기에서 뺐습니다.' : '즐겨찾기에 추가했습니다.')}
                    
                    aria-label={`${post.favorite ? '즐겨찾기 해제' : '즐겨찾기'} ${postTitle(post)}`}>
                      {post.favorite ? '즐겨찾기 해제' : '즐겨찾기'}
                    </button>
                    <button type="button" className="btn btn-quiet" disabled={busyId === post.id} onClick={() => setDeleting(post)} aria-label={`삭제 ${postTitle(post)}`}>
                      삭제
                    </button>
                  </>
                )
              }
            />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="actions a03-more">
          <button type="button" className="btn btn-quiet" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
      {list.isFetchNextPageError && (
        <ErrorState error={list.error} onRetry={() => void list.fetchNextPage()} />
      )}

      {creating && <NewPostDialog onClose={() => setCreating(false)} />}
      {deleting && (
        <ConfirmDialog
          title="이 글을 휴지통으로 옮길까요?"
          onCancel={() => setDeleting(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setDeleting(null) },
            { label: '휴지통으로 이동', kind: 'danger', onClick: () => void confirmDelete() },
          ]}
        >
          <p className="text">‘{postTitle(deleting)}’ 글은 휴지통에서 언제든 복원할 수 있습니다. Google Drive와 GitHub에 있는 파일은 지워지지 않습니다.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
