// Backend helpers for product servers (Node / Express / Next API routes /
// Fastify / etc.). Wraps cp-auth's REST API so individual products don't
// have to maintain their own httpx/fetch wrappers around the same endpoints.
//
// Typical flow:
//   1. Your callback route receives `code` from cp-auth's hosted login
//   2. Exchange it at `/oauth/token` (any OAuth library) → access token
//   3. getUserInfo(accessToken) → sub / email / phone
//   4. Your DB: find or create the local user by its cp_user_id mapping
//   5. Mint your own session.
// Products that use CpAuthClient sessions verify them with /jwt instead.
import { CpAuthHttp, resolveFetch, trimTrailingSlash } from "./http.js";
const DEFAULT_AUTH_URL = "https://auth.cp-platform.com";
export class CpServerApiError extends Error {
    status;
    detail;
    constructor(status, detail) {
        super(`[cp-auth ${status}] ${detail}`);
        this.status = status;
        this.detail = detail;
    }
}
export class CpServerClient {
    http;
    constructor(config = {}) {
        this.http = new CpAuthHttp(trimTrailingSlash(config.authUrl ?? DEFAULT_AUTH_URL), resolveFetch(config.fetch, "CpServerClient"), (status, detail) => new CpServerApiError(status, detail));
    }
    /**
     * Exchange the `code` returned by cp-auth's OAuth callback for a token
     * set. For provider=google / kakao the cp-auth server handled PKCE
     * internally — pass codeVerifier only for email/magic-link flows where
     * the SDK generated it in-browser.
     *
     * @deprecated cp-auth no longer serves `/auth/oauth/exchange`; every call
     * rejects with 404. Exchange codes at `/oauth/token` instead — see
     * "Social login" in the README.
     */
    async exchangeOAuthCode(code, codeVerifier) {
        return this.http.post("/auth/oauth/exchange", {
            code,
            ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
        });
    }
    /**
     * Refresh a cp-auth session (login / signup / email verification). Refresh
     * tokens issued by `/oauth/token` are renewed at that endpoint instead.
     * Each refresh token works once, so this waits up to 5 minutes for the answer.
     */
    async refreshToken(refreshToken) {
        return this.http.refresh(refreshToken);
    }
    /**
     * Fetch the user info associated with an access token from `/oauth/token`
     * (session tokens are rejected — verify those with verifyCpJwt). Backends
     * usually call this once on first sight of a new cp_user_id to populate
     * their own user row.
     */
    async getUserInfo(accessToken) {
        return this.http.getAuthorized("/oauth/userinfo", accessToken);
    }
    /** Revoke a session globally. Best-effort — failures are not catastrophic. */
    async logout(accessToken) {
        await this.http.logout(accessToken).catch(() => undefined);
    }
}
//# sourceMappingURL=server.js.map