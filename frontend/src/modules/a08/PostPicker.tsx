import { useId, useState, type FormEvent } from 'react'
import { listPosts, type Post } from '../a03/api'
import { a08Error, nodeTitle } from './model'

interface Props {
  label: string
  buttonLabel?: string
  /** Post ids that cannot be picked (e.g. the post itself). */
  exclude?: readonly string[]
  onPick: (post: Post) => void
}

/** Finds posts with GET /posts?q= (the graph API has no search parameter) and lets the user pick one. */
export function PostPicker({ label, buttonLabel = '선택', exclude = [], onPick }: Props) {
  const inputId = useId()
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Post[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const search = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const page = await listPosts({ q: q.trim() || undefined })
      setResults(page.items)
    } catch (err) {
      setError(a08Error(err))
    } finally {
      setBusy(false)
    }
  }

  const shown = (results ?? []).filter((p) => !exclude.includes(p.id))
  return (
    <div className="a08-picker">
      <form className="a08-picker-row" role="search" onSubmit={(e) => void search(e)}>
        <label className="a08-label" htmlFor={inputId}>
          {label}
        </label>
        <div className="a08-row">
          <input id={inputId} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="제목으로 검색" />
          <button type="submit" className="btn btn-quiet" disabled={busy}>
            {busy ? '검색 중…' : '검색'}
          </button>
        </div>
      </form>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {results !== null && shown.length === 0 && !error && <p className="hint">검색 결과가 없습니다. 다른 제목으로 검색해 보세요.</p>}
      {shown.length > 0 && (
        <ul className="a08-results" aria-label={`${label} 결과`}>
          {shown.map((p) => (
            <li key={p.id} className="a08-result">
              <span className="a08-result-title">{nodeTitle(p.title)}</span>
              <button type="button" className="btn btn-quiet" aria-label={`${buttonLabel} ${nodeTitle(p.title)}`} onClick={() => onPick(p)}>
                {buttonLabel}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
