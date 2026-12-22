import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../app/shell/icons'
import { ApiError } from '../../shared/api/client'
import { formatDateTime, formatDayTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Glyph } from '../../shared/ui/Glyph'
import { Status } from '../../shared/ui/Status'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { duplicatePost, getPost, patchPost, restorePost, trashPost, type Post, type PostPatchBody } from './api'
import { ConflictNotice } from './ConflictNotice'
import { a03Keys, useCategories, useHasRoute, usePostPath, useTags } from './hooks'
import { EditingStatus, SyncStatus } from './PostRow'
import { a03Error, categoryLabel, isApiCode, isNotFound, newKey, postTitle, publishLabel, tagNames } from './util'
import './a03.css'

type Notice = { kind: 'success' | 'error'; text: string }

export default function PostDetailPage() {
  const { postId = '' } = useParams()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const postPath = usePostPath()
  const hasEditor = useHasRoute('a02.editor')
  const hasVersions = useHasRoute('a05.versions')
  const hasDrive = useHasRoute('a05.post-drive')
  const hasReferences = useHasRoute('a06.post-references')
  const hasPublish = useHasRoute('a07.github')
  const categories = useCategories()
  const tags = useTags()
  const postQuery = useQuery({ queryKey: [...a03Keys.root, 'post', postId], queryFn: ({ signal }) => getPost(postId, signal) })
  const post = postQuery.data

  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [conflict, setConflict] = useState<{ current: number | null } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const dupKey = useRef(newKey())

  const refresh = () => queryClient.invalidateQueries({ queryKey: a03Keys.root })

  const act = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true)
    setNotice(null)
    setConflict(null)
    try {
      await work()
      await refresh()
      setNotice({ kind: 'success', text: success })
    } catch (err) {
      if (isApiCode(err, 'REVISION_CONFLICT')) setConflict({ current: numberDetail(err, 'current_revision') })
      else setNotice({ kind: 'error', text: a03Error(err) })
    } finally {
      setBusy(false)
    }
  }

  const flag = (patch: PostPatchBody, success: string) => act(() => patchPost(postId, patch), success)

  const reload = async () => {
    setConflict(null)
    setEditing(false)
    setNotice(null)
    await refresh()
  }

  if (postQuery.isPending) {
    return (
      <div className="page">
        <LoadingState />
      </div>
    )
  }
  if (postQuery.isError || !post) {
    const missing = isNotFound(postQuery.error)
    return (
      <div className="page">
        <h1 className="page-title">글을 열 수 없습니다</h1>
        <ErrorState
          error={postQuery.error}
          message={missing ? '글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.' : undefined}
          onRetry={missing ? undefined : () => void postQuery.refetch()}
          action={
            <Link className="btn btn-quiet" to="/posts">
              게시글 목록으로
            </Link>
          }
        />
      </div>
    )
  }

  const publish = publishLabel(post)
  const now = whereItStands(post)
  const cats = categories.data ?? []
  const names = tagNames(post.tag_ids, tags.data ?? [])

  const duplicate = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const copy = await duplicatePost(post.id, dupKey.current)
      dupKey.current = newKey()
      await refresh()
      void navigate(`/posts/${copy.id}`)
    } catch (err) {
      setNotice({ kind: 'error', text: a03Error(err) })
    } finally {
      setBusy(false)
    }
  }

  const doDelete = async () => {
    setConfirmDelete(false)
    await act(() => trashPost(post.id), '글을 휴지통으로 옮겼습니다. ‘휴지통에서 복원’을 누르면 되돌릴 수 있습니다.')
  }

  return (
    <div className="page">
      <Link className="btn btn-link is-plain a03-back" to="/posts">
        <Glyph name="back" />
        게시글 목록
      </Link>
      <div className="a03-detail-head">
        <h1 className="page-title a03-title">{postTitle(post)}</h1>
        {post.archived && <span className="badge badge-muted">보관됨</span>}
        {!post.trashed && (
          <button
            type="button"
            className={`a03-star${post.favorite ? ' is-on' : ''}`}
            aria-pressed={post.favorite}
            aria-label="즐겨찾기"
            title={post.favorite ? '즐겨찾기 해제' : '즐겨찾기에 추가'}
            disabled={busy}
            onClick={() => void flag({ favorite: !post.favorite }, post.favorite ? '즐겨찾기에서 뺐습니다.' : '즐겨찾기에 추가했습니다.')}
          >
            <Glyph name="star" size={22} />
          </button>
        )}
      </div>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      {conflict && <ConflictNotice currentRevision={conflict.current} onReload={() => void reload()} />}

      <section className="callout a03-now" aria-labelledby="a03-now-title">
        <div>
          <h2 id="a03-now-title" className="callout-title">
            {now.title}
          </h2>
          <p>{now.text}</p>
        </div>
        <div className="actions">
          {post.trashed && (
            <button type="button" className="btn" disabled={busy} onClick={() => void act(() => restorePost(post.id), '글을 복원했습니다.')}>
              휴지통에서 복원
            </button>
          )}
          {hasEditor && !post.trashed && (
            <Link className={now.next === 'edit' ? 'btn' : 'btn btn-quiet'} to={postPath(post.id)}>
              편집
            </Link>
          )}
          {hasPublish && (
            <Link className={now.next === 'publish' ? 'btn' : 'btn btn-quiet'} to={`/publish/github?post_id=${post.id}`}>
              발행
            </Link>
          )}
        </div>
      </section>

      <div className="a03-detail">
        {editing && !post.trashed ? (
          <MetaForm
            post={post}
            onCancel={() => setEditing(false)}
            onSaved={async () => {
              setEditing(false)
              await refresh()
              setNotice({ kind: 'success', text: '글 정보를 저장했습니다.' })
            }}
            onConflict={(current) => setConflict({ current })}
          />
        ) : (
          <section aria-labelledby="a03-meta-title">
            <h2 id="a03-meta-title" className="section-title">
              글 정보
            </h2>
            <dl className="lines">
              <div>
                <dt>분류</dt>
                <dd>{categoryLabel(post.category_id, cats)}</dd>
              </div>
              <div>
                <dt>태그</dt>
                <dd>{names.length > 0 ? names.join(', ') : '태그 없음'}</dd>
              </div>
              <div>
                <dt>작성 상태</dt>
                <dd>
                  <EditingStatus post={post} />
                </dd>
                {!post.trashed && (
                  <dd>
                    <button
                      type="button"
                      className="btn btn-link"
                      disabled={busy}
                      onClick={() => void flag({ editing_state: post.editing_state === 'DRAFT' ? 'ACTIVE' : 'DRAFT' }, post.editing_state === 'DRAFT' ? '작성 완료로 표시했습니다.' : '작성 중으로 되돌렸습니다.')}
                    >
                      {post.editing_state === 'DRAFT' ? '작성 완료로 표시' : '작성 중으로 되돌리기'}
                    </button>
                  </dd>
                )}
              </div>
              <div>
                <dt>Drive 저장</dt>
                <dd>
                  <SyncStatus post={post} full />
                </dd>
                {hasDrive && (
                  <dd>
                    <Link className="btn btn-link" to={`/posts/${post.id}/drive`}>
                      Drive 저장 상태
                    </Link>
                  </dd>
                )}
              </div>
              <div>
                <dt>발행 상태</dt>
                <dd>
                  <Status kind={publish.kind}>{publish.text}</Status>
                </dd>
              </div>
              <div>
                <dt>만든 시각</dt>
                <dd>{formatDateTime(post.created_at)}</dd>
              </div>
              <div>
                <dt>마지막 수정</dt>
                <dd>{formatDateTime(post.updated_at)}</dd>
              </div>
            </dl>
            <details className="a03-more">
              <summary>
                주소 이름과 수정 횟수 보기
                <Glyph name="chevron-down" />
              </summary>
              <dl className="lines">
                <div>
                  <dt>주소 이름 (슬러그)</dt>
                  <dd className="a03-title">{post.slug}</dd>
                </div>
                <div>
                  <dt>수정본 번호</dt>
                  <dd>{post.revision}</dd>
                </div>
              </dl>
            </details>
            {!post.trashed && (
              <button type="button" className="btn btn-quiet" onClick={() => setEditing(true)}>
                글 정보 수정
              </button>
            )}
          </section>
        )}

        {(!post.trashed || hasVersions || hasReferences) && (
          <section aria-labelledby="a03-do-title">
            <h2 id="a03-do-title" className="section-title">
              이 글로 할 수 있는 일
            </h2>
            <ul className="a03-do">
              {hasVersions && <Do icon={<Icon name="history" />} title="버전 기록" hint="예전 내용을 보고 되돌립니다" to={`/posts/${post.id}/versions`} />}
              {hasReferences && <Do icon={<Icon name="reference" />} title="참고 자료" hint="이 글에 연결한 자료를 봅니다" to={`/posts/${post.id}/references`} />}
              {!post.trashed && (
                <>
                  <Do icon={<Icon name="posts" />} title="복제하기" hint="같은 내용의 새 글을 만듭니다" disabled={busy} onClick={() => void duplicate()} />
                  <Do
                    icon={<Icon name="category" />}
                    title={post.archived ? '보관 해제' : '보관하기'}
                    hint={post.archived ? '기본 목록에 다시 보입니다' : '기본 목록에서 숨깁니다'}
                    disabled={busy}
                    onClick={() => void flag({ archived: !post.archived }, post.archived ? '보관을 해제했습니다.' : '보관했습니다. 기본 목록에서 숨겨집니다.')}
                  />
                  <Do icon={<Glyph name="trash" size={20} />} title="휴지통으로 이동" hint="언제든 복원할 수 있습니다" disabled={busy} onClick={() => setConfirmDelete(true)} />
                </>
              )}
            </ul>
          </section>
        )}
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title="이 글을 휴지통으로 옮길까요?"
          onCancel={() => setConfirmDelete(false)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setConfirmDelete(false) },
            { label: '휴지통으로 이동', kind: 'danger', onClick: () => void doDelete() },
          ]}
        >
          <p className="text">휴지통에서 언제든 복원할 수 있습니다. Google Drive와 GitHub에 있는 파일은 지워지지 않습니다.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

/** What the post needs next, in words, and which button leads there. */
function whereItStands(post: Post): { title: string; text: string; next: 'edit' | 'publish' | null } {
  if (post.trashed) {
    return { title: '이 글은 휴지통에 있습니다', text: `${post.trashed_at ? `${formatDayTime(post.trashed_at)}에 옮겼습니다. ` : ''}복원하기 전에는 수정할 수 없습니다.`, next: null }
  }
  if (post.published_revision !== null && post.published_revision !== post.revision) {
    return { title: '발행한 뒤 내용을 고쳤습니다', text: 'GitHub에는 고치기 전 내용이 있습니다. 다시 발행하면 지금 내용으로 바뀝니다.', next: 'publish' }
  }
  if (post.published_revision !== null) return { title: '지금 내용이 발행되어 있습니다', text: '내용을 고치면 다시 발행해야 GitHub에도 반영됩니다.', next: 'edit' }
  if (post.editing_state === 'DRAFT') return { title: '아직 쓰고 있는 글입니다', text: '다 쓰면 GitHub로 발행할 수 있습니다.', next: 'edit' }
  return { title: '아직 발행하지 않은 글입니다', text: '발행하면 GitHub 저장소에 올라갑니다.', next: 'publish' }
}

type DoProps = { icon: ReactNode; title: string; hint: string } & ({ to: string } | { onClick: () => void; disabled: boolean })

/** One thing to do with the post: the title is the name, the hint its description. */
function Do(props: DoProps) {
  const hintId = useId()
  const inside = (
    <>
      {props.icon}
      <span>
        <strong>{props.title}</strong>
        <span id={hintId} className="hint">
          {props.hint}
        </span>
      </span>
    </>
  )
  return (
    <li>
      {'to' in props ? (
        <Link to={props.to} aria-label={props.title} aria-describedby={hintId}>
          {inside}
        </Link>
      ) : (
        <button type="button" aria-label={props.title} aria-describedby={hintId} disabled={props.disabled} onClick={props.onClick}>
          {inside}
        </button>
      )}
    </li>
  )
}

function numberDetail(err: ApiError, key: string): number | null {
  const v = err.details?.[key]
  return typeof v === 'number' ? v : null
}

function MetaForm({
  post,
  onCancel,
  onSaved,
  onConflict,
}: {
  post: Post
  onCancel: () => void
  onSaved: () => Promise<void>
  onConflict: (current: number | null) => void
}) {
  const categories = useCategories()
  const tags = useTags()
  const [title, setTitle] = useState(post.title)
  const [slug, setSlug] = useState(post.slug)
  const [categoryId, setCategoryId] = useState(post.category_id ?? '')
  const [tagIds, setTagIds] = useState<string[]>(post.tag_ids)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstRef = useRef<HTMLInputElement>(null)
  useEffect(() => firstRef.current?.focus(), [])

  const cats = categories.data ?? []
  const options = cats.filter((c) => c.parent_id === null).flatMap((c) => [c, ...cats.filter((k) => k.parent_id === c.id)])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const body: PostPatchBody = { base_revision: post.revision }
    if (title.trim() !== post.title) body.title = title.trim()
    if (slug.trim() !== post.slug) body.slug = slug.trim()
    if ((categoryId || null) !== post.category_id) body.category_id = categoryId || null
    if ([...tagIds].sort().join() !== [...post.tag_ids].sort().join()) body.tag_ids = tagIds
    if (Object.keys(body).length === 1) {
      onCancel()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await patchPost(post.id, body)
      await onSaved()
    } catch (err) {
      if (isApiCode(err, 'REVISION_CONFLICT')) onConflict(numberDetail(err, 'current_revision'))
      else setError(a03Error(err))
      setBusy(false)
    }
  }

  return (
    <form className="card form a03-meta-form" onSubmit={(e) => void submit(e)} aria-label="글 정보 수정">
      <h2 className="card-title">글 정보 수정</h2>
      <div className="field">
        <label htmlFor="a03-m-title">제목</label>
        <input id="a03-m-title" ref={firstRef} type="text" maxLength={250} value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="a03-m-slug">주소 이름 (슬러그)</label>
        <input id="a03-m-slug" type="text" maxLength={80} value={slug} onChange={(e) => setSlug(e.target.value)} />
        <p className="hint">제목을 바꿔도 주소 이름은 그대로 있습니다.</p>
      </div>
      <div className="field">
        <label htmlFor="a03-m-cat">분류</label>
        <select id="a03-m-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">분류 없음</option>
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.parent_id ? `ㄴ ${c.name}` : c.name}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="a03-fieldset">
        <legend>태그 (최대 20개)</legend>
        {(tags.data ?? []).length === 0 ? (
          <p className="hint">
            만들어 둔 태그가 없습니다. <Link to="/tags">태그 관리</Link>에서 먼저 만들어 주세요.
          </p>
        ) : (
          <div className="a03-tag-picks">
            {(tags.data ?? []).map((t) => (
              <div key={t.id} className="field field-check">
                <input
                  id={`a03-m-tag-${t.id}`}
                  type="checkbox"
                  checked={tagIds.includes(t.id)}
                  onChange={(e) => setTagIds(e.target.checked ? [...tagIds, t.id] : tagIds.filter((x) => x !== t.id))}
                />
                <label htmlFor={`a03-m-tag-${t.id}`}>{t.name}</label>
              </div>
            ))}
          </div>
        )}
      </fieldset>
      <p className="hint">제목·주소 이름·분류·태그를 바꾸면 수정본 번호가 하나 올라갑니다.</p>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="btn" disabled={busy}>
          {busy ? '저장 중…' : '저장'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel} disabled={busy}>
          취소
        </button>
      </div>
    </form>
  )
}
