import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { getDriveStatus, putDriveFolder, type DriveStatus } from './api'
import { a05Keys, useDriveStatus } from './hooks'
import { a05Error, CONNECTION_BADGE, CONNECTION_LABEL, FOLDER_LABEL, safeHttpsUrl, SYNC_BADGE, SYNC_LABEL } from './util'
import './a05.css'

const CONNECT_LINK = (
  <Link className="btn" to="/settings/connections">
    Google Drive 연결하러 가기
  </Link>
)

export function ConnectionNotice({ status }: { status: DriveStatus }) {
  switch (status.connection_status) {
    case 'CONNECTED':
      return null
    case 'REAUTH_REQUIRED':
      return (
        <div className="state state-error" role="alert">
          <p className="text">Google Drive 연결이 만료되었습니다. 다시 연결하기 전까지 Drive 저장이 멈춰 있습니다. 작성한 내용은 이 서비스에 계속 저장되며, 다시 연결하면 자동으로 이어서 저장됩니다.</p>
          <div className="actions">
            <Link className="btn" to="/settings/connections">
              다시 연결하기
            </Link>
          </div>
        </div>
      )
    case 'ERROR':
      return (
        <div className="state state-error" role="alert">
          <p className="text">Google Drive와 통신하지 못했습니다. 잠시 후 자동으로 다시 시도합니다. 문제가 계속되면 연결 설정을 확인해 주세요.</p>
          <div className="actions">
            <Link className="btn btn-quiet" to="/settings/connections">
              연결 설정 확인
            </Link>
          </div>
        </div>
      )
    default:
      return (
        <div className="state">
          <p className="state-title">Google Drive가 연결되어 있지 않습니다.</p>
          <p className="text">연결하면 글 원본이 내 Google Drive에 안전하게 저장됩니다. 연결하지 않아도 글은 이 서비스에 계속 저장됩니다.</p>
          <div className="actions">{CONNECT_LINK}</div>
        </div>
      )
  }
}

export default function DrivePage() {
  const status = useDriveStatus()
  const queryClient = useQueryClient()
  const [checking, setChecking] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  const probe = async () => {
    setChecking(true)
    setNotice(null)
    try {
      const fresh = await getDriveStatus({ probe: true })
      queryClient.setQueryData(a05Keys.status(), fresh)
      setNotice({ kind: 'success', text: 'Google Drive 상태를 다시 확인했습니다.' })
    } catch (err) {
      setNotice({ kind: 'error', text: a05Error(err) })
    } finally {
      setChecking(false)
    }
  }

  const s = status.data
  return (
    <div className="page">
      <h1 className="page-title">Google Drive</h1>
      <p className="text page-lead">글 원본을 저장하는 Google Drive 연결과 폴더를 관리합니다.</p>
      {status.isPending && <LoadingState />}
      {status.isError && (
        <ErrorState
          error={status.error}
          onRetry={() => void status.refetch()}
          action={
            <Link className="btn btn-quiet" to="/settings/connections">
              연결 설정으로 이동
            </Link>
          }
        />
      )}
      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      {s && (
        <>
          <ConnectionNotice status={s} />
          <section className="card a05-section" aria-labelledby="a05-status-title">
            <h2 id="a05-status-title" className="card-title">
              연결 상태
            </h2>
            <dl className="rows">
              <div className="row">
                <dt>연결</dt>
                <dd>
                  <span className={`badge ${CONNECTION_BADGE[s.connection_status]}`}>{CONNECTION_LABEL[s.connection_status]}</span>
                </dd>
              </div>
              <div className="row">
                <dt>Google 계정</dt>
                <dd>{s.account_label ?? '연결된 계정 없음'}</dd>
              </div>
              <div className="row">
                <dt>저장 상태</dt>
                <dd>
                  <span className={`badge ${SYNC_BADGE[s.state]}`}>{SYNC_LABEL[s.state]}</span>
                </dd>
              </div>
              <div className="row">
                <dt>마지막 Drive 확인</dt>
                <dd>{formatDateTime(s.last_checked_at)}</dd>
              </div>
              <div className="row">
                <dt>마지막 저장 성공</dt>
                <dd>{formatDateTime(s.last_synced_at)}</dd>
              </div>
            </dl>
            <div className="actions a05-actions">
              <button type="button" className="btn btn-quiet" disabled={checking || !s.connected} onClick={() => void probe()}>
                {checking ? '확인하는 중…' : '지금 상태 확인'}
              </button>
              <Link className="btn btn-quiet" to="/storage/sync">
                저장 현황 보기
              </Link>
            </div>
          </section>
          <FolderPanel status={s} />
        </>
      )}
    </div>
  )
}

function FolderPanel({ status }: { status: DriveStatus }) {
  const queryClient = useQueryClient()
  const folder = status.folder
  const [name, setName] = useState(folder.name ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const needsRecreate = folder.state === 'MISSING' || folder.state === 'TRASHED'
  const link = safeHttpsUrl(folder.web_url)

  const save = async (recreate: boolean) => {
    setBusy(true)
    setMessage(null)
    try {
      const fresh = await putDriveFolder({ name: name.trim(), recreate })
      queryClient.setQueryData(a05Keys.status(), fresh)
      await queryClient.invalidateQueries({ queryKey: a05Keys.root })
      setMessage({ kind: 'success', text: recreate ? '폴더를 새로 만들었습니다.' : '폴더 이름을 저장했습니다.' })
    } catch (err) {
      setMessage({ kind: 'error', text: a05Error(err) })
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save(false)
  }

  return (
    <section className="card a05-section" aria-labelledby="a05-folder-title">
      <h2 id="a05-folder-title" className="card-title">
        원본 저장 폴더
      </h2>
      <p className="text">
        글 원본은 이 서비스가 내 Drive에 만든 폴더 안에만 저장됩니다. 이름만 정하면 되고, 정하지 않으면 첫 저장 때 기본 이름으로 만들어집니다.
      </p>
      <dl className="rows a05-rows">
        <div className="row">
          <dt>폴더 상태</dt>
          <dd>{FOLDER_LABEL[folder.state]}</dd>
        </div>
        <div className="row">
          <dt>폴더 이름</dt>
          <dd>{folder.name ?? '아직 없음'}</dd>
        </div>
        {link && (
          <div className="row">
            <dt>Drive에서 열기</dt>
            <dd>
              <a href={link} target="_blank" rel="noreferrer noopener">
                폴더 열기 (새 창)
              </a>
            </dd>
          </div>
        )}
      </dl>
      {needsRecreate && (
        <Banner kind="error">
          {folder.state === 'TRASHED' ? 'Drive 폴더가 휴지통에 있습니다.' : 'Drive에서 폴더를 찾을 수 없습니다.'} 새 폴더를 만들어야 저장이 다시 이어집니다. 기존 파일은 자동으로 옮겨지지 않습니다.
        </Banner>
      )}
      {folder.state === 'ACCOUNT_MISMATCH' && (
        <Banner kind="error">연결된 Google 계정이 이 폴더를 만든 계정과 다릅니다. 처음 연결했던 계정으로 다시 연결해 주세요.</Banner>
      )}
      {message && (
        <Banner kind={message.kind} onDismiss={() => setMessage(null)}>
          {message.text}
        </Banner>
      )}
      <form className="form a05-form" onSubmit={submit} aria-label="폴더 이름 설정">
        <div className="field">
          <label htmlFor="a05-folder-name">폴더 이름</label>
          <input id="a05-folder-name" type="text" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} disabled={!status.connected} />
          {!status.connected && <p className="hint">Google Drive를 연결하면 폴더 이름을 정할 수 있습니다.</p>}
        </div>
        <div className="actions">
          <button type="submit" className="btn" disabled={busy || !status.connected || name.trim() === '' || needsRecreate}>
            {folder.state === 'NOT_CREATED' ? '폴더 만들기' : '이름 저장'}
          </button>
          {needsRecreate && (
            <button type="button" className="btn btn-danger" disabled={busy || !status.connected || name.trim() === ''} onClick={() => void save(true)}>
              폴더 다시 만들기
            </button>
          )}
        </div>
      </form>
    </section>
  )
}
