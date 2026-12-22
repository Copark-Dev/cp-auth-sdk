import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChromeIntentUrl, detectInAppBrowser } from "../dist/index.js";
import { UA } from "./helpers.mjs";

const NORMAL = { isInApp: false, appName: null, unknownInApp: false };

test("names known in-app browsers", () => {
  const cases = [
    [UA.androidInstagram, "Instagram", true, false],
    [UA.iosThreads, "Threads", false, true],
    [UA.iosKakao, "KakaoTalk", false, true],
    [UA.androidWebview, "WebView", true, false],
  ];
  for (const [ua, appName, isAndroid, isIOS] of cases) {
    assert.deepEqual(detectInAppBrowser(ua), { isInApp: true, appName, isAndroid, isIOS, unknownInApp: false });
  }
});

test("regular browsers pass by default", () => {
  for (const name of ["iosSafari", "iosChrome", "androidChrome", "androidTabletChrome", "androidSamsung", "desktopChrome"]) {
    const info = detectInAppBrowser(UA[name]);
    assert.deepEqual({ ...info, isAndroid: undefined, isIOS: undefined }, { ...NORMAL, isAndroid: undefined, isIOS: undefined }, name);
  }
});

test("strict mode flags unknown mobile webviews only", () => {
  assert.equal(detectInAppBrowser(UA.iosUnknownWebview).isInApp, false);
  assert.deepEqual(detectInAppBrowser(UA.iosUnknownWebview, { strict: true }), {
    isInApp: true, appName: null, isAndroid: false, isIOS: true, unknownInApp: true,
  });
  for (const name of ["iosSafari", "iosFirefox", "iosEdge", "androidChrome", "androidSamsung", "androidFirefox", "desktopChrome"]) {
    assert.equal(detectInAppBrowser(UA[name], { strict: true }).isInApp, false, name);
  }
});

test("a missing user agent is not an in-app browser", () => {
  for (const ua of ["", undefined, null]) {
    assert.deepEqual(detectInAppBrowser(ua, { strict: true }), { ...NORMAL, isAndroid: false, isIOS: false });
  }
});

test("detection stays linear on hostile user agents", () => {
  const hostile = ["Android Version/1.", "Android Chrome/1.1 Mobile ", "iPhone NAVER(", "Android ; wv"]
    .map((part) => part.repeat(20_000));
  hostile.push(`iPhone Version/${"1.".repeat(200_000)}`);
  const started = performance.now();
  for (const ua of hostile) detectInAppBrowser(ua, { strict: true });
  assert.ok(performance.now() - started < 2_000);
});

test("buildChromeIntentUrl keeps host, port, path and query", () => {
  assert.equal(
    buildChromeIntentUrl("https://product.example.test:8443/a/b?x=1&y=%23Intent;end#section"),
    "intent://product.example.test:8443/a/b?x=1&y=%23Intent;end#Intent;scheme=https;package=com.android.chrome;end",
  );
  assert.throws(() => buildChromeIntentUrl("not a url"), TypeError);
});

test("strict mode accepts Chrome on iOS and on Android tablets", () => {
  for (const name of ["iosChrome", "androidTabletChrome"]) {
    assert.equal(detectInAppBrowser(UA[name], { strict: true }).isInApp, false, name);
  }
});

test("strict mode still flags tablet webviews", () => {
  const flagged = UA.androidTabletChrome.replace("SM-X710)", "SM-X710; wv)");
  const unflagged = UA.androidTabletChrome.replace("Chrome/", "Version/4.0 Chrome/");
  assert.equal(detectInAppBrowser(flagged, { strict: true }).isInApp, true);
  assert.equal(detectInAppBrowser(unflagged, { strict: true }).isInApp, true);
});
