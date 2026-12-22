import { useId, useRef, type ReactNode } from 'react'
import { useDialogFocus } from './useDialogFocus'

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

/** Modal dialog: focus moves in, Tab stays inside, Escape cancels, focus returns to the opener. */
export function ConfirmDialog({ title, children, actions, onCancel }: Props) {
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogFocus(ref, onCancel)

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
