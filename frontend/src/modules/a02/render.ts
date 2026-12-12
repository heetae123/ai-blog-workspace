// Preview post-processing (MODULE_CONTRACTS.md 16.7). The HTML itself comes only from the converter; KaTeX, Mermaid and
// lowlight then work on the resulting DOM. KaTeX and Mermaid are loaded on first use. A failure leaves the source text.
import { common, createLowlight } from 'lowlight'

export const KATEX_OPTIONS = { trust: false, strict: 'warn', maxExpand: 1000, throwOnError: false, output: 'htmlAndMathml' } as const

export const MERMAID_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  maxTextSize: 20_000,
  maxEdges: 500,
} as const

export const lowlight = createLowlight(common)

type KatexModule = typeof import('katex')
let katexPromise: Promise<KatexModule['default']> | null = null
function loadKatex(): Promise<KatexModule['default']> {
  katexPromise ??= (async () => {
    const mod = await import('katex')
    await import('katex/dist/katex.min.css')
    return mod.default
  })()
  katexPromise.catch(() => {
    katexPromise = null
  })
  return katexPromise
}

/** Renders LaTeX into `el`. Returns false (and leaves the element untouched) when KaTeX cannot load or rejects the input. */
export async function renderMathInto(el: HTMLElement, latex: string, display: boolean): Promise<boolean> {
  try {
    const katex = await loadKatex()
    const holder = document.createElement(display ? 'div' : 'span')
    katex.render(latex, holder, { ...KATEX_OPTIONS, displayMode: display })
    if (holder.querySelector('.katex-error')) return false
    el.replaceChildren(...Array.from(holder.childNodes))
    return true
  } catch {
    return false
  }
}

type MermaidApi = (typeof import('mermaid'))['default']
let mermaidPromise: Promise<MermaidApi> | null = null
function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid').then((mod) => {
    mod.default.initialize({ ...MERMAID_CONFIG })
    return mod.default
  })
  mermaidPromise.catch(() => {
    mermaidPromise = null
  })
  return mermaidPromise
}

let mermaidQueue: Promise<unknown> = Promise.resolve()
let mermaidCounter = 0

/**
 * Renders a diagram and returns a Blob URL of its SVG (shown through <img>: scripts, links and events do not run).
 * Null when Mermaid cannot load or the diagram does not render. The caller revokes the URL.
 */
export function renderMermaidUrl(code: string): Promise<string | null> {
  const job = mermaidQueue.then(async () => {
    const id = `aibw-mermaid-${(mermaidCounter += 1)}`
    try {
      const mermaid = await loadMermaid()
      const { svg } = await mermaid.render(id, code)
      return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
    } catch {
      return null
    } finally {
      document.getElementById(id)?.remove()
      document.getElementById(`d${id}`)?.remove()
    }
  })
  mermaidQueue = job.catch(() => undefined)
  return job
}

interface HastNode {
  type: string
  value?: string
  tagName?: string
  properties?: { className?: string[] }
  children?: HastNode[]
}

function appendHast(parent: Node, node: HastNode): void {
  if (node.type === 'text') {
    parent.appendChild(document.createTextNode(node.value ?? ''))
  } else if (node.type === 'element') {
    const el = document.createElement('span')
    const cls = node.properties?.className
    if (cls && cls.length > 0) el.className = cls.join(' ')
    node.children?.forEach((c) => appendHast(el, c))
    parent.appendChild(el)
  } else {
    node.children?.forEach((c) => appendHast(parent, c))
  }
}

/** lowlight result as DOM nodes (created with DOM APIs, no markup strings). False when the language is unknown. */
export function highlightInto(codeEl: HTMLElement, language: string): boolean {
  if (!lowlight.registered(language)) return false
  try {
    const tree = lowlight.highlight(language, codeEl.textContent ?? '') as unknown as HastNode
    const frag = document.createDocumentFragment()
    appendHast(frag, tree)
    codeEl.replaceChildren(frag)
    codeEl.classList.add('hljs')
    return true
  } catch {
    return false
  }
}

export interface EnhanceResult {
  mermaidUrls: string[]
}

/** Replaces placeholders of the converter's HTML. `isCurrent` lets a newer render cancel this one. */
export async function enhancePreview(root: HTMLElement, isCurrent: () => boolean = () => true): Promise<EnhanceResult> {
  const mermaidUrls: string[] = []
  root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]').forEach((code) => {
    const match = /(?:^|\s)language-([A-Za-z0-9_+#.-]+)/.exec(code.className)
    if (match) highlightInto(code, match[1].toLowerCase())
  })
  const maths = Array.from(root.querySelectorAll<HTMLElement>('.aibw-math, .aibw-math-block'))
  for (const el of maths) {
    if (!isCurrent()) return { mermaidUrls }
    const latex = el.getAttribute('data-latex')
    if (latex) await renderMathInto(el, latex, el.classList.contains('aibw-math-block'))
  }
  const diagrams = Array.from(root.querySelectorAll<HTMLElement>('pre.aibw-mermaid'))
  for (const pre of diagrams) {
    if (!isCurrent()) return { mermaidUrls }
    const code = pre.textContent ?? ''
    const url = await renderMermaidUrl(code)
    if (!url) continue
    if (!isCurrent()) {
      URL.revokeObjectURL(url)
      return { mermaidUrls }
    }
    mermaidUrls.push(url)
    const img = document.createElement('img')
    img.className = 'aibw-mermaid-img'
    img.alt = '다이어그램'
    img.src = url
    pre.replaceChildren(img)
  }
  return { mermaidUrls }
}
