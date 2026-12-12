import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi } from '../../test/harness'
import { createPreview } from '../../modules/a07/api'
import { getRemote, getVersion, restoreVersion, putDriveFolder } from '../../modules/a05/api'
import { getDocument } from '../../modules/a02/api'
import { listPosts } from '../../modules/a03/api'
import { DEFAULT_TIMEOUT_MS, SLOW_TIMEOUT_MS } from './client'

afterEach(() => vi.unstubAllGlobals())

function watchTimeouts() {
  const spy = vi.spyOn(AbortSignal, 'timeout')
  return () => spy.mock.calls.map((c) => c[0])
}

describe('S1-R03 request timeout', () => {
  it('S1-R03 slow server operations (GitHub preview, Drive remote/version/folder, Drive recheck) wait up to 120 s', async () => {
    installFakeApi({
      'POST /publish/previews': { body: {} },
      'GET /posts/p/drive/remote': { body: {} },
      'GET /posts/p/versions/2': { body: {} },
      'POST /posts/p/versions/2/restore': { body: {} },
      'PUT /storage/drive/folder': { body: {} },
      'GET /posts/p/document': { body: {} },
      'GET /auth/csrf': { body: { csrf_token: 't' } },
    })
    const seen = watchTimeouts()
    await createPreview({ post_id: 'p', revision: 1 })
    await getRemote('p')
    await getVersion('p', 2)
    await restoreVersion('p', 2, { base_revision: 1, preserve_current: true, idempotency_key: 'k' })
    await putDriveFolder({ name: 'n', recreate: false })
    await getDocument('p', { recheck: true })
    expect(seen()).toEqual(Array(6).fill(SLOW_TIMEOUT_MS))
    expect(SLOW_TIMEOUT_MS).toBe(120_000)
  })

  it('S1-R03 ordinary calls keep the 10 s default', async () => {
    installFakeApi({ 'GET /posts': { body: { items: [], next_cursor: null } }, 'GET /posts/p/document': { body: {} } })
    const seen = watchTimeouts()
    await listPosts({})
    await getDocument('p')
    expect(seen()).toEqual([DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS])
  })
})
