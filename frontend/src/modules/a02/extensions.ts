// The Tiptap extension set: exactly the catalog of MODULE_CONTRACTS.md 9.1 and nothing else (16.2).
// No colour, highlight, sub/superscript, text alignment, table merge, YouTube; injectCSS is turned off (CSP, module CSS).
import { Extension, type AnyExtension } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import { AttachmentNode, CalloutNode, ImageNode, MathBlockNode, MathInlineNode, MermaidNode, UnsupportedBlockNode } from './nodes'
import { lowlight } from './render'
import { createSlashExtension, type SlashBridge } from './slash'

const LINK_RE = /^(https?:\/\/\S+|mailto:\S+|#\S*)$/i

/** Link targets that may be stored: http:, https:, mailto: and in-document #anchors (9.1). */
export function isAllowedLinkHref(href: string): boolean {
  return href.length <= 4096 && LINK_RE.test(href.trim())
}

export interface EditorHooks {
  /** Files dropped, pasted or picked. `pos` is where they were dropped (selection when omitted). */
  onFiles: (files: File[], pos?: number) => void
  slash: SlashBridge
  openLink: () => void
  pickImage: () => void
  pickAttachment: () => void
  pickLibraryImage: () => void
  placeholder?: string
}

// ---- table column alignment (own attribute `align`, 9.1) ----

const alignAttribute = {
  align: {
    default: null,
    parseHTML: (el: HTMLElement) => /aibw-align-(left|center|right)/.exec(el.className)?.[1] ?? null,
    renderHTML: (attrs: Record<string, unknown>) => (attrs.align ? { class: `aibw-align-${String(attrs.align)}` } : {}),
  },
}

const AlignedTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...alignAttribute }
  },
})
const AlignedTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...alignAttribute }
  },
})

// ---- upload placeholders: decorations only, never document nodes (16.8) ----

export const uploadKey = new PluginKey<DecorationSet>('aibwUploads')

export function addUploadPlaceholder(view: EditorView, id: string, pos: number, label: string): void {
  const widget = document.createElement('div')
  widget.className = 'a02-upload-placeholder'
  widget.setAttribute('role', 'status')
  widget.textContent = label
  view.dispatch(view.state.tr.setMeta(uploadKey, { add: { id, pos, widget } }))
}

export function findUploadPlaceholder(view: EditorView, id: string): number | null {
  const found = uploadKey.getState(view.state)?.find(undefined, undefined, (spec) => spec.id === id)
  return found && found.length > 0 ? found[0].from : null
}

export function removeUploadPlaceholder(view: EditorView, id: string): void {
  view.dispatch(view.state.tr.setMeta(uploadKey, { remove: { id } }))
}

function dataUrlToFile(dataUrl: string): File | null {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl)
  if (!match || !match[2]) return null
  try {
    const bin = atob(match[3])
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const ext = match[1].split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
    return new File([bytes], `pasted.${ext}`, { type: match[1] })
  } catch {
    return null
  }
}

function createUploads(hooks: EditorHooks): Extension {
  return Extension.create({
    name: 'aibwUploads',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: uploadKey,
          state: {
            init: () => DecorationSet.empty,
            apply(tr, set) {
              const next = set.map(tr.mapping, tr.doc)
              const meta = tr.getMeta(uploadKey) as { add?: { id: string; pos: number; widget: HTMLElement }; remove?: { id: string } } | undefined
              if (meta?.add) return next.add(tr.doc, [Decoration.widget(meta.add.pos, meta.add.widget, { id: meta.add.id })])
              if (meta?.remove) return next.remove(next.find(undefined, undefined, (spec) => spec.id === meta.remove?.id))
              return next
            },
          },
          props: {
            decorations(state) {
              return uploadKey.getState(state)
            },
            handlePaste(_view, event) {
              const files = Array.from(event.clipboardData?.files ?? [])
              if (files.length === 0) return false
              hooks.onFiles(files)
              return true
            },
            handleDrop(view, event) {
              const files = Array.from((event as DragEvent).dataTransfer?.files ?? [])
              if (files.length === 0) return false
              const at = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })
              hooks.onFiles(files, at?.pos)
              return true
            },
            // Pasted data: images are uploaded as assets and inserted afterwards; ones that cannot be uploaded are dropped.
            transformPastedHTML(html) {
              if (!html.includes('data:')) return html
              const parsed = new DOMParser().parseFromString(html, 'text/html')
              const files: File[] = []
              parsed.querySelectorAll('img').forEach((img) => {
                const src = img.getAttribute('src') ?? ''
                if (!src.startsWith('data:')) return
                const file = dataUrlToFile(src)
                if (file) files.push(file)
                img.remove()
              })
              if (files.length > 0) queueMicrotask(() => hooks.onFiles(files))
              return parsed.body.innerHTML
            },
          },
        }),
      ]
    },
  })
}

function createShortcuts(hooks: EditorHooks): Extension {
  return Extension.create({
    name: 'aibwShortcuts',
    addKeyboardShortcuts() {
      return {
        'Mod-k': () => {
          hooks.openLink()
          return true
        },
      }
    },
  })
}

export function buildExtensions(hooks: EditorHooks): AnyExtension[] {
  return [
    StarterKit.configure({
      codeBlock: false,
      trailingNode: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: 'https', isAllowedUri: (url) => isAllowedLinkHref(url) },
    }),
    CodeBlockLowlight.configure({ lowlight, defaultLanguage: null }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    AlignedTableHeader,
    AlignedTableCell,
    ImageNode,
    AttachmentNode,
    CalloutNode,
    MathInlineNode,
    MathBlockNode,
    MermaidNode,
    UnsupportedBlockNode,
    Placeholder.configure({ placeholder: hooks.placeholder ?? '내용을 입력하세요. "/"를 누르면 블록을 넣을 수 있습니다.' }),
    createSlashExtension(hooks),
    createUploads(hooks),
    createShortcuts(hooks),
  ]
}
