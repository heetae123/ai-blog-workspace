// Settings-side access to the editor's recovery buffer (MODULE_CONTRACTS 16.5: the screen settings have a "복구 기록 지우기" button).
// The buffer itself belongs to A02 (database `aibw-recovery-<env>`, store `drafts`, key [user_id, post_key]); this file only counts
// and deletes one user's records, so A10 can offer the button without importing A02.

export interface RecoveryAdmin {
  /** Number of stored records of this user. */
  count(userId: string): Promise<number>
  /** Removes every stored record of this user. */
  clear(userId: string): Promise<void>
  /** Removes this user's record of one post (key `[user_id, post_key]`, post_key = the post UUID). */
  deletePost(userId: string, postKey: string): Promise<void>
}

const STORE = 'drafts'

export function recoveryEnv(): string {
  return String(import.meta.env.VITE_AIBW_ENV ?? import.meta.env.MODE ?? 'test')
}

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

export function createIndexedDbRecoveryAdmin(env: string, factory: IDBFactory): RecoveryAdmin {
  let dbPromise: Promise<IDBDatabase> | null = null
  const db = () => {
    dbPromise ??= new Promise((resolve, reject) => {
      const open = factory.open(`aibw-recovery-${env}`, 1)
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: ['user_id', 'post_key'] })
      }
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error ?? new Error('IndexedDB open failed'))
      open.onblocked = () => reject(new Error('IndexedDB open blocked'))
    })
    return dbPromise
  }
  const mine = async (userId: string) => {
    const all = (await wrap((await db()).transaction(STORE, 'readonly').objectStore(STORE).getAll())) as { user_id: string; post_key: string }[]
    return all.filter((r) => r.user_id === userId)
  }
  return {
    count: async (userId) => (await mine(userId)).length,
    clear: async (userId) => {
      for (const r of await mine(userId)) await wrap((await db()).transaction(STORE, 'readwrite').objectStore(STORE).delete([r.user_id, r.post_key]))
    },
    deletePost: async (userId, postKey) => {
      await wrap((await db()).transaction(STORE, 'readwrite').objectStore(STORE).delete([userId, postKey]))
    },
  }
}

let override: RecoveryAdmin | null = null

/** Tests (jsdom has no IndexedDB) supply an in-memory implementation. */
export function setRecoveryAdminOverride(admin: RecoveryAdmin | null): void {
  override = admin
}

/** Null when the browser has no IndexedDB (nothing is stored then). */
export function getRecoveryAdmin(): RecoveryAdmin | null {
  if (override) return override
  return typeof indexedDB === 'undefined' ? null : createIndexedDbRecoveryAdmin(recoveryEnv(), indexedDB)
}
