import { useEffect, useMemo, useRef, useState } from 'react'
import { convert, fromMarkdown, toHtml, toMarkdown, significantWarnings, type Document, type DocNode, type Warning } from './model'
import { warningText, warningWhere } from './labels'
import { enhancePreview } from './render'

export type PreviewSource = { kind: 'doc'; doc: Document } | { kind: 'markdown'; text: string }

interface Built {
  html: string | null
  error: string | null
  warnings: Warning[]
  externalImages: boolean
}

function hasExternalImage(node: DocNode): boolean {
  if (node.type === 'image' && typeof node.attrs?.src === 'string' && /^https?:/i.test(node.attrs.src)) return true
  return (node.content ?? []).some(hasExternalImage)
}

export function buildPreview(source: PreviewSource): Built {
  try {
    let doc: Document | undefined
    let html: string | undefined
    if (source.kind === 'doc') {
      doc = source.doc
      html = toHtml(doc).content
    } else {
      html = convert({ source: 'MARKDOWN', target: 'HTML', markdown: source.text }).content
      doc = fromMarkdown(source.text).document
    }
    let warnings: Warning[] = []
    if (doc) {
      const paths = Object.fromEntries(doc.asset_ids.map((id) => [id, `assets/${id}`]))
      warnings = significantWarnings(toMarkdown(doc, 'GITHUB_REPOSITORY_VIEW', paths).warnings)
    }
    return { html: html ?? '', error: null, warnings, externalImages: doc ? hasExternalImage(doc.doc) : false }
  } catch {
    return { html: null, error: '미리보기를 만들 수 없습니다. 내용이 너무 크거나 형식이 올바르지 않습니다.', warnings: [], externalImages: false }
  }
}

/** Read-only preview: converter HTML only (innerHTML), then KaTeX, Mermaid and lowlight work on the DOM (16.7). */
export function PreviewPane({ source, debounceMs = 300 }: { source: PreviewSource; debounceMs?: number }) {
  const [built, setBuilt] = useState<Built>(() => buildPreview(source))
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return undefined
    }
    const t = setTimeout(() => setBuilt(buildPreview(source)), debounceMs)
    return () => clearTimeout(t)
  }, [source, debounceMs])

  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = bodyRef.current
    if (!root || built.html === null) return undefined
    let current = true
    root.innerHTML = built.html
    let urls: string[] = []
    void enhancePreview(root, () => current).then((r) => {
      urls = r.mermaidUrls
      if (!current) urls.forEach((u) => URL.revokeObjectURL(u))
    })
    return () => {
      current = false
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [built])

  const warnings = useMemo(() => built.warnings, [built])
  return (
    <div className="a02-preview">
      {built.externalImages && (
        <p className="banner banner-info text" role="status">
          이미지를 표시하면 그 서버에 접속 기록이 남습니다. (외부 주소의 이미지가 있습니다.)
        </p>
      )}
      {built.error ? (
        <p className="state state-error text" role="alert">
          {built.error}
        </p>
      ) : (
        <div ref={bodyRef} className="a02-preview-body" data-testid="a02-preview-body" />
      )}
      <section className="a02-github-compat" aria-label="GitHub 보기 호환 경고">
        <h3 className="a02-side-title">GitHub에서 보면</h3>
        {warnings.length === 0 ? (
          <p className="text hint">GitHub 저장소 보기에서 달라지는 부분이 없습니다.</p>
        ) : (
          <ul className="a02-warning-list">
            {warnings.map((w, i) => (
              <li key={`${w.code}-${i}`}>
                {warningText(w)} <span className="a02-warning-where">({warningWhere(w)})</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text hint">실제 발행 모양은 발행 화면의 미리보기에서 확인합니다.</p>
      </section>
    </div>
  )
}
