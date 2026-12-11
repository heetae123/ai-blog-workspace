import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { createPreview, getPostHead, submitPublish, type PublishPreview, type PublishSettings } from './api'
import { a07Keys, useHasRoute, usePublishStatus } from './hooks'
import { PreviewView } from './PreviewView'
import { StatusPanel } from './StatusPanel'
import { a07Error, isCode, isNotFound, newKey } from './util'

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
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string; jobId?: string } | null>(null)

  const connected = settings.connection_status === 'CONNECTED'
  const active = settings.active

  if (post.isPending) return <LoadingState />
  if (post.isError || !post.data) {
    // 404 is also what another user's post returns: nothing about it is revealed.
    const missing = isNotFound(post.error)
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
      setNotice({ kind: 'success', text: '발행 요청을 접수했습니다. 처리가 끝나면 아래 발행 상태가 바뀝니다.', jobId: job.id })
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

  return (
    <>
      <section className="card a07-section" aria-labelledby="a07-post-title">
        <h2 id="a07-post-title" className="card-title">
          발행할 글
        </h2>
        <p className="text a07-wrap">
          <strong>{title}</strong> · 현재 수정본 {p.revision}
        </p>
        {trashed && <p className="field-error">휴지통에 있는 글은 발행할 수 없습니다. 글을 먼저 복원해 주세요.</p>}
        {p.revision < 1 && <p className="field-error">저장된 내용이 없는 글은 발행할 수 없습니다.</p>}
        {active === null && <p className="text">발행 대상이 아직 없습니다. 아래 ‘발행 대상 설정’에서 저장소를 먼저 저장해 주세요.</p>}
        {active && <p className="hint a07-wrap">발행 대상: {active.owner}/{active.repo}@{active.branch}</p>}
        {publishing && <p className="hint">발행 또는 철회 작업이 진행 중이라 새 미리보기를 만들 수 없습니다.</p>}
        {notice && (
          <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
            {notice.text} {notice.jobId && hasJob && <Link to={`/jobs/${notice.jobId}`}>작업 진행 보기</Link>}
          </Banner>
        )}
        <div className="actions a07-actions">
          <button type="button" className="btn" disabled={!canBuild || p.revision < 1} onClick={() => void build()}>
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
