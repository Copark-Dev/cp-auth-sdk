// Identity (adult / real-person) verification via CP Platform.
//
// Flow — the API key never leaves your server:
//   1. Server: startVerification({ userRef })     → { verificationId, txId, sdk }
//   2. Client: runIdentityVerification(sdk)        → PortOne browser SDK window
//              (or open `authUrl` when the provider is the test sandbox)
//   3. Server: confirmVerification(verificationId, { txId, userRef })
//              → { verified, isAdult, birthYear, ciHash, verifiedAt }
//
// Rules that matter:
//   - Always confirm on the server. The client-side SDK result is NOT proof —
//     CP re-checks with the provider on confirm.
//   - Keep the txId you got from startVerification server-side and use that
//     one on confirm; don't trust a txId sent back by the client.
//   - Pass userRef on confirm so a session started for one user can't be
//     completed for another (CP answers 403 USER_REF_MISMATCH).
//   - `ciHash` is stable per (person, app): use it for one-account-per-person
//     checks, never send it to the client.
//   - In production, reject results where `sandbox` is true or `mode` is
//     "test" — test mode always succeeds with deterministic fake identities.
import { resolveFetch, trimTrailingSlash, withTimeout } from "./http.js";
const DEFAULT_PAY_URL = "https://pay.cp-platform.com";
export class CpIdentityApiError extends Error {
    status;
    /** e.g. IDENTITY_NOT_CONFIGURED (503), USER_REF_MISMATCH (403), NOT_COMPLETED (409). */
    code;
    constructor(status, code, message) {
        super(`[cp-identity ${status} ${code}] ${message}`);
        this.status = status;
        this.code = code;
    }
}
/** Server-side client. Never ship the API key to a browser or app bundle. */
export class CpIdentityClient {
    payUrl;
    apiKey;
    fetchImpl;
    constructor(config) {
        if (!config.apiKey)
            throw new Error("CpIdentityClient: apiKey is required");
        this.apiKey = config.apiKey;
        this.payUrl = trimTrailingSlash(config.payUrl ?? DEFAULT_PAY_URL);
        this.fetchImpl = resolveFetch(config.fetch, "CpIdentityClient");
    }
    /**
     * Can this key complete a verification right now? Creates nothing. Use it to
     * switch your gate on automatically; in production don't count sandbox as available.
     */
    getAvailability() {
        return this.request("GET", "/identity/availability");
    }
    startVerification(input) {
        return this.request("POST", "/identity/verifications", input);
    }
    confirmVerification(verificationId, body) {
        return this.request("POST", `/identity/verifications/${encodeURIComponent(verificationId)}/confirm`, body);
    }
    getVerification(verificationId) {
        return this.request("GET", `/identity/verifications/${encodeURIComponent(verificationId)}`);
    }
    request(method, path, body) {
        // Called unbound: edge runtimes reject fetch with a foreign `this`.
        const { fetchImpl } = this;
        return withTimeout(async (signal) => {
            const r = await fetchImpl(`${this.payUrl}${path}`, {
                method,
                headers: {
                    "X-API-Key": this.apiKey,
                    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
                signal,
            });
            if (!r.ok)
                throw await toIdentityError(r);
            return (await r.json());
        });
    }
}
async function toIdentityError(r) {
    let code = "HTTP_ERROR";
    let message = r.statusText;
    try {
        const { detail } = (await r.json());
        if (typeof detail === "string") {
            message = detail;
        }
        else if (detail && typeof detail === "object") {
            const d = detail;
            if (typeof d.code === "string")
                code = d.code;
            if (typeof d.message === "string")
                message = d.message;
        }
    }
    catch {
        /* non-JSON body */
    }
    return new CpIdentityApiError(r.status, code, message);
}
const SCRIPT_TIMEOUT_MS = 30_000;
const UNSAFE_PROTOCOLS = ["javascript:", "data:", "vbscript:"];
const getPortOne = () => window.PortOne;
/** Safe to call while the same script is still loading; a failure can be retried. */
function loadScript(src) {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing && getPortOne())
        return Promise.resolve();
    return new Promise((resolve, reject) => {
        const s = existing ?? document.createElement("script");
        const fail = () => {
            clearTimeout(timer);
            s.remove(); // a dead tag would swallow the next attempt
            reject(new Error(`failed to load ${src}`));
        };
        const timer = setTimeout(fail, SCRIPT_TIMEOUT_MS);
        s.addEventListener("load", () => {
            clearTimeout(timer);
            resolve();
        });
        s.addEventListener("error", fail);
        if (existing)
            return;
        s.src = src;
        s.async = true;
        document.head.appendChild(s);
    });
}
/**
 * Browser only. Runs the provider window for a verification started on your
 * server. For the test sandbox (`authUrl` set, no `sdk`) it navigates to
 * `authUrl`. The returned outcome is a UX hint — confirm on the server.
 */
export async function runIdentityVerification(start) {
    if (typeof window === "undefined") {
        throw new Error("runIdentityVerification must run in a browser");
    }
    if (start.provider === "portone" && start.sdk?.params) {
        await loadScript(start.sdk.scriptUrl);
        const portone = getPortOne();
        if (!portone)
            throw new Error("PortOne SDK did not load");
        const res = await portone.requestIdentityVerification(start.sdk.params);
        if (res === undefined)
            return { completed: false, redirected: true };
        if (res.code)
            return { completed: false, code: res.code, message: res.message };
        return { completed: true };
    }
    if (start.authUrl) {
        const { protocol } = new URL(start.authUrl, window.location.href);
        if (UNSAFE_PROTOCOLS.includes(protocol))
            throw new Error("unsafe authUrl");
        window.location.assign(start.authUrl);
        return { completed: false, redirected: true };
    }
    throw new Error(`unsupported identity provider for the browser helper: ${start.provider}`);
}
//# sourceMappingURL=identity.js.map