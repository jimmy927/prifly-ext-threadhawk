/**
 * The page's way to its extension: `api/<path>` beside the page, answered as
 * JSON by the module's `panel` export. prifly turns a thrown error into HTTP
 * 500 `{error}` and answers 503 while the extension is not running, so any
 * answer that is not 2xx JSON, and any failed fetch, means the extension is
 * not answering; `onHealth` is told, and the shell draws a bar or a state.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type Reply = { ok: true; data: unknown } | { ok: false; status: number };

export class Channel {
  private readonly fetchFn: Fetch;
  private readonly onHealth: (up: boolean) => void;

  constructor(fetchFn: Fetch, onHealth: (up: boolean) => void) {
    this.fetchFn = fetchFn;
    this.onHealth = onHealth;
  }

  /** With `timeoutMs` the attempt is aborted then, and counts as a failed fetch (status 0). */
  async request(path: string, init?: RequestInit, timeoutMs?: number): Promise<Reply> {
    const abort = new AbortController();
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => abort.abort(), timeoutMs);
    try {
      return await this.settle(
        path,
        timeoutMs === undefined ? init : { ...init, signal: abort.signal },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async settle(path: string, init?: RequestInit): Promise<Reply> {
    let res: Response;
    try {
      res = await this.fetchFn(`api/${path}`, init);
    } catch {
      this.onHealth(false);
      return { ok: false, status: 0 };
    }
    const data: unknown = await res.json().catch(() => undefined);
    if (!res.ok || data === undefined) {
      this.onHealth(false);
      return { ok: false, status: res.status };
    }
    this.onHealth(true);
    return { ok: true, data };
  }

  get(path: string, timeoutMs?: number): Promise<Reply> {
    return this.request(path, { cache: "no-store" }, timeoutMs);
  }

  post(path: string, body: unknown, keepalive = false, timeoutMs?: number): Promise<Reply> {
    return this.request(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        keepalive,
      },
      timeoutMs,
    );
  }
}
