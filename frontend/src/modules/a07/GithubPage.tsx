import { Link, useSearchParams } from 'react-router'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { ConnectionNotice } from './ConnectionNotice'
import { useSettings } from './hooks'
import { PostPublish } from './PostPublish'
import { SettingsPanel } from './SettingsPanel'
import { PublishSummaryCard } from './SummaryCard'
import './a07.css'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default function GithubPage() {
  const [params] = useSearchParams()
  const raw = params.get('post_id')
  const postId = raw && UUID_RE.test(raw) ? raw : null
  const settings = useSettings()

  return (
    <div className="page">
      <h1 className="page-title">GitHub 발행</h1>
      <p className="text page-lead">
        글을 내 GitHub 저장소에 Markdown 파일로 올립니다. 발행 전에 미리보기로 올라갈 파일과 경고를 확인하고, 승인한 내용만 그대로 올라갑니다.
      </p>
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
          <ConnectionNotice status={settings.data.connection_status} />
          {postId ? <PostPublish postId={postId} settings={settings.data} /> : <PublishSummaryCard />}
          <SettingsPanel settings={settings.data} />
          {!postId && (
            <p className="hint">
              글을 발행하려면 <Link to="/posts">게시글 목록</Link>에서 글을 열어 ‘발행’을 선택하세요.
            </p>
          )}
        </>
      )}
    </div>
  )
}
