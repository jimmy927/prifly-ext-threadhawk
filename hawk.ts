/**
 * One running instance of the extension: what the tools, the page's routes and
 * the status chip share. A new `activate` makes a new one (a new epoch for the
 * orders; the unsaved text lives in `api.state`, so it carries over).
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { BundleCache } from "./bundle";
import { Chip } from "./chip";
import { readTarget, type Target } from "./credentials";
import { Orders } from "./orders";
import { UnsavedStore } from "./unsaved";

/** How long a "the session is writing this reply" mark lasts without a save. */
export const WRITING_MS = 4 * 60_000;

/** When the chip is first drawn after `activate`, in ms; negative: not until asked (tests). */
export const startup = { ms: 1500 };

export type Options = { afterWriteMs?: number; writingMs?: number; now?: () => number };

export class Hawk {
  api: ExtensionApi | null = null;
  readonly orders = new Orders();
  readonly unsaved: UnsavedStore;
  readonly bundle: BundleCache;
  readonly chip: Chip;
  private readonly writing = new Map<
    string,
    { matchId: number; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly writingMs: number;

  constructor(options: Options = {}) {
    const targetOf = () => this.target();
    this.unsaved = new UnsavedStore(() => this.api);
    this.bundle = new BundleCache(targetOf, options.now);
    this.chip = new Chip(() => this.api, targetOf, options.afterWriteMs);
    this.writingMs = options.writingMs ?? WRITING_MS;
  }

  /** Where to call and with what token, or the sentence that says what to set up. */
  async target(): Promise<{ target: Target } | { refusal: string }> {
    const api = this.api;
    if (api === null) return { refusal: "The Threadhawk extension is not running." };
    return await readTarget(api);
  }

  /** The session is writing the reply of `matchId`: the page says so until it is saved, another card shows or four minutes pass. */
  markWriting(session: string, matchId: number): void {
    const was = this.writing.get(session);
    if (was !== undefined) clearTimeout(was.timer);
    const timer = setTimeout(() => this.clearWriting(session), this.writingMs);
    this.writing.set(session, { matchId, timer });
    this.orders.push(session, { kind: "writing", matchId });
  }

  clearWriting(session: string): void {
    const was = this.writing.get(session);
    if (was === undefined) return;
    clearTimeout(was.timer);
    this.writing.delete(session);
    this.orders.push(session, { kind: "writing", matchId: null });
  }

  /** The person saved this card in the page: the session is no longer writing it. */
  savedInPage(session: string, matchId: number): void {
    if (this.writing.get(session)?.matchId === matchId) this.clearWriting(session);
  }

  /** The card on screen changed: a mark for another card ends. */
  screenMoved(session: string, matchId: number | null): void {
    const was = this.writing.get(session);
    if (was !== undefined && was.matchId !== matchId) this.clearWriting(session);
  }

  /** A write went through: the session's page reads again, the chip count follows. */
  wrote(session: string, matchId: number | null, saved: boolean): void {
    if (saved && matchId !== null && this.writing.get(session)?.matchId === matchId) {
      this.clearWriting(session);
    }
    this.orders.push(session, { kind: "changed" });
    this.chip.soon();
  }

  stop(): void {
    this.chip.stop();
    for (const each of this.writing.values()) clearTimeout(each.timer);
    this.writing.clear();
    this.api = null;
  }
}
