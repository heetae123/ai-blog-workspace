import { useEffect, useId, useRef, useState } from 'react'
import { Glyph } from '../../shared/ui/Glyph'
import type { RelationType } from './api'
import { TYPE_LABEL, TYPE_LINE_NAME, TYPE_READING, TYPES } from './model'

interface Props {
  types: readonly RelationType[]
  onToggleType: (type: RelationType) => void
  archived: boolean
  onArchived: (on: boolean) => void
  /** Only for one post: how many steps away the shown posts may be. */
  depth: number | null
  onDepth: (depth: number) => void
  /** Only on the map: undo the moves of the cards. */
  onResetPlaces: (() => void) | null
}

const DEPTHS = ['바로 이어진 글만', '한 번 더 건너간 글까지', '두 번 더 건너간 글까지']

/** The rarely used settings behind ⋯: what is shown, and what the lines mean. */
export function ViewOptions(p: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="menu-box" ref={box}>
      <button ref={button} type="button" className="btn btn-quiet btn-icon" aria-label="보기 설정" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <Glyph name="more" size={20} />
      </button>
      {open && (
        <div id={id} className="menu-pop a08-options" role="group" aria-label="보기 설정">
          <fieldset>
            <legend>화면에 보일 것</legend>
            {TYPES.map((t) => (
              <label key={t} className="a08-check">
                <input type="checkbox" checked={p.types.includes(t)} disabled={p.types.length === 1 && p.types.includes(t)} onChange={() => p.onToggleType(t)} />
                <span>{TYPE_LABEL[t]}</span>
              </label>
            ))}
            <label className="a08-check">
              <input type="checkbox" checked={p.archived} onChange={(e) => p.onArchived(e.target.checked)} />
              <span>보관한 글</span>
            </label>
          </fieldset>
          {p.depth !== null && (
            <fieldset>
              <legend>어디까지 볼까요</legend>
              {DEPTHS.map((text, i) => (
                <label key={text} className="a08-check">
                  <input type="radio" name={`${id}-depth`} checked={p.depth === i + 1} onChange={() => p.onDepth(i + 1)} />
                  <span>{text}</span>
                </label>
              ))}
            </fieldset>
          )}
          {p.onResetPlaces && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                p.onResetPlaces?.()
                setOpen(false)
                button.current?.focus()
              }}
            >
              카드 자리 처음대로
            </button>
          )}
          <details>
            <summary>
              선이 뜻하는 것
              <Glyph name="chevron-down" />
            </summary>
            <dl>
              {TYPES.map((t) => (
                <div key={t}>
                  <dt>
                    {TYPE_LABEL[t]} <span className="hint">({TYPE_LINE_NAME[t]})</span>
                  </dt>
                  <dd>{TYPE_READING[t]}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      )}
    </div>
  )
}
