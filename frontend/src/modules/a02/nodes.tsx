// Custom nodes of the catalog (MODULE_CONTRACTS.md 9.1, 16.2): image, attachment, callout, math inline/block, mermaid and the
// read-only unsupportedBlock. Attribute names are exactly the catalog's (snake_case for the ones A02 introduces).
import { Node } from '@tiptap/core'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import { assetUrl } from './api'
import { renderMathInto, renderMermaidUrl } from './render'

export const CALLOUT_KINDS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const
export type CalloutKind = (typeof CALLOUT_KINDS)[number]
export const CALLOUT_LABEL: Record<CalloutKind, string> = { NOTE: '참고', TIP: '팁', IMPORTANT: '중요', WARNING: '경고', CAUTION: '주의' }

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

// ---- image ----

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function ImageView({ node, selected, updateAttributes }: NodeViewProps) {
  const [broken, setBroken] = useState(false)
  const assetId = node.attrs.asset_id as string | null
  const src = assetId ? assetUrl(assetId) : (node.attrs.src as string | null)
  // oxlint-disable-next-line react/set-state-in-effect -- resets the broken-image flag when the image source changes; there is no event to derive it from
  useEffect(() => setBroken(false), [src])
  return (
    <NodeViewWrapper className={`a02-image${selected ? ' is-selected' : ''}`} data-drag-handle>
      {broken || !src ? (
        <div className="a02-image-missing" role="img" aria-label="이미지를 찾을 수 없음">
          자산을 찾을 수 없음
        </div>
      ) : (
        <img src={src} alt={String(node.attrs.alt ?? '')} title={(node.attrs.title as string | null) ?? undefined} onError={() => setBroken(true)} loading="lazy" />
      )}
      {selected && (
        <label className="a02-node-field">
          <span>대체 텍스트</span>
          <input type="text" value={String(node.attrs.alt ?? '')} onChange={(e) => updateAttributes({ alt: e.target.value })} />
        </label>
      )}
    </NodeViewWrapper>
  )
}

export const ImageNode = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      asset_id: { default: null },
      src: { default: null },
      alt: { default: '' },
      title: { default: null },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'img[data-asset-id]',
        getAttrs: (el) => {
          const node = el as HTMLElement
          return { asset_id: node.getAttribute('data-asset-id'), src: null, alt: node.getAttribute('alt') ?? '', title: node.getAttribute('title') }
        },
      },
      {
        tag: 'img[src]',
        getAttrs: (el) => {
          const node = el as HTMLElement
          const src = node.getAttribute('src') ?? ''
          // Only http(s) sources are kept; data: images are uploaded first (handled in the upload plugin).
          if (!/^https?:\/\//i.test(src)) return false
          return { asset_id: null, src, alt: node.getAttribute('alt') ?? '', title: node.getAttribute('title') }
        },
      },
    ]
  },
  renderHTML({ node }) {
    const { asset_id, src, alt, title } = node.attrs as { asset_id: string | null; src: string | null; alt: string; title: string | null }
    const attrs: Record<string, string> = { alt: alt ?? '' }
    if (title) attrs.title = title
    if (asset_id) {
      attrs['data-asset-id'] = asset_id
      attrs.src = assetUrl(asset_id)
    } else if (src) attrs.src = src
    return ['img', attrs]
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView)
  },
})

// ---- attachment ----

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function AttachmentView({ node, selected }: NodeViewProps) {
  const assetId = String(node.attrs.asset_id ?? '')
  return (
    <NodeViewWrapper className={`a02-attachment${selected ? ' is-selected' : ''}`} data-drag-handle>
      <span className="a02-attachment-icon" aria-hidden="true">
        📎
      </span>
      <a href={assetUrl(assetId)} download onClick={(e) => e.preventDefault()}>
        {String(node.attrs.name ?? '')}
      </a>
      <span className="a02-attachment-hint">첨부 파일</span>
    </NodeViewWrapper>
  )
}

export const AttachmentNode = Node.create({
  name: 'attachment',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { asset_id: { default: null }, name: { default: '' } }
  },
  parseHTML() {
    return [
      {
        tag: 'a.aibw-attachment',
        getAttrs: (el) => {
          const node = el as HTMLElement
          const id = UUID.exec(node.getAttribute('href') ?? '')?.[0]
          return id ? { asset_id: id.toLowerCase(), name: (node.textContent ?? '').slice(0, 255) || id } : false
        },
      },
    ]
  },
  renderHTML({ node }) {
    const id = String(node.attrs.asset_id ?? '')
    return ['a', { class: 'aibw-attachment', href: assetUrl(id) }, String(node.attrs.name ?? '')]
  },
  addNodeView() {
    return ReactNodeViewRenderer(AttachmentView)
  },
})

// ---- callout ----

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const kind = (node.attrs.kind as CalloutKind) ?? 'NOTE'
  return (
    <NodeViewWrapper className={`a02-callout a02-callout-${kind.toLowerCase()}`} data-kind={kind}>
      <div className="a02-callout-head" contentEditable={false}>
        <select aria-label="강조 설명 종류" value={kind} disabled={!editor.isEditable} onChange={(e) => updateAttributes({ kind: e.target.value })}>
          {CALLOUT_KINDS.map((k) => (
            <option key={k} value={k}>
              {CALLOUT_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <NodeViewContent className="a02-callout-body" />
    </NodeViewWrapper>
  )
}

export const CalloutNode = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'NOTE',
        parseHTML: (el) => {
          const kind = (/aibw-callout-([a-z]+)/.exec(el.className)?.[1] ?? '').toUpperCase()
          return (CALLOUT_KINDS as readonly string[]).includes(kind) ? kind : 'NOTE'
        },
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div.aibw-callout' }]
  },
  renderHTML({ node }) {
    const kind = String(node.attrs.kind ?? 'NOTE')
    return ['div', { class: `aibw-callout aibw-callout-${kind.toLowerCase()}` }, 0]
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView)
  },
})

// ---- math ----

function useRendered(render: (el: HTMLElement) => Promise<boolean>, deps: unknown[]) {
  const ref = useRef<HTMLElement | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    const el = ref.current
    if (!el) return undefined
    void render(el).then((ok) => {
      if (!cancelled) setFailed(!ok)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { ref, failed }
}

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function MathInlineView({ node, selected, updateAttributes, deleteNode, editor }: NodeViewProps) {
  const latex = String(node.attrs.latex ?? '')
  const { ref, failed } = useRendered((el) => renderMathInto(el, latex, false), [latex])
  const editable = editor.isEditable
  return (
    <NodeViewWrapper as="span" className={`a02-math-inline${selected ? ' is-selected' : ''}`}>
      <span ref={ref} className="a02-math-render" aria-label={`수식 ${latex}`}>
        {latex}
      </span>
      {failed && <span className="a02-math-failed">{latex}</span>}
      {selected && editable && (
        <input
          className="a02-math-input"
          aria-label="수식(LaTeX)"
          value={latex}
          maxLength={4000}
          onChange={(e) => updateAttributes({ latex: e.target.value })}
          onBlur={(e) => {
            if (e.target.value.trim() === '') deleteNode()
          }}
        />
      )}
    </NodeViewWrapper>
  )
}

export const MathInlineNode = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { latex: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'span.aibw-math[data-latex]', getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute('data-latex') ?? '' }) }]
  },
  renderHTML({ node }) {
    return ['span', { class: 'aibw-math', 'data-latex': String(node.attrs.latex ?? '') }, String(node.attrs.latex ?? '')]
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathInlineView)
  },
})

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function SourceBlock(props: { label: string; value: string; max: number; editable: boolean; onChange: (v: string) => void; onEmpty: () => void; children: React.ReactNode }) {
  return (
    <>
      <label className="a02-node-field a02-source-field">
        <span>{props.label}</span>
        <textarea
          value={props.value}
          maxLength={props.max}
          rows={Math.min(10, Math.max(2, props.value.split('\n').length))}
          spellCheck={false}
          readOnly={!props.editable}
          onChange={(e) => props.onChange(e.target.value)}
          onBlur={(e) => {
            if (props.editable && e.target.value.trim() === '') props.onEmpty()
          }}
        />
      </label>
      {props.children}
    </>
  )
}

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function MathBlockView({ node, selected, updateAttributes, deleteNode, editor }: NodeViewProps) {
  const latex = String(node.attrs.latex ?? '')
  const { ref, failed } = useRendered((el) => renderMathInto(el, latex, true), [latex])
  return (
    <NodeViewWrapper className={`a02-math-block${selected ? ' is-selected' : ''}`} data-drag-handle>
      <SourceBlock label="수식(LaTeX)" value={latex} max={20000} editable={editor.isEditable} onChange={(v) => updateAttributes({ latex: v })} onEmpty={deleteNode}>
        <div ref={ref as React.RefObject<HTMLDivElement>} className="a02-math-render" aria-label="수식 미리보기">
          {latex}
        </div>
        {failed && <p className="a02-render-failed">수식을 그리지 못해 원문을 보여 줍니다.</p>}
      </SourceBlock>
    </NodeViewWrapper>
  )
}

export const MathBlockNode = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { latex: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'div.aibw-math-block[data-latex]', getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute('data-latex') ?? '' }) }]
  },
  renderHTML({ node }) {
    return ['div', { class: 'aibw-math-block', 'data-latex': String(node.attrs.latex ?? '') }, String(node.attrs.latex ?? '')]
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathBlockView)
  },
})

// ---- mermaid ----

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function MermaidView({ node, selected, updateAttributes, deleteNode, editor }: NodeViewProps) {
  const code = String(node.attrs.code ?? '')
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    let made: string | null = null
    const timer = setTimeout(() => {
      void renderMermaidUrl(code).then((u) => {
        if (cancelled) {
          if (u) URL.revokeObjectURL(u)
          return
        }
        made = u
        setUrl(u)
        setFailed(u === null)
      })
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
      if (made) URL.revokeObjectURL(made)
    }
  }, [code])
  return (
    <NodeViewWrapper className={`a02-mermaid${selected ? ' is-selected' : ''}`} data-drag-handle>
      <SourceBlock label="Mermaid 도식 코드" value={code} max={20000} editable={editor.isEditable} onChange={(v) => updateAttributes({ code: v })} onEmpty={deleteNode}>
        {url && !failed ? <img className="a02-mermaid-img" src={url} alt="Mermaid 도식 미리보기" /> : null}
        {failed && <p className="a02-render-failed">도식을 그리지 못해 원문을 보여 줍니다.</p>}
      </SourceBlock>
    </NodeViewWrapper>
  )
}

export const MermaidNode = Node.create({
  name: 'mermaid',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { code: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'pre.aibw-mermaid', getAttrs: (el) => ({ code: (el as HTMLElement).textContent ?? '' }), preserveWhitespace: 'full' }]
  },
  renderHTML({ node }) {
    return ['pre', { class: 'aibw-mermaid' }, String(node.attrs.code ?? '')]
  },
  addNodeView() {
    return ReactNodeViewRenderer(MermaidView)
  },
})

// ---- unsupportedBlock (read only) ----

// oxlint-disable-next-line react/only-export-components -- TipTap node definitions and label constants live next to the views they render; fast refresh only, no behaviour impact
function UnsupportedView({ node }: NodeViewProps) {
  return (
    <NodeViewWrapper className="a02-unsupported" contentEditable={false}>
      <p className="a02-unsupported-note">지원하지 않는 블록입니다. 원문을 그대로 보존하며 편집기에서는 고칠 수 없습니다.</p>
      <pre>{String(node.attrs.raw ?? '')}</pre>
    </NodeViewWrapper>
  )
}

export const UnsupportedBlockNode = Node.create({
  name: 'unsupportedBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { format: { default: 'markdown' }, raw: { default: '' }, reason: { default: 'A04_RAW_HTML_PRESERVED' } }
  },
  parseHTML() {
    return [{ tag: 'pre.aibw-unsupported', getAttrs: (el) => ({ format: 'markdown', raw: (el as HTMLElement).textContent ?? '', reason: 'A04_RAW_HTML_PRESERVED' }), preserveWhitespace: 'full' }]
  },
  renderHTML({ node }) {
    return ['pre', { class: 'aibw-unsupported' }, String(node.attrs.raw ?? '')]
  },
  addNodeView() {
    return ReactNodeViewRenderer(UnsupportedView)
  },
})
