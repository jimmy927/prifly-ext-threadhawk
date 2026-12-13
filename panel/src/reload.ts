/**
 * Whether the page may load a new version of itself without asking. Reloading
 * destroys text nobody saved. A page that reports `unsaved` (every card with
 * unsaved text, the open one included) reloads by itself only when that is
 * empty and nothing is dirty; the text is kept by the module either way, but
 * the person must not be surprised. A page that sends none reloads by itself
 * only if its open reply has never held unsaved text in this page's life
 * (`dirty` says nothing of the other cards).
 */

export type Seen = {
  dirty: boolean;
  /** Absent when the page sends no `unsaved`. */
  unsaved: number[] | undefined;
};

export type Tracker = { dirtyEver: boolean; last: Seen };

export function newTracker(): Tracker {
  return { dirtyEver: false, last: { dirty: false, unsaved: undefined } };
}

export function observe(t: Tracker, screen: unknown): void {
  const r =
    typeof screen === "object" && screen !== null ? (screen as Record<string, unknown>) : {};
  const unsaved = Array.isArray(r["unsaved"])
    ? (r["unsaved"] as unknown[]).filter((n): n is number => typeof n === "number")
    : undefined;
  const dirty = r["dirty"] === true;
  if (dirty) t.dirtyEver = true;
  t.last = { dirty, unsaved };
}

export function mayReloadByItself(t: Tracker): boolean {
  if (t.last.dirty) return false;
  if (t.last.unsaved !== undefined) return t.last.unsaved.length === 0;
  return !t.dirtyEver;
}
