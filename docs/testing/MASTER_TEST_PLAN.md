# MVP-A 통합 테스트 및 품질 계획 (실행 전)

본 문서는 합격 기준이며 테스트 결과가 아니다. 모듈 문서의 요구사항 ID와 연결하고 실제 테스트 이름/실행 명령/결과/commit을 보고서에 기록한다.

| ID | 시나리오 | 기대 결과 |
|---|---|---|
| INT-01 | A10 이메일 및 Google 로그인, 설정, 로그아웃 | 세션 회전·CSRF·소유권·설정 복원 |
| INT-02 | A01 메뉴/라우팅/패널/테마/리사이즈 | 실제 연결, 뒤로/직접 URL, 오류/빈 상태, 키보드 접근 |
| INT-03 | A02 블록/Markdown/미리보기 전환 | A04 golden fixture 일치, 손실 경고·원본 보존 |
| INT-04 | A03 작성/검색/분류/휴지통/복제 | 한글 본문 검색, Drive 동기화 뒤 검색 유지, 권한 검사 |
| INT-05 | A06 파일/URL/Drive 파일 등록, 재사용 | 검증된 저장, 참조 중 삭제 방지, URL 자동 요청 없음 |
| INT-06 | A05 실제 Drive 테스트 폴더 원본 저장 및 재조회 | hash/ID/revision 일치, 해당 임시 본문만 정리 |
| INT-07 | A07 실제 GitHub 테스트 repo 직접 커밋/PR/수정 | 기존 경로 업데이트, PR_OPEN과 PUBLISHED 구분, 이미지 경로 정확 |
| INT-08 | A08 수동 관계 CRUD/필터/중심 그래프 | 방향·중복·권한·휴지통 복원 일치 |
| INT-09 | A09 DB 및 Drive/GitHub 오류·응답 유실·worker kill | 성공 단계 보존, 외부 결과 확인 후 재개, 중복 없음 |
| INT-10 | 저장 중 새 revision, 두 탭 수정, 요청 응답 순서 역전 | 오래된 저장이 최신본 삭제하지 않음, 충돌 409 |
| INT-11 | Drive 성공/GitHub 실패 후 재시도 | 발행만 재실행, Drive 다시 쓰지 않음 |
| INT-12 | 오프라인/브라우저 종료/실패 후 복귀 | 마지막 ACK 및 복구 버퍼 복원, 미저장 상태 거짓 성공 금지 |
| INT-13 | 인증 만료, 429, 403, 외부 수정 | Retry-After, 제한 재시도, 사용자 확인 및 충돌 방지 |
| INT-14 | 악성 HTML/URL/파일명·위장 MIME·권한 우회 | XSS·경로 순회·SSRF/IDOR 방지, 비밀 노출 없음 |
| INT-15 | A11 로그·작업·리소스·백업 | 실제 수치 또는 UNKNOWN, 마스킹/감사·관리자 접근 제어 |
| INT-16 | local-only 네트워크/포트/환경 구분 | loopback만 노출, DB 내부, 다른 환경·LAN 접속 차단 |
| INT-17 | DB migration 및 별도 restore | 기존 데이터·해시·외부 매핑·키 복구, 손실 없는 확인 |
| INT-18 | 배포 후 smoke·이전 이미지 rollback | 동일 검증 이미지, 호환 DB 및 사용자 승인 |
| INT-19 | RAG B 미실행, 외부 API 일시 장애 | A 독립 실행, 작성/임시 저장 가능, 오류 상태 구분 |
| INT-20 | 실제 연동 전체 흐름 | 로그인→작성→자료→Drive→GitHub→관계→복원/재시도 |

## 실행 계층
- 정적 검사: lint/typecheck, schema/OpenAPI lint 및 참조 검증, 모듈 소유권/순환 import, secret scan.
- 단위: pytest/pytest-django, Vitest; UI React Testing Library; 저장/권한/복구 일반 함수와 DB 동시성 검증.
- 계약: DRF 실제 HTTP req/res, JSON Schema/TS 타입, 파일/변환 fixture, 에러/상태별 검사.
- 모듈 통합: 테스트 PostgreSQL/worker, 통제된 외부 실패 주입. 서버 수준 장애 테스트는 별도 컨테이너.
- STAGING: Playwright 실제 브라우저와 실제 Drive/GitHub 테스트 폴더/repo. 반응형은 PC browser viewport 및 에뮬레이션, LAN 개방 금지. Chrome/Firefox 등 실제 대상은 A00에서 결정.
- 보안: 인증/권한/CSRF, 잘못된 Host/Origin, secrets, loopback, Docker 접근 제한.

## 품질 게이트
필수 테스트 전부 통과(임의 skip 금지). 일반 로직 line coverage ≥80%, 저장/복구/인증/권한 ≥90%. 숫자는 범위 명시, 주요 기능 수동 검증 대체 불가. 실패 및 미검증 항목 공개. 임시 운영 stub 제거, test-only mocks 유지. A12 독립 리뷰와 사용자 최종 승인. 실제 외부 API 및 OAuth callback 성공은 아직 미검증.

## 보고서 양식
commit / 환경 / 테스트 ID / 명령 / 통과·실패·미검증 / 기대·관측 / 로그 trace / 변경 범위 / coverage / 외부 테스트 대상 / 승인자 / 후속 수정 PR. 실제 로그·결과 첨부; 토큰/개인 본문 제외. 운영 배포는 승인 이후에만.
