<div align="center">

# 📝 AI Blog Workspace

### 직접 공부하고, 직접 구현하고, 쌓은 지식을 다시 연구로 잇는 개인 학습 작업 공간

학습·블로그 서비스 **A** · RAG 개발·연구 **B** · 독립 개발 후 연동

[![Release](https://img.shields.io/github/v/release/heetae123/ai-blog-workspace?label=planning&color=2ea44f)](https://github.com/heetae123/ai-blog-workspace/releases)
[![Module plans](https://img.shields.io/badge/module_plans-13%2F13-2ea44f)](#-모듈별-상세-기획-a00a12)
[![Contracts](https://img.shields.io/badge/OpenAPI_3.1-62_ops_%C2%B7_50_schemas-8250df)](#-선행-계약)
[![Status](https://img.shields.io/badge/status-contract_review-0969da)](#-로드맵)
[![Local only](https://img.shields.io/badge/run-localhost_only-bf8700)](#-운영-범위-개인-pc-로컬-전용)

[![Frontend](https://img.shields.io/badge/React_+_Vite_+_TS-61DAFB?logo=react&logoColor=black)](#-기술-기반-a00)
[![UI](https://img.shields.io/badge/Tailwind_+_shadcn%2Fui-06B6D4?logo=tailwindcss&logoColor=white)](#-작업-공간-a01)
[![Backend](https://img.shields.io/badge/Django_+_DRF-092E20?logo=django&logoColor=white)](#-기술-기반-a00)
[![DB](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)](#-기술-기반-a00)
[![Docker](https://img.shields.io/badge/Docker_Compose-2496ED?logo=docker&logoColor=white)](#-기술-기반-a00)

[최종 결정 등록부](./docs/decisions/DECISION_REGISTER.md) · [프로젝트 개요](./docs/PROJECT_OVERVIEW.md) · [상위 기획서](./docs/PRODUCT.md) · [모듈 기획 A00~A12](./docs/planning/) · [선행 계약](./docs/contracts/) · [변경 이력](./CHANGELOG.md)

</div>

> [!NOTE]
> **MVP-A 통합 기획 패키지 완성, 구현 전** 단계입니다. A00~A12 모듈의 핵심 방향은 사용자가 확정했고, 상세 기획과 선행 계약 초안까지 작성했습니다.
>
> 핵심 방향과 별도로, API 경로·스키마 필드·수치·라이브러리 버전 등 **세부 기술 설계는 작성자 제안이며 검토·승인이 필요합니다.** ([검토 필요 목록](./docs/decisions/DECISION_REGISTER.md#작성자-구체화검토-필요))
>
> 다음 승인 게이트: **기획서·선행 계약 검토** → A00 공통 기반 구축·§15 검증 → 사용자 승인·기준 커밋 → 모듈 구현

> [!IMPORTANT]
> **문서가 서로 다르면 이 순서를 따릅니다:** [최종 결정 등록부](./docs/decisions/DECISION_REGISTER.md)와 A00~A12 최신 문서 → 상위 문서([개요](./docs/PROJECT_OVERVIEW.md)·[상위 기획서](./docs/PRODUCT.md)) → [`docs/archive/`](./docs/archive/)의 보관본(히스토리 전용)

---

## 📖 먼저 읽을 문서

| 순서 | 문서 | 내용 |
|:---:|---|---|
| 1 | [최종 결정 및 검토 필요 사항](./docs/decisions/DECISION_REGISTER.md) | 사용자 확정 결정과 작성자 제안의 구분, 다음 승인 게이트 |
| 2 | [프로젝트 개요](./docs/PROJECT_OVERVIEW.md) · [상위 기획서 v1.1](./docs/PRODUCT.md) | 목적, 원칙, 범위 |
| 3 | [A00 공통 기반](./docs/planning/A00_FOUNDATION.md) · [A01 작업 공간](./docs/planning/A01_WORKSPACE.md) | 기술 구조, 개발·검증 정책, 공통 화면 |
| 4 | [`docs/planning/A02~A12`](./docs/planning/) | 모듈별 책임, 기능, 계약, 테스트 |
| 5 | [모듈 간 계약](./docs/contracts/MODULE_CONTRACTS.md) · [OpenAPI](./docs/contracts/openapi.yaml) · [schemas](./docs/contracts/schemas/) · [module-registry.ts](./docs/contracts/module-registry.ts) | 선행 계약 초안 |
| 6 | [시스템 아키텍처](./docs/architecture/SYSTEM_ARCHITECTURE.md) · [모듈 의존성](./docs/architecture/MODULE_DEPENDENCIES.md) · [통합 테스트 계획](./docs/testing/MASTER_TEST_PLAN.md) | 실행 구조, 구현 순서, 검증 계획 |

---

## 💡 한눈에 보기

개인 개발자가 공부한 지식을 직접 작성하고 체계적으로 관리하는 개인 학습 작업 공간입니다. 원본은 Google Drive에 보관하고 GitHub에 발행합니다. 여기에 **별도의 RAG 연구 영역**을 두어 자연어 처리, 임베딩, 정보 검색, LLM 기반 생성 기술의 원리를 직접 공부하고 구현합니다.

> **AI가 블로그 글을 대신 써 주는 서비스가 아닙니다.**
> 사용자가 직접 자료를 모으고, 개념을 이해하고, 알고리즘을 구현하고 실험한 내용을 지식으로 쌓아 가는 것이 목적입니다.

### 핵심 개발 원칙

| | 원칙 | 내용 |
|---|---|---|
| 🙋 | **사용자 주도 학습** | 자료 검색, 읽기, 이해, 글 작성, 지식 연결은 사용자가 직접 한다 |
| 🔬 | **원리 이해 우선** | 직접 처리 → 원리 이해 → 코드 구현 → 실험·검증 → 자동화 순서로 간다 |
| 🧱 | **독립 개발** | 블로그 서비스와 RAG 연구 시스템은 서로 의존하지 않고 따로 개발·실행할 수 있다 |
| 💾 | **단계별 저장·복구** | 유효한 중간 결과를 저장해 실패한 단계만 다시 실행한다 |
| 🛂 | **사용자 통제** | AI 수정 제안은 사용자가 검토하고 적용한다. 외부 자료 자동 수집과 게시글 자동 발행은 하지 않는다 |
| ✅ | **검증 중심 개발** | 모듈 테스트와 통합 테스트를 통과한 변경만 최종 브랜치에 병합한다 |

## 🧩 프로젝트 구성

```mermaid
flowchart TD
    P["📝 AI Blog Workspace"] --> A["A · 학습 및 블로그 서비스 (MVP-A)<br/>먼저 개발 · RAG 없이도 동작"]
    P --> B["B · RAG 개발 및 연구<br/>같은 저장소의 rag/ · 독립 실행"]
    A --> C["🔗 내 글에 물어보기<br/>작업 공간의 글을 RAG로 찾고 AI가 답함"]
    B --> C
```

**MVP-A 범위:** 작업 공간 · 블록/Markdown 편집기 · 게시글·카테고리·태그·검색 · 문서 변환 · Google Drive 원본 저장 · 자료·첨부 · GitHub 발행 · 지식 그래프 · 상태·복구 · 인증·권한 · 관리·모니터링

> **MVP-A에서 제외 (후속 확장 후보):** Blogger 연동, AI 템플릿, AI 자동 글 작성, 일반 AI 설명·검토, 외부 자료 자동 검색·수집, RAG 편집기 연동. (RAG 검색은 MVP-A 뒤에 `내 글에 물어보기`로 더했습니다 — 아래.)

**B — RAG 개발 및 연구**는 이 저장소의 [`rag/`](./rag/) 폴더에서 독립 프로젝트로 진행합니다(2026-12-24 결정 B-01: 별도 저장소 → 같은 저장소. 의존성·실행·CI는 A와 분리). 설정 없이 3단계로 쓰는 화면이 있고(`rag/start-lab.bat`), 처음 쓰는 분은 [쉬운 안내서](./rag/GUIDE.md)(RAG가 무엇인지부터 화면 사진과 함께 설명)를, 개발자는 [`rag/README.md`](./rag/README.md)를 보세요. 기획은 [B00](./docs/planning/B00_RAG_LAB.md)에 있습니다. 문서 파싱 → 청킹 → 임베딩 → 벡터 저장 → 유사도 검색 → 리랭킹 → LLM 답변 생성 → 성능 평가를 단계별로 실험합니다. Python·NumPy로 직접 구현하는 데서 시작하고, API는 FastAPI를 씁니다.

**🔗 내 글에 물어보기 (A·B 연동)** — 작업 공간 홈의 칸에 "떡볶이는 몇 분 끓이지?"처럼 적으면, B의 RAG가 **내가 쓴 글에서** 찾고 이 PC의 AI(Ollama)가 새 문장으로 답합니다. 새 글 쓰기처럼 채팅으로 이어지므로 "그럼 주말에는?"처럼 짧게 이어서 물어도 되고, 지난 대화는 저장되어 다시 열 수 있습니다. 어느 글을 보고 답했는지와, 어떻게 찾았는지(한 화면에 하나씩, 다섯 단계)도 보여 줍니다. **RAG 실험실**에서는 값을 바꾸면 무엇이 달라지는지 시험 90문제로 채점해 보고, 작은 신경망이 배우는 과정을 수식까지 한 단계씩 따라가 볼 수 있습니다. 마음에 드는 값으로 **내 RAG를 만들어 승인하고 켜면** 물어보기가 그 방법으로 답하고, 언제든 끄거나 다른 RAG로 바꿀 수 있습니다([B02](./docs/planning/B02_RAG_LAB_2D.md)). 그대로 두면 고를 것도 설정할 것도 없고, 글을 고치면 다음 질문부터 저절로 반영됩니다. RAG나 AI가 꺼져 있어도 글쓰기·저장·발행은 그대로 됩니다.

![내 글에 물어보기](docs/ask-guide-images/03-answer.png)

쓰는 법은 [쉬운 안내서](./docs/ASK_GUIDE.md), 기획과 시험 결과는 [B01](./docs/planning/B01_WORKSPACE_LINK.md)에 있습니다.

---

## 🏠 운영 범위: 개인 PC 로컬 전용

MVP-A는 **개인 PC의 localhost에서만** 실행합니다. 별도 서버, Tailscale, LAN 접근, 공개 도메인은 쓰지 않습니다. 다만 Google Drive 원본 보관, GitHub 발행, Google 로그인을 위한 **외부 HTTPS 연결(outbound)은 유지**하므로 완전한 오프라인은 아닙니다. TEST·STAGING·PROD는 같은 PC 안에서 분리합니다.

```mermaid
flowchart TD
    U["개인 PC 브라우저<br/>localhost"] --> W["웹 정적 파일 + reverse proxy /api"]
    W --> D["Django DRF<br/>modular monolith"]
    D --> P[("PostgreSQL")]
    K["Django worker"] --> P
    K --> V["내구성 임시 파일 볼륨"]
    D --> V
    K --> G["Google Drive<br/>HTTPS outbound"]
    K --> H["GitHub<br/>HTTPS outbound"]
    D --> O["Google OIDC<br/>연결 인증"]
```

- 웹 포트만 `127.0.0.1`에 바인딩합니다. API·DB·worker는 내부 네트워크 전용이고, `0.0.0.0` 공개·터널·포트 포워딩은 금지합니다.
- PC가 꺼지면 worker, 자동 저장, 백업도 멈춥니다. 다시 켜면 A09가 안전하게 재개합니다.
- 위 구성은 [시스템 아키텍처](./docs/architecture/SYSTEM_ARCHITECTURE.md)의 제안이며, 실제 환경을 구성하기 전에 검증합니다.

---

## 🧱 기술 기반 (A00)

| ID | 항목 | 확정 방향 |
|---|---|---|
| A00-01 | MVP 범위 | 사용자 주도 학습 및 블로그 기능 |
| A00-02 | 아키텍처 | **모듈러 모놀리스**, RAG 독립 |
| A00-03 | 프론트엔드 | **React + Vite + TypeScript** |
| A00-04 | 백엔드 | **Django + DRF**, RAG는 **FastAPI** |
| A00-05 | 저장소 | PostgreSQL = 임시 원본·상태, Drive = 확정 원본, GitHub = 발행 |
| A00-06 | 프로젝트 구조 | 블로그 모노레포, RAG는 같은 저장소의 `rag/` (독립 프로젝트, B-01) |
| A00-07 | 모듈 경계 | A00 기반 + A01~A12 모듈, 계약 기반 개발 |
| A00-08 | 공통 계약 | **OpenAPI + JSON Schema** |
| A00-09 | 개발 환경 | **Docker Compose**: TEST / STAGING / PROD (같은 PC에서 분리) |
| A00-10 | Git 관리 | 공통 기반 선개발, 위험도에 따른 선택적 Worktree |
| A00-11 | 권한 | 담당 범위 자율, 공통 기반 중앙 관리 |
| A00-12 | 검증·PR | 요구사항 추적, 테스트, CI(GitHub Actions), 승인 |
| A00-13 | 통합 | 의존성 기반 단계별 통합 |
| A00-14 | 복구 | 구조화 로그, 체크포인트, 멱등성, 재시도, 백업 |

### 저장 경계

| 데이터 | 소유 모듈 | 저장 위치 |
|---|---|---|
| 게시글 식별자·분류·검색용 파생 텍스트·미동기화 본문 | A03 | PostgreSQL |
| 마지막 Drive 검증 본문 읽기 캐시(권위 저장소 아님, AUD-09) | A03 | 로컬(물리 위치 후속 설계) |
| 원본(같은 파일 갱신)·중요/발행 버전·파일 매핑(AUD-08) | A05 | Drive + PostgreSQL 매핑 |
| 업로드 staging·자료 관리 | A06 | 보호된 로컬 볼륨, Drive, PostgreSQL |
| 발행 대상·commit/PR·버전 | A07 | PostgreSQL + GitHub 파생 파일 |
| 관계 | A08 | PostgreSQL |
| 작업·시도·체크포인트 | A09 | PostgreSQL |
| 계정·환경 설정·외부 인증 | A10 | PostgreSQL + 별도 보호 암호화 키 |
| 로그·감사·백업 상태 | A11 | 제한된 로그 저장 + PostgreSQL |
| 기기별 UI 상태 | A01 | LocalStorage (계정·환경 구분) |

Drive 저장과 GitHub 발행은 서로 독립된 작업입니다. 한쪽이 성공했다고 다른 쪽도 성공한 것으로 보지 않습니다.

---

## 🛠️ 로컬 실행 (MVP-A, TEST)

MVP-A 모듈 A01~A12가 모두 구현되어 있습니다(`feature/mvp-a-modules`). TEST 환경은 Google·Drive·GitHub를 가짜 어댑터로 대신하므로 실계정 없이 전체 흐름(글 작성 → Drive 저장 → GitHub 발행 → 영구 삭제 → 철회)을 돌려 볼 수 있습니다. 계획은 [`PLAN.md`](./PLAN.md), 결과는 [`build-log-mvp-a.md`](./Test%20Report/build-log-mvp-a.md)에 있습니다.

```bash
python scripts/make_env_test.py            # .env.test 생성 (TEST 전용 임의 값, Git 제외)
docker compose -p aibw-test --env-file .env.test -f compose.yaml -f compose.test.yaml up -d --build
# 브라우저: http://127.0.0.1:18580  ·  API: http://127.0.0.1:18580/api/v1/health
docker compose -p aibw-test down           # 중지 (볼륨 유지)
```

`내 글에 물어보기`에서 AI가 새 문장으로 답하게 하려면 [Ollama](https://ollama.com/download)를 설치하고 `ollama pull gemma4:e4b-it-qat`(약 6.1 GB)을 한 번 실행합니다. 없어도 동작하며, 그때는 글의 문장을 그대로 옮겨 보여 줍니다.

백엔드 시험용 DB(실제 PostgreSQL, 시험 전용 계정, 데이터는 메모리에만):

```bash
docker compose -p aibw-testdb -f compose.testdb.yaml up -d   # 127.0.0.1:55480
python -m venv backend/.venv && backend/.venv/Scripts/python -m pip install -r backend/requirements-dev.txt   # Linux·macOS는 .venv/bin/python
(cd frontend && npm ci)
```

검사: `scripts/check.sh` (계약 정적 검사, Stub 표식, 변환기, 백엔드 ruff·mypy·Migration·pytest, 프론트 typecheck·lint·test·build), `scripts/check.sh --audit`은 의존성 취약점 검사까지 합니다. 백엔드 시험은 SQLite 대신 위의 실제 PostgreSQL을 씁니다.

E2E(Playwright, 1280×800·390×844, 위 TEST 스택 대상): `cd tests/e2e && npm ci && PW_CHANNEL=chrome npx playwright test` — 자세한 것은 [`tests/e2e/README.md`](./tests/e2e/README.md). STAGING·PROD 배포·백업·복원은 [`docs/ops/RUNBOOK.md`](./docs/ops/RUNBOOK.md), 운영 격리는 [`docs/ops/PROD_ISOLATION.md`](./docs/ops/PROD_ISOLATION.md).

- 포트는 모두 `127.0.0.1`에만 묶이며 DB와 백엔드는 밖으로 열지 않습니다. 세션·CSRF 쿠키 이름에 환경 접두사(`aibw_test_`)를 붙여 환경끼리 섞이지 않게 합니다.
- STAGING·PROD 구성(`compose.staging.yaml`·`compose.prod.yaml`, 비밀은 파일로만)과 운영 스크립트는 준비되어 있습니다. 운영 OS 사용자 격리(AUD-03)는 `verify_isolation.sh`가 통과하기 전에는 PROD를 만들지 않습니다.

## 🪟 작업 공간 (A01)

```text
┌──────────────────────────────────────────────────────────────┐
│ 공통 헤더                                                    │
├───────────┬───────────────────────────────────┬──────────────┤
│ 좌측 메뉴 │ 중앙 작업 영역                    │ 우측 보조    │
│           │                                   │ 패널 (선택)  │
│ 접기 가능 │ 각 담당 모듈의 실제 화면           │ 접기/조절    │
│           │                                   │ 가능         │
└───────────┴───────────────────────────────────┴──────────────┘
```

가변형 3단 레이아웃, 빠른 접근과 접이식 대분류 메뉴, 검색(Ctrl+K)·알림·설정·계정 헤더, 실제 데이터만 쓰는 홈 대시보드를 둡니다. 라우팅은 React Router SPA, 디자인 시스템은 Tailwind CSS + shadcn/ui(Lucide 아이콘, 라이트/다크)입니다. 각 모듈의 화면은 **정적 Module Registry**로 연결합니다. ([A01 상세 기획](./docs/planning/A01_WORKSPACE.md))

---

## 📦 모듈별 상세 기획 (A00~A12)

13개 모듈의 상세 기획을 모두 작성했습니다. 아래는 [최종 결정 등록부](./docs/decisions/DECISION_REGISTER.md)에 **사용자 확정**으로 적힌 핵심 결정입니다.

| ID | 모듈 | 사용자 확정 핵심 결정 | 문서 |
|---|---|---|:---:|
| **A00** | 공통 기반 | 14개 항목 (위 표). 로컬 전용 운영에 맞게 "상시 별도 서버" 전제만 변경 | [📄](./docs/planning/A00_FOUNDATION.md) |
| **A01** | 작업 공간·레이아웃 | 12개 항목 기존 합의 유지 | [📄](./docs/planning/A01_WORKSPACE.md) |
| **A02** | 문서 편집기 | Tiptap · 블록 + Markdown + 미리보기 · DB 자동 임시 저장 + Drive 원본 동기화 + 수동 GitHub 발행 | [📄](./docs/planning/A02_EDITOR.md) |
| **A03** | 게시글·분류·검색 | 2단 카테고리 + 태그 · 본문 검색 · 휴지통·즐겨찾기·보관·복제 | [📄](./docs/planning/A03_POSTS.md) |
| **A04** | 문서 변환 | JSON 단일 원본 · 손실 경고와 원본 보호 | [📄](./docs/planning/A04_CONVERTER.md) |
| **A05** | Google Drive | ID 중심 + 제목 분류 · 같은 원본 갱신, 중요·발행 버전만 보존(감사 후 AUD-08로 변경) | [📄](./docs/planning/A05_GOOGLE_DRIVE.md) |
| **A06** | 자료·첨부 | 파일 + URL + Drive 선택 · 공용 자료 보관함과 게시글 연결 | [📄](./docs/planning/A06_ASSETS_REFERENCES.md) |
| **A07** | GitHub 발행 | 직접 commit과 PR 모두 지원 · 단일 활성 발행 대상(변경 가능) | [📄](./docs/planning/A07_GITHUB_PUBLISH.md) |
| **A08** | 지식 그래프 | 수동 관계 종류 · 전체/분류/중심 그래프 · 관계 CRUD | [📄](./docs/planning/A08_KNOWLEDGE_GRAPH.md) |
| **A09** | 작업 상태·복구 | 일시적 오류 자동 재시도 · 개별 + 통합 상태 | [📄](./docs/planning/A09_JOBS_RECOVERY.md) |
| **A10** | 계정·인증·권한 | 개인 우선(확장 가능) · 이메일 + Google 로그인 · 관리자/일반 역할 | [📄](./docs/planning/A10_AUTH.md) |
| **A11** | 관리·모니터링 | 확장형 읽기 중심 관리 · 웹 로그 조회 | [📄](./docs/planning/A11_ADMIN_MONITORING.md) |
| **A12** | 통합 검증·로컬 배포 | 개인 PC 로컬 전용(127.0.0.1) · 자동 테스트 → STAGING → 사용자 승인 → 로컬 PROD | [📄](./docs/planning/A12_INTEGRATION_DEPLOY.md) |

각 모듈 문서의 상태는 "핵심 사용자 결정 확정, 세부 기술 설계 제안(구현 전 계약 검토 필요)"이며, 구현과 테스트는 아직 실행하지 않았습니다.

> **감사 후 사용자 결정 (2026-12-11):** 기획 감사([`docs/audit/`](./docs/audit/)) 뒤 12개 항목(AUD-01~12)을 확정했습니다. 발행물은 GitHub 저장소에서 직접 조회, 공통 TypeScript 변환기, 운영 OS 사용자 격리, 사용자 직접 병합, 저장소 목록·단일 Markdown 가져오기, 실제 사용자 1명, OAuth 게시 방식 검증, 같은 원본 갱신(자동 버전 사본 없음), 마지막 검증본 읽기 캐시, A09-Core 선행, 영구 삭제 시 GitHub 기본 유지, 운영 배포·복원 사용자 실행. 전문: [`AUDIT_FINAL_DECISIONS.md`](./docs/decisions/AUDIT_FINAL_DECISIONS.md).

---

## 📜 선행 계약

모듈끼리는 서로의 내부 구현이 아니라 **공개 계약**으로만 협력합니다. 계약은 모두 초안이며, 담당자 상호 확인과 사용자 승인을 거쳐 기준 커밋으로 고정합니다.

| 계약 | 내용 |
|---|---|
| [`openapi.yaml`](./docs/contracts/openapi.yaml) | OpenAPI 3.1 · v0.3.0 · 경로 49개 · operation 66개 |
| [`schemas/`](./docs/contracts/schemas/) | JSON Schema (Draft 2020-12) 56개: Post, Document, Job, DriveStatus, PublishStatus, Error 등 |
| [`MODULE_CONTRACTS.md`](./docs/contracts/MODULE_CONTRACTS.md) | 모듈 간 계약 규칙: 목록·정렬, revision, 중복 키, 상태 의존 조건 |
| [`module-registry.ts`](./docs/contracts/module-registry.ts) | A01 정적 Module Registry 타입 제안 |

<details>
<summary><b>🔍 정적 검사 결과 펼치기</b></summary>

패키지의 [문서 정적 확인 결과](./docs/testing/DOCUMENT_CHECK.md)와 별도로, 저장소에 올리기 전에 다시 확인했습니다.

- `openapi.yaml` 파싱 성공, operationId 62개 중복 없음
- `$ref` 93개 모두 실제 파일·위치로 연결됨
- JSON Schema 50개 모두 Draft 2020-12 메타 스키마 검사 통과
- OpenAPI 전체 규격 validator, 실제 API 응답 검증, 구현·실행 테스트는 **아직 하지 않았습니다**

**v0.2 재검사 (2026-12-11, 감사 후 결정 반영 뒤):**

- `openapi-spec-validator` 오류 0, 경로 48개, operation 65개, operationId 중복 없음
- JSON Schema 55개 모두 Draft 2020-12 메타 스키마 검사 통과, `$id` 중복 없음, 스키마 간 `$ref` 26개 미해결 0, 경로가 참조하는 컴포넌트 누락 0
- 조건부 필드(읽기 캐시 응답, 버전 표시, 가져오기 파일명, 외부 삭제 작업) 통과·거부 시험이 의도대로 동작
- Redocly·Spectral lint, 실제 API 응답 검증, 구현·실행 테스트는 **아직 하지 않았습니다** ([대응표](./docs/audit/DECISION_REFLECTION.md))

</details>

### 검토가 필요한 작성자 제안

아래 항목은 사용자 확정이 아니라 작성자가 구체화한 값이므로, 구현 전에 검토하고 승인해야 합니다. ([전체 목록](./docs/decisions/DECISION_REGISTER.md#작성자-구체화검토-필요))

- API 경로, JSON 구조, 모듈 공개 포트, DB 필드와 상태 이름, UI 등록 타입, 검색 인덱스 방식(pg_trgm 등)
- 저장 주기 초기값(2·10·60초), 파일 50MiB, 재시도 4회(2·4·8·16초), 로그 30일, 백업 7일·4주, RPO/RTO
- 로컬 포트 예시(8080/8081), 프록시·단일 origin, 패키지 후보, 그래프 노드 제한
- 아직 정하지 않음: 백업 매체 위치, PC 사양과 자원 제한, OAuth 앱과 redirect URI, GitHub 발행 저장소·브랜치, 테스트용 외부 계정, 패키지 버전

---

## 🧭 기획 과정과 버전 히스토리

이 프로젝트는 **버전을 올려 가며 방향을 다듬고, 상위 방향에서 모듈 단위 설계로 내려오는** 방식으로 기획했습니다. 지난 버전은 지우지 않고 [`docs/archive/`](./docs/archive/)와 Git 태그에 남겨 둡니다.

```mermaid
flowchart LR
    V10["v1.0<br/>상위 기획서<br/>P01~P15"] --> V11["v1.1<br/>프로젝트 개요<br/>A + B 분리"] --> V12["v1.2<br/>A00<br/>공통 기반"] --> V13["v1.3<br/>A01<br/>작업 공간"] --> V14["v1.4<br/>A02~A12<br/>+ 선행 계약"] --> NEXT["다음<br/>계약 검토 ·<br/>A00 구축"]
    classDef past fill:#eaeef2,stroke:#8c959f,color:#57606a
    classDef now fill:#2ea44f,stroke:#2ea44f,color:#fff
    classDef todo stroke-dasharray: 5 5
    class V10,V11,V12,V13 past
    class V14 now
    class NEXT todo
```

| 버전 | 무엇을 했나 |
|---|---|
| [v1.0](https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.0.0) | "무엇을 왜 만드는가"를 **15개 안건(P01~P15)** 으로 나누고, 안건마다 A~D 선택지를 비교해 결정했습니다. `+`는 선택지 보완, `C + 그래프 B`는 조합입니다. |
| [v1.1](https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.1.0) | "AI가 대신 하기"에서 **"직접 공부하고 구현하기"** 로 중심을 옮기고, 블로그 서비스(A)와 RAG 연구(B)로 나눴습니다. |
| [v1.2](https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.2.0) | **A00 공통 기반** 14개 항목을 확정했습니다: 기술 스택, 모듈 경계, 계약, Git·권한·검증·복구 정책. |
| [v1.3](https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.3.0) | 첫 모듈 상세 기획 **A01 작업 공간**을 확정하고, "전체 상세 기획 → 기반 구축 → 개발" 순서를 정했습니다. |
| [v1.4](https://github.com/heetae123/ai-blog-workspace/releases/tag/v1.4.0) | **A02~A12 상세 기획**과 OpenAPI·JSON Schema **선행 계약**, 아키텍처, 테스트 계획을 묶은 **MVP-A 통합 기획 패키지**를 완성했습니다. 운영 범위를 **개인 PC 로컬 전용**으로 바꿨습니다. |

<details>
<summary><b>📋 v1.0 P01~P15 결정 요약 펼치기</b></summary>

| 안건 | 선택 | 합의 방향 |
|---|:---:|---|
| P01 프로젝트 목적 | B+ | 개인 AI 통합 블로그·학습 작업 공간 |
| P02 기존 문제점 | B | 작성·발행·저장·학습 관리의 불편 해소 |
| P03 서비스 정체성 | C + 그래프 B | 통합 작업 공간 및 개념 연결 그래프 |
| P04 사용자 범위 | A | 개인 단일 사용자 |
| P05 작성 및 편집 | C | 시각적 편집 + Markdown + 미리보기 |
| P06 게시글·카테고리 | A | 직접 분류 및 지식 관계 연결 |
| P07 이미지·첨부 | C+ | 게시글별 관리 + 라이브러리 + 승인 정리 |
| P08 저장소 | C+ | Drive + 별도 DB + 백업·용량 관리 |
| P09 외부 발행 | B + 저장소 관리 | GitHub·Blogger, 저장소 생성·공개 설정 |
| P10 데이터 호환성 | B | 개별 Markdown 가져오기·내보내기 |
| P11 참고 문서 분석 | C | 직접 등록 + 자동 탐색 + LLM 비교 분석 |
| P12 템플릿 | D+ | 게시글·저장소 템플릿 저장 및 재사용 |
| P13 이용 시나리오 | A | 순차적 작업 흐름 |
| P14 개발 방식 | D | 모듈·에이전트·Worktree·PR 기반 개발 |
| P15 성공 기준 | C + 계약 PR | 실제 동작·안정성·사용 경험 및 계약 검증 |

</details>

자세한 변경 내용은 [`CHANGELOG.md`](./CHANGELOG.md)에 있습니다.

---

## 📍 로드맵

```mermaid
flowchart LR
    P["✅ 기획 패키지<br/>A00~A12 · 선행 계약"] --> R["계약 검토 · 승인<br/>기술 검증 · 누락 보강"]
    R --> B["A00 기반 구축<br/>§15 체크리스트 검증"]
    B --> AP{"사용자 승인<br/>기준 커밋"}
    AP --> M["모듈별 개발<br/>feature 브랜치 · PR · CI"]
    M --> S["STAGING<br/>실제 연동 · E2E · 복구"]
    S --> F{"최종 승인"}
    F --> L["main · 로컬 PROD"]
    classDef done fill:#2ea44f,stroke:#2ea44f,color:#fff
    classDef todo stroke-dasharray: 5 5
    class P done
    class R,B,M,S,L todo
```

| 순서 | 내용 | 상태 |
|:---:|---|:---:|
| 1 | 상위 개요, 제품 범위, A00~A12 상세 기획, 선행 계약 초안 | ✅ |
| 2 | 기획서·선행 계약 검토와 승인 (작성자 제안 수치·필드 확정, 기술 검증, 누락 보강) | 🔜 다음 |
| 3 | A00 공통 기반 구축, §15 체크리스트 검증, 사용자 승인과 기준 커밋 | ✅ 골격 (PR #1) |
| 4 | 모듈별 개발과 단위 테스트, PR·CI·독립 검토 | ✅ A01~A12 구현 (TEST, 검토 대기) |
| 5 | STAGING 실제 외부 연동, E2E·복구 검증으로 **MVP-A 완성** → 로컬 PROD | ⏳ |
| 6 | 하위 기획 B: 독립적인 RAG 연구·개발 | 🟡 1차 구현 (`rag/`: 모델 없이 직접 구현한 8단계 실험실) |
| 7 | RAG 품질 검증 후 A·B 연동 | 🟡 첫 연동 구현: 내 글에 물어보기 (B01, TEST에서 확인). 편집기 연동은 다음 |

---

## 🤖 에이전트 기반 모듈 개발

### 통합 순서 (A12)

개발은 병렬로 할 수 있지만, 통합은 모듈 번호가 아니라 **실제 의존성** 순서로 합니다. A09는 공통 작업 기반(A09-Core)을 앞 단계에서 먼저 만들고, 워크플로 결합(A09-Orchestration)은 연동 모듈 뒤에 합니다(AUD-10). 실제 UI 연동은 A09-Orchestration이 완료된 뒤 최종 확인합니다.

```mermaid
flowchart LR
    S0["A00"] --> S1["A01 · A10 · A04 · A09-Core"] --> S2["A03 · A05"] --> S3["A06"] --> S4["A02 · A07 · A08"] --> S5["A09-Orchestration"] --> S6["A11"] --> S7["A12"]
```

### 브랜치와 PR 흐름

```mermaid
flowchart TD
    B["검증된 A00 기준 커밋"] --> F["feature 브랜치<br/>복잡·위험 작업은 Worktree"]
    F --> T["TEST 및 PR 제출"]
    T --> C["CI + 독립 검토 + 사용자 승인"]
    C --> I["integration/mvp-a"]
    I --> S["STAGING 통합 검증"]
    S --> A["최종 PR 및 사용자 승인"]
    A --> M["main · 같은 검증 산출물로 로컬 PROD"]
```

### 에이전트 작업 규칙

- 작업 전에 [최종 결정 등록부](./docs/decisions/DECISION_REGISTER.md), [A00](./docs/planning/A00_FOUNDATION.md), 그리고 담당 모듈의 상세 기획과 [선행 계약](./docs/contracts/)을 읽습니다.
- [`docs/archive/`](./docs/archive/)의 보관본은 히스토리 확인용이므로 지침으로 쓰지 않습니다.
- **허용:** 담당 모듈 코드 작성·수정, 다른 모듈 코드 읽기, 테스트 환경 실행, 자기 작업 브랜치에 커밋·Push, PR 제출
- **사전 승인:** 공통 파일·다른 모듈 변경, 의존성 추가·변경, 데이터 계약 변경, 프로젝트 구조 변경
- **금지:** 운영 DB·인증 정보 접근, 운영 컨테이너 조작, 운영 배포·복원 실행, 자동 Merge, 보호 브랜치 직접 Push, 자기 PR 승인, Force Push, 테스트 삭제·skip이나 검사 우회로 성공을 꾸미는 일, 다른 모듈의 내부 테이블 쓰기
- 구현 범위, 실제 테스트 결과, 실패, 미해결 항목을 사실대로 보고합니다.

---

## 🌱 최종 지향점

```mermaid
flowchart LR
    L["🔬 AI 기술을 직접<br/>공부하고 구현"] --> K["📝 얻은 지식을<br/>블로그에 축적"] --> N["🚀 축적한 지식으로<br/>새로운 학습·AI 연구"]
    N --> L
```

직접 공부하고 구현하며 얻은 지식을 블로그에 쌓고, 쌓인 지식을 다시 새로운 학습과 AI 연구에 쓰는 **순환 구조**를 만드는 것이 목표입니다.

---

## 📂 저장소 구조

A00 최소 골격으로 `backend/`, `frontend/`, `tests/contract/`, `scripts/`, `compose.yaml`·`compose.test.yaml`, `.github/workflows/`를 만들었습니다. `infra/`, STAGING·PROD Compose, 모듈 폴더는 이후 단계에서 추가합니다.

```
ai-blog-workspace/
├── README.md                    # 지금 보고 있는 문서
├── CHANGELOG.md                 # 버전별 변경 이력
├── PLAN.md                      # 현재 개발 계획 (MVP-A 전체 모듈)
├── Test Report/                 # 빌드 로그 · 독립 검토 보고서
├── backend/                     # Django + DRF (config, shared, apps/accounts, tests)
├── frontend/                    # React + Vite + TS (src/app, src/shared, src/modules)
├── tests/contract/              # OpenAPI · JSON Schema 정적 검사
├── rag/                         # 하위 기획 B: RAG 실험실 · 내 글에 답하는 서비스(aibw_rag/workspace)
├── scripts/                     # check.sh · check_rag.sh · check_stubs.py · make_env_test.py
├── compose.yaml, compose.test.yaml, compose.testdb.yaml
├── .github/workflows/ci.yml     # 필수 검사 정의 (Push 후 동작)
└── docs/
    ├── README.md                # 문서 체계 · 문서별 버전 · 버전 규칙
    ├── PROJECT_OVERVIEW.md      # 프로젝트 개요 (상위)
    ├── PRODUCT.md               # 상위 기획서 v1.1 (검토용 개정안)
    ├── ASK_GUIDE.md             # 내 글에 물어보기 쉬운 안내서
    ├── decisions/
    │   └── DECISION_REGISTER.md # 최종 결정 · 검토 필요 사항
    ├── planning/                # 모듈 상세 기획 A00~A12 · RAG 기획 B00, 연동 기획 B01
    ├── architecture/            # 시스템 아키텍처 · 모듈 의존성
    ├── contracts/               # OpenAPI · JSON Schema · 모듈 계약 · registry 타입
    │   └── schemas/
    ├── testing/                 # 통합 테스트 계획 · 문서 정적 확인
    └── archive/
        └── v1.0/                # 이전 버전 보관 (히스토리 확인용)
```
