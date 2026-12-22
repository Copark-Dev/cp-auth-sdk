// Thin client around cp-auth's REST API. Lives on the product domain
// (your-product.example.com, another-product.example.com, ...) and calls auth.cp-platform.com
// directly. Cross-origin cookies don't reach us, so tokens are returned
// in the response body and stashed via the storage layer.

import type {
  CpAuthConfig,
  OAuthProvider,
  SignupResult,
  TokenResponse,
  CpAuthUser,
} from "./types.js";
import { createStorage, type TokenStorage } from "./storage.js";
import { detectInAppBrowser, buildChromeIntentUrl } from "./in-app-browser.js";
import { CpAuthHttp, trimTrailingSlash, waitBriefly } from "./http.js";

const REFRESH_SKEW_MS = 60_000; // refresh 1 min before expiry

// Answers that mean "this refresh token is dead". Anything else (offline,
// timeout, 429, 5xx, a proxy's error page) is temporary and keeps the session.
const REFRESH_REJECTED_STATUSES = [400, 401, 403, 422];

type StoredSession = { access: string; refresh: string | null };

/** `adopted` is false when another session had taken over the storage. */
type RotatedSession = StoredSession & { adopted: boolean };

/** cp-auth wraps the profile as `{ user, license, services }`. */
type MeEnvelope = {
  user: Omit<CpAuthUser, "app_metadata" | "user_metadata">;
};

class CpAuthApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(`[cp-auth ${status}] ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

function isRefreshRejected(e: unknown): boolean {
  return (
    e instanceof CpAuthApiError && REFRESH_REJECTED_STATUSES.includes(e.status)
  );
}

/** The session a cp-auth token belongs to. Read, not verified: for comparing only. */
function sessionIdOf(accessToken: string): string | null {
  try {
    const payload = accessToken
      .split(".")[1]
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const { session_id } = JSON.parse(atob(payload)) as {
      session_id?: unknown;
    };
    return typeof session_id === "string" ? session_id : null;
  } catch {
    return null;
  }
}

/** Refreshing replaces both tokens but not the session id. */
function isSameSession(accessA: string, accessB: string): boolean {
  if (accessA === accessB) return true;
  const id = sessionIdOf(accessA);
  return id !== null && id === sessionIdOf(accessB);
}

export class CpAuthClient {
  private readonly http: CpAuthHttp;
  private readonly productOrigin: string;
  private readonly storage: TokenStorage;
  private rotation: {
    refreshToken: string;
    result: Promise<RotatedSession | null>;
  } | null = null;
  /** The last refresh this client stored, so logout recognises its own session. */
  private renewal: { from: string; access: string } | null = null;

  constructor(config: CpAuthConfig) {
    this.http = new CpAuthHttp(
      trimTrailingSlash(config.authUrl),
      (input, init) => fetch(input, init),
      (status, detail) => new CpAuthApiError(status, detail),
    );
    // React Native has `window` but no `window.location`.
    this.productOrigin =
      config.productOrigin ??
      (typeof window !== "undefined" ? (window.location?.origin ?? "") : "");
    this.storage = createStorage(config.storage ?? "localStorage");
  }

  // ─── Token lifecycle ───────────────────────────────────────────────

  getAccessToken(): string | null {
    return this.storage.getAccess();
  }

  isLoggedIn(): boolean {
    const t = this.storage.getAccess();
    const exp = this.storage.getExpiresAt();
    if (!t || !exp) return false;
    return Date.now() < exp;
  }

  /** Returns a valid access token, refreshing if it expires soon. */
  async ensureAccessToken(): Promise<string | null> {
    const t = this.storage.getAccess();
    if (!t) return null;
    if (!this.expiresSoon()) return t;
    const rt = this.storage.getRefresh();
    const rotated = rt ? await waitBriefly(this.rotate(rt)) : null;
    if (rotated?.adopted) return rotated.access;
    // Not refreshed, but the stored session may still be usable: a temporary
    // failure inside the skew window, or a login / another tab that got there first.
    return this.isLoggedIn() ? this.storage.getAccess() : null;
  }

  private expiresSoon(): boolean {
    const exp = this.storage.getExpiresAt();
    return !exp || Date.now() >= exp - REFRESH_SKEW_MS;
  }

  /** Coalesces concurrent attempts to avoid burning the refresh token. */
  private rotate(refreshToken: string): Promise<RotatedSession | null> {
    if (this.rotation?.refreshToken === refreshToken)
      return this.rotation.result;
    const result = this.requestRotation(refreshToken).finally(() => {
      if (this.rotation?.result === result) this.rotation = null;
    });
    this.rotation = { refreshToken, result };
    return result;
  }

  /**
   * The stored refresh token is compared again after the request: a logout, a
   * new login or another tab may have replaced the session meanwhile, and the
   * replacement must survive whatever this request answers.
   */
  private async requestRotation(rt: string): Promise<RotatedSession | null> {
    try {
      const tr = await this.http.refresh<TokenResponse>(rt);
      if (!tr.access_token) return null;
      const refresh = tr.refresh_token ?? rt;
      const adopted = this.storage.getRefresh() === rt;
      if (adopted) {
        this.storage.set(tr.access_token, refresh, tr.expires_in);
        this.renewal = { from: rt, access: tr.access_token };
      }
      return { access: tr.access_token, refresh, adopted };
    } catch (e) {
      if (isRefreshRejected(e) && this.storage.getRefresh() === rt)
        this.storage.clear();
      return null;
    }
  }

  /**
   * A second-factor challenge answers 200 without tokens. The earlier session
   * is dropped too, so the client cannot keep acting as the previous account.
   */
  private startSession(tr: TokenResponse): void {
    if (tr.access_token)
      this.storage.set(tr.access_token, tr.refresh_token, tr.expires_in);
    else this.storage.clear();
  }

  // ─── Auth flows ────────────────────────────────────────────────────

  /**
   * Accounts with a second factor resolve to `{ mfa_required, mfa_token }`
   * instead of tokens; no session is stored — check `isLoggedIn()`.
   */
  async login(email: string, password: string): Promise<TokenResponse> {
    const tr = await this.http.post<TokenResponse>("/auth/login", {
      email,
      password,
    });
    this.startSession(tr);
    return tr;
  }

  async signup(args: {
    email: string;
    password: string;
    phone: string;
    phone_consent: boolean;
    nickname?: string;
  }): Promise<SignupResult> {
    const raw = await this.http.post<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      message?: string;
    }>("/auth/signup", args);

    if (raw.access_token) {
      this.storage.set(
        raw.access_token,
        raw.refresh_token,
        raw.expires_in ?? 3600,
      );
      return {
        status: "authenticated",
        access_token: raw.access_token,
        refresh_token: raw.refresh_token,
        token_type: "bearer",
        expires_in: raw.expires_in ?? 3600,
      };
    }
    return {
      status: "verification_required",
      email: args.email,
      message: raw.message,
    };
  }

  /**
   * Ends the session that is stored when this is called. A login that happens
   * while it runs, here or in another tab, is neither revoked nor cleared.
   */
  async logout(): Promise<void> {
    const access = this.storage.getAccess();
    if (!access) {
      this.storage.clear();
      return;
    }
    const refresh = this.storage.getRefresh();
    let session: StoredSession = { access, refresh };
    try {
      // cp-auth revokes the session only for a live token. Without one the
      // expired token is still sent, so being offline rejects as usual.
      if (!this.isLoggedIn() && refresh)
        session = (await waitBriefly(this.rotate(refresh))) ?? session;
      await this.http.logout(session.access);
    } finally {
      if (this.isStillStored(session.access, refresh)) this.storage.clear();
    }
  }

  /** Whether the stored tokens belong to the session that had these tokens. */
  private isStillStored(access: string, refresh: string | null): boolean {
    const stored = this.storage.getAccess();
    if (!stored) return false;
    const renewedHere =
      this.renewal?.access === stored && this.renewal.from === refresh;
    return renewedHere || isSameSession(stored, access);
  }

  async getMe(): Promise<CpAuthUser> {
    const t = await this.ensureAccessToken();
    if (!t) throw new CpAuthApiError(401, "Not authenticated");
    const body = await this.http.getAuthorized<CpAuthUser | MeEnvelope>(
      "/auth/me",
      t,
    );
    if (!("user" in body)) return body;
    return { app_metadata: {}, user_metadata: {}, ...body, ...body.user };
  }

  async requestPasswordReset(email: string): Promise<void> {
    await this.http.post("/auth/password/reset", { email });
  }

  async confirmPasswordReset(
    token: string,
    newPassword: string,
  ): Promise<void> {
    await this.http.post("/auth/password/reset/confirm", {
      token,
      new_password: newPassword,
    });
  }

  async verifyEmail(
    token: string,
    type: string = "signup",
  ): Promise<TokenResponse> {
    const tr = await this.http.post<TokenResponse>("/auth/email-verify", {
      token,
      type,
    });
    this.startSession(tr);
    return tr;
  }

  // ─── OAuth ─────────────────────────────────────────────────────────

  /**
   * Kick off an OAuth login. Three modes when an in-app browser is
   * detected and the provider is one Google blocks (google/apple):
   *
   *   - `onInApp: "modal"` (default) — return `{ blocked: true, info }`
   *     so the caller can show <InAppBrowserModal/> or equivalent UI.
   *   - `onInApp: "auto-escape"` — on Android, navigate the page
   *     immediately to a Chrome intent URL so the user lands in Chrome
   *     without seeing any modal. iOS falls back to `blocked: true`
   *     because Apple blocks programmatic Safari escape. Saves user
   *     from one extra tap on Android (the most common case).
   *   - `onInApp: "ignore"` — opt out of the gate entirely. Useful for
   *     test fixtures and native apps where in-app detection doesn't
   *     apply (SFSafariViewController / Custom Tabs handle OAuth fine).
   *
   * Kakao never triggers the gate (works in-app on iOS via
   * SFSafariViewController and on Android via Custom Tabs).
   *
   * Set `strict: true` to also catch unknown in-app webviews not in
   * the blacklist (Toss / Coupang / less common banks / Discord on
   * older builds / etc.). Default off to avoid false positives on
   * fringe-but-legitimate browsers.
   *
   * @deprecated cp-auth no longer serves `/auth/oauth/url`, so every call
   * that passes the gate rejects with 404. Use the hosted OpenID Connect
   * flow instead — see "Social login" in the README.
   */
  async startOAuth(
    provider: OAuthProvider,
    redirectPathOrOpts:
      | string
      | {
          redirectPath?: string;
          onInApp?: "modal" | "auto-escape" | "ignore";
          strict?: boolean;
        } = "/auth/callback",
  ): Promise<
    | { blocked: true; info: ReturnType<typeof detectInAppBrowser> }
    | { blocked: false; url: string }
    | { blocked: false; redirected: true } // auto-escape on Android
  > {
    const opts =
      typeof redirectPathOrOpts === "string"
        ? { redirectPath: redirectPathOrOpts }
        : redirectPathOrOpts;
    const redirectPath = opts.redirectPath ?? "/auth/callback";
    const onInApp = opts.onInApp ?? "modal";

    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const info = detectInAppBrowser(ua, { strict: opts.strict ?? false });
    const isBlockedProvider = provider === "google" || provider === "apple";

    if (info.isInApp && isBlockedProvider && onInApp !== "ignore") {
      // Android: try to escape to Chrome directly so the user doesn't
      // need to interact with a modal. Works whenever Android-with-Chrome
      // is installed (~99% of Korean Android users).
      if (
        onInApp === "auto-escape" &&
        info.isAndroid &&
        typeof window !== "undefined"
      ) {
        window.location.href = buildChromeIntentUrl(window.location.href);
        return { blocked: false, redirected: true };
      }
      return { blocked: true, info };
    }

    const callbackUrl = `${this.productOrigin}${redirectPath}`;
    const { url } = await this.http.requestJson<{ url: string }>(
      `/auth/oauth/url?provider=${provider}&redirect_url=${encodeURIComponent(callbackUrl)}`,
      { method: "POST" },
    );
    return { blocked: false, url };
  }

  /** Convenience for forcing an Android-in-app caller out to Chrome. */
  buildChromeIntent(href?: string): string {
    const resolved =
      href ?? (typeof window !== "undefined" ? window.location.href : "");
    if (!resolved) {
      throw new Error(
        "buildChromeIntent: no href available — pass one explicitly when running outside a browser (React Native, Node, etc.)",
      );
    }
    return buildChromeIntentUrl(resolved);
  }
}

export { CpAuthApiError };
