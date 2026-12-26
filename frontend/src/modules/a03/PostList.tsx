import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { ASK_ROUTE_ID, askPath, useAskAnew } from '../../shared/ask'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { listPosts, patchPost, restorePost, trashPost, type EditingState, type Post, type PostFilters, type PostSort } from './api'
import { a03Keys, useCategories, useHasRoute, useTags } from './hooks'
import { NewPostDialog } from './NewPostDialog'
import { PostRow, TrashRow } from './PostRow'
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

export function PostList({ mode }: { mode: ListMode }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const hasPurge = useHasRoute('a09.post-delete')
  const canAsk = useHasRoute(ASK_ROUTE_ID) && mode === 'all'
  const askAnew = useAskAnew()
  const categories = useCategories()
  const tags = useTags()
  // The header search (A01) opens this list with ?q=; a new header search replaces the current one.
  const [params] = useSearchParams()
  const urlQ = mode === 'all' ? (params.get('q') ?? '').trim() : ''
  const [searchText, setSearchText] = useState(urlQ)
  const [appliedQ, setAppliedQ] = useState(urlQ)
  const [seenQ, setSeenQ] = useState(urlQ)
  if (urlQ !== seenQ) {
    setSeenQ(urlQ)
    if (urlQ) {
      setSearchText(urlQ)
      setAppliedQ(urlQ)
    }
  }
  // The category and tag pages open this list with one of them already chosen.
  const [ui, setUi] = useState<UiFilters>(() => (mode === 'all' ? { ...NO_FILTERS, category_id: params.get('category_id') ?? '', tag_id: params.get('tag_id') ?? '' } : NO_FILTERS))
  const [showFilters, setShowFilters] = useState(false)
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

  const chosen = Object.values(ui).filter(Boolean).length
  // The search only finds these very words. A question is answered from what the posts say.
  const ask = canAsk && appliedQ !== '' && (
    <Link className="btn btn-quiet a03-ask" to={askPath(appliedQ)} onClick={() => askAnew(appliedQ)}>
      <Glyph name="ask" size={20} />
      <span>내 글에 물어보기: ‘{appliedQ}’</span>
    </Link>
  )

  const refresh = () => queryClient.invalidateQueries({ queryKey: a03Keys.root })

  const submitSearch = (e: FormEvent) => {
    e.preventDefault()
    setAppliedQ(searchText.trim())
  }
  const resetAll = () => {
    setSearchText('')
    setAppliedQ('')
    setUi(NO_FILTERS)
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
      <div className="page-head">
        <h1 className="page-title">{TITLES[mode]}</h1>
        {mode !== 'trash' && (
          <Link className="btn btn-quiet" to="/posts/import">
            Markdown 파일 가져오기
          </Link>
        )}
      </div>
      {mode === 'trash' && (
        <p className="text page-lead">휴지통의 글은 수정할 수 없고, 복원하면 다시 목록에 나타납니다. Google Drive와 GitHub에 있는 파일은 지워지지 않습니다.</p>
      )}

      <div className={`a03-tools${showFilters ? ' is-open' : ''}`}>
        <form className="find" role="search" onSubmit={submitSearch}>
          <Glyph name="search" size={20} />
          <input type="search" aria-label="제목·본문·태그 검색" maxLength={100} value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="제목·본문·태그 검색" />
          <button type="submit">검색</button>
        </form>
        {/* Phones only (a03.css): the filters fold behind this button so the posts start on the first screen. */}
        <button type="button" className="btn btn-quiet a03-filter-toggle" aria-expanded={showFilters} aria-controls="a03-filters" onClick={() => setShowFilters(!showFilters)}>
          필터·정렬{chosen > 0 && ` ${chosen}`}
        </button>
        <div id="a03-filters" className="a03-filters">
          <div className="pick">
            <label htmlFor="a03-f-cat">분류</label>
            <select id="a03-f-cat" value={ui.category_id} onChange={(e) => setUi({ ...ui, category_id: e.target.value })}>
              <option value="">모두</option>
              {catOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.parent_id ? `ㄴ ${c.name}` : c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="pick">
            <label htmlFor="a03-f-tag">태그</label>
            <select id="a03-f-tag" value={ui.tag_id} onChange={(e) => setUi({ ...ui, tag_id: e.target.value })}>
              <option value="">모두</option>
              {(tags.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          {mode === 'all' && (
            <div className="pick">
              <label htmlFor="a03-f-state">상태</label>
              <select id="a03-f-state" value={ui.editing_state} onChange={(e) => setUi({ ...ui, editing_state: e.target.value as UiFilters['editing_state'] })}>
                <option value="">전체</option>
                <option value="DRAFT">작성 중</option>
                <option value="ACTIVE">작성 완료</option>
              </select>
            </div>
          )}
          <div className="pick">
            <label htmlFor="a03-f-sort">정렬</label>
            <select id="a03-f-sort" value={ui.sort} onChange={(e) => setUi({ ...ui, sort: e.target.value as UiFilters['sort'] })}>
              {/* Without a choice the server sorts by relevance (search) or by the last edit. */}
              <option value="">{appliedQ ? '관련도순' : '최근 수정순'}</option>
              {(Object.keys(SORT_LABEL) as (keyof typeof SORT_LABEL)[])
                .filter((k) => appliedQ || k !== 'UPDATED_DESC')
                .map((k) => (
                  <option key={k} value={k}>
                    {SORT_LABEL[k]}
                  </option>
                ))}
            </select>
          </div>
        </div>
        {mode !== 'trash' && (
          <div className="a03-checks">
            <label>
              <input type="checkbox" checked={ui.favorite} onChange={(e) => setUi({ ...ui, favorite: e.target.checked })} />
              즐겨찾기만 보기
            </label>
            <label>
              <input type="checkbox" checked={ui.archived} onChange={(e) => setUi({ ...ui, archived: e.target.checked })} />
              보관한 글만 보기
            </label>
          </div>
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
              <>
                <button type="button" className="btn btn-quiet" onClick={resetAll}>
                  검색·필터 초기화
                </button>
                {/* What was typed may be a question that is too long for a search. */}
                {items.length === 0 && ask}
              </>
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
              <>
                <button type="button" className="btn" onClick={resetAll}>
                  검색·필터 초기화
                </button>
                {ask}
              </>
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
      {items.length > 0 && ask && (
        <p className="a03-ask-row">
          <span>찾는 내용이 안 보이면</span>
          {ask}
        </p>
      )}
      {items.length > 0 && (
        <div className="a03-table">
          <p className={`a03-item a03-item-head${mode === 'trash' ? ' a03-item--trash' : ''}`} aria-hidden="true">
            {(mode === 'trash' ? ['제목', '옮긴 날', ''] : ['', '제목', '수정', '작성', 'Drive 저장', '발행', '다음 할 일', '']).map((t, i) => (
              <span key={i}>{t}</span>
            ))}
          </p>
          <ul className="a03-items" aria-label={`${TITLES[mode]} 목록`}>
            {items.map((post) =>
              mode === 'trash' ? (
                <TrashRow
                  key={post.id}
                  post={post}
                  categories={cats}
                  tags={tags.data ?? []}
                  actions={
                    <>
                      <button
                        type="button"
                        className="btn btn-next"
                        disabled={busyId === post.id}
                        onClick={() => void run(post, () => restorePost(post.id), `‘${postTitle(post)}’ 글을 복원했습니다.`)}
                        aria-label={`복원 ${postTitle(post)}`}
                      >
                        복원
                      </button>
                      {hasPurge && (
                        <Link className="btn btn-link a03-purge" to={`/posts/${post.id}/delete`} aria-label={`영구 삭제 ${postTitle(post)}`}>
                          영구 삭제
                        </Link>
                      )}
                    </>
                  }
                />
              ) : (
                <PostRow
                  key={post.id}
                  post={post}
                  categories={cats}
                  tags={tags.data ?? []}
                  busy={busyId === post.id}
                  onOpen={() => void navigate(`/posts/${post.id}`)}
                  onTrash={() => setDeleting(post)}
                  onFavorite={() =>
                    void run(post, () => patchPost(post.id, { favorite: !post.favorite }), post.favorite ? '즐겨찾기에서 뺐습니다.' : '즐겨찾기에 추가했습니다.')
                  }
                />
              ),
            )}
          </ul>
        </div>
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
