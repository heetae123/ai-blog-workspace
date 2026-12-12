import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { createPreview, getJob, getPostHead, submitPublish, type PublishPreview, type PublishSettings } from './api'
import { a07Keys, useHasRoute, usePublishStatus } from './hooks'
import { PreviewView } from './PreviewView'
import { StatusPanel } from './StatusPanel'
import { a07Error, isCode, isNotFound, jobFailureText, newKey, safeHttpsUrl } from './util'

interface Draft {
  preview: PublishPreview
  key: string
}

export function PostPublish({ postId, settings }: { postId: string; settings: PublishSettings }) {
  const queryClient = useQueryClient()
  const hasJob = useHasRoute('a09.job')
  const post = useQuery({ queryKey: a07Keys.post(postId), queryFn: ({ signal }) => getPostHead(postId, signal), staleTime: 0 })
  const status = usePublishStatus(postId)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [building, setBuilding] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null)
  // Job of the publish request just submitted: its progress and result are shown right here.
  const [jobId, setJobId] = useState<string | null>(null)
  const hintId = useId()

  // ERROR is transient (429, 5xx): the next call must stay possible, and its success resets the state (12.4).
  const connected = settings.connection_status === 'CONNECTED' || settings.connection_status === 'ERROR'
  const active = settings.active

  if (post.isPending) return <LoadingState />
  if (post.isError || !post.data) {
    // 404 is also what another user's post returns: nothing about it is revealed.
    const missing = isNotFound(post.error)
    // 19.5: a permanently deleted post keeps its publish records, so the kept publication stays visible
    // (and withdrawable). The status endpoint answers 404 itself when the post and any record are unknown.
    if (missing && status.isPending) return <LoadingState />
    if (missing && status.data && !status.data.post_exists) {
      const kept = status.data
      return (
        <>
          <section className="card a07-section" aria-labelledby="a07-post-title">
            <h2 id="a07-post-title" className="card-title">
              삭제된 글의 발행물
            </h2>
            <p className="text a07-wrap">
              <strong>{kept.title.trim() === '' ? '제목 없음' : kept.title}</strong>
            </p>
            <p className="hint">글은 영구 삭제되어 새로 발행할 수 없습니다. 아래에서 저장소에 남은 발행물을 확인하고 철회할 수 있습니다.</p>
            <div className="actions a07-actions">
              <Link className="btn btn-quiet" to="/publish/history">
                발행 이력 보기
              </Link>
              <Link className="btn btn-quiet" to="/posts">
                게시글 목록으로
              </Link>
            </div>
          </section>
          <StatusPanel status={kept} canWrite={connected} />
        </>
      )
    }
    return (
      <ErrorState
        error={post.error}
        message={missing ? '글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.' : undefined}
        onRetry={missing ? undefined : () => void post.refetch()}
        action={
          <Link className="btn btn-quiet" to="/posts">
            게시글 목록으로
          </Link>
        }
      />
    )
  }
  const p = post.data
  const title = p.title.trim() === '' ? '제목 없음' : p.title
  const trashed = p.trashed

  const build = async () => {
    setBuilding(true)
    setNotice(null)
    setJobId(null)
    setDraft(null)
    try {
      const preview = await createPreview({ post_id: postId, revision: p.revision })
      setDraft({ preview, key: newKey() })
    } catch (err) {
      if (isCode(err, 'REVISION_CONFLICT')) void post.refetch()
      setNotice({ kind: 'error', text: a07Error(err) })
    } finally {
      setBuilding(false)
    }
  }

  const publish = async () => {
    if (!draft) return
    const { preview, key } = draft
    setSubmitting(true)
    setNotice(null)
    try {
      const job = await submitPublish({
        post_id: postId,
        revision: preview.revision,
        destination_id: preview.destination.id,
        approved_preview_hash: preview.preview_hash,
        approved_asset_ids: preview.asset_ids,
        idempotency_key: key,
      })
      setDraft(null)
      setJobId(job.id)
      await queryClient.invalidateQueries({ queryKey: a07Keys.root })
    } catch (err) {
      // A stale or blocked preview can never be approved again: drop it so the user rebuilds it.
      if (isCode(err, 'A07_PREVIEW_STALE', 'A07_PREVIEW_BLOCKED', 'REVISION_CONFLICT')) setDraft(null)
      if (isCode(err, 'REVISION_CONFLICT')) void post.refetch()
      setNotice({ kind: 'error', text: a07Error(err) })
    } finally {
      setSubmitting(false)
    }
  }

  const publishing = status.data?.state === 'PUBLISHING'
  const canBuild = connected && active !== null && !trashed && !building && !publishing
  const describedBy =
    [trashed && `${hintId}-trashed`, p.revision < 1 && `${hintId}-empty`, active === null && `${hintId}-dest`, publishing && `${hintId}-busy`].filter(Boolean).join(' ') || undefined

  return (
    <>
      <section className="card a07-section" aria-labelledby="a07-post-title">
        <h2 id="a07-post-title" className="card-title">
          발행할 글
        </h2>
        <p className="text a07-wrap">
          <strong>{title}</strong>
        </p>
        {trashed && (
          <p id={`${hintId}-trashed`} className="field-error" role="alert">
            휴지통에 있는 글은 발행할 수 없습니다. 글을 먼저 복원해 주세요.
          </p>
        )}
        {p.revision < 1 && (
          <p id={`${hintId}-empty`} className="field-error" role="alert">
            저장된 내용이 없는 글은 발행할 수 없습니다.
          </p>
        )}
        {active === null && <p id={`${hintId}-dest`} className="text">발행 대상이 아직 없습니다. 위 ‘저장소 정하기’ 단계에서 저장소를 먼저 저장해 주세요.</p>}
        {active && <p className="hint a07-wrap">발행 대상: {active.owner}/{active.repo}@{active.branch}</p>}
        {publishing && <p id={`${hintId}-busy`} className="hint">발행 또는 철회 작업이 진행 중이라 새 미리보기를 만들 수 없습니다.</p>}
        {notice && (
          <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
            {notice.text}
          </Banner>
        )}
        {jobId && <PublishProgress jobId={jobId} postId={postId} hasJob={hasJob} />}
        <div className="actions a07-actions">
          <button type="button" className="btn" disabled={!canBuild || p.revision < 1} aria-describedby={describedBy} onClick={() => void build()}>
            {building ? '미리보기를 만드는 중…' : draft ? '미리보기 다시 만들기' : '발행 미리보기 만들기'}
          </button>
          <Link className="btn btn-quiet" to={`/posts/${postId}`}>
            글로 돌아가기
          </Link>
        </div>
      </section>
      {draft && <PreviewView key={draft.preview.id} preview={draft.preview} busy={submitting} onPublish={() => void publish()} onDiscard={() => setDraft(null)} />}
      {status.isPending && <LoadingState />}
      {status.isError && <ErrorState error={status.error} onRetry={() => void status.refetch()} />}
      {status.data && <StatusPanel status={status.data} canWrite={connected} />}
    </>
  )
}

const RUNNING = ['PENDING', 'RUNNING', 'RETRYING']

/** Progress and final result of the publish job just submitted (polls the job, then reloads the publish status). */
function PublishProgress({ jobId, postId, hasJob }: { jobId: string; postId: string; hasJob: boolean }) {
  const queryClient = useQueryClient()
  const job = useQuery({
    queryKey: ['a07', 'job', jobId],
    queryFn: ({ signal }) => getJob(jobId, signal),
    refetchInterval: (q) => (q.state.status === 'error' || (q.state.data && !RUNNING.includes(q.state.data.state)) ? false : 2000),
    staleTime: 0,
  })
  const state = job.data?.state
  const finished = state !== undefined && !RUNNING.includes(state)
  useEffect(() => {
    if (finished) void queryClient.invalidateQueries({ queryKey: a07Keys.root })
  }, [finished, queryClient])
  const status = usePublishStatus(postId)
  const resultLink = safeHttpsUrl(status.data?.pr_url) ?? safeHttpsUrl(status.data?.file_url)
  const jobLink = hasJob ? <Link to={`/jobs/${jobId}`}>작업 진행 보기</Link> : null

  if (state === 'SUCCESS') {
    return (
      <div className="banner banner-success" role="status">
        <p className="text banner-text">
          발행이 끝났습니다.{' '}
          {resultLink ? (
            <a href={resultLink} target="_blank" rel="noreferrer noopener">
              GitHub에서 보기 (새 창)
            </a>
          ) : (
            '아래 발행 상태에서 결과를 확인할 수 있습니다.'
          )}
        </p>
      </div>
    )
  }
  if (finished) {
    return (
      <div className="banner banner-error" role="alert">
        <p className="text banner-text">
          {state === 'CANCELLED' ? '발행이 취소되었습니다.' : state === 'REVIEW_REQUIRED' ? '발행 결과를 직접 확인해야 합니다.' : jobFailureText(job.data?.error?.code)} {jobLink}
        </p>
      </div>
    )
  }
  return (
    <div className="banner banner-info" role="status">
      <p className="text banner-text">발행 요청을 접수했습니다. GitHub에 올리는 중입니다… {jobLink}</p>
    </div>
  )
}
