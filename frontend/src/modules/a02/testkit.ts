// Shared helpers of the A02 tests.
import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import type { DraftAck, Post } from './api'
import { normalize, type Document } from './model'

export const POST_ID = '30000000-0000-4000-8000-000000000001'
export const ASSET_ID = '40000000-0000-4000-8000-000000000001'

export function textDoc(...paragraphs: string[]): Document {
  return {
    schema_version: 1,
    doc: { type: 'doc', content: paragraphs.map((t) => (t === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text: t }] })) },
    asset_ids: [],
  }
}

export const hashOfText = (...p: string[]) => normalize(textDoc(...p)).hash

export function postFixture(over: Partial<Post> = {}): Post {
  return {
    id: POST_ID,
    title: '첫 글',
    slug: 'first',
    category_id: null,
    tag_ids: [],
    revision: 3,
    content_hash: hashOfText('안녕'),
    synced_revision: 3,
    published_revision: null,
    editing_state: 'DRAFT',
    favorite: false,
    archived: false,
    trashed: false,
    trashed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-10T01:00:00Z',
    ...over,
  }
}

export function ackFixture(revision: number, contentHash: string, over: Partial<DraftAck> = {}): DraftAck {
  return { post_id: POST_ID, revision, content_hash: contentHash, saved_at: '2026-12-12T00:00:00Z', changed: true, ...over }
}

export function snapshotFixture(over: Record<string, unknown> = {}) {
  return {
    post_id: POST_ID,
    revision: 3,
    content_hash: hashOfText('안녕'),
    document: textDoc('안녕'),
    saved_at: '2026-12-10T01:00:00Z',
    source: 'DB' as const,
    ...over,
  }
}

import { vi } from 'vitest'
import { errorBody, installFakeApi, type Handler } from '../../test/harness'

export interface DraftApi {
  api: ReturnType<typeof installFakeApi>
  puts: { base: number; hash: string; document: Document; key: string }[]
  state: { revision: number; fail: null | (() => { status: number; body?: unknown }) }
}

/** Fake backend for one post: PUT draft acks with the hash of the sent body, everything else is recorded. */
export function installDraftApi(extra: Record<string, Handler> = {}, startRevision = 3): DraftApi {
  const puts: DraftApi['puts'] = []
  const state: DraftApi['state'] = { revision: startRevision, fail: null }
  const api = installFakeApi({
    [`PUT /posts/${POST_ID}/draft`]: ({ body }) => {
      const b = body as { base_revision: number; document: Document; idempotency_key: string }
      const hash = normalize(b.document).hash
      puts.push({ base: b.base_revision, hash, document: b.document, key: b.idempotency_key })
      if (state.fail) return state.fail()
      state.revision += 1
      return { body: ackFixture(state.revision, hash) }
    },
    ...extra,
  })
  return { api, puts, state }
}

export const conflictBody = (currentHash: string, revision: number) =>
  errorBody('REVISION_CONFLICT', '충돌', { details: { current_revision: revision, current_content_hash: currentHash, current_updated_at: '2026-12-12T00:00:00Z', base_revision: 3 } })

export { vi }

/** Opens the editor's ⋯ menu (aria-label "더 보기") and returns its button. */
export async function openMoreMenu(user: UserEvent): Promise<HTMLElement> {
  const button = screen.getByRole('button', { name: '더 보기' })
  await user.click(button)
  return button
}

/** Opens the ⋯ menu and presses one of its items (e.g. "지금 저장"). */
export async function clickMenuItem(user: UserEvent, name: string | RegExp): Promise<void> {
  await openMoreMenu(user)
  await user.click(screen.getByRole('menuitem', { name }))
}
