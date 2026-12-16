// Block numbers (#1, #2 …) in a left gutter, plus 수정/삭제 buttons on the block under the pointer.
// Drawn as an overlay measured from the editor DOM: void blocks (hr, image) cannot carry CSS pseudo-elements.
import type { Editor } from '@tiptap/core'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { blockCount, blockDom } from './blocks'
import { useBlockCount } from './hooks'

interface Slot {
  top: number
  height: number
}

interface Props {
  editor: Editor | null
  /** The element the overlay is positioned in (the stream box). */
  host: HTMLElement | null
  disabled: boolean
  /** Block whose 수정/삭제 buttons are shown (pointer, tap, or Alt+Up/Down). Controlled by the screen. */
  active: number | null
  onActive: (n: number | null) => void
  /** Changes when the keyboard asks to move focus onto the active block's buttons. */
  focusSeq: number
  onMove: (delta: number) => void
  onExit: () => void
  onEdit: (n: number) => void
  onRemove: (n: number) => void
}

export function BlockGutter({ editor, host, disabled, active: activeProp, onActive, focusSeq, onMove, onExit, onEdit, onRemove }: Props) {
  const count = useBlockCount(editor)
  const [slots, setSlots] = useState<Slot[]>([])
  const setActive = onActive
  const actions = useRef<HTMLDivElement>(null)
  const last = useRef('')

  const measure = useCallback(() => {
    if (!editor || !host) return
    const base = host.getBoundingClientRect().top
    const next: Slot[] = []
    for (let n = 1; n <= blockCount(editor); n += 1) {
      const r = blockDom(editor, n)?.getBoundingClientRect()
      next.push(r ? { top: Math.round(r.top - base), height: Math.round(r.height) } : { top: 0, height: 0 })
    }
    const key = JSON.stringify(next)
    if (key !== last.current) {
      last.current = key
      setSlots(next)
    }
  }, [editor, host])

  useLayoutEffect(() => {
    measure()
  }, [measure, count])

  useEffect(() => {
    if (!editor || !host) return
    editor.on('update', measure)
    window.addEventListener('resize', measure)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(host)
    ro?.observe(editor.view.dom)
    return () => {
      editor.off('update', measure)
      window.removeEventListener('resize', measure)
      ro?.disconnect()
    }
  }, [editor, host, measure])

  // The pointer is read on the host (the overlay itself lets clicks through to the content).
  const slotsRef = useRef<Slot[]>([])
  useEffect(() => {
    slotsRef.current = slots
  }, [slots])
  useEffect(() => {
    if (!host) return
    const point = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.a02-blk-actions')) return
      const y = e.clientY - host.getBoundingClientRect().top
      const hit = slotsRef.current.findIndex((s) => y >= s.top && y <= s.top + s.height + 4)
      if (hit >= 0) setActive(hit + 1)
      else if (e.pointerType === 'mouse') setActive(null)
    }
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') point(e)
    }
    const leave = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') setActive(null)
    }
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerdown', point)
    host.addEventListener('pointerleave', leave)
    return () => {
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerdown', point)
      host.removeEventListener('pointerleave', leave)
    }
  }, [host, setActive])

  useEffect(() => {
    if (focusSeq > 0) actions.current?.querySelector('button')?.focus()
  }, [focusSeq])

  const active = activeProp !== null && activeProp <= count ? activeProp : null
  const activeSlot = active !== null ? slots[active - 1] : undefined
  return (
    <div className="a02-gutter">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} aria-hidden="true" className={`a02-blk-num${active === i + 1 ? ' is-active' : ''}`} style={{ top: slots[i]?.top ?? 0 }} data-testid="a02-block-number">
          #{i + 1}
        </span>
      ))}
      {active !== null && activeSlot && <div className="a02-blk-hl" style={{ top: activeSlot.top, height: activeSlot.height }} aria-hidden="true" />}
      {active !== null && !disabled && (
        <div
          ref={actions}
          className="a02-blk-actions"
          role="group"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              onExit()
            } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault()
              onMove(e.key === 'ArrowUp' ? -1 : 1)
            }
          }} aria-label={`${active}번 블록 작업 (Esc로 입력창으로 돌아가기)`} style={{ top: Math.max(0, (activeSlot?.top ?? 0) + Math.round(((activeSlot?.height ?? 44) - 44) / 2)) }}>
          <button type="button" className="btn a02-blk-btn" aria-label={`${active}번 블록 수정`} onClick={() => onEdit(active)}>
            수정
          </button>
          <button type="button" className="btn a02-blk-btn" aria-label={`${active}번 블록 삭제`} onClick={() => onRemove(active)}>
            삭제
          </button>
        </div>
      )}
    </div>
  )
}
