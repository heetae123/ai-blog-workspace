# 감사 후 사용자 결정 반영 대응표 (DECISION_REFLECTION)

- 기준: 감사 대상 v1.4.0 (`df13530`) + 미커밋 작업본
- 결정서: [`../decisions/AUDIT_FINAL_DECISIONS.md`](../decisions/AUDIT_FINAL_DECISIONS.md) (AUD-01~12)
- 작성일: 2026-12-11 (KST)
- 범위: 기획·계약 문서 정리만 했다. 서비스 구현, 운영 데이터 변경, Push·Release·배포는 하지 않았다.

AUD 번호는 결정의 번호일 뿐이며 기존 요구사항 ID(A-REQ-xx, Axx-Rxx)와 테스트 ID(INT-xx)를 대체하지 않는다. 결정마다 기존 ID에 연결했고, 새 시험은 기존 번호 뒤에 이어 붙였다.

## 1. 결정별 반영 위치

| 결정 | 반영 파일·위치 | 연결된 기존 요구사항·시험 ID | 관련 감사 지적 | 지적 상태 |
|---|---|---|---|---|
| AUD-01 발행물 조회 | A04 §2, A07 §2·§3, PublishSettings `profile`, PublishStatus `deployment_state=NOT_APPLICABLE`·`path`·`file_url`, PRODUCT A-REQ-08, PROJECT_OVERVIEW, MODULE_CONTRACTS §4 | A-REQ-08, A04-R05, A07-R01, INT-07 | AUD-P1-09 | 일부 해소: 렌더링 기준은 정해졌으나 노드·서식 목록과 손실 등급은 남음 |
| AUD-02 공통 변환기 | A04 §2·§4(R06), A02 §2, SYSTEM_ARCHITECTURE 그림, MODULE_CONTRACTS C04, ConversionResult `converter_version` | A-REQ-10, A04-R06, INT-26 | AUD-P1-10 | 설계 해소: 서버 측 Node 호출 방식과 런타임 일치는 미검증 |
| AUD-03 운영 격리 | A00 A00-09 새 소절·§15 체크리스트, A10 §2, A12 R01, SYSTEM_ARCHITECTURE | A00-09, A12-R01, INT-21 | AUD-P1-14 | 정책 해소: 실제 OS 사용자 격리는 미검증 |
| AUD-04 직접 병합 승인 | A00 A00-10·A00-11·브랜치 보호·모듈 PR 기준, PRODUCT §6, A12 §2·R06, MODULE_DEPENDENCIES 작업 순서 | A00-10, A00-11, A12-R06, INT-27 | AUD-P1-15, AUD-P2-18(관련) | P1-15 해소(정책). P2-18 브랜치 규칙 불일치 자체는 남음 |
| AUD-05 범위 조정 | PRODUCT A-REQ-08/10/12, A03 §2(가져오기)·R06, A04 §2·R07, A07 §2·R01, A02 §2, openapi `POST /imports/markdown`·`GET /publish/repositories`, 새 스키마 4개 | A-REQ-08, A-REQ-10, A-REQ-12, A03-R06, A04-R07, A07-R01, INT-24 | AUD-P2-15 | 일부 해소: 세 기능의 담당은 정해졌으나 상위 요구사항 전체 연결표는 남음 |
| AUD-06 실제 사용자 1명 | A10 §2·R01, A03 §2, PRODUCT §1 | A10-R01 | AUD-P2-01 | 해소: 일반 사용자 생성 경로가 필요 없음 |
| AUD-07 OAuth 검토 순서 | A05 §2·R04, A06 §2, A10 §2, Connection `status`, DECISION_REGISTER 미확정 항목 | A05-R04, A10-R03 | AUD-P1-18, AUD-P1-17(관련) | P1-18 일부 해소: 재인증 상태는 계약에 들어갔으나 게시 방식은 미검증. P1-17(폴더·Picker 계약)은 남음 |
| AUD-08 같은 원본·중요/발행 버전 | A05 §2·R03, A02 §2·R03·R06, A07 §2, A09 작업 종류, A00 저장 표, Version `labels`, openapi `POST /posts/{id}/versions`, VersionMark, DECISION_REGISTER, README | A05-02, A05-R03, A02-R03, A02-R06, INT-22 | AUD-P1-16, AUD-P1-12(관련) | P1-16 해소(계약). P1-12의 중간 임시본 문제는 남음 |
| AUD-09 읽기 캐시 | A00 저장 표·단계 4/7·설명 문단, A03 §2·R04, A02 §2, A05 §2, A09 §2, A11 §2, SYSTEM_ARCHITECTURE, MODULE_CONTRACTS C03, DocumentSnapshot `source`·`verified_at`·`recheck` | A00-05, A03-R04, A02-R06, INT-23 | AUD-P1-12 | 일부 해소: 정리 뒤 열람 문제는 해소, 60초 동기화 주체와 중간 임시본 처리는 남음 |
| AUD-10 A09-Core 선행 | A00 A00-07 표·주석·A00-13 표와 설명, A09 선행·§2·R01, A12 통합 순서, MODULE_DEPENDENCIES, MODULE_CONTRACTS C09 | A00-07, A00-13, A09-R01 | AUD-P2-22, AUD-P1-07 | P2-22 해소. P1-07 일부 해소: 방향은 정해졌으나 작업 접수 포트의 세부 계약은 남음 |
| AUD-11 영구 삭제 | A03 §2·R06, A07 §2·R06, A09 §2·R06, A06 §2, A08 §2, openapi `DELETE /posts/{id}` 설명, JobRequest `approved_paths`, Job·JobRequest `GITHUB_UNPUBLISH`, PublishStatus `UNPUBLISHED`, MODULE_CONTRACTS §4 | A03-R06, A07-R06, A09-R06, INT-25 | AUD-P1-08, AUD-P2-28(관련) | P1-08 일부 해소: 삭제 확인 값 필드, 모듈별 정리 함수 계약, DB 참조 동작은 남음. P2-28의 수동 철회 항목만 해소 |
| AUD-12 운영 실행 주체 | A00 A00-11 역할표·금지 행·A00-13, A12 §1·§2 역할표·R04, MASTER_TEST_PLAN INT-18, MODULE_DEPENDENCIES 작업 순서 | A00-11, A12-R04, INT-18 | AUD-P2-20 | 해소: 작성과 검증 주체가 분리됨 |

A01 영향 검토(AUD-05·09): 변경 없음. Markdown 가져오기 진입은 A03 게시글 화면, 저장소 선택은 A07 발행 설정 화면, 캐시 확인 시각 표시는 A02 편집기가 맡으므로 A01 메뉴와 A01-C01~C12 계약은 그대로 둔다(MODULE_CONTRACTS C03-IMPORT에 명시). A01 1.0 유지.

공통 반영: DECISION_REGISTER에 "감사 후 사용자 확정" 절 추가, 문서 버전 갱신(docs/README.md), CHANGELOG `[Unreleased]`, OpenAPI `info.version` 0.2.0, MODULE_CONTRACTS v0.2.

## 2. 정책 교차 확인 (결정서 §5.4)

| 확인 | 방법 | 결과 |
|---|---|---|
| 정기 자동 버전 정책이 남아 있는가 | `자동 버전`, `최근 20`, `자동 보관`, `버전 제한` 검색 (archive·audit 제외) | 현재 정책으로 남은 곳 없음. A05·DECISION_REGISTER의 옛 결정 문장과 CHANGELOG 과거 기록에는 "AUD-08로 변경" 표기와 함께 이력으로 남김 |
| 스키마가 자동 버전을 받는가 | Version 스키마 시험 | `labels`에 AUTO 거부, 옛 `kind` 필드 거부 |
| 캐시 예외가 A00 저장 정책과 충돌하는가 | A00 저장 표·단계 4/7, SYSTEM_ARCHITECTURE, MODULE_CONTRACTS C03, A03 대조 | 네 곳 모두 "검증 성공 뒤에만 교체, 미동기화 → 캐시 → Drive 순서, 권위 저장소 아님"으로 일치 |
| 캐시 응답 계약 | DocumentSnapshot 스키마 시험 | `VERIFIED_CACHE`에 `verified_at`·`recheck` 없으면 거부, 있으면 통과 |
| 발행 웹사이트 전제가 남아 있는가 | `renderer`, `Pages`, `UNKNOWN/확인` 검색 | 남은 곳 없음 |
| A09 단계 분리와 순환 | 헤더 기반 의존성 검사(작업 폴더의 임시 스크립트) | 14개 노드, 단계 위반 0, 순환 0, A09-Core 의존은 A00만 |

## 3. 실행한 검사

| 검사 | 결과 |
|---|---|
| OpenAPI 구문·구조(`openapi-spec-validator`) | 오류 0, 경로 48개, operation 65개, operationId 중복 없음 |
| JSON Schema Draft 2020-12 메타 스키마 | 55개 모두 통과, `$id` 55개 고유, 제목과 파일명 일치 |
| `$ref` 해석 | 스키마 간 참조 26개, 미해결 0. 경로가 참조하는 컴포넌트 누락 0. 컴포넌트와 파일 1:1 |
| 조건부 필드 시험 | 캐시 스냅샷, 버전 표시, 가져오기 파일명, 외부 삭제 작업 요청 모두 의도대로 통과·거부 |
| 문서 내부 상대 링크 | 100개, 문제 0 |
| 줄바꿈 | 변경·신규 파일 모두 LF |

## 4. 실행하지 않은 검사

| 검사 | 상태 | 이유 |
|---|---|---|
| Redocly·Spectral lint | 미실행 | 감사 때 npx 실행이 자동 모드에서 거부되어 다시 시도하지 않음 |
| TypeScript 타입 생성·검사 | 해당 없음 | `module-registry.ts`는 A01 화면 등록 타입뿐이며 이번 결정의 영향 없음. API 타입 생성기는 아직 없음 |
| 실제 서비스·외부 API 동작 | 미실행 | 구현 전 단계 |

## 5. 런타임 검증이 필요한 항목 (문서 검사로 대체하지 않음)

| 항목 | 결정 | 확인할 것 | 상태 | 근거 |
|---|---|---|---|---|
| 변환기 런타임 일치 | AUD-02 | 서버에서 Node 실행 방식, 같은 입력·버전·옵션의 브라우저/서버 결과 일치, 타임아웃 | 미검증 | 없음. INT-26, A04-R06에 시험으로 등록 |
| 운영 격리 | AUD-03 | 개발 OS 사용자로 운영 파일·DB·볼륨·컨테이너·비밀값 접근 거부. Docker Desktop에서 엔진 분리가 되는지 | 미검증 | 없음. INT-21에 등록. 격리 불가 시 별도 엔진·VM 대안 보고 필요 |
| GitHub 권한 강제 범위 | AUD-04 | 단일 계정에서 필수 CI 강제, 직접 Push 차단, 에이전트 인증 정보 분리 가능 여부 | 미검증 | 없음. INT-27에 등록 |
| 저장소 목록 조회 권한 | AUD-05 | 선택한 GitHub 인증 방식(미정, AUD-P1-20)으로 목록 조회와 push 권한 확인이 되는지 | 미검증 | 인증 방식이 아직 정해지지 않음 |
| OAuth 게시 방식 | AUD-07 | Personal Mode 제공 여부, Production 요건, Testing 7일 만료, 로컬 redirect | 미검증 | 2026-12-11 공개 문서 검색에서는 "Testing"과 "In production" 두 게시 상태만 확인했고 Personal Mode라는 이름의 모드는 찾지 못함. 실제 Google Cloud 콘솔 확인 필요 |
| `drive.file`로 기존 파일 선택 | AUD-07 | Picker로 고른 기존 파일에 접근되는지 | 미검증 | AUD-P1-17이 함께 남아 있음 |
| GitHub 저장소 화면 렌더링 | AUD-01 | 한글·표·코드·수식·Mermaid·이미지·상대 링크 표시 | 미검증 | INT-07, A04-R05에 등록 |

## 6. 결정이 다루지 않아 남은 지적

기준 커밋 전에 닫아야 하는 지적 중 이번 결정과 무관한 것:

- P1: AUD-P1-01(발행 요청 계약), AUD-P1-02(외부 연결 시작·CSRF), AUD-P1-03(세 환경 쿠키), AUD-P1-04(revision 증가·409), AUD-P1-05(Drive 원본 파일 스키마), AUD-P1-06(내부 계약·Stub 규약), AUD-P1-13(A00 범위·파일 소유)
- P1 일부 남음: AUD-P1-07, AUD-P1-08, AUD-P1-09, AUD-P1-12 (위 1절)
- P2: AUD-P2-02, 03, 04, 08, 09, 15(일부), 16, 18, 19, 31

모듈 착수 전 지적(AUD-P1-11, 17, 19, 20, P2 다수)과 운영 전 지적(AUD-P2-30)은 해당 시점에 닫는다. 사용자 결정 D-13(백업 위치)·D-14(시험용 외부 계정)는 이번 결정서 범위 밖이라 그대로 남아 있다.

## 7. 독립 검토 반영

반영 뒤 별도 검토 세션(읽기 전용)이 작업본을 결정서와 대조해 14건을 지적했고, 모두 해당 줄을 직접 확인한 뒤 고쳤다.

| 지적 | 조치 |
|---|---|
| README 통합 순서도·문장에 A09 단일 단계 잔존 | A09-Core·A09-Orchestration으로 수정 |
| PRODUCT 모듈 표 A07에 "저장소 생성" 잔존 | "조회·선택(생성 제외)"로 수정 |
| README·DOCUMENT_CHECK·DECISION_REGISTER의 v0.1 검사 수치 | v0.2 재검사 결과를 날짜와 함께 추가(과거 기록은 유지) |
| A01 영향 검토 결과 미기록, C03-IMPORT 소비자에 A01 | 위 A01 영향 검토 문단 추가, 소비자를 A02로 정정 |
| VERSION_PRESERVE 진입 경로 두 개 | `POST /jobs` 직접 요청 422, 지정 API·발행 성공 내부 생성만 허용 |
| 발행 버전의 GitHub 대응 정보 위치 | Version에 복제하지 않고 A07 발행 기록에서 revision으로 조회 |
| A03·A05·A06·A07 선행 행에 A09-Core 없음, A03→A04 의존 누락 | 네 문서 선행 행, MODULE_DEPENDENCIES·A00-07 표에 추가 |
| 품질 게이트의 "A12 독립 리뷰" | 별도 독립 검증 세션 검토와 사용자 직접 병합으로 수정 |
| README 금지 목록·저장 경계 표 | 운영 배포·복원 실행, 자동 Merge, 읽기 캐시 행 추가 |
| PRODUCT §6 병합 순서 문장 | 정리 |
| A05의 OAuth 공개 문서 내용을 사실처럼 기재 | "미검증 참고"와 출처로 낮춤 |
| 영구 삭제 뒤 외부 삭제 요청 가능 여부 | 발행 기록·post_id tombstone 규칙 추가(작성자 제안) |
| Connection.connected와 status 중복, JobRequest 조건 표현 방식 | 일치 규칙과 관례 명시 |
| AUD-06·07 통합 시험 행 없음 | INT-01에 추가 |

## 8. 이번 반영에서 작성자가 정한 것 (검토 필요)

결정서는 방향을 정했고, 아래 이름과 구조는 반영 과정에서 작성자가 제안한 것이다.

- operation: `POST /imports/markdown`(A03), `POST /posts/{id}/versions`(A05, VERSION_PRESERVE 작업 반환), `GET /publish/repositories`(A07)
- 필드·값: `Version.labels`(IMPORTANT·PUBLISHED), `Version.note`, `DocumentSnapshot.source=VERIFIED_CACHE`·`verified_at`·`recheck`, `ConversionResult.converter_version`, `PublishStatus.state=UNPUBLISHED`·`deployment_state=NOT_APPLICABLE`·`path`·`file_url`, `PublishSettings.profile=GITHUB_REPOSITORY_VIEW`, `Connection.status`, `JobRequest.approved_paths`
- Markdown 내보내기는 새 operation 없이 기존 `POST /convert` 결과를 브라우저에서 내려받는 방식
- 가져오기 진입점은 A03 게시글 화면(A01은 변경하지 않음)
- 중요 버전 지정 해제 기능은 두지 않음
- POST_DELETE 단계 순서(A09 §2)와 영구 삭제 뒤 발행 기록 tombstone
- VERSION_PRESERVE의 `POST /jobs` 직접 요청 거부
