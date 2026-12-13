import { describe, expect, test } from "bun:test";
import { actBodyOf } from "../panel-router";
import { allowedGet } from "../paths";
import { makeCard, TOKEN } from "./fake-server";
import { cleanUp, pager, show, world } from "./world";

cleanUp();
const S = "s1";

describe("the path allowlist", () => {
  test("lets the reading paths through", () => {
    for (const ok of [
      "products",
      "products?counts=1",
      "product/liveconquest",
      "product/Live%20Conquest",
      "queue?product=liveconquest&status=review&sort=priority&venue=reddit-rts",
      "match/41",
      "thread/7",
      "page",
    ]) {
      expect(allowedGet(ok)).toBe(ok);
    }
  });

  test("refuses everything else, before any request", () => {
    for (const bad of [
      "",
      "act",
      "queue",
      "products/x",
      "product/a/b",
      "product/..",
      "../act",
      "match/../x",
      "match/4a",
      "match/-1",
      "thread/7/extra",
      "product/a%2Fb",
      "product/a%2fb",
      "product/a%5Cb",
      "product/%2e%2e",
      "//evil.example/api/v1/page",
      "http://evil.example/page",
      "https://evil.example/products",
      "page#x",
      "page ",
      "page\n",
      "/page",
      "page?x=1",
      "queue?a=b#frag",
      "queue?a=b/../c",
      "products?counts=1\\x",
    ]) {
      expect(allowedGet(bad)).toBeNull();
    }
    expect(allowedGet(7)).toBeNull();
    expect(allowedGet(null)).toBeNull();
  });
});

describe("act bodies", () => {
  test("only the dashboard's own fields", () => {
    expect(actBodyOf({ matchId: 3, action: "save", draft: "x" })).toEqual({
      matchId: 3,
      action: "save",
      draft: "x",
    });
    expect(
      actBodyOf({ matchId: 3, action: "posted", postedUrl: "https://x", postedElsewhere: true }),
    ).not.toBeNull();
    for (const bad of [
      null,
      "x",
      { matchId: 0, action: "save" },
      { matchId: 1, action: "delete" },
      { matchId: 1, action: "save", extra: 1 },
      { matchId: 1, action: "save", draft: 5 },
      { matchId: 1, action: "save", draft: "x".repeat(40_001) },
      { matchId: 1, action: "posted", postedElsewhere: "yes" },
    ]) {
      expect(actBodyOf(bad)).toBeNull();
    }
  });
});

describe("get and act through the module", () => {
  test("the token is added, the answer is {status, body}, and nothing of the token reaches the page", async () => {
    const w = world();
    const got = (await w.fake.page(S, "get", { body: { path: "match/41" } })) as {
      status: number;
      body: { card: { matchId: number } };
    };
    expect(got.status).toBe(200);
    expect(got.body.card.matchId).toBe(41);
    const acted = (await w.fake.page(S, "act", {
      body: { body: { matchId: 41, action: "save", draft: "typed" } },
    })) as { status: number };
    expect(acted.status).toBe(200);
    expect(w.srv.seen.every((s) => s.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(JSON.stringify([got, acted, w.fake.logs])).not.toContain(TOKEN);
  });

  test("a refused path makes no request", async () => {
    const w = world();
    const refused = (await w.fake.page(S, "get", { body: { path: "../act" } })) as {
      status: number;
    };
    expect(refused.status).toBe(400);
    expect(
      await w.fake.page(S, "act", { body: { body: { matchId: 1, action: "wipe" } } }),
    ).toMatchObject({ status: 400 });
    expect(w.srv.seen).toEqual([]);
  });

  test("a redirect is not followed and is not an answer", async () => {
    const w = world();
    w.srv.intercept = () =>
      new Response("", { status: 302, headers: { location: "https://login.example/" } });
    const got = (await w.fake.page(S, "get", { body: { path: "products" } })) as {
      status: number;
      body: unknown;
    };
    expect(got).toEqual({ status: 302, body: null });
    expect(w.srv.seen).toHaveLength(1);
  });

  test("no HTTP answer is status 0; no token is 401 and no request", async () => {
    const w = world();
    w.srv.down = true;
    expect(await w.fake.page(S, "get", { body: { path: "products" } })).toEqual({
      status: 0,
      body: null,
    });
    w.srv.seen.length = 0;
    w.fake.secrets.delete("apiToken");
    const none = (await w.fake.page(S, "get", { body: { path: "products" } })) as {
      status: number;
    };
    expect(none.status).toBe(401);
    expect(w.srv.seen).toEqual([]);
    expect(JSON.stringify(w.srv.everything)).not.toContain("undefined");
  });

  test("a page action refreshes the chip count soon after", async () => {
    const w = world([makeCard()], { chipAtStart: false });
    await w.fake.page(S, "act", { body: { body: { matchId: 41, action: "skip" } } });
    await Bun.sleep(2300);
    const gets = w.srv.seen.filter((s) => s.path === "products?counts=1");
    expect(gets).toHaveLength(1);
    expect(w.fake.shown.at(-1)?.statusBar[0]?.label).toBe("Threadhawk 0");
  });

  test("a stopped extension answers like prifly does: the panel throws", async () => {
    const w = world();
    w.fake.stop();
    await expect(w.fake.page(S, "bundle")).rejects.toThrow("not running");
  });
});

describe("on-screen state", () => {
  test("kept apart per session, kept after the frame goes, tolerant of bad fields", async () => {
    const w = world();
    await show(w, "a", 41, 7);
    await show(w, "b", 42, 8, { tab: "approved" });
    await w.fake.page("c", "screen", {
      body: { product: 5, tab: null, matchId: "x", unsaved: "no" },
    });
    expect(await w.fake.callTool("threadhawk_thread", {}, "a")).toContain("Match 41");
    // Session b's own card (this fake has no card 42), never a's.
    const b = await w.fake.callTool("threadhawk_thread", {}, "b");
    expect(b).toContain("Match 42.");
    expect(b).not.toContain("Match 41");
    expect(await w.fake.callTool("threadhawk_thread", {}, "c")).toContain("no thread is on screen");
    expect(await w.fake.callTool("threadhawk_thread", {}, "d")).toContain("no thread is on screen");
  });

  test("bounded: the longest untouched session is dropped", async () => {
    const w = world();
    for (let i = 0; i < 80; i++)
      await w.fake.page(`s${i}`, "screen", {
        body: { product: "p", tab: "review", matchId: 41, threadId: 7 },
      });
    expect(await w.fake.callTool("threadhawk_thread", {}, "s0")).toContain(
      "no thread is on screen",
    );
    expect(await w.fake.callTool("threadhawk_thread", {}, "s79")).toContain("Match 41");
  });
});

describe("orders", () => {
  test("delivered once to a page with a cursor, and a second window gets its own copy", async () => {
    const w = world();
    const one = pager(w, S);
    const two = pager(w, S);
    await one();
    await two();
    await w.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    expect((await one()).orders).toHaveLength(1);
    expect((await one()).orders).toHaveLength(0);
    expect((await two()).orders).toHaveLength(1);
    expect((await two()).orders).toHaveLength(0);
  });

  test("a reload gets the orders no page had yet, once, and otherwise one open back to where it was", async () => {
    const live = world();
    await show(live, S, 41, 7, { tab: "approved" });
    await live.fake.callTool("threadhawk_save_draft", { text: "x" }, S);
    const fresh = await live.fake.page(S, "orders");
    const kinds = (fresh as { orders: { order: { kind: string } }[] }).orders.map(
      (o) => o.order.kind,
    );
    // The fresh page has not had "changed"; it is told where to return as well.
    expect(kinds).toEqual(["open", "changed"]);
    expect(
      (fresh as { orders: { order: Record<string, unknown> }[] }).orders[0]?.order,
    ).toMatchObject({ kind: "open", product: "liveconquest", tab: "approved", matchId: 41 });
    // Not answered yet (the page has not polled again): a reload gets them again.
    const again = (await live.fake.page(S, "orders")) as { orders: { order: { kind: string } }[] };
    expect(again.orders.map((o) => o.order.kind)).toEqual(["open", "changed"]);
    // Once a page polls on with its cursor the orders count as delivered.
    const next = pager(live, S);
    const first = await next();
    await next();
    const later = (await live.fake.page(S, "orders")) as { orders: { order: { kind: string } }[] };
    expect(first.orders.length).toBeGreaterThan(0);
    expect(later.orders.map((o) => o.order.kind)).toEqual(["open"]);
  });

  test("a pending open is not doubled by the way back", async () => {
    const w = world();
    await show(w, S, 41, 7);
    await w.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    const fresh = (await w.fake.page(S, "orders")) as {
      orders: { order: Record<string, unknown> }[];
    };
    expect(fresh.orders.map((o) => o.order["tab"])).toEqual(["posted"]);
  });

  test("an extension restart starts a new epoch and the page that polls with the old one misses no new order", async () => {
    const documents = new Map<string, unknown>();
    const first = world([makeCard()], { documents });
    const page = pager(first, S);
    await page();
    await first.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    expect((await page()).orders).toHaveLength(1);
    const oldCursor = await first.fake.page(S, "orders");
    first.fake.stop();
    const second = world([makeCard()], { documents });
    await second.fake.callTool("threadhawk_open", { tab: "skipped" }, S);
    const answer = (await second.fake.page(S, "orders", {
      query: {
        epoch: (oldCursor as { epoch: string }).epoch,
        after: String((oldCursor as { seq: number }).seq),
      },
    })) as { epoch: string; orders: { order: Record<string, unknown> }[] };
    expect(answer.epoch).not.toBe((oldCursor as { epoch: string }).epoch);
    expect(answer.orders.map((o) => o.order["tab"])).toEqual(["skipped"]);
  });

  test("the queue is bounded", async () => {
    const w = world();
    for (let i = 0; i < 100; i++) await w.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    const fresh = (await w.fake.page(S, "orders")) as { orders: unknown[] };
    expect(fresh.orders.length).toBeLessThanOrEqual(41);
  });

  test("the poll makes no request to Threadhawk", async () => {
    const w = world();
    await w.fake.page(S, "orders");
    await w.fake.page(S, "orders", { query: { epoch: "x", after: "3" } });
    expect(w.srv.seen).toEqual([]);
  });
});

describe("orders are delivered when answered, not when received", () => {
  test("a page with a cursor gets each order exactly once, and a page that dies before polling again gets it again", async () => {
    const w = world();
    await show(w, S, 41, 7);
    await w.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    const a = pager(w, S);
    const first = await a();
    expect(first.orders.map((o) => o.order["tab"])).toContain("posted");
    expect((await a()).orders).toEqual([]);
    // The next poll with the cursor has acknowledged them: a reload sees only the way back.
    const reloaded = (await w.fake.page(S, "orders")) as {
      orders: { order: Record<string, unknown> }[];
    };
    expect(reloaded.orders.map((o) => o.order["tab"])).not.toContain("posted");
  });

  test("an order a fresh page received but never acknowledged is sent to the next fresh page", async () => {
    const w = world();
    await show(w, S, 41, 7);
    await w.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    const dead = (await w.fake.page(S, "orders")) as {
      orders: { order: Record<string, unknown> }[];
    };
    const next = (await w.fake.page(S, "orders")) as {
      orders: { order: Record<string, unknown> }[];
    };
    expect(dead.orders.map((o) => o.order["tab"])).toContain("posted");
    expect(next.orders.map((o) => o.order["tab"])).toContain("posted");
  });
});
