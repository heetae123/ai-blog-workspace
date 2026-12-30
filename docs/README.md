# 📚 문서 체계와 버전 관리

이 저장소는 기획 문서를 버전 단위로 쌓아 갑니다. 문서는 A00-06에서 설계한 `docs/` 구조를 따릅니다.

> **우선순위:** 문서가 서로 다르면 [최종 결정 등록부](./decisions/DECISION_REGISTER.md)와 A00~A12 최신 문서 → 상위 문서([`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md), [`PRODUCT.md`](./PRODUCT.md)) → [`archive/`](./archive/) 보관본 순서로 따릅니다. 보관본은 히스토리 확인용입니다.
>
> 등록부의 **"사용자 확정"** 항목과 **"작성자 구체화(검토 필요)"** 항목은 구분합니다. 검토 필요 항목은 승인 전까지 확정값이 아닙니다.

## 문서 목록

모듈 상세 기획의 "핵심 확정"은 사용자 결정이 확정됐다는 뜻입니다. 세부 기술 설계는 구현 전에 계약 검토가 필요합니다.

| 구분 | 문서 | 버전 | 상태 | 최종 수정 |
|---|---|:---:|:---:|:---:|
| 결정 | [`decisions/DECISION_REGISTER.md`](./decisions/DECISION_REGISTER.md) 최종 결정·검토 목록 | — | ✅ 최신 (AUD-01~12, B-01~14 반영) | 2026-12-26 |
| 결정 | [`decisions/AUDIT_FINAL_DECISIONS.md`](./decisions/AUDIT_FINAL_DECISIONS.md) 감사 후 최종 사용자 결정서 | — | ✅ 사용자 승인 | 2026-12-11 |
| 감사 | [`audit/`](./audit/) 기획서·선행 계약 감사 보고서와 결정 반영 대응표 | — | 📝 v1.4.0 기준 감사 | 2026-12-11 |
| 상위 | [`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md) 프로젝트 개요 | 1.4 | ✅ 최신 결정 반영 (B-01·04, B-10~14) | 2026-12-26 |
| 상위 | [`PRODUCT.md`](./PRODUCT.md) 상위 기획서 | 2.2 | 📝 검토용 개정안 (AUD-05 범위 조정, B-01·04, B-10~14 반영) | 2026-12-26 |
| 기획 | [`planning/A00_FOUNDATION.md`](./planning/A00_FOUNDATION.md) 공통 기반 | 2.1 | ✅ 확정 (로컬 전용 반영, A00-06에 B-01 반영) | 2026-12-24 |
| 기획 | [`planning/A01_WORKSPACE.md`](./planning/A01_WORKSPACE.md) 작업 공간·레이아웃 | 1.0 | ✅ 확정 (로컬 전용 반영) | 2026-12-11 |
| 기획 | [`planning/A02_EDITOR.md`](./planning/A02_EDITOR.md) 문서 편집기 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A03_POSTS.md`](./planning/A03_POSTS.md) 게시글·분류·검색 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A04_CONVERTER.md`](./planning/A04_CONVERTER.md) 문서 변환 | 2.0 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A05_GOOGLE_DRIVE.md`](./planning/A05_GOOGLE_DRIVE.md) Google Drive | 2.0 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A06_ASSETS_REFERENCES.md`](./planning/A06_ASSETS_REFERENCES.md) 자료·첨부 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A07_GITHUB_PUBLISH.md`](./planning/A07_GITHUB_PUBLISH.md) GitHub 발행 | 2.0 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A08_KNOWLEDGE_GRAPH.md`](./planning/A08_KNOWLEDGE_GRAPH.md) 지식 그래프 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A09_JOBS_RECOVERY.md`](./planning/A09_JOBS_RECOVERY.md) 작업 상태·복구 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A10_AUTH.md`](./planning/A10_AUTH.md) 계정·인증·권한 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A11_ADMIN_MONITORING.md`](./planning/A11_ADMIN_MONITORING.md) 관리·모니터링 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 기획 | [`planning/A12_INTEGRATION_DEPLOY.md`](./planning/A12_INTEGRATION_DEPLOY.md) 통합 검증·로컬 배포 | 1.1 | 🟡 핵심 확정 · 세부 검토 | 2026-12-11 |
| 설계 | [`architecture/SYSTEM_ARCHITECTURE.md`](./architecture/SYSTEM_ARCHITECTURE.md) 시스템 아키텍처 | — | 📝 제안 (A13의 `rag` 서비스 반영) | 2026-12-26 |
| 설계 | [`architecture/MODULE_DEPENDENCIES.md`](./architecture/MODULE_DEPENDENCIES.md) 모듈 의존성·구현 순서 | — | 📝 제안 (A13 반영) | 2026-12-26 |
| 계약 | [`contracts/`](./contracts/) OpenAPI 3.1 (v0.12.0) · JSON Schema 113개 · 모듈 계약(A00~A13)과 공통 오류 코드·Stub 규약 · registry 타입 | — | 📝 초안 (승인 필요) | 2026-12-26 |
| 테스트 | [`testing/MASTER_TEST_PLAN.md`](./testing/MASTER_TEST_PLAN.md) 통합 테스트 계획 | — | 📝 향후 수행용 | 2026-12-11 |
| 테스트 | [`testing/DOCUMENT_CHECK.md`](./testing/DOCUMENT_CHECK.md) 문서 정적 확인 결과 | — | ✅ 정적 검사만 | 2026-12-11 |
| 기획 | [`planning/B00_RAG_LAB.md`](./planning/B00_RAG_LAB.md) 하위 기획서 B: RAG 실험실 (같은 저장소의 `rag/`) | 1.3 | 🟡 핵심 확정 · 1차 구현 | 2026-12-26 |
| 기획 | [`planning/B01_WORKSPACE_LINK.md`](./planning/B01_WORKSPACE_LINK.md) 내 글에 물어보기 (RAG와 작업 공간 연동, 모듈 A13) | 1.1 | 🟡 핵심 확정 · 구현 | 2026-12-28 |
| 안내 | [`ASK_GUIDE.md`](./ASK_GUIDE.md) 내 글에 물어보기 쉬운 안내서 (처음 쓰는 사람용) | 1.1 | ✅ 최신 | 2026-12-28 |

> 새 문서를 추가하거나 기존 문서를 개정하면 이 표의 **버전·상태·최종 수정**을 함께 갱신합니다. 상세 기획 문서는 `docs/planning/`에 `<문서 ID>_<이름>.md` 형식으로 둡니다.

### 보관된 이전 버전

| 문서 | 파일 | 버전 | 대체한 문서 |
|---|---|:---:|---|
| 상위 기획서 | [`archive/v1.0/PRODUCT.md`](./archive/v1.0/PRODUCT.md) · [원본 docx](./archive/v1.0/AI_Blog_Workspace_Product_Plan.docx) | 1.0 | 프로젝트 개요 v1.1, 상위 기획서 v1.1 |

> 상위 문서를 새 버전으로 바꿀 때는 이전 버전을 `docs/archive/v<버전>/`으로 옮기고, 첫머리에 보관본 안내를 붙입니다. 본문은 고치지 않습니다.

## 버전 규칙

### 1. 문서 버전: `MAJOR.MINOR`

각 문서는 첫머리에 `버전 X.Y · YYYY-MM-DD (KST) · 요약` 형식으로 자기 버전을 적습니다. 상위 기획서의 `버전 1.0 · 2026-12-11 (KST)`과 같은 형식입니다.

| 올리는 자리 | 언제 | 예 |
|---|---|---|
| **MAJOR** | 합의된 결정이 바뀔 때: 선택지 변경, 범위 추가·제외 | P09 발행 대상 추가 → 1.0 → 2.0 |
| **MINOR** | 합의 범위 안에서 보완·구체화·표현을 다듬을 때 | 예시 보강 → 1.0 → 1.1 |

### 2. 저장소 릴리스: `vMAJOR.MINOR.PATCH`

저장소 전체의 기획 문서 묶음 상태를 Git 태그와 [GitHub Release](https://github.com/heetae123/ai-blog-workspace/releases)로 남깁니다.

| 올리는 자리 | 언제 |
|---|---|
| **MAJOR** | 상위 문서(`docs/PROJECT_OVERVIEW.md`·`docs/PRODUCT.md`)의 MAJOR 버전이 바뀜 |
| **MINOR** | 하위 문서가 새로 추가되거나, 하위 문서 또는 상위 기획서가 개정됨 |
| **PATCH** | 오탈자·서식·README 등 내용에 영향이 없는 수정 |

지금까지: `v1.0.0` 상위 기획서 확정 → `v1.1.0` 프로젝트 개요 v1.1로 개정 → `v1.2.0` A00 공통 기반 기획서 추가 → `v1.3.0` A01 상세 기획 추가 → `v1.4.0` MVP-A 통합 기획 패키지(A02~A12·선행 계약) → (다음) `v1.5.0` 계약 검토 반영 → …

## 문서를 바꿀 때의 절차

1. 해당 문서의 버전 줄과 내용을 수정합니다.
2. **상위 요구사항을 바꾸는 경우** [`CHANGELOG.md`](../CHANGELOG.md)에 **변경 이유와 영향**을 반드시 적습니다. (v1.0 상위 기획서의 [범위 통제](./archive/v1.0/PRODUCT.md#후속-단계-및-미확정-범위) 원칙)
3. 위 문서 목록 표를 갱신합니다.
4. `CHANGELOG.md`의 `[Unreleased]` 내용을 새 버전 항목으로 옮깁니다.
5. 커밋하고, 태그를 단 뒤 릴리스를 만듭니다.

   ```bash
   git tag -a v1.5.0 -m "선행 계약 검토 반영"
   git push origin main --tags
   gh release create v1.5.0 --title "v1.5.0 — 선행 계약 검토 반영" --notes-file <변경 요약>
   ```

## 이전 버전 보기

모든 버전은 Git 태그로 남아 있습니다. 현재 문서에는 파일명에 버전을 붙이지 않고, 다른 문서로 대체된 상위 문서만 [`archive/`](./archive/)에 따로 보관합니다.

```bash
git tag -l                                # 릴리스 목록
git show v1.0.0:PRODUCT.md                # 특정 버전의 문서 내용
git diff v1.0.0 v1.1.0 --stat             # 두 버전 사이에 바뀐 파일
git show v1.1.0:PROJECT_OVERVIEW.md       # 프로젝트 개요 v1.1 (당시 위치: 루트)
```

GitHub에서는 [Releases](https://github.com/heetae123/ai-blog-workspace/releases) 또는 파일 화면의 **History** 버튼으로 볼 수 있습니다.
