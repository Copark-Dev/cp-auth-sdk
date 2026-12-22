export interface CpServerConfig {
    /** Defaults to https://auth.cp-platform.com. Override for staging/local. */
    authUrl?: string;
    /** Fetch implementation. Defaults to global fetch. Override for SSR
     *  contexts where a custom fetch is desirable (logging, retries). */
    fetch?: typeof fetch;
}
export interface CpTokenSet {
    access_token: string;
    refresh_token: string;
    token_type: "bearer";
    expires_in: number;
}
export interface CpUserInfo {
    /** The user's stable cp-auth identifier. */
    sub: string;
    email: string | null;
    phone: string | null;
    email_verified?: boolean;
    phone_verified?: boolean;
    nickname?: string | null;
    avatar_url?: string | null;
    /** Anything else the userinfo endpoint returns. */
    [key: string]: unknown;
}
export declare class CpServerApiError extends Error {
    status: number;
    detail: string;
    constructor(status: number, detail: string);
}
export declare class CpServerClient {
    private readonly http;
    constructor(config?: CpServerConfig);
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
    exchangeOAuthCode(code: string, codeVerifier?: string): Promise<CpTokenSet>;
    /**
     * Refresh a cp-auth session (login / signup / email verification). Refresh
     * tokens issued by `/oauth/token` are renewed at that endpoint instead.
     * Each refresh token works once, so this waits up to 5 minutes for the answer.
     */
    refreshToken(refreshToken: string): Promise<CpTokenSet>;
    /**
     * Fetch the user info associated with an access token from `/oauth/token`
     * (session tokens are rejected — verify those with verifyCpJwt). Backends
     * usually call this once on first sight of a new cp_user_id to populate
     * their own user row.
     */
    getUserInfo(accessToken: string): Promise<CpUserInfo>;
    /** Revoke a session globally. Best-effort — failures are not catastrophic. */
    logout(accessToken: string): Promise<void>;
}
//# sourceMappingURL=server.d.ts.map