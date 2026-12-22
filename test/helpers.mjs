// Shared fakes: a scripted fetch, a localStorage and the browser globals the SDK reads.

export const AUTH_URL = "https://auth.example.test";
export const PRODUCT_ORIGIN = "https://product.example.test";

export const TOKENS = {
  access_token: "access-1",
  refresh_token: "refresh-1",
  token_type: "bearer",
  expires_in: 3600,
};

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** `handler` gets each recorded call and returns a Response (or throws). */
export function recordingFetch(handler) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: init.method ?? "GET",
      headers: init.headers ?? {},
      body: init.body === undefined ? undefined : JSON.parse(init.body),
      signal: init.signal,
    };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { impl, calls };
}

export class FakeLocalStorage {
  #items = new Map();
  getItem(key) {
    return this.#items.has(key) ? this.#items.get(key) : null;
  }
  setItem(key, value) {
    this.#items.set(key, String(value));
  }
  removeItem(key) {
    this.#items.delete(key);
  }
  get size() {
    return this.#items.size;
  }
}

/** Replace globals for one test; restored through `t.after`. */
export function stubGlobals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
}

export function fakeWindow(overrides = {}) {
  return {
    location: { href: `${PRODUCT_ORIGIN}/login?next=1`, origin: PRODUCT_ORIGIN },
    localStorage: new FakeLocalStorage(),
    ...overrides,
  };
}

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko)";

export const UA = {
  iosSafari: `${IOS} Version/18.1 Mobile/15E148 Safari/604.1`,
  iosChrome: `${IOS} CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1`,
  iosFirefox: `${IOS} FxiOS/133.0 Mobile/15E148 Safari/605.1.15`,
  iosEdge: `${IOS} Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/604.1`,
  iosUnknownWebview: `${IOS} Mobile/15E148 SomeBank/4.2.0`,
  iosThreads: `${IOS} Mobile/22B83 Barcelona 358.0.0.27.109 (iPhone16,1; iOS 18_1; ko_KR)`,
  iosKakao: `${IOS} Mobile/15E148 KAKAOTALK 11.2.5`,
  androidChrome: `${ANDROID} Chrome/131.0.0.0 Mobile Safari/537.36`,
  androidTabletChrome:
    "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  androidSamsung: `${ANDROID} SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36`,
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
  androidInstagram: `${ANDROID} Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36 Instagram 359.0.0.59.89 Android`,
  androidWebview: "Mozilla/5.0 (Linux; Android 14; SM-S921N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  desktopChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

/** A fetch that never answers; it only settles when its signal aborts. */
export function hangingFetch() {
  return recordingFetch((call) => new Promise((_, reject) => {
    call.signal?.addEventListener("abort", () => reject(call.signal.reason));
  }));
}

/** Let already-queued promise callbacks run (works with mocked timers). */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
