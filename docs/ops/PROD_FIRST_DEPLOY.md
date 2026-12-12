# PROD 첫 배포 — 운영자 실행 절차 (0.1.0)

PROD는 **사용자(운영자)만 실행한다.** 에이전트 세션(`AIBW_AGENT=1`)은 PROD 스크립트를 dry-run까지 포함해 거부하도록 만들어져 있다(AUD-12, 2026-12-12 확인: `refused: AIBW_AGENT is set`). 이 문서는 운영자가 그대로 따라 하는 순서다. 원칙과 배경은 `PROD_ISOLATION.md`·`RUNBOOK.md`.

## 0. 이번 결정과 그 의미

- **Docker 엔진: (다) 같은 엔진, 규칙으로만 운영**(2026-12-12 사용자 결정). 개발 쪽(에이전트, TEST·STAGING)과 PROD가 같은 Docker Desktop을 쓰므로 기술적으로는 개발 계정이 PROD 컨테이너·볼륨에 닿을 수 있다. 그래서 릴리스 기록의 `unverified[]`에 `"engine-isolation: (다) rule-only"`를 적고 **"운영 준비 완료"로 표시하지 않는다.**
- 규칙: PROD 명령은 에이전트를 띄우지 않은 터미널에서만 실행한다. 에이전트에게 `aibw-prod` 프로젝트·`C:\aibw-prod` 작업을 맡기지 않는다.

## 1. 사전 조건 (에이전트가 STAGING에서 준비함)

| 항목 | 상태 |
|---|---|
| STAGING 정식 배포(`deploy.sh --env STAGING`)·smoke | 통과(2026-12-12) |
| STAGING 실계정: Google 로그인·Drive | 통과 |
| STAGING 실계정: GitHub 발행(직접 커밋·재발행·철회·삭제 뒤 철회·PR) | 통과 |
| 백업 → 임시 프로젝트 복원 → `verify_restore` | 통과(40초, 2026-12-12) |
| 릴리스 기록 `docs/ops/releases/0.1.0.json`(Git 제외) | 이미지 ID 기록됨, `staging.verified=false` |

STAGING 결과를 확인했으면 운영자가 직접 확인 표시를 한다(이 표시가 없으면 PROD 배포가 exit 3).

```bash
cd /c/Users/<you>/desktop/upload/ai-blog-workspace
python scripts/ops/release_record.py set 0.1.0 staging.verified true
python scripts/ops/release_record.py set 0.1.0 staging.verified_by '"operator"'
python scripts/ops/release_record.py set 0.1.0 unverified '["engine-isolation: (다) rule-only"]'
python scripts/ops/release_record.py get 0.1.0 image_ids     # 아래 3단계에 쓴다
```

## 2. PROD용 외부 서비스 (STAGING과 따로)

| 서비스 | 할 일 |
|---|---|
| Google Cloud | 새 OAuth 클라이언트(웹 애플리케이션) `ai-blog-workspace-prod`. 리디렉션 URI 2개: `http://127.0.0.1:8080/api/v1/auth/oauth/google_login/callback`, `http://127.0.0.1:8080/api/v1/auth/oauth/google_drive/callback`. 동의 화면 게시 상태 "프로덕션"(Google Auth Platform → 대상 → 앱 게시). 테스트 상태로 두면 테스트 사용자로 등록한 계정만 로그인되고("액세스 차단됨 … 403 access_denied") 7일마다 Drive를 다시 연결해야 한다 |
| GitHub | 새 OAuth App `ai-blog-workspace-prod`. Homepage `http://127.0.0.1:8080`, callback `http://127.0.0.1:8080/api/v1/auth/oauth/github/callback`. 발행 대상은 실제 블로그 저장소 |

## 3. PROD 폴더 (저장소 밖)

```
C:\aibw-prod\
  prod.env                       ← docs/ops/prod.env.example 복사 후 채움
  secrets\
    django_secret_key            ← 무작위 50자 이상
    postgres_password            ← 무작위
    token_enc_keys               ← Fernet 키 (python -c "from cryptography.fernet import Fernet;print(Fernet.generate_key().decode())")
    google_client_secret         ← 2단계 PROD 클라이언트
    github_client_secret         ← 2단계 PROD App
    backup_age_recipient.txt     ← age-keygen -y <PROD 개인 키>
```

- `prod.env`의 `AIBW_BACKEND_IMAGE`·`AIBW_FRONTEND_IMAGE`에 1단계 `image_ids` 값을 그대로 넣는다(PROD는 빌드하지 않고 STAGING에서 확인한 이미지만 쓴다).
- `AIBW_GOOGLE_CLIENT_ID`·`AIBW_GITHUB_CLIENT_ID`에 2단계 ID.
- **PROD 백업 개인 키**는 `age-keygen -o`로 만든 뒤 PC 밖(USB·비밀번호 관리자 등)에 보관하고 `C:\aibw-prod`에는 두지 않는다. 백업 폴더도 PROD 디스크와 다른 매체가 원칙이다.
- STAGING 비밀을 복사해 쓰지 않는다(특히 `token_enc_keys`).

## 4. 계획 확인 (dry-run)

에이전트를 띄우지 않은 **새 Git Bash**에서:

```bash
unset AIBW_AGENT
export AIBW_PROD_ENV_FILE=C:/aibw-prod/prod.env
cd /c/Users/<you>/desktop/upload/ai-blog-workspace
git checkout 0.1.0            # HEAD가 버전 태그여야 한다, 작업 트리 깨끗해야 한다
scripts/ops/deploy.sh --env PROD --version 0.1.0 --backup-dest D:/aibw-backups --i-am-the-operator
# 화면에 "PROD deploy"를 그대로 입력하라고 나온다 → 입력
```

출력에서 확인할 것: `environment : PROD`, `project : aibw-prod`, `mode : DRY-RUN`, `images :` 줄이 1단계 `image_ids` 두 값과 같은지, 단계 목록(backup → migration_plan → … → release_record). 오류(exit 3)면 메시지대로 고친다(흔한 것: env 파일 경로, `staging.verified`, 이미지 ID 불일치, 작업 트리).

## 5. 실행

```bash
scripts/ops/deploy.sh --env PROD --version 0.1.0 --backup-dest D:/aibw-backups --i-am-the-operator --execute
# "PROD deploy" 입력
```

첫 배포는 빈 DB라 백업 단계가 실패할 수 있다(`project aibw-prod is not running`). 그때는 먼저 DB와 서버만 띄운 뒤 다시 실행한다:

```bash
docker compose -p aibw-prod -f compose.yaml -f compose.prod.yaml --env-file C:/aibw-prod/prod.env up -d db backend
docker compose -p aibw-prod -f compose.yaml -f compose.prod.yaml --env-file C:/aibw-prod/prod.env exec backend python manage.py migrate
```

## 6. 배포 뒤

1. 관리자 계정: `docker compose -p aibw-prod … exec backend python manage.py create_admin --email <이메일>`(비밀번호는 입력창에).
2. `scripts/ops/verify_local_only.sh --env PROD` — 8080이 이 PC에서만 열리는지.
3. 브라우저 `http://127.0.0.1:8080`: 로그인 → 설정 > 외부 연결에서 Google 계정·Drive·GitHub 연결 → 발행 설정에서 실제 블로그 저장소 지정.
4. 백업 한 번: `scripts/ops/backup.sh --env PROD --dest D:/aibw-backups --i-am-the-operator --execute`.
5. 결과를 `RELEASE_CHECKLIST.md` 항목에 적는다.

## 7. 되돌리기

- 배포 중 실패: 스크립트가 직전 버전으로 되돌리거나(되돌릴 수 있는 migration) 서비스를 멈추고 복원 방법을 출력한다.
- 배포 뒤 문제: `scripts/ops/rollback.sh --env PROD --to <이전 버전> --i-am-the-operator --execute`. 첫 배포(이전 버전 없음)는 `docker compose -p aibw-prod … down`으로 내리면 된다(볼륨은 남는다).
