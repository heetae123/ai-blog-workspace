// Right panel of a02.editor (MODULE_CONTRACTS.md 16.1): outline, linked references, save info, publish info.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { useRegistry } from '../../app/shell/contexts'
import type { RightPanelProps } from '../../app/registry/types'
import { errorMessage } from '../../shared/api/messages'
import { formatDateTime } from '../../shared/format'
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
}

const SOURCE_LABEL: Record<string, string> = { DB: '임시 저장본(DB)', VERIFIED_CACHE: 'Drive에서 확인한 사본', DRIVE: 'Drive 원본' }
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
        <p className="text hint">연결한 자료가 없습니다. 본문에 나타나지 않고 발행되지도 않는 참고용 목록입니다.</p>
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
            <option value="">자료 고르기</option>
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
      {error && (
        <p className="text field-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function PublishInfo({ postId }: { postId: string }) {
  const hasPublish = useRegistry().routeById.has('a07.github')
  const q = useQuery({ queryKey: a02Keys.publish(postId), queryFn: ({ signal }) => getPublishStatus(postId, signal), retry: false })
  let text = '불러오는 중…'
  if (q.isError) text = '발행 상태를 불러오지 못했습니다.'
  else if (q.isSuccess) text = q.data ? `${PUBLISH_LABEL[q.data.state] ?? '알 수 없음'}${q.data.outdated ? ' · 발행 뒤 수정됨' : ''}` : '발행 안 됨'
  return (
    <>
      <p className="text">{text}</p>
      {hasPublish ? (
        <Link className="btn" to={`/publish/github?post_id=${postId}`}>
          발행 화면으로
        </Link>
      ) : (
        <p className="text hint">발행 화면은 아직 사용할 수 없습니다.</p>
      )}
    </>
  )
}

export default function SidePanel({ payload }: RightPanelProps) {
  const hasPostDrive = useRegistry().routeById.has('a05.post-drive')
  const p = isPayload(payload) ? payload : null
  const postId = p?.postId ?? null
  const drive = useDriveSync(postId, postId !== null && (p?.revision ?? 0) > 0)
  if (!p) return <p className="text hint a02-side">편집기를 불러오는 중…</p>
  return (
    <div className="a02-side">
      <section aria-label="목차">
        <h3 className="a02-side-title">목차</h3>
        {p.outline.length === 0 ? (
          <p className="text hint">제목이 아직 없습니다. 제목 서식을 쓰면 여기에 목차가 생깁니다.</p>
        ) : (
          <ol className="a02-outline">
            {p.outline.map((item) => (
              <li key={item.index} style={{ paddingLeft: `${(item.level - 1) * 12}px` }}>
                <button type="button" className="btn btn-quiet a02-outline-item" onClick={() => p.onJump(item.index)}>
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
      <section aria-label="저장 정보">
        <h3 className="a02-side-title">저장 정보</h3>
        <dl className="a02-side-dl">
          <dt>수정본</dt>
          <dd>{p.revision === null ? '아직 저장되지 않음' : `${p.revision}번`}</dd>
          <dt>마지막 저장</dt>
          <dd>{formatDateTime(p.savedAt)}</dd>
          <dt>읽은 출처</dt>
          <dd>{p.source ? (SOURCE_LABEL[p.source.source] ?? '알 수 없음') : '새 글'}</dd>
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
        </dl>
      </section>
      <section aria-label="발행 정보">
        <h3 className="a02-side-title">발행 정보</h3>
        {postId ? <PublishInfo postId={postId} /> : <p className="text hint">글을 저장하면 발행 상태를 볼 수 있습니다.</p>}
      </section>
    </div>
  )
}
