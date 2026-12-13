/**
 * The Threadhawk page shell, shown in a session's App tab. It asks the
 * extension for Threadhawk's page (`api/bundle`), runs its code, adds its css
 * and mounts it with the host (host.ts). Everything that is not the queue it
 * draws itself, in its own small css (style.css): loading, the server not
 * answering, no token, a wrong token, the API off, the server too old, the
 * extension stopped. A page that is up when the extension stops keeps its
 * place under a thin bar; a new version of the page is picked up by reloading,
 * by itself only when nothing the person typed would be lost (reload.ts).
 */

import { Channel } from "./channel";
import { makeHost } from "./host";
import { Poller } from "./poll";
import { mayReloadByItself, newTracker, observe } from "./reload";
import { UnsavedSync } from "./unsaved";
import {
  type Bars,
  barsHtml,
  Painter,
  type Problem,
  renderNote,
  type Shell,
  wordsFor,
} from "./words";

type Mount = { mount(el: HTMLElement, host: unknown): { unmount(): void } };

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`index.html has no #${id}`);
  return el;
};

/** The window's colours: `?theme=` before the first paint (index.html), `prifly-look` after. */
function followLook(): void {
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data as { type?: unknown; dark?: unknown } | null;
    if (data?.type !== "prifly-look" || typeof data.dark !== "boolean") return;
    document.documentElement.classList.toggle("dark", data.dark);
  });
}

const painter = new Painter();

function drawBars(bars: Bars, mounted: boolean): void {
  painter.paint(barsHtml(bars, mounted), (html) => {
    $("bars").innerHTML = html;
  });
}

class ShellApp {
  private mounted = false;
  private loading = false;
  private version = "";
  private pendingNewer = false;
  private retry: number | null = null;
  private readonly bars: Bars = { stopped: false, newer: false };
  private readonly tracker = newTracker();
  private readonly channel = new Channel(
    (input, init) => fetch(input, init),
    (up) => this.health(up),
  );
  private readonly sync = new UnsavedSync(this.channel);
  private readonly host = makeHost(this.channel, this.sync, {
    post: (message) => window.parent.postMessage(message, "*"),
    seen: (screen) => this.seen(screen),
  });
  private readonly poller = new Poller(
    this.channel,
    (order) => this.host.deliver(order),
    {
      set: (fn, ms) => window.setTimeout(fn, ms),
      clear: (h) => window.clearTimeout(h as number),
      visible: () => document.visibilityState === "visible",
    },
    () => this.restarted(),
  );

  /** The extension restarted: it forgot what is on screen and the orders queued before. */
  private restarted(): void {
    this.host.resend();
    this.host.deliver({ kind: "writing", matchId: null });
    this.host.deliver({ kind: "changed" });
  }

  private health(up: boolean): void {
    this.bars.stopped = !up;
    drawBars(this.bars, this.mounted);
  }

  private seen(screen: unknown): void {
    observe(this.tracker, screen);
    if (this.pendingNewer && mayReloadByItself(this.tracker)) location.reload();
  }

  private show(shell: Shell): void {
    this.mounted = false;
    this.poller.stop();
    $("page").hidden = true;
    const note = $("shell");
    note.hidden = false;
    note.innerHTML = renderNote(shell);
    drawBars(this.bars, false);
    if (this.retry !== null) window.clearTimeout(this.retry);
    const ms = wordsFor(shell).retryMs;
    if (ms > 0) this.retry = window.setTimeout(() => void this.load(), ms);
  }

  async load(): Promise<void> {
    // One load at a time, and none once the page is up (a timed retry racing the Try again button).
    if (this.loading || this.mounted) return;
    this.loading = true;
    try {
      await this.loadOnce();
    } finally {
      this.loading = false;
    }
  }

  private async loadOnce(): Promise<void> {
    const reply = await this.channel.get("bundle");
    if (!reply.ok) return this.show({ state: "stopped" });
    const a = reply.data as Record<string, unknown>;
    if (a["state"] === "problem") {
      return this.show({ state: "problem", problem: a["problem"] as Problem });
    }
    if (a["state"] !== "bundle") return this.show({ state: "stopped" });
    this.mount(String(a["version"]), String(a["js"]), String(a["css"]));
  }

  private mount(version: string, js: string, css: string): void {
    if (this.retry !== null) window.clearTimeout(this.retry);
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    const script = document.createElement("script");
    script.textContent = js;
    document.head.append(script);
    const page = (window as unknown as { ThreadhawkPage?: Mount }).ThreadhawkPage;
    if (page === undefined) {
      this.show({
        state: "problem",
        problem: { kind: "server", message: "Threadhawk's page did not start" },
      });
      return;
    }
    $("shell").hidden = true;
    $("page").hidden = false;
    this.version = version;
    this.mounted = true;
    page.mount($("page"), this.host);
    this.poller.start();
    window.setInterval(() => void this.checkVersion(), 60_000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void this.poller.once();
    });
  }

  /** Asks the extension whether Threadhawk has a newer page; reloads, or shows the bar. */
  private async checkVersion(): Promise<void> {
    if (!this.mounted) return;
    const reply = await this.channel.get(`bundle?have=${encodeURIComponent(this.version)}`);
    if (!reply.ok) return;
    if ((reply.data as { state?: unknown }).state !== "newer") return;
    this.pendingNewer = true;
    if (mayReloadByItself(this.tracker)) location.reload();
    this.bars.newer = true;
    drawBars(this.bars, this.mounted);
  }

  listen(): void {
    document.addEventListener("click", (event) => {
      const act = (event.target as HTMLElement).closest("[data-act]")?.getAttribute("data-act");
      if (act === "retry") {
        this.show({ state: "loading" });
        void this.load();
      } else if (act === "reload") location.reload();
    });
  }
}

followLook();
const shell = new ShellApp();
shell.listen();
$("shell").innerHTML = renderNote({ state: "loading" });
void shell.load();
