/**
 * The text a person typed in the page and has not saved, kept per prifly
 * session and per card in `api.state`, so it comes back after the frame was
 * destroyed, the extension reloaded or prifly restarted. One state document
 * per session (written with `state.update`, which is atomic), so two cards or
 * two sessions never overwrite each other; an index of the sessions bounds
 * how many are kept, dropping the longest untouched.
 *
 * Each save carries a rising number `n` (per page instance, rising across
 * instances), and a card's entry ignores a call with an older number, so
 * calls applied late, or through two different ways of sending, never undo a
 * newer one. A forgotten card leaves a short-lived tombstone so a late older
 * save cannot bring it back. The text is never truncated (over the server's
 * draft limit it is refused) and never logged.
 */

import type { ExtensionApi, ExtensionStateApi } from "@prifly/extension-api";
import { REPLY_LIMIT } from "./schemas";

export type UnsavedReply = { matchId: number; text: string; seen: string | null };

type Entry = { text: string | null; seen: string | null; n: number; at: number };
type Doc = { cards: Record<string, Entry> };
type Index = { sessions: { id: string; at: number }[] };

const INDEX = "unsaved-sessions";
/** How many sessions keep text, and how many cards one session keeps. */
export const KEPT_SESSIONS = 40;
export const KEPT_CARDS = 200;
const TOMBSTONE_MS = 3_600_000;

const docName = (session: string): string => `unsaved-${session.replace(/[^A-Za-z0-9_-]/g, "_")}`;

export class UnsavedStore {
  private readonly apiOf: () => ExtensionApi | null;

  constructor(apiOf: () => ExtensionApi | null) {
    this.apiOf = apiOf;
  }

  private state(): ExtensionStateApi {
    const state = this.apiOf()?.state;
    if (state === undefined) throw new Error("This prifly keeps no state. Update prifly.");
    return state;
  }

  /** Every card of the session with kept text; rejects when state cannot be read. */
  async load(session: string): Promise<UnsavedReply[]> {
    const doc = await this.state().get<Doc>(docName(session));
    return Object.entries(doc?.cards ?? {}).flatMap(([id, e]) =>
      e.text === null ? [] : [{ matchId: Number(id), text: e.text, seen: e.seen }],
    );
  }

  /** The cards with kept text, for the tools; [] when state cannot be read (the tool then says nothing of it). */
  async matches(session: string): Promise<number[]> {
    try {
      return (await this.load(session)).map((each) => each.matchId).sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  /** Keeps (or with null forgets) one card's text; rejects when it was not kept. */
  async save(
    session: string,
    matchId: number,
    kept: { text: string; seen: string | null } | null,
    n: number,
  ): Promise<void> {
    if (kept !== null && kept.text.length > REPLY_LIMIT) {
      throw new Error(`The text is longer than the ${REPLY_LIMIT} characters a reply may have.`);
    }
    const state = this.state();
    const now = Date.now();
    await state.update<Doc>(docName(session), (current) => {
      const cards = { ...(current?.cards ?? {}) };
      const key = String(matchId);
      const old = cards[key];
      if (old !== undefined && n <= old.n) return { cards };
      cards[key] = { text: kept?.text ?? null, seen: kept?.seen ?? null, n, at: now };
      return { cards: prune(cards, now) };
    });
    await this.noteSession(state, session, now);
  }

  private async noteSession(state: ExtensionStateApi, session: string, now: number): Promise<void> {
    const dropped: string[] = [];
    await state.update<Index>(INDEX, (current) => {
      const rest = (current?.sessions ?? []).filter((each) => each.id !== session);
      const all = [...rest, { id: session, at: now }];
      dropped.push(...all.slice(0, Math.max(0, all.length - KEPT_SESSIONS)).map((each) => each.id));
      return { sessions: all.slice(-KEPT_SESSIONS) };
    });
    for (const id of dropped) await state.delete(docName(id));
  }
}

function prune(cards: Record<string, Entry>, now: number): Record<string, Entry> {
  const live = Object.entries(cards).filter(
    ([, e]) => e.text !== null || now - e.at < TOMBSTONE_MS,
  );
  live.sort((a, b) => a[1].at - b[1].at);
  return Object.fromEntries(live.slice(-KEPT_CARDS));
}
