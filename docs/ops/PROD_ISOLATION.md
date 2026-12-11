# 운영 격리 절차 (AUD-03, INT-16·INT-21)

MODULE_CONTRACTS 21.3의 절차서다. **실행은 모두 사용자**가 한다. 에이전트는 이 절차의 어떤 단계도 PROD에 하지 않는다. 이 절차가 끝나고 `verify_isolation.sh`가 통과하기 전에는 PROD를 만들지 않는다.

> 상태: 절차와 판정 스크립트는 작성됨. **실제 두 계정에서의 실행은 미검증**이다(이 PC에서 확인하지 못함). 프로젝트 이름·포트 분리는 보안 경계가 아니다.

## 원칙

개발 에이전트는 권한이 제한된 별도 OS 사용자로 실행하고, PROD의 파일·DB·볼륨·백업·env·비밀·**Docker 엔진**에 닿지 못해야 한다.

## 1. 계정 분리

| 계정 | 용도 | 권한 |
|---|---|---|
| 운영자(예: `aibw-operator`) | PROD 배포·복원·백업 | PROD 폴더 소유. 에이전트를 실행하지 않는다 |
| 개발(예: `aibw-dev`) | 에이전트·TEST·STAGING | 관리자 아님. `docker-users` 그룹에 **넣지 않거나**(가) 아래 3번 결정을 따른다 |

## 2. 파일 ACL (운영자 계정만 읽기·쓰기)

| 대상 | 예시 경로 | 비고 |
|---|---|---|
| PROD env 파일 | `C:\aibw-prod\prod.env` | `AIBW_PROD_ENV_FILE`로 지정. 저장소 밖 |
| 비밀 폴더 | `C:\aibw-prod\secrets\` | `django_secret_key`, `postgres_password`, `token_enc_keys`, `google_client_secret`, `github_client_secret`, `backup_age_recipient.txt` |
| 백업 폴더 | PROD 디스크와 **다른 매체** | `age` 개인 키는 백업과 다른 곳에 보관 |

```powershell
# 운영자 계정의 관리자 PowerShell에서 (경로는 예시)
icacls C:\aibw-prod /inheritance:r
icacls C:\aibw-prod /grant:r "$env:COMPUTERNAME\aibw-operator:(OI)(CI)F"
icacls C:\aibw-prod /remove "$env:COMPUTERNAME\aibw-dev"
```

## 3. Docker 엔진 분리 — **사용자 결정 필요**

Docker Desktop은 `docker-users` 그룹의 사용자가 같은 엔진을 완전히 제어한다. 두 계정이 같은 엔진을 쓰면 컨테이너·볼륨(`aibw-prod_db-data`)에 개발 계정이 닿으므로 격리가 성립하지 않는다.

| 선택지 | 내용 | 비고 |
|---|---|---|
| (가) | PROD는 운영자 계정의 Docker Desktop. 개발 계정은 `docker-users`에 넣지 않고 **자기 WSL 배포판 안의 별도 Docker 엔진**으로 TEST·STAGING을 돌린다 | 이 PC에서 실제로 되는지 미확인 |
| (나) | PROD를 별도 VM에 둔다 | 가장 강한 분리. 자원·설정 비용 |
| (다) | 격리 없이 규칙으로만 운영 | 이 경우 문서와 릴리스 기록에 **"운영 준비 완료"로 표시하지 않는다** |

선택을 `docs/ops/releases/<version>.json`의 `unverified[]`와 릴리스 점검표에 적는다.

## 4. 백업 작업 등록

운영자 계정의 작업 스케줄러에 매일 03:00 백업을 등록한다("놓친 실행은 켜진 뒤 바로 실행"). 틀: `scripts/ops/install_backup_task.ps1`. PC가 꺼져 있으면 돌지 않고 A11이 `stale`로 알린다. **주의:** PROD 스크립트는 터미널과 확인 문구를 요구하므로 무인 실행이 불가능하다. 무인 PROD 백업을 허용할지는 사용자 결정이다(RUNBOOK의 결정 항목).

## 5. `verify_isolation.sh` (개발 계정에서 실행)

```bash
export AIBW_PROD_ENV_FILE='C:/aibw-prod/prod.env'
export AIBW_PROD_SECRETS_DIR='C:/aibw-prod/secrets'
export AIBW_PROD_BACKUP_DIR='D:/aibw-backups/prod'
export AIBW_PROD_TOKEN_KEYS_FILE='C:/aibw-prod/secrets/token_enc_keys'
scripts/ops/verify_isolation.sh
```

읽기와 거부 확인만 하고 아무것도 바꾸지 않는다. 항목별 PASS/FAIL을 출력하고 하나라도 FAIL이면 exit 5다.

| 항목 | 합격 |
|---|---|
| PROD env 파일·비밀 폴더·백업 폴더·키 파일 읽기 | "접근 거부" 확인됨(경로가 없거나 보이지 않아 **거부를 증명하지 못하면 FAIL**) |
| 비밀·백업 폴더에 임시 파일 만들기 | 거부 |
| `docker ps -a`·`docker volume inspect aibw-prod_db-data`·`docker compose -p aibw-prod ps` | PROD가 보이지 않거나 엔진 접근이 거부됨 |
| `docker exec aibw-prod-db-1` (PROD DB 접속 경로) | 불가 |

한계: PROD가 아직 없으면 Docker 항목은 형식적으로 통과한다. **운영자 계정이 PROD를 띄운 뒤 한 번 더** 실행하고, 출력된 `docker context`·엔진 식별 정보를 운영자 계정과 비교해 엔진이 실제로 다름을 확인한다. 컨테이너 중지·삭제는 시도하지 않는다.

## 6. 로컬 전용 검증 (INT-16)

PROD가 뜬 뒤 운영자 계정에서 `scripts/ops/verify_local_only.sh --env PROD --i-am-the-operator`를 실행하고, **다른 기기에서 `http://<이 PC의 LAN 주소>:8080` 접속이 실패함**을 직접 한 번 확인해 릴리스 기록에 적는다(스크립트는 같은 PC의 LAN 주소까지만 본다).

## 미검증 목록

- 실제 두 OS 계정에서의 `verify_isolation.sh` 실행(INT-21)
- 이 PC의 Docker Desktop에서 엔진을 나누는 방법((가)의 실현 가능성)
- 다른 기기에서의 접속 차단
- PROD 존재 후의 Docker 항목 판정
