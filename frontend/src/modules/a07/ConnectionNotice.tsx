import { Link } from 'react-router'
import type { PublishSummary } from './api'

type Conn = PublishSummary['connection_status']

/** GitHub connection state (A10) with the way out: /settings/connections. Renders nothing when connected. */
export function ConnectionNotice({ status }: { status: Conn }) {
  switch (status) {
    case 'CONNECTED':
      return null
    case 'REAUTH_REQUIRED':
      return (
        <div className="state state-error" role="alert">
          <p className="text">GitHub 연결이 만료되었습니다. 다시 연결하기 전에는 발행과 저장소 확인을 할 수 없습니다. 이미 발행된 글은 그대로입니다.</p>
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
          <p className="text">글을 GitHub 저장소에 발행하려면 먼저 GitHub 계정을 연결해야 합니다.</p>
          <div className="actions">
            <Link className="btn" to="/settings/connections">
              GitHub 연결하러 가기
            </Link>
          </div>
        </div>
      )
  }
}
