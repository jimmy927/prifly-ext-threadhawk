/**
 * A fake of prifly's `api` with what this extension uses: settings, secrets,
 * the vault, the tool registry, state, confirm cards, the status bar, session
 * views and the click calls. `activate` is the real one, so every test runs
 * the extension as prifly would. Cast to `ExtensionApi` once, here.
 */

import type {
  ConfirmSpec,
  Decoration,
  ExtensionApi,
  ExtensionSession,
  ExtensionTool,
  ExtensionToolContext,
  PanelRequest,
} from "@prifly/extension-api";
import { startup } from "../hawk";
import { activate, panel } from "../index";

export type Shown = { bySession: Record<string, Decoration[]>; statusBar: Decoration[] };

export type FakeOptions = {
  /** prifly refuses to show the session view (the call throws). */
  showThrows?: boolean;
  settings?: Record<string, unknown>;
  secrets?: Record<string, string>;
  /** The token of the vault entry `threadhawk-api`; null is no entry. */
  vault?: string | null;
  /** Features beyond the first version; default is everything this extension uses. */
  features?: string[];
  /** The documents of `api.state`, to share between two fakes (an extension restart). */
  documents?: Map<string, unknown>;
  /** Answers of `api.confirm`: true yes, false cancel; default yes. */
  confirm?: boolean | ((spec: ConfirmSpec) => boolean | Promise<boolean>);
  sessions?: ExtensionSession[];
  /** Folders `startSession` accepts; any other rejects as prifly does. */
  folders?: string[];
  /** Draw the status chip at once, as activate does after a moment. */
  chipAtStart?: boolean;
};

export const ALL_FEATURES = [
  "secrets",
  "setting-secret",
  "settings",
  "state",
  "confirm",
  "confirm-allow",
  "session-views",
  "status-click",
  "open-session",
  "start-session-plain",
];

export type FakeApi = {
  api: ExtensionApi;
  callTool: (name: string, args: Record<string, unknown>, session?: string) => Promise<string>;
  toolNames: () => string[];
  secrets: Map<string, string>;
  documents: Map<string, unknown>;
  vaultReads: string[];
  /** Every log line, with its fields, as one string (to assert nothing secret is in it). */
  logs: string[];
  confirms: ConfirmSpec[];
  shown: Shown[];
  viewShown: { sessionId: string; viewId: string; params: Record<string, string> }[];
  openedSessions: string[];
  startedSessions: { prompt: string; cwd: string; title?: string | undefined }[];
  sessions: ExtensionSession[];
  /** Calls the module's `panel` export as a session's page would. */
  page: (
    session: string,
    path: string,
    init?: { query?: Record<string, string>; body?: unknown },
  ) => Promise<unknown>;
  /** Calls what the extension gave `onSettings`, as prifly does when a setting changes. */
  fireSettings: () => void;
  stop: () => void;
};

export function session(id: string, cwd = "/home/x/proj", archived = false): ExtensionSession {
  return {
    id,
    title: id,
    cwd,
    state: "idle",
    ...(archived ? { archived } : {}),
  } as ExtensionSession;
}

export function fakeApi(options: FakeOptions = {}): FakeApi {
  let tools: ExtensionTool[] = [];
  const secrets = new Map(Object.entries(options.secrets ?? {}));
  const documents = options.documents ?? new Map<string, unknown>();
  const vaultReads: string[] = [];
  const settingsCallbacks: (() => void)[] = [];
  const logs: string[] = [];
  const confirms: ConfirmSpec[] = [];
  const shown: Shown[] = [];
  const viewShown: FakeApi["viewShown"] = [];
  const openedSessions: string[] = [];
  const startedSessions: FakeApi["startedSessions"] = [];
  const sessions = options.sessions ?? [];
  const features = options.features ?? ALL_FEATURES;
  const api = {
    features,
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
    log: (event: string, fields?: Record<string, unknown>) =>
      void logs.push(`${event} ${JSON.stringify(fields ?? {})}`),
    show: (bySession: Record<string, Decoration[]>, statusBar: Decoration[]) =>
      void shown.push({ bySession, statusBar }),
    onSettings: (fn: () => void) => void settingsCallbacks.push(fn),
    sessions: () => sessions,
    session: (id: string) => sessions.find((each) => each.id === id) ?? null,
    folder: "/x",
    paths: [],
  } as Record<string, unknown>;
  if (features.includes("state")) {
    api["state"] = {
      get: async (name: string) => structuredClone(documents.get(name)),
      set: async (name: string, value: unknown) => void documents.set(name, structuredClone(value)),
      update: async (name: string, fn: (current: unknown) => unknown) => {
        const next = await fn(structuredClone(documents.get(name)));
        documents.set(name, structuredClone(next));
        return next;
      },
      delete: async (name: string) => documents.delete(name),
      list: async () => [...documents.keys()],
    };
  }
  if (features.includes("confirm")) {
    api["confirm"] = async (spec: ConfirmSpec) => {
      confirms.push(spec);
      const answer = options.confirm ?? true;
      return typeof answer === "function" ? answer(spec) : answer;
    };
  }
  if (features.includes("session-views")) {
    api["showSessionView"] = (
      sessionId: string,
      viewId: string,
      params: Record<string, string>,
    ) => {
      if (options.showThrows === true) throw new Error("no frame");
      viewShown.push({ sessionId, viewId, params });
    };
  }
  if (features.includes("open-session"))
    api["openSession"] = (id: string) => void openedSessions.push(id);
  if (features.includes("start-session-plain")) {
    api["startSession"] = async (spec: { prompt: string; cwd: string; title?: string }) => {
      if (options.folders !== undefined && !options.folders.includes(spec.cwd)) {
        throw new Error(`prifly has not seen ${spec.cwd}`);
      }
      startedSessions.push(spec);
      const id = `started-${startedSessions.length}`;
      sessions.push(session(id, spec.cwd));
      return { sessionId: id };
    };
  }
  const typed = api as unknown as ExtensionApi;
  startup.ms = options.chipAtStart === true ? 0 : -1;
  const stop = activate(typed);
  const callTool: FakeApi["callTool"] = (name, args, sessionId = "fake-session") => {
    const tool = tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`No tool ${name} registered`);
    const ctx = { session: sessionId, signal: new AbortController().signal };
    return tool.call(args, ctx as unknown as ExtensionToolContext);
  };
  const page: FakeApi["page"] = (sessionId, path, init = {}) => {
    const request: PanelRequest = {
      path,
      query: init.query ?? {},
      body: init.body ?? null,
      sessionId,
      params: {},
    };
    return Promise.resolve(panel("queue", request));
  };
  return {
    api: typed,
    callTool,
    toolNames: () => tools.map((each) => each.name),
    secrets,
    documents,
    vaultReads,
    logs,
    confirms,
    shown,
    viewShown,
    openedSessions,
    startedSessions,
    sessions,
    page,
    fireSettings: () => {
      for (const fn of settingsCallbacks) fn();
    },
    stop,
  };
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
