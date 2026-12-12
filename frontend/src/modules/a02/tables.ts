// Table helpers: column alignment, size limits and the "header row stays first" rule (MODULE_CONTRACTS.md 9.1, 16.2).
import type { Editor } from '@tiptap/core'
import { TableMap, selectionCell } from '@tiptap/pm/tables'

/** Editor-side caps (the document limit is 20,000 nodes). */
export const TABLE_LIMITS = { cols: 20, rows: 200 } as const

export type Align = 'left' | 'center' | 'right' | null

function cellContext(editor: Editor) {
  try {
    const $cell = selectionCell(editor.state)
    const table = $cell.node(-1)
    const start = $cell.start(-1)
    const map = TableMap.get(table)
    const rect = map.findCell($cell.pos - start)
    return { table, start, map, rect }
  } catch {
    return null
  }
}

export function inTable(editor: Editor): boolean {
  return editor.isActive('table')
}

/** Sets the same alignment on every cell of the column of the selected cell (cells of one column share it). */
export function setColumnAlign(editor: Editor, align: Align): boolean {
  const ctx = cellContext(editor)
  if (!ctx) return false
  const { table, start, map, rect } = ctx
  const tr = editor.state.tr
  for (let row = 0; row < map.height; row += 1) {
    const pos = map.map[row * map.width + rect.left]
    const node = table.nodeAt(pos)
    if (node) tr.setNodeMarkup(start + pos, undefined, { ...node.attrs, align })
  }
  editor.view.dispatch(tr)
  return true
}

export function canAddColumn(editor: Editor): boolean {
  const ctx = cellContext(editor)
  return !!ctx && ctx.map.width < TABLE_LIMITS.cols
}
export function canAddRow(editor: Editor): boolean {
  const ctx = cellContext(editor)
  return !!ctx && ctx.map.height < TABLE_LIMITS.rows
}
/** The first row is the header row and must stay; deleting it would leave a table without one. */
export function canDeleteRow(editor: Editor): boolean {
  const ctx = cellContext(editor)
  return !!ctx && ctx.rect.top > 0 && ctx.map.height > 2
}
export function canDeleteColumn(editor: Editor): boolean {
  const ctx = cellContext(editor)
  return !!ctx && ctx.map.width > 1
}
