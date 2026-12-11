import type { components } from '../../shared/api/schema'

export type Document = components['schemas']['Document']

interface N {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  content?: N[]
}

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'codeBlock', 'listItem', 'taskItem', 'blockquote', 'callout', 'tableRow', 'mathBlock', 'mermaid', 'horizontalRule', 'unsupportedBlock', 'image', 'attachment'])

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function walk(node: N, out: string[]): void {
  switch (node.type) {
    case 'text':
      out.push(node.text ?? '')
      return
    case 'hardBreak':
      out.push('\n')
      return
    case 'horizontalRule':
      out.push('――――\n')
      return
    case 'image':
      out.push(`[이미지${str(node.attrs?.alt) ? `: ${str(node.attrs?.alt)}` : ''}]\n`)
      return
    case 'attachment':
      out.push(`[첨부 파일${str(node.attrs?.name) ? `: ${str(node.attrs?.name)}` : ''}]\n`)
      return
    case 'mathInline':
    case 'mathBlock':
      out.push(str(node.attrs?.latex))
      break
    case 'mermaid':
      out.push(str(node.attrs?.code))
      break
    case 'unsupportedBlock':
      out.push(str(node.attrs?.raw))
      break
    case 'listItem':
    case 'taskItem':
      out.push('• ')
      break
    default:
      break
  }
  for (const child of node.content ?? []) walk(child, out)
  if (node.type && BLOCK_TYPES.has(node.type) && node.type !== 'horizontalRule') out.push('\n')
}

/** Read-only plain-text preview of a Document (the editor is A02's; this only needs to show what is in a version or a remote file). */
export function documentToText(doc: Document | undefined | null): string {
  if (!doc) return ''
  const out: string[] = []
  walk(doc.doc as unknown as N, out)
  return out.join('').replace(/\n{3,}/g, '\n\n').trim()
}
