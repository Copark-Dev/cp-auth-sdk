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
import { CpAuthHttp, trimTrailingSlash } from "./http.js";

const REFRESH_SKEW_MS = 60_000; // refresh 1 min before expiry

// Answers that mean "this refresh token is dead". Anything else (offline,
// timeout, 429, 5xx, a proxy's error page) is temporary and keeps the session.
const REFRESH_REJECTED_STATUSES = [400, 401, 403, 422];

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

export class CpAuthClient {
  private readonly http: CpAuthHttp;
  private readonly productOrigin: string;
  private readonly storage: TokenStorage;
  private refreshInflight: Promise<string | null> | null = null;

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
    const exp = this.storage.getExpiresAt();
    if (!t) return null;
    if (exp && Date.now() < exp - REFRESH_SKEW_MS) return t;
    const refreshed = await this.refresh();
    if (refreshed) return refreshed;
    // Not refreshed, but the stored session may still be usable: a temporary
    // failure inside the skew window, or a login / another tab that got there first.
    return this.isLoggedIn() ? this.storage.getAccess() : null;
  }

  private refresh(): Promise<string | null> {
    // Coalesce concurrent refresh attempts to avoid burning the refresh token.
    if (this.refreshInflight) return this.refreshInflight;
    const rt = this.storage.getRefresh();
    if (!rt) return Promise.resolve(null);
    this.refreshInflight = this.rotate(rt).finally(() => {
      this.refreshInflight = null;
    });
    return this.refreshInflight;
  }

  /**
   * The stored refresh token is compared again after the request: a logout, a
   * new login or another tab may have replaced the session meanwhile, and the
   * replacement must survive whatever this request answers.
   */
  private async rotate(rt: string): Promise<string | null> {
    let tr: TokenResponse;
    try {
      tr = await this.http.post<TokenResponse>("/auth/refresh", {
        refresh_token: rt,
      });
    } catch (e) {
      if (isRefreshRejected(e) && this.storage.getRefresh() === rt)
        this.storage.clear();
      return null;
    }
    if (!tr.access_token || this.storage.getRefresh() !== rt) return null;
    this.storage.set(tr.access_token, tr.refresh_token ?? rt, tr.expires_in);
    return tr.access_token;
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

  async logout(): Promise<void> {
    try {
      // cp-auth revokes the session only for a live token, so refresh first:
      // otherwise the refresh token would outlive the logout on the server.
      const t = await this.ensureAccessToken();
      if (t) await this.http.logout(t);
    } finally {
      this.storage.clear();
    }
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
