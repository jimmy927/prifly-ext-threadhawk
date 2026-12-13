import { describe, expect, test } from "bun:test";
import { ALIVE_MS } from "../orders";
import { ALL_FEATURES } from "./fake-api";
import { makeCard } from "./fake-server";
import { cleanUp, pager, show, world } from "./world";

cleanUp();

const S = "session-a";
const poll = (w: ReturnType<typeof world>, s = S) => pager(w, s)();

describe("threadhawk_open", () => {
  test("shows the view when no page is up, sends the open order, says the count", async () => {
    const w = world();
    const text = await w.fake.callTool("threadhawk_open", { product: "live conquest" }, S);
    expect(text).toContain("Shown beside the chat. 1 thread to review.");
    expect(text).toContain("On screen: Live Conquest, to review.");
    expect(w.fake.viewShown).toEqual([{ sessionId: S, viewId: "queue", params: {} }]);
    // The fresh page gets the open exactly once.
    const next = pager(w, S);
    const first = await next();
    expect(first.orders.map((o) => o.order)).toEqual([
      { kind: "open", product: "liveconquest", tab: "review" },
    ]);
    expect((await next()).orders).toEqual([]);
  });

  test("a page that is up gets an order and the view is not shown again", async () => {
    const w = world();
    await show(w, S, 41, 7);
    const text = await w.fake.callTool("threadhawk_open", { tab: "approved" }, S);
    expect(text).toContain("Shown beside the chat. 0 approved.");
    expect(w.fake.viewShown).toEqual([]);
  });

  test("a page holding unsaved text on the open reply says so and does not claim it opened", async () => {
    const w = world();
    await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
    const text = await w.fake.callTool("threadhawk_open", { tab: "posted" }, S);
    expect(text).toContain("holds unsaved text");
    expect(text).toContain("save or discard");
    expect(text).not.toContain("Shown beside the chat");
  });

  test("the product is optional with one active product, case-insensitive, and unknown ones are listed", async () => {
    const w = world();
    expect(await w.fake.callTool("threadhawk_open", {}, S)).toContain("Shown beside the chat");
    expect(await w.fake.callTool("threadhawk_open", { product: "LIVECONQUEST" }, S)).toContain(
      "Shown",
    );
    const unknown = await w.fake.callTool("threadhawk_open", { product: "nothing" }, S);
    expect(unknown).toContain('no product is called "nothing"');
    expect(unknown).toContain("Live Conquest (liveconquest)");
  });

  test("a match is checked and goes in the order; a venue is looked up by name", async () => {
    const w = world();
    const text = await w.fake.callTool("threadhawk_open", { match: 41, venue: "R/RTS" }, S);
    expect(text).toContain('thread "Looking for an RTS" (r/rts), match 41');
    const [order] = (await poll(w)).orders;
    expect(order?.order).toMatchObject({ kind: "open", matchId: 41, venue: "reddit-rts" });
    expect(await w.fake.callTool("threadhawk_open", { match: 999 }, S)).toContain(
      "no thread with match id 999",
    );
    expect(await w.fake.callTool("threadhawk_open", { venue: "r/none" }, S)).toContain(
      'no venue "r/none"',
    );
  });

  test("an older prifly without session views says to update; other tools work", async () => {
    const w = world([makeCard()], { features: ALL_FEATURES.filter((f) => f !== "session-views") });
    const text = await w.fake.callTool("threadhawk_open", {}, S);
    expect(text).toContain("Not done:");
    expect(text).toContain("Update prifly");
    expect(await w.fake.callTool("threadhawk_products", {}, S)).toContain("liveconquest");
  });

  test("an older server without counts opens with no number", async () => {
    const w = world();
    w.srv.old = true;
    const text = await w.fake.callTool("threadhawk_open", {}, S);
    expect(text.startsWith("Shown beside the chat.\n")).toBe(true);
  });

  test("not set up, a wrong token and a dead server are said in words", async () => {
    const w = world();
    w.fake.secrets.delete("apiToken");
    expect(await w.fake.callTool("threadhawk_open", {}, S)).toContain("Threadhawk is not set up");
    w.fake.secrets.set("apiToken", "wrong");
    await expect(w.fake.callTool("threadhawk_open", {}, S)).resolves.toContain(
      "refused the API token",
    );
    w.fake.secrets.set("apiToken", "wrong");
    w.srv.down = true;
    expect(await w.fake.callTool("threadhawk_open", {}, S)).toContain("cannot be reached");
  });
});

test("threadhawk_product gives the approved facts as Markdown", async () => {
  const w = world();
  const text = await w.fake.callTool("threadhawk_product", { product: "Live Conquest" }, S);
  expect(text).toContain("# Live Conquest (liveconquest)");
  expect(text).toContain("**What it is:** A browser RTS.");
  expect(text).toContain("- **Ranked mode** Ladder with seasons.");
  expect(text).toContain("- **Mobile app** No native app.");
  expect(text).toContain("I work on it.");
  expect(text).toContain("Indie devs");
});

describe("threadhawk_thread", () => {
  test("without an id it is the thread on screen, and names match, title, venue, policy, reply and unsaved text", async () => {
    const w = world();
    await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
    const text = await w.fake.callTool("threadhawk_thread", {}, S);
    expect(text).toContain('Match 41: "Looking for an RTS" (r/rts).');
    expect(text).toContain("Promo policy: promo if disclosed.");
    expect(text).toContain("It has a reply.");
    expect(text).toContain("typed text for this reply in the page and not saved");
    expect(text).toContain("Body of thread 7");
  });

  test("when the page is gone the kept text still warns", async () => {
    const w = world();
    await w.fake.page(S, "unsaved/save", { body: { matchId: 41, text: "mine", seen: null, n: 1 } });
    await show(w, S, 41, 7);
    // The page is on screen and says nothing unsaved: its own report wins.
    expect(await w.fake.callTool("threadhawk_thread", {}, S)).not.toContain("typed text");
    const w2 = world();
    await w2.fake.page(S, "screen", {
      body: { product: "liveconquest", tab: "review", matchId: 41, threadId: 7 },
    });
    await w2.fake.page(S, "unsaved/save", {
      body: { matchId: 41, text: "mine", seen: null, n: 1 },
    });
    expect(await w2.fake.callTool("threadhawk_thread", {}, S)).toContain(
      "typed text for this reply",
    );
  });

  test("nothing on screen and no id says how to choose; another session's card is never used", async () => {
    const w = world();
    await show(w, "other", 41, 7);
    expect(await w.fake.callTool("threadhawk_thread", {}, S)).toContain(
      "no thread is on screen in this session",
    );
  });

  test("forReply marks the card as being written when it has no reply, until saved", async () => {
    const w = world([makeCard({ draft: null })]);
    const poll = pager(w, S);
    await show(w, S, 41, 7);
    await poll();
    await w.fake.callTool("threadhawk_thread", { forReply: true }, S);
    expect((await poll()).orders.map((o) => o.order)).toEqual([{ kind: "writing", matchId: 41 }]);
    await w.fake.callTool("threadhawk_save_draft", { text: "x" }, S);
    const kinds = (await poll()).orders.map((o) => o.order);
    expect(kinds).toContainEqual({ kind: "writing", matchId: null });
    expect(kinds).toContainEqual({ kind: "changed" });
  });

  test("forReply does nothing for a card that has a reply, or one not on screen", async () => {
    const w = world();
    const poll = pager(w, S);
    await show(w, S, 41, 7);
    await poll();
    await w.fake.callTool("threadhawk_thread", { forReply: true }, S);
    await w.fake.callTool("threadhawk_thread", { threadId: 9, forReply: true }, S);
    expect((await poll()).orders).toEqual([]);
  });

  test("another card coming on screen ends the mark", async () => {
    const w = world([makeCard({ draft: null }), makeCard({ matchId: 42, threadId: 8 })]);
    const poll = pager(w, S);
    await show(w, S, 41, 7);
    await w.fake.callTool("threadhawk_thread", { forReply: true }, S);
    await poll();
    await show(w, S, 42, 8);
    expect((await poll()).orders.map((o) => o.order)).toContainEqual({
      kind: "writing",
      matchId: null,
    });
  });
});

describe("threadhawk_open fixes", () => {
  test("ALIVE_MS is about two and a half seconds", () => {
    expect(ALIVE_MS).toBe(2500);
  });

  test("when prifly cannot show the view the answer says so and the order is taken back", async () => {
    const w = world([makeCard()], { showThrows: true });
    const text = await w.fake.callTool("threadhawk_open", { product: "live conquest" }, S);
    expect(text).toBe("Not done: prifly could not show the view.");
    expect((await poll(w)).orders).toEqual([]);
  });

  test("with only a match and several products the one holding the card is found", async () => {
    const w = world([makeCard()]);
    w.srv.other = [makeCard({ matchId: 77, threadId: 9, product: "otherthing" })];
    const text = await w.fake.callTool("threadhawk_open", { match: 77 }, S);
    expect(text).not.toContain("Not done");
    const first = await poll(w);
    expect(first.orders.map((o) => o.order)[0]).toMatchObject({
      kind: "open",
      product: "otherthing",
      matchId: 77,
    });
  });

  test("the product on screen is tried first", async () => {
    const w = world([makeCard()]);
    w.srv.other = [makeCard({ matchId: 77, threadId: 9 })];
    await show(w, S, 41, 7, { product: "otherthing" });
    await w.fake.callTool("threadhawk_open", { match: 77 }, S);
    const queues = w.srv.seen.filter((x) => x.path.startsWith("queue?"));
    expect(queues[0]?.path).toContain("product=otherthing");
  });

  test("a match no product's queue lists asks for the product, and names them", async () => {
    const w = world([makeCard()]);
    w.srv.other = [makeCard({ matchId: 77, threadId: 9 })];
    w.srv.intercept = (seen) =>
      seen.path.startsWith("queue?")
        ? new Response(
            JSON.stringify({
              product: "x",
              status: "review",
              sort: "priority",
              venue: null,
              cards: [],
              venues: [],
              truncated: false,
            }),
          )
        : undefined;
    const text = await w.fake.callTool("threadhawk_open", { match: 41 }, S);
    expect(text).toContain("could not tell which product match 41 belongs to");
    expect(text).toContain("Live Conquest (liveconquest)");
    expect(text).toContain("Other Thing (otherthing)");
  });

  test("a failed queue read is the reason given, not 'say which'", async () => {
    const w = world([makeCard()]);
    w.srv.other = [makeCard({ matchId: 77, threadId: 9 })];
    w.srv.intercept = (seen) =>
      seen.path.startsWith("queue?") ? new Response("{}", { status: 401 }) : undefined;
    const text = await w.fake.callTool("threadhawk_open", { match: 41 }, S);
    expect(text).toContain("Not done:");
    expect(text).not.toContain("could not tell which product");
  });
});
