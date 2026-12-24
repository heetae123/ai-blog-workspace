# 변경 이력 (Changelog)

이 저장소의 기획 문서 변경을 버전별로 기록합니다.
형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 참고했고, 버전 규칙은 [`docs/README.md`](./docs/README.md#버전-규칙)를 따릅니다.

상위 요구사항이 바뀌는 항목에는 **변경 이유**와 **영향**을 함께 적습니다.

## [Unreleased]

### 추가 (하위 기획 B: RAG 실험실 1차, `feat/rag-lab`)
- **하위 기획서 B** (`docs/planning/B00_RAG_LAB.md` 1.0): 책임 경계, 사용자 결정 B-01~06, 8단계 명세, 화면 명세, 요구사항·시험 추적(B-R01~13), 확인된 한계
- **`rag/` 프로젝트** (Python 패키지 `aibw_rag`, 핵심 의존성 NumPy): 파싱 → 청킹 → 임베딩(TF-IDF·BM25·LSA·해싱) → 색인(전수·역색인·IVF) → 검색(RRF·가중합 융합) → 리랭킹(MMR·어휘) → 생성(추출형) → 평가(검색·답변·시간)를 직접 구현. 단계별 실행, 산출물 재사용, 실패 기록, SQLite 실행 기록, 명령줄 `aibw-rag`, 로컬 전용 FastAPI, 예제 자료(학습 노트 14개)와 평가 질문 42개, 실험 설정 9개
- CI `rag` 작업과 `scripts/check_rag.sh` (A의 작업·스크립트와 분리)
- **실험실 화면** (`rag/aibw_rag/web/`, 화면용 API `/studio/*`): 자료 고르기 → 준비하기 → 질문하기 3단계. 설정 파일·명령어 없이 `rag/start-lab.bat`(`start-lab.sh`)으로 실행. 자료 파일 올리기·빼기, 검색 방법 3가지(접어 둔 선택 항목), 뽑은 문장과 근거 표시. 외부 자원 없음. 창을 두 개 열었을 때 다른 자료의 답이 보이지 않도록 화면이 보여 주는 선택과 서버의 선택이 다르면 답하지 않음(`CHANGED`)
- 명령 `aibw-rag clean`(강제 종료가 남긴 임시 폴더 정리, 교체 도중 끊긴 결과 복구), `aibw-rag serve`가 화면을 브라우저로 엶(`--no-open`). 이미 켜져 있을 때 다시 실행하면 켜져 있는 화면을 엶

### 변경 (하위 기획 B 사용자 확정 B-01·B-04, 상위 요구사항 변경)
- **B-01 저장 위치**: RAG 연구를 별도 Git 저장소가 아니라 이 저장소의 `rag/`에서 개발 (A00-06 변경)
- **B-05 화면 위치**, **B-06 화면에서 정하는 범위**: 실험실 화면은 A의 프런트엔드가 아니라 RAG 서버가 직접 띄우는 한 페이지로 두고, 설정 없이 3단계로 쓴다. 변경 이유 — 사용자가 "복잡하게 설정해야 하는 화면은 폐기, 쉽게 쓸 수 있어야 한다"고 정함. 영향 — 설정 파일과 명령줄은 실험·비교용(개발자용)으로만 남고, A는 계속 B 없이 동작
  - 변경 이유: 사용자가 2차 개발을 같은 저장소에서 진행하기로 결정(2026-12-24)
  - 영향: README·PRODUCT 2.1·PROJECT_OVERVIEW 1.3·A00 2.1·시스템 아키텍처의 "별도 저장소" 표현 수정. 독립성 원칙은 유지(서로 import·호출하지 않음, 의존성·CI 분리). A의 빌드·시험·배포 구성은 변경 없음
- **B-04 기록 저장**: B의 실행 기록을 PostgreSQL 대신 파일 + SQLite로 시작
  - 변경 이유: DB 서버 없이 바로 실험할 수 있게 하기 위함
  - 영향: 실행 기록이 한 PC의 파일에 있음. PostgreSQL 이전 여부는 후속 결정

### 추가
- **기획서·선행 계약 감사 보고서** (`docs/audit/`, v1.4.0 기준): 지적 54건(P0 0 / P1 20 / P2 32 / P3 2), 계약·의존성 검증, 요구사항 추적, 수정 제안, 사용자 결정 항목, 결정 반영 대응표
- **감사 후 최종 사용자 결정서** (`docs/decisions/AUDIT_FINAL_DECISIONS.md`): AUD-01~12 (08은 별도 논의로 수정 확정)

### 변경 (감사 후 사용자 확정 AUD-01~12)
- **범위 (상위 요구사항 변경)**: A-REQ-08 저장소 생성 제외·목록 선택과 직접 입력 포함, A-REQ-10 단일 `.md` 가져오기(일괄 가져오기·외부 이미지 자동 다운로드 제외), A-REQ-12 Drive 용량 표시 제외
  - 변경 이유: 감사에서 세 기능의 담당 모듈이 없음을 확인(AUD-P2-15)하고 사용자가 범위를 확정
  - 영향: A03·A04·A07 기획과 계약(`/imports/markdown`, `/publish/repositories`) 추가, PRODUCT 2.0
- **버전 정책 (A05-02 변경)**: 자동 버전 사본·N개 보관 정책 제거, 같은 원본 파일 갱신, 중요·발행 버전만 보존 (AUD-08)
- **저장 정책 (A00-05 예외)**: 게시글별 마지막 Drive 검증 본문 읽기 캐시 (AUD-09)
- **개발·운영 체계**: 운영 OS 사용자 격리(AUD-03), 사용자 직접 병합을 최종 승인으로(AUD-04), A09-Core 선행(AUD-10), 운영 배포·복원 사용자 실행과 별도 검증 세션(AUD-12)
- **기술 방향**: 발행물 GitHub 저장소 직접 조회(AUD-01), 공통 TypeScript 변환기(AUD-02), 실제 사용자 1명(AUD-06), OAuth 게시 방식 검증 순서(AUD-07), 영구 삭제 시 GitHub 기본 유지(AUD-11)
- **문서 버전**: A00 2.0, A04·A05·A07 2.0, A02·A03·A06·A08~A12 1.1, PRODUCT 2.0, PROJECT_OVERVIEW 1.2
- **선행 계약 v0.2**: OpenAPI 0.2.0(경로 48개, operation 65개), JSON Schema 55개(신규 Repository·RepositoryPage·MarkdownImport·ImportResult·VersionMark), 작업 종류 VERSION_PRESERVE·GITHUB_UNPUBLISH, Version.labels, 읽기 캐시 필드, Connection.status 등 (새 이름·구조는 작성자 제안)

### 추가 (A00 최소 골격, `feature/a00-foundation`)
- 백엔드 Django 5.2 LTS + DRF 3.18: 환경 변수 설정, UUID 사용자 모델(role ADMIN/USER), 공통 오류 응답·오류 코드 15개, Trace ID, 구조화 JSON 로그(비밀값 가림), `GET /api/v1/health`
- 프론트 React 19 + Vite 8 + TS: app/shared/modules 구조, API 클라이언트(CSRF 헤더, 오류 해석, 요청 제한 시간), 오류 경계, 서버 상태 화면
- Docker TEST 환경(`compose.yaml` + `compose.test.yaml`, 127.0.0.1:18580), 계약 정적 시험, Stub 탐지, `scripts/check.sh`, GitHub Actions 정의
- 계약 v0.3.0: `GET /health`(A00), `ServiceHealth` 스키마, 환경 접두사 쿠키, 공통 오류 코드 표와 Stub 규약(MODULE_CONTRACTS 6·7절)
- 변경 이유: 사용자가 A00 개발 시작을 승인(2026-12-12). 영향: 모듈 개발은 이 골격 위에서 시작하며, 감사 지적 AUD-P1-03·P1-06·P1-13·P2-03을 A00 범위에서 닫음

### 추가 (MVP-A 전체 모듈, `feature/mvp-a-modules`)
- A01 작업 공간(레지스트리·셸·홈 상태 카드·최근 작업), A02 편집기(Tiptap·Markdown 원문·자동 저장·복구 버퍼·KaTeX·Mermaid), A03 게시글·분류·태그·휴지통·가져오기, A04 공통 TypeScript 변환기(브라우저·서버 같은 코드), A05 Google Drive 원본 저장·버전·충돌 확인, A06 자료·참고 자료(바이트 판정 업로드·안전한 다운로드), A07 GitHub 발행(미리보기 승인·직접 커밋/PR·철회·공유 자료 보호), A08 지식 그래프, A09 작업 엔진·영구 삭제 오케스트레이션, A10 로그인·외부 연결·토큰 암호화, A11 상태·로그·백업 기록·사용자 관리·알림, A12 STAGING·PROD 구성·백업·복원·배포·롤백·격리 검증 스크립트와 E2E
- 계약 v0.7.0(OpenAPI operation 87개), 외부 서비스는 실제 어댑터 + TEST 전용 가짜 어댑터
- 보안·운영: 비밀은 STAGING·PROD에서 `*_FILE`만 허용, CSRF 토큰은 `GET /auth/csrf` 본문 기준(환경 공통 프론트 이미지), DB 로그 기록(비밀값 가림), heartbeat 기반 상태 점검
- 변경 이유: 사용자가 MVP-A 전체 모듈 구현을 요청(2026-12-12). 영향: 실계정 연동(STAGING)과 운영 격리 결정 전까지 TEST에서만 검증됨

### 예정
- 기획서·선행 계약 검토와 승인: 작성자 제안 수치·필드 확정, 기술 검증, 누락 보강
- A00 공통 기반 구축과 §15 검증, 사용자 승인·기준 커밋
- 하위 기획서 B: RAG 개발 및 연구 (별도 저장소)

## [v1.4.0] - 2026-12-11

A02~A12 상세 기획과 선행 계약, 아키텍처, 테스트 계획을 묶은 **MVP-A 통합 기획 패키지**를 반영했습니다. 이로써 A00~A12 13개 모듈의 상세 기획을 모두 작성했습니다.

### 추가
- **모듈 상세 기획 A02~A12** (`docs/planning/`, 각 v1.0): 핵심 사용자 결정 확정, 세부 기술 설계는 제안이며 구현 전 계약 검토 필요
  - A02 편집기: Tiptap, 블록 + Markdown + 미리보기, DB 자동 임시 저장 + Drive 원본 동기화 + 수동 GitHub 발행
  - A03 게시글: 2단 카테고리 + 태그, 본문 검색, 휴지통·즐겨찾기·보관·복제
  - A04 변환: JSON 단일 원본, 손실 경고와 원본 보호
  - A05 Drive: ID 중심 + 제목 분류, 중요·발행 버전 보존 + 자동 버전 제한
  - A06 자료: 파일 + URL + Drive 선택, 공용 자료 보관함과 연결
  - A07 GitHub: 직접 commit과 PR 모두, 단일 활성 대상(변경 가능)
  - A08 그래프: 수동 관계 종류, 전체/분류/중심 그래프, 관계 CRUD
  - A09 작업: 일시적 오류 자동 재시도, 개별 + 통합 상태
  - A10 인증: 개인 우선 확장, 이메일 + Google, 관리자/일반
  - A11 관리: 확장형 읽기 중심 관리, 웹 로그 조회
  - A12 통합·배포: 개인 PC 로컬 전용, 자동 테스트 → STAGING → 사용자 승인 → 로컬 PROD
- **최종 결정 등록부** (`docs/decisions/DECISION_REGISTER.md`): 사용자 확정, 작성자 구체화(검토 필요), 다음 승인 게이트
- **선행 계약 초안** (`docs/contracts/`): OpenAPI 3.1(경로 46개, operation 62개), JSON Schema 50개, 모듈 간 계약 규칙, Module Registry 타입 제안
- **아키텍처** (`docs/architecture/`): 로컬 전용 시스템 아키텍처, 저장 경계, 저장 시퀀스, 모듈 의존성·구현 순서
- **테스트** (`docs/testing/`): 통합 테스트 계획, 문서 정적 확인 결과
- **상위 기획서 v1.1 (검토용 개정안)** (`docs/PRODUCT.md`): 상위 기획서 v1.0과 하위 기획 R01~R10 합의를 반영한 개정안

### 변경
- **운영 범위 (사용자 확정)**: 상시 별도 서버 전제 → **개인 PC 로컬 전용** (127.0.0.1/localhost). Tailscale·LAN·공개 도메인 제외. Drive·GitHub·OIDC로의 외부 HTTPS 연결은 유지
- **A00 v1.0**: 최신 적용 기준 안내 추가, PROD 실행을 "상시"에서 "개인 PC 사용 시"로, 운영 환경을 PC 종료 시 안전하게 중지할 수 있도록 변경
- **A01 v1.0**: 최신 적용 기준 안내 추가 (본문 변경 없음)
- **프로젝트 개요 v1.1**: 최신 적용 기준 안내 추가. Blogger는 MVP-A 제외, AI 기반 학습 지원도 MVP-A 제외, Worktree는 A00 위험도 정책에 따라 선택, 개발 순서에 "A00 기반 구축·검증·기준 커밋" 단계 추가 (7단계 → 8단계)
- **문서 위치**: `PROJECT_OVERVIEW.md`를 루트에서 `docs/PROJECT_OVERVIEW.md`로 이동 (패키지 구조에 맞춤)
- **README**: 패키지 기준으로 다시 작성. 먼저 읽을 문서, 로컬 전용 운영, 모듈별 핵심 결정, 선행 계약, 검토 필요 항목, 로드맵 반영

### 검증
- 저장소 반영 전 다시 확인: OpenAPI 파싱, operationId 62개 중복 없음, `$ref` 93개 모두 연결, JSON Schema 50개 Draft 2020-12 메타 스키마 통과, 비밀값·개인정보 패턴 없음
- OpenAPI 전체 규격 validator, 실제 API 검증, 구현·실행 테스트, 외부 연동은 하지 않았습니다.

### 영향
- 문서끼리 충돌하면 **최종 결정 등록부와 A00~A12 최신 문서**를 우선합니다.
- 등록부의 "작성자 구체화" 항목(API 경로, 스키마 필드, 저장 주기·재시도·보관 기간 수치, 포트, 패키지 후보 등)은 **승인 전까지 확정값이 아닙니다.**
- 다음 단계는 코드 개발이 아니라 **기획서·선행 계약 검토**입니다.

## [v1.3.0] - 2026-12-11

첫 번째 모듈 상세 기획인 **A01 작업 공간 및 레이아웃 상세 기획서 v1.0 (확정본)**을 추가했습니다. ([`docs/planning/A01_WORKSPACE.md`](./docs/planning/A01_WORKSPACE.md))

### 추가
- **A01 상세 기획서 v1.0**: 상위 문서 `PROJECT_OVERVIEW.md`, `A00_FOUNDATION.md`. 12개 항목 확정
  - 레이아웃: 가변형 3단 작업 공간 (좌측 메뉴·우측 보조 패널을 각각 접기)
  - 좌측 메뉴: 빠른 접근 + 접이식 대분류. MVP-A에 없는 기능(AI 작성, 템플릿, RAG, Blogger)은 메뉴에 노출하지 않음
  - 헤더: 검색(Ctrl+K / Cmd+K, A03 검색 범위)·알림·설정·계정
  - 홈 대시보드: 작업 중심 + 간단한 통계. 실제 데이터만 쓰고, 빈·로딩·오류 상태 제공
  - 라우팅: React Router 기반 SPA, 미저장 변경이 있을 때 이동 보호
  - 디자인 시스템: Tailwind CSS + shadcn/ui, Lucide 아이콘, 라이트/다크 모드, 기본 접근성
  - 반응형: PC 우선, 화면 너비 4구간 초기 제안
  - 사용자 설정: UI 상태는 LocalStorage, 계정 설정은 PostgreSQL. 토큰과 원본은 LocalStorage에 저장 금지
  - 모듈 연결: 정적 Module Registry, 선행 계약 후보 A01-C01~C12
  - 테스트: 요구사항 A01-R01~R11 추적, 독립 개발 완료와 최종 통합 완료를 구분

### 확정
- **개발 순서 (사용자 확정)**: A01 상세 기획 → A02~A12 상세 기획과 선행 계약 → A00 기반 구축·§15 검증 → 사용자 승인과 기준 커밋 확정 → 모듈별 개발
- A00-03에서 검토 후보로 남겨 둔 라우팅과 디자인 시스템을 A01에서 확정: **React Router**, **Tailwind CSS + shadcn/ui**, **Lucide** 아이콘

### 영향
- 전체 모듈 상세 기획과 선행 계약이 끝나기 전에는 코드 개발을 시작하지 않습니다.
- A01-C01~C12는 초안 식별자입니다. 실제 API 경로, 필드, TypeScript 인터페이스는 각 모듈 상세 기획과 선행 계약에서 확정합니다.
- 이 릴리스는 기획 확정이며, 구현과 테스트는 실행하지 않았습니다.

## [v1.2.0] - 2026-12-11

MVP-A 개발 기준이 되는 **A00 공통 기반 기획서 v1.0 (확정본)**을 추가했습니다. ([`docs/planning/A00_FOUNDATION.md`](./docs/planning/A00_FOUNDATION.md))

### 추가
- **A00 공통 기반 기획서 v1.0**: 상위 문서 `PROJECT_OVERVIEW.md` v1.1을 바탕으로 14개 공통 기반 항목 확정
  - 아키텍처: 모듈러 모놀리스, RAG는 독립 실행·개발 단위
  - 기술 스택: React + Vite + TypeScript / Django + DRF / PostgreSQL / Docker Compose (TEST·STAGING·PROD) / GitHub Actions. RAG API는 FastAPI
  - 저장 책임: PostgreSQL = 임시 원본·상태·체크포인트, Google Drive = 확정 원본, GitHub = 발행
  - 모듈 경계: A00 공통 기반 + A01~A12, 의존성 표와 통합 순서(초기 제안)
  - 계약: OpenAPI + JSON Schema(보완 관계), 원본은 `docs/contracts/`
  - Git: 공통 기반 선개발 → 선택적 Worktree → `integration/mvp-a` → `main`
  - 권한: 담당 범위 자율, 공통 파일·계약·의존성은 A00 관리 + 사용자 승인
  - 검증: 요구사항 ID 추적, 초기 커버리지 기준(일반 80%, 저장·복구·인증 90%), Stub은 최종 검증 전 제거
  - 복구: 구조화 JSON 로그(Trace ID·Job ID), 작업 상태 7종, 멱등성, 오류별 재시도, DB 백업과 체크포인트 분리
- `docs/planning/` 폴더 (A00-06 설계 구조에 따름)

### 상위 개요(v1.1) 대비 구체화·변경
- **Blogger 연동**: v1.1 "선택 연동" → **MVP-A 초기 범위에서 제외** (후속 확장 후보)
- **Worktree**: v1.1 "Worktree 기반 모듈별 개발" → **모든 작업에 강제하지 않고**, A00 기반 검증 후 작업 위험도에 따라 선택적으로 사용
- **통합 브랜치**: v1.1의 "통합 브랜치" 제안 → `integration/mvp-a`로 구체화
- **RAG**: 별도 Git 저장소로 관리, API 프레임워크 FastAPI

### 영향
- MVP-A 개발 정책은 상위 개요와 A00이 다를 경우 **A00의 최신 결정을 따릅니다.** (A00 §0)
- 에이전트는 `PROJECT_OVERVIEW.md`와 함께 `A00_FOUNDATION.md`를 기준 지침으로 읽습니다.
- 실제 구현은 A00 §15 완료 기준과 사용자 승인 이후 시작합니다. 이 릴리스는 기획 확정이며, 구현과 테스트는 실행하지 않았습니다.

## [v1.1.0] - 2026-12-11

현재 기준 문서를 **상위 기획서 v1.0**([`PRODUCT.md`](https://github.com/heetae123/ai-blog-workspace/blob/v1.0.0/PRODUCT.md))에서 **프로젝트 개요 v1.1**([`PROJECT_OVERVIEW.md`](https://github.com/heetae123/ai-blog-workspace/blob/v1.1.0/PROJECT_OVERVIEW.md))로 바꿨습니다.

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

[Unreleased]: https://github.com/heetae123/ai-blog-workspace/compare/v1.4.0...HEAD
[v1.4.0]: https://github.com/heetae123/ai-blog-workspace/compare/v1.3.0...v1.4.0
[v1.3.0]: https://github.com/heetae123/ai-blog-workspace/compare/v1.2.0...v1.3.0
[v1.2.0]: https://github.com/heetae123/ai-blog-workspace/compare/v1.1.0...v1.2.0
[v1.1.0]: https://github.com/heetae123/ai-blog-workspace/compare/v1.0.0...v1.1.0
[v1.0.0]: https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.0.0
