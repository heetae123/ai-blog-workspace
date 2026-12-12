# AI Blog Workspace — A03 게시글 및 분류·검색 상세 기획서

- 문서 버전: 1.1 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
게시글 및 분류·검색 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00, A10, A09-Core(AUD-10); A04(Markdown 가져오기, AUD-05); A05/A09를 공개 계약으로 호출 또는 결과 수신 |
| 소유 범위(초안) | backend/apps/posts/**, frontend/src/modules/posts/**; posts/categories/tags/draft/search 모델 소유. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A03-01 C 대분류·소분류·복수 태그 / A03-02 C 본문 포함 검색 / A03-03 C 휴지통·즐겨찾기·보관·복제.
- 실제 사용자는 1명이지만 소유자 식별자와 서버 권한 검사는 유지한다(AUD-06). UUID 게시글 ID, 제목, 카테고리(최대 깊이 2), 복수 태그, 소유자, 생성·수정 시각, revision, archive/trashed/favorite 독립 플래그. 카테고리 없음 허용; 이름 중복은 소유자·부모 범위에서 정규화 검사. 삭제 시 연결된 글을 자동 삭제하지 않음.
- 상태를 DRAFT/ACTIVE 등 편집 라이프사이클과 별도 저장/발행 상태로 관리. 작성 중은 사용자 작업 상태, 발행 완료는 현재 revision과 확인된 발행 버전 일치 기준(옛 버전 발행은 별도 표시); 통계는 중복 가능하며 각 정의 명시.
- 게시글 목록은 검색어/카테고리/태그/즐겨찾기/보관/휴지통 필터, 수정일 기본 정렬, 페이지네이션. 휴지통과 보관은 기본 목록 제외, 복제는 새 ID와 독립 버전, 기존 발행 연결 미복제. 자료 참조는 권한 검증 후 재사용.
- 본문 검색은 동기화 후에도 남는 파생 검색 인덱스 사용. 제안: PostgreSQL pg_trgm + 정규화 텍스트 검색(한국어 부분 문자열 검증), 제목·태그·카테고리 별 가중치. 원본 전체 JSON 복제 대신 검색용 평문/인덱스 보관; 평문도 민감 데이터로 보호. SQL 파라미터화, 권한/휴지통 필터, 검색 결과 스니펫 이스케이프. 의미 검색 제외.
- draft snapshot은 revision과 canonical hash, 내용, 소유자, 저장시각 관리. If-Match 또는 base_revision으로 optimistic locking; 재전송 동일 idempotency key는 동일 결과; 충돌은 409. Drive 검증 결과 수신 시 동일 snapshot만 정리하고 같은 검증 본문으로 게시글별 읽기 캐시를 교체하며(AUD-09) 관리·검색 데이터 유지. 이후 작성된 미동기화 본문은 보존. 읽기 순서는 미동기화 최신 DB → 유효한 읽기 캐시(재확인 여부 표시) → A05 확인 원본. 캐시는 Drive 원본의 대체 권위가 아니다.
- 휴지통 복원은 관계/참조와 권한을 검증. 휴지통 이동과 일반 삭제는 외부 파일을 지우지 않는다. 영구 삭제는 별도 확인과 A09 POST_DELETE 작업으로 참조·Drive 원본·임시 본문·읽기 캐시를 정리하되, 다른 게시글이 쓰는 자료는 지우지 않는다. 영구 삭제 전에 발행 여부·저장소·경로를 안내하고, GitHub 발행물은 기본 유지한다(AUD-11). 사용자가 명시적으로 선택한 경우에만 A07 외부 삭제 작업(GITHUB_UNPUBLISH)을 별도로 요청하며, 과거 커밋 이력에 내용이 남을 수 있음을 알린다. 로컬 삭제와 외부 삭제 상태를 구분. 복원/삭제 이벤트 기록. 보관 기간 초안: 자동 영구 삭제 없음.
- AUD-05: 단일 `.md` 파일 가져오기(`POST /imports/markdown`). A04 공통 변환기로 JSON 문서를 만들고, 손실 경고가 있으면 미리보기(`POST /convert`)에서 확인한 source hash가 일치할 때만 새 게시글로 등록한다. 입력 파일을 수정하지 않고 자동 발행하지 않는다. 디렉터리·여러 파일 일괄 가져오기와 외부 이미지 자동 다운로드는 제외(외부 이미지는 링크로 두고 경고).

## 3. 선행 인터페이스 및 데이터 계약
A01-C06/C12; /posts, /categories, /tags, /posts/{id}/draft, /document, /dashboard, /imports/markdown. A03 owns metadata and draft; A05 owns external mapping; A09 orchestrates.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A03-R01 | 분류·태그 CRUD | 깊이 제한, 중복, 소유권, 삭제 영향 — 기대 결과 일치, 실패·경계 포함 |
| A03-R02 | 목록·검색 | 한국어/본문/필터/휴지통 제외·동기화 후 검색 — 기대 결과 일치, 실패·경계 포함 |
| A03-R03 | 게시글 관리 | 복제·휴지통·복원·보관·즐겨찾기 — 기대 결과 일치, 실패·경계 포함 |
| A03-R04 | 내구성 임시 저장 | revision 경합, DB 재시작, 동일 버전 삭제만, 검증 성공 뒤에만 읽기 캐시 교체·읽기 순서 — 기대 결과 일치, 실패·경계 포함 |
| A03-R05 | 홈 통계 | 현재 발행과 이전 버전 구분, 실제 조회 — 기대 결과 일치, 실패·경계 포함 |
| A03-R06 | Markdown 가져오기·영구 삭제 | 단일 .md 가져오기(경고 승인 hash 불일치 거부, 입력 무수정), 영구 삭제 시 GitHub 기본 유지·공유 자료 보호 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S2 계약 보강, 작성자 제안)

2026-12-12. AUD-P1-04·AUD-P1-12·AUD-P2-02·AUD-P2-06·AUD-P2-11·AUD-P2-14와 S1에서 넘어온 항목(검색 일치 표시, `editing_state`의 뜻)을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·13절이 기준이며 이 절이나 위 2절과 다르면 계약을 따른다(예: 2절의 `pg_trgm` 제안은 13.6의 부분 문자열 일치로 바뀌었다).

- revision은 글마다 하나이고 본문·`title`·`slug`·`category_id`·`tag_ids`가 바뀔 때만 오른다. `favorite`·`archived`·`editing_state`·휴지통은 올리지 않고 `base_revision`도 받지 않는다. 409 `REVISION_CONFLICT`는 `current_revision`·`current_content_hash`·`current_updated_at`·`base_revision`을 준다. 내용이 현재와 같으면 409 대신 변화 없음으로 응답한다(13.3).
- `content_hash`는 A04 `convert`(JSON → JSON)의 `output_hash`다. A03은 hash를 직접 계산하지 않는다. 파일 바이트 hash(`file_sha256`)와 이름을 나눴다.
- `PUT /posts/{id}/draft`의 응답은 본문 없는 `DraftAck`다. snapshot은 글마다 최신 1개와 동기화 접수로 고정된 것만 남기고, `reconcile_verified`가 검증된 revision 이하를 지우며 읽기 캐시를 교체한다(13.4).
- 읽기 순서: 미동기화 snapshot → 읽기 캐시(DB 테이블, `recheck` 선택) → Drive 원본(A05가 등록한 `OriginalStore`). 마지막 경로가 실패하면 503 `A03_DOCUMENT_UNAVAILABLE`.
- Drive 동기화는 A03이 건다: `manage.py run_sync_scheduler`가 첫 미동기화 변경 60초 뒤 `DRIVE_SYNC`를 접수하고, 연결이 끊긴 동안은 기다렸다가 재연결 뒤 다시 접수한다. 화면의 "지금 저장"은 `POST /jobs`(13.5).
- `editing_state`: `DRAFT` = 작성 중, `ACTIVE` = 작성 완료. 사용자만 바꾸며 발행·동기화와 무관하다. 휴지통 글은 조회만 되고 변경은 409 `A03_POST_TRASHED`. 복원 기한·자동 영구 삭제 없음(13.2).
- 검색은 Python에서 정규화(NFKC·소문자)한 열에 대한 부분 문자열 일치이며 PostgreSQL 확장이 필요 없다. 한 글자·두 글자 검색어도 일치한다. 결과에는 `match`(일치한 곳, 제목·본문 조각)를 준다. 정렬 `sort`와 cursor 규칙은 13.6.
- 분류는 깊이 2, 자식이 있으면 삭제 거부, 글이 있으면 분류 없음으로 바꾼다. 태그는 정규화 이름으로 유일하다. `PATCH /categories/{id}`는 `CategoryPatch`(13.7).
- 새 글은 첫 입력 때 `POST /posts`(`idempotency_key` 필수, 제목 선택, revision 0)로 만든다. 복제·가져오기도 `idempotency_key`를 받는다. Markdown 가져오기는 WARNING 경고가 있으면 `approved_source_hash`가 맞아야 한다(13.8).
- 홈의 `published_current`는 `Post.published_revision == revision`으로 A03이 센다. 값은 발행 흐름이 `set_published_revision`으로 알린다(S4·S5, 13.9).
- 다른 모듈은 `apps/posts/interfaces.py`만 쓴다. A03은 A05를 import하지 않는다(13.10).
- 시험 추적: A03-R01(깊이·이름 겹침·다른 사용자 ID 거부·삭제 영향), A03-R02(13.6의 검색 사례 전부, 필터·정렬·cursor), A03-R03(복제 범위, 휴지통 변경 거부, 복원, 표시가 revision을 올리지 않음), A03-R04(409 내용, 같은 내용 재전송, 같은 키 재전송, snapshot 보존·정리 규칙, 검증 뒤에만 캐시 교체, 읽기 순서, 예약 동기화 접수 조건), A03-R05(집계 정의, 옛 revision 발행 구분), A03-R06(가져오기 승인 hash·BLOCKING·입력 무수정). 영구 삭제 부분은 S5.
- 남긴 것: 영구 삭제 절차(`purge_post`, S5), 자산 사용 기록(S3, AUD-P2-07), 제목 없이 시작 허용에 대한 사용자 확인, `published_revision`을 부르는 지점(S4·S5).
