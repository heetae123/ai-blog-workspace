import { useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { Glyph } from '../../shared/ui/Glyph'
import { queryKeys } from '../../shared/api/queries'
import { formatDateTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { getPostHead, getVersion, listVersions, markVersion, restoreVersion, type Job, type Version } from './api'
import { documentToText } from './docText'
import { a05Keys, useHasRoute } from './hooks'
import { a05Error, formatSize, isApiCode, isNotFound, newKey, VERSION_LABEL } from './util'
import './a05.css'

type Notice = { kind: 'success' | 'error'; text: string }

export default function PostVersionsPage() {
  const { postId = '' } = useParams()
  const queryClient = useQueryClient()
  const hasJob = useHasRoute('a09.job')
  const postQuery = useQuery({ queryKey: [...a05Keys.root, 'post', postId], queryFn: ({ signal }) => getPostHead(postId, signal) })
  const list = useInfiniteQuery({
    queryKey: [...a05Keys.root, 'versions', postId],
    queryFn: ({ pageParam, signal }) => listVersions(postId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  const [selected, setSelected] = useState<number | null>(null)
  const [restoring, setRestoring] = useState<Version | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<(Notice & { jobId?: string }) | null>(null)
  const [conflict, setConflict] = useState(false)
  const markKey = useRef(newKey())

  const post = postQuery.data
  const versions = list.data?.pages.flatMap((p) => p.items) ?? []
  const refreshAll = () => {
    // A restore changes the post, so the sidebar's 최근 글 list is read again too.
    void queryClient.invalidateQueries({ queryKey: queryKeys.recentPosts })
    return queryClient.invalidateQueries({ queryKey: [...a05Keys.root] })
  }

  const accepted = (job: Job, text: string) => setNotice({ kind: 'success', text, jobId: job.id })

  const mark = async (e: FormEvent) => {
    e.preventDefault()
    if (!post) return
    setBusy(true)
    setNotice(null)
    try {
      const job = await markVersion(post.id, { revision: post.revision, note: note.trim() || undefined, idempotency_key: markKey.current })
      markKey.current = newKey()
      setNote('')
      accepted(job, `수정본 ${post.revision}을(를) 중요 버전으로 보존하는 작업을 접수했습니다. 끝나면 아래 목록에 나타납니다.`)
      await refreshAll()
    } catch (err) {
      if (isApiCode(err, 'REVISION_CONFLICT')) setConflict(true)
      else setNotice({ kind: 'error', text: a05Error(err) })
    } finally {
      setBusy(false)
    }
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
        <h1 className="page-title">버전 기록을 열 수 없습니다</h1>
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

  return (
    <div className="page">
      <Link className="btn btn-link is-plain back-link" to={`/posts/${post.id}`}>
        <Glyph name="back" />
        글로 돌아가기
      </Link>
      <h1 className="page-title">버전 기록</h1>
      <p className="text page-lead a05-wrap">
        ‘{post.title.trim() === '' ? '제목 없음' : post.title}’ · 현재 수정본 {post.revision}. 자동 저장은 버전을 만들지 않습니다. 직접 보존한 중요 버전과 발행한 버전만 여기에 남습니다.
      </p>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
          {notice.jobId && hasJob && (
            <>
              {' '}
              <Link to={`/jobs/${notice.jobId}`}>작업 진행 보기</Link>
            </>
          )}
        </Banner>
      )}
      {conflict && (
        <div className="banner banner-error" role="alert">
          <p className="text banner-text">다른 곳에서 이 글이 먼저 수정되어 현재 수정본이 바뀌었습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.</p>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              setConflict(false)
              setRestoring(null)
              void refreshAll()
            }}
          >
            최신 내용 불러오기
          </button>
        </div>
      )}
      {post.trashed && <Banner kind="info">휴지통에 있는 글은 버전을 보존하거나 복원할 수 없습니다. 먼저 글을 복원해 주세요.</Banner>}

      <form className="card form a05-section" onSubmit={(e) => void mark(e)} aria-label="중요 버전 보존">
        <h2 className="card-title">현재 내용을 중요 버전으로 보존</h2>
        <div className="field">
          <label htmlFor="a05-note">메모 (선택)</label>
          <input id="a05-note" type="text" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button type="submit" className="btn" disabled={busy || post.trashed}>
          수정본 {post.revision} 보존하기
        </button>
      </form>

      {list.isPending && <LoadingState label="버전 목록을 불러오는 중…" />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && versions.length === 0 && (
        <EmptyState title="보존된 버전이 없습니다.">위에서 현재 내용을 중요 버전으로 보존하면 나중에 이 시점으로 되돌릴 수 있습니다.</EmptyState>
      )}
      {versions.length > 0 && (
        <ul className="a05-list" aria-label="보존된 버전 목록">
          {versions.map((v) => (
            <li key={v.revision} className="card a05-version">
              <div className="a05-version-head">
                <h3 className="a05-version-title">수정본 {v.revision}</h3>
                <span className="a05-badges">
                  {v.labels.map((l) => (
                    <span key={l} className={`badge ${l === 'IMPORTANT' ? 'badge-warn' : 'badge-ok'}`}>
                      {VERSION_LABEL[l]}
                    </span>
                  ))}
                  {v.revision === post.revision && <span className="badge badge-muted">현재 수정본</span>}
                </span>
              </div>
              <p className="text a05-wrap">{v.title.trim() === '' ? '제목 없음' : v.title}</p>
              {v.note && <p className="text a05-wrap">메모: {v.note}</p>}
              <p className="hint">
                보존 {formatDateTime(v.created_at)} · {formatSize(v.size_bytes)}
              </p>
              <div className="actions">
                <button type="button" className="btn btn-quiet" aria-expanded={selected === v.revision} onClick={() => setSelected(selected === v.revision ? null : v.revision)} aria-label={`${selected === v.revision ? '내용 닫기' : '내용 보기'} 수정본 ${v.revision}`}>
                  {selected === v.revision ? '내용 닫기' : '내용 보기'}
                </button>
                <button type="button" className="btn" disabled={post.trashed || v.revision === post.revision} onClick={() => setRestoring(v)} aria-label={`이 버전으로 복원 수정본 ${v.revision}`}>
                  이 버전으로 복원
                </button>
              </div>
              {selected === v.revision && <VersionPreview postId={post.id} revision={v.revision} />}
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="actions a05-more">
          <button type="button" className="btn btn-quiet" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}

      {restoring && (
        <RestoreDialog
          version={restoring}
          currentRevision={post.revision}
          onClose={() => setRestoring(null)}
          onConflict={() => {
            setRestoring(null)
            setConflict(true)
          }}
          onAccepted={async (job) => {
            setRestoring(null)
            accepted(job, `수정본 ${restoring.revision}(으)로 복원하는 작업을 접수했습니다. 복원되면 새 수정본이 만들어집니다.`)
            await refreshAll()
          }}
          postId={post.id}
        />
      )}
    </div>
  )
}

function VersionPreview({ postId, revision }: { postId: string; revision: number }) {
  const q = useQuery({ queryKey: [...a05Keys.root, 'version', postId, revision], queryFn: ({ signal }) => getVersion(postId, revision, signal), staleTime: 60_000 })
  if (q.isPending) return <LoadingState label="버전 내용을 Drive에서 불러오는 중…" />
  if (q.isError) return <ErrorState error={q.error} message={q.error instanceof ApiError ? a05Error(q.error) : undefined} onRetry={() => void q.refetch()} />
  const text = documentToText(q.data.document)
  return (
    <div className="a05-preview" aria-label={`수정본 ${revision} 내용`}>
      {text === '' ? <p className="hint">이 버전에는 내용이 없습니다.</p> : <pre className="a05-pre">{text}</pre>}
    </div>
  )
}

function RestoreDialog({
  version,
  currentRevision,
  postId,
  onClose,
  onConflict,
  onAccepted,
}: {
  version: Version
  currentRevision: number
  postId: string
  onClose: () => void
  onConflict: () => void
  onAccepted: (job: Job) => Promise<void>
}) {
  const [preserve, setPreserve] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const key = useRef(newKey())

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const job = await restoreVersion(postId, version.revision, { base_revision: currentRevision, preserve_current: preserve, idempotency_key: key.current })
      await onAccepted(job)
    } catch (err) {
      if (isApiCode(err, 'REVISION_CONFLICT')) onConflict()
      else {
        setError(a05Error(err))
        setBusy(false)
      }
    }
  }

  return (
    <ConfirmDialog
      title={`수정본 ${version.revision}(으)로 복원할까요?`}
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '접수하는 중…' : '복원하기', kind: 'danger', onClick: () => void run(), disabled: busy },
      ]}
    >
      <p className="text">현재 내용(수정본 {currentRevision})이 이 버전의 내용으로 바뀌고, 복원 결과는 새 수정본으로 기록됩니다. 이전 수정본이 지워지지는 않습니다.</p>
      <div className="field field-check">
        <input id="a05-preserve" type="checkbox" checked={preserve} onChange={(e) => setPreserve(e.target.checked)} />
        <label htmlFor="a05-preserve">복원하기 전에 현재 내용을 중요 버전으로 보존</label>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </ConfirmDialog>
  )
}
