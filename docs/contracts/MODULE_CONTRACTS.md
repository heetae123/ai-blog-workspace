# 모듈 간 선행 계약 — 검토용 v0.4

2026-12-11 KST. 사용자가 승인한 기능 방향을 개발 가능한 초기 계약으로 구체화한 제안. v0.2는 감사 후 사용자 결정 AUD-01~12([`../decisions/AUDIT_FINAL_DECISIONS.md`](../decisions/AUDIT_FINAL_DECISIONS.md))를 반영했다(새 경로·필드 이름은 작성자 제안). 구현·API 실연동 결과가 아니며, A00 기반 구현 전 검토/승인/기준 커밋 필요. OpenAPI 3.1 및 JSON Schema 2020-12. API 경로는 `/api/v1` 기준, UI 경로는 11절. v0.4(2026-12-12)는 S1 계약 보강으로 8~12절(모듈 오류 코드, A04 변환, A09-Core 작업, A01 등록·조회, A10 인증)을 더했다. 모두 작성자 제안이며 검토가 필요하다.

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
| `A10_INVALID_CREDENTIALS` | 401 | false | 이메일·비밀번호 불일치(없는 이메일·비활성 계정과 구분하지 않음). 비밀번호 변경·연결 시작의 재인증 실패에도 사용 |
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
- 자동 재시도: `max_attempts = 5`(첫 시도 1 + 재시도 4). n번째 재시도 전 대기는 `2^n`초(2·4·8·16)에 0~25% jitter를 더한다. 오류의 `details.retry_after_seconds`가 더 크면 그 값을 쓴다(상한 3600초). 분류는 오류의 `retryable`만 본다: `RATE_LIMITED`, `EXTERNAL_SERVICE_ERROR`, `SERVICE_UNAVAILABLE`, 모듈이 `retryable=True`로 낸 코드는 재시도하고, 401 계열(`A10_CONNECTION_REAUTH_REQUIRED`)·403·409·검증 오류는 FAILED 또는 실행기 판단으로 REVIEW_REQUIRED다. timeout은 실행기가 외부 결과를 먼저 조회한 뒤 판단한다. 수치는 실연동 시험 뒤 조정한다.
- 중복 방지: `(owner_id, idempotency_key)` unique. 같은 키·같은 요청(정규화한 요청의 SHA-256 비교)은 기존 Job을 돌려주고, 같은 키·다른 요청은 `DUPLICATE_REQUEST`. 내부 접수의 `dedupe_key`는 활성 작업 사이에서 unique(부분 unique index)이며 겹치면 기존 Job을 돌려준다(예: `VERSION_PRESERVE:<post_id>:<revision>:<label>`).
- 직렬화와 확인 대기: 같은 concurrency_key의 작업은 접수 순서대로 하나씩 실행한다. 앞 작업이 REVIEW_REQUIRED이면 뒤 작업은 PENDING으로 기다리고 `blocked_by`에 앞 작업 ID를 보여 준다(거부하지 않음). `supersede_pending=True` 종류(DRIVE_SYNC)는 새 작업이 들어오면 같은 키·같은 종류의 PENDING·RETRYING 작업을 `A09_SUPERSEDED`로 취소한다. RUNNING·REVIEW_REQUIRED 작업은 대체하지 않는다. FAILED는 키를 잡지 않는다.
- 체크포인트: 단계 기록은 `(job, name)` unique, `result_ref` 8 KiB 이하 JSON(외부 파일 ID·commit SHA·hash 같은 참조만, 본문·토큰 금지). 재시도·retry·resolve로 다시 실행될 때 실행기는 `ctx.completed(name)`으로 끝난 단계를 건너뛴다. 응답의 `steps`는 이름·상태·시각 요약만 준다.
- 보관: SUCCESS·CANCELLED 30일, FAILED 90일 뒤 worker의 하루 한 번 정리에서 단계 기록과 함께 삭제한다. REVIEW_REQUIRED와 활성 작업은 지우지 않는다. 화면 폴링은 활성 작업 3초, 탭이 숨겨지면 15초.

### 10.5 사용자 확인 (AUD-P1-19)

- `Job.review`는 이유(`reason`), 고를 수 있는 선택지(`options`), 확인 토큰(`token`), 안내 문장, 비교 요약(`details`)을 준다. 이유별 기본 선택지: `EXTERNAL_MODIFIED`·`CONFLICT` = KEEP_MINE·ACCEPT_REMOTE·ABORT, `EXTERNAL_DELETED` = KEEP_MINE(다시 만들기)·ABORT, `OUTCOME_UNKNOWN` = RETRY·ABORT, `PERMISSION_CHANGED` = RETRY·ABORT. 실행기가 더 좁힐 수 있다.
- `POST /jobs/{id}/resolve`가 유일한 해소 입력이다. `review_token`은 작업이 REVIEW_REQUIRED에 들어갈 때마다 새로 만들어 사용자가 본 상태와 결정을 묶는다. Core는 ABORT를 직접 처리하고 나머지는 `ctx.resolution`으로 실행기에 넘긴다. 결정과 결정한 사람·시각은 작업 행에 남긴다.
- 비교 화면에 필요한 외부 본문(Drive의 현재 파일, GitHub의 현재 파일)을 읽는 operation은 Core 범위가 아니다. `details`의 키와 외부 본문 조회는 A05(S2)·A07(S4) 계약 보강에서 정한다.

## 11. A01 화면 등록과 조회 계약 (AUD-P2-09, AUD-P2-05, 작성자 제안)

등록 타입은 [`module-registry.ts`](module-registry.ts)다(아이콘, 배지 출처, 레이아웃·접근 조건, lazy 페이지, 우측 패널과 payload 통로, 이탈 경고 등록, 중복 검증 함수). 모듈은 `frontend/src/modules/<id>/registration.ts` 하나로 등록하고 A01이 `frontend/src/app/registry`에서 정적으로 모은다. 이탈 경고는 화면 이동뿐 아니라 로그아웃과 세션 만료 이동에도 적용한다.

### 11.1 화면 경로 표

접근이 "로그인"인 경로의 역할 기본값은 ADMIN·USER다. 구현 단계 전의 경로는 등록하지 않으며 메뉴에도 나오지 않는다.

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
| `/graph` | `a08.graph` | A08 | S4 | 로그인 | learning/50/graph | 우측 패널(노드 상세) |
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

- A01은 요소마다 따로 조회하고 하나가 실패해도 다른 요소를 막지 않는다. 아직 구현되지 않은 operation의 요소는 오류·재시도 상태로 보이며 가상 수치를 넣지 않는다.
- 화면 문구는 MVP-A에서 한국어뿐이다. `language=en`은 저장만 되고 번역은 없다(번역 범위는 사용자 결정 대기).
- "환경 설정"의 소유: 화면 설정은 A01(`/settings`), 계정·외부 연결은 A10(`/settings/account`), 시스템 관리 화면은 A11(`/admin/*`).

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
| LINK(Google 로그인 연결) | `POST /auth/connections/google_login/start` | 세션 + CSRF + `current_password` 재인증 | 로그인한 계정에 Google subject 연결. 이메일이 같다는 이유만으로 연결하지 않는다 |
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
