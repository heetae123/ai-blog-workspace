# AI Blog Workspace — A06 이미지·첨부 파일·참고 자료 상세 기획서

- 문서 버전: 1.1 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
이미지·첨부 파일·참고 자료 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00, A05, A10, A09-Core(AUD-10); A03 게시글 참조 |
| 소유 범위(초안) | backend/apps/assets/**, frontend/src/modules/assets/**; 자료/자산/게시글 연결. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A06-01 C 파일·URL·Drive 기존 파일 선택 / A06-02 C 공통 보관함과 재사용.
- 자료 유형 FILE/URL/DRIVE_FILE, 제목·출처·저자/메모(선택)·태그·파일 MIME/size/hash·Drive ID·소유자. 등록 자료는 공용 보관함; 게시글과 다대다 연결. 파일과 외부 참조는 분리, 본문 이미지/첨부는 asset_id 사용. URL 등록은 네트워크 자동 요청/다운로드 없음.
- 파일 업로드는 서버 내구성 있는 전용 볼륨에 staging, UUID 이름, 크기 제한(초기 50MiB 제안), MIME/확장/매직 바이트 검사, hash, DB 메타 및 작업 생성. Drive 업로드·내용 확인 후 동일 임시 파일만 정리; 미완료 파일은 실패/재시도 가능. 같은 owner+hash 파일 재사용은 사용자 확인 또는 기존 ID 반환; 무관한 파일을 덮어쓰지 않는다.
- 기존 Drive 파일은 원본 외부 ID 선택 후 접근 확인(최소 권한 `drive.file`로 기존 파일 선택이 되는지 실제 시험, AUD-07); 안정적인 보존 필요 시 앱 관리 폴더로 복사(사용자 확인), 참조 방식이면 외부 삭제 위험 표시. 외부 URL은 http/https만 허용, HTML 활성 콘텐츠를 직접 렌더링하지 않음.
- 다운로드는 권한 확인된 백엔드 경유, MIME 안전 헤더/Content-Disposition. 파일을 실행하지 않음. 참조 중 삭제는 차단, 사용자가 모든 연결 해제 후 휴지통/명시 삭제, 파일 영구 삭제는 A09 조율; GitHub에 게시된 사본 별도 관리. 게시글 영구 삭제 시 다른 게시글이 쓰는 이미지·첨부는 지우지 않으며 참조 무결성을 확인한다(AUD-11).
- GitHub 발행에는 필요한 첨부만 명시적 포함, 비공개 참고 자료/원본 자동 공개 금지. 파일명 충돌·경로 순회 방지, 용량·대상 제한 검증.

## 3. 선행 인터페이스 및 데이터 계약
/assets, /references, /posts/{id}/references, /assets/{id}/download; A05 저장 어댑터 및 A09 작업. 파일 크기 및 허용 형식은 구현 전 검증.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A06-R01 | 등록 3종 | 파일/URL/Drive 권한·URL 자동 요청 없음 — 기대 결과 일치, 실패·경계 포함 |
| A06-R02 | 공통 보관함·연결 | 다대다·중복·참조 삭제 제한 — 기대 결과 일치, 실패·경계 포함 |
| A06-R03 | 업로드 복구 | 중단/재시도/해시/임시 파일 보존 — 기대 결과 일치, 실패·경계 포함 |
| A06-R04 | 파일 보안 | 위장 MIME/과대/경로 순회/권한 — 기대 결과 일치, 실패·경계 포함 |
| A06-R05 | 발행 준비 | 선택 자료만 출력·상대 경로 확인 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S3·S4 계약 보강, 작성자 제안)

2026-12-12. AUD-P2-07·AUD-P2-24와 AUD-P2-28의 자산 부분, 앞 단계에서 넘어온 항목(자산 삭제를 작업 종류로 둘지, 자산 사용 기록, Drive 기존 파일 선택 방식)을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·15절, HTTP는 `../contracts/openapi.yaml`(v0.6.0)이 기준이며 이 절이나 위 2절과 다르면 계약을 따른다. 폴더는 `backend/apps/assets/`, `frontend/src/modules/a06/`다.

- 업로드: `POST /assets`(multipart `file`). 50 MiB(이미지 20 MiB, 한 변 10,000 px·4,000만 화소), 형식은 앞부분 바이트와 확장자로 판정한 허용 목록만(png·jpeg·gif·webp, pdf·zip·docx·xlsx·pptx·txt·md·csv·json). SVG·HTML은 거부한다. 요청의 Content-Type은 쓰지 않는다(15.2).
- 저장: `<AIBW_DATA_DIR>/assets/blobs/<owner>/<hash 앞 2자>/<sha256>`에 먼저 두고 바로 쓸 수 있다. 같은 소유자의 같은 바이트는 기존 자산을 200으로 돌려준다. Drive 사본은 `ASSET_UPLOAD` 작업이 A05 `put_verified`로 만든다(연결돼 있으면 즉시, 아니면 `run_asset_scheduler`가 연결 뒤 접수). `Asset.state`는 Drive 사본의 상태다(15.3).
- 로컬 사본은 Drive 검증 뒤에도 지우지 않는다(위 2절의 "검증 후 정리"와 다른 작성자 제안, 사용자 확인 대상). 로컬 파일이 없으면 Drive에서 받아 복구한다.
- 내려받기: `GET /assets/{id}/download`, `disposition=attachment`(기본)·`inline`(이미지만). `nosniff`, `Content-Disposition`, `Content-Security-Policy: default-src 'none'; sandbox`, 변하지 않는 내용에 대한 캐시·ETag(15.4).
- 사용 기록(AUD-P2-07): 소유는 A06. A03이 본문 revision을 올리는 트랜잭션에서 `AssetUsageSink`(`check_assets`, `record_usage`)를 부른다. 저장 요청의 없는 자산·남의 자산·휴지통 자산은 422 `A06_ASSET_NOT_USABLE`. 본문 속 자산과 게시글-참고 자료 연결은 별개다(15.5).
- 삭제: `DELETE /assets/{id}`는 휴지통 이동이고 사용 중이면 409 `A06_ASSET_IN_USE`. 영구 삭제는 `?permanent=true`(휴지통 자산만, Drive 사본은 Drive 휴지통으로). 새 작업 종류는 두지 않는다. 글의 영구 삭제는 자산을 지우지 않고 `release_post_usage`로 기록만 정리한다(15.6).
- 참고 자료: FILE(`asset_id`)·URL(`url`, http/https만, 서버는 접속하지 않음)·DRIVE_FILE(`drive_file_id`). 같은 대상 중복은 409, 연결된 글이 있으면 삭제 409. 글 연결은 `POST`·`DELETE /posts/{id}/references…`이며 revision을 바꾸지 않는다(15.6).
- Drive 기존 파일: Google Picker를 쓰지 않는다. 사용자가 링크나 ID를 붙여 넣으면 ID만 저장하고 서버는 접근하지 않는다(브라우저 토큰과 외부 스크립트가 필요해 보안 예외가 되므로). Picker 도입은 사용자 결정 대상이다(15.6).
- 다른 모듈용 함수: `authorized_asset`, `list_assets`, `read_asset_bytes`, `prepare_publish_assets`, `post_references`, `release_post_usage`, `enqueue_due_uploads`(15.7). 발행 파일 이름은 `<sha256 앞 16자>-<안전한 이름>.<확장자>`, 발행 가능 크기는 25 MiB다.
- 시험 추적: A06-R01~R05의 사례는 15.7 끝에 있다.
- 남긴 것: EXIF 제거, 썸네일, 자료 태그, DB를 잃었을 때 Drive에서 자산 기록 재구축, Google Picker, 로컬 사본 정리 정책.
