import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'

export const STATUS_LABEL = { OK: '정상', DEGRADED: '주의 필요', FAILED: '장애' } as const
export const STATUS_BADGE = { OK: 'badge-ok', DEGRADED: 'badge-warn', FAILED: 'badge-error' } as const
export const PROCESS_LABEL: Record<string, string> = {
  worker: '작업 처리기',
  sync_scheduler: '동기화 스케줄러',
  asset_scheduler: '자료 업로드 스케줄러',
  backend: '백엔드 서버',
  command: '관리 명령',
}
export const LEVEL_LABEL = { DEBUG: '디버그', INFO: '정보', WARNING: '경고', ERROR: '오류', CRITICAL: '치명' } as const
export const LEVEL_BADGE = {
  DEBUG: 'badge-muted',
  INFO: 'badge-muted',
  WARNING: 'badge-warn',
  ERROR: 'badge-error',
  CRITICAL: 'badge-error',
} as const
export const KIND_LABEL = { EVENT: '이벤트', AUDIT: '감사' } as const
export const SEVERITY_LABEL = { INFO: '안내', WARNING: '주의', ERROR: '오류' } as const
export const SEVERITY_BADGE = { INFO: 'badge-muted', WARNING: 'badge-warn', ERROR: 'badge-error' } as const
export const NOTIFICATION_KIND_LABEL = {
  JOB_FAILED: '작업 실패',
  JOB_REVIEW: '작업 확인 필요',
  JOB_DONE: '작업 완료',
  BACKUP: '백업',
  SYSTEM: '시스템',
} as const
export const ROLE_LABEL = { ADMIN: '관리자', USER: '일반 사용자' } as const
export const BACKUP_STEP_LABEL: Record<string, string> = {
  PG_DUMP_FAILED: 'DB 덤프 단계',
  ARCHIVE_FAILED: '데이터 압축 단계',
}

export const NOT_MEASURED = '측정 불가'

export function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return NOT_MEASURED
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = value
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return NOT_MEASURED
  if (seconds < 60) return `${Math.round(seconds)}초`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}분 ${Math.round(seconds % 60)}초`
  return `${Math.floor(seconds / 3600)}시간 ${Math.floor((seconds % 3600) / 60)}분`
}

export function isForbidden(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403
}

/** Korean text for a failed admin request; 403 gets the permission wording. */
export function adminErrorMessage(err: unknown): string {
  if (isForbidden(err)) return '이 정보를 볼 권한이 없습니다. 관리자 계정으로 로그인해 주세요.'
  return errorMessage(err)
}

/** Flatten a redacted details object into label/value rows (never a raw JSON dump). */
export function detailRows(details: Record<string, unknown> | null, prefix = ''): Array<[string, string]> {
  if (!details) return []
  const rows: Array<[string, string]> = []
  for (const [key, value] of Object.entries(details)) {
    const name = prefix ? `${prefix}.${key}` : key
    if (value === null || value === undefined) continue
    if (typeof value === 'object' && !Array.isArray(value)) rows.push(...detailRows(value as Record<string, unknown>, name))
    else rows.push([name, Array.isArray(value) ? value.map(String).join(', ') : String(value)])
  }
  return rows
}

const JOB_KIND_LABEL: Record<string, string> = {
  DRIVE_SYNC: 'Drive 저장',
  ASSET_UPLOAD: '자료 업로드',
  GITHUB_PUBLISH: 'GitHub 발행',
  GITHUB_UNPUBLISH: 'GitHub 발행물 삭제',
  VERSION_PRESERVE: '버전 보존',
  VERSION_RESTORE: '버전 복원',
  POST_DELETE: '글 영구 삭제',
}
const JOB_STATE_LABEL: Record<string, string> = {
  PENDING: '대기 중',
  RUNNING: '진행 중',
  RETRYING: '재시도 대기',
  SUCCESS: '완료',
  FAILED: '실패',
  CANCELLED: '취소됨',
  REVIEW_REQUIRED: '확인 필요',
}
const REVIEW_REASON_LABEL: Record<string, string> = {
  EXTERNAL_MODIFIED: '외부에서 내용이 바뀜',
  EXTERNAL_DELETED: '외부에서 파일이 삭제됨',
  CONFLICT: '내용이 서로 충돌함',
  OUTCOME_UNKNOWN: '작업 결과를 확인하지 못함',
  PERMISSION_CHANGED: '연결이나 권한 확인 필요',
}
const DETAIL_KEY_LABEL: Record<string, string> = {
  kind: '작업 종류',
  state: '작업 상태',
  attempt: '시도 횟수',
  review_reason: '확인이 필요한 이유',
}
const DETAIL_VALUE_LABEL: Record<string, Record<string, string>> = {
  kind: JOB_KIND_LABEL,
  state: JOB_STATE_LABEL,
  review_reason: REVIEW_REASON_LABEL,
}

/** Like detailRows, but the known job keys and their code values read as Korean (unknown ones stay as they are). */
export function labelledDetailRows(details: Record<string, unknown> | null): Array<[string, string]> {
  return detailRows(details).map(([key, value]) => [DETAIL_KEY_LABEL[key] ?? key, DETAIL_VALUE_LABEL[key]?.[value] ?? value])
}

/** Korean names of the developer event names the backend writes as `action` (or as the message when no action is set). */
export const EVENT_LABEL: Record<string, string> = {
  http_request: 'HTTP 요청',
  job_claimed: '작업 시작',
  job_success: '작업 완료',
  job_failed: '작업 실패',
  job_retrying: '작업 재시도 대기',
  job_review_required: '작업 확인 필요',
  job_cancelled: '작업 취소',
  job_pending: '작업 대기',
  job_running: '작업 진행',
  job_lease_expired: '작업 점유 시간 만료',
  job_lease_lost: '작업 점유 상실(결과 폐기)',
  job_exception: '작업 처리 중 예외',
  job_crashed: '작업 처리기 중단',
  job_timeout: '작업 최대 실행 시간 초과',
  job_bad_result: '작업 결과 형식 오류',
  job_abandoned: '종료로 작업 중단',
  job_owner_inactive: '작업 소유자 비활성',
  job_listener_failed: '작업 알림 처리 실패',
  'job.admin_action': '관리자 작업 조치',
  'job.success': '작업 완료',
  'job.failed': '작업 실패',
  'job.review_required': '작업 확인 필요',
  'job.cancelled': '작업 취소',
  converter_call: '변환기 호출',
  convert: '변환기 오류',
  heartbeat: '프로세스 생존 신호',
  heartbeat_failed: '생존 신호 기록 실패',
  heartbeat_db_error: '작업 생존 신호 DB 오류',
  handler_missing: '작업 처리기 없음',
  error_details_dropped: '오류 상세 정보 생략',
  periodic_failed: '정기 작업 실패',
  worker_started: '작업 처리기 시작',
  worker_stopped: '작업 처리기 종료',
  worker_db_error: '작업 처리기 DB 오류',
  jobs_purged: '오래된 작업 정리',
  a11_pruned: '오래된 로그·알림 정리',
  a10_token_refresh: '연결 토큰 갱신',
  a10_revoke_failed: '연결 해제 중 토큰 폐기 실패',
  a10_oauth_callback: '외부 계정 연결 콜백',
  a10_oauth_exchange: '외부 계정 연결 인증 교환',
  a03_fetch_original: '원본 저장 실패',
  a03_enqueue_sync: '동기화 작업 접수 실패',
  unhandled_exception: '처리되지 않은 서버 예외',
  asset_scheduler_beat_failed: '자료 정리 스케줄러 신호 실패',
  asset_upload_enqueue_failed: '자료 업로드 작업 접수 실패',
  app_error_details_dropped: '오류 상세 정보 생략',
}

/** `convert_to_markdown` style names (converter op) share one label. */
function eventLabel(name: string): string | undefined {
  if (!name) return undefined
  if (EVENT_LABEL[name]) return EVENT_LABEL[name]
  if (name.startsWith('convert_')) return EVENT_LABEL.converter_call
  if (name.startsWith('heartbeat')) return EVENT_LABEL.heartbeat
  return undefined
}

const RAW_EVENT_MESSAGE = /^[a-z][a-z0-9_.]*(\s+[a-z_]+=\S*)*$/

/**
 * Display text for a log record: a Korean label when the message is just a developer event name (`job_claimed`,
 * `converter_call op=convert ok=True`), otherwise the message as written. `raw` is the original name for admins.
 */
export function logHeadline(item: { action?: string | null; message: string }): { text: string; raw: string | null } {
  const message = item.message ?? ''
  const rawLike = message === '' || RAW_EVENT_MESSAGE.test(message)
  if (!rawLike) return { text: message, raw: null }
  const label = eventLabel(item.action ?? '') ?? eventLabel(message.split(/\s+/)[0] ?? '')
  if (!label) return { text: message, raw: null }
  const raw = [item.action, message].filter((v, i, a): v is string => !!v && a.indexOf(v) === i).join(' · ')
  return { text: label, raw: raw || null }
}

/** Routine request records (`http_request` below WARNING) that the default log view hides. */
export function isRoutineRequest(item: { action?: string | null; level: string }): boolean {
  return item.action === 'http_request' && (item.level === 'INFO' || item.level === 'DEBUG')
}
