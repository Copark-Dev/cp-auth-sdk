# @cp-platform/auth-sdk

Federated-identity SDK for external products built on top of CP Platform.

Wraps cp-auth's REST API, handles in-app browser OAuth gating (Threads / Instagram / KakaoTalk / …), and ships a backend JWT verifier for product servers.

---

## Why this exists

External products want their own UI, brand, and DB but a **single user pool** with cp-platform. So:

- **Identity (auth.users)** lives in the cp-platform Supabase project.
- **Business data** stays in the product's own database, unchanged.
- A small mapping column (`cp_user_id`) on the product's `profiles` ties the two together.

This SDK gives products everything they need to plug into that model without re-implementing the auth surface for every product.

---

## Install

```bash
npm i git+https://github.com/Copark-Dev/cp-auth-sdk.git#v0.5.2
# peer deps:
npm i jose           # required only if you use /jwt subexport (backend)
npm i react          # required only if you use /react subexport
```

The package is distributed from GitHub; it is not published on npm yet.

## Use — Frontend

```ts
import { CpAuthClient, detectInAppBrowser } from "@cp-platform/auth-sdk";

const auth = new CpAuthClient({
  authUrl: "https://auth.cp-platform.com",
  productOrigin: "https://your-product.example.com",
});

// Email / password
await auth.login(email, password);
await auth.signup({ email, password, phone, phone_consent: true });
await auth.requestPasswordReset(email);
await auth.confirmPasswordReset(tokenFromEmail, newPassword);
await auth.verifyEmail(tokenFromEmail);
await auth.logout();

// Current session
auth.isLoggedIn();
const user = await auth.getMe();
const token = await auth.ensureAccessToken(); // auto-refreshes near expiry

// OAuth — handles in-app browser gating for you
const r = await auth.startOAuth("google");
if (r.blocked) {
  // r.info.appName e.g. "Threads" — show your UI / our <InAppBrowserModal/>
} else {
  window.location.href = r.url;
}
```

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
  productOrigin: "com.yourproduct.app://", // deep link scheme — OAuth redirect target
  storage,
});
```

### 3. OAuth on mobile

Mobile apps don't have the in-app browser problem — open the cp-auth OAuth URL with `expo-web-browser` (Custom Tabs / SFSafariViewController under the hood), receive the callback via deep link, then exchange the code:

```ts
import * as WebBrowser from "expo-web-browser";

const r = await auth.startOAuth("google", "/auth/callback");
if (!r.blocked) {
  // RN UA won't trigger the in-app gate
  const result = await WebBrowser.openAuthSessionAsync(
    r.url,
    "com.yourproduct.app://auth/callback",
  );
  // result.url contains the OAuth callback — extract code + complete the flow on your backend
}
```

The `detectInAppBrowser` / `<InAppBrowserModal>` helpers are web-only and don't need to be imported in RN code.

---

## Use — Backend JWT verification

```ts
import { verifyCpJwt } from "@cp-platform/auth-sdk/jwt";

const { cpUserId, email } = await verifyCpJwt(bearerToken);
// SELECT id FROM profiles WHERE cp_user_id = $1
```

Defaults point at the production cp-platform Supabase JWKS endpoint — no config needed for normal use. Override `jwksUrl` / `issuer` for staging / local supabase.

---

## Use — Identity (adult) verification

Server-side only for the API calls (the key needs the `identity.verify` permission).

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
