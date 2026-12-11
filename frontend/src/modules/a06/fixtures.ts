import type { Asset, Reference } from './api'

export const ids = {
  a1: '60000000-0000-4000-8000-000000000001',
  a2: '60000000-0000-4000-8000-000000000002',
  a3: '60000000-0000-4000-8000-000000000003',
  r1: '70000000-0000-4000-8000-000000000001',
  r2: '70000000-0000-4000-8000-000000000002',
  r3: '70000000-0000-4000-8000-000000000003',
  p1: '00000000-0000-4000-8000-000000000001',
  p2: '00000000-0000-4000-8000-000000000002',
}

export function asset(over: Partial<Asset> = {}): Asset {
  return {
    id: ids.a1,
    title: '구조도',
    file_name: 'diagram.png',
    kind: 'IMAGE',
    mime: 'image/png',
    size: 123456,
    hash: 'a'.repeat(64),
    width: 800,
    height: 600,
    state: 'READY',
    job_id: null,
    inline: true,
    publishable: true,
    usage_count: 0,
    reference_count: 0,
    trashed: false,
    trashed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-10T01:00:00Z',
    ...over,
  }
}

export function fileAsset(over: Partial<Asset> = {}): Asset {
  return asset({ id: ids.a2, title: '강의 자료', file_name: 'lecture.pdf', kind: 'FILE', mime: 'application/pdf', width: null, height: null, inline: false, ...over })
}

export function reference(over: Partial<Reference> = {}): Reference {
  return {
    id: ids.r1,
    type: 'URL',
    title: '리액트 공식 문서',
    url: 'https://react.dev/learn',
    asset_id: null,
    drive_file_id: null,
    source: 'react.dev',
    author: '',
    note: '',
    post_count: 0,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-10T01:00:00Z',
    ...over,
  }
}

export function page<T>(items: T[], next: string | null = null) {
  return { body: { items, next_cursor: next } }
}
