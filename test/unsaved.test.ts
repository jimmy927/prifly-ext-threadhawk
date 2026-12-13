import { describe, expect, test } from "bun:test";
import { KEPT_SESSIONS } from "../unsaved";
import { makeCard } from "./fake-server";
import { cleanUp, pager, world } from "./world";

cleanUp();

type Reply = {
  ok: boolean;
  entries?: { matchId: number; text: string; seen: string | null }[];
  reason?: string;
};
const save = (
  w: ReturnType<typeof world>,
  s: string,
  matchId: number,
  text: string | null,
  n: number,
  seen: string | null = null,
) => w.fake.page(s, "unsaved/save", { body: { matchId, text, seen, n } }) as Promise<Reply>;
const load = (w: ReturnType<typeof world>, s: string) =>
  w.fake.page(s, "unsaved/load") as Promise<Reply>;

describe("kept unsaved text", () => {
  test("kept apart per session and per card", async () => {
    const w = world();
    await save(w, "a", 1, "a one", 1);
    await save(w, "a", 2, "a two", 2);
    await save(w, "b", 1, "b one", 3, "server text");
    expect((await load(w, "a")).entries).toEqual([
      { matchId: 1, text: "a one", seen: null },
      { matchId: 2, text: "a two", seen: null },
    ]);
    expect((await load(w, "b")).entries).toEqual([
      { matchId: 1, text: "b one", seen: "server text" },
    ]);
    expect((await load(w, "c")).entries).toEqual([]);
  });

  test("survives the extension being stopped and started again with the same state", async () => {
    const documents = new Map<string, unknown>();
    const first = world([makeCard()], { documents });
    await save(first, "a", 7, "typed words", 1, "old reply");
    first.fake.stop();
    const second = world([makeCard()], { documents });
    expect((await load(second, "a")).entries).toEqual([
      { matchId: 7, text: "typed words", seen: "old reply" },
    ]);
  });

  test("null forgets one card and leaves the others", async () => {
    const w = world();
    await save(w, "a", 1, "x", 1);
    await save(w, "a", 2, "y", 2);
    expect((await save(w, "a", 1, null, 3)).ok).toBe(true);
    expect((await load(w, "a")).entries?.map((e) => e.matchId)).toEqual([2]);
  });

  test("a late older call is ignored, also after a forget and from an older page instance", async () => {
    const w = world();
    await save(w, "a", 1, "new", 10);
    await save(w, "a", 1, "old", 9);
    expect((await load(w, "a")).entries?.[0]?.text).toBe("new");
    await save(w, "a", 1, null, 11);
    await save(w, "a", 1, "late", 10);
    expect((await load(w, "a")).entries).toEqual([]);
    // A newer page instance (a bigger number) is taken.
    await save(w, "a", 1, "again", 5_000_000);
    expect((await load(w, "a")).entries?.[0]?.text).toBe("again");
  });

  test("40 000 characters are kept whole, multi-byte text over 64 KB too; one more is refused and nothing changes", async () => {
    const w = world();
    const wide = "å漢".repeat(20_000);
    expect(wide.length).toBe(40_000);
    expect(new TextEncoder().encode(wide).length).toBeGreaterThan(65_536);
    expect((await save(w, "a", 1, wide, 1)).ok).toBe(true);
    expect((await load(w, "a")).entries?.[0]?.text).toBe(wide);
    const over = await save(w, "a", 1, `${wide}x`, 2);
    expect(over.ok).toBe(false);
    expect(over.reason).toContain("40000");
    expect((await load(w, "a")).entries?.[0]?.text).toBe(wide);
  });

  test("the text is in no log, and not in a refusal's reason", async () => {
    const w = world();
    await save(w, "a", 1, "secret words typed by the person", 1);
    await save(w, "a", 1, `${"secret words ".repeat(5000)}`, 2);
    await save(w, "a", 1, "x".repeat(40_001), 3);
    expect(JSON.stringify(w.fake.logs)).not.toContain("secret words");
  });

  test("load rejects when state cannot be read; never an empty list for that", async () => {
    const w = world([makeCard()], { features: ["secrets", "settings"] });
    const answer = await load(w, "a");
    expect(answer.ok).toBe(false);
    expect(answer.reason).toContain("no state");
    expect((await save(w, "a", 1, "x", 1)).ok).toBe(false);
    const broken = world();
    const state = (broken.fake.api as unknown as { state: { get: () => Promise<unknown> } }).state;
    state.get = async () => {
      throw new Error("disk full");
    };
    expect(await load(broken, "a")).toEqual({ ok: false, reason: "disk full" });
  });

  test("a save that cannot be written rejects", async () => {
    const w = world();
    (w.fake.api as unknown as { state: { update: () => Promise<unknown> } }).state.update =
      async () => {
        throw new Error("read-only");
      };
    expect(await save(w, "a", 1, "x", 1)).toEqual({ ok: false, reason: "read-only" });
  });

  test("bad bodies are refused", async () => {
    const w = world();
    expect((await save(w, "a", 0, "x", 1)).ok).toBe(false);
    expect(
      await w.fake.page("a", "unsaved/save", { body: { matchId: 1, text: 5, n: 1 } }),
    ).toMatchObject({ ok: false });
    expect(await w.fake.page("", "unsaved/load")).toMatchObject({ ok: false });
  });

  test("the sessions kept are bounded; the longest untouched is dropped", async () => {
    const w = world();
    for (let i = 0; i < KEPT_SESSIONS + 5; i++) await save(w, `s${i}`, 1, `t${i}`, 1);
    expect((await load(w, "s0")).entries).toEqual([]);
    expect((await load(w, `s${KEPT_SESSIONS + 4}`)).entries).toHaveLength(1);
  });
});

describe("the tools and the kept text", () => {
  test("save_draft leaves the kept text and warns, with the page open and with it closed", async () => {
    const w = world();
    const poll = pager(w, "a");
    await poll();
    await w.fake.page("a", "screen", {
      body: {
        product: "liveconquest",
        tab: "review",
        matchId: 41,
        threadId: 7,
        dirty: true,
        unsaved: [41],
      },
    });
    await save(w, "a", 41, "my words", 1);
    const open = await w.fake.callTool("threadhawk_save_draft", { text: "session words" }, "a");
    expect(open).toContain("asks them which to keep");
    expect((await load(w, "a")).entries).toEqual([{ matchId: 41, text: "my words", seen: null }]);
    // The frame is gone (no poll for a while): the kept entry is what is known.
    const closed = world();
    await closed.fake.page("a", "screen", {
      body: { product: "liveconquest", tab: "review", matchId: 41, threadId: 7, dirty: true },
    });
    await save(closed, "a", 41, "my words", 1);
    const text = await closed.fake.callTool(
      "threadhawk_save_draft",
      { text: "session words" },
      "a",
    );
    expect(text).toContain("asks them which to keep");
    expect((await load(closed, "a")).entries?.[0]?.text).toBe("my words");
  });

  test("a card with no unsaved text gets no warning", async () => {
    const w = world();
    await w.fake.page("a", "screen", {
      body: { product: "liveconquest", tab: "review", matchId: 41, threadId: 7 },
    });
    expect(await w.fake.callTool("threadhawk_save_draft", { text: "x" }, "a")).not.toContain(
      "which to keep",
    );
  });

  test("a null for a card nothing is held for is accepted quietly, and an older text arriving later does not undo it", async () => {
    const w = world();
    expect(await save(w, "a", 9, null, 5)).toMatchObject({ ok: true });
    expect((await load(w, "a")).entries).toEqual([]);
    // A timed-out attempt arriving late with a lower number.
    expect(await save(w, "a", 9, "late", 4)).toMatchObject({ ok: true });
    expect((await load(w, "a")).entries).toEqual([]);
  });
});
