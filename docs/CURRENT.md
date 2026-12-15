# cp-auth-sdk — 현재 상태 (정본)

확인일: 2026-12-16 · 마지막 코드 커밋 2026-09-26 · 다른 문서와 다르면 이 문서가 맞다.

- `@cp-platform/auth-sdk` v0.5.2, npm 미배포 — GitHub 태그(`Copark-Dev/cp-auth-sdk#v0.5.2`)로 설치.
- 하위 export: `.`(CpAuthClient·detectInAppBrowser) · `./jwt`(verifyCpJwt) · `./server`(CpServerClient) · `./identity`(성인인증 CpIdentityClient·브라우저 도우미) · `./react`(InAppBrowserModal).
- 사용법과 예제는 `README.md`. 빌드 `npm run build`(dist 는 git 추적됨).
- 신원(auth.users)은 cp-platform Supabase, 업무 데이터는 각 제품 DB, 매핑 열 `cp_user_id`.
- 이 SDK 는 로그인 화면 UI·업무 DB·서버측 refresh 회전을 맡지 않는다.
