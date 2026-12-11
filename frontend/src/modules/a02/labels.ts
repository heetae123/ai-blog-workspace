// Korean UI text of the editor: save status (16.4), mode names and converter warnings (9.3).
import type { DriveStatus } from './api'
import type { Mode, SessionState } from './session'
import type { Warning } from './model'

export const MODE_LABEL: Record<Mode, string> = { RICH: '편집', MARKDOWN: 'Markdown', PREVIEW: '미리보기' }

const WARNING_TEXT: Record<string, string> = {
  A04_UNDERLINE_DROPPED: '밑줄은 Markdown에 없어 글자만 남습니다.',
  A04_HARD_BREAK_DROPPED: '제목 안의 줄바꿈은 공백으로 바뀝니다.',
  A04_TABLE_CELL_FLATTENED: '표 칸 안의 여러 문단은 줄바꿈(<br>)으로 이어 붙습니다.',
  A04_RAW_HTML_PRESERVED: '원시 HTML 블록은 렌더링하지 않고 원문 그대로 보존합니다.',
  A04_INLINE_HTML_AS_TEXT: '문장 안의 HTML 태그는 글자 그대로 둡니다.',
  A04_FRONT_MATTER_PRESERVED: '맨 앞의 front matter는 원문 블록으로 보존합니다.',
  A04_FOOTNOTE_UNSUPPORTED: '각주는 지원하지 않아 글자 그대로 둡니다.',
  A04_EXTERNAL_IMAGE_LINKED: '외부 이미지는 내려받지 않고 주소만 연결합니다.',
  A04_IMAGE_SRC_REMOVED: '허용되지 않는 이미지 주소는 빼고 설명 글자만 남깁니다.',
  A04_LINK_REMOVED: '허용되지 않는 링크 주소는 빼고 글자만 남깁니다.',
  A04_RAW_HTML_AS_CODE: '원시 HTML은 코드 블록으로 바뀝니다.',
  A04_ASSET_PATH_MISSING: '저장소 경로가 없는 이미지·첨부가 있습니다.',
}

export function warningText(w: Warning): string {
  return WARNING_TEXT[w.code] ?? w.message
}

/** Where the warning applies, in words ("3번째 줄", "본문 5번째 블록"). */
export function warningWhere(w: Warning): string {
  const md = /^L(\d+):C(\d+)$/.exec(w.path)
  if (md) return `${md[1]}번째 줄 ${md[2]}번째 칸`
  const ptr = /^\/doc\/content\/(\d+)/.exec(w.path)
  if (ptr) return `본문 ${Number(ptr[1]) + 1}번째 블록`
  return w.path === '' ? '문서 전체' : w.path
}

type DriveView = Pick<DriveStatus, 'connected' | 'state'> | null | undefined

/** One line for the save state, in the priority of 16.4 (unapplied Markdown beats "changed"; it never reads as saved). */
export function saveLabel(s: SessionState, drive: DriveView): string {
  if (s.readOnly === 'trashed') return '읽기 전용 · 휴지통에 있는 글'
  if (s.readOnly === 'invalid') return '읽기 전용 · 글 형식 오류로 자동 저장 중지'
  if (s.readOnly === 'locked') return '읽기 전용 · 다른 탭에서 편집 중'
  if (s.mdUnapplied) return s.mdPending ? 'Markdown 변경 미적용(확인 필요)' : 'Markdown 변경 적용 대기 중'
  const sv = s.saver
  if (sv.status === 'conflict') return '저장 충돌 · 어느 쪽을 쓸지 선택해 주세요'
  if (sv.status === 'halted') return `자동 저장 중지 · ${sv.haltMessage}`
  if (sv.status === 'retrying') return '저장 실패, 다시 시도 중'
  if (sv.status === 'saving') return '저장 중'
  if (sv.status === 'dirty') return '변경됨'
  if (!s.savedInSession && !s.postId) return '새 글 · 아직 입력 없음'
  if (!s.savedInSession) return '변경 없음'
  if (drive?.connected) {
    if (drive.state === 'SYNCING') return 'Drive 동기화 중'
    if (drive.state === 'SYNCED') return '원본 저장 완료'
    if (drive.state === 'FAILED') return '임시 저장 완료 · Drive 저장 실패'
    if (drive.state === 'REVIEW_REQUIRED') return '임시 저장 완료 · Drive 확인 필요'
    return '임시 저장 완료'
  }
  return drive ? '임시 저장 완료 · Drive 연결 없음' : '임시 저장 완료'
}

export function saveTone(s: SessionState): 'ok' | 'warn' | 'error' | 'muted' {
  if (s.readOnly) return 'muted'
  if (s.mdUnapplied) return 'warn'
  switch (s.saver.status) {
    case 'conflict':
    case 'halted':
      return 'error'
    case 'retrying':
      return 'error'
    case 'saving':
    case 'dirty':
      return 'warn'
    default:
      return s.savedInSession ? 'ok' : 'muted'
  }
}

const SOURCE_REASON: Record<string, string> = {
  DRIVE_NOT_CONNECTED: 'Google Drive가 연결되어 있지 않아 본문을 읽지 못했습니다.',
  REAUTH_REQUIRED: 'Google Drive 연결이 만료되어 본문을 읽지 못했습니다. 다시 연결해 주세요.',
  DRIVE_ERROR: 'Google Drive에서 본문을 읽는 중 오류가 났습니다.',
  ORIGINAL_MISSING: 'Drive에서 이 글의 원본 파일을 찾을 수 없습니다.',
  ORIGINAL_MISMATCH: 'Drive 원본의 내용이 기록과 달라 본문을 읽지 못했습니다.',
}

export function unavailableReason(reason: unknown): string {
  return typeof reason === 'string' && SOURCE_REASON[reason] ? SOURCE_REASON[reason] : '글 본문을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.'
}

export const UPLOAD_ERRORS: Record<string, string> = {
  A06_FILE_TOO_LARGE: '파일이 너무 큽니다. 전체 50MB, 이미지는 20MB까지 올릴 수 있습니다.',
  A06_FILE_TYPE_NOT_ALLOWED: '이 형식의 파일은 올릴 수 없습니다. (SVG·HTML·실행 파일은 제외됩니다.)',
  A06_IMAGE_TOO_LARGE: '이미지가 너무 큽니다. 한 변 10,000px, 4,000만 화소까지 가능합니다.',
  A06_LIMIT_EXCEEDED: '보관할 수 있는 자산 한도를 넘었습니다.',
}
