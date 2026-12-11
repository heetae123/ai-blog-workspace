# PLAN — MVP-A 전체 모듈 구현 (feature/mvp-a-modules)

- 작성일: 2026-12-12 (KST)
- 요청 (2026-12-12): "모듈을 하나도 빠짐없이 다 만들고 그 이후에 PR을 나에게 보여줘"
- 기준: `feature/a00-foundation` (`4373456`, draft PR #1) 위에 쌓는다. 기획 SSOT는 `docs/planning/A00~A12`, `docs/decisions/AUDIT_FINAL_DECISIONS.md`, `docs/contracts/`.
- 진행 기록: `Test Report/build-log-mvp-a.md` (단계마다 갱신). A00 최소 골격 계획은 `Test Report/plan-a00-2026-12-12.md`.

## 1. 목표와 완료 기준

A01~A12를 모두 구현하고 A00의 남은 범위(STAGING·PROD 구성, 공통 화면 틀)를 채운다. 완료 기준:

1. OpenAPI 71개 operation(S1 계약 보강 후, 이후 단계에서 늘 수 있음) 전부가 실제로 구현되고, 응답이 JSON Schema로 검증된다(계약 시험).
2. 각 모듈 기획서 §4의 `Axx-Rxx` 시험이 자동 시험으로 존재하고 통과한다(외부 실환경이 필요한 항목은 6절 규칙).
3. Docker TEST에서 핵심 사용자 여정이 실제 상태 전이로 통과한다(E2E, MASTER_TEST_PLAN INT-xx 중 TEST에서 가능한 항목).
4. `scripts/check.sh --audit` 전부 통과, 독립 검토 지적 반영.
5. 사용자에게 PR 하나로 제시한다. 병합은 사용자가 한다(AUD-04).

## 2. 단계 (MODULE_DEPENDENCIES·A12 통합 순서)

| 단계 | 모듈 | 핵심 산출물 |
|---|---|---|
| S1 | A10 인증, A01 작업 공간, A04 변환, A09-Core | 로그인·세션·CSRF·환경설정·OAuth 연결 틀 / 레이아웃·메뉴·모듈 등록 / 공통 TS 변환기(브라우저·서버) / 작업 테이블·worker·상태 전이·재시도 |
| S2 | A03 게시글, A05 Drive | 게시글·분류·태그·검색·임시 저장·읽기 캐시·가져오기 / Drive 어댑터·동기화·버전 |
| S3 | A06 자료 | 업로드·자산·참고 자료·게시글 연결 |
| S4 | A02 편집기, A07 발행, A08 그래프 | Tiptap 편집·Markdown·미리보기·자동 저장 / GitHub 어댑터·발행·철회 / 관계·그래프 |
| S5 | A09-Orchestration, A11 관리, A12 통합 | 저장·발행·삭제 워크플로 / 관리·모니터링·알림 / STAGING·PROD Compose, 백업·복원·배포 스크립트, E2E |

각 단계: ① 계약 보강(그 단계 모듈의 남은 감사 지적을 작성자 제안으로 닫음) → ② 구현(모듈별 병렬, 자기 폴더만) → ③ 통합 검증(check.sh, Docker TEST, E2E) → ④ 독립 검토 → ⑤ 수정 → 로컬 커밋.

## 3. 공통 규칙 (모든 모듈 에이전트가 따름)

### 폴더와 소유
- 백엔드: `backend/apps/<app>/` — accounts(A10), posts(A03), converter(A04), drive(A05), assets(A06), publish(A07), graph(A08), jobs(A09), adminops(A11). 앱은 이미 `INSTALLED_APPS`와 `config/urls.py`(`api/v1/`)에 등록돼 있다. 공통 파일(`config/`, `shared/`)은 바꾸지 않는다. 필요하면 보고한다.
- 프론트: `frontend/src/modules/<a01..a11>/`. 화면 등록은 A01이 만든 레지스트리(`frontend/src/app/registry`)에 모듈별 등록 파일 하나로 한다.
- 공통 변환기: `packages/converter/` (A04 소유, TypeScript, DOM 의존 없음). 프론트는 별칭 `@aibw/converter`로 쓰고, 백엔드는 빌드된 CLI(`packages/converter/dist/cli.mjs`)를 Node 하위 프로세스로 호출한다(AUD-02, 작성자 선택: 실행 프로세스 방식).
- 계약 파일(`docs/contracts/`)은 단계 ①에서만 바꾼다. 구현 중 계약 변경이 필요하면 보고한다.

### 모듈 간 호출 (AUD-P1-06)
- 다른 모듈은 `apps/<app>/interfaces.py`의 공개 함수·`Protocol`·`dataclass`로만 부른다. 다른 앱의 모델·테이블을 직접 import해 쓰지 않는다(읽기 전용 FK 참조는 허용, 삭제 동작은 PROTECT 기본).
- 다단계 작업은 A09-Core의 `enqueue(JobRequest)`와 `register_handler(kind, handler)`를 쓴다. A09-Core는 다른 모듈을 import하지 않는다.

### 외부 서비스 (Google Drive, GitHub, Google 로그인)
- 각 모듈은 외부 호출을 어댑터 `Protocol` 뒤에 둔다: `apps/drive/adapters/`, `apps/publish/adapters/`, `apps/accounts/oauth/`.
- 실제 어댑터(`google_*.py`, `github_*.py`)를 공식 API 규격대로 작성한다. 실제 계정 시험은 사용자가 시험 계정을 준비한 뒤 STAGING에서 한다(D-14).
- TEST 환경용 시험 어댑터(`fake_*.py`)는 계약을 끝까지 구현한 대체물이다(파일 시스템·DB에 저장, 실패 주입 가능). 설정 `AIBW_EXTERNAL_MODE=fake|real`. **fake는 APP_ENV=TEST에서만 허용**하고 STAGING·PROD는 시작 시 거부한다. fake는 Stub이 아니므로 `STUB:` 표식을 달지 않는다(MODULE_CONTRACTS 7절에 규칙 추가).

### 데이터·계약
- 모든 HTTP 응답은 OpenAPI의 해당 스키마와 일치해야 하며, 모듈마다 응답 계약 시험(`docs/contracts/schemas`로 검증)을 둔다.
- 오류는 `shared.errors`의 공통 코드 또는 `Axx_` 모듈 코드(`AppError`)만 쓴다.
- 변경 요청은 `idempotency_key`·`base_revision` 규칙(MODULE_CONTRACTS 4절)을 따른다. 소유자 검사는 서버에서 한다(실제 사용자 1명이어도 유지, AUD-06).
- 시각은 timezone-aware, 응답은 ISO 8601.

### 시험
- 백엔드는 실제 PostgreSQL(`compose.testdb.yaml`, 127.0.0.1:55480). 병렬 작업 충돌을 피하려고 에이전트마다 `POSTGRES_DB=aibw_test_<app>`을 쓴다(시험 DB 이름이 `test_aibw_test_<app>`이 됨).
- 픽스처가 최종 상태를 손으로 주입해 실제 상태 전이를 건너뛰지 않는다. 핵심 흐름은 실제 API 호출로 상태를 만든다.
- 각 모듈 기획서 §4의 `Axx-Rxx`마다 시험 이름이나 docstring에 ID를 적는다.
- 프론트는 Vitest + Testing Library. 화면은 빈·긴 이름·오류·로딩 상태를 포함한다. 한국어 문구, `word-break: keep-all`, 버튼 44px 이상, 390px에서 가로 넘침 없음.

### 기술 선택 (작성자 제안, 검토 필요)
- 프론트: React Router 7, TanStack Query 5, Tiptap(StarterKit·Table·Image·CodeBlockLowlight 등), KaTeX, Mermaid, @xyflow/react(그래프)
- 변환기: TypeScript, `markdown-it`(Markdown → 토큰) + 자체 Tiptap JSON 매핑, 자체 Markdown 직렬화기
- 작업 실행: PostgreSQL 작업 테이블 + `python manage.py run_worker`(Compose `worker` 서비스), `SELECT … FOR UPDATE SKIP LOCKED`
- GitHub 인증: GitHub OAuth App(`repo` 범위)으로 저장소 목록·발행(AUD-P1-20, 미확정 B-02의 작성자 제안)
- E2E: Playwright(설치된 Chrome 또는 CI의 Chromium)

## 4. 남은 감사 지적을 닫는 위치

| 지적 | 단계 | 담당 |
|---|---|---|
| AUD-P1-02 외부 연결 시작·CSRF, AUD-P1-20 GitHub 인증, AUD-P2-29 인증 세부 | S1 | A10 |
| AUD-P1-09 노드·서식 목록·손실 등급, AUD-P2-23 HTML 정화 | S1 | A04 |
| AUD-P1-07 작업 접수 포트, AUD-P1-19 사용자 확인 입력, AUD-P2-26 작업 계약 | S1 | A09-Core |
| AUD-P2-09 화면 등록 타입, AUD-P2-05 조회 계약 | S1 | A01 |
| AUD-P1-04 revision·409, AUD-P1-12 동기화 주체·중간 임시본, AUD-P2-02·06·11·14 | S2 | A03 |
| AUD-P1-05 Drive 원본 파일 스키마, AUD-P1-17 폴더·Picker, AUD-P1-18 재연결 | S2 | A05 |
| AUD-P2-07 자산 사용 기록, AUD-P2-24 내려받기 | S3 | A06 |
| AUD-P1-11 Markdown 모드 자동 저장, AUD-P2-10 복구 버퍼, AUD-P2-12 | S4 | A02 |
| AUD-P1-01 발행 요청 계약, AUD-P2-25 PR 닫힘, AUD-P2-28 | S4 | A07 |
| AUD-P2-27 관계·그래프 계약 | S4 | A08 |
| AUD-P1-08 삭제 절차 나머지, AUD-P2-21·30·31, AUD-P2-19 커버리지 | S5 | A09·A11·A12 |

## 5. Git

- 브랜치 `feature/mvp-a-modules`에서 단계마다 로컬 커밋한다. 에이전트는 병합하지 않는다.
- 전체 완료 후 Push하고 PR 하나를 만들어 사용자에게 보여 준다. 병합은 사용자가 한다.

## 6. 하지 않는 것·한계

- 운영(PROD) 데이터 생성·변경, 운영 배포·복원 실행(AUD-12: 스크립트만 작성하고 TEST·STAGING에서 시험).
- 실제 Google·GitHub 계정 시험: 시험 계정이 없으므로 실제 어댑터는 작성·단위 시험(HTTP 모의)까지 하고, 실계정 시험(INT-04·07·20 등)은 "미검증"으로 기록한다.
- 운영 OS 사용자 격리(AUD-03): 절차서와 검증 스크립트를 작성하고, 실제 OS 사용자 생성은 사용자가 한다.
