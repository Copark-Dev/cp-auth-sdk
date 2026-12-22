# @cp-platform/auth-sdk

Federated-identity SDK for external products built on top of CP Platform.

Wraps cp-auth's REST API, detects in-app browsers that block OAuth (Threads / Instagram / KakaoTalk / …), and ships a backend JWT verifier for product servers.

---

## Why this exists

External products want their own UI, brand, and DB but a **single user pool** with cp-platform. So:

- **Identity** is managed by CP Auth.
- **Business data** stays in the product's own database, unchanged.
- A small mapping column (`cp_user_id`) on the product's `profiles` ties the two together.

This SDK gives products everything they need to plug into that model without re-implementing the auth surface for every product.

---

## Install

```bash
npm i git+https://github.com/Copark-Dev/cp-auth-sdk.git#v0.6.1
# peer deps:
npm i jose           # required only if you use /jwt subexport (backend)
npm i react          # required only if you use /react subexport
```

The package is distributed from GitHub; it is not published on npm yet. Versions before 0.6.0 verify tokens against an issuer that no longer exists, so `verifyCpJwt` rejects every current token there.

## Use — Frontend

```ts
import { CpAuthClient, detectInAppBrowser } from "@cp-platform/auth-sdk";

const auth = new CpAuthClient({
  authUrl: "https://auth.cp-platform.com",
  productOrigin: "https://your-product.example.com",
});

// Email / password
await auth.login(email, password);
if (!auth.isLoggedIn()) {
  // The account has a second factor: login() resolved to { mfa_required, mfa_token }
  // and stored no session. The SDK has no helper for the second step yet.
}
await auth.signup({ email, password, phone, phone_consent: true });
await auth.requestPasswordReset(email);
await auth.confirmPasswordReset(tokenFromEmail, newPassword);
await auth.verifyEmail(tokenFromEmail);
await auth.logout();

// Current session
auth.isLoggedIn();
const user = await auth.getMe();
const token = await auth.ensureAccessToken(); // auto-refreshes near expiry
```

Things worth knowing:

- Tokens live in `localStorage` by default. When the browser blocks it, the session is kept in memory until the page closes.
- `ensureAccessToken()` returns `null` when there is no usable session. A temporary failure (offline, timeout, 429, 5xx) keeps the stored session, so a later call can succeed; only a rejected refresh token signs the user out.
- Requests time out after 30 seconds and reject with an error named `TimeoutError`. A refresh keeps running in the background for up to 5 minutes, because its refresh token works only once.
- `logout()` ends the session that was stored when you called it; it rejects when the network is down, but the local session is cleared either way.
- Outside a browser the default storage is per-instance memory. Do not share one `CpAuthClient` between requests on a server — use `CpServerClient` there.

## Social login (Google / Kakao)

Send the user to cp-auth's hosted login and exchange the returned code on your server. It is standard OpenID Connect — authorization code with PKCE (S256) — so any OIDC library works:

- Discovery: `https://auth.cp-platform.com/.well-known/openid-configuration`
- `client_id` and the allowed redirect URIs come from registering your app with CP Platform.
- Add `provider=google` or `provider=kakao` to the authorization URL to skip the login page.

Read the profile with `CpServerClient.getUserInfo(accessToken)` from `/server`, then create your own session.

Google rejects OAuth inside in-app browsers (Threads, Instagram, KakaoTalk, …), so check before redirecting:

```ts
import { buildChromeIntentUrl, detectInAppBrowser } from "@cp-platform/auth-sdk";

const info = detectInAppBrowser(navigator.userAgent, { strict: true });
if (!info.isInApp) window.location.href = loginUrl;
else if (info.isAndroid) window.location.href = buildChromeIntentUrl(window.location.href);
else showInAppNotice(info); // e.g. <InAppBrowserModal/>
```

In React, `<CpAuthProvider>` and `useCpAuth().guardOAuth("google")` from `/react` do the same: continue only when it returns `"proceed"`.

> `CpAuthClient.startOAuth()` and `CpServerClient.exchangeOAuthCode()` are deprecated. cp-auth removed the endpoints behind them on 2026-12-16 and both now reject with 404.

## Use — In-app browser modal (React)

Drop-in unstyled-ish modal:

```tsx
import { InAppBrowserModal } from "@cp-platform/auth-sdk/react";
import { detectInAppBrowser } from "@cp-platform/auth-sdk";

const info = detectInAppBrowser(navigator.userAgent);
if (info.isInApp) {
  return <InAppBrowserModal info={info} onClose={() => …} />;
}
```

Override copy / theming via the `copy` prop.

## Use — React Native / Expo

The core client works in RN with two adjustments: a storage adapter (because `localStorage` doesn't exist) and skipping the in-app-browser code path (native apps use `SFSafariViewController` / `Chrome Custom Tabs`, which Google's OAuth policy already allows).

### 1. Storage adapter

`TokenStorage` is synchronous (`getAccess`, `getRefresh`, `getExpiresAt`, `set(access, refresh, expiresIn)`, `clear`). Hydrate `AsyncStorage` (or `expo-secure-store` / `react-native-keychain` for stronger security) into an in-memory cache once at app boot, serve reads from the cache, and mirror writes through to disk.

### 2. Construct the client with your adapter

```ts
import { CpAuthClient } from "@cp-platform/auth-sdk";

await hydrate(); // your adapter's boot-time load, before any auth call

export const auth = new CpAuthClient({
  authUrl: "https://auth.cp-platform.com",
  storage,
});
```

### 3. Social login on mobile

Open the hosted login URL (see "Social login") in an auth session with `expo-web-browser` — Custom Tabs / SFSafariViewController under the hood, which Google allows — and finish the code exchange on your backend:

```ts
import * as WebBrowser from "expo-web-browser";

const result = await WebBrowser.openAuthSessionAsync(
  loginUrl,
  "com.yourproduct.app://auth/callback",
);
// result.url contains the callback — send its code to your backend
```

The `detectInAppBrowser` / `<InAppBrowserModal>` helpers are web-only and don't need to be imported in RN code.

---

## Use — Backend JWT verification

```ts
import { verifyCpJwt } from "@cp-platform/auth-sdk/jwt";

const { cpUserId, email } = await verifyCpJwt(bearerToken);
// SELECT id FROM profiles WHERE cp_user_id = $1
```

Only ES256 tokens signed by a key in cp-auth's JWKS are accepted, and `iss`, `aud`, `exp` and `sub` must be present and valid. The key set is cached for 10 minutes; an unknown key id triggers a refetch at most every 30 seconds.

It verifies session tokens (`login`, `signup`, `verifyEmail`, refresh). Access tokens from `/oauth/token` are a different kind — use `CpServerClient.getUserInfo()` for those.

Verification defaults to the production CP Auth issuer and JWKS. Override `jwksUrl` and `issuer` for another CP Auth environment.

---

## Use — Identity (adult) verification

Server-side only for the API calls (the key needs the `identity.verify` permission). Create `CpIdentityClient` in server code and never read the key from a variable your bundler exposes to the browser (`NEXT_PUBLIC_*`, `VITE_*`, `EXPO_PUBLIC_*`).

```ts
import { CpIdentityClient } from "@cp-platform/auth-sdk/identity";

const identity = new CpIdentityClient({ apiKey: process.env.CP_API_KEY! });

// 1. Server: start. Keep verificationId + txId in your DB, tied to the user.
const start = await identity.startVerification({
  userRef: session.userId,                 // from your session, never the client
  successUrl: "https://your-app.example/identity/return",
});
// → send { verificationId, provider, sdk, authUrl } to the client (no txId needed there)

// 3. Server: confirm with the txId you stored, not one echoed by the client.
const r = await identity.confirmVerification(start.verificationId, {
  txId: stored.txId,
  userRef: session.userId,
});
if (r.verified && r.isAdult && !(isProd && (r.sandbox || r.mode === "test"))) {
  // store r.ciHash (unique per person for your app) + r.birthYear
}
```

Browser step (2):

```ts
import { runIdentityVerification } from "@cp-platform/auth-sdk/identity";
const outcome = await runIdentityVerification(startFromServer); // UX hint only
// then ask your server to confirm
```

Mobile apps: host a tiny static page that calls `runIdentityVerification` (or
`PortOne.requestIdentityVerification(sdk.params)` directly) and open it in an
auth session browser; `redirectUrl` brings the user back.

Errors are `CpIdentityApiError` with `status` + `code` — e.g. `503 IDENTITY_NOT_CONFIGURED`
(live provider not set up yet), `403 USER_REF_MISMATCH`, `409 NOT_COMPLETED`.
The result never includes name, phone number or raw CI/DI.

## Migration from self-hosted Supabase auth

If your product already runs its own `auth.users`:

1. Add `cp_user_id UUID UNIQUE` to your `profiles` (or equivalent) table.
2. For each existing user, look up their cp-platform UUID (by email) and `UPDATE … SET cp_user_id = …`.
3. Replace your `supabase.auth.*` calls with `CpAuthClient`.
4. In your backend, verify incoming tokens with `verifyCpJwt` and resolve `cp_user_id` → your internal `user_id` via the mapping column.
5. New users that sign in through cp-auth but have no row yet → auto-create on first request (`INSERT … (cp_user_id, …)` and return the new internal id).

You don't move any business data. The mapping column is the entire migration.

---

## What this SDK does NOT do

- Doesn't ship UI for login / signup / reset pages — those stay in your product (keep your brand).
- Doesn't replace your business database access.
- Doesn't manage refresh token rotation server-side — refresh is purely client.
- iOS in-app webview → outside browser is not solvable on the web platform; the modal can only ask the user to do it manually.
