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

export class UnsavedSync {
  private last = 0;
  private inFlight = 0;
  private readonly channel: Channel;
  private readonly now: () => number;

  constructor(channel: Channel, now: () => number = Date.now) {
    this.channel = channel;
    this.now = now;
  }

  async load(): Promise<unknown> {
    const reply = await this.channel.get("unsaved/load");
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
        reply = await this.channel.post("unsaved/save", body, true);
      } finally {
        this.inFlight -= size;
      }
    }
    // Too big for keepalive, or the browser refused it: a plain fetch.
    if (reply === null || (!reply.ok && reply.status === 0)) {
      reply = await this.channel.post("unsaved/save", body, false);
    }
    if (!reply.ok) throw new Error("The extension did not keep the text.");
    const data = reply.data as { ok?: unknown; reason?: unknown };
    if (data.ok !== true) throw new Error(`The text was not kept: ${String(data.reason)}`);
  }
}
