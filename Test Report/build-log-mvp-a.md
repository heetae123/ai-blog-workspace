# Build log — MVP-A 전체 모듈 (feature/mvp-a-modules)

- 계획: [`../PLAN.md`](../PLAN.md)
- 시작: 2026-12-12 (KST), 기준 `4373456` (A00 최소 골격)

## 진행 현황

| 단계 | 모듈 | 계약 보강 | 구현 | 통합 검증 | 독립 검토 | 커밋 |
|---|---|---|---|---|---|---|
| 준비 | 앱 사전 등록, 계획 | — | ✅ | ✅ check | — | `07786b9` |
| S1 | A10, A01, A04, A09-Core | ✅ v0.4.0 | ✅ | ✅ | 진행 | (이번 커밋) |
| S2 | A03, A05 | ✅ v0.5.0 | | | | |
| S3 | A06 | ✅ v0.6.0 | | | | |
| S4 | A02, A07, A08 | ✅ v0.6.0 | | | | |
| S5 | A09-Orchestration, A11, A12 | | | | | |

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
