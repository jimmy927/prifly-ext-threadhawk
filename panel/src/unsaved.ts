/**
 * Text the person typed and has not saved goes to the extension (`api/unsaved/*`),
 * which keeps it per session and card, so it comes back after the frame is
 * destroyed. The frame can go right after a call, so it is sent with fetch
 * keepalive; keepalive caps the bodies in flight at 64 KB, so a larger one (or
 * one the browser refuses) goes as a plain fetch. Calls for one card carry a
 * rising number and the extension ignores an older one, so the order they
 * arrive in does not matter. Both calls reject when the text was not kept.
 */

import type { Channel } from "./channel";

export type UnsavedReply = { matchId: number; text: string; seen: string | null };

/** Under the 64 KB keepalive cap, with room for other requests in flight. */
export const KEEPALIVE_BYTES = 60_000;

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** One save attempt may take this long; the page keeps one call per card in flight. */
export const SAVE_TIMEOUT_MS = 2500;
/** Reading may take this long in all (the page waits 2 s for it and never retries). */
export const LOAD_BUDGET_MS = 1800;
const LOAD_TRY_MS = 600;
const LOAD_PAUSE_MS = 100;

export type SyncTimes = { save: number; budget: number; attempt: number; pause: number };
const SLOW: SyncTimes = {
  save: SAVE_TIMEOUT_MS,
  budget: LOAD_BUDGET_MS,
  attempt: LOAD_TRY_MS,
  pause: LOAD_PAUSE_MS,
};
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class UnsavedSync {
  private last = 0;
  private inFlight = 0;
  private readonly channel: Channel;
  private readonly now: () => number;
  private readonly times: SyncTimes;

  constructor(channel: Channel, now: () => number = Date.now, times: SyncTimes = SLOW) {
    this.channel = channel;
    this.now = now;
    this.times = times;
  }

  /** Tries briefly again and again inside the budget, then rejects: the page never retries a load. */
  async load(): Promise<unknown> {
    const t = this.times;
    const started = Date.now();
    let reply = await this.channel.get("unsaved/load", t.attempt);
    while (!reply.ok && Date.now() - started + t.pause + t.attempt <= t.budget) {
      await sleep(t.pause);
      reply = await this.channel.get("unsaved/load", t.attempt);
    }
    if (!reply.ok)
      throw new Error("The extension did not answer, so unsaved text could not be read.");
    const data = reply.data as { ok?: unknown; entries?: unknown; reason?: unknown };
    if (data.ok !== true) throw new Error(`Unsaved text could not be read: ${String(data.reason)}`);
    return data.entries;
  }

  /** A number that only rises, across page instances too. */
  private next(): number {
    this.last = Math.max(this.last + 1, this.now() * 1000);
    return this.last;
  }

  async save(matchId: number, kept: { text: string; seen: string | null } | null): Promise<void> {
    const body = {
      matchId,
      text: kept?.text ?? null,
      seen: kept?.seen ?? null,
      n: this.next(),
    };
    const size = bytesOf(JSON.stringify(body));
    const fits = size + this.inFlight <= KEEPALIVE_BYTES;
    let reply = null;
    if (fits) {
      this.inFlight += size;
      try {
        reply = await this.channel.post("unsaved/save", body, true, this.times.save);
      } finally {
        this.inFlight -= size;
      }
    }
    // Too big for keepalive, or the browser refused it: a plain fetch.
    if (reply === null || (!reply.ok && reply.status === 0)) {
      reply = await this.channel.post("unsaved/save", body, false, this.times.save);
    }
    if (!reply.ok) throw new Error("The extension did not keep the text.");
    const data = reply.data as { ok?: unknown; reason?: unknown };
    if (data.ok !== true) throw new Error(`The text was not kept: ${String(data.reason)}`);
  }
}
