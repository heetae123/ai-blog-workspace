# 개인정보처리방침 — AI Blog Workspace

시행일: 2026-12-12

AI Blog Workspace(이하 "앱")는 사용자가 **자기 PC에 직접 설치해 혼자 쓰는** 블로그 글쓰기 도구입니다. 앱은 사용자 PC의 `127.0.0.1`에서만 열리며, 운영자가 따로 서버를 두고 사용자 정보를 모으지 않습니다.

## 1. 앱이 다루는 정보

| 정보 | 어디서 | 왜 |
|---|---|---|
| Google 계정의 이메일 주소와 계정 식별자 | Google 로그인(`openid`, `email`) | 앱 계정과 Google 계정을 연결해 Google로 로그인하기 위해 |
| 앱이 Drive에 만든 파일 | Google Drive(`drive.file`) | 사용자가 쓴 글을 사용자 자신의 Drive에 저장·동기화하기 위해 |
| GitHub 계정 이름과 사용자가 고른 저장소 | GitHub 연결(`repo`) | 사용자가 승인한 글을 사용자 자신의 저장소에 발행하기 위해 |
| 앱에서 쓴 글·이미지·설정 | 사용자 입력 | 글쓰기 기능을 제공하기 위해 |

`drive.file` 권한은 **앱이 만들었거나 사용자가 앱으로 연 파일에만** 접근합니다. 앱은 Drive의 다른 파일을 보거나 바꾸지 않습니다.

## 2. 저장 위치와 보호

- 모든 정보는 **사용자 PC 안의 앱 데이터베이스**와 **사용자 자신의 Google Drive·GitHub 저장소**에만 저장됩니다.
- Google·GitHub 접근 토큰은 암호화해 저장하고, 화면·로그에 표시하지 않습니다.
- 백업은 사용자가 정한 위치에 암호화(`age`)해 저장합니다.

## 3. 제3자 제공

앱은 사용자 정보를 판매하거나 광고·분석 목적으로 제3자에게 제공하지 않습니다. 정보는 사용자가 연결한 Google(로그인·Drive)과 GitHub(발행)에만, 위 목적에 필요한 만큼 전송됩니다.

Google API에서 받은 정보의 사용과 전송은 [Google API 서비스 사용자 데이터 정책](https://developers.google.com/terms/api-services-user-data-policy)(제한적 사용 요건 포함)을 따릅니다.

## 4. 보관과 삭제

- 사용자는 앱의 설정 → 외부 연결에서 Google·GitHub 연결을 언제든 끊을 수 있습니다. 연결을 끊으면 저장된 토큰을 지웁니다.
- Google 계정 설정(https://myaccount.google.com/permissions)과 GitHub 설정(https://github.com/settings/applications)에서도 앱의 접근 권한을 철회할 수 있습니다.
- 앱에서 글을 영구 삭제하면 앱 데이터베이스와 Drive의 해당 파일이 함께 삭제(휴지통 이동)됩니다.

## 5. 문의

이 저장소의 [Issues](https://github.com/heetae123/ai-blog-workspace/issues)로 문의해 주세요.
