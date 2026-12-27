import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { ASK_ROUTE_ID, askPath, useAskAnew } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { useRegistry } from './contexts'
import { SearchIcon } from './icons'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * Post search in the sidebar (A01-R03): submits to the posts list (`?q=`), which runs the A03 search. Ctrl+K focuses it (Shell).
 * What was typed can also be asked as a question (A13): the button under the field, shown while the search has the focus.
 */
export function SidebarSearch({ path, onDone }: { path: string; onDone: () => void }) {
  const navigate = useNavigate()
  const canAsk = useRegistry().routeById.has(ASK_ROUTE_ID)
  const askAnew = useAskAnew()
  const [text, setText] = useState('')

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const q = text.trim()
    e.currentTarget.querySelector('input')?.blur()
    onDone()
    void navigate(q ? `${path}?q=${encodeURIComponent(q)}` : path)
  }
  const ask = () => {
    // As above: with the focus still in here, the button would stay open over the menu.
    ;(document.activeElement as HTMLElement | null)?.blur()
    onDone()
    askAnew(text)
    void navigate(askPath(text))
  }

  return (
    <form id="ws-search" role="search" className="ws-search" onSubmit={submit}>
      <SearchIcon />
      <input type="search" aria-label="글 검색" aria-keyshortcuts="Control+K Meta+K" placeholder="글 검색" value={text} onChange={(e) => setText(e.target.value)} />
      <kbd className="ws-kbd" aria-hidden="true">
        {isMac ? '⌘K' : 'Ctrl K'}
      </kbd>
      {canAsk && text.trim() !== '' && (
        // The field keeps the focus while the button is pressed, so that the button does not go away under the finger.
        <button type="button" className="ws-ask" onMouseDown={(e) => e.preventDefault()} onClick={ask}>
          <Glyph name="ask" size={20} />
          내 글에 물어보기
        </button>
      )}
    </form>
  )
}
