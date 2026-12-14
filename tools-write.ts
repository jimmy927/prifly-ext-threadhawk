/**
 * The tools that write: save a reply (no card: the person sees it in the
 * page), approve or skip (one card naming every thread, with "Always allow"
 * for the session), mark as posted (always a card with the address). Nothing
 * here posts to a forum: "posted" only records that the person did. A cancel
 * answers exactly "Not done: you cancelled" and sends nothing.
 */

import type { ConfirmSpec } from "@prifly/extension-api";
import { z } from "zod";
import { moveOn } from "./advance";
import { type ActBody, type Problem, postAct, refusesNewFields, sayProblem } from "./client";
import { ask, type Env, holdsUnsaved, label, matchesOf, NO_CARD, NOT_DONE, readCard } from "./env";
import type { ApiActed, QueueCard } from "./schemas";
import { REPLY_LIMIT, SKIP_REASON_LIMIT } from "./schemas";

const MatchList = z
  .array(z.coerce.number().int().positive())
  .min(1)
  .max(50)
  .transform((all) => [...new Set(all)]);

export const SaveArgs = z.object({
  text: z.string().min(1).max(REPLY_LIMIT),
  match: z.coerce.number().int().positive().optional(),
});
const Reason = z.string().trim().min(1).max(SKIP_REASON_LIMIT);

/** Approve: `reason` is one line on the confirm card and goes nowhere else. */
export const ReviewArgs = z.object({ matches: MatchList.optional(), reason: Reason.optional() });

const MIXED =
  "give either matches with one shared reason, or reasons with a reason for each match, not both";

/** Skip: one shared `reason` for `matches`, or `reasons` with a reason per match. */
export const SkipArgs = ReviewArgs.extend({
  reasons: z
    .array(z.object({ match: z.coerce.number().int().positive(), reason: Reason }))
    .min(1)
    .max(50)
    .optional(),
}).superRefine((a, ctx) => {
  if (a.reasons === undefined) return;
  const own = ownReasons(a.reasons);
  if (a.matches !== undefined || a.reason !== undefined) {
    ctx.addIssue({ code: "custom", message: MIXED });
  } else if (own === null) {
    ctx.addIssue({ code: "custom", message: "a match is given two different reasons" });
  }
});

/** A reason for each match, or null when one match has two different ones. */
function ownReasons(reasons: { match: number; reason: string }[]): Map<number, string> | null {
  const out = new Map<number, string>();
  for (const each of reasons) {
    const had = out.get(each.match);
    if (had !== undefined && had !== each.reason) return null;
    out.set(each.match, each.reason);
  }
  return out;
}
export const PostedArgs = z.object({
  url: z.url({ protocol: /^https?$/ }),
  match: z.coerce.number().int().positive().optional(),
  elsewhere: z.boolean().optional(),
});

/** Whether the problem means every later write would fail the same way. */
const stops = (p: Problem): boolean => ["unreachable", "token", "off", "tooOld"].includes(p.kind);

export const NO_ANSWER =
  "Threadhawk did not answer, so it may have gone through: look in the queue before trying again.";

/** What the person is told when text of theirs sits in the page for a card a session wrote a reply to. */
export const HELD_NOTE =
  "The person has unsaved text for this card in the page: it was kept, and the page asks them which to keep.";

/** The reply check's result, as the sentence after a saved reply. */
export function checkSentence(acted: ApiActed): string {
  const flag = acted.draft?.flag ?? null;
  return flag === null ? "The check found nothing." : `The check says: it ${flag}.`;
}

export async function runSave(env: Env, a: z.infer<typeof SaveArgs>): Promise<string> {
  const [id] = matchesOf(env, a.match) ?? [];
  if (id === undefined) return `${NOT_DONE} ${NO_CARD}`;
  const card = await readCard(env, id);
  if (!card.ok) return card.text;
  const held = await holdsUnsaved(env, id);
  const done = await postAct(env.target, { matchId: id, action: "save", draft: a.text });
  if (!done.ok) {
    return `${NOT_DONE} ${done.unknown ? NO_ANSWER : sayProblem(done.problem)}`;
  }
  env.hawk.wrote(env.session, id, true);
  const lines = [
    `Draft saved. ${checkSentence(done.acted)}`,
    `Thread: ${label(card.value)}, match ${id}.`,
  ];
  if (held) lines.push(HELD_NOTE);
  return lines.join("\n");
}

type Kind = "approve" | "skip";

const WORDS = {
  approve: {
    one: "Approve a reply",
    many: (n: number) => `Approve ${n} replies`,
    scope: "approving replies",
    done: "approved",
    state: "approved",
  },
  skip: {
    one: "Skip a thread",
    many: (n: number) => `Skip ${n} threads`,
    scope: "skipping threads",
    done: "skipped",
    state: "skipped",
  },
} as const;

/** What the card says about a reply the person should know before approving. */
function noteOf(kind: Kind, card: QueueCard): string | null {
  const notes: string[] = [];
  // A thread that is not in review: say so, so nobody approves a skipped or posted one unawares.
  if (card.status !== "review") notes.push(`not in review: now ${card.status}`);
  if (kind === "approve" && card.draft === null) {
    notes.push("no reply yet: Threadhawk's server writes one with Gemini 3.8 Flash");
  } else if (kind === "approve" && card.draftFlag !== null) {
    notes.push(`check: it ${card.draftFlag}`);
  }
  return notes.length === 0 ? null : notes.join("; ");
}

const MOVES = {
  skip: [
    "It moves to Skipped. Back to review brings it back.",
    "They move to Skipped. Back to review brings each one back.",
  ],
  approve: [
    "It moves to Approved. You still press Post yourself.",
    "They move to Approved. You still press Post yourself on each.",
  ],
} as const;

function reviewSpec(
  kind: Kind,
  cards: QueueCard[],
  common: string | undefined,
  own: Map<number, string>,
): ConfirmSpec {
  const n = cards.length;
  const w = WORDS[kind];
  const [first] = cards;
  const move = MOVES[kind][n === 1 ? 0 : 1];
  const ids = `match ${cards.map((c) => c.matchId).join(", ")} (act ${kind})`;
  const lines = cards.map((c) => {
    const note = noteOf(kind, c);
    const why = own.get(c.matchId);
    return `• ${c.title || "(untitled)"} · ${c.venue}${note === null ? "" : ` (${note})`}${why === undefined ? "" : ` — ${why}`}`;
  });
  const single = [
    common ?? (first === undefined ? undefined : own.get(first.matchId)),
    first === undefined ? null : noteOf(kind, first),
  ].filter(Boolean);
  return {
    title: n === 1 ? w.one : w.many(n),
    summary: n === 1 ? first?.title || "(untitled)" : (common ?? `${n} threads`),
    content: (n === 1 ? single : lines).join("\n"),
    details: `${move}\n${ids}`,
  };
}

/** Reads every card first; the sentence to answer with when one cannot be read. */
async function readAll(
  env: Env,
  ids: number[],
): Promise<{ cards: QueueCard[] } | { text: string }> {
  const cards: QueueCard[] = [];
  for (const id of ids) {
    const card = await readCard(env, id);
    if (!card.ok) return { text: card.text };
    cards.push(card.value);
  }
  return { cards };
}

export const runApprove = (env: Env, a: z.infer<typeof ReviewArgs>) =>
  runReview(env, "approve", a, new Map());

export async function runSkip(env: Env, a: z.infer<typeof SkipArgs>): Promise<string> {
  const own = ownReasons(a.reasons ?? []) ?? new Map<number, string>();
  const matches = a.reasons === undefined ? a.matches : [...own.keys()];
  return await runReview(env, "skip", { matches, reason: a.reason }, own);
}

async function runReview(
  env: Env,
  kind: Kind,
  a: { matches?: number[] | undefined; reason?: string | undefined },
  own: Map<number, string>,
): Promise<string> {
  const ids = matchesOf(env, a.matches);
  if (ids === null) return `${NOT_DONE} ${NO_CARD}`;
  const read = await readAll(env, ids);
  if ("text" in read) return read.text;
  const w = WORDS[kind];
  const already = read.cards.filter((c) => c.status === w.state);
  const todo = read.cards.filter((c) => c.status !== w.state);
  const said = already.map((c) => `${label(c)} is already ${w.state}`);
  if (todo.length === 0) return `Nothing to do: ${said.join("; ")}.`;
  const spec = reviewSpec(kind, todo, a.reason, own);
  const refused = await ask(env, spec, { scope: kind, label: w.scope });
  if (refused !== null) return refused;
  // Only a skip stores a reason; an approve's `reason` is a line on the card.
  const reasons = new Map<number, string>();
  for (const c of todo) {
    const why = own.get(c.matchId) ?? a.reason;
    if (kind === "skip" && why !== undefined) reasons.set(c.matchId, why);
  }
  return await sendAll(env, kind, todo, said, reasons);
}

type Sent = {
  done: QueueCard[];
  failed: string[];
  rest: QueueCard[];
  /** Cards whose write got no answer: they may or may not have been done. */
  unsure: QueueCard[];
  /** A skip went through only after it was sent again without its reason. */
  unstored: boolean;
};

/** One write; a 400 to a skip carrying a reason is an older Threadhawk, so it is sent again without. */
async function sendOne(
  env: Env,
  kind: Kind,
  card: QueueCard,
  reason: string | undefined,
  older: { seen: boolean },
) {
  const body: ActBody = { matchId: card.matchId, action: kind };
  if (reason !== undefined && !older.seen) body.skipReason = reason;
  const result = await postAct(env.target, body);
  if (body.skipReason === undefined || !refusesNewFields(result)) return result;
  older.seen = true;
  delete body.skipReason;
  return await postAct(env.target, body);
}

async function sendEach(
  env: Env,
  kind: Kind,
  todo: QueueCard[],
  reasons: Map<number, string>,
): Promise<Sent> {
  const sent: Sent = { done: [], failed: [], rest: [], unsure: [], unstored: false };
  const older = { seen: false };
  for (const card of todo) {
    const why = reasons.get(card.matchId);
    const result = await sendOne(env, kind, card, why, older);
    if (result.ok) {
      sent.done.push(card);
      env.hawk.wrote(env.session, card.matchId, false);
      // A Threadhawk that takes a skip and answers without `evaluation` ignored the reason too.
      const ignored = result.acted.evaluation === undefined;
      if (why !== undefined && (older.seen || ignored)) sent.unstored = true;
      continue;
    }
    const text = result.unknown ? NO_ANSWER : sayProblem(result.problem);
    sent.failed.push(`${label(card)}, match ${card.matchId}: ${text}`);
    if (result.unknown) sent.unsure.push(card);
    // An unreachable server or a refused token would fail every later one the same way.
    if (result.unknown || stops(result.problem)) break;
  }
  sent.rest = todo.slice(sent.done.length + sent.failed.length);
  return sent;
}

const NOT_STORED =
  "The reasons were not stored: this Threadhawk cannot store them yet (it needs the next deploy).";

async function sendAll(
  env: Env,
  kind: Kind,
  todo: QueueCard[],
  said: string[],
  reasons: Map<number, string>,
): Promise<string> {
  const w = WORDS[kind];
  const { done, failed, rest, unsure, unstored } = await sendEach(env, kind, todo, reasons);
  const names = (cards: QueueCard[]) => cards.map((c) => label(c)).join(", ");
  const out = [
    done.length === todo.length
      ? summary(kind, done.length)
      : `Partly done: ${done.length} of ${todo.length} ${w.done}.`,
  ];
  if (done.length > 0 && done.length < todo.length) out.push(`Done: ${names(done)}.`);
  if (failed.length > 0) out.push(`Not ${w.done}: ${failed.join(" | ")}`);
  if (rest.length > 0) out.push(`Not tried (stopped early): ${names(rest)}.`);
  if (said.length > 0) out.push(`Left as they were: ${said.join("; ")}.`);
  if (unstored) out.push(NOT_STORED);
  if (kind === "skip" && done.length > 0) {
    const handled = done.map((c) => c.matchId);
    const next = await moveOn(
      env,
      handled,
      unsure.map((c) => c.matchId),
    );
    if (next !== null) out.push(next);
  }
  return out.join("\n");
}

function summary(kind: Kind, n: number): string {
  if (n === 1) return kind === "approve" ? "Approved" : "Skipped";
  return `${n} ${WORDS[kind].done}`;
}

export async function runPosted(env: Env, a: z.infer<typeof PostedArgs>): Promise<string> {
  const [id] = matchesOf(env, a.match) ?? [];
  if (id === undefined) return `${NOT_DONE} ${NO_CARD}`;
  const card = await readCard(env, id);
  if (!card.ok) return card.text;
  const spec: ConfirmSpec = {
    title: "Mark as posted",
    summary: card.value.title || "(untitled)",
    content: a.url,
    details: "Threadhawk checks this address after 1 and 7 days.",
  };
  const refused = await ask(env, spec, null);
  if (refused !== null) return refused;
  const body: ActBody = { matchId: id, action: "posted", postedUrl: a.url };
  if (a.elsewhere === true) body.postedElsewhere = true;
  const done = await postAct(env.target, body);
  if (!done.ok) return `${NOT_DONE} ${done.unknown ? NO_ANSWER : sayProblem(done.problem)}`;
  env.hawk.wrote(env.session, id, false);
  const text = "Marked posted. Threadhawk checks the address after 1 and 7 days.";
  const next = await moveOn(env, [id]);
  return next === null ? text : `${text}\n${next}`;
}
