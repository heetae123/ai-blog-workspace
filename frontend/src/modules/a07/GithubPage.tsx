import { Link, useLocation, useSearchParams } from 'react-router'
import { messageForCode } from '../../shared/api/messages'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { ConnectionNotice } from './ConnectionNotice'
import { useSettings, usePublishStatus } from './hooks'
import { PostPicker } from './PostPicker'
import { PostPublish } from './PostPublish'
import { PublishSteps } from './PublishSteps'
import { SettingsPanel } from './SettingsPanel'
import { PublishSummaryCard } from './SummaryCard'
import { publishReturnTo } from './util'
import './a07.css'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default function GithubPage() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const raw = params.get('post_id')
  const postId = raw && UUID_RE.test(raw) ? raw : null
  const settings = useSettings()
  const status = usePublishStatus(postId ?? '', postId !== null)
  const returnTo = publishReturnTo(location.pathname, location.search)

  // OAuth callback result (?connected=github or ?error=<code>&provider=github), shown until dismissed.
  const connectedNow = params.get('connected') === 'github'
  const errorCode = params.get('provider') === 'github' ? params.get('error') : null
  const dismissResult = () => {
    const next = new URLSearchParams(params)
    for (const k of ['connected', 'error', 'provider']) next.delete(k)
    setParams(next, { replace: true })
  }

  return (
    <div className="page">
      <h1 className="page-title">GitHub 발행</h1>
      <p className="text page-lead">
        글을 내 GitHub 저장소에 Markdown 파일로 올립니다. 발행 전에 미리보기로 올라갈 파일과 경고를 확인하고, 동의한 내용만 그대로 올라갑니다.
      </p>
      {connectedNow && (
        <Banner kind="success" onDismiss={dismissResult}>
          GitHub 연결이 완료되었습니다. 아래 안내에 따라 다음 단계를 진행해 주세요.
        </Banner>
      )}
      {errorCode && (
        <Banner kind="error" onDismiss={dismissResult}>
          GitHub 연결에 실패했습니다. {messageForCode(errorCode) ?? '알 수 없는 오류가 발생했습니다.'}
        </Banner>
      )}
      {raw && !postId && (
        <ErrorState
          message="글 주소가 올바르지 않습니다."
          action={
            <Link className="btn btn-quiet" to="/posts">
              게시글 목록으로
            </Link>
          }
        />
      )}
      {!postId && <PostPicker />}
      {settings.isPending && <LoadingState />}
      {settings.isError && (
        <ErrorState
          error={settings.error}
          onRetry={() => void settings.refetch()}
          action={
            <Link className="btn btn-quiet" to="/settings/connections">
              연결 설정으로 이동
            </Link>
          }
        />
      )}
      {settings.data && (
        <>
          {settings.data.connection_status === 'ERROR' && <ConnectionNotice status="ERROR" returnTo={returnTo} />}
          <PublishSteps
            settings={settings.data}
            publishDone={status.data?.state === 'PUBLISHED' || status.data?.state === 'PR_OPEN'}
            connectionBody={<ConnectionNotice status={settings.data.connection_status === 'ERROR' ? 'CONNECTED' : settings.data.connection_status} returnTo={returnTo} />}
            repoBody={<SettingsPanel settings={settings.data} />}
            publishBody={
              postId ? (
                <PostPublish postId={postId} settings={settings.data} />
              ) : (
                <p className="text">위 목록에서 발행할 글을 골라 ‘발행하기’를 누르면 미리보기를 만들 수 있습니다.</p>
              )
            }
          />
          <details className="a07-details">
            <summary>발행 현황 자세히</summary>
            <PublishSummaryCard />
          </details>
        </>
      )}
    </div>
  )
}
