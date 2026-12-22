import { useQueryClient } from '@tanstack/react-query'
import type { Editor } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useAuth, useRegistry, useWorkspace } from '../../app/shell/contexts'
import { errorMessage } from '../../shared/api/messages'
import { queryKeys } from '../../shared/api/queries'
import { formatDateTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner } from '../../shared/ui/StateViews'
import { Glyph } from '../../shared/ui/Glyph'
import { createJob, getDocument, getDriveStatus, newKey, preserveVersion, type Post } from './api'
import { BlockGutter } from './BlockGutter'
import { blockCount } from './blocks'
import { Composer, type ComposerApi } from './Composer'
import { ConflictScreen } from './ConflictScreen'
import { SessionDialog } from './Dialogs'
import { EditorBar } from './EditorBar'
import type { EditLock } from './editLock'
import { rememberFocus, takeFocusMemo } from './handoff'
import { buildExtensions, type EditorHooks } from './extensions'
import { a02Keys, useBlockCount, useDriveSync, useWidthMode } from './hooks'
import { driveNote, driveTone, saveLabel, saveShort, saveTone } from './labels'
import { countWords, outlineOf, plainText, toMarkdown, violationText, type DocNode } from './model'
import { PostMeta } from './PostMeta'
import { PreviewPane, type PreviewSource } from './PreviewPane'
import type { EditorSession, ReadOnlyReason } from './session'
import type { PanelPayload } from './SidePanel'
import { TitleField } from './TitleField'
import './a02.css'

export interface WorkspaceProps {
  session: EditorSession
  lock: EditLock | null
  post: Post | null
  onReload: () => void
}

/** Why the composer cannot be used right now, or null. */
function composerLockedReason(readOnly: ReadOnlyReason | null, conflict: boolean): string | null {
  if (conflict) return '저장 충돌을 해결한 뒤에 쓸 수 있습니다.'
  if (readOnly === 'locked') return '다른 탭에서 편집 중이라 이 탭에서는 쓸 수 없습니다.'
  if (readOnly === 'trashed') return '휴지통에 있는 글은 쓸 수 없습니다. 복원한 뒤 수정해 주세요.'
  if (readOnly === 'invalid') return '편집기가 받아들이지 못하는 내용이라 읽기 전용입니다.'
  return null
}

function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function EditorWorkspace({ session, lock, post, onReload }: WorkspaceProps) {
  const s = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const ws = useWorkspace()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const routes = useRegistry().routeById
  const hasPublish = routes.has('a07.github')
  const [pageEl, setPageEl] = useState<HTMLDivElement | null>(null)
  const width = useWidthMode(pageEl)
  const compact = width === 'compact'
  const [versionOpen, setVersionOpen] = useState(false)
  const [message, setMessage] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null)
  const [streamEl, setStreamEl] = useState<HTMLDivElement | null>(null)
  const [takingOver, setTakingOver] = useState(false)
  // The block the composer is changing or adding behind (drawn in the stream).
  const [target, setTarget] = useState<{ kind: 'edit' | 'after'; n: number } | null>(null)
  const composerApi = useRef<ComposerApi>(null)
  const editorRef = useRef<Editor | null>(null)

  const drive = useDriveSync(s.postId, s.postId !== null && (s.revision ?? 0) > 0)
  const locked = s.readOnly !== null || s.conflict !== null
  const lockedReason = composerLockedReason(s.readOnly, s.conflict !== null)

  // The Drive state is read again after every successful save.
  useEffect(() => {
    if (s.postId && s.savedInSession) void queryClient.invalidateQueries({ queryKey: a02Keys.drive(s.postId) })
  }, [s.postId, s.revision, s.savedInSession, queryClient])
  // A saved change moves the post to the top of the sidebar's 최근 글 list.
  useEffect(() => {
    if (s.postId && s.savedInSession) void queryClient.invalidateQueries({ queryKey: queryKeys.recentPosts })
  }, [s.postId, s.revision, s.savedInSession, queryClient])

  // Leave guard (A01-C04): registered again whenever `dirty` flips, so A01 always reads the current value.
  // An unsent composer draft (text or files) counts as unsaved too; "저장하지 않고 이동" drops it.
  const [draftDirty, setDraftDirty] = useState(false)
  useEffect(() => {
    const g = session.getGuard()
    ws.setNavigationGuard({
      dirty: g.dirty || draftDirty,
      saveDraft: g.saveDraft,
      discard: () => {
        g.discard()
        composerApi.current?.discardDraft()
      },
    })
  }, [ws, session, s.dirty, draftDirty])
  useEffect(() => {
    if (!draftDirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [draftDirty])
  const [activeBlock, setActiveBlock] = useState<number | null>(null)
  const [focusSeq, setFocusSeq] = useState(0)
  useEffect(() => () => ws.setNavigationGuard(null), [ws])
  // The session ended while editing: the recovery record must survive "저장하지 않고 이동" (16.4, 401).
  const { sessionExpired } = useAuth()
  useEffect(() => {
    if (sessionExpired) session.markSessionExpired()
  }, [sessionExpired, session])

  // Files dropped or pasted onto the stream go through the composer (chips, upload, then blocks).
  const hooks = useMemo<EditorHooks>(() => ({ onFiles: (files) => composerApi.current?.addFiles(files) }), [])
  // oxlint-disable-next-line react/refs -- latest-value ref read by long-lived editor callbacks; render output does not depend on it
  const extensions = useMemo(() => buildExtensions(hooks), [hooks])

  const editor = useEditor(
    {
      extensions,
      content: session.getSnapshot().doc.doc as unknown as Record<string, unknown>,
      // The stream is rendered by the editor but written through the composer: no typing into it.
      editable: false,
      enableContentCheck: true,
      onContentError: ({ error }) => session.markInvalid(error.message),
      editorProps: { attributes: { class: 'a02-prose', role: 'document', 'aria-label': '본문 블록 목록' } },
      onUpdate: ({ editor: e }) => session.editorChanged(e.getJSON() as DocNode),
    },
    [s.docEpoch],
  )
  // oxlint-disable-next-line react/refs -- latest-value ref read by long-lived editor callbacks; render output does not depend on it
  editorRef.current = editor
  const blocks = useBlockCount(editor)
  // Focus on open. After the create handoff (title typed on /posts/new) the field that had focus gets it back with its caret;
  // a genuine fresh open of an empty post puts the caret in the composer, unless focus already sits in some field.
  const memoRef = useRef<ReturnType<typeof takeFocusMemo> | undefined>(undefined)
  if (memoRef.current === undefined) memoRef.current = takeFocusMemo()
  useEffect(() => {
    const m = memoRef.current
    if (m?.kind !== 'title') return
    const input = document.querySelector<HTMLTextAreaElement>('textarea.a02-title')
    if (!input) return
    input.focus()
    input.setSelectionRange(m.start, m.end)
  }, [])
  const autoFocused = useRef(false)
  const composerReady = editor !== null && lockedReason === null
  useEffect(() => {
    if (autoFocused.current || !composerReady || !editor || s.view !== 'RICH') return
    const m = memoRef.current
    if (m?.kind === 'title') {
      autoFocused.current = true
      return
    }
    const active = document.activeElement
    const inField = active instanceof HTMLElement && (active.matches('input, textarea, select') || active.isContentEditable)
    if (m?.kind === 'composer' || (blockCount(editor) === 0 && !inField)) {
      autoFocused.current = true
      composerApi.current?.focus()
    }
  }, [composerReady, editor, s.view])
  // Remember which field has focus: if the page is rebuilt by the create handoff, the new instance restores it.
  const trackFocus = (e: { target: EventTarget }) => {
    const el = e.target
    if (el instanceof HTMLTextAreaElement && el.classList.contains('a02-title')) {
      rememberFocus({ kind: 'title', start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length, at: Date.now() })
    } else if (el instanceof HTMLTextAreaElement && el.classList.contains('a02-cinput')) {
      rememberFocus({ kind: 'composer', start: 0, end: 0, at: Date.now() })
    }
  }
  const releaseFocus = (e: { target: EventTarget }) => {
    const el = e.target as HTMLElement
    // Removal of the field (handoff rebuild) also blurs it; only a field that is still in the page was really left.
    setTimeout(() => {
      const active = document.activeElement
      const inTracked = active instanceof HTMLElement && active.matches('textarea.a02-title, textarea.a02-cinput')
      if (el.isConnected && !inTracked) rememberFocus(null)
    }, 0)
  }
  // Alt+Up/Down (composer or an action group) walks the blocks; the 수정/삭제 buttons of the chosen block take focus.
  const moveActive = useCallback(
    (delta: number) => {
      const count = editorRef.current ? blockCount(editorRef.current) : 0
      if (count === 0) return
      setActiveBlock((cur) => Math.min(count, Math.max(1, (cur ?? (delta < 0 ? count + 1 : 0)) + delta)))
      setFocusSeq((n) => n + 1)
    },
    [],
  )
  const exitBlocks = useCallback(() => {
    setActiveBlock(null)
    composerApi.current?.focus()
  }, [])

  // ---- saving ----

  const saveNow = useCallback(async () => {
    setMessage(null)
    const result = await session.saveDraft()
    const snap = session.getSnapshot()
    if (!result.ok) {
      setMessage({ kind: 'error', text: snap.mdUnapplied ? 'Markdown 변경을 먼저 적용하거나 되돌려 주세요.' : '저장하지 못했습니다. 작성한 내용은 이 화면과 브라우저에 보관되어 있습니다.' })
      return
    }
    if (!snap.postId || snap.revision === null || snap.revision === 0) {
      setMessage({ kind: 'info', text: '저장할 내용이 없습니다.' })
      return
    }
    const postId = snap.postId
    let status = queryClient.getQueryData<Awaited<ReturnType<typeof getDriveStatus>>>(a02Keys.drive(postId))
    try {
      status = await queryClient.fetchQuery({ queryKey: a02Keys.drive(postId), queryFn: ({ signal }) => getDriveStatus(postId, signal), staleTime: 0 })
    } catch {
      // The last known state stays in use.
    }
    if (!status?.connected) {
      setMessage({ kind: 'info', text: 'Drive 연결이 없어 임시 저장까지만 했습니다. 연결하면 자동으로 Drive에 보관됩니다.' })
      return
    }
    try {
      await createJob({ kind: 'DRIVE_SYNC', idempotency_key: newKey(), post_id: postId, revision: snap.revision, content_hash: session.saver.confirmedHash ?? undefined })
      setMessage({ kind: 'success', text: '저장했고 Drive 저장을 요청했습니다.' })
      void queryClient.invalidateQueries({ queryKey: a02Keys.drive(postId) })
    } catch (err) {
      setMessage({ kind: 'error', text: `임시 저장은 끝났지만 Drive 저장 요청에 실패했습니다. ${errorMessage(err)}` })
    }
  }, [session, queryClient])

  const markVersion = async () => {
    setVersionOpen(false)
    const result = await session.saveDraft()
    const snap = session.getSnapshot()
    if (!result.ok || !snap.postId || snap.revision === null || snap.revision === 0) {
      setMessage({ kind: 'error', text: '임시 저장이 끝난 뒤에만 중요 버전으로 지정할 수 있습니다.' })
      return
    }
    try {
      await preserveVersion(snap.postId, { revision: snap.revision, idempotency_key: newKey() })
      setMessage({ kind: 'success', text: '중요 버전으로 지정했습니다.' })
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) })
    }
  }

  const exportMarkdown = () => {
    try {
      const text = s.editMode === 'MARKDOWN' && s.mdUnapplied ? s.markdown : (toMarkdown(s.doc).content ?? '')
      downloadText(`${post?.slug ?? 'post'}.md`, text)
      setMessage({ kind: 'info', text: 'Markdown 파일을 내려받았습니다. 이미지·첨부는 asset:// 주소로 남아 있어 이 서비스 밖에서는 보이지 않습니다.' })
    } catch {
      setMessage({ kind: 'error', text: 'Markdown으로 내보내지 못했습니다.' })
    }
  }

  // Shortcuts that must work from any focus: Mod+S, Mod+Alt+M, Mod+Alt+P (16.8). The others belong to the editor.
  const modeRef = useRef({ view: s.view, editMode: s.editMode })
  // oxlint-disable-next-line react/refs -- latest-value ref read by long-lived editor callbacks; render output does not depend on it
  modeRef.current = { view: s.view, editMode: s.editMode }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      if (!e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveNow()
      } else if (e.altKey && !e.shiftKey && e.code === 'KeyM') {
        e.preventDefault()
        session.requestMode(modeRef.current.view === 'MARKDOWN' ? 'RICH' : 'MARKDOWN')
      } else if (e.altKey && !e.shiftKey && e.code === 'KeyP') {
        e.preventDefault()
        session.requestMode(modeRef.current.view === 'PREVIEW' ? modeRef.current.editMode : 'PREVIEW')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveNow, session])

  // ---- right panel payload ----

  const outline = useMemo(() => outlineOf(s.doc), [s.doc])
  const counts = useMemo(() => countWords(plainText(s.doc)), [s.doc])
  const onJump = useCallback(
    (index: number) => {
      session.requestMode('RICH')
      queueMicrotask(() => {
        const e = editorRef.current
        if (!e) return
        let pos = 0
        e.state.doc.forEach((_node, offset, i) => {
          if (i === index) pos = offset
        })
        const dom = e.view.nodeDOM(pos)
        if (dom instanceof HTMLElement) dom.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
      })
    },
    [session],
  )
  const savedAt = s.saver.lastSavedAt ?? post?.updated_at ?? null
  const canMarkVersion = s.postId !== null && (s.revision ?? 0) > 0
  // The panel gets stable functions that always run the latest version of the action.
  const actionRef = useRef({ exportMarkdown })
  // oxlint-disable-next-line react/refs -- latest-value ref read by long-lived editor callbacks; render output does not depend on it
  actionRef.current = { exportMarkdown }
  const panelActions = useMemo<PanelPayload['actions']>(
    () => ({
      locked,
      canMarkVersion,
      inMarkdown: s.view === 'MARKDOWN',
      markVersion: () => setVersionOpen(true),
      toggleMarkdown: () => session.requestMode(modeRef.current.view === 'MARKDOWN' ? 'RICH' : 'MARKDOWN'),
      exportMarkdown: () => actionRef.current.exportMarkdown(),
    }),
    [locked, canMarkVersion, s.view, session],
  )
  const setPayload = ws.rightPanel.setPayload
  useEffect(() => {
    const payload: PanelPayload = { postId: s.postId, revision: s.revision, outline, chars: counts.chars, words: counts.words, savedAt, source: s.source, onJump, actions: panelActions }
    setPayload(payload)
  }, [setPayload, s.postId, s.revision, outline, counts, savedAt, s.source, onJump, panelActions])

  // ---- render ----

  const label = saveLabel(s, drive.data)
  const note = driveNote(s, drive.data)
  const tone = saveTone(s)
  // Publishing needs a saved post with nothing pending. The button stays focusable (aria-disabled) so the reason is read out.
  const publishReason = !hasPublish
    ? '발행 화면을 아직 사용할 수 없습니다.'
    : !s.postId || (s.revision ?? 0) === 0
      ? '본문을 쓰고 저장하면 발행할 수 있습니다.'
      : locked
        ? '읽기 전용 상태에서는 발행할 수 없습니다.'
        : s.dirty || s.saver.status !== 'clean'
          ? '저장되지 않은 변경이 있습니다. 저장한 뒤 발행할 수 있습니다.'
          : null
  const previewSource: PreviewSource = s.editMode === 'MARKDOWN' && s.mdUnapplied ? { kind: 'markdown', text: s.markdown } : { kind: 'doc', doc: s.doc }
  const empty = blocks === 0
  // Other ways to begin are offered until the post exists (its first input creates it).
  const starts = empty && !s.postId && !locked && s.view === 'RICH'
  const canImport = routes.has('a03.import')
  const canOpenDrafts = routes.has('a03.drafts')
  // Under the composer; on phones above it, because the input stays at the bottom of the screen.
  const startsRow = starts && (canImport || canOpenDrafts) && (
    <div className="a02-starts a02-col">
      <div role="group" aria-label="다른 방법으로 시작">
        <span className="hint">다른 방법으로 시작</span>
        {canImport && (
          <Link className="btn btn-quiet" to="/posts/import">
            <Glyph name="file" />
            Markdown 파일 가져오기
          </Link>
        )}
        {canOpenDrafts && (
          <Link className="btn btn-quiet" to="/posts/drafts">
            <Glyph name="edit" />
            쓰던 글 보기
          </Link>
        )}
      </div>
    </div>
  )

  return (
    <div ref={setPageEl} className={`page a02-page is-${width}`} onFocus={trackFocus} onSelect={trackFocus} onChange={trackFocus} onBlur={releaseFocus}>
      <h1 className="a02-sr-only">{s.postId ? '글 편집' : '글 쓰기'}</h1>
      <EditorBar
        compact={compact}
        status={label}
        statusShort={saveShort(s)}
        tone={tone}
        statusNote={note}
        noteTone={driveTone(drive.data)}
        view={s.view}
        info={ws.rightPanel.available ? { open: ws.rightPanel.open, toggle: () => ws.rightPanel.setOpen(!ws.rightPanel.open) } : null}
        onPreview={() => session.requestMode('PREVIEW')}
        onBackToEdit={() => session.requestMode(s.editMode)}
        publishReason={publishReason}
        onPublish={() => {
          if (s.postId) void navigate(`/publish/github?post_id=${encodeURIComponent(s.postId)}`)
        }}
        onPublishBlocked={(reason) => setMessage({ kind: 'info', text: reason })}
        menu={{
          backTo: s.postId ? `/posts/${s.postId}` : '/posts',
          backLabel: s.postId ? '글 상세 보기' : '게시글 목록',
          locked,
          canMarkVersion,
          onMarkdown: () => session.requestMode('MARKDOWN'),
          onBlocks: () => session.requestMode('RICH'),
          onMarkVersion: () => setVersionOpen(true),
          onExport: exportMarkdown,
          onSave: () => void saveNow(),
        }}
      />
      {/* Answers to what was just pressed stay under the bar while the text scrolls. */}
      {message && (
        <div className="a02-message a02-col">
          <Banner kind={message.kind} onDismiss={() => setMessage(null)}>
            {message.text}
          </Banner>
        </div>
      )}
      <div className="a02-notes a02-col">
      {s.readOnly === 'locked' && (
        <Banner kind="info">
          이 글은 다른 탭에서 편집 중이라 이 탭에서는 읽기만 할 수 있습니다.{' '}
          <button
            type="button"
            className="btn"
            disabled={takingOver || lock === null}
            onClick={() => {
              setTakingOver(true)
              void lock?.takeOver().then((ok) => {
                setTakingOver(false)
                if (ok) onReload()
              })
            }}
          >
            이 탭에서 편집
          </button>
        </Banner>
      )}
      {s.readOnly === 'trashed' && <Banner kind="info">이 글은 휴지통에 있어 읽기만 할 수 있습니다. 글 상세에서 복원한 뒤 수정해 주세요.</Banner>}
      {s.readOnly === 'invalid' && (
        <div className="banner banner-error" role="alert">
          <div className="text banner-text">
            <p>이 글의 내용이 편집기가 받아들이는 형식과 달라 읽기 전용으로 열었습니다. 자동 저장은 하지 않습니다.</p>
            <ul className="a02-warning-list">
              {s.violations.slice(0, 5).map((v, i) => (
                <li key={`${v.code}-${i}`}>{violationText(v)}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {s.source?.source === 'VERIFIED_CACHE' && s.postId && <SourceNotice session={session} postId={s.postId} />}
      {s.recoveryFailed && <Banner kind="info">이 브라우저에서는 복구 기록을 저장할 수 없습니다. 저장하지 않은 내용은 탭을 닫으면 사라질 수 있습니다.</Banner>}
      {s.notice && (
        <Banner kind="info" onDismiss={() => session.clearNotice()}>
          {s.notice}
          {s.savedAsNewPostId && (
            <>
              {' '}
              <Link to={`/posts/${s.savedAsNewPostId}/edit`}>새 글 열기</Link>
            </>
          )}
        </Banner>
      )}
      </div>
      {s.conflict && (
        <ConflictScreen conflict={s.conflict} onUseServer={() => session.useServerVersion()} onOverwrite={() => void session.overwriteWithMine()} onSaveAsNew={() => void session.saveMineAsNewPost()} />
      )}
      {/* Kept mounted (hidden) during a conflict so the composer's draft, files and uploads survive. */}
      <div className={`a02-area${empty && s.view === 'RICH' ? ' is-empty' : ''}`} hidden={s.conflict !== null}>
          <div className="a02-head a02-col">
            <TitleField value={s.title} readOnly={locked} onChange={(t) => session.setTitle(t)} onEnter={() => composerApi.current?.focus()} />
            <PostMeta key={s.postId ?? 'new'} postId={s.postId} categoryId={post?.category_id ?? null} tagIds={post?.tag_ids ?? []} disabled={locked} compact={compact} />
          </div>
          <div className={`a02-rich${empty ? ' is-empty' : ''}`} hidden={s.view !== 'RICH'}>
            <div
              className="a02-stream a02-col"
              ref={setStreamEl}
              onDragOver={(e: DragEvent) => {
                if (!locked && e.dataTransfer.types.includes('Files')) e.preventDefault()
              }}
              onDrop={(e: DragEvent) => {
                if (locked || e.dataTransfer.files.length === 0) return
                e.preventDefault()
                composerApi.current?.addFiles(Array.from(e.dataTransfer.files))
              }}
            >
              <EditorContent editor={editor} className="a02-content" hidden={blocks === 0} />
              <BlockGutter
                editor={editor}
                host={streamEl}
                width={width}
                disabled={locked}
                active={activeBlock}
                target={target}
                focusSeq={focusSeq}
                onActive={setActiveBlock}
                onStep={moveActive}
                onExit={exitBlocks}
                onEdit={(n) => {
                  setActiveBlock(null)
                  composerApi.current?.startEdit(n)
                }}
                onRemove={(n) => {
                  setActiveBlock(null)
                  composerApi.current?.removeBlock(n)
                  composerApi.current?.focus()
                }}
                onMove={(n, to) => {
                  // The actions stay on the moved block, so it can be moved on with the same button.
                  if (composerApi.current?.move(n, to) && !compact) setActiveBlock(to)
                }}
                onInsertAfter={(n) => {
                  setActiveBlock(null)
                  composerApi.current?.insertAfter(n)
                }}
              />
            </div>
            {empty && (
              <div className="a02-empty a02-col" data-testid="a02-empty-guide">
                <div>
                  <h2 className="a02-empty-title">무엇을 쓸까요?</h2>
                  <p className="text a02-empty-lead">한 문단씩 쓰고 {compact ? '추가를' : 'Enter를'} 누르세요. 쓴 순서대로 번호가 붙고, 언제든 고치거나 옮길 수 있습니다.</p>
                </div>
              </div>
            )}
            {compact && startsRow}
            <Composer editor={editor} disabledReason={lockedReason} apiRef={composerApi} draftKey={s.postId ?? 'new'} onDirtyChange={setDraftDirty} onSelectBlock={moveActive} compact={compact} onTargetChange={setTarget} />
            {!compact && startsRow}
          </div>
          {s.view === 'MARKDOWN' && (
            <div className="a02-col">
            <div className="a02-md">
              {s.mdLossyUntouched && <p className="text hint">일부 서식은 Markdown에서 달라질 수 있습니다. 원문을 고치기 전에는 글이 바뀌지 않습니다.</p>}
              {s.mdUnapplied && (
                <div className={`banner ${s.mdPending ? 'banner-error' : 'banner-info'}`} role="status">
                  <p className="text banner-text">
                    {s.mdPending
                      ? '원문에 글로 그대로 옮길 수 없는 부분이 있어 적용하지 않았습니다. 적용하려면 내용을 확인해 주세요. 이 변경은 이 브라우저에 보관됩니다.'
                      : '변경한 Markdown을 곧 글에 적용합니다.'}
                  </p>
                  <div className="actions">
                    <button type="button" className="btn" onClick={() => session.requestApply()} disabled={locked}>
                      적용
                    </button>
                    <button type="button" className="btn btn-quiet" onClick={() => session.revertMarkdown()} disabled={locked}>
                      되돌리기
                    </button>
                  </div>
                </div>
              )}
              <textarea className="a02-md-source" aria-label="Markdown 원문" spellCheck={false} value={s.markdown} readOnly={locked} onChange={(e) => session.setMarkdown(e.target.value)} />
            </div>
            </div>
          )}
          {s.view === 'PREVIEW' && (
            <div className="a02-col">
              <PreviewPane source={previewSource} />
            </div>
          )}
        </div>

      {s.dialog && (
        <SessionDialog
          dialog={s.dialog}
          onApproveLoss={() => session.approveLoss()}
          onApproveApply={() => session.approveApply()}
          onRevert={() => session.revertMarkdown()}
          onCancel={() => session.cancelDialog()}
          onRestore={() => session.restoreRecord()}
          onDiscardRecord={() => session.discardRecord()}
        />
      )}
      {versionOpen && (
        <ConfirmDialog
          title="중요 버전으로 지정"
          onCancel={() => setVersionOpen(false)}
          actions={[
            { label: '취소', onClick: () => setVersionOpen(false), kind: 'quiet' },
            { label: '지정', onClick: () => void markVersion() },
          ]}
        >
          <p className="text">지금 저장된 수정본을 복원할 수 있는 버전으로 남깁니다. 먼저 임시 저장을 끝낸 뒤 지정합니다.</p>
          <p className="text hint">남기지 않은 중간 상태는 나중에 복원할 수 없습니다.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

/** Document read from the verified cache: when it was last checked and a "recheck with Drive" button (A02-R06). */
function SourceNotice({ session, postId }: { session: EditorSession; postId: string }) {
  const snap = session.getSnapshot()
  const [state, setState] = useState<{ busy: boolean; result: string | null; verifiedAt: string | null }>({ busy: false, result: snap.source?.recheck ?? null, verifiedAt: snap.source?.verifiedAt ?? null })
  const hasPostDrive = useRegistry().routeById.has('a05.post-drive')
  const recheck = async () => {
    setState((x) => ({ ...x, busy: true }))
    try {
      const fresh = await getDocument(postId, { recheck: true })
      setState((x) => ({ busy: false, result: fresh.recheck ?? null, verifiedAt: fresh.verified_at ?? x.verifiedAt }))
    } catch {
      setState((x) => ({ ...x, busy: false, result: 'RECHECK_FAILED' }))
    }
  }
  const text: Record<string, string> = {
    RECHECKED: 'Drive 원본과 같은 것을 확인했습니다.',
    RECHECK_FAILED: 'Drive에 닿지 못해 확인하지 못했습니다. 본문은 마지막으로 확인한 사본입니다.',
    REMOTE_CHANGED: 'Drive의 원본이 다릅니다. Drive 동기화 확인에서 어느 쪽을 쓸지 정해 주세요.',
  }
  return (
    <div className="banner banner-info" role="status">
      <p className="text banner-text">
        Drive에서 마지막으로 확인한 사본입니다{state.verifiedAt ? ` (확인 시각 ${formatDateTime(state.verifiedAt)})` : ''}. {state.result ? (text[state.result] ?? '') : ''}
        {state.result === 'REMOTE_CHANGED' && hasPostDrive && (
          <>
            {' '}
            <Link to={`/posts/${postId}/drive`}>Drive 동기화 확인으로 이동</Link>
          </>
        )}
      </p>
      <button type="button" className="btn btn-quiet" disabled={state.busy} onClick={() => void recheck()}>
        {state.busy ? '확인 중…' : 'Drive 재확인'}
      </button>
    </div>
  )
}
