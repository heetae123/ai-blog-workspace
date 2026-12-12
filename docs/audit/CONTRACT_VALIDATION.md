# 계약 검증 결과 (CONTRACT_VALIDATION)

- 기준: 저장소 태그 `v1.4.0` (커밋 `df13530`), 검증일 2026-12-11 (KST)
- 대상: `docs/contracts/openapi.yaml`(1,721줄), `docs/contracts/schemas/*.json`(50개), `docs/contracts/MODULE_CONTRACTS.md`, `docs/contracts/module-registry.ts`
- 성격: 읽기 전용 감사. 계약 파일은 고치지 않았다. 구현이 없으므로 실제 HTTP 요청·응답 검증은 할 수 없었다.
- 지적 번호(`AUD-…`)의 상세는 [AUDIT_FINDINGS.md](AUDIT_FINDINGS.md)에 있다.

## 1. 결론

계약 파일은 **형식 검증을 모두 통과한다.** OpenAPI 3.1 구조 오류 0건, JSON Schema 50개 메타 스키마 통과, 참조 누락 0건이다.

그러나 **내용은 아직 초안이다.** 문서(MODULE_CONTRACTS 4절, 모듈 기획서)가 문장으로 정한 규칙의 상당수가 스키마와 OpenAPI에 들어 있지 않고, 몇몇 핵심 흐름은 계약만 보고는 요청을 만들 수 없다. 계약 문서 스스로도 "검토용 v0.1", "HTTP 문서는 초안이며 … 구현 전 보강한다"(`MODULE_CONTRACTS.md:1`, `:48`)고 밝히고 있다.

| 검증 항목 | 결과 | 비고 |
|---|---|---|
| YAML 파싱 | 통과 | PyYAML 6.0.4 |
| OpenAPI 3.1 구조 검증 | **오류 0건** | openapi-spec-validator 0.9.0. 파일 기준 경로를 줘야 한다(3.1절) |
| OAS 3.1 공식 메타 스키마 대조 | 오류 0건 | 루트 문서 구조만 |
| JSON Schema 메타 스키마(Draft 2020-12) | **50/50 통과** | jsonschema 4.26.0 |
| `$ref` 대상 존재 | 누락 0건 | openapi.yaml 178회(고유 대상 93개), 스키마 파일 사이 23개 |
| `$ref` 해석 | **조건부** | 50개를 미리 등록하면 전부 해석. 파일 하나만 열면 실패(4.2절, AUD-P2-08) |
| OpenAPI ↔ 스키마 파일 대응 | 50 = 50 | 이름·경로 1:1 |
| operationId 중복 | 없음 | 62개 모두 고유 |
| 경로 변수와 선언 | 불일치 0건 | |
| 성공 코드 규칙(201/202/204) | 위반 0건 | `MODULE_CONTRACTS.md:7`과 일치 |
| 조건부 필수 규칙 | **미표현** | 규칙을 어긴 예시 12종이 스키마를 통과(8절, AUD-P2-04) |
| 오류 응답 | **`default` 1종뿐** | 명시적 4xx/5xx 0건, 오류 코드 목록 없음(AUD-P2-03) |
| 요청·응답 헤더 계약 | **0개** | CSRF 헤더, 302의 `Location`, `Retry-After` 모두 없음(AUD-P1-02) |
| `module-registry.ts` 컴파일 | 통과 | tsc 6.0.2 strict. 표현 한계 4건(9절, AUD-P2-09) |
| Redocly·Spectral lint | **미실행** | 11절 참고 |
| 타입 생성기(openapi-typescript 등) 호환 | **미실행** | |
| 실제 요청·응답 계약 테스트 | **불가** | 구현 없음 |

## 2. 사용한 도구

| 도구 | 버전 | 용도 |
|---|---|---|
| openapi-spec-validator | 0.9.0 | OpenAPI 3.1 구조 검증 |
| jsonschema / referencing | 4.26.0 / 0.37.0 | 메타 스키마, `$ref` 해석, 인스턴스 시험 |
| PyYAML | 6.0.4 | YAML 파싱 |
| TypeScript(tsc) | 6.0.2, `@types/react` 19.2.14 | `module-registry.ts` 타입 검사 |
| 자체 스크립트 | — | 구조 집계, 줄 번호 색인, 인스턴스 시험 |

도구는 저장소 밖 작업 폴더(`../_audit_work/`)의 격리된 가상 환경에 설치했고, 저장소에는 아무것도 설치하거나 쓰지 않았다. 네트워크 조회 없이 로컬 파일만 읽었다.

감사 단위(Agent 02·03·08·09)가 만든 분석 스크립트 4개도 총괄이 같은 환경에서 다시 실행해 결과가 재현되는 것을 확인했다.

## 3. OpenAPI 3.1 전체 규격 검증

### 3.1 결과

```
detected openapi: 3.1.0
A. OpenAPIV31SpecValidator (기준 경로 지정, 외부 $ref 추적): error count = 0
B. 기준 경로 없이 실행: Unresolvable ./schemas/PostPage.json
C. 루트 문서 vs 공식 OAS 3.1 메타 스키마(구조): error count = 0
```

B는 결함이 아니라 사용 조건이다. `components.schemas`가 전부 `./schemas/<이름>.json` 상대 참조이므로, 검증 도구에 openapi.yaml의 위치를 알려 줘야 한다. CI에 넣을 때 이 조건을 명시해야 한다.

### 3.2 구조 집계

| 항목 | 값 |
|---|---|
| `openapi` | 3.1.0 (`openapi.yaml:1`) |
| `info.version` | 0.1.0 (`openapi.yaml:4`). 제목에 "proposed contract"(`openapi.yaml:3`) |
| `servers` | `/api/v1` 하나 (`openapi.yaml:9`). 외부 주소 없음 |
| 전역 `security` | `sessionCookie` (`openapi.yaml:10-11`), apiKey·cookie·이름 `sessionid` (`openapi.yaml:1616-1620`) |
| 경로 / operation | 46 / 62 |
| 메서드 | GET 28, POST 17, PUT 2, PATCH 7, DELETE 8 (변경 메서드 34) |
| 모듈별 operation | A03 18, A04 1, A05 3, A06 12, A07 3, A08 4, A09 5, A10 9, A11 7 |
| 성공 응답 | 200 39개, 201 6개, 202 4개, 204 11개, 302 2개 |
| 오류 응답 | `default` 62개(전 operation). 명시적 4xx/5xx 0개 |
| `security: []` 재정의 | 3개: `POST /auth/login`, `GET /auth/oauth/{provider}/start`, `GET /auth/oauth/{provider}/callback` |
| 헤더 파라미터 / 응답 헤더 | 0 / 0 |
| operation `description` | 0/62. `summary`는 전부 "METHOD 경로" 형태 |
| 인라인 스키마 | 2개: `POST /assets` multipart, `GET /assets/{id}/download` 바이너리 |

### 3.3 형식 검증이 잡지 못하는 내용상의 관찰

형식은 유효하지만 계약으로 쓰기에 부족한 지점이다. 각 항목은 지적으로 올렸다.

1. **설명이 하나도 없다.** operation 62개와 스키마 50개 모두 `description`이 0개다. 예를 들어 `DELETE /posts/{id}`(`openapi.yaml:149-167`)가 휴지통 이동인지 영구 삭제인지 계약만으로는 알 수 없다. → AUD-P1-08
2. **오류 응답이 `default` 하나다.** 62곳 중 61곳이 같은 문장("Error (400/401/403/404/409/422/429/5xx as applicable)")이고 한 곳(`openapi.yaml:720`)만 "Error"다. 어떤 operation이 409를 내는지, 본문에 무엇이 담기는지 없다. → AUD-P2-03, AUD-P1-04
3. **헤더 계약이 없다.** `MODULE_CONTRACTS.md:6`은 "unsafe method CSRF header"를 요구하지만 변경 메서드 34개 어디에도 헤더가 선언돼 있지 않고, CSRF 토큰을 받는 방법도 없다. 302 응답 두 곳에 `Location`도 없다. → AUD-P1-02
4. **OAuth 시작·콜백이 비인증이다.** `GET /auth/oauth/{provider}/start`(`openapi.yaml:1347-1367`)는 provider 구분 없이 `security: []`이고, 콜백의 `state`는 `required: false`(`openapi.yaml:1392-1395`)다. `MODULE_CONTRACTS.md:6`의 "외부 연결 시작은 로그인·CSRF/nonce/state 검증 필요"와 어긋난다. → AUD-P1-02
5. **`{provider}` 경로 변수가 자유 문자열이다.** `Connection.provider` enum(GOOGLE_LOGIN, GOOGLE_DRIVE, GITHUB)과 연결돼 있지 않다(3곳). → AUD-P1-02
6. **역할 요구가 표현되지 않는다.** `/admin/*` 5개 operation이 관리자 전용이라는 점(`A11:18`)이 OpenAPI에 없다. → AUD-P2-21
7. **같은 enum의 이중 관리.** `GET /jobs`의 `state` 파라미터가 `Job.state`와 같은 7개 값을 따로 적었다(값은 일치). `GET /admin/logs`의 `level`은 enum 없이 문자열이다.
8. **쿠키 이름이 `sessionid` 하나로 고정**돼 있다. 같은 host에서 포트만 다른 PROD·STAGING·TEST가 쿠키를 공유한다. → AUD-P1-03

## 4. JSON Schema 50개 검증

### 4.1 메타 스키마와 구조

| 점검 | 결과 |
|---|---|
| Draft 2020-12 메타 스키마 | 50/50 통과 |
| `$schema` | 50개 모두 `https://json-schema.org/draft/2020-12/schema` |
| `$id` | 50개 고유, 모두 `https://ai-blog-workspace.invalid/contracts/v1/<파일명>` |
| 최상위 타입 | 50개 모두 `object`, 최상위 `additionalProperties: false` |
| `required` 항목이 `properties`에 존재 | 누락 0건 |
| enum 중복 값 | 0건 |
| 중첩 객체 중 추가 속성 허용 | 3곳: `Error.details`, `Node.attrs`, `Node.marks[].attrs` (의도된 자유 형식) |
| 모든 속성이 선택인 스키마 | `PreferencesPatch`, `UserPatch` (빈 `{}` 통과) |
| `title` / `description` | 50 / 0 |
| `examples` / `default` | 0 / 0 |

### 4.2 `$id`와 `$ref` 해석

스키마 파일 사이의 참조는 23개(형제 파일 22개, `Node.json`의 자기 참조 `#` 1개)다. 해석 결과는 도구를 어떻게 쓰느냐에 따라 달라진다.

| 방식 | 결과 |
|---|---|
| 50개 파일을 `$id`로 미리 등록 | 23개 전부 해석 |
| openapi.yaml에서 출발해 파일 경로로 따라감 | 해석됨 (`Graph` → `Post`, `Document` → `Node` 확인) |
| 스키마 파일 하나만 단독으로 열기 | **실패.** `DraftWrite.json` → `https://ai-blog-workspace.invalid/contracts/v1/Document.json`을 찾으려다 `Unresolvable` |

원인은 `$id`가 존재하지 않는 호스트(`.invalid`)의 절대 주소이고 `$ref`가 그에 대한 상대 경로이기 때문이다. JSON Schema 규칙상 상대 참조는 `$id`를 기준으로 풀린다. 검증기에 따라 이 주소를 네트워크로 조회하려 들 수 있다(설치본의 기본 레지스트리는 모르는 주소에 URL 조회를 시도한다). 백엔드 계약 테스트, 프런트 타입 생성, CI 검증기가 서로 다른 방식으로 읽으면 결과가 갈릴 수 있으므로 **"스키마를 읽는 표준 절차" 한 가지를 정해야 한다.** → AUD-P2-08

### 4.3 인스턴스 시험

스키마만으로 무엇이 통과하고 무엇이 거부되는지 예시 약 130건으로 확인했다(총괄 28건, Agent 08 50건, Agent 02 17건, Agent 03 36건. 일부는 같은 내용을 겹쳐 확인했다). 주요 결과만 싣는다.

**정상적으로 거부되는 것**

| 예시 | 결과 |
|---|---|
| `Document`의 루트 노드 type이 `doc`이 아님 | 거부 |
| `Document.schema_version`이 문자열 `"1"` 또는 `2` | 거부 |
| 중첩 노드에 모르는 키 추가 (재귀 참조 확인) | 거부 |
| `PostPatch`에 `trashed` 추가 | 거부 |
| `PostCreate`에 빈 제목 | 거부 |

**문서 규칙과 달리 통과하는 것** (8절 표와 연결)

| 예시 | 어긴 규칙 |
|---|---|
| `JobRequest` kind=GITHUB_PUBLISH에 kind와 idempotency_key만 | `MODULE_CONTRACTS.md:42` |
| `JobRequest` kind=DRIVE_SYNC에 post_id·revision 없음 | `MODULE_CONTRACTS.md:42` |
| `JobRequest` kind=ASSET_UPLOAD에 asset_id 없음 | `MODULE_CONTRACTS.md:42` |
| `ReferenceWrite` type=URL인데 url 없음 / FILE인데 asset_id 없음 / DRIVE_FILE인데 drive_file_id 없음 | `MODULE_CONTRACTS.md:41` |
| `ReferenceWrite` url이 `ftp://…`, `javascript:…` | `MODULE_CONTRACTS.md:41` (http/https만) |
| `ConversionRequest` JSON→MARKDOWN인데 document 없음, MARKDOWN→JSON인데 markdown 없음 | `MODULE_CONTRACTS.md:40` |
| `ConversionRequest` JSON→JSON, MARKDOWN→HTML, MARKDOWN→MARKDOWN | `A04:19` (3방향만 지원) |
| `ConversionResult` target=HTML인데 content 없음 | `MODULE_CONTRACTS.md:40` |
| `RelationWrite` source_id = target_id | `MODULE_CONTRACTS.md:41` (자기 연결 금지) |
| `Document`에 존재하지 않는 노드 type·mark, 임의 attrs | 노드 어휘 미정 (AUD-P1-09) |
| `PublishStatus` PUBLISHED인데 commit_sha 없음, PR_OPEN인데 pr_number 없음 | `A07:21`의 해석 |
| `DriveStatus` connected=false인데 state=SYNCED | `MODULE_CONTRACTS.md:43` |
| `Post` archived·trashed·favorite 모두 true | 상태 조합 규칙 없음 |
| `PostPatch` base_revision만 (바꿀 내용 없음) | — |

**문서가 요구하는데 스키마가 거부하는 것** (계약에 자리가 없는 필드)

| 예시 | 근거 문서 |
|---|---|
| `Document`에 메타 스냅샷(`meta`) 추가 | `A04:18` "Drive 원본 envelope에는 복원에 필요한 메타 스냅샷 포함" → AUD-P1-05 |
| `PublishSettings`에 `id` | `MODULE_CONTRACTS.md:42`의 destination_id가 가리킬 대상 → AUD-P1-01 |
| `ConversionResult`에 미리보기 hash | `MODULE_CONTRACTS.md:40`, `MODULE_CONTRACTS.md:42` approved_preview_hash의 출처 → AUD-P1-01 |
| `ConversionRequest`에 제목·자산 경로 | `A04:22` front matter·이미지 경로 → AUD-P1-01 |
| `JobRequest` POST_DELETE에 확인 증적 필드 | `MODULE_CONTRACTS.md:42` "별도 확인 증적 검증 후 enqueue" → AUD-P1-08 |
| `Version.kind`에 IMPORTANT와 PUBLISHED 동시 | `A05:21` → AUD-P1-16 |
| `Reference`(읽기)에 `drive_file_id` | `ReferenceWrite`에는 있음 → AUD-P2-05 |
| `Job`에 `asset_id` | `JobRequest`에는 있음 → AUD-P2-05 |
| `Log`에 `retry_count`, `post_id` | `A00:426`, `A11:19` → AUD-P2-05 |
| `Post`에 `created_at`, 검색 `snippet` | `A03:18`, `A03:21` → AUD-P2-05 |
| `DocumentSnapshot`에서 `document` 생략(저장 확인 응답) | `SYSTEM_ARCHITECTURE.md:39` "persisted revision/hash" → AUD-P1-04 |
| `PublishStatus`에서 `post_id` 생략 | `GET /publish/status`의 post_id는 선택 → AUD-P2-05 |
| `Notification`에 알림 상태·상세 화면 연결 필드 | `A01:228`이 "확정 필요 사항"으로 적은 항목(알림 범위, 상태, 상세 화면, 읽음 정책) → AUD-P2-21 |
| `Error`로 DRF 기본 오류 본문(`{"detail": …}`) | 공통 예외 처리기가 없으면 계약 위반 → AUD-P2-03 |
| `Log`로 A00-14의 로그 예시 객체 그대로 | `job-1024`가 uuid가 아님, 필드 2개 초과 → AUD-P3-02 |

### 4.4 형식(format) 검사

`format`은 51곳에서 쓰이지만(uuid, date-time, email, uri) JSON Schema 2020-12에서 기본값은 주석이다. 검증기에서 형식 검사를 켜야만 거부된다.

| 형식 | 검사 없이 | 검사 켬 |
|---|---|---|
| uuid `not-a-uuid` | 통과 | 거부 |
| date-time `not-a-date` | 통과 | 거부 |
| date-time `2026-12-11T03:07:00+09:00` | 통과 | **통과** (UTC 강제 불가) |
| email `x` | 통과 | 거부 |
| uri `javascript:alert(1)` | 통과 | **통과** (이 환경에는 uri 검사기가 없음) |

`MODULE_CONTRACTS.md:7`의 "UTC ISO 8601"은 스키마로 강제되지 않는다. 형식 검사를 어디서(DRF Serializer, 계약 테스트) 어떻게 켤지 정해야 한다. → AUD-P2-04

### 4.5 키워드 사용 현황

`$ref` 23, `enum` 32, `format` 51, `pattern` 5, `const` 2, `anyOf` 10, `allOf` 1, `minLength` 5, `maxLength` 4. `if/then/else`, `dependentRequired`, `oneOf`는 0이다. 조건부 필수를 표현할 수 있는 키워드를 한 번도 쓰지 않았다(8절).

## 5. OpenAPI와 JSON Schema의 일치

| 점검 | 결과 |
|---|---|
| `components.schemas` 50개 ↔ 스키마 파일 50개 | 이름 1:1, 각 항목은 정확히 `{$ref: ./schemas/<이름>.json}` |
| 경로에서 직접 참조되는 스키마 | 43개. 나머지 7개는 다른 스키마를 거쳐 도달. 도달 불가 0개 |
| 요청·응답이 스키마 참조가 아닌 곳 | 2곳(multipart 업로드, 바이너리 다운로드) |
| OpenAPI 파라미터 ↔ 스키마 enum | `GET /jobs` state는 `Job.state`와 값 일치(이중 정의). `level`, `provider`는 enum 미연결 |
| 응답 스키마에 토큰·비밀번호 필드 | 없음 (`Account`, `Connection`, `PublishSettings`, `Log` 확인) |

두 문서는 구조적으로 일치한다. 불일치는 "OpenAPI에 쓰인 선택 파라미터"와 "응답 스키마의 필수 필드" 사이에 있다. `GET /publish/status`는 `post_id`가 선택(`openapi.yaml:975-978`)인데 응답 `PublishStatus`는 `post_id`가 필수(`PublishStatus.json:43-47`)여서, post_id 없이 호출했을 때 유효한 응답을 만들 수 없다.

## 6. API 요청·응답 구조 (operation 62개)

줄 번호는 openapi.yaml에서 메서드가 시작하는 줄이다. 오류 응답은 62개 모두 `default → Error`이고 CSRF 헤더는 변경 메서드 34개에 모두 없으므로 표에서는 생략했다. "관찰" 칸이 비어 있으면 계약상 문제를 찾지 못한 것이다.

| # | 줄 | operation | 요청 | 성공 응답 | 관찰 | 지적 |
|---|---|---|---|---|---|---|
| 1 | 14 | GET /posts | q, category_id, tag_id, favorite, archived, trashed, cursor, limit | 200 PostPage | editing_state 필터·정렬 파라미터 없음, 스니펫 필드 없음, archived·trashed 생략 시 의미 미기재 | P2-05 |
| 2 | 72 | POST /posts | PostCreate | 201 Post | 멱등 키 없음, 초기 revision·빈 문서 상태 미기재, 제목 1자 이상 필수 | P2-02, P2-11 |
| 3 | 97 | GET /posts/{id} | — | 200 Post | 휴지통 글 조회 동작 미기재 | |
| 4 | 120 | PATCH /posts/{id} | PostPatch | 200 Post | 즐겨찾기·보관만 바꿔도 base_revision 필수, revision 증가 규칙 미정 | P1-04 |
| 5 | 149 | DELETE /posts/{id} | — | 204 | 휴지통 이동인지 영구 삭제인지 미기재 | P1-08 |
| 6 | 169 | POST /posts/{id}/restore | — | 200 Post | | |
| 7 | 193 | POST /posts/{id}/duplicate | — | 201 Post | 멱등 키 없음, 복제 범위·본문 출처 미기재 | P2-02 |
| 8 | 217 | PUT /posts/{id}/draft | DraftWrite | 200 DocumentSnapshot | 응답에 문서 전체가 필수, 409 본문에 현재 revision 없음 | P1-04 |
| 9 | 247 | GET /posts/{id}/document | — | 200 DocumentSnapshot | revision 지정 조회 불가, Drive 장애 시 동작 미기재 | P2-05, P1-12 |
| 10 | 271 | GET /dashboard | — | 200 Dashboard | published_current를 계산할 A07 데이터 경로 없음 | P2-06 |
| 11 | 290 | GET /categories | cursor, limit | 200 CategoryPage | 정렬 기준이 될 필드 없음 | P2-05 |
| 12 | 317 | POST /categories | CategoryWrite | 201 Category | | |
| 13 | 342 | PATCH /categories/{id} | CategoryWrite | 200 Category | PATCH인데 name 필수 | P2-05 |
| 14 | 371 | DELETE /categories/{id} | — | 204 | 하위 분류·소속 글 처리는 런타임 규칙(문서에 없음) | |
| 15 | 391 | GET /tags | cursor, limit | 200 TagPage | 정렬 기준이 될 필드 없음 | P2-05 |
| 16 | 418 | POST /tags | TagWrite | 201 Tag | | |
| 17 | 443 | PATCH /tags/{id} | TagWrite | 200 Tag | | |
| 18 | 472 | DELETE /tags/{id} | — | 204 | | |
| 19 | 492 | POST /convert | ConversionRequest | 200 ConversionResult | 조건부 필수 미표현, 결과 hash 없음, 글 메타·대상 경로 입력 없음 | P1-01, P2-04 |
| 20 | 517 | GET /storage/drive/status | post_id(선택) | 200 DriveStatus | 전체 수준과 글별 수준이 한 스키마에 섞임, 오류 내용 필드 없음 | P2-05 |
| 21 | 541 | GET /posts/{id}/versions | cursor, limit | 200 VersionPage | 버전 본문 조회·중요 지정 수단 없음 | P1-16 |
| 22 | 573 | POST /posts/{id}/versions/{revision}/restore | — | 202 Job | 멱등 키·기준 revision 없음, `POST /jobs` VERSION_RESTORE와 진입점 중복 | P2-02 |
| 23 | 603 | GET /assets | cursor, limit | 200 AssetPage | 필터·정렬 기준 없음 | P2-05 |
| 24 | 630 | POST /assets | multipart {file, title} | 202 Asset | 멱등 키 없음, 작업 ID와 연결 없음 | P2-02, P2-05 |
| 25 | 663 | GET /assets/{id} | — | 200 Asset | | |
| 26 | 686 | DELETE /assets/{id} | — | 204 | 휴지통·영구 삭제(A09 조율) 계약 없음 | P1-08 |
| 27 | 706 | GET /assets/{id}/download | — | 200 octet-stream | 응답 헤더 미기재, 편집기 이미지 표시용 형식 미정 | P2-24 |
| 28 | 731 | GET /references | cursor, limit | 200 ReferencePage | 검색·유형 필터 없음 | P2-05 |
| 29 | 758 | POST /references | ReferenceWrite | 201 Reference | 조건부 필수 미표현, drive_file_id가 응답에 없음 | P2-04, P2-05 |
| 30 | 783 | PATCH /references/{id} | ReferenceWrite | 200 Reference | PATCH인데 title·type 필수 | P2-05 |
| 31 | 812 | DELETE /references/{id} | — | 204 | | |
| 32 | 832 | GET /posts/{id}/references | cursor, limit | 200 ReferencePage | | |
| 33 | 863 | POST /posts/{id}/references | ReferenceLink | 204 | | |
| 34 | 889 | DELETE /posts/{id}/references/{reference_id} | — | 204 | | |
| 35 | 913 | GET /publish/settings | — | 200 PublishSettings | id 없음, 미설정 상태 표현 불가 | P1-01 |
| 36 | 931 | PUT /publish/settings | PublishSettings | 200 PublishSettings | 과거 대상 이력 조회·권한 확인 결과 없음 | P1-01 |
| 37 | 956 | GET /publish/status | post_id(선택) | 200 PublishStatus | post_id가 선택인데 응답에서는 필수, 집계·이력 없음 | P1-01, P2-05 |
| 38 | 980 | GET /graph | category_id, post_id, depth | 200 Graph | 관계 종류 필터 없음 | |
| 39 | 1015 | POST /graph/relations | RelationWrite | 201 Relation | | |
| 40 | 1040 | PATCH /graph/relations/{id} | RelationWrite | 200 Relation | PATCH인데 모든 필드 필수 | P2-05 |
| 41 | 1069 | DELETE /graph/relations/{id} | — | 204 | | |
| 42 | 1089 | GET /jobs | cursor, limit, state | 200 JobPage | post_id·kind 필터 없음, 관리자 조회 범위 미기재 | P2-05 |
| 43 | 1129 | POST /jobs | JobRequest | 202 Job | 종류별 필수 미표현, destination_id·승인 hash 출처 없음, 삭제 확인 필드 없음 | P1-01, P1-08, P2-04 |
| 44 | 1154 | GET /jobs/{id} | — | 200 Job | Job에 asset_id 없음 | P2-05 |
| 45 | 1178 | POST /jobs/{id}/retry | — | 202 Job | REVIEW_REQUIRED를 풀 때 사용자 결정을 담을 입력 없음 | P1-19 |
| 46 | 1202 | POST /jobs/{id}/cancel | — | 200 Job | 실행 중 취소 접수 여부를 나타낼 필드 없음 | |
| 47 | 1226 | POST /auth/login | Login | 200 Account | 로그인 CSRF·토큰 획득 계약 없음 | P1-02 |
| 48 | 1252 | POST /auth/logout | — | 204 | | |
| 49 | 1267 | GET /auth/me | — | 200 Account | | |
| 50 | 1286 | GET /auth/preferences | — | 200 Preferences | | |
| 51 | 1304 | PATCH /auth/preferences | PreferencesPatch | 200 Preferences | 기본값·초기화 방법 없음 | P3-01 |
| 52 | 1329 | GET /auth/connections | — | 200 ConnectionPage | Page인데 cursor·limit 없음, 재인증 필요 상태 표현 불가 | P1-18 |
| 53 | 1348 | GET /auth/oauth/{provider}/start | provider | 302 | 연결 시작까지 비인증 GET, provider 값 집합 없음 | P1-02 |
| 54 | 1369 | GET /auth/oauth/{provider}/callback | provider, code, state, error | 302 | state가 선택, 연결 콜백도 비인증 | P1-02 |
| 55 | 1402 | DELETE /auth/connections/{provider} | provider | 204 | provider 값 집합 없음 | P1-02 |
| 56 | 1422 | GET /admin/health | — | 200 Health | 관리자 역할 요구 미표현(`/admin` 5개 공통) | P2-21 |
| 57 | 1441 | GET /admin/logs | module, level, trace_id, from, to, cursor, limit | 200 LogPage | Log에 retry_count 없음, level이 enum 아님 | P2-05 |
| 58 | 1491 | GET /admin/backups | — | 200 Backup | 복원 시험 결과·미실행 표시 없음, 결과를 받는 경로 없음 | P2-21 |
| 59 | 1510 | GET /admin/users | cursor, limit | 200 AccountPage | 사용자 생성 operation 없음 | P2-01 |
| 60 | 1538 | PATCH /admin/users/{id} | UserPatch | 200 Account | 자기 강등·마지막 관리자 보호는 런타임 규칙 | |
| 61 | 1568 | GET /notifications | cursor, limit | 200 NotificationPage | 안 읽음 필터·개수 없음 | P2-21 |
| 62 | 1596 | POST /notifications/{id}/read | — | 204 | | |

집계: 계약 보강이 필요한 operation 26개, 가벼운 보완 19개, 문제를 찾지 못한 것 17개.

**멱등 키와 기준 revision의 분포** (변경 메서드 34개 전수): `idempotency_key`는 `PUT /posts/{id}/draft`, `POST /jobs` 2개에만 있고, `base_revision`은 `PATCH /posts/{id}`, `PUT /posts/{id}/draft` 2개에만 있다. 나머지 31개에는 둘 다 없다. `MODULE_CONTRACTS.md:8`은 "변경 API는 필요한 base revision/중복 키 사용"이라고만 하고 어느 operation이 "필요한" 쪽인지 정하지 않았다. → AUD-P2-02

## 7. 필수 필드·데이터 타입·ID·상태값 일관성

### 7.1 상태값과 열거형

| 개념 | 필드 | 값 | 대조 문서 | 판정 |
|---|---|---|---|---|
| 작업 상태 | `Job.state`, `GET /jobs` state | PENDING, RUNNING, SUCCESS, FAILED, RETRYING, CANCELLED, REVIEW_REQUIRED | `A00:451-457`, `A09:18` | 일치 |
| 작업 종류 | `Job.kind`, `JobRequest.kind` | DRIVE_SYNC, ASSET_UPLOAD, GITHUB_PUBLISH, VERSION_RESTORE, POST_DELETE | `A09:18` | 일치. 자산 영구 삭제용 종류 없음(`A06:21`) |
| Drive 동기화 | `DriveStatus.state` | NOT_SYNCED, SYNCING, SYNCED, FAILED, REVIEW_REQUIRED | `MODULE_CONTRACTS.md:43` | 이름 충돌 없음 |
| 발행 | `PublishStatus.state` | NOT_PUBLISHED, PUBLISHING, PR_OPEN, PUBLISHED, FAILED, REVIEW_REQUIRED | `A07:21` | 일치. PR이 병합 없이 닫힌 경우의 값 없음(AUD-P2-25) |
| 배포 | `PublishStatus.deployment_state` | UNKNOWN, PENDING, SUCCESS, FAILED | `A07:21` | 일치 |
| 편집 수명주기 | `Post.editing_state`, `PostPatch.editing_state` | DRAFT, ACTIVE | `A03:19` "DRAFT/ACTIVE 등" | 값 일치. 두 값의 뜻과 전이 주체가 어디에도 없다 |
| 자산 | `Asset.state` | PENDING, READY, FAILED, REVIEW_REQUIRED | `A06:19` | 충돌 없음(문서에는 상태 이름이 없음) |
| 버전 등급 | `Version.kind` | AUTO, IMPORTANT, PUBLISHED | `A05:21` | 일치. 한 값만 가질 수 있음(AUD-P1-16) |
| 관계 | `Relation.type`, `RelationWrite.type` | PRE_REQUISITE, SUBCONCEPT, RELATED, TOOL | `A08:18` | 일치 |
| 자료 유형 | `Reference.type`, `ReferenceWrite.type` | FILE, URL, DRIVE_FILE | `A06:18` | 일치 |
| 연결 | `Connection.provider` | GOOGLE_LOGIN, GOOGLE_DRIVE, GITHUB | `A10:20` | 일치. 경로 변수와는 미연결 |
| 역할 | `Account.role`, `UserPatch.role`, `module-registry.ts:3` | ADMIN, USER | `A10:18` | 일치 |
| 건강 상태 | `Health.db`, `Health.worker` | OK, FAILED, UNKNOWN | `A11:20` | 일치 |
| 백업 | `Backup.state` | SUCCESS, FAILED, UNKNOWN | `A11:21` | 일치. 복원 시험의 성공·실패 값 없음 |
| 경고 | `Warning.severity` | INFO, WARNING, BLOCKING | `MODULE_CONTRACTS.md:40` | 충돌 없음(문서는 BLOCKING과 lossy 경고만 언급) |
| 로그 레벨 | `Log.level` | DEBUG, INFO, WARNING, ERROR, CRITICAL | `A00:426` | 일치 |
| 설정 | `Preferences.theme`, `.language` | system·light·dark, ko·en | `A10:22` | 일치 |
| 스냅샷 출처 | `DocumentSnapshot.source` | DB, DRIVE | `MODULE_CONTRACTS.md:39` | 일치 |
| 발행 방식 | `PublishSettings.mode` | DIRECT, PR | `A07:17` | 일치 |
| 변환 형식 | `ConversionRequest.source`·`.target` | JSON, MARKDOWN / JSON, MARKDOWN, HTML | `A04:19` | 값 일치. 지원하지 않는 조합 3개도 허용 |

상태값 이름은 문서와 스키마 사이에 어긋난 곳이 없다.

### 7.2 ID

| 규칙 | 결과 |
|---|---|
| UUID(`MODULE_CONTRACTS.md:7`) | ID 계열 38개 필드 중 34개가 `string, format: uuid`. `idempotency_key` 2곳도 uuid |
| 예외 4개 | `Error.trace_id`, `Log.trace_id`(문자열), `ReferenceWrite.drive_file_id`(외부 ID), `JobRequest.destination_id`(문자열) |
| 문제 | `destination_id`만 내부 식별자인데 형식과 출처가 없다(AUD-P1-01) |
| 경로 변수 | `{id}`, `{reference_id}`는 uuid, `{revision}`은 0 이상 정수, `{provider}`는 문자열 |
| id가 없는 목록 항목 | `Version`(revision이 키), `Log`, `Connection`(provider가 키) |

### 7.3 시각

시각 필드 11곳이 모두 `format: date-time`이다. UTC는 스키마로 강제되지 않는다(4.4절). `Post`에는 `created_at`이 없고(`A03:18`은 "생성·수정 시각"), `Category`, `Tag`, `Asset`, `Reference`, `Account`, `Relation`에는 시각 필드가 없어 `MODULE_CONTRACTS.md:8`의 "안정적 정렬 `(updated_at,id)`"를 적용할 수 없다. 목록 12개 중 7개가 해당한다.

### 7.4 해시와 revision

| 규칙 | 결과 |
|---|---|
| SHA-256 hex | 5곳 모두 `^[a-f0-9]{64}$`: `DocumentSnapshot.hash`, `ConversionResult.source_hash`, `Version.hash`, `Asset.hash`, `JobRequest.approved_preview_hash` |
| 0 이상 revision | 9곳 모두 `integer, minimum: 0` |
| 문제 | 형식은 일관되지만 **무엇을 해시하는지**(본문만인지, Drive 파일 전체인지)와 **revision을 무엇이 올리는지**가 정해지지 않았다(AUD-P1-04, AUD-P1-05) |

### 7.5 같은 이름의 다른 뜻

| 이름 | 쓰임 |
|---|---|
| `source` | 변환 원본 형식(`ConversionRequest`), 스냅샷 조회 출처(`DocumentSnapshot`), 관계의 출발 글(`source_id`) |
| `owner` | GitHub 저장소 소유자(`PublishSettings.owner`) ↔ 문서 전반에서는 자료를 가진 사용자 |
| `kind` | 작업 종류(`Job`) ↔ 버전 등급(`Version`) |
| `retryable` | `Job.retryable`과 `Job.error.retryable` 양쪽에 있어 값이 어긋날 수 있음 |
| 멱등 키 | 스키마 `idempotency_key` ↔ 문서 "중복 키" ↔ 내부 계약 `key` |

동작을 막지는 않지만 계약을 처음 읽는 담당자가 뜻을 추측하게 된다. → AUD-P3-01

## 8. 조건부 필수 규칙과 스키마 표현

"시험" 칸은 규칙을 어긴 예시가 스키마를 통과했는지다.

| # | 규칙 (근거) | 스키마 표현 | 시험 |
|---|---|---|---|
| 1 | 변환 요청: JSON이면 document, MARKDOWN이면 markdown 필수 (`MODULE_CONTRACTS.md:40`) | 없음 | 위반 통과 |
| 2 | 변환 결과: target JSON이면 document, 그 외 content 필수 (`MODULE_CONTRACTS.md:40`) | 없음 | 위반 통과 |
| 3 | 지원 변환은 3방향 (`A04:19`) | 없음(6조합 허용) | 위반 통과 |
| 4 | BLOCKING 경고가 있으면 적용·발행 금지 (`MODULE_CONTRACTS.md:40`) | 표현 불가(상태 규칙) | — |
| 5 | 자료: FILE→asset_id, URL→url, DRIVE_FILE→drive_file_id (`MODULE_CONTRACTS.md:41`) | 없음 | 위반 3종 통과 |
| 6 | 자료 URL은 http·https만 (`MODULE_CONTRACTS.md:41`, `A06:20`) | 없음(`format: uri`뿐) | `javascript:` 통과 |
| 7 | 관계: 자기 연결 금지, RELATED 무방향 정규화·유일 (`MODULE_CONTRACTS.md:41`) | 표현 불가(필드 비교) | — |
| 8 | 작업: 4개 종류는 post_id+revision (`MODULE_CONTRACTS.md:42`) | 없음 | 위반 통과 |
| 9 | 작업: ASSET_UPLOAD는 asset_id (`MODULE_CONTRACTS.md:42`) | 없음 | 위반 통과 |
| 10 | 작업: GITHUB_PUBLISH는 destination_id+approved_preview_hash+approved_asset_ids (`MODULE_CONTRACTS.md:42`) | 없음 | 위반 통과 |
| 11 | 삭제 요청은 확인 증적 검증 후 접수 (`MODULE_CONTRACTS.md:42`) | **필드 자체가 없음** | 필드를 넣으면 거부 |
| 12 | 임시 저장: base_revision 불일치 409, 같은 키+같은 요청만 이전 결과 (`MODULE_CONTRACTS.md:39`) | 표현 불가(동작). OpenAPI에 409 미기재 | — |
| 13 | SYNCED는 검증된 같은 revision (`MODULE_CONTRACTS.md:43`) | 없음(synced_revision 선택) | 위반 통과 |
| 14 | PR_OPEN이면 pr_number, PUBLISHED면 commit_sha (`A07:21`의 해석) | 없음 | 위반 통과 |
| 15 | 대시보드 수치 정의 (`MODULE_CONTRACTS.md:43`) | 표현 불가. 설명문도 없음 | — |
| 16 | 설정 PATCH는 허용 필드만 (`MODULE_CONTRACTS.md:44`) | 표현됨 | — |
| 17 | 측정값이 없으면 null/UNKNOWN (`MODULE_CONTRACTS.md:45`) | 표현됨 | — |
| 18 | 카테고리 깊이 2 이하 (`A03:18`) | 표현 불가(트리 규칙) | — |
| 19 | 문서 루트는 doc, schema_version은 1 (`A04:18`) | 표현됨(const) | 위반 거부 |
| 20 | `Document.asset_ids`는 본문이 참조하는 자산과 같아야 함 | 없음. 규칙 문장도 없음 | — |
| 21 | 자산이 READY면 mime·size·hash 존재 (일관성 추론) | 없음 | 위반 통과 |
| 22 | 작업이 FAILED·REVIEW_REQUIRED면 error 존재 (일관성 추론) | 없음 | 위반 통과 |
| 23 | UUID·시각·이메일 형식 | 선언됨. 검사는 켜야 동작 | 4.4절 |
| 24 | 해시 64자리 소문자 16진수, revision 0 이상 | 표현됨 | — |

24개 중 스키마에 표현된 것 5개, **표현할 수 있는데 안 된 것 12개**(1, 2, 3, 5, 6, 8, 9, 10, 13, 14, 21, 22), JSON Schema로는 표현할 수 없어 런타임에 두는 것이 타당한 것 6개, 필드가 아예 없는 것 1개다. 12개 중 8개(1, 2, 3, 5, 6, 8, 9, 10)는 문서가 문장으로 직접 정한 규칙이다.

`MODULE_CONTRACTS.md:8`은 이를 "아래 규칙과 런타임 검사로 보완한다"고 밝혔으므로 방침 자체가 틀린 것은 아니다. 다만 그대로 두면 **스키마 기반 계약 테스트가 초록색이어도 규칙 위반을 잡지 못하고**, 프런트·백엔드·Stub이 같은 규칙을 세 번 손으로 구현하게 된다. → AUD-P2-04

## 9. Module Registry와 TypeScript 계약

`module-registry.ts`(13줄)는 단독으로 컴파일된다(tsc 6.0.2, strict, exit 0). 파일 첫 줄은 "Proposal only; validate in A00 before adopting"이다.

사용성 시험 결과:

| 시험 | 결과 | 의미 |
|---|---|---|
| `load()`를 `React.lazy`에 전달 | 통과 | 지연 로딩과 호환 |
| 메뉴 그룹에 없는 값(`"quick"`) | 타입 오류 | 그룹 검사는 동작 |
| props가 필요한 우측 패널 등록 | **타입 오류(TS2322)** | 현재 글 ID 같은 문맥을 패널에 줄 수 없다 |
| 메뉴에 `icon` 지정 | **타입 오류(TS2353)** | 접힌 사이드바의 아이콘(`A01:81`)을 담을 자리가 없다 |
| 중복 id, 중복 path, 빈 `roles` | **통과** | "Reject duplicate IDs/routes"(`module-registry.ts:12`)는 주석뿐이고 검증 수단이 없다 |
| `NavigationGuard.saveDraft` 실패 | `{ok: false}`뿐 | 실패 사유(충돌, 오프라인, 권한)를 전달할 수 없다 |

A01이 요구한 계약(`A01:220-223`의 A01-C01~C04 "확정 필요 사항")과 대조하면 모듈 표시명, 아이콘, 활성 조건(정적 boolean뿐), 패널 열림/닫힘·페이지별 상태, 가드 등록 방법, UI 경로 표가 빠져 있다. → AUD-P2-09

## 10. 내부 공개 계약 (C03~C11)

`MODULE_CONTRACTS.md:28-36`의 9개 내부 계약은 함수 이름과 인자를 한 줄로 나열한 수준이다. 반환 타입, 오류 분류, 호출 주체(owner·principal) 인자, 트랜잭션 경계가 없고, 문서 본문이 전제하는 호출 일부는 소비자 목록에 없다. 상세는 [DEPENDENCY_VALIDATION.md](DEPENDENCY_VALIDATION.md) 6절에 있다. → AUD-P1-06, AUD-P1-07

## 11. 확인하지 못한 것

| 항목 | 이유 |
|---|---|
| Redocly lint / bundle | 실행 권한이 거부되어 실행하지 못했다(외부 패키지를 받아 실행하는 명령). 번들 때 `$id`와 `Node`의 재귀 참조가 어떻게 처리되는지 모른다 |
| Spectral 등 다른 lint | 실행하지 않았다 |
| openapi-typescript, drf-spectacular 등 생성·대조 도구 | 실행하지 않았다. `openapi-typescript` 7.13.0의 peer가 `typescript ^5.x`인데 최신 TypeScript는 7.0.2라는 점만 npm 메타데이터로 확인했다 |
| 실제 요청·응답이 계약을 따르는지 | 구현이 없다 |
| DRF의 기본 오류 본문·403 동작, 브라우저의 포트 간 쿠키 공유 | 공식 문서와 RFC 문구로만 확인했고 실행으로 재현하지 않았다 |
| Tiptap이 내보내는 JSON이 `Node.json`의 5개 키와 정확히 일치하는지 | 직접 만든 Tiptap 형태 샘플로만 확인했다. 실제 편집기 출력으로 검증하지 않았다 |
| `DOCUMENT_CHECK.md:6`의 "Document 예제 정상/오류 입력 최소 검증" | 예제 파일이 저장소에 없어 같은 입력으로 재현할 수 없다. 같은 취지의 시험은 직접 만들어 수행했다(4.3절) |

## 12. 재현 방법

저장소 밖 작업 폴더의 스크립트를 저장소 경로를 인자로 주어 실행한다. 스크립트는 저장소를 읽기만 한다.

```bash
python -I tools/validate_openapi.py   <저장소 경로> <출력 폴더>   # 3.1절
python -I tools/validate_schemas.py   <저장소 경로> <출력 폴더>   # 4.1~4.4절
python -I tools/main_struct_checks.py <저장소 경로> <출력 파일>   # 3.2, 4.1, 5절
python -I tools/oas_inventory.py      <저장소 경로> <출력 폴더>   # 6절의 줄 번호·요청·응답
python -I tools/u08_schema_checks.py  <저장소 경로>               # 4.2, 4.3, 6절
tsc --noEmit -p <임시 tsconfig>                                    # 9절
```

필요한 패키지: `openapi-spec-validator==0.9.0`, `jsonschema==4.26.0`, `PyYAML`, `typescript`, `@types/react`.
