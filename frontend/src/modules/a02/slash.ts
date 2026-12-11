// Slash menu ("/") built on @tiptap/suggestion. The popup itself is a React component fed through a small bridge.
import { Extension, type Editor, type Range } from '@tiptap/core'
import Suggestion from '@tiptap/suggestion'
import { CALLOUT_KINDS, CALLOUT_LABEL } from './nodes'
import { TABLE_LIMITS } from './tables'

export interface SlashItem {
  id: string
  label: string
  hint: string
  keywords: string[]
  run: (editor: Editor, range: Range) => void
}

export interface SlashState {
  items: SlashItem[]
  index: number
  rect: (() => DOMRect | null) | null
  select: (item: SlashItem) => void
}

export interface SlashBridge {
  set: (state: SlashState | null) => void
}

interface SlashActions {
  pickImage: () => void
  pickAttachment: () => void
  pickLibraryImage: () => void
}

export function slashItems(actions: SlashActions): SlashItem[] {
  const block = (id: string, label: string, hint: string, keywords: string[], run: SlashItem['run']): SlashItem => ({ id, label, hint, keywords, run })
  const items: SlashItem[] = [
    ...([1, 2, 3, 4, 5, 6] as const).map((level) =>
      block(`h${level}`, `제목 ${level}`, `큰 제목 (${level}단계)`, ['heading', 'title', '제목', `h${level}`], (e, r) => e.chain().focus().deleteRange(r).setHeading({ level }).run()),
    ),
    block('bullet', '글머리 목록', '점으로 시작하는 목록', ['list', 'bullet', '목록', '글머리'], (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run()),
    block('ordered', '번호 목록', '1, 2, 3 순서 목록', ['number', 'ordered', '번호'], (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run()),
    block('task', '작업 목록', '체크박스 목록', ['task', 'todo', 'check', '작업', '체크'], (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run()),
    block('quote', '인용', '인용문', ['quote', 'blockquote', '인용'], (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run()),
    block('code', '코드 블록', '코드를 그대로 표시', ['code', '코드'], (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run()),
    block('hr', '구분선', '가로 구분선', ['divider', 'hr', '구분'], (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run()),
    block('table', '표', `3×3 표 (최대 ${TABLE_LIMITS.cols}열·${TABLE_LIMITS.rows}행)`, ['table', '표'], (e, r) =>
      e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    ),
    block('image', '이미지', '파일을 올려 넣기', ['image', 'picture', '이미지', '사진'], (e, r) => {
      e.chain().focus().deleteRange(r).run()
      actions.pickImage()
    }),
    block('library-image', '보관함 이미지', '보관함에서 이미지 고르기', ['library', '보관함', '자산'], (e, r) => {
      e.chain().focus().deleteRange(r).run()
      actions.pickLibraryImage()
    }),
    block('attachment', '첨부 파일', '파일을 올려 넣기', ['file', 'attachment', '첨부', '파일'], (e, r) => {
      e.chain().focus().deleteRange(r).run()
      actions.pickAttachment()
    }),
    ...CALLOUT_KINDS.map((kind) =>
      block(`callout-${kind}`, `강조 설명: ${CALLOUT_LABEL[kind]}`, '눈에 띄는 안내 상자', ['callout', 'alert', '강조', CALLOUT_LABEL[kind]], (e, r) =>
        e.chain().focus().deleteRange(r).wrapIn('callout', { kind }).run(),
      ),
    ),
    block('math-block', '수식 (블록)', 'LaTeX 수식', ['math', 'latex', '수식'], (e, r) =>
      e.chain().focus().deleteRange(r).insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2' } }).run(),
    ),
    block('math-inline', '수식 (문장 안)', '문장 속 LaTeX', ['math', 'inline', '수식'], (e, r) =>
      e.chain().focus().deleteRange(r).insertContent({ type: 'mathInline', attrs: { latex: 'x^2' } }).run(),
    ),
    block('mermaid', 'Mermaid 도식', '순서도·시퀀스 도식', ['mermaid', 'diagram', '도식', '다이어그램'], (e, r) =>
      e.chain().focus().deleteRange(r).insertContent({ type: 'mermaid', attrs: { code: 'graph TD\n  A[시작] --> B[끝]' } }).run(),
    ),
  ]
  return items
}

export function filterSlashItems(items: SlashItem[], query: string): SlashItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return items
  return items.filter((item) => item.label.toLowerCase().includes(q) || item.keywords.some((k) => k.toLowerCase().includes(q)))
}

export function createSlashExtension(hooks: { slash: SlashBridge } & SlashActions): Extension {
  const all = slashItems(hooks)
  return Extension.create({
    name: 'aibwSlash',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          char: '/',
          allowSpaces: false,
          items: ({ query }) => filterSlashItems(all, query),
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            let index = 0
            let current: { items: SlashItem[]; command: (item: SlashItem) => void; clientRect?: (() => DOMRect | null) | null } | null = null
            const push = () => {
              if (!current) return
              const cmd = current.command
              hooks.slash.set({ items: current.items, index, rect: current.clientRect ?? null, select: (item) => cmd(item) })
            }
            return {
              onStart: (props) => {
                index = 0
                current = props
                push()
              },
              onUpdate: (props) => {
                current = props
                index = Math.min(index, Math.max(0, props.items.length - 1))
                push()
              },
              onKeyDown: ({ event }) => {
                if (!current) return false
                if (event.key === 'Escape') {
                  hooks.slash.set(null)
                  current = null
                  return true
                }
                const count = current.items.length
                if (count === 0) return false
                if (event.key === 'ArrowDown') {
                  index = (index + 1) % count
                  push()
                  return true
                }
                if (event.key === 'ArrowUp') {
                  index = (index - 1 + count) % count
                  push()
                  return true
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  current.command(current.items[index])
                  return true
                }
                return false
              },
              onExit: () => {
                current = null
                hooks.slash.set(null)
              },
            }
          },
        }),
      ]
    },
  })
}
