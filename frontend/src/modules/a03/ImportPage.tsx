import { useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner } from '../../shared/ui/StateViews'
import { importMarkdown, type ImportResult, type Warning } from './api'
import { a03Keys } from './hooks'
import { a03Error, isApiCode, MAX_IMPORT_BYTES, newKey, postTitle, SEVERITY_LABEL, warningLocation } from './util'
import './a03.css'

function warningsFrom(err: ApiError): Warning[] {
  const w = err.details?.warnings
  return Array.isArray(w) ? (w as Warning[]) : []
}

export function WarningList({ warnings }: { warnings: readonly Warning[] }) {
  return (
    <ul className="a03-warnings" aria-label="변환 경고 목록">
      {warnings.map((w, i) => {
        const where = warningLocation(w.path)
        return (
          <li key={`${w.code}-${w.path}-${i}`} className="a03-warning">
            <span className={`badge ${w.severity === 'BLOCKING' ? 'badge-error' : w.severity === 'WARNING' ? 'badge-warn' : 'badge-muted'}`}>{SEVERITY_LABEL[w.severity]}</span>
            <span className="a03-warning-text">
              {where && <strong>{where}: </strong>}
              {w.message}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

interface Pending {
  sourceHash: string
  warnings: Warning[]
}

export default function ImportPage() {
  const queryClient = useQueryClient()
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Warning[] | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const key = useRef(newKey())

  const choose = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null
    setPending(null)
    setBlocked(null)
    setError(null)
    setResult(null)
    if (f && !/\.(md|markdown)$/i.test(f.name)) {
      setFile(null)
      setFileError('.md 또는 .markdown 파일만 가져올 수 있습니다.')
      return
    }
    if (f && f.size > MAX_IMPORT_BYTES) {
      setFile(null)
      setFileError('파일이 너무 큽니다. 1MB 이하의 Markdown 파일만 가져올 수 있습니다.')
      return
    }
    setFileError(null)
    setFile(f)
  }

  const send = async (approvedHash?: string) => {
    if (!file) return
    setBusy(true)
    setError(null)
    setBlocked(null)
    try {
      const markdown = await file.text()
      const res = await importMarkdown({
        filename: file.name,
        markdown,
        title: title.trim() || undefined,
        approved_source_hash: approvedHash,
        idempotency_key: key.current,
      })
      key.current = newKey()
      setPending(null)
      setResult(res)
      await queryClient.invalidateQueries({ queryKey: a03Keys.root })
    } catch (err) {
      if (isApiCode(err, 'A03_IMPORT_APPROVAL_REQUIRED')) {
        const hash = err.details?.source_hash
        setPending({ sourceHash: typeof hash === 'string' ? hash : '', warnings: warningsFrom(err) })
        // The approved request is a different request: it needs its own key.
        key.current = newKey()
      } else if (isApiCode(err, 'A03_IMPORT_BLOCKED')) {
        setBlocked(warningsFrom(err))
        setError(a03Error(err))
      } else {
        setError(a03Error(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void send()
  }

  return (
    <div className="page">
      <Link className="btn btn-link is-plain back-link" to="/posts">
        <Glyph name="back" />
        글 목록
      </Link>
      <h1 className="page-title">Markdown 파일 가져오기</h1>
      <p className="text page-lead">
        .md 파일 하나를 새 글로 가져옵니다. 원본 파일은 바뀌지 않고, 가져온 글은 ‘작성 중’ 상태로 만들어지며 자동으로 발행되지 않습니다. 파일 크기는 1MB까지입니다.
      </p>

      {!result && (
        <form className="card form a03-section" onSubmit={submit} aria-label="Markdown 가져오기">
          <div className="field">
            <label htmlFor="a03-i-file">Markdown 파일</label>
            <input id="a03-i-file" type="file" accept=".md,.markdown,text/markdown" onChange={choose} aria-describedby={fileError ? 'a03-i-file-err' : undefined} />
            {fileError && (
              <p id="a03-i-file-err" className="field-error" role="alert">
                {fileError}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="a03-i-title">제목 (비워 두면 파일 안의 첫 제목 또는 파일 이름)</label>
            <input id="a03-i-title" type="text" maxLength={250} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          {blocked && blocked.length > 0 && <WarningList warnings={blocked} />}
          {pending ? null : (
            <button type="submit" className="btn" disabled={busy || !file}>
              {busy ? '가져오는 중…' : '가져오기'}
            </button>
          )}
        </form>
      )}

      {pending && !result && (
        <section className="card a03-section" aria-labelledby="a03-i-warn" role="region">
          <h2 id="a03-i-warn" className="card-title">
            변환하면서 달라지는 내용이 있습니다
          </h2>
          <p className="text">아래 내용은 가져오는 과정에서 바뀌거나 사라질 수 있습니다. 확인했다면 승인하고 가져와 주세요. 원본 파일은 그대로 남습니다.</p>
          <WarningList warnings={pending.warnings} />
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void send(pending.sourceHash)}>
              {busy ? '가져오는 중…' : '경고를 확인했고 가져오기'}
            </button>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setPending(null)}>
              취소
            </button>
          </div>
        </section>
      )}

      {result && (
        <section className="card a03-section" aria-labelledby="a03-i-done">
          <Banner kind="success">‘{postTitle(result.post)}’ 글을 가져왔습니다.</Banner>
          <h2 id="a03-i-done" className="card-title">
            가져오기 완료
          </h2>
          {result.warnings.length > 0 && (
            <>
              <p className="text">변환 중 알림 {result.warnings.length}건이 있었습니다.</p>
              <WarningList warnings={result.warnings} />
            </>
          )}
          <div className="actions">
            <Link className="btn" to={`/posts/${result.post.id}`}>
              가져온 글 보기
            </Link>
            <Link className="btn btn-quiet" to="/posts">
              게시글 목록으로
            </Link>
          </div>
        </section>
      )}
    </div>
  )
}
