# 모듈 간 선행 계약 — 검토용 v0.4

2026-12-11 KST. 사용자가 승인한 기능 방향을 개발 가능한 초기 계약으로 구체화한 제안. v0.2는 감사 후 사용자 결정 AUD-01~12([`../decisions/AUDIT_FINAL_DECISIONS.md`](../decisions/AUDIT_FINAL_DECISIONS.md))를 반영했다(새 경로·필드 이름은 작성자 제안). 구현·API 실연동 결과가 아니며, A00 기반 구현 전 검토/승인/기준 커밋 필요. OpenAPI 3.1 및 JSON Schema 2020-12. API 경로는 `/api/v1` 기준, UI 경로는 11절. v0.4(2026-12-12)는 S1 계약 보강으로 8~12절(모듈 오류 코드, A04 변환, A09-Core 작업, A01 등록·조회, A10 인증)을 더했다. 모두 작성자 제안이며 검토가 필요하다. 2026-12-26(OpenAPI 0.8.0)에 22절(A13 내 글에 물어보기)을 더했다.

## 1. 공통 원칙
- 동일 origin session cookie + unsafe method CSRF header, 서버 owner 검사. OAuth 로그인 시작(GET, google_login 전용)은 비인증 허용하되 외부 연결 시작은 로그인한 사용자의 POST + CSRF로만 하고 state·nonce·PKCE를 검증한다. callback은 state 필수·1회용(12절). 운영 루프백 한정.
- UUID, UTC ISO 8601, nonnegative revision, SHA-256 hex. Document JSON hash canonicalization 고정 전 fixture 승인. 생성 201, 작업 접수 202(완료 아님), 빈 성공 204, 400/401/403/404/409/422/429/5xx 오류. `Error.json`, trace_id, retryable. 외부 응답 원문/비밀 금지.
- 목록 cursor/limit, 안정적 정렬 `(updated_at,id)` 또는 명시된 기준; 권한 필터 후 집계. 변경 API는 필요한 base revision/중복 키 사용. 자료/작업의 필수 조합 및 상태 의존 조건은 아래 규칙과 런타임 검사로 보완한다.
- 문서 Node 스키마는 노드·서식 이름과 text 규칙까지 검사한다. 노드별 attrs·자식 규칙은 9절 카탈로그가 기준이고 공통 변환기의 검증 함수가 강제한다. JSON Schema만으로 권한·관계·상태 전이 검증 불가. DRF Serializer와 서비스 규칙 병행.

## 2. A01 계약 식별자 매핑
| ID | 제공자 | 연결 |
|---|---|---|
| A01-C01~03 | 각 UI 모듈 | module-registry.ts, UI routes, right panel |
| A01-C04 | A02/A03 | NavigationGuard + draft write ACK |
| A01-C05 | A10 | /auth/preferences |
| A01-C06 | A03 | /posts, /dashboard |
| A01-C07 | A05/A09 | /storage/drive/status, /jobs |
| A01-C08 | A07/A09 | /publish/status, /jobs |
| A01-C09 | A09/A11 | /jobs, /notifications |
| A01-C10 | A10 | /auth/me, /auth/logout |
| A01-C11 | A00 | Error schema, loading/error UI |
| A01-C12 | A02/A03/A06 | UI routes /posts/new, /posts, /references |
| A01-C13 | A13 | UI routes /ask, /ask/how/:scene, /lab/*. 메뉴 `물어보기`·`RAG 실험실`(11.4), 홈의 질문 칸과 글 검색에서도 이어진다(22.6) |

## 3. 서비스 내부 공개 계약(동일 Django 프로세스, HTTP 강제 없음)
| ID | 제공 → 소비 | 입출력 및 책임 |
|---|---|---|
| C03-DRAFT | A03 → A02/A09 | write(base_revision, document, key) → snapshot; snapshot(post, revision); reconcile_verified(post, rev, hash, external_ref) → exact cleanup + 읽기 캐시 교체(AUD-09); read_document(post) → 미동기화 본문 → 유효한 읽기 캐시 → Drive 원본 순 |
| C03-IMPORT | A03 → A02 | import_markdown(MarkdownImport) → 새 게시글(가져온 글은 A02 편집기에서 열림); 진입 화면은 A03 게시글 화면이며 A01 메뉴·계약은 바꾸지 않음; 변환은 C04, 입력 파일 무수정, 발행 없음(AUD-05) |
| C03-POST | A03 → A08/A06/A09 | authorized_post(owner,id), search/summary; 타 모듈 직접 테이블 쓰기 금지 |
| C04-CONVERT | A04 → A02/A03(가져오기)/A09 | ConversionRequest → ConversionResult; source/target 별 필드 검증, 지원 노드/경고/원본 보존. 브라우저와 서버가 같은 TypeScript 변환기·같은 converter_version을 사용(AUD-02). 서버는 CLI 하위 프로세스로 호출(9.6절) |
| C05-STORE | A05 → A03/A09/A06 | put_verified(owner, logical_id, bytes, expected_hash, prior_ref) → external_id/hash(같은 원본 파일 ID 유지·내용 갱신, AUD-08); get_verified; preserve_version(post, revision, label) → 중요·발행 버전 snapshot; reconcile; conflict handling |
| C06-ASSET | A06 → A02/A09 | authorized_asset, prepare_publish_assets(selected_ids) → safe paths+bytes+hashes; references(owner,post) |
| C07-PUBLISH | A07 → A09 | publish(prepared files, destination, base commit, revision, key) → commit/pr ref+state(재발행은 같은 경로 갱신); unpublish(destination, approved_paths, key) → 삭제 commit/PR(AUD-11); list_repositories(); reconcile existing result; never force |
| C09-JOB | A09 → A02/A03/A05/A06/A07/A11 | A09-Core(AUD-10): enqueue(JobRequest) → Job; read/retry/cancel; lease and checkpoint state; register_handler(kind, handler). Core는 A00 외 모듈에 의존하지 않는다. 실제 워크플로 결합은 A09-Orchestration. 함수 모양·상태 전이·확인 입력은 10절 |
| C10-AUTH | A10 → all | principal/role/owner scope; scoped credentials server-only; no raw token in response/log. get_access_token·report_connection_result·update_user는 12.4절 |
| C11-OBS | A11 → A01/A12 | health/logs/backup/notifications; read-only system metrics |
| C13-ASK | A03 → A13 | post_versions(owner) → 휴지통에 없는 글의 (ID, 판); read_post_texts(owner, ids) → 제목과 본문의 글자; list_post_summaries(owner, post_ids, include_trashed) → 아직 있는 글인지. 읽기만 한다(22절) |
| C13-FORGET | A13 → A09 | forget_post(owner, post_id) → 바뀐 답의 수. 글을 영구 삭제하는 작업이 `purge_post` 바로 앞에서 부른다. 되풀이해도 된다. 다른 모듈이 A13을 부르는 곳은 여기뿐이다(22.10) |

## 4. 중요한 상태·필드 조건
- DraftWrite: base_revision가 현재 값과 다르면 409; 동일 키+동일 요청의 재전송만 이전 결과 반환. 메타 변경과 본문 변경이 revision을 올리는 규칙을 A03가 일원화. 저장 중 후속 버전 유지. Snapshot source는 DB/DRIVE 실제 조회 출처.
- ConversionRequest JSON이면 document, MARKDOWN이면 markdown 필수. 결과 target JSON이면 document, 그 외 content 필수(스키마 if/then으로 강제). BLOCKING 경고가 있으면 blocked=true이고 출력은 생략되며 적용/발행 금지; 사용자 승인된 lossy 경고는 미리보기 hash와 함께 묶어 검증. 변경된 원본에는 이전 승인 재사용 금지.
- Reference FILE은 asset_id, URL은 http/https URL, DRIVE_FILE은 drive_file_id 필요. 서버 URL 자동 접속 금지. Relation RELATED 무방향 정규화·unique, 나머지는 방향 유지. 권한 및 자기 연결 금지.
- JobRequest DRIVE_SYNC/GITHUB_PUBLISH/VERSION_RESTORE/VERSION_PRESERVE/POST_DELETE는 post_id+revision, ASSET_UPLOAD는 asset_id; GITHUB_PUBLISH는 destination_id+approved_preview_hash+approved_asset_ids 필수. GITHUB_UNPUBLISH는 post_id+destination_id+approved_paths 필수이며 사용자가 확인한 경로가 현재 발행 기록과 같을 때만 실행(AUD-11). 실제 승인된 preview와 대상 비교, 공개 파일 명시. 삭제 요청은 별도 확인 증적 검증 후 enqueue. 성공 단계 참조는 내부 DB에 보존, UI는 요약만.
- 버전(AUD-08): 자동 저장·Drive 동기화는 같은 원본 파일을 갱신하며 버전 사본을 만들지 않는다. Version.labels는 IMPORTANT(사용자 지정)·PUBLISHED(발행 성공 시 A09가 A05에 요청)만 가지며 같은 revision은 사본 하나에 표시를 함께 둔다. VERSION_PRESERVE 작업은 `POST /posts/{id}/versions`(IMPORTANT) 또는 발행 성공 시 A09 내부 생성(PUBLISHED)으로만 만들며, 클라이언트가 `POST /jobs`로 직접 요청하면 422로 거부한다. 발행 버전의 GitHub 대응 정보(대상·경로·commit)는 Version에 복제하지 않고 A07 발행 기록에서 revision으로 조회한다. 보존되지 않은 중간 상태는 지정·복원 대상이 아니다. 복원은 보존 버전을 읽어 새 revision을 만든다.
- 읽기 캐시(AUD-09): Drive 업로드·hash 검증 성공 뒤에만 게시글별 마지막 검증 본문 하나로 교체. DocumentSnapshot.source가 VERIFIED_CACHE이면 verified_at과 recheck 필수. 캐시는 Drive 원본의 대체 권위가 아니며 물리 위치(DB 테이블 또는 보호된 파일)는 후속 설계.
- 삭제(AUD-11): DELETE /posts/{id}는 휴지통 이동. POST_DELETE는 로컬·Drive 데이터와 임시 본문·읽기 캐시를 정리하되 GitHub 발행물은 유지. 공유 자료는 다른 참조가 있으면 지우지 않는다. 외부 발행물 삭제는 GITHUB_UNPUBLISH로만 하며 재시도를 위해 발행 기록(대상·경로·commit)과 작업 식별자를 보존한다. 로컬 삭제와 외부 삭제 상태를 구분한다. POST_DELETE의 "관리 레코드 삭제"는 게시글 본문·메타를 지우되 A07 발행 기록과 post_id는 최소 정보(tombstone)로 남긴다. 따라서 로컬 영구 삭제 뒤에도 같은 post_id로 GITHUB_UNPUBLISH를 새로 요청하거나 재시도할 수 있고, `GET /publish/status?post_id`는 보존된 발행 기록을 돌려준다(작성자 제안).
- DriveStatus SYNCED는 검증된 동일 revision 의미; PublishStatus PR_OPEN과 PUBLISHED 구분, deployment_state는 독립이며 별도 웹사이트가 없는 MVP-A(AUD-01, profile GITHUB_REPOSITORY_VIEW)에서는 NOT_APPLICABLE. 외부 삭제 완료는 UNPUBLISHED. Dashboard total은 휴지통 제외(보관 포함), draft는 활성 작성중, published_current는 현재 revision의 검증 발행 기준. 서로 배타적인 합계 아님.
- Connection.connected는 status가 CONNECTED일 때만 true다(둘이 다르면 서버 오류). 작업 종류별 필수 필드 조합(위 JobRequest 규칙)은 기존 관례대로 이 문서 규칙과 서버 검증으로 강제하며 스키마 if/then은 DocumentSnapshot 캐시 필드에만 두었다.
- 사용자 설정 서버 PATCH는 허용 필드만, LocalStorage는 UI 배치만; 인증/토큰/본문 금지. 복구 본문 IndexedDB 제안은 A02의 별도 경계 및 정리 절차를 적용.
- A11 관리자 지표는 읽기 전용, 실제 수치 없으면 null/UNKNOWN. job retry는 A09 권한/상태 검사 재사용.

## 5. 승인 전에 남은 기술 검증
OpenAPI validator/DRF/TS 생성 호환성, 노드별 JSON 스키마·변환 fixture, 공통 TS 변환기의 서버 측 Node 호출 방식과 브라우저/서버 결과 일치(AUD-02), OAuth 게시 방식(Personal Mode 여부, AUD-07)·localhost redirect·권한, Drive 파일 선택/동시 수정, GitHub 저장소 화면 렌더링(AUD-01)·저장소 목록 권한·PR 정책, 데이터베이스 migration/인덱스, 포트/자원/백업 경로. 계약 스키마 변경은 A00 승인 PR, 영향 모듈 재검증. HTTP 문서는 초안이다. S1 모듈(A10·A04·A09-Core·A01)의 세부 응답, CSRF/redirect, 입력별 조건은 8~12절에서 보강했고 나머지 모듈은 각 단계의 계약 보강에서 다룬다.

## 6. 공통 오류 응답과 오류 코드 (A00, 2026-12-12 작성자 제안)

모든 오류는 `Error` 스키마(`code`, `message`, `trace_id`, `retryable`, 선택 `details`)로 응답하고 `X-Trace-Id` 응답 헤더와 같은 값을 쓴다. `message`는 사용자에게 보여 줄 한국어 문장이며 내부 예외·인증 정보·본문을 담지 않는다. 모듈별 코드는 `A05_DRIVE_API_TIMEOUT`처럼 모듈 접두사를 붙이고 아래 공통 코드와 겹치지 않게 한다.

| 코드 | HTTP | retryable | 의미 |
|---|---|---|---|
| `MALFORMED_REQUEST` | 400 | false | 요청을 해석할 수 없음(본문·헤더 형식, 허용되지 않은 Host, 대응 코드가 없는 4xx) |
| `AUTH_REQUIRED` | 401 | false | 로그인 필요 |
| `CSRF_FAILED` | 403 | false | CSRF 검사 실패 |
| `PERMISSION_DENIED` | 403 | false | 권한 없음 |
| `NOT_FOUND` | 404 | false | 대상 없음 또는 접근 불가(존재 여부를 노출하지 않음) |
| `METHOD_NOT_ALLOWED` | 405 | false | 허용되지 않은 메서드 |
| `NOT_ACCEPTABLE` | 406 | false | 요청한 응답 형식(Accept)을 줄 수 없음. API는 JSON만 응답 |
| `REVISION_CONFLICT` | 409 | false | 기준 revision이 현재 값과 다름. `details.current_revision` |
| `DUPLICATE_REQUEST` | 409 | false | 같은 중복 방지 키에 다른 요청 |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | false | 지원하지 않는 Content-Type |
| `VALIDATION_FAILED` | 422 | false | 입력 검증 실패. `details.fields`에 필드별 메시지 목록 |
| `RATE_LIMITED` | 429 | true | 요청 한도 초과. `Retry-After` 헤더 |
| `INTERNAL_ERROR` | 500 | false | 처리하지 못한 서버 오류(상세는 로그에만) |
| `EXTERNAL_SERVICE_ERROR` | 502 | true | 외부 서비스 일시 오류 |
| `SERVICE_UNAVAILABLE` | 503 | true | DB 등 필수 자원 사용 불가 |

- 요청 헤더 `X-Trace-Id`는 영문·숫자·`-`·`_` 8~64자일 때만 이어 쓰고, 아니면 서버가 새로 만든다.
- 세션·CSRF 쿠키 이름은 환경 접두사(`aibw_test_`, `aibw_staging_`, `aibw_prod_`)를 붙인다(AUD-P1-03).
- 위 표에 없는 프레임워크 예외는 HTTP 상태가 같은 공통 코드로 바꾸고, 대응 코드가 없는 4xx는 `MALFORMED_REQUEST`, 5xx는 `INTERNAL_ERROR`로 응답한다. 프레임워크 기본 HTML 오류 화면(400·403·404·500)도 같은 JSON 형식으로 바꾼다.
- 사용자 이메일은 전체를 소문자로 정규화해 저장하고 대소문자 구분 없이 하나만 허용한다(이메일 로그인과 Google 로그인을 같은 계정에 연결, AUD-06).
- `GET /health`(A00)는 인증 없이 서비스와 DB 연결만 알려 준다. 관리자용 상세는 A11 `/admin/health`.

## 7. Stub 규약 (A00, AUD-P1-06)

- 개발 중 임시 구현은 파일 첫 줄 근처에 `STUB:` 표식 주석을 단다(`# STUB: <대체할 모듈과 이유>` 또는 `// STUB: …`).
- 시험 전용 가짜 구현은 `tests/` 또는 `__tests__/`, `*.test.*` 아래에만 두며 Stub으로 세지 않는다.
- 탐지는 주석 형태와 관계없이 `STUB:` 문자열을 찾는다(`#`, `//`, `/* */`, JSX `{/* */}`, docstring). 검사 스크립트 자신, `tests/`·`__tests__/`·`*.test.*`·`test_*.py`, 생성된 `migrations/`는 제외한다.
- `scripts/check_stubs.py --mode staging`은 운영 코드 경로(`backend/`, `frontend/src/`)의 `STUB:` 표식을 찾으면 실패한다. TEST 모드는 목록만 보고한다.
- TEST 환경용 외부 서비스 시험 어댑터(`apps/<app>/adapters/fake_*.py`, `apps/accounts/oauth/fake_*.py`)는 계약을 끝까지 구현한 대체물이며 Stub이 아니다. 설정 `AIBW_EXTERNAL_MODE=fake`는 `APP_ENV=TEST`에서만 허용하고 STAGING·PROD는 시작할 때 거부한다. 실제 어댑터와 같은 `Protocol`을 구현하고 같은 계약 시험을 통과해야 한다.

## 8. 모듈 오류 코드 (S1 계약 보강, 2026-12-12 작성자 제안)

공통 코드(위 6절)로 표현되지 않는 경우에만 쓴다. 모두 `AppError(code, http_status, message, retryable, details)`로 낸다. HTTP가 `-`인 코드는 HTTP 응답이 아니라 `Job.error.code`, `Connection.error_code`, callback redirect의 `?error=` 값으로만 나타난다.

| 코드 | HTTP | retryable | 의미 |
|---|---|---|---|
| `A10_INVALID_CREDENTIALS` | 401 | false | 이메일·비밀번호 불일치(없는 이메일·비활성 계정과 구분하지 않음). 비밀번호 변경의 재인증 실패에도 사용 |
| `A10_PASSWORD_POLICY` | 422 | false | 새 비밀번호가 정책 위반. `details.fields.new_password` |
| `A10_LAST_ADMIN` | 409 | false | 마지막 활성 ADMIN의 비활성화·강등, 자기 자신 비활성화 |
| `A10_LAST_LOGIN_METHOD` | 409 | false | 비밀번호가 없는 계정의 Google 로그인 연결 해제 |
| `A10_OAUTH_NOT_CONFIGURED` | 503 | false | 해당 provider의 client 설정이 없음 |
| `A10_OAUTH_ORIGIN_MISMATCH` | 422 | false | 요청 origin이 `AIBW_PUBLIC_ORIGIN`과 다름. `details.canonical_origin` |
| `A10_OAUTH_STATE_INVALID` | - | false | state 없음·만료·재사용·세션/사용자/provider 불일치 |
| `A10_OAUTH_PROVIDER_DENIED` | - | false | 사용자가 동의를 거부했거나 provider가 `error`를 돌려줌 |
| `A10_OAUTH_EXCHANGE_FAILED` | - | true | code 교환·ID token 검증·사용자 정보 조회 실패 |
| `A10_OAUTH_SCOPE_INSUFFICIENT` | - | false | 부여된 scope에 필요한 scope가 없음 |
| `A10_GOOGLE_ACCOUNT_NOT_LINKED` | - | false | 연결되지 않은 Google 계정으로 로그인 시도(계정 자동 생성 없음, AUD-06) |
| `A10_GOOGLE_EMAIL_UNVERIFIED` | - | false | Google `email_verified`가 false |
| `A10_IDENTITY_ALREADY_LINKED` | - | false | 그 Google 계정이 다른 로컬 계정에 이미 연결됨 |
| `A10_CONNECTION_NOT_CONNECTED` | 409 | false | 외부 자격 증명이 없음(`get_access_token`) |
| `A10_CONNECTION_REAUTH_REQUIRED` | 409 | false | 자격 증명이 만료·취소되어 다시 연결해야 함 |
| `A04_DOCUMENT_INVALID` | 422 | false | Document가 노드·서식 카탈로그 위반. `details.violations[] = {path, code, message}` |
| `A04_INPUT_TOO_LARGE` | 413 | false | 크기·깊이·노드 수 한도 초과. `details.limit`, `details.actual` |
| `A04_CONVERTER_TIMEOUT` | 504 | true | 서버 변환기 10초 초과(프로세스 종료됨) |
| `A04_CONVERTER_UNAVAILABLE` | 503 | true | Node 실행 파일·CLI 파일 없음, 실행 실패, 버전 불일치 |
| `A04_CONVERTER_FAILED` | 500 | false | CLI 비정상 종료(exit 2·3)·출력 해석 실패 |
| `A09_KIND_NOT_CLIENT_REQUESTABLE` | 422 | false | 클라이언트가 `POST /jobs`로 요청할 수 없는 종류 |
| `A09_KIND_NOT_AVAILABLE` | 422 | false | 그 종류의 실행기가 아직 등록되지 않음 |
| `A09_INVALID_STATE` | 409 | false | 현재 상태에서 허용되지 않는 retry·cancel·resolve. `details.state`, `details.allowed_actions` |
| `A09_REVIEW_STALE` | 409 | false | `review_token`이 현재 값과 다름 |
| `A09_DECISION_NOT_ALLOWED` | 422 | false | `decision`이 `Job.review.options`에 없음 |
| `A09_SUPERSEDED` | - | false | 같은 대상의 더 새 작업으로 대체되어 취소됨 |
| `A09_LEASE_EXPIRED` | - | true | 실행 중 worker가 사라져 lease가 만료됨 |
| `A09_POST_NOT_TRASHED` | 409 | false | S5 추가. 휴지통에 없는 글의 영구 삭제 요청(19.4) |
| `A09_DELETE_CONFIRM_INVALID` | 409 | false | S5 추가. `confirm_token`이 없는 값이거나 만료·사용됨, 또는 다른 글·revision·사용자의 것. 삭제 계획을 다시 받아야 함 |
| `A09_DELETE_BLOCKED` | 409 | false | S5 추가. 그 글의 활성 발행 또는 영구 삭제 작업이 있어 삭제할 수 없음. `details.reason`(`PUBLISH_ACTIVE`·`DELETE_ACTIVE`), `details.job_id` |
| `A03_POST_TRASHED` | 409 | false | 휴지통에 있는 글에 대한 변경(메타 변경·임시 저장·복제·버전 지정·복원). 13.2 |
| `A03_NAME_CONFLICT` | 409 | false | 분류(같은 부모 안)·태그의 정규화 이름이 이미 있음. `details.existing_id` |
| `A03_SLUG_CONFLICT` | 409 | false | 직접 지정한 slug가 다른 글과 겹침 |
| `A03_CATEGORY_DEPTH` | 422 | false | 분류 깊이 2 초과(소분류 아래에 두거나, 자식이 있는 분류를 소분류로 이동) |
| `A03_CATEGORY_NOT_EMPTY` | 409 | false | 자식 분류가 있는 분류 삭제. `details.child_count` |
| `A03_LIMIT_EXCEEDED` | 422 | false | 소유자별 분류 500개·태그 2,000개 한도 초과. `details.limit` |
| `A03_IMPORT_APPROVAL_REQUIRED` | 409 | false | Markdown 가져오기에 WARNING 경고가 있는데 `approved_source_hash`가 없거나 다름. `details.source_hash`, `details.warnings` |
| `A03_IMPORT_BLOCKED` | 422 | false | Markdown 가져오기 변환 결과에 BLOCKING 경고. `details.warnings` |
| `A03_DOCUMENT_UNAVAILABLE` | 503 | true | 본문이 Drive 원본에만 있는데 읽을 수 없음. `details.reason`(13.4) |
| `A05_DRIVE_API_TIMEOUT` | 504 | true | Drive 호출 시간 초과. 작업에서는 재시도 대상 |
| `A05_DRIVE_FOLDER_UNAVAILABLE` | 409 | false | 기록된 최상위 폴더가 없거나 휴지통에 있음(`PUT /storage/drive/folder`의 `recreate`로 해소). 폴더가 정상인데 `recreate=true`를 보낸 경우에도 사용(`details.state`) |
| `A05_DRIVE_ACCOUNT_MISMATCH` | 409 | false | 연결된 Google 계정 또는 환경이 폴더를 만든 것과 다름 |
| `A05_DRIVE_PERMISSION_DENIED` | 502 | false | Drive가 권한을 거부(한도 초과가 아닌 403). 작업에서는 `PERMISSION_CHANGED` 확인으로 나타남 |
| `A05_DRIVE_QUOTA_EXCEEDED` | 507 | false | Drive 저장 용량 초과 |
| `A05_DRIVE_VERIFY_MISMATCH` | - | true | 올린 파일의 `file_sha256`이 기대값과 다름 |
| `A05_ORIGINAL_MISSING` | 502 | false | 기록된 Drive 원본·버전 파일이 없음. A03 읽기에서는 `A03_DOCUMENT_UNAVAILABLE`의 `reason=ORIGINAL_MISSING` |
| `A05_ORIGINAL_INVALID` | 502 | false | 내려받은 파일이 `PostOriginal`이 아니거나 `content_hash`·`format_version` 불일치 |
| `A05_VERSION_NOT_PRESERVABLE` | 422 | false | 보존할 수 없는 revision(현재 revision도, 이미 보존된 버전도 아님) |
| `A06_FILE_TOO_LARGE` | 413 | false | 업로드 파일이 크기 한도 초과(전체 50 MiB, 이미지 20 MiB). `details.limit` |
| `A06_FILE_TYPE_NOT_ALLOWED` | 422 | false | 허용 목록 밖의 형식이거나 확장자와 내용이 다름(SVG·HTML 포함). `details.detected`, `details.extension` |
| `A06_IMAGE_TOO_LARGE` | 422 | false | 이미지 한 변 10,000 px 또는 4,000만 화소 초과. `details.width`, `details.height` |
| `A06_LIMIT_EXCEEDED` | 422 | false | 소유자별 자산 수·합계 크기, 참고 자료 수, 글당 자료 연결 200개 한도 초과. `details.limit` |
| `A06_ASSET_IN_USE` | 409 | false | 글의 현재 본문이나 FILE 참고 자료가 쓰는 자산의 삭제, 업로드 작업이 진행 중인 자산의 영구 삭제. `details.post_ids`, `details.post_count`, `details.reference_ids`, `details.reason` |
| `A06_ASSET_NOT_TRASHED` | 409 | false | 휴지통에 없는 자산의 영구 삭제 |
| `A06_ASSET_NOT_USABLE` | 422 | false | 본문 저장·자료 등록에 없는 자산·남의 자산·휴지통 자산을 썼거나 `image`에 FILE 자산을 씀. `details.asset_ids`, `details.reasons` |
| `A06_ASSET_UNAVAILABLE` | 503 | true | 자산 바이트를 로컬과 Drive 어디서도 읽지 못함. `details.reason`(15.4) |
| `A06_REFERENCE_DUPLICATE` | 409 | false | 같은 대상의 참고 자료가 이미 있음. `details.existing_id` |
| `A06_REFERENCE_IN_USE` | 409 | false | 글에 연결된 참고 자료 삭제. `details.post_count` |
| `A06_BLOB_MISMATCH` | - | false | 업로드 작업이 읽은 로컬 파일이 없거나 hash가 다름 |
| `A07_NOT_CONFIGURED` | 409 | false | 활성 발행 대상이 없거나 대상 저장소·branch가 사라짐. `details.reason` |
| `A07_REPO_NOT_FOUND` | 422 | false | 저장소가 없거나 연결된 계정에 보이지 않음 |
| `A07_REPO_NOT_WRITABLE` | 422 | false | 저장소에 push 권한이 없음 |
| `A07_BRANCH_NOT_FOUND` | 422 | false | 대상 branch가 없음 |
| `A07_PREVIEW_STALE` | 409 | false | 승인한 미리보기가 없거나 만료됐거나 글·대상·변환기·자산이 달라짐. `details.reason`(17.4) |
| `A07_PREVIEW_BLOCKED` | 422 | false | BLOCKING 경고·issue가 있는 미리보기로 발행 요청 |
| `A07_UNPUBLISH_PATHS_STALE` | 409 | false | 철회 요청의 `approved_paths`가 현재 발행 기록과 다름. `details.paths` |
| `A07_NOT_PUBLISHED` | 409 | false | 그 글·대상의 발행 기록이 없음(철회·재확인·원격 조회) |
| `A07_OPERATION_ACTIVE` | 409 | false | 그 글·대상의 발행·철회 작업이 진행 중이라 재확인할 수 없음. `details.job_id` |
| `A07_GITHUB_PERMISSION_DENIED` | 502 | false | GitHub이 권한을 거부(한도 초과가 아닌 403). 작업에서는 `PERMISSION_CHANGED` 확인으로 나타남 |
| `A07_GITHUB_API_TIMEOUT` | 504 | true | GitHub 호출 시간 초과. 작업에서는 재시도 대상 |
| `A07_DESTINATION_UNAVAILABLE` | - | false | 실행 중 대상 저장소·branch를 찾을 수 없음 |
| `A07_BRANCH_PROTECTED` | - | false | 보호된 branch에 직접 쓸 수 없음(PR 방식으로 바꿔야 함) |
| `A07_BRANCH_MOVED` | - | true | branch가 계속 앞서가 fast-forward 갱신에 실패 |
| `A07_VERIFY_MISMATCH` | - | true | 올린 뒤 branch의 파일이 기대한 blob과 다름 |
| `A08_SELF_RELATION` | 422 | false | 같은 글끼리의 관계 |
| `A08_RELATION_DUPLICATE` | 409 | false | 정규화한 같은 종류·같은 두 글의 관계가 이미 있음. `details.existing_id` |
| `A08_LIMIT_EXCEEDED` | 422 | false | 관계 수 한도 초과(소유자 20,000개, 글당 200개). `details.limit` |
| `A13_UNAVAILABLE` | 503 | true | 답하는 서비스(`rag`)가 꺼졌거나 제때 답하지 않음. 글쓰기·저장·발행과는 상관없다. 22.4 |
| `A13_ANSWER_GONE` | 404 | false | 그 답이 더는 없음(서비스가 다시 시작됨, 30분이 지남, 남의 답). 다시 물어보면 된다 |
| `A13_RAG_NOT_APPROVED` | 409 | false | 승인하지 않은 RAG를 골랐다. 먼저 승인하고 켠다. 22.12 |
| `A13_RAG_LIMIT` | 409 | false | 한 사람이 만들 수 있는 RAG(10개)가 찼다. `details.limit`. 22.12 |
| `A13_RAG_TOO_FINE` | 409 | false | 글이 많은데 잘게 자르는 RAG라서 조각이 25,000개를 넘는다. 길게 자르는 RAG나 기본 RAG를 고른다. 22.12 |

## 9. A04 변환 계약 (AUD-P1-09, AUD-P2-23, 작성자 제안)

카탈로그 작성 책임은 A04, 소유는 이 계약이다. A02(S4)는 이 카탈로그 안에서 Tiptap 확장을 고르고, 카탈로그 밖 노드·서식을 만드는 확장을 켜지 않는다(표 병합·머리글 행 전환·글자 색·형광펜·위/아래 첨자 등). 카탈로그를 바꾸려면 계약 변경과 `schema_version`·`converter_version` 갱신이 필요하다.

### 9.1 노드 카탈로그

Tiptap 기본 속성 이름은 그대로 쓰고 직접 만든 속성은 snake_case다. 표에 없는 속성은 위반이다. 기본값이 있는 속성은 생략할 수 있고 정규화 때 채운다.

| 노드 | 속성(기본값) | 자식 | Markdown(DEFAULT) | HTML |
|---|---|---|---|---|
| `doc` | 없음 | 블록 1개 이상(빈 문서는 빈 `paragraph` 하나) | 문서 | 조각(감싸는 태그 없음) |
| `paragraph` | 없음 | 인라인 0개 이상 | 문단 | `<p>` |
| `text` | (`text` 1자 이상, `marks`) | 없음 | 이스케이프한 글자 | 이스케이프한 글자 |
| `heading` | `level` 1~6(필수) | 인라인 | `#`~`######` | `<h1>`~`<h6>` |
| `bulletList` | 없음 | `listItem` 1개 이상 | `- ` | `<ul>` |
| `orderedList` | `start` 1 이상 정수(1) | `listItem` 1개 이상 | `1. `(start부터) | `<ol start>` |
| `listItem` | 없음 | `paragraph` 다음에 블록 0개 이상 | 들여쓰기 중첩 | `<li>` |
| `taskList` | 없음 | `taskItem` 1개 이상 | `- [ ] ` / `- [x] ` | `<ul class="aibw-task-list">` |
| `taskItem` | `checked` boolean(false) | `paragraph` 다음에 블록 0개 이상 | 위와 같음 | `<li data-checked>` + `<input type="checkbox" disabled>` |
| `blockquote` | 없음 | 블록 1개 이상 | `> ` | `<blockquote>` |
| `callout` | `kind` NOTE·TIP·IMPORTANT·WARNING·CAUTION(필수) | 블록 1개 이상 | `> [!NOTE]` 형식(GitHub alert) | `<div class="aibw-callout aibw-callout-note">` |
| `codeBlock` | `language` 문자열 또는 null(null), `^[A-Za-z0-9_+#.-]{1,32}$`, `mermaid` 금지 | `text`(서식 없음) 0개 이상 | 펜스 코드(내용보다 긴 백틱) | `<pre><code class="language-x">` |
| `horizontalRule` | 없음 | 없음 | `---` | `<hr>` |
| `hardBreak` | 없음 | 없음(인라인) | 줄 끝 `\` (표 칸 안에서는 `<br>`) | `<br>` |
| `image` | `asset_id` UUID 또는 null, `src` http/https URL 또는 null(둘 중 정확히 하나), `alt` 문자열(""), `title` 문자열 또는 null(null) | 없음(블록) | `![alt](asset://<uuid> "title")` 또는 `![alt](https://…)` | `<img src alt title data-asset-id>`; 자산은 `/api/v1/assets/<uuid>/download` |
| `attachment` | `asset_id` UUID(필수), `name` 1~255자(필수) | 없음(블록) | `[name](asset://<uuid> "attachment")` 한 줄 문단 | `<a class="aibw-attachment" href="/api/v1/assets/<uuid>/download">` |
| `table` | 없음 | `tableRow` 1개 이상. 첫 행은 `tableHeader`만, 나머지는 `tableCell`만, 모든 행의 칸 수 동일 | GFM 표 | `<table><thead><tbody>` |
| `tableRow` | 없음 | 칸 1개 이상 | 표의 한 줄 | `<tr>` |
| `tableHeader`, `tableCell` | `align` null·left·center·right(null, 같은 열은 같은 값). `colspan`·`rowspan`은 1만 허용, `colwidth`는 저장하지 않음 | `paragraph` 1개 이상 | 칸(`\|` 이스케이프, 정렬은 구분 줄) | `<th>`·`<td>` + `class="aibw-align-center"` |
| `mathInline` | `latex` 1~4000자 | 없음(인라인) | `$latex$` | `<span class="aibw-math" data-latex>`(내용은 이스케이프한 원문) |
| `mathBlock` | `latex` 1~20000자 | 없음(블록) | `$$` 줄 / 내용 / `$$` 줄 | `<div class="aibw-math-block" data-latex>` |
| `mermaid` | `code` 1~20000자 | 없음(블록) | ` ```mermaid ` 펜스 | `<pre class="aibw-mermaid">`(이스케이프한 원문) |
| `unsupportedBlock` | `format` markdown·html(필수), `raw` 1~100000자(필수), `reason` 경고 코드(필수) | 없음(블록, 편집기에서 읽기 전용 원문 표시) | `raw` 그대로 | `<pre class="aibw-unsupported">`(이스케이프한 원문) |

서식(mark): `bold`(`**`, `<strong>`), `italic`(`*`, `<em>`), `strike`(`~~`, `<s>`), `code`(백틱, `<code>`, 다른 서식과 함께 쓸 수 없음), `link`(`href` 필수, `title` 문자열 또는 null / `[text](href "title")`, `<a href title rel="noopener noreferrer nofollow" target="_blank">`), `underline`(Markdown 대응 없음, `<u>`). `link.href` 허용 형식은 `http:`, `https:`, `mailto:`, `#`로 시작하는 문서 안 위치뿐이다. 서식 순서는 `link, bold, italic, strike, underline, code`로 정규화한다. 인라인은 `text`, `hardBreak`, `mathInline`이고 나머지는 블록이다.

검증(`validateDocument`)은 이름·속성·자식 규칙, `asset_ids`가 본문의 `asset_id` 집합(정렬·중복 제거)과 같은지, 한도(9.5)를 본다. 위반은 경고가 아니라 `A04_DOCUMENT_INVALID`(422)다. A03은 임시 저장·가져오기 때 서버에서 이 검증을 부른다(S2). A02는 편집기의 내용 검사를 켜고, 검증에 실패한 문서는 읽기 전용으로 열며 자동 저장을 막는다(S4).

### 9.2 Markdown 방언

GFM(CommonMark + 표 + 취소선 + 작업 목록 + 자동 링크)에 다음을 더한다. `$…$` 인라인 수식(여는 `$` 뒤와 닫는 `$` 앞에 공백 없음, 닫는 `$` 뒤에 숫자 없음, `\$`는 글자), 단독 줄 `$$`로 감싼 블록 수식, ` ```mermaid ` 펜스, `> [!NOTE]` 등 alert 5종, `asset://<uuid>` 주소(이미지·첨부). 원시 HTML은 방언에 없다. 표 칸 안의 `<br>`만 줄바꿈으로 읽는다. 직렬화는 한 가지 형태만 낸다(ATX 제목, `-` 목록, `*` 기울임, `---` 구분선, 펜스 코드, 줄 끝 LF, 파일 끝 개행 하나, front matter 없음 — front matter는 A07이 붙인다).

왕복 보장: 카탈로그에 맞고 WARNING·BLOCKING 없이 Markdown으로 바뀐 문서 D는 `fromMarkdown(toMarkdown(D))`의 canonical JSON이 `normalize(D)`와 같다. `normalize`는 기본값 채우기, 서식 순서 정리, 인접한 같은 서식 text 병합, `asset_ids` 재계산, 9.3의 INFO 정규화다. golden fixture(노드·서식마다 하나 이상, 중첩 조합 포함)를 `packages/converter/fixtures/`에 두고 브라우저 빌드와 CLI가 같은 fixture를 통과해야 한다(A04-R02, R06).

### 9.3 손실 등급

`Warning.severity`는 INFO(무손실 정규화, 승인 불필요), WARNING(승인 가능 손실: 사용자가 미리보기를 보고 그 `source_hash`로 승인), BLOCKING(적용·발행 금지, 출력 생략)이다. 원본 Document는 어떤 경우에도 변환기가 바꾸지 않는다. `Warning.path`는 원본 기준 위치다(JSON 원본은 JSON Pointer, Markdown 원본은 `L<줄>:C<칸>`).

| 방향 | 상황 | 처리 | 등급·코드 |
|---|---|---|---|
| Markdown → JSON | setext 제목, `*`·`+` 목록, 들여쓰기 코드, 참조형 링크, 맨 URL | 정규 형태로 읽음 | INFO `A04_SYNTAX_NORMALIZED`(문서당 하나, path 빈 값) |
| Markdown → JSON | 문단 안의 이미지 | 이미지를 별도 블록으로 분리 | INFO `A04_IMAGE_BLOCKIFIED` |
| Markdown → JSON | 원시 HTML 블록 | `unsupportedBlock(format=html)`로 원문 보존(렌더링 안 함) | WARNING `A04_RAW_HTML_PRESERVED` |
| Markdown → JSON | 문장 안의 원시 HTML 태그 | 글자 그대로 둠 | WARNING `A04_INLINE_HTML_AS_TEXT` |
| Markdown → JSON | 맨 앞 YAML front matter | `unsupportedBlock(format=markdown)`로 보존 | WARNING `A04_FRONT_MATTER_PRESERVED` |
| Markdown → JSON | 각주(`[^1]`) | 글자 그대로 둠 | WARNING `A04_FOOTNOTE_UNSUPPORTED` |
| Markdown → JSON | 외부 이미지(http/https) | 내려받지 않고 `src`로 둠(AUD-05) | WARNING `A04_EXTERNAL_IMAGE_LINKED` |
| Markdown → JSON | 이미지 주소가 `data:`·상대 경로·그 밖의 형식 | 이미지를 빼고 alt 글자만 둠 | WARNING `A04_IMAGE_SRC_REMOVED` |
| Markdown → JSON | 링크 주소가 허용 형식이 아님(`javascript:`, `data:`, `file:`, 상대 경로 등) | 링크를 빼고 글자만 둠 | WARNING `A04_LINK_REMOVED` |
| JSON → Markdown | `underline` | 밑줄을 빼고 글자만 냄 | WARNING `A04_UNDERLINE_DROPPED` |
| JSON → Markdown | 제목 안의 `hardBreak` | 공백으로 바꿈 | WARNING `A04_HARD_BREAK_DROPPED` |
| JSON → Markdown | 표 칸의 문단이 둘 이상 | `<br>`로 이어 붙임 | WARNING `A04_TABLE_CELL_FLATTENED` |
| JSON → Markdown | 연속한 빈 문단, 서식 경계의 앞뒤 공백 | 하나로 줄이거나 서식 밖으로 옮김 | INFO `A04_WHITESPACE_NORMALIZED` |
| JSON → Markdown(GITHUB_REPOSITORY_VIEW) | `unsupportedBlock(format=html)` | ` ```html ` 코드 블록으로 냄(원시 HTML을 그대로 내보내지 않음) | WARNING `A04_RAW_HTML_AS_CODE` |
| JSON → Markdown(GITHUB_REPOSITORY_VIEW) | `asset_paths`에 없는 자산 | 출력 생략 | BLOCKING `A04_ASSET_PATH_MISSING` |
| JSON → HTML | 모든 카탈로그 노드 | 손실 없음 | 경고 없음 |

`GITHUB_REPOSITORY_VIEW`는 DEFAULT와 같은 방언에 두 가지만 다르다. `asset://<uuid>`를 `asset_paths`의 저장소 상대 경로로 바꾸고, 원시 HTML 블록을 코드 블록으로 낸다. 수식·Mermaid·alert·작업 목록·표는 GitHub 저장소 Markdown 보기가 그대로 그린다는 전제이며 실제 화면 확인은 A04-R05(STAGING, 미검증)다. BLOCKING 코드는 현재 하나이고, 새 경고 코드와 등급 변경은 계약 변경으로만 한다.

### 9.4 HTML 정화와 렌더링 위치

- 정화 지점은 변환기의 HTML 출력 하나다. 변환기는 입력 HTML을 통과시키지 않고 Document 트리에서 허용 목록의 태그만 만들어 내며 글자와 속성 값을 모두 이스케이프한다. 화면은 `@aibw/converter`(또는 `POST /convert`)가 만든 HTML만 삽입하고 다른 출처의 HTML을 삽입하지 않는다.
- 허용 태그: `p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code hr br img table thead tbody tr th td strong em s u a span div input`.
- 허용 속성: `a[href, title, rel, target, class]`, `img[src, alt, title, data-asset-id]`, `ol[start]`, `li[class, data-checked]`, `input[type=checkbox, disabled, checked]`, `code[class=language-*]`, `span, div, pre, ul, th, td[class=aibw-*]`, `span, div[data-latex]`. `style`, `id`, `on*`, `srcset`, 그 밖의 속성은 없다.
- 주소: 링크는 `http:`, `https:`, `mailto:`, `#…`만. 이미지는 `http:`, `https:`, 같은 origin의 `/api/v1/assets/<uuid>/download`만.
- 수식과 Mermaid는 서버에서 그리지 않는다. 변환기는 원문을 담은 자리 표시 요소만 내고, 브라우저(A02 미리보기)가 KaTeX(`trust: false`, `strict: "warn"`, `maxExpand: 1000`, `throwOnError: false`)와 Mermaid(`securityLevel: "strict"`, `startOnLoad: false`, `htmlLabels: false`)로 그린다. 그리기에 실패하면 원문을 글자로 보여 준다.
- 공통 영역에 필요한 변경(A00/A12에 보고, 이 단계에서 고치지 않음): 화면 응답에 `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`. 외부 이미지를 표시하면 그 서버에 접속 기록이 남는다는 점을 화면에 안내한다.

### 9.5 한도와 버전

| 항목 | 값 | 초과 시 |
|---|---|---|
| `POST /convert` 요청 본문 | 4 MiB | 413 `A04_INPUT_TOO_LARGE` |
| Markdown 입력(UTF-8) | 1 MiB | 같음 |
| Document canonical JSON | 2 MiB | 같음 |
| 노드 중첩 깊이(`doc`=1) | 32 | 같음 |
| 노드 수 | 20,000 | 같음 |
| 서버 변환 시간 | 10초(프로세스 종료) | 504 `A04_CONVERTER_TIMEOUT` |

`converter_version`은 `<packages/converter의 semver>+schema.<schema_version>`(예: `1.0.0+schema.1`)이다. 같은 입력에 대한 출력이 한 글자라도 달라지는 변경은 minor 이상을 올린다. 브라우저 번들과 서버 CLI는 같은 커밋에서 빌드하며, 서버는 시작할 때 CLI의 버전을 한 번 확인한다. `source_hash`·`output_hash`의 기준은 `ConversionResult` 스키마 설명에 있다(JCS는 RFC 8785, SHA-256은 순수 JS 구현을 써서 브라우저와 서버가 같은 동기 함수를 쓴다).

### 9.6 공개 인터페이스

TypeScript(`@aibw/converter`, DOM·Node 전용 API 없음, 동기·순수 함수):

```ts
export const CONVERTER_VERSION: string;
export function convert(request: ConversionRequest): ConversionResult; // 한도·카탈로그 위반은 ConverterError
export function validateDocument(document: unknown): Violation[]; // { path, code, message }
export function canonicalize(value: unknown): string; // RFC 8785
export function sha256Hex(text: string): string;
export class ConverterError extends Error { code: string; details?: Record<string, unknown> }
```

Python(`apps/converter/interfaces.py`, C04-CONVERT):

```python
def convert(request: ConversionRequestData) -> ConversionResultData: ...   # AppError(A04_*)를 낸다
def validate_document(document: Mapping[str, Any]) -> list[Violation]: ...
def converter_version() -> str: ...
```

서버 CLI 내부 규약(`node packages/converter/dist/cli.mjs`, 요청 하나에 프로세스 하나):

- 입력: stdin에 UTF-8 JSON 하나 `{"protocol": 1, "op": "convert" | "validate" | "version", "request": <ConversionRequest 또는 {"document": …} 또는 {}>}`. 인자·환경 변수로 내용을 넘기지 않는다.
- 출력: stdout에 UTF-8 JSON 하나. 성공 `{"protocol": 1, "ok": true, "result": <ConversionResult 또는 {"violations": […]} 또는 {"converter_version": "…"}>}`, 업무 오류 `{"protocol": 1, "ok": false, "error": {"code": "A04_…", "message": "…", "details": {…}}}`.
- 종료 코드: 0 = 응답 JSON을 썼다(`ok` true·false 모두), 2 = 요청 JSON·protocol·op을 해석하지 못했다, 3 = 내부 오류. 0이 아니거나 stdout이 JSON이 아니면 `A04_CONVERTER_FAILED`, 실행 자체가 안 되면 `A04_CONVERTER_UNAVAILABLE`.
- 시간·자원: 부모(Python)가 10초 뒤 프로세스를 종료하고 `A04_CONVERTER_TIMEOUT`을 낸다. `--max-old-space-size=256`. stdout 8 MiB 한도. CLI는 네트워크·파일 시스템을 쓰지 않는다.
- stderr는 진단용이며 해석하지 않는다. 로그에는 4 KiB까지만 남기고 문서 본문을 쓰지 않는다.

## 10. A09-Core 작업 계약 (AUD-P1-07, AUD-P1-19, AUD-P2-26, 작성자 제안)

### 10.1 접수 포트와 의존 방향 (AUD-P1-07)

포트는 `apps/jobs/interfaces.py` 하나다. A09-Core는 A00(`shared`, `config`)과 사용자 모델 FK만 쓰고 다른 앱을 import하지 않는다. A03·A05·A06·A07·A11은 이 파일의 함수만 부르고, 각 모듈은 자기 `AppConfig.ready()`에서 실행기를 등록한다. 호출 방향은 "도메인 모듈 → A09-Core 포트"와 "A09-Core worker → 등록된 실행기" 둘뿐이다.

```python
JobKind = Literal["DRIVE_SYNC", "ASSET_UPLOAD", "GITHUB_PUBLISH", "VERSION_RESTORE", "VERSION_PRESERVE", "POST_DELETE", "GITHUB_UNPUBLISH"]
Decision = Literal["KEEP_MINE", "ACCEPT_REMOTE", "RETRY", "ABORT"]
ReviewReason = Literal["EXTERNAL_MODIFIED", "EXTERNAL_DELETED", "CONFLICT", "OUTCOME_UNKNOWN", "PERMISSION_CHANGED"]

@dataclass(frozen=True)
class JobRequestData:            # JobRequest 스키마와 같은 필드
    kind: JobKind
    idempotency_key: UUID
    post_id: UUID | None = None
    asset_id: UUID | None = None
    revision: int | None = None
    content_hash: str | None = None
    destination_id: str | None = None
    approved_preview_hash: str | None = None
    approved_asset_ids: tuple[UUID, ...] = ()
    approved_paths: tuple[str, ...] = ()

@dataclass(frozen=True)
class Done:
    summary: Mapping[str, JsonValue] = field(default_factory=dict)   # 8 KiB 이하, 본문·토큰 금지

@dataclass(frozen=True)
class NeedsReview:
    reason: ReviewReason
    options: tuple[Decision, ...]      # ABORT는 Core가 항상 더한다
    message: str                       # 사용자에게 보일 한국어 문장
    details: Mapping[str, JsonValue] = field(default_factory=dict)

@dataclass(frozen=True)
class Resolution:
    decision: Decision
    resolved_by: UUID
    resolved_at: datetime

class JobContext(Protocol):
    job_id: UUID
    owner_id: UUID
    request: JobRequestData
    attempt: int                       # 1부터
    trace_id: str
    resolution: Resolution | None      # resolve로 재개된 실행에서만
    def completed(self, step: str) -> Mapping[str, JsonValue] | None: ...   # 이미 끝난 단계의 결과 참조
    def checkpoint(self, step: str, result_ref: Mapping[str, JsonValue]) -> None: ...  # 단계 완료 기록(lease 소유 확인)
    def set_step(self, step: str) -> None: ...                              # 진행 중 단계 이름
    def check_cancelled(self) -> None: ...                                  # 취소 요청이면 JobCancelled를 낸다(안전한 지점에서만 호출)

class JobHandler(Protocol):
    def __call__(self, ctx: JobContext) -> Done | NeedsReview: ...          # 실패는 AppError를 낸다

def register_handler(
    kind: JobKind,
    handler: JobHandler,
    *,
    validate: Callable[[JobRequestData, UUID], None] | None = None,         # (request, owner_id); 필드 조합·소유 검사, AppError
    concurrency_key: Callable[[JobRequestData], str | None] | None = None,  # 같은 키는 한 번에 하나
    client_requestable: bool = False,
    supersede_pending: bool = False,
    max_attempts: int = 5,
) -> None: ...                                                              # 같은 kind 재등록은 ImproperlyConfigured

def enqueue(
    request: JobRequestData,
    *,
    owner_id: UUID,
    origin: Literal["client", "internal"] = "internal",
    dedupe_key: str | None = None,
    trace_id: str | None = None,
) -> JobView: ...                                                           # JobView = Job 스키마와 같은 필드

def get_job(job_id: UUID, *, actor_id: UUID) -> JobView: ...
def retry(job_id: UUID, *, actor_id: UUID) -> JobView: ...
def cancel(job_id: UUID, *, actor_id: UUID) -> JobView: ...
def resolve(job_id: UUID, *, actor_id: UUID, decision: Decision, review_token: str, idempotency_key: UUID) -> JobView: ...
```

`enqueue`는 호출자의 트랜잭션 안에서 행을 넣는다(도메인 변경과 작업 접수가 함께 commit·rollback). 외부 호출은 하지 않는다. 실행기가 없는 종류는 `A09_KIND_NOT_AVAILABLE`, `origin="client"`인데 `client_requestable`이 아니면 `A09_KIND_NOT_CLIENT_REQUESTABLE`이다.

### 10.2 종류별 접수 진입점

작업 종류마다 HTTP 진입점은 하나다. `POST /jobs`가 받는 종류는 `client_requestable=True`로 등록된 것뿐이고 권한·필드 검사는 등록된 `validate`가 맡으므로 두 길에 검사가 갈리지 않는다.

| 종류 | 진입점 | `POST /jobs` | 실행기 등록 | concurrency_key |
|---|---|---|---|---|
| `DRIVE_SYNC` | `POST /jobs`(지금 동기화) 또는 A03 내부 접수(주기 주체는 S2, AUD-P1-12) | 가능 | A05(S2) | `post:<post_id>:drive` |
| `ASSET_UPLOAD` | `POST /assets` | 불가 | A06(S3) | `asset:<asset_id>` |
| `GITHUB_PUBLISH` | `POST /jobs` | 가능 | A07(S4) | `post:<post_id>:publish:<destination_id>` |
| `VERSION_RESTORE` | `POST /posts/{id}/versions/{revision}/restore` | 불가 | A05(S2) | `post:<post_id>:drive` |
| `VERSION_PRESERVE` | `POST /posts/{id}/versions` 또는 발행 성공 시 내부 | 불가 | A05(S2) | `post:<post_id>:drive` |
| `POST_DELETE` | `POST /jobs`(확인 증적은 S5, AUD-P1-08) | 가능 | A09-Orchestration(S5) | `post:<post_id>:drive` |
| `GITHUB_UNPUBLISH` | `POST /jobs` | 가능 | A07(S4) | `post:<post_id>:publish:<destination_id>` |

버전 자동 정리 작업은 두지 않는다(AUD-08로 자동 버전 사본이 없어짐). 자산 영구 삭제를 작업 종류로 둘지는 S3(A06) 계약 보강에서 정한다. S1에서는 실행기가 하나도 등록되지 않으므로 Core 시험은 시험용 실행기를 등록해서 한다(A09-R01).

- **S3/S4 추가:** 자산 영구 삭제는 작업 종류로 두지 않는다(15.6). `ASSET_UPLOAD`의 실행기·검증은 15.3, `GITHUB_PUBLISH`·`GITHUB_UNPUBLISH`는 17.6이다. 종류 목록과 표는 그대로다.

### 10.3 상태 전이

| 현재 | 다음 | 조건 |
|---|---|---|
| (없음) | PENDING | `enqueue` |
| PENDING | RUNNING | worker가 lease를 얻음(`attempt` +1, `started_at`은 첫 실행 때만) |
| PENDING | CANCELLED | cancel, 또는 `supersede_pending` 종류에서 같은 concurrency_key의 새 작업 접수(`error.code = A09_SUPERSEDED`) |
| RUNNING | SUCCESS | 실행기가 `Done` 반환 |
| RUNNING | RETRYING | `retryable=True`인 `AppError`이고 `attempt < max_attempts`, 또는 lease 만료이고 `attempt < max_attempts` |
| RUNNING | FAILED | `retryable=False`인 오류, 처리하지 못한 예외(`INTERNAL_ERROR`), 재시도 소진(마지막 오류 유지) |
| RUNNING | REVIEW_REQUIRED | 실행기가 `NeedsReview` 반환, 또는 lease 만료이고 `attempt == max_attempts`(reason `OUTCOME_UNKNOWN`, options `RETRY`·`ABORT`) |
| RUNNING | CANCELLED | `cancel_requested`이고 실행기가 `check_cancelled()`에 도달 |
| RETRYING | RUNNING | `next_attempt_at`이 지남 |
| RETRYING | CANCELLED | cancel 또는 supersede |
| FAILED | PENDING | `POST /jobs/{id}/retry`(`attempt` 0으로, 끝난 단계 유지) |
| REVIEW_REQUIRED | PENDING | resolve `KEEP_MINE`·`ACCEPT_REMOTE`·`RETRY`(`attempt` 0으로, `resolution` 기록) |
| REVIEW_REQUIRED | CANCELLED | resolve `ABORT` 또는 cancel |

그 밖의 전이는 금지이고 요청으로 시도하면 `A09_INVALID_STATE`다. SUCCESS·CANCELLED는 끝 상태이고 FAILED는 retry만 받는다. `allowed_actions`는 PENDING·RUNNING·RETRYING에 `CANCEL`, FAILED에 `RETRY`, REVIEW_REQUIRED에 `RESOLVE`·`CANCEL`이며 `retryable`은 `RETRY` 포함 여부와 같다. `error.retryable`은 오류 종류가 일시적인지(자동 재시도 대상)를 뜻하므로 두 값은 다를 수 있다. 상태 변경은 모두 `UPDATE … WHERE id = … AND state = <현재>` 조건부 갱신으로 한다.

### 10.4 lease·재시도·중복 방지·체크포인트

- 실행: `python manage.py run_worker`. 대기 중 1초 간격으로 `state IN (PENDING, RETRYING) AND (next_attempt_at IS NULL OR next_attempt_at <= now())`이고 같은 concurrency_key의 더 이른 활성 작업(PENDING·RUNNING·RETRYING·REVIEW_REQUIRED)이 없는 행을 `ORDER BY created_at, id … FOR UPDATE SKIP LOCKED LIMIT 1`로 잡는다. 실행기 호출과 외부 통신은 그 트랜잭션 밖이다.
- lease: 잡을 때 `lease_token`(UUID)과 `lease_until = now + 60초`를 쓴다. worker는 15초마다 heartbeat로 `lease_until`을 연장한다. `checkpoint`·상태 갱신은 `lease_token`이 같을 때만 반영되고, 다르면 그 worker는 결과를 버린다. 매 순회에서 `RUNNING AND lease_until < now()`인 행을 10.3의 lease 만료 규칙으로 옮긴다(`error.code = A09_LEASE_EXPIRED`). SIGTERM을 받으면 새 작업을 잡지 않고 진행 중 작업을 30초까지 기다린다.
- 최대 실행 시간 (S1 검토 반영): 한 번의 실행은 종류별 최대 실행 시간(`register_handler(max_runtime_seconds=…)`, 기본 `AIBW_JOB_MAX_RUNTIME_SECONDS` = 900초)을 넘기면 안 된다. 넘기면 worker는 heartbeat 연장을 멈추고 그 실행을 버린 뒤 lease를 즉시 만료시켜 lease 만료와 같은 규칙(`A09_LEASE_EXPIRED`, `attempt < max_attempts`면 RETRYING, 아니면 REVIEW_REQUIRED `OUTCOME_UNKNOWN`)으로 처리하고 다음 작업으로 넘어간다. 실행기가 반환한 `Done.summary`·`NeedsReview.details`·`AppError.details`의 JSON이 아닌 값(`datetime`·`UUID` 등)은 문자열로 바꿔 저장하고, 표현할 수 없거나 8 KiB를 넘으면 `INTERNAL_ERROR`(FAILED)로 처리한다. 한 작업의 예기치 않은 예외는 worker 프로세스를 끝내지 않는다.
- 자동 재시도: `max_attempts = 5`(첫 시도 1 + 재시도 4). n번째 재시도 전 대기는 `2^n`초(2·4·8·16)에 0~25% jitter를 더한다. 오류의 `details.retry_after_seconds`가 더 크면 그 값을 쓴다(상한 3600초). 분류는 오류의 `retryable`만 본다: `RATE_LIMITED`, `EXTERNAL_SERVICE_ERROR`, `SERVICE_UNAVAILABLE`, 모듈이 `retryable=True`로 낸 코드는 재시도하고, 401 계열(`A10_CONNECTION_REAUTH_REQUIRED`)·403·409·검증 오류는 FAILED 또는 실행기 판단으로 REVIEW_REQUIRED다. timeout은 실행기가 외부 결과를 먼저 조회한 뒤 판단한다. 수치는 실연동 시험 뒤 조정한다.
- 중복 방지: `(owner_id, idempotency_key)` unique. 같은 키·같은 요청(정규화한 요청의 SHA-256 비교)은 기존 Job을 돌려주고, 같은 키·다른 요청은 `DUPLICATE_REQUEST`. 내부 접수의 `dedupe_key`는 활성 작업 사이에서 unique(부분 unique index)이며 겹치면 기존 Job을 돌려준다(예: `VERSION_PRESERVE:<post_id>:<revision>:<label>`).
- 직렬화와 확인 대기: 같은 concurrency_key의 작업은 접수 순서대로 하나씩 실행한다. 앞 작업이 REVIEW_REQUIRED이면 뒤 작업은 PENDING으로 기다리고 `blocked_by`에 앞 작업 ID를 보여 준다(거부하지 않음). `supersede_pending=True` 종류(DRIVE_SYNC)는 새 작업이 들어오면 같은 키·같은 종류의 PENDING·RETRYING 작업을 `A09_SUPERSEDED`로 취소한다. RUNNING·REVIEW_REQUIRED 작업은 대체하지 않는다. FAILED는 키를 잡지 않는다.
- 체크포인트: 단계 기록은 `(job, name)` unique, `result_ref` 8 KiB 이하 JSON(외부 파일 ID·commit SHA·hash 같은 참조만, 본문·토큰 금지). 재시도·retry·resolve로 다시 실행될 때 실행기는 `ctx.completed(name)`으로 끝난 단계를 건너뛴다. 응답의 `steps`는 이름·상태·시각 요약만 준다.
- 보관: SUCCESS·CANCELLED 30일, FAILED 90일 뒤 worker의 하루 한 번 정리에서 단계 기록과 함께 삭제한다. REVIEW_REQUIRED와 활성 작업은 지우지 않는다. 화면 폴링은 활성 작업 3초, 탭이 숨겨지면 15초.

### 10.5 사용자 확인 (AUD-P1-19)

- `Job.review`는 이유(`reason`), 고를 수 있는 선택지(`options`), 확인 토큰(`token`), 안내 문장, 비교 요약(`details`)을 준다. 이유별 기본 선택지: `EXTERNAL_MODIFIED`·`CONFLICT` = KEEP_MINE·ACCEPT_REMOTE·ABORT, `EXTERNAL_DELETED` = KEEP_MINE(다시 만들기)·ABORT, `OUTCOME_UNKNOWN` = RETRY·ABORT, `PERMISSION_CHANGED` = RETRY·ABORT. 실행기가 더 좁힐 수 있다.
- `POST /jobs/{id}/resolve`가 유일한 해소 입력이다. `review_token`은 작업이 REVIEW_REQUIRED에 들어갈 때마다 새로 만들어 사용자가 본 상태와 결정을 묶는다. Core는 ABORT를 직접 처리하고 나머지는 `ctx.resolution`으로 실행기에 넘긴다. 결정과 결정한 사람·시각은 작업 행에 남긴다.
- 비교 화면에 필요한 외부 본문(Drive의 현재 파일, GitHub의 현재 파일)을 읽는 operation은 Core 범위가 아니다. `details`의 키와 외부 본문 조회는 A05(S2)·A07(S4) 계약 보강에서 정한다.

### 10.6 현황 집계 (`GET /jobs?breakdown=1`)

- 쿼리 `breakdown=1`이고 `cursor`가 없을 때만 응답에 `breakdown: [{state, kind, count}]`가 더해진다(없으면 키 자체가 없다). 값은 `1`만 인정하고 그 밖의 값은 무시한다.
- 범위는 `scope`(`mine` 기본, `all`은 ADMIN만, 그 외 403)와 `post_id`가 정한 "보이는 작업 전체"다. `state`·`kind` 필터와 `limit`·cursor는 집계에 영향을 주지 않는다(차트가 필터를 걸어도 전체 분포를 유지). 작업이 없는 조합은 행을 만들지 않는다.
- 화면은 이 표로 상태 도넛·종류 막대를 그린다. 차트는 색만으로 정보를 주지 않도록 같은 수치를 문구 버튼("실패 3건")으로 함께 제공한다. 보관 기간이 지나 지워진 작업은 집계에도 없다(10.4).

## 11. A01 화면 등록과 조회 계약 (AUD-P2-09, AUD-P2-05, 작성자 제안)

등록 타입은 [`module-registry.ts`](module-registry.ts)다(아이콘, 배지 출처, 레이아웃·접근 조건, lazy 페이지, 우측 패널과 payload 통로, 이탈 경고 등록, 중복 검증 함수). 모듈은 `frontend/src/modules/<id>/registration.ts` 하나로 등록하고 A01이 `frontend/src/app/registry`에서 정적으로 모은다. 이탈 경고는 화면 이동뿐 아니라 로그아웃과 세션 만료 이동에도 적용한다.

### 11.1 화면 경로 표

접근이 "로그인"인 경로의 역할 기본값은 ADMIN·USER다. 구현 단계 전의 경로는 등록하지 않으며 메뉴에도 나오지 않는다.

**아래 표의 "메뉴" 열은 11.4(UX 2단계 메뉴 재구성)가 대체한다.** 경로·소유·접근은 그대로다.

| 경로 | route id | 소유 | 단계 | 접근 | 메뉴(그룹/순서/아이콘) | 비고 |
|---|---|---|---|---|---|---|
| `/login` | `a10.login` | A10 | S1 | 비로그인, bare | 없음 | `?error=<code>` 표시 |
| `/` | `a01.home` | A01 | S1 | 로그인 | quick/10/home | 홈 |
| `/posts/new` | `a02.new` | A02(생성은 A03) | S2~S4 | 로그인 | quick/20/new-post | |
| `/recent` | `a01.recent` | A01 | S1 | 로그인 | quick/30/recent | `GET /posts?limit=20`(최근 수정순) |
| `/posts` | `a03.posts` | A03 | S2 | 로그인 | learning/10/posts | |
| `/posts/drafts` | `a03.drafts` | A03 | S2 | 로그인 | learning/20/drafts | `GET /posts?editing_state=DRAFT` |
| `/categories` | `a03.categories` | A03 | S2 | 로그인 | learning/30/category | |
| `/tags` | `a03.tags` | A03 | S2 | 로그인 | learning/40/tag | |
| `/graph` | `a08.graph` | A08 | S4 | 로그인 | learning/50/graph | 고른 글의 설명은 화면 안에 둔다(18.4) |
| `/posts/:postId/edit` | `a02.editor` | A02 | S4 | 로그인 | 없음 | 우측 패널(목차·자료·저장 정보), 이탈 경고 |
| `/references` | `a06.references` | A06 | S3 | 로그인 | assets/10/reference | |
| `/assets` | `a06.assets` | A06 | S3 | 로그인 | assets/20/asset | |
| `/publish/github` | `a07.github` | A07 | S4 | 로그인 | publish/10/github | |
| `/publish/history` | `a07.history` | A07 | S4 | 로그인 | publish/20/history | 조회 계약은 S4에서 추가 |
| `/storage/drive` | `a05.drive` | A05 | S2 | 로그인 | storage/10/drive | |
| `/storage/sync` | `a05.sync` | A05 | S2 | 로그인 | storage/20/sync | |
| `/settings/account` | `a10.account` | A10 | S1 | 로그인 | system/10/account | 계정 정보, 비밀번호 변경 |
| `/settings/connections` | `a10.connections` | A10 | S1 | 로그인 | 없음(계정 화면의 탭) | OAuth callback 도착지 `?connected=`·`?error=` |
| `/jobs` | `a09.jobs` | A09 | S1 또는 S5 | 로그인 | system/20/jobs, 배지 `jobs.failed` | |
| `/jobs/:jobId` | `a09.job` | A09 | S1 또는 S5 | 로그인 | 없음 | 알림의 `target` |
| `/admin/logs` | `a11.logs` | A11 | S5 | ADMIN | system/30/logs | 그 밖의 `/admin/*`는 S5에서 추가 |
| `/settings` | `a01.settings` | A01 | S1 | 로그인 | system/40/settings | 화면 설정(테마·글자 크기·알림). 저장은 A10 API |
| `/ask` | `a13.ask` | A13 | 2차 | 로그인 | main/22/ask(11.4) | `?c=`는 이어지는 대화, `?q=`는 그 질문으로 새 대화를 시작하고 `?c=`로 바뀐다. 22.6 |
| `/ask/how/:scene` | `a13.scene` | A13 | 2차 | 로그인 | 없음 | 옛 3D 화면의 주소. `/lab/*`의 같은 내용으로 보낸다(22.11) |
| `/lab` | `a13.lab` | A13 | 2차 | 로그인 | main/24/lab(11.4) | RAG 실험실의 첫 화면: 켜고 끄기, 내 RAG, 새로 만들기. 22.12 |
| `/lab/make`, `/lab/make/:n` | `a13.make`, `a13.make-question` | A13 | 2차 | 로그인 | 없음 | 쉽게 만들기. `:n`은 질문 1~3. 번호가 없으면 하던 것을 이어서 할지 묻고, 하던 것이 없으면 1로 간다 |
| `/lab/compare`, `/lab/save`, `/lab/on` | `a13.compare`, `a13.save`, `a13.on` | A13 | 2차 | 로그인 | 없음 | 견줘 보기, 이름 짓고 켜기, 켰어요 |
| `/lab/rags/:id` | `a13.rag` | A13 | 2차 | 로그인 | 없음 | RAG 하나. `basic`은 기본 RAG |
| `/lab/learn` | `a13.learn` | A13 | 2차 | 로그인 | 없음 | '배우기'의 첫 화면으로 보낸다(B02). 서버를 부르지 않고 브라우저가 계산한다 |
| `/lab/learn/:step`, `/lab/learn/:step/:n` | `a13.learn-step`, `a13.learn-look` | A13 | 2차 | 로그인 | 없음 | 배우기 8단계(`network`·`wire`·`ways`·`one`·`path`…`f-likeness`). `:n`은 그 안의 몇 번째 화면. 모르는 값은 첫 화면으로 |
| `/lab/how`, `/lab/how/:n` | `a13.how`, `a13.how-look` | A13 | 2차 | 로그인 | 없음 | 질문 하나가 답이 되기까지 다섯 화면. `?q=`는 질문, `&a=`는 이미 받은 답 |
| `/lab/tune`, `/lab/tune/:part`, `/lab/tune/:part/:view`, `/lab/tune/:part/:view/:n` | `a13.tune`, `a13.tune-part`, `a13.tune-view`, `a13.tune-look` | A13 | 2차 | 로그인 | 없음 | 고급 설정. 주소의 뜻은 B02 8.4. 모르는 값은 가장 가까운 앞 화면으로 |
| `*` | `a01.not-found` | A01 | S1 | 모두 | 없음 | 404 |

### 11.2 메뉴·홈·헤더가 쓰는 조회

| 화면 요소 | operation과 필드 | 소유 | 상태 |
|---|---|---|---|
| 계정 표시·권한·로그아웃 | `GET /auth/me`, `POST /auth/logout`, `GET /auth/csrf` | A10 | S1 |
| 화면 설정·초기화 | `GET`·`PATCH /auth/preferences`(기본값: system, ko, 1.0, true. 초기화는 기본값 PATCH) | A10 | S1 |
| 헤더 알림(목록·읽지 않은 수·이동) | `GET /notifications`(`unread_count`, `severity`, `target`), `POST /notifications/{id}/read` | A11 | S5 구현 |
| 작업 배지·홈 "실패 작업" | `GET /jobs/summary`, 목록은 `GET /jobs?state=FAILED` | A09 | S1 |
| 홈 집계·이어서 작성·최근 학습 기록 | `GET /dashboard`(`recent`·`drafts` 각 5개 이하, 최근 수정순) | A03 | S2 구현 |
| "최근 작업" | `GET /posts?limit=20`(최근 수정순). 최근 방문 화면은 LocalStorage | A03 | S2 구현 |
| "작성 중인 게시글" | `GET /posts?editing_state=DRAFT`(두 상태의 뜻·전이는 S2) | A03 | S2 구현 |
| 전체 검색 | `GET /posts?q=`(일치 부분 표시·정렬은 S2, AUD-P2-14) | A03 | S2 |
| 홈 Drive 상태 | `GET /storage/drive/status` | A05 | S2 |
| 홈 발행 상태 | `GET /publish/status`(전체 집계 필드는 S4) | A07 | S4 |
| "발행 이력" | 없음. S4에서 추가 | A07 | S4 |
| 홈의 질문 칸 | 칸을 누르면 `POST /ask/ready`(준비), Enter는 `/ask?q=`로 이동. 실패해도 홈의 다른 요소에 영향이 없다 | A13 | 2차 |

- A01은 요소마다 따로 조회하고 하나가 실패해도 다른 요소를 막지 않는다. 아직 구현되지 않은 operation의 요소는 오류·재시도 상태로 보이며 가상 수치를 넣지 않는다.
- 화면 문구는 MVP-A에서 한국어뿐이다. `language=en`은 저장만 되고 번역은 없다(번역 범위는 사용자 결정 대기).
- "환경 설정"의 소유: 화면 설정은 A01(`/settings`), 계정·외부 연결은 A10(`/settings/account`), 시스템 관리 화면은 A11(`/admin/*`).
- **S3/S4 추가(A07):** 홈의 발행 상태는 `GET /publish/summary`(`PublishSummary`)로 읽는다. `GET /publish/status`는 `post_id`가 필수인 글 단위 조회로 정했다. "발행 이력" 화면(`a07.history`)의 조회는 `GET /publish/history`다(17.7).

### 11.4 UX 2단계: 메뉴 재구성 (2026-12-12, 사용자 요청)

상시 메뉴를 23개에서 9개로 줄인다(관리자 메뉴는 접힌 '관리' 하나). 2026-12-30에 A13의 둘이 더해져 11개다. 메뉴에서 빠진 화면은 경로를 그대로 두고 **구역 탭**으로 연다.

**메뉴 그룹**(`MenuGroup`): `create`(제목 없음, 주 버튼 모양) → `main`(제목 없음) → `personal`(제목 없음, 구분선) → `admin`('관리', 접을 수 있고 처음에는 접힘).

| 그룹/순서 | 이름 | 경로 | route id | 아이콘 | 배지 |
|---|---|---|---|---|---|
| create/10 | 새 글 | `/posts/new` | `a02.new` | new-post | |
| main/10 | 홈 | `/` | `a01.home` | home | |
| main/20 | 글 | `/posts` | `a03.posts` | posts | |
| main/22 | 물어보기 | `/ask` | `a13.ask` | ask | |
| main/24 | RAG 실험실 | `/lab` | `a13.lab` | lab | |
| main/30 | 지식 그래프 | `/graph` | `a08.graph` | graph | |
| main/40 | 자료 | `/references` | `a06.references` | reference | |
| main/50 | 발행 | `/publish/github` | `a07.github` | github | |
| personal/10 | 알림·작업 | `/notifications` | `a11.notifications` | bell | `notifications.unread` |
| personal/20 | 연결 | `/settings/connections` | `a10.connections` | drive | |
| personal/30 | 설정 | `/settings/account` | `a10.account` | settings | |
| admin/10 | 시스템 상태 | `/admin/health` | `a11.health` | health | |
| admin/20 | 시스템 로그 | `/admin/logs` | `a11.logs` | logs | |
| admin/30 | 사용자 관리 | `/admin/users` | `a11.users` | users | |
| admin/40 | 백업 기록 | `/admin/backups` | `a11.backups` | backup | |

A13의 메뉴 항목 둘은 사용자 결정 B-19(2026-12-30)로 더했다. 그전에는 없었다(B-10). 다른 들어가는 길은 22.6에 있다.

메뉴가 없어진 경로: `/recent`(홈의 '이어 쓰기'가 대신함), `/posts/drafts`·`/categories`·`/tags`·`/posts/trash`(글 탭), `/assets`(자료 탭), `/publish/history`(발행 탭), `/jobs`(알림·작업 탭), `/storage/drive`·`/storage/sync`(연결 탭), `/system/health`('시스템 상태'로 합침. 경로는 남겨 링크가 깨지지 않게 한다), `/settings`(설정으로 이동).

**구역 탭**: 셸(A01)이 본문 맨 위에 그린다. 현재 경로가 아래 탭 경로 중 하나와 **정확히 같을 때만** 보인다(글 상세·편집 같은 하위 화면에는 없다). 탭 목록의 SSOT는 `frontend/src/shared/sections.ts`다.

| 구역(메뉴) | 탭(순서대로) |
|---|---|
| 글 | 전체 `/posts` · 작성 중 `/posts/drafts` · 분류 `/categories` · 태그 `/tags` · 휴지통 `/posts/trash` |
| 자료 | 참고 자료 `/references` · 이미지·파일 `/assets` |
| 발행 | 발행하기 `/publish/github` · 발행 이력 `/publish/history` |
| 알림·작업 | 알림 `/notifications` · 작업 현황 `/jobs` |
| 연결 | Google·GitHub 연결 `/settings/connections` · Drive 저장 `/storage/drive` · 저장 현황 `/storage/sync` |

- 메뉴의 현재 위치는 하나다. 구역 탭 경로이거나 그 하위 경로(`/posts/7/edit`, `/jobs/12`)이면 그 구역의 메뉴가 현재 위치다. 탭은 `aria-current="page"`를 정확히 일치하는 탭 하나에만 준다.
- A10의 '계정 / 외부 연결' 페이지 안 탭은 없앤다(구역 탭과 겹친다).

**셸 배치** (2026-12-22, 사용자 승인 시안 `chat-editor-proposal`)

- 769px 이상에는 상단 헤더가 없다. 왼쪽 메뉴가 화면 높이를 다 쓰며 위에서부터 서비스 이름·접기, 새 글, 글 검색, 메뉴, 최근 글, 관리, 계정·로그아웃 순서다. 가운데만 스크롤된다.
- 글 검색은 메뉴에 하나만 있다. Ctrl+K(Cmd+K)는 접힌 메뉴를 펴거나 휴대폰 서랍을 연 뒤 검색 칸에 focus를 준다. 제출하면 `/posts?q=`로 간다.
- 최근 글은 관리 그룹이 있는 계정에서 5개까지 보이고 접을 수 있다(관리 화면에서는 처음에 접힘). 다른 계정은 10개까지 보인다.
- 768px 이하에는 헤더가 없고 화면 아래에 탭(홈, 글, 새 글, 발행, 전체 메뉴)이 고정된다. "전체 메뉴"는 글 검색을 포함한 메뉴를 서랍으로 연다. 읽지 않은 알림 수는 이 탭에 붙는다. 서랍을 열면 focus가 안으로 가고, 닫으면 연 버튼으로 돌아온다.
- route의 `ownBar: true`(A02 편집기)는 화면이 자기 상단 바를 그린다는 뜻이다. A01은 휴대폰 하단 탭을 그리지 않고, 화면이 `WorkspaceContext.openMenu()`를 부르는 메뉴 버튼을 둔다.

## 12. A10 인증 계약 (AUD-P1-02, AUD-P1-20, AUD-P2-29, 작성자 제안)

### 12.1 세션·CSRF·로그인

| 항목 | 값 |
|---|---|
| CSRF 토큰 받기 | `GET /auth/csrf`(비인증). 쿠키 `aibw_<env>_csrftoken`을 심고 본문으로도 준다. `GET /auth/me`는 쿠키를 심지 않는다 |
| CSRF 보내기 | 모든 POST·PUT·PATCH·DELETE에 `X-CSRFToken` 헤더(OpenAPI `csrfHeader`). 로그인 요청도 포함하며 view가 직접 검사한다(DRF 세션 인증은 비로그인 요청의 CSRF를 검사하지 않음). 실패는 403 `CSRF_FAILED` |
| 로그인 뒤 | 세션 키와 CSRF 토큰이 바뀐다. 화면은 쿠키를 다시 읽거나 `GET /auth/csrf`를 다시 부른다 |
| 세션 쿠키 | `aibw_<env>_sessionid`, HttpOnly, SameSite=Lax, host 한정, Path `/`. Secure는 붙이지 않는다(서비스가 loopback HTTP 전용이고, 브라우저마다 `http://127.0.0.1`의 Secure 쿠키 처리가 달라서) |
| 세션 기간 | 로그인부터 14일(절대, 연장 없음). 로그인 때 `set_expiry`로 정하므로 공통 설정 변경 없음 |
| 세션 무효화 | 로그아웃은 서버 세션 삭제. 비밀번호 변경은 다른 세션 모두 무효. 비활성화된 계정의 세션은 다음 요청에서 401 |
| 비밀번호 정책 | 12~128자 + Django 기본 검증기 4종. 설정할 때만 적용(로그인 요청은 길이 1~128만 검사) |
| 로그인 시도 제한 | 이메일별 연속 실패 5회 → 마지막 실패부터 15분간 429 `RATE_LIMITED`(`Retry-After`). 전체 실패 30회/15분 → 5분간 모든 로그인 429. 성공하면 그 이메일의 횟수 초기화. DB에 기록(프로세스가 여럿이어도 같음). 요청이 모두 loopback에서 오므로 IP는 기준으로 쓰지 않는다 |
| 응답 구분 | 없는 이메일·틀린 비밀번호·비활성 계정은 모두 401 `A10_INVALID_CREDENTIALS`이고 처리 시간도 같게 한다(없는 이메일에도 해시 계산) |
| 허용 host·origin | `DJANGO_ALLOWED_HOSTS`는 `127.0.0.1`, `localhost`만(DNS rebinding 방지). `DJANGO_CSRF_TRUSTED_ORIGINS`는 환경별 `http://127.0.0.1:<port>`, `http://localhost:<port>`. OAuth는 `AIBW_PUBLIC_ORIGIN` 하나만 쓴다(쿠키가 host별이라 시작과 callback의 host가 같아야 함) |

- 계정 생성·복구는 로컬 관리 명령뿐이다. `manage.py create_admin --email <email>`(비밀번호는 프롬프트 또는 stdin, 인자·환경 변수로 받지 않음. 사용자가 이미 한 명 있으면 `--allow-additional` 없이는 거부), `manage.py reset_password --email <email>`(그 사용자의 세션 모두 무효). 공개 가입·초대 operation은 없다(AUD-06).
- 비밀번호 변경은 `POST /auth/password`.
- A11(S5)이 쓰는 사용자 관리: `Account`에 `created_at`, `last_login_at`, `has_password`, `google_login_linked`를 더했다. `PATCH /admin/users/{id}`는 `active`·`role`만 바꾸고(하나 이상 필수) A10의 `update_user`를 부른다. 자기 자신의 비활성화, 마지막 활성 ADMIN의 비활성화·강등은 409 `A10_LAST_ADMIN`. 사용자 생성·삭제 operation은 없다.

### 12.2 OAuth 흐름 (AUD-P1-02)

| 흐름 | 시작 | 인증 | 결과 |
|---|---|---|---|
| LOGIN(Google 로그인) | `GET /auth/oauth/google_login/start`(최상위 이동) | 비로그인. `Sec-Fetch-Site: cross-site`이면 403 | 연결된 Google 계정이면 로그인, 아니면 `/login?error=A10_GOOGLE_ACCOUNT_NOT_LINKED`. 계정을 만들지 않는다 |
| LINK(Google 로그인 연결) | `POST /auth/connections/google_login/start` | 세션 + CSRF (비밀번호 재인증 없음 — 개인 1인 사용 기준으로 제거) | 로그인한 계정에 Google subject 연결. 이메일이 같다는 이유만으로 연결하지 않는다 |
| CONNECT(Drive·GitHub) | `POST /auth/connections/google_drive/start`, `…/github/start` | 세션 + CSRF | 암호화한 자격 증명 저장, `Connection.status = CONNECTED` |

- GET 시작은 로그인 전용이다. 서버가 하는 일은 익명 세션에 state를 적는 것뿐이고 자격 증명을 연결하지 않으며, callback은 그 세션에서 시작된 state만 받는다. 상태를 바꾸는 연결 시작은 POST + CSRF로만 한다. 이로써 "안전하지 않은 메서드에 CSRF" 원칙과 어긋나지 않는다.
- state: 32바이트 난수(URL-safe). 서버에는 SHA-256만 저장하고 provider, 흐름(LOGIN·LINK·CONNECT), 사용자(LOGIN은 없음), 세션 키, PKCE verifier(암호화), nonce, `return_to`, 만료(10분), 사용 시각을 함께 둔다. callback은 `UPDATE … WHERE used_at IS NULL`로 한 번만 소비하고, 세션·사용자·provider가 다르거나 만료·재사용이면 `A10_OAUTH_STATE_INVALID`다. 소비는 code 교환 전에 한다.
- PKCE는 S256(Google, GitHub 모두 전송). `google_login`은 OIDC nonce를 더하고 ID token의 서명, issuer(`https://accounts.google.com`), audience(client ID), nonce, 만료, `email_verified`를 검증한다. 식별은 이메일이 아니라 `sub`로 한다.
- redirect URI는 `<AIBW_PUBLIC_ORIGIN>/api/v1/auth/oauth/<provider>/callback` 고정이다(환경별로 provider 콘솔에 등록). callback은 항상 같은 origin의 화면 경로로 302 한다: LOGIN 성공은 `return_to` 또는 `/`(세션 키 교체), 실패는 `/login?error=<code>`. LINK·CONNECT는 `return_to` 또는 `/settings/connections`에 `?connected=<provider>` 또는 `?error=<code>&provider=<provider>`를 붙인다. `return_to`는 `/`로 시작하는 같은 origin 경로만 받는다.
- 경로의 `provider` 값은 `google_login`, `google_drive`, `github`이고 `Connection.provider`의 대문자 값과 일대일이다.
- scope: `google_login` = `openid email`. `google_drive` = `https://www.googleapis.com/auth/drive.file`(`access_type=offline`, `prompt=consent`, 로그인과 별개의 동의·토큰). `github` = `repo`.
- 어댑터는 `apps/accounts/oauth/`의 `Protocol` 뒤에 둔다: `authorization_url(state, code_challenge, nonce, redirect_uri, scopes) -> str`, `exchange(code, code_verifier, redirect_uri) -> TokenSet`, `refresh(refresh_token) -> TokenSet`, `revoke(token) -> None`, `identity(tokens, nonce) -> ExternalIdentity(subject, label, email_verified)`. TEST의 `fake_*` 어댑터는 `authorization_url`이 자기 callback 주소(`?state=…&code=fake:<label>`)를 돌려주어 실제 리디렉션 없이 같은 callback 코드를 지난다.

### 12.3 GitHub 인증 (AUD-P1-20)

PLAN의 작성자 제안대로 GitHub OAuth App(`repo` scope) 리디렉션 방식으로 계약을 닫는다. 이 방식은 저장소 목록 조회(AUD-05)를 지원하지만 `repo` scope가 사용자가 접근할 수 있는 모든 저장소에 미치므로 "발행 권한과 소스 코드 권한 분리" 요구를 scope로는 지키지 못한다. 보완: 토큰은 A10이 암호화해 보관하고 A07만 `get_access_token`으로 받으며, A07은 `PublishSettings`에 저장된 대상 저장소 밖으로 쓰지 않는다. 이 위험 수용은 사용자 확인이 필요하다(B-02 미확정). 세분화된 개인 접근 토큰(fine-grained PAT)으로 바꾸기로 하면 쓰기 전용 입력 operation(`PUT /auth/connections/github/token`)을 추가하는 계약 변경으로 대응하며 `Connection`·`get_access_token`은 그대로 쓴다. OAuth App 토큰은 만료가 없으므로 API가 401을 주면 A07이 `report_connection_result(AUTH_FAILED)`를 불러 REAUTH_REQUIRED가 된다.

### 12.4 연결 상태와 토큰 보관

| `Connection.status` | 만들어지는 경우 |
|---|---|
| NOT_CONNECTED | 자격 증명 행이 없음(연결한 적 없음, `DELETE /auth/connections/{provider}` 뒤) |
| CONNECTED | callback에서 저장에 성공했거나, 마지막 갱신·사용 보고가 성공 |
| REAUTH_REQUIRED | refresh가 `invalid_grant`로 실패, 사용 모듈이 `AUTH_FAILED` 보고, 필요한 scope 없음, 암호화 키가 바뀌어 복호화 실패. 자격 증명은 다시 연결할 때까지 쓰지 않는다 |
| ERROR | 마지막 갱신·사용 보고가 인증 외 이유(네트워크, 5xx)로 실패. 자격 증명은 유지하고 다음 성공 때 CONNECTED |

`GOOGLE_LOGIN`은 토큰을 보관하지 않으므로 NOT_CONNECTED·CONNECTED만 가진다. `connected`는 status가 CONNECTED일 때만 true, `error_code`는 REAUTH_REQUIRED·ERROR일 때만 값이 있다. `GET /auth/connections`는 외부를 호출하지 않는다.

다른 모듈이 쓰는 함수(`apps/accounts/interfaces.py`, C10-AUTH):

```python
ProviderKey = Literal["GOOGLE_LOGIN", "GOOGLE_DRIVE", "GITHUB"]
def get_access_token(owner_id: UUID, provider: ProviderKey) -> str: ...   # 만료 60초 전이면 한 번 갱신. A10_CONNECTION_NOT_CONNECTED / A10_CONNECTION_REAUTH_REQUIRED / EXTERNAL_SERVICE_ERROR
def report_connection_result(owner_id: UUID, provider: ProviderKey, outcome: Literal["OK", "AUTH_FAILED", "ERROR"], error_code: str | None = None) -> None: ...
def connection_status(owner_id: UUID, provider: ProviderKey) -> ConnectionView: ...
def list_users(*, cursor: str | None, limit: int) -> AccountPageView: ...   # A11
def update_user(*, actor_id: UUID, user_id: UUID, active: bool | None = None, role: str | None = None) -> AccountView: ...   # A11
```

토큰 암호화:

- access·refresh token과 PKCE verifier는 Fernet(`cryptography`의 `MultiFernet`)으로 암호화해 DB에 둔다. 평문은 DB·로그·응답·작업 기록 어디에도 쓰지 않는다.
- 키는 환경 변수 `AIBW_TOKEN_ENC_KEYS`(쉼표로 구분한 Fernet 키, 첫 번째가 현재 키) 또는 `AIBW_TOKEN_ENC_KEYS_FILE`(한 줄에 키 하나인 파일 경로, Compose secret으로 넘김)에서 읽는다. 둘 다 없으면 STAGING·PROD는 시작을 거부하고, TEST는 `.env.test`의 시험용 키를 쓴다. 키는 DB·Git·DB 백업에 넣지 않으며 운영 키 파일은 운영 OS 사용자만 읽는다(AUD-03).
- 교체: 새 키를 목록 맨 앞에 추가 → `manage.py rotate_token_keys`로 다시 암호화 → 옛 키 제거. 키를 잃으면 연결은 REAUTH_REQUIRED가 되고 다시 연결하면 된다(Drive 원본·발행물은 영향 없음).
- 공통 영역에 필요한 변경(A00에 보고, 이 단계에서 고치지 않음): `backend/requirements.txt`에 `cryptography` 추가(의존성 취약점 점검 대상), 환경 변수 예시·`make_env_test.py`에 `AIBW_PUBLIC_ORIGIN`, `AIBW_TOKEN_ENC_KEYS`, `AIBW_GOOGLE_CLIENT_ID`·`AIBW_GOOGLE_CLIENT_SECRET`, `AIBW_GITHUB_CLIENT_ID`·`AIBW_GITHUB_CLIENT_SECRET`, `AIBW_EXTERNAL_MODE` 추가.

미검증(실계정 필요, STAGING에서 확인): Google OAuth 게시 방식(Personal Mode 가능 여부, AUD-07)과 Testing 모드의 refresh token 만료, `http://127.0.0.1` redirect URI 등록, `drive.file` scope로 충분한지(AUD-P1-17, S2), GitHub OAuth App의 PKCE 처리.

## 13. A03 게시글 계약 (AUD-P1-04, AUD-P1-12, AUD-P2-02, AUD-P2-06, AUD-P2-11, AUD-P2-14, S2 계약 보강, 작성자 제안)

2026-12-12, 계약 v0.5. A03·A05에 관해 이 절과 14절이 3·4절의 요약과 다르면 이 절을 따른다(예: 임시 저장 응답은 `DraftAck`, hash 필드 이름은 `content_hash`). 스키마는 `Post`·`PostCreate`·`PostPatch`·`PostDuplicate`·`PostMatch`·`DraftWrite`·`DraftAck`·`DocumentSnapshot`·`Category`·`CategoryWrite`·`CategoryPatch`·`Tag`·`TagWrite`·`MarkdownImport`·`ImportResult`·`Dashboard`·`PostOriginal`이다.

### 13.1 소유 데이터와 의존 방향

A03(`backend/apps/posts/`)이 가진 테이블은 다음과 같다. 모든 행에 `owner`가 있고 모든 조회·변경은 `owner = 요청 사용자`로 거른다(다른 사용자의 대상은 404 `NOT_FOUND`, AUD-06).

| 테이블(이름은 제안) | 내용 |
|---|---|
| `Post` | 13.2의 필드와 동기화 예약 필드(`sync_dirty_since`, `sync_enqueued_revision`, `sync_enqueued_at`, `sync_auto_attempts`) |
| `PostSnapshot` | 아직 Drive에서 검증되지 않은 본문. `(post, revision)` unique. `document`(정규화된 Document), `content_hash`, `converter_version`, `meta`(그 revision의 제목·slug·분류·태그·표시), `saved_at`, `pinned` |
| `PostReadCache` | 게시글마다 하나. 마지막으로 Drive 검증이 끝난 본문(AUD-09). `revision`, `content_hash`, `document`, `meta`, `external_ref`(Drive 파일 ID·`file_sha256`), `verified_at`. 물리 위치는 DB 테이블로 정한다(DB 백업에 함께 들어감) |
| `PostSearchText` | 게시글마다 하나. 본문에서 뽑은 평문(`body_text`)과 검색용 정규화 값(`body_norm`). 동기화 뒤에도 남는다. 본문과 같은 수준으로 보호하고 로그에 쓰지 않는다 |
| `Category`, `Tag`, `PostTag` | 13.7 |
| `IdempotencyRecord` | `(owner, key)` unique. operation 이름, 요청 hash, 응답 본문(64 KiB 이하), 생성 시각. 24시간 뒤 정리 |

의존 방향은 `A05 → A03 → A04·A09-Core·A10` 한 방향이다. A03은 A05를 import하지 않는다. A03이 Drive 원본을 읽어야 하는 경우(13.4의 3순위)는 A03이 정의한 `OriginalStore` Protocol을 A05가 `AppConfig.ready()`에서 `register_original_store`로 넣어 해결한다(13.10). 등록된 구현이 없으면 그 읽기는 503 `A03_DOCUMENT_UNAVAILABLE`이다.

### 13.2 게시글 필드와 생애 주기

| 필드 | 규칙 |
|---|---|
| `id` | 서버가 만든 UUID. Drive 폴더 이름과 모든 모듈의 참조 키 |
| `title` | 0~250자. 앞뒤 공백 제거, 줄바꿈은 공백으로. 빈 값 허용(화면은 "제목 없음" 표시) |
| `slug` | 1~80자, 소유자 안에서 유일(대소문자 구분 없이, 휴지통 글 포함). 만들 때 제목에서 생성: NFKC → 소문자 → 공백·`_` 묶음을 `-`로 → 글자·숫자·`-` 외 제거(한글 유지) → `-` 중복·양끝 정리 → 60자로 자름 → 비면 `post`. 겹치면 `-2`, `-3`…을 붙인다. 제목을 바꿔도 자동으로 바뀌지 않는다. `PATCH`로 직접 바꿀 수 있고(위 정규화를 거쳐도 같은 값이어야 함, 아니면 422) 겹치면 409 `A03_SLUG_CONFLICT`. 발행 경로에 쓸지는 A07(S4)이 정한다 |
| `category_id`, `tag_ids` | 13.7. 태그는 글마다 20개까지 |
| `revision`, `content_hash` | 13.3 |
| `synced_revision` | A05가 `reconcile_verified`로 알린 마지막 검증 revision. 없으면 null |
| `published_revision` | 발행 흐름이 `set_published_revision`으로 알린 마지막 검증 발행 revision(13.9). 없으면 null |
| `editing_state` | 사용자가 정하는 작업 상태. `DRAFT` = 작성 중, `ACTIVE` = 작성 완료. 새 글·복제·가져온 글은 `DRAFT`. 서버는 자동으로 바꾸지 않는다(발행·동기화와 무관). `PATCH`로만 바뀌고 revision을 올리지 않는다. "작성 중인 게시글" 메뉴는 `editing_state=DRAFT`이고 휴지통·보관이 아닌 글이다 |
| `favorite`, `archived`, `trashed` | 서로 독립인 표시. revision·`updated_at`을 바꾸지 않는다 |
| `created_at`, `updated_at`, `trashed_at` | `updated_at`은 revision이 오른 시각("최근 수정순"의 기준) |

- 휴지통: `DELETE /posts/{id}`는 `trashed=true`, `trashed_at=now`(이미 휴지통이면 204 그대로). `POST /posts/{id}/restore`는 되돌린다(이미 복원돼 있으면 200 그대로). 휴지통에 있는 동안 삭제된 분류·태그는 복원 때 빠진다(revision 변화 없음). 복원 기한과 자동 영구 삭제는 없다. 영구 삭제는 `POST_DELETE` 작업뿐이다(S5).
- 휴지통 글: 조회(`GET /posts/{id}`, `/document`, 버전 목록)는 된다. 메타 변경·임시 저장·복제·버전 지정·버전 복원은 409 `A03_POST_TRASHED`. 이미 저장된 미동기화 본문의 Drive 동기화는 계속된다(본문 보존이 목적). 발행 가능 여부는 S4.
- 보관(`archived`): 기본 목록에서 빠질 뿐 모든 변경이 된다.

### 13.3 revision과 409 (AUD-P1-04)

게시글의 revision은 하나다. Drive 원본 파일에 들어가는 값이 바뀔 때만 1씩 오른다.

| 변경 | revision | `updated_at` | `base_revision` |
|---|---|---|---|
| 본문(`PUT /posts/{id}/draft`, 버전 복원, Drive 원본 받아들이기) | +1 (내용이 같으면 그대로) | 갱신 | 필수 |
| `title`, `slug`, `category_id`, `tag_ids`(`PATCH /posts/{id}`) | +1 (요청 하나에 한 번, 값이 모두 같으면 그대로) | 갱신 | 필수 |
| 분류·태그 삭제로 글에서 빠짐 | 영향받은 글마다 +1 | 갱신 | 해당 없음 |
| 분류·태그 이름 변경 | 그대로 | 그대로 | 해당 없음 |
| `favorite`, `archived`, `editing_state`, 휴지통 이동·복원 | 그대로 | 그대로 | 받지 않음(보내도 무시) |
| `synced_revision`, `published_revision` 기록 | 그대로 | 그대로 | 해당 없음 |

- 새 글은 revision 0(빈 문서: 빈 `paragraph` 하나)에서 시작한다. 복제·가져오기로 만든 글은 revision 1이다.
- revision이 오를 때마다 같은 트랜잭션에서 그 revision의 `PostSnapshot`을 만든다(메타만 바뀌면 본문은 직전 snapshot 또는 읽기 캐시에서 복사). 그래서 "revision N"은 항상 본문과 메타 한 쌍을 가리키고 Drive 동기화·발행·버전이 같은 번호를 쓴다.
- `content_hash`는 본문만의 hash다: 공통 변환기의 `convert({source: "JSON", target: "JSON", document})`가 돌려준 정규화 문서의 `output_hash`(= 정규화 Document의 RFC 8785 canonical JSON에 대한 SHA-256). A03은 hash를 직접 계산하지 않고 A04의 값을 쓴다. 메타만 바뀐 revision은 `content_hash`가 직전과 같다. 파일 바이트의 hash는 `file_sha256`이라는 다른 이름을 쓰며 A05만 다룬다(14.3).
- 409 `REVISION_CONFLICT`의 `details`(A03이 내는 모든 경우에 필수): `current_revision`, `current_content_hash`, `current_updated_at`, `base_revision`(요청이 보낸 값).
- 자기 저장과의 충돌을 없애는 규칙: 요청 내용이 현재 값과 같으면 `base_revision`이 낡았더라도 409를 내지 않고 변화 없음으로 응답한다(임시 저장은 `DraftAck.changed=false`, 메타 변경은 현재 `Post`). 응답을 잃고 같은 내용을 다시 보낸 경우가 여기에 해당한다.
- 화면 규칙(A02·A03 화면): 한 글에 대한 변경 요청은 한 번에 하나만 보내고, 다음 요청의 `base_revision`은 직전 응답의 `revision`을 쓴다. 저장 응답으로 편집 내용을 바꾸지 않는다(`DraftAck`에는 본문이 없다). 409를 받았는데 `current_content_hash`가 내가 가진 본문의 hash와 같으면 `current_revision`을 받아들이고 계속하며, 다르면 충돌 안내를 보인다(안내 화면은 A02, S4).

### 13.4 임시 저장, snapshot 보존, 읽기 캐시 (AUD-P1-12, AUD-09)

`PUT /posts/{id}/draft` 처리 순서: 소유·휴지통 검사 → 중복 방지 키 조회(같은 키·같은 요청이면 저장된 `DraftAck` 반환, 같은 키·다른 요청이면 409 `DUPLICATE_REQUEST`) → A04 `convert`(JSON → JSON)로 검증·정규화(위반 422 `A04_DOCUMENT_INVALID`, 한도 413 `A04_INPUT_TOO_LARGE`, 변환기 장애는 A04 코드 그대로) → 정규화 hash가 현재 `content_hash`와 같으면 `changed=false` → 아니면 `base_revision` 검사(409) → 한 트랜잭션에서 revision +1, `PostSnapshot` 추가, 검색 평문 갱신, 낡은 snapshot 정리, 동기화 예약 표시(13.5). 응답은 `DraftAck`.

snapshot 보존 규칙(중간 임시본):

1. 글마다 **최신 revision의 snapshot**과 **고정(`pinned`)된 snapshot**만 남긴다. revision이 오를 때 같은 트랜잭션에서 그보다 낮고 고정되지 않은 snapshot을 지운다.
2. 고정은 Drive 작업이 그 revision을 쓰기로 접수될 때 한다(`prepare_sync`·`pin_snapshot`, 작업 접수와 같은 트랜잭션). 실행 중이거나 대기 중인 작업이 읽을 revision이 사라지지 않게 하기 위해서다.
3. `reconcile_verified(post, revision, content_hash, external_ref)`는 그 revision의 snapshot이 있고 hash가 같을 때만 한 트랜잭션에서 ① 읽기 캐시를 그 본문·메타로 교체 ② `synced_revision = revision` ③ **그 revision 이하**의 snapshot을 모두 삭제(고정 여부 무관)한다. 그보다 높은 revision의 snapshot은 건드리지 않는다. `synced_revision`이 이미 그 값 이상이면 아무것도 하지 않는다(재호출 안전). hash가 다르면 `REVISION_CONFLICT`를 내고 아무것도 바꾸지 않는다.
4. 따라서 계속 입력해도 글마다 남는 사본은 "최신 1 + 동기화 접수된 것(분당 1개 이하) + 읽기 캐시 1"이고, 동기화가 한 번 성공하면 그 이전 것이 모두 정리된다. Drive 연결이 끊긴 동안에는 서버가 동기화를 접수하지 않으므로 고정본이 쌓이지 않는다.

읽기 순서(`GET /posts/{id}/document`, `read_document`):

1. `revision == Post.revision`인 snapshot → `source=DB`.
2. `revision == Post.revision`인 읽기 캐시 → `source=VERIFIED_CACHE`, `verified_at`, `recheck`. `recheck=true`로 요청하면 `OriginalStore.check_original`(메타만 조회, 5초 한도)로 Drive 원본이 캐시의 `file_sha256`과 같은지 본다: 같으면 `RECHECKED`, Drive에 닿지 못하거나 인증이 끊겼으면 `RECHECK_FAILED`(본문은 그대로 준다), 다르거나 없으면 `REMOTE_CHANGED`(캐시는 바꾸지 않고, 해소는 Drive 동기화 확인 절차로 한다). 요청하지 않으면 `NOT_RECHECKED`이고 외부 호출이 없다.
3. 둘 다 없으면 `OriginalStore.fetch_original`로 Drive 원본을 내려받아 검증하고(`PostOriginal` 스키마, `content_hash`, `revision == Post.revision`) 읽기 캐시를 만든 뒤 `source=DRIVE`. 실패하면 503 `A03_DOCUMENT_UNAVAILABLE`, `details.reason`은 `DRIVE_NOT_CONNECTED`·`REAUTH_REQUIRED`·`DRIVE_ERROR`·`ORIGINAL_MISSING`·`ORIGINAL_MISMATCH` 중 하나. 정상 운영에서는 동기화가 끝난 글에 항상 캐시가 있으므로 이 경로는 캐시를 잃었을 때(DB 복원 등)만 탄다.

읽기 캐시는 다음 경우에만 바뀐다: `reconcile_verified`(교체), 위 3순위(생성), `restore_from_original`(DB 재구축), 영구 삭제(삭제). 캐시는 Drive 원본의 대체 권위가 아니다. DB를 잃었을 때는 A05의 `manage.py rebuild_posts_from_drive --email <email>`이 Drive의 `posts/` 아래 원본을 하나씩 내려받아 `restore_from_original`을 부른다: 같은 UUID의 글이 없으면 `meta`로 글·분류·태그(같은 이름이 있으면 재사용)·읽기 캐시·검색 평문을 만들고 `synced_revision`을 원본의 revision으로 둔다. 이미 있는 글은 건드리지 않는다. 표시 값(`favorite` 등)은 원본에 적힌 저장 시점 값으로 복원된다.

### 13.5 Drive 동기화를 거는 주체 (AUD-P1-12)

동기화는 서버 한 곳(A03)이 건다. 화면 타이머는 쓰지 않는다. 탭을 닫아도 마지막 저장본이 동기화된다.

- 예약: revision이 오를 때 `sync_dirty_since`가 비어 있으면 현재 시각을 넣는다.
- 실행 주체: A03의 `python manage.py run_sync_scheduler`(5초 간격 순회, 시험용 `--once`). 순회마다 `enqueue_due_syncs()`를 부른다. Compose에 이 명령을 실행하는 서비스가 필요하다(공통 영역 변경, 통합자에게 보고).
- 대상 조건: `revision > coalesce(synced_revision, 0)`이고, 그 소유자의 `GOOGLE_DRIVE` 연결이 `CONNECTED`(A10 `connection_status`, 외부 호출 없음)이며, 다음 중 하나다.
  - (a) `sync_enqueued_revision`이 없거나 현재 revision보다 낮고 `sync_dirty_since <= now - 60초`.
  - (b) `sync_enqueued_revision == revision`인데 아직 검증되지 않았고 `sync_enqueued_at <= now - 10분`이며 `sync_auto_attempts < 3`(실패한 동기화의 자동 재접수. 재연결 뒤 자동 재개가 이 규칙이다).
- 접수: `enqueue(JobRequestData(kind="DRIVE_SYNC", post_id, revision=현재 revision, content_hash, idempotency_key=새 UUID), owner_id, origin="internal", dedupe_key="DRIVE_SYNC:<post_id>:<revision>")`. A05가 등록한 검증 함수가 `prepare_sync`를 불러 snapshot을 고정하고 `sync_enqueued_revision`·`sync_enqueued_at`을 적고 `sync_dirty_since`를 비운다(작업 접수와 같은 트랜잭션). (b)로 접수하면 `sync_auto_attempts`를 1 올리고, 새 revision이 생기거나 검증이 끝나면 0으로 돌린다. 같은 revision의 활성 작업(확인 대기 포함)이 있으면 `dedupe_key`로 기존 작업이 돌아오므로 중복이 생기지 않는다. `DRIVE_SYNC` 실행기가 등록돼 있지 않으면(`A09_KIND_NOT_AVAILABLE`) 접수하지 않고 넘어간다.
- 즉시 동기화: 화면의 "지금 저장"은 `POST /jobs`(`DRIVE_SYNC`, `post_id`, `revision` = 현재 revision, 선택 `content_hash`)다. `revision`이 현재 값이 아니면 409 `REVISION_CONFLICT`. 같은 검증 함수를 지나므로 예약 경로와 검사가 같다.
- 빈 새 글(revision 0)은 동기화하지 않는다. 연결이 `CONNECTED`가 아니면 예약 경로는 접수하지 않고 기다리며, 즉시 동기화 요청은 409 `A10_CONNECTION_NOT_CONNECTED` 또는 `A10_CONNECTION_REAUTH_REQUIRED`다. 임시 저장과 읽기는 Drive 상태와 무관하게 계속된다.
- 60초·10분·3회·5초는 초기값이며 `settings`에 같은 이름이 있으면 그 값을 쓴다(`AIBW_SYNC_DELAY_SECONDS`, `AIBW_SYNC_RETRY_SECONDS`, `AIBW_SYNC_AUTO_ATTEMPTS`, `AIBW_SYNC_TICK_SECONDS`).

### 13.6 목록과 검색 (AUD-P2-14)

- 필터: `category_id`(대분류를 주면 그 소분류의 글도 포함), `tag_id`, `favorite`, `editing_state`, `archived`(생략하면 보관 글 제외. 단 `q`가 있으면 생략 시 보관 글도 포함), `trashed`(생략·false는 휴지통 제외, true는 휴지통만). 조건은 모두 AND다.
- 정렬 `sort`: `UPDATED_DESC`(기본) = `(updated_at desc, id desc)`, `CREATED_DESC` = `(created_at desc, id desc)`, `TITLE_ASC` = `(정규화 제목 asc, id asc)`, `RELEVANCE`(`q`가 있을 때만, `q`가 있으면 기본) = `(점수 desc, updated_at desc, id desc)`.
- cursor: 마지막 항목의 정렬 키와 필터·정렬의 hash를 담은 불투명 문자열(base64url JSON). 필터·정렬이 다른 요청에 쓰면 422 `VALIDATION_FAILED`. `limit` 기본 20, 최대 100.
- 검색 방식: **정규화한 부분 문자열 일치**다. 유사도 연산자와 형태소 분석은 쓰지 않는다. PostgreSQL 확장은 필요 없다(`pg_trgm` migration 없음, 기본 `postgres:17-alpine` 그대로). 정규화는 Python에서 한다(NFKC → `str.lower()` → 공백 묶음을 한 칸으로). 저장 값(`title_norm`, `name_norm`, `body_norm`)과 검색어에 같은 함수를 쓰고 DB는 미리 정규화된 열에 `LIKE '%…%' ESCAPE '\'`만 실행하므로 DB locale에 의존하지 않는다. 검색어는 SQL 파라미터로 넘기고 `\`, `%`, `_`를 이스케이프한다.
- 검색어: 앞뒤 공백 제거 후 1~100자(초과는 422). 공백으로 나눈 단어 5개까지(넘는 단어는 무시), 모든 단어가 제목·태그 이름·분류 이름(상위 분류 포함)·본문 중 한 곳 이상에 들어 있어야 한다. 한 글자·두 글자 검색어도 같은 방식으로 일치한다(순차 탐색). 개인 규모 기준으로 글 5,000개·본문 평문 합계 200 MB에서 1초 이내를 목표로 하고, 실제 측정에서 넘으면 A03 migration으로 `pg_trgm` GIN 색인을 더한다(세 글자 이상 검색만 빨라지며 결과와 계약은 그대로).
- 점수: 단어마다 일치한 곳의 가중치(제목 8, 태그 4, 분류 2, 본문 1)를 더한 값.
- 본문 평문(`body_text`): Document의 `text` 노드, `codeBlock` 내용, `mathInline`·`mathBlock`의 `latex`, `mermaid`의 `code`, `image`의 `alt`, `attachment`의 `name`, `unsupportedBlock`의 `raw`를 문서 순서대로 모으고 블록 사이에 줄바꿈을 넣은 뒤 NFKC를 적용한 값. revision이 오를 때 같은 트랜잭션에서 갱신한다.
- 일치 부분 표시: `q`가 있으면 항목마다 `match`(`PostMatch`)를 준다. `fields`는 일치한 곳, `title`은 제목 전체를 조각으로 나눈 것, `snippet`은 본문에서 첫 일치 주변 160자 이내의 조각이다. 조각은 `{text, hit}` 평문이고 화면은 글자로만 그린다(HTML 삽입 금지). 소문자 변환으로 글자 수가 달라지는 드문 문자가 있으면 `hit` 표시 없이 조각 하나로 준다.
- A03-R02 시험 사례: 한 글자, 두 글자("검색"), 세 글자 이상, 단어 중간 일치, 한영 혼합, 대소문자, 전각·반각(NFKC), `%`·`_` 포함 검색어, 휴지통 제외, 동기화가 끝나 snapshot이 지워진 글의 본문 검색, 다른 사용자 글 제외.

### 13.7 분류와 태그

- 분류: 깊이 2까지(`parent_id` null = 대분류, 아니면 소분류). 소분류를 부모로 지정하거나 자식이 있는 분류를 소분류로 옮기면 422 `A03_CATEGORY_DEPTH`. 이름은 앞뒤 공백 제거·NFKC 후 1~100자. 같은 소유자·같은 부모 안에서 정규화 이름(소문자)이 겹치면 409 `A03_NAME_CONFLICT`(`details.existing_id`). 소유자마다 500개까지(422 `A03_LIMIT_EXCEEDED`). 글의 분류는 하나 또는 없음.
- 분류 삭제: 자식 분류가 있으면 409 `A03_CATEGORY_NOT_EMPTY`(`details.child_count`). 글이 있어도 삭제되며 그 글들은 분류 없음이 된다(글은 지우지 않음, 글마다 revision +1). 화면은 `post_count`로 영향을 미리 알린다.
- 태그: 이름은 앞뒤 공백 제거·맨 앞 `#` 제거·NFKC·공백 묶음 한 칸 후 1~100자, 쉼표 금지. 소유자 안에서 정규화 이름이 겹치면 409 `A03_NAME_CONFLICT`(`details.existing_id`, 화면은 그 태그를 쓴다). 소유자마다 2,000개까지. 삭제하면 글에서 빠진다(글마다 revision +1).
- 목록은 정규화 이름 오름차순(같으면 id)이고 `limit` 기본 100, `post_count`(휴지통 글 제외)를 준다. 분류는 평면 목록으로 주고 화면이 `parent_id`로 묶는다.
- 글에 다른 사용자의 분류·태그 ID나 없는 ID를 넣으면 422 `VALIDATION_FAILED`.

### 13.8 생성·복제·가져오기와 중복 방지 (AUD-P2-11, AUD-P2-02)

- 새 글(AUD-P2-11): `/posts/new` 화면은 들어올 때 글을 만들지 않는다. 제목이나 본문에 첫 입력이 생기면 그 방문에서 한 번 만든 `idempotency_key`로 `POST /posts`를 부르고 편집 경로로 바꾼다(새로고침·재전송에도 글이 하나만 생김). 제목 없이 시작할 수 있다(제목 필수 여부는 사용자 확인 대상, 작성자 제안은 선택). 만든 글은 revision 0, 빈 문서, `DRAFT`다. `GET /posts/{id}/document`는 이때도 빈 문서를 `source=DB`, `revision=0`, `saved_at=created_at`으로 준다. 내용 없이 떠난 글은 자동으로 지우지 않으며 사용자가 휴지통으로 보낸다. 첫 입력 전의 복구는 A02의 복구 버퍼 범위다(S4).
- 복제: `POST /posts/{id}/duplicate`(`PostDuplicate`). 본문은 원본의 현재 문서(13.4 읽기 순서)다. 새 id·slug, 제목 뒤에 ` (복사본)`(250자로 자름), 같은 분류·태그, revision 1, `DRAFT`, `favorite=false`, `archived=false`. Drive 파일·버전·발행 연결·관계는 복제하지 않는다. 본문의 자산 참조는 그대로 재사용한다(같은 소유자).
- Markdown 가져오기(AUD-05): `POST /imports/markdown`. 입력은 `.md`·`.markdown` 파일 하나의 글자 내용(UTF-8 1 MiB 이하, 초과 413 `A04_INPUT_TOO_LARGE`). A04 `convert`(MARKDOWN → JSON, `DEFAULT`)로 바꾼다. BLOCKING 경고가 있으면 422 `A03_IMPORT_BLOCKED`(`details.warnings`). WARNING 등급 경고가 하나라도 있으면 `approved_source_hash`가 이번 변환의 `source_hash`와 같아야 하고, 없거나 다르면 409 `A03_IMPORT_APPROVAL_REQUIRED`(`details.source_hash`, `details.warnings`)다. INFO만 있으면 승인이 필요 없다. 제목은 `title`, 없으면 변환된 문서의 첫 `heading(level=1)` 글자(제목 노드는 본문에 그대로 둠), 그것도 없으면 확장자를 뺀 파일 이름이다. front matter는 A03이 해석하지 않는다(A04가 `unsupportedBlock`으로 보존하고 WARNING `A04_FRONT_MATTER_PRESERVED`를 낸다). 외부 이미지는 내려받지 않는다. 만든 글은 revision 1, `DRAFT`이고 발행하지 않는다. 입력은 저장하지 않으며 변환된 문서만 남는다. 응답 `ImportResult`.
- 변경 operation별 기준(A03·A05):

| operation | 중복 방지 키 | 기준 revision | 이유 |
|---|---|---|---|
| `POST /posts`, `POST /posts/{id}/duplicate`, `POST /imports/markdown` | 필수 | 없음 | 응답을 잃고 다시 보내면 글이 둘 생김 |
| `PUT /posts/{id}/draft` | 필수 | 필수 | 본문 덮어쓰기 방지 |
| `PATCH /posts/{id}` | 없음 | 내용 메타에 필수 | 같은 값 재전송은 변화 없음(13.3) |
| `DELETE /posts/{id}`, `POST /posts/{id}/restore` | 없음 | 없음 | 결과가 같은 요청(멱등) |
| 분류·태그 생성 | 없음 | 없음 | 이름 유일성으로 중복이 생기지 않음(409 + `existing_id`) |
| 분류·태그 변경·삭제 | 없음 | 없음 | 멱등(삭제 재요청은 404) |
| `PUT /storage/drive/folder` | 없음 | 없음 | 폴더는 하나뿐이고 같은 이름 재요청은 변화 없음 |
| `POST /posts/{id}/versions` | 필수 | `revision` 지정 | 작업 접수 |
| `POST /posts/{id}/versions/{revision}/restore` | 필수 | 필수 | 복원 사이에 들어온 저장을 밀어내지 않기 위해 |

  키는 `(owner, key)`로 24시간 보관한다. 같은 키·같은 요청은 처음 응답을 그대로(상태 코드 포함) 돌려주고, 같은 키·다른 요청은 409 `DUPLICATE_REQUEST`다.

### 13.9 홈 집계와 합친 값의 계산 주체 (AUD-P2-06)

| 값 | 계산 주체 | 원천 |
|---|---|---|
| `Dashboard.total` | A03 | 휴지통이 아닌 글(보관 포함) |
| `Dashboard.draft` | A03 | `DRAFT`이고 휴지통·보관이 아닌 글 |
| `Dashboard.published_current` | A03 | 휴지통이 아니고 `published_revision == revision`인 글 |
| `Dashboard.recent`, `drafts` | A03 | 각 5개 이하, `(updated_at desc, id desc)` |
| `Post.published_revision` | A03이 저장, 값의 원천은 A07 발행 기록 | 발행 흐름이 검증된 발행·철회 뒤 `set_published_revision`을 부른다(호출 지점은 S4·S5). A03은 A07 테이블을 읽지 않는다. S4 전에는 null이고 집계는 0이다(실제 값) |
| `Post.synced_revision` | A03이 저장, 원천은 A05 검증 | `reconcile_verified` |
| Drive 상태(`DriveStatus`) | A05 | 14.6. 작업 상태와의 대응표 포함 |
| 발행 상태(`PublishStatus`) | A07 | S4 |

글 목록과 홈은 `Post`의 같은 두 필드로 "미동기화"(`revision > synced_revision`)와 "현재 발행"(`published_revision == revision`)을 판단하므로 화면마다 계산이 갈리지 않는다. 옛 revision이 발행된 글은 `published_revision`이 있으나 `revision`보다 낮다.

### 13.10 공개 인터페이스 (`apps/posts/interfaces.py`, C03-DRAFT·C03-POST·C03-IMPORT)

```python
@dataclass(frozen=True)
class PostSummary:               # Post 스키마와 같은 필드(match 제외) + owner_id
    ...

@dataclass(frozen=True)
class DocumentSnapshotData:      # DocumentSnapshot 스키마와 같은 필드
    ...

@dataclass(frozen=True)
class DraftAckData:              # DraftAck 스키마와 같은 필드
    ...

@dataclass(frozen=True)
class OriginalFile:              # Drive에 올릴 원본(PostOriginal) 한 개
    post_id: UUID
    revision: int
    content_hash: str            # 본문 hash
    file_sha256: str             # content 바이트의 SHA-256
    content: bytes               # UTF-8 JSON, 키 정렬, 공백 없음(같은 revision이면 항상 같은 바이트)
    title: str

@dataclass(frozen=True)
class ExternalRef:
    file_id: str
    file_sha256: str
    verified_at: datetime

@dataclass(frozen=True)
class SyncOverview:
    posts: int                   # revision >= 1인 글(휴지통 포함)
    unsynced: int                # 그중 revision > coalesce(synced_revision, 0)

class OriginalStore(Protocol):   # A05가 구현해 등록한다
    def fetch_original(self, owner_id: UUID, post_id: UUID) -> tuple[Mapping[str, Any], ExternalRef]: ...   # 검증된 PostOriginal. AppError
    def check_original(self, owner_id: UUID, post_id: UUID, file_sha256: str) -> Literal["SAME", "CHANGED", "UNAVAILABLE"]: ...

def register_original_store(store: OriginalStore) -> None: ...

# 조회 (A05·A06·A07·A08·A09)
def authorized_post(owner_id: UUID, post_id: UUID, *, allow_trashed: bool = True) -> PostSummary: ...   # 없거나 남의 글이면 NOT_FOUND, 휴지통인데 허용하지 않으면 A03_POST_TRASHED
def list_post_summaries(owner_id: UUID, *, post_ids: Sequence[UUID] | None = None, include_trashed: bool = False) -> list[PostSummary]: ...
def search_posts(owner_id: UUID, q: str, *, limit: int = 20) -> list[PostSummary]: ...
def read_document(owner_id: UUID, post_id: UUID, *, recheck: bool = False) -> DocumentSnapshotData: ...   # 13.4 읽기 순서
def read_snapshot(owner_id: UUID, post_id: UUID, revision: int) -> DocumentSnapshotData | None: ...        # 그 revision의 snapshot 또는 같은 revision의 읽기 캐시, 없으면 None
def post_asset_ids(owner_id: UUID, post_id: UUID) -> tuple[UUID, ...]: ...                                 # 현재 revision 본문의 asset_ids(사용 기록의 소유·갱신은 S3, AUD-P2-07)
def sync_overview(owner_id: UUID) -> SyncOverview: ...

# 변경
def write_draft(owner_id: UUID, post_id: UUID, *, base_revision: int, document: Mapping[str, Any], idempotency_key: UUID) -> DraftAckData: ...
def import_markdown(owner_id: UUID, request: MarkdownImportData) -> ImportResultData: ...
def apply_external_document(owner_id: UUID, post_id: UUID, *, base_revision: int, document: Mapping[str, Any],
                            origin: Literal["VERSION_RESTORE", "ACCEPT_REMOTE"], idempotency_key: UUID) -> DraftAckData: ...   # 새 revision
def set_published_revision(owner_id: UUID, post_id: UUID, revision: int | None) -> None: ...

# Drive 동기화 (A05 실행기)
def pin_snapshot(owner_id: UUID, post_id: UUID, revision: int) -> None: ...                                # 없으면 REVISION_CONFLICT
def prepare_sync(owner_id: UUID, post_id: UUID, revision: int, content_hash: str | None = None) -> None: ... # 현재 revision 확인 + 고정 + 접수 표시(13.5)
def build_original(owner_id: UUID, post_id: UUID, revision: int) -> OriginalFile | None: ...               # snapshot이 없으면 None
def reconcile_verified(owner_id: UUID, post_id: UUID, revision: int, content_hash: str, external_ref: ExternalRef) -> None: ...
def restore_from_original(owner_id: UUID, original: Mapping[str, Any], external_ref: ExternalRef) -> PostSummary | None: ...   # 이미 있으면 None
def enqueue_due_syncs(now: datetime | None = None) -> int: ...                                             # 접수한 작업 수
```

- 영구 삭제용 `purge_post`와 삭제 절차는 S5(AUD-P1-08)에서 더한다. 그때까지 A03은 글 행을 지우는 경로를 만들지 않는다.
- 다른 앱은 A03의 모델을 import하지 않는다. 글을 가리키는 열은 FK(`on_delete=PROTECT`) 또는 UUID 열로 두며, 영구 삭제 뒤에도 남아야 하는 기록(A05 파일 대응, A07 발행 기록)은 UUID 열을 쓴다.
- A04에 대한 전제: `convert`가 JSON → JSON 요청에 정규화 문서와 `output_hash`를 돌려준다(9.2의 `normalize`). S1 구현이 이를 지원하지 않으면 A04 보완이 먼저다(통합자 확인).
- **S3/S4 추가(A06·A07·A08이 필요로 하는 A03 인터페이스. 기존 함수는 바꾸지 않는다):**

```python
# S3 추가 (A06, AUD-P2-07). 뜻과 호출 지점은 15.5
UsageOrigin = Literal["DRAFT", "IMPORT", "DUPLICATE", "VERSION_RESTORE", "ACCEPT_REMOTE", "REBUILD"]

class AssetUsageSink(Protocol):          # A06이 구현해 등록한다
    def check_assets(self, owner_id: UUID, asset_ids: Sequence[UUID], *, origin: UsageOrigin,
                     node_kinds: Mapping[UUID, frozenset[str]] | None = None) -> None: ...   # AppError(A06_ASSET_NOT_USABLE)
    def record_usage(self, owner_id: UUID, post_id: UUID, revision: int, asset_ids: Sequence[UUID]) -> None: ...

def register_asset_usage_sink(sink: AssetUsageSink) -> None: ...

# S4 추가 (A07 front matter, A08 분류 범위)
@dataclass(frozen=True)
class PostMetaData:
    post_id: UUID
    revision: int
    title: str
    slug: str
    category_path: tuple[str, ...]       # 대분류, 소분류 이름. 분류가 없으면 빈 튜플
    tag_names: tuple[str, ...]           # 정규화 이름 오름차순
    created_at: datetime
    updated_at: datetime

def read_post_meta(owner_id: UUID, post_id: UUID) -> PostMetaData: ...           # 현재 revision의 메타(build_original의 meta와 같은 값)
def category_scope(owner_id: UUID, category_id: UUID) -> tuple[UUID, ...]: ...    # 그 분류와 소분류의 ID. 없거나 남의 것이면 NOT_FOUND

# A13 추가 (2026-12-26). 뜻과 쓰는 순서는 22.3
@dataclass(frozen=True)
class PostTextData:
    post_id: UUID
    version: str                          # post_versions()가 준 값과 같은 뜻
    title: str
    blocks: tuple[tuple[int, str], ...]   # (제목 단계 1~6, 본문은 0; 글자). 읽는 순서

def post_versions(owner_id: UUID) -> list[tuple[UUID, str]]: ...                  # 휴지통에 없는 글 전부, 최근 수정순. 제목이나 본문이 바뀌면 값이 달라진다
def read_post_texts(owner_id: UUID, post_ids: Sequence[UUID]) -> list[PostTextData]: ...   # 지금의 제목과 본문. 휴지통·없는 글·남의 글은 빠진다. Drive를 부르지 않는다
```

  A03은 본문이 바뀌어 revision이 오르는 모든 경로(`write_draft`, 가져오기, 복제, `apply_external_document`, `restore_from_original`)에서 sink가 등록돼 있으면 같은 트랜잭션 안에서 `check_assets` → (저장) → `record_usage` 순으로 부른다. `check_assets`가 낸 오류는 그대로 응답한다(`PUT /posts/{id}/draft`는 422 `A06_ASSET_NOT_USABLE`). sink가 없으면 건너뛴다. `set_published_revision`의 호출자는 A07이다(17.7).

## 14. A05 Google Drive 계약 (AUD-P1-05, AUD-P1-17, AUD-P1-18, S2 계약 보강, 작성자 제안)

스키마는 `PostOriginal`(Drive 파일 내용), `DriveStatus`, `DriveFolderWrite`, `Version`, `VersionMark`, `VersionRestore`, `VersionDocument`, `DriveRemoteDocument`다. 실제 Google 계정으로 확인하지 못한 항목은 14.10에 모았고 STAGING에서 확인한다.

### 14.1 권한 범위와 폴더 방식 (AUD-P1-17)

- scope는 `https://www.googleapis.com/auth/drive.file` 하나로 충분하다고 본다. 원본 폴더와 그 안의 파일을 모두 앱이 만들기 때문이다. 이 scope에서 앱은 자기가 만든 파일(과 사용자가 Picker로 고른 파일)만 보고 쓸 수 있으므로 사용자의 다른 Drive 파일에는 닿지 않는다.
- 원본 폴더는 **앱이 만든다**. Picker로 기존 폴더를 고르는 방식은 쓰지 않는다(브라우저에 토큰을 줄 필요가 없음). 사용자가 정하는 것은 이름뿐이다: `PUT /storage/drive/folder`. 부르지 않으면 첫 동기화가 기본 이름으로 만든다(PROD `AI Blog Workspace`, STAGING `AI Blog Workspace (STAGING)`, TEST `AI Blog Workspace (TEST)`). 위치는 내 드라이브 최상위다. 사용자가 Drive에서 폴더를 옮기거나 이름을 바꿔도 ID로 찾으므로 동작한다.
- 기존 Drive 파일을 자료로 고르는 기능(A06 `DRIVE_FILE`)은 Picker와 브라우저용 단기 토큰이 필요하다. 이는 A05 원본 저장과 별개이며 S3(A06) 계약 보강에서 A10과 함께 정한다. A05는 S2에서 그 용도의 operation을 만들지 않는다.
- 환경 분리: 폴더와 파일의 `appProperties.aibw_env`에 환경을 적고, 기록된 폴더의 값이 현재 `APP_ENV`와 다르면 쓰지 않는다(409 `A05_DRIVE_ACCOUNT_MISMATCH`). 환경마다 OAuth client와 연결이 따로이므로 서로의 파일은 원래 보이지 않는다.
- 계정 확인: 폴더를 만들 때의 Google 계정(`about.user.permissionId`와 표시용 이메일)을 기록한다. 다른 계정으로 다시 연결하면 `folder.state = ACCOUNT_MISMATCH`가 되고 모든 Drive 작업과 요청이 409 `A05_DRIVE_ACCOUNT_MISMATCH`로 멈춘다(원래 계정으로 다시 연결하면 풀림). 다른 계정으로 원본을 옮기는 기능은 이 단계에 없다.

### 14.2 폴더와 파일 배치

```text
<root>/                                  앱이 만든 최상위 폴더 (이름만 사용자 지정)
  posts/
    <post_uuid>/
      document.json                      원본. 글마다 하나, 같은 파일 ID의 내용을 갱신 (AUD-08)
      versions/
        <revision>.json                  보존 버전(IMPORTANT·PUBLISHED). 만든 뒤 내용을 바꾸지 않음
  assets/
    <asset_uuid>/…                       A06 (S3)
```

- 모든 폴더·파일은 DB에 적은 **Drive 파일 ID**로 찾는다. 이름·경로·제목으로 찾지 않는다. 제목을 바꿔도 파일 ID와 파일 개수는 그대로다(A05-R01, R03).
- 사람이 Drive에서 알아볼 수 있게 글 폴더와 `document.json`의 `description`에 제목을 적는다(동기화 때 갱신, 실패해도 동기화 결과에 영향 없음).
- `appProperties`(앱 전용 메타, 값은 문자열): `aibw_kind`(`root`·`posts`·`assets`·`post_folder`·`versions`·`post_original`·`post_version`), `aibw_env`, `aibw_post_id`, `aibw_revision`, `aibw_content_hash`, `aibw_file_sha256`, 버전 파일에는 `aibw_labels`(쉼표 구분). 응답을 잃은 자기 쓰기를 내려받지 않고 가려내는 데 쓴다(14.5).
- A05 테이블(이름은 제안): `DriveRoot`(소유자마다 하나: 계정, 최상위·`posts`·`assets` 폴더 ID, 이름, 상태, 마지막 확인 시각), `DrivePostFile`(글마다 하나: 글 폴더·`versions` 폴더·원본 파일 ID, `file_sha256`, `head_revision_id`, `remote_modified_at`, `synced_revision`, `content_hash`, `verified_at`, `sync_state`, `pending_revision`, `last_job_id`, `last_error_code`), `DriveVersion`(`(post_id, revision)` unique: 파일 ID, `file_sha256`, `content_hash`, `labels`, `note`, `title`, `size_bytes`, `created_at`), `DriveJobIntent`(작업의 `idempotency_key`별 추가 입력: label, note, `base_revision`, `preserve_current`). 글은 UUID 열로 가리킨다(13.10).

### 14.3 원본 파일 형식과 hash 이름 (AUD-P1-05)

- 파일 내용은 `PostOriginal`이다: `format`(`aibw.post-original`), `format_version`(1), `post_id`, `revision`, `content_hash`, `converter_version`, `saved_at`, `document`(Document 그대로), `meta`(제목·slug·분류 이름과 상위 분류·태그 이름·표시·생성/수정 시각), `app`(환경, 앱 버전). `meta`만으로 DB 없이 글 기록을 되살릴 수 있다(13.4의 재구축).
- **조립은 A03**이 한다(`build_original`). 본문과 메타를 모두 가진 모듈이기 때문이다. 바이트는 UTF-8 JSON, 키 정렬, 공백 없음(`json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))`)이고 업로드 시각 같은 변하는 값을 넣지 않으므로 같은 revision은 재시도해도 같은 바이트다. A05는 바이트를 그대로 올리고, 내려받은 파일을 읽을 때만 스키마로 검증한다.
- hash 이름은 둘이다.

| 이름 | 뜻 | 쓰는 곳 |
|---|---|---|
| `content_hash` | 정규화 Document의 canonical JSON SHA-256(13.3). 본문이 같으면 메타가 달라도 같다 | `Post`, `DraftAck`, `DocumentSnapshot`, `Version`, `VersionDocument`, `PostOriginal`, `JobRequest.content_hash`, `reconcile_verified` |
| `file_sha256` | 파일 바이트의 SHA-256. 메타가 바뀌면 달라진다 | A05 내부 대응 기록, `ExternalRef`, 업로드 검증, `appProperties` |

  "검증된 동일 버전만 정리"는 두 단계로 지킨다: A05가 올린 파일의 `file_sha256`을 Drive에서 다시 확인하고, A03은 `reconcile_verified`에서 `(revision, content_hash)`가 자기 snapshot과 같은지 확인한다.
- `format_version`은 호환되지 않는 변경에만 올리며, 읽는 쪽은 모르는 값이면 `A05_ORIGINAL_INVALID`로 거부한다(덮어쓰지 않음).

### 14.4 어댑터 (`apps/drive/adapters/`)

```python
@dataclass(frozen=True)
class RemoteFile:
    id: str
    name: str
    mime_type: str
    parents: tuple[str, ...]
    trashed: bool
    size: int | None
    sha256: str | None                 # Drive가 준 sha256Checksum (없으면 None)
    md5: str | None
    head_revision_id: str | None
    modified_time: datetime
    app_properties: Mapping[str, str]
    web_view_link: str | None

@dataclass(frozen=True)
class RemoteRevision:
    id: str
    modified_time: datetime
    size: int | None

@dataclass(frozen=True)
class DriveAccount:
    permission_id: str
    email: str

class DriveAdapter(Protocol):          # 소유자 한 명에 묶인 객체. 토큰은 어댑터가 A10 get_access_token으로 얻는다
    def about(self) -> DriveAccount: ...
    def generate_ids(self, count: int) -> tuple[str, ...]: ...
    def create_folder(self, *, file_id: str, name: str, parent_id: str | None, app_properties: Mapping[str, str]) -> RemoteFile: ...
    def create_file(self, *, file_id: str, name: str, parent_id: str, content: bytes, mime_type: str,
                    app_properties: Mapping[str, str], description: str | None = None) -> RemoteFile: ...
    def update_file(self, file_id: str, *, content: bytes | None = None, mime_type: str | None = None, name: str | None = None,
                    app_properties: Mapping[str, str] | None = None, description: str | None = None) -> RemoteFile: ...
    def get_file(self, file_id: str) -> RemoteFile: ...
    def download(self, file_id: str, *, revision_id: str | None = None, max_bytes: int = 8 * 1024 * 1024) -> bytes: ...
    def list_children(self, parent_id: str, *, page_token: str | None = None, page_size: int = 100) -> tuple[list[RemoteFile], str | None]: ...
    def list_revisions(self, file_id: str, *, page_token: str | None = None) -> tuple[list[RemoteRevision], str | None]: ...
    def trash_file(self, file_id: str) -> None: ...

def get_adapter(owner_id: UUID) -> DriveAdapter: ...   # AIBW_EXTERNAL_MODE에 따라 google_drive 또는 fake_drive
```

어댑터 예외(서비스 계층이 오류 코드로 바꾼다, 14.9): `DriveNotFound`, `DriveAuthError`, `DrivePermissionError(reason)`, `DriveRateLimited(retry_after_seconds)`, `DriveQuotaExceeded`, `DriveConflict`(그 ID의 파일이 이미 있음), `DriveUnavailable`(5xx·네트워크), `DriveTimeout`.

- `google_drive.py`(실제): 표준 라이브러리 `urllib`로 Drive API v3 REST를 부른다(새 의존성 없음). `about` = `GET /drive/v3/about?fields=user(permissionId,emailAddress)`, `generate_ids` = `GET /drive/v3/files/generateIds`, 폴더 생성 = `POST /drive/v3/files`(`mimeType=application/vnd.google-apps.folder`), 파일 생성 = `POST /upload/drive/v3/files?uploadType=multipart`, 내용 갱신 = `PATCH /upload/drive/v3/files/{id}?uploadType=multipart`, 메타 갱신·휴지통 = `PATCH /drive/v3/files/{id}`, 조회 = `GET /drive/v3/files/{id}?fields=id,name,mimeType,parents,trashed,size,sha256Checksum,md5Checksum,headRevisionId,modifiedTime,appProperties,webViewLink`, 내려받기 = `GET /drive/v3/files/{id}?alt=media`(리비전은 `/revisions/{rid}?alt=media`), 목록 = `GET /drive/v3/files?q='<id>' in parents and trashed=false`, 리비전 목록 = `GET /drive/v3/files/{id}/revisions`. 기준 주소는 `https://www.googleapis.com`이다. 연결 5초·응답 30초 시간 제한, 요청 하나에 재시도 없음(재시도는 A09가 한다). 토큰·응답 원문을 로그에 쓰지 않는다. 생성은 미리 받은 ID를 넣어 보내므로 응답을 잃고 다시 보내면 `DriveConflict`가 되어 중복 파일이 생기지 않는다.
- `fake_drive.py`(TEST 전용, 7절 규칙): `settings.AIBW_DATA_DIR / "fake_drive" / <owner_id> /` 아래에 `files/<id>.json`(메타)과 `blobs/<id>/<revision_id>`(내용)를 둔다. 같은 Protocol과 같은 계약 시험을 통과한다(ID 예약·중복 생성 거부, 리비전 증가, sha256, 휴지통). API 프로세스와 worker가 같은 볼륨을 보므로 파일로 상태를 나눈다. 시험 조작 함수: `inject_fault(owner_id, op, error, times=1)`(`error`는 `TIMEOUT`·`AUTH`·`RATE_LIMIT`·`PERMISSION`·`NOT_FOUND`·`UNAVAILABLE`·`LOST_RESPONSE`, `LOST_RESPONSE`는 반영한 뒤 `DriveUnavailable`을 낸다), `external_edit(owner_id, file_id, content)`, `external_trash(owner_id, file_id)`, `external_delete(owner_id, file_id)`. 조작 내용은 `faults.json`에 둔다.

### 14.5 작업과 실행기 (C09-JOB 사용)

A05는 `DriveConfig.ready()`에서 세 종류를 등록한다(`apps/drive/handlers.py`). 모두 `concurrency_key = "post:<post_id>:drive"`, `max_attempts = 5`.

| 종류 | 실행기 / 검증 함수 | `client_requestable` | `supersede_pending` | 접수 지점 |
|---|---|---|---|---|
| `DRIVE_SYNC` | `handle_drive_sync` / `validate_drive_sync` | True | True | A03 `enqueue_due_syncs`(13.5), `POST /jobs` |
| `VERSION_PRESERVE` | `handle_version_preserve` / `validate_version_preserve` | False | False | `POST /posts/{id}/versions`, `request_preserve_version`(14.9) |
| `VERSION_RESTORE` | `handle_version_restore` / `validate_version_restore` | False | False | `POST /posts/{id}/versions/{revision}/restore` |

검증 함수(접수 트랜잭션 안, 외부 호출 없음)는 공통으로 글 소유(`authorized_post`), 연결 상태(`CONNECTED`가 아니면 A10 코드 409), 계정·폴더 상태(`A05_DRIVE_ACCOUNT_MISMATCH`)를 본다. `validate_drive_sync`는 `prepare_sync`를 부르고 `pending_revision`·`sync_state=SYNCING`을 적는다. `JobRequestData`에 없는 입력(label, note, `base_revision`, `preserve_current`)은 HTTP view가 접수 전에 `DriveJobIntent`에 `idempotency_key`로 적고 실행기가 읽는다.

`DRIVE_SYNC` 단계(체크포인트 이름):

1. `load_snapshot`: `build_original(post, revision)`. None이면 이미 검증된 revision이거나 글이 없어진 것이므로 `Done({"skipped": "ALREADY_SYNCED"})`.
2. `ensure_folders`: 최상위·`posts`·글 폴더가 대응 기록에 없으면 ID를 예약해 만든다. 기록된 최상위 폴더가 없어졌으면 14.7의 `EXTERNAL_DELETED`(`target=FOLDER`).
3. `check_remote`(원본 파일 ID가 있을 때): `get_file`. 없거나 휴지통이면 `NeedsReview(EXTERNAL_DELETED)`. 지문(`sha256`, 없으면 `head_revision_id`)이 기록과 같으면 통과. 다르면 `appProperties`의 `aibw_revision`·`aibw_file_sha256`이 이번에 올릴 값과 같은지 본다: 같으면 응답을 잃은 자기 쓰기이므로 4를 건너뛰고 5로 간다. 아니면 `NeedsReview(EXTERNAL_MODIFIED)`(14.7).
4. `upload`: 파일이 없으면 `reserve_file_id` 체크포인트에 예약 ID를 적고 `create_file`(`DriveConflict`는 이미 만들어진 것이므로 5로), 있으면 `update_file`(내용 + `appProperties` + `description`).
5. `verify`: `get_file`의 `sha256`이 `OriginalFile.file_sha256`과 같은지 본다. Drive가 sha256을 주지 않으면 내려받아 계산한다. 다르면 `A05_DRIVE_VERIFY_MISMATCH`(재시도 대상, 다시 3부터).
6. `record`: 한 DB 트랜잭션에서 `DrivePostFile`(파일 ID, `file_sha256`, `head_revision_id`, `remote_modified_at`, `synced_revision`, `verified_at`, `sync_state=SYNCED`)을 갱신하고 A03 `reconcile_verified`를 부른다. 그 뒤 `report_connection_result(OK)`. `Done({"post_id", "revision", "file_id", "file_sha256", "created"})`.

- 외부 호출은 DB 트랜잭션 밖에서 한다. 4와 6 사이에 죽으면 다음 실행이 3의 자기 쓰기 판별과 5로 이어 간다(같은 revision은 같은 바이트이므로 판별이 정확하다).
- 오래된 작업이 새 본문을 덮지 못하게 하는 장치: 같은 글의 작업은 접수 순서대로 하나씩만 돌고(concurrency_key), 대기 중인 옛 `DRIVE_SYNC`는 새 접수로 취소되며, `record`는 `synced_revision`을 낮추지 않는다. 기록된 `synced_revision`이 이번 revision보다 높으면 올리지 않고 `Done({"skipped": "NEWER_ALREADY_SYNCED"})`.
- Drive v3 업로드에는 조건부 쓰기(If-Match)가 없어 3과 4 사이의 외부 수정은 잡지 못한다. 이 경우 Drive 자체 리비전에 이전 내용이 남을 수 있으나 보장하지 않는다(알려진 한계).
- 실행기는 실패로 끝내기 전에 `sync_state`와 `last_error_code`를 적는다: 재시도하지 않는 오류이거나 `ctx.attempt`가 `max_attempts`에 이른 재시도 대상 오류면 `FAILED`, `NeedsReview`를 돌려줄 때는 `REVIEW_REQUIRED`.

`VERSION_PRESERVE` 단계: `load_intent` → 이미 `DriveVersion(post, revision)`이 있으면 label·note만 더하고(같은 revision은 사본 하나, `labels`에 함께 표시) 끝 → 바이트 확보(`synced_revision == revision`이면 원본을 내려받아 `file_sha256` 확인, 아니면 `build_original(revision)`; 둘 다 안 되면 `A05_VERSION_NOT_PRESERVABLE`) → `reserve_version_file_id` → `create_version_file`(`versions/<revision>.json`, 원본과 같은 바이트) → `verify_version` → `record`. 접수 조건(`validate_version_preserve`): `revision`이 이미 보존된 버전이거나 글의 현재 revision이어야 한다(아니면 422 `A05_VERSION_NOT_PRESERVABLE`). 현재 revision이 아직 동기화되지 않았으면 `pin_snapshot`으로 고정한다. 내부 접수의 `dedupe_key`는 `VERSION_PRESERVE:<post_id>:<revision>:<label>`.

`VERSION_RESTORE` 단계: `load_intent` → `sync_current`(현재 revision이 미동기화면 위 `DRIVE_SYNC` 절차를 그대로 실행, 확인이 필요하면 `NeedsReview`) → `preserve_current`(`preserve_current=true`일 때 `base_revision`을 IMPORTANT로 보존, note "복원 전 자동 보존") → `download_version`(내려받아 `PostOriginal`·`content_hash` 검증) → `apply`(A03 `apply_external_document(base_revision, origin="VERSION_RESTORE")`. 그 사이 글이 바뀌었으면 `REVISION_CONFLICT`로 FAILED, 아무것도 덮지 않음) → `sync_restored`(새 revision을 같은 절차로 동기화) → `Done({"restored_from", "new_revision"})`. 복원은 본문만 되돌리고 제목·분류·태그는 현재 값을 둔다. 접수 조건: 그 revision의 버전이 있음(없으면 404), 휴지통 아님, `base_revision == 현재 revision`(409). 접수 때 현재 revision이 미동기화면 `pin_snapshot`으로 고정한다.

### 14.6 상태 조회와 재연결 (AUD-P1-18, AUD-P2-06)

`GET /storage/drive/status`는 DB만 읽는다(`probe=true`일 때만 `about`과 최상위 폴더 `get_file`을 한 번 부르고 결과를 `report_connection_result`와 `folder.state`에 반영).

글 단위 `state`(위에서부터 먼저 맞는 것):

| `state` | 조건 | 대응하는 작업 상태 |
|---|---|---|
| `SYNCED` | `synced_revision == 현재 revision`(revision 0인 빈 새 글 포함) | 마지막 Drive 작업 SUCCESS |
| `REVIEW_REQUIRED` | 마지막 Drive 작업이 확인 대기 | REVIEW_REQUIRED |
| `SYNCING` | 접수된 revision(`pending_revision`)이 `synced_revision`보다 높고 마지막 작업이 대기·실행·재시도 중이거나 아직 실행 전 | PENDING, RUNNING, RETRYING |
| `FAILED` | 마지막 Drive 작업이 실패로 끝남 | FAILED |
| `NOT_SYNCED` | 그 밖(60초 대기 중, 연결 없음, 취소됨) | 없음 또는 CANCELLED |

- `sync_state`는 A05가 접수·실행 때 적어 둔 값이고, 글 단위 조회 때 `jobs.interfaces.get_job(last_job_id)`로 실제 작업 상태와 맞춘다(worker 강제 종료나 사용자 취소처럼 실행기가 모르는 전이를 바로잡음. `last_job_id`는 실행기가 시작할 때 적는다). 전체 `counts`의 `syncing`·`failed`·`review_required`는 적어 둔 값의 집계이고, `posts`·`unsynced`·`synced`는 A03 `sync_overview` 값이다(`synced = posts - unsynced`). 화면의 작업 상세·재시도·확인은 `job_id`로 `/jobs/{id}`를 연다.
- 재인증: Drive가 401을 주면 A05는 `report_connection_result(AUTH_FAILED)`를 부르고 그 작업은 `A10_CONNECTION_REAUTH_REQUIRED`로 FAILED가 된다. 이후 `DriveStatus.connection_status = REAUTH_REQUIRED`, `connected = false`이고 예약 동기화는 접수를 멈춘다(임시 저장은 DB에 계속 되고 13.4 규칙으로 글마다 최신 하나가 남는다). 화면은 "Google Drive 연결이 만료되었습니다. 다시 연결해 주세요"와 재연결 버튼(`POST /auth/connections/google_drive/start`, A10)을 보인다. 다시 연결되면(`CONNECTED`) 다음 순회부터 13.5 규칙 (a)·(b)로 미동기화 글이 자동으로 접수된다. 사용자가 실패한 작업을 `/jobs/{id}/retry`로 바로 다시 돌릴 수도 있다.
- OAuth 앱이 Testing 상태면 refresh token이 7일 뒤 만료될 수 있다(AUD-07, 미검증). 위 흐름이 그 경우의 동작이며 게시 상태 결정은 사용자 몫이다.
- 연결 오류(`ERROR`: 네트워크·5xx)는 작업의 자동 재시도로 다루고 다음 성공 때 `CONNECTED`로 돌아온다.

### 14.7 충돌 감지와 사용자 확인 (10.5절에서 넘어온 항목)

감지 기준은 "마지막으로 검증한 원본의 지문과 지금 Drive 파일의 지문이 다른가"다. 지문은 `sha256Checksum`(없으면 `headRevisionId`)이고 `modifiedTime`은 표시용으로만 쓴다(시각 비교로 판정하지 않음).

| 상황 | `review.reason` | 선택지 | 결정의 뜻 |
|---|---|---|---|
| 원본 파일 내용이 밖에서 바뀜 | `EXTERNAL_MODIFIED` | `KEEP_MINE`, `ACCEPT_REMOTE`(원격을 읽을 수 있을 때만), `ABORT` | `KEEP_MINE` = 서비스의 본문으로 덮어씀. `ACCEPT_REMOTE` = 원격 본문을 새 revision으로 받아들임(미동기화 본문은 버림) |
| 원본 파일이 휴지통에 있거나 없어짐 | `EXTERNAL_DELETED`(`target=DOCUMENT`) | `KEEP_MINE`, `ABORT` | `KEEP_MINE` = 새 파일로 다시 만든다(새 파일 ID) |
| 최상위·글 폴더가 없어짐 | `EXTERNAL_DELETED`(`target=FOLDER`) | `KEEP_MINE`, `ABORT` | `KEEP_MINE` = 폴더를 다시 만들고 이 글을 올린다 |
| Drive가 권한 거부(403, 한도 초과 아님) | `PERMISSION_CHANGED` | `RETRY`, `ABORT` | |
| 결과를 알 수 없음(lease 만료 소진) | `OUTCOME_UNKNOWN`(Core) | `RETRY`, `ABORT` | `RETRY`는 `check_remote`부터 다시 |

`review.details`의 키(Drive 작업 공통, 본문·토큰 없음, 없는 값은 null):

| 키 | 값 |
|---|---|
| `target` | `DOCUMENT` 또는 `FOLDER` |
| `post_id`, `local_title` | 글 |
| `local_revision`, `local_content_hash`, `local_saved_at` | 확인을 낼 때 글의 현재 revision |
| `job_revision` | 이 작업이 올리려던 revision |
| `synced_revision`, `synced_content_hash`, `synced_at` | 마지막 검증본 |
| `remote_state` | `MODIFIED`, `TRASHED`, `MISSING`, `UNREADABLE` |
| `remote_file_id`, `remote_label`(파일 이름), `remote_modified_at`, `remote_size_bytes` | 원격 파일 |
| `remote_parseable` | 원격이 유효한 `PostOriginal`인지 |
| `remote_revision`, `remote_content_hash` | 원격 파일 안에 적힌 값(읽을 수 있을 때) |
| `remote_fingerprint` | 확인 시점의 지문(결정 실행 때 다시 비교) |

- 비교 화면은 서비스 쪽 본문을 `GET /posts/{id}/document`, Drive 쪽 본문을 `GET /posts/{id}/drive/remote`(`DriveRemoteDocument`)로 읽는다. 후자는 그때 Drive에서 직접 읽으며 아무것도 바꾸지 않는다.
- 결정 실행(`ctx.resolution`): 다시 `get_file`을 해서 지문이 `remote_fingerprint`와 다르거나 글의 현재 revision이 `local_revision`과 달라졌으면(확인을 기다리는 동안 편집) 결정을 적용하지 않고 새 `details`로 다시 `NeedsReview`를 낸다(사용자가 본 상태와 결정을 묶음).
- `KEEP_MINE`: 이 작업의 revision을 올린다(4단계부터). 글에 더 새 revision이 있으면 뒤따르는 동기화가 올린다.
- `ACCEPT_REMOTE`: 원격을 내려받아 `PostOriginal` 스키마와 A04 `validate_document`로 검증하고 `post_id`가 같은지 본 뒤 A03 `apply_external_document(base_revision=local_revision, origin="ACCEPT_REMOTE")`로 새 revision을 만든다. 대응 기록의 지문을 지금 원격 값으로 바꾸고(받아들인 기준선) `Done({"accepted_remote": true, "new_revision"})`. 새 revision은 예약 동기화가 우리 형식으로 다시 올린다. 원격의 메타(제목 등)는 받아들이지 않는다.
- 확인 대기 중에도 임시 저장은 계속되고, 같은 글의 뒤 작업은 PENDING으로 기다린다(10.4).

### 14.8 버전 (AUD-08)

- 앱의 버전은 `versions/<revision>.json` 파일과 `DriveVersion` 행이다. 자동 저장·동기화는 버전을 만들지 않는다. 만드는 경로는 `POST /posts/{id}/versions`(IMPORTANT)와 `request_preserve_version`(PUBLISHED, 발행 흐름)뿐이다.
- Drive 자체 리비전(`headRevisionId`, 리비전 목록)은 변경 감지의 지문과 `DriveRemoteDocument.drive_revisions` 참고 표시에만 쓴다. 앱 버전이 아니고, 이 API로 복원할 수 없으며, 보존을 요구(`keepForever`)하지도 않는다.
- `GET /posts/{id}/versions`는 DB 기록을 revision 내림차순으로 준다. `GET /posts/{id}/versions/{revision}`은 그 파일을 내려받아 검증한 본문(`VersionDocument`)을 준다(복원 전 미리보기).
- 보존할 수 있는 것은 현재 revision과 이미 보존된 버전뿐이다. 지나간 중간 revision은 대상이 아니다. PUBLISHED 표시를 발행 성공 뒤에 요청하면 그 사이 글이 더 저장·동기화되어 발행 revision의 원본이 남아 있지 않을 수 있다. 발행 흐름이 발행 revision을 고정할 때 snapshot을 함께 고정하거나 먼저 보존을 접수하는 방법은 S4·S5 계약 보강에서 정한다(남긴 항목).
- 중요 표시 해제와 버전 파일 삭제 operation은 이 단계에 없다(보존만 한다).

### 14.9 공개 인터페이스와 오류 대응 (`apps/drive/interfaces.py`, C05-STORE)

```python
def drive_status(owner_id: UUID, post_id: UUID | None = None, *, probe: bool = False) -> DriveStatusView: ...
def request_preserve_version(*, owner_id: UUID, post_id: UUID, revision: int, label: Literal["IMPORTANT", "PUBLISHED"],
                             note: str | None = None, idempotency_key: UUID) -> JobView: ...          # A09 발행 흐름(S4·S5)
def list_versions(owner_id: UUID, post_id: UUID) -> list[VersionView]: ...
def put_verified(*, owner_id: UUID, logical_id: str, content: bytes, expected_sha256: str, mime_type: str,
                 prior_ref: ExternalRef | None = None) -> ExternalRef: ...                              # A06(S3). logical_id 예: "assets/<asset_uuid>/<name>". 올린 뒤 sha256 확인
def get_verified(*, owner_id: UUID, ref: ExternalRef, max_bytes: int) -> bytes: ...                     # 내려받아 file_sha256 확인
def trash_post_files(*, owner_id: UUID, post_id: UUID) -> None: ...                                     # POST_DELETE(S5): 글 폴더를 Drive 휴지통으로
```

A05는 A03의 `OriginalStore`를 구현해 등록한다(`fetch_original`, `check_original`). `ExternalRef`는 A03의 타입을 쓴다. `put_verified`·`get_verified`·`trash_post_files`의 세부(경로 규칙, 삭제 확인)는 S3·S5에서 보강한다.

- **S3/S4 추가(A06·A07이 필요로 하는 A05 보강. 기존 함수의 모양은 바꾸지 않는다):**
  - `put_verified`: `logical_id`는 `assets/<asset_uuid>/<file_name>` 형식만 받는다(`<root>/assets/<asset_uuid>/` 폴더에 그 이름의 파일 하나). `prior_ref`가 있으면 그 파일 ID가 살아 있고 sha256이 같은지 먼저 보고 같으면 올리지 않고 그 ref를 돌려준다. 없으면 파일 ID를 예약해 만들고(응답 유실 시 `DriveConflict`로 판별) sha256을 확인한다. 내용이 5 MiB를 넘으면 어댑터가 Drive resumable 업로드(`uploadType=resumable`)를 쓴다(14.4의 multipart는 5 MiB 이하 전용). 연결·계정·폴더 검사와 오류 대응은 14.5·14.9의 다른 작업과 같다.
  - `def trash_verified(*, owner_id: UUID, ref: ExternalRef) -> None: ...` — 그 파일을 Drive 휴지통으로 보낸다(없으면 성공으로 봄). A06의 자산 영구 삭제가 쓴다(15.6).
  - `request_preserve_version(label="PUBLISHED")`의 호출 시점은 "발행 성공 뒤"가 아니라 **발행 접수 때**이고 호출자는 A07이다(17.6). 그래서 `PUBLISHED` 표시는 "발행이 접수된 revision의 보존본"을 뜻하며 실제 발행 결과는 A07 기록에서 찾는다. 4절·14.8의 관련 문장은 이 뜻으로 읽는다.

Drive 응답과 오류 코드:

| Drive 응답 | 작업 안에서 | HTTP operation에서(`PUT /storage/drive/folder`, 버전 본문, 원격 본문, `probe`) |
|---|---|---|
| 401 | `report_connection_result(AUTH_FAILED)` 뒤 `A10_CONNECTION_REAUTH_REQUIRED`(FAILED) | 409 `A10_CONNECTION_REAUTH_REQUIRED` |
| 403 `rateLimitExceeded`·`userRateLimitExceeded`, 429 | `RATE_LIMITED`(`details.retry_after_seconds`) | 429 `RATE_LIMITED` |
| 403 `storageQuotaExceeded` | `A05_DRIVE_QUOTA_EXCEEDED`(FAILED) | 507 `A05_DRIVE_QUOTA_EXCEEDED` |
| 403 그 밖 | `NeedsReview(PERMISSION_CHANGED)` | 502 `A05_DRIVE_PERMISSION_DENIED` |
| 404(파일·폴더) | `NeedsReview(EXTERNAL_DELETED)` | 버전 본문은 502 `A05_ORIGINAL_MISSING`, 원격 본문은 `state=MISSING`, 폴더는 409 `A05_DRIVE_FOLDER_UNAVAILABLE` |
| 5xx, 네트워크 오류 | `EXTERNAL_SERVICE_ERROR`(재시도) | 502 `EXTERNAL_SERVICE_ERROR` |
| 시간 초과 | `A05_DRIVE_API_TIMEOUT`(재시도. 다음 실행이 결과를 먼저 조회) | 504 `A05_DRIVE_API_TIMEOUT` |
| 내려받은 파일이 `PostOriginal`이 아니거나 hash 불일치 | `A05_ORIGINAL_INVALID`(FAILED) 또는 14.7의 `remote_parseable=false` | 502 `A05_ORIGINAL_INVALID`(원격 본문은 `state=UNREADABLE`) |

### 14.10 미검증 항목 (실계정 필요, STAGING에서 확인)

`drive.file` scope만으로 위 호출이 모두 되는지(폴더 생성, 미리 받은 ID로 생성, `appProperties`, 리비전 목록), 일반 JSON 파일에 `sha256Checksum`이 항상 오는지(없으면 내려받아 검증하는 경로로 동작), 사용자가 Drive 화면에서 폴더를 옮기거나 파일을 휴지통에 넣었을 때의 응답(404인지 `trashed=true`인지), 다른 계정으로 다시 연결했을 때의 응답, Testing 상태 refresh token의 7일 만료, 403 사유 문자열, multipart 업로드 크기 한도(문서 원본은 약 2.5 MiB 이하). 실제 어댑터는 HTTP 모의 단위 시험까지 하고 A05-R05는 "미검증"으로 기록한다.

## 15. A06 자산·참고 자료 계약 (AUD-P2-07, AUD-P2-24, AUD-P2-28 일부, S3 계약 보강, 작성자 제안)

2026-12-12, 계약 v0.6. A06에 관해 이 절이 3·4절의 요약이나 기획서 2절과 다르면 이 절을 따른다. 스키마는 `Asset`·`AssetPage`·`AssetPatch`·`AssetUsage`·`Reference`·`ReferenceWrite`·`ReferencePatch`·`ReferenceLink`·`ReferencePage`다. 폴더는 `backend/apps/assets/`, `frontend/src/modules/a06/`다. 수치는 모두 초기값이며 `settings`에 같은 이름이 있으면 그 값을 쓴다(`getattr(settings, 이름, 기본값)`, 공통 설정 파일은 바꾸지 않는다).

### 15.1 소유 데이터와 의존 방향

모든 행에 `owner`가 있고 다른 사용자의 대상은 404 `NOT_FOUND`다.

| 테이블(이름은 제안) | 내용 |
|---|---|
| `Asset` | `id`, `owner`, `title`, `file_name`, `kind`(IMAGE·FILE), `mime`, `size`, `sha256`(응답의 `hash`), `width`, `height`, `state`, `drive_file_id`·`drive_file_sha256`·`drive_verified_at`(A05 `ExternalRef`), `job_id`, `upload_enqueued_at`, `upload_auto_attempts`, `trashed`, `trashed_at`, 생성·수정 시각. `(owner, sha256)` unique |
| `AssetUsage` | `(asset, post_id)` unique. `first_revision`, `last_revision`, `current`(그 글의 현재 revision이 쓰는가), 갱신 시각. `post_id`는 UUID 열(FK 아님) |
| `Reference` | `id`, `owner`, `type`, `title`, `url`, `url_norm`, `asset`(FK, PROTECT), `drive_file_id`, `source`, `author`, `note`, 검색용 `text_norm`, 생성·수정 시각 |
| `PostReference` | `(post_id, reference)` unique. `linked_at`. `post_id`는 UUID 열 |

의존 방향은 `A06 → A03·A05·A09-Core·A10` 한 방향이다. A03·A05는 A06을 import하지 않는다. 본문 저장 때 A06이 관여해야 하는 일(소유 확인, 사용 기록)은 A03이 정의한 `AssetUsageSink` Protocol을 A06이 `AssetsConfig.ready()`에서 등록해 해결한다(15.5, 13.10의 "S3 추가").

### 15.2 업로드 (`POST /assets`)

처리 순서: 인증·CSRF → `Content-Length`가 `AIBW_ASSET_MAX_BYTES + 64 KiB`를 넘으면 본문을 읽지 않고 413 → `file` 부분을 조각 단위로 읽으며 크기를 세고 SHA-256을 계산해 `<AIBW_DATA_DIR>/assets/tmp/<uuid>.part`에 쓴다(한도를 넘는 순간 중단하고 임시 파일 삭제) → 형식 판정 → 이미지면 크기(px) 판정 → 같은 소유자·같은 `sha256`의 자산이 있으면 임시 파일을 지우고 그 자산을 200으로 돌려준다(휴지통에 있으면 꺼낸다. `title`은 바꾸지 않는다) → 소유자 한도 검사 → 최종 위치로 `os.replace`(같은 볼륨) → 한 트랜잭션에서 `Asset` 행 추가(`state=PENDING`)와, Drive 연결이 `CONNECTED`면 `ASSET_UPLOAD` 접수 → 202 `Asset`.

| 항목 | 값(설정 이름) | 위반 시 |
|---|---|---|
| 파일 하나의 크기 | 1바이트 이상 50 MiB 이하(`AIBW_ASSET_MAX_BYTES`) | 413 `A06_FILE_TOO_LARGE`(`details.limit`, 빈 파일은 422 `VALIDATION_FAILED`) |
| 이미지 파일 크기 | 20 MiB(`AIBW_ASSET_IMAGE_MAX_BYTES`) | 413 `A06_FILE_TOO_LARGE` |
| 이미지 한 변·전체 화소 | 10,000 px·40,000,000 px(`AIBW_ASSET_IMAGE_MAX_SIDE`, `AIBW_ASSET_IMAGE_MAX_PIXELS`) | 422 `A06_IMAGE_TOO_LARGE`(`details.width`, `details.height`) |
| 소유자별 자산 수·합계 크기 | 10,000개·5 GiB(`AIBW_ASSET_MAX_COUNT`, `AIBW_ASSET_QUOTA_BYTES`). 휴지통 포함 | 422 `A06_LIMIT_EXCEEDED`(`details.limit`) |
| 요청 하나의 파일 수 | 1 | 422 `VALIDATION_FAILED` |

형식 허용 목록. 판정은 **파일 앞부분의 바이트와 확장자**로 하고 요청의 `Content-Type`은 쓰지 않는다. 확장자와 바이트가 서로 다른 행을 가리키면 거부한다. 목록 밖은 모두 422 `A06_FILE_TYPE_NOT_ALLOWED`(`details.detected`, `details.extension`)다.

| kind | `mime` | 확장자 | 바이트 검사 |
|---|---|---|---|
| IMAGE | `image/png` | `.png` | `89 50 4E 47 0D 0A 1A 0A`. 크기는 IHDR |
| IMAGE | `image/jpeg` | `.jpg`, `.jpeg` | `FF D8 FF`. 크기는 SOF0~SOF15(DHT·JPG·DAC 제외) 구간 |
| IMAGE | `image/gif` | `.gif` | `GIF87a` 또는 `GIF89a`. 크기는 논리 화면 |
| IMAGE | `image/webp` | `.webp` | `RIFF????WEBP`. 크기는 `VP8 `·`VP8L`·`VP8X` 머리 |
| FILE | `application/pdf` | `.pdf` | `%PDF-` |
| FILE | `application/zip` | `.zip` | `PK 03 04` 또는 `PK 05 06` |
| FILE | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` 등 OOXML 3종 | `.docx`, `.xlsx`, `.pptx` | zip 머리(내부 구조는 열지 않음) |
| FILE | `text/plain`, `text/markdown`, `text/csv`, `application/json` | `.txt`, `.md`, `.csv`, `.json` | 전체가 유효한 UTF-8이고 NUL 바이트 없음. 위 이진 형식의 머리로 시작하지 않음 |

- SVG, HTML, XML, JavaScript, 실행 파일, 그 밖의 형식은 받지 않는다(SVG를 허용하려면 정화 또는 격리 응답이 필요하므로 계약 변경으로 다룬다). 이미지 크기는 표준 라이브러리로 머리만 읽어 구하며 디코딩·재인코딩·썸네일 생성을 하지 않는다(새 의존성 없음). 머리를 해석할 수 없으면 `A06_FILE_TYPE_NOT_ALLOWED`다. **사진의 EXIF(위치 정보 포함)는 지우지 않는다**(남긴 항목).
- `file_name`: 원래 이름에서 경로 부분을 버리고 NFC, 제어 문자 제거, `/`·`\` 제거, 앞뒤 공백·마침표 제거, 200자로 자른 뒤 확장자를 판정된 형식의 대표 확장자로 맞춘다. 비면 `file`이다. `title` 기본값은 확장자를 뺀 `file_name`이다.
- 저장 위치: `<AIBW_DATA_DIR>/assets/blobs/<owner_uuid>/<sha256 앞 2자>/<sha256>`(내용 주소, 확장자 없음, 파일 권한 0600). 경로는 서버가 만든 UUID와 hash로만 조립하고 사용자 입력을 넣지 않는다. API 프로세스와 worker가 같은 볼륨을 본다.
- 내용은 바뀌지 않는다. 바꿀 수 있는 것은 `title`(`PATCH /assets/{id}`)과 휴지통 상태뿐이다.
- 중복 방지: 같은 바이트의 재전송은 hash로 같은 자산이 돌아오므로 별도 키가 필요 없다.

### 15.3 Drive 원본과 `ASSET_UPLOAD`

로컬 파일은 "올리기 전 대기 파일"이자 "화면 표시용 로컬 사본"이다. Drive 사본이 검증되면 Drive가 원본이고 로컬 파일은 잃어도 Drive에서 되찾을 수 있는 사본이다. **로컬 사본은 검증 뒤에도 지우지 않는다**(편집기·미리보기가 매번 Drive를 거치지 않게 하기 위한 작성자 제안. 기획서의 "검증 후 임시 파일 정리"와 다르므로 사용자 확인 대상이다. 정리 정책을 두기로 하면 아래 내려받기의 Drive 경로가 그대로 쓰인다).

- 실행기 등록(`AssetsConfig.ready()`, `apps/assets/handlers.py`): `register_handler("ASSET_UPLOAD", handle_asset_upload, validate=validate_asset_upload, concurrency_key=lambda r: f"asset:{r.asset_id}", client_requestable=False, supersede_pending=False, max_attempts=5)`.
- 접수: `enqueue(JobRequestData(kind="ASSET_UPLOAD", asset_id, idempotency_key=새 UUID), owner_id, origin="internal", dedupe_key="ASSET_UPLOAD:<asset_id>")`. `validate_asset_upload`는 자산 소유, `state != READY`, Drive 연결 `CONNECTED`(아니면 A10 코드)를 보고 `job_id`·`upload_enqueued_at`을 적는다.
- 접수 지점은 둘이다. ① `POST /assets`(연결돼 있을 때 같은 트랜잭션). ② `python manage.py run_asset_scheduler`(30초 간격, 시험용 `--once`)가 부르는 `enqueue_due_uploads()`: Drive가 `CONNECTED`인 소유자의 휴지통이 아닌 자산 중 `state=PENDING`이고 활성 작업이 없는 것, `state=FAILED`이고 `upload_enqueued_at <= now - 10분`이며 `upload_auto_attempts < 3`인 것(이때 1 올림). 재연결 뒤 자동 재개가 이 규칙이다. Compose에 이 명령을 실행하는 서비스가 필요하다(공통 영역 변경, 통합자에게 보고. A03 `run_sync_scheduler`와 같은 컨테이너에서 함께 돌려도 된다).
- 단계: `load_blob`(로컬 파일을 읽어 SHA-256 확인. 없거나 다르면 `A06_BLOB_MISMATCH`로 FAILED) → `upload`(A05 `put_verified(owner_id, logical_id="assets/<asset_uuid>/<file_name>", content, expected_sha256, mime_type, prior_ref=기록된 ref)`. ID 예약·응답 유실 판별·sha256 검증은 A05가 한다) → `record`(`drive_*` 기록, `state=READY`, `upload_auto_attempts=0`) → `Done({"asset_id", "file_id", "file_sha256"})`.
- 오류 대응은 14.9 표의 "작업 안에서" 열과 같다(401 → A05가 `report_connection_result(AUTH_FAILED)` 뒤 `A10_CONNECTION_REAUTH_REQUIRED`, 한도 → `RATE_LIMITED`, 용량 → `A05_DRIVE_QUOTA_EXCEEDED`, 5xx → `EXTERNAL_SERVICE_ERROR`). A05가 권한 거부(`A05_DRIVE_PERMISSION_DENIED`)를 내면 `NeedsReview(PERMISSION_CHANGED, options=(RETRY,))`를 돌려준다. `review.details` 키: `asset_id`, `title`, `size`, `hash`. 실행기는 끝낼 때 `Asset.state`를 맞춘다(FAILED 또는 REVIEW_REQUIRED, 취소되면 PENDING).
- `Asset.state`는 Drive 사본의 상태이고 로컬 사용 가능 여부가 아니다. `PENDING`·`FAILED` 자산도 본문에 넣고 내려받고 발행할 수 있다. 화면은 `READY`가 아닌 자산에 "Drive 보관 전" 표시를 한다.
- A05 보강(14.9의 "S3 추가"): `put_verified`는 5 MiB를 넘는 내용을 Drive resumable 업로드로 올린다. `trash_verified`를 더한다.
- DB를 잃었을 때 Drive의 `assets/` 폴더에서 자산 기록을 되살리는 명령은 이 단계에 없다(DB 백업이 기준, 남긴 항목).

### 15.4 내려받기와 화면 표시 (AUD-P2-24)

`GET /assets/{id}/download`가 유일한 바이트 경로다. 9.1절대로 변환기 HTML의 이미지·첨부 주소는 쿼리 없는 이 경로다.

| 항목 | 값 |
|---|---|
| 형태 | `disposition=attachment`(기본) 또는 `inline`. `inline`은 `kind=IMAGE`일 때만 따르고 그 밖에는 `attachment`로 응답한다(오류 아님). `<img>`는 `Content-Disposition`과 무관하게 그려지므로 본문·미리보기는 기본 형태를 쓴다. `inline`은 새 탭에서 이미지를 볼 때만 쓴다 |
| `Content-Type` | 저장된 `mime`. FILE의 텍스트 형식은 `; charset=utf-8`을 붙인다 |
| `Content-Disposition` | `<형태>; filename="<ASCII 대체 이름>"; filename*=UTF-8''<percent-encoding한 file_name>`. ASCII 대체 이름은 `"`·`\`·제어 문자·비ASCII를 `_`로 바꾼 값 |
| 고정 헤더 | `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Accept-Ranges: none` |
| 캐시 | 내용이 바뀌지 않으므로 `Cache-Control: private, max-age=31536000, immutable`, `ETag: "<hash>"`. `If-None-Match`가 같으면 304. 로그아웃 뒤에도 브라우저 캐시에 남을 수 있다(개인 PC 전용 전제) |
| 상태별 | 모든 `Asset.state`와 휴지통 자산에서 200(이미 본문에 쓰인 글이 깨지지 않게). 영구 삭제 뒤에는 404 |
| 로컬 파일이 없을 때 | `drive_*`가 있으면 A05 `get_verified(ref, max_bytes=AIBW_ASSET_MAX_BYTES)`로 받아 SHA-256을 확인하고 로컬 위치에 다시 쓴 뒤 응답한다. Drive 사본도 없거나 읽지 못하면 503 `A06_ASSET_UNAVAILABLE`(`details.reason`: `NOT_UPLOADED`·`DRIVE_NOT_CONNECTED`·`REAUTH_REQUIRED`·`DRIVE_ERROR`·`HASH_MISMATCH`) |
| 응답 방식 | `FileResponse`로 조각 전송. Range·썸네일·크기 변환은 없다(목록 화면은 `loading="lazy"`와 CSS 크기 제한) |

### 15.5 본문의 자산 참조와 사용 기록 (AUD-P2-07)

- 본문은 `image.attrs.asset_id`·`attachment.attrs.asset_id`로만 자산을 가리킨다(9.1). `image`는 `kind=IMAGE` 자산만, `attachment`는 모든 자산을 쓸 수 있다. 본문 속 자산과 게시글-참고 자료 연결(`/posts/{id}/references`)은 **별개**다. 연결은 보관함의 자료를 글에 묶는 목록이고 본문에 나타나지 않으며 발행되지 않는다.
- 사용 기록의 소유는 A06이다. 갱신은 A03이 revision을 올리는 **같은 트랜잭션**에서 등록된 sink를 부르는 것으로 한다(13.10). sink가 등록되지 않은 환경(S3 전)에서는 A03이 건너뛴다.

```python
# apps/posts/interfaces.py 에 정의(13.10 S3 추가), apps/assets 가 구현·등록
UsageOrigin = Literal["DRAFT", "IMPORT", "DUPLICATE", "VERSION_RESTORE", "ACCEPT_REMOTE", "REBUILD"]

class AssetUsageSink(Protocol):
    def check_assets(self, owner_id: UUID, asset_ids: Sequence[UUID], *, origin: UsageOrigin,
                     node_kinds: Mapping[UUID, frozenset[str]] | None = None) -> None: ...
    def record_usage(self, owner_id: UUID, post_id: UUID, revision: int, asset_ids: Sequence[UUID]) -> None: ...
```

| 호출 지점(A03) | `check_assets` | `record_usage` |
|---|---|---|
| `write_draft`(revision이 오를 때), 가져오기, 복제 | `DRAFT`·`IMPORT`·`DUPLICATE`: 없는 ID·남의 자산·휴지통 자산·`image`에 쓴 FILE 자산이 하나라도 있으면 422 `A06_ASSET_NOT_USABLE`(`details.asset_ids`, `details.reasons`). 사유 값은 `NOT_FOUND`·`TRASHED`·`KIND_MISMATCH`(FILE 자산을 `image` 노드에 씀)다. A03이 `node_kinds`(자산 ID → 그 자산을 가리키는 노드 type 집합: `image`·`attachment`)를 넘긴다 | 새 revision의 `asset_ids` |
| `apply_external_document`(버전 복원, 원격 받아들이기), `restore_from_original` | `VERSION_RESTORE`·`ACCEPT_REMOTE`·`REBUILD`: 남의 자산만 거부한다. 없는(영구 삭제된) 자산은 통과시키고 화면이 깨진 이미지 자리로 보인다. 휴지통 자산은 통과시키며 `record_usage`가 휴지통에서 꺼낸다 | 같음 |
| 메타만 바뀐 revision, 분류·태그 삭제로 오른 revision | 부르지 않음 | 부르지 않음(본문이 같음) |

- `record_usage`: 목록의 자산마다 `(asset, post_id)` 행을 만들거나 `last_revision = revision`, `current = true`로 갱신하고, 그 글의 나머지 행은 `current = false`로 둔다(이력으로 남김). 존재하지 않는 자산 ID는 건너뛴다. 재호출에 안전하다.
- 휴지통에 있는 글의 사용도 `current`로 센다(글을 복원하면 그대로 쓰이므로). 글의 영구 삭제(S5 `POST_DELETE`)는 `release_post_usage`로 그 글의 행을 지운다. 자산 자체는 지우지 않는다(AUD-11: 공유 자료 보호. 쓰는 글이 없어진 자산은 보관함에 남고 사용자가 지운다).
- 보존 버전(IMPORTANT·PUBLISHED)과 이미 GitHub에 올라간 사본은 사용으로 세지 않는다. 옛 버전을 복원했을 때 영구 삭제된 자산은 깨진 자리로 보인다(영구 삭제 확인 화면에 `current=false` 이력이 있으면 그 사실을 알린다).
- 사용 기록이 비어 있는 기존 글을 채우는 명령: `manage.py rebuild_asset_usage [--email <email>]`(A03 `list_post_summaries(include_trashed=True)`와 `post_asset_ids`로 다시 계산. A06 배포 직후와 `rebuild_posts_from_drive` 뒤에 실행).

### 15.6 삭제 규칙과 참고 자료

자산 삭제(자산 영구 삭제를 작업 종류로 둘지에 대한 답: **새 작업 종류를 두지 않는다**. 10.2절의 종류 목록은 그대로다).

| 요청 | 조건 | 결과 |
|---|---|---|
| `DELETE /assets/{id}` | `current=true` 사용 기록도 FILE 참고 자료도 없음 | 휴지통 이동(204, 이미 휴지통이면 그대로 204). 조건에 걸리면 409 `A06_ASSET_IN_USE`(`details.post_ids` 20개까지, `details.post_count`, `details.reference_ids`). 진행 중인 `ASSET_UPLOAD`는 그대로 끝난다 |
| `POST /assets/{id}/restore` | 휴지통 | 꺼냄(200) |
| `DELETE /assets/{id}?permanent=true` | 휴지통에 있음(아니면 409 `A06_ASSET_NOT_TRASHED`), 위 사용 조건 재확인, 활성 `ASSET_UPLOAD` 없음(있으면 409 `A06_ASSET_IN_USE`, `details.reason=UPLOAD_ACTIVE`) | Drive 사본이 있으면 A05 `trash_verified`(Drive 휴지통으로, 404는 성공으로 봄) → 성공한 뒤 한 트랜잭션에서 사용 이력·행 삭제 → 로컬 파일 삭제. Drive 호출이 실패하면 아무것도 지우지 않고 A05·A10 오류를 그대로 돌려준다(다시 요청하면 이어서 진행). GitHub에 이미 올라간 사본은 건드리지 않는다 |

참고 자료:

- `FILE`은 `asset_id`(자기 자산, 휴지통 아님), `URL`은 `url`, `DRIVE_FILE`은 `drive_file_id`가 필요하다(스키마 if/then). 응답은 세 필드를 모두 주고 해당 없는 것은 null이다.
- URL 검증: 앞뒤 공백 제거, 2,000자 이하, scheme은 `http`·`https`만, host 필수, 사용자 정보(`user:pass@`) 금지, 제어 문자·공백 금지. 저장 값은 scheme·host를 소문자로 바꾼 것이고 나머지는 그대로 둔다. 위반은 422 `VALIDATION_FAILED`(`details.fields.url`). **서버는 URL에 접속하지 않는다**(제목 자동 채우기·미리보기·존재 확인 없음). 화면은 링크를 `rel="noopener noreferrer nofollow" target="_blank"`로만 연다.
- `DRIVE_FILE`(S2에서 넘어온 Picker 질문에 대한 답): 이 단계는 **Google Picker를 쓰지 않는다**. Picker는 브라우저에 Drive access token을 내려 주고 Google 스크립트를 불러와야 해서 "토큰은 서버 전용"(C10-AUTH)과 CSP `script-src 'self'`를 함께 깨기 때문이다. 대신 사용자가 Drive 공유 링크나 파일 ID를 붙여 넣으면 화면이 ID를 뽑아(`/file/d/<id>`, `/document|spreadsheets|presentation/d/<id>`, `?id=<id>`, 또는 ID 자체) `drive_file_id`로 보낸다. 서버는 그 파일에 접근하지 않고(`drive.file` scope로는 읽을 수도 없다) `url = https://drive.google.com/open?id=<id>`를 만들어 저장한다. 화면은 "접근 확인 없음, 원본이 지워지면 열리지 않음"을 표시한다. 앱 폴더로 복사하는 기능은 없다. Picker 도입 여부는 사용자 결정 대상이다(보안 예외 2건이 필요).
- 중복: 같은 소유자 안에서 같은 대상(`url_norm`, `asset_id`, `drive_file_id`)은 하나만 둔다. 겹치면 409 `A06_REFERENCE_DUPLICATE`(`details.existing_id`, 화면은 기존 것을 쓰도록 안내).
- 변경(`PATCH /references/{id}`, `ReferencePatch`): `title`·`source`·`author`·`note`, URL 자료의 `url`. `type`과 대상은 바꾸지 못한다.
- 삭제: 연결된 글이 있으면 409 `A06_REFERENCE_IN_USE`(`details.post_count`). 연결을 모두 푼 뒤 지운다. FILE 자료를 지워도 자산은 남는다.
- 연결: `POST /posts/{id}/references`는 글 소유(`authorized_post`, 휴지통이면 409 `A03_POST_TRASHED`)와 자료 소유를 확인한다. 이미 연결돼 있으면 204 그대로. 글마다 200개까지(422 `A06_LIMIT_EXCEEDED`). 연결은 글의 revision·`updated_at`을 바꾸지 않고 Drive 원본에 들어가지 않는다(DB를 잃으면 연결도 잃는다, 알려진 한계). 글의 영구 삭제는 `release_post_usage`가 연결도 함께 지운다.
- 목록: `GET /assets`는 `(created_at desc, id desc)`, `GET /references`는 `(updated_at desc, id desc)`, `GET /posts/{id}/references`는 `(linked_at desc, id desc)`. `limit` 기본 50·최대 100, cursor 규칙은 13.6과 같다(필터가 다른 요청에 쓰면 422). `q`는 13.6의 정규화 부분 문자열 일치(1~100자)다. 소유자별 참고 자료는 10,000개까지다.
- 기획서의 자료 태그는 이 단계에 넣지 않았다(A03 태그는 글 전용이고 `post_count` 뜻이 달라진다. 검색 `q`로 대신한다, 남긴 항목).

### 15.7 공개 인터페이스 (`apps/assets/interfaces.py`, C06-ASSET)

```python
@dataclass(frozen=True)
class AssetView:                 # Asset 스키마와 같은 필드 + owner_id
    ...

@dataclass(frozen=True)
class PublishAsset:
    asset_id: UUID
    kind: Literal["IMAGE", "FILE"]
    mime: str
    size: int
    sha256: str
    publish_name: str            # "<sha256 앞 16자>-<안전한 이름>.<확장자>"

@dataclass(frozen=True)
class ReferenceView:             # Reference 스키마와 같은 필드
    ...

def authorized_asset(owner_id: UUID, asset_id: UUID, *, allow_trashed: bool = False) -> AssetView: ...   # NOT_FOUND / A06_ASSET_NOT_USABLE
def list_assets(owner_id: UUID, asset_ids: Sequence[UUID]) -> list[AssetView]: ...                        # 없는 ID는 빠진다
def read_asset_bytes(owner_id: UUID, asset_id: UUID, *, max_bytes: int) -> bytes: ...                     # 로컬 → Drive 순, SHA-256 확인. A06_ASSET_UNAVAILABLE
def prepare_publish_assets(owner_id: UUID, asset_ids: Sequence[UUID]) -> list[PublishAsset]: ...          # A07. 소유·휴지통 검사, 정렬된 결과
def post_references(owner_id: UUID, post_id: UUID) -> list[ReferenceView]: ...
def release_post_usage(owner_id: UUID, post_id: UUID) -> None: ...                                        # S5 POST_DELETE: 사용 기록·자료 연결 삭제
def enqueue_due_uploads(now: datetime | None = None) -> int: ...
```

- `publish_name`의 "안전한 이름": `file_name`의 확장자를 뺀 부분을 NFKD → ASCII 영문·숫자·`-`만 남김(공백·`_`는 `-`) → 소문자 → 40자 → 비면 `file`. 확장자는 형식의 대표 확장자다. 같은 자산은 어느 글에서 발행해도 같은 이름이 된다(내용 주소라 덮어써도 같은 바이트).
- 발행 가능 기준(`Asset.publishable`): 휴지통이 아니고 `size <= AIBW_PUBLISH_ASSET_MAX_BYTES`(25 MiB). 발행 한 번의 합계·개수 한도는 A07이 본다(17.4).
- 시험 추적: A06-R01(세 유형 등록, URL·Drive 파일에 서버가 접속하지 않음을 어댑터 호출 0회로 확인), A06-R02(보관함·다대다 연결·중복 409·사용 중 삭제 409·연결 해제 뒤 삭제), A06-R03(Drive 미연결에서 올린 자산이 연결 뒤 자동 업로드, 실패·재시도·응답 유실, 로컬 파일 유실 뒤 Drive에서 복구), A06-R04(확장자 위장·SVG·HTML·화소 과대·크기 초과·경로 문자 이름·남의 자산 404·내려받기 헤더), A06-R05(`prepare_publish_assets`의 이름·한도·휴지통 거부).

## 16. A02 편집기 계약 (AUD-P1-11, AUD-P2-10, AUD-P2-12, S4 계약 보강, 작성자 제안)

2026-12-12, 계약 v0.6. A02는 화면 모듈이며 서버 코드와 operation을 갖지 않는다. 폴더는 `frontend/src/modules/a02/`다. 쓰는 operation: A03 `POST /posts`, `GET /posts/{id}`, `PATCH /posts/{id}`, `GET /posts/{id}/document`, `PUT /posts/{id}/draft`, A05 `GET /storage/drive/status?post_id`, `POST /posts/{id}/versions`, A06 `/assets*`, `/posts/{id}/references*`, A07 `GET /publish/status`, A09 `POST /jobs`(DRIVE_SYNC). 변환은 브라우저의 `@aibw/converter`만 쓴다(`POST /convert`는 쓰지 않음). `module-registry.ts`는 바꾸지 않는다.

### 16.1 화면과 문서 열기

- 경로: `a02.new`(`/posts/new`), `a02.editor`(`/posts/:postId/edit`, 우측 패널 등록, 이탈 경고). 새 글 생성 시점은 13.8을 따른다(첫 입력 때 그 방문의 `idempotency_key`로 `POST /posts` → `replace`로 편집 경로 이동).
- 열기: `GET /posts/{id}`와 `GET /posts/{id}/document`(`recheck` 없음) → `validateDocument` → 편집기 적재. `source=VERIFIED_CACHE`면 `verified_at`과 "Drive 재확인" 버튼(`recheck=true`)을 보이고, `REMOTE_CHANGED`면 Drive 동기화 확인으로 안내한다(A02-R06).
- 읽기 전용으로 여는 경우: 검증 실패 문서(9.1, 자동 저장 금지), 휴지통 글, 다른 탭이 편집 잠금을 가진 글(16.5). 503 `A03_DOCUMENT_UNAVAILABLE`은 `details.reason`별 안내와 다시 시도를 보인다.
- 제목은 본문과 별개 입력이다. 변경 1초 뒤 `PATCH /posts/{id}`(`base_revision`)로 보내며 16.4의 같은 대기열을 탄다.
- 우측 패널 payload: 목차(제목 노드 목록, 눌러 이동), 연결 자료(A06 목록·연결·해제), 저장 정보(revision, 저장 시각, 읽은 출처, Drive 상태), 발행 정보(A07 `PublishStatus`, 발행 화면 `/publish/github?post_id=<id>`로 이동), 이 글로 할 수 있는 일(중요 버전 지정, Markdown 원문·내보내기, 글 상세). 발행 미리보기·승인 화면과 서버는 A07 소유다(17.4).

### 16.2 기능별 구현 경로와 패키지 (AUD-P2-12)

Tiptap 유료 플랫폼 기능(변환 API·공동 편집·AI·Pro 확장)과 Tiptap Markdown 확장은 쓰지 않는다. Markdown은 A04 변환기만 다룬다. 버전은 2026-12-12 npm 조회 기준 major이며 설치할 때 정확한 버전으로 고정한다(패키지 이름이 그 major에서 다르면 같은 기능의 공식 무료 패키지로 바꾸고 보고).

| 기능(9.1 노드·서식) | 구현 경로 | 패키지 |
|---|---|---|
| 문단·제목·목록·인용·코드 서식·구분선·줄바꿈·굵게·기울임·취소선·실행 취소 | 공식 무료 확장 | `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit` 3.x |
| 링크, 밑줄 | 공식(StarterKit 3.x에 포함). 링크는 `openOnClick: false`, `autolink: true`, 허용 형식은 9.1의 네 가지만 | 위와 같음 |
| 작업 목록 | 공식 | `@tiptap/extension-list` 3.x |
| 표 | 공식. `resizable: false`, 병합·분할·머리글 전환 명령 숨김, 열 정렬은 직접 만든 `align` 속성 | `@tiptap/extension-table` 3.x |
| 코드 블록 | 공식 + 강조 표시 | `@tiptap/extension-code-block-lowlight` 3.x, `lowlight` 3.x |
| 이미지 | 직접 구현(속성 `asset_id`·`src`·`alt`·`title`, 블록) | `@tiptap/core` |
| 첨부, 강조 설명(callout), Mermaid, 수식(인라인·블록), `unsupportedBlock` | 직접 구현(React node view). `unsupportedBlock`은 읽기 전용 원문 표시 | `@tiptap/core`, `katex` 0.19.x, `mermaid` 12.x |
| 슬래시 메뉴 | 직접 구현 | `@tiptap/suggestion` 3.x |
| 자리 표시 글 | 공식 | `@tiptap/extensions` 3.x |
| Markdown 원문 모드 | 직접 구현(`<textarea>`, 고정폭 글꼴. 편집기 라이브러리 추가 없음) | 없음 |

- 카탈로그 밖 확장(글자 색, 형광펜, 위·아래 첨자, 글자 정렬, 표 병합, 유튜브 등)은 켜지 않는다. Tiptap의 `injectCSS`는 끄고 스타일은 모듈 CSS 파일로 둔다(CSP).
- 편집기 JSON ↔ `Document`: 저장 직전 `{schema_version: 1, doc: editor.getJSON(), asset_ids}`를 `convert({source: "JSON", target: "JSON"})`로 정규화한다. 이 호출의 `output_hash`가 서버 `content_hash`와 같은 값이다(13.3). 카탈로그에 없는 속성(예: `colwidth`)은 확장 설정에서 만들지 않게 하고, 정규화가 `ConverterError`를 내면 저장하지 않고 오류를 보인다(문서는 복구 버퍼에 남는다).
- 붙여넣기는 편집기 schema가 거른 결과만 들어간다. `data:` 이미지는 자산으로 올린 뒤 넣고, 올리지 못하면 넣지 않는다.

### 16.3 모드와 전환 규칙 (AUD-P1-11)

모드는 `RICH`(Tiptap), `MARKDOWN`(원문), `PREVIEW`(읽기 전용)다. 문서의 기준 형식은 항상 `Document` JSON이고 서버에는 JSON만 보낸다.

| 전환 | 규칙 |
|---|---|
| RICH → MARKDOWN | `convert(JSON → MARKDOWN, DEFAULT)`. WARNING이 없고 `fromMarkdown(결과)`의 hash가 현재 `content_hash`와 같으면 바로 전환. WARNING이 있거나 왕복 hash가 다르면 손실 안내(경고 목록, 영향 위치)를 보이고 사용자가 "전환"을 고르면 진행, "취소"면 RICH에 머문다. 전환만으로는 문서가 바뀌지 않는다 |
| MARKDOWN 편집 중 | 16.4와 같은 주기로 `convert(MARKDOWN → JSON)`. 결과에 WARNING·BLOCKING이 없으면(INFO만) **자동 적용**: 그 Document가 현재 문서가 되고 평소대로 임시 저장된다. WARNING이 있으면 적용하지 않고 상태를 "Markdown 변경 미적용(확인 필요)"로 바꾼다. 이때도 원문은 복구 버퍼에 기록되고 이탈 경고가 켜진다 |
| 미적용 변경의 적용 | 사용자가 "적용"을 누르면 경고 목록을 보이고, 승인하면 그 `source_hash`의 변환 결과를 적용한다(원문이 바뀌었으면 다시 변환·다시 확인, 4절). "되돌리기"는 원문을 마지막 적용 문서의 Markdown으로 되돌린다 |
| 손실 전환 뒤 첫 편집 전 | RICH → MARKDOWN을 손실 안내 뒤 승인했더라도 원문을 고치기 전에는 자동 적용하지 않는다. 고치지 않고 RICH로 돌아오면 문서는 그대로다. 첫 편집부터는 위 규칙대로 적용되며 이때 승인한 손실이 문서에 반영된다 |
| MARKDOWN → RICH·PREVIEW | 미적용 변경이 있으면 위 "적용" 절차를 먼저 거친다. 취소하면 MARKDOWN에 머문다 |
| RICH ↔ PREVIEW | 제약 없음. PREVIEW는 현재 문서(미적용 Markdown이 있으면 그 원문의 `MARKDOWN → HTML`)를 그린다 |

- 표현할 수 없는 블록의 처리(AUD-P1-11의 결정 항목): 9.3대로 첨부·강조 설명·수식·Mermaid는 Markdown 표현이 있어 손실이 없고, 밑줄·제목 안 줄바꿈·표 칸의 여러 문단만 WARNING이다. BLOCKING은 `DEFAULT`에 없다. `unsupportedBlock`은 원문 그대로 오간다.
- Markdown에서 적용하면 편집기 실행 취소 이력은 그 시점에서 끊긴다(안내 문구).
- 저장 상태 표시는 "적용 전 Markdown 변경"을 "변경됨"보다 우선해 보이며 "임시 저장 완료"로 보이지 않게 한다.

### 16.4 자동 저장과 수동 저장

| 항목 | 값 |
|---|---|
| 임시 저장 | 마지막 변경 2초 뒤, 계속 입력해도 첫 미저장 변경부터 10초 안에 한 번 `PUT /posts/{id}/draft`(`base_revision`, `document`, `idempotency_key`) |
| 생략 | 정규화 hash가 마지막으로 확인된 `content_hash`와 같으면 보내지 않는다 |
| 직렬화 | 글 하나에 요청은 한 번에 하나(본문·제목 공통 대기열). 다음 요청의 `base_revision`은 직전 응답의 `revision`. 응답으로 편집 내용을 바꾸지 않는다(13.3) |
| 중복 방지 키 | 보낼 내용이 정해질 때 새 UUID. 같은 내용의 재전송은 같은 키, 내용이 바뀌면 새 키 |
| 성공 | `base_revision`·`content_hash` 갱신, 그 hash의 복구 버퍼 기록 삭제, 상태 "임시 저장 완료" |
| 네트워크 오류·5xx·429 | 상태 "저장 실패, 다시 시도 중". 5·15·30·60초(이후 60초) 간격과 `online` 이벤트에 재시도(429는 `Retry-After` 우선). 내용은 메모리와 복구 버퍼에 남는다 |
| 409 `REVISION_CONFLICT` | `details.current_content_hash`가 내 hash와 같으면 `current_revision`을 받아들이고 계속. 다르면 자동 저장을 멈추고 16.6의 충돌 화면 |
| 409 `A03_POST_TRASHED` | 읽기 전용으로 바꾸고 안내. 422 `A04_DOCUMENT_INVALID`·`A06_ASSET_NOT_USABLE`, 413 `A04_INPUT_TOO_LARGE`는 자동 저장을 멈추고 위치·사유를 보인다(재시도하지 않음) |
| 401 | A01의 세션 만료 흐름(이탈 경고 포함). 복구 버퍼가 남아 다시 로그인하면 16.5로 복구 |
| 수동 저장(Ctrl/Cmd+S, "지금 저장") | 임시 저장을 즉시 보내고, ACK 뒤 Drive가 연결돼 있으면 `POST /jobs`(`DRIVE_SYNC`, `post_id`, `revision`, `content_hash`). 연결이 없으면 임시 저장까지만 하고 그 사실을 표시 |
| Drive 상태 표시 | `Post.synced_revision`과 `GET /storage/drive/status?post_id`. 미동기화인 동안 10초(탭이 숨겨지면 60초) 간격 조회. 60초 주기 동기화는 서버가 건다(13.5). 화면 타이머로 동기화를 걸지 않는다 |
| 상태 문구 | 변경됨 → 저장 중 → 임시 저장 완료 → Drive 동기화 중 → 원본 저장 완료. 실패·확인 필요는 실제 상태와 다음 행동을 적는다. GitHub 발행 상태는 따로 표시한다 |

- 이탈 경고(`NavigationGuard`, A01-C04): `dirty`는 미저장 변경·미적용 Markdown·진행 중 요청 중 하나라도 있으면 true. `saveDraft()`는 (MARKDOWN 모드면 자동 적용을 시도하고) 임시 저장 ACK를 받은 뒤 `{ok: true, revision}`으로 끝난다. 확인이 필요한 미적용 Markdown이 있거나 저장이 실패하면 `{ok: false}`다. `discard()`는 동기 함수이며 메모리의 변경을 버리고 복구 버퍼 삭제를 시작한다(삭제가 끝나기 전에 탭이 닫히면 다음에 복구 제안이 한 번 더 나온다. 잃는 쪽이 아니라 묻는 쪽으로 실패한다).
- 중요 버전 지정은 임시 저장이 끝난 현재 revision에만 한다(`POST /posts/{id}/versions`). "보존하지 않은 중간 상태는 복원할 수 없다"는 안내를 함께 보인다.
- Markdown 내보내기: `convert(JSON → MARKDOWN, DEFAULT)` 결과를 `<slug>.md` 파일로 내려받는다(`asset://` 주소가 그대로 남는다는 안내).

### 16.5 복구 버퍼와 여러 탭 (AUD-P2-10)

- 저장소: IndexedDB 데이터베이스 `aibw-recovery-<env>`(버전 1), object store `drafts`, 키 `[user_id, post_key]`. `post_key`는 글 UUID, 아직 만들어지지 않은 새 글은 `new:<POST /posts에 쓸 idempotency_key>`다. LocalStorage에는 본문을 두지 않는다(4절).
- 기록 필드: `schema`(1), `env`, `user_id`, `post_key`, `tab_id`, `base_revision`, `base_content_hash`, `mode`(RICH·MARKDOWN), `document`(Document), `content_hash`, `markdown`(미적용 원문 또는 null), `title`(미저장 제목 또는 null), `converter_version`, `updated_at`.
- 기록 시점: 변경 0.5초 뒤, `visibilitychange`(hidden)·`pagehide` 때 즉시. 서버 ACK의 `content_hash`가 기록의 것과 같고 미적용 원문이 없으면 그 기록만 지운다(그 사이 더 쓴 내용의 기록은 hash가 달라 남는다).
- 보존: 30일이 지난 기록과 사용자별 50개를 넘는 오래된 기록은 앱 시작 때 지운다. IndexedDB를 쓸 수 없으면(사생활 보호 모드 등) 버퍼 없이 동작하고 그 사실을 한 번 알린다. 브라우저 저장소 삭제·디스크 장애까지 보장하지 않는다.
- 열 때의 복구 규칙(서버 문서 S를 받은 뒤 같은 키의 기록 R이 있을 때):

| 조건 | 처리 |
|---|---|
| `R.content_hash == S.content_hash`이고 미적용 원문 없음 | 조용히 삭제 |
| `R.base_revision == S.revision` | "저장되지 않은 변경이 있습니다"(기록 시각 표시) → 복구(편집기에 적재하고 미저장 상태로 둠, 기준은 S.revision) 또는 버리기 |
| `R.base_revision != S.revision`(그 사이 서버본이 바뀜) | 자동 복구하지 않고 16.6의 비교 화면으로 보낸다 |
| 새 글 기록(`new:`) | `/posts/new`에서 "저장되지 않은 새 글" 복구 제안. 복구하면 같은 `idempotency_key`로 `POST /posts`를 다시 보낸다 |

- 여러 탭(사용자 결정 대상, 작성자 제안: **한 글은 한 탭에서만 편집**): 편집기는 Web Locks `navigator.locks.request("aibw:<env>:edit:<user_id>:<post_id>", {ifAvailable: true})`로 잠금을 얻은 탭만 편집한다. 얻지 못한 탭은 읽기 전용으로 열고 "다른 탭에서 편집 중"과 "이 탭에서 편집" 버튼을 보인다. 버튼은 `BroadcastChannel("aibw:<env>:edit")`로 넘겨 달라고 알리고, 상대 탭은 임시 저장을 마친 뒤 잠금을 놓고 읽기 전용이 된다(3초 안에 응답이 없으면 `steal: true`). Web Locks가 없는 브라우저에서는 잠금 없이 동작하고 서버의 `base_revision` 409가 마지막 방어선이다. 다른 기기·다른 브라우저 사이도 409로만 막는다.
- 로그아웃: A01이 이탈 경고를 먼저 묻는다(저장 후 이동·폐기·취소). 세션 만료로 남은 기록은 `user_id`가 같은 사용자가 다시 로그인했을 때만 복구 대상이 된다. 다른 사용자에게는 보이지 않는다. 기록은 브라우저 프로필에 평문으로 남는다(개인 PC 전용 전제, 화면 설정에 "복구 기록 지우기" 버튼을 둔다).

### 16.6 충돌 화면 (409, 낡은 복구 기록)

- 서버 최신본(`GET /posts/{id}/document`)과 내 본문을 읽기 전용 미리보기로 나란히 보인다(390px에서는 탭 전환). 각각 revision·시각을 표시한다. 자동 병합은 하지 않는다.
- 선택지: ① 서버본 사용(내 변경과 복구 기록 폐기, 확인 한 번 더) ② 내 본문으로 덮어쓰기(`base_revision`을 서버의 현재 값으로 바꿔 저장. 서버본은 새 revision 아래로 덮인다는 안내) ③ 내 본문을 새 글로 저장(`POST /posts` 뒤 임시 저장, 현재 글은 서버본으로 다시 연다). 고르기 전에는 자동 저장을 멈추고 내 본문은 복구 버퍼에 남긴다.

### 16.7 미리보기와 CSP

- 미리보기 HTML은 `convert(JSON → HTML)` 결과만 `innerHTML`로 넣는다(9.4). 그 뒤 DOM을 손본다: `.aibw-math`·`.aibw-math-block`의 `data-latex`를 KaTeX로, `pre.aibw-mermaid`를 Mermaid로, `code.language-*`를 lowlight 결과(요소를 DOM API로 생성, 문자열 삽입 없음)로 바꾼다. 실패하면 원문 글자를 그대로 둔다. 변경 0.3초 뒤 다시 그리고, KaTeX·Mermaid 묶음은 처음 필요할 때 동적 import로 불러온다.
- KaTeX: 9.4의 옵션(`trust: false` 등)에 `output: "htmlAndMathml"`. CSS와 글꼴은 번들의 `katex/dist/katex.min.css`를 같은 origin에서 준다. KaTeX가 만든 요소는 `style` 속성(높이·간격)을 쓴다.
- Mermaid: 9.4의 옵션에 `maxTextSize: 20000`, `maxEdges: 500`. `mermaid.render()`가 돌려준 SVG 문자열을 문서에 마크업으로 넣지 않고 `Blob`(`image/svg+xml`) 주소의 `<img>`로 보인다(스크립트·링크·이벤트가 동작하지 않는 정적 그림). Mermaid는 그리는 동안 글자 크기를 재려고 임시 SVG와 `<style>` 요소를 문서에 넣는다.
- **필요한 CSP 변경(공통 영역, 통합자에게 보고)**: 현재 `frontend/nginx.conf`의 `style-src 'self'`에서는 KaTeX의 `style` 속성과 Mermaid의 `<style>` 요소가 막혀 수식이 어긋나고 도식의 글자 크기가 틀어진다. 9.4절이 이미 요청한 값을 그대로 쓴다: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`. 근거와 남는 위험: `script-src 'self'`는 그대로여서 인라인 스크립트는 계속 막힌다. 스타일 인라인 허용의 위험은 "공격자가 HTML을 넣을 수 있을 때 CSS로 화면을 바꾸거나 값을 빼내는 것"인데, 화면에 넣는 HTML은 변환기 출력뿐이고 변환기는 `style` 속성·`<style>` 요소를 만들지 않는다(9.4). nonce 방식은 정적 nginx 응답과 두 라이브러리가 지원하지 않아 쓰지 못한다.
- 미검증: Mermaid 12.x가 `script-src 'self'`(`unsafe-eval` 없음)에서 모든 도식을 그리는지. nginx CSP 아래의 E2E로 확인하고, 그리지 못하는 도식은 원문 표시로 둔다(`unsafe-eval`은 허용하지 않는다).
- GitHub 보기 호환 경고: 미리보기 옆에 `convert(JSON → MARKDOWN, GITHUB_REPOSITORY_VIEW, asset_paths = 모든 asset_id에 자리 표시 경로)`의 경고 목록을 보인다. 실제 발행 미리보기는 A07 화면이다.
- 외부 이미지(`src`가 http/https)가 있으면 "이미지를 표시하면 그 서버에 접속 기록이 남습니다" 안내를 보인다(9.4).

### 16.7.1 채팅형 편집 화면의 배치 (2026-12-22, 사용자 승인 시안)

- 상단 바: 저장 상태, 글 정보(패널 여닫기), 미리보기/편집으로, 발행, ⋯(Markdown 원문·중요 버전·내보내기·지금 저장·글 상세).
- 본문 열(760px, 화면이 넓으면 최대 1200px): 제목(줄바꿈 없는 여러 줄 입력, Enter는 입력창으로) → 분류·태그(저장된 글에만, 바꾸면 바로 저장) → 번호가 붙은 블록 → 입력창(화면 아래 고정).
- 블록 작업: 가리킨 블록 오른쪽의 수정·삭제·⋯(위로/아래로 옮기기, 이 뒤에 추가). `/수정`·`/삭제`·`/이동`·`/뒤에`와 같은 일을 한다. 고치는 블록은 테두리로, 끼워 넣을 자리는 선으로 표시한다. 삭제·이동 뒤에는 입력창 위에 "되돌리기"가 나온다.
- 입력창 아래 줄: 파일, 소제목, 코드, 수식, 표, 도식. 이미 쓴 글은 지우지 않고 명령만 앞에 붙인다. 나머지 명령은 `/`, 단축키 목록은 "단축키 보기"에 있다.
- 배치는 창이 아니라 편집기의 실제 폭으로 정한다: 1006px 이상은 글자 버튼, 720px 이상은 아이콘 버튼, 그보다 좁으면 휴대폰 배치(블록을 누르면 아래 시트, "넣기" 시트, 상태는 짧은 낱말. 문제가 있을 때만 바 아래에 문장 전체).

### 16.8 이미지·첨부 넣기와 단축키

- 넣는 길: 도구 모음·슬래시 메뉴의 "이미지"·"첨부"(파일 선택), 끌어 놓기, 붙여넣기(이미지 파일), 보관함에서 고르기(`GET /assets?kind=IMAGE`). 파일은 `POST /assets`로 올리고 200·202 응답의 `id`로 `image{asset_id, alt: 제목}` 또는 `attachment{asset_id, name: file_name}` 노드를 넣는다. 올리는 동안은 문서 노드가 아닌 자리 표시(decoration)만 보이고, 실패하면 노드를 넣지 않고 사유(413·422의 `message`)를 알린다. `state`가 `READY`가 아니어도 넣는다(15.3).
- 표시 주소는 `/api/v1/assets/<id>/download`다. 없는 자산(404)은 깨진 자리와 "자산을 찾을 수 없음"으로 보인다.
- 최소 단축키(Mod = Ctrl 또는 Cmd): Mod+S 지금 저장, Mod+Z·Mod+Shift+Z(Mod+Y) 실행 취소·다시 실행, Mod+B·I·U 굵게·기울임·밑줄, Mod+Shift+S 취소선, Mod+E 코드 서식, Mod+K 링크, Mod+Alt+1~6 제목, Mod+Shift+7·8·9 번호·글머리·작업 목록, Mod+Shift+B 인용, Mod+Alt+C 코드 블록, Tab·Shift+Tab 목록 들여쓰기와 표 칸 이동, `/` 슬래시 메뉴, Esc 메뉴 닫기, Mod+Alt+M RICH↔MARKDOWN, Mod+Alt+P 미리보기. Markdown식 입력(`# `, `- `, `> `, ` ``` ` 등)은 Tiptap 기본 입력 규칙을 쓴다.
- 시험 추적: A02-R01(블록별 입력·삭제·실행 취소·붙여넣기 거름·단축키), A02-R02(RICH↔MARKDOWN 왕복 hash 동일, WARNING 전환 승인·취소, 미적용 Markdown이 저장 완료로 보이지 않음, 자동 적용), A02-R03(가짜 타이머 2초·10초, 같은 hash 생략, 한 번에 한 요청, 응답 역전 없음, 409 두 갈래, 자동 버전 사본 요청 없음), A02-R04(복구 표의 네 경우, 버퍼 기록·삭제 시점, 이탈 경고의 `saveDraft`·`discard`, 오프라인 재시도, 두 탭 잠금), A02-R05(없는 자산·거부된 업로드, 미리보기에 스크립트·이벤트 속성 없음, KaTeX·Mermaid 실패 시 원문), A02-R06(캐시로 연 문서의 확인 시각·재확인, 중요 버전 지정).

## 17. A07 GitHub 발행 계약 (AUD-P1-01, AUD-P2-25, AUD-P2-28, S4 계약 보강, 작성자 제안)

2026-12-12, 계약 v0.6. A07에 관해 이 절이 3·4절의 요약과 다르면 이 절을 따른다(예: 발행 실행기는 A09가 준비한 파일을 받는 것이 아니라 A07이 저장해 둔 미리보기를 쓴다). 스키마는 `PublishDestination`·`PublishSettings`·`PublishSettingsWrite`·`Repository`·`RepositoryPage`·`PublishPreviewRequest`·`PublishPreview`·`PublishStatus`·`PublishRefresh`·`PublishSummary`·`PublishEvent`·`PublishEventPage`·`PublishRemoteFile`이다. 폴더는 `backend/apps/publish/`, `frontend/src/modules/a07/`다. 실제 GitHub 계정으로 확인하지 못한 항목은 17.10에 모았다.

### 17.1 소유 데이터와 의존 방향

| 테이블(이름은 제안) | 내용 |
|---|---|
| `PublishDestination` | `id`(UUID, `destination_id`), `owner`(사용자), `gh_owner`, `repo`, `branch`, `posts_dir`, `assets_dir`, `mode`, `profile`, `active`, `private`, `verified_at`, 생성 시각. `(owner, gh_owner, repo, branch, posts_dir, assets_dir)` unique(저장소 이름은 소문자 비교), 사용자마다 `active` 하나 |
| `PublishPreview` | `PublishPreview` 스키마의 필드와 저장된 Markdown 바이트, `expires_at`, 묶인 `job_id` |
| `Publication` | `(post_id, destination)` unique. `path`, `state`, `operation`, `revision`, `published_revision`, `content_hash`, `blob_sha`(마지막으로 쓴 글 파일의 git blob), `commit_sha`, `assets`(`[{asset_id, path, blob_sha}]`), `pr_number`·`pr_branch`·`pr_state`, `remote_state`, `last_checked_at`, `last_job_id`, `version_preserved`, `title`(마지막 발행 때 제목). `post_id`는 UUID 열(FK 아님)이라 글의 영구 삭제 뒤에도 남는다(4절의 tombstone) |
| `PublishEvent` | 이력 한 줄(`PublishEvent` 스키마). 지우지 않는다 |

- 의존 방향은 `A07 → A03·A04·A05·A06·A09-Core·A10`이다. 이 모듈들은 A07을 import하지 않는다. 3절의 "A09가 A04/A06 준비 결과 전달"은 이렇게 바뀐다: 발행 준비(변환·자산 목록)는 A07의 미리보기 operation이 하고, 실행은 A07이 등록한 실행기가 한다. A09-Orchestration(S5)은 영구 삭제 절차에서 A07의 상태를 읽을 뿐이다.
- 발행 화면과 서버의 소유는 모두 A07이다(AUD-P1-01의 소유 질문). A02는 발행 버튼에서 `/publish/github?post_id=<id>`로 보낸다.

### 17.2 발행 대상과 설정 (AUD-P2-28)

- `destination_id`는 `PublishDestination.id`다. `PUT /publish/settings`(`PublishSettingsWrite`)가 만든다. 같은 `(owner, repo, branch, posts_dir, assets_dir)`가 이미 있으면 그 행을 다시 활성으로 하고 `mode`만 바꾼다(id 유지). 아니면 새 행을 활성으로 하고 이전 활성 행은 `active=false`로 남긴다. 대상을 바꿔도 이미 발행한 글의 파일·기록은 옮기거나 지우지 않는다.
- 저장 전 검증(GitHub 호출): 연결 `CONNECTED`(아니면 409 `A10_CONNECTION_NOT_CONNECTED`·`A10_CONNECTION_REAUTH_REQUIRED`) → `get_repository`(없거나 보이지 않으면 422 `A07_REPO_NOT_FOUND`, `permissions.push`가 false면 422 `A07_REPO_NOT_WRITABLE`) → `get_branch`(없으면 422 `A07_BRANCH_NOT_FOUND`). 성공하면 `private`·`verified_at`을 적는다.
- 경로 제약: 스키마 패턴(저장소 이름·branch·폴더: 선행·후행 `/` 금지, `.`·`..` 구간과 점으로 시작하는 구간 금지, 영문·숫자·`._-/`만)에 더해 서버가 본다. ① `assets_dir`는 `posts_dir`와 같거나 그 아래여야 한다(예: `posts`와 `posts/assets`. `posts_dir`가 빈 값이면 제한 없음). A04 `asset_paths`가 `../`와 `/`로 시작하는 경로를 받지 않으므로 글 파일에서 자산까지의 상대 경로가 아래 방향이어야 하기 때문이다. ② 두 폴더가 같으면 안 된다(빈 값끼리는 허용하지 않음: `assets_dir`는 빈 값일 수 없다). 위반은 422 `VALIDATION_FAILED`(`details.fields`).
- 쓰기 범위 제한(12.3의 보완책): A07의 모든 쓰기 호출은 `RepoClient(destination)`(어댑터를 감싼 객체) 하나를 지나며, 이 객체는 자기 대상의 `(gh_owner, repo)`가 아닌 저장소에 대한 호출을 예외로 막는다. 발행은 활성 대상에만, 철회는 기록이 있는 대상에만 한다. 저장소 목록 조회(`list_repositories`)는 읽기 전용이다. `force` 갱신을 보내는 코드 경로는 없다.
- 대상을 바꾼 뒤 옛 글을 다시 발행하면 **활성 대상에 새로 발행**된다(새 `Publication`). 옛 대상의 발행물은 그대로 남고 `PublishStatus.other_destination_ids`와 미리보기의 `A07_OTHER_DESTINATION` 안내로 알린다. 옛 발행물은 `destination_id`를 지정한 `GITHUB_UNPUBLISH`로만 지운다.
- `GET /publish/repositories`: `list_repositories`의 한 쪽(50개)을 그대로 준다. cursor는 다음 쪽 번호다.

### 17.3 경로와 front matter

- 글 파일 경로: `<posts_dir>/<slug>.md`(`posts_dir`가 비면 `<slug>.md`). 그 글을 그 대상에 **처음 발행할 때 정하고 `Publication.path`에 고정**한다. 이후 제목·slug를 바꿔도 같은 경로를 갱신한다(AUD-08). 경로를 바꾸려면 철회 뒤 다시 발행한다.
- 자산 경로: `<assets_dir>/<PublishAsset.publish_name>`(15.7). 내용 주소 이름이라 여러 글이 같은 파일을 함께 쓴다. Markdown 안의 주소는 글 파일 위치 기준 상대 경로이며 A07이 `asset_paths[asset_id]`로 넘긴다(예: 글 `posts/a.md`, 자산 `posts/assets/1a2b-x.png` → `assets/1a2b-x.png`).
- `file_url`: `https://github.com/<owner>/<repo>/blob/<branch>/<구간별 percent-encoding한 path>`.
- 파일 내용: front matter + 빈 줄 + A04 `convert({source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", document, asset_paths})`의 `content`. UTF-8, LF, 끝 개행 하나. front matter는 아래 키를 이 순서로, 값은 JSON 문자열 표기(큰따옴표, `json.dumps(ensure_ascii=False)`)로 쓴다. 발행 시각처럼 요청마다 달라지는 값은 넣지 않는다(같은 revision·같은 대상이면 같은 바이트).

```yaml
---
title: "글 제목"            # 비어 있으면 "제목 없음"
slug: "geul-jemok"
post_id: "<uuid>"
revision: 12
category: "대분류/소분류"   # 분류가 없으면 줄 자체를 생략
tags: ["태그1", "태그2"]    # 정규화 이름 오름차순, 없으면 []
created_at: "2026-12-01T03:00:00Z"
updated_at: "2026-12-12T01:23:45Z"
---
```

- 값의 원천은 A03 `read_post_meta`(13.10의 "S4 추가")다. 미리보기는 현재 revision에만 만들므로 현재 메타가 곧 그 revision의 메타다.

### 17.4 발행 미리보기와 승인 hash (AUD-P1-01)

`POST /publish/previews`(`PublishPreviewRequest`)가 발행 전 단계 전체를 맡는다. 처리 순서: 활성 대상 확인(없으면 409 `A07_NOT_CONFIGURED`) → `authorized_post(allow_trashed=False)`(휴지통 글은 발행할 수 없다, 409 `A03_POST_TRASHED`) → `revision == Post.revision`이고 1 이상(아니면 409 `REVISION_CONFLICT`. Drive 동기화 여부는 보지 않는다) → `read_document` → 경로 결정 → `prepare_publish_assets(문서의 asset_ids 전부)` → A04 변환 → 파일 목록과 hash 계산 → GitHub에서 branch head와 각 경로의 현재 blob 조회 → issue 판정 → `PublishPreview` 저장(Markdown 바이트 포함) → 201.

- 본문에 쓰인 자산은 **전부** 파일 목록에 들어간다(하나라도 빠지면 A04가 BLOCKING `A04_ASSET_PATH_MISSING`을 낸다). 사용자의 "자료 선택"은 이 목록을 보고 승인하는 것이다. 연결된 참고 자료와 본문에 없는 자산은 발행되지 않는다.
- `preview_hash`는 서버(A07)만 계산한다. 입력은 다음 객체의 RFC 8785 canonical JSON이고 SHA-256 hex다.

```json
{"v": 1, "post_id": "…", "revision": 12, "content_hash": "…", "destination_id": "…", "mode": "DIRECT",
 "converter_version": "1.0.0+schema.1",
 "files": [{"path": "posts/a.md", "sha256": "…", "size": 1234}, {"path": "posts/assets/1a2b-x.png", "sha256": "…", "size": 999}]}
```

  `files`는 `path` 오름차순이다. 경고·issue·기준 commit은 입력이 아니다(경고는 같은 입력에서 항상 같고, branch는 계속 움직인다).
- 발행 요청은 `POST /jobs`(`kind=GITHUB_PUBLISH`, `post_id`, `revision`, `destination_id`, `approved_preview_hash`, `approved_asset_ids`, `idempotency_key`)다. `approved_preview_hash`는 미리보기 응답의 `preview_hash`, `approved_asset_ids`는 `asset_ids`를 그대로 보낸다. WARNING 경고·issue의 승인은 이 hash를 보내는 것으로 한다(화면은 경고 목록, 파일 목록, 저장소 공개 여부를 보이고 확인 표시를 받은 뒤에만 보낸다).
- 접수 조건(`validate_github_publish`, 접수 트랜잭션 안, 외부 호출 없음): 그 사용자·글·revision·대상·hash의 미리보기가 있고 만료되지 않음, `blocked=false`(아니면 422 `A07_PREVIEW_BLOCKED`), `Post.revision == revision`이고 휴지통 아님, 대상이 지금도 활성, 서버의 `converter_version`이 미리보기와 같음, `approved_asset_ids` 집합이 미리보기와 같음, 연결 `CONNECTED`. 어긋나면 409 `A07_PREVIEW_STALE`(`details.reason`: `NOT_FOUND`·`EXPIRED`·`REVISION_CHANGED`·`DESTINATION_CHANGED`·`CONVERTER_CHANGED`·`ASSETS_CHANGED`)이고 화면은 미리보기를 다시 만든다. 통과하면 미리보기에 작업을 묶고 `Publication`을 `PUBLISHING`으로 둔다.
- 접수 뒤에는 글이 더 바뀌어도 승인한 내용이 그대로 발행된다. 실행기는 본문을 다시 읽거나 다시 변환하지 않고 저장된 미리보기의 바이트를 쓴다(승인한 것과 올라가는 것이 같음을 보장하고, snapshot 정리와 무관해진다).
- 미리보기 보관: 쓰이지 않은 것은 24시간(`AIBW_PUBLISH_PREVIEW_TTL_SECONDS`) 뒤 삭제. 작업에 묶인 것은 작업이 SUCCESS·CANCELLED가 되면 Markdown 바이트를 지우고, FAILED·REVIEW_REQUIRED인 동안은 재시도를 위해 둔다. 정리는 미리보기 생성 요청 때 함께 한다(별도 주기 작업 없음).
- issue 코드(`PublishPreview.issues`, 등급은 9.3과 같은 뜻):

| 코드 | 등급 | 조건 |
|---|---|---|
| `A07_PATH_OCCUPIED` | BLOCKING | 처음 발행인데 그 경로에 이미 파일이 있음(slug를 바꿔야 함) |
| `A07_ASSET_TOO_LARGE` | BLOCKING | 자산 하나가 25 MiB 초과(`AIBW_PUBLISH_ASSET_MAX_BYTES`) 또는 합계 50 MiB 초과(`AIBW_PUBLISH_TOTAL_MAX_BYTES`) |
| `A07_TOO_MANY_ASSETS` | BLOCKING | 자산 40개 초과 |
| `A07_ASSET_UNAVAILABLE` | BLOCKING | 자산 바이트를 읽을 수 없음(15.4의 503) |
| `A07_REMOTE_MODIFIED` | WARNING | 발행된 파일이 밖에서 바뀌었거나 없어짐(실행 때 확인 절차로 이어짐, 17.6) |
| `A07_REPO_PUBLIC` | WARNING | 공개 저장소다. 누구나 글과 자산을 볼 수 있다 |
| `A07_OPEN_PR_EXISTS` | WARNING | 이 글의 열린 PR이 있다. 새로 발행하면 PR이 하나 더 생긴다 |
| `A07_IMAGE_METADATA` | INFO | 이미지의 촬영 정보(EXIF)는 지워지지 않는다 |
| `A07_REPO_PRIVATE`, `A07_OTHER_DESTINATION`, `A07_VERSION_NOT_PRESERVED` | INFO | 비공개 저장소 안내, 다른 대상에도 발행물이 있음, Drive 미연결로 발행 버전이 보존되지 않음 |

### 17.5 GitHub 어댑터 (`apps/publish/adapters/`)

```python
@dataclass(frozen=True)
class RepoInfo:
    owner: str
    name: str
    private: bool
    default_branch: str
    can_push: bool
    html_url: str

@dataclass(frozen=True)
class BranchHead:
    name: str
    commit_sha: str
    tree_sha: str
    protected: bool

@dataclass(frozen=True)
class TreeChange:
    path: str
    blob_sha: str | None               # None = 삭제

@dataclass(frozen=True)
class PullRequest:
    number: int
    state: Literal["OPEN", "CLOSED"]
    merged: bool
    merge_commit_sha: str | None
    head_branch: str
    base_branch: str
    html_url: str

class GitHubAdapter(Protocol):         # 소유자 한 명에 묶인 객체. 토큰은 A10 get_access_token(owner_id, "GITHUB")
    def viewer(self) -> str: ...                                                        # login
    def list_repositories(self, *, page: int = 1, per_page: int = 50) -> tuple[list[RepoInfo], bool]: ...   # (목록, 다음 쪽 있음)
    def get_repository(self, owner: str, repo: str) -> RepoInfo: ...
    def get_branch(self, owner: str, repo: str, branch: str) -> BranchHead: ...
    def get_blob_sha(self, owner: str, repo: str, ref: str, path: str) -> str | None: ...                   # 없으면 None
    def get_blob(self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = 3 * 1024 * 1024) -> bytes: ...
    def create_blob(self, owner: str, repo: str, content: bytes) -> str: ...
    def create_tree(self, owner: str, repo: str, *, base_tree_sha: str, changes: Sequence[TreeChange]) -> str: ...
    def create_commit(self, owner: str, repo: str, *, message: str, tree_sha: str, parent_sha: str) -> str: ...
    def update_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None: ...               # 항상 force=false
    def create_branch(self, owner: str, repo: str, branch: str, commit_sha: str) -> None: ...
    def get_branch_sha(self, owner: str, repo: str, branch: str) -> str | None: ...
    def find_pull_request(self, owner: str, repo: str, *, head_branch: str, base_branch: str) -> PullRequest | None: ...
    def create_pull_request(self, owner: str, repo: str, *, title: str, body: str, head_branch: str, base_branch: str) -> PullRequest: ...
    def get_pull_request(self, owner: str, repo: str, number: int) -> PullRequest: ...

def get_adapter(owner_id: UUID) -> GitHubAdapter: ...   # AIBW_EXTERNAL_MODE에 따라 github_api 또는 fake_github
```

어댑터 예외: `GitHubNotFound`, `GitHubAuthError`(401), `GitHubForbidden(reason)`(한도 초과가 아닌 403), `GitHubRateLimited(retry_after_seconds)`, `GitHubConflict`(fast-forward 아님, 이미 있는 branch), `GitHubProtected`(보호된 branch에 대한 쓰기 거부), `GitHubInvalid`(그 밖의 422), `GitHubUnavailable`(5xx·네트워크), `GitHubTimeout`.

- `github_api.py`(실제): 표준 라이브러리 `urllib`로 GitHub REST API(`https://api.github.com`, `AIBW_GITHUB_API_BASE`로 바꿀 수 있음)를 부른다. 새 의존성 없음. 헤더 `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: ai-blog-workspace`, `Authorization: Bearer <token>`. 대응: `viewer` = `GET /user`, 목록 = `GET /user/repos?affiliation=owner,collaborator,organization_member&sort=full_name&per_page=50&page=n`(`permissions.push`), `GET /repos/{o}/{r}`, `GET /repos/{o}/{r}/branches/{b}`, blob 조회 = `GET /repos/{o}/{r}/contents/{path}?ref=`(`sha`만 씀, 404 → None), 내용 = `GET /repos/{o}/{r}/git/blobs/{sha}`, `POST …/git/blobs`(base64), `POST …/git/trees`(`base_tree`, 삭제는 `sha: null`), `POST …/git/commits`, `PATCH …/git/refs/heads/{b}`(`force: false`), `POST …/git/refs`, `GET …/git/ref/heads/{b}`, `GET …/pulls?head={o}:{b}&base=&state=all`, `POST …/pulls`, `GET …/pulls/{n}`. 연결 5초·응답 30초 제한, 요청 하나에 재시도 없음(재시도는 A09), 다른 host로의 redirect를 따르지 않는다. 한도 판정: 429, 또는 403이면서 `x-ratelimit-remaining: 0`이거나 `retry-after`가 있음(대기는 `retry-after`, 없으면 `x-ratelimit-reset - now`, 상한 3600초). 토큰·응답 원문을 로그에 쓰지 않는다.
- `fake_github.py`(TEST 전용, 7절 규칙): `settings.AIBW_DATA_DIR / "fake_github" / <owner_id> /` 아래에 저장소별 `repo.json`, `refs.json`, `pulls.json`, `objects/{blobs,trees,commits}/<sha>`를 둔다. blob SHA는 실제 git 방식(`sha1("blob <길이>\0" + 바이트)`)으로 계산하고, `update_branch`는 새 commit의 조상에 현재 head가 없으면 `GitHubConflict`를 낸다. 같은 Protocol과 같은 계약 시험을 통과한다. 시험 조작 함수: `seed_repository(owner_id, owner, repo, *, private, default_branch, can_push=True, files=None)`, `inject_fault(owner_id, op, error, times=1)`(`TIMEOUT`·`AUTH`·`RATE_LIMIT`·`FORBIDDEN`·`NOT_FOUND`·`UNAVAILABLE`·`CONFLICT`·`PROTECTED`·`LOST_RESPONSE`), `external_commit(owner_id, owner, repo, branch, changes)`, `merge_pull_request(…, number)`, `close_pull_request(…, number)`, `protect_branch(…)`.

| GitHub 응답 | 작업 안에서 | HTTP operation에서(설정 저장, 저장소 목록, 미리보기, refresh, 원격 조회) |
|---|---|---|
| 401 | `report_connection_result(AUTH_FAILED)` 뒤 `A10_CONNECTION_REAUTH_REQUIRED`(FAILED) | 같은 보고 뒤 409 `A10_CONNECTION_REAUTH_REQUIRED` |
| 한도 초과(위 판정) | `RATE_LIMITED`(`details.retry_after_seconds`), `report_connection_result(ERROR, "RATE_LIMITED")` | 429 `RATE_LIMITED`(`Retry-After`) |
| 403 그 밖 | `NeedsReview(PERMISSION_CHANGED, options=(RETRY,))` | 502 `A07_GITHUB_PERMISSION_DENIED` |
| 보호된 branch 쓰기 거부 | `A07_BRANCH_PROTECTED`(FAILED, PR 방식 안내) | 해당 없음 |
| 404(저장소·branch) | `A07_DESTINATION_UNAVAILABLE`(FAILED) | 설정 저장은 422 `A07_REPO_NOT_FOUND`·`A07_BRANCH_NOT_FOUND`, 그 밖(미리보기·재확인·원격 조회)은 409 `A07_NOT_CONFIGURED`(`details.reason=DESTINATION_UNAVAILABLE`) |
| fast-forward 아님 | 실행기 안에서 3회까지 다시 읽고 다시 만든 뒤 `A07_BRANCH_MOVED`(재시도 대상) | 해당 없음 |
| 5xx, 네트워크 | `EXTERNAL_SERVICE_ERROR`(재시도), 마지막 시도면 `report_connection_result(ERROR)` | 502 `EXTERNAL_SERVICE_ERROR` |
| 시간 초과 | `A07_GITHUB_API_TIMEOUT`(재시도. 다음 실행이 원격을 먼저 조회) | 504 `A07_GITHUB_API_TIMEOUT` |

성공한 작업·요청은 `report_connection_result(OK)`를 부른다.

### 17.6 작업과 실행기 (C09-JOB 사용)

`PublishConfig.ready()`에서 둘을 등록한다(`apps/publish/handlers.py`). 둘 다 `client_requestable=True`, `supersede_pending=False`, `max_attempts=5`, `concurrency_key = "post:<post_id>:publish:<destination_id>"`(10.2).

`GITHUB_PUBLISH` 단계(체크포인트 이름):

1. `load_preview`: 묶인 미리보기를 읽고 Markdown 바이트의 SHA-256을 확인한다. 없으면 `A07_PREVIEW_STALE`로 FAILED.
2. `check_remote`: `get_branch`(head)와 글 경로·자산 경로의 `get_blob_sha`. 글 파일의 원격 blob을 `R`, 기록된 `Publication.blob_sha`를 `P`, 이번에 쓸 blob을 `N`이라 할 때: `R == N`이고 자산도 모두 있으면 이미 반영된 것이므로 4를 건너뛰고 5로 간다(응답을 잃은 자기 쓰기, 또는 변화 없음). `R`이 없고 `P`도 없으면 새 파일. `R == P`면 정상 갱신. 그 밖에는 확인을 낸다: 기록이 없는데 파일이 있음 → `NeedsReview(CONFLICT)`, 기록과 다르게 바뀜 → `EXTERNAL_MODIFIED`, 기록은 있는데 파일이 없음 → `EXTERNAL_DELETED`. 선택지는 모두 `KEEP_MINE`(승인한 내용으로 쓴다. 새 commit을 head 위에 쌓을 뿐 덮어쓰기 push가 아니다)·`ABORT`다. `ACCEPT_REMOTE`는 없다(GitHub의 Markdown을 본문으로 되가져오지 않는다).
3. `upload_blobs`: branch에 같은 blob이 없는 파일마다 `create_blob`. 자산 바이트는 A06 `read_asset_bytes`로 읽고 미리보기의 `sha256`과 다르면 `A07_PREVIEW_STALE`. blob은 내용 주소라 다시 만들어도 같다.
4. `commit`: `create_tree(base_tree=head.tree_sha, 바뀌는 파일만)` → `create_commit(parent=head)` → DIRECT면 `update_branch`, PR이면 `create_branch(pr_branch)` 뒤 `find_pull_request` 또는 `create_pull_request`. `ctx.check_cancelled()`는 이 단계 직전에만 부른다. DIRECT에서 fast-forward가 아니면 2부터 다시 한다(3회). 체크포인트 결과: `{commit_sha, base_commit_sha}` 또는 `{commit_sha, pr_branch, pr_number}`.
5. `verify`: DIRECT는 branch에서 각 경로의 `get_blob_sha`가 기대값과 같은지 본다(다르면 `A07_VERIFY_MISMATCH`, 재시도 대상). PR은 PR이 열려 있고 head가 우리 commit인지 본다.
6. `record`: 한 DB 트랜잭션에서 `Publication`과 `PublishEvent`를 갱신한다. DIRECT: `state=PUBLISHED`, `published_revision`, `content_hash`, `blob_sha`, `commit_sha`(우리가 만든 commit, 2에서 건너뛴 경우는 그때의 branch head), `assets`, `remote_state=IN_SYNC`, 그리고 **A03 `set_published_revision`**(17.7). PR: `state=PR_OPEN`, `pr_*`(`published_revision`은 그대로). `Done({"post_id", "revision", "destination_id", "path", "state", "commit_sha", "pr_number"})`.

- PR branch 이름: `aibw/publish/<post_id 앞 8자>-r<revision>-<preview_hash 앞 8자>`(철회는 `aibw/unpublish/<post_id 앞 8자>-<approved_paths hash 앞 8자>`). 요청마다 정해지므로 재시도가 같은 branch·같은 PR을 다시 찾는다. branch가 이미 있고 다른 commit을 가리키면 그 branch의 tree에 우리 blob이 모두 있는지 확인해 그대로 쓰고, 아니면 FAILED다(지우거나 force 하지 않는다).
- commit 메시지: `docs(post): publish "<제목 60자>" (r<revision>)` + 빈 줄 + `post_id: <uuid>`. 철회는 `docs(post): unpublish "<제목>"`. PR 제목은 첫 줄과 같고 본문에 경로와 파일 목록을 적는다. 본문·토큰은 넣지 않는다.
- 발행 버전(PUBLISHED) 보존 시점(14.8에서 넘어온 항목): **접수 때** 한다. `validate_github_publish`가 같은 트랜잭션의 savepoint 안에서 A05 `request_preserve_version(owner, post, revision, label="PUBLISHED", note="발행 요청: <owner>/<repo>@<branch>", idempotency_key=uuid5(작업 키))`를 부른다. 접수 때는 `revision == Post.revision`이 보장되므로 A05가 받아 줄 수 있고, 발행을 기다리는 사이 글이 더 저장·동기화돼도 그 revision의 원본이 남는다. A05·A10 오류(Drive 미연결 등)면 savepoint만 되돌리고 발행 접수는 계속하며 `version_preserved=false`로 적는다(발행은 Drive 상태와 독립). 따라서 `Version.labels`의 `PUBLISHED`는 "발행이 **접수된** revision의 보존본"이고, 실제 발행 성공 여부와 commit은 A07 기록에서 revision으로 찾는다(4절). 발행이 끝내 실패하면 그 보존본은 남는다(지우는 operation 없음).

`GITHUB_UNPUBLISH`: 요청은 `post_id`, `destination_id`, `approved_paths`, `idempotency_key`다(`revision` 없음). 글이 영구 삭제된 뒤에도 되므로 `authorized_post`를 쓰지 않고 `Publication`의 소유로 검사한다.

- 접수 조건: 그 글·대상의 `Publication`이 있고 `path`가 있음(없으면 409 `A07_NOT_PUBLISHED`), `approved_paths` 집합이 지금 계산한 `removable_paths`와 같음(아니면 409 `A07_UNPUBLISH_PATHS_STALE`, `details.paths`), 연결 `CONNECTED`. `removable_paths`는 글 파일 경로와, 이 발행이 올린 자산 중 **같은 대상의 다른 `Publication`(branch에 발행물이 있는 것)이 쓰지 않는** 자산 경로다(AUD-11: 공유 자료 보호).
- 단계: `check_remote`(모두 이미 없으면 5로. 글 파일이 기록과 다르게 바뀌었으면 `NeedsReview(EXTERNAL_MODIFIED)`, `KEEP_MINE` = 그래도 삭제) → `commit`(삭제 tree → commit → DIRECT는 `update_branch`, PR은 branch와 PR) → `verify`(DIRECT: 경로가 branch에 없음) → `record`(DIRECT: `state=UNPUBLISHED`, `published_revision=null`, `set_published_revision` 재계산. PR: `state=PR_OPEN`, `operation=UNPUBLISH`).
- 과거 commit에 내용이 남는다는 점을 확인 화면에 적는다. 이력 재작성은 하지 않는다.

`review.details`의 키(두 종류 공통, 본문·토큰 없음, 없는 값은 null):

| 키 | 값 |
|---|---|
| `target` | `POST_FILE` |
| `post_id`, `local_title`, `destination_id`, `destination_label` | 글과 대상(`owner/repo@branch`) |
| `path`, `mode`, `operation` | 경로, `DIRECT`·`PR`, `PUBLISH`·`UNPUBLISH` |
| `job_revision`, `published_revision` | 이 작업의 revision, 지금 branch에 있는 것으로 기록된 revision |
| `preview_id` | 승인한 내용(`GET /publish/previews/{id}`의 `markdown`). 철회는 null |
| `expected_blob_sha`, `new_blob_sha` | 기록된 blob, 이번에 쓸 blob |
| `remote_state` | `MODIFIED`, `MISSING`, `OCCUPIED` |
| `remote_blob_sha`, `remote_commit_sha`, `remote_size_bytes` | 확인 시점의 원격 파일과 branch head |

- 비교 화면의 외부 본문 조회: `GET /publish/remote?post_id=&destination_id=`(`PublishRemoteFile`). 그때 GitHub에서 읽으며 아무것도 바꾸지 않는다. 내용은 글자로만 보인다(렌더링하지 않음).
- 결정 실행(`ctx.resolution`): 다시 `get_blob_sha`를 해서 `remote_blob_sha`와 다르면 결정을 적용하지 않고 새 `details`로 다시 `NeedsReview`를 낸다. `OUTCOME_UNKNOWN`의 `RETRY`는 `check_remote`부터 다시 한다(자기 쓰기 판별로 중복 commit이 생기지 않는다).

### 17.7 상태, 재확인, 이력 (AUD-P2-25)

`PublishStatus.state`(글·대상 한 쌍의 마지막 작업 기준):

| `state` | 뜻 | `published_revision` |
|---|---|---|
| `NOT_PUBLISHED` | 기록 없음 | null |
| `PUBLISHING` | 발행 또는 철회 작업이 대기·실행·재시도 중(`operation`으로 구분) | 이전 값 |
| `REVIEW_REQUIRED`, `FAILED` | 마지막 작업이 확인 대기·실패 | 이전 값 |
| `PR_OPEN` | PR이 열려 있음. 발행 완료가 아니다 | 이전 값(처음이면 null) |
| `PR_CLOSED` | PR이 병합 없이 닫힘. 다시 발행하려면 새 미리보기부터 | 이전 값 |
| `PUBLISHED` | 그 revision이 branch에 있음을 확인함 | 그 revision |
| `UNPUBLISHED` | 철회했거나 밖에서 지워진 것을 확인함 | null |

- `GET /publish/status`는 DB만 읽는다. 글 단위 조회 때 `last_job_id`의 실제 작업 상태(`jobs.interfaces.get_job`)와 맞춘다(취소·강제 종료 반영, 14.6과 같은 방식). `outdated`는 글이 있고 `Post.revision > published_revision`일 때 true다.
- 재확인 `POST /publish/status/refresh`(동기, GitHub 호출): 활성 작업이 있으면 409 `A07_OPERATION_ACTIVE`. 그 밖에는 아래를 한 번에 본다.

| 기록 상태 | GitHub에서 본 것 | 결과 |
|---|---|---|
| `PR_OPEN`(발행) | 병합됨, branch의 글 파일 blob이 승인한 것과 같음 | `PUBLISHED`, `published_revision`·`blob_sha`·`commit_sha`(병합 commit) 기록, `set_published_revision`, 이력 `PR_MERGED` |
| `PR_OPEN`(발행) | 병합됐는데 branch의 내용이 다름(병합 뒤 수정 등) | `PUBLISHED`로 하되 `remote_state=MODIFIED`, 이력 `PR_MERGED`·`EXTERNAL_MODIFIED` |
| `PR_OPEN`(철회) | 병합됨, 경로가 branch에 없음 | `UNPUBLISHED`, 이력 `PR_MERGED` |
| `PR_OPEN` | 닫힘, 병합 안 됨 | `PR_CLOSED`, 이력 `PR_CLOSED`. `published_revision`은 그대로 |
| `PR_OPEN` | 아직 열림 | 변화 없음 |
| `PUBLISHED` | 글 파일이 없음 | `UNPUBLISHED`, `remote_state=MISSING`, `published_revision=null`, 이력 `EXTERNAL_REMOVED`(GitHub에서 직접 지운 경우의 상태 맞춤, AUD-P2-28) |
| `PUBLISHED` | blob이 기록과 다름 | `PUBLISHED` 유지, `remote_state=MODIFIED`, 이력 `EXTERNAL_MODIFIED`(다음 발행 때 17.6의 확인으로 이어짐) |

- 재확인의 계기: 주기 작업은 두지 않는다(새 서비스 없음). ① 사용자의 "새로고침" 버튼 ② A07 화면과 편집기의 발행 정보가 `PR_OPEN` 글을 보일 때 `last_checked_at`이 10분보다 오래됐으면 화면이 한 번 부른다(글마다 60초에 한 번 이하). 홈의 집계는 마지막 확인 기준이며 `PublishSummary`는 외부를 부르지 않는다.
- **`set_published_revision` 호출 지점**(13.9에서 넘어온 항목): A07만 부른다. ① `GITHUB_PUBLISH`의 `record`(DIRECT) ② `GITHUB_UNPUBLISH`의 `record`(DIRECT) ③ 재확인이 `PUBLISHED`·`UNPUBLISHED`로 바꿀 때. 넘기는 값은 그 글의 모든 `Publication` 중 `published_revision`의 최댓값(없으면 None)이다. 글이 이미 영구 삭제됐으면(`NOT_FOUND`) 건너뛴다. 같은 DB 트랜잭션에서 부른다.
- 홈과 이력(11.2에서 넘어온 항목): 홈의 발행 상태는 `GET /publish/summary`(`PublishSummary`: 연결 상태, 활성 대상, 상태별 수, 최근 이력 5개), "발행 이력" 화면은 `GET /publish/history`(`PublishEvent`, `(created_at desc, id desc)`, `limit` 기본 50·최대 100, `post_id`·`destination_id` 필터)다. `Dashboard.published_current`(A03)와 `counts.published_current`는 같은 원천(`published_revision`)에서 나오지만 후자는 활성 대상만 센다.
- 영구 삭제된 글(4절): `Publication`·`PublishEvent`는 남고 `PublishStatus.post_exists=false`, `title`은 기록된 제목이다. `GITHUB_UNPUBLISH`와 재확인은 계속 된다.

### 17.8 공개 인터페이스 (`apps/publish/interfaces.py`, C07-PUBLISH)

```python
def publish_status(owner_id: UUID, post_id: UUID, destination_id: UUID | None = None) -> PublishStatusView: ...   # DB만
def post_publications(owner_id: UUID, post_id: UUID) -> list[PublishStatusView]: ...     # S5 POST_DELETE 확인 화면: 대상·경로 안내
def publish_summary(owner_id: UUID) -> PublishSummaryView: ...                           # A11
def has_active_publish_job(owner_id: UUID, post_id: UUID) -> bool: ...                   # S5: 영구 삭제 전 검사
```

발행·철회의 실행은 인터페이스 함수가 아니라 `POST /jobs`와 등록된 실행기로만 한다. 3절 C07-PUBLISH의 `publish(prepared files, …)`·`unpublish(…)`·`list_repositories()`는 이 절의 operation과 실행기로 대체한다.

### 17.9 시험 추적

A07-R01(저장소 목록·직접 입력, 없는 저장소·push 불가·없는 branch, 경로 제약, 대상 변경 뒤 id 재사용과 과거 대상 보존, 다른 저장소 쓰기 차단), A07-R02(DIRECT: 글+자산 한 commit, 상대 경로, 같은 경로 갱신, 제목을 바꿔도 같은 경로, 밖에서 바뀐 파일 확인과 두 결정, fast-forward 아님 재시도), A07-R03(PR: 재시도에 PR 하나, `PR_OPEN`은 `published_revision`을 올리지 않음, 병합·닫힘 재확인), A07-R04(승인 뒤 글이 바뀌어도 승인한 바이트가 올라감, 낡은 미리보기 409, BLOCKING 422, 응답 유실 뒤 중복 commit 없음, 401 → 재인증 상태, 한도 재시도, 실패 시 기존 발행물 그대로), A07-R06(재발행, 미발행 수정 비노출, 철회 경로 승인, 공유 자산 보존, 영구 삭제 뒤 철회, 수동 삭제 뒤 재확인). A07-R05(실제 저장소)는 STAGING에서 하며 미검증으로 기록한다.

### 17.10 미검증 항목 (실계정 필요, STAGING에서 확인)

OAuth App 토큰(`repo` scope)으로 위 호출이 모두 되는지, 보호된 branch에 대한 `PATCH git/refs`의 실제 응답 코드와 문구, 한도 초과 응답의 헤더 조합, base64 blob 생성의 실제 크기 한도(25 MiB 자산이 통과하는지), 한글 경로의 `contents` 조회와 `file_url` 표시, 조직 저장소의 OAuth App 접근 제한, front matter·수식·Mermaid·alert·표의 GitHub 저장소 화면 표시(AUD-01, A04-R05).

## 18. A08 지식 그래프 계약 (AUD-P2-27, S4 계약 보강, 작성자 제안)

2026-12-12, 계약 v0.6. A08에 관해 이 절이 4절의 요약과 다르면 이 절을 따른다. 스키마는 `Relation`·`RelationWrite`·`RelationPatch`·`RelationPage`·`Graph`·`GraphNode`다. 폴더는 `backend/apps/graph/`, `frontend/src/modules/a08/`다.

### 18.1 관계

테이블 `Relation`: `id`, `owner`, `type`, `source_id`, `target_id`(둘 다 글 UUID 열, FK 아님), `label`, `note`, 생성·수정 시각. `(owner, type, source_id, target_id)` unique.

| 종류 | 방향 | 읽는 법(source → target) |
|---|---|---|
| `PRE_REQUISITE` | 있음 | source는 target의 선행 지식이다(source를 먼저 읽는다) |
| `SUBCONCEPT` | 있음 | source는 target의 하위 개념이다 |
| `TOOL` | 있음 | source는 target을 구현·실습할 때 쓰는 도구다 |
| `RELATED` | 없음 | 두 글이 관련 있다 |

- `RELATED` 정규화: 저장 전에 두 UUID를 소문자 문자열로 비교해 작은 쪽을 `source_id`로 둔다. 응답도 정규화된 순서이고 `directed=false`다.
- 자기 연결(`source_id == target_id`)은 422 `A08_SELF_RELATION`.
- 중복: 정규화한 `(type, source, target)`이 이미 있으면 409 `A08_RELATION_DUPLICATE`(`details.existing_id`). DB unique 제약으로 동시 요청도 하나만 성공한다. 같은 두 글 사이에 종류가 다른 관계는 함께 둘 수 있고, 방향 있는 종류의 역방향 한 쌍(A→B와 B→A)도 허용한다(순환 허용. 선행 관계의 순환 경고는 화면이 받은 간선으로 판단하며 서버는 막지 않는다).
- 만들 때: 두 글 모두 `authorized_post(allow_trashed=False)`(남의 글·없는 글 404, 휴지통 글 409 `A03_POST_TRASHED`). 한도는 소유자별 20,000개, 글 하나에 200개(422 `A08_LIMIT_EXCEEDED`). `label` 50자·`note` 500자, 앞뒤 공백 제거 후 빈 값은 null. 중복 방지 키는 없다(unique 제약으로 충분).
- 변경(`RelationPatch`): `type`, `label`, `note`, `reverse`(방향 있는 종류의 방향 뒤집기, `RELATED`에는 422) 중 하나 이상. `type`을 `RELATED`로 바꾸면 다시 정규화한다. 결과가 다른 관계와 겹치면 409. 끝점 교체는 삭제 후 생성으로 한다.
- 응답의 `source_title`·`target_title`은 조회 시점의 제목이다(A03 `list_post_summaries`). 제목이 바뀌어도 관계는 UUID로 이어진다.

### 18.2 삭제·보관된 글

- 휴지통 글과 그 글이 끝점인 관계는 그래프·목록에서 숨긴다(행은 그대로 둔다). 글을 복원하면 다시 보인다. 휴지통 글에 대한 새 관계는 만들 수 없고, 숨겨진 관계의 변경·삭제는 ID를 알면 된다.
- 보관 글은 기본으로 보이고(`GraphNode.archived`로 표시) `include_archived=false`로 뺄 수 있다.
- 영구 삭제(S5 `POST_DELETE`)는 `delete_post_relations`로 그 글이 끝점인 관계만 지운다. 상대 글은 그대로다(AUD-11). 끝점 글이 더는 없는 관계가 남아 있으면 조회에서 건너뛴다.

### 18.3 그래프 조회 (`GET /graph`)

| 방식 | 매개변수 | 범위 |
|---|---|---|
| 전체 | `post_id`·`category_id` 없음 | 관계가 있는 글 전부(`include_isolated=true`면 관계 없는 글도) |
| 분류 | `category_id` | 그 분류와 소분류의 글(A03 `category_scope`). 간선은 양 끝이 모두 범위 안인 것 |
| 중심 | `post_id` + `depth`(1~3, 기본 1) | 중심 글에서 방향을 무시한 너비 우선으로 `depth` 걸음 안의 글 |

- `post_id`와 `category_id`를 함께 주거나 `post_id` 없이 `depth`를 주면 422 `VALIDATION_FAILED`. `types`(쉼표 구분)는 그 종류의 관계만 남긴다(중심 방식의 탐색도 그 종류만 따라간다). 글 검색은 서버 매개변수로 두지 않는다: 화면이 `GET /posts?q=`로 글을 찾아 중심 방식으로 연다.
- 한도: 노드 `limit` 기본 300·최대 500, 간선 2,000. 넘으면 `truncated=true`이고 `total_nodes`·`total_edges`가 범위 전체의 수다. 자르는 순서는 결정적이다. 중심 방식은 깊이 오름차순, 같은 깊이 안에서는 `(updated_at desc, id)`. 전체·분류 방식은 `(범위 안 관계 수 desc, updated_at desc, id)`. 간선은 남은 노드 사이의 것만 `(updated_at desc, id)` 순으로 2,000개까지다. 화면은 잘렸음을 알리고 중심 방식이나 종류 필터로 좁히도록 안내한다. 중심 글이 휴지통이거나 남의 글이면 404·409(위와 같음).
- `GraphNode`는 글 전체가 아니라 그리기에 필요한 필드만 준다. `degree`는 종류 필터를 적용한 그 글의 보이는 관계 수(잘린 상대 포함), `depth`는 중심 방식에서만 값이 있다.
- 목록 대체 조회: `GET /graph/relations`(`RelationPage`, `(updated_at desc, id desc)`, `limit` 기본 50·최대 100, `post_id`·`type` 필터). 그래프 화면의 "목록"과 키보드·화면 낭독기 사용의 기준이다.

### 18.4 화면

- 화면은 그림(기본)과 목록 두 가지다. 위쪽 줄에는 "글 찾기"(`GET /posts?q=`, 고르면 그 글만 보기), "목록으로 보기/그림으로 보기", ⋯(보기 설정: 관계 종류, 보관한 글, 글 하나를 볼 때 1~3단계, "카드 자리 처음대로", 선이 뜻하는 것)만 둔다. 분류는 그 아래 분류 이름을 눌러 고른다(소분류는 둘째 줄). 주소 매개변수는 `scope`·`post_id`·`category_id`·`depth`·`types`·`archived`·`view`다.
- 배치는 브라우저가 한다. 라이브러리는 `@xyflow/react`이고 배치용 의존성은 더하지 않는다. "먼저 읽기"(`PRE_REQUISITE`) 순서대로 왼쪽에서 오른쪽으로 놓고 이어진 글끼리 한 덩어리로 묶는 결정적 함수(`layoutGraph`)를 A08이 가진다. 순환은 닫는 간선 하나를 빼고 놓는다. 다른 종류의 관계는 순서를 뜻하지 않는다. 사용자가 옮긴 위치는 LocalStorage `aibw:<env>:<user_id>:a08:positions:v2`에 조회 범위별로 둔다(UI 배치이므로 4절에 맞음. v1은 예전 배치의 좌표라 읽지 않는다).
- 전체·분류 방식은 `include_isolated=true`로 조회하고, 관계가 없는 글은 그림 아래 "아직 연결 안 된 글"에 모은다.
- 방향 있는 관계는 화살표(source → target)와 종류별 선 모양·글자 표기로 구분하고 색만으로 구분하지 않는다. `RELATED`는 화살표가 없다. `PRE_REQUISITE`는 화면에서 "먼저 읽기"라 부르고, 설명이 없으면 선에 글자를 붙이지 않는다(범례와 화살표로 구분). 18.1의 읽는 법은 ⋯의 "선이 뜻하는 것"에서 본다.
- 글을 누르면 이어진 글만 또렷하게 두고 옆 칸(768px 이하는 아래에서 올라오는 창)에 제목·분류·상태, 그 글의 관계 목록, "글 열기"(`/posts/:postId/edit`), "이 글만 보기"를 보인다. 이 칸은 글을 골랐을 때만 있고 A01의 우측 패널을 쓰지 않는다. 관계 추가 양식은 관계가 없는 글이면 열려 있고, 있으면 "관계 추가"를 눌러 연다. 관계 추가·변경·삭제는 확인을 거쳐 요청하고 409·422의 `message`를 그대로 보인다.
- "이 글만 보기"(중심 방식, 1단계)는 먼저 읽을 글 → 이 글 → 다음에 읽을 글과 그 아래 관련 글·하위 개념·구현 도구로 나누어 보이고, 자리마다 "글 추가"(종류와 방향이 정해진 양식)를 둔다. 2·3단계는 같은 그림 배치로 보인다. 제목 줄의 "‹ 지식 그래프"로 돌아간다.
- 600px 이하에서는 목록 보기를 기본으로 하고 그림은 선택해서 연다("이 글만 보기"는 세로로 쌓아 바로 보인다). 빈 상태(글 없음·관계 없음)·잘림·오류·로딩 상태를 가진다.

### 18.5 공개 인터페이스 (`apps/graph/interfaces.py`)

```python
def delete_post_relations(owner_id: UUID, post_id: UUID) -> int: ...     # S5 POST_DELETE. 지운 수
def post_relation_count(owner_id: UUID, post_id: UUID) -> int: ...       # S5 삭제 확인 화면
```

A08이 쓰는 A03 함수: `authorized_post`, `list_post_summaries`, `category_scope`(13.10의 "S4 추가"). 시험 추적: A08-R01(네 종류, `RELATED` 정규화, 자기 연결 422, 중복 409와 동시 요청, 남의 글 404, 뒤집기), A08-R02(세 방식, 깊이 1~3, 종류 필터, 한도와 `truncated`·전체 수, 결정적 순서), A08-R03(목록 대체 조회, 고른 글의 설명 칸, 키보드 조작, 390px), A08-R04(휴지통 숨김·복원 뒤 재표시, 제목 변경 뒤 같은 ID, 보관 글 표시, `delete_post_relations`).

## 19. A09-Orchestration 워크플로 계약 (AUD-P1-08 나머지, AUD-11, AUD-P2-31 일부, S5 계약 보강, 작성자 제안)

2026-12-12. 저장·발행·삭제가 여러 모듈을 지나는 흐름의 순서, 체크포인트, 복구를 정한다. 작업 종류는 늘리지 않는다(10.2의 일곱 종류 그대로). 스키마는 `PostDeletionPlan`, `JobRequest.confirm_token`이다. 앞 절(1~18절)의 문장은 바꾸지 않았고, 앞 단계 모듈에 더해야 하는 함수는 19.7에 "S5 추가"로 모았다.

### 19.1 범위, 코드 위치, 의존 방향

| 구분 | 위치 | import 할 수 있는 것 |
|---|---|---|
| A09-Core | `backend/apps/jobs/`의 기존 파일(`interfaces.py`, `engine.py`, `services.py`, `worker.py`, `views.py` 등) | A00(`shared`, `config`)과 사용자 모델 FK뿐(10.1 그대로) |
| A09-Orchestration | `backend/apps/jobs/orchestration/`(`registration.py`, `post_delete.py`, `plan.py`, `views.py`, `urls.py`, `models.py`) | `apps.jobs.interfaces`와 A03·A05·A06·A07·A08·A10의 `interfaces.py` |
| A09 화면 | `frontend/src/modules/a09/`(`registration.ts` 하나로 등록) | A01 레지스트리 타입, 공통 API client |

- Core 파일은 `orchestration` 패키지를 import하지 않는다. 예외는 조립 지점 둘뿐이다: `JobsConfig.ready()`가 `apps.jobs.orchestration.registration.register()`를 부르고, `apps/jobs/urls.py`가 `orchestration.urls`를 include한다. `orchestration/models.py`의 모델은 `app_label = "jobs"`이고 다른 앱의 모델을 FK로 가리키지 않는다(글은 UUID 열).
- 의존성 검사(구현 시험): `apps/jobs/` 아래에서 `orchestration/` 밖의 파일이 `apps.<다른 앱>`을 import하면 실패한다. A03·A05·A06·A07·A08은 `apps.jobs.orchestration`을 import하지 않는다.
- 오케스트레이션이 실행기를 등록하는 종류는 `POST_DELETE` 하나다. 나머지는 소유 모듈이 등록한 실행기를 그대로 쓴다.

### 19.2 워크플로 표

| 워크플로 | 접수 | 실행기 소유 | 단계(체크포인트) | 오케스트레이션(S5)이 더하는 것 |
|---|---|---|---|---|
| 저장 → Drive 동기화 → 읽기 캐시 교체 | A03 `enqueue_due_syncs`(13.5) 또는 `POST /jobs` `DRIVE_SYNC` | A05 | 14.5: `load_snapshot` → `ensure_folders` → `check_remote` → `upload` → `verify` → `record`(A03 `reconcile_verified`) | 코드 없음. 통합 시험(INT-09·10·12·23)과 작업 화면 |
| 발행 | `POST /publish/previews` → `POST /jobs` `GITHUB_PUBLISH` | A07 | 17.6: `load_preview` → `check_remote` → `upload_blobs` → `commit` → `verify` → `record`(A03 `set_published_revision`). 접수 때 A05 `request_preserve_version(PUBLISHED)`가 별도 `VERSION_PRESERVE` 작업으로 들어간다 | 코드 없음. 통합 시험(INT-11·22) |
| 철회 | `POST /jobs` `GITHUB_UNPUBLISH` | A07 | 17.6: `check_remote` → `commit` → `verify` → `record` | 코드 없음. 영구 삭제 뒤 철회 시험(INT-25) |
| 버전 보존·복원 | `POST /posts/{id}/versions`, `…/restore` | A05 | 14.5 | 코드 없음 |
| 자산 업로드 | `POST /assets`, `run_asset_scheduler` | A06 | 15.3 | 코드 없음 |
| **글 영구 삭제** | `POST /posts/{id}/deletion-plan` → `POST /jobs` `POST_DELETE` | **A09-Orchestration** | 19.5 | 실행기·검증 함수·삭제 계획·확인 토큰 |
| 자산 영구 삭제 | `DELETE /assets/{id}?permanent=true` | 작업 아님(A06 동기 처리, 15.6) | — | 없음 |
| 계정 단위 정리 | 없음 | — | — | 사용자 삭제 operation이 없으므로(12.1) 두지 않는다. 비활성화된 계정의 작업 처리는 Core의 현행 동작을 따른다 |

- 저장과 발행은 서로 다른 작업이고 concurrency_key도 다르다(`post:<id>:drive`, `post:<id>:publish:<destination_id>`). 그래서 Drive 동기화가 성공한 뒤 발행이 실패하면 발행 작업만 다시 실행되고 Drive에는 다시 쓰지 않는다(A09-R05, INT-11). 발행은 Drive 동기화 성공을 전제로 하지 않는다(17.6).
- 한 작업 안의 부분 실패는 체크포인트로 이어 간다. 모든 실행기는 "외부 결과를 먼저 조회하고 판단"하는 `check_remote`류 단계를 가지므로 응답을 잃은 쓰기가 중복되지 않는다. 오케스트레이션은 다른 모듈의 실행기를 감싸거나 다시 부르지 않는다.
- 작업 사이의 순서가 필요한 곳은 영구 삭제 하나이고 19.5의 차단 규칙으로 정한다.

### 19.3 절전 복귀와 worker 수 (AUD-P2-31)

- 환경마다 worker 프로세스는 하나다(Compose `worker` 서비스의 replica 1, 21.2). worker는 한 번에 작업 하나를 실행하므로, 절전에서 돌아와 lease 만료와 `next_attempt_at`이 한꺼번에 도래해도 외부 호출은 한 줄로 나간다.
- 절전 중에는 heartbeat도 멈추므로 복귀 직후 첫 순회가 자기 작업의 lease 만료를 볼 수 있다. 이때의 처리는 10.4의 lease 만료 규칙 그대로이고(`A09_LEASE_EXPIRED`, `lease_token` 불일치로 옛 실행의 기록 거부), 다시 실행된 실행기는 `check_remote`로 외부 결과를 먼저 본다. 별도의 "복귀 감지" 장치는 두지 않는다.
- 수치(60초 lease, 재시도 간격)는 실제 PC에서 절전 복귀 시험을 한 뒤 조정한다(21.10 미검증 항목).

### 19.4 영구 삭제의 확인 절차 (AUD-P1-08)

`DELETE /posts/{id}`는 휴지통 이동이고(13.2), 영구 삭제는 `POST_DELETE` 작업으로만 한다. 접수 전에 서버가 만든 일회성 확인 값이 필요하다.

1. 화면이 `POST /posts/{id}/deletion-plan`을 부른다(세션 + CSRF, 외부 호출 없음). 응답은 `PostDeletionPlan`이다.
   - 내용: 글 제목·revision·휴지통 여부, `unsynced`(Drive에서 검증되지 않은 본문이 있어 로컬에만 있는 내용이 사라짐), Drive 파일 유무와 보존 버전 수(A05 `list_versions`, `post_drive_files`), 발행 기록(A07 `post_publications`: 대상·경로·`removable_paths`), 관계 수(A08 `post_relation_count`), 자산 사용·이 글만 쓰는 자산·자료 연결 수(A06 `post_usage_summary`), 차단 사유(`blockers`).
   - `blockers`: `NOT_TRASHED`(휴지통에 없음), `PUBLISH_ACTIVE`(이 글의 활성 `GITHUB_PUBLISH`가 있음. 확인 대기 포함), `DELETE_ACTIVE`(이 글의 활성 `POST_DELETE`가 있음). 하나라도 있으면 `confirm_token`·`expires_at`은 null이다. 활성 `DRIVE_SYNC`·`VERSION_*`는 차단하지 않는다(같은 concurrency_key라서 먼저 끝난 뒤 삭제가 실행된다). 활성 `GITHUB_UNPUBLISH`도 차단하지 않는다(글 없이 동작한다, 17.6).
   - 토큰: 32바이트 난수(URL-safe). 서버는 `PostDeletionConfirm`(소유자, `post_id`, `revision`, 토큰의 SHA-256, `expires_at` = 10분 뒤, `used_at`)에 적는다. 같은 글의 새 계획 요청은 이전 토큰을 무효로 한다.
   - `resume=true`: 이전 삭제 작업이 확정 지점(19.5의 3단계)을 지난 뒤 끝나지 못한 글이다. 새 작업이 이어서 끝낸다.
2. 화면은 계획을 보여 주고 사용자의 입력 확인(19.8)을 받은 뒤 `POST /jobs`에 `{kind: "POST_DELETE", post_id, revision, confirm_token, idempotency_key}`를 보낸다.
3. 검증 함수 `validate_post_delete`(접수 트랜잭션 안, 외부 호출 없음)의 순서와 오류:

| 검사 | 실패 |
|---|---|
| `post_id`·`revision`·`confirm_token` 있음, 다른 종류 전용 필드 없음 | 422 `VALIDATION_FAILED` |
| A03 `authorized_post(allow_trashed=True)` | 404 `NOT_FOUND` |
| 휴지통에 있음 | 409 `A09_POST_NOT_TRASHED` |
| `revision == Post.revision` | 409 `REVISION_CONFLICT` |
| 이 글의 활성 `GITHUB_PUBLISH`·`POST_DELETE` 없음(`list_active_jobs`) | 409 `A09_DELETE_BLOCKED`(`details.reason` = `PUBLISH_ACTIVE`·`DELETE_ACTIVE`, `details.job_id`) |
| 토큰이 그 소유자·글·revision의 것이고 만료·사용 전(`UPDATE … WHERE used_at IS NULL`로 한 번만 소비) | 409 `A09_DELETE_CONFIRM_INVALID` |

- `confirm_token`은 `POST_DELETE` 외의 종류에 오면 422다. Core는 이 값을 작업 행과 `Job` 응답에 남기지 않고, 중복 방지용 요청 hash에는 값의 SHA-256을 넣는다(같은 `idempotency_key`의 재전송은 기존 Job 반환). Core는 `idempotency_key` 조회를 검증 함수보다 먼저 해야 한다(재전송이 이미 소비된 토큰 때문에 409가 되지 않도록. Core의 현재 순서가 다르면 S5 추가로 맞춘다).
- 등록 값: `client_requestable=True`, `supersede_pending=False`, `max_attempts=5`, `concurrency_key = "post:<post_id>:drive"`(10.2 그대로).
- FAILED 작업의 `POST /jobs/{id}/retry`는 새 토큰 없이 된다(같은 입력의 재개). 그 사이 글이 복원됐거나 revision이 달라졌으면 1단계에서 다시 FAILED가 되고 아무것도 지우지 않는다.

### 19.5 `POST_DELETE` 단계

| # | 체크포인트 | 하는 일 | 다시 실행될 때 |
|---|---|---|---|
| 1 | `mark` | A03 `begin_post_purge(owner, post, revision=…, job_id=ctx.job_id)`: 휴지통·revision을 다시 확인하고 글에 "삭제 진행 중" 표시와 작업 ID를 적는다. 결과가 `NOT_TRASHED`면 `A09_POST_NOT_TRASHED`, `REVISION_CHANGED`면 `REVISION_CONFLICT`로 FAILED(지운 것 없음). 이때부터 A03은 복원을 거부하고(409 `A03_POST_TRASHED`, `details.reason="PURGING"`, `details.job_id`) 동기화 예약 대상에서 뺀다 | **매 실행마다 다시 부른다**(건너뛰지 않음). 결과가 `GONE`(글이 이미 없음)이면 6으로 간다 |
| 2 | `precheck` | 활성 `GITHUB_PUBLISH`가 생겼는지 다시 본다(있으면 `A09_DELETE_BLOCKED`로 FAILED). `ctx.check_cancelled()`는 이 단계 끝에서만 부른다 | 다시 실행 |
| 3 | `commit_point` | 체크포인트만 기록한다(`{"at": …}`). **확정 지점**: 이 뒤로는 취소 요청을 보지 않고, 표시를 되돌리지 않는다 | 건너뜀 |
| 4 | `drive_trash` | A05 `trash_post_files(owner, post)`: 글 폴더(`document.json`, `versions/`)를 Drive 휴지통으로 보내고 A05의 대응 행(`DrivePostFile`, `DriveVersion`, 그 글의 `DriveJobIntent`)을 지운다. 대응 행이 없으면(한 번도 동기화하지 않음) 아무것도 하지 않는다. Drive의 404·이미 휴지통은 성공이다. 결과 `{"drive": "TRASHED"｜"NONE"｜"LEFT_IN_DRIVE", "versions": n}` | 건너뜀(끝나지 않았으면 다시 실행해도 같은 결과) |
| 5 | `purge_local` | **한 DB 트랜잭션**에서 순서대로: A07 `purge_post_previews`(저장된 미리보기 Markdown 삭제. `Publication`·`PublishEvent`는 남김) → A06 `release_post_usage`(사용 기록·자료 연결 삭제. 자산과 참고 자료는 남김) → A08 `delete_post_relations` → A13 `forget_post`(지난 대화에서 이 글로 쓴 답, 22.10) → A03 `purge_post`(글 행, snapshot, 읽기 캐시, 검색 평문, 태그 연결). 결과는 지운 수 | 건너뜀. 글이 이미 없으면 각 함수는 0을 돌려준다 |
| 6 | `finalize` | 그 글의 `PostDeletionConfirm` 행 삭제 | 건너뜀 |
| 7 | (끝) | `Done({"post_id", "drive", "versions_trashed", "previews_deleted", "asset_usages_released", "reference_links_released", "relations_deleted", "publications_kept"})` | |

- **순서의 근거.** 표시 → 외부 정리 → 마지막에 DB 행 삭제 순이라, Drive 정리가 실패해도 재시도할 대상(글 행과 A05 대응 행)이 남는다. A06·A08의 행은 글을 FK(`PROTECT`)로 가리킬 수 있으므로 A03 `purge_post`보다 먼저 지우고, 넷을 한 트랜잭션에 묶어 "관계만 지워진 글" 같은 중간 상태를 만들지 않는다. 5단계의 네 함수는 외부 호출을 하지 않고 스스로 commit하지 않는다.
- **GitHub 발행물은 건드리지 않는다**(AUD-11). 이 작업은 A07의 철회를 부르지 않는다. `Publication`·`PublishEvent`·`post_id`가 남으므로 삭제 뒤에도 `GITHUB_UNPUBLISH`를 요청·재시도할 수 있다(17.6·17.7). 사용자가 계획 화면에서 "GitHub 발행물도 삭제"를 고르면 화면이 `POST_DELETE`를 접수한 **다음에** 대상마다 `GITHUB_UNPUBLISH`(`approved_paths` = 계획의 `removable_paths`)를 따로 접수한다. 둘은 독립된 작업이고 상태도 따로 보인다(로컬 삭제 / 외부 삭제). 철회가 실패해도 로컬 삭제는 되돌리지 않으며, 철회는 `/jobs`와 발행 이력 화면에서 다시 시도한다.
- **공유 자료 보호.** 자산과 참고 자료 자체는 지우지 않는다. 이 글만 쓰던 자산은 보관함에 남고 사용자가 15.6으로 지운다.
- **Drive에 닿지 못할 때**(4단계). A05·A10 오류를 다음처럼 바꾼다.

| 상황 | 결과 |
|---|---|
| 한도·5xx·시간 초과(`retryable=True`) | 자동 재시도(10.4) |
| 연결이 `CONNECTED`가 아님(`A10_CONNECTION_NOT_CONNECTED`·`A10_CONNECTION_REAUTH_REQUIRED`), 권한 거부(`A05_DRIVE_PERMISSION_DENIED`), 계정·환경 불일치(`A05_DRIVE_ACCOUNT_MISMATCH`), 최상위 폴더 없음(`A05_DRIVE_FOLDER_UNAVAILABLE`) | `NeedsReview(PERMISSION_CHANGED, options=(RETRY, ACCEPT_REMOTE))`. `ACCEPT_REMOTE` = "Drive의 파일은 그대로 두고 로컬 삭제를 끝낸다"(A05 `forget_post_files`로 대응 행만 지움, 결과 `LEFT_IN_DRIVE`). `RETRY` = 다시 연결한 뒤 4단계부터. `ABORT`는 Core가 더한다 |

  `review.details`: `target="DRIVE_FILES"`, `post_id`, `local_title`, `cause`(`NOT_CONNECTED`·`REAUTH_REQUIRED`·`PERMISSION_DENIED`·`ACCOUNT_MISMATCH`·`FOLDER_UNAVAILABLE`), `version_count`, `account_label`. Drive에 남긴 파일은 앱이 다시 찾지 못한다는 점을 안내 문장에 적는다.
- **확정 지점 전에 끝난 경우**(FAILED, CANCELLED, 확인 대기에서 `ABORT`). 오케스트레이션이 등록한 작업 listener(19.7 `register_job_listener`)가 `POST_DELETE`의 FAILED·CANCELLED 전이를 받아, `commit_point` 체크포인트가 없으면 A03 `cancel_post_purge(owner, post, job_id=…)`로 표시를 지운다(같은 트랜잭션). 글은 휴지통에 그대로 있고 복원할 수 있다.
- **확정 지점 뒤에 끝나지 못한 경우**(재시도 소진으로 FAILED, `OUTCOME_UNKNOWN`에서 `ABORT`). 표시는 남는다. 글은 휴지통 목록에 "삭제 미완료"로 보이고 복원할 수 없다. FAILED면 `retry`, CANCELLED면 새 계획(`resume=true`) → 새 `POST_DELETE`로 끝낸다. 새 작업은 옛 체크포인트 없이 1단계부터 돌며 각 단계가 "이미 없으면 성공"이므로 같은 결과에 이른다.
- **경합.** 접수와 1단계 사이에 글이 복원되면 1단계가 `A09_POST_NOT_TRASHED`로 FAILED다(지운 것 없음). 휴지통 글은 발행 미리보기를 만들 수 없으므로(17.4) 표시 뒤에 새 `GITHUB_PUBLISH`가 접수되지 않는다. 삭제 뒤에 도는 옛 `DRIVE_SYNC`는 `build_original`이 None이라 `ALREADY_SYNCED`로 끝난다(14.5).
- **남는 것(의도된 것).** A07 발행 기록과 이력, 작업 행(보관 기간까지, 본문 없음), 감사·이벤트 로그, 알림(대상 화면이 404면 화면이 안내). 브라우저 복구 버퍼(A02, IndexedDB)는 서버가 지울 수 없다: A09 화면이 `POST_DELETE` SUCCESS를 본 기기에서 그 글의 버퍼를 지우고, 다른 기기의 버퍼는 A02가 글 404를 보면 버린다(16.5의 규칙에 맡김, 알려진 한계).

### 19.6 시험 추적

A09-R06: 기본 흐름(휴지통 글 → 계획 → 삭제 → 글 404, Drive 폴더 휴지통, 발행 기록 유지, 공유 자산 유지), 토큰(없음·만료·재사용·다른 글·다른 revision·남의 글), 차단(휴지통 아님, 활성 발행, 활성 삭제), 단계별 실패 주입과 재개(4단계 Drive 오류 뒤 재시도, 5단계 직전 worker 강제 종료, 4단계 응답 유실), 확정 지점 전 취소·실패 뒤 복원 가능, 확정 지점 뒤 `ABORT` → `resume` 계획 → 완료, Drive 미연결 확인의 세 결정, 삭제 뒤 `GITHUB_UNPUBLISH` 성공·실패·재시도, 같은 `idempotency_key` 재전송. 음성 사례(다른 사용자의 토큰·글, 재전송, 삭제 뒤 상태 변경)를 포함한다. 픽스처로 최종 상태를 넣지 않고 실제 API 호출로 상태를 만든다.

### 19.7 S5 추가 (앞 단계 모듈이 더해야 하는 인터페이스)

기존 함수의 모양과 동작은 바꾸지 않는다. 모두 외부 호출 없이 DB만 다루며(A05 `trash_post_files` 제외), 대상이 이미 없으면 오류 없이 0·False를 돌려준다.

```python
# A09-Core (apps/jobs/interfaces.py) — S5 추가
@dataclass(frozen=True)
class JobRequestData:                     # 필드 하나 추가
    ...
    confirm_token: str | None = None      # POST_DELETE 전용. 저장·응답하지 않음(19.4)

@dataclass(frozen=True)
class JobEvent:
    job_id: UUID
    owner_id: UUID
    kind: JobKind
    from_state: str | None
    to_state: str
    attempt: int
    error_code: str | None
    review_reason: str | None
    post_id: UUID | None
    asset_id: UUID | None
    destination_id: str | None
    completed_steps: tuple[str, ...]
    trace_id: str | None
    occurred_at: datetime

def register_job_listener(listener: Callable[[JobEvent], None]) -> None: ...
# 모든 상태 전이마다, 전이와 같은 트랜잭션의 savepoint 안에서 등록 순서대로 부른다. listener의 예외는 그 savepoint만
# 되돌리고 로그(`job_listener_failed`)로 남기며 전이는 그대로 반영한다. listener는 DB만 쓰고 외부 호출을 하지 않는다.

def list_active_jobs(owner_id: UUID, *, post_id: UUID, kinds: Sequence[JobKind] | None = None) -> list[JobView]: ...
# PENDING·RUNNING·RETRYING·REVIEW_REQUIRED

def beat(process: Literal["worker", "sync_scheduler", "asset_scheduler"], instance: str) -> None: ...
def list_heartbeats() -> list[HeartbeatView]: ...       # process, instance, started_at, last_beat_at
def queue_stats() -> QueueStats: ...                    # 상태별 수(전체 소유자), oldest_pending_seconds
def register_periodic(name: str, fn: Callable[[], None], *, every_seconds: int) -> None: ...
# worker가 작업 사이에 기한이 된 것을 하나씩 부른다. 마지막 실행 시각은 DB(`PeriodicRun`, name unique)에 두고
# 조건부 UPDATE로 잡아 두 번 돌지 않게 한다. 예외는 로그로 남기고 worker를 끝내지 않는다.
```

- A09-Core: `ProcessHeartbeat`(`(process, instance)` unique) 테이블을 가진다. worker는 15초마다(대기 중에도) `beat("worker", <hostname>:<pid>)`를 부르고, 7일 넘은 행은 하루 한 번 정리에서 지운다. Core의 기존 하루 한 번 정리도 `register_periodic`으로 옮겨도 된다.
- A03(`apps/posts/interfaces.py`): `begin_post_purge(owner_id, post_id, *, revision: int, job_id: UUID) -> Literal["MARKED", "GONE", "NOT_TRASHED", "REVISION_CHANGED"]`(오류를 내지 않고 결과를 돌려준다. 표시는 `MARKED`일 때만 적으며 다른 작업 ID가 적혀 있어도 덮어쓴다. 한 글의 `POST_DELETE`가 하나씩만 도는 것은 A09가 보장한다), `cancel_post_purge(owner_id, post_id, *, job_id: UUID) -> None`(표시의 작업 ID가 같을 때만 지움), `purge_post(owner_id, post_id, *, job_id: UUID) -> bool`(표시가 있고 작업 ID가 같을 때만 삭제), `post_purge_state(owner_id, post_id) -> UUID | None`(표시된 작업 ID). 표시는 `Post`의 내부 열(`purge_job_id`)이며 `Post` 스키마에는 넣지 않는다. 표시된 글: `POST /posts/{id}/restore`는 409 `A03_POST_TRASHED`(`details.reason="PURGING"`), `enqueue_due_syncs` 대상에서 제외. `run_sync_scheduler`는 15초에 한 번 `jobs.interfaces.beat("sync_scheduler", …)`를 부른다.
- A05(`apps/drive/interfaces.py`): `trash_post_files`의 세부를 19.5의 4단계로 정한다(폴더를 Drive 휴지통으로, 404·이미 휴지통은 성공, 성공 뒤 대응 행 삭제, 반환은 `None` 그대로). 추가: `forget_post_files(*, owner_id, post_id) -> int`(외부 호출 없이 대응 행만 삭제), `post_drive_files(owner_id, post_id) -> PostDriveFiles(present: bool, version_count: int)`. 시험용 `manage.py fake_drive_fault`(TEST 전용, `inject_fault`를 부름. 21.8).
- A06(`apps/assets/interfaces.py`): `post_usage_summary(owner_id, post_id) -> PostUsageSummary(asset_usages: int, exclusive_assets: int, reference_links: int)`. `run_asset_scheduler`는 15초에 한 번 `beat("asset_scheduler", …)`.
- A07(`apps/publish/interfaces.py`): `purge_post_previews(owner_id, post_id) -> int`(그 글의 `PublishPreview`와 저장된 Markdown 바이트 삭제). 시험용 `manage.py fake_github_fault`(TEST 전용).
- A09 view(Core): 관리자가 남의 작업에 retry·cancel·resolve를 하면 로그 기록 `action="job.admin_action"`(WARNING, `job_id`)을 남긴다(20.3).
- A08: 추가 없음(`delete_post_relations`, `post_relation_count` 사용).
- A10(`apps/accounts/interfaces.py`): `connection_summary() -> list[ConnectionSummary(provider, connected, reauth_required, error, not_connected)]`(활성 사용자 수, 20.2), `is_admin(user_id) -> bool`(없으면), `list_admin_ids() -> list[UUID]`(20.6 관리자 알림). 관리 명령 `manage.py quarantine_connections`(저장된 외부 자격 증명을 provider 호출 없이 모두 삭제. 복원 뒤 다른 환경이 운영 대상에 쓰지 못하게 함, 21.6).

### 19.8 작업 화면 계약 (A09-R04, `frontend/src/modules/a09/`)

UX 목표: 사용자는 블로그 글을 쓰는 한 사람이다. "무엇이 실패했고 지금 무엇을 누르면 되는지"를 작업 목록에서 두 번의 클릭 안에 알 수 있어야 한다(목록 → 상세 → 조치). 상태·종류·오류는 코드값이 아니라 아래 한국어 문구로 보인다. 터치 대상 44px 이상, 대비 AA, 텍스트 `word-break: keep-all`, 390px에서는 표를 카드로 세로 배치한다.

| 경로 | route id | 접근 | 메뉴 | 내용 |
|---|---|---|---|---|
| `/jobs` | `a09.jobs` | 로그인 | system/20/jobs, 배지 `jobs.failed`(11.1 그대로) | 목록 |
| `/jobs/:jobId` | `a09.job` | 로그인 | 없음 | 상세(알림의 `target`) |
| `/posts/:postId/delete` | `a09.post-delete` | 로그인 | 없음 | 영구 삭제 확인(S5 추가 경로). A03 휴지통 목록의 "영구 삭제"가 이 경로로 보낸다 |

- 목록: `GET /jobs`(`limit` 50, cursor로 더 보기). 필터는 상태(전체·진행 중·확인 필요·실패·완료), 종류, `post_id`(쿼리 문자열로 유지). ADMIN에게만 "전체 사용자"(`scope=all`) 전환을 보인다. 열: 종류, 대상(글이면 `/posts/:id/edit` 링크, 없으면 ID 앞 8자), 상태, 진행 단계, 시도(`attempt/max_attempts`), 접수·갱신 시각, 조치. 활성 작업이 있으면 3초, 탭이 숨겨지면 15초 간격으로 다시 읽는다(10.4).
- 현황 차트(10.6): 목록 첫 쪽에 `breakdown=1`을 붙여 상태×종류 개수표를 함께 받고, 차트 조각이나 막대를 누르면 `state`·`kind` 필터가 걸린다.
- 상세: `GET /jobs/{id}`. 단계 목록(`steps`의 이름·상태·시각과 현재 `step`), 오류(`error.message`, `error.code`, `trace_id` 복사), 다음 재시도 시각(`next_attempt_at`), `blocked_by`가 있으면 앞 작업 링크, 확인 대기면 `review` 영역.
- 조치는 `allowed_actions`에 있는 것만 보이고 모두 확인 창을 거친다.

| 조치 | 확인 입력 | 요청 |
|---|---|---|
| 다시 시도 | 확인 창("같은 입력으로 다시 실행합니다") | `POST /jobs/{id}/retry` |
| 취소 | 확인 창. RUNNING이면 "이미 외부에 반영된 내용은 되돌리지 않습니다" 표시 | `POST /jobs/{id}/cancel`. RUNNING이면 `cancel_requested`를 "취소 요청됨"으로 표시 |
| 확인(해소) | `review.message`와 `review.details` 표, 비교 링크(`DRIVE_SYNC`·`VERSION_RESTORE`: `GET /posts/{id}/drive/remote`, 발행·철회: `GET /publish/remote`), `review.options`를 라디오로. `ABORT` 외의 선택은 "이 선택은 되돌릴 수 없습니다" 확인란을 켜야 제출된다 | `POST /jobs/{id}/resolve`(`decision`, `review.token`, 새 `idempotency_key`). 409 `A09_REVIEW_STALE`이면 다시 읽고 안내 |

- 선택지 문구는 종류별로 다르다(같은 `Decision` 값의 뜻이 종류마다 다르므로 화면이 표를 가진다): `DRIVE_SYNC`의 `KEEP_MINE` = "내 내용으로 덮어쓰기", `ACCEPT_REMOTE` = "Drive 내용 가져오기"; 발행·철회의 `KEEP_MINE` = "승인한 내용으로 진행"; `POST_DELETE`의 `ACCEPT_REMOTE` = "Drive 파일은 남기고 삭제 마치기", `RETRY` = "다시 시도"; 공통 `ABORT` = "그만두기".
- 문구(마이크로카피 기준). 상태: PENDING "대기 중", RUNNING "진행 중", RETRYING "재시도 대기", SUCCESS "완료", FAILED "실패", CANCELLED "취소됨", REVIEW_REQUIRED "확인 필요". 종류: DRIVE_SYNC "Drive 저장", ASSET_UPLOAD "자료 업로드", GITHUB_PUBLISH "GitHub 발행", GITHUB_UNPUBLISH "GitHub 발행물 삭제", VERSION_PRESERVE "버전 보존", VERSION_RESTORE "버전 복원", POST_DELETE "글 영구 삭제". 단계 이름은 화면의 표로 한국어로 바꾸고 표에 없으면 이름 그대로 보인다.
- 영구 삭제 화면(`/posts/:postId/delete`): 들어오면 `POST /posts/{id}/deletion-plan`. 보여 줄 것: 지워지는 것(본문·임시 저장·읽기 캐시, Drive 원본과 보존 버전 n개 → Drive 휴지통, 관계 n개, 자료 연결 n개), 남는 것(GitHub 발행물과 경로 목록, 이 글만 쓰던 자산 n개는 보관함에 남음), `unsynced` 경고, 차단 사유와 해당 작업 링크. 발행 기록이 있으면 대상마다 "GitHub 발행물도 삭제"(기본 꺼짐, 과거 commit에는 남는다는 안내). 제출 조건: 입력란에 `영구 삭제`를 그대로 입력. 제출하면 `POST /jobs`(`POST_DELETE`) → 고른 대상마다 `POST /jobs`(`GITHUB_UNPUBLISH`) → `/jobs/:jobId`로 이동. 토큰이 만료됐으면(409 `A09_DELETE_CONFIRM_INVALID`) 계획을 다시 받아 보여 준다.
- 필수 상태: 로딩, 빈 목록("진행한 작업이 없습니다"), 오류(재시도 버튼), 긴 제목(한 줄 말줄임 + 전체는 상세), 다른 사용자의 작업(404 안내), 삭제된 글을 가리키는 작업(링크 없이 ID).
- 화면 시험: 목록·필터·폴링, 조치별 요청과 409 처리, 확인 창의 입력 조건, 영구 삭제 흐름, desktop·390px 화면 확인.

## 20. A11 관리·모니터링·알림 계약 (AUD-P2-21, AUD-P2-30 일부, S5 계약 보강, 작성자 제안)

2026-12-12. A11(`backend/apps/adminops/`, `frontend/src/modules/a11/`)의 데이터 출처와 주인을 정한다. 스키마는 `Health`, `Log`, `LogPage`, `Backup`, `BackupPage`, `BackupManifest`, `Notification`, `NotificationPage`, `UserPatch`다. A11은 읽기 중심이고 서버 shell, Docker socket, 컨테이너 재시작, 백업·복원 실행은 하지 않는다(AUD-12, AUD-03).

### 20.1 소유 데이터, 의존 방향, 역할

| 테이블(이름은 제안) | 내용 |
|---|---|
| `EventLog` | `Log` 스키마의 필드(`kind` = `EVENT`·`AUDIT`). `(timestamp, id)` 색인, `trace_id`·`job_id` 색인 |
| `Notification` | `owner`, `kind`, `severity`, `title`, `message`, `target`, `job_id`, `dedupe_key`(소유자 안에서 unique, null 허용), `read_at`, `created_at` |
| `BackupRecord` | `Backup` 스키마의 필드. `id`(= `backup_id`) unique. 원본 manifest JSON(64 KiB 이하) |

- 의존 방향은 `A11 → A09-Core·A10·A00`이다. A11은 A03·A05·A06·A07·A08을 import하지 않고, 다른 모듈도 A11을 import하지 않는다. 다른 모듈의 사건은 두 통로로만 들어온다: ① 애플리케이션 로그 기록(20.3의 로그 handler) ② A09-Core의 작업 listener(19.7).
- 역할 규칙: `/admin/*`는 **ADMIN 전용**이다. 비로그인은 401 `AUTH_REQUIRED`, USER는 403 `PERMISSION_DENIED`(대상의 존재 여부와 무관하게 먼저 검사). 검사는 A11의 권한 클래스 하나(`IsAdmin`)가 A10의 principal로 하며 비활성 계정은 401이다. `/notifications*`는 로그인한 모든 역할이 자기 것만 본다(남의 것은 404).
- 관리자가 남의 작업을 보는 것은 `GET /jobs?scope=all`·`GET /jobs/{id}`(S1 그대로)이고, 재시도·취소 가능 여부는 서버가 준 `allowed_actions`를 따른다. A11은 작업 변경 operation을 따로 두지 않는다.

### 20.2 건강 상태 (`GET /admin/health`, A11-R03)

| 항목 | 출처 | 값 |
|---|---|---|
| `db`, `db_latency_ms` | `SELECT 1`(2초 한도) | `OK`·`FAILED`, 걸린 시간 |
| `processes`, `missing_processes`, `worker` | A09-Core `list_heartbeats()`(19.7) | `last_beat_at`이 45초 안이면 `OK`, 아니면 `STALE`. 기대 목록(`AIBW_EXPECTED_PROCESSES`, 기본 `worker,sync_scheduler,asset_scheduler`)에 있는데 행이 없으면 `missing_processes`. `worker`는 worker 행 중 하나라도 `OK`면 `OK`, 행은 있는데 모두 `STALE`이면 `FAILED`, 행이 없으면 `UNKNOWN` |
| `queue` | A09-Core `queue_stats()` | 상태별 수(전체 소유자, 내용 없음), 가장 오래된 PENDING의 대기 초 |
| `connections` | A10 `connection_summary()` | provider별 사용자 수. 외부 호출 없음 |
| `scope`, `cpu_pct`, `memory_bytes`, `memory_limit_bytes` | 응답하는 backend 컨테이너의 cgroup v2 파일(`/sys/fs/cgroup/cpu.stat`의 1초 간격 차이, `memory.current`, `memory.max`) | `scope=CONTAINER`. 파일을 읽지 못하면(cgroup v1, 컨테이너 밖 실행) 프로세스 값으로 `scope=APP`, 그것도 안 되면 null. host 수치는 주지 않는다 |
| `disk_total_bytes`, `disk_free_bytes`, `data_dir_bytes` | `shutil.disk_usage(AIBW_DATA_DIR)`, 디렉터리 합계(10분 캐시, 5초 안에 못 끝내면 null) | 관리 볼륨 기준 |
| `backup` | `BackupRecord`(20.4) | `BackupPage.summary`와 같은 값 |
| `log_sink` | 로그 handler의 계수기 | 방식과 버린 기록 수 |
| `status` | 위 값 | `db=FAILED` → `FAILED`. `STALE`·없는 프로세스, 백업 `FAILED`·`stale`, `log_sink.dropped > 0` 중 하나 → `DEGRADED`. 아니면 `OK` |

- 측정하지 못한 값은 null 또는 `UNKNOWN`이다. 0으로 채우지 않는다. 이 operation은 외부 서비스를 부르지 않고 Docker socket·host 경로를 쓰지 않는다.
- worker·scheduler의 CPU·메모리는 주지 않는다(다른 컨테이너의 cgroup은 읽을 수 없다). 살아 있는지는 heartbeat로만 판단한다.
- 화면은 30초마다 다시 읽는다(탭이 숨겨지면 멈춤).
- 처리기 수동 조치 `POST /admin/health/{process}/maintenance`(`process` = `worker`·`sync_scheduler`·`asset_scheduler`): ADMIN 전용이며 세션·CSRF 헤더가 필요하다(비로그인 401, USER 403, CSRF 누락 403 `CSRF_FAILED`). **독립 TEST 설치(`APP_ENV=TEST`)에서만** 열리고 그 밖의 환경은 403 `PERMISSION_DENIED`다. 본문은 `{"confirm": "<process>"}`이며 경로의 처리기 이름과 정확히 같아야 한다(모르는 처리기·다른 값·객체가 아닌 본문은 422 `VALIDATION_FAILED`, 아무것도 실행하지 않는다). 하는 일은 각 처리기의 정상 한 번 실행뿐이다: worker = 실행 기한이 만료된 작업 복구(`recover_expired`, 최대 100건), sync_scheduler = 기한이 된 Drive 동기화 접수, asset_scheduler = 기한이 된 자료 업로드 접수. 삭제·재시작·임의 명령은 없고 각 모듈의 공개 인터페이스만 부른다. 응답은 `{count}`, 실행마다 `AUDIT` 기록 `admin.maintenance.<process>`(`actor_id`, `details={process, count}`)를 같은 트랜잭션에 남긴다. 화면은 확인 창을 거친 뒤에만 호출한다.

### 20.3 로그 (`GET /admin/logs`, A11-R02)

**출처는 DB 테이블 `EventLog`다.** 컨테이너 stdout, 로그 파일, Docker API를 읽지 않는다. 웹 앱은 Docker socket 없이, 파일 경로 입력 없이 조회한다(경로 순회가 성립하지 않는다).

- 쓰는 쪽 ①: 로그 handler `apps.adminops.logsink.DbLogHandler`. `shared.logging.JsonFormatter`가 stdout에 쓰는 것과 같은 기록(`timestamp`, `level`, `module`, `trace_id`, `message`, `action`, `job_id`, `post_id`, `error_code`, `duration_ms`, `retry_count`, `method`, `path`, `status`)을 받아 저장한다. backend·worker·scheduler·관리 명령 모두 같은 설정을 쓴다. stdout 출력은 그대로 유지한다(`docker compose logs`는 운영자의 2차 수단).
- 저장 조건: `level >= WARNING`인 기록 전부, 그리고 `action`이 있는 INFO 기록. 단 `action == "http_request"`이고 `status < 400`인 요청 기록은 저장하지 않는다(화면 폴링으로 테이블이 차지 않게). DEBUG는 저장하지 않는다.
- 저장 방식: 기록을 프로세스 안의 한도 있는 대기열(1,000건)에 넣고 전용 스레드가 **자기 DB 연결(autocommit)**로 1초마다 묶어 쓴다. 요청 트랜잭션의 rollback이나 깨진 트랜잭션 상태의 영향을 받지 않는다. 대기열이 차거나 DB에 쓰지 못하면 그 기록을 버리고 계수기(`log_sink.dropped`)를 올리며 handler는 예외를 내지 않는다. 프로세스가 끝날 때 남은 것을 5초까지 쓴다. 설정 `AIBW_LOG_DB_MODE` = `thread`(기본) · `sync`(바로 쓰기, 시험용) · `off`.
- 쓰는 쪽 ②: A11의 작업 listener(19.7 `register_job_listener`)가 FAILED·REVIEW_REQUIRED·SUCCESS·CANCELLED 전이를 `module="a09"`, `action="job.<state 소문자>"`, `job_id`, `error_code`, `details={kind, attempt, review_reason}`으로 직접 적는다(전이와 같은 트랜잭션. 작업 실패가 handler 대기열 유실과 무관하게 남는다).
- 쓰는 쪽 ③ 감사 기록(`kind=AUDIT`, 트랜잭션 안에서 직접 저장): `admin.logs.read`(cursor 없는 첫 조회마다, `details`에 필터 요약), `admin.users.update`(바뀐 필드의 이전·이후 값), `admin.backups.read`, `backup.recorded`(관리 명령). `actor_id`는 감사 기록에만 값이 있다. 관리자가 남의 작업에 한 retry·cancel·resolve는 A09 view의 로그 기록(`job.admin_action`, 19.7)이 ①의 경로로 `EVENT`에 남는다.
- 가림 처리: 저장 전에 `shared.logging.redact_text`와 비밀 키 규칙을 다시 적용한다. 요청·응답 본문, 문서 내용, 토큰, 쿠키, 헤더는 저장하지 않는다. `message` 2,000자, `details` 8 KiB(예외 문자열은 4 KiB)에서 자른다. `path`는 쿼리 문자열을 뺀다.
- 조회: `(timestamp desc, id desc)`, `limit` 기본 50·최대 100. 필터 `kind`, `module`(정확히 일치), `process`(`backend`·`worker`·`sync_scheduler`·`asset_scheduler`·`command` 중 하나. 아니면 422), `level`(그 이상), `trace_id`, `job_id`, `error_code`, `action`(앞부분 일치), `from`(포함)·`to`(제외). 필터가 다른 요청에 cursor를 쓰면 422. 상세 화면은 목록 항목을 그대로 펼쳐 보인다(별도 operation 없음). `trace_id`를 누르면 같은 trace의 기록으로 거른다.
- 보관: `EVENT`는 30일 또는 200,000행(오래된 것부터), `AUDIT`는 180일. `register_periodic("a11.prune", …, every_seconds=86400)`로 지운다(19.7). 로그 테이블은 DB 백업에 들어간다.
- A00 로그 계약과의 관계: 줄 형식은 `JsonFormatter`가 기준이고 이 절은 그 기록을 DB에 한 번 더 싣는 규칙만 더한다. 시각은 저장할 때 UTC로 바꾼다.

### 20.4 백업 상태 (`GET /admin/backups`, A11-R04, AUD-P2-30)

- 백업의 실행은 A12 스크립트이고(21.5), 실행 주체는 운영 OS 사용자의 예약 작업 또는 수동이다. 웹 앱·worker는 백업을 실행하지 않는다.
- 결과가 A11로 들어오는 길은 하나다: 스크립트가 끝에 `docker compose … exec -T backend python manage.py record_backup`에 `manifest.json`을 표준 입력으로 넘긴다(A11 소유 명령). 명령은 `BackupManifest` 스키마로 검증하고, `environment`가 `APP_ENV`와 같아야 받으며, `backup_id`로 upsert한다(같은 내용 재전송은 무변화). 형식이 틀리면 exit 2와 사유를 출력한다. 백업 디렉터리를 컨테이너에 mount하지 않는다.
- 복원 시험 결과: `restore.sh`가 백업 디렉터리에 `restore-test.json`을 쓰고(21.6), 그 환경의 다음 `backup.sh` 실행 또는 `manage.py record_backup --restore-test`가 해당 `BackupRecord.restore_test`를 갱신한다. 운영 백업의 복원 시험 결과를 운영 DB에 적는 일은 사용자가 한다(에이전트는 PROD에 접근하지 않는다).
- 응답: `items`(실행별 기록, `(started_at desc, id desc)`, `limit` 기본 20·최대 100)와 `summary`. `summary.state`는 가장 최근 기록의 상태, 기록이 없으면 `UNKNOWN`. `stale`은 마지막 SUCCESS가 `stale_after_hours`(`AIBW_BACKUP_STALE_HOURS`, 기본 36)보다 오래됐을 때 true다.
- 화면 문구: PC가 꺼져 있던 동안은 백업이 돌지 않는다는 안내, "기록 없음"과 "실패"를 구분, 복원 시험을 한 적이 없으면 "복원 시험 안 함"으로 표시. 실행·복원 버튼은 없다.
- 응답과 기록에는 파일 경로·키·비밀이 없다(`location_label`은 운영자가 붙인 매체 이름).

### 20.5 사용자 관리 (`GET /admin/users`, `PATCH /admin/users/{id}`, A11-R01)

A10의 `list_users`·`update_user`를 그대로 부른다(12.1·12.4). A11은 사용자 테이블을 직접 읽거나 쓰지 않는다. 목록은 `limit` 기본 50. 변경은 `active`·`role`만이고 `A10_LAST_ADMIN` 규칙과 세션 무효화는 A10이 한다. 변경마다 감사 기록을 남긴다. 화면은 자기 자신의 비활성화 버튼을 숨기고, 서버 409의 `message`를 그대로 보인다. 사용자 생성·삭제는 없다.

### 20.6 알림 (`/notifications*`, A11-R04)

만드는 통로는 `apps/adminops/interfaces.py`다(C11-OBS).

```python
Severity = Literal["INFO", "WARNING", "ERROR"]
NotificationKind = Literal["JOB_FAILED", "JOB_REVIEW", "JOB_DONE", "BACKUP", "SYSTEM"]

def notify(owner_id: UUID, *, kind: NotificationKind, severity: Severity, title: str, body: str,
           target: str | None = None, job_id: UUID | None = None, dedupe_key: str | None = None) -> UUID | None: ...
# 같은 (owner, dedupe_key)가 있으면 만들지 않고 None. target은 "/"로 시작하는 같은 origin 경로만(아니면 ValueError).
def notify_admins(*, kind: NotificationKind, severity: Severity, title: str, body: str,
                  target: str | None = None, dedupe_key: str | None = None) -> int: ...   # 활성 ADMIN 모두에게
def unread_count(owner_id: UUID) -> int: ...
```

- MVP-A에서 알림을 만드는 것은 A11 자신뿐이다(다른 모듈은 A11을 import하지 않는다).

| 계기 | 받는 사람 | kind / severity | 제목 · 본문 · target |
|---|---|---|---|
| 작업이 FAILED로 전이(listener). `error.code = A09_SUPERSEDED`는 제외 | 작업 소유자 | `JOB_FAILED` / ERROR | "<종류 문구> 실패" · `error.message` · `/jobs/<id>`. 오류가 `A10_CONNECTION_*`이면 target은 `/settings/connections` |
| 작업이 REVIEW_REQUIRED로 전이 | 작업 소유자 | `JOB_REVIEW` / WARNING | "<종류 문구> 확인 필요" · `review.message` · `/jobs/<id>` |
| `GITHUB_PUBLISH`·`GITHUB_UNPUBLISH`·`VERSION_RESTORE`·`POST_DELETE`가 SUCCESS | 작업 소유자 | `JOB_DONE` / INFO | "<종류 문구> 완료" · 요약 한 줄 · `/jobs/<id>` |
| `record_backup`이 FAILED 기록을 받음 | 활성 ADMIN | `BACKUP` / ERROR | "백업 실패" · 실패 단계 · `/admin/backups` |
| 백업이 `stale`(주기 점검 `register_periodic("a11.backup_stale", …, 3600)`, `dedupe_key = backup-stale:<UTC 날짜>`) | 활성 ADMIN | `BACKUP` / WARNING | "최근 백업 없음" · 마지막 성공 시각 · `/admin/backups` |
| 프로세스 heartbeat가 5분 넘게 `STALE`(같은 주기 점검이지만 worker가 죽으면 돌지 않으므로 **backend가 `GET /admin/health`·`GET /notifications`를 처리할 때 1분에 한 번 이하로 점검**, `dedupe_key = process-stale:<name>:<UTC 날짜>`) | 활성 ADMIN | `SYSTEM` / ERROR | "작업 처리기가 멈춤" · 프로세스 이름과 마지막 신호 시각 · `/admin/health` |

- 종류 문구는 19.8의 표와 같다. 제목·본문에 글 제목과 본문 내용, 외부 응답 원문, 토큰을 넣지 않는다(A11은 A03을 읽지 않는다). `DRIVE_SYNC`·`ASSET_UPLOAD`·`VERSION_PRESERVE`의 성공은 알리지 않는다.
- listener가 만드는 알림은 전이와 같은 트랜잭션에 들어가므로 전이마다 정확히 하나다.
- 읽음: `POST /notifications/{id}/read`(멱등, 204), `POST /notifications/read-all`(204). `read`는 `read_at`이 있을 때 true다. `unread_count`는 필터·cursor와 무관한 그 사용자의 전체 수이고 `GET /notifications`의 `limit` 기본값은 20이다. A01 헤더는 60초마다(탭이 숨겨지면 멈춤) `GET /notifications?limit=10`을 읽는다.
- `Preferences`의 알림 설정이 꺼져 있어도 알림은 저장한다. 끄는 것은 헤더의 표시(배지·목록 자동 열림)뿐이며 그 처리는 A01이 한다.
- 보관: 읽은 뒤 30일, 읽지 않은 것은 90일, 사용자당 500개(넘으면 읽은 것 중 오래된 것부터). `a11.prune` 주기 작업이 지운다.
- 별도 메시징 수단(메일, 푸시)은 없다.

### 20.7 화면 (`frontend/src/modules/a11/`)

UX 목표: 관리자(실제로는 사용자 본인)가 "시스템이 지금 정상인지, 아니면 무엇을 해야 하는지"를 `/admin/health` 한 화면에서 알고, 이상이 있으면 한 번의 클릭으로 관련 로그·작업·백업 화면에 닿는다. 상태는 색만으로 구분하지 않고 문구를 함께 쓴다. 터치 대상 44px, 대비 AA, `word-break: keep-all`, 390px에서 표는 카드로 세로 배치.

| 경로 | route id | 접근 | 메뉴(그룹/순서/아이콘) | 조회 |
|---|---|---|---|---|
| `/admin/logs` | `a11.logs` | ADMIN | system/30/logs(11.1 그대로) | `GET /admin/logs` |
| `/admin/health` | `a11.health` | ADMIN | system/32/health | `GET /admin/health`(30초마다. CPU·메모리·DB 응답 시간의 선 그래프는 서버 이력이 아니라 화면을 연 뒤 브라우저가 모은 값, 최대 1시간), `GET /admin/backups`(백업 크기 그래프. 조회마다 감사 기록이 남으므로 화면을 열 때 한 번), 실패·확인 필요 작업은 `/jobs?scope=all`로 링크 |
| `/admin/users` | `a11.users` | ADMIN | system/34/users | `GET /admin/users`, `PATCH /admin/users/{id}` |
| `/admin/backups` | `a11.backups` | ADMIN | system/36/backup | `GET /admin/backups` |

- 11.1 표에 대한 S5 추가다(route의 `roles`는 `["ADMIN"]`. USER에게는 메뉴가 보이지 않고 직접 URL은 A01의 권한 없음 화면).
- 필수 상태: 로딩, 빈 목록(로그 없음, 백업 기록 없음 → "백업을 한 번도 기록하지 않았습니다"와 21.5 안내), 오류와 재시도, `UNKNOWN`·null은 "측정 불가"로 표시(0%로 보이지 않게), 아주 긴 메시지(접기), 403.
- 시스템 상태 화면: 전체·DB·작업 처리기 요약과 확인할 일, CPU·메모리·DB 응답 시간 선 그래프, 작업 대기열 막대(누르면 `/jobs?scope=all&state=…`), 디스크 사용량, 최근 백업 크기 그래프, 외부 연결 수(문구), 같은 값을 글자로 보는 "표로 보기", 백그라운드 처리기 목록(신호·경과·최근 로그 3건·"상세 및 조치" 펼침, 조치는 확인 창 필수). `#h-proc`로 처리기 카드에 바로 이동한다. 작업 상세(ADMIN, FAILED)는 "실패 원인 확인" 영역에서 `GET /admin/logs?job_id=…&level=WARNING`의 최근 경고·오류를 보여 준다.
- 로그 화면: 필터(종류, 수준, 처리기, 모듈, 기간, trace ID, 작업 ID, 오류 코드), 항목 펼치기, `trace_id`·`job_id` 링크. 시각은 KST로 표시한다.

### 20.8 시험 추적과 통합자에게 넘기는 공통 변경

A11-R01(USER 403·비로그인 401·ADMIN 200을 모든 `/admin/*`에, 사용자 목록·변경·`A10_LAST_ADMIN`·감사 기록, 남의 알림 404), A11-R02(필터 각각, cursor 오용 422, handler의 저장 조건·가림·길이 제한, rollback된 요청의 로그가 남는지, 대기열 초과 시 `dropped`, 조회의 감사 기록), A11-R03(heartbeat OK·STALE·없음, DB 실패, cgroup 읽기 실패 시 null, 가짜 0 없음), A11-R04(`record_backup` 정상·형식 오류·환경 불일치·재전송, `stale` 계산, 실패·`stale` 알림과 중복 방지, 작업 전이별 알림, 읽음·모두 읽음·보관 정리). 알림은 실제 작업 전이(시험용 실행기)로 만든다.

공통 영역 변경(A11이 직접 고치지 않고 통합자가 반영):

- `backend/config/settings.py`의 `LOGGING`: handler `db`(`apps.adminops.logsink.DbLogHandler`)를 더하고 `root`·`django`·`django.request`·`apps`·`shared` logger에 붙인다. 설정 `AIBW_LOG_DB_MODE`, `AIBW_EXPECTED_PROCESSES`, `AIBW_BACKUP_STALE_HOURS`.
- A11이 가진 관리 명령: `record_backup`(20.4), `verify_restore`(21.6), `check_runtime`(21.7). 모두 `apps/adminops/management/commands/`에 둔다.
- 기획서의 소유 범위 초안(`backend/apps/monitoring/`, `frontend/src/modules/admin/`)은 PLAN의 실제 폴더(`backend/apps/adminops/`, `frontend/src/modules/a11/`)로 읽는다.
- `docs/contracts/module-registry.ts`는 바꾸지 않는다(`IconKey`에 `users`·`health`·`backup`이 이미 있다).

## 21. A12 통합 검증·환경·배포 계약 (AUD-03, AUD-12, AUD-P2-19, AUD-P2-30, AUD-P2-31, S5 계약 보강, 작성자 제안)

2026-12-12. A12가 만드는 파일과 그 동작을 정한다. 에이전트는 TEST·STAGING에서만 스크립트를 실행하고, PROD의 배포·복원·OS 사용자 생성은 사용자가 한다(AUD-12, AUD-03). 이 절의 수치와 도구 선택은 작성자 제안이며 실제 PC에서 검증한 뒤 확정한다.

### 21.1 산출물과 소유

| 경로 | 내용 |
|---|---|
| `compose.staging.yaml`, `compose.prod.yaml` | 환경별 override(21.2) |
| `.env.staging.example`, `.env.prod.example` | 비밀이 아닌 값의 틀. 실제 env 파일과 비밀 파일은 Git에 넣지 않는다 |
| `scripts/ops/common.sh` | 공통 인자·사전 확인·종료 코드(21.4) |
| `scripts/ops/backup.sh`, `restore.sh`, `deploy.sh`, `rollback.sh`, `smoke.sh` | 21.5~21.7 |
| `scripts/ops/verify_local_only.sh`, `verify_isolation.sh` | 21.3, INT-16·INT-21 |
| `scripts/ops/install_backup_task.ps1` | Windows 작업 스케줄러 등록 틀(사용자가 운영 계정에서 실행) |
| `scripts/check_coverage.py` | 21.9의 커버리지 판정 |
| `tests/e2e/` | Playwright 시험(21.8) |
| `docs/ops/RUNBOOK.md`, `PROD_ISOLATION.md`, `RELEASE_CHECKLIST.md`, `docs/ops/releases/<version>.json` | 절차서와 릴리스 기록(비밀 없음) |
| `.github/workflows/ci.yml` | 21.9의 작업 추가(공통 파일, 통합자가 반영) |

A12는 `backend/apps/*`와 `frontend/src/modules/*`를 고치지 않는다. A12 산출물은 별도 검증 세션이 검토한다(AUD-12).

### 21.2 환경 표 (AUD-P2-31)

호스트는 Windows 11 + Docker Desktop(WSL2 backend)을 전제로 한다(현재 개발 PC 기준. 다른 OS면 21.3의 검증 명령만 바뀐다). 스크립트는 Git Bash의 bash로 실행한다.

| 항목 | TEST | STAGING | PROD |
|---|---|---|---|
| Compose 프로젝트(`-p`) | `aibw-test` | `aibw-staging` | `aibw-prod` |
| 파일 | `compose.yaml` + `compose.test.yaml` | `compose.yaml` + `compose.staging.yaml` | `compose.yaml` + `compose.prod.yaml` |
| env 파일 | `.env.test`(`make_env_test.py`가 생성) | `.env.staging`(저장소 폴더, Git 제외) | 저장소 밖 운영 계정 전용 폴더의 `prod.env`(`AIBW_PROD_ENV_FILE`로 지정) |
| 웹 포트(127.0.0.1만) | `18580` | `8081` | `8080` |
| `APP_ENV` / 쿠키 접두사 | `TEST` / `aibw_test_` | `STAGING` / `aibw_staging_` | `PROD` / `aibw_prod_` |
| `AIBW_EXTERNAL_MODE` | `fake` | `real`(시험 계정·폴더·저장소) | `real` |
| `AIBW_PUBLIC_ORIGIN` | `http://127.0.0.1:18580` | `http://127.0.0.1:8081` | `http://127.0.0.1:8080` |
| 볼륨 | `aibw-test_db-data`, `aibw-test_app-data` | `aibw-staging_*` | `aibw-prod_*` |
| 비밀 | env 값(시험 전용) | 파일(Compose `secrets`) | 파일(Compose `secrets`, 운영 계정만 읽음) |
| 이미지 | 그 자리에서 build | build 후 `aibw-backend:<version>`·`aibw-frontend:<version>` 태그, 이미지 ID를 릴리스 기록에 적음 | **build 없음.** STAGING에서 검증한 이미지 ID만 사용 |
| migration | backend 시작 때 자동 | `deploy.sh`가 실행 | `deploy.sh`가 실행(사용자) |
| 자원 한도(초기값) | 현행 `compose.test.yaml` | backend 1.0 CPU·768M, worker 0.5·512M, scheduler 각 0.25·256M, rag 1.0·512M, db 1.0·1G, frontend 0.5·128M | STAGING과 같음 |
| 재시작 정책 | 현행 | `unless-stopped` | `unless-stopped` |
| 에이전트 실행 | 허용 | 허용 | 금지 |

- 세 환경 모두 `frontend`만 `127.0.0.1:<port>:8080`으로 publish한다. `db`·`backend`·`worker`·scheduler·`rag`는 publish가 없다. `0.0.0.0`·`::` publish, 터널, 포트 전달을 쓰지 않는다. IPv6(`::1`)는 publish하지 않는다.
- worker replica는 1이다(19.3). TEST 프로젝트를 여러 개 띄워야 할 때(에이전트 병렬 작업)는 `-p aibw-test-<이름>`과 `AIBW_HTTP_PORT=185xx`(18581~18599)를 쓴다. 백엔드 단위 시험은 기존 `compose.testdb.yaml`(55480)과 `POSTGRES_DB=aibw_test_<app>` 규칙을 그대로 쓴다.
- 비밀 파일(STAGING·PROD): `django_secret_key`, `postgres_password`, `token_enc_keys`, `google_client_secret`, `github_client_secret`. Compose `secrets`로 `/run/secrets/<name>`에 넣고 `DJANGO_SECRET_KEY_FILE`, `POSTGRES_PASSWORD_FILE`, `AIBW_TOKEN_ENC_KEYS_FILE`(12.4에 이미 있음), `AIBW_GOOGLE_CLIENT_SECRET_FILE`, `AIBW_GITHUB_CLIENT_SECRET_FILE`로 읽는다. `db` 서비스는 postgres 이미지의 `POSTGRES_PASSWORD_FILE`을 쓴다. STAGING·PROD는 비밀이 env 값으로 들어오면 시작을 거부한다(`*_FILE`만 허용). 이 읽기 규칙은 `backend/config/env.py`의 변경이 필요하다(통합자).
- 같은 산출물의 승격: 이미지 저장소가 없으므로 "같은 산출물"은 **이미지 ID(`sha256:…`)가 같다**는 뜻으로 정한다. `compose.prod.yaml`은 `image: ${AIBW_BACKEND_IMAGE}`·`${AIBW_FRONTEND_IMAGE}`(이미지 ID)를 쓰고 `build`를 두지 않는다. 릴리스 기록에 적힌 ID와 다르면 `deploy.sh`가 거부한다.
- 걸림돌(통합자·A01 변경 필요): 지금 frontend 이미지는 build 인자 `VITE_CSRF_COOKIE_NAME`으로 환경별 쿠키 이름을 박아 넣으므로 STAGING 이미지를 PROD에 쓸 수 없다. 해결안: 화면이 시작할 때 `GET /health`의 `environment`로 `aibw_<env>_csrftoken`을 정하고(또는 `GET /auth/csrf` 본문의 토큰만 쓰고) build 인자를 없앤다. 이 변경 전까지는 backend 이미지만 같은 ID로 승격하고 frontend는 같은 commit에서 환경별로 build한 사실을 릴리스 기록에 적는다(그만큼 "같은 산출물" 요건이 약해진다).
- 누락 확인(통합자): 15.3의 `run_asset_scheduler`를 실행하는 서비스가 `compose.yaml`에 없다. `asset-scheduler` 서비스를 더하거나 한 scheduler 프로세스가 둘을 돌게 해야 한다(20.2의 기대 프로세스 목록과 맞춘다).

### 21.3 로컬 전용 검증과 운영 격리 (AUD-03, INT-16, INT-21)

`verify_local_only.sh --env <ENV>`(에이전트는 TEST·STAGING, PROD는 사용자):

| 검사 | 합격 |
|---|---|
| `docker compose -p <project> ps --format json`의 publish 목록 | `frontend`의 `127.0.0.1:<port>` 하나뿐 |
| 각 컨테이너 `docker inspect`의 `HostConfig.PortBindings` | `HostIp`가 `127.0.0.1`뿐, `db`·`backend`·`worker`·scheduler는 비어 있음 |
| host의 수신 주소(`netstat -ano`에서 그 포트) | `127.0.0.1`만. `0.0.0.0`·`[::]`·LAN 주소 없음 |
| host의 LAN IPv4 주소마다 `curl http://<LAN 주소>:<port>/api/v1/health` | 연결 실패 |
| `curl -H "Host: example.com" http://127.0.0.1:<port>/api/v1/health` | 400 |
| `GET /api/v1/health`의 `environment` | 그 환경 이름 |
| 다른 환경의 세션 쿠키로 `GET /auth/me` | 401 |

다른 기기에서의 접속 시도는 사용자가 한 번 확인해 릴리스 기록에 적는다(스크립트로는 같은 PC의 LAN 주소까지만 본다).

운영 격리(AUD-03). 원칙: 개발 에이전트는 권한이 제한된 별도 OS 사용자로 실행하고, PROD의 파일·DB·볼륨·백업·env·비밀·**Docker 엔진**에 닿지 못해야 한다. 프로젝트 이름·포트 분리는 보안 경계가 아니다.

- 절차서 `docs/ops/PROD_ISOLATION.md`(A12 작성, 실행은 사용자): ① 운영 전용 Windows 계정(운영자)과 개발 계정(에이전트 실행용, 관리자 아님)을 나눈다 ② PROD env·비밀 파일·백업 폴더는 운영자 계정만 읽도록 ACL을 건다 ③ **Docker 엔진을 나눈다** ④ 운영자 계정의 작업 스케줄러에 백업을 등록한다 ⑤ `verify_isolation.sh`를 개발 계정에서 실행한다.
- ③의 방법은 사용자 결정이 필요하다. Docker Desktop은 `docker-users` 그룹의 사용자가 같은 엔진을 완전히 제어하므로, 두 계정이 같은 엔진을 쓰면 격리가 성립하지 않는다. 선택지: (가) PROD는 운영자 계정의 Docker Desktop, 개발 계정은 `docker-users`에 넣지 않고 자기 WSL 배포판 안의 별도 Docker 엔진으로 TEST·STAGING을 돌린다 (나) PROD를 별도 VM에 둔다 (다) 격리 없이 규칙으로만 운영한다(이 경우 "운영 준비 완료"로 표시하지 않는다). 어느 것이 이 PC에서 실제로 되는지는 확인하지 못했다.
- `verify_isolation.sh`(개발 계정에서 실행, 읽기·거부 확인만 하고 아무것도 바꾸지 않는다): PROD env 파일·비밀 폴더·백업 폴더 읽기 → 거부, 그 폴더에 임시 파일 만들기 → 거부, `docker compose -p aibw-prod ps`·`docker volume inspect aibw-prod_db-data`·`docker ps`에 PROD 컨테이너가 보이는지 → 보이지 않거나 거부, PROD DB 접속(publish가 없으므로 `docker exec` 경로) → 불가, `AIBW_TOKEN_ENC_KEYS_FILE` 대상 읽기 → 거부. 결과를 항목별 PASS·FAIL로 출력하고 하나라도 FAIL이면 exit 5다. 컨테이너 중지·삭제는 "시도"하지 않고 엔진에 닿는지로 판정한다(실제 PROD 대상 파괴적 시험 금지).
- 이 스크립트가 통과하기 전에는 PROD를 만들지 않는다. TEST에서는 스크립트의 판정 논리만 가짜 경로로 시험한다(실제 두 계정이 필요한 부분은 미검증으로 적는다).

### 21.4 스크립트 공통 규칙 (AUD-12)

- 모든 운영 스크립트는 `--env TEST|STAGING|PROD`가 필수이고 기본값이 없다. 시작할 때 대상 환경, 프로젝트, 버전·이미지 ID, 마지막 백업 시각, 영향 범위(멈추는 서비스, 바뀌는 데이터)를 출력한다.
- `--env PROD`는 다음을 모두 만족해야 진행한다: 대화형 터미널(표준 입력이 tty), 환경 변수 `AIBW_AGENT`가 없음, `--i-am-the-operator` 인자, 화면에 나온 확인 문구(`PROD <작업 이름>`)를 그대로 입력. 하나라도 아니면 exit 3이고 아무것도 하지 않는다. 에이전트 세션은 `AIBW_AGENT=1`을 설정해 둔다(PLAN 공통 규칙에 추가할 항목).
- 데이터를 지우는 동작(`restore.sh`의 DB 교체, `rollback.sh --restore-backup`)은 대상 환경의 직전 백업이 1시간 안에 있어야 하고(없으면 먼저 만든다) 확인 문구를 한 번 더 받는다.
- 종료 코드: 0 성공, 2 사용법 오류, 3 사전 확인 거부, 4 단계 실패, 5 검증 실패. 단계마다 한 줄 JSON(`{"step","status","at"}`)을 표준 출력에 쓰고, 비밀 값·env 파일 내용은 출력하지 않는다.
- 스크립트는 `docker volume rm`·`docker system prune`·`down -v`를 쓰지 않는다(`restore.sh`가 TEST·STAGING의 대상 볼륨 내용을 비우는 것만 예외이며 PROD에서는 사용자 확인 뒤).

### 21.5 백업 (AUD-P2-30, A12-R05)

`backup.sh --env <ENV> --dest <백업 폴더> [--label <매체 이름>]`:

1. 사전 확인: 프로젝트 실행 중, `--dest` 쓰기 가능, 여유 공간(직전 백업 크기의 2배).
2. DB: `docker compose exec -T db pg_dump --format=custom --no-owner` → `db.dump`. 표별 행 수와 앱별 마지막 migration을 함께 뽑는다.
3. 자료: `docker compose exec -T backend tar -C /data -cf - .` → `data.tar`(업로드 자산, TEST의 fake 저장소). DB를 먼저, 자료를 나중에 뜬다(자산 파일은 내용 주소라 나중에 늘어난 파일은 복원에 해가 없다).
4. 암호화: STAGING·PROD는 `age` 공개 키(`AIBW_BACKUP_AGE_RECIPIENT_FILE`)로 두 파일을 암호화한다(`*.age`). 키가 없으면 exit 3(평문 백업은 `--allow-plaintext`를 명시한 TEST만). 개인 키는 백업 매체에 두지 않는다.
5. `SHA256SUMS`와 `manifest.json`(`BackupManifest`)을 쓴다. 실패해도 `state=FAILED`, `error.step`을 채워 쓴다.
6. `manage.py record_backup`으로 A11에 기록한다(20.4). 대기 중인 `restore-test.json`이 있으면 함께 기록한다.
7. 보관 정리: 일간 7개 + 주간 4개(주마다 가장 최근 것)의 SUCCESS를 남긴다. 가장 최근 SUCCESS는 항상 남기고, FAILED 폴더는 7일 뒤 지운다. `--dest` 아래 그 환경 폴더 밖은 건드리지 않는다.

- 배치: `<dest>/<env 소문자>/<backup_id>/{db.dump[.age], data.tar[.age], manifest.json, SHA256SUMS}`. `backup_id` = `<UTC yyyymmddThhmmssZ>-<env>-<난수 8자>`.
- **백업에 넣지 않는 것**: 토큰 암호화 키(`token_enc_keys`), env·비밀 파일, `age` 개인 키. 이들은 운영자가 DB 백업과 다른 매체에 따로 보관한다(절차서의 "키 보관" 항목). 키를 잃으면 외부 연결만 다시 하면 된다(12.4).
- 실행 주체: 운영자 계정의 Windows 작업 스케줄러(매일 03:00, "놓친 실행은 켜진 뒤 바로 실행"). 앱의 worker는 백업을 실행하지 않는다. PC가 꺼져 있으면 돌지 않고 A11이 `stale`로 알린다(20.6). 복구 시점 목표 24시간은 PC가 켜져 있던 날 기준이다.
- 백업 위치는 PROD 디스크와 다른 매체여야 한다(사용자 결정, 21.10). TEST·STAGING의 기본 위치는 `backend/var/backups/`(Git 제외)다.
- Drive 원본·보존 버전의 별도 복사본과 GitHub 저장소 사본은 이 스크립트가 만들지 않는다. Drive가 원본 저장소이고 DB 백업이 대응 정보를 가진다. DB를 잃고 백업도 없을 때의 마지막 수단은 `rebuild_posts_from_drive`(13.4)다. 별도 복사본이 필요한지는 사용자 결정으로 남긴다.

### 21.6 복원 (INT-17, A12-R05)

`restore.sh --env TEST|STAGING --from <백업 디렉터리> [--age-identity <개인 키 파일>]`. `--env PROD`는 21.4의 조건을 만족한 사용자만 실행한다. 에이전트는 운영 백업 파일에 접근하지 않는다.

1. 검사: `SHA256SUMS` 일치, `manifest.format_version == 1`, `state == SUCCESS`, manifest의 migration이 대상 이미지의 migration과 같거나 앞선 것(대상보다 **새** 스키마의 백업은 거부).
2. 대상 환경의 backend·worker·scheduler·frontend를 멈춘다(`db`는 유지).
3. 복호화 → 대상 DB를 비우고 `pg_restore --no-owner --exit-on-error` → `/data`를 비우고 `data.tar`를 푼다.
4. `migrate`(백업이 대상보다 옛 스키마일 때).
5. 백업의 환경과 대상 환경이 다르면(예: PROD 백업을 STAGING에) **외부 쓰기 차단**: `manage.py quarantine_connections`(19.7)로 저장된 외부 자격 증명을 모두 지운다. 복원된 환경이 운영 Drive 폴더·운영 저장소에 쓰지 못하게 하기 위해서다. A05의 환경 표시(`aibw_env`) 검사가 2차 방어다.
6. 서비스를 올리고 검증(`manage.py verify_restore --manifest -`, A11 소유 명령): 표별 행 수가 manifest와 같음, 자산 행마다 로컬 파일이 있고 SHA-256이 같음(전수), 게시글 읽기 캐시·대응 행의 수 일치, `GET /health` OK, (같은 환경 복원이고 키 파일을 줬을 때) 저장된 토큰의 복호화 성공 수.
7. 결과를 백업 디렉터리의 `restore-test.json`(`{state, tested_at, target_environment, checks[]}`)에 쓰고 요약을 출력한다. 검증 실패는 exit 5다.

- 월 1회 복원 시험은 STAGING(또는 임시 프로젝트 `aibw-restore`)에서 한다. CI와 TEST에서는 "TEST에서 만든 백업 → 임시 프로젝트에 복원 → 검증" 왕복을 자동으로 돈다(21.9).
- 복구 시간 목표 2시간은 실측 전이다.

### 21.7 배포와 되돌리기 (INT-18, A12-R04)

`deploy.sh --env <ENV> --version <version>`:

1. 사전 확인: 작업 트리가 깨끗하고 `<version>` 태그(또는 commit)와 같음, env·비밀 파일 존재, `check_stubs.py --mode staging` 통과(STAGING·PROD), 릴리스 기록 `docs/ops/releases/<version>.json` 확인. STAGING: 이미지를 build하고 이미지 ID를 기록에 적는다. PROD: 기록에 `staging.verified == true`이고 기록된 이미지 ID가 로컬에 있어야 한다(없거나 다르면 exit 3).
2. 백업: PROD는 필수(1시간 안의 SUCCESS가 없으면 `backup.sh`), STAGING은 기본 실행.
3. migration 계획(`migrate --plan`)을 출력하고 기록에 적는다. 되돌릴 수 없는 migration(삭제·형 변환)이 있으면 `reversible=false`로 표시한다(릴리스 작성자가 기록에 적고 스크립트가 확인 문구를 한 번 더 받는다).
4. worker·scheduler를 멈추고(30초 유예) backend·frontend를 멈춘다 → `docker compose run --rm backend python manage.py migrate --noinput` → 새 이미지로 `up -d`.
5. 건강 확인(120초 한도): `GET /api/v1/health`가 200, `environment`·`version` 일치, `manage.py check_runtime`(A11 소유: DB, 기대 프로세스의 heartbeat가 45초 안)이 0으로 끝남. 이어서 `smoke.sh`(로그인 → 글 만들기 → 임시 저장 → 읽기 → 휴지통; TEST·STAGING만 쓰기 수행, PROD는 읽기 전용 확인만).
6. 실패하면: migration이 없었거나 `reversible=true`면 직전 버전 이미지로 자동으로 되돌린다(`rollback.sh`와 같은 경로). `reversible=false`면 서비스를 멈춘 채 exit 4로 끝내고 "2단계 백업으로 복원" 절차를 안내한다(PROD의 복원은 사용자 결정).
7. 릴리스 기록의 환경 항목(`deployed_at`, `result`, `image_ids`, `backup_id`, `migrations`)을 갱신한다.

`rollback.sh --env <ENV> --to <version>`: 그 버전의 이미지 ID가 로컬에 있어야 한다. 현재 DB 스키마가 그 버전보다 앞서 있고 `reversible=false`면 거부하며, `--restore-backup <backup_id>`(데이터가 그 시점으로 돌아간다는 확인 문구)를 줘야 진행한다. 이전 버전의 이미지는 최근 3개를 지우지 않는다.

릴리스 기록(`docs/ops/releases/<version>.json`): `version`, `git_commit`, `image_ids`, `migrations{from,to,reversible}`, `checks`(check.sh·E2E·STAGING 검증 보고서 경로와 결과), `staging{deployed_at, verified, verified_by}`, `prod{approved_by, deployed_at, backup_id, result}`, `unverified[]`. 비밀·경로를 넣지 않는다.

### 21.8 E2E 범위 (A12-R02, A12-R03)

Playwright(`tests/e2e/`, Chromium, 1280×800과 390×844 두 화면 크기)로 Docker TEST(`aibw-test`, `AIBW_EXTERNAL_MODE=fake`)에 대해 실행한다. 시험 계정은 `manage.py create_admin`으로 만들고, 외부 실패는 `docker compose exec backend python manage.py fake_drive_fault|fake_github_fault`(19.7)로 넣는다. 상태는 화면과 API 호출로만 만든다(DB에 최종 상태를 직접 넣지 않는다).

| 구분 | INT |
|---|---|
| TEST에서 자동 실행(E2E 또는 스크립트) | INT-01(이메일 로그인, fake Google 로그인·미연결 계정 거부), 02, 03, 04, 05, 08, 09(fake 실패 주입, worker 강제 종료), 10, 11, 12, 13(fake의 401·429·403·외부 수정), 14, 15, 16(`verify_local_only.sh`), 17(백업 → 임시 프로젝트 복원), 18(TEST 프로젝트에 배포·되돌리기), 19, 22(fake Drive의 파일 ID·개수), 23, 24, 25, 26(변환기 일치 시험은 기존 check에 있음) |
| STAGING에서 실계정으로(사용자가 시험 계정 준비 뒤) | INT-06, INT-07, INT-20, INT-01의 실제 Google 동의, INT-13의 실제 응답 코드, AUD-01 저장소 화면 표시 |
| 사용자만 할 수 있음 | INT-21(두 OS 계정, `verify_isolation.sh`), INT-27(저장소 설정 확인), PROD 배포·복원 |

A13은 `ask.spec`이 맡는다(22.9). AI 프로그램이 없는 CI에서도, 있는 PC에서도 같은 시험이 통과해야 한다.

핵심 여정 하나(`journey.spec`)는 처음부터 끝까지 실제 상태 전이로 지난다: 로그인 → 새 글 → 편집·자동 저장 → 이미지 업로드 → Drive 동기화 완료 표시 → 발행 미리보기·승인 → 발행 완료 → 관계 추가 → 휴지통 → 영구 삭제(발행 기록 유지 확인) → 철회. 음성 사례: 다른 사용자의 글·작업·알림 접근 404, USER의 `/admin/*` 403, 만료된 삭제 토큰, 같은 `idempotency_key` 재전송, 비활성화된 계정의 다음 요청 401.

### 21.9 CI 추가와 커버리지 정의 (AUD-P2-19)

CI(`ci.yml`)에 더할 작업: ① `e2e`(Compose TEST를 띄우고 Playwright 실행, 실패 시 trace·화면 보관) ② `ops`(`shellcheck scripts/ops/*.sh`, TEST 백업 → 복원 왕복, `verify_local_only.sh --env TEST`, `BackupManifest` 검증) ③ backend·frontend 작업에 커버리지 판정. CI는 운영 PC·운영 데이터·실계정 비밀에 접근하지 않는다.

커버리지(수치 80%·90%는 확정값, 아래는 측정 정의):

| 항목 | 정의 |
|---|---|
| 도구 | backend: `pytest --cov=apps --cov=shared`(line). frontend: Vitest v8 coverage(line), 대상 `frontend/src/**`와 `packages/converter/src/**` |
| 제외 | `migrations/`, `tests/`·`*.test.*`·`__tests__/`, `manage.py`, `config/asgi.py`·`wsgi.py`, 타입 선언만 있는 파일, `registration.ts`. `fake_*` 어댑터와 실제 어댑터는 제외하지 않는다 |
| 90% 대상(저장·복구·인증·권한) | backend: `apps/accounts/**`, `apps/jobs/**`, `apps/posts/**`, `apps/drive/**`, `apps/adminops/permissions*`. frontend: A02의 자동 저장·복구 버퍼, A10의 세션·CSRF 처리, A01의 이탈 경고(정확한 glob은 `scripts/check_coverage.py`의 목록에 두고 변경은 검토 대상) |
| 80% 대상 | 위를 뺀 나머지 전부 |
| 판정 단위 | 두 그룹 각각의 합계가 기준 이상이어야 한다. 앱(모듈)별 수치는 보고서에 적고, 어느 앱이든 70% 아래면 실패 |
| 필수 시험 | 각 기획서 4절의 `Axx-Rxx`에 연결된 자동 시험과 21.8의 "TEST에서 자동 실행" 항목. skip·xfail은 `tests/SKIP_ALLOWLIST.md`에 사유와 함께 적힌 것(실계정 필요 항목)만 허용하고 그 밖의 skip이 있으면 CI가 실패한다 |

### 21.10 릴리스 점검표와 미검증 항목

릴리스 점검표(`docs/ops/RELEASE_CHECKLIST.md`의 뼈대): `scripts/check.sh --audit` 통과 · 커버리지 판정 통과 · `check_stubs --mode staging` 통과 · E2E(TEST) 통과 · STAGING 배포와 `smoke.sh` · STAGING 실계정 시험(INT-06·07·20) 결과 또는 "미검증" 표시 · `verify_local_only.sh` 통과 · 백업 → 복원 시험 통과 · 되돌리기 시험 · 의존성 취약점 high 이상 없음 · 독립 검증 세션의 검토 보고 · 릴리스 기록 작성 · (PROD) `verify_isolation.sh` 통과, 키 보관 확인, 사용자 승인과 직접 실행.

검증하지 못하는 것(문서로 대체하지 않고 "미검증"으로 기록): 실제 Google·GitHub 계정이 필요한 모든 것(OAuth 동의, Drive·GitHub 실제 응답, 저장소 화면 표시), 두 OS 계정이 필요한 운영 격리, 이 PC의 Docker Desktop에서 엔진을 나누는 방법, 다른 기기에서의 접속 차단, 절전 복귀 뒤의 실제 동작, 복구 시간·시점 목표의 실측, GitHub 저장소의 병합 보호 설정(AUD-04).

사용자 결정이 필요한 것: 백업 매체와 암호화 도구(`age` 제안), 백업 실행 주체(작업 스케줄러 제안), Drive 원본의 별도 복사본 여부, 운영 격리의 엔진 분리 방법, STAGING 시험 계정·폴더·저장소.

## 22. A13 내 글에 물어보기 계약 (사용자 결정 B-10~16, 세부는 작성자 제안)

2026-12-26, OpenAPI 0.8.0. 2026-12-28, 0.9.0: 이어서 묻기와 대화 보관(22.10). 2026-12-30, 0.10.0: RAG 실험실(22.11). 0.11.0: 승인하고 켜기, RAG 고르기(22.12). 0.12.0: 3D 장면의 두 주소를 뺐다. 자기가 쓴 글에 대해 물으면, 글에서 찾아 AI가 답하고 근거가 된 글을 함께 보인다. 기획과 고른 까닭은 [`../planning/B01_WORKSPACE_LINK.md`](../planning/B01_WORKSPACE_LINK.md)에 있다. 스키마는 `AskWrite`·`AskAnswer`·`AskSource`·`AskReady`·`AskSceneRequest`·`AskScene`·`AskFixedScene`·`AskConversation`·`AskConversationPage`·`AskConversationDetail`·`AskTurn`, 실험실의 `LabRecipe`·`LabTryRequest`·`LabTry`·`LabView`·`LabExamRequest`·`LabExam`·`LabAnswerRequest`·`LabAnswer`, RAG의 `AskRag`·`AskRags`·`RagProfile`·`RagWrite`·`RagPatch`·`AskSettingWrite`다. 폴더는 `backend/apps/ask/`, `frontend/src/modules/a13/`, `rag/aibw_rag/workspace/`이고, 다른 화면이 쓰는 들어가는 길은 `frontend/src/shared/ask.ts`·`shared/ui/AskBox.tsx`에 둔다.

### 22.1 소유 데이터와 의존 방향

- A13은 물어본 대화를 테이블 둘(`Conversation`·`Turn`, 22.10)에, 만든 RAG와 켜고 끈 설정을 테이블 둘(`RagProfile`·`AskSetting`, 22.12)에 남긴다. 답에는 근거가 된 글의 부분(다섯 곳까지)이 함께 들어 있다. 파일과 로그에는 질문·답·글을 남기지 않는다. 글을 바꾸는 기능은 없다.
- 의존 방향은 `A13 → A03·A10`이다. 글은 `posts.interfaces`의 `post_versions`·`read_post_texts`(13.10)로만 읽고, 답을 남길 때 근거 글이 아직 있는지만 `list_post_summaries`로 본다. A13을 import하는 다른 모듈은 A09의 영구 삭제 작업 하나뿐이다(`ask.interfaces.forget_post`, 22.10). 다른 화면의 들어가는 길은 경로 `a13.ask`가 등록돼 있을 때만 보인다.
- 답은 별도 프로세스인 `rag` 서비스가 만든다. `backend`는 HTTP로만 부르고 `rag/`의 코드를 import하지 않는다. Compose에도 `depends_on`을 두지 않는다.
- **글을 쓰고 저장하고 발행하는 길은 A13을 부르지 않는다**(PRODUCT 7절 독립성). 영구 삭제가 부르는 `forget_post`는 DB만 보므로 `rag`가 꺼져 있어도 된다. 글은 저장할 때가 아니라 물어볼 때 보낸다.

### 22.2 API

| operation | 응답 | 하는 일 |
|---|---|---|
| `POST /ask/ready` | 200 `AskReady` | 바뀐 글을 미리 보내고 AI를 깨운다. 꺼짐이면 AI만 깨운다(22.12). 질문 칸을 누르거나 `/ask`를 열 때 부른다. 부르지 않아도 답은 나온다 |
| `POST /ask` (`AskWrite`) | 202 `AskAnswer` | 질문을 받는다. `conversation_id`가 없으면 새 대화가 시작된다. 첫 질문이면 찾은 부분 5곳이 바로 들어 있고, 이어서 묻는 질문이면 알아들은 뒤에 들어온다. 답은 그 뒤에 쓰인다 |
| `GET /ask/answers/{id}` | 200 `AskAnswer` | 답이 어디까지 됐는지. `state=DONE`이면 더 바뀌지 않으며, 그때 대화에 남는다. 남은 답은 30분 뒤에도 읽을 수 있다 |
| `GET /ask/conversations` | 200 `AskConversationPage` | 지난 대화. 마지막에 쓴 것부터 |
| `GET /ask/conversations/{id}` | 200 `AskConversationDetail` | 한 대화의 마지막 30번. 더 앞은 `?before=<맨 앞 질문의 ID>` |
| `DELETE /ask/conversations/{id}` | 204 | 대화를 질문·답과 함께 지운다. 되돌릴 수 없다 |
| `POST /ask/lab/try` (`LabTryRequest`) | 200 `LabTry` | 다른 값으로 찾으면 무엇이 나오는지. 22.11 |
| `POST /ask/lab/exam` (`LabExamRequest`) | 200 `LabExam` | 값마다 90문제 가운데 몇 개를 맞히는지. 22.11 |
| `POST /ask/lab/answer` (`LabAnswerRequest`) | 202 `LabAnswer` | 견줘 보려고 다른 값으로 답해 본다. 저장하지 않는다. 22.12 |
| `GET /ask/lab/answers/{id}` | 200 `LabAnswer` | 그 답이 어디까지 됐는지 |
| `GET /ask/rags` | 200 `AskRags` | 켜짐, 고른 RAG, 내 RAG 모두, 기본 RAG의 값, 한도. 22.12 |
| `POST /ask/rags` (`RagWrite`) | 201 `AskRags` | RAG를 저장한다. `turn_on`이면 승인하고 고르고 켜는 것까지 한 번에 |
| `PATCH /ask/rags/{id}` (`RagPatch`) | 200 `AskRags` | 이름 바꾸기, 승인하고 켜기 |
| `DELETE /ask/rags/{id}` | 204 | 지운다. 고른 것이었으면 기본 RAG로 돌아간다 |
| `PUT /ask/setting` (`AskSettingWrite`) | 200 `AskRags` | 켜고 끄기와 고르기 |

- 모두 로그인이 필요하고 `GET`이 아닌 것은 CSRF 헤더가 필요하다. 질문은 앞뒤 공백을 뺀 1~200자이며 요청 **본문**으로만 받는다(주소는 접근 기록에 남는다. nginx 접근 기록은 화면 주소의 `?` 뒤를 적지 않는다). 질문은 화면 주소(`/ask?q=`)에도 있으므로, 화면은 API를 부를 때 자기 주소를 알리지 않는다(`referrerPolicy: 'no-referrer'`, `shared/api/client.ts`). 알리면 nginx가 오류 기록에 적는다.
- 상태: `WAITING` → (`WAKING`) → (이어서 묻는 질문이면 `UNDERSTANDING`) → `READING` → `WRITING` → `DONE`. 첫 번째에 답을 못 찾으면 `SEARCHING`을 거쳐 한 번 더 읽는다.
- 결과: `ANSWERED`(AI가 씀) · `NOT_IN_POSTS`(글에 없음. `text`는 비고 `missing_words`에 글에 없는 낱말) · `QUOTED`(AI를 쓸 수 없어 글의 문장을 그대로 옮김) · `WITHOUT_POSTS`(꺼짐에서 물음. 글을 보지 않았고 `sources`가 비어 있다. AI를 쓸 수 없으면 `text`도 빈다). AI를 쓰지 못한 까닭은 `trouble`이다.
- **근거 번호**: AI가 쓴 `text`(`ANSWERED`와 쓰는 중)에서 `[n]`은 `sources`의 번호다. 글에 원래 있는 대괄호(`items[0]`)는 `\[0]`으로 보내므로 화면이 `\`를 떼고 보인다(둘은 찾은 부분에 그대로 있는지와 문장의 어디에 있는지로 가린다. 드물게 틀릴 수 있다). AI가 문장 끝에 붙인 번호가 `sources`에 없으면 빼고 보낸다(찾은 부분이 하나뿐이면 그 번호로 본다). AI가 붙인 굵게(`**`)·코드(`` ` ``) 표시도 떼고 보낸다(찾은 부분에 원래 있는 것은 둔다). `QUOTED`의 `text`는 글자 그대로이고 번호가 없다(근거는 `cited`). AI가 번호를 하나도 붙이지 않았으면 `cited`가 모두 거짓이고, 화면은 읽은 부분을 모두 펼친다.
- `unsupported_numbers`: 답에 나온 숫자 가운데 찾은 부분에도, 사용자가 이 대화에서 적은 질문에도 없는 것(AI가 다시 쓴 질문이나 앞의 답에만 있는 숫자는 짚는다). 화면은 이것을 짚어 알린다. 있는지만 보고 바르게 쓰였는지는 보지 않으며, 1·2·3처럼 작은 수는 글에 "한 번"·"두 개" 같은 말이 흔해서 자주 놓친다(B01 6.5절). 비어 있다고 해서 숫자가 맞다는 뜻이 아니다.
- `other_words`: 질문의 낱말로는 답이 없어서 AI가 떠올린 다른 낱말로 찾은 부분인지. 과정을 보는 화면은 질문의 낱말로 찾은 것을 그리므로, 그림에 없는 근거가 있는 까닭을 이것으로 말한다. `AskSource.headings`: `text`의 줄 가운데 원래 글의 제목인 것(굵게 보인다).
- 브라우저는 `DONE`까지 0.4초마다 읽는다. 흘려보내기(streaming)를 쓰지 않는 까닭은 gunicorn sync worker 2개의 자리를 답이 끝날 때까지 차지하지 않기 위해서다.
- `instead_of`: 같은 사람이 더 기다리지 않는 답의 ID. 그 답은 그만 쓴다. 이미 끝난 답이면 아무 일도 하지 않는다. 같은 대화의 **같은 질문**이면 새 답이 그 자리(물은 순서)를 대신한다(`다시 물어보기`). 화면은 이때만 이 값을 보낸다. 답을 쓰는 동안 다음 질문을 하면 앞의 답도 끝까지 쓰고, 다음 답은 그 뒤에 쓴다.
- `understood_as`: 이어서 물은 짧은 질문을 AI가 앞의 대화와 이어 다시 쓴 것. 찾기와 답은 이것으로 한다. 적은 그대로면 `null`이다. 화면은 이것을 항상 보여 준다. 잘못 알아들은 것을 사용자가 알 수 있어야 하기 때문이다.
- 남의 답은 404 `A13_ANSWER_GONE`, 남의 대화는 404 `NOT_FOUND`다(있는지 알리지 않는다).

### 22.3 글을 맞추는 순서

1. A13이 `post_versions`로 휴지통에 없는 글 전부의 `(ID, 판)` 목록을 만들어 질문과 함께 `rag`에 보낸다. 판은 `revision`과 수정 시각을 이은 값이다(백업에서 되돌리면 같은 `revision`이 다른 내용으로 다시 생길 수 있어서).
2. `rag`는 목록에 없는 글을 버리고, 없거나 판이 다른 글의 ID를 `missing`으로 돌려준다.
3. A13이 그 글들을 `read_post_texts`로 읽어 20편씩 보내고 1부터 다시 한다. 보내는 사이 또 바뀌면 세 번까지 되풀이하고, 그래도 맞지 않으면 503이다.

그래서 고친 글은 다음 질문부터 새 내용으로, 휴지통에 넣은 글은 바로 빠진다. `rag`가 다시 시작돼 비어 있어도 다음 질문에서 저절로 채워진다.

### 22.4 `rag` 서비스 (Compose 안에서만)

`GET /health`, `POST /v1/{owner}/ready|ask|chat|posts`, `GET /v1/{owner}/answers/{id}`, 실험실의 `POST /v1/{owner}/lab/try|answer`·`GET /v1/{owner}/lab/answers/{id}`·`POST /v1/lab/exam`, 글 없이 AI만 깨우는 `POST /v1/wake`. `ask`의 `before`는 같은 대화의 앞 질문과 답이다(다섯까지 받으며, A13은 셋을 보낸다). 답이 `""`이면 글에서 못 찾은 것, `null`이면 답이 아직 없거나 남지 않은 것이다. `question`은 알아들은 질문, `typed`는 그것과 다를 때 사용자가 적은 질문이다(숫자는 적은 질문하고만 견준다). 180초는 물은 때부터 세되, 같은 사람의 앞의 답을 기다린 시간은 뺀다. 로그인이 없으므로 밖으로 여는 포트를 두지 않고, 모르는 `Host`는 거부한다. 오류에는 받은 글자를 하나도 담지 않는다(`{"error": {"code", "message"}}`).

- 메모리에만 두며 사람마다 나눈다: 8명, 한 사람에 답 30개. 30분 동안 아무 요청이 없으면 그 사람의 글과 답을 모두 잊는다(AI를 기다리는 화면의 `ready`도 요청이다). 답은 계속 묻고 있어도 하나씩 30분 뒤에 잊는다. 답을 다 쓰면 그 답이 들고 있던 글과 색인은 바로 놓는다(찾은 부분만 남는다). 글이 바뀌거나 없어지면, 앞의 글로 만들어 둔 색인은 다음 요청에서 바로 버린다.
- 한 번에 답 하나만 쓴다. 한 사람이 기다리는 답이 넷을 넘으면 자기 것 가운데 가장 오래 기다린 것을 그만둔다(남의 것은 건드리지 않는다).
- **A13 쪽 시간 제한**(worker가 둘뿐이라, 대답 없는 `rag`를 둘이 기다리면 저장도 멈춘다): 묻기 전에 `GET /health`로 2초 안에 대답하는지 본다(이름 찾기·연결 포함). 그다음 한 요청에 쓰는 시간은 모두 합쳐 24초(gunicorn의 30초보다 짧게), 답을 읽는 요청은 4초다. 연결하지 못하거나 시간이 넘으면 503 `A13_UNAVAILABLE`이다. 그 가운데 **대답 자체가 없는 것**(연결, `/health`, 답 읽기)이면 그 프로세스는 5초 동안 다시 부르지 않고 바로 503을 준다(프로세스가 둘이라 다른 쪽은 한 번 더 기다린다). 24초를 넘긴 것은 글이 많아 오래 걸리는 것이므로 쉬지 않는다. 다 보내지 못한 글은 다음 요청이 이어서 보내고, `rag`는 하던 계산을 마저 해 둔다. 화면은 답을 읽다 실패하면 1초 간격으로 여섯 번까지 다시 읽는다.

### 22.5 AI

- 이 PC의 Ollama를 쓴다. 주소는 `AIBW_OLLAMA_URL`(기본 `http://host.docker.internal:11434`), 모델은 `AIBW_AI_MODELS`(쉼표로 구분, 기본은 `gemma4:e4b-it-qat`, `gemma4:e2b-it-qat`)에서 설치된 첫 번째다. **둘 다 정하지 않아도 된다.** `backend`가 `rag`를 찾는 주소 `AIBW_RAG_URL`은 기본값(`http://rag:8591`)이 Compose와 맞으므로 Compose가 넘기지 않는다. A13만 끄려면 `rag` 서비스를 멈춘다(22.4의 503이 되고 나머지는 그대로 동작한다).
- AI에는 질문과 찾은 부분 5곳만 준다. 이어서 묻는 질문이면 그 앞에 한 번, 앞의 질문·답 셋과 새 질문을 주어 혼자서도 알아들을 수 있는 질문으로 고치게 한다. 바로 앞의 것은 그 전의 것과 따로 적어 준다. 이야기가 바뀐 뒤의 "거기"는 대개 바로 앞의 것을 가리키기 때문이다(답을 쓸 때는 앞의 대화를 주지 않는다. 앞의 답이 근거로 쓰이면 안 되기 때문이다). AI를 쓸 수 없으면 앞의 대화는 쓰지 않고 적은 질문의 낱말로만 찾는다. 앞 질문의 낱말을 보태면 상관없는 질문에 앞 이야기의 문장을 옮기게 되기 때문이다. 글은 이 PC 밖으로 나가지 않는다.
- 꺼짐(`AI_OFF`)·모델 없음(`AI_NO_MODEL`)·실패(`AI_FAILED`)·180초 넘음(`AI_TOO_SLOW`)이면 글의 문장을 옮긴다(`QUOTED`). 옮길 문장이 없으면 `NOT_IN_POSTS`에 `trouble`을 함께 준다.
- `AskReady.ai`가 `READY`가 아니면 화면은 5초마다 `POST /ask/ready`를 다시 불러, 켜지거나 설치된 것을 스스로 안다(글이 하나도 없으면 부르지 않는다). 모델을 메모리에 올리다 실패하면 `rag`는 1분 동안 다시 올리지 않는다.

### 22.6 화면

- 들어가는 길: 홈의 질문 칸(홈의 `글 0개` 상태에서는 보이지 않는다), 왼쪽 메뉴의 글 검색 칸에 글자를 적으면 나오는 `내 글에 물어보기`(Enter는 그대로 글 검색), 글 목록의 검색 결과, 왼쪽 메뉴의 `물어보기`(B-19).
- `/ask`: 새 글 쓰기와 같은 모양의 채팅이다. 묻기 전에는 가운데에 질문 칸, 읽어 둔 글의 수, 예시 질문. 물으면 질문은 오른쪽, 답은 왼쪽에 이어지고 질문 칸은 아래에 머문다. `지난 대화`는 1360px부터 오른쪽 칸에, 그보다 좁으면 `/ask`의 질문 칸 아래에 있다. 답의 근거 글은 이름만 보이고, 누르면(또는 글 속의 번호를 누르면) 그 자리에서 펼쳐진다. 상태마다 할 일을 적는다(B01 3절의 표). 화면의 말은 `modules/a13/text.ts` 한 곳에 둔다. 질문은 언제나 손으로 할 때 한 번만 보낸다. 다시 열기·새로 고침·뒤로 가기는 남은 답을 보일 뿐 다시 묻지 않는다(찾은 과정을 보는 화면도 답의 ID를 주소의 `a=`에 넣어 둔다). 마지막에 보내지 못한 질문은 그 대화에 남아 다시 보낼 수 있다. 답을 쓰는 동안 화면을 떠나면, 탭이 열려 있는 한 뒤에서 끝까지 읽어 대화에 남긴다. 이 PC 안에서만 돌므로 인터넷이 끊겨도 요청을 미루지 않는다(`networkMode: 'always'`).
- 답 아래의 `어떻게 찾았는지 보기`는 `/lab/how/1`로 간다. 거기서 `답으로 돌아가기`로 그 대화에 돌아온다. 실험실의 3D 장면은 2026-12-30에 작업 공간에서 뺐다(B-17). frontend 이미지의 build에는 `rag/`의 파일이 필요 없다.
- 근거 글에서 답과 비슷한 문장에 색을 칠한다. 두 글자 묶음이 절반 넘게 겹치는 문장이며, 답에서 그 근거 번호가 붙은 문장하고만 견준다.

### 22.7 환경과 배포

- `rag`는 `backend`와 **같은 이미지**를 쓰고 명령만 다르다(이미지 안의 `/opt/rag`, 전용 가상 환경). 비밀·볼륨·DB 접속 정보·공개 포트가 없다. 세 환경 모두 1.0 CPU·512M이고, `memswap_limit`도 512M이라 메모리가 차면 느려지지 않고 바로 다시 시작한다.
- 이 서비스가 없던 버전(0.2.2까지)의 이미지에는 `/opt/rag`가 없다. 그때 컨테이너는 아무 일도 하지 않고 기다리며 상태 확인도 통과한다. 그래서 `rollback.sh`를 고칠 것이 없다.
- `deploy.sh`·`rollback.sh`·`restore.sh`는 `rag`도 함께 멈추고 켠다(손으로 꺼 두었어도 다시 켜진다). `rag`에는 백업할 것이 없다. 대화는 DB에 있으므로 다른 글과 함께 백업되고 되돌려진다.

### 22.8 실측과 한도 (2026-12-26, 개발 PC, 컨테이너 1.0 CPU·512M)

| 글 수(한 편 평균 1,460자) | 처음 준비 | 그다음 질문의 글 찾기 | `rag` 메모리 |
|---|---|---|---|
| 1,500 | 4.6초 | 0.06초 | 129 MB |
| 3,000 | 9.7초 | 0.06초 | 278 MB(다른 사람의 1,500편도 들고 있는 상태. 가장 많을 때 294 MB) |

- 3,000편을 넘는 양은 재지 않았다. 메모리 한도를 넘으면 `rag`만 다시 시작되고 다음 질문에서 다시 채운다. 한 사람의 글만으로 한도를 넘으면 물어볼 때마다 되풀이되므로, 그때는 compose의 `rag`에서 `memory`와 `memswap_limit`을 함께 늘린다.
- 서비스가 꺼져 있을 때: 첫 요청 2초, 그다음 5초 동안은 0.03초 만에 503. 홈 조회 0.04초로 평소와 같다.
- 서비스가 연결만 받고 대답하지 않을 때(worker 2개, 화면 두 개가 쉬지 않고 기다리는 동안 글 저장 12번): 모두 성공, 대부분 0.1~0.2초, 가장 오래 3.1초(다시 재었을 때 4.0초).
- AI의 답: B01 6절.

### 22.9 시험 추적

L-01~L-11(B01 5절), TS-01~10·21~31·41~53(B02). backend `tests/a13`(실제 PostgreSQL, 실제 저장 API로 쓴 글, RAG 서비스처럼 말하는 시험용 서버), RAG `tests/test_workspace.py`·`tests/test_workspace_talk.py`·`tests/test_workspace_lab.py`·`tests/test_workspace_rag.py`(실제 서비스의 응답을 이 절의 스키마로 검사), frontend `src/modules/a13`, E2E `ask.spec`(묻기 → 답 → 찾은 과정 다섯 화면 → 되돌아오기 → 이어서 묻기 → 다시 열기 → 지우기, 고침·휴지통 반영, 남의 글·답, 서비스가 꺼진 동안의 글쓰기).

### 22.10 대화

2026-12-28 사용자 결정 B-15(채팅 모양, 앞의 말을 이어서 알아듣기)·B-16(계속 저장).

- `Conversation`(주인, 제목 = 첫 질문, 만든 때, 마지막에 물은 때)과 `Turn`(ID = 답의 ID, 질문, 물은 때, 답, `forgotten`, 그리고 물을 때의 `with_posts`·`rag`(22.12)). 답은 `DONE`일 때의 `AskAnswer`를 그대로 둔다. 그래서 다시 열었을 때 그때 읽은 글의 부분까지 같다. 글을 고쳐도 지난 답은 바뀌지 않는다.
- 답은 `DONE`인 것을 처음 읽는 요청이 남긴다(`rag`는 DB에 닿지 않는다). 답을 끝까지 읽는 화면이 하나도 없으면 남지 않으며, 그 질문은 `answer: null`이다. 화면은 답을 남기지 못했다고 말하고 `다시 물어보기`를 보인다.
- 같은 대화의 앞 질문·답 셋(답은 1,000자까지, 근거 번호는 떼고)을 `rag`에 함께 보낸다. 답이 아직 없거나 남지 않은 질문은 질문만 보낸다. 앞의 질문을 `다시 물어보기`하면 **그 질문보다 앞의 것**만 보낸다.
- **글의 영구 삭제**: A09가 `forget_post`를 부른다. 그 글을 근거로 쓴 답은 통째로 지우고(`answer: null, forgotten: true`), 찾기만 하고 근거로 쓰지 않은 답에서는 그 글의 부분만 뺀다. 근거 번호가 없는 답은 찾은 글 모두를 근거로 본다. 지운 답 뒤에 이어서 물은 질문의 `understood_as`에는 그 답의 낱말이 들어 있을 수 있으므로 함께 비운다. 그때 아직 쓰고 있던 뒤의 답은 남기지 않는다(`forgotten: true`). 질문은 사용자가 적은 것이라 남는다. 답을 남기는 일과 영구 삭제는 사람마다 한 번에 하나만 하므로(advisory lock 1301), 삭제하는 사이에 끝난 답이 그 글을 다시 남기는 일이 없다. 대화 지우기도 같은 잠금을 쓰고, 질문 받기와는 그 대화의 줄을 잠그고 차례로 한다.
- **휴지통은 지난 대화를 바꾸지 않는다.** 되돌릴 수 있는 일이기 때문이다. 새 질문에서는 바로 빠진다(22.3).
- 한계: 지우기 전에 받은 백업에는 대화와 답이 남아 있다(글과 같다). 사용자가 질문에 옮겨 적은 글의 내용은 지우지 않는다. 뒤의 답이 다른 글로 쓰였으면 그 답도 남는다.
- 대화 수와 한 대화의 길이에는 한도가 없다. 목록은 나눠서 준다.

### 22.11 RAG 실험실 (B02, 2026-12-30)

사용자 결정 B-17~24. 화면과 주소는 B02 8.4·8.5절, 응답의 모양은 B02 8.2절과 `schemas/Lab*.json`.

- **물어보기의 답을 바꾸지 않는다.** `lab/try`와 `lab/exam`은 계산만 하고 아무것도 저장하지 않는다. 기본 값의 결과는 기본 RAG가 찾는 조각과 순서까지 같다. 답이 바뀌는 것은 RAG를 만들어 승인하고 켰을 때뿐이다(22.12).
- `lab/try`는 부른 사람의 글로만 계산한다. 글이 없으면 `source: "example"`과 예제 글로 계산한다. 최근 100편까지 쓰고, 넘은 수를 `left_out`으로 알린다. 글을 맞추는 순서는 22.3과 같다.
- `lab/exam`은 예제 글 22편과 정답을 아는 90문제로 채점한다. 내 글은 쓰지 않는다. 한 번에 값 1~12개.
- `LabRecipe`의 범위를 벗어난 값, 모르는 이름, 빠진 칸은 422다. `backend`와 `rag` 두 곳에서 본다.
- `rag`가 꺼져 있으면 503 `A13_UNAVAILABLE`이다. 실험실의 고르기·넘어가기와 배우기는 서버 없이도 된다.
- 질문과 글은 로그에 남기지 않는다. 고르는 중인 값은 브라우저 탭의 `sessionStorage`에만 있고, 이름을 짓고 저장하면 서버에 남는다(22.12).
- 실험 계산(`lab/try`와 `lab/answer`)은 물어보기와 다른 잠금을 쓰므로, 계산하는 동안에도 질문을 받는다. 다만 CPU는 함께 쓴다.
- **실험실은 켜고 끄기와 상관없이 내 글을 쓴다.** 끄는 것은 "물어보기의 답에 내 글을 쓰지 않는다"는 뜻이고, 실험실은 내 글로 해 보려고 여는 곳이기 때문이다. 글이 가는 곳은 물어보기와 같다(이 PC 안의 `rag`와 AI). 실험실을 열지 않으면 꺼져 있는 동안 글은 `backend`를 떠나지 않는다.
- 배우기(`/lab/learn`)의 신경망은 브라우저가 직접 배운다. 서버를 부르지 않는다.
- 시험: B02 6절(TS-01~10)과 9절(TS-21~31).

### 22.12 승인하고 켜기, RAG 고르기 (B02 10절, 2026-12-30)

사용자 결정 B-19. 실험실에서 고른 값에 이름을 붙여 저장한 것이 **RAG**다. 화면은 B02 10.5절.

**테이블** (마이그레이션 `0002_rags`, 더하기만 한다. 옛 대화는 모두 "켜짐, 기본 RAG"가 된다)

| 테이블 | 칸 |
|---|---|
| `RagProfile` | 주인, 이름, 값(`LabRecipe`), 만든 때, 승인한 때(`null`이면 승인 전) |
| `AskSetting` | 주인, `with_posts`, 고른 RAG(`null`이면 기본 RAG. 고른 것을 지우면 `null`) |
| `Turn` | `with_posts`, `rag`(그때의 ID·이름·값. 기본 RAG면 `null`)를 더했다 |

**서버가 지키는 것** (화면이 무엇을 보내든)

- 줄이 없는 사람은 켜짐과 기본 RAG다. 그때 `rag` 서비스에 가는 요청은 0.10.0과 같다(값을 보내지 않는다).
- **승인하지 않은 RAG로는 답하지 않는다.** 고르면 409 `A13_RAG_NOT_APPROVED`.
- **저장한 값은 바뀌지 않는다.** `PATCH`는 `name`과 `turn_on`만 받고, `recipe`를 적으면 422다. 값을 고치면 새 RAG다.
- **묻는 요청(`AskWrite`)에는 RAG를 적지 못한다**(422). 물은 순간의 서버 설정으로 답한다. 답을 쓰는 사이에 바꾸거나 지워도 그 답의 `rag`는 물을 때의 것이다.
- 남의 RAG와 없는 RAG는 고르기·이름 바꾸기·켜기·지우기 모두 404로 같다.
- 이름은 앞뒤 공백을 뺀 1~30자이고 한 사람 안에서 하나뿐이다. 보이지 않는 글자는 빼고 저장한다. 넓은 글자(`ＲＡＧ`)처럼 눈으로 가릴 수 없는 이름은 같은 이름으로 본다. "기본 RAG"는 띄어쓰기와 대소문자를 달리해도 쓸 수 없다(422). 한 사람에 10개까지이고 넘으면 409 `A13_RAG_LIMIT`이다. 기본 RAG까지 11개를 시험 한 번(`lab/exam`, 12개까지)에 채점하기 위해서다.
- 한 사람의 변경은 차례로 한다(advisory lock 1302). `turn_on`은 저장·승인·고르기·켜기가 모두 되거나 모두 안 된다. 같은 저장을 두 번 보내면 두 번째는 이름이 겹쳐 422다.

**답에 남는 것**: `AskAnswer.rag`·`AskTurn.rag`는 `{id, name, recipe}`(기본 RAG면 `id`가 `null`)이고, 글을 보지 않았으면 `null`이다. 이름을 바꾸거나 지워도 지난 답은 그대로다. `AskAnswer.looked_at`은 그때 본 글과 조각의 수이며, 0.11.0 전의 답과 글을 보지 않은 답은 `null`이다.

**꺼짐**(`with_posts: false`): `rag` 서비스의 `POST /v1/{owner}/chat`으로 묻는다. 여기에는 글이나 글의 목록이 들어갈 칸이 없다. 앞의 대화도 글로 쓴 답은 보내지 않고 질문만 보낸다. 결과는 `WITHOUT_POSTS`이고, 화면은 "내 글을 보지 않은 답"이라고 늘 적는다. 글이 하나도 없어도 물을 수 있다. 화면을 열 때의 `ready`도 글의 목록을 보내지 않고 `POST /v1/wake`로 AI만 깨운다. `AskReady.posts`는 A13이 자기 DB에서 센 수다.

**다른 RAG로 찾기**: 값이 기본과 다르면 실험실과 같은 코드로 글 **전부**를 자르고 점수를 매긴다. 그래서 실험실이 보인 조각이 같은 순서로 AI에게 간다(글 100편까지. 실험실은 최근 100편으로 계산한다). 한 사람에 최근의 두 가지를 메모리에 둔다(둘의 조각을 더해 25,000개를 넘으면 하나만). **한 RAG의 조각이 25,000개를 넘으면 답하지 않고 409 `A13_RAG_TOO_FINE`이다.** 컨테이너의 메모리(512M)를 넘으면 `rag`가 물을 때마다 다시 시작되기 때문이다. 가장 잘게 자르는 값으로 보통 길이의 글 600편쯤, 기본 길이로는 6,000편쯤이다. `pieces`·`freedom`·`reads`는 답을 쓸 때 그대로 쓰인다. `reads`에 다 들어가지 않으면 뒤의 조각부터 빼고, 뺀 것은 `sources`에도 없다.

**견줘 보는 답**(`lab/answer`): 대화에 남지 않고 `rag`의 메모리에 30분만 있다. 남의 것은 404 `A13_ANSWER_GONE`이다. `lab/try`와 같은 글로 답한다. 최근 100편이고, 넘은 수는 `left_out`이다(전부로 준비하면 물을 때마다 오래 기다리고, 쓰고 있는 RAG가 메모리에서 밀려난다). 글이 없으면 예제 글로 답하고 `source: "example"`이다.

**화면**: 켜고 끄기·고르기는 누르면 바로 보이고, 저장에 실패하면 제자리로 돌아가며 까닭을 말한다. 저장이 끝나기 전에 보낸 질문은 저장을 기다렸다가 간다(먼저 가면 바꾸기 전의 방법으로 답하기 때문이다). 저장에 실패하면 그 질문은 보내지 않고, 다시 보낼 수 있게 둔다. 답에 적힌 RAG가 화면이 아는 것과 다르면(다른 탭에서 바꿈) 설정을 다시 읽는다. RAG나 켜짐이 바뀐 자리에는 대화에 구분선이 있다. 이름만 바꾼 것은 바뀐 것으로 보지 않는다.

준비 시간과 메모리의 실측은 B02 10.4절. 시험은 B02 10.6절(TS-41~53).
