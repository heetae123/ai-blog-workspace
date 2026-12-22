// A button that opens a small menu (role="menu"): the editor bar's ⋯ and the ⋯ of one block share it.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Glyph } from '../../shared/ui/Glyph'

export interface MenuApi {
  /** Props of a button item: unavailable items stay focusable (aria-disabled) and ignore activation. */
  item: (fn: () => void, unavailable?: boolean) => {
    type: 'button'
    role: 'menuitem'
    className: string
    'aria-disabled': true | undefined
    onClick: (() => void) | undefined
  }
  close: () => void
}

interface Props {
  label: string
  className?: string
  /** Marks the button focus returns to when the right panel closes. */
  panelOpener?: boolean
  onOpenChange?: (open: boolean, by: 'button' | 'outside') => void
  /** Whether the menu should open upwards (little room below the button). */
  opensUp?: (button: HTMLElement) => boolean
  children: (api: MenuApi) => ReactNode
}

export function MenuButton({ label, className = '', panelOpener, onOpenChange, opensUp, children }: Props) {
  const [open, setOpenState] = useState(false)
  const [up, setUp] = useState(false)
  const menuId = useId()
  const button = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const changed = useRef(onOpenChange)
  useEffect(() => {
    changed.current = onOpenChange
  })

  const setOpen = (next: boolean, by: 'button' | 'outside' = 'button') => {
    setOpenState(next)
    changed.current?.(next, by)
  }
  // aria-disabled items stay in the arrow-key order so a screen reader announces them as unavailable.
  const items = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) button.current?.focus()
  }

  // Outside pointer press and Esc close the menu; Esc hands focus back to the button.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false, 'outside')
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Focus the first item once the menu is shown.
  useEffect(() => {
    if (open) items()[0]?.focus()
  }, [open])

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const go = (i: number) => {
      e.preventDefault()
      e.stopPropagation()
      all[(i + all.length) % all.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Escape' || e.key === 'Tab') {
      // Focus goes back to the button (the next Tab continues from there).
      e.preventDefault()
      e.stopPropagation()
      close(true)
    }
  }

  const api: MenuApi = {
    item: (fn, unavailable = false) => ({
      type: 'button',
      role: 'menuitem',
      className: 'a02-menu-item',
      'aria-disabled': unavailable || undefined,
      onClick: unavailable
        ? undefined
        : () => {
            close(true)
            fn()
          },
    }),
    close: () => setOpen(false),
  }

  return (
    <div className="a02-more" ref={box}>
      <button
        ref={button}
        type="button"
        className={`btn btn-quiet btn-icon ${className}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-panel-opener={panelOpener || undefined}
        onClick={() => {
          if (!open && button.current) setUp(opensUp?.(button.current) ?? false)
          setOpen(!open)
        }}
      >
        <Glyph name="more" size={20} />
      </button>
      {open && (
        <div id={menuId} ref={list} className={`a02-menu${up ? ' is-up' : ''}`} role="menu" aria-label={label} onKeyDown={onMenuKey}>
          {/* oxlint-disable-next-line react/refs -- the api only holds event handlers; no ref is read while rendering */}
          {children(api)}
        </div>
      )}
    </div>
  )
}
