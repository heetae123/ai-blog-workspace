# Build log — MVP-A 전체 모듈 (feature/mvp-a-modules)

- 계획: [`../PLAN.md`](../PLAN.md)
- 시작: 2026-12-12 (KST), 기준 `4373456` (A00 최소 골격)

## 진행 현황

| 단계 | 모듈 | 계약 보강 | 구현 | 통합 검증 | 독립 검토 | 커밋 |
|---|---|---|---|---|---|---|
| 준비 | 앱 사전 등록, 계획 | — | ✅ | ✅ check | — | `07786b9` |
| S1 | A10, A01, A04, A09-Core | ✅ v0.4.0 | ✅ | ✅ | ✅ [S1 검토](./2026-12-12-review-s1.md) | `5701cec` |
| S2 | A03, A05 | ✅ v0.5.0 | ✅ | ✅ | ✅ [S2~S5 검토](./2026-12-12-review-s2-s5.md) | `6aa8744`·`25574d0` |
| S3 | A06 | ✅ v0.6.0 | ✅ | ✅ | ✅ | `9b765db` |
| S4 | A02, A07, A08 | ✅ v0.6.0 | ✅ | ✅ | ✅ | `25574d0`·최종 |
| S5 | A09-Orchestration, A11, A12 | ✅ v0.7.0 | ✅ | ✅ | ✅ | `9b765db`·최종 |

## 단계별 기록

### S1 (2026-12-12)

계약 보강: A10·A04·A09-Core·A01 지적 10건을 작성자 제안으로 닫음(MODULE_CONTRACTS 8~12절, operation 66 → 71). 이어 S2(A03·A05, 13~14절, 74개)와 S3·S4(A06·A02·A07·A08, 15~18절, 85개) 계약도 미리 보강했다.

구현(모듈별 병렬, 각자 자기 폴더): A10 `backend/apps/accounts`, A09-Core `backend/apps/jobs`, A04 `packages/converter` + `backend/apps/converter`, A01·A10 화면 `frontend/src`.

통합(직접): 공통 설정(`AIBW_*`, Fernet 키, fake 외부 어댑터는 TEST만), `cryptography` 51.0.1, 이미지 빌드 컨텍스트를 저장소 루트로 바꾸고 백엔드 이미지에 Node와 변환기 CLI 포함, Compose `worker` 서비스, 프론트 `@aibw/converter` 별칭과 연결 시험, `check.sh`·CI에 변환기 단계, 응답 계약 검증 도우미의 스키마 간 `$ref` 해석.

캐시를 지운 전체 검사(`scripts/check.sh --audit`):

| 항목 | 결과 |
|---|---|
| 계약 정적 시험 | 92 passed |
| 변환기 TS | 932 passed, typecheck·build 통과 |
| 백엔드 ruff·format·mypy(131 파일)·migration 검사 | 통과 |
| 백엔드 pytest (실제 PostgreSQL) | 368 passed (A10 126 + A09 118 + A04 71 + 기존) |
| 프론트 typecheck·lint·test·build | 117 passed (계약 변경 뒤 `gen:api` 재생성) |
| 의존성 취약점 | pip-audit 0, npm audit 0(프론트·변환기) |

Docker TEST 실제 HTTP(127.0.0.1:18580): 비로그인 `/auth/me` 401, CSRF 없는 로그인 403 `CSRF_FAILED`, 틀린 비밀번호 401 `A10_INVALID_CREDENTIALS`, 로그인 200 → `/auth/me` 200, `/convert`가 컨테이너 안 Node CLI로 Markdown → Document 변환(수식 노드, `javascript:` 링크 제거 경고), `/auth/connections` 3종 NOT_CONNECTED, `/jobs/summary` 200, worker 시작 로그.

화면(Playwright, 390·1280): 로그인·로그인 오류·작업 공간·드로어·계정 설정·외부 연결·없는 주소. 가로 넘침 없음. 고친 것: 390px 헤더 버튼 글자가 음절 단위로 쪼개짐(`nowrap`), 사이드바·드로어 배경이 화면 아래까지 닿지 않음, 체크박스 터치 영역. 캡처: `screenshots/s1/`.

남은 것: 백엔드 시험 1건의 ResourceWarning(`test_real_adapters`), 알림 API는 A11(S5)까지 404(화면은 숨김 처리).

### S2~S5 (2026-12-12)

계약: S5 보강(v0.7.0) — 19절 A09-Orchestration(영구 삭제 계획 → 일회성 `confirm_token` → `POST_DELETE` 6단계, GitHub 철회는 별도 `GITHUB_UNPUBLISH`), 20절 A11, 21절 A12. OpenAPI operation 87개, 계약 정적 시험 95.

구현(모듈별 병렬, 각자 자기 폴더): A03·A05·A06·A07·A08 백엔드, A02·A03·A05·A06·A07·A08·A09·A11 화면, A11 백엔드와 S5 추가 인터페이스(A09-Core·A10·A03·A05·A06·A07), A09-Orchestration, A12 운영 구성·스크립트·E2E.

통합(직접): 비밀은 STAGING·PROD에서 `*_FILE`만(평문 env 거부), CSRF 토큰을 `GET /auth/csrf` 본문 기준으로 바꾸고 `CSRF_FAILED`에 1회 자동 재발급·재시도(환경 공통 프론트 이미지 → 같은 이미지 ID 승격 가능), `LOGGING`에 DB handler 연결(앱 로딩 전 import 문제 수정, 시험에서는 off), scheduler heartbeat를 A09 인터페이스로, 홈 "연동과 작업 상태" 카드(A01이 각 모듈 API를 직접 읽음, 계약 11.2), 헤더 알림 링크, 상세 화면의 참고 자료·발행 링크, 같은 hash 미리보기 우회 결함 수정, Git Bash 경로 변환 결함 수정(실제 스택에서 재현·확인), 413 응답 보안 헤더, KaTeX 글꼴 CSP, 모바일 헤더·패널, 프론트 비동기 시험 대기 5초(부하 시 거짓 실패 방지).

독립 검토: [2026-12-12-review-s2-s5.md](./2026-12-12-review-s2-s5.md) — High 2 · Medium 7 · Low 13 · E2E 결함 6, 모두 수정·회귀 시험.

최종 검증(마지막 코드 변경 뒤, 직접 실행):

| 항목 | 결과 |
|---|---|
| 계약 정적 시험 | 95 passed |
| 변환기 TS | 932 passed, build 통과 |
| 백엔드 ruff·format·mypy(336 파일)·migration 검사 | 통과 |
| 백엔드 pytest (실제 PostgreSQL, 캐시 지움) | **1198 passed** (`check.sh --audit` 안에서 실행, 22분) |
| 프론트 typecheck·lint(오류 0, 경고만)·build | 통과 |
| 프론트 vitest | **469 passed** |
| E2E (Playwright, Docker TEST, 1280×800·390×844) | **65 passed, 2 skipped** (삭제 토큰 10분 만료 — `E2E_SLOW_EXPIRY=1`에서만). 핵심 여정은 두 화면 크기 모두 로그인 → 새 글 → 자동 저장 → 이미지 → Drive 동기화 → 발행 미리보기·승인 → 발행 → 관계 → 휴지통 → 영구 삭제(발행 기록 유지) → 화면에서 철회까지 실제 상태 전이로 통과 |
| 의존성 취약점 | pip-audit 0(runtime·dev), npm audit 0(프론트·변환기·gen-api·e2e) |

참고: 캐시를 지운 `check.sh --audit` 한 번은 백엔드까지 모두 통과한 뒤 프론트 vitest 도중 **시스템 메모리 부족으로 중단**됐다(코드 문제 아님). 프론트 vitest·build·audit은 같은 코드로 별도 실행해 통과를 확인했다.

화면 확인: E2E `visual.spec`가 19개 화면 × 2 크기에서 가로 넘침·44px 미만 터치 대상·영어 상태 코드 노출을 검사, 캡처는 `screenshots/e2e/`. 직접 확인한 것: 모바일 홈(긴 제목 줄바꿈, 상태 카드 세로 배치), 모바일 편집기 미리보기(KaTeX·Mermaid가 CSP 아래에서 그려짐), 삭제된 글의 발행물 화면, 관리자 로그.

미검증(실계정·실환경 필요)과 후속 개선: 검토 보고서 4절.

### 후속 작업과 STAGING 실계정 검증 (2026-12-12)

후속 4건: 관리자 로그 화면 사건 이름 한국어화·요청 기록 기본 숨김(A11-R02), 영구 삭제 성공 뒤 그 글의 편집기 복구 기록 자동 삭제(A09-R06, §19.5), 프론트 lint 경고 34 → 0, 이미지 자리의 FILE 자료 거부(`A06_ASSET_NOT_USABLE` `reason=KIND_MISMATCH`, A03 sink가 자료별 노드 종류 전달, A06-R05·A03-R05) + 편집기 한국어 안내.

STAGING(`aibw-staging`, `http://127.0.0.1:8081`, `AIBW_EXTERNAL_MODE=real`, 비밀은 저장소 밖 폴더의 `*_FILE`)에서 사용자가 만든 Google OAuth 클라이언트로 실제 확인:

| 항목 | 결과 |
|---|---|
| Google 로그인 왕복(동의 → 코드 교환 → ID 토큰 검증) | 통과 |
| 연결 안 된 Google 계정 로그인 거부(`A10_GOOGLE_ACCOUNT_NOT_LINKED`) | 통과 |
| Google 계정 연결 → 로그아웃 → Google로 로그인 | 통과(사용자 브라우저) |
| Drive 연결(refresh token 보유) | 통과 |
| 첫 동기화 때 Drive 최상위 폴더 자동 생성 | 통과 |
| 글 생성·저장 → `DRIVE_SYNC` → 조회(`synced_revision` 일치, 본문) | 통과 |
| 수정 → 재동기화(Drive 파일이 최신 revision과 일치) | 통과 |
| 버전 보존(`POST /posts/{id}/versions`) | 통과 |
| access token 만료(STAGING DB에서 `expires_at`을 과거로) → 동기화 시 자동 갱신 | 통과(새 만료 시각, `a10_token_refresh` 1건) |
| 휴지통 → 삭제 계획 → `POST_DELETE` → 404, Drive 글 파일 휴지통 이동 | 통과 |
| 컨테이너 5개 로그의 토큰·client secret·인증 코드 형태 문자열 | 0건 |

이때 고친 것: Google 범위 긴 이름 동일시(`scopes_satisfied`, A10-R03 시험), 비밀 파일 BOM 허용(시험), nginx 접근 로그에서 쿼리 문자열 제거(`nginx -t` 통과). GitHub 실계정·PROD는 아직이다.


최종 재검증(후속·STAGING 수정 뒤, 직접 실행):

| 항목 | 결과 |
|---|---|
| 계약 정적 시험 | 95 passed |
| 백엔드 ruff·format·mypy(336 파일)·migration 검사 | 통과 |
| 백엔드 pytest(캐시 없이) | 1202 passed, 1 failed → 원인: `test_restore_execute_with_confirmation_runs_the_steps_in_order`가 가짜 `curl` 없이 실제 TEST 스택(18580)의 health에 의존(스택을 멈추자 120초 대기로 실패). 가짜 health 응답(`Shims.curl_health`)을 넣어 고친 뒤 a12 91 passed |
| 프론트 typecheck·lint(경고 0·오류 0)·build | 통과 |
| 프론트 vitest | 476 passed |
| E2E(최신 코드로 TEST 스택 재빌드) | 63 passed, 2 skipped, 1 failed → 모바일 관리자 로그 화면의 새 "요청 기록 숨기기" 체크박스에 A11 입력칸 높이 규칙이 적용돼 터치 대상 판정 24×44. 체크박스를 규칙에서 빼고 재실행: 두 화면 크기 모두 통과. 390px 실제 캡처로 확인 |

### STAGING GitHub 실계정·정식 배포·백업 복원 (2026-12-12)

GitHub(사용자가 만든 OAuth App, 비공개 시험 저장소 `aibw-staging-blog`)로 실제 확인:

| 항목 | 결과 |
|---|---|
| GitHub 연결(`repo` 범위, PKCE) | 통과 |
| 저장소 목록·발행 설정(DIRECT) | 통과 |
| 이미지 포함 글 미리보기(비공개 저장소·EXIF 안내) → 승인 → 직접 커밋 | 통과: 글 Markdown(front matter, 상대 경로 이미지)과 이미지가 한 커밋 |
| 수정 → `outdated` 표시 → 재발행(이미지 UNCHANGED, 글 MODIFY) | 통과 |
| 철회(살아 있는 글) | 통과: 글·이미지 삭제 커밋, 상태 UNPUBLISHED |
| 재발행 → 영구 삭제(계획에 발행물 표시) → 삭제된 글의 발행물 철회 | 통과: `post_exists=false`로 철회 커밋 |
| PR 방식 발행 → PR 열림(`PR_OPEN`) → 저장소에서 병합 → 새로고침 | 통과: `PUBLISHED`, `pr_state=MERGED`, `IN_SYNC` |
| 컨테이너 5개 로그의 GitHub·Google 토큰·client secret·인증 코드 | 0건 |

운영 절차(실제 실행):

| 항목 | 결과 |
|---|---|
| `age` v1.4.0 설치(공식 릴리스), STAGING 백업 키(개인 키는 백업과 다른 폴더) | 완료 |
| `deploy.sh --env STAGING --version 0.1.0 --execute`(로컬 태그) | 통과: 백업(암호화) → 빌드 → 정지 → 기동 → health → check_runtime → smoke → 릴리스 기록(이미지 ID). 적용할 migration 없음 |
| 백업 → 임시 프로젝트(`aibw-restore`, 8082) 복원 → `verify_restore` | PASSED, 40초(행 수 32표 일치, 자료 hash, 읽기 캐시, health, 토큰 2개 복호화). 임시 프로젝트는 삭제 |
| PROD 스크립트(에이전트 세션) | 설계대로 거부: `refused: AIBW_AGENT is set`(exit 3). PROD는 운영자 실행 — `docs/ops/PROD_FIRST_DEPLOY.md` |

이때 찾아 고친 결함:
- Windows 사용자 PATH의 따옴표 든 항목(`C:\"` 등) 때문에 Git Bash가 docker에 PATH를 넘기지 못해 `docker-credential-desktop`을 못 찾고 이미지 빌드 실패 → `common.sh`가 따옴표 든 PATH 항목을 제거(실제 배포로 확인, shellcheck 0).
- `restore.sh`가 `verify_restore` 출력과 함께 앱 JSON 로그 줄까지 `restore-test.json`에 써 JSON이 깨짐(다음 백업의 A11 기록 실패 원인) → 보고서 줄만 남김, 시험 추가.
- PROD Docker 방식: 사용자 결정 (다) 같은 엔진·규칙 운영 → 릴리스 기록 `unverified[]`에 남기고 "운영 준비 완료"로 표시하지 않음.

