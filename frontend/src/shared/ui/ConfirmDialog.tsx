import { useEffect, useId, useRef, type ReactNode } from 'react'

export interface DialogAction {
  label: string
  onClick: () => void
  kind?: 'primary' | 'danger' | 'quiet'
  disabled?: boolean
}

interface Props {
  title: string
  children: ReactNode
  actions: readonly DialogAction[]
  /** Escape / backdrop. Also used as the safe default focus target (first action is focused). */
  onCancel: () => void
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])'

/** Modal dialog: focus moves in, Tab stays inside, Escape cancels, focus returns to the opener. */
export function ConfirmDialog({ title, children, actions, onCancel }: Props) {
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const cancelRef = useRef(onCancel)
  useEffect(() => {
    cancelRef.current = onCancel
  })

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = ref.current
    root?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    return () => opener?.focus()
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      cancelRef.current()
      return
    }
    if (e.key !== 'Tab' || !ref.current) return
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="dialog-backdrop">
      <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        <div className="dialog-body">{children}</div>
        <div className="actions dialog-actions">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={`btn${a.kind === 'danger' ? ' btn-danger' : a.kind === 'quiet' ? ' btn-quiet' : ''}`}
              disabled={a.disabled}
              onClick={a.onClick}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
