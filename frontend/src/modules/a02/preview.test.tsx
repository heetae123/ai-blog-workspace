import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PreviewPane } from './PreviewPane'
import type { Document } from './model'

vi.mock('katex', () => ({ default: { render: () => { throw new Error('katex down') } } }))
vi.mock('mermaid', () => ({ default: { initialize: () => undefined, render: async () => { throw new Error('mermaid down') } } }))

const doc = (content: unknown[]): Document => ({ schema_version: 1, asset_ids: [], doc: { type: 'doc', content } as never })

describe('A02-R05 preview', () => {
  it('A02-R05 script text and event-handler-looking text are shown as text, never as elements; only the converter HTML is inserted', async () => {
    render(
      <PreviewPane
        source={{
          kind: 'doc',
          doc: doc([
            { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script><img src=x onerror=alert(1)>' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '링크', marks: [{ type: 'link', attrs: { href: 'https://ok.example' } }] }] },
          ]),
        }}
      />,
    )
    const body = await screen.findByTestId('a02-preview-body')
    expect(body.querySelector('script')).toBeNull()
    expect(body.querySelector('img')).toBeNull()
    expect(body.innerHTML).not.toMatch(/<script|<img|javascript:/i)
    expect(body.querySelector('[onerror],[onclick],[style]')).toBeNull()
    expect(body.textContent).toContain('<script>alert(1)</script>')
    expect(body.querySelector('a')?.getAttribute('rel')).toContain('noopener')
  })

  it('A02-R05 KaTeX and Mermaid failures leave the raw source text', async () => {
    render(<PreviewPane source={{ kind: 'doc', doc: doc([{ type: 'mathBlock', attrs: { latex: 'x^2 + y' } }, { type: 'mermaid', attrs: { code: 'graph TD\n A-->B' } }]) }} />)
    const body = await screen.findByTestId('a02-preview-body')
    await waitFor(() => expect(body.textContent).toContain('x^2 + y'))
    await new Promise((r) => setTimeout(r, 50))
    expect(body.querySelector('.aibw-mermaid')?.textContent).toContain('A-->B')
    expect(body.querySelector('.aibw-mermaid img')).toBeNull()
    expect(body.querySelector('.aibw-math-block')?.textContent).toBe('x^2 + y')
  })

  it('A02-R05 external images get the access-log notice; GitHub compatibility warnings are listed', async () => {
    render(
      <PreviewPane
        source={{
          kind: 'doc',
          doc: doc([
            { type: 'image', attrs: { src: 'https://img.example/a.png', alt: '외부' } },
            { type: 'paragraph', content: [{ type: 'text', text: '밑줄', marks: [{ type: 'underline' }] }] },
          ]),
        }}
      />,
    )
    expect(await screen.findByText(/접속 기록이 남습니다/)).toBeInTheDocument()
    expect(screen.getByText(/밑줄은 Markdown에 없어/)).toBeInTheDocument()
  })

  it('A02-R05 Markdown source previews through MARKDOWN to HTML', async () => {
    render(<PreviewPane source={{ kind: 'markdown', text: '# 제목\n\n본문' }} />)
    const body = await screen.findByTestId('a02-preview-body')
    expect(body.querySelector('h1')?.textContent).toBe('제목')
  })
})
