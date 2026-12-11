# AI Blog Workspace — A09 작업 상태 및 복구 상세 기획서

- 문서 버전: 1.1 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
작업 상태 및 복구 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A09-Core: A00 / A09-Orchestration: A00, A03, A04, A05, A06, A07; A10 권한 (AUD-10) |
| 소유 범위(초안) | backend/apps/jobs/**, frontend/src/modules/jobs/**; jobs/steps/attempts/leases. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A09-01 C 일시적 오류만 자동 재시도 / A09-02 C 개별 상태 및 통합 페이지.
- AUD-10: 내부 개발 단계를 A09-Core와 A09-Orchestration으로 나눈다(새 제품 모듈 추가 아님). Core는 공통 작업 등록, 상태 전이, 재시도, 중복 실행 방지, 체크포인트 및 복구 인터페이스와 작업 종류별 실행기 등록 지점이며 A00 기준 커밋 직후 먼저 개발하고 외부 연동 모듈에 역으로 의존하지 않는다. A05~A07 등은 Core 계약으로 외부 API별 실행기를 등록한다. Orchestration은 실제 저장·발행·자료·삭제 워크플로의 결합과 복구이며 해당 모듈 구현 뒤에 한다.
- 작업 종류 DRIVE_SYNC, ASSET_UPLOAD, GITHUB_PUBLISH, VERSION_RESTORE, VERSION_PRESERVE(중요·발행 버전 보존, AUD-08), POST_DELETE, GITHUB_UNPUBLISH(명시적 외부 발행물 삭제, AUD-11). 입력 revision/hash/destination 고정, job_id/idempotency_key/owner, step result refs, attempts, lease_until, next_attempt_at, error/trace. 일반 CRUD는 동기 처리. 상태 PENDING/RUNNING/SUCCESS/FAILED/RETRYING/CANCELLED/REVIEW_REQUIRED.
- 초기 제안: PostgreSQL durable job table + 별도 Django worker management command(같은 코드 이미지, broker 도입 유보). 트랜잭션 SELECT FOR UPDATE SKIP LOCKED, lease/heartbeat, 만료 lease 조정; worker 종료 시 새 작업 중단, 진행 작업 결과 확인. 외부 네트워크 호출은 lock 밖. 같은 목적지·게시글 외부 write 직렬화, DB unique 제약과 외부 식별값으로 멱등성.
- PENDING→RUNNING→SUCCESS(검증 후), 일시 오류→RETRYING→RUNNING, 한도 초과→FAILED, 결과 불명확/충돌→REVIEW_REQUIRED, 대기 중 취소→CANCELLED. 실행 중 취소는 안전한 단계에서만, 외부 효과 롤백 보장 금지. 사용자 승인/수정 후 FAILED/REVIEW_REQUIRED 재개 시 원래 입력 검증 및 기존 성공 단계 재사용. 변경된 revision은 신규 job.
- 재시도 초안 최대 4회(초회 제외), exponential backoff 2/4/8/16초 + jitter, Retry-After 우선 및 장기 지연 허용; 429/일시 5xx/timeout만, 401은 제한된 토큰 갱신 한 번 후 사용자 안내; 403/409/validation은 수동 확인. timeout은 먼저 외부 결과 조회. 백오프 수치는 실제 연동 시험 후 조정.
- 작업 화면 상태/단계/시각/오류/재시도 버튼(권한 및 가능 상태 확인), A01 요약. 초기 폴링(활성 작업 2~5초 제안, 백그라운드 완화), SSE는 필요 시 후속. 저장·발행 실패 분리, DB와 외부 결과 reconciliation. 백업/복원은 A11/A12 별도 운영 절차.
- AUD-11 POST_DELETE 단계(작성자 제안): 확인 → 삭제 진행 표시 → Drive 원본·보존 버전 정리 → 관계·자료 연결 정리(다른 게시글이 쓰는 자료는 유지) → 임시 본문·읽기 캐시 삭제 → 관리 레코드 삭제(A07 발행 기록과 post_id는 tombstone으로 남겨 이후 GITHUB_UNPUBLISH 요청·재시도 가능). GitHub 발행물은 건드리지 않으며 로컬 삭제와 외부 삭제(GITHUB_UNPUBLISH) 상태를 구분. 외부 삭제 실패 시 재시도할 수 있도록 작업 식별자와 최소 발행 위치 정보를 보존.
- AUD-09: DRIVE_SYNC 성공(업로드·hash 검증) 뒤에만 A03의 읽기 캐시 교체와 동일 snapshot 정리를 요청한다.

## 3. 선행 인터페이스 및 데이터 계약
/jobs, /jobs/{id}, /jobs/{id}/retry, /jobs/{id}/cancel. 내부 adapter protocols; A01-C07~09. worker 및 lease 기간은 사전 검증.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A09-R01 | 상태 전이·체크포인트 | 허용/금지 전이, success 검증, Core 단독 테스트(외부 모듈 없이 등록·전이·재시도·재시작) — 기대 결과 일치, 실패·경계 포함 |
| A09-R02 | 동시성 및 복구 | lease 만료·강제 종료·경합·중복 방지 — 기대 결과 일치, 실패·경계 포함 |
| A09-R03 | 재시도 분류 | 429/timeout/403/409/Retry-After·재시도 소진 — 기대 결과 일치, 실패·경계 포함 |
| A09-R04 | 작업 화면 | 실제 상태·수동 재시도·취소 권한 — 기대 결과 일치, 실패·경계 포함 |
| A09-R05 | 부분 실패 재개 | Drive 성공 후 GitHub만 재시도 — 기대 결과 일치, 실패·경계 포함 |
| A09-R06 | 삭제·버전 작업 | POST_DELETE 단계별 실패·재개, GitHub 기본 유지, GITHUB_UNPUBLISH 실패 재시도, VERSION_PRESERVE 중복 방지 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S1 계약 보강, 작성자 제안)

2026-12-12. A09-Core 범위에서 AUD-P1-07·AUD-P1-19·AUD-P2-26을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·10절, 스키마는 `Job`·`JobRequest`·`JobResolve`·`JobSummary`가 기준이며 이 절과 다르면 계약을 따른다.

- 포트: `apps/jobs/interfaces.py`의 `enqueue`·`register_handler`·`get_job`·`retry`·`cancel`·`resolve`(10.1절). Core는 A00 외 모듈을 import하지 않고, 실행기는 각 모듈이 `AppConfig.ready()`에서 등록한다.
- 접수 진입점은 종류마다 하나다(10.2절). `POST /jobs`는 DRIVE_SYNC·GITHUB_PUBLISH·POST_DELETE·GITHUB_UNPUBLISH만 받고 나머지는 422 `A09_KIND_NOT_CLIENT_REQUESTABLE`. 실행기가 없으면 422 `A09_KIND_NOT_AVAILABLE`.
- 상태 전이는 10.3절 표만 허용한다. 금지된 retry·cancel·resolve는 409 `A09_INVALID_STATE`.
- lease 60초·heartbeat 15초·`lease_token` 확인, 재시도 최대 4회(2·4·8·16초 + jitter, `retry_after_seconds` 우선), `(owner_id, idempotency_key)` unique, concurrency_key 직렬화, 단계 체크포인트(10.4절).
- 사용자 확인: `Job.review`(이유·선택지·토큰)와 `POST /jobs/{id}/resolve`(decision + review_token + idempotency_key). 확인 대기 작업 뒤의 같은 대상 작업은 PENDING으로 기다리며 `blocked_by`를 보여 준다(10.5절).
- `Job` 응답에 `created_at`·`started_at`·`finished_at`·`next_attempt_at`·`max_attempts`·`steps`·`allowed_actions`·`cancel_requested`·`owner_id`·`asset_id`·`destination_id`를 더했다. `GET /jobs`는 `kind`·`post_id`·`scope` 필터, `GET /jobs/summary`는 배지용 집계.
- 보관: SUCCESS·CANCELLED 30일, FAILED 90일.
- 시험 추적: A09-R01(허용·금지 전이 전부, 시험용 실행기로 Core 단독), A09-R02(lease 만료·worker 강제 종료·두 worker 경합·같은 키 재전송·낡은 worker의 기록 거부), A09-R03(retryable 분류·`retry_after_seconds`·소진), A09-R04(retry·cancel·resolve 권한과 상태, 타 계정 접근 404), A09-R05(체크포인트 재사용). A09-R06과 실제 워크플로는 A09-Orchestration(S5).

## 구현 기준 (S5 계약 보강, 작성자 제안)

2026-12-12. A09-Orchestration 범위에서 AUD-P1-08의 남은 부분(영구 삭제 절차)을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드 `A09_POST_NOT_TRASHED`·`A09_DELETE_CONFIRM_INVALID`·`A09_DELETE_BLOCKED`)·19절, 스키마는 `PostDeletionPlan`·`JobRequest.confirm_token`이 기준이며 이 절과 다르면 계약을 따른다.

- 코드 위치: `backend/apps/jobs/orchestration/`, 화면은 `frontend/src/modules/a09/`. Core 파일은 다른 앱을 import하지 않고 오케스트레이션만 A03·A05·A06·A07·A08·A10의 `interfaces.py`를 쓴다(19.1).
- 작업 종류는 늘리지 않는다. 저장·발행·철회·버전·자산 업로드는 소유 모듈의 실행기를 그대로 쓰고 오케스트레이션이 등록하는 실행기는 `POST_DELETE` 하나다(19.2). 자산 영구 삭제는 A06의 동기 처리, 계정 단위 정리는 없다.
- 영구 삭제: `POST /posts/{id}/deletion-plan`(지워질 것·남을 것·차단 사유·10분짜리 일회성 토큰) → `POST /jobs`(`POST_DELETE`, `confirm_token`). 단계는 `mark` → `precheck` → `commit_point` → `drive_trash` → `purge_local`(한 트랜잭션: A07 미리보기, A06 사용 기록, A08 관계, A03 글) → `finalize`(19.5).
- 본문 2절의 POST_DELETE 단계 초안과 다른 점: "삭제 진행 표시"는 A03의 내부 표시이고 `Post` 스키마에 넣지 않는다. GitHub 철회는 이 작업이 부르지 않고 화면이 별도 `GITHUB_UNPUBLISH`로 접수한다. Drive에 닿지 못하면 확인 대기(`RETRY`·`ACCEPT_REMOTE` = Drive 파일을 남기고 마침·`ABORT`)다.
- 확정 지점(`commit_point`) 전에 실패·취소되면 표시를 지워 글을 복원할 수 있게 하고, 뒤에 멈추면 FAILED의 retry 또는 새 계획(`resume`)으로 끝낸다.
- Core에 더하는 것(19.7): `JobRequestData.confirm_token`, `register_job_listener`, `list_active_jobs`, `beat`·`list_heartbeats`, `queue_stats`, `register_periodic`. 절전 복귀는 기존 lease 만료 규칙과 worker 1개 직렬 실행으로 처리한다(19.3).
- 작업 화면(19.8): `/jobs`, `/jobs/:jobId`, `/posts/:postId/delete`. 조치는 `allowed_actions`만 보이고 모두 확인 입력을 거친다. 상태·종류 문구 표가 기준이다.
- 시험 추적: A09-R06(19.6), A09-R04의 화면 부분, A09-R05의 통합 확인(INT-11). 실제 API 호출로 상태를 만들고 음성 사례를 포함한다.
