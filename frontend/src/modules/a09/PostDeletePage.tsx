import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'

import { formatDateTime } from '../../shared/format'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { createJob, getDeletionPlan, type Job, type PostDeletionPlan } from './api'
import { useHasRoute } from './hooks'
import { a09Error, DELETE_PHRASE, isApiCode, isNotFound, newKey, shortId } from './util'
import './a09.css'

const BLOCKER_TEXT: Record<PostDeletionPlan['blockers'][number]['code'], string> = {
  NOT_TRASHED: '이 글은 휴지통에 있지 않습니다. 먼저 글을 휴지통으로 옮겨 주세요.',
  PUBLISH_ACTIVE: '이 글의 GitHub 발행 작업이 진행 중이거나 확인을 기다리고 있습니다. 끝난 뒤에 삭제할 수 있습니다.',
  DELETE_ACTIVE: '이 글의 영구 삭제 작업이 이미 진행 중입니다.',
}

const CAUSE_TEXT: Record<string, string> = {
  NOT_CONNECTED: 'Google Drive가 연결되어 있지 않습니다.',
  REAUTH_REQUIRED: 'Google Drive 연결이 만료되었습니다.',
  ERROR: 'Google Drive 연결에 일시적인 문제가 있습니다.',
}

export default function PostDeletePage() {
  const { postId = '' } = useParams()
  const navigate = useNavigate()
  const hasJob = useHasRoute('a09.job')
  const hasHistory = useHasRoute('a07.history')
  const hasGithub = useHasRoute('a07.github')
  const plan = useQuery({
    // Asking for a plan issues a one-time token and voids the previous one, so it is never cached or refetched on its own.
    queryKey: ['a09', 'plan', postId],
    queryFn: ({ signal }) => getDeletionPlan(postId, signal),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const [typed, setTyped] = useState('')
  const [unpublish, setUnpublish] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string; jobId?: string } | null>(null)
  const [partial, setPartial] = useState<{ jobId: string; failures: string[] } | null>(null)
  // One idempotency key per token: a resend of the same request reuses it, a new plan (new token) gets a fresh one.
  const [keyed, setKeyed] = useState<{ token: string | null; key: string }>({ token: null, key: newKey() })

  const p = plan.data
  if (p && p.confirm_token !== keyed.token) setKeyed({ token: p.confirm_token, key: newKey() })

  const reloadPlan = async () => {
    setTyped('')
    setUnpublish({})
    await plan.refetch()
  }

  if (partial) {
    return (
      <div className="page">
        <h1 className="page-title">영구 삭제를 접수했습니다</h1>
        <Banner kind="error">GitHub 발행물 삭제 {partial.failures.length}건은 접수하지 못했습니다. {partial.failures.join(' ')}</Banner>
        <p className="text">글 삭제 작업은 정상적으로 접수되었습니다. GitHub 발행물은 발행 이력 화면에서 다시 삭제를 요청할 수 있습니다.</p>
        <div className="actions">
          {hasJob && (
            <Link className="btn" to={`/jobs/${partial.jobId}`}>
              삭제 작업 보기
            </Link>
          )}
          {hasGithub && (
            <Link className="btn btn-quiet" to={`/publish/github?post_id=${postId}`}>
              GitHub 발행물 철회하기
            </Link>
          )}
          {hasHistory && (
            <Link className="btn btn-quiet" to="/publish/history">
              발행 이력으로 이동
            </Link>
          )}
        </div>
      </div>
    )
  }

  if (plan.isPending) {
    return (
      <div className="page">
        <h1 className="page-title">글 영구 삭제</h1>
        <LoadingState label="삭제 계획을 불러오는 중…" />
      </div>
    )
  }
  if (plan.isError || !p) {
    const missing = isNotFound(plan.error)
    return (
      <div className="page">
        <h1 className="page-title">글 영구 삭제</h1>
        <ErrorState
          error={plan.error}
          message={missing ? '글을 찾을 수 없습니다. 이미 삭제되었거나 접근할 수 없는 글입니다.' : undefined}
          onRetry={missing ? undefined : () => void plan.refetch()}
          action={
            <Link className="btn btn-quiet" to="/posts/trash">
              휴지통으로 이동
            </Link>
          }
        />
      </div>
    )
  }

  const blocked = p.blockers.length > 0 || p.confirm_token === null
  const removable = p.publications.filter((pub) => pub.destination_id && pub.removable_paths.length > 0)
  const matches = typed === DELETE_PHRASE
  const canSubmit = !blocked && matches && !busy

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canSubmit || !p.confirm_token) return
    setBusy(true)
    setNotice(null)
    let main: Job
    try {
      main = await createJob({ kind: 'POST_DELETE', post_id: p.post_id, revision: p.revision, confirm_token: p.confirm_token, idempotency_key: keyed.key })
    } catch (err) {
      if (isApiCode(err, 'A09_DELETE_BLOCKED')) {
        const jobId = typeof err.details?.job_id === 'string' ? err.details.job_id : undefined
        setNotice({ kind: 'error', text: a09Error(err), jobId })
        await reloadPlan()
      } else if (isApiCode(err, 'A09_DELETE_CONFIRM_INVALID') || isApiCode(err, 'A09_POST_NOT_TRASHED') || isApiCode(err, 'REVISION_CONFLICT')) {
        setNotice({ kind: 'error', text: a09Error(err) })
        await reloadPlan()
      } else {
        setNotice({ kind: 'error', text: a09Error(err) })
      }
      setBusy(false)
      return
    }
    const failures: string[] = []
    for (const pub of removable) {
      const dest = pub.destination_id as string
      if (!unpublish[dest]) continue
      try {
        await createJob({ kind: 'GITHUB_UNPUBLISH', post_id: p.post_id, destination_id: dest, approved_paths: pub.removable_paths, idempotency_key: newKey() })
      } catch (err) {
        failures.push(a09Error(err))
      }
    }
    setBusy(false)
    if (failures.length > 0) {
      setPartial({ jobId: main.id, failures })
      return
    }
    void navigate(`/jobs/${main.id}`)
  }

  return (
    <div className="page">
      <h1 className="page-title">글 영구 삭제</h1>
      <p className="text page-lead a09-wrap">‘{p.title || '제목 없음'}’ 글을 영구 삭제합니다. 삭제한 글은 복원할 수 없습니다.</p>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}{' '}
          {notice.jobId && hasJob && <Link to={`/jobs/${notice.jobId}`}>진행 중인 작업 보기</Link>}
        </Banner>
      )}

      {p.blockers.length > 0 && (
        <section className="card a09-section" aria-labelledby="a09-blockers-title">
          <h2 id="a09-blockers-title" className="card-title">
            지금은 삭제할 수 없습니다
          </h2>
          <ul className="a09-bullets">
            {p.blockers.map((b) => (
              <li key={b.code}>
                {BLOCKER_TEXT[b.code] ?? b.message}{' '}
                {b.job_id && hasJob && <Link to={`/jobs/${b.job_id}`}>작업 보기 ({shortId(b.job_id)})</Link>}
              </li>
            ))}
          </ul>
          <div className="actions">
            <Link className="btn btn-quiet" to="/posts/trash">
              휴지통으로 이동
            </Link>
            <button type="button" className="btn btn-quiet" onClick={() => void reloadPlan()}>
              상태 다시 확인
            </button>
          </div>
        </section>
      )}

      {p.resume && <Banner kind="info">이전에 시작한 삭제가 끝나지 못했습니다. 이어서 마무리합니다.</Banner>}
      {p.unsynced && (
        <Banner kind="error">
          이 글의 최신 내용은 아직 Google Drive에 저장되지 않았습니다. 지금 삭제하면 이 내용은 어디에도 남지 않고 사라집니다.
        </Banner>
      )}

      <section className="card a09-section" aria-labelledby="a09-removed-title">
        <h2 id="a09-removed-title" className="card-title">
          지워지는 것
        </h2>
        <ul className="a09-bullets">
          <li>글 본문, 임시 저장 내용, 읽기용 사본, 검색 정보</li>
          <li>
            {p.drive.files === 'PRESENT'
              ? `Google Drive의 원본 파일과 보존한 버전 ${p.drive.version_count}개 (Drive 휴지통으로 이동)`
              : 'Google Drive에는 이 글의 파일이 없습니다.'}
          </li>
          <li>다른 글과의 관계 {p.counts.relations}개</li>
          <li>자료 사용 기록 {p.counts.asset_usages}개, 참고 자료 연결 {p.counts.reference_links}개</li>
        </ul>
        {p.drive.files === 'PRESENT' && p.drive.connection_status !== 'CONNECTED' && (
          <p className="text hint">
            {CAUSE_TEXT[p.drive.connection_status] ?? 'Google Drive에 연결되어 있지 않습니다.'} 삭제 중에 Drive 파일을 정리하지 못하면 작업 화면에서 어떻게 할지 물어봅니다.
          </p>
        )}
      </section>

      <section className="card a09-section" aria-labelledby="a09-kept-title">
        <h2 id="a09-kept-title" className="card-title">
          남는 것
        </h2>
        <ul className="a09-bullets">
          <li>이 글만 쓰던 자료 {p.counts.exclusive_assets}개 — 자료 보관함에 그대로 남습니다.</li>
          <li>GitHub에 발행한 파일 — 영구 삭제로는 지워지지 않습니다. 지우려면 아래에서 따로 선택하세요.</li>
          <li>발행 기록과 작업 기록</li>
        </ul>
        {p.publications.length > 0 && (
          <ul className="a09-bullets" aria-label="발행 기록">
            {p.publications.map((pub, i) => (
              <li key={pub.destination_id ?? i} className="a09-wrap">
                {pub.path ?? '경로 없음'}
              </li>
            ))}
          </ul>
        )}
      </section>

      {removable.length > 0 && (
        <section className="card a09-section" aria-labelledby="a09-unpub-title">
          <h2 id="a09-unpub-title" className="card-title">
            GitHub 발행물도 삭제 (선택)
          </h2>
          <p className="text">
            글 삭제와 GitHub 발행물 삭제는 서로 다른 작업입니다. 선택하면 글 삭제를 접수한 뒤 대상마다 발행물 삭제 작업을 따로 접수하며, 하나가 실패해도 다른 하나는 되돌리지 않습니다. GitHub의 과거 기록(commit)에는 내용이 계속 남습니다.
          </p>
          {removable.map((pub) => {
            const dest = pub.destination_id as string
            return (
              <div key={dest} className="field field-check">
                <input id={`a09-unpub-${dest}`} type="checkbox" checked={Boolean(unpublish[dest])} disabled={busy} onChange={(e) => setUnpublish({ ...unpublish, [dest]: e.target.checked })} />
                <label htmlFor={`a09-unpub-${dest}`}>
                  <span className="a09-wrap">GitHub 발행물도 삭제: {pub.removable_paths.join(', ')}</span>
                </label>
              </div>
            )
          })}
        </section>
      )}

      <form className="card a09-section" onSubmit={(e) => void submit(e)} aria-labelledby="a09-confirm-title">
        <h2 id="a09-confirm-title" className="card-title">
          삭제 확인
        </h2>
        <div className="field">
          <label htmlFor="a09-confirm-input">계속하려면 ‘{DELETE_PHRASE}’을(를) 그대로 입력하세요.</label>
          <input id="a09-confirm-input" type="text" autoComplete="off" value={typed} disabled={blocked || busy} onChange={(e) => setTyped(e.target.value)} />
        </div>
        {p.expires_at && <p className="hint">이 확인 정보는 {formatDateTime(p.expires_at)}까지 유효합니다.</p>}
        <div className="actions">
          <button type="submit" className="btn btn-danger" disabled={!canSubmit}>
            {busy ? '접수하는 중…' : '영구 삭제'}
          </button>
          <Link className="btn btn-quiet" to="/posts/trash">
            취소하고 돌아가기
          </Link>
        </div>
      </form>
    </div>
  )
}

