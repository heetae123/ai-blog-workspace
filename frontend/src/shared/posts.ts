// How a post is named and described, shared by the modules that list posts (modules never import each other).
import type { components } from './api/schema'

type Post = components['schemas']['Post']
type Category = components['schemas']['Category']

export function postTitle(post: Pick<Post, 'title'>): string {
  return post.title.trim() === '' ? '제목 없음' : post.title
}

export const EDITING_LABEL: Record<Post['editing_state'], string> = { DRAFT: '작성 중', ACTIVE: '작성 완료' }

export function publishLabel(post: Pick<Post, 'revision' | 'published_revision'>): { text: string; short: string; kind: 'ok' | 'warn' | 'muted' } {
  if (post.published_revision === null) return { text: '발행 안 됨', short: '발행 안 됨', kind: 'muted' }
  if (post.published_revision === post.revision) return { text: '현재 내용 발행됨', short: '발행됨', kind: 'ok' }
  return { text: '이전 수정본만 발행됨 (수정 후 다시 발행 필요)', short: '다시 발행 필요', kind: 'warn' }
}

/** "대분류 › 소분류" for display; empty or unknown id is "분류 없음". */
export function categoryLabel(id: string | null, categories: readonly Category[]): string {
  if (!id) return '분류 없음'
  const c = categories.find((x) => x.id === id)
  if (!c) return '분류 없음'
  const parent = c.parent_id ? categories.find((x) => x.id === c.parent_id) : undefined
  return parent ? `${parent.name} › ${c.name}` : c.name
}
