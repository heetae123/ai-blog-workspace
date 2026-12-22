import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { SearchIcon } from './icons'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** Post search in the sidebar (A01-R03): submits to the posts list (`?q=`), which runs the A03 search. Ctrl+K focuses it (Shell). */
export function SidebarSearch({ path, onDone }: { path: string; onDone: () => void }) {
  const navigate = useNavigate()
  const [text, setText] = useState('')

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const q = text.trim()
    e.currentTarget.querySelector('input')?.blur()
    onDone()
    void navigate(q ? `${path}?q=${encodeURIComponent(q)}` : path)
  }

  return (
    <form id="ws-search" role="search" className="ws-search" onSubmit={submit}>
      <SearchIcon />
      <input type="search" aria-label="글 검색" aria-keyshortcuts="Control+K Meta+K" placeholder="글 검색" value={text} onChange={(e) => setText(e.target.value)} />
      <kbd className="ws-kbd" aria-hidden="true">
        {isMac ? '⌘K' : 'Ctrl K'}
      </kbd>
    </form>
  )
}
