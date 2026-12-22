import { useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Glyph } from './Glyph'
import { useDialogFocus } from './useDialogFocus'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
}

/** Modal sheet at the bottom of the screen (phones): choices within reach of the thumb. Closes with ✕, Escape or a tap outside. */
export function BottomSheet({ title, onClose, children }: Props) {
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogFocus(ref, onClose)
  // On <body>: inside the page a sticky or layered parent would put the sheet behind other parts of the screen.
  return createPortal(
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={ref} className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <div className="sheet-head">
          <h2 id={titleId} className="sheet-title">
            {title}
          </h2>
          <button type="button" className="sheet-close" aria-label="닫기" onClick={onClose}>
            <Glyph name="close" size={22} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}
