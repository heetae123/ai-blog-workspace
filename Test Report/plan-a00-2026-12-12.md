# PLAN — A00 최소 골격 (feature/a00-foundation)

- 작성일: 2026-12-12 (KST)
- 기준: `docs/planning/A00_FOUNDATION.md` 2.0, 계약 v0.2, `docs/decisions/AUDIT_FINAL_DECISIONS.md`
- 기준 커밋: `96cef92` (로컬 main, Push 안 함)
- 사용자 선택 (2026-12-12): 문서 커밋 후 브랜치 작업 / 남은 기준 커밋 전 지적 중 A00에 직접 필요한 것은 작업 중에 닫기 / 첫 범위는 A00 최소 골격 / AUD-03 OS 사용자 격리는 PROD 구성 전에 적용

## 1. 목표

React+Vite+TS 프론트엔드와 Django+DRF 백엔드, PostgreSQL을 Docker TEST 환경(127.0.0.1)에서 실제로 띄우고, 브라우저 → 프론트 → 백엔드 → DB 경로를 HTTP로 통과시킨다. 공통 오류 응답, Trace ID, 구조화 로그, 계약 검증, 테스트·검사 스크립트를 갖춘다.

## 2. 범위

| 포함 | 제외 (다음 단계) |
|---|---|
| 백엔드 골격: 설정(환경 변수), 사용자 모델 지정, 공통 오류·오류 코드, Trace ID, JSON 로그, 서비스 상태 API | 모듈 기능(A01~A12), 로그인 API(A10), CSRF 발급 API |
| 프론트 골격: app/modules/shared 구조, API 클라이언트, 오류 경계, 서비스 상태 화면 | 작업 공간 레이아웃(A01), 디자인 시스템 |
| Docker: `compose.yaml` + `compose.test.yaml` (db, backend, frontend) | STAGING/PROD Compose, 운영 OS 사용자 격리(사용자 선택: PROD 구성 전) |
| 계약: `/health` operation·`ServiceHealth` 스키마 추가, 계약 정적 검사, 응답 계약 테스트 | 타입 자동 생성 도구 선정 |
| 검사 스크립트 `scripts/check.sh`, GitHub Actions 정의 파일 | 브랜치 보호 실제 설정(Push 이후) |
| Stub 표식 규약과 탐지 스크립트 | A09-Core |

## 3. 기술 선택 (작성자 제안, 검토 필요)

- Python 3.12, Django 5.2 LTS, DRF 3.16, psycopg 3, gunicorn, pytest·pytest-django, ruff, mypy(django-stubs)
- Node 22, React 19, Vite, TypeScript, Vitest, React Testing Library
- PostgreSQL 17 (alpine 이미지), nginx(alpine)로 프론트 정적 파일 제공 + `/api/` 프록시 → 같은 origin이라 CORS 불필요
- API 기준 경로 `/api/v1` (OpenAPI `servers`)

## 4. 감사 지적 처리 (A00에 직접 필요한 것)

| 지적 | A00 조치 |
|---|---|
| AUD-P1-03 환경별 쿠키 | 세션·CSRF 쿠키 이름에 환경 접두사(`aibw_test_…`) |
| AUD-P2-03 오류 코드 | 공통 오류 코드 목록과 DRF 오류 변환기. 모듈 코드는 `Axx_` 접두사 |
| AUD-P1-06 Stub 규약 | Stub 표식·위치 규칙과 탐지 스크립트(STAGING 모드에서 실패) |
| AUD-P1-13 A00 범위 | 이 계획서 2절과 6절의 소유 표 |
| 사용자 모델 지정 | 첫 Migration 전에 UUID 기본 키 사용자 모델(`accounts.User`, role ADMIN/USER, AUD-06) |

AUD-P1-01·02·04·05는 해당 모듈(A07·A10·A03·A05) 착수 전에 닫는다.

## 5. 단계별 파일

1. **계약** (A00): `docs/contracts/openapi.yaml`에 `GET /health`(`A00_get_health`, 인증 불필요) 추가, `schemas/ServiceHealth.json` 신규, `MODULE_CONTRACTS.md`에 공통 오류 코드 표.
2. **백엔드** (`backend/`): `pyproject.toml`, `requirements*.txt`, `manage.py`, `config/{settings,urls,wsgi,asgi}.py`, `shared/{errors,trace,logging,health}.py`, `apps/accounts/`(사용자 모델·Migration), 테스트, `Dockerfile`.
3. **프론트** (`frontend/`): Vite 설정(개발 프록시), `src/app/`(App, ErrorBoundary), `src/shared/api/`(client, types), `src/modules/`(빈 자리), 테스트, `Dockerfile`, `nginx.conf`.
4. **인프라**: `compose.yaml`, `compose.test.yaml`, `.env.test.example`, `scripts/make_env_test.py`(로컬 `.env.test` 생성, Git 제외), `.gitignore`, `.dockerignore`.
5. **검사**: `tests/contract/`(OpenAPI·스키마 정적 검사), `scripts/check_stubs.py`, `scripts/check.sh`, `.github/workflows/ci.yml`.
6. **보고**: `Test Report/build-log-2026-12-12.md`, 검토 후 `Test Report/2026-12-12-review.md`.

## 6. 경로 소유 (A00 기준, CODEOWNERS로 옮길 수 있는 형태)

| 경로 | 소유 | 비고 |
|---|---|---|
| `backend/config/`, `backend/shared/`, `frontend/src/app/`, `frontend/src/shared/` | A00 | 모듈 등록 연결 지점은 A01(프론트)·각 모듈(백엔드 App) PR에서 승인 후 변경 |
| `backend/apps/accounts/` | A10 (A00이 모델만 선점) | |
| `backend/apps/<module>/`, `frontend/src/modules/<module>/` | 해당 모듈 | |
| `compose*.yaml`, `infra/`, `scripts/`, `.github/` | A00 → A12 | |
| `tests/contract/` | A00 | 모듈별 계약 시험 추가는 해당 모듈 |
| `docs/contracts/` | A00 관리, 변경은 사용자 승인 | |

## 7. 검증 항목

| ID | 항목 | 방법 |
|---|---|---|
| TS-01 | 백엔드 lint·타입 | `ruff check`, `mypy` |
| TS-02 | 백엔드 단위 시험 (PostgreSQL) | pytest: 오류 변환(401/403/404/405/422/500), Trace ID 생성·전달·위조 거부, 로그 JSON·비밀값 가림, 상태 API |
| TS-03 | 응답 계약 | 상태 API와 오류 응답을 `docs/contracts/schemas`로 검증 |
| TS-04 | 계약 정적 검사 | OpenAPI validator, 스키마 메타 검사, `$ref` 해석 |
| TS-05 | 프론트 타입·시험·빌드 | `tsc --noEmit`, Vitest(클라이언트 오류 해석, CSRF 헤더, 화면의 성공/실패 표시), `vite build` |
| TS-06 | 실제 HTTP 통합 | Docker TEST에서 `127.0.0.1:18080` → nginx → Django → PostgreSQL. 상태 API 200, 없는 경로 404 JSON, Trace ID 헤더 |
| TS-07 | 환경 격리 기본 | 포트가 127.0.0.1에만 묶임, DB 포트 비공개, 쿠키 이름 접두사, `.env.test` Git 제외 |
| TS-08 | 첫 Migration | 빈 DB에 `migrate` 성공, 사용자 모델 UUID 기본 키 |
| TS-09 | Stub 탐지 | TEST 모드 통과, STAGING 모드에서 표식 있으면 실패 |
| TS-10 | 의존성 취약점 | `pip-audit`, `npm audit --audit-level=high` |
| TS-11 | 화면 확인 | 데스크톱·390px 스크린샷으로 상태 화면 확인(한글 줄바꿈, 실패 상태 표시) |

## 8. 하지 않는 것

Push, Release, 운영(PROD) 환경 생성, 외부 API 호출, 실제 비밀값 사용.
