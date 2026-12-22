// Request plumbing shared by the REST clients. Internal: not reachable through
// the package's export map.

const REQUEST_TIMEOUT_MS = 30_000;

// Refresh tokens are single-use: giving up on a refresh the server has already
// done leaves us with a used token, and sending that again ends the session as
// stolen. Still finite, because React Native on Android never gives up itself.
const REFRESH_TIMEOUT_MS = 300_000;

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
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const reason = new Error(`Request timed out after ${timeoutMs / 1000}s`);
    reason.name = "TimeoutError";
    controller.abort(reason);
  }, timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Wait for `work` as long as for any request; `null` when it takes longer. */
export async function waitBriefly<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const giveUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, giveUp]);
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

  post<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
    return this.requestJson<T>(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );
  }

  refresh<T>(refreshToken: string): Promise<T> {
    return this.post<T>(
      "/auth/refresh",
      { refresh_token: refreshToken },
      REFRESH_TIMEOUT_MS,
    );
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

  requestJson<T>(
    path: string,
    init: RequestInit,
    timeoutMs?: number,
  ): Promise<T> {
    return withTimeout(async (signal) => {
      const r = await this.send(path, { ...init, signal });
      if (!r.ok) throw this.createError(r.status, await readDetail(r));
      return (await r.json()) as T;
    }, timeoutMs);
  }

  private send(path: string, init: RequestInit): Promise<Response> {
    // Called unbound: browsers and edge runtimes reject fetch with a foreign `this`.
    const { fetchImpl } = this;
    return fetchImpl(`${this.authUrl}${path}`, init);
  }
}
