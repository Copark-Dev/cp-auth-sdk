// Request plumbing shared by the REST clients. Internal: not reachable through
// the package's export map.

const REQUEST_TIMEOUT_MS = 30_000;

export function trimTrailingSlash(url: string): string {
  return url.replace(/\/$/, "");
}

export function resolveFetch(
  custom: typeof fetch | undefined,
  clientName: string,
): typeof fetch {
  const impl = custom ?? globalThis.fetch;
  if (!impl) {
    throw new Error(
      `${clientName}: global fetch is unavailable. Provide one via config.fetch.`,
    );
  }
  return impl;
}

/**
 * Bound a request, body included, so a stalled connection cannot hang the
 * caller. AbortSignal.timeout() would do, but React Native does not have it.
 */
export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const reason = new Error(
      `Request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`,
    );
    reason.name = "TimeoutError";
    controller.abort(reason);
  }, REQUEST_TIMEOUT_MS);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

function bearer(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` };
}

/** cp-auth sends `detail` as a string or as `{ code, message }`. */
async function readDetail(r: Response): Promise<string> {
  try {
    const { detail } = (await r.json()) as {
      detail?: string | { message?: unknown } | null;
    };
    if (typeof detail === "string") return detail;
    if (typeof detail?.message === "string") return detail.message;
  } catch {
    /* non-JSON body */
  }
  return r.statusText;
}

/** cp-auth's REST surface as used by both the browser and the server client. */
export class CpAuthHttp {
  constructor(
    private readonly authUrl: string,
    private readonly fetchImpl: typeof fetch,
    private readonly createError: (status: number, detail: string) => Error,
  ) {}

  post<T>(path: string, body: unknown): Promise<T> {
    return this.requestJson<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  getAuthorized<T>(path: string, accessToken: string): Promise<T> {
    return this.requestJson<T>(path, { headers: bearer(accessToken) });
  }

  /** Any HTTP status counts as done; only a network failure rejects. */
  async logout(accessToken: string): Promise<void> {
    await withTimeout((signal) =>
      this.send("/auth/logout", {
        method: "POST",
        headers: bearer(accessToken),
        signal,
      }),
    );
  }

  requestJson<T>(path: string, init: RequestInit): Promise<T> {
    return withTimeout(async (signal) => {
      const r = await this.send(path, { ...init, signal });
      if (!r.ok) throw this.createError(r.status, await readDetail(r));
      return (await r.json()) as T;
    });
  }

  private send(path: string, init: RequestInit): Promise<Response> {
    // Called unbound: browsers and edge runtimes reject fetch with a foreign `this`.
    const { fetchImpl } = this;
    return fetchImpl(`${this.authUrl}${path}`, init);
  }
}
