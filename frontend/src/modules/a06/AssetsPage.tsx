import { useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { uploadAsset, type AssetFilters, type AssetKind } from './api'
import { a06Keys, useAssetList } from './hooks'
import { AssetStateBadge, AssetThumb } from './parts'
import { ACCEPT_ATTR, KIND_LABEL, a06Error, assetTitle, formatBytes, precheckFile } from './util'
import './a06.css'

type UploadItem = {
  key: number
  name: string
  status: 'uploading' | 'done' | 'existing' | 'error'
  progress: number
  message?: string
  assetId?: string
}

let uploadSeq = 0

export default function AssetsPage() {
  const queryClient = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState<AssetKind | ''>('')
  const [trashed, setTrashed] = useState(false)
  const [unused, setUnused] = useState(false)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [uploads, setUploads] = useState<UploadItem[]>([])
  const [busy, setBusy] = useState(false)

  const filters: AssetFilters = { kind: kind || undefined, q: q || undefined, trashed: trashed || undefined, unused: unused || undefined }
  const list = useAssetList(filters)
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const filtered = Boolean(kind || q || trashed || unused)

  const patchItem = (key: number, patch: Partial<UploadItem>) => setUploads((cur) => cur.map((u) => (u.key === key ? { ...u, ...patch } : u)))

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return
    setBusy(true)
    for (const file of files) {
      const key = (uploadSeq += 1)
      const reason = precheckFile(file)
      if (reason) {
        setUploads((cur) => [...cur, { key, name: file.name, status: 'error', progress: 0, message: reason }])
        continue
      }
      setUploads((cur) => [...cur, { key, name: file.name, status: 'uploading', progress: 0 }])
      try {
        const res = await uploadAsset(file, { onProgress: (f) => patchItem(key, { progress: f }) })
        patchItem(key, {
          status: res.status === 200 ? 'existing' : 'done',
          progress: 1,
          assetId: res.asset.id,
          message:
            res.status === 200
              ? '이미 올려 둔 같은 파일입니다. 기존 자산을 그대로 사용합니다.'
              : '올렸습니다. 지금부터 글에 쓸 수 있고, Google Drive 보관은 뒤에서 이어집니다.',
        })
      } catch (err) {
        patchItem(key, { status: 'error', message: a06Error(err) })
      }
    }
    setBusy(false)
    await queryClient.invalidateQueries({ queryKey: [...a06Keys.root, 'assets'] })
  }

  const submitSearch = (e: FormEvent) => {
    e.preventDefault()
    setQ(search.trim())
  }

  const reset = () => {
    setKind('')
    setTrashed(false)
    setUnused(false)
    setSearch('')
    setQ('')
  }

  return (
    <div className="page a06">
      <h1 className="page-title">자산 보관함</h1>
      <p className="text page-lead">글에 넣을 이미지와 첨부 파일을 모아 둡니다. 한 파일은 최대 50MB(이미지는 20MB)까지 올릴 수 있습니다.</p>

      <section className="card a06-section" aria-label="파일 올리기">
        <h2 className="card-title">파일 올리기</h2>
        <div className="a06-drop">
          <input
            ref={inputRef}
            id="a06-upload"
            className="a06-file-input"
            type="file"
            multiple
            accept={ACCEPT_ATTR}
            aria-label="올릴 파일 선택"
            onChange={(e) => void onPick(e)}
          />
          <button type="button" className="btn" disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? '올리는 중…' : '파일 선택'}
          </button>
          <p className="hint">이미지: PNG, JPG, GIF, WebP · 문서: PDF, ZIP, DOCX, XLSX, PPTX, TXT, MD, CSV, JSON</p>
        </div>
        {uploads.length > 0 && (
          <ul className="a06-uploads" aria-label="올리기 상태">
            {uploads.map((u) => (
              <li key={u.key} className="a06-upload">
                <p className="a06-upload-name a06-name">{u.name}</p>
                {u.status === 'uploading' && (
                  <>
                    <progress className="a06-progress" max={100} value={Math.round(u.progress * 100)} aria-label={`${u.name} 올리는 중`} />
                    <p className="hint">올리는 중 {Math.round(u.progress * 100)}%</p>
                  </>
                )}
                {u.status === 'error' && (
                  <p className="field-error" role="alert">
                    {u.message}
                  </p>
                )}
                {(u.status === 'done' || u.status === 'existing') && (
                  <p className="text" role="status">
                    {u.message}{' '}
                    {u.assetId && (
                      <Link to={`/assets/${u.assetId}`} className="a06-wrap">
                        자세히 보기
                      </Link>
                    )}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {uploads.length > 0 && !busy && (
          <div className="actions">
            <button type="button" className="btn btn-quiet" onClick={() => setUploads([])}>
              목록 지우기
            </button>
          </div>
        )}
      </section>

      <form className="a06-filters" role="search" aria-label="자산 찾기" onSubmit={submitSearch}>
        <div className="field">
          <label htmlFor="a06-q">이름 검색</label>
          <div className="a06-search-row">
            <input id="a06-q" type="search" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} />
            <button type="submit" className="btn">
              검색
            </button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="a06-kind">종류</label>
          <select id="a06-kind" value={kind} onChange={(e) => setKind(e.target.value as AssetKind | '')}>
            <option value="">전체</option>
            <option value="IMAGE">{KIND_LABEL.IMAGE}</option>
            <option value="FILE">{KIND_LABEL.FILE}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="a06-scope">보기</label>
          <select id="a06-scope" value={trashed ? 'trash' : 'active'} onChange={(e) => setTrashed(e.target.value === 'trash')}>
            <option value="active">보관함</option>
            <option value="trash">휴지통</option>
          </select>
        </div>
        <label className="field-check">
          <input type="checkbox" checked={unused} onChange={(e) => setUnused(e.target.checked)} />
          <span>어디에도 쓰지 않는 자산만</span>
        </label>
      </form>

      {list.isPending && <LoadingState />}
      {list.isError && (
        <ErrorState
          error={list.error}
          onRetry={() => void list.refetch()}
          action={
            <Link className="btn btn-quiet" to="/">
              홈으로
            </Link>
          }
        />
      )}
      {list.data && items.length === 0 && (
        <EmptyState
          title={filtered ? '조건에 맞는 자산이 없습니다.' : '아직 올린 자산이 없습니다.'}
          action={
            filtered ? (
              <button type="button" className="btn" onClick={reset}>
                조건 지우기
              </button>
            ) : undefined
          }
        >
          {filtered ? '검색어나 필터를 바꿔 보세요.' : '위의 ‘파일 선택’으로 첫 이미지나 파일을 올려 보세요.'}
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a06-grid" aria-label="자산 목록">
          {items.map((a) => (
            <li key={a.id} className="card a06-card">
              <AssetThumb asset={a} />
              <Link to={`/assets/${a.id}`} className="a06-card-link">
                {assetTitle(a)}
              </Link>
              <div className="a06-meta">
                <span className="badge badge-muted">{KIND_LABEL[a.kind]}</span>
                <span className="hint">{formatBytes(a.size)}</span>
                {a.state !== 'READY' && <AssetStateBadge state={a.state} />}
                {a.trashed && <span className="badge badge-muted">휴지통</span>}
              </div>
              <p className="hint">
                {a.usage_count > 0 || a.reference_count > 0 ? `글 ${a.usage_count}개 · 참고 자료 ${a.reference_count}개에서 사용` : '쓰는 곳 없음'}
              </p>
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
      {list.isFetchNextPageError && <Banner kind="error">다음 목록을 불러오지 못했습니다. ‘더 보기’를 다시 눌러 주세요.</Banner>}
    </div>
  )
}
