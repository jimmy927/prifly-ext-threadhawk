/**
 * The API's answers as compact Markdown for a model to read: one section per
 * card with the lines the dashboard's Review tab shows (venue, dates, reply
 * window, promo policy, priority, asks / fit / angle, the draft). Copied from
 * threadhawk's apps/mcp/src/format.ts.
 */

import type {
  ApiProductFacts,
  ApiProducts,
  ApiQueue,
  ApiThread,
  PromoPolicy,
  QueueCard,
} from "./schemas";

const DAY_MS = 86_400_000;

function day(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString().slice(0, 10);
}

export function windowNote(card: QueueCard, now: number): string | null {
  if (card.closedReason !== null) return `closed (${card.closedReason})`;
  if (card.replyableUntil === null) return null;
  const days = Math.ceil((card.replyableUntil - now) / DAY_MS);
  return days <= 0 ? "reply window closed" : `closes in ${days} days`;
}

/** The badge's words (threadhawk apps/web views/bits.tsx POLICY_WORD). */
const POLICY_WORD: Record<PromoPolicy, string> = {
  allowed: "promo allowed",
  disclosed: "promo if disclosed",
  forbidden: "promo forbidden",
  unknown: "promo policy unknown",
};

export function policy(card: Pick<QueueCard, "promoPolicy" | "venuePolicy">): string {
  return POLICY_WORD[card.promoPolicy ?? card.venuePolicy];
}

/** The line under the title: venue, audience, dates, replies, window, promo, source. */
function facts(card: QueueCard, now: number): string {
  return [
    card.venue,
    card.audience,
    day(card.threadPostedAt) && `posted ${day(card.threadPostedAt)}`,
    day(card.lastActivityAt) && `active ${day(card.lastActivityAt)}`,
    card.replyCount !== null ? `${card.replyCount} replies` : null,
    windowNote(card, now),
    policy(card),
    card.source === "import" ? "imported" : "found by Threadhawk",
  ]
    .filter((f): f is string => typeof f === "string" && f !== "")
    .join(" · ");
}

function draftLines(card: QueueCard): string[] {
  if (card.draft === null) return ["No reply written yet."];
  const notes = [
    card.draftOrigin,
    card.draftStaleAt !== null ? "stale" : null,
    card.draftFlag !== null ? `flagged: ${card.draftFlag}` : null,
  ].filter((x): x is string => x !== null);
  const head = notes.length === 0 ? "**Draft:**" : `**Draft** (${notes.join(", ")}):`;
  return [head, "", card.draft];
}

/** A labelled line for each value that is there. */
function labelled(pairs: [string, string | null][]): string[] {
  return pairs.flatMap(([label, value]) => (value === null ? [] : [`${label}${value}`]));
}

/** Who saved the evaluation: the session's model, or (null, absent on an older server) Threadhawk itself. */
export function evaluator(card: Pick<QueueCard, "evaluatedBy" | "evaluatedModel">): string {
  const by = card.evaluatedBy ?? null;
  const model = card.evaluatedModel ?? null;
  if (by === null && model === null) return "Threadhawk's own reading";
  return [by, model === null ? null : by === null ? model : `(${model})`].filter(Boolean).join(" ");
}

const isEvaluated = (card: QueueCard): boolean =>
  [card.relevance, card.asks, card.fit, card.angle].some((each) => each !== null);

/**
 * What a session needs from a card to judge or evaluate it: relevance, audience, who evaluated, why it
 * was skipped, the thread's address, the article it links to and where the reply was posted. A part that
 * is empty prints nothing.
 */
export function cardFacts(card: QueueCard): string[] {
  return [
    ...labelled([
      ["**Relevance:** ", card.relevance === null ? null : String(card.relevance)],
      ["**Audience:** ", card.audience],
      ["**Evaluated by:** ", isEvaluated(card) ? evaluator(card) : null],
      ["**Skipped:** ", card.skipReason],
      ["**Thread:** ", card.url || null],
      ["**Links to:** ", card.linkUrl],
      ["**Posted:** ", card.postedUrl],
    ]),
  ];
}

export function formatCard(card: QueueCard, n: number, now: number): string {
  const ids = [
    `match ${card.matchId}`,
    `thread ${card.threadId}`,
    `status ${card.status}`,
    card.relevance === null ? null : `relevance ${card.relevance}`,
    `priority ${card.priority.score.toFixed(1)}`,
  ];
  return [
    `## ${n}. ${card.title || "(untitled)"}`,
    ids.filter((each) => each !== null).join(" · "),
    facts(card, now),
    card.url,
    ...labelled([
      ["links to ", card.linkUrl],
      ["**Asks:** ", card.asks],
      ["**Fit:** ", card.fit],
      ["**Angle:** ", card.angle],
      ["**Evaluated by:** ", isEvaluated(card) ? evaluator(card) : null],
      ["**Skipped:** ", card.skipReason],
    ]),
    ...draftLines(card),
    ...labelled([["**Posted:** ", card.postedUrl]]),
  ].join("\n");
}

export type Page = { offset: number; limit: number };

export function formatQueue(q: ApiQueue, page: Page, now: number = Date.now()): string {
  const shown = q.cards.slice(page.offset, page.offset + page.limit);
  const total = q.truncated ? `${q.cards.length}+` : `${q.cards.length}`;
  const venue = q.venue === null ? "every venue" : q.venue;
  const head = [
    `# ${q.product}: ${q.status} (${total} cards, ${venue}, sorted by ${q.sort})`,
    shown.length === 0
      ? "No cards on this page."
      : `Cards ${page.offset + 1}–${page.offset + shown.length} of ${total}.`,
  ];
  if (q.venues.length > 0) {
    const venues = q.venues.map(
      (v) => `${v.name} (${v.id}) ${v.n}${v.source === "import" ? " imported" : ""}`,
    );
    head.push(`Venues: ${venues.join(", ")}`);
  }
  const cards = shown.map((c, i) => formatCard(c, page.offset + i + 1, now));
  return [head.join("\n"), ...cards].join("\n\n");
}

export function formatProducts(p: ApiProducts): string {
  if (p.products.length === 0) return "No products.";
  return p.products.map((x) => `- ${x.id}: ${x.name} (${x.status}) ${x.url}`).join("\n");
}

export function formatThread(t: ApiThread): string {
  const why = t.fetchReason !== null ? `: ${t.fetchReason}` : "";
  const head = `# Thread ${t.threadId} (fetch ${t.fetchStatus ?? "unknown"}${why})`;
  return `${head}\n\n${t.bodyMd ?? "No body stored."}`;
}

/** A product's approved facts as Markdown: what a reply may claim, and what it must not. */
export function formatFacts(p: ApiProductFacts): string {
  const list = (items: { title: string; body: string }[]) =>
    items.length === 0 ? ["(none)"] : items.map((f) => `- **${f.title}** ${f.body}`.trim());
  const audiences = p.audiences.map((a) =>
    `- \`${a.key}\`${a.status === undefined ? "" : ` (${a.status})`} ${a.name}: ${a.description}`.trim(),
  );
  return [
    `# ${p.name} (${p.id})`,
    p.url,
    "",
    `**What it is:** ${p.description || "(no description)"}`,
    "",
    "## What it does (approved; the only claims allowed)",
    ...list(p.does),
    "",
    "## What it does NOT do (never claim these)",
    ...list(p.doesNot),
    "",
    `## Disclosure\n${p.disclosure || "(none stated)"}`,
    ...(audiences.length === 0
      ? []
      : ["", "## Audiences (keys for threadhawk_evaluate)", ...audiences]),
  ].join("\n");
}
