# cp-auth-sdk — 현재 상태 (정본)

확인일: 2026-12-22 · 다른 문서와 다르면 이 문서가 맞다.

- `@cp-platform/auth-sdk` v0.6.1, npm 미배포 — GitHub 태그(`Copark-Dev/cp-auth-sdk#v0.6.1`)로 설치. 버전별 차이는 `CHANGELOG.md`.
- v0.5.2 이하의 `verifyCpJwt` 기본값은 없어진 발급자를 가리켜 지금 토큰을 모두 거부한다. 태그 `v0.1.0` 은 옮겨져 0.4.1 코드를 가리킨다.
- 하위 export: `.`(CpAuthClient·detectInAppBrowser·buildChromeIntentUrl) · `./jwt`(verifyCpJwt) · `./server`(CpServerClient) · `./identity`(성인인증 CpIdentityClient·브라우저 도우미) · `./react`(InAppBrowserModal·CpAuthProvider·useCpAuth). `src/http.ts` 는 내부 공용이다.
- 사용법과 예제는 `README.md`. 빌드 `npm run build`(dist 는 git 추적됨 — 소스를 고치면 같은 커밋에 넣는다), 시험 `npm test`(dist 를 시험하므로 빌드가 먼저).
- 계정·세션·토큰은 cp-auth 가 직접 관리한다(ES256, 발급자 `https://auth.cp-platform.com`). 업무 데이터는 각 제품 DB, 매핑 열 `cp_user_id`.
- `startOAuth`·`exchangeOAuthCode` 는 서버 주소가 2026-12-16 에 없어져 404 다(@deprecated). 소셜 로그인은 README «Social login» 의 OIDC 흐름을 쓴다.
- 갱신 토큰은 회전하고, 서버는 회전 뒤 10초 안의 재사용만 동시 갱신으로 봐준다. 그래서 SDK 는 탭 간 잠금 대신 응답 뒤 저장소를 다시 비교하고, 갱신 요청만 30초가 아니라 5분까지 둔다(호출자는 30초만 기다림).
- 이 SDK 는 로그인 화면 UI·업무 DB·2단계 인증 완료·서버측 refresh 회전을 맡지 않는다.
