/**
 * A dev host for the extension, to look at and drive it without prifly:
 *
 *   THREADHAWK_API_TOKEN=… bun scripts/dev-host.ts <baseUrl>      (PORT, default 5391)
 *
 * Serves `panel/` and the module's `api/*` as prifly does (a session view at
 * `/extension-view/threadhawk/queue/<session>/…`, the session from the URL, the
 * module's `panel` answering as JSON, a throw as HTTP 500 {error}, a stopped
 * extension as 503) through the real `activate`/`panel`, with a fake
 * ExtensionApi, inside an outer page that acts as the window (dev-host-page.ts).
 * The token comes from the environment and is never printed or sent to a page.
 * Listens on 127.0.0.1 only.
 */

import { join } from "node:path";
import type { ConfirmSpec } from "@prifly/extension-api";
import { action, panel } from "../index";
import { type FakeApi, fakeApi } from "../test/fake-api";
import { OUTER } from "./dev-host-page";

const ROOT = join(import.meta.dir, "..");
const PORT = Number(Bun.env["PORT"] ?? "5391");
const BASE = (Bun.argv[2] ?? Bun.env["THREADHAWK_URL"] ?? "").replace(/\/+$/, "");
const TOKEN = Bun.env["THREADHAWK_API_TOKEN"] ?? "";
if (BASE === "")
  throw new Error("usage: bun scripts/dev-host.ts <baseUrl>  (token in THREADHAWK_API_TOKEN)");

type Pending = { id: number; spec: ConfirmSpec; resolve: (yes: boolean) => void };

const documents = new Map<string, unknown>();
const secrets: Record<string, string> = TOKEN === "" ? {} : { apiToken: TOKEN };
const settings: Record<string, unknown> = { baseUrl: BASE };
const pending: Pending[] = [];
const sessions: FakeApi["sessions"] = [];
const logs: string[] = [];
let nextConfirm = 1;
let running = false;
let fake: FakeApi;

function begin(): void {
  fake = fakeApi({
    settings,
    secrets,
    documents,
    sessions,
    chipAtStart: true,
    confirm: (spec) =>
      new Promise<boolean>((resolve) => void pending.push({ id: nextConfirm++, spec, resolve })),
  });
  counted = 0;
  running = true;
}

function end(): void {
  fake.stop();
  running = false;
}

const since: Record<string, { since: number; viewId: string }> = {};
let counted = 0;
let shows = 0;

/** When showSessionView was last called for a session: the page remakes its frame on a new one. */
function views(): Record<string, { since: number; viewId: string }> {
  for (const shown of fake.viewShown.slice(counted)) {
    since[shown.sessionId] = { since: ++shows, viewId: shown.viewId };
  }
  counted = fake.viewShown.length;
  return since;
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

function setToken(value: string): void {
  secrets["apiToken"] = value;
  fake.secrets.set("apiToken", value);
}

function control(body: { action?: string }): unknown {
  switch (body.action) {
    case "stop":
      if (running) end();
      break;
    case "start":
      if (!running) begin();
      break;
    case "restart":
      if (running) end();
      begin();
      break;
    case "badToken":
      setToken("wrong-token-for-the-dev-host-0000000000");
      break;
    case "goodToken":
      setToken(TOKEN);
      break;
    case "deadPort":
      settings["baseUrl"] = "http://127.0.0.1:9";
      break;
    case "livePort":
      settings["baseUrl"] = BASE;
      break;
  }
  return { ok: true, running };
}

async function viewApi(request: Request, url: URL, rest: string[]): Promise<Response> {
  const [session = "", ...path] = rest;
  const rel = path.join("/");
  if (path[0] === "api") {
    if (!running) return json({ error: "The extension is not running." }, 503);
    try {
      const query = Object.fromEntries(url.searchParams);
      const body: unknown = request.method === "POST" ? await request.json() : null;
      const result = await panel("queue", {
        path: path.slice(1).map(decodeURIComponent).join("/"),
        query,
        body,
        sessionId: decodeURIComponent(session),
        params: {},
      });
      return json(result ?? null);
    } catch (caught) {
      return json({ error: caught instanceof Error ? caught.message : String(caught) }, 500);
    }
  }
  const file = Bun.file(join(ROOT, "panel", rel === "" ? "index.html" : rel));
  return (await file.exists()) && !rel.includes("..")
    ? new Response(file, { headers: { "cache-control": "no-store" } })
    : new Response("not found", { status: 404 });
}

async function tool(body: {
  name: string;
  args: Record<string, unknown>;
  session: string;
}): Promise<unknown> {
  if (!running) return { ok: false, error: "The extension is not running." };
  try {
    return { ok: true, text: await fake.callTool(body.name, body.args, body.session) };
  } catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
  }
}

function state(): unknown {
  const last = fake.shown.at(-1)?.statusBar[0] ?? null;
  return {
    running,
    tools: fake.toolNames(),
    confirms: pending.map((p) => ({ id: p.id, spec: p.spec })),
    views: views(),
    opened: fake.openedSessions,
    started: fake.startedSessions.map((s) => s.title ?? ""),
    chip: last,
    logs: [...fake.logs, ...logs].slice(-30),
  };
}

begin();

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(request) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/")
      return new Response(OUTER, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.pathname === "/__state") return json(state());
    if (url.pathname === "/__control")
      return json(control((await request.json()) as { action?: string }));
    if (url.pathname === "/__tool") return json(await tool(await request.json()));
    if (url.pathname === "/__chip-click") {
      return json(
        await action("queue", "open").then(
          (text) => ({ ok: true, text }),
          (e: Error) => ({ ok: false, error: e.message }),
        ),
      );
    }
    if (url.pathname === "/__confirm") {
      const body = (await request.json()) as { id: number; yes: boolean };
      const at = pending.findIndex((p) => p.id === body.id);
      const [hit] = at < 0 ? [] : pending.splice(at, 1);
      hit?.resolve(body.yes);
      return json({ ok: hit !== undefined });
    }
    if (parts[0] === "extension-view" && parts[1] === "threadhawk" && parts[2] === "queue") {
      return await viewApi(request, url, parts.slice(3));
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(
  `Threadhawk dev host on http://127.0.0.1:${PORT}/ (Threadhawk at ${BASE}; token ${TOKEN === "" ? "not set" : "set"})`,
);
