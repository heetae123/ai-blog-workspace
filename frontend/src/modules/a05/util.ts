import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { StatusKind } from '../../shared/ui/Status'
import type { DriveRemoteDocument, DriveStatus, Version } from './api'

const MESSAGES: Record<string, string> = {
  REVISION_CONFLICT: '다른 곳에서 이 글이 먼저 수정되었습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.',
  A03_POST_TRASHED: '휴지통에 있는 글은 버전을 만들거나 복원할 수 없습니다. 먼저 글을 복원해 주세요.',
  A03_DOCUMENT_UNAVAILABLE: '글 본문을 읽지 못했습니다. Google Drive 연결 상태를 확인한 뒤 다시 시도해 주세요.',
  A05_DRIVE_API_TIMEOUT: 'Google Drive 응답이 늦습니다. 잠시 후 다시 시도해 주세요.',
  A05_DRIVE_FOLDER_UNAVAILABLE: '기록된 Drive 폴더가 없거나 휴지통에 있습니다. ‘폴더 다시 만들기’를 사용해 주세요.',
  A05_DRIVE_ACCOUNT_MISMATCH: '연결된 Google 계정이 폴더를 만든 계정과 다릅니다. 처음 연결했던 계정으로 다시 연결해 주세요.',
  A05_DRIVE_PERMISSION_DENIED: 'Google Drive가 이 작업의 권한을 거부했습니다. Drive 연결을 다시 확인해 주세요.',
  A05_DRIVE_QUOTA_EXCEEDED: 'Google Drive 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 시도해 주세요.',
  A05_ORIGINAL_MISSING: 'Drive에서 이 파일을 찾을 수 없습니다.',
  A05_ORIGINAL_INVALID: 'Drive의 파일이 올바른 글 형식이 아닙니다.',
  A05_VERSION_NOT_PRESERVABLE: '이 수정본은 보존할 수 없습니다. 현재 수정본이나 이미 보존된 버전만 지정할 수 있습니다.',
  A10_CONNECTION_NOT_CONNECTED: 'Google Drive가 연결되어 있지 않습니다. 설정에서 먼저 연결해 주세요.',
  A10_CONNECTION_REAUTH_REQUIRED: 'Google Drive 연결이 만료되었습니다. 설정에서 다시 연결해 주세요.',
  DUPLICATE_REQUEST: '같은 요청이 다른 내용으로 이미 처리되었습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.',
  NOT_FOUND: '글이나 버전을 찾을 수 없습니다. 이미 삭제되었거나 접근할 수 없는 항목일 수 있습니다.',
}

export function a05Error(err: unknown): string {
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

export const CONNECTION_LABEL: Record<DriveStatus['connection_status'], string> = {
  CONNECTED: '연결됨',
  REAUTH_REQUIRED: '다시 연결 필요',
  ERROR: '일시적인 오류',
  NOT_CONNECTED: '연결 안 됨',
}
export const CONNECTION_KIND: Record<DriveStatus['connection_status'], StatusKind> = {
  CONNECTED: 'ok',
  REAUTH_REQUIRED: 'warn',
  ERROR: 'error',
  NOT_CONNECTED: 'muted',
}

export const SYNC_LABEL: Record<DriveStatus['state'], string> = {
  SYNCED: '모두 저장됨',
  SYNCING: '저장하는 중',
  NOT_SYNCED: '저장 전',
  FAILED: '저장 실패',
  REVIEW_REQUIRED: '확인 필요',
}
export const SYNC_KIND: Record<DriveStatus['state'], StatusKind> = {
  SYNCED: 'ok',
  SYNCING: 'run',
  NOT_SYNCED: 'muted',
  FAILED: 'error',
  REVIEW_REQUIRED: 'warn',
}

export const FOLDER_LABEL: Record<DriveStatus['folder']['state'], string> = {
  NOT_CREATED: '아직 만들지 않음',
  OK: '정상',
  MISSING: '폴더를 찾을 수 없음',
  TRASHED: 'Drive 휴지통에 있음',
  ACCOUNT_MISMATCH: '다른 계정에서 만든 폴더',
}

export const FOLDER_KIND: Record<DriveStatus['folder']['state'], StatusKind> = { NOT_CREATED: 'muted', OK: 'ok', MISSING: 'error', TRASHED: 'error', ACCOUNT_MISMATCH: 'warn' }

export const REMOTE_LABEL: Record<DriveRemoteDocument['state'], string> = {
  NOT_CREATED: '아직 Drive에 올린 적 없음',
  PRESENT: 'Drive에 있음',
  TRASHED: 'Drive 휴지통에 있음',
  MISSING: 'Drive에서 찾을 수 없음',
  UNREADABLE: '파일이 있지만 읽을 수 없음',
}

export const VERSION_LABEL: Record<Version['labels'][number], string> = { IMPORTANT: '중요', PUBLISHED: '발행' }

export function formatSize(bytes: number | null): string {
  if (bytes === null) return '알 수 없음'
  if (bytes < 1024) return `${bytes}바이트`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}


/** Only an https Drive link is rendered as a link. */
export function safeHttpsUrl(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}
