import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { ConnectionNotice } from './ConnectionNotice'
import { useSettings } from './hooks'
import { PostPublish } from './PostPublish'
import { PublishPicker } from './PublishPicker'
import { SettingsPanel } from './SettingsPanel'
import { Steps } from './Steps'
import { PublishSummaryCard } from './SummaryCard'
import './a07.css'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default function GithubPage() {
  const [params] = useSearchParams()
  const raw = params.get('post_id')
  const postId = raw && UUID_RE.test(raw) ? raw : null
  const settings = useSettings()
  const { hash } = useLocation()
  const [changing, setChanging] = useState(false)

  return (
    <div className="page">
      <h1 className="page-title">GitHub 발행</h1>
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
          <Steps
            settings={settings.data}
            last={postId ? '지금 할 단계' : '발행할 글을 골라 주세요'}
            repoAction={
              postId && settings.data.active ? (
                <button type="button" className="btn btn-link" aria-expanded={changing} aria-label={changing ? '저장소 설정 닫기' : '저장소 바꾸기'} onClick={() => setChanging(!changing)}>
                  {changing ? '닫기' : '바꾸기'}
                </button>
              ) : undefined
            }
          />
          <ConnectionNotice status={settings.data.connection_status} />
          {postId ? (
            <>
              {(changing || settings.data.active === null) && <SettingsPanel settings={settings.data} />}
              <PostPublish key={postId} postId={postId} settings={settings.data} />
            </>
          ) : (
            <>
              <div className={`a07-cols${settings.data.active ? ' is-set' : ''}`}>
                <SettingsPanel settings={settings.data} />
                <PublishPicker />
              </div>
              <PublishSummaryCard open={hash === '#status'} />
            </>
          )}
        </>
      )}
    </div>
  )
}
