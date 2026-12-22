import assert from "node:assert/strict";
import { test } from "node:test";
import { createStorage } from "../dist/storage.js";
import { FakeLocalStorage, fakeWindow, stubGlobals } from "./helpers.mjs";

class FullLocalStorage extends FakeLocalStorage {
  constructor(writesLeft) {
    super();
    this.writesLeft = writesLeft;
  }
  setItem(key, value) {
    if (this.writesLeft-- <= 0) throw new DOMException("quota", "QuotaExceededError");
    super.setItem(key, value);
  }
}

const read = (s) => [s.getAccess(), s.getRefresh(), s.getExpiresAt() !== null];

test("both built-in storages round-trip and clear a session", (t) => {
  stubGlobals(t, { window: fakeWindow() });
  for (const kind of ["memory", "localStorage"]) {
    const storage = createStorage(kind);
    assert.deepEqual(read(storage), [null, null, false], kind);
    storage.set("a", "r", 3600);
    assert.deepEqual(read(storage), ["a", "r", true], kind);
    storage.clear();
    assert.deepEqual(read(storage), [null, null, false], kind);
  }
});

test("a custom adapter is used as is", () => {
  const adapter = { getAccess() {}, getRefresh() {}, getExpiresAt() {}, set() {}, clear() {} };
  assert.equal(createStorage(adapter), adapter);
});

test("storing a session without a refresh token drops the previous account's", (t) => {
  stubGlobals(t, { window: fakeWindow() });
  for (const kind of ["memory", "localStorage"]) {
    const storage = createStorage(kind);
    storage.set("user-a", "user-a-refresh", 3600);
    storage.set("user-b", undefined, 3600);
    assert.deepEqual(read(storage), ["user-b", null, true], kind);
  }
});

test("blocked localStorage falls back to memory for the page's lifetime", (t) => {
  const window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  stubGlobals(t, { window });
  const storage = createStorage("localStorage");
  assert.deepEqual(read(storage), [null, null, false]);
  storage.set("a", "r", 3600);
  assert.deepEqual(read(storage), ["a", "r", true]);
  storage.clear();
  assert.deepEqual(read(storage), [null, null, false]);
});

test("a write that fails halfway never mixes two accounts", (t) => {
  const localStorage = new FullLocalStorage(4);
  stubGlobals(t, { window: { localStorage } });
  const storage = createStorage("localStorage");
  storage.set("user-a", "user-a-refresh", 3600);
  storage.set("user-b", "user-b-refresh", 3600);
  assert.deepEqual(read(storage), ["user-b", "user-b-refresh", true]);
  assert.equal(localStorage.size, 0);
});

test("a tab in memory mode leaves localStorage to the other tabs", (t) => {
  const localStorage = new FullLocalStorage(0);
  stubGlobals(t, { window: { localStorage } });
  const thisTab = createStorage("localStorage");
  thisTab.set("user-a", "user-a-refresh", 3600);
  localStorage.writesLeft = Infinity;
  const otherTab = createStorage("localStorage");
  otherTab.set("user-b", "user-b-refresh", 3600);

  thisTab.set("user-a-2", "user-a-refresh-2", 3600);
  assert.deepEqual(read(thisTab), ["user-a-2", "user-a-refresh-2", true]);
  assert.deepEqual(read(otherTab), ["user-b", "user-b-refresh", true]);
  thisTab.clear();
  assert.deepEqual(read(thisTab), [null, null, false]);
  assert.deepEqual(read(otherTab), ["user-b", "user-b-refresh", true]);
});
