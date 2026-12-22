// Composer commands: what the user types at the start of a message ("/수정 3", "/py print(1)").
// Pure functions; the Composer component applies the result to the editor.

export interface CommandDef {
  name: string
  /** What it does, in plain words: the first thing shown in the command list and the insert sheet. */
  label: string
  /** "insert" adds a new block, "edit" works on a block that is already there. */
  group: 'insert' | 'edit'
  usage: string
  desc: string
  kbd?: string
  aliases: string[]
}

export const COMMANDS: CommandDef[] = [
  { name: '/h2', label: '소제목', group: 'insert', usage: '/h2', desc: '글의 큰 단락을 나누는 제목', kbd: 'Alt+2', aliases: ['소제목'] },
  { name: '/h3', label: '작은 소제목', group: 'insert', usage: '/h3', desc: '소제목 아래의 작은 제목', kbd: 'Alt+3', aliases: ['작은소제목'] },
  { name: '/py', label: 'Python 코드', group: 'insert', usage: '/py', desc: '실행하지 않고 보여 주기만 합니다', kbd: 'Alt+P', aliases: ['python', '파이썬'] },
  { name: '/code', label: '다른 언어 코드', group: 'insert', usage: '/code', desc: '첫 줄에 언어(예: ts)를 쓰고 다음 줄부터 코드를 씁니다', kbd: 'Alt+C', aliases: ['코드'] },
  { name: '/수식', label: '수식', group: 'insert', usage: '/수식', desc: 'LaTeX로 씁니다. 예: E = mc^2', kbd: 'Alt+M', aliases: ['math', 'latex'] },
  { name: '/표', label: '표', group: 'insert', usage: '/표', desc: '2×2 표 틀을 입력창에 불러옵니다', aliases: ['table'] },
  { name: '/도식', label: '도식 (Mermaid)', group: 'insert', usage: '/도식', desc: 'Mermaid 문법으로 씁니다. 예: graph TD', aliases: ['mermaid', 'diagram'] },
  { name: '/수정', label: '불러와 고치기', group: 'edit', usage: '/수정 3', desc: '블록 번호를 적으면 입력창으로 불러옵니다', aliases: ['edit'] },
  { name: '/삭제', label: '지우기', group: 'edit', usage: '/삭제 3', desc: '지울 블록 번호를 적습니다', aliases: ['delete', 'del'] },
  { name: '/이동', label: '다른 자리로 옮기기', group: 'edit', usage: '/이동 3 1', desc: '옮길 블록 번호와 도착할 번호를 적습니다', aliases: ['move'] },
  { name: '/뒤에', label: '뒤에 끼워 넣기', group: 'edit', usage: '/뒤에 3', desc: '다음에 쓰는 블록을 그 번호 뒤에 넣습니다', aliases: ['after'] },
]

export const TABLE_TEMPLATE = '| 제목 1 | 제목 2 |\n| --- | --- |\n| 내용 | 내용 |'

/** Text typed by the keyboard shortcuts. */
export const SHORTCUT_PREFIX = { py: '/py ', code: '/code ', h2: '/h2 ', h3: '/h3 ', math: '/수식 ' } as const

/** The popup is open while the input is a single "/word" (no space yet). */
export function popupQuery(text: string): string | null {
  const m = /^\/(\S*)$/.exec(text)
  return m ? m[1] : null
}

export function filterCommands(query: string): CommandDef[] {
  const q = query.toLowerCase()
  if (q === '') return COMMANDS
  return COMMANDS.filter((c) => c.name.slice(1).toLowerCase().startsWith(q) || c.aliases.some((a) => a.toLowerCase().startsWith(q)))
}

function findCommand(word: string): CommandDef | null {
  const w = word.toLowerCase()
  return COMMANDS.find((c) => c.name.toLowerCase() === `/${w}` || c.aliases.some((a) => a.toLowerCase() === w)) ?? null
}

/** The command a message starts with once its name is complete ("/h2 …"), or null. */
export function commandOf(text: string): CommandDef | null {
  const m = /^\/(\S+)\s/.exec(text)
  return m ? findCommand(m[1]) : null
}

/** A fence longer than any backtick run inside the body, so the body cannot close it early. */
export function fence(body: string, lang: string): string {
  let longest = 2
  for (const m of body.matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  const ticks = '`'.repeat(longest + 1)
  return `${ticks}${lang}\n${body}\n${ticks}`
}

export type Interpreted =
  | { kind: 'markdown'; markdown: string }
  | { kind: 'edit'; n: string }
  | { kind: 'delete'; n: string }
  | { kind: 'move'; n: string; m: string }
  | { kind: 'after'; n: string }
  | { kind: 'load'; text: string }
  | { kind: 'error'; text: string }

const NEEDS_BODY: Record<string, string> = {
  '/py': '코드를 입력해 주세요. 예: /py print("안녕")',
  '/code': '코드를 입력해 주세요. 예: /code ts',
  '/h2': '제목 내용을 입력해 주세요. 예: /h2 소제목',
  '/h3': '제목 내용을 입력해 주세요. 예: /h3 소제목',
  '/수식': '수식을 입력해 주세요. 예: /수식 E = mc^2',
  '/도식': '도식 내용을 입력해 주세요. 예: /도식 graph TD',
}

/** Turns what was typed into Markdown (or a block command). Messages that do not start with "/" are plain Markdown. */
export function interpret(raw: string, editing = false): Interpreted {
  const text = raw.replace(/\s+$/, '')
  // While a block is being edited the text is the block's Markdown: never a command.
  if (editing) return { kind: 'markdown', markdown: text }
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text)
  if (!m) return { kind: 'markdown', markdown: text }
  const def = findCommand(m[1])
  // "/etc/hosts 파일은 …" is not a command: it is written as Markdown.
  if (!def) return { kind: 'markdown', markdown: text }
  const body = (m[2] ?? '').replace(/^\s+|\s+$/g, '')
  const args = body === '' ? [] : body.split(/\s+/)
  switch (def.name) {
    case '/수정':
      return args.length === 1 ? { kind: 'edit', n: args[0] } : { kind: 'error', text: '고칠 블록 번호를 하나 적어 주세요. 예: /수정 3' }
    case '/삭제':
      return args.length === 1 ? { kind: 'delete', n: args[0] } : { kind: 'error', text: '지울 블록 번호를 하나 적어 주세요. 예: /삭제 3' }
    case '/이동':
      return args.length === 2 ? { kind: 'move', n: args[0], m: args[1] } : { kind: 'error', text: '옮길 블록과 도착 번호를 적어 주세요. 예: /이동 3 1' }
    case '/뒤에':
      return args.length === 1 ? { kind: 'after', n: args[0] } : { kind: 'error', text: '기준 블록 번호를 하나 적어 주세요. 예: /뒤에 3' }
    case '/표':
      return body === '' ? { kind: 'load', text: TABLE_TEMPLATE } : { kind: 'markdown', markdown: body }
    default:
      break
  }
  if (body === '') return { kind: 'error', text: NEEDS_BODY[def.name] ?? '내용을 입력해 주세요.' }
  switch (def.name) {
    case '/py':
      return { kind: 'markdown', markdown: fence(body, 'python') }
    case '/code': {
      // The language is the one word on the command's own line ("/code ts" + new line + code); never taken from the body.
      const line = /^\/\S+[ \t]*([^\n]*)(?:\n([\s\S]*))?$/.exec(text)
      const first = (line?.[1] ?? '').trim()
      const rest = (line?.[2] ?? '').replace(/\s+$/, '')
      if (rest.trim() !== '' && /^[A-Za-z][\w+#.-]*$/.test(first)) return { kind: 'markdown', markdown: fence(rest.replace(/^\n+/, ''), first) }
      return { kind: 'markdown', markdown: fence(body, '') }
    }
    case '/h2':
      return { kind: 'markdown', markdown: `## ${body.replace(/\s*\n\s*/g, ' ')}` }
    case '/h3':
      return { kind: 'markdown', markdown: `### ${body.replace(/\s*\n\s*/g, ' ')}` }
    case '/수식':
      return { kind: 'markdown', markdown: `$$\n${body}\n$$` }
    case '/도식':
      return { kind: 'markdown', markdown: fence(body, 'mermaid') }
    default:
      return { kind: 'error', text: '알 수 없는 명령입니다.' }
  }
}

/** "3" -> 3 when it is a whole number within 1..count. */
export function parseBlockNumber(word: string, count: number): { n: number } | { error: string } {
  if (!/^\d+$/.test(word)) return { error: `블록 번호는 숫자로 적어 주세요. ('${word}')` }
  const n = Number(word)
  if (n < 1 || n > count) return { error: count === 0 ? '아직 블록이 없습니다.' : `${n}번 블록이 없습니다. 지금은 1번부터 ${count}번까지 있습니다.` }
  return { n }
}
