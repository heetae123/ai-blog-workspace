import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { Category, Post, Tag, Warning } from './api'

/** Korean text per A03 error code (MODULE_CONTRACTS section 8). Raw codes are never shown. */
const MESSAGES: Record<string, string> = {
  REVISION_CONFLICT: '다른 곳에서 이 글이 먼저 수정되었습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.',
  A03_POST_TRASHED: '휴지통에 있는 글은 수정할 수 없습니다. 먼저 복원해 주세요.',
  A03_NAME_CONFLICT: '같은 이름이 이미 있습니다.',
  A03_SLUG_CONFLICT: '이 슬러그는 다른 글이 이미 사용하고 있습니다. 다른 값을 입력해 주세요.',
  A03_CATEGORY_DEPTH: '분류는 대분류와 소분류, 두 단계까지만 만들 수 있습니다.',
  A03_CATEGORY_NOT_EMPTY: '하위 분류가 있는 분류는 삭제할 수 없습니다. 하위 분류를 먼저 삭제하거나 다른 분류로 옮겨 주세요.',
  A03_LIMIT_EXCEEDED: '만들 수 있는 개수 한도를 넘었습니다. 쓰지 않는 항목을 정리한 뒤 다시 시도해 주세요.',
  A03_IMPORT_APPROVAL_REQUIRED: '변환 중 내용이 달라지는 부분이 있습니다. 경고를 확인하고 승인한 뒤 가져와 주세요.',
  A03_IMPORT_BLOCKED: '이 파일은 변환할 수 없는 내용이 있어 가져올 수 없습니다.',
  A03_DOCUMENT_UNAVAILABLE: '글 본문을 읽지 못했습니다. Google Drive 연결 상태를 확인한 뒤 다시 시도해 주세요.',
  A04_INPUT_TOO_LARGE: '파일이 너무 큽니다. 1MB 이하의 Markdown 파일만 가져올 수 있습니다.',
  A04_DOCUMENT_INVALID: '글 내용의 형식이 올바르지 않습니다.',
  DUPLICATE_REQUEST: '같은 요청이 다른 내용으로 이미 처리되었습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.',
  NOT_FOUND: '글이나 항목을 찾을 수 없습니다. 이미 삭제되었거나 접근할 수 없는 항목일 수 있습니다.',
}

export function a03Error(err: unknown): string {
  if (err instanceof ApiError && MESSAGES[err.code]) return MESSAGES[err.code]
  return errorMessage(err)
}

export function isApiCode(err: unknown, code: string): err is ApiError {
  return err instanceof ApiError && err.code === code
}

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404
}

/** Random key for idempotent creates. */
export function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`
}

export const MAX_IMPORT_BYTES = 1024 * 1024

export function postTitle(post: Pick<Post, 'title'>): string {
  return post.title.trim() === '' ? '제목 없음' : post.title
}

export const EDITING_LABEL: Record<Post['editing_state'], string> = { DRAFT: '작성 중', ACTIVE: '작성 완료' }

/** Drive sync state of one post, from the two revision fields the list and home share (13.9). */
export function syncLabel(post: Pick<Post, 'revision' | 'synced_revision'>): { text: string; short: string; kind: 'ok' | 'warn' | 'muted' } {
  if (post.revision === 0 && post.synced_revision === null) return { text: '빈 글 (저장할 내용 없음)', short: '빈 글', kind: 'muted' }
  if (post.synced_revision === null) return { text: 'Drive에 아직 저장되지 않음', short: '저장 전', kind: 'warn' }
  if (post.synced_revision < post.revision) return { text: 'Drive 저장 대기 중 (최근 변경 있음)', short: '저장 대기', kind: 'warn' }
  return { text: 'Drive에 저장됨', short: '저장됨', kind: 'ok' }
}

export function publishLabel(post: Pick<Post, 'revision' | 'published_revision'>): { text: string; short: string; kind: 'ok' | 'warn' | 'muted' } {
  if (post.published_revision === null) return { text: '발행 안 됨', short: '발행 안 됨', kind: 'muted' }
  if (post.published_revision === post.revision) return { text: '현재 내용 발행됨', short: '발행됨', kind: 'ok' }
  return { text: '이전 수정본만 발행됨 (수정 후 다시 발행 필요)', short: '다시 발행 필요', kind: 'warn' }
}

/** "대분류 › 소분류" for display; empty id is "분류 없음". */
export function categoryLabel(id: string | null, categories: readonly Category[]): string {
  if (!id) return '분류 없음'
  const c = categories.find((x) => x.id === id)
  if (!c) return '분류 없음'
  const parent = c.parent_id ? categories.find((x) => x.id === c.parent_id) : undefined
  return parent ? `${parent.name} › ${c.name}` : c.name
}

export function tagNames(ids: readonly string[], tags: readonly Tag[]): string[] {
  const byId = new Map(tags.map((t) => [t.id, t.name]))
  return ids.flatMap((id) => {
    const n = byId.get(id)
    return n ? [n] : []
  })
}

/** Client-side preview of the server's tag normalization (13.7); the server result is what is stored. */
export function previewTagName(raw: string): string {
  return raw.normalize('NFKC').trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim()
}

export const SEVERITY_LABEL: Record<Warning['severity'], string> = {
  INFO: '참고',
  WARNING: '주의',
  BLOCKING: '가져올 수 없음',
}

/** Warning location in the Markdown source (L<line>[:C<column>]) as Korean text. */
export function warningLocation(path: string): string {
  const m = /^L(\d+)(?::C(\d+))?$/.exec(path)
  if (!m) return ''
  return m[2] ? `${m[1]}번째 줄 ${m[2]}번째 칸` : `${m[1]}번째 줄`
}
