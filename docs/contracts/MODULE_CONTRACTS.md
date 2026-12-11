# 모듈 간 선행 계약 — 검토용 v0.2

2026-12-11 KST. 사용자가 승인한 기능 방향을 개발 가능한 초기 계약으로 구체화한 제안. v0.2는 감사 후 사용자 결정 AUD-01~12([`../decisions/AUDIT_FINAL_DECISIONS.md`](../decisions/AUDIT_FINAL_DECISIONS.md))를 반영했다(새 경로·필드 이름은 작성자 제안). 구현·API 실연동 결과가 아니며, A00 기반 구현 전 검토/승인/기준 커밋 필요. OpenAPI 3.1 및 JSON Schema 2020-12. API 경로는 `/api/v1` 기준, UI 경로는 별도.

## 1. 공통 원칙
- 동일 origin session cookie + unsafe method CSRF header, 서버 owner 검사. OAuth 로그인 시작은 비인증 허용하되 외부 연결 시작은 로그인·CSRF/nonce/state 검증 필요. callback 검증. 운영 루프백 한정.
- UUID, UTC ISO 8601, nonnegative revision, SHA-256 hex. Document JSON hash canonicalization 고정 전 fixture 승인. 생성 201, 작업 접수 202(완료 아님), 빈 성공 204, 400/401/403/404/409/422/429/5xx 오류. `Error.json`, trace_id, retryable. 외부 응답 원문/비밀 금지.
- 목록 cursor/limit, 안정적 정렬 `(updated_at,id)` 또는 명시된 기준; 권한 필터 후 집계. 변경 API는 필요한 base revision/중복 키 사용. 자료/작업의 필수 조합 및 상태 의존 조건은 아래 규칙과 런타임 검사로 보완한다.
- 문서 Node 스키마는 최소 구조만 정의한 초안. 실제 Tiptap 노드/marks별 attrs, 검증 및 지원 범위는 확장 fixture와 함께 고정. JSON Schema만으로 권한·관계·상태 전이 검증 불가. DRF Serializer와 서비스 규칙 병행.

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
| C04-CONVERT | A04 → A02/A03(가져오기)/A09 | ConversionRequest → ConversionResult; source/target 별 필드 검증, 지원 노드/경고/원본 보존. 브라우저와 서버가 같은 TypeScript 변환기·같은 converter_version을 사용(AUD-02). 서버 측 Node 호출 방식은 검증 후 선택 |
| C05-STORE | A05 → A03/A09/A06 | put_verified(owner, logical_id, bytes, expected_hash, prior_ref) → external_id/hash(같은 원본 파일 ID 유지·내용 갱신, AUD-08); get_verified; preserve_version(post, revision, label) → 중요·발행 버전 snapshot; reconcile; conflict handling |
| C06-ASSET | A06 → A02/A09 | authorized_asset, prepare_publish_assets(selected_ids) → safe paths+bytes+hashes; references(owner,post) |
| C07-PUBLISH | A07 → A09 | publish(prepared files, destination, base commit, revision, key) → commit/pr ref+state(재발행은 같은 경로 갱신); unpublish(destination, approved_paths, key) → 삭제 commit/PR(AUD-11); list_repositories(); reconcile existing result; never force |
| C09-JOB | A09 → A02/A03/A05/A06/A07/A11 | A09-Core(AUD-10): enqueue(JobRequest) → Job; read/retry/cancel; lease and checkpoint state; register_handler(kind, handler). Core는 A00 외 모듈에 의존하지 않는다. 실제 워크플로 결합은 A09-Orchestration |
| C10-AUTH | A10 → all | principal/role/owner scope; scoped credentials server-only; no raw token in response/log |
| C11-OBS | A11 → A01/A12 | health/logs/backup/notifications; read-only system metrics |

## 4. 중요한 상태·필드 조건
- DraftWrite: base_revision가 현재 값과 다르면 409; 동일 키+동일 요청의 재전송만 이전 결과 반환. 메타 변경과 본문 변경이 revision을 올리는 규칙을 A03가 일원화. 저장 중 후속 버전 유지. Snapshot source는 DB/DRIVE 실제 조회 출처.
- ConversionRequest JSON이면 document, MARKDOWN이면 markdown 필수. 결과 target JSON이면 document, 그 외 content 필수. BLOCKING 경고는 적용/발행 금지; 사용자 승인된 lossy 경고는 미리보기 hash와 함께 묶어 검증. 변경된 원본에는 이전 승인 재사용 금지.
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
OpenAPI validator/DRF/TS 생성 호환성, 노드별 JSON 스키마·변환 fixture, 공통 TS 변환기의 서버 측 Node 호출 방식과 브라우저/서버 결과 일치(AUD-02), OAuth 게시 방식(Personal Mode 여부, AUD-07)·localhost redirect·권한, Drive 파일 선택/동시 수정, GitHub 저장소 화면 렌더링(AUD-01)·저장소 목록 권한·PR 정책, 데이터베이스 migration/인덱스, 포트/자원/백업 경로. 계약 스키마 변경은 A00 승인 PR, 영향 모듈 재검증. HTTP 문서는 초안이며 세부 응답, CSRF/redirect 헤더, 입력별 조건, 실제 provider 흐름은 구현 전 보강한다.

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
