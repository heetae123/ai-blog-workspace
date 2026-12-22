import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { formatDateTime } from '../../shared/format'
import { Glyph } from '../../shared/ui/Glyph'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { assetDownloadUrl, deleteAssetPermanently, renameAsset, restoreAsset, trashAsset, type Asset, type AssetUsage } from './api'
import { a06Keys, useAsset, useAssetUsage, useHasRoute } from './hooks'
import { AssetStateBadge } from './parts'
import { ASSET_STATE_HELP, EXTERNAL_REL, KIND_LABEL, a06Error, assetTitle, formatBytes, isCode, isNotFound } from './util'
import './a06.css'

type Notice = { kind: 'success' | 'error' | 'info'; text: string }
export const PERMANENT_CONFIRM_WORD = '영구 삭제'

function BackLink() {
  return (
    <Link className="btn btn-quiet" to="/assets">
      이미지·파일 목록으로
    </Link>
  )
}

export default function AssetDetailPage() {
  const { assetId = '' } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const hasJob = useHasRoute('a09.job')
  const assetQuery = useAsset(assetId)
  const usageQuery = useAssetUsage(assetId)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [blocked, setBlocked] = useState<ApiError | null>(null)
  const [dialog, setDialog] = useState<'trash' | 'permanent' | null>(null)
  const [busy, setBusy] = useState(false)

  const asset = assetQuery.data
  const usage = usageQuery.data

  const refresh = () => queryClient.invalidateQueries({ queryKey: a06Keys.root })

  if (assetQuery.isPending) return <div className="page a06"><LoadingState /></div>
  if (assetQuery.isError || !asset) {
    return (
      <div className="page a06">
        <ErrorState
          error={assetQuery.error}
          message={isNotFound(assetQuery.error) ? '파일을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 파일입니다.' : undefined}
          onRetry={isNotFound(assetQuery.error) ? undefined : () => void assetQuery.refetch()}
          action={<BackLink />}
        />
      </div>
    )
  }

  const act = async (work: () => Promise<unknown>, success: string, after?: () => void) => {
    setBusy(true)
    setNotice(null)
    setBlocked(null)
    try {
      await work()
      await refresh()
      setNotice({ kind: 'success', text: success })
      after?.()
    } catch (err) {
      if (isCode(err, 'A06_ASSET_IN_USE')) setBlocked(err)
      else setNotice({ kind: 'error', text: a06Error(err) })
    } finally {
      setBusy(false)
      setDialog(null)
    }
  }

  const title = assetTitle(asset)
  const historyOnly = usage?.posts.filter((p) => !p.current).length ?? 0

  return (
    <div className="page a06">
      <Link className="btn btn-link is-plain back-link" to="/assets">
        <Glyph name="back" />
        이미지·파일 목록
      </Link>
      <h1 className="page-title a06-name">{title}</h1>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      {blocked && <InUseExplanation error={blocked} usage={usage} onClose={() => setBlocked(null)} />}
      {asset.trashed && (
        <Banner kind="info">
          휴지통에 있는 파일입니다. 복원하면 다시 보관함에 나타납니다.
          {asset.trashed_at ? ` (${formatDateTime(asset.trashed_at)}에 옮김)` : ''}
        </Banner>
      )}

      <section className="card a06-section" aria-label="미리보기와 정보">
        {asset.kind === 'IMAGE' && asset.inline ? (
          <img className="a06-preview" src={assetDownloadUrl(asset.id, 'inline')} alt={title} />
        ) : (
          <p className="hint">이 파일은 미리 볼 수 없습니다. 내려받아 확인해 주세요.</p>
        )}
        <dl className="a06-dl">
          <dt>파일 이름</dt>
          <dd>{asset.file_name}</dd>
          <dt>종류</dt>
          <dd>{KIND_LABEL[asset.kind]}</dd>
          <dt>크기</dt>
          <dd>
            {formatBytes(asset.size)}
            {asset.width && asset.height ? ` · ${asset.width}×${asset.height}px` : ''}
          </dd>
          <dt>올린 때</dt>
          <dd>{formatDateTime(asset.created_at)}</dd>
          <dt>Drive 보관</dt>
          <dd>
            <AssetStateBadge state={asset.state} /> <span className="hint">{ASSET_STATE_HELP[asset.state]}</span>
            {asset.state === 'REVIEW_REQUIRED' && asset.job_id && hasJob && (
              <>
                {' '}
                <Link to={`/jobs/${asset.job_id}`}>작업 확인하기</Link>
              </>
            )}
          </dd>
        </dl>
        <div className="actions">
          <a className="btn" href={assetDownloadUrl(asset.id, 'attachment')} download={asset.file_name}>
            내려받기
          </a>
          {asset.kind === 'IMAGE' && asset.inline && (
            <a className="btn btn-quiet" href={assetDownloadUrl(asset.id, 'inline')} target="_blank" rel={EXTERNAL_REL}>
              새 탭에서 원본 보기
            </a>
          )}
        </div>
      </section>

      <RenameForm asset={asset} onSaved={async () => { await refresh(); setNotice({ kind: 'success', text: '이름을 바꿨습니다.' }) }} onError={(t) => setNotice({ kind: 'error', text: t })} />

      <UsageSection query={usageQuery} usage={usage} />

      <section className="card a06-section" aria-label="삭제와 복원">
        <h2 className="card-title">{asset.trashed ? '복원 · 영구 삭제' : '삭제'}</h2>
        {!asset.trashed && (
          <>
            <p className="text">
              {usage && !usage.trashable
                ? '글이나 참고 자료에서 쓰고 있어 지금은 휴지통으로 옮길 수 없습니다. 쓰는 곳을 먼저 정리해 주세요.'
                : '휴지통으로 옮겨도 언제든 복원할 수 있습니다.'}
            </p>
            <div className="actions">
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setDialog('trash')}>
                휴지통으로 이동
              </button>
            </div>
          </>
        )}
        {asset.trashed && (
          <>
            <p className="text">영구 삭제하면 되돌릴 수 없습니다. 복원은 언제든 할 수 있습니다.</p>
            <div className="actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void act(() => restoreAsset(asset.id), '파일을 복원했습니다.')}
              >
                복원
              </button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setDialog('permanent')}>
                영구 삭제
              </button>
            </div>
          </>
        )}
      </section>

      {dialog === 'trash' && (
        <ConfirmDialog
          title="휴지통으로 옮길까요?"
          onCancel={() => setDialog(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setDialog(null) },
            { label: '휴지통으로 이동', kind: 'danger', onClick: () => void act(() => trashAsset(asset.id), '휴지통으로 옮겼습니다.') },
          ]}
        >
          <p className="text a06-wrap">‘{title}’을(를) 휴지통으로 옮깁니다. 나중에 복원할 수 있습니다.</p>
        </ConfirmDialog>
      )}
      {dialog === 'permanent' && (
        <PermanentDialog
          title={title}
          historyOnly={historyOnly}
          onCancel={() => setDialog(null)}
          onConfirm={() => void act(() => deleteAssetPermanently(asset.id), '파일을 영구 삭제했습니다.', () => void navigate('/assets'))}
        />
      )}
    </div>
  )
}

function RenameForm({ asset, onSaved, onError }: { asset: Asset; onSaved: () => Promise<void>; onError: (text: string) => void }) {
  const [value, setValue] = useState(asset.title)
  const [busy, setBusy] = useState(false)
  const trimmed = value.trim()
  const unchanged = trimmed === asset.title
  const invalid = trimmed === '' || trimmed.length > 255

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (invalid || unchanged) return
    setBusy(true)
    try {
      await renameAsset(asset.id, trimmed)
      await onSaved()
    } catch (err) {
      onError(a06Error(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form a06-section" aria-label="이름 바꾸기" onSubmit={(e) => void submit(e)}>
      <h2 className="card-title">이름과 대체 텍스트</h2>
      <div className="field">
        <label htmlFor="a06-title">이름</label>
        <input id="a06-title" type="text" maxLength={255} value={value} onChange={(e) => setValue(e.target.value)} />
        <p className="hint">
          {asset.kind === 'IMAGE'
            ? '이미지의 대체 텍스트(alt)로도 쓰입니다. 그림을 보지 못하는 사람에게 무엇이 담겼는지 알려 주는 짧은 설명을 적어 주세요.'
            : '목록과 글에서 보이는 이름입니다. 파일 내용은 바뀌지 않습니다.'}
        </p>
        {trimmed === '' && <p className="field-error">이름을 입력해 주세요.</p>}
      </div>
      <button type="submit" className="btn" disabled={busy || invalid || unchanged}>
        {busy ? '저장 중…' : '이름 저장'}
      </button>
    </form>
  )
}

function UsageSection({ query, usage }: { query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }; usage?: AssetUsage }) {
  return (
    <section className="card a06-section" aria-label="쓰는 곳">
      <h2 className="card-title">쓰는 곳</h2>
      {query.isPending && <LoadingState />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {usage && usage.posts.length === 0 && usage.references.length === 0 && <p className="text">이 파일을 쓰는 글이나 참고 자료가 없습니다.</p>}
      {usage && usage.posts.length > 0 && (
        <>
          <h3 className="state-title">글</h3>
          <ul className="a06-linklist" aria-label="이 파일을 쓰는 글">
            {usage.posts.map((p) => (
              <li key={p.post_id} className="a06-linkrow">
                <div className="a06-linkrow-main">
                  <Link to={`/posts/${p.post_id}`}>{p.title.trim() === '' ? '제목 없음' : p.title}</Link>
                </div>
                <div className="a06-meta">
                  <span className={`badge ${p.current ? 'badge-ok' : 'badge-muted'}`}>{p.current ? '현재 쓰는 중' : '이전 수정본에서만 사용'}</span>
                  {p.trashed && <span className="badge badge-muted">휴지통 글</span>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {usage && usage.references.length > 0 && (
        <>
          <h3 className="state-title">참고 자료</h3>
          <ul className="a06-linklist" aria-label="이 파일을 가리키는 참고 자료">
            {usage.references.map((r) => (
              <li key={r.reference_id} className="a06-linkrow">
                <div className="a06-linkrow-main">
                  <Link to={`/references/${r.reference_id}`}>{r.title.trim() === '' ? '제목 없음' : r.title}</Link>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function InUseExplanation({ error, usage, onClose }: { error: ApiError; usage?: AssetUsage; onClose: () => void }) {
  const reason = error.details?.reason
  const postCount = typeof error.details?.post_count === 'number' ? error.details.post_count : usage?.posts.filter((p) => p.current).length ?? 0
  const refs = Array.isArray(error.details?.reference_ids) ? error.details.reference_ids.length : usage?.references.length ?? 0
  return (
    <Banner kind="error" onDismiss={onClose}>
      {reason === 'UPLOAD_ACTIVE'
        ? 'Google Drive로 옮기는 작업이 진행 중이라 지금은 영구 삭제할 수 없습니다. 작업이 끝난 뒤 다시 시도해 주세요.'
        : `지금 쓰고 있어 삭제할 수 없습니다. 현재 본문에서 쓰는 글 ${postCount}개, 이 파일을 가리키는 참고 자료 ${refs}개를 먼저 정리해 주세요. 아래 ‘쓰는 곳’에서 해당 글과 자료로 이동할 수 있습니다.`}
    </Banner>
  )
}

function PermanentDialog({ title, historyOnly, onCancel, onConfirm }: { title: string; historyOnly: number; onCancel: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState('')
  const ok = typed.trim() === PERMANENT_CONFIRM_WORD
  return (
    <ConfirmDialog
      title="영구 삭제할까요?"
      onCancel={onCancel}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onCancel },
        { label: '영구 삭제하기', kind: 'danger', disabled: !ok, onClick: onConfirm },
      ]}
    >
      <p className="text a06-wrap">‘{title}’을(를) 영구 삭제하면 되돌릴 수 없습니다. Google Drive의 사본도 Drive 휴지통으로 옮겨집니다.</p>
      {historyOnly > 0 && (
        <p className="text">이전 수정본에서 이 파일을 쓴 글이 {historyOnly}개 있습니다. 그 수정본으로 되돌리면 이미지 자리가 깨져 보입니다.</p>
      )}
      <div className="field">
        <label htmlFor="a06-perm-confirm">계속하려면 ‘{PERMANENT_CONFIRM_WORD}’를 입력하세요</label>
        <input id="a06-perm-confirm" className="a06-confirm-input" type="text" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </div>
    </ConfirmDialog>
  )
}
