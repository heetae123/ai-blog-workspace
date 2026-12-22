import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import { formatDateTime } from '../../shared/format'
import type { StatusKind } from '../../shared/ui/Status'
import type { Decision, Job, JobKind, JobState } from './api'

export const STATE_LABEL: Record<JobState, string> = {
  PENDING: '대기 중',
  RUNNING: '진행 중',
  RETRYING: '재시도 대기',
  SUCCESS: '완료',
  FAILED: '실패',
  CANCELLED: '취소됨',
  REVIEW_REQUIRED: '확인 필요',
}

export const STATE_KIND: Record<JobState, StatusKind> = {
  PENDING: 'muted',
  RUNNING: 'run',
  RETRYING: 'warn',
  SUCCESS: 'ok',
  FAILED: 'error',
  CANCELLED: 'muted',
  REVIEW_REQUIRED: 'warn',
}

export const STATE_ORDER: readonly JobState[] = ['PENDING', 'RUNNING', 'RETRYING', 'REVIEW_REQUIRED', 'FAILED', 'SUCCESS', 'CANCELLED']

export const KIND_LABEL: Record<JobKind, string> = {
  DRIVE_SYNC: 'Drive 저장',
  ASSET_UPLOAD: '자료 업로드',
  GITHUB_PUBLISH: 'GitHub 발행',
  GITHUB_UNPUBLISH: 'GitHub 발행물 삭제',
  VERSION_PRESERVE: '버전 보존',
  VERSION_RESTORE: '버전 복원',
  POST_DELETE: '글 영구 삭제',
}

export const KIND_ORDER: readonly JobKind[] = [
  'DRIVE_SYNC',
  'GITHUB_PUBLISH',
  'GITHUB_UNPUBLISH',
  'VERSION_PRESERVE',
  'VERSION_RESTORE',
  'POST_DELETE',
  'ASSET_UPLOAD',
]

/** Active = the worker still owns it; the screen keeps polling (MODULE_CONTRACTS 10.4). */
export function isActive(job: Pick<Job, 'state'>): boolean {
  return job.state === 'PENDING' || job.state === 'RUNNING' || job.state === 'RETRYING'
}

/** 3 s while active, 15 s when the tab is hidden (10.4). */
export function pollInterval(): number {
  return typeof document !== 'undefined' && document.hidden ? 15_000 : 3_000
}

const STEP_LABEL: Record<string, string> = {
  load_snapshot: '저장할 내용 읽기',
  ensure_folders: 'Drive 폴더 확인',
  check_remote: '외부 파일 확인',
  upload: '업로드',
  verify: '결과 검증',
  record: '기록 남기기',
  load_preview: '발행 미리보기 읽기',
  upload_blobs: '파일 올리기',
  commit: '변경 반영(commit)',
  mark: '삭제 표시',
  precheck: '삭제 전 점검',
  commit_point: '삭제 확정',
  drive_trash: 'Drive 파일 휴지통 이동',
  purge_local: '앱 안의 데이터 삭제',
  finalize: '마무리',
}

export function stepLabel(name: string | undefined): string {
  if (!name) return ''
  return STEP_LABEL[name] ?? name
}

const DECISION_BY_KIND: Partial<Record<JobKind, Partial<Record<Decision, string>>>> = {
  DRIVE_SYNC: { KEEP_MINE: '내 내용으로 덮어쓰기', ACCEPT_REMOTE: 'Drive 내용 가져오기' },
  VERSION_RESTORE: { KEEP_MINE: '내 내용으로 덮어쓰기', ACCEPT_REMOTE: 'Drive 내용 가져오기' },
  GITHUB_PUBLISH: { KEEP_MINE: '승인한 내용으로 진행' },
  GITHUB_UNPUBLISH: { KEEP_MINE: '승인한 내용으로 진행' },
  POST_DELETE: { ACCEPT_REMOTE: 'Drive 파일은 남기고 삭제 마치기', RETRY: '다시 시도' },
}
const DECISION_DEFAULT: Record<Decision, string> = {
  KEEP_MINE: '내 내용으로 진행',
  ACCEPT_REMOTE: '외부 내용 받아들이기',
  RETRY: '다시 시도',
  ABORT: '그만두기',
}

export function decisionLabel(kind: JobKind, decision: Decision, reason?: string): string {
  if (decision === 'ABORT') return DECISION_DEFAULT.ABORT
  if (decision === 'KEEP_MINE' && reason === 'EXTERNAL_DELETED' && (kind === 'DRIVE_SYNC' || kind === 'VERSION_RESTORE')) return '다시 만들기'
  return DECISION_BY_KIND[kind]?.[decision] ?? DECISION_DEFAULT[decision]
}

export const REVIEW_REASON_LABEL: Record<string, string> = {
  EXTERNAL_MODIFIED: '외부에서 내용이 바뀌었습니다',
  EXTERNAL_DELETED: '외부에서 파일이 삭제되었습니다',
  CONFLICT: '내용이 서로 충돌합니다',
  OUTCOME_UNKNOWN: '작업 결과를 확인하지 못했습니다',
  PERMISSION_CHANGED: '연결이나 권한을 확인해야 합니다',
}

const DETAIL_KEY_LABEL: Record<string, string> = {
  target: '대상',
  post_id: '글',
  local_title: '내 글 제목',
  local_revision: '내 수정본',
  local_hash: '내 내용 지문',
  remote_hash: '외부 내용 지문',
  remote_modified_at: '외부 수정 시각',
  remote_label: '외부 파일',
  cause: '원인',
  version_count: '보존 버전 수',
  account_label: '연결 계정',
  path: '파일 경로',
  destination_id: '발행 대상',
}

const DETAIL_VALUE_LABEL: Record<string, string> = {
  DRIVE_FILES: 'Drive 파일',
  NOT_CONNECTED: '연결되어 있지 않음',
  REAUTH_REQUIRED: '다시 연결 필요',
  PERMISSION_DENIED: 'Drive 권한 거부',
  ACCOUNT_MISMATCH: '다른 Google 계정',
  FOLDER_UNAVAILABLE: 'Drive 폴더를 찾을 수 없음',
}

export function detailRows(details: Record<string, unknown> | undefined): { key: string; label: string; value: string }[] {
  if (!details) return []
  return Object.entries(details).map(([key, raw]) => {
    let value: string
    if (raw === null || raw === undefined || raw === '') value = '없음'
    else if (typeof raw === 'string') value = key.endsWith('_at') ? formatDateTime(raw) : (DETAIL_VALUE_LABEL[raw] ?? raw)
    else if (typeof raw === 'number' || typeof raw === 'boolean') value = String(raw)
    else value = JSON.stringify(raw)
    return { key, label: DETAIL_KEY_LABEL[key] ?? key, value }
  })
}

const MESSAGES: Record<string, string> = {
  A09_INVALID_STATE: '작업의 상태가 이미 바뀌어 이 조치를 할 수 없습니다. 최신 상태를 다시 불러왔습니다.',
  A09_REVIEW_STALE: '확인 요청의 내용이 그 사이 바뀌었습니다. 최신 내용을 다시 불러왔으니 확인한 뒤 선택해 주세요.',
  A09_DECISION_NOT_ALLOWED: '이 작업에서는 고를 수 없는 선택입니다. 최신 내용을 확인해 주세요.',
  A09_POST_NOT_TRASHED: '휴지통에 있는 글만 영구 삭제할 수 있습니다. 먼저 글을 휴지통으로 옮겨 주세요.',
  A09_DELETE_CONFIRM_INVALID: '삭제 확인 정보가 만료되었거나 이미 사용되었습니다. 삭제 계획을 새로 불러왔으니 다시 확인해 주세요.',
  A09_DELETE_BLOCKED: '이 글에 진행 중인 발행 또는 삭제 작업이 있어 지금은 삭제할 수 없습니다.',
  A09_KIND_NOT_AVAILABLE: '이 작업은 아직 사용할 수 없습니다.',
  A09_KIND_NOT_CLIENT_REQUESTABLE: '이 종류의 작업은 직접 요청할 수 없습니다.',
  REVISION_CONFLICT: '글이 그 사이 수정되었습니다. 삭제 계획을 새로 불러왔으니 다시 확인해 주세요.',
  DUPLICATE_REQUEST: '같은 요청이 다른 내용으로 이미 처리되었습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.',
}

export function a09Error(err: unknown): string {
  if (err instanceof ApiError && MESSAGES[err.code]) return MESSAGES[err.code]
  return errorMessage(err)
}

export function isApiCode(err: unknown, code: string): err is ApiError {
  return err instanceof ApiError && err.code === code
}

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404
}

export function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`
}

export function shortId(id: string): string {
  return id.slice(0, 8)
}

export const DELETE_PHRASE = '영구 삭제'
