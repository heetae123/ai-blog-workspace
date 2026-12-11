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
