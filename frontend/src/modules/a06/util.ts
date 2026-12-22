import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { StatusKind } from '../../shared/ui/Status'
import type { Asset, AssetState, ReferenceType } from './api'

export const MAX_FILE_BYTES = 50 * 1024 * 1024
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/** Extension allowlist of MODULE_CONTRACTS 15.2. The server decides by magic bytes; this is only a pre-check. */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp'] as const
export const FILE_EXTENSIONS = ['pdf', 'zip', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'csv', 'json'] as const
export const ACCEPT_ATTR = [...IMAGE_EXTENSIONS, ...FILE_EXTENSIONS].map((e) => `.${e}`).join(',')

export function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)}KB`
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)}MB`
}

function extensionOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

/** Korean rejection reason or null when the file may be sent. */
export function precheckFile(file: Pick<File, 'name' | 'size' | 'type'>): string | null {
  const ext = extensionOf(file.name)
  const isImage = (IMAGE_EXTENSIONS as readonly string[]).includes(ext)
  const isFile = (FILE_EXTENSIONS as readonly string[]).includes(ext)
  if (ext === 'svg' || file.type === 'image/svg+xml') return 'SVG 파일은 보안상 올릴 수 없습니다. PNG나 JPG로 바꿔 올려 주세요.'
  if (ext === 'html' || ext === 'htm' || file.type === 'text/html') return 'HTML 파일은 올릴 수 없습니다.'
  if (!isImage && !isFile) {
    return '올릴 수 없는 형식입니다. 이미지(PNG, JPG, GIF, WebP)와 문서(PDF, ZIP, DOCX, XLSX, PPTX, TXT, MD, CSV, JSON)만 올릴 수 있습니다.'
  }
  if (file.size === 0) return '빈 파일은 올릴 수 없습니다.'
  if (file.size > MAX_FILE_BYTES) return `파일이 너무 큽니다. 한 파일은 최대 ${formatBytes(MAX_FILE_BYTES)}까지 올릴 수 있습니다.`
  if (isImage && file.size > MAX_IMAGE_BYTES) return `이미지가 너무 큽니다. 이미지는 최대 ${formatBytes(MAX_IMAGE_BYTES)}까지 올릴 수 있습니다.`
  return null
}

const MESSAGES: Record<string, string> = {
  A06_FILE_TYPE_NOT_ALLOWED: '올릴 수 없는 형식이거나, 확장자와 실제 내용이 다릅니다. 이미지와 문서 파일만 올릴 수 있습니다.',
  A06_IMAGE_TOO_LARGE: '이미지의 가로·세로가 너무 큽니다. 한 변 10,000px, 전체 4,000만 화소 이하로 줄여 올려 주세요.',
  A06_LIMIT_EXCEEDED: '보관 한도를 넘었습니다. 쓰지 않는 항목을 정리한 뒤 다시 시도해 주세요.',
  A06_ASSET_IN_USE: '글이나 참고 자료에서 쓰고 있어 처리할 수 없습니다.',
  A06_ASSET_NOT_TRASHED: '휴지통에 있는 파일만 영구 삭제할 수 있습니다.',
  A06_ASSET_NOT_USABLE: '이 파일은 사용할 수 없습니다. 휴지통에 있거나 삭제된 파일일 수 있습니다.',
  A06_ASSET_UNAVAILABLE: '파일 내용을 지금 읽을 수 없습니다. Google Drive 연결 상태를 확인한 뒤 다시 시도해 주세요.',
  A06_REFERENCE_DUPLICATE: '같은 대상의 참고 자료가 이미 있습니다.',
  A06_REFERENCE_IN_USE: '글에 연결된 참고 자료는 삭제할 수 없습니다. 글에서 연결을 먼저 해제해 주세요.',
  A03_POST_TRASHED: '휴지통에 있는 글에는 자료를 연결할 수 없습니다. 먼저 글을 복원해 주세요.',
  A10_CONNECTION_NOT_CONNECTED: 'Google Drive가 연결되어 있지 않습니다. 연결한 뒤 다시 시도해 주세요.',
  A10_CONNECTION_REAUTH_REQUIRED: 'Google Drive 연결이 만료되었습니다. 다시 연결해 주세요.',
  NOT_FOUND: '요청한 항목을 찾을 수 없습니다. 이미 삭제되었거나 접근할 수 없는 항목일 수 있습니다.',
}

export function a06Error(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'A06_FILE_TOO_LARGE') {
      const limit = err.details?.limit
      return typeof limit === 'number' ? `파일이 너무 큽니다. 최대 ${formatBytes(limit)}까지 올릴 수 있습니다.` : '파일이 너무 큽니다. 한 파일은 최대 50MB(이미지는 20MB)까지 올릴 수 있습니다.'
    }
    if (err.code === 'UNSUPPORTED_MEDIA_TYPE' || err.status === 415) return '올릴 수 없는 형식입니다. 이미지와 문서 파일만 올릴 수 있습니다.'
    if (MESSAGES[err.code]) return MESSAGES[err.code]
  }
  return errorMessage(err)
}

export function isCode(err: unknown, code: string): err is ApiError {
  return err instanceof ApiError && err.code === code
}

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404
}

/** Field message from a 422 VALIDATION_FAILED body (`details.fields.<name>` is a list of messages). */
export function fieldError(err: unknown, field: string): string | null {
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_FAILED') return null
  const fields = err.details?.fields
  if (typeof fields !== 'object' || fields === null) return null
  const v = (fields as Record<string, unknown>)[field]
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0]
  if (typeof v === 'string') return v
  return null
}

export const ASSET_STATE_LABEL: Record<AssetState, string> = {
  PENDING: 'Drive 보관 전',
  READY: 'Drive 보관 완료',
  FAILED: 'Drive 보관 실패',
  REVIEW_REQUIRED: '확인 필요',
}

export const ASSET_STATE_KIND: Record<AssetState, StatusKind> = {
  PENDING: 'warn',
  READY: 'ok',
  FAILED: 'error',
  REVIEW_REQUIRED: 'warn',
}

export const ASSET_STATE_HELP: Record<AssetState, string> = {
  PENDING: '파일은 이 서비스에 저장되어 있고 글에 바로 쓸 수 있습니다. Google Drive로 옮기는 중이거나 Drive 연결을 기다리고 있습니다.',
  READY: 'Google Drive에 원본이 안전하게 보관되어 있습니다.',
  FAILED: 'Google Drive 보관에 실패했습니다. 파일은 계속 쓸 수 있고, 연결이 정상이면 자동으로 다시 시도합니다.',
  REVIEW_REQUIRED: 'Google Drive 보관 중 확인이 필요한 문제가 생겼습니다. 작업 화면에서 확인해 주세요.',
}

export const KIND_LABEL: Record<Asset['kind'], string> = { IMAGE: '이미지', FILE: '파일' }

export const REFERENCE_TYPE_LABEL: Record<ReferenceType, string> = {
  FILE: '보관함 파일',
  URL: '웹 주소',
  DRIVE_FILE: 'Drive 파일',
}

export function assetTitle(a: Pick<Asset, 'title' | 'file_name'>): string {
  return a.title.trim() === '' ? a.file_name : a.title
}

/** URL rules of 15.6: http/https only, host required, no credentials, no spaces or control characters, 2000 chars max. */
export function validateUrl(raw: string): string | null {
  const url = raw.trim()
  if (url === '') return '주소를 입력해 주세요.'
  if (url.length > 2000) return '주소는 2,000자 이하로 입력해 주세요.'
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return '주소에 공백이나 제어 문자를 넣을 수 없습니다.'
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return '올바른 주소 형식이 아닙니다. https://로 시작하는 전체 주소를 입력해 주세요.'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'http:// 또는 https://로 시작하는 주소만 쓸 수 있습니다.'
  if (parsed.hostname === '') return '주소에 사이트 이름이 없습니다.'
  if (parsed.username !== '' || parsed.password !== '') return '주소에 아이디나 비밀번호를 넣을 수 없습니다.'
  return null
}

const DRIVE_ID = /^[A-Za-z0-9_-]{10,}$/

/** Extracts a Drive file ID from a share link or a bare ID (15.6). Null when none can be found. */
export function extractDriveFileId(raw: string): string | null {
  const text = raw.trim()
  if (text === '') return null
  if (DRIVE_ID.test(text)) return text
  const path = /\/(?:file|document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)/.exec(text)
  if (path && DRIVE_ID.test(path[1])) return path[1]
  const q = /[?&]id=([A-Za-z0-9_-]+)/.exec(text)
  if (q && DRIVE_ID.test(q[1])) return q[1]
  return null
}

export const EXTERNAL_REL = 'noopener noreferrer nofollow'
