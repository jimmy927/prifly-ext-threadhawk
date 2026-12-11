/**
 * A fake of prifly's `api` with only what this extension uses: settings,
 * secrets, the vault and the tool registry. Cast to `ExtensionApi` once, here.
 */

import type { ExtensionApi, ExtensionTool, ExtensionToolContext } from "@prifly/extension-api";
import { threadhawkTools } from "../tools";

export type FakeApi = {
  api: ExtensionApi;
  callTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  secrets: Map<string, string>;
  vaultReads: string[];
  logs: string[];
};

export function fakeApi(
  options: {
    settings?: Record<string, unknown>;
    secrets?: Record<string, string>;
    /** The token of the vault entry `threadhawk-api`; null is no entry. */
    vault?: string | null;
  } = {},
): FakeApi {
  let tools: ExtensionTool[] = [];
  const secrets = new Map(Object.entries(options.secrets ?? {}));
  const vaultReads: string[] = [];
  const logs: string[] = [];
  const api = {
    features: ["secrets", "setting-secret", "settings"],
    settings: options.settings ?? {},
    secrets: {
      get: async (key: string) => secrets.get(key) ?? null,
      set: async (key: string, value: string | null) => {
        if (value === null) secrets.delete(key);
        else secrets.set(key, value);
      },
      keys: async () => [...secrets.keys()],
    },
    vault: {
      read: async (name: string) => {
        vaultReads.push(name);
        return name === "threadhawk-api" ? (options.vault ?? null) : null;
      },
    },
    tools: {
      register: (given: ExtensionTool[]) => {
        tools = given;
      },
    },
    log: (event: string) => void logs.push(event),
  } as unknown as ExtensionApi;
  api.tools?.register(threadhawkTools(() => api));
  const callTool: FakeApi["callTool"] = (name, args) => {
    const tool = tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`No tool ${name} registered`);
    const ctx = { session: "fake-session", signal: new AbortController().signal };
    return tool.call(args, ctx as unknown as ExtensionToolContext);
  };
  return { api, callTool, secrets, vaultReads, logs };
}

export type Seen = { url: string; authorization: string | null };

const realFetch = globalThis.fetch;

/** Replace `fetch` with one that records each request and answers with `answer(url)`. */
export function stubFetch(answer: (url: string) => Response): Seen[] {
  const seen: Seen[] = [];
  const stub = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seen.push({ url, authorization: headers.get("authorization") });
    return answer(url);
  };
  globalThis.fetch = stub as typeof fetch;
  return seen;
}

export function restoreFetch(): void {
  globalThis.fetch = realFetch;
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
