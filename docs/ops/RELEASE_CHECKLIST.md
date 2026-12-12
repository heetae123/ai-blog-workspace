# 릴리스 점검표 (MODULE_CONTRACTS 21.10)

각 항목에 결과·근거(보고서 경로)를 적고, 못 한 것은 "미검증"으로 남긴다. 기록은 `docs/ops/releases/<version>.json`(비밀·경로 금지).

- [ ] `scripts/check.sh --audit` 통과
- [ ] 커버리지 판정(`scripts/check_coverage.py --enforce`) 통과 — 현재 CI는 보고만 한다(기준선 측정 전)
- [ ] `scripts/check_stubs.py --mode staging` 통과
- [ ] E2E(TEST) 통과 — A12 E2E 작업에서 추가(이 점검표 작성 시점에는 없음)
- [ ] STAGING 배포(`deploy.sh --env STAGING`)와 `smoke.sh`
- [ ] STAGING 실계정 시험(INT-06·07·20) 결과 또는 "미검증"
- [ ] `verify_local_only.sh` 통과(TEST·STAGING·PROD)
- [ ] 백업 → 복원 시험 통과(`restore.sh`, `restore-test.json` 기록됨)
- [ ] 되돌리기 시험(`rollback.sh`)
- [ ] 의존성 취약점 high 이상 없음(`pip-audit`, `npm audit --audit-level=high`)
- [ ] 독립 검증 세션의 검토 보고
- [ ] 릴리스 기록 작성(`image_ids`, `migrations.reversible`, `unverified[]`)
- [ ] (PROD) `verify_isolation.sh` 통과, 엔진 분리 결정 기록, 키 보관 확인
- [ ] (PROD) 사용자 승인과 직접 실행
