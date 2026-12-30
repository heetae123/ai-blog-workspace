import { ApiError } from './client'

/** Korean user-facing text per error code. Raw codes and enum values are never shown to users. */
const MESSAGES: Record<string, string> = {
  A10_INVALID_CREDENTIALS: '이메일 또는 비밀번호가 올바르지 않습니다.',
  A10_PASSWORD_POLICY: '새 비밀번호가 보안 기준을 충족하지 않습니다. 더 길고 추측하기 어려운 비밀번호를 사용해 주세요.',
  A10_LAST_ADMIN: '마지막 관리자 계정은 변경할 수 없습니다.',
  A10_LAST_LOGIN_METHOD: '비밀번호가 없는 계정은 Google 로그인 연결을 해제할 수 없습니다. 먼저 비밀번호를 설정해 주세요.',
  A10_OAUTH_NOT_CONFIGURED: '이 연결은 아직 서버에 설정되지 않았습니다. 관리자에게 문의해 주세요.',
  A10_OAUTH_ORIGIN_MISMATCH: '접속 주소가 서비스에 등록된 주소와 다릅니다. 등록된 주소로 다시 접속해 주세요.',
  A10_OAUTH_STATE_INVALID: '로그인 요청이 만료되었거나 이미 사용되었습니다. 처음부터 다시 시도해 주세요.',
  A10_OAUTH_PROVIDER_DENIED: '외부 서비스에서 권한 허용이 거부되었습니다.',
  A10_OAUTH_EXCHANGE_FAILED: '외부 서비스와 인증 정보를 주고받지 못했습니다. 잠시 후 다시 시도해 주세요.',
  A10_OAUTH_SCOPE_INSUFFICIENT: '필요한 권한이 모두 허용되지 않았습니다. 요청한 권한을 모두 허용해 다시 연결해 주세요.',
  A10_GOOGLE_ACCOUNT_NOT_LINKED:
    '이 Google 계정은 연결되어 있지 않습니다. 이메일과 비밀번호로 로그인한 뒤 계정 설정에서 Google 로그인을 연결해 주세요.',
  A10_GOOGLE_EMAIL_UNVERIFIED: 'Google에서 이메일 인증이 확인되지 않은 계정입니다.',
  A10_IDENTITY_ALREADY_LINKED: '이 Google 계정은 이미 다른 계정에 연결되어 있습니다.',
  A10_CONNECTION_NOT_CONNECTED: '연결되어 있지 않습니다. 먼저 연결해 주세요.',
  A10_CONNECTION_REAUTH_REQUIRED: '연결이 만료되었습니다. 다시 연결해 주세요.',
  A13_UNAVAILABLE: '지금은 물어볼 수 없습니다. 글쓰기와 저장, 발행은 그대로 됩니다.',
  A13_RAG_NOT_APPROVED: '아직 승인하지 않은 RAG입니다. 먼저 승인해 주세요.',
  A13_RAG_TOO_FINE: '글이 많아서 이 RAG로는 찾을 수 없습니다. 글을 길게 자르는 RAG나 기본 RAG를 골라 주세요.',
  A13_RAG_LIMIT: 'RAG를 더 만들 수 없습니다. 쓰지 않는 것을 지운 뒤 다시 저장해 주세요.',
  A13_ANSWER_GONE: '이 답은 더 이상 없습니다. 다시 물어봐 주세요.',
  AUTH_REQUIRED: '로그인이 필요합니다.',
  CSRF_FAILED: '보안 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.',
  PERMISSION_DENIED: '이 작업을 할 권한이 없습니다.',
  NOT_FOUND: '요청한 대상을 찾을 수 없습니다.',
  VALIDATION_FAILED: '입력한 내용을 확인해 주세요.',
  RATE_LIMITED: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
  EXTERNAL_SERVICE_ERROR: '외부 서비스에 일시적인 문제가 있습니다. 잠시 후 다시 시도해 주세요.',
  SERVICE_UNAVAILABLE: '서비스를 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.',
  INTERNAL_ERROR: '서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
}

const UNKNOWN = '알 수 없는 오류가 발생했습니다.'

export function messageForCode(code: string): string | undefined {
  return MESSAGES[code]
}

/** Korean message for any thrown value. Transport errors (NETWORK_ERROR, TIMEOUT...) already carry Korean text. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return MESSAGES[err.code] ?? (err.message || UNKNOWN)
  return UNKNOWN
}

/** Provider names as the user sees them. */
export const PROVIDER_LABEL = {
  GOOGLE_LOGIN: 'Google 로그인',
  GOOGLE_DRIVE: 'Google Drive',
  GITHUB: 'GitHub',
} as const

export const PROVIDER_PATH_LABEL: Record<string, string> = {
  google_login: PROVIDER_LABEL.GOOGLE_LOGIN,
  google_drive: PROVIDER_LABEL.GOOGLE_DRIVE,
  github: PROVIDER_LABEL.GITHUB,
}
