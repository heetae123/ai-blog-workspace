# 시스템 아키텍처 — MVP-A 로컬 전용

## 실행 구조
```mermaid
flowchart TD
  U[개인 PC 브라우저 localhost] --> W[웹 정적 파일 + reverse proxy /api]
  W --> D[Django DRF modular monolith]
  D --> P[(PostgreSQL)]
  K[Django worker] --> P
  K --> V[내구성 임시 파일 볼륨]
  D --> V
  K --> G[Google Drive HTTPS outbound]
  K --> H[GitHub HTTPS outbound]
  D --> O[Google OIDC / 연결 인증]
  D --> N[공통 TypeScript 변환기 - Node 실행]
  K --> N
  U -.같은 변환기 번들.-> N
  D -.내 글에 물어볼 때만.-> R[rag 서비스 A13 - 메모리에만]
  R --> L[Ollama - 이 PC의 AI]
```
웹 포트만 127.0.0.1에 바인딩. API/DB/worker 내부 네트워크 전용. 변환은 A04의 공통 TypeScript 변환기 하나를 브라우저와 서버가 함께 쓴다(AUD-02). 서버 측 Node 호출 방식(실행 프로세스 또는 내부 서비스)은 기술 검증 후 선택하며 별도 상시 서버를 확정하지 않는다. RAG 프로젝트 B는 같은 저장소의 `rag/`에 있는 별도 실행 환경이며(2026-12-24 B-01) A에 필수 의존성 없음. `내 글에 물어보기`(A13, 2026-12-26 B-10)만 `rag` 서비스를 HTTP로 부르고, 이 서비스가 꺼져도 다른 기능은 그대로다. `rag`는 외부로 나가지 않고 DB·볼륨·비밀에 접근하지 않는다. 이 구조는 제안이며 실제 환경 구성 전 검증한다.

## 저장 경계
| 데이터 | 소유 모듈 | 저장 위치 |
|---|---|---|
| 게시글 식별자·분류·검색용 파생 텍스트·미동기화 본문 | A03 | PostgreSQL |
| 게시글별 마지막 Drive 검증 본문 읽기 캐시(AUD-09) | A03 | 별도 DB 테이블 또는 보호된 파일(후속 설계). Drive 원본의 대체 권위 아님 |
| 원본(같은 파일 갱신)·중요/발행 버전·파일 매핑(AUD-08) | A05 | Drive 및 PostgreSQL 매핑 |
| 업로드 내구성 staging 및 자료 관리 | A06 | 보호된 로컬 볼륨, Drive, PostgreSQL |
| 발행 대상·commit/PR·버전 | A07 | PostgreSQL 및 GitHub 파생 파일 |
| 관계 | A08 | PostgreSQL |
| 작업·시도·체크포인트 | A09 | PostgreSQL |
| 계정·환경 설정·외부 인증 | A10 | PostgreSQL, 별도 보호 암호화 키 |
| 로그·감사/백업 상태 | A11 | 제한된 로그 저장 및 PostgreSQL |
| 물어본 대화와 답 | A13 | PostgreSQL(찾으려고 읽은 글은 `rag`의 메모리에만) |
| 기기별 UI 상태 | A01 | LocalStorage(계정·환경 구분) |

## 저장 시퀀스
```mermaid
sequenceDiagram
 participant E as A02
 participant P as A03
 participant J as A09
 participant D as A05
 E->>P: draft(base_revision,doc,key)
 P-->>E: persisted revision/hash
 E->>J: sync fixed revision
 J->>P: read snapshot
 J->>D: upload or reconcile
 D-->>J: verified external ref + hash
 J->>P: cleanup exact verified revision only + replace read cache
 P-->>J: transaction committed
 J-->>E: SUCCESS
```
읽기 순서: 미동기화 본문 → 유효한 읽기 캐시(재확인 여부 표시) → Drive 원본(AUD-09). 외부 확인과 DB 트랜잭션은 하나의 원자 연산이 아님. 외부 처리 후 DB 반영 전 장애는 reconcile로 복구한다. GitHub 발행은 사용자 승인된 revision을 별도로 고정하고 A04/A06 준비 후 A07 호출, PR_OPEN과 PUBLISHED 구분. API는 계약 기반이며 다른 모듈 내부 테이블 쓰기 금지.

## 로컬 환경 분리
TEST·STAGING·PROD 각각 DB/계정/볼륨/프로젝트/외부 목적지/secret 분리. 개발 에이전트는 권한이 제한된 별도 OS 사용자로 실행하고 PROD 파일·DB·볼륨·백업·환경 변수·외부 인증 정보·운영 Docker 엔진 접근을 차단한다(AUD-03). Compose 이름·포트·context 분리는 실수 방지 수단이지 보안 경계가 아니다. 운영 PC 종료 시 작업 멈춤; 다음 실행 시 안전 재개. Docker daemon 접근 권한 분리, 운영 비밀을 에이전트/CI에 제공하지 않음. 백업은 별도 매체 위치 확정 및 실제 복원 시험 필요. 로컬만 사용하므로 모바일 반응형은 PC의 브라우저 크기/에뮬레이션으로 검증하고 외부 기기 접속을 허용하지 않는다.
