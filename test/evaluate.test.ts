import { describe, expect, test } from "bun:test";
import { makeCard } from "./fake-server";
import { cleanUp, show, world } from "./world";

cleanUp();

const S = "session-a";
const MODEL = "claude-opus-5-5";
const EVAL = { relevance: 80, asks: "An RTS", fit: "Fits", angle: "Ranked", model: MODEL };

const waiting = () =>
  makeCard({ status: "draft", relevance: null, asks: null, fit: null, angle: null, draft: null });

describe("threadhawk_evaluate", () => {
  test("saves with no card, sends exactly what was given, repeats the server's answer, refreshes the page", async () => {
    const w = world();
    await show(w, S, 41, 7);
    const text = await w.fake.callTool("threadhawk_evaluate", { ...EVAL, audience: "devs" }, S);
    expect(w.fake.confirms).toEqual([]);
    expect(w.srv.acts()[0]?.body).toEqual({
      matchId: 41,
      action: "save",
      evaluation: { ...EVAL, audience: "devs" },
    });
    expect(text).toContain("Evaluation saved.");
    expect(text).toContain('Thread: "Looking for an RTS" (r/rts), match 41.');
    expect(text).toContain("relevance 80 · promo policy disclosed · audience devs");
    expect(text).toContain("Asks: An RTS");
    expect(text).toContain("Angle: Ranked");
    expect(text).toContain(`Evaluated by: session (${MODEL})`);
    expect(text).not.toContain("moved from");
    const polled = (await w.fake.page(S, "orders")) as { orders: { order: { kind: string } }[] };
    expect(polled.orders.map((o) => o.order.kind)).toContain("changed");
  });

  test("audience null is sent as null, a left-out audience is not sent at all", async () => {
    const w = world();
    await w.fake.callTool("threadhawk_evaluate", { match: 41, audience: null, model: MODEL }, S);
    await w.fake.callTool("threadhawk_evaluate", { match: 41, relevance: 5, model: MODEL }, S);
    const [first, second] = w.srv.acts().map((a) => (a.body as { evaluation: object }).evaluation);
    expect(first).toEqual({ audience: null, model: MODEL });
    expect("audience" in (second ?? {})).toBe(false);
  });

  test("a waiting thread that gets asks, fit and angle moves to review, and the answer says so", async () => {
    const w = world([waiting()]);
    const text = await w.fake.callTool("threadhawk_evaluate", { match: 41, ...EVAL }, S);
    expect(text).toContain("It moved from waiting to be read to review.");
    expect(w.srv.cards.get(41)?.status).toBe("review");
  });

  test("the server's own sentences are passed on and nothing is half done", async () => {
    const w = world([waiting()]);
    const missing = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, relevance: 3, model: MODEL },
      S,
    );
    expect(missing).toBe("Not done: a thread that goes to review needs asks, fit, angle.");
    const audience = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, ...EVAL, audience: "nope" },
      S,
    );
    expect(audience).toBe('Not done: no audience "nope": the keys are devs, founders.');
    expect(w.srv.cards.get(41)?.status).toBe("draft");
    const forbidding = world([makeCard({ venuePolicy: "forbidden" })]);
    const loosened = await forbidding.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, promoPolicy: "allowed", model: MODEL },
      S,
    );
    expect(loosened).toBe("Not done: this venue forbids promotion: its policy cannot be loosened.");
  });

  test("a reply goes in the same call; unsaved text in the page is kept and said", async () => {
    const w = world();
    await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
    const text = await w.fake.callTool(
      "threadhawk_evaluate",
      { ...EVAL, reply: "FLAG a reply" },
      S,
    );
    expect(w.srv.acts()).toHaveLength(1);
    expect(w.srv.acts()[0]?.body).toMatchObject({ action: "save", draft: "FLAG a reply" });
    expect(text).toContain("Reply saved. The check says: it names Live Conquest");
    expect(text).toContain("asks them which to keep");
    const plain = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, relevance: 1, model: MODEL },
      S,
    );
    expect(plain).not.toContain("Reply saved");
    expect(plain).not.toContain("asks them which to keep");
  });

  test("a reply the server trims still counts as saved: the being-written mark ends", async () => {
    const w = world([makeCard({ draft: null })]);
    await w.fake.callTool("threadhawk_thread", { match: 41, forReply: true }, S);
    await w.fake.page(S, "orders");
    const text = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, ...EVAL, reply: "My reply\n" },
      S,
    );
    expect(text).toContain("Reply saved.");
    const polled = (await w.fake.page(S, "orders")) as { orders: { order: object }[] };
    expect(polled.orders.map((o) => o.order)).toContainEqual({ kind: "writing", matchId: null });
  });

  test("a 200 without an evaluation still tells of unsaved text when its reply was saved", async () => {
    const w = world();
    w.srv.ignoresNew = true;
    await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
    const text = await w.fake.callTool("threadhawk_evaluate", { ...EVAL, reply: "x" }, S);
    expect(text).toContain("asks them which to keep");
  });

  test("an older server that refuses the new fields: nothing saved, the reply included, save_draft still works", async () => {
    const w = world();
    w.srv.refusesNew = true;
    const text = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, ...EVAL, reply: "x" },
      S,
    );
    expect(text).toContain("Not done:");
    expect(text).toContain("Nothing was saved, the reply included");
    expect(text).toContain("HTTP 400 (unknown field in the request)");
    expect(text).toContain("threadhawk_save_draft still works");
    expect(w.srv.acts()).toHaveLength(1);
    const saved = await w.fake.callTool("threadhawk_save_draft", { text: "ok", match: 41 }, S);
    expect(saved).toContain("Draft saved");
  });

  test("a 200 without an evaluation is not claimed as saved", async () => {
    const w = world();
    w.srv.ignoresNew = true;
    const text = await w.fake.callTool("threadhawk_evaluate", { match: 41, ...EVAL }, S);
    expect(text.startsWith("Not done:")).toBe(true);
    expect(text).toContain("the evaluation was not saved");
    expect(text).not.toContain("Evaluation saved");
  });

  test("limits are checked before anything is sent", async () => {
    const w = world();
    const bad = [
      { model: MODEL },
      { ...EVAL, relevance: 101 },
      { ...EVAL, relevance: null },
      { ...EVAL, audience: "a".repeat(101) },
      { ...EVAL, asks: "x".repeat(2001) },
      { ...EVAL, fit: "" },
      { ...EVAL, promoPolicy: "sure" },
      { match: 41, relevance: 3 },
      { ...EVAL, model: "m".repeat(101) },
    ];
    for (const args of bad) {
      await expect(
        w.fake.callTool("threadhawk_evaluate", { match: 41, ...args }, S),
      ).rejects.toThrow(/bad arguments/);
    }
    expect(w.srv.acts()).toEqual([]);
  });

  test("nothing on screen and no match says how to choose", async () => {
    const w = world();
    expect(await w.fake.callTool("threadhawk_evaluate", EVAL, S)).toContain(
      "no thread is on screen in this session",
    );
  });
});

describe("threadhawk_skip reasons", () => {
  const three = () =>
    [1, 2, 3].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));

  test("a shared reason is sent as skipReason with each skip", async () => {
    const w = world(three());
    await w.fake.callTool("threadhawk_skip", { matches: [1, 2], reason: "off topic" }, S);
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip", skipReason: "off topic" },
      { matchId: 2, action: "skip", skipReason: "off topic" },
    ]);
    expect(w.fake.confirms[0]?.summary).toBe("off topic");
    expect(w.srv.cards.get(1)?.skipReason).toBe("off topic");
  });

  test("a reason per match: each thread shows its own on the card and sends its own", async () => {
    const w = world(three());
    const reasons = [
      { match: 1, reason: "asks for a mobile app" },
      { match: 3, reason: "venue forbids promotion" },
    ];
    const text = await w.fake.callTool("threadhawk_skip", { reasons }, S);
    expect(text).toBe("2 skipped");
    const content = w.fake.confirms[0]?.content ?? "";
    expect(content).toContain("• T1 · r/rts — asks for a mobile app");
    expect(content).toContain("• T3 · r/rts — venue forbids promotion");
    expect(content).not.toContain("T2");
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip", skipReason: "asks for a mobile app" },
      { matchId: 3, action: "skip", skipReason: "venue forbids promotion" },
    ]);
  });

  test("one thread with its own reason shows it as the card's content", async () => {
    const w = world(three());
    await w.fake.callTool("threadhawk_skip", { reasons: [{ match: 2, reason: "too old" }] }, S);
    expect(w.fake.confirms[0]?.content).toBe("too old");
  });

  test("contradictory input is refused in one sentence, nothing is sent", async () => {
    const w = world(three());
    const both = [
      { matches: [1], reasons: [{ match: 1, reason: "a" }] },
      { reason: "x", reasons: [{ match: 1, reason: "a" }] },
      {
        reasons: [
          { match: 1, reason: "a" },
          { match: 1, reason: "b" },
        ],
      },
      { reasons: [{ match: 1, reason: "r".repeat(301) }] },
      { matches: [1], reason: "r".repeat(301) },
    ];
    for (const args of both) {
      await expect(w.fake.callTool("threadhawk_skip", args, S)).rejects.toThrow(/bad arguments/);
    }
    expect(w.srv.acts()).toEqual([]);
    expect(w.fake.confirms).toEqual([]);
  });

  test("without a reason it works as before, and approve's reason is only on the card", async () => {
    const w = world(three());
    await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    await w.fake.callTool("threadhawk_approve", { matches: [2], reason: "good ones" }, S);
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip" },
      { matchId: 2, action: "approve" },
    ]);
    expect(w.fake.confirms[1]?.content).toContain("good ones");
  });

  test("a cancelled skip with reasons sends nothing", async () => {
    const w = world(three(), { confirm: false });
    const text = await w.fake.callTool(
      "threadhawk_skip",
      { reasons: [{ match: 1, reason: "a" }] },
      S,
    );
    expect(text).toBe("Not done: you cancelled");
    expect(w.srv.acts()).toEqual([]);
  });

  test("an older server's 400: each skip is sent again once without the reason, and the answer says they were not stored", async () => {
    const w = world(three());
    w.srv.refusesNew = true;
    const text = await w.fake.callTool(
      "threadhawk_skip",
      { matches: [1, 2], reason: "off topic" },
      S,
    );
    expect(text).toContain("2 skipped");
    expect(text).toContain("The reasons were not stored: this Threadhawk cannot store them yet");
    // The first skip is tried with, then without; the rest go without straight away.
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip", skipReason: "off topic" },
      { matchId: 1, action: "skip" },
      { matchId: 2, action: "skip" },
    ]);
  });

  test("a skip without a reason on an older server says nothing of reasons", async () => {
    const w = world(three());
    w.srv.refusesNew = true;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    expect(text).toBe("Skipped");
  });

  test("a server that takes the skip and ignores the reason: the answer says it was not stored", async () => {
    const w = world(three());
    w.srv.ignoresNew = true;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1], reason: "off topic" }, S);
    expect(text).toContain("Skipped");
    expect(text).toContain("The reasons were not stored");
    const plain = await w.fake.callTool("threadhawk_skip", { matches: [2] }, S);
    expect(plain).not.toContain("not stored");
  });

  test("only a 400 is retried: another refusal is passed on and not sent again", async () => {
    const w = world(three());
    w.srv.intercept = (seen) =>
      seen.method === "POST"
        ? new Response(JSON.stringify({ ok: false, message: "reason too vague" }), {
            status: 422,
            headers: { "content-type": "application/json" },
          })
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1], reason: "meh" }, S);
    expect(text).toContain("reason too vague");
    expect(text).not.toContain("not stored");
    expect(w.srv.acts()).toHaveLength(1);
  });
});

describe("moving on after a skip", () => {
  test("a thread whose skip got no answer is never named as the next one", async () => {
    const cards = [1, 2, 3].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));
    const w = world(cards);
    await show(w, S, 1, 11);
    w.srv.intercept = (seen) =>
      seen.method === "POST" && (seen.body as { matchId: number }).matchId === 2
        ? "drop"
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S);
    expect(text).toContain("may have gone through");
    expect(text).toContain('Next on screen: "T3"');
    expect(text).not.toContain('Next on screen: "T2"');
  });

  test("when only the unsure thread is left nothing is named and nothing is claimed", async () => {
    const cards = [1, 2].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));
    const w = world(cards);
    await show(w, S, 1, 11);
    w.srv.intercept = (seen) =>
      seen.method === "POST" && (seen.body as { matchId: number }).matchId === 2
        ? "drop"
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S);
    expect(text).not.toContain("Next on screen");
    expect(text).not.toContain("Nothing is left");
  });

  test("nothing left in a venue names the venue, not its id", async () => {
    const w = world([makeCard()]);
    await show(w, S, 41, 7, { venue: "reddit-rts" });
    const text = await w.fake.callTool("threadhawk_skip", { matches: [41] }, S);
    expect(text).toContain("Nothing is left to review in r/rts.");
    expect(text).not.toContain("reddit-rts");
  });
});

describe("the page's act through the bridge", () => {
  test("a skip reason and an evaluation pass; ones over the server's limits do not", async () => {
    const w = world();
    const act = (body: object) =>
      w.fake.page(S, "act", { body: { body } }) as Promise<{ status: number }>;
    expect((await act({ matchId: 41, action: "skip", skipReason: "off topic" })).status).toBe(200);
    expect(w.srv.acts().at(-1)?.body).toMatchObject({ skipReason: "off topic" });
    const ev = { matchId: 41, action: "save", evaluation: { relevance: 4, model: MODEL } };
    expect((await act(ev)).status).toBe(200);
    expect((await act({ matchId: 41, action: "skip", skipReason: "x".repeat(301) })).status).toBe(
      400,
    );
    expect(
      (await act({ ...ev, evaluation: { model: MODEL, relevance: 4, extra: 1 } })).status,
    ).toBe(400);
  });
});
