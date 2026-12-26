# PLAN — 하위 기획 B: RAG 실험실 1차 (feat/rag-lab)

- 작성일: 2026-12-24 (KST)
- 요청 (2026-12-24): "이제 이 프로젝트의 rag방향을 구현해야돼. 이에 대해 만들어보자"
- 기준: `origin/main` (`cab3914`). 기획 SSOT는 `docs/PRODUCT.md` 2.2, `docs/PROJECT_OVERVIEW.md` 4.2, 그리고 이번에 쓴 `docs/planning/B00_RAG_LAB.md`.
- 진행 기록: [`build-log-2026-12-24.md`](./build-log-2026-12-24.md), 검토: [`2026-12-24-review.md`](./2026-12-24-review.md)
- MVP-A 계획(`../PLAN.md`)은 그대로 둔다. 이 계획은 B만 다룬다.

## 1. 사용자 결정 (착수 전 확인)

| 질문 | 답 |
|---|---|
| 어디에 만드나 | 이 저장소 안 (`rag/`). 문서의 "별도 저장소"를 바꾸는 결정 |
| 1차 범위 | 8단계 전체를 한 번에 |
| 모델 | 직접 구현 먼저 (모델 없이). 신경망·LLM은 인터페이스만 |
| 기록 저장 | 파일 + SQLite로 시작 |

## 2. 목표와 범위

`rag/`에 Python 패키지 `aibw_rag`를 만든다. 파싱 → 청킹 → 임베딩 → 색인 → 검색 → 리랭킹 → 생성 → 평가를 NumPy로 직접 구현하고, 단계별 실행·재사용·실패 기록·비교가 되는 실험 틀과 명령줄·FastAPI를 붙인다. `backend/`·`frontend/`는 건드리지 않는다.

제외: A 연동, 실제 Ollama 검증, 형태소 분석기, 벡터 DB, 지식 그래프 결합, 파인튜닝. (실험실 화면은 처음에는 제외였으나 아래 5절에서 추가했다.)

## 3. 단계와 파일

| 순서 | 내용 | 파일 |
|:---:|---|---|
| 1 | 뼈대: 해시·산출물 저장·실행 기록·단계 실행기·자료 형식·토크나이저·희소 행렬·설정 | `rag/aibw_rag/core/*` |
| 2 | 단계 구현 (병렬, 단계별 파일과 시험) | `rag/aibw_rag/stages/{parse,chunk,embed,index,retrieve,rerank,generate,evaluate}.py`, `rag/tests/test_<단계>.py` |
| 3 | 예제 자료·평가 질문·실험 설정 | `rag/examples/{corpus,eval,experiments}` |
| 4 | 연결: 파이프라인, 질문 세션, 명령줄, HTTP API | `rag/aibw_rag/{pipeline,cli,api}.py`, `rag/tests/test_{pipeline,cli,api}.py` |
| 5 | 독립 검토(수식·단계·평가 재계산) → 수정 | `Test Report/2026-12-24-review.md` |
| 6 | 문서·CI | `docs/planning/B00_RAG_LAB.md`, 상위 문서의 저장 위치 표현, `CHANGELOG.md`, `.github/workflows/ci.yml`, `scripts/check_rag.sh`, `rag/README.md` |

## 4. 검증 항목

| ID | 항목 | 방법 |
|---|---|---|
| TS-01 | ruff check, ruff format --check | `scripts/check_rag.sh` |
| TS-02 | mypy (패키지 전체, 엄격한 함수 타입) | 같음 |
| TS-03 | pytest 전체 | 같음 |
| TS-04 | 실제 8단계 실행: 예제 실험 9개를 빈 데이터 폴더에서 처음부터 | 같음 (값을 끼워 넣지 않고 실제 단계 실행) |
| TS-05 | 재사용: 같은 실험 재실행은 전 단계 `reused`, 설정·자료·질문 변경은 해당 단계부터만 재계산 | `test_pipeline.py` |
| TS-06 | 실패: 평가 실패 시 기록이 남고 반쪽 산출물이 없으며 고친 뒤 그 단계만 다시 실행 | `test_pipeline.py`, `test_cli.py`, `test_api.py` |
| TS-07 | 수식: TF-IDF·BM25·LSA·코사인·IVF·RRF·MMR·nDCG 등을 손 계산·전수 계산과 비교 | 단계별 시험 + 독립 검토자의 재계산 |
| TS-08 | 음성 케이스: 다른 사이트 요청 거부, 경로 벗어나기, 잘못된 설정·평가 자료, 색인 없는 질문, 자료 변경 뒤 낡은 색인 | `test_api.py`, `test_cli.py`, `test_pipeline.py` |
| TS-09 | A와 독립: 패키지가 backend·Django를 import하지 않음, 기존 A 검사에 영향 없음 | `test_core.py`, `git status`로 A 파일 변경 없음 확인 |
| TS-10 | 의존성 취약점 | `pip-audit` |
| TS-11 | Ollama 어댑터 실제 서버 검증 | **이번에 하지 않음** (서버 없음). 가짜 서버 형식 시험만 |

## 5. 추가 — 실험실 화면 (같은 날 사용자 요청)

- 요청 (2026-12-24): "사용자 ui 흐름도 정확해야 해. ui가 복잡하거나 난잡하게 설정하게 되어 있다면 폐기해야 돼. 무조건 쉽게 이용할 수 있도록 만들어야만 해"
- 그때의 상태: 화면이 없고 설정 파일(TOML)과 명령어로만 쓸 수 있었다 → 이 방식은 사용자 동선으로 쓰지 않기로 했다.
- 사용자 결정: 화면은 **실험실 자체 화면**(B-05), 정하는 범위는 **설정 없이 3단계**(B-06). 명세는 `docs/planning/B00_RAG_LAB.md` 3.6절.

| 순서 | 내용 | 파일 |
|:---:|---|---|
| 7 | 화면 명세(UX 목표, 상태 목록, API 계약, 거절 목록) | `docs/planning/B00_RAG_LAB.md` 3.6 |
| 8 | 화면용 API와 실행 파일 | `rag/aibw_rag/studio.py`, `rag/tests/test_studio.py`, `rag/start-lab.bat`, `rag/start-lab.sh`, `rag/aibw_rag/cli.py`(화면 열기) |
| 9 | 화면 | `rag/aibw_rag/web/{index.html,app.js,style.css}` |
| 10 | 실제 서버 + 브라우저로 동선 확인, 독립 검토 | 빌드 기록, 검토 보고서 |

| ID | 항목 | 방법 |
|---|---|---|
| TS-12 | 화면 동선: 예제 자료와 내 자료 각각 첫 결과까지 3단계, 값 끼워 넣기 없이 실제 단계로 | `test_studio.py` + 실제 서버를 브라우저로 구동 |
| TS-13 | 화면에서 막아야 하는 것: 폴더 밖 쓰기·지우기, 허용하지 않은 형식·크기·개수, UTF-8 아닌 글, 가짜 PDF, 준비 중 두 번째 준비, 준비 전 질문, 다른 사이트 요청, 예제 자료 변경 | `test_studio.py` |
| TS-14 | 화면 모양: 1280px·390px에서 가로 넘침 없음, 누르는 곳 44px 이상, 콘솔 오류 없음, 외부 자원 없음, 영어 내부 값 없음 | 브라우저 자동 측정 + 캡처를 눈으로 확인 |

