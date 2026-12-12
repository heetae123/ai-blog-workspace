# AI Blog Workspace — A05 Google Drive 원본 저장 상세 기획서

- 문서 버전: 2.0 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
Google Drive 원본 저장 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00, A10, A09-Core(AUD-10); A03 snapshot 제공, A09 흐름 호출 |
| 소유 범위(초안) | backend/apps/drive/**, frontend/src/modules/google-drive/**; 외부 파일 매핑·버전 레코드. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A05-01 C 고유 ID 중심 + 제목·분류 정보 / A05-02 C 중요·발행 버전 보존 + 자동 버전 제한 → **AUD-08로 변경**: 자동 버전 복사본 없음, 같은 원본 갱신, 중요·발행 버전만 보존.
- 사용자 지정 전용 Drive 폴더 아래 posts/<post_uuid>/document.json(같은 파일 ID를 유지하며 내용 갱신), versions/<revision>.json(중요·발행 버전만), assets는 공용 assets/<asset_uuid>/...; refs는 A06 관리. Drive ID를 저장하며 파일 이름/제목에 의존하지 않는다. 소유자별 연결과 목적지 분리.
- 원본 업로드: 고정 revision/hash → 기존 file ID 조회 → 안전한 생성/갱신 → 다운로드 또는 검증 가능한 내용 비교 → 외부 ID·revision·hash 저장 → A03 동일 snapshot 정리 요청. 외부 호출을 DB 트랜잭션에 넣어 장기 잠금하지 않는다. 중간 실패/응답 유실은 외부 식별값·내용 확인 후 재시도, 충돌 시 REVIEW_REQUIRED.
- Google OAuth 최소 범위 우선; 앱 생성/선택 파일에 접근하는 drive.file 방향, 기존 파일 선택 범위는 실제 Picker 권한 검증. AUD-07: OAuth 앱은 Personal Mode 제공 여부를 실제 Google Cloud 콘솔에서 먼저 확인하고(미검증 참고: 2026-12-11 공개 문서 검색에서는 Testing·In production 두 게시 상태만 보였고 Personal Mode라는 이름은 찾지 못함 — https://developers.google.com/identity/protocols/oauth2/production-readiness/overview , https://support.google.com/cloud/answer/15549945 . 증거는 별도 검증 기록에 남긴다), 적용할 수 없으면 Production 게시 요건(검증·동의 화면)을 검토. Testing 상태의 토큰 만료(공개 문서상 7일, 실제 확인 필요)와 재인증, 운영·시험 인증 정보 분리를 검증하고 재인증 필요 상태를 Connection.status로 표시. OAuth 게시 상태는 로컬 서비스 공개와 무관하며 서비스는 loopback 전용. 서비스 로그인과 Drive 연결 분리, 토큰은 A10 보호 저장. 권한 없는 폴더/다른 환경 접근 거부.
- AUD-08: 자동 저장·동기화(2초/10초/60초 초기값 유지)는 같은 원본 파일 ID의 내용을 갱신하며 별도 버전 사본을 만들지 않는다. 정기 자동 보관과 자동 버전 N개 보관 정책은 없다. 중요 버전은 사용자가 현재 저장된 revision 또는 이미 보존된 버전을 지정해 immutable snapshot으로 보존(VERSION_PRESERVE 작업). 발행 버전은 발행된 revision의 JSON 원본과 A07의 commit·경로 대응 정보를 보존(발행 성공 시 A09가 요청). 같은 revision이 중요·발행 둘 다면 사본 하나에 표시 둘(Version.labels). 참조 중이거나 미검증 버전 정리 금지. Drive 자체 리비전은 앱 버전·GitHub 커밋 이력과 구별하며 그 생성 금지나 영구 보존을 보장하지 않는다. 보존하지 않은 중간 시점의 복원은 보장하지 않는다. 오래된 저장 작업이 최신 본문을 덮어쓰거나 지우지 못하게 revision·hash를 확인한다. 복원은 새 revision.
- AUD-09: 동기화 검증 성공을 A03에 알릴 때(reconcile_verified) 같은 검증 본문으로 게시글별 읽기 캐시를 교체한다. 캐시는 Drive 원본의 대체 권위가 아니다.
- Drive 파일 외부 수정·삭제·이동·인증 만료 시 원본을 덮어쓰지 않고 비교/재연결 안내. 파일 ID 기반 조회, 해시 불일치 시 실패. 원본이 없는 경우 DB 스냅샷 또는 백업 복구 경로 안내; 없는 데이터를 성공으로 만들지 않는다.

## 3. 선행 인터페이스 및 데이터 계약
/storage/drive/status, /posts/{id}/versions(GET 목록, POST 중요 버전 지정), /posts/{id}/versions/{revision}/restore; A09 sync·VERSION_PRESERVE job, A01-C07. OAuth 앱 게시 방식은 검증 필요(AUD-07).
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A05-R01 | ID 기반 저장 | 제목 변경 후 같은 외부 ID·소유권 검사 — 기대 결과 일치, 실패·경계 포함 |
| A05-R02 | 원본 검증 | 다운로드/hash·응답 유실·중복·새 revision 보호 — 기대 결과 일치, 실패·경계 포함 |
| A05-R03 | 버전 보관 | 여러 번 수정·자동 저장해도 원본 파일 ID·파일 개수 유지, 중요/발행 버전만 보존, 복원·삭제 보호 — 기대 결과 일치, 실패·경계 포함 |
| A05-R04 | 인증 및 장애 | 만료(Testing 7일 포함)·재인증 상태·429·권한·외부 수정/삭제 — 기대 결과 일치, 실패·경계 포함 |
| A05-R05 | 실제 Drive | STAGING 전용 폴더 실제 업로드/읽기/검증 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S2 계약 보강, 작성자 제안)

2026-12-12. AUD-P1-05·AUD-P1-17·AUD-P1-18과 S1에서 넘어온 항목(확인 화면의 외부 본문 조회, `review.details` 키, `drive.file` 충분 여부)을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·14절이 기준이며 이 절과 다르면 계약을 따른다.

- scope는 `drive.file` 하나다. 원본 폴더는 앱이 만들고(Picker 없음) 사용자는 이름만 정한다: `PUT /storage/drive/folder`, 없으면 첫 동기화가 기본 이름으로 만든다. 기존 Drive 파일 선택(A06)은 S3에서 따로 정한다(14.1).
- 배치: `<root>/posts/<post_uuid>/document.json`(글마다 하나, 같은 파일 ID 갱신), `…/versions/<revision>.json`(보존 버전), `<root>/assets/…`(A06). 모든 대상은 DB에 적은 Drive 파일 ID로 찾는다(14.2).
- 원본 파일 내용은 `PostOriginal` 스키마다(형식 버전, 글 ID, revision, `content_hash`, `converter_version`, 본문, 메타 스냅샷). 조립은 A03 `build_original`, A05는 바이트를 그대로 올린다. 본문 hash는 `content_hash`, 파일 바이트 hash는 `file_sha256`으로 이름을 나눴다(14.3).
- 어댑터 `DriveAdapter` Protocol(`about`, `generate_ids`, `create_folder`, `create_file`, `update_file`, `get_file`, `download`, `list_children`, `list_revisions`, `trash_file`)을 `google_drive.py`(Drive API v3 REST, `urllib`)와 `fake_drive.py`(TEST, `settings.AIBW_DATA_DIR/fake_drive/<owner_id>/`, 실패 주입·외부 수정 조작)가 구현한다(14.4).
- 작업: `DRIVE_SYNC`·`VERSION_PRESERVE`·`VERSION_RESTORE` 실행기를 `DriveConfig.ready()`에서 등록한다. `DRIVE_SYNC` 단계는 `load_snapshot` → `ensure_folders` → `check_remote` → `upload` → `verify` → `record`이고, 검증 뒤 A03 `reconcile_verified`를 부른다. 생성은 미리 받은 파일 ID로 해서 응답을 잃어도 중복 파일이 생기지 않는다(14.5).
- 상태: `GET /storage/drive/status`는 연결 상태(A10), 폴더, 전체 집계 또는 글별 상태·`job_id`를 준다. 401을 받으면 `report_connection_result(AUTH_FAILED)` → `REAUTH_REQUIRED` → 예약 동기화 보류 → 재연결 뒤 자동 재개(14.6).
- 충돌: 마지막 검증본의 지문(`sha256Checksum` 또는 `headRevisionId`)과 다르면 `REVIEW_REQUIRED`. 이유별 선택지와 `review.details` 키는 14.7. 비교용 Drive 본문은 `GET /posts/{id}/drive/remote`.
- 버전: 자동 사본 없음. `POST /posts/{id}/versions`(IMPORTANT)와 `request_preserve_version`(PUBLISHED)만 만든다. `GET /posts/{id}/versions/{revision}`으로 본문을 미리 보고, 복원은 `VersionRestore`(`base_revision`, `preserve_current`, `idempotency_key`)를 받아 새 revision을 만든다. Drive 자체 리비전은 앱 버전이 아니다(14.8).
- DB를 잃었을 때: `manage.py rebuild_posts_from_drive --email <email>`이 원본을 읽어 A03 `restore_from_original`을 부른다(13.4).
- 시험 추적: A05-R01(제목 변경 뒤 같은 파일 ID, 다른 사용자 404), A05-R02(sha256 검증, 응답 유실 뒤 재시도에 중복 없음, 옛 작업이 새 revision을 덮지 않음), A05-R03(여러 번 저장해도 파일 하나, 보존 버전만 사본, 같은 revision은 사본 하나에 표시 둘, 복원은 새 revision), A05-R04(401 → 재인증 상태와 보류·재개, 429 재시도, 403 확인, 외부 수정·삭제 확인과 각 결정). A05-R05(실제 Drive)는 STAGING에서 하며 미검증으로 기록한다(14.10).
- 남긴 것: 중요 표시 해제·버전 삭제, 다른 Google 계정으로 원본 이전, 발행 revision의 PUBLISHED 보존 시점(S4·S5), `put_verified`·`trash_post_files` 세부(S3·S5).
