# 📚 문서 체계와 버전 관리

이 저장소는 기획 문서를 버전 단위로 쌓아 갑니다. 상위 문서(현재 [`PROJECT_OVERVIEW.md`](../PROJECT_OVERVIEW.md))가 모든 하위 문서의 기준입니다.

> **우선순위:** 상위 개요의 표현과 [A00 공통 기반 기획서](./planning/A00_FOUNDATION.md)의 후속 결정이 다르면, **MVP-A 개발 정책은 A00의 최신 결정을 따릅니다.** (A00 §0)
>
> 하위 기획 문서는 `docs/planning/`에 `<문서 ID>_<이름>.md` 형식으로 둡니다. (예: `A00_FOUNDATION.md`, `A01_…`)

## 문서 목록

| 문서 | 파일 | 버전 | 상태 | 최종 수정 |
|---|---|:---:|:---:|:---:|
| 프로젝트 개요 (상위) | [`PROJECT_OVERVIEW.md`](../PROJECT_OVERVIEW.md) | 1.1 | ✅ 현재 기준 | 2026-12-11 |
| A00 공통 기반 기획서 | [`planning/A00_FOUNDATION.md`](./planning/A00_FOUNDATION.md) | 1.0 | ✅ 확정본 (구현 전) | 2026-12-11 |
| A01 작업 공간 및 레이아웃 상세 기획서 | [`planning/A01_WORKSPACE.md`](./planning/A01_WORKSPACE.md) | 1.0 | ✅ 확정본 (구현 전) | 2026-12-11 |
| A02 문서 편집기 상세 기획 | — | — | ⏳ 다음 순서 | — |
| A03~A12 모듈 상세 기획 · 모듈별 선행 계약 | — | — | ⏳ 예정 | — |
| 하위 기획서 B: RAG 개발 및 연구 (별도 저장소) | — | — | ⏳ 예정 | — |

> 새 문서를 추가하거나 기존 문서를 개정하면 이 표의 **버전·상태·최종 수정**을 함께 갱신합니다.

### 보관된 이전 버전

| 문서 | 파일 | 버전 | 대체한 문서 |
|---|---|:---:|---|
| 상위 기획서 | [`archive/v1.0/PRODUCT.md`](./archive/v1.0/PRODUCT.md) · [원본 docx](./archive/v1.0/AI_Blog_Workspace_Product_Plan.docx) | 1.0 | 프로젝트 개요 v1.1 |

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
| **MAJOR** | 상위 문서(현재 `PROJECT_OVERVIEW.md`)의 MAJOR 버전이 바뀜 |
| **MINOR** | 하위 문서가 새로 추가되거나, 하위 문서 또는 상위 기획서가 개정됨 |
| **PATCH** | 오탈자·서식·README 등 내용에 영향이 없는 수정 |

지금까지: `v1.0.0` 상위 기획서 확정 → `v1.1.0` 프로젝트 개요 v1.1로 개정 → `v1.2.0` A00 공통 기반 기획서 추가 → `v1.3.0` A01 상세 기획 추가 → (다음) `v1.4.0` A02 상세 기획 추가 → …

## 문서를 바꿀 때의 절차

1. 해당 문서의 버전 줄과 내용을 수정합니다.
2. **상위 요구사항을 바꾸는 경우** [`CHANGELOG.md`](../CHANGELOG.md)에 **변경 이유와 영향**을 반드시 적습니다. (v1.0 상위 기획서의 [범위 통제](./archive/v1.0/PRODUCT.md#후속-단계-및-미확정-범위) 원칙)
3. 위 문서 목록 표를 갱신합니다.
4. `CHANGELOG.md`의 `[Unreleased]` 내용을 새 버전 항목으로 옮깁니다.
5. 커밋하고, 태그를 단 뒤 릴리스를 만듭니다.

   ```bash
   git tag -a v1.4.0 -m "A02 상세 기획 v1.0 추가"
   git push origin main --tags
   gh release create v1.4.0 --title "v1.4.0 — A02 상세 기획 추가" --notes-file <변경 요약>
   ```

## 이전 버전 보기

모든 버전은 Git 태그로 남아 있습니다. 현재 문서에는 파일명에 버전을 붙이지 않고, 다른 문서로 대체된 상위 문서만 [`archive/`](./archive/)에 따로 보관합니다.

```bash
git tag -l                                # 릴리스 목록
git show v1.0.0:PRODUCT.md                # 특정 버전의 문서 내용
git diff v1.0.0 v1.1.0 --stat             # 두 버전 사이에 바뀐 파일
git show v1.1.0:PROJECT_OVERVIEW.md       # 프로젝트 개요 v1.1
```

GitHub에서는 [Releases](https://github.com/heetae123/ai-blog-workspace/releases) 또는 파일 화면의 **History** 버튼으로 볼 수 있습니다.
