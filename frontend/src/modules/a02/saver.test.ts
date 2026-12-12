import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { normalize, type Document } from './model'
import { DraftSaver, type SaverDeps } from './saver'
import { ackFixture, hashOfText, POST_ID, postFixture, textDoc } from './testkit'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup(opts: { confirmed?: string | null; revision?: number } = {}) {
  let current: Document = textDoc('안녕')
  const calls: { base: number; hash: string; key: string; at: number }[] = []
  const gates: (() => void)[] = []
  const state = { fail: null as null | (() => Error), hold: false, revision: opts.revision ?? 3 }
  const deps: SaverDeps = {
    putDraft: vi.fn(async (_id, body) => {
      const hash = normalize(body.document).hash
      calls.push({ base: body.base_revision, hash, key: body.idempotency_key, at: Date.now() })
      if (state.hold) await new Promise<void>((r) => gates.push(r))
      if (state.fail) throw state.fail()
      state.revision += 1
      return ackFixture(state.revision, hash)
    }),
    patchTitle: vi.fn(async () => postFixture({ revision: ++state.revision })),
    provide: () => ({ kind: 'doc', doc: current }),
    normalize,
    newKey: (() => {
      let n = 0
      return () => `key-${(n += 1)}`
    })(),
    onChange: () => undefined,
  }
  const saver = new DraftSaver(deps, { postId: POST_ID, revision: state.revision, contentHash: opts.confirmed === undefined ? hashOfText('안녕') : opts.confirmed })
  return {
    saver,
    deps,
    calls,
    gates,
    state,
    edit(...p: string[]) {
      current = textDoc(...p)
      saver.touch()
    },
  }
}

const net = () => new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'x', retryable: true })
const conflict = (hash: string, revision = 9) => () =>
  new ApiError({ status: 409, code: 'REVISION_CONFLICT', message: 'c', details: { current_revision: revision, current_content_hash: hash, current_updated_at: '2026-12-12T00:00:00Z', base_revision: 3 } })

describe('A02-R03 draft autosave cadence', () => {
  it('A02-R03 sends one PUT 2 seconds after the last change and not before', async () => {
    const t = setup()
    t.edit('변경 1')
    await vi.advanceTimersByTimeAsync(1999)
    expect(t.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0].base).toBe(3)
  })

  it('A02-R03 keeps typing from postponing the save beyond 10 seconds after the first unsaved change', async () => {
    const t = setup()
    const start = Date.now()
    for (let i = 0; i < 12; i += 1) {
      t.edit(`타이핑 ${i}`)
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(t.calls.length).toBeGreaterThanOrEqual(1)
    // Changes arrive every second (never 2 s quiet): the cap sends at the 10 s mark.
    expect(t.calls[0].at - start).toBe(10_000)
  })

  it('A02-R03 skips the request when the normalized hash equals the last confirmed content_hash', async () => {
    const t = setup()
    t.edit('안녕') // same text as the confirmed body
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.calls).toHaveLength(0)
    expect(t.saver.status).toBe('clean')
  })

  it('A02-R03 never has two requests in flight and uses the previous response revision as base_revision (no response reordering)', async () => {
    const t = setup()
    t.state.hold = true
    t.edit('첫 번째')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.calls).toHaveLength(1)
    t.edit('두 번째')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.calls).toHaveLength(1) // still waiting for the first response
    expect(t.saver.status).toBe('saving')
    t.state.hold = false
    t.gates.shift()?.()
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1].base).toBe(t.state.revision - 1) // the revision of the first ACK
    expect(t.calls[0].hash).not.toBe(t.calls[1].hash)
  })

  it('A02-R03 reuses the idempotency key for the same content and issues a new one when the content changes', async () => {
    const t = setup()
    t.state.fail = net
    t.edit('같은 내용')
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1].key).toBe(t.calls[0].key)
    t.edit('다른 내용')
    await vi.advanceTimersByTimeAsync(15_000)
    const last = t.calls[t.calls.length - 1]
    expect(last.key).not.toBe(t.calls[0].key)
  })

  it('A02-R03 retries after 5, 15, 30 and 60 seconds and on the online event', async () => {
    const t = setup()
    t.state.fail = net
    t.edit('오프라인 편집')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.saver.status).toBe('retrying')
    expect(t.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(4999)
    expect(t.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.calls).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.calls).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.calls).toHaveLength(5)
    // The online event retries at once and the save then succeeds.
    t.state.fail = null
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(t.calls).toHaveLength(6)
    expect(t.saver.status).toBe('clean')
  })

  it('A02-R03 honours Retry-After on 429', async () => {
    const t = setup()
    t.state.fail = () => new ApiError({ status: 429, code: 'RATE_LIMITED', message: 'slow', retryable: true, retryAfterSeconds: 30 })
    t.edit('많이 요청')
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(t.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.calls).toHaveLength(2)
  })

  it('A02-R03 409 with current_content_hash equal to mine accepts the current revision and continues without a conflict screen', async () => {
    const t = setup()
    const mine = hashOfText('같은 본문')
    t.state.fail = conflict(mine, 9)
    t.edit('같은 본문')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.saver.conflict).toBeNull()
    expect(t.saver.baseRevision).toBe(9)
    expect(t.saver.confirmedHash).toBe(mine)
    expect(t.saver.status).toBe('clean')
  })

  it('A02-R03 409 with a different current_content_hash stops autosave and reports a conflict', async () => {
    const t = setup()
    t.state.fail = conflict(hashOfText('남이 쓴 본문'), 9)
    t.edit('내가 쓴 본문')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.saver.status).toBe('conflict')
    expect(t.saver.conflict?.currentRevision).toBe(9)
    t.edit('더 입력')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(t.calls).toHaveLength(1)
  })

  it('A02-R03 explains a FILE asset placed in an image node (KIND_MISMATCH) in Korean', async () => {
    const t = setup()
    t.state.fail = () =>
      new ApiError({ status: 422, code: 'A06_ASSET_NOT_USABLE', message: 'x', details: { asset_ids: ['a1'], reasons: ['KIND_MISMATCH'] } })
    t.edit('PDF를 이미지 자리에')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.saver.status).toBe('halted')
    expect(t.saver.haltMessage).toContain('첨부로 넣어 주세요')
    expect(t.saver.haltMessage).not.toContain('KIND_MISMATCH')
  })

  it('A02-R03 stops without retrying on 422 and on a trashed post', async () => {
    const t = setup()
    t.state.fail = () => new ApiError({ status: 422, code: 'A04_DOCUMENT_INVALID', message: 'bad', details: { path: '/doc/content/0' } })
    t.edit('잘못된 본문')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.saver.status).toBe('halted')
    expect(t.saver.haltMessage).toContain('/doc/content/0')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(t.calls).toHaveLength(1)
    const t2 = setup()
    t2.state.fail = () => new ApiError({ status: 409, code: 'A03_POST_TRASHED', message: 'trashed' })
    t2.edit('휴지통 글')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t2.saver.haltReason).toBe('trashed')
  })

  it('A02-R03 flush() sends at once and reports ok only after the server acknowledged', async () => {
    const t = setup()
    t.edit('바로 저장')
    const result = await t.saver.flush()
    expect(result).toEqual({ ok: true, revision: 4 })
    t.state.fail = net
    t.edit('실패할 저장')
    const failed = await t.saver.flush()
    expect(failed.ok).toBe(false)
  })

  it('A02-R03 autosave sends only PUT draft requests: no version copy or job is requested', async () => {
    const t = setup()
    for (let i = 0; i < 3; i += 1) {
      t.edit(`내용 ${i}`)
      await vi.advanceTimersByTimeAsync(2000)
    }
    expect(t.calls).toHaveLength(3)
    expect(t.deps.patchTitle).not.toHaveBeenCalled()
  })

  it('A02-R03 title changes go through the same queue after 1 second', async () => {
    const t = setup()
    t.saver.touchTitle('새 제목')
    await vi.advanceTimersByTimeAsync(999)
    expect(t.deps.patchTitle).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.deps.patchTitle).toHaveBeenCalledWith(POST_ID, '새 제목', 3)
  })
})
