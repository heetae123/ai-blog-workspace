// Draft save queue (MODULE_CONTRACTS.md 16.4): 2 s debounce with a 10 s cap, one request at a time per post (body and title
// share the queue), same-hash skip, idempotency key per content, retry schedule 5/15/30/60 s, 409 handling.
import { ApiError } from '../../shared/api/client'
import type { DraftAck, Post } from './api'
import type { Document, Normalized } from './model'
import { describeConverterError } from './model'

export type SaverStatus = 'clean' | 'dirty' | 'saving' | 'retrying' | 'halted' | 'conflict'
export type HaltReason = 'trashed' | 'invalid' | 'auth' | 'error' | 'convert'

export interface ConflictInfo {
  currentRevision: number | null
  currentContentHash: string | null
  currentUpdatedAt: string | null
  baseRevision: number | null
  /** Normalized hash of the local body when the conflict was found. */
  myHash: string | null
}

export type Provided = { kind: 'doc'; doc: Document } | { kind: 'hold' }

export interface SavedInfo {
  revision: number
  contentHash: string
  savedAt: string | null
  /** Normalized hash of the body that was sent (or accepted after a 409). */
  sentHash: string | null
}

export interface SaverDeps {
  putDraft(postId: string, body: { base_revision: number; document: Document; idempotency_key: string }): Promise<DraftAck>
  patchTitle(postId: string, title: string, baseRevision: number): Promise<Post>
  /** Creates the post (stable idempotency key chosen by the caller). Only used while postId is null. */
  createPost?(title: string): Promise<Post>
  /** Current body to send. "hold" keeps the body dirty without sending (unapplied Markdown). */
  provide(): Provided
  normalize(doc: Document): Normalized
  newKey(): string
  onSaved?(info: SavedInfo): void
  onCreated?(post: Post): void
  onChange(): void
}

export interface SaverTiming {
  debounceMs: number
  maxWaitMs: number
  titleDebounceMs: number
  retryDelaysMs: readonly number[]
}

export const DEFAULT_TIMING: SaverTiming = { debounceMs: 2000, maxWaitMs: 10_000, titleDebounceMs: 1000, retryDelaysMs: [5000, 15_000, 30_000, 60_000] }

const FAIL_MESSAGES: Record<string, string> = {
  A04_DOCUMENT_INVALID: '글 내용의 형식이 올바르지 않아 자동 저장을 멈췄습니다.',
  A06_ASSET_NOT_USABLE: '본문에 쓸 수 없는 이미지·첨부가 있어 자동 저장을 멈췄습니다. 해당 항목을 지워 주세요.',
  A04_INPUT_TOO_LARGE: '글이 저장 한도보다 커서 자동 저장을 멈췄습니다. 내용을 줄여 주세요.',
  A03_POST_TRASHED: '휴지통에 있는 글이라 저장할 수 없습니다. 읽기 전용으로 바꿨습니다.',
  VALIDATION_FAILED: '서버가 입력을 받아들이지 않아 자동 저장을 멈췄습니다.',
}

function detailString(err: ApiError, key: string): string | null {
  const v = err.details?.[key]
  return typeof v === 'string' ? v : null
}
function detailNumber(err: ApiError, key: string): number | null {
  const v = err.details?.[key]
  return typeof v === 'number' ? v : null
}

export class DraftSaver {
  postId: string | null
  baseRevision: number
  confirmedHash: string | null
  conflict: ConflictInfo | null = null
  haltReason: HaltReason | null = null
  haltMessage = ''
  retryAttempt = 0
  lastSavedAt: string | null = null

  private bodyDirty = false
  private bodyVersion = 0
  private firstDirtyAt = 0
  private lastChangeAt = 0
  private pendingTitle: string | null = null
  private titleChangeAt = 0
  private busy = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private tail: Promise<unknown> = Promise.resolve()
  private keyed: { hash: string; key: string } | null = null
  private disposed = false
  private readonly onOnline = () => this.retryNow()

  private readonly deps: SaverDeps
  private readonly timing: SaverTiming

  constructor(deps: SaverDeps, init: { postId: string | null; revision: number; contentHash: string | null }, timing: SaverTiming = DEFAULT_TIMING) {
    this.deps = deps
    this.timing = timing
    this.postId = init.postId
    this.baseRevision = init.revision
    this.confirmedHash = init.contentHash
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline)
  }

  get status(): SaverStatus {
    if (this.conflict) return 'conflict'
    if (this.haltReason) return 'halted'
    if (this.busy > 0) return 'saving'
    if (this.retryTimer) return 'retrying'
    return this.hasWork ? 'dirty' : 'clean'
  }
  get hasWork(): boolean {
    return this.bodyDirty || this.pendingTitle !== null
  }
  /** Unsaved change, in-flight request or retry pending (the navigation guard's `dirty`). */
  get dirty(): boolean {
    return this.hasWork || this.busy > 0
  }
  get inFlight(): boolean {
    return this.busy > 0
  }

  dispose(): void {
    this.disposed = true
    this.cancelTimers()
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline)
  }

  /** The body changed. */
  touch(): void {
    if (this.disposed) return
    this.bodyVersion += 1
    this.lastChangeAt = Date.now()
    if (!this.bodyDirty) {
      this.bodyDirty = true
      this.firstDirtyAt = this.lastChangeAt
    }
    this.clearRecoverableHalt()
    this.schedule()
    this.deps.onChange()
  }

  touchTitle(title: string): void {
    if (this.disposed) return
    this.pendingTitle = title
    this.titleChangeAt = Date.now()
    this.clearRecoverableHalt()
    this.schedule()
    this.deps.onChange()
  }

  /** Pending title for recovery records. */
  get unsavedTitle(): string | null {
    return this.pendingTitle
  }

  /** Create the post now (first input of a new post). */
  kick(): Promise<void> {
    return this.exclusive(async () => {
      if (this.postId === null) await this.create()
    })
  }

  /** Send everything now. ok only when nothing is left unsaved and nothing is stuck. */
  async flush(): Promise<{ ok: boolean; revision: number | null }> {
    this.cancelTimers()
    await this.exclusive(async () => {
      for (let i = 0; i < 20 && this.hasWork; i += 1) {
        const r = await this.step()
        if (r !== 'sent') break
      }
    })
    const ok = !this.hasWork && !this.conflict && !this.haltReason
    if (this.hasWork) this.schedule()
    this.deps.onChange()
    return { ok, revision: this.postId ? this.baseRevision : null }
  }

  /** The user chose to continue after a conflict with "overwrite": adopt the server revision and send. */
  async overwrite(): Promise<{ ok: boolean; revision: number | null }> {
    const c = this.conflict
    if (c?.currentRevision != null) this.baseRevision = c.currentRevision
    this.conflict = null
    this.bodyDirty = true
    this.bodyVersion += 1
    this.keyed = null
    return this.flush()
  }

  /** Take the server body: nothing is pending any more. */
  adoptServer(revision: number, contentHash: string): void {
    this.conflict = null
    this.baseRevision = revision
    this.confirmedHash = contentHash
    this.bodyDirty = false
    this.pendingTitle = null
    this.keyed = null
    this.clearRecoverableHalt()
    this.cancelTimers()
    this.deps.onChange()
  }

  /** Reconnect the queue to a (new) post, e.g. after "save as new post". */
  attach(postId: string, revision: number, contentHash: string | null): void {
    this.postId = postId
    this.baseRevision = revision
    this.confirmedHash = contentHash
    this.conflict = null
    this.keyed = null
    this.haltReason = null
    this.deps.onChange()
  }

  /** Stop for a terminal reason (trashed post, lost edit lock). */
  halt(reason: HaltReason, message: string): void {
    this.haltReason = reason
    this.haltMessage = message
    this.cancelTimers()
    this.deps.onChange()
  }

  /** Drop all unsaved state without sending (discard). */
  reset(): void {
    this.bodyDirty = false
    this.pendingTitle = null
    this.cancelTimers()
    this.deps.onChange()
  }

  retryNow(): void {
    if (!this.retryTimer || this.disposed) return
    clearTimeout(this.retryTimer)
    this.retryTimer = null
    void this.exclusive(async () => this.afterStep(await this.step()))
  }

  // ---- internals ----

  private clearRecoverableHalt(): void {
    if (this.haltReason && this.haltReason !== 'trashed') {
      this.haltReason = null
      this.haltMessage = ''
    }
  }

  private cancelTimers(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.timer = null
    this.retryTimer = null
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn)
    this.tail = run.catch(() => undefined)
    return run
  }

  private schedule(): void {
    if (this.disposed || this.retryTimer || this.haltReason || this.conflict) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = Date.now()
    let due = Number.POSITIVE_INFINITY
    if (this.bodyDirty) due = Math.min(this.lastChangeAt + this.timing.debounceMs, this.firstDirtyAt + this.timing.maxWaitMs)
    if (this.pendingTitle !== null) due = Math.min(due, this.titleChangeAt + this.timing.titleDebounceMs)
    if (!Number.isFinite(due)) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.exclusive(async () => this.afterStep(await this.step()))
    }, Math.max(0, due - now))
  }

  private afterStep(result: StepResult): void {
    if (result !== 'stop' && this.hasWork) this.schedule()
    this.deps.onChange()
  }

  private async create(): Promise<StepResult> {
    if (!this.deps.createPost) return 'stop'
    this.busy += 1
    this.deps.onChange()
    try {
      const post = await this.deps.createPost(this.pendingTitle ?? '')
      this.postId = post.id
      this.baseRevision = post.revision
      this.confirmedHash = post.content_hash
      this.retryAttempt = 0
      if (this.pendingTitle !== null && post.title === this.pendingTitle) this.pendingTitle = null
      this.deps.onCreated?.(post)
      return 'sent'
    } catch (err) {
      return this.fail(err, null)
    } finally {
      this.busy -= 1
    }
  }

  private keyFor(hash: string): string {
    if (!this.keyed || this.keyed.hash !== hash) this.keyed = { hash, key: this.deps.newKey() }
    return this.keyed.key
  }

  private async step(): Promise<StepResult> {
    if (this.disposed || this.conflict || this.haltReason) return 'stop'
    if (!this.hasWork) return 'noop'
    if (this.postId === null) return this.create()
    const postId = this.postId

    if (this.pendingTitle !== null) {
      const title = this.pendingTitle
      this.busy += 1
      this.deps.onChange()
      try {
        const post = await this.deps.patchTitle(postId, title, this.baseRevision)
        this.baseRevision = post.revision
        this.retryAttempt = 0
        if (this.pendingTitle === title) this.pendingTitle = null
        this.deps.onSaved?.({ revision: post.revision, contentHash: this.confirmedHash ?? post.content_hash, savedAt: post.updated_at, sentHash: null })
        return 'sent'
      } catch (err) {
        return this.fail(err, { kind: 'title', hash: this.confirmedHash })
      } finally {
        this.busy -= 1
      }
    }

    const provided = this.deps.provide()
    if (provided.kind === 'hold') return 'stop'
    let norm: Normalized
    try {
      norm = this.deps.normalize(provided.doc)
    } catch (err) {
      this.halt('convert', describeConverterError(err))
      return 'stop'
    }
    const version = this.bodyVersion
    if (norm.hash === this.confirmedHash) {
      if (this.bodyVersion === version) this.bodyDirty = false
      this.deps.onSaved?.({ revision: this.baseRevision, contentHash: norm.hash, savedAt: this.lastSavedAt, sentHash: norm.hash })
      return 'sent'
    }
    const key = this.keyFor(norm.hash)
    this.busy += 1
    this.deps.onChange()
    try {
      const ack = await this.deps.putDraft(postId, { base_revision: this.baseRevision, document: norm.document, idempotency_key: key })
      this.baseRevision = ack.revision
      this.confirmedHash = ack.content_hash
      this.lastSavedAt = ack.saved_at
      this.keyed = null
      this.retryAttempt = 0
      if (this.bodyVersion === version) this.bodyDirty = false
      else this.firstDirtyAt = Date.now()
      this.deps.onSaved?.({ revision: ack.revision, contentHash: ack.content_hash, savedAt: ack.saved_at, sentHash: norm.hash })
      return 'sent'
    } catch (err) {
      return this.fail(err, { kind: 'body', hash: norm.hash, version })
    } finally {
      this.busy -= 1
    }
  }

  private fail(err: unknown, ctx: { kind: 'title' | 'body'; hash: string | null; version?: number } | null): StepResult {
    if (!(err instanceof ApiError)) {
      this.halt('error', '저장 중 알 수 없는 오류가 생겨 자동 저장을 멈췄습니다.')
      return 'stop'
    }
    if (err.status === 409 && err.code === 'REVISION_CONFLICT' && ctx) {
      const currentHash = detailString(err, 'current_content_hash')
      const currentRevision = detailNumber(err, 'current_revision')
      const sameBody = currentHash !== null && (currentHash === ctx.hash || (ctx.kind === 'body' && currentHash === this.confirmedHash))
      if (sameBody && currentRevision !== null) {
        // Nobody else changed the body I know about: continue from the server's revision (13.3).
        this.baseRevision = currentRevision
        if (ctx.kind === 'body' && currentHash === ctx.hash) {
          this.confirmedHash = ctx.hash
          if (this.bodyVersion === ctx.version) this.bodyDirty = false
          this.keyed = null
          this.deps.onSaved?.({ revision: currentRevision, contentHash: ctx.hash, savedAt: null, sentHash: ctx.hash })
        }
        return 'sent'
      }
      this.conflict = {
        currentRevision,
        currentContentHash: currentHash,
        currentUpdatedAt: detailString(err, 'current_updated_at'),
        baseRevision: detailNumber(err, 'base_revision'),
        myHash: ctx.hash,
      }
      this.cancelTimers()
      return 'stop'
    }
    if (err.status === 409 && err.code === 'A03_POST_TRASHED') {
      this.halt('trashed', FAIL_MESSAGES.A03_POST_TRASHED)
      return 'stop'
    }
    if (err.status === 401) {
      this.halt('auth', '로그인이 만료되었습니다. 작성한 내용은 이 브라우저에 보관되어 있으며 다시 로그인하면 복구할 수 있습니다.')
      return 'stop'
    }
    const transient = err.status === 0 || err.status === 429 || err.status >= 500
    if (transient) {
      const delays = this.timing.retryDelaysMs
      const fallback = delays[Math.min(this.retryAttempt, delays.length - 1)]
      const wait = err.status === 429 && err.retryAfterSeconds != null ? err.retryAfterSeconds * 1000 : fallback
      this.retryAttempt += 1
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        void this.exclusive(async () => this.afterStep(await this.step()))
      }, wait)
      return 'retry'
    }
    if (err.code === 'DUPLICATE_REQUEST') {
      this.keyed = null
      return 'sent'
    }
    const reasons = Array.isArray(err.details?.reasons) ? err.details.reasons : []
    const known =
      err.code === 'A06_ASSET_NOT_USABLE' && reasons.includes('KIND_MISMATCH')
        ? '이미지 자리에 파일 자료(PDF 등)가 들어 있어 자동 저장을 멈췄습니다. 그 항목을 지우고 첨부로 넣어 주세요.'
        : FAIL_MESSAGES[err.code]
    const reason: HaltReason = err.status === 422 || err.status === 413 ? 'invalid' : 'error'
    const where = err.details && typeof err.details.path === 'string' ? ` (위치: ${err.details.path})` : ''
    this.halt(reason, known ? `${known}${where}` : `${err.message}${where}`)
    return 'stop'
  }
}

type StepResult = 'sent' | 'noop' | 'retry' | 'stop'
