import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'

export const STATUS_LABEL = { OK: '정상', DEGRADED: '주의 필요', FAILED: '장애' } as const
export const STATUS_BADGE = { OK: 'badge-ok', DEGRADED: 'badge-warn', FAILED: 'badge-error' } as const
export const PROCESS_LABEL: Record<string, string> = {
  worker: '작업 처리기',
  sync_scheduler: '동기화 스케줄러',
  asset_scheduler: '자료 정리 스케줄러',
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
