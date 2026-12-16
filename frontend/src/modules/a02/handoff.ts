// A new post is created on the first input. The visit then moves to /posts/:id/edit with `replace`; the live session is handed
// over instead of being re-read from the server (re-reading would offer the user's own just-typed text as a "recovery").
import type { Post } from './api'
import type { EditorSession } from './session'

export interface Handoff {
  session: EditorSession
  post: Post
}

const stash = new Map<string, Handoff>()

export function putHandoff(postId: string, entry: Handoff): void {
  stash.set(postId, entry)
}

export function takeHandoff(postId: string): Handoff | null {
  const entry = stash.get(postId) ?? null
  stash.delete(postId)
  return entry
}

/** When nobody adopted the entry shortly after (React StrictMode remounts adopt it at once), the session ends. */
export function releaseHandoffLater(postId: string, entry: Handoff, delayMs = 200): void {
  stash.set(postId, entry)
  setTimeout(() => {
    if (stash.get(postId) === entry) {
      stash.delete(postId)
      entry.session.dispose()
    }
  }, delayMs)
}

/** The field that had focus when the page was torn down for the create handoff; the next editor instance puts it back. */
export interface FocusMemo {
  kind: 'title' | 'composer'
  start: number
  end: number
  at: number
}

let focusMemo: FocusMemo | null = null

export function rememberFocus(memo: FocusMemo | null): void {
  focusMemo = memo
}

/** Returns the remembered field once, and only when it was left a moment ago (a genuine fresh open gets nothing). */
export function takeFocusMemo(maxAgeMs = 5000): FocusMemo | null {
  const memo = focusMemo
  focusMemo = null
  return memo && Date.now() - memo.at < maxAgeMs ? memo : null
}
