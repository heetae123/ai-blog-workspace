import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { PublishEvent, PublishPreview, PublishStatus, PublishSummary } from './api'

type Conn = PublishSummary['connection_status']

const MESSAGES: Record<string, string> = {
  A07_NOT_CONFIGURED: '발행할 GitHub 저장소가 아직 설정되지 않았습니다. 먼저 발행 대상을 저장해 주세요.',
  A07_REPO_NOT_FOUND: '저장소를 찾을 수 없습니다. 이름을 확인하거나, 연결된 GitHub 계정이 접근할 수 있는 저장소인지 확인해 주세요.',
  A07_REPO_NOT_WRITABLE: '이 저장소에 글을 올릴 권한(쓰기)이 없습니다. 쓰기 권한이 있는 저장소를 선택해 주세요.',
  A07_BRANCH_NOT_FOUND: '저장소에 입력한 브랜치가 없습니다. 브랜치 이름을 확인해 주세요.',
  A07_PREVIEW_STALE: '미리보기가 낡았습니다. 글이나 발행 대상이 바뀌었거나 미리보기가 만료되었습니다. 미리보기를 다시 만들어 주세요.',
  A07_PREVIEW_BLOCKED: '발행할 수 없는 문제가 있는 미리보기입니다. 문제를 고친 뒤 미리보기를 다시 만들어 주세요.',
  A07_UNPUBLISH_PATHS_STALE: '철회할 파일 목록이 바뀌었습니다. 화면을 새로고침한 뒤 다시 확인해 주세요.',
  A07_NOT_PUBLISHED: '이 글은 이 저장소에 발행된 기록이 없습니다.',
  A07_OPERATION_ACTIVE: '이 글의 발행 또는 철회 작업이 진행 중이라 지금은 실행할 수 없습니다. 작업이 끝난 뒤 다시 시도해 주세요.',
  A07_GITHUB_PERMISSION_DENIED: 'GitHub가 이 작업의 권한을 거부했습니다. GitHub 연결과 저장소 권한을 확인해 주세요.',
  A07_GITHUB_API_TIMEOUT: 'GitHub 응답이 늦습니다. 잠시 후 다시 시도해 주세요.',
  A03_POST_TRASHED: '휴지통에 있는 글은 발행할 수 없습니다. 먼저 글을 복원해 주세요.',
  REVISION_CONFLICT: '글이 그사이 수정되었습니다. 화면을 새로고침해 최신 내용으로 미리보기를 다시 만들어 주세요.',
  A10_CONNECTION_NOT_CONNECTED: 'GitHub가 연결되어 있지 않습니다. 연결 설정에서 먼저 연결해 주세요.',
  A10_CONNECTION_REAUTH_REQUIRED: 'GitHub 연결이 만료되었습니다. 연결 설정에서 다시 연결해 주세요.',
  DUPLICATE_REQUEST: '같은 요청이 다른 내용으로 이미 처리되었습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.',
  NOT_FOUND: '글이나 발행 기록을 찾을 수 없습니다. 이미 삭제되었거나 접근할 수 없는 항목일 수 있습니다.',
}

export function a07Error(err: unknown): string {
  if (err instanceof ApiError && MESSAGES[err.code]) return MESSAGES[err.code]
  return errorMessage(err)
}

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404
}

export function isCode(err: unknown, ...codes: string[]): boolean {
  return err instanceof ApiError && codes.includes(err.code)
}

/** Field messages of a 422 VALIDATION_FAILED (`details.fields`), keyed by field name when the server names one. */
export function fieldErrors(err: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_FAILED') return out
  const fields = err.details?.fields
  if (Array.isArray(fields)) {
    for (const f of fields) {
      if (typeof f === 'object' && f !== null) {
        const r = f as Record<string, unknown>
        const name = typeof r.field === 'string' ? r.field : typeof r.name === 'string' ? r.name : null
        const msg = typeof r.message === 'string' ? r.message : null
        if (name && msg) out[name] = msg
      }
    }
  }
  return out
}

export function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`
}

export function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

export function formatSize(bytes: number | null): string {
  if (bytes === null) return '알 수 없음'
  if (bytes < 1024) return `${bytes}바이트`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

export const shortSha = (sha: string | null) => (sha ? sha.slice(0, 7) : '없음')

export const CONNECTION_LABEL: Record<Conn, string> = {
  CONNECTED: '연결됨',
  REAUTH_REQUIRED: '다시 연결 필요',
  ERROR: '일시적인 오류',
  NOT_CONNECTED: '연결 안 됨',
}
export const CONNECTION_BADGE: Record<Conn, string> = {
  CONNECTED: 'badge-ok',
  REAUTH_REQUIRED: 'badge-warn',
  ERROR: 'badge-error',
  NOT_CONNECTED: 'badge-muted',
}

export const MODE_LABEL = { DIRECT: '바로 반영(브랜치에 직접 커밋)', PR: '검토 후 반영(Pull Request)' } as const

export const STATE_LABEL: Record<PublishStatus['state'], string> = {
  NOT_PUBLISHED: '발행 전',
  PUBLISHING: '처리하는 중',
  PR_OPEN: 'PR 검토 대기',
  PR_CLOSED: 'PR 닫힘(반영 안 됨)',
  PUBLISHED: '발행됨',
  FAILED: '실패',
  REVIEW_REQUIRED: '확인 필요',
  UNPUBLISHED: '철회됨',
}
export const STATE_BADGE: Record<PublishStatus['state'], string> = {
  NOT_PUBLISHED: 'badge-muted',
  PUBLISHING: 'badge-muted',
  PR_OPEN: 'badge-warn',
  PR_CLOSED: 'badge-warn',
  PUBLISHED: 'badge-ok',
  FAILED: 'badge-error',
  REVIEW_REQUIRED: 'badge-warn',
  UNPUBLISHED: 'badge-muted',
}

export const STATE_HELP: Record<PublishStatus['state'], string> = {
  NOT_PUBLISHED: '아직 GitHub에 올리지 않은 글입니다.',
  PUBLISHING: '발행 또는 철회 작업이 진행 중입니다. 끝나면 이 화면에 반영됩니다.',
  PR_OPEN: 'Pull Request가 열려 있습니다. GitHub에서 병합해야 발행이 완료됩니다. 병합한 뒤 ‘상태 새로고침’을 눌러 주세요.',
  PR_CLOSED: 'Pull Request가 병합되지 않고 닫혔습니다. 내용은 저장소에 반영되지 않았습니다. 다시 발행하려면 새 미리보기를 만들어 주세요.',
  PUBLISHED: '이 글이 저장소 브랜치에 올라가 있음을 확인했습니다.',
  FAILED: '마지막 작업이 실패했습니다. 기존에 발행된 내용은 그대로입니다. 작업 상세에서 원인을 확인하거나 미리보기를 다시 만들어 발행해 주세요.',
  REVIEW_REQUIRED: '작업이 사용자의 확인을 기다립니다. 작업 상세에서 결정해 주세요.',
  UNPUBLISHED: '저장소에서 이 글 파일이 없는 것을 확인했습니다.',
}

export const REMOTE_STATE_LABEL: Record<PublishStatus['remote_state'], string> = {
  IN_SYNC: '저장소 파일과 일치',
  MODIFIED: 'GitHub에서 직접 수정됨',
  MISSING: 'GitHub에서 파일이 없어짐',
  UNKNOWN: '아직 확인 안 함',
}

export const OUTCOME_LABEL: Record<PublishEvent['outcome'], string> = {
  PUBLISHED: '발행됨',
  PR_OPENED: 'PR 열림',
  PR_MERGED: 'PR 병합됨',
  PR_CLOSED: 'PR 닫힘(반영 안 됨)',
  UNPUBLISHED: '철회됨',
  FAILED: '실패',
  CANCELLED: '취소됨',
  EXTERNAL_REMOVED: 'GitHub에서 직접 삭제됨',
  EXTERNAL_MODIFIED: 'GitHub에서 직접 수정됨',
}
export const OUTCOME_BADGE: Record<PublishEvent['outcome'], string> = {
  PUBLISHED: 'badge-ok',
  PR_OPENED: 'badge-warn',
  PR_MERGED: 'badge-ok',
  PR_CLOSED: 'badge-warn',
  UNPUBLISHED: 'badge-muted',
  FAILED: 'badge-error',
  CANCELLED: 'badge-muted',
  EXTERNAL_REMOVED: 'badge-warn',
  EXTERNAL_MODIFIED: 'badge-warn',
}
export const OPERATION_LABEL: Record<PublishEvent['operation'], string> = { PUBLISH: '발행', UNPUBLISH: '철회' }

export const ACTION_LABEL: Record<PublishPreview['action'], string> = {
  CREATE: '새 파일로 올림',
  UPDATE: '기존 파일을 갱신',
  UNCHANGED: '변경 없음(저장소에 이미 같은 내용)',
}
export const CHANGE_LABEL: Record<PublishPreview['files'][number]['change'], string> = {
  ADD: '추가',
  MODIFY: '수정',
  UNCHANGED: '변경 없음',
}
export const SEVERITY_LABEL: Record<PublishPreview['issues'][number]['severity'], string> = {
  INFO: '안내',
  WARNING: '주의',
  BLOCKING: '발행 불가',
}

/** Korean text for the limit issues (17.4); the server message is used for everything else. */
const ISSUE_TEXT: Record<string, string> = {
  A07_PATH_OCCUPIED: '이 경로에 이미 다른 파일이 있습니다. 글 주소를 바꾼 뒤 다시 시도해 주세요.',
  A07_ASSET_TOO_LARGE: '첨부 파일이 너무 큽니다. 파일 하나는 25MB, 한 번에 올리는 합계는 50MB까지입니다. 파일을 줄이거나 글에서 빼 주세요.',
  A07_TOO_MANY_ASSETS: '한 번에 올릴 수 있는 첨부 파일은 40개까지입니다. 글에서 일부를 빼 주세요.',
  A07_ASSET_UNAVAILABLE: '첨부 파일을 읽을 수 없습니다. 잠시 후 미리보기를 다시 만들어 주세요.',
  A07_REMOTE_MODIFIED: '발행된 파일이 GitHub에서 직접 바뀌었거나 없어졌습니다. 발행하면 이 서비스의 내용으로 다시 올라갑니다.',
  A07_REPO_PUBLIC: '공개 저장소입니다. 누구나 이 글과 첨부 파일을 볼 수 있습니다.',
  A07_OPEN_PR_EXISTS: '이 글의 열린 Pull Request가 이미 있습니다. 새로 발행하면 PR이 하나 더 생깁니다.',
  A07_IMAGE_METADATA: '이미지에 들어 있는 촬영 정보(EXIF)는 지워지지 않고 그대로 올라갑니다.',
  A07_REPO_PRIVATE: '비공개 저장소입니다.',
  A07_OTHER_DESTINATION: '이전에 사용한 다른 저장소에도 이 글의 발행물이 남아 있습니다. 그쪽은 바뀌지 않습니다.',
  A07_VERSION_NOT_PRESERVED: 'Google Drive가 연결되지 않아 이 발행 버전은 Drive에 보존되지 않습니다.',
}

export function issueText(code: string, serverMessage: string): string {
  return ISSUE_TEXT[code] ?? serverMessage
}

/** A same-origin return path for the OAuth round trip: current page without the callback result params. */
export function publishReturnTo(pathname: string, search: string): string {
  const sp = new URLSearchParams(search)
  for (const k of ['connected', 'error', 'provider']) sp.delete(k)
  const qs = sp.toString()
  const path = qs ? `${pathname}?${qs}` : pathname
  // Mirrors the server's return_to rule (single leading slash, safe characters, <= 512 chars).
  return path.length <= 512 && /^\/(?!\/)[A-Za-z0-9\-._~/%?=&]*$/.test(path) ? path : '/publish/github'
}

/** Plain-Korean reason for a failed publish job (job.error.code). */
export function jobFailureText(code: string | undefined): string {
  return (code && MESSAGES[code]) || '발행하지 못했습니다. 잠시 후 다시 시도해 주세요.'
}

/** Publish state of a post for the picker, from the two revision numbers the post list already carries. */
export function pickerPublishLabel(post: { revision: number; published_revision: number | null }): { text: string; kind: 'ok' | 'warn' | 'muted' } {
  if (post.published_revision === null) return { text: '발행 안 됨', kind: 'muted' }
  if (post.published_revision === post.revision) return { text: '발행됨', kind: 'ok' }
  return { text: '발행 후 수정됨', kind: 'warn' }
}
