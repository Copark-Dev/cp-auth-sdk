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
class MemoryBacked {
    access = null;
    refresh = null;
    expiresAt = null;
    getAccess() {
        return this.access;
    }
    getRefresh() {
        return this.refresh;
    }
    getExpiresAt() {
        return this.expiresAt;
    }
    set(access, refresh, expiresIn) {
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
class LocalStorageBacked {
    // Holds the session once the browser has refused a write (blocked storage,
    // quota), so signing in still works until the page is closed. From then on
    // localStorage belongs to the other tabs and is left alone.
    fallback = null;
    getAccess() {
        return this.fallback ? this.fallback.getAccess() : this.read(ACCESS_KEY);
    }
    getRefresh() {
        return this.fallback ? this.fallback.getRefresh() : this.read(REFRESH_KEY);
    }
    getExpiresAt() {
        if (this.fallback)
            return this.fallback.getExpiresAt();
        const v = this.read(EXPIRY_KEY);
        return v ? parseInt(v, 10) : null;
    }
    set(access, refresh, expiresIn) {
        if (this.fallback)
            return this.fallback.set(access, refresh, expiresIn);
        try {
            window.localStorage.setItem(ACCESS_KEY, access);
            if (refresh)
                window.localStorage.setItem(REFRESH_KEY, refresh);
            else
                window.localStorage.removeItem(REFRESH_KEY);
            window.localStorage.setItem(EXPIRY_KEY, String(Date.now() + expiresIn * 1000));
        }
        catch {
            // Drop everything: a write that failed halfway must not leave the new
            // access token next to the previous account's refresh token.
            this.removeStored();
            this.fallback = new MemoryBacked();
            this.fallback.set(access, refresh, expiresIn);
        }
    }
    clear() {
        if (this.fallback)
            this.fallback.clear();
        else
            this.removeStored();
    }
    removeStored() {
        try {
            window.localStorage.removeItem(ACCESS_KEY);
            window.localStorage.removeItem(REFRESH_KEY);
            window.localStorage.removeItem(EXPIRY_KEY);
        }
        catch {
            /* blocked storage has nothing to remove */
        }
    }
    read(key) {
        try {
            return window.localStorage.getItem(key);
        }
        catch {
            return null;
        }
    }
}
export function createStorage(spec) {
    if (typeof spec === "object" && spec !== null)
        return spec;
    if (spec === "memory" || typeof window === "undefined")
        return new MemoryBacked();
    return new LocalStorageBacked();
}
//# sourceMappingURL=storage.js.map