// Chat-style composer: the user's own text becomes the post, one block per message (no AI in the loop).
import type { Editor } from '@tiptap/core'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react'
import { newKey, uploadAsset, type Asset } from './api'
import { blockCount, blockDom, blockMarkdown, deleteBlock, insertBlocks, moveBlock, replaceBlock } from './blocks'
import { filterCommands, interpret, parseBlockNumber, popupQuery, SHORTCUT_PREFIX, type CommandDef } from './commands'
import { COMPOSER_HINT, uploadErrorText, warningText } from './labels'
import { fromMarkdown, significantWarnings, type DocNode } from './model'

/** What the rest of the screen can ask the composer to do (hover actions, drag and drop, title Enter). */
export interface ComposerApi {
  focus: () => void
  startEdit: (n: number) => void
  removeBlock: (n: number) => void
  addFiles: (files: File[]) => void
}

interface Chip {
  id: string
  name: string
  preview: string | null
  status: 'uploading' | 'done' | 'error'
  asset?: Asset
  error?: string
}

type Mode = { kind: 'edit'; n: number } | { kind: 'after'; n: number }
interface Notice {
  kind: 'info' | 'error'
  text: string
  action?: { label: string; run: () => void }
}

interface Props {
  editor: Editor | null
  /** Why typing is not possible right now (locked, read-only, conflict); null when it is. */
  disabledReason: string | null
  apiRef: Ref<ComposerApi>
}

function assetNode(asset: Asset): DocNode {
  if (asset.kind === 'IMAGE') return { type: 'image', attrs: { asset_id: asset.id, alt: asset.title } }
  return { type: 'attachment', attrs: { asset_id: asset.id, name: asset.file_name } }
}

function revoke(url: string | null): void {
  if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
}

export function Composer({ editor, disabledReason, apiRef }: Props) {
  const [text, setText] = useState('')
  const [chips, setChips] = useState<Chip[]>([])
  const [mode, setMode] = useState<Mode | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [popIndex, setPopIndex] = useState(0)
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const chipsRef = useRef<Chip[]>([])
  const disabled = disabledReason !== null || editor === null

  useEffect(() => {
    chipsRef.current = chips
  }, [chips])
  useEffect(() => () => chipsRef.current.forEach((c) => revoke(c.preview)), [])

  // Auto-grow up to 40% of the viewport.
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`
  }, [text])

  const query = popupQuery(text)
  const items: CommandDef[] = query !== null && dismissedFor !== text ? filterCommands(query) : []
  const popupOpen = !disabled && items.length > 0
  const active = Math.min(popIndex, Math.max(0, items.length - 1))

  const change = useCallback((value: string) => {
    setText(value)
    setPopIndex(0)
    setNotice((n) => (n?.kind === 'error' ? null : n))
  }, [])

  const focusEnd = useCallback(() => {
    requestAnimationFrame(() => {
      const el = area.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }, [])

  const showBlock = useCallback(
    (n: number) => {
      if (editor) blockDom(editor, n)?.scrollIntoView?.({ block: 'nearest' })
    },
    [editor],
  )

  // ---- files ----

  const addFiles = useCallback(
    (files: File[]) => {
      if (disabled) return
      for (const file of files) {
        const id = newKey()
        const preview = file.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null
        setChips((c) => [...c, { id, name: file.name, preview, status: 'uploading' }])
        uploadAsset(file).then(
          (asset) => setChips((c) => c.map((x) => (x.id === id ? { ...x, status: 'done', asset } : x))),
          (err: unknown) => setChips((c) => c.map((x) => (x.id === id ? { ...x, status: 'error', error: uploadErrorText(err) } : x))),
        )
      }
    },
    [disabled],
  )

  const removeChip = (id: string) => {
    setChips((c) => {
      revoke(c.find((x) => x.id === id)?.preview ?? null)
      return c.filter((x) => x.id !== id)
    })
  }

  // ---- commands ----

  const startEdit = useCallback(
    (word: string | number, fromCommand: boolean) => {
      if (!editor) return
      if (!fromCommand && text.trim() !== '') {
        setNotice({ kind: 'error', text: '입력창에 쓰던 내용이 있습니다. 먼저 보내거나 지운 뒤 수정해 주세요.' })
        return
      }
      const parsed = parseBlockNumber(String(word), blockCount(editor))
      if ('error' in parsed) {
        setNotice({ kind: 'error', text: parsed.error })
        return
      }
      const md = blockMarkdown(editor, parsed.n)
      if (md === null) {
        setNotice({ kind: 'error', text: `${parsed.n}번 블록을 입력창으로 불러오지 못했습니다.` })
        return
      }
      setText(md)
      setMode({ kind: 'edit', n: parsed.n })
      setNotice(null)
      showBlock(parsed.n)
      focusEnd()
    },
    [editor, text, showBlock, focusEnd],
  )

  const removeBlock = useCallback(
    (word: string | number) => {
      if (!editor) return false
      const parsed = parseBlockNumber(String(word), blockCount(editor))
      if ('error' in parsed) {
        setNotice({ kind: 'error', text: parsed.error })
        return false
      }
      deleteBlock(editor, parsed.n)
      setMode(null)
      setNotice({ kind: 'info', text: `${parsed.n}번 블록을 삭제했습니다 · `, action: { label: '되돌리기(Ctrl+Z)', run: () => void editor.commands.undo() } })
      return true
    },
    [editor],
  )

  useImperativeHandle(
    apiRef,
    () => ({
      focus: () => area.current?.focus(),
      startEdit: (n) => startEdit(n, false),
      removeBlock: (n) => void removeBlock(n),
      addFiles,
    }),
    [startEdit, removeBlock, addFiles],
  )

  const send = () => {
    if (disabled || !editor) return
    const trimmed = text.trim()
    if (trimmed === '' && chips.length === 0) return
    const step = trimmed === '' ? ({ kind: 'markdown', markdown: '' } as const) : interpret(text)
    const fail = (msg: string) => setNotice({ kind: 'error', text: msg })
    if (step.kind === 'error') return fail(step.text)
    if (step.kind === 'load') {
      setText(step.text)
      focusEnd()
      return
    }
    if (step.kind === 'edit') return startEdit(step.n, true)
    if (step.kind === 'delete') {
      if (removeBlock(step.n)) setText('')
      return
    }
    if (step.kind === 'move') {
      const count = blockCount(editor)
      const a = parseBlockNumber(step.n, count)
      if ('error' in a) return fail(a.error)
      const b = parseBlockNumber(step.m, count)
      if ('error' in b) return fail(b.error)
      moveBlock(editor, a.n, b.n)
      setText('')
      setMode(null)
      setNotice({ kind: 'info', text: `${a.n}번 블록을 ${b.n}번 자리로 옮겼습니다. ` , action: { label: '되돌리기(Ctrl+Z)', run: () => void editor.commands.undo() } })
      showBlock(b.n)
      return
    }
    if (step.kind === 'after') {
      const a = parseBlockNumber(step.n, blockCount(editor))
      if ('error' in a) return fail(a.error)
      setMode({ kind: 'after', n: a.n })
      setText('')
      setNotice(null)
      showBlock(a.n)
      return
    }

    // Markdown (typed text, or a command that wraps it) plus the attached files.
    if (chips.some((c) => c.status === 'uploading')) return fail('파일을 올리는 중입니다. 잠시 후 다시 보내 주세요.')
    const nodes: DocNode[] = []
    if (step.markdown.trim() !== '') {
      let result: ReturnType<typeof fromMarkdown> | null = null
      try {
        result = fromMarkdown(step.markdown)
      } catch {
        result = null
      }
      if (!result || result.blocked || !result.document) return fail('입력한 내용을 블록으로 바꾸지 못했습니다. 입력창의 내용은 그대로 두었습니다.')
      const warnings = significantWarnings(result.warnings)
      if (warnings.length > 0) return fail(`글로 그대로 옮길 수 없는 부분이 있어 추가하지 않았습니다. ${warnings.slice(0, 2).map(warningText).join(' ')}`)
      nodes.push(...(result.document.doc.content ?? []))
    }
    const ready = chips.filter((c) => c.status === 'done' && c.asset)
    nodes.push(...ready.map((c) => assetNode(c.asset as Asset)))
    if (nodes.length === 0) {
      if (chips.some((c) => c.status === 'error')) fail('올리지 못한 파일은 보낼 수 없습니다. ✕로 지워 주세요.')
      return
    }
    try {
      if (mode?.kind === 'edit') {
        if (mode.n > blockCount(editor)) {
          setMode(null)
          return fail(`수정하던 ${mode.n}번 블록이 없어졌습니다. 입력창의 내용은 그대로 두었습니다.`)
        }
        replaceBlock(editor, mode.n, nodes)
        setNotice({ kind: 'info', text: `${mode.n}번 블록을 고쳤습니다.` })
        showBlock(mode.n)
      } else {
        const at = mode?.kind === 'after' ? Math.min(mode.n, blockCount(editor)) : null
        const first = insertBlocks(editor, nodes, at)
        setNotice({ kind: 'info', text: nodes.length > 1 ? `${first}번부터 블록 ${nodes.length}개를 추가했습니다.` : `${first}번 블록을 추가했습니다.` })
        showBlock(first + nodes.length - 1)
      }
    } catch {
      return fail('블록을 넣지 못했습니다. 입력창의 내용은 그대로 두었습니다.')
    }
    ready.forEach((c) => revoke(c.preview))
    setChips((c) => c.filter((x) => x.status === 'error'))
    setText('')
    setMode(null)
  }

  const pick = (c: CommandDef) => {
    setPopIndex(0)
    if (c.name === '/표') {
      const out = interpret('/표')
      if (out.kind === 'load') change(out.text)
    } else {
      change(`${c.name} `)
    }
    focusEnd()
  }

  const withPrefix = (prefix: string) => change(prefix + (text.startsWith('/') ? text.replace(/^\/\S*\s*/, '') : text))

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (composing) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.shiftKey && !e.altKey && e.code === 'KeyP') return void (e.preventDefault(), withPrefix(SHORTCUT_PREFIX.py))
    if (mod && e.shiftKey && !e.altKey && e.code === 'KeyC') return void (e.preventDefault(), withPrefix(SHORTCUT_PREFIX.code))
    if (mod && e.altKey && !e.shiftKey && e.code === 'Digit2') return void (e.preventDefault(), withPrefix(SHORTCUT_PREFIX.h2))
    if (mod && e.shiftKey && !e.altKey && e.code === 'KeyM') return void (e.preventDefault(), withPrefix(SHORTCUT_PREFIX.math))

    if (popupOpen) {
      if (e.key === 'ArrowDown') return void (e.preventDefault(), setPopIndex((active + 1) % items.length))
      if (e.key === 'ArrowUp') return void (e.preventDefault(), setPopIndex((active - 1 + items.length) % items.length))
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') return void (e.preventDefault(), pick(items[active]))
      if (e.key === 'Escape') return void (e.preventDefault(), setDismissedFor(text))
    }
    if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey) {
      e.preventDefault()
      send()
      return
    }
    if (e.key === 'Escape' && mode) {
      e.preventDefault()
      cancelMode()
      return
    }
    if (e.key === 'ArrowUp' && text === '' && !mod && !e.shiftKey && !e.altKey && editor) {
      const count = blockCount(editor)
      if (count > 0) {
        e.preventDefault()
        startEdit(count, true)
      }
      return
    }
    if (mod && !e.altKey && text === '' && editor) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) return void (e.preventDefault(), editor.commands.undo())
      if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') return void (e.preventDefault(), editor.commands.redo())
    }
  }

  const cancelMode = () => {
    if (mode?.kind === 'edit') setText('')
    setMode(null)
    setNotice(null)
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    addFiles(files)
  }

  const reasonId = 'a02-composer-reason'
  return (
    <div className="a02-composer-wrap">
      {mode && (
        <div className="a02-cbar" role="status">
          <span>{mode.kind === 'edit' ? `${mode.n}번 블록 수정 중 · Esc 취소` : `${mode.n}번 블록 뒤에 추가 · Esc 취소`}</span>
          <button type="button" className="btn btn-quiet a02-cbtn" aria-label="취소" onClick={cancelMode}>
            ✕
          </button>
        </div>
      )}
      {chips.length > 0 && (
        <ul className="a02-chips" aria-label="첨부할 파일">
          {chips.map((c) => (
            <li key={c.id} className={`a02-chip is-${c.status}`}>
              {c.preview ? <img className="a02-chip-thumb" src={c.preview} alt="" /> : <span className="a02-chip-thumb a02-chip-file" aria-hidden="true">파일</span>}
              <span className="a02-chip-text">
                <span className="a02-chip-name">{c.name}</span>
                {c.status === 'uploading' && <span className="a02-chip-state">올리는 중…</span>}
                {c.status === 'error' && (
                  <span className="a02-chip-state a02-chip-error" role="alert">
                    {c.error}
                  </span>
                )}
              </span>
              <button type="button" className="btn btn-quiet a02-cbtn" aria-label={`${c.name} 첨부 취소`} onClick={() => removeChip(c.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={`a02-composer${disabled ? ' is-disabled' : ''}`}>
        {popupOpen && (
          <div className="a02-cmd-pop" id="a02-cmd-list" role="listbox" aria-label="명령">
            {items.map((c, i) => (
              <div
                key={c.name}
                id={`a02-cmd-${i}`}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                className={`a02-cmd-item${i === active ? ' is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(c)}
              >
                <code className="a02-cmd-name">{c.name}</code>
                <span className="a02-cmd-desc">{c.desc}</span>
                {c.kbd && <kbd className="a02-cmd-kbd">{c.kbd}</kbd>}
              </div>
            ))}
          </div>
        )}
        <button type="button" className="a02-cplus" aria-label="파일 첨부" title="이미지·파일 첨부" disabled={disabled} onClick={() => picker.current?.click()}>
          +
        </button>
        <textarea
          ref={area}
          className="a02-cinput"
          aria-label="블록 입력"
          aria-describedby={disabledReason ? reasonId : undefined}
          aria-controls={popupOpen ? 'a02-cmd-list' : undefined}
          aria-activedescendant={popupOpen ? `a02-cmd-${active}` : undefined}
          placeholder={disabled ? '' : '여기에 쓰고 Enter를 누르세요'}
          rows={1}
          spellCheck={false}
          disabled={disabled}
          value={text}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <button type="button" className="a02-csend" aria-label="블록 추가" title="블록 추가 (Enter)" disabled={disabled} onClick={send}>
          ↑
        </button>
      </div>
      {disabledReason && (
        <p id={reasonId} className="a02-chint a02-creason" role="status">
          {disabledReason}
        </p>
      )}
      <div className="a02-cnotice-slot" aria-live="polite">
        {notice && (
          <p className={`a02-cnotice is-${notice.kind}`} data-testid="a02-notice" role={notice.kind === 'error' ? 'alert' : 'status'}>
            {notice.text}
            {notice.action && (
              <button type="button" className="btn btn-quiet a02-cundo" onClick={notice.action.run}>
                {notice.action.label}
              </button>
            )}
          </p>
        )}
      </div>
      <p className="a02-chint">{COMPOSER_HINT}</p>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        data-testid="a02-file-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length > 0) addFiles(files)
        }}
      />
    </div>
  )
}
