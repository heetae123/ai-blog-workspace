# AI Blog Workspace — E2E (Playwright)

MODULE_CONTRACTS 21.8 / 21.9. Runs against the Docker TEST stack (`aibw-test`, `AIBW_EXTERNAL_MODE=fake`).
Nothing here touches STAGING, PROD, or real Google/GitHub accounts.

## Run

```bash
# 1. TEST stack (from the repo root; creates a git-ignored .env.test with random secrets)
python scripts/make_env_test.py
docker compose -p aibw-test --env-file .env.test -f compose.yaml -f compose.test.yaml up -d --build --wait

# 2. tests
cd tests/e2e
npm ci
npx playwright install chromium          # CI. Locally: PW_CHANNEL=chrome uses the installed Chrome
PW_CHANNEL=chrome npx playwright test    # both projects: desktop 1280x800, mobile 390x844
```

Environment: `E2E_BASE_URL` (default `http://127.0.0.1:18580`), `E2E_COMPOSE_PROJECT` (default `aibw-test`;
set both to use a second TEST stack), `PW_CHANNEL`, `DOCKER_BIN`
(default: Docker Desktop's `docker.exe` on Windows, `docker` elsewhere), `E2E_SLOW_EXPIRY=1`
(also waits 10 min to prove the delete token expires).

## What it does

* `global-setup.ts` creates per-run accounts with `manage.py create_admin --allow-additional` (password on
  stdin, random per run, kept only in process env); one is an ADMIN, the rest are created with `--role USER`.
  Every account carries a `@example.invalid` address. Accounts are per project so desktop and mobile do not collide.
* State is created only through the UI or the HTTP API. The one fixture exception is the fake GitHub
  repository (`seedFakeRepo`): the app never creates repositories, so the TEST-only `manage.py fake_github_seed`
  (refuses unless `APP_ENV=TEST` and fake externals) writes one into the fake's own file store (no database writes).
* `journey.spec.ts` — login, new post, autosave, image upload, fake Drive connect and sync, fake GitHub connect
  and settings, publish preview and approval, relation, trash, permanent delete (typed confirmation, publication
  record kept), withdrawal. It waits for the real sync scheduler (about 60 s after the last edit).
* `negative.spec.ts` — foreign post/job/notification 404, USER on `/admin/*`, delete token misuse, idempotency
  replay, deactivated account.
* `faults.spec.ts` — `fake_drive_fault` / `fake_github_fault` injection and the Korean messages and recovery UI.
* `ask.spec.ts` — a question on the home page, the answer with its posts, the five screens of how it was found and back; edits and the
  trash reach the next answer; posts and answers of others stay closed; writing goes on while the `rag` service
  is stopped. Passes with Ollama (the AI answers) and without it (a sentence is quoted), as in CI.
* `visual.spec.ts` — every main screen at both viewports: overflow, per-syllable Korean wrapping, touch targets
  (mobile), raw enum codes; full-page screenshots in `Test Report/screenshots/e2e/<project>/`.
* `csp.spec.ts` — Mermaid and KaTeX render in the editor preview under the nginx CSP.

Failures keep `test-results/` (trace, screenshot) and `playwright-report/`; both are git-ignored.
App defects are never papered over: a failing assertion or an `E2E-D<n>` annotation names the defect.
