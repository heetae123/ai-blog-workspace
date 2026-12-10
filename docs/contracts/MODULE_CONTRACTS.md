# 모듈 간 선행 계약 — 검토용 v0.1

2026-12-11 KST. 사용자가 승인한 기능 방향을 개발 가능한 초기 계약으로 구체화한 제안. 구현·API 실연동 결과가 아니며, A00 기반 구현 전 검토/승인/기준 커밋 필요. OpenAPI 3.1 및 JSON Schema 2020-12. API 경로는 `/api/v1` 기준, UI 경로는 별도.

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
| C03-DRAFT | A03 → A02/A09 | write(base_revision, document, key) → snapshot; snapshot(post, revision); reconcile_verified(post, rev, hash, external_ref) → exact cleanup |
| C03-POST | A03 → A08/A06/A09 | authorized_post(owner,id), search/summary; 타 모듈 직접 테이블 쓰기 금지 |
| C04-CONVERT | A04 → A02/A09 | ConversionRequest → ConversionResult; source/target 별 필드 검증, 지원 노드/경고/원본 보존 |
| C05-STORE | A05 → A09/A06 | put_verified(owner, logical_id, bytes, expected_hash, prior_ref) → external_id/hash; get_verified; reconcile; conflict handling |
| C06-ASSET | A06 → A02/A09 | authorized_asset, prepare_publish_assets(selected_ids) → safe paths+bytes+hashes; references(owner,post) |
| C07-PUBLISH | A07 → A09 | publish(prepared files, destination, base commit, revision, key) → commit/pr ref+state; reconcile existing result; never force |
| C09-JOB | A09 → A02/A11 | enqueue(JobRequest) → Job; read/retry/cancel; lease and checkpoint state |
| C10-AUTH | A10 → all | principal/role/owner scope; scoped credentials server-only; no raw token in response/log |
| C11-OBS | A11 → A01/A12 | health/logs/backup/notifications; read-only system metrics |

## 4. 중요한 상태·필드 조건
- DraftWrite: base_revision가 현재 값과 다르면 409; 동일 키+동일 요청의 재전송만 이전 결과 반환. 메타 변경과 본문 변경이 revision을 올리는 규칙을 A03가 일원화. 저장 중 후속 버전 유지. Snapshot source는 DB/DRIVE 실제 조회 출처.
- ConversionRequest JSON이면 document, MARKDOWN이면 markdown 필수. 결과 target JSON이면 document, 그 외 content 필수. BLOCKING 경고는 적용/발행 금지; 사용자 승인된 lossy 경고는 미리보기 hash와 함께 묶어 검증. 변경된 원본에는 이전 승인 재사용 금지.
- Reference FILE은 asset_id, URL은 http/https URL, DRIVE_FILE은 drive_file_id 필요. 서버 URL 자동 접속 금지. Relation RELATED 무방향 정규화·unique, 나머지는 방향 유지. 권한 및 자기 연결 금지.
- JobRequest DRIVE_SYNC/GITHUB_PUBLISH/VERSION_RESTORE/POST_DELETE는 post_id+revision, ASSET_UPLOAD는 asset_id; GITHUB_PUBLISH는 destination_id+approved_preview_hash+approved_asset_ids 필수. 실제 승인된 preview와 대상 비교, 공개 파일 명시. 삭제 요청은 별도 확인 증적 검증 후 enqueue. 성공 단계 참조는 내부 DB에 보존, UI는 요약만.
- DriveStatus SYNCED는 검증된 동일 revision 의미; PublishStatus PR_OPEN과 PUBLISHED 구분, deployment_state는 독립. Dashboard total은 휴지통 제외(보관 포함), draft는 활성 작성중, published_current는 현재 revision의 검증 발행 기준. 서로 배타적인 합계 아님.
- 사용자 설정 서버 PATCH는 허용 필드만, LocalStorage는 UI 배치만; 인증/토큰/본문 금지. 복구 본문 IndexedDB 제안은 A02의 별도 경계 및 정리 절차를 적용.
- A11 관리자 지표는 읽기 전용, 실제 수치 없으면 null/UNKNOWN. job retry는 A09 권한/상태 검사 재사용.

## 5. 승인 전에 남은 기술 검증
OpenAPI validator/DRF/TS 생성 호환성, 노드별 JSON 스키마·변환 fixture, OAuth localhost redirect·권한, Drive 파일 선택/동시 수정, GitHub renderer 및 PR 정책, 데이터베이스 migration/인덱스, 포트/자원/백업 경로. 계약 스키마 변경은 A00 승인 PR, 영향 모듈 재검증. HTTP 문서는 초안이며 세부 응답, CSRF/redirect 헤더, 입력별 조건, 실제 provider 흐름은 구현 전 보강한다.
