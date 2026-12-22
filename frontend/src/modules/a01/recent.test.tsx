import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi, loggedInApi, renderApp } from '../../test/harness'

afterEach(() => vi.unstubAllGlobals())

const post = (id: string, title: string) => ({
  id, title, slug: id, category_id: null, tag_ids: [], revision: 1, content_hash: 'h', synced_revision: 1, published_revision: null,
  editing_state: 'DRAFT', favorite: false, archived: false, trashed: false, trashed_at: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T01:00:00Z',
})

describe('A01-R09 /recent', () => {
  it('A01-R09 /recent is reachable by path (no menu entry), lists the last 20 edited posts and links to the editor', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /posts': { body: { items: [post('p1', '최근 글'), post('p2', '')], next_cursor: null } } }))
    renderApp({ path: '/recent' })
    const link = await screen.findByRole('link', { name: '최근 글' })
    expect(link).toHaveAttribute('href', '/posts/p1/edit')
    expect(screen.getByRole('link', { name: '제목 없음' })).toBeInTheDocument()
    expect(api.last('GET /posts')?.url).toContain('limit=20')
    expect(screen.getByRole('heading', { name: '최근 작업' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '최근 작업' })).not.toBeInTheDocument()
  })

  it('A01-R09 an empty list says so in Korean', async () => {
    installFakeApi(loggedInApi({ 'GET /posts': { body: { items: [], next_cursor: null } } }))
    renderApp({ path: '/recent' })
    expect(await screen.findByText('아직 작업한 글이 없습니다.')).toBeInTheDocument()
  })
})
