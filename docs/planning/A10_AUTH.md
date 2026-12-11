# AI Blog Workspace — A10 계정·인증·권한 상세 기획서

- 문서 버전: 1.1 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
계정·인증·권한 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00 |
| 소유 범위(초안) | backend/apps/accounts/**, frontend/src/modules/auth/**; user/session/preferences/external credentials. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A10-01 B 개인 우선·확장 가능 / A10-02 C 이메일+Google / A10-03 B 관리자·일반 사용자.
- AUD-06: 실제 사용자는 1명(최초 관리자 계정). 공개 회원가입·사용자 초대·조직 관리는 제외하고, 이메일·비밀번호와 Google 로그인은 같은 로컬 계정에 연결. 승인되지 않은 Google 계정으로 새 사용자를 자동 생성하지 않는다. 서비스 로그인과 Google Drive 접근 권한은 별개로 관리.
- 초기 개인 PC, 공개 회원가입 비활성; 운영 최초 관리자 생성은 로컬 관리 명령으로만. 관리자/일반 사용자 역할, 모든 개인 객체 owner_id 및 서버 권한 검사. 관리자 권한은 시스템 관리용으로 사용하고 개인 원본 열람 권한 자동 확대 금지. 추후 확장 가능하되 조직·세분화 역할 제외.
- 이메일/비밀번호 Django 인증, 안전한 해시, 로그인 시 session rotation, HttpOnly SameSite 쿠키, CSRF 보호, rate limit, 로그아웃 세션 무효화. localhost HTTP 개발/운영 시 Secure cookie 제약 확인, 동일 origin 및 host/origin allowlist, 인터넷 공개 금지. Google 로그인은 OIDC state/nonce/PKCE 및 issuer/audience 검증, 검증된 이메일 사용, 계정 연결은 로그인 사용자 확인 후 처리; 이메일 일치만으로 자동 연결하지 않음.
- Google Drive OAuth와 Google 로그인 별개 목적·토큰. GitHub 발행 인증도 소스 코드 권한과 분리. 서비스 제공자 허용 localhost callback 유형/포트를 실제 등록 검증; 로그인·Drive·GitHub 각각 별도 상태 및 권한 최소화. 인증서/토큰이 필요한 외부 요청은 HTTPS. 로컬 리디렉션 지원 불가 시 사용자 승인 후 안전한 대안 검토, 공개 터널 도입 금지. AUD-07: Google OAuth 앱은 Personal Mode 우선 검증, 불가 시 Production 게시 요건 검토(검토 순서만 승인됨). 인증 방식 변경·권한 확대·Google 검증 절차가 필요하면 근거를 보고. 연결별 상태는 Connection.status(CONNECTED/REAUTH_REQUIRED/ERROR/NOT_CONNECTED)로 제공.
- 외부 refresh/access token은 서버 측 암호화(키는 DB 및 Git과 분리, OS 보안 저장소/보호된 secret 파일 후보), 브라우저 반환/로그 금지. 만료·해제 처리, 연결 제거 시 동기화 작업 안전 중지, 보관 원본 무삭제. 운영 키 및 토큰은 에이전트 금지. 운영 키·토큰 파일은 운영 OS 사용자만 읽을 수 있게 하고 개발 에이전트 OS 사용자의 접근이 거부되는지 검증(AUD-03).
- 계정 설정 GET/PATCH(테마 system/light/dark, language ko 기본, font_scale 제한 범위, notifications boolean); A01 기기별 상태 LocalStorage 계정·환경 네임스페이스. 설정 실패는 캐시/기본값, 성공 거짓 표시 금지.

## 3. 선행 인터페이스 및 데이터 계약
/auth/login, /auth/logout, /auth/me, /auth/preferences, /auth/connections, OAuth start/callback/disconnect. OAuth provider 등록·redirect 지원 미검증, 실제 secrets 미포함.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A10-R01 | 로그인·세션 | 비밀번호·Google 실제 로그인·로그아웃·CSRF, 미승인 Google 계정 자동 생성 거부, 계정 연결 재인증 — 기대 결과 일치, 실패·경계 포함 |
| A10-R02 | 권한·소유권 | 타 계정 접근·관리자 제한·직접 API — 기대 결과 일치, 실패·경계 포함 |
| A10-R03 | 토큰 보호 | 암호화·갱신·해제·재인증 필요 상태·로그 마스킹 — 기대 결과 일치, 실패·경계 포함 |
| A10-R04 | 사용자 설정 | 저장·복원·타 기기·잘못된 값 — 기대 결과 일치, 실패·경계 포함 |
| A10-R05 | 로컬 콜백 | 실제 provider 설정 및 외부 접근 차단 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S1 계약 보강, 작성자 제안)

2026-12-12. AUD-P1-02·AUD-P1-20·AUD-P2-29를 닫는 구현 기준이다. 상세와 값 표는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·12절, HTTP는 `../contracts/openapi.yaml`(v0.4.0)이 기준이며 이 절과 다르면 계약을 따른다.

- CSRF: `GET /auth/csrf`로 토큰을 받고 모든 POST·PUT·PATCH·DELETE에 `X-CSRFToken`을 보낸다. 로그인 요청도 CSRF를 검사한다(view에서 직접).
- 로그인: `POST /auth/login` → `Account`. 실패는 구분 없이 401 `A10_INVALID_CREDENTIALS`, 이메일별 연속 실패 5회면 15분간 429 `RATE_LIMITED`. 세션은 로그인부터 14일, 로그인 때 세션 키와 CSRF 토큰 교체. 쿠키는 HttpOnly·SameSite=Lax, Secure 없음(loopback HTTP 전용).
- 비밀번호: 12~128자. 변경은 `POST /auth/password`, 분실 시 `manage.py reset_password`. 최초 관리자는 `manage.py create_admin`으로만 만든다(공개 가입 없음, AUD-06).
- OAuth: Google 로그인 시작만 GET(비로그인, `google_login` 전용). Google 로그인 연결과 Drive·GitHub 연결 시작은 `POST /auth/connections/{provider}/start`(세션 + CSRF, 인증 주소를 응답으로 반환). state는 필수·1회용·10분·세션에 묶음, PKCE S256, Google 로그인은 nonce와 ID token 검증. callback은 항상 화면 경로로 302 하고 오류는 `?error=<code>`로 전달한다. 연결되지 않은 Google 계정은 로그인 거부(계정 자동 생성 없음).
- GitHub: OAuth App(`repo` scope) 방식. scope로는 저장소를 제한하지 못하는 점은 사용자 확인 필요(12.3절).
- 연결 상태: `Connection.status` 네 값의 생성 조건은 12.4절. 다른 모듈은 `apps/accounts/interfaces.py`의 `get_access_token`·`report_connection_result`만 쓴다.
- 토큰 암호화: Fernet, 키는 `AIBW_TOKEN_ENC_KEYS` 또는 `AIBW_TOKEN_ENC_KEYS_FILE`, 교체는 `manage.py rotate_token_keys`.
- 시험 추적: A10-R01(로그인·로그아웃·CSRF·시도 제한·미연결 Google 거부·연결 재인증), A10-R02(타 계정 접근·`A10_LAST_ADMIN`), A10-R03(암호화·갱신·해제·REAUTH_REQUIRED·로그에 토큰 없음), A10-R04(설정 기본값·잘못된 값 422), A10-R05(실제 provider 등록은 STAGING, 미검증으로 기록). 음성 케이스: state 재사용, 다른 세션의 state, 만료 state, cross-site 시작, CSRF 없는 연결 시작.
