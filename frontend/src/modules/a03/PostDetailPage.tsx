import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { formatDateTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { duplicatePost, getPost, patchPost, restorePost, trashPost, type Post, type PostPatchBody } from './api'
import { ConflictNotice } from './ConflictNotice'
import { a03Keys, useCategories, useHasRoute, usePostPath, useTags } from './hooks'
import { a03Error, categoryLabel, EDITING_LABEL, isApiCode, isNotFound, newKey, postTitle, publishLabel, syncLabel, tagNames } from './util'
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

  const sync = syncLabel(post)
  const publish = publishLabel(post)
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
    await act(() => trashPost(post.id), '글을 휴지통으로 옮겼습니다. 아래 버튼으로 복원할 수 있습니다.')
  }

  return (
    <div className="page">
      <p className="hint">
        <Link to="/posts">← 게시글 목록</Link>
      </p>
      <h1 className="page-title a03-title">{postTitle(post)}</h1>
      <div className="a03-badges a03-badges-top">
        <span className={`badge ${post.editing_state === 'DRAFT' ? 'badge-warn' : 'badge-ok'}`}>{EDITING_LABEL[post.editing_state]}</span>
        {post.favorite && <span className="badge badge-warn">즐겨찾기</span>}
        {post.archived && <span className="badge badge-muted">보관됨</span>}
        {post.trashed && <span className="badge badge-error">휴지통</span>}
      </div>

      {post.trashed && (
        <Banner kind="info">
          이 글은 휴지통에 있습니다{post.trashed_at ? ` (${formatDateTime(post.trashed_at)}에 이동)` : ''}. 복원하기 전에는 수정할 수 없습니다.
        </Banner>
      )}
      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      {conflict && <ConflictNotice currentRevision={conflict.current} onReload={() => void reload()} />}

      <div className="actions a03-toolbar">
        {hasEditor && !post.trashed && (
          <Link className="btn" to={postPath(post.id)}>
            편집
          </Link>
        )}
        {hasPublish && !post.trashed && (
          <Link className="btn" to={`/publish/github?post_id=${post.id}`}>
            발행
          </Link>
        )}
        {post.trashed && (
          <button type="button" className="btn" disabled={busy} onClick={() => void act(() => restorePost(post.id), '글을 복원했습니다.')}>
            휴지통에서 복원
          </button>
        )}
      </div>

      <details className="a03-disclosure">
        <summary>더 보기</summary>
        <div className="actions a03-toolbar">
          {!post.trashed && (
            <>
              <button type="button" className="btn btn-quiet" aria-pressed={post.favorite} disabled={busy} onClick={() => void flag({ favorite: !post.favorite }, post.favorite ? '즐겨찾기에서 뺐습니다.' : '즐겨찾기에 추가했습니다.')}>
                {post.favorite ? '즐겨찾기 해제' : '즐겨찾기'}
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void flag({ archived: !post.archived }, post.archived ? '보관을 해제했습니다.' : '보관했습니다. 기본 목록에서 숨겨집니다.')}>
                {post.archived ? '보관 해제' : '보관하기'}
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                disabled={busy}
                onClick={() => void flag({ editing_state: post.editing_state === 'DRAFT' ? 'ACTIVE' : 'DRAFT' }, post.editing_state === 'DRAFT' ? '작성 완료로 표시했습니다.' : '작성 중으로 되돌렸습니다.')}
              >
                {post.editing_state === 'DRAFT' ? '작성 완료로 표시' : '작성 중으로 되돌리기'}
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void duplicate()}>
                복제하기
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setConfirmDelete(true)}>
                휴지통으로 이동
              </button>
            </>
          )}
          {hasVersions && (
            <Link className="btn btn-quiet" to={`/posts/${post.id}/versions`}>
              버전 기록
            </Link>
          )}
          {hasDrive && (
            <Link className="btn btn-quiet" to={`/posts/${post.id}/drive`}>
              Drive 저장 상태
            </Link>
          )}
          {hasReferences && (
            <Link className="btn btn-quiet" to={`/posts/${post.id}/references`}>
              참고 자료
            </Link>
          )}
        </div>
      </details>

      <section className="card a03-section" aria-labelledby="a03-meta-title">
        <h2 id="a03-meta-title" className="card-title">
          글 정보
        </h2>
        <dl className="rows">
          <div className="row">
            <dt>분류</dt>
            <dd>{categoryLabel(post.category_id, cats)}</dd>
          </div>
          <div className="row">
            <dt>태그</dt>
            <dd>{names.length > 0 ? names.join(', ') : '태그 없음'}</dd>
          </div>
          <div className="row">
            <dt>Drive 저장</dt>
            <dd>
              <span className={`badge badge-${sync.kind}`}>{sync.text}</span>
            </dd>
          </div>
          <div className="row">
            <dt>발행 상태</dt>
            <dd>
              <span className={`badge badge-${publish.kind}`}>{publish.text}</span>
            </dd>
          </div>
          <div className="row">
            <dt>만든 시각</dt>
            <dd>{formatDateTime(post.created_at)}</dd>
          </div>
          <div className="row">
            <dt>마지막 수정</dt>
            <dd>{formatDateTime(post.updated_at)}</dd>
          </div>
        </dl>
        <details className="a03-disclosure">
          <summary>자세한 정보</summary>
          <dl className="rows">
            <div className="row">
              <dt>주소 이름</dt>
              <dd>{post.slug}</dd>
            </div>
            <div className="row">
              <dt>저장된 횟수</dt>
              <dd>{post.revision}번째 저장</dd>
            </div>
          </dl>
        </details>
        {!post.trashed && !editing && (
          <div className="actions a03-section-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setEditing(true)}>
              글 정보 수정
            </button>
          </div>
        )}
      </section>

      {editing && !post.trashed && (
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
      )}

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
    <form className="card form a03-section a03-meta-form" onSubmit={(e) => void submit(e)} aria-label="글 정보 수정">
      <h2 className="card-title">글 정보 수정</h2>
      <div className="field">
        <label htmlFor="a03-m-title">제목</label>
        <input id="a03-m-title" ref={firstRef} type="text" maxLength={250} value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="a03-m-slug">주소 이름 (글의 고유 주소)</label>
        <input id="a03-m-slug" type="text" maxLength={80} value={slug} onChange={(e) => setSlug(e.target.value)} />
        <p className="hint">제목을 바꿔도 주소 이름은 자동으로 바뀌지 않습니다.</p>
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
      <p className="hint">제목·주소 이름·분류·태그를 바꾸면 새 수정 기록이 남습니다.</p>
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
