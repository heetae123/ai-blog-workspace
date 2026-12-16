// Block-level operations on the editor, used by the chat-style composer. The editor is not editable by typing:
// every change is one programmatic transaction (so it reaches session.editorChanged via onUpdate and is one undo step).
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { toDocument, toMarkdown, type DocNode } from './model'

/** The "empty post" is one empty paragraph: it is shown as 0 blocks and is replaced by the first message. */
export function isEmptyStream(editor: Editor): boolean {
  const { doc } = editor.state
  if (doc.childCount === 0) return true
  if (doc.childCount > 1) return false
  const only = doc.firstChild as PMNode
  return only.type.name === 'paragraph' && only.content.size === 0
}

export function blockCount(editor: Editor): number {
  return isEmptyStream(editor) ? 0 : editor.state.doc.childCount
}

/** Start offset of the top-level block `n` (1-based). */
export function blockOffset(editor: Editor, n: number): number {
  let pos = 0
  for (let i = 0; i < n - 1; i += 1) pos += editor.state.doc.child(i).nodeSize
  return pos
}

/** Every composer action is its own undo step (not merged with the previous one made within 500 ms). */
function commit(editor: Editor, tr: Transaction): void {
  editor.view.dispatch(closeHistory(tr))
}

function toPMNodes(editor: Editor, nodes: DocNode[]): PMNode[] {
  return nodes.map((n) => editor.schema.nodeFromJSON(n))
}

function check(editor: Editor, nodes: DocNode[]): PMNode[] {
  const out = toPMNodes(editor, nodes)
  for (const n of out) n.check()
  return out
}

/** Appends (after === null) or inserts after block `after` (1-based). Returns the 1-based number of the first new block. */
export function insertBlocks(editor: Editor, nodes: DocNode[], after: number | null): number {
  const pm = check(editor, nodes)
  if (pm.length === 0) return 0
  const { state } = editor
  const empty = isEmptyStream(editor)
  const count = state.doc.childCount
  const target = empty ? 0 : after === null ? count : after
  let tr = state.tr
  if (empty) tr = tr.replaceWith(0, state.doc.content.size, Fragment.from(pm))
  else tr = tr.insert(blockOffset(editor, target + 1), Fragment.from(pm))
  commit(editor, tr.scrollIntoView())
  return target + 1
}

export function replaceBlock(editor: Editor, n: number, nodes: DocNode[]): void {
  const pm = check(editor, nodes)
  const node = editor.state.doc.child(n - 1)
  const from = blockOffset(editor, n)
  const tr = editor.state.tr.replaceWith(from, from + node.nodeSize, Fragment.from(pm))
  // Keep the document valid: a post never ends up with zero blocks.
  commit(editor, tr)
  ensureNotEmpty(editor)
}

function ensureNotEmpty(editor: Editor): void {
  if (editor.state.doc.childCount === 0) editor.view.dispatch(editor.state.tr.insert(0, editor.schema.nodes.paragraph.create()))
}

export function deleteBlock(editor: Editor, n: number): void {
  const node = editor.state.doc.child(n - 1)
  const from = blockOffset(editor, n)
  commit(editor, editor.state.tr.delete(from, from + node.nodeSize))
  ensureNotEmpty(editor)
}

/** Moves block `n` so that it becomes block `m` (both 1-based). */
export function moveBlock(editor: Editor, n: number, m: number): void {
  if (n === m) return
  const node = editor.state.doc.child(n - 1)
  const from = blockOffset(editor, n)
  let tr = editor.state.tr.delete(from, from + node.nodeSize)
  // After removing block n the remaining blocks are 1..count-1; the node goes in front of block m (or at the end).
  let at = 0
  for (let i = 0; i < m - 1; i += 1) at += tr.doc.child(i).nodeSize
  tr = tr.insert(at, node)
  commit(editor, tr)
}

/** Markdown of one block (catalog attributes only, same converter as the Markdown view). */
export function blockMarkdown(editor: Editor, n: number): string | null {
  try {
    const json = editor.state.doc.child(n - 1).toJSON() as DocNode
    const result = toMarkdown(toDocument({ type: 'doc', content: [json] }))
    return result.content === undefined ? null : result.content.replace(/\s+$/, '')
  } catch {
    return null
  }
}

/** Number (1-based) of the top-level block under a document position, or null. */
export function blockAt(editor: Editor, pos: number): number | null {
  const { doc } = editor.state
  if (isEmptyStream(editor) || pos < 0 || pos > doc.content.size) return null
  const $pos = doc.resolve(pos)
  return $pos.depth === 0 ? Math.min($pos.index() + 1, doc.childCount) : $pos.index(0) + 1
}

/** DOM element of block `n`, for measuring and scrolling. */
export function blockDom(editor: Editor, n: number): HTMLElement | null {
  try {
    const dom = editor.view.nodeDOM(blockOffset(editor, n))
    return dom instanceof HTMLElement ? dom : null
  } catch {
    return null
  }
}

/** 1-based number of the block that starts exactly at `offset`, or null when no block starts there. */
export function blockNumberAt(editor: Editor, offset: number): number | null {
  if (isEmptyStream(editor)) return null
  let pos = 0
  const { doc } = editor.state
  for (let i = 0; i < doc.childCount; i += 1) {
    if (pos === offset) return i + 1
    pos += doc.child(i).nodeSize
  }
  return null
}
