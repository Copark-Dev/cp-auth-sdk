import assert from "node:assert/strict";
import { test } from "node:test";
import { CpAuthApiError, CpAuthClient } from "../dist/index.js";
import {
  AUTH_URL,
  PRODUCT_ORIGIN,
  TOKENS,
  UA,
  fakeWindow,
  json,
  recordingFetch,
  stubGlobals,
} from "./helpers.mjs";

function setup(t, handler, { config = {}, globals = {} } = {}) {
  const { impl, calls } = recordingFetch(handler);
  stubGlobals(t, { fetch: impl, ...globals });
  const auth = new CpAuthClient({
    authUrl: `${AUTH_URL}/`,
    productOrigin: PRODUCT_ORIGIN,
    storage: "memory",
    ...config,
  });
  return { auth, calls };
}

/** Adapter the tests can inspect and mutate, as another tab would. */
function openStorage(initial = {}) {
  const state = { access: null, refresh: null, expiresAt: null, ...initial };
  return {
    state,
    getAccess: () => state.access,
    getRefresh: () => state.refresh,
    getExpiresAt: () => state.expiresAt,
    set(access, refresh, expiresIn) {
      state.access = access;
      state.refresh = refresh ?? null;
      state.expiresAt = Date.now() + expiresIn * 1000;
    },
    clear() {
      state.access = state.refresh = state.expiresAt = null;
    },
  };
}

const EXPIRED = { access: "old-access", refresh: "old-refresh", expiresAt: Date.now() - 1000 };

test("login posts credentials and stores the session", async (t) => {
  const { auth, calls } = setup(t, () => json(TOKENS));
  assert.equal(auth.isLoggedIn(), false);
  assert.deepEqual(await auth.login("a@example.test", "pw"), TOKENS);
  assert.equal(calls[0].url, `${AUTH_URL}/auth/login`);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].headers, { "Content-Type": "application/json" });
  assert.deepEqual(calls[0].body, { email: "a@example.test", password: "pw" });
  assert.equal(auth.getAccessToken(), "access-1");
  assert.equal(auth.isLoggedIn(), true);
});

test("API errors carry status and the server's detail string", async (t) => {
  const { auth } = setup(t, () => json({ detail: "bad credentials" }, 401));
  await assert.rejects(auth.login("a@example.test", "pw"), (e) => {
    assert.ok(e instanceof CpAuthApiError);
    assert.ok(e instanceof Error);
    assert.equal(e.status, 401);
    assert.equal(e.detail, "bad credentials");
    assert.equal(e.message, "[cp-auth 401] bad credentials");
    return true;
  });
  assert.equal(auth.getAccessToken(), null);
});

test("API errors fall back to the status text for non-JSON bodies", async (t) => {
  const { auth } = setup(t, () => new Response("<html>", { status: 502, statusText: "Bad Gateway" }));
  await assert.rejects(auth.login("a@example.test", "pw"), { status: 502, detail: "Bad Gateway" });
});

test("network failures reject with the original fetch error", async (t) => {
  const failure = new TypeError("fetch failed");
  const { auth } = setup(t, () => { throw failure; });
  await assert.rejects(auth.login("a@example.test", "pw"), (e) => e === failure);
});

test("signup without tokens reports that verification is required", async (t) => {
  const args = { email: "a@example.test", password: "pw", phone: "010", phone_consent: true };
  const { auth, calls } = setup(t, () => json({ message: "check your mail" }, 202));
  assert.deepEqual(await auth.signup(args), {
    status: "verification_required",
    email: "a@example.test",
    message: "check your mail",
  });
  assert.equal(calls[0].url, `${AUTH_URL}/auth/signup`);
  assert.deepEqual(calls[0].body, args);
  assert.equal(auth.isLoggedIn(), false);
});

test("signup with tokens stores the session", async (t) => {
  const { auth } = setup(t, () => json({ access_token: "a", refresh_token: "r" }));
  const args = { email: "a@example.test", password: "pw", phone: "010", phone_consent: true };
  assert.deepEqual(await auth.signup(args), {
    status: "authenticated",
    access_token: "a",
    refresh_token: "r",
    token_type: "bearer",
    expires_in: 3600,
  });
  assert.equal(auth.isLoggedIn(), true);
});

test("verifyEmail stores the session and defaults to the signup type", async (t) => {
  const { auth, calls } = setup(t, () => json(TOKENS));
  assert.deepEqual(await auth.verifyEmail("mail-token"), TOKENS);
  assert.equal(calls[0].url, `${AUTH_URL}/auth/email-verify`);
  assert.deepEqual(calls[0].body, { token: "mail-token", type: "signup" });
  assert.equal(auth.isLoggedIn(), true);
});

test("password reset calls resolve to undefined", async (t) => {
  const { auth, calls } = setup(t, () => json({ success: true }));
  assert.equal(await auth.requestPasswordReset("a@example.test"), undefined);
  assert.equal(await auth.confirmPasswordReset("reset-token", "new-pw"), undefined);
  assert.deepEqual(calls.map((c) => [c.url, c.body]), [
    [`${AUTH_URL}/auth/password/reset`, { email: "a@example.test" }],
    [`${AUTH_URL}/auth/password/reset/confirm`, { token: "reset-token", new_password: "new-pw" }],
  ]);
});

test("logout revokes the access token and clears the session", async (t) => {
  const { auth, calls } = setup(t, () => json(TOKENS));
  await auth.login("a@example.test", "pw");
  await auth.logout();
  assert.equal(calls[1].url, `${AUTH_URL}/auth/logout`);
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(calls[1].headers, { Authorization: "Bearer access-1" });
  assert.equal(auth.getAccessToken(), null);
});

test("logout clears the session even when the request fails", async (t) => {
  const storage = openStorage({ access: "a", refresh: "r", expiresAt: Date.now() + 3_600_000 });
  const { auth } = setup(t, () => { throw new TypeError("fetch failed"); }, { config: { storage } });
  await assert.rejects(auth.logout(), TypeError);
  assert.equal(storage.state.access, null);
  assert.equal(storage.state.refresh, null);
});

test("logout without a session makes no request", async (t) => {
  const { auth, calls } = setup(t, () => json({}));
  await auth.logout();
  assert.equal(calls.length, 0);
});

test("ensureAccessToken returns a fresh token without a request", async (t) => {
  const { auth, calls } = setup(t, () => json(TOKENS));
  assert.equal(await auth.ensureAccessToken(), null);
  await auth.login("a@example.test", "pw");
  assert.equal(await auth.ensureAccessToken(), "access-1");
  assert.equal(calls.length, 1);
});

test("ensureAccessToken refreshes inside the 60 s skew window", async (t) => {
  const storage = openStorage({ access: "a", refresh: "r", expiresAt: Date.now() + 30_000 });
  const { auth, calls } = setup(t, () => json({ ...TOKENS, access_token: "access-2", refresh_token: "refresh-2" }), { config: { storage } });
  assert.equal(await auth.ensureAccessToken(), "access-2");
  assert.equal(calls[0].url, `${AUTH_URL}/auth/refresh`);
  assert.deepEqual(calls[0].body, { refresh_token: "r" });
  assert.equal(storage.state.refresh, "refresh-2");
});

test("concurrent callers share a single refresh", async (t) => {
  const storage = openStorage(EXPIRED);
  const { auth, calls } = setup(t, async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return json(TOKENS);
  }, { config: { storage } });
  const tokens = await Promise.all(Array.from({ length: 10 }, () => auth.ensureAccessToken()));
  assert.deepEqual(new Set(tokens), new Set(["access-1"]));
  assert.equal(calls.length, 1);
});

test("a rejected refresh token ends the session", async (t) => {
  const storage = openStorage(EXPIRED);
  const { auth } = setup(t, () => json({ detail: "expired" }, 401), { config: { storage } });
  assert.equal(await auth.ensureAccessToken(), null);
  assert.equal(storage.state.refresh, null);
});

test("getMe sends the bearer token and rejects with 401 when signed out", async (t) => {
  const me = { id: "u1", email: "a@example.test", phone: null, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01" };
  const { auth, calls } = setup(t, (call) => json(call.url.endsWith("/auth/me") ? me : TOKENS));
  await assert.rejects(auth.getMe(), { status: 401, detail: "Not authenticated" });
  await auth.login("a@example.test", "pw");
  assert.deepEqual(await auth.getMe(), me);
  assert.deepEqual(calls[1].headers, { Authorization: "Bearer access-1" });
});

test("startOAuth asks for a provider URL with the product callback", async (t) => {
  const { auth, calls } = setup(t, () => json({ url: "https://accounts.example.test/o" }));
  assert.deepEqual(await auth.startOAuth("google"), { blocked: false, url: "https://accounts.example.test/o" });
  await auth.startOAuth("kakao", "/cb?x=1");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, `${AUTH_URL}/auth/oauth/url?provider=google&redirect_url=${encodeURIComponent(`${PRODUCT_ORIGIN}/auth/callback`)}`);
  assert.equal(calls[1].url, `${AUTH_URL}/auth/oauth/url?provider=kakao&redirect_url=${encodeURIComponent(`${PRODUCT_ORIGIN}/cb?x=1`)}`);
});

test("startOAuth gates Google and Apple inside in-app browsers", async (t) => {
  const window = fakeWindow();
  const { auth, calls } = setup(t, () => json({ url: "https://accounts.example.test/o" }), {
    globals: { window, navigator: { userAgent: UA.androidInstagram } },
  });
  const blocked = await auth.startOAuth("google");
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.info.appName, "Instagram");
  assert.equal(calls.length, 0);
  assert.equal((await auth.startOAuth("kakao")).blocked, false);
  assert.equal((await auth.startOAuth("google", { onInApp: "ignore" })).blocked, false);
  assert.deepEqual(await auth.startOAuth("apple", { onInApp: "auto-escape" }), { blocked: false, redirected: true });
  assert.match(window.location.href, /^intent:\/\/product\.example\.test\/login\?next=1#Intent;/);
});

test("startOAuth auto-escape falls back to blocked on iOS", async (t) => {
  const { auth } = setup(t, () => json({}), {
    globals: { window: fakeWindow(), navigator: { userAgent: UA.iosThreads } },
  });
  const r = await auth.startOAuth("google", { onInApp: "auto-escape" });
  assert.equal(r.blocked, true);
  assert.equal(r.info.appName, "Threads");
});

test("buildChromeIntent uses the given or current URL and refuses without one", async (t) => {
  const { auth } = setup(t, () => json({}));
  assert.equal(auth.buildChromeIntent("https://a.example.test/x"), "intent://a.example.test/x#Intent;scheme=https;package=com.android.chrome;end");
  assert.throws(() => auth.buildChromeIntent(), /no href available/);
  stubGlobals(t, { window: fakeWindow() });
  assert.match(auth.buildChromeIntent(), /^intent:\/\/product\.example\.test\/login/);
});

test("the default storage is localStorage in browsers and memory elsewhere", async (t) => {
  const server = setup(t, () => json(TOKENS), { config: { storage: undefined } }).auth;
  await server.login("a@example.test", "pw");
  const window = fakeWindow();
  stubGlobals(t, { window });
  const browser = new CpAuthClient({ authUrl: AUTH_URL });
  await browser.login("a@example.test", "pw");
  assert.equal(window.localStorage.getItem("cp_auth_access_token"), "access-1");
  assert.equal(window.localStorage.getItem("cp_auth_refresh_token"), "refresh-1");
  assert.ok(Number(window.localStorage.getItem("cp_auth_token_expires_at")) > Date.now());
  await browser.logout();
  assert.equal(window.localStorage.size, 0);
  assert.equal(server.getAccessToken(), "access-1");
});
