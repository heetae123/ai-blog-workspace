# 문서 패키지 정적 확인 결과

- 모듈 문서 13개 확인(A00~A12).
- JSON Schema 50개 Draft 2020-12 메타 스키마 검사 통과.
- OpenAPI YAML 파싱 및 내부 schema 파일 참조 존재 확인, operation ID 62개 중복 없음.
- Document 예제 정상/오류 입력 최소 검증.
- 실제 OpenAPI 전체 규격 validator, API 응답 검증, 소프트웨어 구현, 실행 테스트, 외부 연동 및 사용자 승인 미수행.

## v0.2 재검사 (2026-12-11, AUD-01~12 반영 뒤)

- `openapi-spec-validator` 오류 0. 경로 48개, operation 65개, operationId 중복 없음.
- JSON Schema 55개 Draft 2020-12 메타 스키마 검사 통과, `$id` 55개 고유, 스키마 간 `$ref` 26개 미해결 0, 컴포넌트와 파일 1:1.
- 조건부 필드 시험: VERIFIED_CACHE 응답의 verified_at·recheck 필수, Version.labels의 AUTO 거부, 가져오기 파일 확장자, GITHUB_UNPUBLISH 작업 요청.
- 문서 상대 링크 100개 문제 0. 모듈 의존 표 단계 위반 0, 순환 0.
- Redocly·Spectral lint, API 응답 검증, 구현·실행 테스트, 외부 연동(AUD-02·03·04·07 런타임 검증 포함) 미수행.
