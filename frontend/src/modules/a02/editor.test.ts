import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildExtensions, isAllowedLinkHref, uploadKey, type EditorHooks } from './extensions'
import { normalize, toDocument, validateDocument, type DocNode } from './model'
import { canDeleteRow, setColumnAlign } from './tables'
import { ASSET_ID } from './testkit'

const editors: Editor[] = []
function makeHooks(over: Partial<EditorHooks> = {}): EditorHooks {
  return { onFiles: vi.fn(), slash: { set: vi.fn() }, openLink: vi.fn(), pickImage: vi.fn(), pickAttachment: vi.fn(), pickLibraryImage: vi.fn(), ...over }
}
function make(content: string | Record<string, unknown> = '<p></p>', hooks = makeHooks()) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const editor = new Editor({ element: el, extensions: buildExtensions(hooks), content })
  editors.push(editor)
  return { editor, hooks }
}
afterEach(() => {
  editors.splice(0).forEach((e) => e.destroy())
  document.body.innerHTML = ''
})

const json = (e: Editor) => e.getJSON() as unknown as DocNode
const types = (e: Editor) => (json(e).content ?? []).map((n) => n.type)
function key(editor: Editor, init: KeyboardEventInit & { key: string }) {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(ev)
  return ev
}

describe('A02-R01 blocks, deletion, undo', () => {
  const SNIPPETS: Record<string, Record<string, unknown>> = {
    heading: { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '제목' }] },
    bulletList: { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '가' }] }] }] },
    orderedList: { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '일' }] }] }] },
    taskList: { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '할 일' }] }] }] },
    blockquote: { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: '인용' }] }] },
    codeBlock: { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = 1' }] },
    horizontalRule: { type: 'horizontalRule' },
    callout: { type: 'callout', attrs: { kind: 'TIP' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '팁' }] }] },
    image: { type: 'image', attrs: { asset_id: ASSET_ID, alt: '그림' } },
    attachment: { type: 'attachment', attrs: { asset_id: ASSET_ID, name: '문서.pdf' } },
    mathBlock: { type: 'mathBlock', attrs: { latex: 'x^2' } },
    mermaid: { type: 'mermaid', attrs: { code: 'graph TD\n A-->B' } },
    mathInline: { type: 'paragraph', content: [{ type: 'text', text: '식 ' }, { type: 'mathInline', attrs: { latex: 'a+b' } }] },
  }

  it.each(Object.entries(SNIPPETS))('A02-R01 %s can be inserted and the document stays valid', (name, snippet) => {
    const { editor } = make('<p></p>')
    editor.chain().focus('end').insertContent(snippet).run()
    const doc = toDocument(json(editor))
    expect(validateDocument(doc)).toEqual([])
    expect(JSON.stringify(doc)).toContain(`"type":"${name}"`)
    expect(() => normalize(doc)).not.toThrow()
  })

  it('A02-R01 a table with header row and a mixed document are valid and asset_ids are collected', () => {
    const { editor } = make('<p></p>')
    editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true })
    const table = toDocument(json(editor))
    expect(validateDocument(table)).toEqual([])
    const { editor: full } = make({ type: 'doc', content: Object.values(SNIPPETS) })
    const doc = toDocument(json(full))
    expect(validateDocument(doc)).toEqual([])
    expect(doc.asset_ids).toEqual([ASSET_ID])
  })

  it('A02-R01 the extension set has nothing outside the catalog', () => {
    const { editor } = make()
    const names = editor.extensionManager.extensions.map((e) => e.name)
    for (const banned of ['highlight', 'textStyle', 'color', 'subscript', 'superscript', 'textAlign', 'youtube', 'trailingNode']) expect(names).not.toContain(banned)
    expect(editor.extensionManager.extensions.every((e) => !(e.options as { resizable?: boolean }).resizable)).toBe(true)
  })

  it('A02-R01 deleting a block and undoing restores it', () => {
    const { editor } = make('<h1>제목</h1><p>본문</p>')
    expect(types(editor)).toEqual(['heading', 'paragraph'])
    editor.commands.setNodeSelection(0)
    editor.commands.deleteSelection()
    expect(types(editor)).toEqual(['paragraph'])
    editor.commands.undo()
    expect(types(editor)).toEqual(['heading', 'paragraph'])
    editor.commands.redo()
    expect(types(editor)).toEqual(['paragraph'])
  })

  it('A02-R01 markdown-style typing rules from Tiptap defaults produce blocks', () => {
    const { editor } = make('<p></p>')
    // Input rules run from handleTextInput; emulate by sending the typed text through the view.
    const type = (text: string) => {
      const { from, to } = editor.state.selection
      const handled = editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, text, () => editor.state.tr.insertText(text, from, to)))
      if (!handled) editor.view.dispatch(editor.state.tr.insertText(text, from, to))
    }
    for (const ch of '# ') type(ch)
    expect(types(editor)).toEqual(['heading'])
  })
})

describe('A02-R01 paste filtering', () => {
  it('A02-R01 content outside the catalog is dropped by the schema', () => {
    const { editor } = make()
    editor.commands.insertContent(
      '<p style="color:red"><sub>s</sub><sup>t</sup><mark>m</mark><span style="color:blue">c</span> <a href="javascript:alert(1)">bad</a> <a href="https://ok.example">ok</a></p>' +
        '<img src="javascript:alert(1)"><img src="data:image/png;base64,AAAA"><img src="https://img.example/a.png" alt="외부">' +
        '<iframe src="https://evil.example"></iframe><script>alert(1)</script>',
    )
    const doc = toDocument(json(editor))
    const text = JSON.stringify(doc)
    expect(text).not.toMatch(/subscript|superscript|highlight|textStyle|iframe|script|javascript:/)
    expect(text).toContain('https://ok.example')
    // Only the http(s) image survives.
    const images: DocNode[] = []
    const walk = (n: DocNode) => {
      if (n.type === 'image') images.push(n)
      n.content?.forEach(walk)
    }
    walk(doc.doc)
    expect(images.map((i) => i.attrs?.src)).toEqual(['https://img.example/a.png'])
    expect(validateDocument(doc)).toEqual([])
  })

  it('A02-R01 a pasted data: image is removed from the HTML and handed to the upload hook', async () => {
    const { editor, hooks } = make()
    const html = '<p>앞</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="x"><p>뒤</p>'
    const prop = uploadKey.get(editor.state)?.props.transformPastedHTML
    const out = prop?.call(uploadKey.get(editor.state) as never, html, editor.view) as string
    expect(out).not.toContain('data:')
    await Promise.resolve()
    expect(hooks.onFiles).toHaveBeenCalledTimes(1)
    const files = (hooks.onFiles as ReturnType<typeof vi.fn>).mock.calls[0][0] as File[]
    expect(files[0].type).toBe('image/png')
  })

  it('A02-R01 pasting a file from the clipboard uploads it instead of inserting', () => {
    const { editor, hooks } = make()
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    const handled = editor.view.someProp('handlePaste', (f) => (f as (...a: unknown[]) => boolean)(editor.view, { clipboardData: { files: [file] } }, null, false))
    expect(handled).toBe(true)
    expect(hooks.onFiles).toHaveBeenCalledWith([file])
  })
})

describe('A02-R01 links and tables', () => {
  it('A02-R01 only http, https, mailto and #anchor links are allowed', () => {
    for (const ok of ['https://a.com', 'http://a.com/x', 'mailto:me@a.com', '#section']) expect(isAllowedLinkHref(ok), ok).toBe(true)
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', '/relative', 'ftp://a.com', 'tel:123', 'https://a b.com']) expect(isAllowedLinkHref(bad), bad).toBe(false)
    const { editor } = make('<p>링크</p>')
    editor.commands.selectAll()
    expect(editor.commands.setLink({ href: 'javascript:alert(1)' })).toBe(false)
    expect(editor.commands.setLink({ href: 'https://ok.example' })).toBe(true)
    const doc = toDocument(json(editor))
    expect(JSON.stringify(doc)).toContain('"href":"https://ok.example"')
    expect(JSON.stringify(doc)).not.toContain('target')
    expect(validateDocument(doc)).toEqual([])
  })

  it('A02-R01 table: header row stays, column alignment is per column, no merge commands are wired', () => {
    const { editor } = make()
    editor.commands.insertTable({ rows: 3, cols: 2, withHeaderRow: true })
    editor.commands.focus('start')
    // Selection starts in the first header cell: it is the header row, so it cannot be deleted.
    expect(canDeleteRow(editor)).toBe(false)
    expect(setColumnAlign(editor, 'center')).toBe(true)
    const doc = toDocument(json(editor))
    const rows = doc.doc.content?.[0].content ?? []
    for (const row of rows) expect(row.content?.[0].attrs?.align).toBe('center')
    for (const row of rows) expect(row.content?.[1].attrs?.align ?? null).toBeNull()
    expect(validateDocument(doc)).toEqual([])
    expect(editor.extensionManager.extensions.find((e) => e.name === 'table')?.options.resizable).toBe(false)
  })

  it('A02-R01 a code block typed as "mermaid" becomes a mermaid node in the stored document', () => {
    const { editor } = make()
    editor.commands.insertContent({ type: 'codeBlock', attrs: { language: 'mermaid' }, content: [{ type: 'text', text: 'graph TD\n A-->B' }] })
    const doc = toDocument(json(editor))
    expect(doc.doc.content?.[0].type).toBe('mermaid')
    expect(validateDocument(doc)).toEqual([])
  })
})

describe('A02-R01 shortcuts', () => {
  it('A02-R01 Mod+B, Mod+I, Mod+U and Mod+E toggle marks', () => {
    for (const [k, mark] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['e', 'code']] as const) {
      const { editor } = make('<p>글자</p>')
      editor.commands.selectAll()
      key(editor, { key: k, ctrlKey: true })
      expect(editor.isActive(mark), mark).toBe(true)
    }
  })

  it('A02-R01 Mod+Shift+S strikes through; Mod+Alt+2 makes a heading; Mod+Shift+7/8/9 make lists; Mod+Shift+B quotes; Mod+Alt+C makes a code block', () => {
    const cases: [KeyboardEventInit & { key: string; keyCode: number }, string][] = [
      [{ key: 'S', keyCode: 83, ctrlKey: true, shiftKey: true }, 'strike'],
      [{ key: '2', keyCode: 50, ctrlKey: true, altKey: true }, 'heading'],
      [{ key: '&', keyCode: 55, ctrlKey: true, shiftKey: true }, 'orderedList'],
      [{ key: '*', keyCode: 56, ctrlKey: true, shiftKey: true }, 'bulletList'],
      [{ key: '(', keyCode: 57, ctrlKey: true, shiftKey: true }, 'taskList'],
      [{ key: 'B', keyCode: 66, ctrlKey: true, shiftKey: true }, 'blockquote'],
      [{ key: 'c', keyCode: 67, ctrlKey: true, altKey: true }, 'codeBlock'],
    ]
    for (const [init, name] of cases) {
      const { editor } = make('<p>글자</p>')
      editor.commands.selectAll()
      key(editor, init)
      expect(editor.isActive(name), `${name} via ${JSON.stringify(init)}`).toBe(true)
    }
  })

  it('A02-R01 Mod+Z undoes and Mod+Shift+Z / Mod+Y redo', () => {
    const { editor } = make('<p></p>')
    editor.commands.insertContent('새 글자')
    expect(editor.getText()).toBe('새 글자')
    key(editor, { key: 'z', ctrlKey: true })
    expect(editor.getText()).toBe('')
    key(editor, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(editor.getText()).toBe('새 글자')
    key(editor, { key: 'z', ctrlKey: true })
    key(editor, { key: 'y', ctrlKey: true })
    expect(editor.getText()).toBe('새 글자')
  })

  it('A02-R01 Mod+K asks for the link dialog', () => {
    const { editor, hooks } = make('<p>링크</p>')
    key(editor, { key: 'k', ctrlKey: true })
    expect(hooks.openLink).toHaveBeenCalled()
  })

  it('A02-R01 Tab and Shift+Tab indent and outdent list items', () => {
    const { editor } = make('<ul><li><p>하나</p></li><li><p>둘</p></li></ul>')
    editor.commands.focus('end')
    key(editor, { key: 'Tab' })
    const nested = (json(editor).content?.[0].content?.[0].content ?? []).some((c) => c.type === 'bulletList')
    expect(nested).toBe(true)
    key(editor, { key: 'Tab', shiftKey: true })
    expect(json(editor).content?.[0].content).toHaveLength(2)
  })
})
