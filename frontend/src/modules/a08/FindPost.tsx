import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Glyph } from '../../shared/ui/Glyph'
import { listPosts } from './api'
import { a08Error, nodeTitle } from './model'

/** "글 찾기" in the bar: type a title, pick a post, and only that post and its relations are shown. */
export function FindPost({ autoFocus = false, onPick }: { autoFocus?: boolean; onPick: (id: string) => void }) {
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const found = useQuery({ queryKey: ['a08', 'find', q], queryFn: ({ signal }) => listPosts({ q }, signal), enabled: q !== '' })

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(text.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [text])
  useEffect(() => {
    if (autoFocus) input.current?.focus()
  }, [autoFocus])
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  const items = found.data?.items ?? []
  return (
    <form
      ref={box}
      role="search"
      className="a08-find"
      onSubmit={(e) => {
        e.preventDefault()
        setQ(text.trim())
        setOpen(true)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        setOpen(false)
        input.current?.focus()
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <Glyph name="search" />
      <input
        ref={input}
        type="search"
        aria-label="글 찾기"
        placeholder="글 찾기"
        value={text}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
        }}
      />
      {open && q !== '' && (
        <div className="a08-find-pop">
          {found.isPending && <p className="hint">찾는 중…</p>}
          {found.isError && (
            <p className="field-error" role="alert">
              {a08Error(found.error)}
            </p>
          )}
          {found.data && items.length === 0 && <p className="hint">찾는 글이 없습니다. 다른 제목으로 찾아 보세요.</p>}
          {items.length > 0 && (
            <ul aria-label="찾은 글">
              {items.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false)
                      setText('')
                      onPick(p.id)
                    }}
                  >
                    {nodeTitle(p.title)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  )
}
