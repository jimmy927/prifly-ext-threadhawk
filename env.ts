/**
 * What every tool is handed and the small questions several of them ask: the
 * product a person means, the card on screen in this session, whether the page
 * holds unsaved text for a card, and the confirm card.
 */

import type { ConfirmSpec, ExtensionApi } from "@prifly/extension-api";
import { read, sayProblem } from "./client";
import type { Target } from "./credentials";
import type { Hawk } from "./hawk";
import { hasUnsaved, type OnScreen } from "./orders";
import { ApiMatch, ApiProducts, type QueueCard } from "./schemas";

export type Env = { api: ExtensionApi; hawk: Hawk; target: Target; session: string };

/** A result that is either a value or the sentence to answer the session with. */
export type Got<T> = { ok: true; value: T } | { ok: false; text: string };

export const NOT_DONE = "Not done:";
export const NO_CARD =
  "no thread is on screen in this session. Open one with threadhawk_open, or give its match id (the queue's cards name it).";

const STATUS_WORDS: Record<string, string> = {
  review: "to review",
  approved: "approved",
  posted: "posted",
  skipped: "skipped",
  rejected: "rejected",
  draft: "waiting to be read",
  parked: "parked",
  judge: "being judged",
};

export const tabWord = (status: string): string => STATUS_WORDS[status] ?? status;

/** "39 threads to review", "Nothing to review.", "14 posted". */
export function countLine(status: string, n: number): string {
  if (status === "review")
    return n === 0 ? "Nothing to review." : `${n} ${n === 1 ? "thread" : "threads"} to review.`;
  return `${n} ${tabWord(status)}.`;
}

export type ProductChoice = { id: string; name: string; counts: Map<string, number> | null };

const countsOf = (
  counts: { status: string; n: number }[] | undefined,
): Map<string, number> | null =>
  counts === undefined ? null : new Map(counts.map((each) => [each.status, each.n]));

/** The products, with their counts when the server gives them (it need not: the reading tools work without). */
export async function readProducts(
  env: Env,
): Promise<Got<(ProductChoice & { active: boolean })[]>> {
  let got = await read(env.target, "products?counts=1", ApiProducts);
  if (!got.ok && got.problem.kind === "refused")
    got = await read(env.target, "products", ApiProducts);
  if (!got.ok) return { ok: false, text: sayProblem(got.problem) };
  return {
    ok: true,
    value: got.data.products.map((each) => ({
      id: each.id,
      name: each.name,
      counts: countsOf(each.counts),
      active: each.status === "active",
    })),
  };
}

const listOf = (all: { id: string; name: string }[]): string =>
  all.map((each) => `${each.name} (${each.id})`).join(", ");

/** The product a person named (name or id, any case), else the one on screen, else the only active one. */
export async function resolveProduct(
  env: Env,
  wanted: string | undefined,
): Promise<Got<ProductChoice>> {
  const all = await readProducts(env);
  if (!all.ok) return all;
  const products = all.value;
  const word = (wanted ?? env.hawk.orders.screen(env.session)?.product ?? "").trim().toLowerCase();
  if (word === "") {
    const active = products.filter((each) => each.active);
    const only = active.length === 1 ? active[0] : undefined;
    if (only !== undefined) return { ok: true, value: only };
    return { ok: false, text: `${NOT_DONE} which product? ${listOf(products)}.` };
  }
  const exact = products.filter(
    (p) => p.id.toLowerCase() === word || p.name.toLowerCase() === word,
  );
  const near = products.filter(
    (p) => p.id.toLowerCase().includes(word) || p.name.toLowerCase().includes(word),
  );
  const found = exact.length > 0 ? exact : near;
  const [first] = found;
  if (found.length === 1 && first !== undefined) return { ok: true, value: first };
  const why =
    found.length === 0
      ? `no product is called "${wanted ?? word}"`
      : `"${wanted ?? word}" fits more than one product`;
  return {
    ok: false,
    text: `${NOT_DONE} ${why}. The products: ${listOf(found.length > 0 ? found : products)}.`,
  };
}

/** One card, by match id. */
export async function readCard(env: Env, matchId: number): Promise<Got<QueueCard>> {
  const got = await read(env.target, `match/${matchId}`, ApiMatch);
  if (got.ok) return { ok: true, value: got.data.card };
  if (got.problem.kind === "notFound") {
    return { ok: false, text: `${NOT_DONE} Threadhawk has no thread with match id ${matchId}.` };
  }
  return { ok: false, text: `${NOT_DONE} ${sayProblem(got.problem)}` };
}

/** The page's report of what this session has on screen. */
export const screenOf = (env: Env): OnScreen | null => env.hawk.orders.screen(env.session);

/** The match ids of the cards a tool is about: the ones given, else the card on screen. */
export function matchesOf(env: Env, given: number[] | number | undefined): number[] | null {
  if (given !== undefined) return Array.isArray(given) ? given : [given];
  const card = screenOf(env)?.matchId ?? null;
  return card === null ? null : [card];
}

/**
 * Whether a person has typed text for this card and not saved it: the page's own report while a page of this
 * session is on screen, else what was kept for when it is shown again.
 */
export async function holdsUnsaved(env: Env, matchId: number): Promise<boolean> {
  const screen = screenOf(env);
  if (env.hawk.orders.alive(env.session) && screen !== null) return hasUnsaved(screen, matchId);
  return (await env.hawk.unsaved.matches(env.session)).includes(matchId);
}

export const label = (card: Pick<QueueCard, "title" | "venue">): string =>
  `"${card.title || "(untitled)"}" (${card.venue})`;

/** Asks the reader first. The sentence to answer with when it is not to be done, else null. */
export async function ask(
  env: Env,
  spec: ConfirmSpec,
  allow: { scope: string; label: string } | null,
): Promise<string | null> {
  if (env.api.confirm === undefined) {
    return `${NOT_DONE} this prifly cannot ask you first, so nothing was sent. Update prifly.`;
  }
  const withAllow =
    allow !== null && (env.api.features ?? []).includes("confirm-allow")
      ? { ...spec, allow }
      : spec;
  const yes = await env.api.confirm(withAllow);
  return yes === true ? null : `${NOT_DONE} you cancelled`;
}
