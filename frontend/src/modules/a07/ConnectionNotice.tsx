import { useState } from 'react'
import { Link } from 'react-router'
import { startConnection } from '../../shared/api/auth'
import { errorMessage } from '../../shared/api/messages'
import { assignLocation, isSafeNavigationTarget } from '../../shared/navigation'
import type { PublishSummary } from './api'

type Conn = PublishSummary['connection_status']

/** Starts the GitHub OAuth flow with return_to = this page, so the user lands back here after connecting. */
function ConnectButton({ label, returnTo }: { label: string; returnTo: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      const started = await startConnection('GITHUB', { return_to: returnTo })
      if (!isSafeNavigationTarget(started.authorization_url)) throw new Error('unsafe authorization url')
      assignLocation(started.authorization_url)
    } catch (err) {
      setError(err instanceof Error && err.message === 'unsafe authorization url' ? '서버 응답을 해석하지 못했습니다.' : errorMessage(err))
      setBusy(false)
    }
  }
  return (
    <>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void go()}>
          {busy ? '이동 중…' : label}
        </button>
        <Link className="btn btn-quiet" to={`/settings/connections?return_to=${encodeURIComponent(returnTo)}`}>
          연결 설정에서 하기
        </Link>
      </div>
      {error && (
        <p className="field-error" role="alert">
          GitHub 연결을 시작하지 못했습니다. {error}
        </p>
      )}
    </>
  )
}

/** GitHub connection state (A10) with the way out: starts the OAuth flow and returns here. Renders nothing when connected. */
export function ConnectionNotice({ status, returnTo = '/publish/github' }: { status: Conn; returnTo?: string }) {
  switch (status) {
    case 'CONNECTED':
      return null
    case 'REAUTH_REQUIRED':
      return (
        <div className="state state-error" role="alert">
          <p className="text">GitHub 연결이 만료되었습니다. 다시 연결하기 전에는 발행과 저장소 확인을 할 수 없습니다. 이미 발행된 글은 그대로입니다.</p>
          <ConnectButton label="다시 연결하기" returnTo={returnTo} />
        </div>
      )
    case 'ERROR':
      return (
        <div className="state state-error" role="alert">
          <p className="text">GitHub와 통신하지 못했습니다. 잠시 후 다시 시도해 주세요. 문제가 계속되면 연결 설정을 확인해 주세요.</p>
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
          <p className="state-title">GitHub가 연결되어 있지 않습니다.</p>
          <p className="text">글을 GitHub 저장소에 발행하려면 먼저 GitHub 계정을 연결해야 합니다. 연결을 마치면 이 화면으로 돌아옵니다.</p>
          <ConnectButton label="GitHub 연결하러 가기" returnTo={returnTo} />
        </div>
      )
  }
}
