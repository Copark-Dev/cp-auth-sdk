export declare function trimTrailingSlash(url: string): string;
export declare function resolveFetch(custom: typeof fetch | undefined, clientName: string): typeof fetch;
/**
 * Bound a request, body included, so a stalled connection cannot hang the
 * caller. AbortSignal.timeout() would do, but React Native does not have it.
 */
export declare function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>;
/** cp-auth's REST surface as used by both the browser and the server client. */
export declare class CpAuthHttp {
    private readonly authUrl;
    private readonly fetchImpl;
    private readonly createError;
    constructor(authUrl: string, fetchImpl: typeof fetch, createError: (status: number, detail: string) => Error);
    post<T>(path: string, body: unknown): Promise<T>;
    getAuthorized<T>(path: string, accessToken: string): Promise<T>;
    /** Any HTTP status counts as done; only a network failure rejects. */
    logout(accessToken: string): Promise<void>;
    requestJson<T>(path: string, init: RequestInit): Promise<T>;
    private send;
}
//# sourceMappingURL=http.d.ts.map