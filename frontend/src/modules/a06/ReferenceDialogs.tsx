import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { createReference, deleteReference, patchReference, type Reference, type ReferenceCreateBody, type ReferenceType } from './api'
import { useAssetList } from './hooks'
import { REFERENCE_TYPE_LABEL, a06Error, assetTitle, extractDriveFileId, fieldError, isCode, validateUrl } from './util'
import { ApiError } from '../../shared/api/client'

const TYPES: ReferenceType[] = ['URL', 'FILE', 'DRIVE_FILE']

function duplicateId(err: unknown): string | null {
  if (!isCode(err, 'A06_REFERENCE_DUPLICATE')) return null
  const id = (err as ApiError).details?.existing_id
  return typeof id === 'string' ? id : ''
}

function DuplicateNotice({ id }: { id: string }) {
  return (
    <p className="field-error" role="alert">
      같은 대상의 참고 자료가 이미 있습니다. 새로 만들지 말고 기존 자료를 사용하세요.{' '}
      {id && (
        <Link to={`/references/${id}`} className="a06-wrap">
          기존 자료 열기
        </Link>
      )}
    </p>
  )
}

export function ReferenceCreateDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (r: Reference) => void | Promise<void> }) {
  const [type, setType] = useState<ReferenceType>('URL')
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [assetId, setAssetId] = useState('')
  const [drive, setDrive] = useState('')
  const [source, setSource] = useState('')
  const [author, setAuthor] = useState('')
  const [note, setNote] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState<unknown>(null)
  const assets = useAssetList({})
  const assetItems = assets.data?.pages.flatMap((p) => p.items) ?? []

  const urlProblem = type === 'URL' ? validateUrl(url) : null
  const driveId = type === 'DRIVE_FILE' ? extractDriveFileId(drive) : null
  const driveProblem = type === 'DRIVE_FILE' && driveId === null ? 'Drive 공유 링크나 파일 ID를 붙여 넣어 주세요.' : null
  const assetProblem = type === 'FILE' && assetId === '' ? '자료로 쓸 자산을 골라 주세요.' : null
  const picked = assetItems.find((a) => a.id === assetId)
  const effectiveTitle = title.trim() !== '' ? title.trim() : picked ? assetTitle(picked) : ''
  const titleProblem = effectiveTitle === '' ? '제목을 입력해 주세요.' : null
  const problem = urlProblem ?? driveProblem ?? assetProblem ?? titleProblem
  const dup = duplicateId(serverError)

  const save = async () => {
    setTouched(true)
    if (problem) return
    const body: ReferenceCreateBody = { type, title: effectiveTitle }
    if (type === 'URL') body.url = url.trim()
    if (type === 'FILE') body.asset_id = assetId
    if (type === 'DRIVE_FILE' && driveId) body.drive_file_id = driveId
    if (source.trim()) body.source = source.trim()
    if (author.trim()) body.author = author.trim()
    if (note.trim()) body.note = note.trim()
    setBusy(true)
    setServerError(null)
    try {
      await onSaved(await createReference(body))
    } catch (err) {
      setServerError(err)
      setBusy(false)
    }
  }

  const serverUrl = fieldError(serverError, 'url')
  const showUrlError = type === 'URL' && ((touched && urlProblem) || (url !== '' && urlProblem))
  return (
    <ConfirmDialog
      title="참고 자료 추가"
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '저장 중…' : '저장', onClick: () => void save(), disabled: busy },
      ]}
    >
      <form
        className="form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void save()
        }}
      >
        <fieldset className="a06-radios">
          <legend>자료 종류</legend>
          {TYPES.map((t) => (
            <label key={t}>
              <input type="radio" name="a06-ref-type" value={t} checked={type === t} onChange={() => { setType(t); setServerError(null) }} />
              {REFERENCE_TYPE_LABEL[t]}
            </label>
          ))}
        </fieldset>

        {type === 'URL' && (
          <div className="field">
            <label htmlFor="a06-ref-url">링크 주소</label>
            <input id="a06-ref-url" type="url" inputMode="url" maxLength={2000} value={url} onChange={(e) => setUrl(e.target.value)} aria-invalid={Boolean(showUrlError)} />
            <p className="hint">http:// 또는 https://로 시작하는 주소만 쓸 수 있습니다. 서버는 이 주소에 접속하지 않습니다.</p>
            {showUrlError && <p className="field-error">{urlProblem}</p>}
          </div>
        )}
        {type === 'FILE' && (
          <div className="field">
            <label htmlFor="a06-ref-asset">자산 보관함의 파일</label>
            <select id="a06-ref-asset" value={assetId} onChange={(e) => setAssetId(e.target.value)}>
              <option value="">선택하세요</option>
              {assetItems.map((a) => (
                <option key={a.id} value={a.id}>
                  {assetTitle(a)}
                </option>
              ))}
            </select>
            {assets.hasNextPage && (
              <button type="button" className="btn btn-quiet" onClick={() => void assets.fetchNextPage()}>
                자산 더 불러오기
              </button>
            )}
            {assets.isError && <p className="field-error">자산 목록을 불러오지 못했습니다.</p>}
            {assets.data && assetItems.length === 0 && <p className="hint">보관함이 비어 있습니다. 먼저 자산 보관함에서 파일을 올려 주세요.</p>}
            {touched && assetProblem && <p className="field-error">{assetProblem}</p>}
          </div>
        )}
        {type === 'DRIVE_FILE' && (
          <div className="field">
            <label htmlFor="a06-ref-drive">Drive 공유 링크 또는 파일 ID</label>
            <input id="a06-ref-drive" type="text" autoComplete="off" value={drive} onChange={(e) => setDrive(e.target.value)} />
            <p className="hint">접근 가능 여부는 확인하지 않습니다. 원본이 지워지면 열리지 않습니다.</p>
            {drive.trim() !== '' && driveId && <p className="hint a06-wrap">인식한 파일 ID: {driveId}</p>}
            {(touched || drive.trim() !== '') && driveProblem && <p className="field-error">{driveProblem}</p>}
          </div>
        )}

        <div className="field">
          <label htmlFor="a06-ref-title">제목</label>
          <input id="a06-ref-title" type="text" maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} />
          {touched && titleProblem && <p className="field-error">{titleProblem}</p>}
        </div>
        <ExtraFields source={source} author={author} note={note} setSource={setSource} setAuthor={setAuthor} setNote={setNote} />
        {dup !== null && <DuplicateNotice id={dup} />}
        {serverError !== null && dup === null && (
          <p className="field-error" role="alert">
            {serverUrl ?? a06Error(serverError)}
          </p>
        )}
      </form>
    </ConfirmDialog>
  )
}

function ExtraFields(p: { source: string; author: string; note: string; setSource: (v: string) => void; setAuthor: (v: string) => void; setNote: (v: string) => void }) {
  return (
    <>
      <div className="field">
        <label htmlFor="a06-ref-source">출처</label>
        <input id="a06-ref-source" type="text" maxLength={255} value={p.source} onChange={(e) => p.setSource(e.target.value)} />
        <p className="hint">사이트, 책, 강의 이름 등</p>
      </div>
      <div className="field">
        <label htmlFor="a06-ref-author">저자</label>
        <input id="a06-ref-author" type="text" maxLength={255} value={p.author} onChange={(e) => p.setAuthor(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="a06-ref-note">메모</label>
        <textarea id="a06-ref-note" rows={3} maxLength={2000} value={p.note} onChange={(e) => p.setNote(e.target.value)} />
      </div>
    </>
  )
}

export function ReferenceEditDialog({ reference, onClose, onSaved }: { reference: Reference; onClose: () => void; onSaved: (r: Reference) => void | Promise<void> }) {
  const [title, setTitle] = useState(reference.title)
  const [url, setUrl] = useState(reference.url ?? '')
  const [source, setSource] = useState(reference.source)
  const [author, setAuthor] = useState(reference.author)
  const [note, setNote] = useState(reference.note)
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState<unknown>(null)
  const isUrl = reference.type === 'URL'
  const urlProblem = isUrl ? validateUrl(url) : null
  const titleProblem = title.trim() === '' ? '제목을 입력해 주세요.' : null
  const dup = duplicateId(serverError)

  const save = async () => {
    if (urlProblem || titleProblem) return
    setBusy(true)
    setServerError(null)
    try {
      await onSaved(
        await patchReference(reference.id, {
          title: title.trim(),
          ...(isUrl ? { url: url.trim() } : {}),
          source: source.trim(),
          author: author.trim(),
          note: note.trim(),
        }),
      )
    } catch (err) {
      setServerError(err)
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title="참고 자료 수정"
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '저장 중…' : '저장', onClick: () => void save(), disabled: busy || Boolean(urlProblem) || Boolean(titleProblem) },
      ]}
    >
      <form
        className="form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void save()
        }}
      >
        <p className="hint">종류({REFERENCE_TYPE_LABEL[reference.type]})와 가리키는 대상은 바꿀 수 없습니다. 바꾸려면 새로 만들어 주세요.</p>
        <div className="field">
          <label htmlFor="a06-ref-title">제목</label>
          <input id="a06-ref-title" type="text" maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} />
          {titleProblem && <p className="field-error">{titleProblem}</p>}
        </div>
        {isUrl && (
          <div className="field">
            <label htmlFor="a06-ref-url">링크 주소</label>
            <input id="a06-ref-url" type="url" inputMode="url" maxLength={2000} value={url} onChange={(e) => setUrl(e.target.value)} />
            {urlProblem && <p className="field-error">{urlProblem}</p>}
          </div>
        )}
        <ExtraFields source={source} author={author} note={note} setSource={setSource} setAuthor={setAuthor} setNote={setNote} />
        {dup !== null && <DuplicateNotice id={dup} />}
        {serverError !== null && dup === null && (
          <p className="field-error" role="alert">
            {fieldError(serverError, 'url') ?? a06Error(serverError)}
          </p>
        )}
      </form>
    </ConfirmDialog>
  )
}

export function ReferenceDeleteDialog({ reference, onClose, onDeleted }: { reference: Reference; onClose: () => void; onDeleted: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await deleteReference(reference.id)
      await onDeleted()
    } catch (err) {
      setError(err)
      setBusy(false)
    }
  }
  const inUse = isCode(error, 'A06_REFERENCE_IN_USE')
  const count = inUse && typeof (error as ApiError).details?.post_count === 'number' ? ((error as ApiError).details?.post_count as number) : reference.post_count
  return (
    <ConfirmDialog
      title="참고 자료를 삭제할까요?"
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '삭제 중…' : '삭제', kind: 'danger', onClick: () => void confirm(), disabled: busy },
      ]}
    >
      <p className="text a06-wrap">‘{reference.title}’을(를) 삭제합니다.{reference.type === 'FILE' ? ' 가리키던 자산은 보관함에 그대로 남습니다.' : ''}</p>
      {reference.post_count > 0 && !inUse && <p className="text">글 {reference.post_count}개에 연결되어 있어 삭제되지 않을 수 있습니다. 먼저 글에서 연결을 해제해 주세요.</p>}
      {inUse && (
        <p className="field-error" role="alert">
          글 {count}개에 연결되어 있어 삭제할 수 없습니다. 각 글의 ‘참고 자료’ 화면에서 연결을 먼저 해제한 뒤 다시 삭제해 주세요.
        </p>
      )}
      {error !== null && !inUse && (
        <p className="field-error" role="alert">
          {a06Error(error)}
        </p>
      )}
    </ConfirmDialog>
  )
}
