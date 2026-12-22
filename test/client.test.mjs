import assert from "node:assert/strict";
import { test } from "node:test";
import { CpAuthApiError, CpAuthClient } from "../dist/index.js";
import { createStorage } from "../dist/storage.js";
import {
  AUTH_URL,
  FakeLocalStorage,
  PRODUCT_ORIGIN,
  TOKENS,
  UA,
  fakeWindow,
  hangingFetch,
  json,
  recordingFetch,
  settle,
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

// ─── Session integrity ───────────────────────────────────────────────

const NEAR_EXPIRY = () => ({ access: "still-valid", refresh: "r", expiresAt: Date.now() + 30_000 });
const REFRESHED = { ...TOKENS, access_token: "refreshed", refresh_token: "refresh-2" };

test("a temporary refresh failure keeps the session", async (t) => {
  const failures = [
    () => { throw new TypeError("fetch failed"); },
    () => json({ detail: "try later" }, 500),
    () => json({ detail: "slow down" }, 429),
    () => new Response("<html>captive portal</html>", { status: 200 }),
  ];
  for (const fail of failures) {
    const storage = openStorage(EXPIRED);
    const { auth } = setup(t, fail, { config: { storage } });
    assert.equal(await auth.ensureAccessToken(), null);
    assert.equal(storage.state.refresh, "old-refresh");
  }
});

test("a temporary refresh failure still hands out an unexpired token", async (t) => {
  const storage = openStorage(NEAR_EXPIRY());
  const { auth } = setup(t, () => json({ detail: "try later" }, 503), { config: { storage } });
  assert.equal(await auth.ensureAccessToken(), "still-valid");
});

test("logging out while a refresh is in flight does not bring the session back", async (t) => {
  const storage = openStorage(EXPIRED);
  let answer;
  const { auth } = setup(t, () => new Promise((resolve) => { answer = resolve; }), { config: { storage } });
  const pending = auth.ensureAccessToken();
  await settle();
  storage.clear();
  answer(json(REFRESHED));
  assert.equal(await pending, null);
  assert.equal(storage.state.access, null);
});

test("signing in while a refresh is in flight keeps the new account", async (t) => {
  const storage = openStorage(EXPIRED);
  let answer;
  const { auth } = setup(t, (call) => call.url.endsWith("/auth/refresh")
    ? new Promise((resolve) => { answer = resolve; })
    : json({ ...TOKENS, access_token: "new-user", refresh_token: "new-user-refresh" }), { config: { storage } });
  const pending = auth.ensureAccessToken();
  await settle();
  await auth.login("b@example.test", "pw");
  answer(json(REFRESHED));
  assert.equal(await pending, "new-user");
  assert.equal(storage.state.refresh, "new-user-refresh");
});

test("losing a refresh race to another tab uses that tab's session", async (t) => {
  const storage = openStorage(EXPIRED);
  const { auth } = setup(t, () => {
    storage.set("other-tab", "other-tab-refresh", 3600);
    return json({ detail: "already rotated" }, 401);
  }, { config: { storage } });
  assert.equal(await auth.ensureAccessToken(), "other-tab");
  assert.equal(storage.state.refresh, "other-tab-refresh");
});

test("a refresh answer without a new refresh token keeps the current one", async (t) => {
  const { auth, calls } = setup(t, (_, n) => json(n === 1
    ? { ...TOKENS, expires_in: 1 }
    : { access_token: `access-${n}`, token_type: "bearer", expires_in: 1 }));
  await auth.login("a@example.test", "pw");
  assert.equal(await auth.ensureAccessToken(), "access-2");
  assert.equal(await auth.ensureAccessToken(), "access-3");
  assert.deepEqual(calls[2].body, { refresh_token: "refresh-1" });
});

test("a second-factor challenge does not leave any session behind", async (t) => {
  const challenge = { mfa_required: true, mfa_token: "mfa-1" };
  const previousUser = { access: "user-a", refresh: "user-a-refresh", expiresAt: Date.now() + 3_600_000 };
  for (const signIn of [(auth) => auth.login("b@example.test", "pw"), (auth) => auth.verifyEmail("mail-token")]) {
    const storage = openStorage(previousUser);
    const { auth } = setup(t, () => json(challenge), { config: { storage } });
    assert.deepEqual(await signIn(auth), challenge);
    assert.deepEqual(storage.state, { access: null, refresh: null, expiresAt: null });
  }
});

test("logout revokes the server session even when the access token has expired", async (t) => {
  const storage = openStorage(EXPIRED);
  const { auth, calls } = setup(t, () => json(REFRESHED), { config: { storage } });
  await auth.logout();
  assert.deepEqual(calls.map((c) => c.url), [`${AUTH_URL}/auth/refresh`, `${AUTH_URL}/auth/logout`]);
  assert.deepEqual(calls[1].headers, { Authorization: "Bearer refreshed" });
  assert.equal(storage.state.refresh, null);
});

test("getMe returns the documented user fields from cp-auth's envelope", async (t) => {
  const user = { id: "u1", email: "a@example.test", phone: null, nickname: "A", created_at: "2026-01-01" };
  const { auth } = setup(t, (call) => json(call.url.endsWith("/auth/me") ? { user, license: null, services: [] } : TOKENS));
  await auth.login("a@example.test", "pw");
  const me = await auth.getMe();
  assert.equal(me.id, "u1");
  assert.equal(me.email, "a@example.test");
  assert.deepEqual([me.app_metadata, me.user_metadata], [{}, {}]);
  assert.deepEqual([me.user, me.services], [user, []]);
});

test("structured server errors keep their message", async (t) => {
  const { auth } = setup(t, () => json({ detail: { code: "EMAIL_NOT_CONFIRMED", message: "confirm your email" } }, 401));
  await assert.rejects(auth.login("a@example.test", "pw"), {
    status: 401,
    detail: "confirm your email",
    message: "[cp-auth 401] confirm your email",
  });
});

test("callers stop waiting for a slow refresh after 30 s, but its answer still counts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const storage = openStorage(EXPIRED);
  let answer;
  const { auth, calls } = setup(t, () => new Promise((resolve) => { answer = resolve; }), { config: { storage } });
  const pending = auth.ensureAccessToken();
  await settle();
  t.mock.timers.tick(30_000);
  assert.equal(await pending, null);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(storage.state.refresh, "old-refresh");

  // Sending the same refresh token again would look like theft to the server.
  const joined = auth.ensureAccessToken();
  await settle();
  assert.equal(calls.length, 1);
  answer(json(REFRESHED));
  assert.equal(await joined, "refreshed");
  assert.equal(storage.state.refresh, "refresh-2");
});

test("a refresh that never answers is given up after 5 minutes and can be retried", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const storage = openStorage(EXPIRED);
  const { impl, calls } = hangingFetch();
  stubGlobals(t, { fetch: impl });
  const auth = new CpAuthClient({ authUrl: AUTH_URL, productOrigin: PRODUCT_ORIGIN, storage });
  const pending = auth.ensureAccessToken();
  await settle();
  t.mock.timers.tick(300_000);
  assert.equal(await pending, null);
  await settle();
  auth.ensureAccessToken();
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(storage.state.refresh, "old-refresh");
  t.mock.timers.tick(300_000);
});

test("a hanging request rejects with a TimeoutError", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  stubGlobals(t, { fetch: hangingFetch().impl });
  const auth = new CpAuthClient({ authUrl: AUTH_URL, productOrigin: PRODUCT_ORIGIN, storage: "memory" });
  const pending = auth.login("a@example.test", "pw");
  await settle();
  t.mock.timers.tick(30_000);
  await assert.rejects(pending, { name: "TimeoutError" });
});

test("the client can be constructed where window has no location (React Native)", (t) => {
  stubGlobals(t, { window: {} });
  assert.doesNotThrow(() => new CpAuthClient({ authUrl: AUTH_URL, storage: "memory" }));
});

// ─── Logout ends one session, not whichever is stored when it finishes ──

const USER_B = { ...TOKENS, access_token: "b-access", refresh_token: "b-refresh" };
const bearerOf = (call) => call.headers.Authorization;
const logoutCalls = (calls) => calls.filter((c) => c.url.endsWith("/auth/logout"));

/** Unsigned token shaped like cp-auth's: only `session_id` matters here. */
const accessTokenFor = (sessionId, n) =>
  `h.${Buffer.from(JSON.stringify({ session_id: sessionId, n, name: "가나" })).toString("base64url")}.s`;

/** Answers login with user B; refresh and logout wait until the test answers. */
function setupHeldLogout(t, storage) {
  const answers = {};
  const hold = (name) => new Promise((resolve) => { answers[name] = resolve; });
  const context = setup(t, (call) => {
    if (call.url.endsWith("/auth/login")) return json(USER_B);
    return hold(call.url.endsWith("/auth/refresh") ? "refresh" : "logout");
  }, { config: { storage } });
  return { ...context, answers };
}

function assertUserBKept(storage) {
  assert.deepEqual([storage.state.access, storage.state.refresh], ["b-access", "b-refresh"]);
}

test("logout revokes the old account when another signs in during its refresh", async (t) => {
  const storage = openStorage({ ...EXPIRED });
  const { auth, calls, answers } = setupHeldLogout(t, storage);
  const pending = auth.logout();
  await settle();
  await auth.login("b@example.test", "pw");
  answers.refresh(json(REFRESHED));
  await settle();
  assert.deepEqual(logoutCalls(calls).map(bearerOf), ["Bearer refreshed"]);
  answers.logout(json({}));
  await pending;
  assertUserBKept(storage);
  assert.equal(auth.isLoggedIn(), true);
});

test("logout uses a token that is still valid instead of waiting for a refresh", async (t) => {
  const session = NEAR_EXPIRY();
  const storage = openStorage(session);
  const { auth, calls, answers } = setupHeldLogout(t, storage);
  const pending = auth.logout();
  await settle();
  assert.deepEqual(calls.map((c) => c.url), [`${AUTH_URL}/auth/logout`]);
  assert.equal(bearerOf(calls[0]), `Bearer ${session.access}`);
  answers.logout(json({}));
  await pending;
  assert.equal(storage.state.access, null);
});

test("logout leaves a login made in another tab during its refresh alone", async (t) => {
  const storage = openStorage({ ...EXPIRED });
  const { auth, calls, answers } = setupHeldLogout(t, storage);
  const pending = auth.logout();
  await settle();
  storage.set("b-access", "b-refresh", 3600);
  answers.refresh(json(REFRESHED));
  await settle();
  assert.deepEqual(logoutCalls(calls).map(bearerOf), ["Bearer refreshed"]);
  answers.logout(json({}));
  await pending;
  assertUserBKept(storage);
});

test("logout leaves a login made while its own answer is late alone", async (t) => {
  const storage = openStorage({ access: "a-access", refresh: "a-refresh", expiresAt: Date.now() + 3_600_000 });
  const { auth, calls, answers } = setupHeldLogout(t, storage);
  const pending = auth.logout();
  await settle();
  await auth.login("b@example.test", "pw");
  answers.logout(json({}));
  await pending;
  assert.deepEqual(logoutCalls(calls).map(bearerOf), ["Bearer a-access"]);
  assertUserBKept(storage);
});

test("logout still clears the session when another tab renewed it meanwhile", async (t) => {
  const storage = openStorage({ access: accessTokenFor("s1", 1), refresh: "a-1", expiresAt: Date.now() + 3_600_000 });
  const { auth, answers } = setupHeldLogout(t, storage);
  const pending = auth.logout();
  await settle();
  storage.set(accessTokenFor("s1", 2), "a-2", 3600);
  answers.logout(json({}));
  await pending;
  assert.deepEqual([storage.state.access, storage.state.refresh], [null, null]);
});

// These tokens carry no readable `session_id`, as in runtimes without `atob`.
test("logout clears the tokens its own refresh stored while it ran", async (t) => {
  const storage = openStorage(NEAR_EXPIRY());
  const { auth, answers } = setupHeldLogout(t, storage);
  const token = auth.ensureAccessToken();
  await settle();
  const pending = auth.logout();
  await settle();
  answers.refresh(json(REFRESHED));
  assert.equal(await token, "refreshed");
  answers.logout(json({}));
  await pending;
  assert.deepEqual([storage.state.access, storage.state.refresh], [null, null]);
});

test("logout joins a refresh that is already running", async (t) => {
  const storage = openStorage({ ...EXPIRED });
  const { auth, calls, answers } = setupHeldLogout(t, storage);
  const token = auth.ensureAccessToken();
  const pending = auth.logout();
  await settle();
  answers.refresh(json(REFRESHED));
  assert.equal(await token, "refreshed");
  await settle();
  answers.logout(json({}));
  await pending;
  assert.deepEqual(calls.map((c) => c.url), [`${AUTH_URL}/auth/refresh`, `${AUTH_URL}/auth/logout`]);
  assert.equal(storage.state.access, null);
});

test("logout reports being offline even when the token has expired", async (t) => {
  const storage = openStorage({ ...EXPIRED });
  const failure = new TypeError("fetch failed");
  const { auth } = setup(t, () => { throw failure; }, { config: { storage } });
  await assert.rejects(auth.logout(), (e) => e === failure);
  assert.deepEqual([storage.state.access, storage.state.refresh], [null, null]);
});

test("logout falls back to the expired token when it cannot be refreshed", async (t) => {
  const storage = openStorage({ ...EXPIRED });
  const { auth, calls } = setup(t, () => json({ detail: "try later" }, 503), { config: { storage } });
  await auth.logout();
  assert.deepEqual(logoutCalls(calls).map(bearerOf), ["Bearer old-access"]);
  assert.equal(storage.state.refresh, null);
});

test("a tab that fell back to memory never touches another tab's login", async (t) => {
  const localStorage = new FakeLocalStorage();
  const refuse = () => { throw new DOMException("quota", "QuotaExceededError"); };
  stubGlobals(t, { window: fakeWindow({ localStorage }) });
  const otherTabLogin = { access: "b-access", refresh: "b-refresh" };
  for (const answer of [() => json({ detail: "expired" }, 401), () => json({ ...REFRESHED, expires_in: 3600 })]) {
    const { auth } = setup(t, (call) => call.url.endsWith("/auth/login") ? json({ ...TOKENS, expires_in: 1 }) : answer(), {
      config: { storage: "localStorage" },
    });
    localStorage.setItem = refuse;
    await auth.login("a@example.test", "pw");
    delete localStorage.setItem;
    createStorage("localStorage").set(otherTabLogin.access, otherTabLogin.refresh, 3600);
    await auth.ensureAccessToken();
    await auth.logout();
    assert.equal(auth.isLoggedIn(), false);
    assert.equal(localStorage.getItem("cp_auth_access_token"), otherTabLogin.access);
    assert.equal(localStorage.getItem("cp_auth_refresh_token"), otherTabLogin.refresh);
  }
});
