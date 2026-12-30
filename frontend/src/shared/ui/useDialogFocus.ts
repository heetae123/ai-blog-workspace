import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])'

/** What Tab stops at. A group of radio buttons is one stop: the chosen one, as long as there is one. */
function stopsIn(dialog: HTMLElement): HTMLElement[] {
  const all = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
  const radios = all.filter((el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'radio')
  return all.filter((el) => !radios.includes(el as HTMLInputElement) || (el as HTMLInputElement).checked || !radios.some((r) => r.name === (el as HTMLInputElement).name && r.checked))
}

/** Focus rules of a modal: focus moves in, Tab stays inside, Escape cancels, focus returns to the opener. Returns the keydown handler. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, onCancel: () => void): (e: KeyboardEvent) => void {
  const cancelRef = useRef(onCancel)
  useEffect(() => {
    cancelRef.current = onCancel
  })

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (ref.current) stopsIn(ref.current)[0]?.focus()
    return () => opener?.focus()
  }, [ref])

  return (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      cancelRef.current()
      return
    }
    if (e.key !== 'Tab' || !ref.current) return
    const items = stopsIn(ref.current)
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
}
