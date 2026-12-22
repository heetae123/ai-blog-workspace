import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner } from '../../shared/ui/StateViews'
import { Status } from '../../shared/ui/Status'
import { getRemote, refreshStatus, submitUnpublish, type PublishRemoteFile, type PublishStatus } from './api'
import { a07Keys, useHasRoute } from './hooks'
import { a07Error, formatSize, isCode, newKey, REMOTE_STATE_LABEL, safeHttpsUrl, savedAs, shortSha, STATE_KIND, STATE_HELP, STATE_LABEL } from './util'

const TEN_MIN = 10 * 60 * 1000

interface Props {
  status: PublishStatus
  canWrite: boolean
}

export function StatusPanel({ status: s, canWrite }: Props) {
  const queryClient = useQueryClient()
  const hasJob = useHasRoute('a09.job')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string; jobId?: string } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [remote, setRemote] = useState<PublishRemoteFile | null>(null)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const autoRef = useRef(false)

  const canRefresh = s.destination_id !== null && s.state !== 'NOT_PUBLISHED' && s.state !== 'PUBLISHING'
  const canUnpublish = canWrite && s.destination_id !== null && s.published_revision !== null && s.state !== 'PUBLISHING' && s.removable_paths.length > 0

  const refresh = async (auto = false) => {
    if (!s.destination_id) return
    setBusy(true)
    if (!auto) setNotice(null)
    try {
      const fresh = await refreshStatus({ post_id: s.post_id, destination_id: s.destination_id })
      queryClient.setQueryData(a07Keys.status(s.post_id), fresh)
      void queryClient.invalidateQueries({ queryKey: a07Keys.summary })
      if (!auto) setNotice({ kind: 'success', text: 'GitHub에서 최신 상태를 확인했습니다.' })
    } catch (err) {
      if (!auto) setNotice({ kind: 'error', text: a07Error(err) })
    } finally {
      setBusy(false)
    }
  }

  // 17.7: a PR_OPEN record whose last check is older than 10 minutes is reconciled once when the screen opens.
  useEffect(() => {
    if (autoRef.current || s.state !== 'PR_OPEN') return
    const last = s.last_checked_at ? new Date(s.last_checked_at).getTime() : 0
    if (Date.now() - last > TEN_MIN) {
      autoRef.current = true
      // oxlint-disable-next-line react/set-state-in-effect -- one-time reconcile when the screen opens (17.7); refresh() sets state after the request
      void refresh(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.state, s.last_checked_at])

  const unpublish = async () => {
    if (!s.destination_id) return
    setBusy(true)
    setNotice(null)
    try {
      const job = await submitUnpublish({
        post_id: s.post_id,
        destination_id: s.destination_id,
        approved_paths: s.removable_paths,
        idempotency_key: newKey(),
      })
      setConfirming(false)
      setNotice({ kind: 'success', text: '철회 요청을 접수했습니다. 처리가 끝나면 상태가 바뀝니다.', jobId: job.id })
      await queryClient.invalidateQueries({ queryKey: a07Keys.root })
    } catch (err) {
      setConfirming(false)
      if (isCode(err, 'A07_UNPUBLISH_PATHS_STALE')) await queryClient.invalidateQueries({ queryKey: a07Keys.status(s.post_id) })
      setNotice({ kind: 'error', text: a07Error(err) })
    } finally {
      setBusy(false)
    }
  }

  const loadRemote = async () => {
    setRemoteBusy(true)
    setRemoteError(null)
    try {
      setRemote(await getRemote(s.post_id, s.destination_id ?? undefined))
    } catch (err) {
      setRemoteError(a07Error(err))
    } finally {
      setRemoteBusy(false)
    }
  }

  const fileLink = safeHttpsUrl(s.file_url)
  const prLink = safeHttpsUrl(s.pr_url)
  const showRemoteWarn = s.remote_state === 'MODIFIED' || s.remote_state === 'MISSING'

  return (
    <section className="a07-status" aria-labelledby="a07-status-title">
      <div className="a07-status-line">
        <h2 id="a07-status-title" className="a07-h2">
          발행 상태 <Status kind={STATE_KIND[s.state]}>{STATE_LABEL[s.state]}</Status>
        </h2>
        <div className="actions">
          <button type="button" className="btn btn-link" disabled={busy || !canRefresh} onClick={() => void refresh()}>
            {busy ? '확인하는 중…' : '상태 새로고침'}
          </button>
          {s.path !== null && s.destination_id && (
            <button type="button" className="btn btn-link" disabled={remoteBusy} onClick={() => void loadRemote()}>
              {remoteBusy ? '불러오는 중…' : 'GitHub의 현재 파일 보기'}
            </button>
          )}
          <Link className="btn btn-link" to="/publish/github#status">
            전체 발행 현황
          </Link>
          {canUnpublish && (
            <button type="button" className="btn btn-quiet a07-withdraw" disabled={busy} onClick={() => setConfirming(true)}>
              발행 철회
            </button>
          )}
        </div>
      </div>
      <p className="text">{STATE_HELP[s.state]}</p>
      {s.outdated && s.state !== 'NOT_PUBLISHED' && (
        <p className="text">
          <Status kind="warn">발행 후 수정됨</Status> 글을 발행한 뒤 다시 수정했습니다. 최신 내용을 올리려면 다시 발행해 주세요.
        </p>
      )}
      {!s.post_exists && <p className="hint">이 글은 영구 삭제되었습니다. 발행 기록만 남아 있으며, 저장소의 파일은 철회할 때만 지워집니다.</p>}
      {showRemoteWarn && (
        <p className="text" role="status">
          <Status kind="warn">{REMOTE_STATE_LABEL[s.remote_state]}</Status> 저장소의 파일이 이 서비스가 올린 내용과 다릅니다. 다음 발행 때 확인을 요청합니다.
        </p>
      )}
      {(s.pr_number !== null || (s.job_id && hasJob)) && (
        <p className="a07-links">
          {s.pr_number !== null && (
            <span>
              Pull Request{' '}
              {prLink ? (
                <a href={prLink} target="_blank" rel="noreferrer noopener">
                  #{s.pr_number} 열기 (새 창)
                </a>
              ) : (
                `#${s.pr_number}`
              )}
            </span>
          )}
          {s.job_id && hasJob && <Link to={`/jobs/${s.job_id}`}>마지막 작업 보기</Link>}
        </p>
      )}
      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text} {notice.jobId && hasJob && <Link to={`/jobs/${notice.jobId}`}>작업 진행 보기</Link>}
        </Banner>
      )}
      <details className="a07-fold">
        <summary>
          <span className="a07-fold-name">발행 상태 자세히</span>
          <Glyph name="chevron-down" />
        </summary>
        <dl className="a07-facts">
          <dt>저장소에 올라간 내용</dt>
          <dd>{savedAs(s.published_revision)}</dd>
          <dt>마지막으로 요청한 내용</dt>
          <dd>{savedAs(s.revision)}</dd>
          <dt>파일 경로</dt>
          <dd>
            {s.path === null ? '아직 없음' : fileLink ? (
              <a href={fileLink} target="_blank" rel="noreferrer noopener">
                {s.path}
              </a>
            ) : (
              s.path
            )}
          </dd>
          <dt>변경 기록(커밋)</dt>
          <dd>{shortSha(s.commit_sha)}</dd>
          <dt>저장소 파일 확인</dt>
          <dd>{REMOTE_STATE_LABEL[s.remote_state]}</dd>
          <dt>마지막 GitHub 확인</dt>
          <dd>{formatDateTime(s.last_checked_at)}</dd>
          {s.other_destination_ids.length > 0 && (
            <>
              <dt>다른 저장소의 발행물</dt>
              <dd>{s.other_destination_ids.length}곳에 남아 있음</dd>
            </>
          )}
        </dl>
      </details>
      {remoteError && (
        <p className="field-error" role="alert">
          {remoteError}
        </p>
      )}
      {remote && <RemoteView file={remote} onClose={() => setRemote(null)} />}
      {confirming && (
        <ConfirmDialog
          title="발행을 철회할까요?"
          onCancel={() => setConfirming(false)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setConfirming(false), disabled: busy },
            { label: busy ? '요청하는 중…' : '철회하기', kind: 'danger', onClick: () => void unpublish(), disabled: busy },
          ]}
        >
          <p className="text">다음 파일을 저장소에서 삭제합니다.</p>
          <ul className="a07-list" aria-label="삭제될 파일">
            {s.removable_paths.map((p) => (
              <li key={p} className="a07-item a07-wrap">
                {p}
              </li>
            ))}
          </ul>
          <p className="text">다른 글이 함께 쓰는 첨부 파일은 지우지 않습니다. 이미 만들어진 과거 커밋에는 내용이 그대로 남으며, 기록을 고쳐 쓰지는 않습니다.</p>
        </ConfirmDialog>
      )}
    </section>
  )
}

const REMOTE_FILE_LABEL = { PRESENT: '파일이 있음', MISSING: '파일이 없음', UNREADABLE: '읽을 수 없음(3MB 초과 또는 글자 형식이 아님)' } as const

function RemoteView({ file, onClose }: { file: PublishRemoteFile; onClose: () => void }) {
  const link = safeHttpsUrl(file.file_url)
  return (
    <div className="a07-remote" aria-label="GitHub 현재 파일">
      <h3 className="a07-h3">GitHub의 현재 파일</h3>
      <dl className="rows a07-rows">
        <div className="row">
          <dt>상태</dt>
          <dd>{REMOTE_FILE_LABEL[file.state]}</dd>
        </div>
        <div className="row">
          <dt>크기</dt>
          <dd>{formatSize(file.size_bytes)}</dd>
        </div>
        <div className="row">
          <dt>발행한 내용과 비교</dt>
          <dd>{file.matches_published === null ? '알 수 없음' : file.matches_published ? '같음' : '다름'}</dd>
        </div>
        <div className="row">
          <dt>읽은 시각</dt>
          <dd>{formatDateTime(file.fetched_at)}</dd>
        </div>
      </dl>
      {link && (
        <p className="hint">
          <a href={link} target="_blank" rel="noreferrer noopener">
            GitHub에서 열기 (새 창)
          </a>
        </p>
      )}
      {file.content !== null ? (
        <pre className="a07-pre" tabIndex={0} aria-label="저장소 파일 내용(글자 그대로 표시)">
          <code>{file.content}</code>
        </pre>
      ) : (
        <p className="hint">표시할 내용이 없습니다.</p>
      )}
      <div className="actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          닫기
        </button>
      </div>
    </div>
  )
}
