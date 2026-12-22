# Changelog

## Unreleased

Public functions and types are unchanged. Behaviour that differs from 0.6.0:

### Fixed

- In-app detection (`strict`): Chrome on iOS and on Android tablets is no longer reported as an in-app browser, which blocked Google login there.
- `CpAuthClient`: a temporary refresh failure (offline, timeout, 429, 5xx) no longer signs the user out, and a token that is still valid is returned.
- `CpAuthClient`: a refresh that finishes after a logout, a new login or another tab's refresh no longer overwrites or erases that session.
- `CpAuthClient.login()` / `verifyEmail()`: a second-factor challenge no longer stores `"undefined"` as the access token; it leaves no session.
- `CpAuthClient.logout()`: refreshes an expired access token first, so the session is also revoked on the server.
- `CpAuthClient.getMe()`: returns the documented fields (`id`, `email`, …) at the top level. The raw `user`, `license` and `services` keys are still there.
- API errors keep the server's message when `detail` is an object (for example an unconfirmed email) instead of the HTTP status text.
- Blocked or full `localStorage` falls back to memory and never pairs one account's access token with another's refresh token.
- `runIdentityVerification()`: two calls while the provider script loads both resolve, and a failed load can be retried.
- `InAppBrowserModal`: a failed copy shows the address instead of "copied"; the module is marked `"use client"`.
- `CpServerClient` / `CpIdentityClient`: global `fetch` is called unbound, as edge runtimes require.
- The package now contains the `LICENSE` file it listed.

### Security

- `verifyCpJwt()` rejects tokens without `exp`.
- `runIdentityVerification()` refuses `javascript:`, `data:` and `vbscript:` URLs.
- All requests time out after 30 seconds with an error named `TimeoutError`.

### Changed

- `verifyCpJwt()` caches one key set per JWKS URL, so using two environments in one process no longer refetches on every switch.

### Deprecated

- `CpAuthClient.startOAuth()` and `CpServerClient.exchangeOAuthCode()`: cp-auth removed their endpoints on 2026-12-16. Use the hosted OpenID Connect flow (README, "Social login").

## 0.6.0

- Verify ES256 session tokens against the CP Auth issuer and JWKS by default.
