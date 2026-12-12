# AI Blog Workspace — A04 문서 형식 변환 상세 기획서

- 문서 버전: 2.0 / 2026-12-11 KST (감사 후 사용자 결정 반영: ../decisions/AUDIT_FINAL_DECISIONS.md)
- 상태: 핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요). 실제 구현/테스트 미실행.
- 기준: A00_FOUNDATION.md, A01_WORKSPACE.md, ../contracts/MODULE_CONTRACTS.md

## 1. 목적과 책임 경계
문서 형식 변환 기능을 독립적으로 구현하며, 타 모듈 내부 DB/구현을 임의 수정하지 않는다. A00 공통 규칙 및 보안·PR·환경 정책을 준수한다.

| 항목 | 범위 |
|---|---|
| 선행/연결 | A00; A02와 문서 스키마 공유, A06 자산 참조 계약 |
| 소유 범위(초안) | backend/apps/converter/**; frontend/src/modules/converter/**(필요한 공유 편집 어댑터); 변환 테스트. |
| 제외 | AI 자동 작성·RAG·Blogger·외부 서비스 공개, 이 모듈 밖의 비즈니스 기능 |

## 2. 사용자 확정 및 세부 기능 명세
A04-01 B JSON 단일 원본 / A04-02 C 원본 보존·미리보기·손실 경고·확인.
- 원본은 schema_version, Tiptap doc tree, asset UUID 참조를 포함한 JSON envelope. 제목·태그 등 관리 정보는 A03 소유; Drive 원본 envelope에는 복원에 필요한 메타 스냅샷 포함. JSON canonicalization은 UTF-8, 명시적 정렬/정규화(JCS 또는 동등 검증) 후 SHA-256. 해시는 내용 동일성용이며 인증 수단 아님.
- Markdown→JSON, JSON→Markdown, JSON→HTML을 지원. GFM 표/목록/코드 펜스, 수식 delimiters, Mermaid fence, 이미지 참조 및 링크 명세를 fixture로 고정한다. AUD-02: A04가 관리하는 공통 TypeScript 변환기 하나를 브라우저(모드 전환·미리보기)와 서버(변환 검증·발행물·가져오기)가 함께 사용한다. Tiptap JSON이 정식 문서 형식이며 Python 변환기를 따로 만들지 않는다. 서버 측 Node.js 호출 방식(실행 프로세스 또는 별도 내부 서비스)은 기술 검증 후 선택하며 별도 상시 서버를 지금 확정하지 않는다. 결과에 converter_version을 기록하고, 같은 입력·변환기 버전·옵션에서 브라우저/서버 결과가 같은지 시험한다.
- 변환 결과는 content, target, warnings(code, node path, severity), source hash를 반환. 미지원 노드는 원본 보존, 변환 미리보기와 경고, 사용자가 허용한 손실만 파생본에 반영. 변환 실패 시 원본 변경 금지; Markdown 모드 적용에는 변환 성공과 사용자 확인이 필요.
- HTML은 허용 목록 기반 sanitization, raw HTML/스크립트/이벤트 속성/위험 URL 차단, Mermaid strict 모드 및 외부 실행 금지. 수식은 신뢰 옵션 비활성. 링크와 파일 경로는 대상 환경에 맞게 변환; 임의 외부 파일/네트워크 로드 금지.
- GitHub 파생본은 front matter/파일 경로/이미지 상대 경로 등 A07 대상 설정에 따라 생성. 렌더링 기준은 GitHub 저장소의 Markdown 보기(AUD-01, profile GITHUB_REPOSITORY_VIEW)이며 GitHub Pages·별도 사이트는 제외; 이 기준에서 표현할 수 없는 블록은 원본을 보존하고 손실 경고. 변환 함수는 순수 처리 원칙, DB/Drive 직접 접근 금지. 입력 크기/중첩/실행 시간 제한 검증.
- AUD-05: 가져오기는 단일 `.md` → JSON(A03이 게시글 등록). 지원하지 않는 표현은 미리보기와 손실 경고 후 사용자 확인; 외부 이미지는 다운로드하지 않고 링크로 둔 채 경고. 내보내기는 JSON → Markdown 파일(`POST /convert` 결과를 브라우저에서 내려받기). 디렉터리·일괄 가져오기 제외.

## 3. 선행 인터페이스 및 데이터 계약
/convert, /imports/markdown(A03 소유), Document/ConversionRequest/ConversionResult/MarkdownImport/ImportResult 계약. 정확한 Tiptap 노드 attrs/marks 및 Markdown dialect는 A00 구현 전 확장 스키마 승인 필요.
공통 HTTP 계약은 ../contracts/openapi.yaml, JSON 구조는 ../contracts/schemas/를 참조한다. 인증·소유권·revision·오류와 추적 ID는 A00 규칙. API는 초안이므로 담당자 상호 확인 및 사용자 승인 후 기준 커밋으로 고정한다.

## 4. 요구사항 및 테스트 추적
| ID | 요구사항 | 검증 및 합격 기준 |
|---|---|---|
| A04-R01 | 원본 스키마·해시 | 동일 내용 결정적 해시, 버전/노드 오류 — 기대 결과 일치, 실패·경계 포함 |
| A04-R02 | 형식 변환 | 지원 블록별 golden fixture 및 왕복 — 기대 결과 일치, 실패·경계 포함 |
| A04-R03 | 손실 보호 | 미지원 노드·실패 시 원본 불변 — 기대 결과 일치, 실패·경계 포함 |
| A04-R04 | 안전 렌더링 | XSS, 경로 순회, 위험 URL, 과대 입력 — 기대 결과 일치, 실패·경계 포함 |
| A04-R05 | 발행 호환성 | 실제 대상 저장소 화면에서 한글·표·코드·수식·Mermaid·이미지·상대 링크 표시 확인(AUD-01) — 기대 결과 일치, 실패·경계 포함 |
| A04-R06 | 런타임 일치 | 같은 입력·converter_version·옵션의 브라우저/서버 결과 일치, 타임아웃·오류 처리 — 기대 결과 일치, 실패·경계 포함 |
| A04-R07 | 가져오기·내보내기 | 단일 .md 가져오기 손실 경고·원본 보존, 외부 이미지 미다운로드, 내보내기 왕복 — 기대 결과 일치, 실패·경계 포함 |

## 5. 개발 및 완료 조건
- A00 승인 기준 커밋에서 담당 브랜치 시작. 공통 변경은 별도 승인 PR; 독립 검증 에이전트 리뷰.
- 단위·계약·모듈 통합·회귀 테스트 및 필요 UI/E2E; 일반 로직 라인 80%, 저장·복구·인증·권한 90% 이상(A00 범위), 필수 테스트 skip 금지.
- 미완성 모듈은 테스트 전용 mock/fixture 또는 명시된 개발 stub으로 격리. 독립 개발 완료와 실제 연동 완료 구분. 운영용 임시 구현 제거 후 재검증.
- PR에는 요구사항 ID, 변경 파일, 실제 테스트 명령/결과, 커버리지, 미해결 사항, 계약 영향, commit ID 제출. A12 STAGING 검증 및 사용자 승인 전 운영 반영 금지.
- 실행 명령은 A00에서 구축한 공통 pytest/Vitest/Playwright/CI 스크립트에 연결(현재 실제 repo/스크립트 미구축).

## 6. 검토 필요 사항
수치·스키마 필드·패키지 버전·프로토콜 상세 등 사용자 핵심 승인 외 구체화는 작성자 제안이며, 실제 도구 호환성과 보안/성능 검증 뒤 확정한다. 위 선행 계약과 테스트가 승인될 때까지 구현 완료로 간주하지 않는다.

## 구현 기준 (S1 계약 보강, 작성자 제안)

2026-12-12. AUD-P1-09·AUD-P2-23을 닫는 구현 기준이다. 상세는 `../contracts/MODULE_CONTRACTS.md` 8절(오류 코드)·9절, 스키마는 `Node`·`Document`·`Warning`·`ConversionRequest`·`ConversionResult`가 기준이며 이 절과 다르면 계약을 따른다.

- 위치: `packages/converter/`(TypeScript, DOM 의존 없음). 브라우저는 `@aibw/converter`, 서버는 `dist/cli.mjs`를 Node 하위 프로세스로 호출한다(9.6절의 stdin/stdout JSON 규약, 종료 코드 0·2·3, 10초 제한).
- 노드·서식 카탈로그는 9.1절이다(노드 24종, 서식 6종). 카탈로그 위반은 경고가 아니라 422 `A04_DOCUMENT_INVALID`.
- Markdown 방언은 GFM + `$…$`·`$$` 수식 + ` ```mermaid ` + GitHub alert + `asset://<uuid>`(9.2절). 원시 HTML은 통과시키지 않는다.
- 손실 등급은 INFO(정규화)·WARNING(승인 가능 손실)·BLOCKING(출력 생략)이고 상황별 코드는 9.3절 표다. BLOCKING이면 `blocked=true`이고 `document`·`content`를 주지 않는다.
- profile: `DEFAULT`(모드 전환·가져오기·내보내기·미리보기), `GITHUB_REPOSITORY_VIEW`(발행물, `asset_paths` 필요). front matter는 A07이 붙인다.
- HTML 정화 지점은 변환기 출력 하나이고 허용 태그·속성·주소는 9.4절이다. 수식·Mermaid는 브라우저에서 그린다(KaTeX `trust: false`, Mermaid `securityLevel: "strict"`).
- 한도: Markdown 1 MiB, Document 2 MiB, 깊이 32, 노드 20,000개, 서버 10초(9.5절). `converter_version`은 `<semver>+schema.<n>`.
- 시험 추적: A04-R01(JCS hash 결정성), A04-R02(노드·서식별 golden fixture와 왕복), A04-R03(경고 등급·BLOCKING 시 출력 없음·원본 불변), A04-R04(XSS·위험 주소·과대 입력·깊이), A04-R06(같은 fixture를 브라우저 빌드와 CLI가 통과, timeout·비정상 종료 처리), A04-R07(가져오기 경고·외부 이미지 미다운로드). A04-R05(GitHub 화면 확인)는 STAGING에서 하며 미검증으로 기록한다.
