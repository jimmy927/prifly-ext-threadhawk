import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BundleCache, CHECK_MS, FRESH_MS } from "../bundle";
import { Channel } from "../panel/src/channel";
import { makeHost, quoteMessage } from "../panel/src/host";
import { POLL_MS, Poller, type Timers } from "../panel/src/poll";
import { mayReloadByItself, newTracker, observe } from "../panel/src/reload";
import { LOAD_BUDGET_MS, SAVE_TIMEOUT_MS, UnsavedSync } from "../panel/src/unsaved";
import {
  NEWER_BAR,
  renderBar,
  renderNote,
  type Shell,
  STOPPED_BAR,
  wordsFor,
} from "../panel/src/words";
import { bundle } from "../scripts/build-panel";
import { BASE, fakeServer, TOKEN } from "./fake-server";
import { cleanUp } from "./world";

cleanUp();

test("the committed panel/app.js is the bundle of the current sources", async () => {
  const committed = readFileSync(join(import.meta.dir, "..", "panel", "app.js"), "utf8");
  expect(committed).toBe(await bundle());
});

describe("every state the shell draws itself", () => {
  const problem = (kind: string, message = "m"): Shell => ({
    state: "problem",
    problem: { kind, message } as never,
  });
  const cases: [string, Shell, string, boolean][] = [
    ["loading", { state: "loading" }, "Loading the queue…", false],
    [
      "unreachable",
      problem("unreachable", "could not reach https://x (timed out)"),
      "Threadhawk cannot be reached",
      true,
    ],
    ["notSetUp", problem("notSetUp"), "Threadhawk is not set up", false],
    ["token", problem("token", "wrong token"), "Threadhawk refused the token", true],
    [
      "off",
      problem("off", "the API is off: THREADHAWK_API_TOKEN is not set"),
      "Threadhawk's API is off",
      true,
    ],
    [
      "server",
      problem("server", "the page is not built: run `bun run web:build`"),
      "Threadhawk could not answer",
      true,
    ],
    ["refused", problem("refused", "text too long"), "Threadhawk could not answer", true],
    ["notFound", problem("notFound", "no such thing"), "Threadhawk could not answer", true],
    ["an unknown kind", problem("brandNew", "odd"), "Threadhawk could not answer", true],
    ["tooOld", problem("tooOld"), "This Threadhawk cannot save yet", true],
    ["stopped", { state: "stopped" }, "Threadhawk's extension is stopped", true],
  ];
  for (const [name, shell, title, again] of cases) {
    test(name, () => {
      const html = renderNote(shell);
      expect(html).toContain(title);
      expect(html.includes('id="th-retry"')).toBe(again);
      expect(wordsFor(shell).retryMs > 0 || name === "loading").toBe(true);
    });
  }

  test("not set up says it opens by itself and has no button; it retries quickly", () => {
    const words = wordsFor(problem("notSetUp"));
    expect(words.text).toContain("opens by itself once it is saved");
    expect(words.retryMs).toBeLessThan(wordsFor(problem("unreachable")).retryMs);
  });

  test("the server's own sentence is shown, and html in it is escaped", () => {
    const html = renderNote(problem("server", "<script>alert(1)</script> not built"));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("the bars", () => {
    expect(renderBar("stopped")).toContain(STOPPED_BAR);
    expect(renderBar("newer")).toContain(NEWER_BAR);
    expect(renderBar("newer")).toContain('id="th-reload"');
    expect(renderBar("none")).toBe("");
  });
});

describe("the bundle cache", () => {
  const target = { target: { baseUrl: BASE, token: TOKEN } };
  function setup() {
    const srv = fakeServer();
    let now = 1_000_000;
    const cache = new BundleCache(
      async () => target,
      () => now,
    );
    return {
      srv,
      cache,
      tick: (ms: number) => {
        now += ms;
      },
    };
  }
  const requests = (srv: ReturnType<typeof fakeServer>) =>
    srv.seen.filter((s) => s.path === "page").length;

  test("a load fetches once, then answers from memory for a few minutes, then asks again", async () => {
    const { srv, cache, tick } = setup();
    expect(await cache.load()).toMatchObject({ state: "bundle", version: "v1", stale: false });
    await cache.load();
    expect(requests(srv)).toBe(1);
    tick(FRESH_MS + 1);
    await cache.load();
    expect(requests(srv)).toBe(2);
  });

  test("a page that is open learns of a newer version, asking the server at most every ten minutes", async () => {
    const { srv, cache, tick } = setup();
    await cache.load();
    srv.page = { ...srv.page, version: "v2" };
    tick(60_000);
    expect(await cache.check("v1")).toEqual({ state: "same" });
    expect(requests(srv)).toBe(1);
    tick(CHECK_MS);
    expect(await cache.check("v1")).toEqual({ state: "newer", version: "v2" });
    expect(requests(srv)).toBe(2);
    expect(await cache.check("v2")).toEqual({ state: "same" });
    // A failed ask is not repeated for another interval.
    srv.down = true;
    tick(CHECK_MS);
    await cache.check("v2");
    await cache.check("v2");
    expect(srv.seen.filter((s) => s.path === "page").length).toBe(3);
  });

  test("a server that cannot be reached with a cached bundle: the cached one, marked stale; without one: the problem", async () => {
    const { srv, cache, tick } = setup();
    srv.down = true;
    const none = await cache.load();
    expect(none).toMatchObject({ state: "problem", problem: { kind: "unreachable" } });
    srv.down = false;
    await cache.load();
    srv.down = true;
    tick(FRESH_MS + 1);
    expect(await cache.load()).toMatchObject({ state: "bundle", version: "v1", stale: true });
  });

  test("each problem is told apart", async () => {
    const { srv, cache } = setup();
    const kind = async () =>
      ((await cache.load()) as { problem: { kind: string; message: string } }).problem;
    srv.intercept = () =>
      new Response(JSON.stringify({ ok: false, message: "wrong token" }), { status: 401 });
    expect(await kind()).toMatchObject({ kind: "token", message: "wrong token" });
    srv.intercept = () =>
      new Response(
        JSON.stringify({ ok: false, message: "the API is off: THREADHAWK_API_TOKEN is not set" }),
        { status: 503 },
      );
    expect((await kind()).kind).toBe("off");
    srv.intercept = () =>
      new Response(
        JSON.stringify({ ok: false, message: "the page is not built: run `bun run web:build`" }),
        { status: 503 },
      );
    expect(await kind()).toMatchObject({
      kind: "server",
      message: expect.stringContaining("not built"),
    });
    srv.intercept = () =>
      new Response(JSON.stringify({ ok: false, message: "not found" }), { status: 404 });
    expect((await kind()).kind).toBe("tooOld");
    srv.intercept = () => new Response("<html>sign in</html>", { status: 302 });
    expect((await kind()).kind).toBe("tooOld");
    const none = new BundleCache(async () => ({ refusal: "Threadhawk is not set up: x" }));
    expect(await none.load()).toMatchObject({ state: "problem", problem: { kind: "notSetUp" } });
  });
});

describe("a new version of the page", () => {
  const seen = (t: ReturnType<typeof newTracker>, screen: object) => observe(t, screen);

  test("a page that sends unsaved reloads by itself only when it is empty and nothing is dirty", () => {
    const t = newTracker();
    seen(t, { dirty: false, unsaved: [] });
    expect(mayReloadByItself(t)).toBe(true);
    seen(t, { dirty: false, unsaved: [4] });
    expect(mayReloadByItself(t)).toBe(false);
    seen(t, { dirty: true, unsaved: [4] });
    expect(mayReloadByItself(t)).toBe(false);
    seen(t, { dirty: false, unsaved: [] });
    // Empty again (saved): it may reload, even though it was dirty once.
    expect(mayReloadByItself(t)).toBe(true);
  });

  test("a page that sends no unsaved never reloads by itself once dirty has been true", () => {
    const t = newTracker();
    seen(t, { dirty: false });
    expect(mayReloadByItself(t)).toBe(true);
    seen(t, { dirty: true });
    seen(t, { dirty: false });
    expect(mayReloadByItself(t)).toBe(false);
  });

  test("a report that is not an object is read as nothing unsaved", () => {
    const t = newTracker();
    observe(t, "garbage");
    expect(mayReloadByItself(t)).toBe(true);
  });
});

describe("the poll", () => {
  function setup(answers: unknown[]) {
    const urls: string[] = [];
    const got: unknown[] = [];
    const channel = new Channel(
      async (input) => {
        urls.push(input);
        const next = answers.shift();
        if (next === "fail") throw new TypeError("down");
        return new Response(JSON.stringify(next ?? { epoch: "e", seq: 0, orders: [] }));
      },
      () => undefined,
    );
    const handles: (() => void)[] = [];
    const delays: number[] = [];
    const state = { visible: true };
    const timers: Timers = {
      set: (fn: () => void, ms: number) => {
        delays.push(ms);
        handles.push(fn);
        return fn;
      },
      clear: (handle: unknown) => {
        const at = handles.indexOf(handle as () => void);
        if (at >= 0) handles.splice(at, 1);
      },
      visible: () => state.visible,
    };
    const restarts: number[] = [];
    const poller = new Poller(
      channel,
      (o) => void got.push(o),
      timers,
      () => restarts.push(1),
    );
    return { urls, got, poller, handles, delays, state, restarts };
  }

  test("a fresh page asks with no cursor; the next asks with the one it was given", async () => {
    const { urls, got, poller } = setup([
      { epoch: "e1", seq: 3, orders: [{ seq: 3, order: { kind: "changed" } }] },
    ]);
    await poller.once();
    await poller.once();
    expect(urls).toEqual(["api/orders", "api/orders?epoch=e1&after=3"]);
    expect(got).toEqual([{ kind: "changed" }]);
  });

  test("a failed poll keeps the cursor, and a poll never overlaps itself", async () => {
    const { urls, poller } = setup([{ epoch: "e1", seq: 3, orders: [] }, "fail"]);
    await poller.once();
    await Promise.all([poller.once(), poller.once()]);
    expect(urls).toHaveLength(2);
    await poller.once();
    expect(urls[2]).toBe("api/orders?epoch=e1&after=3");
  });

  test("it schedules the next poll POLL_MS later, and stop removes what is scheduled", async () => {
    const { urls, handles, delays, poller } = setup([]);
    poller.start();
    await Bun.sleep(5);
    expect(delays).toEqual([POLL_MS]);
    expect(handles).toHaveLength(1);
    poller.stop();
    expect(handles).toHaveLength(0);
    await Bun.sleep(5);
    expect(urls).toHaveLength(1);
  });

  test("stop during a poll schedules nothing and asks for nothing more", async () => {
    const { urls, handles, poller } = setup([]);
    poller.start();
    poller.stop();
    await Bun.sleep(10);
    expect(handles).toHaveLength(0);
    expect(urls).toHaveLength(1);
  });

  test("a hidden page asks for nothing but keeps the clock, and asks again when visible", async () => {
    const { urls, handles, state, poller } = setup([]);
    state.visible = false;
    poller.start();
    await Bun.sleep(5);
    expect(urls).toHaveLength(0);
    expect(handles).toHaveLength(1);
    state.visible = true;
    handles.pop()?.();
    await Bun.sleep(5);
    expect(urls).toHaveLength(1);
  });

  test("a changed epoch (the extension restarted) calls onRestart once, the first poll does not", async () => {
    const { restarts, poller } = setup([
      { epoch: "e1", seq: 1, orders: [] },
      { epoch: "e1", seq: 1, orders: [] },
      { epoch: "e2", seq: 0, orders: [] },
    ]);
    await poller.once();
    await poller.once();
    expect(restarts).toHaveLength(0);
    await poller.once();
    expect(restarts).toHaveLength(1);
  });

  test("while visible it polls about once a second, and stops when stopped", async () => {
    const { urls, handles, poller } = setup([]);
    poller.start();
    await Bun.sleep(5);
    expect(urls).toHaveLength(1);
    expect(handles).toHaveLength(1);
    handles.pop()?.();
    await Bun.sleep(5);
    expect(urls).toHaveLength(2);
    poller.stop();
    expect(POLL_MS).toBe(1000);
  });
});

describe("the host", () => {
  const sync = { load: async () => [], save: async () => undefined } as unknown as UnsavedSync;
  const channel = new Channel(
    async () => new Response("{}"),
    () => undefined,
  );

  test("a quote is one trimmed line of at most 500 characters", () => {
    expect(quoteMessage("  hi  ")).toEqual({ type: "prifly-quote", text: "hi" });
    expect((quoteMessage("x".repeat(900)) as { text: string }).text).toHaveLength(500);
    expect(quoteMessage("   ")).toBeNull();
    expect(quoteMessage(5)).toBeNull();
  });

  test("orders that arrive before the page listens are kept for it, once", () => {
    const host = makeHost(channel, sync, { post: () => undefined, seen: () => undefined });
    host.deliver({ kind: "changed" });
    const got: unknown[] = [];
    host.onOrder((o) => void got.push(o));
    host.onOrder((o) => void got.push(o));
    host.deliver({ kind: "writing", matchId: 4 });
    expect(got).toEqual([
      { kind: "changed" },
      { kind: "writing", matchId: 4 },
      { kind: "writing", matchId: 4 },
    ]);
  });
});

describe("unsaved text sent from the page", () => {
  function setup(opts: { refuseKeepalive?: boolean } = {}) {
    const calls: { keepalive: boolean; bytes: number; n: number }[] = [];
    const channel = new Channel(
      async (_url, init) => {
        const keepalive = init?.keepalive === true;
        if (keepalive && opts.refuseKeepalive) throw new TypeError("keepalive refused");
        const body = JSON.parse(String(init?.body)) as { n: number };
        calls.push({
          keepalive,
          bytes: new TextEncoder().encode(String(init?.body)).length,
          n: body.n,
        });
        return new Response(JSON.stringify({ ok: true }));
      },
      () => undefined,
    );
    return { calls, sync: new UnsavedSync(channel, () => 1_000) };
  }

  test("a small text goes with keepalive, a rising number on every call", async () => {
    const { calls, sync } = setup();
    await sync.save(1, { text: "a", seen: null });
    await sync.save(1, null);
    expect(calls.map((c) => c.keepalive)).toEqual([true, true]);
    expect(calls[1]?.n ?? 0).toBeGreaterThan(calls[0]?.n ?? 1);
  });

  test("a body over 64 KB of UTF-8 goes as a plain fetch, whole", async () => {
    const { calls, sync } = setup();
    const text = "å".repeat(40_000);
    expect(text.length).toBeLessThanOrEqual(40_000);
    await sync.save(1, { text, seen: null });
    expect(calls[0]?.bytes ?? 0).toBeGreaterThan(65_536);
    expect(calls[0]?.keepalive).toBe(false);
  });

  test("a refused keepalive falls back to a plain fetch", async () => {
    const { calls, sync } = setup({ refuseKeepalive: true });
    await sync.save(1, { text: "a", seen: null });
    expect(calls.map((c) => c.keepalive)).toEqual([false]);
  });

  test("load and save reject when the extension does not answer or says no", async () => {
    const down = new Channel(
      async () => {
        throw new TypeError("down");
      },
      () => undefined,
    );
    const dead = new UnsavedSync(down);
    await expect(dead.load()).rejects.toThrow("did not answer");
    await expect(dead.save(1, { text: "a", seen: null })).rejects.toThrow();
    const no = new Channel(
      async () => new Response(JSON.stringify({ ok: false, reason: "no state" })),
      () => undefined,
    );
    await expect(new UnsavedSync(no).load()).rejects.toThrow("no state");
    await expect(new UnsavedSync(no).save(1, { text: "a", seen: null })).rejects.toThrow(
      "no state",
    );
  });
  /** A fetch that never answers until its signal aborts, and counts its attempts. */
  function hanging(answerAfter = Infinity) {
    const seen: { signal: boolean; at: number }[] = [];
    const channel = new Channel(
      (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          seen.push({ signal: init?.signal instanceof AbortSignal, at: seen.length });
          if (seen.length > answerAfter) {
            resolve(new Response(JSON.stringify({ ok: true, entries: [] })));
            return;
          }
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("x", "AbortError")),
          );
        }),
      () => undefined,
    );
    return { seen, channel };
  }
  const quick = { save: 30, budget: 200, attempt: 40, pause: 5 };

  test("a save that never answers is aborted and rejects, so the next save of the card is not blocked", async () => {
    const { seen, channel } = hanging();
    const sync = new UnsavedSync(channel, () => 1_000, quick);
    const started = Date.now();
    await expect(sync.save(1, { text: "a", seen: null })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(500);
    expect(seen.every((a) => a.signal)).toBe(true);
    // A second call settles too.
    await expect(sync.save(1, { text: "b", seen: null })).rejects.toThrow();
  });

  test("a load that fails is tried again briefly, then answers when the extension is back", async () => {
    const { seen, channel } = hanging(2);
    const sync = new UnsavedSync(channel, () => 1_000, quick);
    expect(await sync.load()).toEqual([]);
    expect(seen.length).toBe(3);
  });

  test("a load that never answers rejects within its budget", async () => {
    const { seen, channel } = hanging();
    const sync = new UnsavedSync(channel, () => 1_000, quick);
    const started = Date.now();
    await expect(sync.load()).rejects.toThrow("did not answer");
    expect(Date.now() - started).toBeLessThan(quick.budget + 100);
    expect(seen.length).toBeGreaterThan(1);
  });

  test("the real budget fits inside the two seconds the page waits", () => {
    expect(LOAD_BUDGET_MS).toBeLessThanOrEqual(1800);
    expect(SAVE_TIMEOUT_MS).toBeLessThanOrEqual(5000);
  });
});
