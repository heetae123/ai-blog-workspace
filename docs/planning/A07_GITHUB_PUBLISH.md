# AI Blog Workspace — A07 GitHub 발행 및 수정 상세 기획서

- 문서 버전: 2.0 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
GitHub 발행 및 수정 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00, A10, A09-Core(AUD-10); A09가 A04/A06 준비 결과 전달 |
| 소유 범위(초안) | backend/apps/github_publish/**, frontend/src/modules/github-publish/**; 발행 설정/매핑/커밋 기록. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A07-01 C 직접 커밋·PR 둘 다 / A07-02 B 단일 활성 저장소 설정 변경 가능. AUD-05: 접근 가능한 저장소 목록 조회·선택과 이름 직접 입력 포함, 저장소 신규 생성 제외.
- 소스 코드 저장소와 게시글 발행 대상 저장소 구분. owner/repo, branch, posts_dir, assets_dir, 발행 방식, 렌더링 기준(AUD-01: GitHub 저장소의 Markdown 보기, profile GITHUB_REPOSITORY_VIEW; GitHub Pages·별도 블로그 사이트 제외); 저장소 선택·직접 입력 시 실제 접근 및 발행(push) 권한 확인; 단일 활성 대상이지만 과거 대상 매핑·이력 보존. 대상 변경은 기존 게시글 자동 이동/삭제 금지. 토큰 최소 권한(A10); 실제 권한/브랜치 보호 확인.
- 발행 버튼 → revision 고정 → A04 Markdown 생성/경고 확인 → A06 자료 선택 및 파일 준비 → 경로·차이·공개 범위 확인 → A09 요청 → A07 처리. Drive 성공 여부와 독립된 상태; 미확정/미저장 revision 발행 금지. 원본은 바꾸지 않는다.
- 직접 커밋: 기존 발행 경로/기준 commit 확인, 다중 파일 변경을 한 commit으로 반영하는 Git Data API 방향, ref update는 non-force, 경합 시 409/REVIEW_REQUIRED; 사용자의 명시적 승인 없는 overwrite/강제 push 금지.
- PR: 작업별 안정적 branch 및 PR 번호 기록, 재시도 시 기존 PR 확인, 병합 여부 조회. PR 생성은 발행 완료가 아니라 PR_OPEN. 대상 branch 실제 반영된 commit 검증 후 PUBLISHED; 별도 웹사이트가 없으므로 deployment_state는 NOT_APPLICABLE이고 GitHub 반영을 웹사이트 배포 완료로 표시하지 않는다(AUD-01). 발행 결과는 대상 저장소의 Markdown 파일 링크(path, file_url)로 제공하고, 저장소 공개/비공개에 따라 열람 범위가 다름을 안내.
- 재발행(AUD-08)은 같은 대상 저장소·경로의 Markdown을 갱신하는 새 commit 또는 승인된 PR. 발행은 사용자 요청 시에만 하며 미발행 수정은 GitHub에 노출하지 않는다. 발행 성공 시 해당 revision의 발행 버전 보존을 A09를 통해 A05에 요청. 동일 게시글·대상 수정은 기존 경로 업데이트, 제목 변경으로 중복 파일 생성 금지. 외부 수정은 base hash/commit 비교 후 사용자 확인. 응답 유실 시 commit/PR/경로 확인; 권한 실패·409는 자동 강제 재시도 금지.
- AUD-11: 게시글 영구 삭제 시 GitHub 발행물은 기본 유지. 사용자가 명시적으로 선택하면 별도 GITHUB_UNPUBLISH 작업으로 확인된 경로만 삭제하는 commit 또는 PR을 만든다(기존 발행 권한·승인 정책 적용). 강제 push·이력 재작성 금지, 과거 커밋에 내용이 남을 수 있음을 안내. 게시글이 영구 삭제된 뒤에도 재시도할 수 있도록 발행 기록(대상·경로·commit)과 작업 식별자를 보존하고, 완료 시 상태를 UNPUBLISHED로 둔다.

## 3. 선행 인터페이스 및 데이터 계약
/publish/settings, /publish/repositories, /publish/status, A09 GITHUB_PUBLISH·GITHUB_UNPUBLISH jobs; A01-C08. GitHub 인증 형태/실제 API 제한, 저장소 목록 조회 권한, 대상 저장소 화면의 실제 렌더링(AUD-01)은 사전 검증.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A07-R01 | 발행 설정 | 저장소 목록·직접 입력, repo/branch/경로·실제 push 권한·대상 변경 — 기대 결과 일치, 실패·경계 포함 |
| A07-R02 | 직접 커밋 | 한 버전 반영, 이미지 경로, 업데이트·충돌 — 기대 결과 일치, 실패·경계 포함 |
| A07-R03 | PR 흐름 | 재시도 중복 없음·PR_OPEN≠PUBLISHED — 기대 결과 일치, 실패·경계 포함 |
| A07-R04 | 발행 실패 보호 | 원본·기존 발행 유지, 결과 확인 — 기대 결과 일치, 실패·경계 포함 |
| A07-R05 | 실제 검증 | STAGING test repo 실제 commit/PR·병합 검증 — 기대 결과 일치, 실패·경계 포함 |
| A07-R06 | 재발행·외부 삭제 | 같은 경로 갱신, 미발행 수정 비노출, 기본 유지·명시적 삭제·삭제 실패 재시도 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S3·S4 계약 보강, 작성자 제안)

2026-12-12. AUD-P1-01·AUD-P2-25·AUD-P2-28과 앞 단계에서 넘어온 항목(발행 이력·홈 집계, `set_published_revision` 호출 지점, 발행 버전 보존 시점, 확인 화면의 `review.details` 키와 외부 본문 조회)을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·17절, HTTP는 `../contracts/openapi.yaml`(v0.6.0)이 기준이며 이 절이나 위 1·2절과 다르면 계약을 따른다. 폴더는 `backend/apps/publish/`, `frontend/src/modules/a07/`다(위 1절의 `github_publish` 경로는 쓰지 않는다).

- 대상(AUD-P1-01): `PublishDestination.id`가 `destination_id`다. `PUT /publish/settings`가 저장소 접근·push 권한·branch를 GitHub에서 확인한 뒤 만든다. 대상을 바꾸면 이전 것은 과거 대상으로 남고 기존 발행물은 옮기지 않는다. 경로는 스키마 패턴으로 제한하고 `assets_dir`는 `posts_dir` 아래여야 한다(17.2).
- 미리보기(AUD-P1-01): `POST /publish/previews`가 현재 revision의 front matter + GitHub용 Markdown, 파일 목록(경로·hash), 경고, issue, `preview_hash`를 만들어 **서버에 저장**한다. 발행 요청(`POST /jobs`, `GITHUB_PUBLISH`)은 그 hash와 자산 목록을 그대로 보내고, 실행기는 저장된 바이트를 올린다(승인한 것과 올라가는 것이 같다). 조건이 달라지면 409 `A07_PREVIEW_STALE`(17.4).
- 경로와 front matter: `<posts_dir>/<slug>.md`를 첫 발행 때 고정. 자산은 `<assets_dir>/<hash 16자>-<이름>.<확장자>`. front matter 키는 title·slug·post_id·revision·category·tags·created_at·updated_at(17.3).
- 어댑터: `GitHubAdapter` Protocol을 `github_api.py`(`urllib`, Git Data API로 blob → tree → commit → ref, `force` 없음)와 `fake_github.py`(TEST, `settings.AIBW_DATA_DIR/fake_github/<owner_id>/`, 실패 주입·외부 commit·PR 병합/닫기 조작)가 구현한다. 쓰기는 `RepoClient(destination)`을 지나 대상 저장소로만 간다(17.2, 17.5).
- 실행기: `GITHUB_PUBLISH` = `load_preview` → `check_remote` → `upload_blobs` → `commit` → `verify` → `record`. `GITHUB_UNPUBLISH` = `check_remote` → `commit` → `verify` → `record`, 승인한 경로(`removable_paths`)만 지우고 다른 글이 쓰는 자산은 남긴다. 밖에서 바뀐 파일은 `REVIEW_REQUIRED`(KEEP_MINE·ABORT)이고 비교용 본문은 `GET /publish/remote`(17.6).
- 상태(AUD-P2-25): `PR_CLOSED`를 더했다. PR 병합·닫힘과 GitHub에서 직접 지운 경우는 `POST /publish/status/refresh`가 맞춘다(주기 작업 없음, 화면이 필요할 때 호출). `PR_OPEN`은 발행 완료가 아니다(17.7).
- `set_published_revision`은 A07만 부른다(직접 발행·철회의 `record`, 재확인). 발행 버전(PUBLISHED) 보존은 발행 **접수 때** A05에 요청한다(17.6, 17.7).
- 홈·이력: `GET /publish/summary`, `GET /publish/history`. 글의 영구 삭제 뒤에도 기록과 철회가 남는다(17.7).
- 401 → `report_connection_result(AUTH_FAILED)`, 한도 초과 → `RATE_LIMITED` 재시도, 보호된 branch → `A07_BRANCH_PROTECTED`(17.5 표).
- 시험 추적: A07-R01~R04·R06은 17.9. A07-R05(실제 저장소)와 17.10의 항목은 STAGING에서 하며 미검증으로 기록한다.
- 남긴 것: `assets_dir`를 `posts_dir` 밖에 두기(A04 `asset_paths` 계약 변경 필요), 경로 직접 지정·이동, 열린 PR 자동 닫기, PR 상태 주기 확인, 발행 실패 시 PUBLISHED 보존본 정리.
