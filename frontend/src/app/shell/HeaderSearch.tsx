import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { SearchIcon } from './icons'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const SEARCH_SHORTCUT = isMac ? '⌘K' : 'Ctrl+K'

/**
 * Header-wide post search (A01-R03): submits to the posts list (`?q=`), which runs the A03 search.
 * Ctrl+K / Cmd+K focuses it from anywhere. On phones the field opens as a row under the header.
 */
export function HeaderSearch({ path }: { path: string }) {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(true)
        // The phone row is display:none until open; focus after it is shown.
        requestAnimationFrame(() => {
          inputRef.current?.focus()
          inputRef.current?.select()
        })
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const q = text.trim()
    void navigate(q ? `${path}?q=${encodeURIComponent(q)}` : path)
    setOpen(false)
    inputRef.current?.blur()
  }

  return (
    <>
      <button
        type="button"
        className="btn btn-quiet btn-icon ws-search-toggle"
        aria-label={open ? '검색 닫기' : '글 검색'}
        aria-expanded={open}
        aria-controls="ws-search"
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next) requestAnimationFrame(() => inputRef.current?.focus())
        }}
      >
        <SearchIcon />
      </button>
      <form id="ws-search" role="search" className={`ws-search${open ? ' ws-search--open' : ''}`} onSubmit={submit}>
        <SearchIcon />
        <input
          ref={inputRef}
          type="search"
          aria-label="글 검색"
          aria-keyshortcuts="Control+K Meta+K"
          placeholder={`글 검색 (${SEARCH_SHORTCUT})`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false)
              inputRef.current?.blur()
            }
          }}
        />
      </form>
    </>
  )
}
