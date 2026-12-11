// Document helpers shared by the editor session, the tests and the preview (MODULE_CONTRACTS.md 9.1, 16.2).
import { CONVERTER_VERSION, ConverterError, canonicalize, convert, sha256Hex, validateDocument } from '@aibw/converter'
import type { ConversionResult, Document, Mark, Node as DocNode, Violation, Warning } from '@aibw/converter'

export type { ConversionResult, Document, DocNode, Mark, Violation, Warning }
export { CONVERTER_VERSION, ConverterError, canonicalize, convert, sha256Hex, validateDocument }

export const EMPTY_DOC_JSON: DocNode = { type: 'doc', content: [{ type: 'paragraph' }] }

export function emptyDocument(): Document {
  return { schema_version: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, asset_ids: [] }
}

/** Attributes the catalog allows per node type (9.1). Anything else is dropped before conversion. */
const NODE_ATTRS: Record<string, readonly string[]> = {
  heading: ['level'],
  orderedList: ['start'],
  taskItem: ['checked'],
  callout: ['kind'],
  codeBlock: ['language'],
  image: ['asset_id', 'src', 'alt', 'title'],
  attachment: ['asset_id', 'name'],
  tableHeader: ['align'],
  tableCell: ['align'],
  mathInline: ['latex'],
  mathBlock: ['latex'],
  mermaid: ['code'],
  unsupportedBlock: ['format', 'raw', 'reason'],
}
const MARK_ATTRS: Record<string, readonly string[]> = { link: ['href', 'title'] }

function pick(attrs: Record<string, unknown> | undefined, allowed: readonly string[]): Record<string, unknown> | undefined {
  if (!attrs) return undefined
  const out: Record<string, unknown> = {}
  for (const key of allowed) {
    if (attrs[key] !== undefined) out[key] = attrs[key]
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function plainContent(node: DocNode): string {
  return (node.content ?? []).map((c) => c.text ?? '').join('')
}

function cleanNode(node: DocNode): DocNode {
  // A code block whose language is "mermaid" is stored as a mermaid node (the catalog forbids the language on codeBlock).
  if (node.type === 'codeBlock' && typeof node.attrs?.language === 'string' && node.attrs.language.toLowerCase() === 'mermaid') {
    const code = plainContent(node)
    if (code.length > 0) return { type: 'mermaid', attrs: { code } }
    return { type: 'codeBlock' }
  }
  const out: DocNode = { type: node.type }
  const attrs = pick(node.attrs, NODE_ATTRS[node.type] ?? [])
  if (attrs) out.attrs = attrs
  if (node.text !== undefined) out.text = node.text
  if (node.marks && node.marks.length > 0) {
    out.marks = node.marks.map((m): Mark => {
      const a = pick(m.attrs, MARK_ATTRS[m.type] ?? [])
      return a ? { type: m.type, attrs: a } : { type: m.type }
    })
  }
  if (node.content) out.content = node.content.map(cleanNode)
  return out
}

/** Every asset_id used by image and attachment nodes, lower case, sorted, without duplicates. */
export function collectAssetIds(node: DocNode): string[] {
  const found = new Set<string>()
  const walk = (n: DocNode) => {
    if ((n.type === 'image' || n.type === 'attachment') && typeof n.attrs?.asset_id === 'string') {
      found.add(n.attrs.asset_id.toLowerCase())
    }
    n.content?.forEach(walk)
  }
  walk(node)
  return [...found].sort()
}

/**
 * Editor JSON (editor.getJSON()) to a catalog Document. Extension attributes that are not in the catalog
 * (link target/rel/class, ordered-list type, table colwidth/colspan/rowspan) are removed here; the converter
 * would reject them (A04_DOCUMENT_INVALID) and they carry no meaning for the stored document.
 */
export function toDocument(editorJson: DocNode): Document {
  const doc = cleanNode(editorJson)
  return { schema_version: 1, doc, asset_ids: collectAssetIds(doc) }
}

export interface Normalized {
  document: Document
  /** output_hash of convert(JSON to JSON): the same value as the server's content_hash (13.3). */
  hash: string
}

export function normalize(document: Document): Normalized {
  const result = convert({ source: 'JSON', target: 'JSON', document })
  if (!result.document || !result.output_hash) throw new ConverterError('A04_CONVERTER_FAILED', 'Normalization returned no document')
  return { document: result.document, hash: result.output_hash }
}

export function hashOf(document: Document): string | null {
  try {
    return normalize(document).hash
  } catch {
    return null
  }
}

export function toMarkdown(document: Document, profile: 'DEFAULT' | 'GITHUB_REPOSITORY_VIEW' = 'DEFAULT', asset_paths?: Record<string, string>): ConversionResult {
  return convert({ source: 'JSON', target: 'MARKDOWN', document, profile, asset_paths })
}

export function fromMarkdown(markdown: string): ConversionResult {
  return convert({ source: 'MARKDOWN', target: 'JSON', markdown })
}

export function toHtml(document: Document): ConversionResult {
  return convert({ source: 'JSON', target: 'HTML', document })
}

/** Warnings that need the user's approval (INFO is a lossless normalization). */
export function significantWarnings(warnings: readonly Warning[]): Warning[] {
  return warnings.filter((w) => w.severity !== 'INFO')
}

export function isEmptyDocument(document: Document): boolean {
  const content = document.doc.content ?? []
  if (content.length === 0) return true
  if (content.length > 1) return false
  const only = content[0]
  return only.type === 'paragraph' && (only.content?.length ?? 0) === 0
}

export interface OutlineItem {
  level: number
  text: string
  index: number
}

function textOf(node: DocNode): string {
  if (node.text) return node.text
  return (node.content ?? []).map(textOf).join('')
}

/** Headings in document order (right panel table of contents). */
export function outlineOf(document: Document): OutlineItem[] {
  const items: OutlineItem[] = []
  let index = 0
  for (const block of document.doc.content ?? []) {
    if (block.type === 'heading') {
      items.push({ level: Number(block.attrs?.level ?? 1), text: textOf(block).trim(), index })
    }
    index += 1
  }
  return items
}

/** Plain text of the whole document, for word counts. */
export function plainText(document: Document): string {
  const parts: string[] = []
  const walk = (n: DocNode) => {
    if (n.text) parts.push(n.text)
    else if (n.type === 'mathInline' || n.type === 'mathBlock') parts.push(String(n.attrs?.latex ?? ''))
    n.content?.forEach(walk)
    if (['paragraph', 'heading', 'codeBlock', 'listItem', 'taskItem', 'tableCell', 'tableHeader'].includes(n.type)) parts.push('\n')
  }
  walk(document.doc)
  return parts.join('')
}

export function countWords(text: string): { chars: number; words: number } {
  const trimmed = text.trim()
  if (trimmed === '') return { chars: 0, words: 0 }
  return { chars: trimmed.replace(/\s+/g, '').length, words: trimmed.split(/\s+/).length }
}

export function violationText(v: Violation): string {
  return `${v.path || '/'}: ${v.message}`
}

export function describeConverterError(err: unknown): string {
  if (err instanceof ConverterError) {
    if (err.code === 'A04_INPUT_TOO_LARGE') return '글이 너무 커서 저장할 수 없습니다. 내용을 나누어 주세요.'
    if (err.code === 'A04_DOCUMENT_INVALID') return '글 내용의 형식이 올바르지 않아 저장할 수 없습니다.'
    return '글을 변환하지 못했습니다.'
  }
  return '글을 변환하지 못했습니다.'
}
