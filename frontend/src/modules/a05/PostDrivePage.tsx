import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { Glyph } from '../../shared/ui/Glyph'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Status } from '../../shared/ui/Status'
import { getDocument, getPostHead, getRemote, type DocumentSnapshot, type DriveRemoteDocument } from './api'
import { documentToText } from './docText'
import { ConnectionNotice } from './DrivePage'
import { a05Keys, useDriveStatus, useHasRoute } from './hooks'
import { a05Error, formatSize, isNotFound, REMOTE_LABEL, SYNC_KIND, SYNC_LABEL } from './util'
import './a05.css'

const SOURCE_LABEL: Record<DocumentSnapshot['source'], string> = {
  DB: '이 서비스에 저장된 최신 내용',
  VERIFIED_CACHE: 'Drive 저장이 확인된 내용',
  DRIVE: 'Drive 원본에서 읽은 내용',
}

export default function PostDrivePage() {
  const { postId = '' } = useParams()
  const hasJob = useHasRoute('a09.job')
  const postQuery = useQuery({ queryKey: [...a05Keys.root, 'post', postId], queryFn: ({ signal }) => getPostHead(postId, signal) })
  const status = useDriveStatus(postId)
  const [comparing, setComparing] = useState(false)

  if (postQuery.isPending) {
    return (
      <div className="page">
        <LoadingState />
      </div>
    )
  }
  if (postQuery.isError || !postQuery.data) {
    const missing = isNotFound(postQuery.error)
    return (
      <div className="page">
        <h1 className="page-title">Drive 저장 상태를 열 수 없습니다</h1>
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
  const post = postQuery.data
  const s = status.data
  const review = s?.state === 'REVIEW_REQUIRED'

  return (
    <div className="page">
      <Link className="btn btn-link is-plain back-link" to={`/posts/${post.id}`}>
        <Glyph name="back" />
        글로 돌아가기
      </Link>
      <h1 className="page-title">Drive 저장 상태</h1>
      <p className="text page-lead a05-wrap">‘{post.title.trim() === '' ? '제목 없음' : post.title}’ 글의 Google Drive 저장 상태입니다.</p>

      {status.isPending && <LoadingState />}
      {status.isError && <ErrorState error={status.error} onRetry={() => void status.refetch()} />}
      {s && <ConnectionNotice status={s} />}
      {s && (
        <section className="card a05-section" aria-labelledby="a05-pd-title">
          <h2 id="a05-pd-title" className="card-title">
            이 글의 저장 상태
          </h2>
          <dl className="rows">
            <div className="row">
              <dt>저장 상태</dt>
              <dd>
                <Status kind={SYNC_KIND[s.state]}>{SYNC_LABEL[s.state]}</Status>
              </dd>
            </div>
            <div className="row">
              <dt>현재 수정본</dt>
              <dd>{s.current_revision ?? post.revision}</dd>
            </div>
            <div className="row">
              <dt>Drive에 저장된 수정본</dt>
              <dd>{s.synced_revision === null || s.synced_revision === undefined ? '아직 없음' : s.synced_revision}</dd>
            </div>
            <div className="row">
              <dt>마지막 저장 성공</dt>
              <dd>{formatDateTime(s.last_synced_at)}</dd>
            </div>
          </dl>
          {review && (
            <p className="text a05-review">
              Drive의 파일이 이 서비스 밖에서 바뀌었거나 사라져서, 덮어쓰기 전에 확인이 필요합니다. 아래에서 두 내용을 비교한 뒤 작업 화면에서 어느 쪽을 쓸지 정해 주세요.{' '}
              {s.job_id && hasJob && <Link to={`/jobs/${s.job_id}`}>작업 열고 결정하기</Link>}
            </p>
          )}
          <div className="actions a05-actions">
            <button type="button" className={review ? 'btn' : 'btn btn-quiet'} aria-expanded={comparing} onClick={() => setComparing((v) => !v)}>
              {comparing ? '비교 닫기' : 'Drive 원본과 비교'}
            </button>
            {!review && s.job_id && hasJob && (
              <Link className="btn btn-quiet" to={`/jobs/${s.job_id}`}>
                최근 저장 작업 보기
              </Link>
            )}
          </div>
        </section>
      )}
      {comparing && <Comparison postId={post.id} />}
    </div>
  )
}

function Comparison({ postId }: { postId: string }) {
  const local = useQuery({ queryKey: [...a05Keys.root, 'document', postId], queryFn: ({ signal }) => getDocument(postId, signal), staleTime: 0 })
  const remote = useQuery({ queryKey: [...a05Keys.root, 'remote', postId], queryFn: ({ signal }) => getRemote(postId, signal), staleTime: 0 })
  return (
    <section className="a05-compare" aria-label="Drive 원본 비교">
      <div className="card">
        <h2 className="card-title">이 서비스의 내용</h2>
        {local.isPending && <LoadingState />}
        {local.isError && <ErrorState message={a05Error(local.error)} onRetry={() => void local.refetch()} />}
        {local.data && <LocalPane doc={local.data} />}
      </div>
      <div className="card">
        <h2 className="card-title">Google Drive의 내용</h2>
        {remote.isPending && <LoadingState label="Drive에서 읽는 중…" />}
        {remote.isError && <ErrorState message={a05Error(remote.error)} onRetry={() => void remote.refetch()} />}
        {remote.data && <RemotePane doc={remote.data} />}
      </div>
    </section>
  )
}

function LocalPane({ doc }: { doc: DocumentSnapshot }) {
  const text = documentToText(doc.document)
  return (
    <>
      <p className="hint">
        수정본 {doc.revision} · {SOURCE_LABEL[doc.source]} · 저장 {formatDateTime(doc.saved_at)}
      </p>
      {text === '' ? <p className="hint">내용이 비어 있습니다.</p> : <pre className="a05-pre">{text}</pre>}
    </>
  )
}

function RemotePane({ doc }: { doc: DriveRemoteDocument }) {
  const text = documentToText(doc.document)
  return (
    <>
      <p className="text">
        <strong>{REMOTE_LABEL[doc.state]}</strong>
        {doc.state === 'PRESENT' && (doc.matches_synced ? ' · 마지막으로 저장한 내용과 같음' : ' · 마지막으로 저장한 내용과 다름')}
      </p>
      <p className="hint">
        {doc.revision !== null ? `수정본 ${doc.revision} · ` : ''}
        {doc.modified_at ? `Drive 수정 ${formatDateTime(doc.modified_at)} · ` : ''}
        {formatSize(doc.size_bytes)}
      </p>
      {doc.title !== null && <p className="text a05-wrap">제목: {doc.title === '' ? '제목 없음' : doc.title}</p>}
      {doc.document ? (
        text === '' ? <p className="hint">내용이 비어 있습니다.</p> : <pre className="a05-pre">{text}</pre>
      ) : (
        <p className="hint">비교할 수 있는 본문이 없습니다.</p>
      )}
      {doc.drive_revisions.length > 0 && (
        <details className="a05-details">
          <summary>Drive 자체 변경 기록 (참고용, 이 기록으로는 복원할 수 없습니다)</summary>
          <ul className="a05-revisions">
            {doc.drive_revisions.map((r) => (
              <li key={r.id}>
                {formatDateTime(r.modified_at)} · {formatSize(r.size_bytes)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
