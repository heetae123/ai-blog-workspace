# AI Blog Workspace — A12 통합 검증 및 로컬 배포 상세 기획서

- 문서 버전: 1.1 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
통합 검증 및 로컬 배포 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00~A11 |
| 소유 범위(초안) | infra/**, scripts/**, tests/integration/**, tests/e2e/**, CI 및 릴리스 문서(공통 변경 승인). 배포·백업·복원·롤백 절차와 스크립트 작성(운영 실행은 사용자, AUD-12). |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A12-01/02 사용자 변경: 개인 PC 로컬 전용, Tailscale·LAN·공개 도메인 제외. A12-03 B 자동 테스트→STAGING→사용자 승인→로컬 PROD. 감사 후 결정: AUD-03 운영 OS 사용자·권한 격리, AUD-04 사용자 직접 병합, AUD-10 A09-Core 선행, AUD-12 운영 배포·복원은 사용자 실행과 별도 검증 세션 검토.

| 역할(AUD-12) | 담당 |
|---|---|
| 배포·백업·복원·롤백 절차 및 스크립트 작성 | 개발 에이전트 |
| TEST/STAGING에서 실행 및 검증 | 허용된 개발·검증 에이전트 |
| A12 산출물 독립 검토 | 별도 검증 세션(작성자 자체 검토만으로 승인 금지) |
| 운영 배포 승인 및 실행 | 사용자 |
| 실제 운영 데이터 복원 승인 및 실행 | 사용자 |

- 운영 PC에 Docker Compose 프로젝트 TEST/STAGING/PROD 분리. 웹만 127.0.0.1에 바인딩(예: 8080 PROD, 8081 STAGING, TEST 별도), IPv6 필요 시 ::1만 명시; backend/worker/DB는 내부 network, DB 포트 공개 금지. 역방향 프록시 단일 origin, SPA fallback은 API 경로 제외. host firewall 및 실제 listen 주소·다른 기기 접속 차단 검증. 0.0.0.0 host publish/터널/port forwarding 금지.
- 로컬이란 서비스 외부 접근 차단이지 완전 오프라인 아님. Drive/GitHub/OIDC는 outbound HTTPS 필요. 운영 PC가 꺼지면 worker와 자동 저장·백업도 멈춤; 재기동 시 A09 복구. CI는 코드/테스트만, 운영 PC와 데이터 접근 권한 금지. 실제 외부 API 시험은 별도 테스트 계정/폴더/repo.
- A00 기반 §15 검증 및 사용자 승인/기준 커밋 → 독립 모듈 개발 → feature PR·통합 브랜치 CI → STAGING 실제 검증 → 독립 검증 보고/사용자 직접 병합(AUD-04) → main 동일 검증 산출물 승격(운영 반영은 사용자가 실행). 개발 중 Stub 제거, 테스트 mock 유지. 실패 시 담당 수정 PR 후 회귀 검증. 실제 코드를 배포하기 전 사용자 별도 승인. 스크립트는 대상 환경을 명시하고 실행 전 환경·버전·백업·영향 범위를 확인하며, 운영 복원은 데이터 변경에 대한 명시적 확인을 요구. 검증되지 않은 스크립트는 운영에 실행하지 않고 에이전트에 PROD 제어 권한을 주지 않는다.
- 통합 순서 A00→A01/A10/A04/A09-Core→A03/A05→A06→A02/A07/A08→A09-Orchestration→A11→A12(AUD-10); 실제 UI 연동은 A09-Orchestration 완료 후 최종 확인. 세부 단계는 실제 의존성 검증 결과로 확정. 개발 의존성과 최종 연동 의존성을 구분. 리소스는 PC 사양 측정 후 설정; 테스트 환경 작업 후 종료, 운영 볼륨 무단 prune 금지.
- 릴리스 기록: commit/digest, migration version, env 이름, 테스트 보고, 승인, 백업/복원 결과. STAGING과 동일 artifact 사용, 코드/이미지 달라지면 재검증. 이전 이미지 보존, DB 호환성 검사 후 롤백; 데이터 손실 가능 복원은 사전 백업/사용자 승인.
- 백업 제안: 실행 중 매일 1회 DB pg_dump, staging assets와 연결 메타 및 암호화 키 별도 안전 보관; Drive 원본·중요/발행 버전의 별도 복사본, GitHub commit ID/필요 발행 파일 보관. 로컬 디스크와 다른 보호된 저장 위치 필요(미지정). 최근 7일·4주 보관 초안, 월 1회 별도 DB 복원 시험, RPO 24h(PC 켜져 있을 때), RTO 2h 목표는 실측 필요. 백업/키/원본을 Git에 커밋 금지.

## 3. 선행 인터페이스 및 데이터 계약
MASTER_TEST_PLAN.md, MODULE_CONTRACTS.md; 실제 포트/PC 사양/backup 장소/OAuth 등록은 구현 전 확인. 실제 배포·외부 연동은 수행하지 않음.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A12-R01 | 로컬 전용 보안 | loopback·포트·LAN 차단·CSRF·환경 격리, 개발 OS 사용자의 운영 자원 접근 거부(AUD-03) — 기대 결과 일치, 실패·경계 포함 |
| A12-R02 | 전체 사용자 E2E | 로그인→편집→자료→Drive→GitHub→그래프 — 기대 결과 일치, 실패·경계 포함 |
| A12-R03 | 장애 복구 | 동시 수정/timeout/재시작/부분 실패/외부 충돌 — 기대 결과 일치, 실패·경계 포함 |
| A12-R04 | 배포·마이그레이션 | 승인·digest·기존 DB 보존·rollback, 운영 실행은 사용자 — 기대 결과 일치, 실패·경계 포함 |
| A12-R05 | 백업 복원 | 별도 환경 restore·해시·키·외부 매핑 검증 — 기대 결과 일치, 실패·경계 포함 |
| A12-R06 | 독립성·품질 | RAG 미실행 정상·임시 Stub 제거·CI·별도 검증 세션 검토·GitHub 권한 강제 범위 확인(AUD-04) — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S5 계약 보강, 작성자 제안)

2026-12-12. AUD-03·AUD-12와 AUD-P2-19·AUD-P2-30·AUD-P2-31의 A12 부분을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 21절, 스키마는 `BackupManifest`가 기준이며 이 절과 다르면 계약을 따른다.

- 산출물 목록과 경로는 21.1이다(`infra/` 대신 저장소 최상위의 `compose.*.yaml`과 `scripts/ops/`, `tests/e2e/`, `docs/ops/`).
- 환경 표(21.2): 프로젝트 `aibw-test`·`aibw-staging`·`aibw-prod`, 포트 18580·8081·8080(127.0.0.1만), STAGING·PROD의 비밀은 파일, PROD는 build 없이 STAGING에서 검증한 이미지 ID만 쓴다. 호스트는 Windows 11 + Docker Desktop 전제.
- 로컬 전용 검증 `verify_local_only.sh`, 운영 격리 절차서와 `verify_isolation.sh`(21.3). OS 계정 생성과 PROD에서의 실행은 사용자가 한다. 엔진 분리 방법은 사용자 결정이다.
- 스크립트 공통(21.4): `--env` 필수, PROD는 대화형·`AIBW_AGENT` 없음·`--i-am-the-operator`·확인 문구가 모두 있어야 한다. 에이전트는 TEST·STAGING에서만 실행한다.
- 백업(21.5): `pg_dump` + `/data` tar, STAGING·PROD는 `age` 암호화, `manifest.json`, 일간 7·주간 4 보관, 키는 백업에 넣지 않음, 실행은 운영 계정의 작업 스케줄러. 결과는 `record_backup`으로 A11에 기록.
- 복원(21.6): TEST·STAGING 대상, 검사 → 교체 → migration → 다른 환경이면 외부 자격 증명 삭제 → `verify_restore` → `restore-test.json`.
- 배포·되돌리기(21.7): 사전 확인 → 백업 → migration → 건강 확인·smoke → 실패 시 되돌리기(되돌릴 수 없는 migration이면 멈추고 복원 안내). 릴리스 기록은 `docs/ops/releases/<version>.json`.
- E2E(21.8): Playwright, Docker TEST(fake 어댑터). INT 항목을 TEST 자동·STAGING 실계정·사용자 전용으로 나눴다.
- CI 추가와 커버리지 측정 정의(21.9), 릴리스 점검표·미검증 항목·사용자 결정 항목(21.10).
- 통합자에게 넘기는 공통 변경: `config/env.py`의 `*_FILE` 읽기, frontend 이미지의 환경별 build 인자 제거, `asset-scheduler` 서비스, `ci.yml` 작업, PLAN 공통 규칙의 `AIBW_AGENT=1`.
