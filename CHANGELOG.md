# 변경 이력 (Changelog)

이 저장소의 기획 문서 변경을 버전별로 기록합니다.
형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 참고했고, 버전 규칙은 [`docs/README.md`](./docs/README.md#버전-규칙)를 따릅니다.

상위 요구사항이 바뀌는 항목에는 **변경 이유**와 **영향**을 함께 적습니다.

## [Unreleased]

### 예정
- 하위 기획서 A: 학습 및 블로그 서비스, 모듈별 구현 범위
- 공통 아키텍처, 모듈 간 계약, 에이전트 개발 규칙
- 하위 기획서 B: RAG 개발 및 연구

## [v1.1.0] - 2026-12-11

현재 기준 문서를 **상위 기획서 v1.0**([`PRODUCT.md`](https://github.com/heetae123/ai-blog-workspace/blob/v1.0.0/PRODUCT.md))에서 **프로젝트 개요 v1.1**([`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md))로 바꿨습니다.

### 변경 이유
- AI가 문서 구조를 분석해 주고 템플릿을 만들어 주는 기능보다, **AI 기술 자체를 직접 공부하고 구현하는 것**에 프로젝트의 중심을 두기로 했습니다. ("직접 처리 → 원리 이해 → 코드 구현 → 실험·검증 → 자동화")
- 블로그 서비스와 RAG 연구를 서로 의존하지 않게 나눠, 블로그 서비스(A)를 먼저 완성할 수 있게 했습니다.

### 변경
- **프로젝트 구성**: 단일 통합 작업 공간 → 하위 기획서 **A(학습 및 블로그 서비스)** + **B(RAG 개발 및 연구)**. 독립 개발·검증 후 연동합니다.
- **외부 발행**: GitHub·Blogger 자동 발행 → GitHub **필수**, Blogger **선택**. 게시글 자동 발행은 하지 않습니다.
- **참고 자료**: URL 등록 + 주제·Star 기반 자동 탐색 + LLM 구조 분석 → 공식 문서·논문·개인 자료 **수동 등록**. 외부 자료 자동 수집은 하지 않습니다.
- **관리 DB**: 종류 미정의 별도 DB → **PostgreSQL** (서비스 데이터·단계 상태 관리용이며, RAG 벡터 검색 기술로 확정한 것은 아님)
- **개발 순서**: 기반 → 1~4차 구간 → MVP-A 우선, B 연구(기초 실험은 병행 가능), 이후 A·B 연동

### 추가
- **RAG 연구 영역(B)**: 문서 파싱, 청킹, 임베딩, 벡터 저장, 유사도 검색, 리랭킹, LLM 답변 생성, 성능 평가를 단계별로 실험. Python·NumPy 직접 구현에서 시작해 라이브러리·벡터 DB 비교, 하이브리드·지식 그래프 검색, 임베딩 파인튜닝으로 확장
- **단계별 저장·복구**: 유효한 중간 결과를 저장하고 실패한 단계만 다시 실행
- **상태 관리**: 작성·저장·발행 상태 분리, 원본·발행 버전 관리
- **후속 연동**: 사용자가 요청할 때만 RAG 기반 설명·검토·수정 제안 제공, 출처 확인 가능, 최종 적용은 사용자가 결정

### MVP-A에서 제외
- 템플릿 기능 (v1.0 P12)
- RAG 연동

### 영향
- v1.0의 이미지 정리 승인, 용량 대시보드, Markdown 가져오기·내보내기 등 세부 항목은 v1.1 개요에 직접 적혀 있지 않습니다. 각 항목을 유지할지는 **하위 기획서 A에서 다시 정합니다.**
- 에이전트 지침 문서가 `PRODUCT.md`에서 `PROJECT_OVERVIEW.md`로 바뀌었습니다.
- 다음 하위 문서는 v1.0의 5종 체계(하위 기획서, 아키텍처, 인터페이스 계약, 개발 명세, 에이전트 계획)에서 **하위 기획서 A·B 중심**으로 다시 짰습니다.

### 이동
- `PRODUCT.md`, `docs/AI_Blog_Workspace_Product_Plan.docx` → [`docs/archive/v1.0/`](./docs/archive/v1.0/) (보관본 안내 문구 추가, 본문은 그대로)

## [v1.0.0] - 2026-12-11

### 추가
- **상위 기획서 v1.0** ([`PRODUCT.md`](https://github.com/heetae123/ai-blog-workspace/blob/v1.0.0/PRODUCT.md), [원본 docx](https://github.com/heetae123/ai-blog-workspace/blob/v1.0.0/docs/AI_Blog_Workspace_Product_Plan.docx))
  - 안건 P01~P15 방향 합의 완료
  - 핵심 원칙: 작성과 지식 연결은 사용자가 주도한다. AI는 구조 분석과 템플릿 생성에만 쓴다. 파일은 Drive, 관리 정보는 별도 DB에 둔다. 발행·공개·삭제·병합은 사용자 승인 아래에서만 한다.
- 저장소 README: 프로젝트 소개, 기획 과정, 로드맵, 에이전트 개발 방식
- 문서 체계와 버전 규칙 ([`docs/README.md`](./docs/README.md)), 변경 이력 (이 문서)

[Unreleased]: https://github.com/heetae123/ai-blog-workspace/compare/v1.1.0...HEAD
[v1.1.0]: https://github.com/heetae123/ai-blog-workspace/compare/v1.0.0...v1.1.0
[v1.0.0]: https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.0.0
