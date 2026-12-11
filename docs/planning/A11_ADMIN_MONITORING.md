# AI Blog Workspace — A11 시스템 관리 및 모니터링 상세 기획서

- 문서 버전: 1.1 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
시스템 관리 및 모니터링 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00, A09, A10 |
| 소유 범위(초안) | backend/apps/monitoring/**, frontend/src/modules/admin/**; 로그/백업 상태 조회 및 감사 기록. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A11-01 B 확장형 읽기 중심 / A11-02 B 웹 로그 검색·필터·상세.
- 관리자만 사용자 관리(활성/비활성, 삭제 별도 승인), 연동 상태, 실패 작업·재시도(A09 요청), DB/worker health, CPU/RAM/디스크 사용량, 백업 최근 실행/검증 상태 조회. 서버 shell·Docker socket·컨테이너 재시작·자동 장애 대응·운영 배포/복원 실행 제외(AUD-12, AUD-03). 작업 상태(Core·Orchestration 구분 없이 A09 조회)와 게시글 읽기 캐시의 검증 시각(A03 상태 조회 재사용)을 읽기 전용으로 표시(AUD-09). 사용자 작업 화면에는 본인 상태만 노출.
- 구조화 JSON 로그 시간/레벨/모듈/action/trace_id/job_id/error_code/duration/retry, 필터/페이지·상세. 토큰·비밀번호·헤더·개인 본문 제외, 오류 원문 redact. 초기 로그 rotating file/제한된 읽기 어댑터, 30일 및 최대 용량 제안; 감사 로그 별도, 접근 자체 기록. 파일 경로를 사용자 입력으로 열지 않음.
- CPU/RAM은 애플리케이션/컨테이너 측정값부터 제공, host 수치와 구분; Docker socket/host root mount 없이 읽기 가능한 지표 사용. 측정 불가 시 UNKNOWN, 가짜 0% 금지. 디스크는 관리 볼륨 기준; 외부 연결 상태는 제한된 요청/캐시 및 최종 확인 시각.
- 백업: A12 운영 절차로 DB dump + 앱 staging/자료 매핑·키 별도 보호 + Drive 원본/버전 별도 복제. UI는 백업 실행 결과·마지막 복원 테스트 상태만 확인, 자동 복구/운영 DB 직접 복원 버튼 제외. 개인 PC 종료 시 스케줄 실행 불가 표시. 알림은 A09 실패/중요 상태를 읽기 모델로 제공, 별도 메시징 엔진 제외.

## 3. 선행 인터페이스 및 데이터 계약
/admin/health, /admin/logs, /admin/backups, /admin/users, /notifications; A09 retry API. 측정/보관 수치 및 백업 방식은 제안.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A11-R01 | 관리 화면 | 역할 검사·사용자/연동/실패 작업 — 기대 결과 일치, 실패·경계 포함 |
| A11-R02 | 로그 조회 | 필터·trace·마스킹·권한·경로 검증 — 기대 결과 일치, 실패·경계 포함 |
| A11-R03 | 자원/건강 상태 | 실제 측정값·UNKNOWN·범위 표시 — 기대 결과 일치, 실패·경계 포함 |
| A11-R04 | 백업·알림 | 실제 결과, 실패/미검증 구분·재시도 감사 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S5 계약 보강, 작성자 제안)

2026-12-12. AUD-P2-21과 AUD-P2-30의 A11 부분을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 20절, 스키마는 `Health`·`Log`·`LogPage`·`Backup`·`BackupPage`·`BackupManifest`·`Notification`·`NotificationPage`가 기준이며 이 절과 다르면 계약을 따른다.

- 폴더는 `backend/apps/adminops/`, `frontend/src/modules/a11/`이다(1절의 초안 경로 대신 PLAN의 폴더). 의존은 `A11 → A09-Core·A10·A00`뿐이다.
- `/admin/*`는 ADMIN 전용(비로그인 401, USER 403), `/notifications*`는 로그인한 사용자가 자기 것만(20.1).
- 건강 상태: DB 확인, A09-Core heartbeat(worker·scheduler), 대기열 수, A10 연결 상태 집계, backend 컨테이너 cgroup의 CPU·메모리, `AIBW_DATA_DIR` 디스크, 백업 최신 여부, 로그 저장 상태. 측정 못 하면 null·`UNKNOWN`(20.2).
- 로그: 출처는 DB 테이블이다. 2절의 "rotating file/제한된 읽기 어댑터" 초안 대신, 공통 JSON 로그 기록을 로그 handler가 DB에 한 번 더 싣는다(Docker socket·파일 경로 없음). 작업 전이와 감사 기록은 직접 적는다. 보관 30일(감사 180일)(20.3).
- 백업: A12 스크립트가 `manage.py record_backup`으로 manifest를 넘긴 기록만 보여 준다. 실행·복원 버튼은 없다(20.4).
- 사용자 관리: A10 `list_users`·`update_user`를 부르고 감사 기록을 남긴다(20.5).
- 알림: `notify`·`notify_admins`로 만들며 MVP-A의 계기는 작업 전이(listener), 백업 실패·오래됨, 프로세스 멈춤이다. 읽음·모두 읽음·보관 규칙은 20.6.
- 화면: `/admin/health`, `/admin/logs`, `/admin/users`, `/admin/backups`(20.7).
- 통합자에게 넘기는 공통 변경: `LOGGING`에 DB handler 추가, 설정 3개(20.8). 관리 명령 `record_backup`·`verify_restore`·`check_runtime`은 A11이 가진다.
- 시험 추적: A11-R01~R04(20.8).
