import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useWorkspace } from '../../app/shell/contexts'
import { ApiError } from '../../shared/api/client'
import { formatDateTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { getDocument, getPost, newKey, type Post } from './api'
import { acquireEditLock, type EditLock } from './editLock'
import { putHandoff, releaseHandoffLater, takeHandoff } from './handoff'
import { useEditorEnv } from './hooks'
import { unavailableReason } from './labels'
import { validateDocument, type Document } from './model'
import type { RecoveryRecord } from './recovery'
import { EditorSession } from './session'
import { PhoneMenuButton } from './EditorBar'
import { EditorWorkspace } from './Workspace'

type Load =
  | { phase: 'loading' }
  | { phase: 'error'; error: unknown }
  | { phase: 'ready'; session: EditorSession; lock: EditLock | null; post: Post | null }

/** Both editor routes: /posts/new (no postId) and /posts/:postId/edit. */
export default function EditorPage() {
  const { postId } = useParams()
  return postId ? <ExistingPost key={postId} postId={postId} /> : <NewPost />
}

function ExistingPost({ postId }: { postId: string }) {
  const { userId, env, handle } = useEditorEnv()
  const [load, setLoad] = useState<Load>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    let session: EditorSession | null = null
    let lock: EditLock | null = null
    let adopted: { session: EditorSession; post: Post } | null = null
    // oxlint-disable-next-line react/set-state-in-effect -- resets the load phase before reloading the editor session when post or attempt changes
    setLoad({ phase: 'loading' })

    const end = () => {
      if (adopted) releaseHandoffLater(postId, adopted)
      else session?.dispose()
      lock?.release()
    }

    void (async () => {
      // StrictMode runs effect, cleanup, effect in one tick: start only if this run was not already cleaned up, so the
      // first run never takes the edit lock (or the hand-over of a created post) the second run needs (16.5).
      await Promise.resolve()
      if (cancelled) return undefined
      try {
        const lockOptions = () => ({
          env,
          userId,
          postId,
          onTakeoverRequested: async () => {
            await session?.saveDraft()
          },
          onLost: () => session?.setLocked(true),
        })
        adopted = takeHandoff(postId)
        if (adopted) {
          session = adopted.session
          lock = await acquireEditLock(lockOptions())
          if (!lock.acquired) session.setLocked(true)
          if (cancelled) return end()
          setLoad({ phase: 'ready', session, lock, post: adopted.post })
          return undefined
        }
        const [post, snapshot] = await Promise.all([getPost(postId), getDocument(postId)])
        const violations = validateDocument(snapshot.document)
        lock = await acquireEditLock(lockOptions())
        const readOnly = violations.length > 0 ? 'invalid' : post.trashed ? 'trashed' : !lock.acquired ? 'locked' : null
        session = new EditorSession({ userId, env, store: handle.store, post, snapshot, readOnly, violations })
        if (!readOnly) await session.checkRecovery()
        if (cancelled) return end()
        setLoad({ phase: 'ready', session, lock, post })
      } catch (error) {
        lock?.release()
        session?.dispose()
        session = null
        if (!cancelled) setLoad({ phase: 'error', error })
      }
      return undefined
    })()

    return () => {
      cancelled = true
      if (session) end()
    }
  }, [postId, attempt, userId, env, handle])

  if (load.phase === 'loading') {
    return (
      <div className="page a02-plain">
        <PhoneMenuButton />
        <LoadingState label="글을 불러오는 중…" />
      </div>
    )
  }
  if (load.phase === 'error') {
    const err = load.error
    const missing = err instanceof ApiError && err.status === 404
    const unavailable = err instanceof ApiError && err.code === 'A03_DOCUMENT_UNAVAILABLE'
    return (
      <div className="page a02-plain">
        <PhoneMenuButton />
        <h1 className="page-title">글을 열 수 없습니다</h1>
        <ErrorState
          error={err}
          message={missing ? '글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.' : unavailable ? unavailableReason((err as ApiError).details?.reason) : undefined}
          onRetry={missing ? undefined : () => setAttempt((a) => a + 1)}
          action={
            <Link className="btn btn-quiet" to="/posts">
              게시글 목록으로
            </Link>
          }
        />
      </div>
    )
  }
  return <EditorWorkspace key={`${postId}:${attempt}`} session={load.session} lock={load.lock} post={load.post} onReload={() => setAttempt((a) => a + 1)} />
}

type NewState = { phase: 'checking' } | { phase: 'offer'; record: RecoveryRecord } | { phase: 'ready'; session: EditorSession }

function NewPost() {
  const { userId, env, handle } = useEditorEnv()
  const navigate = useNavigate()
  const ws = useWorkspace()
  const [state, setState] = useState<NewState>({ phase: 'checking' })
  const handedOff = useRef(false)
  const sessionRef = useRef<EditorSession | null>(null)
  const navRef = useRef({ navigate, ws })
  // oxlint-disable-next-line react/refs -- latest-value ref read by long-lived editor callbacks; render output does not depend on it
  navRef.current = { navigate, ws }

  const start = useCallback(
    (key: string, initial?: { title: string; document: Document; markdown?: string | null }) => {
      const session: EditorSession = new EditorSession({
        userId,
        env,
        store: handle.store,
        newPostKey: key,
        initial,
        onCreated: (post) => {
          handedOff.current = true
          putHandoff(post.id, { session, post })
          // Our own redirect must not trip the leave guard.
          navRef.current.ws.setNavigationGuard(null)
          void navRef.current.navigate(`/posts/${post.id}/edit`, { replace: true })
        },
      })
      sessionRef.current = session
      setState({ phase: 'ready', session })
    },
    [userId, env, handle],
  )

  useEffect(() => {
    let cancelled = false
    handedOff.current = false
    void (async () => {
      let found: RecoveryRecord | null = null
      try {
        const records = (await handle.store.list(userId)).filter((r) => r.post_key.startsWith('new:')).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
        found = records[0] ?? null
      } catch {
        found = null
      }
      if (cancelled) return
      if (found) setState({ phase: 'offer', record: found })
      else start(newKey())
    })()
    return () => {
      cancelled = true
      if (!handedOff.current) sessionRef.current?.dispose()
      sessionRef.current = null
    }
  }, [handle, userId, start])

  if (state.phase === 'checking') {
    return (
      <div className="page a02-plain">
        <PhoneMenuButton />
        <LoadingState />
      </div>
    )
  }
  if (state.phase === 'offer') {
    const record = state.record
    const key = record.post_key.slice(4)
    const discard = () => {
      void handle.store.delete(userId, record.post_key).catch(() => undefined)
      start(newKey())
    }
    return (
      <div className="page a02-plain">
        <PhoneMenuButton />
        <h1 className="page-title">새 글</h1>
        <ConfirmDialog
          title="저장되지 않은 새 글이 있습니다"
          onCancel={discard}
          actions={[
            { label: '복구', onClick: () => start(key, { title: record.title ?? '', document: record.document, markdown: record.markdown }) },
            { label: '버리기', kind: 'danger', onClick: discard },
          ]}
        >
          <p className="text">
            {formatDateTime(record.updated_at)}에 기록된 새 글{record.title ? `(${record.title})` : ''}이 이 브라우저에 있습니다. 복구하면 같은 글로 다시 만들어 저장합니다.
          </p>
        </ConfirmDialog>
      </div>
    )
  }
  return <EditorWorkspace session={state.session} lock={null} post={null} onReload={() => undefined} />
}
