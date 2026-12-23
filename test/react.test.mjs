import assert from "node:assert/strict";
import { test } from "node:test";
import { StrictMode, act, createElement as h } from "react";
import { create } from "react-test-renderer";
import { CpAuthProvider, InAppBrowserModal, useCpAuth } from "../dist/react/index.js";
import { detectInAppBrowser } from "../dist/index.js";
import { UA, fakeWindow, stubGlobals } from "./helpers.mjs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const reportError = console.error;
console.error = (message, ...rest) => {
  if (!String(message).startsWith("react-test-renderer is deprecated")) reportError(message, ...rest);
};

async function render(t, element) {
  let root;
  await act(async () => { root = create(element); });
  t.after(() => act(async () => root.unmount()));
  return root;
}

const buttons = (root) => root.root.findAllByType("button");
const label = (button) => button.children.join("");
const click = (button) => act(async () => { await button.props.onClick(); });

async function renderProvider(t, userAgent, props = {}) {
  const window = fakeWindow();
  stubGlobals(t, { window, navigator: { userAgent } });
  let auth;
  const Probe = () => { auth = useCpAuth(); return null; };
  const root = await render(t, h(StrictMode, null, h(CpAuthProvider, props, h(Probe))));
  return { root, window, auth: () => auth };
}

test("guardOAuth proceeds in regular browsers and for ungated providers", async (t) => {
  const { auth } = await renderProvider(t, UA.iosSafari);
  assert.equal(auth().guardOAuth("google"), "proceed");
  stubGlobals(t, { navigator: { userAgent: UA.iosThreads } });
  assert.equal(auth().guardOAuth("kakao"), "proceed");
  assert.equal(auth().inAppInfo, null);
});

test("guardOAuth shows the modal on iOS and dismissInApp hides it", async (t) => {
  const { root, auth } = await renderProvider(t, UA.iosThreads);
  let result;
  await act(async () => { result = auth().guardOAuth("google"); });
  assert.equal(result, "blocked");
  assert.equal(auth().inAppInfo.appName, "Threads");
  assert.equal(root.root.findAllByProps({ role: "dialog" }).length, 1);
  await act(async () => auth().dismissInApp());
  assert.equal(auth().inAppInfo, null);
  assert.equal(root.root.findAllByProps({ role: "dialog" }).length, 0);
});

test("guardOAuth escapes to Chrome on Android", async (t) => {
  const { window, auth } = await renderProvider(t, UA.androidInstagram);
  assert.equal(auth().guardOAuth("apple"), "redirected");
  assert.match(window.location.href, /^intent:\/\/product\.example\.test\/login/);
});

test("strict and gatedProviders are honoured", async (t) => {
  const { auth } = await renderProvider(t, UA.iosUnknownWebview, { strict: false, gatedProviders: ["kakao"] });
  assert.equal(auth().guardOAuth("kakao"), "proceed");
  assert.equal(auth().guardOAuth("google"), "proceed");
});

test("useCpAuth outside the provider throws", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const Orphan = () => { useCpAuth(); return null; };
  await assert.rejects(async () => { await act(async () => { create(h(Orphan)); }); }, /inside a <CpAuthProvider>/);
});

test("InAppBrowserModal renders without a window", async (t) => {
  const root = await render(t, h(InAppBrowserModal, { info: detectInAppBrowser(UA.iosKakao), onClose() {} }));
  assert.equal(root.root.findByType("h2").children.join(""), "KakaoTalk 앱 안에서 열려 있습니다");
});

test("InAppBrowserModal offers Chrome on Android and honours copy overrides", async (t) => {
  const window = fakeWindow();
  stubGlobals(t, { window });
  let closed = 0;
  const root = await render(t, h(InAppBrowserModal, {
    info: detectInAppBrowser(UA.androidInstagram),
    onClose: () => { closed += 1; },
    targetUrl: "https://product.example.test/target",
    copy: { openChrome: "Open", close: "Close" },
  }));
  assert.deepEqual(buttons(root).map(label), ["Open", "주소 복사하기", "Close"]);
  await click(buttons(root)[0]);
  assert.match(window.location.href, /^intent:\/\/product\.example\.test\/target#Intent/);
  await click(buttons(root)[2]);
  await act(async () => root.root.findByProps({ role: "dialog" }).props.onClick());
  assert.equal(closed, 2);
});

test("InAppBrowserModal copies the address and resets its label", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let copied;
  stubGlobals(t, {
    window: fakeWindow(),
    navigator: { clipboard: { writeText: async (text) => { copied = text; } } },
  });
  const root = await render(t, h(InAppBrowserModal, { info: detectInAppBrowser(UA.iosKakao), onClose() {} }));
  await click(buttons(root)[0]);
  assert.equal(copied, "https://product.example.test/login?next=1");
  assert.equal(label(buttons(root)[0]), "복사 완료 — Safari에 붙여넣어 주세요");
  await act(async () => t.mock.timers.tick(2200));
  assert.equal(label(buttons(root)[0]), "주소 복사하기");
});

test("InAppBrowserModal shows the address instead of claiming a failed copy worked", async (t) => {
  const area = { style: {}, select() {} };
  stubGlobals(t, {
    window: fakeWindow(),
    navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    document: { createElement: () => area, body: { appendChild() {}, removeChild() {} }, execCommand: () => false },
  });
  const root = await render(t, h(InAppBrowserModal, { info: detectInAppBrowser(UA.iosKakao), onClose() {} }));
  await click(buttons(root)[0]);
  assert.equal(label(buttons(root)[0]), "주소 복사하기");
  assert.ok(root.root.findAllByType("p").some((p) => p.children.join("") === "https://product.example.test/login?next=1"));
});

test("InAppBrowserModal falls back to execCommand", async (t) => {
  const area = { style: {}, select() {} };
  stubGlobals(t, {
    window: fakeWindow(),
    navigator: {},
    document: { createElement: () => area, body: { appendChild() {}, removeChild() {} }, execCommand: () => true },
  });
  const root = await render(t, h(InAppBrowserModal, { info: detectInAppBrowser(UA.iosKakao), onClose() {} }));
  await click(buttons(root)[0]);
  assert.equal(area.value, "https://product.example.test/login?next=1");
  assert.equal(label(buttons(root)[0]), "복사 완료 — Safari에 붙여넣어 주세요");
});

test("closing the modal cancels its pending label reset", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clear = t.mock.method(globalThis, "clearTimeout");
  stubGlobals(t, { window: fakeWindow(), navigator: { clipboard: { writeText: async () => undefined } } });
  let root;
  await act(async () => { root = create(h(InAppBrowserModal, { info: detectInAppBrowser(UA.iosKakao), onClose() {} })); });
  await click(buttons(root)[0]);
  const before = clear.mock.callCount();
  await act(async () => root.unmount());
  assert.ok(clear.mock.callCount() > before);
});

test("both React modules are marked as client components", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const file of ["CpAuthProvider.js", "components/InAppBrowserModal.js"]) {
    const source = await readFile(new URL(`../dist/react/${file}`, import.meta.url), "utf8");
    assert.match(source.replace(/^\s*\/\/.*$/gm, "").trimStart(), /^"use client";/, file);
  }
});
