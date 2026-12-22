// Block numbers (1, 2 …) left of the text, plus 수정 / 삭제 / ⋯ beside the block under the pointer.
// Drawn as an overlay measured from the editor DOM: void blocks (hr, image) cannot carry CSS pseudo-elements.
// On narrow screens there is no room beside the text: tapping a block (or its number) opens a sheet with the same actions.
import type { Editor } from '@tiptap/core'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { BottomSheet } from '../../shared/ui/BottomSheet'
import { Glyph } from '../../shared/ui/Glyph'
import { blockCount, blockDom } from './blocks'
import { useBlockCount, type WidthMode } from './hooks'
import { MenuButton } from '../../shared/ui/MenuButton'

interface Slot {
  top: number
  height: number
  /** Top of the number, on the first line of the block's text. */
  num: number
}

interface Column {
  left: number
  right: number
}

const NUM_LINE = 28

interface Props {
  editor: Editor | null
  /** The element the overlay is positioned in (the stream box). */
  host: HTMLElement | null
  width: WidthMode
  disabled: boolean
  /** Block whose actions are shown (pointer, tap, or Alt+Up/Down). Controlled by the screen. */
  active: number | null
  onActive: (n: number | null) => void
  /** The block the composer is changing (ring) or adding behind (line). */
  target: { kind: 'edit' | 'after'; n: number } | null
  /** Changes when the keyboard asks to move focus onto the active block's buttons. */
  focusSeq: number
  /** Alt+Up/Down inside the actions: the previous / next block. */
  onStep: (delta: number) => void
  onExit: () => void
  onEdit: (n: number) => void
  onRemove: (n: number) => void
  onMove: (n: number, to: number) => void
  onInsertAfter: (n: number) => void
}

const px = (value: string, fallback: number) => {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : fallback
}

function measureBlock(dom: HTMLElement, base: number): Slot {
  const r = dom.getBoundingClientRect()
  const cs = getComputedStyle(dom)
  const above = px(cs.marginTop, 0)
  const top = Math.round(r.top - base - above)
  return {
    top,
    height: Math.round(r.height + above + px(cs.marginBottom, 0)),
    num: Math.round(top + above + px(cs.borderTopWidth, 0) + px(cs.paddingTop, 0) + (px(cs.lineHeight, NUM_LINE) - NUM_LINE) / 2),
  }
}

export function BlockGutter(props: Props) {
  const { editor, host, width, disabled, active: activeProp, onActive, target, focusSeq, onStep, onExit, onEdit, onRemove, onMove, onInsertAfter } = props
  const compact = width === 'compact'
  const count = useBlockCount(editor)
  const [slots, setSlots] = useState<Slot[]>([])
  const [column, setColumn] = useState<Column>({ left: 0, right: 0 })
  const [sheetFor, setSheetFor] = useState<number | null>(null)
  const actions = useRef<HTMLDivElement>(null)
  const last = useRef('')
  // While the ⋯ menu of a block is open the pointer may cross other blocks: the menu keeps its block.
  const menuOpen = useRef(false)

  const measure = useCallback(() => {
    if (!editor || !host) return
    const box = host.getBoundingClientRect()
    const text = editor.view.dom.getBoundingClientRect()
    const next: Slot[] = []
    for (let n = 1; n <= blockCount(editor); n += 1) {
      const dom = blockDom(editor, n)
      next.push(dom ? measureBlock(dom, box.top) : { top: 0, height: 0, num: 0 })
    }
    const col = { left: Math.round(text.left - box.left), right: Math.round(text.right - box.left) }
    const key = JSON.stringify([col, next])
    if (key !== last.current) {
      last.current = key
      setSlots(next)
      setColumn(col)
    }
  }, [editor, host])

  useLayoutEffect(() => {
    measure()
  }, [measure, count, width])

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
    const hit = (clientY: number) => {
      const y = clientY - host.getBoundingClientRect().top
      return slotsRef.current.findIndex((s) => y >= s.top && y <= s.top + s.height + 2)
    }
    if (compact) {
      // A tap, not a press: scrolling, following a link and selecting text must not open the sheet.
      const tap = (e: MouseEvent) => {
        if (disabled || (e.target as HTMLElement | null)?.closest('a, button, input, select, textarea, summary, .a02-blk-actions')) return
        if (window.getSelection()?.isCollapsed === false) return
        const i = hit(e.clientY)
        if (i >= 0) setSheetFor(i + 1)
      }
      host.addEventListener('click', tap)
      return () => host.removeEventListener('click', tap)
    }
    const point = (e: PointerEvent) => {
      if (menuOpen.current || (e.target as HTMLElement | null)?.closest('.a02-blk-actions')) return
      const i = hit(e.clientY)
      if (i >= 0) onActive(i + 1)
      else if (e.pointerType === 'mouse') onActive(null)
    }
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') point(e)
    }
    const leave = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && !menuOpen.current) onActive(null)
    }
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerdown', point)
    host.addEventListener('pointerleave', leave)
    return () => {
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerdown', point)
      host.removeEventListener('pointerleave', leave)
    }
  }, [host, onActive, compact, disabled])

  useEffect(() => {
    if (focusSeq > 0) actions.current?.querySelector('button')?.focus()
  }, [focusSeq])

  const active = activeProp !== null && activeProp <= count ? activeProp : null
  const activeSlot = active !== null ? slots[active - 1] : undefined
  const targetSlot = target ? slots[target.n - 1] : undefined
  const sheet = sheetFor !== null && sheetFor <= count ? sheetFor : null
  const sheetSlot = sheet !== null ? slots[sheet - 1] : undefined
  const span = { left: column.left - (compact ? 8 : 14), width: column.right - column.left + (compact ? 16 : 28) }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onExit()
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      onStep(e.key === 'ArrowUp' ? -1 : 1)
    }
  }
  /** Close the sheet first (it hands focus back to its opener), then act: the action may move focus to the composer. */
  const fromSheet = (fn: () => void) => () => {
    flushSync(() => setSheetFor(null))
    fn()
  }

  return (
    <div className="a02-gutter">
      {targetSlot && target?.kind === 'edit' && <div className="a02-blk-hl is-editing" style={{ top: targetSlot.top, height: targetSlot.height, ...span }} aria-hidden="true" />}
      {targetSlot && target?.kind === 'after' && <div className="a02-blk-after" style={{ top: targetSlot.top + targetSlot.height - 1, ...span }} aria-hidden="true" />}
      {sheetSlot && <div className="a02-blk-hl is-editing" style={{ top: sheetSlot.top, height: sheetSlot.height, ...span }} aria-hidden="true" />}
      {activeSlot && !(target?.kind === 'edit' && target.n === active) && <div className="a02-blk-hl" style={{ top: activeSlot.top, height: activeSlot.height, ...span }} aria-hidden="true" />}
      {Array.from({ length: count }, (_, i) => {
        const n = i + 1
        const on = active === n || sheet === n || (target?.kind === 'edit' && target.n === n)
        const className = `a02-blk-num${on ? ' is-active' : ''}`
        return compact && !disabled ? (
          <button key={n} type="button" className={className} style={{ top: (slots[i]?.num ?? 0) - 8 }} aria-label={`${n}번 블록 고치기·옮기기·지우기`} aria-haspopup="dialog" data-testid="a02-block-number" onClick={() => setSheetFor(n)}>
            {n}
          </button>
        ) : (
          <span key={n} aria-hidden="true" className={className} style={{ top: slots[i]?.num ?? 0, left: column.left - 56 }} data-testid="a02-block-number">
            {n}
          </span>
        )
      })}
      {active !== null && !disabled && (
        <div
          ref={actions}
          className="a02-blk-actions"
          role="group"
          aria-label={`${active}번 블록 작업 (Esc로 입력창으로 돌아가기)`}
          style={{ top: Math.max(0, (activeSlot?.top ?? 0) + Math.min(3, Math.round(((activeSlot?.height ?? 44) - 44) / 2))), ...(compact ? { right: 8 } : { left: column.right + 22 }) }}
          onKeyDown={onKeyDown}
        >
          <button type="button" className="btn btn-quiet a02-blk-btn" aria-label={`${active}번 블록 수정`} title="수정" onClick={() => onEdit(active)}>
            <Glyph name="edit" />
            {width === 'wide' && <span>수정</span>}
          </button>
          <button type="button" className="btn btn-quiet a02-blk-btn" aria-label={`${active}번 블록 삭제`} title="삭제" onClick={() => onRemove(active)}>
            <Glyph name="trash" />
            {width === 'wide' && <span>삭제</span>}
          </button>
          <MenuButton
            label={`${active}번 블록 옮기기·끼워 넣기`}
            className="a02-blk-more"
            onOpenChange={(open, by) => {
              menuOpen.current = open
              if (!open && by === 'outside') onActive(null)
            }}
            opensUp={(b) => b.getBoundingClientRect().bottom + 160 > (document.querySelector('.a02-composer-wrap')?.getBoundingClientRect().top ?? window.innerHeight)}
          >
            {({ item }) => (
              <>
                <button {...item(() => onMove(active, active - 1), active === 1)}>
                  <Glyph name="up" />
                  위로 옮기기
                </button>
                <button {...item(() => onMove(active, active + 1), active === count)}>
                  <Glyph name="down" />
                  아래로 옮기기
                </button>
                <button {...item(() => onInsertAfter(active))}>
                  <Glyph name="plus" />이 뒤에 추가
                </button>
              </>
            )}
          </MenuButton>
        </div>
      )}
      {sheet !== null && (
        <BottomSheet title={`${sheet}번 블록`} onClose={() => setSheetFor(null)}>
          <p className="a02-sheet-excerpt">{(editor && blockDom(editor, sheet)?.textContent) || '그림이나 구분선'}</p>
          <button type="button" className="sheet-row" onClick={fromSheet(() => onEdit(sheet))}>
            <Glyph name="edit" size={21} />
            수정
          </button>
          <button type="button" className="sheet-row" disabled={sheet === 1} onClick={fromSheet(() => onMove(sheet, sheet - 1))}>
            <Glyph name="up" size={21} />
            위로 옮기기
          </button>
          <button type="button" className="sheet-row" disabled={sheet === count} onClick={fromSheet(() => onMove(sheet, sheet + 1))}>
            <Glyph name="down" size={21} />
            아래로 옮기기
          </button>
          <button type="button" className="sheet-row" onClick={fromSheet(() => onInsertAfter(sheet))}>
            <Glyph name="plus" size={21} />이 뒤에 추가
          </button>
          <button type="button" className="sheet-row is-danger" onClick={fromSheet(() => onRemove(sheet))}>
            <Glyph name="trash" size={21} />
            삭제
          </button>
        </BottomSheet>
      )}
    </div>
  )
}
