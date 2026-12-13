/**
 * What the page shell says when it is not the queue: every state it draws
 * itself (the page's own code may not have loaded, or the server may be what
 * is down), as plain data and an HTML string, so a test can read each one.
 */

export type ProblemKind =
  | "unreachable"
  | "notSetUp"
  | "token"
  | "off"
  | "tooOld"
  | "server"
  | "refused"
  | "notFound";

/** A problem as the module's `api/bundle` answers it. */
export type Problem = { kind: ProblemKind; message: string };

export type Shell =
  | { state: "loading" }
  | { state: "problem"; problem: Problem }
  // The extension that serves this page is not running: prifly answered 503, or nothing answered.
  | { state: "stopped" };

export type Words = { title: string; text: string; again: boolean; retryMs: number };

export const SLOW_RETRY_MS = 15_000;
export const SETUP_RETRY_MS = 4_000;

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

export function wordsFor(shell: Shell): Words {
  if (shell.state === "loading") {
    return { title: "Loading the queue…", text: "", again: false, retryMs: 0 };
  }
  if (shell.state === "stopped") {
    return {
      title: "Threadhawk's extension is stopped",
      text: "Enable it in Settings → Extensions, or restart prifly. This page comes back by itself.",
      again: true,
      retryMs: SLOW_RETRY_MS,
    };
  }
  const { kind, message } = shell.problem;
  switch (kind) {
    case "unreachable":
      return {
        title: "Threadhawk cannot be reached",
        text: `${sentence(message)} Nothing is lost: saved replies are on the server.`,
        again: true,
        retryMs: SLOW_RETRY_MS,
      };
    case "notSetUp":
      return {
        title: "Threadhawk is not set up",
        text: "Enter the API token in Settings → Extensions → Threadhawk. This page opens by itself once it is saved.",
        again: false,
        retryMs: SETUP_RETRY_MS,
      };
    case "token":
      return {
        title: "Threadhawk refused the token",
        text: `The server answered: ${message}. Check the API token in Settings → Extensions → Threadhawk.`,
        again: true,
        retryMs: SLOW_RETRY_MS,
      };
    case "off":
      return {
        title: "Threadhawk's API is off",
        text: `The server has no API token set, so it answers nothing: ${message}.`,
        again: true,
        retryMs: SLOW_RETRY_MS,
      };
    case "tooOld":
      return {
        title: "This Threadhawk cannot save yet",
        text: "The server runs a version that only reads. You can read the queue in the chat; this page needs the next deploy.",
        again: true,
        retryMs: SLOW_RETRY_MS,
      };
    default:
      // "server", "refused", "notFound" and any kind a newer extension may send.
      return {
        title: "Threadhawk could not answer",
        text: sentence(message || "the server gave no reason"),
        again: true,
        retryMs: SLOW_RETRY_MS,
      };
  }
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The note card the shell draws in place of the page. */
export function renderNote(shell: Shell): string {
  const words = wordsFor(shell);
  if (shell.state === "loading") {
    return `<p class="loading" id="th-loading" role="status">${escapeHtml(words.title)}</p>`;
  }
  const again = words.again
    ? '<button type="button" id="th-retry" data-act="retry">Try again</button>'
    : "";
  return `<div class="note" id="th-note" data-state="${shell.state === "stopped" ? "stopped" : escapeHtml(String(shell.problem.kind))}" role="alert"><h1>${escapeHtml(words.title)}</h1><p>${escapeHtml(words.text)}</p>${again}</div>`;
}

export const STOPPED_BAR =
  "Threadhawk's extension is not answering. What you see may be old; it comes back by itself.";
export const NEWER_BAR = "A new version of this page is ready";

/** A thin bar over the page that stays: the extension stopped, or a new version is ready. */
export function renderBar(kind: "stopped" | "newer" | "none"): string {
  if (kind === "stopped") {
    return `<div class="bar" id="th-bar-stopped" role="status">${escapeHtml(STOPPED_BAR)}</div>`;
  }
  if (kind === "newer") {
    return `<div class="bar" id="th-bar-newer" role="status"><span>${escapeHtml(NEWER_BAR)}</span><button type="button" id="th-reload" data-act="reload">Reload</button></div>`;
  }
  return "";
}

export type Bars = { stopped: boolean; newer: boolean };

/** The bars' HTML for the state; nothing while the page is not mounted. */
export function barsHtml(bars: Bars, mounted: boolean): string {
  return [
    mounted && bars.stopped ? renderBar("stopped") : "",
    mounted && bars.newer ? renderBar("newer") : "",
  ].join("");
}

/** Writes only when the HTML changed, so a button in it is not remade on every poll. */
export class Painter {
  private last: string | null = null;

  paint(html: string, write: (html: string) => void): boolean {
    if (html === this.last) return false;
    this.last = html;
    write(html);
    return true;
  }
}
