import { describe, expect, test } from "bun:test";
import { action, choices, launch, launched, refreshChip } from "../index";
import { ALL_FEATURES, session } from "./fake-api";
import { makeCard } from "./fake-server";
import { cleanUp, world } from "./world";

cleanUp();

const chip = (w: ReturnType<typeof world>) => w.fake.shown.at(-1)?.statusBar[0];

describe("the status chip", () => {
  test("Threadhawk <n> over the active products, muted, with one line per product that has any", async () => {
    const w = world([
      makeCard(),
      makeCard({ matchId: 2, threadId: 8 }),
      makeCard({ matchId: 3, status: "posted" }),
    ]);
    await refreshChip();
    expect(chip(w)).toMatchObject({
      key: "queue",
      icon: "message-circle",
      label: "Threadhawk 2",
      tone: "muted",
      details: ["2 threads to review", "Live Conquest 2"],
      click: "open",
      actions: [{ id: "open", label: "Open the queue" }],
    });
    expect(chip(w)).not.toHaveProperty("panel");
    expect(w.fake.shown.at(-1)?.bySession).toEqual({});
  });

  test("no click where prifly lacks status-click", async () => {
    const w = world([makeCard()], { features: ALL_FEATURES.filter((f) => f !== "status-click") });
    await refreshChip();
    expect(chip(w)).not.toHaveProperty("click");
  });

  test("a server without counts: the label has no number", async () => {
    const w = world();
    w.srv.old = true;
    await refreshChip();
    expect(chip(w)?.label).toBe("Threadhawk");
    expect(chip(w)?.tone).toBe("muted");
  });

  test("a failure, a wrong token and no token: plain label, warning, one-line reason", async () => {
    const w = world();
    w.srv.down = true;
    await refreshChip();
    expect(chip(w)).toMatchObject({ label: "Threadhawk", tone: "warning" });
    expect(chip(w)?.details[0]).toBe("Threadhawk cannot be read");
    expect(chip(w)?.details[1]).toContain("cannot be reached");
    expect(chip(w)?.details.every((d) => !d.includes("\n"))).toBe(true);
    w.srv.down = false;
    w.fake.secrets.set("apiToken", "wrong");
    await refreshChip();
    expect(chip(w)?.details[1]).toContain("refused the API token");
    w.fake.secrets.delete("apiToken");
    await refreshChip();
    expect(chip(w)?.details[1]).toContain("not set up");
    expect(JSON.stringify(w.fake.shown)).not.toContain("th_test_token");
  });

  test("never two requests at once; a refresh asked meanwhile runs once more afterwards", async () => {
    const w = world();
    let open = 0;
    let most = 0;
    w.srv.intercept = () => {
      open++;
      most = Math.max(most, open);
      queueMicrotask(() => void open--);
      return undefined;
    };
    await Promise.all([refreshChip(), refreshChip(), refreshChip()]);
    await Bun.sleep(20);
    expect(most).toBe(1);
    expect(w.srv.seen.filter((s) => s.path === "products?counts=1").length).toBe(2);
  });

  test("a refresh on activate (after a moment) and when settings change; stopping ends the timers", async () => {
    const w = world([makeCard()], { chipAtStart: true });
    await Bun.sleep(30);
    expect(w.srv.seen.some((s) => s.path === "products?counts=1")).toBe(true);
    // A settings change refreshes the chip again.
    const before = w.srv.seen.filter((x) => x.path === "products?counts=1").length;
    w.fake.fireSettings();
    await Bun.sleep(30);
    expect(w.srv.seen.filter((x) => x.path === "products?counts=1").length).toBeGreaterThan(before);
    w.fake.stop();
    const count = w.srv.seen.length;
    await Bun.sleep(30);
    expect(w.srv.seen.length).toBe(count);
  });

  test("stopping clears exactly the first-draw timer and the interval that activate made", async () => {
    const made = { timeouts: [] as unknown[], intervals: [] as unknown[] };
    const cleared = { timeouts: [] as unknown[], intervals: [] as unknown[] };
    const real = {
      setTimeout: globalThis.setTimeout,
      setInterval: globalThis.setInterval,
      clearTimeout: globalThis.clearTimeout,
      clearInterval: globalThis.clearInterval,
    };
    let w: ReturnType<typeof world>;
    try {
      globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
        const handle = real.setTimeout(...args);
        made.timeouts.push(handle);
        return handle;
      }) as typeof setTimeout;
      globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
        const handle = real.setInterval(...args);
        made.intervals.push(handle);
        return handle;
      }) as typeof setInterval;
      w = world([makeCard()], { chipAtStart: true });
      globalThis.setTimeout = real.setTimeout;
      globalThis.setInterval = real.setInterval;
      globalThis.clearTimeout = ((h: never) => {
        cleared.timeouts.push(h);
        real.clearTimeout(h);
      }) as typeof clearTimeout;
      globalThis.clearInterval = ((h: never) => {
        cleared.intervals.push(h);
        real.clearInterval(h);
      }) as typeof clearInterval;
      w.fake.stop();
    } finally {
      Object.assign(globalThis, real);
    }
    expect(made.intervals).toHaveLength(1);
    expect(made.timeouts.length).toBeGreaterThanOrEqual(1);
    expect(cleared.intervals).toEqual(made.intervals);
    for (const handle of made.timeouts) expect(cleared.timeouts).toContain(handle);
  });

  test("a 2xx answer that does not parse is worded as not understood", async () => {
    const w = world();
    w.srv.intercept = (seen) =>
      seen.path.startsWith("products") ? new Response(JSON.stringify({ nope: 1 })) : undefined;
    await refreshChip();
    expect(JSON.stringify(w.fake.shown.at(-1))).toContain("not understood");
  });
});

describe("the click", () => {
  const clicks = (w: ReturnType<typeof world>) => action("queue", "open").then(() => w.fake);

  test("starts a session when there is none, shows the page in it and does not ask the server", async () => {
    const w = world([makeCard()], { sessions: [session("old", "/work/a", true)] });
    const fake = await clicks(w);
    expect(fake.startedSessions).toHaveLength(1);
    expect(fake.startedSessions[0]?.title).toBe("Threadhawk");
    expect(fake.startedSessions[0]?.prompt).toContain("Greet them in one line");
    expect(fake.startedSessions[0]?.prompt).toContain("threadhawk_* tools");
    expect(fake.viewShown).toEqual([{ sessionId: "started-1", viewId: "queue", params: {} }]);
  });

  test("goes back to the newest non-archived session it started", async () => {
    const w = world([makeCard()]);
    await action("queue", "open");
    await action("queue", "open");
    expect(w.fake.startedSessions).toHaveLength(1);
    expect(w.fake.openedSessions).toEqual(["started-1"]);
    // Archived: a new one is started.
    const s = w.fake.sessions.find((x) => x.id === "started-1");
    if (s !== undefined) (s as { archived?: boolean }).archived = true;
    await action("queue", "open");
    expect(w.fake.startedSessions).toHaveLength(2);
  });

  test("a live page is not remade by a click (that would lose what was typed)", async () => {
    const w = world([makeCard()]);
    await action("queue", "open");
    w.fake.viewShown.length = 0;
    await w.fake.page("started-1", "orders");
    await action("queue", "open");
    expect(w.fake.viewShown).toEqual([]);
    expect(w.fake.openedSessions).toEqual(["started-1"]);
  });

  test("tries the home folder, then the folders of recent sessions, when prifly refuses one", async () => {
    const w = world([makeCard()], {
      sessions: [session("x", "/work/known"), session("y", "/work/other")],
      folders: ["/work/other"],
    });
    await action("queue", "open");
    expect(w.fake.startedSessions[0]?.cwd).toBe("/work/other");
  });

  test("says why when no folder works, and tells an old prifly to update", async () => {
    world([makeCard()], { folders: [] });
    await expect(action("queue", "open")).rejects.toThrow("Could not open Threadhawk");
    const old = world([makeCard()], { features: ["secrets", "state"] });
    await expect(action("queue", "open")).rejects.toThrow("Update prifly");
    expect(old.fake.startedSessions).toEqual([]);
    await expect(action("other", "open")).rejects.toThrow("no action");
  });

  test("the launcher: one choice, a brief, and the page shown in the session it became", async () => {
    const w = world([makeCard()]);
    expect(choices().map((c) => c.key)).toEqual(["session"]);
    const l = launch();
    expect(l.prompt).toContain("threadhawk_*");
    expect(l.name).toBe("Threadhawk");
    await launched("threadhawk", "session", "sess-9");
    expect(w.fake.viewShown).toEqual([{ sessionId: "sess-9", viewId: "queue", params: {} }]);
    w.fake.sessions.push(session("sess-9"));
    await action("queue", "open");
    expect(w.fake.openedSessions).toEqual(["sess-9"]);
  });
});
