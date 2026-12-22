// Token storage abstraction. The default is localStorage on the web.
//
// React Native / Expo / Node / SSR contexts don't have localStorage — pass a
// custom adapter (e.g. one backed by AsyncStorage or expo-secure-store)
// via CpAuthConfig.storage. Anything that implements TokenStorage works.
// The interface is synchronous, so async stores need an in-memory cache
// hydrated at boot — see README.

const ACCESS_KEY = "cp_auth_access_token";
const REFRESH_KEY = "cp_auth_refresh_token";
const EXPIRY_KEY = "cp_auth_token_expires_at";

export interface TokenStorage {
  getAccess(): string | null;
  getRefresh(): string | null;
  getExpiresAt(): number | null;
  set(access: string, refresh: string | undefined, expiresIn: number): void;
  clear(): void;
}

class MemoryBacked implements TokenStorage {
  private access: string | null = null;
  private refresh: string | null = null;
  private expiresAt: number | null = null;
  getAccess() {
    return this.access;
  }
  getRefresh() {
    return this.refresh;
  }
  getExpiresAt() {
    return this.expiresAt;
  }
  set(access: string, refresh: string | undefined, expiresIn: number) {
    this.access = access;
    this.refresh = refresh ?? null;
    this.expiresAt = Date.now() + expiresIn * 1000;
  }
  clear() {
    this.access = null;
    this.refresh = null;
    this.expiresAt = null;
  }
}

class LocalStorageBacked implements TokenStorage {
  // Holds the session once the browser has refused a write (blocked storage,
  // quota), so signing in still works until the page is closed. From then on
  // localStorage belongs to the other tabs and is left alone.
  private fallback: MemoryBacked | null = null;

  getAccess() {
    return this.fallback ? this.fallback.getAccess() : this.read(ACCESS_KEY);
  }
  getRefresh() {
    return this.fallback ? this.fallback.getRefresh() : this.read(REFRESH_KEY);
  }
  getExpiresAt() {
    if (this.fallback) return this.fallback.getExpiresAt();
    const v = this.read(EXPIRY_KEY);
    return v ? parseInt(v, 10) : null;
  }
  set(access: string, refresh: string | undefined, expiresIn: number) {
    if (this.fallback) return this.fallback.set(access, refresh, expiresIn);
    try {
      window.localStorage.setItem(ACCESS_KEY, access);
      if (refresh) window.localStorage.setItem(REFRESH_KEY, refresh);
      else window.localStorage.removeItem(REFRESH_KEY);
      window.localStorage.setItem(
        EXPIRY_KEY,
        String(Date.now() + expiresIn * 1000),
      );
    } catch {
      // Drop everything: a write that failed halfway must not leave the new
      // access token next to the previous account's refresh token.
      this.removeStored();
      this.fallback = new MemoryBacked();
      this.fallback.set(access, refresh, expiresIn);
    }
  }
  clear() {
    if (this.fallback) this.fallback.clear();
    else this.removeStored();
  }

  private removeStored() {
    try {
      window.localStorage.removeItem(ACCESS_KEY);
      window.localStorage.removeItem(REFRESH_KEY);
      window.localStorage.removeItem(EXPIRY_KEY);
    } catch {
      /* blocked storage has nothing to remove */
    }
  }

  private read(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
}

export type StorageKind = "localStorage" | "memory";

export function createStorage(spec: StorageKind | TokenStorage): TokenStorage {
  if (typeof spec === "object" && spec !== null) return spec;
  if (spec === "memory" || typeof window === "undefined")
    return new MemoryBacked();
  return new LocalStorageBacked();
}
