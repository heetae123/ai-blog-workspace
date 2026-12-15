// Chat-style composer: the user's own text becomes the post, one block per message (no AI in the loop).
import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react'
import { newKey, uploadAsset, type Asset } from './api'
import { blockAt, blockCount, blockDom, blockMarkdown, blockNumberAt, blockOffset, deleteBlock, insertBlocks, moveBlock, replaceBlock } from './blocks'
import { filterCommands, interpret, parseBlockNumber, popupQuery, SHORTCUT_PREFIX, type CommandDef } from './commands'
import { COMPOSER_HINT, uploadErrorText, warningText } from './labels'
import { fromMarkdown, significantWarnings, type DocNode } from './model'

/** What the rest of the screen can ask the composer to do (hover actions, drag and drop, title Enter). */
export interface ComposerApi {
  focus: () => void
  startEdit: (n: number) => void
  removeBlock: (n: number) => void
  addFiles: (files: File[]) => void
  /** Puts `text` (a command prefix such as "/h2 ") into an empty input and focuses it; a draft already typed is kept. */
  prefill: (text: string) => void
  /** Opens the file picker (the "+" button). */
  openPicker: () => void
  /** Drops the unsent draft (text, files, edit target): "저장하지 않고 이동". */
  discardDraft: () => void
}

interface Chip {
  id: string
  name: string
  preview: string | null
  status: 'uploading' | 'done' | 'error'
  asset?: Asset
  error?: string
}

/** Where the next message goes: replaces a block (edit) or is inserted behind it (after). `pos` follows the block through every change. */
interface Mode {
  kind: 'edit' | 'after'
  pos: number
  editor: Editor
  /** Markdown of the block when editing started (edit only). */
  original: string | null
}

interface StoredDraft {
  text: string
  mode: { kind: 'edit' | 'after'; n: number; original: string | null } | null
  t: number
}

const DRAFT_PREFIX = 'a02:composer-draft:'

function loadDraft(key: string): StoredDraft | null {
  try {
    const read = (k: string) => {
      const raw = window.sessionStorage.getItem(DRAFT_PREFIX + k)
      return raw ? (JSON.parse(raw) as StoredDraft) : null
    }
    const own = read(key)
    if (own || key === 'new') return own
    // A new post is created on its first input and the page moves to its edit route: take over the draft written a moment ago.
    const fresh = read('new')
    return fresh && Date.now() - fresh.t < 20_000 ? fresh : null
  } catch {
    return null
  }
}

function saveDraft(key: string, draft: StoredDraft | null): void {
  try {
    if (draft) window.sessionStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(draft))
    else window.sessionStorage.removeItem(DRAFT_PREFIX + key)
    if (draft && key !== 'new') window.sessionStorage.removeItem(`${DRAFT_PREFIX}new`)
  } catch {
    // Storage may be unavailable (private mode, quota): the draft then lives only in this page.
  }
}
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
  /** Storage key of the unsent draft: the post id, or "new". */
  draftKey: string
  /** True while the composer holds text or files that were not sent. */
  onDirtyChange?: (dirty: boolean) => void
  /** Alt+Up / Alt+Down: pick the previous / next block for 수정·삭제. */
  onSelectBlock?: (delta: number) => void
}

function assetNode(asset: Asset): DocNode {
  if (asset.kind === 'IMAGE') return { type: 'image', attrs: { asset_id: asset.id, alt: asset.title } }
  return { type: 'attachment', attrs: { asset_id: asset.id, name: asset.file_name } }
}

function revoke(url: string | null): void {
  if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
}

export function Composer({ editor, disabledReason, apiRef, draftKey, onDirtyChange, onSelectBlock }: Props) {
  const [initial] = useState(() => loadDraft(draftKey))
  const [text, setText] = useState(initial?.text ?? '')
  const [chips, setChips] = useState<Chip[]>([])
  const [mode, setMode] = useState<Mode | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [popIndex, setPopIndex] = useState(0)
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const [cancelArmed, setCancelArmed] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const chipsRef = useRef<Chip[]>([])
  const modeRef = useRef<Mode | null>(null)
  const selfEdit = useRef(false)
  const restored = useRef(false)
  const disabled = disabledReason !== null || editor === null

  const applyMode = useCallback((m: Mode | null) => {
    modeRef.current = m
    setMode(m)
    setCancelArmed(false)
  }, [])

  useEffect(() => {
    chipsRef.current = chips
  }, [chips])
  useEffect(() => () => chipsRef.current.forEach((c) => revoke(c.preview)), [])

  // Follow the target block through every change of the document (other blocks added, removed or moved, undo, ...).
  useEffect(() => {
    if (!editor) return
    const onTx = ({ transaction }: { transaction: Transaction }) => {
      const m = modeRef.current
      if (!m || m.editor !== editor || !transaction.docChanged || selfEdit.current) return
      const r = transaction.mapping.mapResult(m.pos, 1)
      if (r.deletedAfter) {
        applyMode(null)
        setNotice({ kind: 'info', text: `${m.kind === 'edit' ? '수정하던' : '기준으로 삼은'} 블록이 없어져 ${m.kind === 'edit' ? '수정' : '위치 지정'}을 취소했습니다. 입력한 내용은 그대로 두었습니다.` })
      } else {
        applyMode({ ...m, pos: r.pos })
      }
    }
    editor.on('transaction', onTx)
    return () => {
      editor.off('transaction', onTx)
    }
  }, [editor, applyMode])

  // The editor is rebuilt when the document is replaced (Markdown round trip, recovery, server version): the target is gone.
  useEffect(() => {
    const m = modeRef.current
    if (m && m.editor !== editor) {
      applyMode(null)
      setNotice({ kind: 'info', text: '글 내용이 바뀌어 수정·위치 지정을 취소했습니다. 입력한 내용은 그대로 두었습니다.' })
    }
  }, [editor, applyMode])

  // A draft kept from before a reload: the edit target only comes back when that block is still the same.
  useEffect(() => {
    if (!editor || restored.current) return
    restored.current = true
    const m = initial?.mode
    if (!m || m.n < 1 || m.n > blockCount(editor)) return
    if (m.kind === 'edit' && blockMarkdown(editor, m.n) !== m.original) return
    // oxlint-disable-next-line react/set-state-in-effect -- one-time restore once the external editor instance exists
    applyMode({ kind: m.kind, pos: blockOffset(editor, m.n), editor, original: m.original })
  }, [editor, initial, applyMode])

  const modeN = mode && editor && mode.editor === editor ? blockNumberAt(editor, mode.pos) : null

  useEffect(() => {
    const empty = text === '' && mode === null
    saveDraft(draftKey, empty ? null : { text, mode: mode && modeN ? { kind: mode.kind, n: modeN, original: mode.original } : null, t: Date.now() })
  }, [text, mode, modeN, draftKey])

  useEffect(() => {
    onDirtyChange?.(text !== '' || chips.length > 0)
  }, [text, chips.length, onDirtyChange])

  // Auto-grow up to 40% of the viewport.
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`
  }, [text])

  const query = popupQuery(text)
  const items: CommandDef[] = query !== null && dismissedFor !== text && mode?.kind !== 'edit' ? filterCommands(query) : []
  const popupOpen = !disabled && items.length > 0
  const active = Math.min(popIndex, Math.max(0, items.length - 1))

  const change = useCallback((value: string) => {
    setText(value)
    setPopIndex(0)
    setCancelArmed(false)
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

  // ---- history ----

  const history = useCallback(
    (dir: 'undo' | 'redo') => {
      if (!editor || disabledReason !== null) return
      const before = editor.state.doc
      const ok = dir === 'undo' ? editor.commands.undo() : editor.commands.redo()
      if (!ok) {
        setNotice({ kind: 'info', text: dir === 'undo' ? '되돌릴 변경이 없습니다.' : '다시 적용할 변경이 없습니다.' })
        return
      }
      const diff = before.content.findDiffStart(editor.state.doc.content)
      const n = diff === null || diff === undefined ? null : blockAt(editor, Math.min(diff, editor.state.doc.content.size))
      const what = dir === 'undo' ? '되돌렸습니다' : '다시 적용했습니다'
      setNotice({ kind: 'info', text: n ? `${n}번 블록 변경을 ${what}.` : `마지막 변경을 ${what}.` })
      if (n) showBlock(n)
    },
    [editor, disabledReason, showBlock],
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
      applyMode({ kind: 'edit', pos: blockOffset(editor, parsed.n), editor, original: md })
      setNotice(null)
      showBlock(parsed.n)
      focusEnd()
    },
    [editor, text, showBlock, focusEnd, applyMode],
  )

  const removeBlock = useCallback(
    (word: string | number) => {
      if (!editor) return false
      const parsed = parseBlockNumber(String(word), blockCount(editor))
      if ('error' in parsed) {
        setNotice({ kind: 'error', text: parsed.error })
        return false
      }
      const hadMode = modeRef.current !== null
      deleteBlock(editor, parsed.n)
      const cancelled = hadMode && modeRef.current === null ? '수정·위치 지정하던 블록이어서 취소했습니다. 입력한 내용은 그대로 두었습니다. ' : ''
      setNotice({ kind: 'info', text: `${parsed.n}번 블록을 삭제했습니다. ${cancelled}· `, action: { label: '되돌리기(Ctrl+Z)', run: () => history('undo') } })
      return true
    },
    [editor, history],
  )

  const discardDraft = useCallback(() => {
    chipsRef.current.forEach((c) => revoke(c.preview))
    setChips([])
    setText('')
    applyMode(null)
    saveDraft(draftKey, null)
  }, [draftKey, applyMode])

  useImperativeHandle(
    apiRef,
    () => ({
      focus: () => area.current?.focus(),
      startEdit: (n) => startEdit(n, false),
      removeBlock: (n) => void removeBlock(n),
      addFiles,
      prefill: (t) => {
        if (text === '') change(t)
        focusEnd()
      },
      openPicker: () => picker.current?.click(),
      discardDraft,
    }),
    [startEdit, removeBlock, addFiles, discardDraft, text, change, focusEnd],
  )

  const send = () => {
    if (disabled || !editor) return
    const trimmed = text.trim()
    if (trimmed === '' && chips.length === 0) return
    const step = trimmed === '' ? ({ kind: 'markdown', markdown: '' } as const) : interpret(text, mode?.kind === 'edit')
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
      setNotice({ kind: 'info', text: `${a.n}번 블록을 ${b.n}번 자리로 옮겼습니다. `, action: { label: '되돌리기(Ctrl+Z)', run: () => history('undo') } })
      showBlock(b.n)
      return
    }
    if (step.kind === 'after') {
      const a = parseBlockNumber(step.n, blockCount(editor))
      if ('error' in a) return fail(a.error)
      applyMode({ kind: 'after', pos: blockOffset(editor, a.n), editor, original: null })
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
      const target = mode && mode.editor === editor ? blockNumberAt(editor, mode.pos) : null
      if (mode && target === null) {
        applyMode(null)
        return fail('수정하거나 기준으로 삼던 블록을 찾을 수 없어 취소했습니다. 입력창의 내용은 그대로 두었습니다.')
      }
      if (mode?.kind === 'edit' && target !== null) {
        if (blockMarkdown(editor, target) !== mode.original) {
          applyMode(null)
          return fail(`${target}번 블록의 내용이 그 사이 달라져 덮어쓰지 않았습니다. 입력창의 내용은 그대로 두었습니다.`)
        }
        selfEdit.current = true
        try {
          replaceBlock(editor, target, nodes)
        } finally {
          selfEdit.current = false
        }
        setNotice({ kind: 'info', text: `${target}번 블록을 고쳤습니다.` })
        showBlock(target)
      } else {
        const first = insertBlocks(editor, nodes, target)
        setNotice({ kind: 'info', text: nodes.length > 1 ? `${first}번부터 블록 ${nodes.length}개를 추가했습니다.` : `${first}번 블록을 추가했습니다.` })
        showBlock(first + nodes.length - 1)
      }
    } catch {
      return fail('블록을 넣지 못했습니다. 입력창의 내용은 그대로 두었습니다.')
    }
    ready.forEach((c) => revoke(c.preview))
    setChips((c) => c.filter((x) => x.status === 'error'))
    setText('')
    applyMode(null)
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

  const cancelMode = () => {
    if (mode?.kind === 'edit') setText('')
    applyMode(null)
    setNotice(null)
  }

  /** Esc / ✕: edited text is not thrown away on the first press. */
  const requestCancel = () => {
    if (!mode) return
    const changed = mode.kind === 'edit' && mode.original !== null && text.replace(/\s+$/, '') !== mode.original
    if (changed && !cancelArmed) {
      setCancelArmed(true)
      setNotice({ kind: 'info', text: '고친 내용이 있습니다. Esc를 한 번 더 누르면 취소합니다. (✕도 같습니다)' })
      return
    }
    cancelMode()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (composing) return
    const mod = e.ctrlKey || e.metaKey
    // Alt+letter: not Ctrl+Alt (that is AltGr on many keyboards) and not browser shortcuts.
    if (e.altKey && !mod && !e.shiftKey) {
      const prefix = { KeyP: SHORTCUT_PREFIX.py, KeyC: SHORTCUT_PREFIX.code, Digit2: SHORTCUT_PREFIX.h2, Digit3: SHORTCUT_PREFIX.h3, KeyM: SHORTCUT_PREFIX.math }[e.code]
      if (prefix) return void (e.preventDefault(), withPrefix(prefix))
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return void (e.preventDefault(), onSelectBlock?.(e.key === 'ArrowUp' ? -1 : 1))
    }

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
      requestCancel()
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
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) return void (e.preventDefault(), history('undo'))
      if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') return void (e.preventDefault(), history('redo'))
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    addFiles(files)
  }

  const reasonId = 'a02-composer-reason'
  const modeText = mode ? (mode.kind === 'edit' ? `${modeN ?? '?'}번 블록 수정 중 · Esc 취소` : `${modeN ?? '?'}번 블록 뒤에 추가 · Esc 취소`) : ''
  return (
    <div
      className="a02-composer-wrap"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length === 0) return
        // Always stop the browser from opening the file; it is only taken while the composer is usable.
        e.preventDefault()
        addFiles(Array.from(e.dataTransfer.files))
      }}
    >
      {mode && (
        <div className="a02-cbar" role="status">
          <span>{modeText}</span>
          <button type="button" className="btn btn-quiet a02-cbtn" aria-label="취소" onClick={requestCancel}>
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
          role="combobox"
          aria-label="블록 입력"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={popupOpen}
          aria-controls="a02-cmd-list"
          aria-describedby={disabledReason ? reasonId : undefined}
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
        <p id={reasonId} className="a02-chint a02-creason">
          {disabledReason}
        </p>
      )}
      {notice?.kind === 'error' && (
        <p className="a02-cnotice is-error" data-testid="a02-notice" role="alert">
          {notice.text}
        </p>
      )}
      <div className="a02-cnotice-slot" role="status">
        {notice?.kind === 'info' && (
          <p className="a02-cnotice is-info" data-testid="a02-notice">
            {notice.text}
            {notice.action && !disabled && (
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
