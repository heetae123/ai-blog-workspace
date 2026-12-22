import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { createPreview, getPostHead, submitPublish, type PublishPreview, type PublishSettings } from './api'
import { a07Keys, useHasRoute, usePublishStatus } from './hooks'
import { PreviewView } from './PreviewView'
import { StatusPanel } from './StatusPanel'
import { a07Error, isCode, isNotFound, newKey, savedAs } from './util'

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
          <section className="a07-post" aria-labelledby="a07-post-title">
            <h2 id="a07-post-title" className="a07-over">
              삭제된 글의 발행물
            </h2>
            <p className="a07-post-title">{kept.title.trim() === '' ? '제목 없음' : kept.title}</p>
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
    <div className={`a07-work${draft ? ' has-preview' : ''}`}>
      <section className="a07-post" aria-labelledby="a07-post-title">
        <h2 id="a07-post-title" className="a07-over">
          발행할 글
        </h2>
        <p className="a07-post-title">{title}</p>
        <p className="hint">지금 내용: {savedAs(p.revision)}</p>
        {trashed && <p className="field-error">휴지통에 있는 글은 발행할 수 없습니다. 글을 먼저 복원해 주세요.</p>}
        {p.revision < 1 && <p className="field-error">저장된 내용이 없는 글은 발행할 수 없습니다.</p>}
        {active === null && <p className="text">발행 대상이 아직 없습니다. 위에서 저장소를 먼저 저장해 주세요.</p>}
        {publishing && <p className="hint">발행 또는 철회 작업이 진행 중이라 새 미리보기를 만들 수 없습니다.</p>}
        {!draft && canBuild && <p className="text">미리보기에서 올라갈 파일과 경고를 확인한 다음, 승인한 내용만 그대로 올라갑니다.</p>}
        {notice && (
          <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
            {notice.text} {notice.jobId && hasJob && <Link to={`/jobs/${notice.jobId}`}>작업 진행 보기</Link>}
          </Banner>
        )}
        <div className="actions a07-post-actions">
          <Link className="btn btn-quiet" to={`/posts/${postId}`}>
            글로 돌아가기
          </Link>
          <button type="button" className={draft ? 'btn btn-quiet' : 'btn'} disabled={!canBuild || p.revision < 1} onClick={() => void build()}>
            {building ? '미리보기를 만드는 중…' : draft ? '미리보기 다시 만들기' : '발행 미리보기 만들기'}
          </button>
        </div>
      </section>
      {draft && <PreviewView key={draft.preview.id} preview={draft.preview} busy={submitting} onPublish={() => void publish()} onDiscard={() => setDraft(null)} />}
      <div className="a07-state">
        {status.isPending && <LoadingState />}
        {status.isError && <ErrorState error={status.error} onRetry={() => void status.refetch()} />}
        {status.data && <StatusPanel status={status.data} canWrite={connected} />}
      </div>
    </div>
  )
}
