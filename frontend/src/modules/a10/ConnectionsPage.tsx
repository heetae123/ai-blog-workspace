import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { deleteConnection, startConnection } from '../../shared/api/auth'
import { ApiError } from '../../shared/api/client'
import { errorMessage, messageForCode, PROVIDER_LABEL, PROVIDER_PATH_LABEL } from '../../shared/api/messages'
import type { Connection, ConnectionProvider, ConnectionStatus } from '../../shared/api/models'
import { queryKeys, useConnections } from '../../shared/api/queries'
import { formatDateTime } from '../../shared/format'
import { assignLocation, isSafeNavigationTarget, safeInternalPath } from '../../shared/navigation'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { SettingsTabs } from './SettingsTabs'
import './a10.css'

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  CONNECTED: '연결됨',
  REAUTH_REQUIRED: '다시 연결 필요',
  ERROR: '오류',
  NOT_CONNECTED: '연결 안 됨',
}
const STATUS_BADGE: Record<ConnectionStatus, string> = {
  CONNECTED: 'badge-ok',
  REAUTH_REQUIRED: 'badge-warn',
  ERROR: 'badge-error',
  NOT_CONNECTED: 'badge-muted',
}
const PURPOSE: Record<ConnectionProvider, string> = {
  GOOGLE_LOGIN: 'Google 계정으로 이 서비스에 로그인할 때 사용합니다.',
  GOOGLE_DRIVE: '게시글 원본을 Google Drive에 저장할 때 사용합니다.',
  GITHUB: '게시글을 GitHub 저장소에 발행할 때 사용합니다.',
}
const DISCONNECT_NOTE: Record<ConnectionProvider, string> = {
  GOOGLE_LOGIN: '연결을 해제하면 Google 계정으로 로그인할 수 없습니다. 이메일과 비밀번호 로그인은 계속 사용할 수 있습니다.',
  GOOGLE_DRIVE: 'Drive에 이미 저장된 원본 파일은 삭제되지 않습니다. 다시 연결하기 전에는 Drive 저장과 동기화를 사용할 수 없습니다.',
  GITHUB: 'GitHub에 이미 발행된 파일은 그대로 남습니다. 다시 연결하기 전에는 발행할 수 없습니다.',
}

type Result = { kind: 'success' | 'error'; text: string }

/** Reads the callback result (?connected= / ?error=&provider=) once, then removes it from the URL. */
function useCallbackResult(): [Result | null, () => void] {
  const [params, setParams] = useSearchParams()
  const queryClient = useQueryClient()
  const [result, setResult] = useState<Result | null>(null)
  const handled = useRef(false)
  useEffect(() => {
    if (handled.current) return
    const connected = params.get('connected')
    const error = params.get('error')
    if (!connected && !error) return
    handled.current = true
    const providerName = PROVIDER_PATH_LABEL[params.get('provider') ?? connected ?? ''] ?? '외부 서비스'
    if (error) {
      const reason = messageForCode(error) ?? '알 수 없는 오류가 발생했습니다.'
      // oxlint-disable-next-line react/set-state-in-effect -- shows the one-time OAuth return result from the URL; runs once per visit
      setResult({ kind: 'error', text: `${providerName} 연결에 실패했습니다. ${reason}` })
    } else {
      setResult({ kind: 'success', text: `${providerName} 연결이 완료되었습니다.` })
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.connections })
    setParams(new URLSearchParams(), { replace: true })
  }, [params, setParams, queryClient])
  return [result, () => setResult(null)]
}

export default function ConnectionsPage() {
  const connections = useConnections()
  const queryClient = useQueryClient()
  const [callbackResult, clearCallbackResult] = useCallbackResult()
  const [actionResult, setActionResult] = useState<Result | null>(null)
  const [busy, setBusy] = useState<ConnectionProvider | null>(null)
  const [confirming, setConfirming] = useState<ConnectionProvider | null>(null)
  const [passwordFor, setPasswordFor] = useState<ConnectionProvider | null>(null)
  // Where the user came from (e.g. the publish screen): kept across the callback, which clears the URL params.
  const [searchParams] = useSearchParams()
  const [returnTo] = useState(() => {
    const raw = searchParams.get('return_to')
    const path = safeInternalPath(raw, '')
    return path !== '' && path !== '/settings/connections' ? path : null
  })

  const result = actionResult ?? callbackResult

  const goToProvider = async (provider: ConnectionProvider, body: { current_password?: string } = {}) => {
    // return_to only applies to the CONNECT flows (Drive, GitHub); the server validates it again.
    const started = await startConnection(provider, returnTo && provider !== 'GOOGLE_LOGIN' ? { ...body, return_to: returnTo } : body)
    if (!isSafeNavigationTarget(started.authorization_url)) {
      throw new ApiError({ status: 0, code: 'UNEXPECTED_RESPONSE', message: '서버 응답을 해석하지 못했습니다.' })
    }
    assignLocation(started.authorization_url)
  }

  const connect = async (provider: ConnectionProvider) => {
    if (provider === 'GOOGLE_LOGIN') {
      setPasswordFor(provider)
      return
    }
    setBusy(provider)
    setActionResult(null)
    try {
      await goToProvider(provider)
    } catch (err) {
      setActionResult({ kind: 'error', text: `${PROVIDER_LABEL[provider]} 연결을 시작하지 못했습니다. ${errorMessage(err)}` })
      setBusy(null)
    }
  }

  const disconnect = async (provider: ConnectionProvider) => {
    setConfirming(null)
    setBusy(provider)
    setActionResult(null)
    try {
      await deleteConnection(provider)
      await queryClient.invalidateQueries({ queryKey: queryKeys.connections })
      setActionResult({ kind: 'success', text: `${PROVIDER_LABEL[provider]} 연결을 해제했습니다.` })
    } catch (err) {
      setActionResult({ kind: 'error', text: `${PROVIDER_LABEL[provider]} 연결을 해제하지 못했습니다. ${errorMessage(err)}` })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="page">
      <h1 className="page-title">설정</h1>
      <SettingsTabs />
      {returnTo && (
        <p className="text">
          <Link className="btn btn-quiet" to={returnTo}>
            돌아가기
          </Link>
        </p>
      )}
      {result && (
        <Banner
          kind={result.kind}
          onDismiss={() => {
            setActionResult(null)
            clearCallbackResult()
          }}
        >
          {result.text}
        </Banner>
      )}
      {connections.isPending && <LoadingState />}
      {connections.isError && (
        <ErrorState
          error={connections.error}
          onRetry={() => void connections.refetch()}
          action={
            <Link className="btn btn-quiet" to="/">
              홈으로 이동
            </Link>
          }
        />
      )}
      {connections.data && connections.data.items.length === 0 && (
        <EmptyState title="연결할 수 있는 외부 서비스가 없습니다." />
      )}
      {connections.data && connections.data.items.length > 0 && (
        <ul className="conn-list" aria-label="외부 연결 목록">
          {connections.data.items.map((c) => (
            <ConnectionCard
              key={c.provider}
              connection={c}
              busy={busy === c.provider}
              disabled={busy !== null}
              onConnect={() => void connect(c.provider)}
              onDisconnect={() => setConfirming(c.provider)}
            />
          ))}
        </ul>
      )}

      {confirming && (
        <ConfirmDialog
          title={`${PROVIDER_LABEL[confirming]} 연결을 해제할까요?`}
          onCancel={() => setConfirming(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setConfirming(null) },
            { label: '연결 해제', kind: 'danger', onClick: () => void disconnect(confirming) },
          ]}
        >
          <p className="text">{DISCONNECT_NOTE[confirming]}</p>
        </ConfirmDialog>
      )}
      {passwordFor && (
        <LinkPasswordDialog
          provider={passwordFor}
          onCancel={() => setPasswordFor(null)}
          onSubmit={(password) => goToProvider(passwordFor, { current_password: password })}
        />
      )}
    </div>
  )
}

function ConnectionCard({
  connection: c,
  busy,
  disabled,
  onConnect,
  onDisconnect,
}: {
  connection: Connection
  busy: boolean
  disabled: boolean
  onConnect: () => void
  onDisconnect: () => void
}) {
  const name = PROVIDER_LABEL[c.provider]
  const problem = c.status === 'REAUTH_REQUIRED' || c.status === 'ERROR'
  const reason = problem ? (c.error_code ? (messageForCode(c.error_code) ?? '원인을 확인하지 못했습니다.') : '원인을 확인하지 못했습니다.') : null
  return (
    <li className="card conn-card">
      <div className="conn-head">
        <h2 className="conn-name">{name}</h2>
        <span className={`badge ${STATUS_BADGE[c.status]}`}>{STATUS_LABEL[c.status]}</span>
      </div>
      <p className="text">{PURPOSE[c.provider]}</p>
      {c.account_label && c.status !== 'NOT_CONNECTED' && (
        <p className="text clip">
          연결된 계정: <strong>{c.account_label}</strong>
        </p>
      )}
      {c.connected_at && c.status !== 'NOT_CONNECTED' && <p className="text hint">연결한 시각: {formatDateTime(c.connected_at)}</p>}
      {reason && <p className="text field-error">{reason}</p>}
      <div className="actions">
        {c.status === 'NOT_CONNECTED' && (
          <button type="button" className="btn" disabled={disabled} aria-label={`${name} 연결`} onClick={onConnect}>
            {busy ? '이동 중…' : '연결'}
          </button>
        )}
        {problem && (
          <button type="button" className="btn" disabled={disabled} aria-label={`${name} 다시 연결`} onClick={onConnect}>
            {busy ? '이동 중…' : '다시 연결'}
          </button>
        )}
        {c.status !== 'NOT_CONNECTED' && (
          <button type="button" className="btn btn-quiet" disabled={disabled} aria-label={`${name} 연결 해제`} onClick={onDisconnect}>
            연결 해제
          </button>
        )}
      </div>
    </li>
  )
}

/** Linking Google login needs the current password (re-authentication, AUD-06). */
function LinkPasswordDialog({
  provider,
  onCancel,
  onSubmit,
}: {
  provider: ConnectionProvider
  onCancel: () => void
  onSubmit: (password: string) => Promise<void>
}) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!password) {
      setError('현재 비밀번호를 입력해 주세요.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSubmit(password)
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'A10_INVALID_CREDENTIALS' ? '현재 비밀번호가 올바르지 않습니다.' : errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title={`${PROVIDER_LABEL[provider]} 연결`}
      onCancel={onCancel}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onCancel },
        { label: busy ? '이동 중…' : '확인하고 연결', onClick: () => void submit(), disabled: busy },
      ]}
    >
      <form className="form" onSubmit={(e) => void submit(e)} noValidate>
        <p className="text">계정 보호를 위해 현재 비밀번호를 한 번 더 확인합니다. 확인 후 Google 화면으로 이동합니다.</p>
        <div className="field">
          <label htmlFor="link-password">현재 비밀번호</label>
          <input id="link-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </ConfirmDialog>
  )
}
