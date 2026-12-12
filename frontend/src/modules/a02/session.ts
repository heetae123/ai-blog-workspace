// Editor session: the document, modes, autosave queue, recovery buffer and navigation guard of one post
// (MODULE_CONTRACTS.md 16.1 to 16.6). Framework independent so the rules can be tested with fake timers.
import { ApiError } from '../../shared/api/client'
import type { NavigationGuard } from '../../app/registry/types'
import * as api from './api'
import type { DocumentSnapshot, Post } from './api'
import {
  CONVERTER_VERSION,
  emptyDocument,
  fromMarkdown,
  hashOf,
  isEmptyDocument,
  normalize,
  significantWarnings,
  toDocument,
  toMarkdown,
  type ConversionResult,
  type DocNode,
  type Document,
  type Violation,
  type Warning,
} from './model'
import { decideRecovery, type RecoveryRecord, type RecoveryStore } from './recovery'
import { DraftSaver, type ConflictInfo, type HaltReason, type Provided, type SaverStatus, type SaverTiming } from './saver'

export type Mode = 'RICH' | 'MARKDOWN' | 'PREVIEW'
export type EditMode = 'RICH' | 'MARKDOWN'
export type ReadOnlyReason = 'trashed' | 'invalid' | 'locked'

export interface PendingMarkdown {
  sourceHash: string
  warnings: Warning[]
  blocked: boolean
}

export type Dialog =
  | { type: 'loss'; warnings: Warning[]; roundTripMismatch: boolean; markdown: string }
  | { type: 'apply'; pending: PendingMarkdown; target: 'RICH' | null; reconfirm: boolean }
  | { type: 'recover'; record: RecoveryRecord }
  | null

export interface ConflictView {
  kind: 'save' | 'stale-recovery'
  /** My body, title and (when edited as Markdown) source. */
  mine: { document: Document; title: string; markdown: string | null }
  /** Latest server version; null while loading or when it could not be read. */
  server: { revision: number; savedAt: string | null; document: Document; title: string; contentHash: string } | null
  loading: boolean
  error: string | null
  busy: boolean
}

export interface SessionState {
  postId: string | null
  title: string
  revision: number | null
  trashed: boolean
  view: Mode
  editMode: EditMode
  doc: Document
  /** Changes whenever the rich editor must reload its content from `doc` (new instance, fresh undo history). */
  docEpoch: number
  readOnly: ReadOnlyReason | null
  violations: Violation[]
  markdown: string
  mdApplied: string
  mdPending: PendingMarkdown | null
  mdLossyUntouched: boolean
  mdUnapplied: boolean
  dialog: Dialog
  conflict: ConflictView | null
  saver: { status: SaverStatus; haltReason: HaltReason | null; haltMessage: string; retryAttempt: number; lastSavedAt: string | null }
  /** True after at least one successful save in this session. */
  savedInSession: boolean
  dirty: boolean
  notice: string | null
  savedAsNewPostId: string | null
  recoveryFailed: boolean
  source: { source: string; verifiedAt: string | null; recheck: string | null } | null
}

export interface SessionOptions {
  userId: string
  env: string
  store: RecoveryStore
  tabId?: string
  /** Existing post. */
  post?: Post
  snapshot?: DocumentSnapshot
  /** New post: the idempotency key of this visit's POST /posts (also the recovery key `new:<key>`). */
  newPostKey?: string
  /** Pre-filled content for a recovered new post. */
  initial?: { title: string; document: Document; markdown?: string | null }
  readOnly?: ReadOnlyReason | null
  violations?: Violation[]
  timing?: SaverTiming
  recoveryDebounceMs?: number
  newKey?: () => string
  onCreated?: (post: Post) => void
}

function defaultKey(): string {
  return api.newKey()
}

function fromMarkdownSafe(text: string): ConversionResult | null {
  try {
    return fromMarkdown(text)
  } catch {
    return null
  }
}

export class EditorSession {
  private s: SessionState
  private readonly listeners = new Set<() => void>()
  readonly saver: DraftSaver
  private readonly opts: SessionOptions
  private readonly tabId: string
  private postKey: string
  private recordTimer: ReturnType<typeof setTimeout> | null = null
  private discarded = false
  /** The login ended: whatever is in the recovery buffer must survive a leave (16.4, 401 row). */
  private sessionExpired = false
  private disposed = false
  private mdChanged = false
  private lastStatus: SaverStatus = 'clean'
  private creating = false
  private readonly newKey: () => string
  private readonly onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') this.flushRecord()
  }
  private readonly onPageHide = () => this.flushRecord()

  constructor(opts: SessionOptions) {
    this.opts = opts
    this.newKey = opts.newKey ?? defaultKey
    this.tabId = opts.tabId ?? this.newKey()
    const post = opts.post
    this.postKey = post ? post.id : `new:${opts.newPostKey ?? this.newKey()}`
    const initialDoc = opts.snapshot?.document ?? opts.initial?.document ?? emptyDocument()
    this.s = {
      postId: post?.id ?? null,
      title: opts.initial?.title ?? post?.title ?? '',
      revision: post?.revision ?? null,
      trashed: post?.trashed ?? false,
      view: 'RICH',
      editMode: 'RICH',
      doc: initialDoc,
      docEpoch: 0,
      readOnly: opts.readOnly ?? (post?.trashed ? 'trashed' : null),
      violations: opts.violations ?? [],
      markdown: '',
      mdApplied: '',
      mdPending: null,
      mdLossyUntouched: false,
      mdUnapplied: false,
      dialog: null,
      conflict: null,
      saver: { status: 'clean', haltReason: null, haltMessage: '', retryAttempt: 0, lastSavedAt: null },
      savedInSession: false,
      dirty: false,
      notice: null,
      savedAsNewPostId: null,
      recoveryFailed: false,
      source: opts.snapshot ? { source: opts.snapshot.source, verifiedAt: opts.snapshot.verified_at ?? null, recheck: opts.snapshot.recheck ?? null } : null,
    }
    this.saver = new DraftSaver(
      {
        putDraft: (id, body) => api.putDraft(id, body),
        patchTitle: (id, title, base) => api.patchTitle(id, title, base),
        createPost: opts.post ? undefined : () => api.createPost({ title: this.s.title, idempotency_key: this.postKey.replace(/^new:/, '') }),
        provide: () => this.provide(),
        normalize,
        newKey: this.newKey,
        onSaved: (info) => this.onSaved(info.revision),
        onCreated: (p) => this.onCreated(p),
        onChange: () => this.refresh(),
      },
      { postId: post?.id ?? null, revision: post?.revision ?? 0, contentHash: opts.snapshot?.content_hash ?? post?.content_hash ?? null },
      opts.timing,
    )
    if (opts.initial) {
      // A recovered new post carries unsaved content from the start (an unapplied Markdown source too: 16.3, 16.5).
      if (opts.initial.markdown != null) this.s = { ...this.s, ...this.markdownMode(opts.initial.document, opts.initial.markdown) }
      this.saver.touch()
      if (opts.initial.title) this.saver.touchTitle(opts.initial.title)
      void this.saver.kick()
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.onPageHide)
    this.refresh()
  }

  // ---- store ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  getSnapshot = (): SessionState => this.s

  private set(patch: Partial<SessionState>): void {
    this.s = { ...this.s, ...patch }
    this.emit()
  }
  private emit(): void {
    for (const l of [...this.listeners]) l()
  }

  /** Recompute the fields derived from the saver and Markdown state. */
  private refresh(): void {
    if (this.disposed) return
    const sv = this.saver
    const mdUnapplied = this.s.editMode === 'MARKDOWN' && !this.s.mdLossyUntouched && this.s.markdown !== this.s.mdApplied
    const active = !this.s.readOnly && !this.discarded
    const dirty = active && (sv.dirty || mdUnapplied)
    this.s = {
      ...this.s,
      mdUnapplied,
      dirty,
      revision: sv.postId ? sv.baseRevision : this.s.revision,
      saver: { status: sv.status, haltReason: sv.haltReason, haltMessage: sv.haltMessage, retryAttempt: sv.retryAttempt, lastSavedAt: sv.lastSavedAt },
    }
    const status = sv.status
    if (status !== this.lastStatus) {
      this.lastStatus = status
      // A failed or stopped save must not wait for the 0.5 s timer: the body goes to the buffer now (16.4, 16.5).
      if (status === 'retrying' || status === 'halted' || status === 'conflict') queueMicrotask(() => this.flushRecord())
    }
    if (sv.haltReason === 'trashed' && this.s.readOnly === null) this.s = { ...this.s, readOnly: 'trashed', trashed: true }
    if (sv.conflict && !this.s.conflict) void this.openConflict('save', sv.conflict)
    this.emit()
  }

  // ---- document input ----

  /** Called by the rich editor after every content change. */
  editorChanged(json: DocNode): void {
    if (this.s.readOnly || this.disposed) return
    const doc = toDocument(json)
    this.s = { ...this.s, doc }
    this.saver.touch()
    this.scheduleRecord()
    this.maybeCreate()
    this.refresh()
  }

  setTitle(title: string): void {
    if (this.s.readOnly || this.disposed) return
    this.s = { ...this.s, title }
    this.saver.touchTitle(title)
    this.scheduleRecord()
    this.maybeCreate()
    this.refresh()
  }

  setMarkdown(text: string): void {
    if (this.s.readOnly || this.disposed || this.s.editMode !== 'MARKDOWN') return
    this.s = { ...this.s, markdown: text, mdLossyUntouched: false, mdPending: text === this.s.mdApplied ? null : this.s.mdPending }
    this.saver.touch()
    this.scheduleRecord()
    this.maybeCreate()
    this.refresh()
  }

  /** State fields of a Markdown session whose source `markdown` was never applied to `document`. */
  private markdownMode(document: Document, markdown: string): Partial<SessionState> {
    let applied = ''
    try {
      applied = toMarkdown(document).content ?? ''
    } catch {
      applied = ''
    }
    return { view: 'MARKDOWN', editMode: 'MARKDOWN', markdown, mdApplied: applied, mdPending: null, mdLossyUntouched: false }
  }

  private hasContent(): boolean {
    return this.s.title.trim() !== '' || !isEmptyDocument(this.s.doc) || (this.s.editMode === 'MARKDOWN' && this.s.markdown.trim() !== '' && !this.s.mdLossyUntouched)
  }

  /** A new post is created on the first input, with this visit's idempotency key (13.8). */
  private maybeCreate(): void {
    if (this.saver.postId !== null || this.creating || !this.opts.newPostKey || !this.hasContent()) return
    this.creating = true
    void this.saver.kick().finally(() => {
      this.creating = false
    })
  }

  private onCreated(post: Post): void {
    const oldKey = this.postKey
    this.postKey = post.id
    this.s = { ...this.s, postId: post.id, revision: post.revision }
    void this.opts.store.delete(this.opts.userId, oldKey).catch(() => undefined)
    this.opts.onCreated?.(post)
  }

  private onSaved(revision: number): void {
    this.s = { ...this.s, savedInSession: true, revision }
    // After the request settled (busy is released right after this callback), the buffer is cleaned or refreshed.
    queueMicrotask(() => this.syncRecord())
  }

  // ---- Markdown mode (16.3) ----

  private provide(): Provided {
    if (this.s.editMode !== 'MARKDOWN') return { kind: 'doc', doc: this.s.doc }
    if (this.s.mdLossyUntouched || this.s.markdown === this.s.mdApplied) return { kind: 'doc', doc: this.s.doc }
    const result = fromMarkdownSafe(this.s.markdown)
    if (!result || result.blocked || !result.document || significantWarnings(result.warnings).length > 0) {
      const pending: PendingMarkdown = {
        sourceHash: result?.source_hash ?? '',
        warnings: result ? significantWarnings(result.warnings) : [],
        blocked: result?.blocked ?? true,
      }
      this.s = { ...this.s, mdPending: pending }
      return { kind: 'hold' }
    }
    this.mdChanged = true
    this.s = { ...this.s, doc: result.document, mdApplied: this.s.markdown, mdPending: null }
    return { kind: 'doc', doc: result.document }
  }

  requestMode(target: Mode): void {
    if (this.disposed) return
    if (target === 'PREVIEW') {
      this.set({ view: 'PREVIEW' })
      return
    }
    if (target === this.s.editMode) {
      this.set({ view: target })
      return
    }
    if (target === 'MARKDOWN') this.richToMarkdown()
    else this.markdownToRich()
  }

  private richToMarkdown(): void {
    let result: ConversionResult
    let back: ConversionResult
    try {
      result = toMarkdown(this.s.doc)
      back = fromMarkdown(result.content ?? '')
    } catch {
      this.set({ notice: '글을 Markdown으로 바꾸지 못했습니다. 내용이 너무 크거나 형식이 올바르지 않습니다.' })
      return
    }
    const text = result.content ?? ''
    const warnings = significantWarnings(result.warnings)
    const mine = hashOf(this.s.doc)
    const mismatch = !back.document || hashOf(back.document) !== mine
    if (result.blocked || warnings.length > 0 || mismatch) {
      this.set({ dialog: { type: 'loss', warnings, roundTripMismatch: mismatch && warnings.length === 0, markdown: text } })
      return
    }
    this.enterMarkdown(text, false)
  }

  private enterMarkdown(text: string, lossy: boolean): void {
    this.mdChanged = false
    this.set({ view: 'MARKDOWN', editMode: 'MARKDOWN', markdown: text, mdApplied: text, mdPending: null, mdLossyUntouched: lossy, dialog: null })
    this.refresh()
  }

  /** The user accepted the loss warning ("전환"). The source stays unapplied until its first edit. */
  approveLoss(): void {
    const d = this.s.dialog
    if (d?.type !== 'loss') return
    this.enterMarkdown(d.markdown, true)
  }

  private markdownToRich(): void {
    if (this.s.mdUnapplied) {
      this.provide() // auto-apply when only INFO notes exist
      this.refresh()
      if (this.s.mdUnapplied) {
        const pending = this.s.mdPending ?? { sourceHash: '', warnings: [], blocked: true }
        this.set({ dialog: { type: 'apply', pending, target: 'RICH', reconfirm: false } })
        return
      }
    }
    this.leaveMarkdown()
  }

  private leaveMarkdown(): void {
    const reload = this.mdChanged
    this.mdChanged = false
    this.set({
      view: 'RICH',
      editMode: 'RICH',
      markdown: '',
      mdApplied: '',
      mdPending: null,
      mdLossyUntouched: false,
      dialog: null,
      docEpoch: reload ? this.s.docEpoch + 1 : this.s.docEpoch,
      notice: reload ? 'Markdown의 변경을 적용했습니다. 이 시점부터 실행 취소 이력은 새로 시작됩니다.' : this.s.notice,
    })
    this.refresh()
  }

  /** "적용": show the warnings (dialog), then apply once approved. */
  requestApply(): void {
    if (!this.s.mdUnapplied) return
    this.provide()
    this.refresh()
    if (!this.s.mdUnapplied) {
      this.set({ notice: 'Markdown의 변경을 적용했습니다. 이 시점부터 실행 취소 이력은 새로 시작됩니다.' })
      return
    }
    const pending = this.s.mdPending ?? { sourceHash: '', warnings: [], blocked: true }
    this.set({ dialog: { type: 'apply', pending, target: null, reconfirm: false } })
  }

  /** Approve the applied warnings. When the source changed since they were shown the user must confirm again. */
  approveApply(): void {
    const d = this.s.dialog
    if (d?.type !== 'apply') return
    const result = fromMarkdownSafe(this.s.markdown)
    if (!result || result.blocked || !result.document) {
      this.set({ dialog: { ...d, pending: { sourceHash: result?.source_hash ?? '', warnings: result ? significantWarnings(result.warnings) : [], blocked: true }, reconfirm: true } })
      return
    }
    if (result.source_hash !== d.pending.sourceHash) {
      const pending = { sourceHash: result.source_hash, warnings: significantWarnings(result.warnings), blocked: false }
      this.set({ mdPending: pending, dialog: { ...d, pending, reconfirm: true } })
      return
    }
    this.mdChanged = true
    this.s = { ...this.s, doc: result.document, mdApplied: this.s.markdown, mdPending: null, dialog: null }
    this.saver.touch()
    this.scheduleRecord()
    this.refresh()
    if (d.target === 'RICH') this.leaveMarkdown()
    else this.set({ notice: 'Markdown의 변경을 적용했습니다. 이 시점부터 실행 취소 이력은 새로 시작됩니다.' })
  }

  /** "되돌리기": the source returns to the Markdown of the last applied document. */
  revertMarkdown(): void {
    let text = this.s.mdApplied
    try {
      text = toMarkdown(this.s.doc).content ?? text
    } catch {
      // keep the last applied text
    }
    this.set({ markdown: text, mdApplied: text, mdPending: null, mdLossyUntouched: false, dialog: null })
    this.refresh()
    this.scheduleRecord()
  }

  cancelDialog(): void {
    if (this.s.dialog?.type === 'recover') return
    this.set({ dialog: null })
  }

  clearNotice(): void {
    this.set({ notice: null })
  }

  // ---- saving and the navigation guard (16.4) ----

  async saveDraft(): Promise<{ ok: boolean; revision?: number }> {
    if (this.s.readOnly) return { ok: false }
    if (this.s.editMode === 'MARKDOWN' && this.s.mdUnapplied) {
      this.saver.touch()
    }
    const result = await this.saver.flush()
    this.refresh()
    if (!result.ok || this.s.mdUnapplied) return { ok: false }
    this.syncRecord()
    return result.revision === null ? { ok: true } : { ok: true, revision: result.revision }
  }

  /** A01 reported that the session ended (or a save failed with 401): leaving must keep the recovery record (16.4). */
  markSessionExpired(): void {
    if (this.disposed || this.sessionExpired) return
    this.sessionExpired = true
    this.flushRecord()
  }

  private keepsRecord(): boolean {
    return this.sessionExpired || this.saver.haltReason === 'auth'
  }

  /** Synchronous: drop the in-memory changes and start deleting the recovery record (not after a 401: the record stays). */
  discard(): void {
    const keep = this.keepsRecord()
    if (keep) {
      this.sessionExpired = true
      if (this.recordTimer) clearTimeout(this.recordTimer)
      this.recordTimer = null
      if (this.recordNeeded()) this.syncRecord()
    }
    this.discarded = true
    this.saver.reset()
    if (this.recordTimer) clearTimeout(this.recordTimer)
    this.recordTimer = null
    if (!keep) void this.opts.store.delete(this.opts.userId, this.postKey).catch(() => undefined)
    this.s = { ...this.s, mdLossyUntouched: true }
    this.refresh()
  }

  getGuard(): NavigationGuard {
    return { dirty: this.s.dirty, saveDraft: () => this.saveDraft(), discard: () => this.discard() }
  }

  // ---- recovery buffer (16.5) ----

  private recordNeeded(): boolean {
    if (this.discarded || this.s.readOnly) return false
    if (this.saver.postId === null) return this.hasContent()
    return this.saver.dirty || this.s.mdUnapplied
  }

  private buildRecord(): RecoveryRecord {
    let hash = ''
    let document = this.s.doc
    try {
      const n = normalize(this.s.doc)
      hash = n.hash
      document = n.document
    } catch {
      // keep the raw document in the buffer
    }
    return {
      schema: 1,
      env: this.opts.env,
      user_id: this.opts.userId,
      post_key: this.postKey,
      tab_id: this.tabId,
      base_revision: this.saver.baseRevision,
      base_content_hash: this.saver.confirmedHash ?? '',
      mode: this.s.editMode,
      document,
      content_hash: hash,
      markdown: this.s.mdUnapplied ? this.s.markdown : null,
      title: this.saver.unsavedTitle ?? (this.saver.postId === null && this.s.title ? this.s.title : null),
      converter_version: CONVERTER_VERSION,
      updated_at: new Date().toISOString(),
    }
  }

  private scheduleRecord(): void {
    if (this.recordTimer) clearTimeout(this.recordTimer)
    this.recordTimer = setTimeout(() => {
      this.recordTimer = null
      this.syncRecord()
    }, this.opts.recoveryDebounceMs ?? 500)
  }

  /** Writes the buffer while there is something unsaved, deletes it when the server has everything. */
  private syncRecord(): void {
    if (this.disposed) return
    const { store, userId } = this.opts
    const needed = this.recordNeeded()
    if (!needed && this.sessionExpired) return // after a 401 the buffer is only ever added to, never cleaned
    const op = needed ? store.put(this.buildRecord()) : store.delete(userId, this.postKey)
    void op.catch(() => {
      if (!this.s.recoveryFailed) this.set({ recoveryFailed: true })
    })
  }

  private flushRecord(): void {
    if (this.recordTimer) clearTimeout(this.recordTimer)
    this.recordTimer = null
    if (this.recordNeeded()) this.syncRecord()
  }

  /** Looks for a stored record for this key (16.5 table). Existing posts only. */
  async checkRecovery(): Promise<void> {
    if (!this.opts.post || !this.opts.snapshot || this.s.readOnly) return
    let record: RecoveryRecord | null = null
    try {
      record = await this.opts.store.get(this.opts.userId, this.postKey)
    } catch {
      return
    }
    if (!record || record.tab_id === this.tabId) return
    const action = decideRecovery(record, { revision: this.opts.snapshot.revision, content_hash: this.opts.snapshot.content_hash, title: this.opts.post.title })
    if (action === 'DELETE_SILENTLY') {
      void this.opts.store.delete(this.opts.userId, this.postKey).catch(() => undefined)
    } else if (action === 'OFFER_RESTORE') {
      this.set({ dialog: { type: 'recover', record } })
    } else {
      this.set({
        conflict: {
          kind: 'stale-recovery',
          mine: { document: record.document, title: record.title ?? this.opts.post.title, markdown: record.markdown },
          server: { revision: this.opts.snapshot.revision, savedAt: this.opts.snapshot.saved_at, document: this.opts.snapshot.document, title: this.opts.post.title, contentHash: this.opts.snapshot.content_hash },
          loading: false,
          error: null,
          busy: false,
        },
      })
    }
  }

  /** "복구": the stored body and title become the (unsaved) current state; the base stays the server revision. */
  restoreRecord(): void {
    const d = this.s.dialog
    if (d?.type !== 'recover') return
    const r = d.record
    this.s = { ...this.s, dialog: null, doc: r.document, docEpoch: this.s.docEpoch + 1, title: r.title ?? this.s.title }
    if (r.markdown !== null) this.s = { ...this.s, ...this.markdownMode(r.document, r.markdown) }
    this.saver.touch()
    if (r.title !== null) this.saver.touchTitle(r.title)
    this.scheduleRecord()
    this.refresh()
  }

  discardRecord(): void {
    const d = this.s.dialog
    if (d?.type !== 'recover') return
    void this.opts.store.delete(this.opts.userId, this.postKey).catch(() => undefined)
    this.set({ dialog: null })
  }

  // ---- conflict screen (16.6) ----

  private async openConflict(kind: 'save', info: ConflictInfo): Promise<void> {
    void info
    this.s = {
      ...this.s,
      conflict: { kind, mine: { document: this.s.doc, title: this.s.title, markdown: this.s.mdUnapplied ? this.s.markdown : null }, server: null, loading: true, error: null, busy: false },
    }
    // The body must stay in the buffer while no choice is made.
    this.syncRecord()
    this.emit()
    const id = this.saver.postId
    if (!id) return
    try {
      const [post, snap] = await Promise.all([api.getPost(id), api.getDocument(id)])
      const conflict = this.s.conflict
      if (conflict) this.set({ conflict: { ...conflict, loading: false, server: { revision: snap.revision, savedAt: snap.saved_at, document: snap.document, title: post.title, contentHash: snap.content_hash } } })
    } catch (err) {
      const conflict = this.s.conflict
      if (conflict) this.set({ conflict: { ...conflict, loading: false, error: err instanceof ApiError ? err.message : '서버의 최신 글을 불러오지 못했습니다.' } })
    }
  }

  /** (1) Use the server version; my changes and the buffer are dropped. */
  useServerVersion(): void {
    const c = this.s.conflict
    if (!c?.server || !this.saver.postId) return
    const server = c.server
    this.saver.adoptServer(server.revision, server.contentHash)
    void this.opts.store.delete(this.opts.userId, this.postKey).catch(() => undefined)
    this.s = {
      ...this.s,
      conflict: null,
      doc: server.document,
      title: server.title,
      docEpoch: this.s.docEpoch + 1,
      view: 'RICH',
      editMode: 'RICH',
      markdown: '',
      mdApplied: '',
      mdPending: null,
      mdLossyUntouched: false,
      notice: '서버의 최신 글로 바꿨습니다.',
    }
    this.refresh()
  }

  /** (2) Overwrite the server version with my body (the base revision becomes the server's current one). */
  async overwriteWithMine(): Promise<void> {
    const c = this.s.conflict
    if (!c) return
    this.set({ conflict: { ...c, busy: true } })
    if (c.kind === 'stale-recovery') {
      const server = c.server
      if (server) this.saver.adoptServer(server.revision, server.contentHash)
      this.s = { ...this.s, conflict: null, doc: c.mine.document, title: c.mine.title, docEpoch: this.s.docEpoch + 1 }
      // An unapplied Markdown source comes back as the editor's source, never dropped (16.3).
      if (c.mine.markdown !== null) this.s = { ...this.s, ...this.markdownMode(c.mine.document, c.mine.markdown) }
      this.saver.touch()
      if (c.mine.title !== server?.title) this.saver.touchTitle(c.mine.title)
      const result = await this.saver.flush()
      this.set({ notice: result.ok ? '내 본문으로 덮어썼습니다. 이전 서버본은 이전 수정본으로 남습니다.' : null })
      this.refresh()
      return
    }
    // Keep the local body (a Markdown source that was not applied stays in the buffer).
    const result = await this.saver.overwrite()
    if (result.ok) this.set({ conflict: null, notice: '내 본문으로 덮어썼습니다. 이전 서버본은 이전 수정본으로 남습니다.' })
    else this.set({ conflict: this.s.conflict ? { ...this.s.conflict, busy: false } : null })
    this.refresh()
  }

  /** (3) Save my body as a new post and reopen the current post as the server has it. */
  async saveMineAsNewPost(): Promise<void> {
    const c = this.s.conflict
    if (!c) return
    this.set({ conflict: { ...c, busy: true, error: null } })
    try {
      let mineDoc = c.mine.document
      if (c.mine.markdown !== null) {
        // The unapplied Markdown source is what "my body" means here (the screen previews it the same way).
        const converted = fromMarkdownSafe(c.mine.markdown)
        if (!converted || converted.blocked || !converted.document) throw new Error('MARKDOWN_NOT_CONVERTIBLE')
        mineDoc = converted.document
      }
      const n = normalize(mineDoc)
      const created = await api.createPost({ title: c.mine.title ? `${c.mine.title} (내 변경)`.slice(0, 250) : '', idempotency_key: this.newKey() })
      await api.putDraft(created.id, { base_revision: created.revision, document: n.document, idempotency_key: this.newKey() })
      this.s = { ...this.s, savedAsNewPostId: created.id }
      if (c.server) this.useServerVersion()
      else this.set({ conflict: null })
      this.set({ notice: '내 본문을 새 글로 저장했습니다.' })
    } catch (err) {
      const conflict = this.s.conflict
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error && err.message === 'MARKDOWN_NOT_CONVERTIBLE'
            ? 'Markdown 원문을 글로 바꾸지 못해 새 글로 저장할 수 없습니다. 원문은 이 브라우저에 보관되어 있습니다.'
            : '새 글로 저장하지 못했습니다.'
      if (conflict) this.set({ conflict: { ...conflict, busy: false, error: message } })
    }
  }

  // ---- lifecycle ----

  /** The editor rejected the stored content (enableContentCheck): open read-only, never auto-save it (9.1). */
  markInvalid(message: string): void {
    this.set({ readOnly: 'invalid', violations: [...this.s.violations, { path: '', code: 'EDITOR_CONTENT_ERROR', message }] })
    this.refresh()
  }

  /** Another tab took over editing, or this tab got the lock. */
  setLocked(locked: boolean): void {
    this.set({ readOnly: locked ? 'locked' : this.s.trashed ? 'trashed' : null })
    this.refresh()
  }

  dispose(): void {
    if (this.recordTimer) clearTimeout(this.recordTimer)
    this.recordTimer = null
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility)
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.onPageHide)
    this.flushRecord()
    this.disposed = true
    this.saver.dispose()
    this.listeners.clear()
  }
}
