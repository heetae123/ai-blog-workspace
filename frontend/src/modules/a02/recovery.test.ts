import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireEditLock } from './editLock'
import { createRecoveryStore, decideRecovery, IndexedDbRecoveryStore, MAX_RECORDS_PER_USER, MemoryRecoveryStore, pruneRecords, resetSharedRecoveryStore, type RecoveryRecord, type RecoveryStore } from './recovery'
import { POST_ID, textDoc } from './testkit'

const rec = (over: Partial<RecoveryRecord> = {}): RecoveryRecord => ({
  schema: 1,
  env: 'test',
  user_id: 'u1',
  post_key: POST_ID,
  tab_id: 't',
  base_revision: 1,
  base_content_hash: 'h0',
  mode: 'RICH',
  document: textDoc('a'),
  content_hash: 'h1',
  markdown: null,
  title: null,
  converter_version: '1',
  updated_at: new Date().toISOString(),
  ...over,
})

/** The smallest IDBFactory that the adapter needs: one database, one object store with an array key path. */
function fakeIndexedDb(): IDBFactory {
  const data = new Map<string, unknown>()
  const request = <T,>(run: () => T): IDBRequest<T> => {
    const r = { result: undefined as T, error: null, onsuccess: null as null | (() => void), onerror: null } as unknown as IDBRequest<T>
    queueMicrotask(() => {
      ;(r as { result: T }).result = run()
      ;(r.onsuccess as null | (() => void))?.()
    })
    return r
  }
  const keyOf = (k: unknown) => JSON.stringify(k)
  const store = {
    get: (k: unknown) => request(() => data.get(keyOf(k))),
    put: (v: RecoveryRecord) => request(() => void data.set(keyOf([v.user_id, v.post_key]), structuredClone(v))),
    delete: (k: unknown) => request(() => void data.delete(keyOf(k))),
    getAll: () => request(() => [...data.values()].map((v) => structuredClone(v))),
  }
  const db = { objectStoreNames: { contains: () => true }, createObjectStore: () => store, transaction: () => ({ objectStore: () => store }) }
  return {
    open: (name: string, version: number) => {
      expect(name).toBe('aibw-recovery-test')
      expect(version).toBe(1)
      const r = { result: db, error: null, onupgradeneeded: null, onsuccess: null as null | (() => void), onerror: null, onblocked: null } as unknown as IDBOpenDBRequest
      queueMicrotask(() => (r.onsuccess as null | (() => void))?.())
      return r
    },
  } as unknown as IDBFactory
}

describe.each<[string, () => RecoveryStore]>([
  ['memory store', () => new MemoryRecoveryStore()],
  ['IndexedDB adapter', () => new IndexedDbRecoveryStore('test', fakeIndexedDb())],
])('A02-R04 recovery store contract: %s', (_name, make) => {
  it('A02-R04 stores records per [user_id, post_key] and never shows another user\'s record', async () => {
    const s = make()
    await s.put(rec())
    await s.put(rec({ user_id: 'u2', content_hash: 'other' }))
    expect((await s.get('u1', POST_ID))?.content_hash).toBe('h1')
    expect((await s.get('u2', POST_ID))?.content_hash).toBe('other')
    expect((await s.list('u1')).map((r) => r.user_id)).toEqual(['u1'])
    await s.delete('u1', POST_ID)
    expect(await s.get('u1', POST_ID)).toBeNull()
    expect(await s.get('u2', POST_ID)).not.toBeNull()
  })

  it('A02-R04 prunes records older than 30 days and the oldest beyond 50 per user', async () => {
    const s = make()
    const now = Date.parse('2026-12-12T00:00:00Z')
    await s.put(rec({ post_key: 'old', updated_at: new Date(now - 31 * 86_400_000).toISOString() }))
    for (let i = 0; i < MAX_RECORDS_PER_USER + 3; i += 1) await s.put(rec({ post_key: `p${i}`, updated_at: new Date(now - i * 1000).toISOString() }))
    const removed = await pruneRecords(s, 'u1', now)
    expect(removed).toBe(4)
    const left = await s.list('u1')
    expect(left).toHaveLength(MAX_RECORDS_PER_USER)
    expect(left.find((r) => r.post_key === 'old')).toBeUndefined()
    expect(left.find((r) => r.post_key === `p${MAX_RECORDS_PER_USER + 2}`)).toBeUndefined()
  })

  it('A02-R04 "복구 기록 지우기" removes every record of the user only', async () => {
    const s = make()
    await s.put(rec({ post_key: 'a' }))
    await s.put(rec({ post_key: 'b' }))
    await s.put(rec({ user_id: 'u2' }))
    await s.deleteAll('u1')
    expect(await s.list('u1')).toHaveLength(0)
    expect(await s.list('u2')).toHaveLength(1)
  })
})

describe('A02-R04 recovery decision table (16.5)', () => {
  const server = { revision: 5, content_hash: 'S', title: '제목' }
  it('A02-R04 same hash and no unapplied Markdown: delete silently', () => {
    expect(decideRecovery(rec({ content_hash: 'S', base_revision: 2 }), server)).toBe('DELETE_SILENTLY')
  })
  it('A02-R04 same base revision: offer recovery', () => {
    expect(decideRecovery(rec({ content_hash: 'X', base_revision: 5 }), server)).toBe('OFFER_RESTORE')
  })
  it('A02-R04 different base revision: comparison screen, never an automatic recovery', () => {
    expect(decideRecovery(rec({ content_hash: 'X', base_revision: 4 }), server)).toBe('COMPARE')
  })
  it('A02-R04 same hash but an unapplied Markdown source or an unsaved title still counts as a difference', () => {
    expect(decideRecovery(rec({ content_hash: 'S', base_revision: 5, markdown: '# x' }), server)).toBe('OFFER_RESTORE')
    expect(decideRecovery(rec({ content_hash: 'S', base_revision: 5, title: '새 제목' }), server)).toBe('OFFER_RESTORE')
  })
})

describe('A02-R04 store selection', () => {
  afterEach(() => resetSharedRecoveryStore())
  it('A02-R04 without IndexedDB (jsdom, private mode) the page runs with an in-memory store and says it is not persistent', () => {
    const handle = createRecoveryStore('test')
    expect(handle.usable).toBe(false)
    expect(handle.store).toBeInstanceOf(MemoryRecoveryStore)
  })
})

// ---- one tab edits a post (Web Locks + BroadcastChannel) ----

class FakeLocks {
  held = new Map<string, { release: () => void; abort: (e: Error) => void }>()
  request(name: string, options: { ifAvailable?: boolean; steal?: boolean }, cb: (lock: unknown) => Promise<void> | void): Promise<unknown> {
    const holder = this.held.get(name)
    if (holder && options.ifAvailable) return Promise.resolve(cb(null))
    return new Promise((resolve, reject) => {
      if (holder && options.steal) {
        holder.abort(new DOMException('stolen', 'AbortError'))
        this.held.delete(name)
      }
      const work = cb({ name })
      Promise.resolve(work).then(resolve, reject)
      let releaseFn = () => undefined as void
      const done = new Promise<void>((r) => (releaseFn = r))
      void done
      // Release when the callback's promise settles.
      Promise.resolve(work).finally(() => {
        if (this.held.get(name)?.release === entry.release) this.held.delete(name)
      })
      const entry = { release: releaseFn, abort: (e: Error) => reject(e) }
      this.held.set(name, entry)
    })
  }
}

class FakeChannel {
  static all = new Set<FakeChannel>()
  listeners = new Set<(e: MessageEvent) => void>()
  name: string
  constructor(name: string) {
    this.name = name
    FakeChannel.all.add(this)
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) if (c !== this && c.name === this.name) for (const l of c.listeners) l({ data } as MessageEvent)
  }
  addEventListener(_t: string, l: (e: MessageEvent) => void) {
    this.listeners.add(l)
  }
  removeEventListener(_t: string, l: (e: MessageEvent) => void) {
    this.listeners.delete(l)
  }
  close() {
    FakeChannel.all.delete(this)
  }
}

describe('A02-R04 one-tab editing lock', () => {
  let locks: FakeLocks
  beforeEach(() => {
    locks = new FakeLocks()
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
    vi.stubGlobal('BroadcastChannel', FakeChannel)
  })
  afterEach(() => {
    delete (navigator as unknown as { locks?: unknown }).locks
    vi.unstubAllGlobals()
    vi.useRealTimers()
    FakeChannel.all.clear()
  })

  const opts = (over: Record<string, unknown> = {}) => ({ env: 'test', userId: 'u1', postId: POST_ID, onTakeoverRequested: async () => undefined, onLost: () => undefined, ...over })

  it('A02-R04 the second tab for the same post gets no lock (read-only); another post is unaffected', async () => {
    const a = await acquireEditLock(opts())
    const b = await acquireEditLock(opts())
    const other = await acquireEditLock(opts({ postId: '30000000-0000-4000-8000-0000000000bb' }))
    expect(a.acquired).toBe(true)
    expect(b.acquired).toBe(false)
    expect(other.acquired).toBe(true)
    expect(locks.held.has(`aibw:test:edit:u1:${POST_ID}`)).toBe(true)
  })

  it('A02-R04 "이 탭에서 편집": the holder saves, releases and the asking tab takes over', async () => {
    const order: string[] = []
    let a!: Awaited<ReturnType<typeof acquireEditLock>>
    a = await acquireEditLock(
      opts({
        onTakeoverRequested: async () => {
          order.push('save')
        },
        onLost: () => order.push('lost'),
      }),
    )
    const b = await acquireEditLock(opts())
    expect(b.acquired).toBe(false)
    const got = await b.takeOver()
    expect(got).toBe(true)
    expect(b.acquired).toBe(true)
    expect(a.acquired).toBe(false)
    expect(order).toEqual(['save', 'lost'])
  })

  it('A02-R04 without an answer within 3 seconds the asking tab steals the lock', async () => {
    vi.useFakeTimers()
    const lostA = vi.fn()
    const a = await acquireEditLock(opts({ onTakeoverRequested: () => new Promise<void>(() => undefined), onLost: lostA }))
    const b = await acquireEditLock(opts())
    const pending = b.takeOver()
    await vi.advanceTimersByTimeAsync(3000)
    expect(await pending).toBe(true)
    expect(b.acquired).toBe(true)
    expect(a.acquired).toBe(false)
    expect(lostA).toHaveBeenCalled()
  })

  it('A02-R04 browsers without Web Locks work without a lock (the server 409 is the last defence)', async () => {
    delete (navigator as unknown as { locks?: unknown }).locks
    const lock = await acquireEditLock(opts())
    expect(lock.acquired).toBe(true)
    expect(lock.unsupported).toBe(true)
  })
})
