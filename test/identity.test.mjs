import assert from "node:assert/strict";
import { test } from "node:test";
import { CpIdentityApiError, CpIdentityClient, runIdentityVerification } from "../dist/identity.js";
import { hangingFetch, json, recordingFetch, settle, stubGlobals } from "./helpers.mjs";

const PAY_URL = "https://pay.example.test";
const SCRIPT_URL = "https://cdn.example.test/identity-sdk.js";
const PORTONE_START = {
  provider: "portone",
  authUrl: null,
  sdk: { scriptUrl: SCRIPT_URL, call: "requestIdentityVerification", params: { storeId: "s", identityVerificationId: "v" } },
};

function setup(handler) {
  const { impl, calls } = recordingFetch(handler);
  return { identity: new CpIdentityClient({ apiKey: "test-key", payUrl: `${PAY_URL}/`, fetch: impl }), calls };
}

/** Just enough DOM for the script loader. */
function fakeDocument() {
  const scripts = [];
  class FakeScript {
    listeners = { load: [], error: [] };
    addEventListener(type, fn) { this.listeners[type].push(fn); }
    remove() { if (scripts.includes(this)) scripts.splice(scripts.indexOf(this), 1); }
    fire(type) {
      this[`on${type}`]?.();
      for (const fn of this.listeners[type].splice(0)) fn();
    }
  }
  return {
    scripts,
    createElement: () => new FakeScript(),
    querySelector: (selector) => scripts.find((s) => selector === `script[src="${s.src}"]`) ?? null,
    head: { appendChild: (s) => scripts.push(s) },
  };
}

test("requires an API key and a fetch implementation", (t) => {
  assert.throws(() => new CpIdentityClient({ apiKey: "" }), /apiKey is required/);
  stubGlobals(t, { fetch: undefined });
  assert.throws(() => new CpIdentityClient({ apiKey: "k" }), /global fetch is unavailable/);
});

test("requests carry the API key and hit the documented paths", async () => {
  const { identity, calls } = setup(() => json({ ok: true }));
  await identity.getAvailability();
  await identity.startVerification({ userRef: "u1" });
  await identity.confirmVerification("v/1", { txId: "t1", userRef: "u1" });
  await identity.getVerification("v/1");
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [
    ["GET", `${PAY_URL}/identity/availability`, undefined],
    ["POST", `${PAY_URL}/identity/verifications`, { userRef: "u1" }],
    ["POST", `${PAY_URL}/identity/verifications/v%2F1/confirm`, { txId: "t1", userRef: "u1" }],
    ["GET", `${PAY_URL}/identity/verifications/v%2F1`, undefined],
  ]);
  assert.deepEqual(calls[0].headers, { "X-API-Key": "test-key" });
  assert.deepEqual(calls[1].headers, { "X-API-Key": "test-key", "Content-Type": "application/json" });
});

test("errors carry status and code without the API key", async () => {
  const responses = [
    [json({ detail: { code: "USER_REF_MISMATCH", message: "nope" } }, 403), 403, "USER_REF_MISMATCH", "nope"],
    [json({ detail: "plain" }, 400), 400, "HTTP_ERROR", "plain"],
    [new Response("<html>", { status: 502, statusText: "Bad Gateway" }), 502, "HTTP_ERROR", "Bad Gateway"],
  ];
  for (const [response, status, code, message] of responses) {
    const { identity } = setup(() => response);
    await assert.rejects(identity.getAvailability(), (e) => {
      assert.ok(e instanceof CpIdentityApiError);
      assert.deepEqual([e.status, e.code, e.message], [status, code, `[cp-identity ${status} ${code}] ${message}`]);
      assert.doesNotMatch(JSON.stringify(e) + e.stack, /test-key/);
      return true;
    });
  }
});

test("runIdentityVerification refuses to run outside a browser", async () => {
  await assert.rejects(runIdentityVerification(PORTONE_START), /must run in a browser/);
});

test("runIdentityVerification loads the provider SDK and maps its outcome", async (t) => {
  const document = fakeDocument();
  const window = {};
  stubGlobals(t, { window, document });
  let params;
  let outcome = { identityVerificationId: "v" };
  const first = runIdentityVerification(PORTONE_START);
  assert.equal(document.scripts[0].src, SCRIPT_URL);
  assert.equal(document.scripts[0].async, true);
  window.PortOne = { requestIdentityVerification: async (p) => { params = p; return outcome; } };
  document.scripts[0].fire("load");
  assert.deepEqual(await first, { completed: true });
  assert.deepEqual(params, PORTONE_START.sdk.params);

  outcome = { code: "CANCELLED", message: "closed" };
  assert.deepEqual(await runIdentityVerification(PORTONE_START), { completed: false, code: "CANCELLED", message: "closed" });
  outcome = undefined;
  assert.deepEqual(await runIdentityVerification(PORTONE_START), { completed: false, redirected: true });
  assert.equal(document.scripts.length, 1);
});

test("runIdentityVerification rejects when the provider SDK cannot load", async (t) => {
  const document = fakeDocument();
  stubGlobals(t, { window: {}, document });
  const pending = runIdentityVerification(PORTONE_START);
  document.scripts[0].fire("error");
  await assert.rejects(pending, { message: `failed to load ${SCRIPT_URL}` });
});

test("runIdentityVerification redirects for the sandbox and refuses unknown providers", async (t) => {
  const visited = [];
  stubGlobals(t, { window: { location: { assign: (url) => visited.push(url) } }, document: fakeDocument() });
  assert.deepEqual(
    await runIdentityVerification({ provider: "sandbox", sdk: null, authUrl: "https://product.example.test/return" }),
    { completed: false, redirected: true },
  );
  assert.deepEqual(visited, ["https://product.example.test/return"]);
  await assert.rejects(runIdentityVerification({ provider: "toss_cert", sdk: null, authUrl: null }), /unsupported identity provider/);
});

test("hanging requests time out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const identity = new CpIdentityClient({ apiKey: "test-key", payUrl: PAY_URL, fetch: hangingFetch().impl });
  const pending = identity.getAvailability();
  await settle();
  t.mock.timers.tick(30_000);
  await assert.rejects(pending, { name: "TimeoutError" });
});

test("two clicks before the SDK has loaded both resolve", { timeout: 2_000 }, async (t) => {
  const document = fakeDocument();
  const window = {};
  stubGlobals(t, { window, document });
  const both = Promise.all([runIdentityVerification(PORTONE_START), runIdentityVerification(PORTONE_START)]);
  assert.equal(document.scripts.length, 1);
  window.PortOne = { requestIdentityVerification: async () => ({}) };
  document.scripts[0].fire("load");
  assert.deepEqual(await both, [{ completed: true }, { completed: true }]);
});

test("a failed SDK load can be retried", { timeout: 2_000 }, async (t) => {
  const document = fakeDocument();
  const window = {};
  stubGlobals(t, { window, document });
  const failed = runIdentityVerification(PORTONE_START);
  document.scripts[0].fire("error");
  await assert.rejects(failed, /failed to load/);
  assert.equal(document.scripts.length, 0);
  const retried = runIdentityVerification(PORTONE_START);
  window.PortOne = { requestIdentityVerification: async () => ({}) };
  document.scripts[0].fire("load");
  assert.deepEqual(await retried, { completed: true });
});

test("a script tag that never settles rejects instead of hanging", { timeout: 2_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const document = fakeDocument();
  stubGlobals(t, { window: {}, document });
  document.head.appendChild(Object.assign(document.createElement("script"), { src: SCRIPT_URL }));
  const pending = runIdentityVerification(PORTONE_START);
  t.mock.timers.tick(30_000);
  await assert.rejects(pending, /failed to load/);
});

test("runIdentityVerification never navigates to a script URL", async (t) => {
  const visited = [];
  stubGlobals(t, { window: { location: { assign: (url) => visited.push(url) } }, document: fakeDocument() });
  for (const authUrl of ["javascript:alert(1)", " JavaScript:alert(1)", "java\nscript:alert(1)", "data:text/html,x"]) {
    await assert.rejects(runIdentityVerification({ provider: "sandbox", sdk: null, authUrl }), /unsafe authUrl/);
  }
  assert.deepEqual(visited, []);
  await runIdentityVerification({ provider: "sandbox", sdk: null, authUrl: "com.example.app://return" });
  assert.deepEqual(visited, ["com.example.app://return"]);
});
