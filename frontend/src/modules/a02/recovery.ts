// Recovery buffer (MODULE_CONTRACTS.md 16.5). Document bodies live only in IndexedDB, never in LocalStorage.
import type { Document } from './model'

export interface RecoveryRecord {
  schema: 1
  env: string
  user_id: string
  /** Post UUID, or "new:<idempotency key of POST /posts>" for a post that does not exist yet. */
  post_key: string
  tab_id: string
  base_revision: number
  base_content_hash: string
  mode: 'RICH' | 'MARKDOWN'
  document: Document
  content_hash: string
  /** Unapplied Markdown source, or null. */
  markdown: string | null
  /** Unsaved title, or null. */
  title: string | null
  converter_version: string
  updated_at: string
}

export interface RecoveryStore {
  get(userId: string, postKey: string): Promise<RecoveryRecord | null>
  put(record: RecoveryRecord): Promise<void>
  delete(userId: string, postKey: string): Promise<void>
  list(userId: string): Promise<RecoveryRecord[]>
  deleteAll(userId: string): Promise<void>
}

export const RETENTION_DAYS = 30
export const MAX_RECORDS_PER_USER = 50

export class MemoryRecoveryStore implements RecoveryStore {
  readonly records = new Map<string, RecoveryRecord>()
  private key(userId: string, postKey: string) {
    return JSON.stringify([userId, postKey])
  }
  async get(userId: string, postKey: string) {
    const r = this.records.get(this.key(userId, postKey))
    return r ? structuredClone(r) : null
  }
  async put(record: RecoveryRecord) {
    this.records.set(this.key(record.user_id, record.post_key), structuredClone(record))
  }
  async delete(userId: string, postKey: string) {
    this.records.delete(this.key(userId, postKey))
  }
  async list(userId: string) {
    return [...this.records.values()].filter((r) => r.user_id === userId).map((r) => structuredClone(r))
  }
  async deleteAll(userId: string) {
    for (const [k, r] of this.records) if (r.user_id === userId) this.records.delete(k)
  }
}

const DB_VERSION = 1
const STORE = 'drafts'

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

/** Thin IndexedDB adapter: database "aibw-recovery-<env>", object store "drafts", key [user_id, post_key]. */
export class IndexedDbRecoveryStore implements RecoveryStore {
  private dbPromise: Promise<IDBDatabase> | null = null
  private readonly env: string
  private readonly factory: IDBFactory
  constructor(env: string, factory: IDBFactory) {
    this.env = env
    this.factory = factory
  }

  private db(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise((resolve, reject) => {
      const open = this.factory.open(`aibw-recovery-${this.env}`, DB_VERSION)
      open.onupgradeneeded = () => {
        const db = open.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: ['user_id', 'post_key'] })
      }
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error ?? new Error('IndexedDB open failed'))
      open.onblocked = () => reject(new Error('IndexedDB open blocked'))
    })
    return this.dbPromise
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db()).transaction(STORE, mode).objectStore(STORE)
  }

  async get(userId: string, postKey: string) {
    const r = await wrap((await this.store('readonly')).get([userId, postKey]))
    return (r as RecoveryRecord | undefined) ?? null
  }
  async put(record: RecoveryRecord) {
    await wrap((await this.store('readwrite')).put(record))
  }
  async delete(userId: string, postKey: string) {
    await wrap((await this.store('readwrite')).delete([userId, postKey]))
  }
  async list(userId: string) {
    const all = (await wrap((await this.store('readonly')).getAll())) as RecoveryRecord[]
    return all.filter((r) => r.user_id === userId)
  }
  async deleteAll(userId: string) {
    for (const r of await this.list(userId)) await this.delete(r.user_id, r.post_key)
  }
}

/** Store without persistence (private mode, jsdom). `usable` is false so the page can tell the user once. */
export interface StoreHandle {
  store: RecoveryStore
  usable: boolean
}

let shared: { env: string; handle: StoreHandle } | null = null

let override: RecoveryStore | null = null

/** Tests (jsdom has no IndexedDB) supply an in-memory store. */
export function setRecoveryStoreOverride(store: RecoveryStore | null): void {
  override = store
}

export function createRecoveryStore(env: string): StoreHandle {
  if (override) return { store: override, usable: true }
  if (shared?.env === env) return shared.handle
  let handle: StoreHandle
  if (typeof indexedDB === 'undefined') handle = { store: new MemoryRecoveryStore(), usable: false }
  else handle = { store: new IndexedDbRecoveryStore(env, indexedDB), usable: true }
  shared = { env, handle }
  return handle
}

export function resetSharedRecoveryStore(): void {
  shared = null
}

/** Records older than 30 days and the oldest beyond 50 per user are removed at app start. */
export async function pruneRecords(store: RecoveryStore, userId: string, now = Date.now()): Promise<number> {
  const records = (await store.list(userId)).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
  const cutoff = now - RETENTION_DAYS * 24 * 3600 * 1000
  let removed = 0
  for (const [i, r] of records.entries()) {
    if (i >= MAX_RECORDS_PER_USER || Date.parse(r.updated_at) < cutoff) {
      await store.delete(r.user_id, r.post_key)
      removed += 1
    }
  }
  return removed
}

/** Decision table of 16.5 when the server document S and a stored record R for the same key are both known. */
export type RecoveryAction = 'DELETE_SILENTLY' | 'OFFER_RESTORE' | 'COMPARE'

export function decideRecovery(
  record: RecoveryRecord,
  server: { revision: number; content_hash: string; title: string },
): RecoveryAction {
  const sameContent = record.content_hash === server.content_hash && record.markdown === null
  const titleUnsaved = record.title !== null && record.title !== server.title
  if (sameContent && !titleUnsaved) return 'DELETE_SILENTLY'
  if (record.base_revision === server.revision) return 'OFFER_RESTORE'
  return 'COMPARE'
}
