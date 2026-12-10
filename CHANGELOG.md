# 변경 이력 (Changelog)

이 저장소의 기획 문서 변경을 버전별로 기록합니다.
형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 참고했고, 버전 규칙은 [`docs/README.md`](./docs/README.md#버전-규칙)를 따릅니다.

상위 요구사항이 바뀌는 항목에는 **변경 이유**와 **영향**을 함께 적습니다.

## [Unreleased]

### 예정
- 하위 기획서: 기능별 요구사항, 화면 흐름, 예외 처리, 삭제·발행 승인 정책
- 아키텍처 설계서: 기술 스택, DB 종류·스키마, 인증, 저장 구조, Blogger 이미지 호스팅 검증
- 인터페이스 계약서: 요청·응답·오류·자료형, 계약 테스트, 변경 PR 규칙
- 개발 명세·골격: 모듈 경계, Scaffold, Stub/Mock/Fake, 운영 환경 차단
- 에이전트 작업·검증 계획: 의존 관계, Worktree, 담당 범위, CI·PR·승인·실제 E2E 기준

## [v1.0.0] - 2026-12-11

### 추가
- **상위 기획서 v1.0** ([`PRODUCT.md`](./PRODUCT.md), [원본 docx](./docs/AI_Blog_Workspace_Product_Plan.docx))
  - 안건 P01~P15 방향 합의 완료
  - 핵심 원칙: 작성과 지식 연결은 사용자가 주도한다. AI는 구조 분석과 템플릿 생성에만 쓴다. 파일은 Drive, 관리 정보는 별도 DB에 둔다. 발행·공개·삭제·병합은 사용자 승인 아래에서만 한다.
- 저장소 README: 프로젝트 소개, 기획 과정, 로드맵, 에이전트 개발 방식
- 문서 체계와 버전 규칙 ([`docs/README.md`](./docs/README.md)), 변경 이력 (이 문서)

[Unreleased]: https://github.com/heetae123/ai-blog-workspace/compare/v1.0.0...HEAD
[v1.0.0]: https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.0.0
