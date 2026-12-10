# AI Blog Workspace (가칭)

개인 학습 기록과 개발 지식을 작성·관리하고 GitHub 및 Google Blogger에 발행하는 **개인용 통합 학습 작업 공간**.

> 현재 단계: **상위 기획 합의 완료 (v1.0, 2026-12-11)** — 구현 전.
> 하위 기획(아키텍처·인터페이스 계약·UI·DB 설계 등)은 아직 미정이며, 상위 기획서를 기준으로 이후 작성한다.

## 문서

| 문서 | 설명 |
|---|---|
| [`PRODUCT.md`](./PRODUCT.md) | 상위 기획서 (P01~P15). **모든 개발 에이전트의 기준 지침(SSOT)** |
| [`docs/AI_Blog_Workspace_Product_Plan.docx`](./docs/AI_Blog_Workspace_Product_Plan.docx) | 상위 기획서 원본 (Word) |

## 에이전트 작업 원칙

- 작업 전 반드시 [`PRODUCT.md`](./PRODUCT.md)를 읽고, 상위 요구사항과 충돌하는 구현을 하지 않는다.
- 상위 기획에서 미확정인 구현 방법·UI 디자인·LLM 모델·비용·일정은 임의로 확정하지 않는다 (PRODUCT.md "범위 통제").
- 개발은 공통 계약 PR → 모듈별 Worktree 개발 → 독립 검토·교차 테스트 → CI·통합 검증 → 사용자 최종 승인 → main 병합 순서를 따른다 (PRODUCT.md P14.3).
