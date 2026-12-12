# 운영 절차서 (배포·백업·복원·되돌리기)

근거: MODULE_CONTRACTS 21절. 스크립트는 Git Bash에서 실행하며 `scripts/ops/`에 있다. 모든 스크립트는 `--env TEST|STAGING|PROD`가 필수이고, 기본은 **dry-run**(계획만 출력)이다. 실제 실행은 `--execute`를 붙인다.

## 0. 규칙

- 에이전트 세션은 `AIBW_AGENT=1`을 설정해 둔다. 이 값이 있으면 모든 스크립트가 PROD를 exit 3으로 거부한다(PROD 백업 파일을 TEST·STAGING에 복원하는 것도 거부).
- PROD는 `--i-am-the-operator` + 대화형 터미널 + 화면의 확인 문구(`PROD <작업>`)를 모두 만족해야 한다. PROD env 파일은 `AIBW_PROD_ENV_FILE`로 지정한다(저장소 밖).
- STAGING·PROD는 비밀을 파일(`AIBW_SECRETS_DIR`의 5개 파일)로만 받는다. env 파일이나 셸 환경에 평문 비밀 값이 있으면 exit 3이다.
- 종료 코드: 0 성공, 2 사용법, 3 사전 확인 거부, 4 단계 실패, 5 검증 실패. 단계마다 한 줄 JSON이 출력되며 비밀 값은 나오지 않는다.
- `docker volume rm`·`docker system prune`·`down -v`는 쓰지 않는다. 이전 버전 이미지는 최근 3개를 지우지 않는다.

## 1. 환경 준비

1. TEST: `python scripts/make_env_test.py` → `.env.test`.
2. STAGING: `.env.staging.example`을 `.env.staging`으로 복사해 채우고, `AIBW_SECRETS_DIR` 폴더에 5개 비밀 파일(`django_secret_key`, `postgres_password`, `token_enc_keys`, `google_client_secret`, `github_client_secret`)을 만든다. 실계정이 없으면 client secret 파일에 자리표시 값을 넣되 `AIBW_EXTERNAL_MODE=real`의 외부 기능은 "미검증"이다.
3. PROD: `docs/ops/prod.env.example`을 저장소 밖 운영자 폴더로 복사한다. [PROD_ISOLATION.md](PROD_ISOLATION.md)를 먼저 끝낸다.

## 2. 배포 (`deploy.sh`)

```bash
scripts/ops/deploy.sh --env STAGING --version 0.1.0              # 계획만 (사전 확인 포함)
scripts/ops/deploy.sh --env STAGING --version 0.1.0 --execute
```

순서: 사전 확인(작업 트리 깨끗함, HEAD가 `<version>` 태그, `check_stubs --mode staging`, 릴리스 기록) → 백업 → 이미지 build·태그 `aibw-backend:<version>`/`aibw-frontend:<version>`(STAGING) → `migrate --plan` 출력 → worker·scheduler·backend·frontend 정지 → `migrate` → `up -d` → `/api/v1/health`(environment·version 일치)·`manage.py check_runtime`(45초 안의 worker·sync_scheduler·asset_scheduler heartbeat) → `smoke.sh` → 릴리스 기록 갱신.

- STAGING은 이미지 ID를 `docs/ops/releases/<version>.json`에 적는다(`release_record.py staging-build`). 같은 버전을 다시 배포하면 커밋을 새로 적고, 이미지 ID가 바뀌었으면 `staging.verified`를 지운다: 확인 표시는 그 이미지에 대해서만 유효하므로 다시 확인해야 PROD 배포가 된다. 릴리스 기록은 `scripts/ops/release_record.py init <version> --commit <sha>`로 만들 수도 있다.
- 되돌릴 수 없는 migration(삭제·형 변환)이면 릴리스 작성자가 기록의 `migrations.reversible`을 `false`로 적고, 배포 때 확인 문구(`IRREVERSIBLE <version>`)를 한 번 더 받는다(TEST·STAGING은 `--confirm`으로 줄 수 있음).
- 실패하면 migration이 없었거나 `reversible=true`일 때 직전 버전으로 자동 되돌린다(`rollback.sh`). `reversible=false`면 서비스를 멈춘 채 exit 4로 끝나고 백업 복원 절차를 안내한다.
- **PROD**: 기록의 `staging.verified == true`여야 하고, PROD env의 `AIBW_BACKEND_IMAGE`/`AIBW_FRONTEND_IMAGE`가 기록의 ID와 같고 로컬에 있어야 한다(아니면 exit 3). PROD는 build하지 않는다. 승인과 실행은 사용자가 한다.

## 3. 백업 (`backup.sh`)

```bash
scripts/ops/backup.sh --env TEST --allow-plaintext --execute
scripts/ops/backup.sh --env STAGING --dest D:/aibw-backups --label "usb-1" --execute
```

DB(`pg_dump` custom) → 자료(`/data` tar) 순서로 뜨고, STAGING·PROD는 `age` 공개 키(`AIBW_BACKUP_AGE_RECIPIENT_FILE`)로 암호화한다(키가 없으면 exit 3; `--allow-plaintext`는 TEST 전용). 결과는 `<dest>/<env>/<backup_id>/{db.dump[.age], data.tar[.age], manifest.json, SHA256SUMS}`이고 `manage.py record_backup`으로 A11에 기록된다. 실패해도 `state=FAILED` manifest를 남긴다. 보관: SUCCESS 일간 7 + 주간 4, 최근 SUCCESS는 항상 유지, FAILED는 7일 뒤 삭제(그 환경 폴더 밖은 건드리지 않음).

백업에 **들어가지 않는 것**: 토큰 암호화 키, env·비밀 파일, `age` 개인 키. 운영자가 DB 백업과 다른 매체에 따로 보관한다(키를 잃으면 외부 연결만 다시 하면 된다).

행 수는 백업 시점과 dump 시점이 달라 활동 중인 테이블(`jobs_*`, `adminops_*`, 세션 등)은 복원 검증에서 참고만 하고 비교하지 않는다. 자산·글 같은 사용자 자료 테이블은 정확히 비교한다. 조용한 시간대의 백업을 권한다.

## 4. 복원 (`restore.sh`)

```bash
scripts/ops/restore.sh --env STAGING --from D:/aibw-backups/prod/<backup_id> --age-identity <개인키 파일>   # 계획만
scripts/ops/restore.sh --env TEST --from <dir> --execute --confirm "WIPE TEST DATA"
```

검사(SHA256SUMS, `format_version==1`, `state==SUCCESS`, 대상 이미지보다 **새** 스키마의 백업은 거부) → 대상 환경의 직전 백업이 1시간 안에 있는지(없으면 먼저 `backup.sh`; 빈 임시 프로젝트는 `--target-is-empty`) → 확인 문구(`WIPE <ENV> DATA`) → 서비스 정지 → 복호화 → DB 교체(`pg_restore --no-owner --exit-on-error`) → `/data` 교체 → `migrate` → **다른 환경의 백업이면 `quarantine_connections`로 외부 자격 증명 삭제** → 서비스 시작 → `manage.py verify_restore` → `restore-test.json` 기록(다음 백업 때 A11에 기록됨). 검증 실패는 exit 5다.

월 1회 복원 시험은 STAGING(또는 임시 프로젝트 `AIBW_PROJECT=aibw-restore`)에서 한다. 복구 시간 목표 2시간은 **실측 전**이다. PROD 복원은 사용자가 결정하고 실행한다.

## 5. 되돌리기 (`rollback.sh`)

```bash
scripts/ops/rollback.sh --env STAGING --to 0.0.9 --execute
scripts/ops/rollback.sh --env PROD --to 0.0.9 --restore-backup <backup_id> --backup-dest D:/aibw-backups --execute --i-am-the-operator
```

그 버전의 이미지가 로컬에 있어야 한다. 현재 버전의 migration이 `reversible=false`이면 이미지만 되돌릴 수 없어 거부하며, `--restore-backup`(데이터가 그 시점으로 돌아간다는 확인 문구 `ROLLBACK DATA TO <backup_id>`)을 줘야 한다.

## 6. 점검

- `scripts/ops/verify_local_only.sh --env TEST|STAGING` — 0.0.0.0·`::`·LAN 주소로 열리지 않았는지, Host 헤더, 환경 이름. 출력은 항목별 JSON이고 하나라도 FAIL이면 exit 5.
- `scripts/ops/smoke.sh --env <ENV> --execute` — 읽기 전용(health, csrf, 비로그인 `/auth/me`=401). 쓰기 여정은 E2E 몫이다.
- `scripts/ops/verify_isolation.sh` — 개발 계정에서(PROD_ISOLATION.md).
- 새 환경 시작 때 compose 파일 검증: `docker compose --env-file <env> -f compose.yaml -f compose.<env>.yaml config -q`.

## 7. 사용자 결정 필요

1. 백업 매체와 암호화 도구(`age` 제안), 백업 실행 주체(Windows 작업 스케줄러 제안).
2. **무인 PROD 백업**: 21.5는 운영자 계정의 작업 스케줄러가 매일 백업한다고 하지만, 21.4의 PROD 보호(터미널·확인 문구)는 무인 실행을 막는다. 무인 경로를 어떻게 허용할지(예: 백업만 별도 보호 조건) 결정이 필요하다. 그 전까지 `install_backup_task.ps1`은 STAGING용 틀이다.
3. Drive 원본의 별도 복사본 여부(스크립트는 만들지 않는다).
4. 운영 격리의 Docker 엔진 분리 방법 (가)(나)(다) — PROD_ISOLATION.md 3절.
5. STAGING 시험 계정·폴더·저장소.
6. 커버리지 판정을 CI에서 강제(`--enforce`)할 시점(기준선 측정 뒤)과 프런트 90% 대상 파일 목록 확정.

## 8. 미검증 (스크립트와 단위 시험은 있으나 실제 실행 못 함)

- PROD 경로 전체(터미널·확인 문구 포함), 실제 두 OS 계정의 격리, 다른 기기 접속 차단
- 복구 시간·시점 목표 실측(복원 1회 40초는 빈 데이터 기준), 절전 복귀 뒤 동작

2026-12-12 STAGING에서 실제로 확인한 것(`Test Report/build-log-mvp-a.md`): Google·Drive·GitHub 실계정, `deploy.sh` 정식 배포, `age` 암호화 백업 → 임시 프로젝트 복원 → `verify_restore` PASSED. PROD는 운영자 절차 `PROD_FIRST_DEPLOY.md`.
- GitHub 저장소 병합 보호(AUD-04)
