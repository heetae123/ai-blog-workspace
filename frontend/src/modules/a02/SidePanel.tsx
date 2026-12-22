// Right panel of a02.editor (MODULE_CONTRACTS.md 16.1): outline, linked references, save info, publish info.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { useRegistry } from '../../app/shell/contexts'
import type { RightPanelProps } from '../../app/registry/types'
import { errorMessage } from '../../shared/api/messages'
import { formatDateTime } from '../../shared/format'
import { useMediaQuery } from '../../shared/ui/useMediaQuery'
import { getPublishStatus, linkReference, listPostReferences, listReferences, unlinkReference } from './api'
import { a02Keys, useDriveSync } from './hooks'
import type { OutlineItem } from './model'

export interface PanelPayload {
  postId: string | null
  revision: number | null
  outline: OutlineItem[]
  chars: number
  words: number
  savedAt: string | null
  source: { source: string; verifiedAt: string | null; recheck: string | null } | null
  onJump: (index: number) => void
  actions: {
    locked: boolean
    canMarkVersion: boolean
    /** True while the Markdown source is shown: the item then leads back to the blocks. */
    inMarkdown: boolean
    markVersion: () => void
    toggleMarkdown: () => void
    exportMarkdown: () => void
  }
}

const SOURCE_LABEL: Record<string, string> = { DB: '이 서비스의 임시 저장본', VERIFIED_CACHE: 'Drive에서 확인한 사본', DRIVE: 'Drive 원본' }
const PUBLISH_LABEL: Record<string, string> = {
  NOT_PUBLISHED: '발행 안 됨',
  PUBLISHING: '발행 중',
  PR_OPEN: 'GitHub 검토 대기(PR 열림)',
  PR_CLOSED: 'PR이 병합 없이 닫힘',
  PUBLISHED: '발행됨',
  FAILED: '발행 실패',
  REVIEW_REQUIRED: '확인 필요',
  UNPUBLISHED: '발행 철회됨',
}
const DRIVE_LABEL: Record<string, string> = {
  NOT_SYNCED: 'Drive에 아직 저장되지 않음',
  SYNCING: 'Drive 동기화 중',
  SYNCED: 'Drive에 저장됨',
  FAILED: 'Drive 저장 실패',
  REVIEW_REQUIRED: 'Drive 확인 필요',
}

function isPayload(v: unknown): v is PanelPayload {
  return typeof v === 'object' && v !== null && 'outline' in v && 'onJump' in v
}

function References({ postId }: { postId: string }) {
  const qc = useQueryClient()
  const linked = useQuery({ queryKey: a02Keys.refs(postId), queryFn: ({ signal }) => listPostReferences(postId, signal), retry: false })
  const all = useQuery({ queryKey: ['a02', 'refs-all'], queryFn: ({ signal }) => listReferences(signal), retry: false, enabled: linked.isSuccess })
  const [pick, setPick] = useState('')
  const [error, setError] = useState<string | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: a02Keys.refs(postId) })
  const link = useMutation({ mutationFn: (id: string) => linkReference(postId, id), onSuccess: () => { setPick(''); setError(null); return refresh() }, onError: (e) => setError(errorMessage(e)) })
  const unlink = useMutation({ mutationFn: (id: string) => unlinkReference(postId, id), onSuccess: () => { setError(null); return refresh() }, onError: (e) => setError(errorMessage(e)) })
  if (linked.isPending) return <p className="text hint">불러오는 중…</p>
  if (linked.isError) {
    return (
      <p className="text hint">
        연결 자료를 불러오지 못했습니다.{' '}
        <button type="button" className="btn btn-quiet" onClick={() => void linked.refetch()}>
          다시 시도
        </button>
      </p>
    )
  }
  const items = linked.data
  const linkable = (all.data ?? []).filter((r) => !items.some((l) => l.id === r.id))
  return (
    <>
      {items.length === 0 ? (
        <p className="text hint">연결한 자료가 없습니다.</p>
      ) : (
        <ul className="a02-side-list">
          {items.map((r) => (
            <li key={r.id}>
              <span className="a02-side-ref">{r.title}</span>
              <button type="button" className="btn btn-quiet" disabled={unlink.isPending} onClick={() => unlink.mutate(r.id)} aria-label={`${r.title} 연결 해제`}>
                해제
              </button>
            </li>
          ))}
        </ul>
      )}
      {linkable.length > 0 && (
        <div className="a02-side-row">
          <select className="a02-tool-select" aria-label="연결할 자료" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">자료 골라 연결하기</option>
            {linkable.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
          <button type="button" className="btn" disabled={!pick || link.isPending} onClick={() => link.mutate(pick)}>
            연결
          </button>
        </div>
      )}
      <p className="text hint">참고용입니다. 발행되지 않습니다.</p>
      {error && (
        <p className="text field-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function PublishState({ postId }: { postId: string }) {
  const q = useQuery({ queryKey: a02Keys.publish(postId), queryFn: ({ signal }) => getPublishStatus(postId, signal), retry: false })
  if (q.isError) return <>발행 상태를 불러오지 못했습니다.</>
  if (!q.isSuccess) return <>확인 중…</>
  return <>{q.data ? `${PUBLISH_LABEL[q.data.state] ?? '알 수 없음'}${q.data.outdated ? ' · 발행 뒤 수정됨' : ''}` : '발행 안 됨'}</>
}

export default function SidePanel({ payload, close }: RightPanelProps) {
  const routes = useRegistry().routeById
  const hasPostDrive = routes.has('a05.post-drive')
  const hasPublish = routes.has('a07.github')
  // Over the page (narrow screens) the panel hides the text: get out of the way when something in it was chosen.
  const overlay = useMediaQuery('(max-width: 1024px)')
  const p = isPayload(payload) ? payload : null
  const postId = p?.postId ?? null
  const drive = useDriveSync(postId, postId !== null && (p?.revision ?? 0) > 0)
  if (!p) return <p className="text hint a02-side">편집기를 불러오는 중…</p>
  const act = (fn: () => void) => () => {
    if (overlay) close()
    fn()
  }
  return (
    <div className="a02-side">
      <section aria-label="목차">
        <h3 className="a02-side-title">목차</h3>
        {p.outline.length === 0 ? (
          <p className="text hint">소제목을 넣으면 여기에 목차가 생기고, 눌러서 그 자리로 갈 수 있습니다.</p>
        ) : (
          <ol className="a02-outline">
            {p.outline.map((item) => (
              <li key={item.index}>
                <button type="button" className="a02-outline-item" style={{ paddingLeft: `${12 + Math.max(0, item.level - 2) * 14}px` }} onClick={act(() => p.onJump(item.index))}>
                  {item.text === '' ? '(빈 제목)' : item.text}
                </button>
              </li>
            ))}
          </ol>
        )}
        <p className="text hint">
          {p.chars.toLocaleString('ko-KR')}자 · {p.words.toLocaleString('ko-KR')}단어
        </p>
      </section>
      <section aria-label="연결 자료">
        <h3 className="a02-side-title">연결 자료</h3>
        {postId ? <References postId={postId} /> : <p className="text hint">글을 저장하면 자료를 연결할 수 있습니다.</p>}
      </section>
      <section aria-label="저장과 발행">
        <h3 className="a02-side-title">저장과 발행</h3>
        <dl className="a02-side-dl">
          <dt>마지막 저장</dt>
          <dd>{p.savedAt ? formatDateTime(p.savedAt) : '아직 저장되지 않음'}</dd>
          <dt>Drive</dt>
          <dd>
            {drive.data ? (drive.data.connected ? (DRIVE_LABEL[drive.data.state] ?? '알 수 없음') : 'Drive 연결 없음') : drive.isError ? '상태를 불러오지 못함' : postId ? '확인 중…' : '-'}
            {postId && hasPostDrive && (
              <>
                {' '}
                <Link to={`/posts/${postId}/drive`}>자세히</Link>
              </>
            )}
          </dd>
          <dt>발행</dt>
          <dd>
            {postId ? <PublishState postId={postId} /> : '-'}
            {postId && hasPublish && (
              <>
                {' '}
                <Link to={`/publish/github?post_id=${postId}`}>발행 화면으로</Link>
              </>
            )}
          </dd>
        </dl>
        <details className="a02-side-more">
          <summary>자세한 저장 정보</summary>
          <dl className="a02-side-dl">
            <dt>저장 번호</dt>
            <dd>{p.revision === null ? '아직 저장되지 않음' : `${p.revision}번`}</dd>
            <dt>불러온 곳</dt>
            <dd>{p.source ? (SOURCE_LABEL[p.source.source] ?? '알 수 없음') : '새 글'}</dd>
          </dl>
        </details>
      </section>
      <section aria-label="이 글로 할 수 있는 일">
        <h3 className="a02-side-title">이 글로 할 수 있는 일</h3>
        <ul className="a02-side-acts">
          <li>
            <button type="button" className="a02-linkbtn" disabled={p.actions.locked || !p.actions.canMarkVersion} onClick={act(p.actions.markVersion)}>
              중요 버전으로 지정
            </button>
          </li>
          <li>
            <button type="button" className="a02-linkbtn" onClick={act(p.actions.toggleMarkdown)}>
              {p.actions.inMarkdown ? '블록 편집으로 돌아가기' : 'Markdown 원문 보기'}
            </button>
          </li>
          <li>
            <button type="button" className="a02-linkbtn" onClick={act(p.actions.exportMarkdown)}>
              Markdown 내보내기
            </button>
          </li>
          {postId && (
            <li>
              <Link className="a02-linkbtn" to={`/posts/${postId}`}>
                글 상세 보기
              </Link>
            </li>
          )}
        </ul>
      </section>
    </div>
  )
}
