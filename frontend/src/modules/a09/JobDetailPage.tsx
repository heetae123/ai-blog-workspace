import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../app/shell/contexts'
import { ApiError } from '../../shared/api/client'
import { queryKeys } from '../../shared/api/queries'
import { formatDateTime } from '../../shared/format'
import { getRecoveryAdmin } from '../../shared/recoveryAdmin'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Glyph } from '../../shared/ui/Glyph'
import { Status } from '../../shared/ui/Status'
import { cancelJob, resolveJob, retryJob, type Decision, type Job } from './api'
import { a09Keys, useHasRoute, useJob, usePostLink } from './hooks'
import { TargetCell } from './JobsPage'
import {
  a09Error,
  decisionLabel,
  detailRows,
  isApiCode,
  isNotFound,
  KIND_LABEL,
  newKey,
  REVIEW_REASON_LABEL,
  shortId,
  STATE_KIND,
  STATE_LABEL,
  stepLabel,
} from './util'
import { JobDiagnosis } from './JobDiagnosis'
import './a09.css'

type Notice = { kind: 'success' | 'error' | 'info'; text: string }

function CompareLink({ job }: { job: Job }) {
  const hasDrive = useHasRoute('a05.post-drive')
  const hasGithub = useHasRoute('a07.github')
  if ((job.kind === 'DRIVE_SYNC' || job.kind === 'VERSION_RESTORE') && job.post_id && hasDrive) {
    return (
      <Link className="btn btn-quiet" to={`/posts/${job.post_id}/drive`}>
        Drive의 현재 파일 비교하기
      </Link>
    )
  }
  if ((job.kind === 'GITHUB_PUBLISH' || job.kind === 'GITHUB_UNPUBLISH') && hasGithub) {
    return (
      <Link className="btn btn-quiet" to={job.post_id ? `/publish/github?post_id=${job.post_id}` : '/publish/github'}>
        GitHub의 현재 파일 비교하기
      </Link>
    )
  }
  return null
}

function ReviewPanel({ job, busy, onResolve }: { job: Job; busy: boolean; onResolve: (decision: Decision) => void }) {
  const review = job.review
  const [decision, setDecision] = useState<Decision | ''>('')
  const [ack, setAck] = useState(false)
  if (!review) return null
  const rows = detailRows(review.details)
  const irreversible = decision !== '' && decision !== 'ABORT'
  const ready = decision !== '' && (!irreversible || ack)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (decision && ready) onResolve(decision)
  }
  return (
    <section className="card a09-section" aria-labelledby="a09-review-title">
      <h2 id="a09-review-title" className="card-title">
        확인이 필요합니다
      </h2>
      <p className="text">
        <strong>{REVIEW_REASON_LABEL[review.reason] ?? '확인이 필요합니다'}</strong>
      </p>
      <p className="text a09-wrap">{review.message}</p>
      {rows.length > 0 && (
        <dl className="a09-detail-table" aria-label="비교 정보">
          {rows.map((r) => (
            <div key={r.key} className="row">
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="actions">
        <CompareLink job={job} />
      </div>
      <form onSubmit={submit} className="a09-resolve">
        <fieldset className="a09-options">
          <legend>어떻게 할까요?</legend>
          {review.options.map((o) => (
            <div key={o} className="field field-check">
              <input
                id={`a09-opt-${o}`}
                type="radio"
                name="a09-decision"
                value={o}
                checked={decision === o}
                onChange={() => {
                  setDecision(o)
                  setAck(false)
                }}
              />
              <label htmlFor={`a09-opt-${o}`}>{decisionLabel(job.kind, o, review.reason)}</label>
            </div>
          ))}
        </fieldset>
        {irreversible && (
          <div className="field field-check">
            <input id="a09-ack" type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <label htmlFor="a09-ack">이 선택은 되돌릴 수 없습니다. 내용을 확인했습니다.</label>
          </div>
        )}
        <div className="actions">
          <button type="submit" className={decision === 'ABORT' ? 'btn btn-danger' : 'btn'} disabled={!ready || busy}>
            {decision === 'ABORT' ? '작업 그만두기' : '선택 적용'}
          </button>
        </div>
      </form>
    </section>
  )
}

export default function JobDetailPage() {
  const { jobId = '' } = useParams()
  const queryClient = useQueryClient()
  const from = useLocation().state?.jobFilters
  const jobsPath = typeof from==='string' && from ? '/jobs?'+from : '/jobs'
  const query = useJob(jobId)
  const hasJobs = useHasRoute('a09.jobs')
  const hasHistory = useHasRoute('a07.history')
  const hasGithub = useHasRoute('a07.github')
  const postLink = usePostLink()
  const [dialog, setDialog] = useState<'retry' | 'cancel' | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const resolveKey = useRef(newKey())

  const job = query.data
  const { account } = useAuth()
  const userId = account?.id
  const purgedPostId = job?.kind === 'POST_DELETE' && job.state === 'SUCCESS' ? job.post_id : null
  // MODULE_CONTRACTS 19.5: the server cannot clear the browser's recovery buffer, so the screen that sees the delete succeed does.
  useEffect(() => {
    if (!userId || !purgedPostId) return
    void getRecoveryAdmin()?.deletePost(userId, purgedPostId).catch(() => undefined)
  }, [userId, purgedPostId])
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: a09Keys.root }),
      queryClient.invalidateQueries({ queryKey: queryKeys.jobSummary }),
    ])
  }

  const act = async (work: () => Promise<Job>, success: string) => {
    setBusy(true)
    setNotice(null)
    try {
      const next = await work()
      queryClient.setQueryData(a09Keys.job(jobId), next)
      setNotice({ kind: 'success', text: success })
      await refresh()
    } catch (err) {
      setNotice({ kind: 'error', text: a09Error(err) })
      if (isApiCode(err, 'A09_INVALID_STATE') || isApiCode(err, 'A09_REVIEW_STALE') || isApiCode(err, 'A09_DECISION_NOT_ALLOWED')) await refresh()
    } finally {
      setBusy(false)
    }
  }

  const copyTrace = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id)
      setNotice({ kind: 'info', text: '추적 ID를 복사했습니다.' })
    } catch {
      setNotice({ kind: 'info', text: `추적 ID: ${id}` })
    }
  }

  if (query.isPending) {
    return (
      <div className="page">
        <LoadingState label="작업 정보를 불러오는 중…" />
      </div>
    )
  }
  if (query.isError || !job) {
    const missing = isNotFound(query.error)
    return (
      <div className="page">
        <h1 className="page-title">작업을 열 수 없습니다</h1>
        <ErrorState
          error={query.error}
          message={missing ? '작업을 찾을 수 없습니다. 삭제되었거나, 다른 사용자의 작업이거나, 보관 기간이 지난 작업일 수 있습니다.' : undefined}
          onRetry={missing ? undefined : () => void query.refetch()}
          action={
            hasJobs ? (
              <Link className="btn btn-quiet" to="/jobs">
                작업 목록으로
              </Link>
            ) : (
              <Link className="btn btn-quiet" to="/">
                홈으로 이동
              </Link>
            )
          }
        />
      </div>
    )
  }

  const can = (a: Job['allowed_actions'][number]) => job.allowed_actions.includes(a)
  const traceId = job.error?.trace_id ?? job.trace_id
  const deleted = job.kind === 'POST_DELETE' && job.state === 'SUCCESS'
  const retrySteps = job.steps

  return (
    <div className="page">
      {hasJobs && (
        <Link className="btn btn-link a09-back" to={jobsPath}>
          <Glyph name="back" />
          작업 목록
        </Link>
      )}
      <div className="page-head">
        <h1 className="page-title a09-title">
          {KIND_LABEL[job.kind]} <Status kind={STATE_KIND[job.state]}>{STATE_LABEL[job.state]}</Status>
          {job.cancel_requested && <span className="badge badge-warn">취소 요청됨</span>}
        </h1>
        {(can('RETRY') || can('CANCEL')) && (
          <div className="actions">
            {can('RETRY') && (
              <button type="button" className="btn" disabled={busy} onClick={() => setDialog('retry')}>
                다시 시도
              </button>
            )}
            {can('CANCEL') && (
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setDialog('cancel')}>
                취소
              </button>
            )}
          </div>
        )}
      </div>
      {account.role==='ADMIN' && <div className="actions a09-section">
        <Link className="btn btn-quiet" to={'/admin/logs?job_id='+job.id}>이 작업의 로그</Link>
        <Link className="btn btn-quiet" to="/admin/health#h-proc">처리기 상태</Link>
        {job.owner_id!==account.id && <span className="hint" style={{alignSelf:'center'}}>다른 사용자의 작업은 조회만 가능합니다.</span>}
      </div>}
      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      {job.cancel_requested && <p className="text">취소를 요청했습니다. 안전한 단계에 이르면 멈춥니다. 이미 외부에 반영된 내용은 되돌리지 않습니다.</p>}
      {deleted && <p className="text">글과 관련 데이터를 삭제했습니다. GitHub에 발행한 파일은 따로 삭제하기 전까지 그대로 남아 있습니다.</p>}
      {deleted && job.post_id && hasGithub && (
        <p className="text">
          <Link to={`/publish/github?post_id=${job.post_id}`}>GitHub 발행물 확인·철회하기</Link>
        </p>
      )}
      {job.kind === 'GITHUB_UNPUBLISH' && hasHistory && (
        <p className="text">
          <Link to={job.post_id ? `/publish/history?post_id=${job.post_id}` : '/publish/history'}>발행 이력에서 확인하기</Link>
        </p>
      )}

      {account.role==='ADMIN' && job.state==='FAILED' && <JobDiagnosis key={job.id} job={job}/>}
      {job.error && (
        <section className="card a09-section" aria-labelledby="a09-error-title">
          <h2 id="a09-error-title" className="card-title">
            {job.state === 'RETRYING' ? '일시적인 오류가 있었습니다' : '문제가 생겼습니다'}
          </h2>
          <p className="text a09-wrap">{job.error.message}</p>
          {traceId && (
            <p className="hint a09-wrap">
              추적 ID: <code>{traceId}</code>{' '}
              <button type="button" className="btn btn-quiet" onClick={() => void copyTrace(traceId)}>
                추적 ID 복사
              </button>
            </p>
          )}
        </section>
      )}

      {job.state === 'REVIEW_REQUIRED' && job.review && can('RESOLVE') && (
        <ReviewPanel
          key={job.review.token}
          job={job}
          busy={busy}
          onResolve={(decision) => {
            const token = job.review?.token
            if (!token) return
            void act(async () => {
              try {
                const next = await resolveJob(job.id, { decision, review_token: token, idempotency_key: resolveKey.current })
                resolveKey.current = newKey()
                return next
              } catch (err) {
                // A server answer settles this key; only a lost response keeps it so a resend stays idempotent.
                if (!(err instanceof ApiError) || err.status !== 0) resolveKey.current = newKey()
                throw err
              }
            }, decision === 'ABORT' ? '작업을 그만두었습니다.' : '선택을 적용했습니다. 작업을 이어서 진행합니다.')
          }}
        />
      )}

      {job.state==='REVIEW_REQUIRED' && job.review && !can('RESOLVE') && <section className="card a09-section">
        <h2 className="card-title">{REVIEW_REASON_LABEL[job.review.reason] ?? '확인 필요'}</h2>
        <p className="text">{job.review.message}</p>
        {detailRows(job.review.details).map(row=><p className="hint" key={row.key}>{row.label} · {row.value}</p>)}
      </section>}
      <section className="card a09-section" aria-labelledby="a09-summary-title">
        <h2 id="a09-summary-title" className="card-title">
          작업 정보
        </h2>
        <dl className="a09-detail-table">
          <div className="row">
            <dt>대상</dt>
            <dd>
              <TargetCell job={job} />
            </dd>
          </div>
          <div className="row">
            <dt>현재 단계</dt>
            <dd>{job.step ? stepLabel(job.step) : '없음'}</dd>
          </div>
          <div className="row">
            <dt>시도</dt>
            <dd>
              {job.attempt}/{job.max_attempts}
            </dd>
          </div>
          <div className="row">
            <dt>접수</dt>
            <dd>{formatDateTime(job.created_at)}</dd>
          </div>
          <div className="row">
            <dt>시작</dt>
            <dd>{formatDateTime(job.started_at)}</dd>
          </div>
          <div className="row">
            <dt>끝난 시각</dt>
            <dd>{job.finished_at ? formatDateTime(job.finished_at) : '아직 끝나지 않음'}</dd>
          </div>
          {job.next_attempt_at && job.state === 'RETRYING' && (
            <div className="row">
              <dt>다음 재시도</dt>
              <dd>{formatDateTime(job.next_attempt_at)}</dd>
            </div>
          )}
        </dl>
        {job.blocked_by && (
          <p className="text">
            앞선 작업이 끝나기를 기다리고 있습니다. <Link to={`/jobs/${job.blocked_by}`}>앞선 작업 보기 ({shortId(job.blocked_by)})</Link>
          </p>
        )}
        {job.post_id && !deleted && account.id===job.owner_id && (
          <p className="text">
            <Link className="btn btn-link a09-open" to={postLink(job.post_id)}>대상 글 열기</Link>
          </p>
        )}
      </section>

      <section className="card a09-section" aria-labelledby="a09-steps-title">
        <h2 id="a09-steps-title" className="card-title">
          진행 단계
        </h2>
        {retrySteps.length === 0 ? (
          <p className="text hint">끝난 단계가 아직 없습니다.</p>
        ) : (
          <ol className="a09-steps">
            {retrySteps.map((s) => (
              <li key={s.name} className="a09-step">
                <Status kind={s.state === 'DONE' ? 'ok' : 'error'}>{s.state === 'DONE' ? '완료' : '실패'}</Status>
                <span className="a09-step-name">{stepLabel(s.name)}</span>
                <span className="hint">{formatDateTime(s.finished_at)}</span>
              </li>
            ))}
          </ol>
        )}
        {job.step && !retrySteps.some((s) => s.name === job.step) && (
          <p className="hint">지금 진행 중인 단계: {stepLabel(job.step)}</p>
        )}
      </section>

      {dialog === 'retry' && (
        <ConfirmDialog
          title="이 작업을 다시 시도할까요?"
          onCancel={() => setDialog(null)}
          actions={[
            { label: '닫기', kind: 'quiet', onClick: () => setDialog(null) },
            {
              label: '다시 시도',
              onClick: () => {
                setDialog(null)
                void act(() => retryJob(job.id), '다시 시도를 접수했습니다.')
              },
            },
          ]}
        >
          <p className="text">같은 입력으로 다시 실행합니다. 이미 끝난 단계는 건너뜁니다.</p>
        </ConfirmDialog>
      )}
      {dialog === 'cancel' && (
        <ConfirmDialog
          title="이 작업을 취소할까요?"
          onCancel={() => setDialog(null)}
          actions={[
            { label: '닫기', kind: 'quiet', onClick: () => setDialog(null) },
            {
              label: '작업 취소',
              kind: 'danger',
              onClick: () => {
                setDialog(null)
                void act(() => cancelJob(job.id), job.state === 'RUNNING' ? '취소를 요청했습니다.' : '작업을 취소했습니다.')
              },
            },
          ]}
        >
          <p className="text">{job.state === 'RUNNING' ? '진행 중인 작업은 안전한 단계에서 멈춥니다. 이미 외부에 반영된 내용은 되돌리지 않습니다.' : '아직 시작하지 않았거나 확인을 기다리는 작업을 취소합니다.'}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
