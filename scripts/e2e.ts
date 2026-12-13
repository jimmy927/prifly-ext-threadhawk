/**
 * Runs the extension's tools and page routes against a real, seeded Threadhawk:
 *
 *   THREADHAWK_API_TOKEN=… bun scripts/e2e.ts <baseUrl>
 *
 * Opens the queue, reads the product and a thread, saves and revises a reply,
 * approves, tries a wrong address and a right one, and skips several, printing
 * each answer. It WRITES to that Threadhawk (reply drafts, approve, skip,
 * posted), so point it only at a throwaway ledger. The token is read from the
 * environment, used only through the module, and checked to be in no output.
 */

import { refreshChip } from "../index";
import { fakeApi } from "../test/fake-api";

const BASE = (Bun.argv[2] ?? "").replace(/\/+$/, "");
const TOKEN = Bun.env["THREADHAWK_API_TOKEN"] ?? "";
if (BASE === "" || TOKEN === "")
  throw new Error("usage: THREADHAWK_API_TOKEN=… bun scripts/e2e.ts <baseUrl>");

const S = "e2e-session";
const out: string[] = [];
const say = (step: string, text: unknown) => {
  const line = `## ${step}\n${typeof text === "string" ? text : JSON.stringify(text, null, 1)}`;
  out.push(line);
  console.log(`${line}\n`);
};

const fake = fakeApi({
  settings: { baseUrl: BASE },
  secrets: { apiToken: TOKEN },
  chipAtStart: false,
});
const tool = (name: string, args: Record<string, unknown> = {}) => fake.callTool(name, args, S);
const page = (path: string, init?: { query?: Record<string, string>; body?: unknown }) =>
  fake.page(S, path, init);
const check = (ok: boolean, what: string) => {
  say(ok ? "PASS" : "FAIL", what);
  if (!ok) process.exitCode = 1;
};

type Card = {
  matchId: number;
  threadId: number;
  title: string;
  venue: string;
  url: string;
  draft: string | null;
};
const got = async (path: string) =>
  (await page("get", { body: { path } })) as { status: number; body: unknown };

const products = await got("products?counts=1");
say("products through the page route", products);
const first = (
  products.body as { products: { id: string; name: string; status: string }[] }
).products.find((p) => p.status === "active");
if (first === undefined) throw new Error("no active product in this Threadhawk");

say("threadhawk_open", await tool("threadhawk_open", { product: first.name.toUpperCase() }));
const polled = (await page("orders")) as { epoch: string; seq: number };
say("the open order, as a fresh page gets it", polled);
const bundle = (await page("bundle")) as { state: string; version?: string; js?: string };
check(
  bundle.state === "bundle" && (bundle.js?.length ?? 0) > 1000,
  `the page bundle ${bundle.version ?? ""} (${bundle.js?.length ?? 0} bytes)`,
);
say("threadhawk_product", await tool("threadhawk_product", { product: first.id }));

const queue = (await got(`queue?product=${first.id}&status=review&sort=priority`)).body as {
  cards: Card[];
};
const cards = queue.cards;
if (cards.length < 5) throw new Error(`need at least 5 cards to review, got ${cards.length}`);
// A card with no reply yet shows the "writing" mark; the others fill the rest.
const bare = cards.find((c) => c.draft === null) ?? cards[0];
if (bare === undefined) throw new Error("no cards");
const [one, two, ...rest] = [bare, ...cards.filter((c) => c !== bare)] as [Card, Card, ...Card[]];
await page("screen", {
  body: {
    product: first.id,
    tab: "review",
    venue: null,
    matchId: one.matchId,
    threadId: one.threadId,
    dirty: false,
    unsaved: [],
  },
});
say(
  "threadhawk_thread (no id: the one on screen, for a reply)",
  await tool("threadhawk_thread", { forReply: true }),
);
say(
  "orders after forReply (this page's cursor)",
  await page("orders", { query: { epoch: polled.epoch, after: String(polled.seq) } }),
);

say(
  "threadhawk_save_draft",
  await tool("threadhawk_save_draft", { text: "First try: this answers the question directly." }),
);
say(
  "threadhawk_save_draft (revise)",
  await tool("threadhawk_save_draft", {
    text: "Second try: shorter. I made Live Conquest, which fits if you want ranked play.",
  }),
);
const afterSave = ((await got(`match/${one.matchId}`)).body as { card: Card }).card;
check(
  afterSave.draft?.startsWith("Second try") === true,
  "the revised reply is the card's draft on the server",
);

say("threadhawk_approve (card on screen)", await tool("threadhawk_approve", {}));
say("confirm card of approve", fake.confirms.at(-1) ?? null);
say(
  "threadhawk_posted, wrong address",
  await tool("threadhawk_posted", { url: "https://example.com/not-this-thread" }),
);
say(
  "threadhawk_posted, the thread's own address",
  await tool("threadhawk_posted", { url: `${one.url.replace(/\/+$/, "")}/e2ereply1/` }),
);

const skipIds = [two, ...rest.slice(0, 2)].map((c) => c.matchId);
say(
  "threadhawk_skip several",
  await tool("threadhawk_skip", { matches: skipIds, reason: "e2e run: not relevant" }),
);
say("confirm card of skip", fake.confirms.at(-1) ?? null);
say(
  "threadhawk_skip again (already skipped)",
  await tool("threadhawk_skip", { matches: skipIds.slice(0, 1) }),
);

// A page's unsaved text survives, and a save from the session leaves it.
await page("unsaved/save", {
  body: { matchId: two.matchId, text: "typed in the page", seen: null, n: 1 },
});
say("unsaved kept", await page("unsaved/load"));

await refreshChip();
say("status chip", fake.shown.at(-1)?.statusBar[0] ?? null);

const everything = JSON.stringify([out, fake.logs, fake.shown, fake.confirms]);
check(!everything.includes(TOKEN), "the token is in no output, log, chip or card");
fake.stop();
