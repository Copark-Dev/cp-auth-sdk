import assert from "node:assert/strict";
import { test } from "node:test";
import { CpServerApiError, CpServerClient } from "../dist/server.js";
import { AUTH_URL, TOKENS, hangingFetch, json, recordingFetch, settle, stubGlobals } from "./helpers.mjs";

function setup(handler) {
  const { impl, calls } = recordingFetch(handler);
  return { cp: new CpServerClient({ authUrl: `${AUTH_URL}/`, fetch: impl }), calls };
}

test("defaults to production cp-auth and the global fetch", async (t) => {
  const { impl, calls } = recordingFetch(() => json(TOKENS));
  stubGlobals(t, { fetch: impl });
  await new CpServerClient().refreshToken("r");
  assert.equal(calls[0].url, "https://auth.cp-platform.com/auth/refresh");
});

test("refuses to construct without a fetch implementation", (t) => {
  stubGlobals(t, { fetch: undefined });
  assert.throws(() => new CpServerClient(), /global fetch is unavailable/);
});

test("exchangeOAuthCode sends the verifier only when given", async () => {
  const { cp, calls } = setup(() => json(TOKENS));
  assert.deepEqual(await cp.exchangeOAuthCode("code-1"), TOKENS);
  await cp.exchangeOAuthCode("code-2", "verifier");
  assert.equal(calls[0].url, `${AUTH_URL}/auth/oauth/exchange`);
  assert.deepEqual(calls.map((c) => c.body), [{ code: "code-1" }, { code: "code-2", code_verifier: "verifier" }]);
});

test("refreshToken posts the refresh token", async () => {
  const { cp, calls } = setup(() => json(TOKENS));
  assert.deepEqual(await cp.refreshToken("r"), TOKENS);
  assert.deepEqual([calls[0].url, calls[0].method, calls[0].body], [`${AUTH_URL}/auth/refresh`, "POST", { refresh_token: "r" }]);
});

test("getUserInfo sends the bearer token", async () => {
  const user = { sub: "u1", email: "a@example.test", phone: null, email_verified: true };
  const { cp, calls } = setup(() => json(user));
  assert.deepEqual(await cp.getUserInfo("access"), user);
  assert.deepEqual([calls[0].url, calls[0].headers], [`${AUTH_URL}/oauth/userinfo`, { Authorization: "Bearer access" }]);
});

test("failures surface as CpServerApiError", async () => {
  const { cp } = setup(() => json({ detail: "expired" }, 401));
  await assert.rejects(cp.refreshToken("r"), (e) => {
    assert.ok(e instanceof CpServerApiError);
    assert.deepEqual([e.status, e.detail, e.message], [401, "expired", "[cp-auth 401] expired"]);
    return true;
  });
  await assert.rejects(cp.getUserInfo("a"), CpServerApiError);
});

test("logout is best effort", async () => {
  const rejected = setup(() => json({ detail: "expired" }, 401));
  assert.equal(await rejected.cp.logout("access"), undefined);
  assert.deepEqual([rejected.calls[0].url, rejected.calls[0].method, rejected.calls[0].headers],
    [`${AUTH_URL}/auth/logout`, "POST", { Authorization: "Bearer access" }]);
  const offline = setup(() => { throw new TypeError("fetch failed"); });
  assert.equal(await offline.cp.logout("access"), undefined);
});

test("calls fetch unbound, as edge runtimes require", async (t) => {
  stubGlobals(t, {
    fetch: async function () {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return json(TOKENS);
    },
  });
  assert.deepEqual(await new CpServerClient({ authUrl: AUTH_URL }).refreshToken("r"), TOKENS);
});

test("hanging requests time out; logout stays best effort", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cp = new CpServerClient({ authUrl: AUTH_URL, fetch: hangingFetch().impl });
  const userInfo = cp.getUserInfo("a");
  const logout = cp.logout("a");
  await settle();
  t.mock.timers.tick(30_000);
  await assert.rejects(userInfo, { name: "TimeoutError" });
  assert.equal(await logout, undefined);
});

test("structured server errors keep their message", async () => {
  const { cp } = setup(() => json({ detail: { code: "X", message: "structured" } }, 403));
  await assert.rejects(cp.refreshToken("r"), { status: 403, detail: "structured" });
});

test("refreshToken waits 5 minutes: retrying a used refresh token ends the session", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { impl, calls } = hangingFetch();
  const pending = new CpServerClient({ authUrl: AUTH_URL, fetch: impl }).refreshToken("r");
  await settle();
  t.mock.timers.tick(299_999);
  assert.equal(calls[0].signal.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(pending, { name: "TimeoutError" });
});
