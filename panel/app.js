// panel/src/channel.ts
class Channel {
  fetchFn;
  onHealth;
  constructor(fetchFn, onHealth) {
    this.fetchFn = fetchFn;
    this.onHealth = onHealth;
  }
  async request(path, init, timeoutMs) {
    const abort = new AbortController;
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => abort.abort(), timeoutMs);
    try {
      return await this.settle(path, timeoutMs === undefined ? init : { ...init, signal: abort.signal });
    } finally {
      clearTimeout(timer);
    }
  }
  async settle(path, init) {
    let res;
    try {
      res = await this.fetchFn(`api/${path}`, init);
    } catch {
      this.onHealth(false);
      return { ok: false, status: 0 };
    }
    const data = await res.json().catch(() => {
      return;
    });
    if (!res.ok || data === undefined) {
      this.onHealth(false);
      return { ok: false, status: res.status };
    }
    this.onHealth(true);
    return { ok: true, data };
  }
  get(path, timeoutMs) {
    return this.request(path, { cache: "no-store" }, timeoutMs);
  }
  post(path, body, keepalive = false, timeoutMs) {
    return this.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive
    }, timeoutMs);
  }
}

// panel/src/host.ts
var QUOTE_LIMIT = 500;
function quoteMessage(text) {
  if (typeof text !== "string")
    return null;
  const trimmed = text.trim().slice(0, QUOTE_LIMIT).trim();
  return trimmed === "" ? null : { type: "prifly-quote", text: trimmed };
}
function answerOf(data) {
  const r = typeof data === "object" && data !== null ? data : {};
  return { status: typeof r["status"] === "number" ? r["status"] : 0, body: r["body"] ?? null };
}
function makeHost(channel, sync, hooks) {
  const listeners = new Set;
  const early = [];
  let sending = Promise.resolve();
  let latest = null;
  const report = (screen) => {
    sending = sending.then(() => channel.post("screen", screen)).catch(() => {
      return;
    });
  };
  return {
    async get(path) {
      const reply = await channel.post("get", { path });
      return reply.ok ? answerOf(reply.data) : { status: 0, body: null };
    },
    async act(body) {
      const reply = await channel.post("act", { body });
      return reply.ok ? answerOf(reply.data) : { status: 0, body: null };
    },
    quote(text) {
      const message = quoteMessage(text);
      if (message !== null)
        hooks.post(message);
    },
    onScreen(screen) {
      hooks.seen(screen);
      latest = screen;
      report(screen);
    },
    onOrder(listener) {
      listeners.add(listener);
      for (const order of early.splice(0))
        listener(order);
      return () => void listeners.delete(listener);
    },
    resend() {
      if (latest !== null)
        report(latest);
    },
    loadUnsaved: () => sync.load(),
    saveUnsaved: (matchId, kept) => sync.save(matchId, kept),
    deliver(order) {
      if (listeners.size === 0)
        early.push(order);
      for (const listener of listeners)
        listener(order);
    }
  };
}

// panel/src/poll.ts
var POLL_MS = 1000;

class Poller {
  cursor = null;
  handle = null;
  running = false;
  active = false;
  channel;
  deliver;
  timers;
  onRestart;
  constructor(channel, deliver, timers, onRestart = () => {
    return;
  }) {
    this.onRestart = onRestart;
    this.channel = channel;
    this.deliver = deliver;
    this.timers = timers;
  }
  async once() {
    if (this.running)
      return;
    this.running = true;
    try {
      const query = this.cursor === null ? "" : `?epoch=${encodeURIComponent(this.cursor.epoch)}&after=${this.cursor.after}`;
      const reply = await this.channel.get(`orders${query}`);
      if (reply.ok)
        this.take(reply.data);
    } finally {
      this.running = false;
    }
  }
  take(data) {
    if (typeof data !== "object" || data === null)
      return;
    const r = data;
    if (typeof r.epoch !== "string" || typeof r.seq !== "number")
      return;
    const restarted = this.cursor !== null && this.cursor.epoch !== r.epoch;
    this.cursor = { epoch: r.epoch, after: r.seq };
    if (restarted)
      this.onRestart();
    for (const each of Array.isArray(r.orders) ? r.orders : []) {
      const order = each?.order;
      if (order !== undefined)
        this.deliver(order);
    }
  }
  start() {
    this.stop();
    const tick = () => {
      this.handle = null;
      if (this.timers.visible())
        this.once().finally(next);
      else
        next();
    };
    const next = () => {
      if (this.handle === null && this.active)
        this.handle = this.timers.set(tick, POLL_MS);
    };
    this.active = true;
    tick();
  }
  stop() {
    this.active = false;
    if (this.handle !== null)
      this.timers.clear(this.handle);
    this.handle = null;
  }
}

// panel/src/reload.ts
function newTracker() {
  return { dirtyEver: false, last: { dirty: false, unsaved: undefined } };
}
function observe(t, screen) {
  const r = typeof screen === "object" && screen !== null ? screen : {};
  const unsaved = Array.isArray(r["unsaved"]) ? r["unsaved"].filter((n) => typeof n === "number") : undefined;
  const dirty = r["dirty"] === true;
  if (dirty)
    t.dirtyEver = true;
  t.last = { dirty, unsaved };
}
function mayReloadByItself(t) {
  if (t.last.dirty)
    return false;
  if (t.last.unsaved !== undefined)
    return t.last.unsaved.length === 0;
  return !t.dirtyEver;
}

// panel/src/unsaved.ts
var KEEPALIVE_BYTES = 60000;
var bytesOf = (text) => new TextEncoder().encode(text).length;
var SAVE_TIMEOUT_MS = 2500;
var LOAD_BUDGET_MS = 1800;
var LOAD_TRY_MS = 600;
var LOAD_PAUSE_MS = 100;
var SLOW = {
  save: SAVE_TIMEOUT_MS,
  budget: LOAD_BUDGET_MS,
  attempt: LOAD_TRY_MS,
  pause: LOAD_PAUSE_MS
};
var sleep = (ms) => new Promise((done) => setTimeout(done, ms));

class UnsavedSync {
  last = 0;
  inFlight = 0;
  channel;
  now;
  times;
  constructor(channel, now = Date.now, times = SLOW) {
    this.channel = channel;
    this.now = now;
    this.times = times;
  }
  async load() {
    const t = this.times;
    const started = Date.now();
    let reply = await this.channel.get("unsaved/load", t.attempt);
    while (!reply.ok && Date.now() - started + t.pause + t.attempt <= t.budget) {
      await sleep(t.pause);
      reply = await this.channel.get("unsaved/load", t.attempt);
    }
    if (!reply.ok)
      throw new Error("The extension did not answer, so unsaved text could not be read.");
    const data = reply.data;
    if (data.ok !== true)
      throw new Error(`Unsaved text could not be read: ${String(data.reason)}`);
    return data.entries;
  }
  next() {
    this.last = Math.max(this.last + 1, this.now() * 1000);
    return this.last;
  }
  async save(matchId, kept) {
    const body = {
      matchId,
      text: kept?.text ?? null,
      seen: kept?.seen ?? null,
      n: this.next()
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
    if (reply === null || !reply.ok && reply.status === 0) {
      reply = await this.channel.post("unsaved/save", body, false, this.times.save);
    }
    if (!reply.ok)
      throw new Error("The extension did not keep the text.");
    const data = reply.data;
    if (data.ok !== true)
      throw new Error(`The text was not kept: ${String(data.reason)}`);
  }
}

// panel/src/words.ts
var SLOW_RETRY_MS = 15000;
var SETUP_RETRY_MS = 4000;
var sentence = (text) => /[.!?]$/.test(text) ? text : `${text}.`;
function wordsFor(shell) {
  if (shell.state === "loading") {
    return { title: "Loading the queue…", text: "", again: false, retryMs: 0 };
  }
  if (shell.state === "stopped") {
    return {
      title: "Threadhawk's extension is stopped",
      text: "Enable it in Settings → Extensions, or restart prifly. This page comes back by itself.",
      again: true,
      retryMs: SLOW_RETRY_MS
    };
  }
  const { kind, message } = shell.problem;
  switch (kind) {
    case "unreachable":
      return {
        title: "Threadhawk cannot be reached",
        text: `${sentence(message)} Nothing is lost: saved replies are on the server.`,
        again: true,
        retryMs: SLOW_RETRY_MS
      };
    case "notSetUp":
      return {
        title: "Threadhawk is not set up",
        text: "Enter the API token in Settings → Extensions → Threadhawk. This page opens by itself once it is saved.",
        again: false,
        retryMs: SETUP_RETRY_MS
      };
    case "token":
      return {
        title: "Threadhawk refused the token",
        text: `The server answered: ${message}. Check the API token in Settings → Extensions → Threadhawk.`,
        again: true,
        retryMs: SLOW_RETRY_MS
      };
    case "off":
      return {
        title: "Threadhawk's API is off",
        text: `The server has no API token set, so it answers nothing: ${message}.`,
        again: true,
        retryMs: SLOW_RETRY_MS
      };
    case "tooOld":
      return {
        title: "This Threadhawk cannot save yet",
        text: "The server runs a version that only reads. You can read the queue in the chat; this page needs the next deploy.",
        again: true,
        retryMs: SLOW_RETRY_MS
      };
    default:
      return {
        title: "Threadhawk could not answer",
        text: sentence(message || "the server gave no reason"),
        again: true,
        retryMs: SLOW_RETRY_MS
      };
  }
}
function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function renderNote(shell) {
  const words = wordsFor(shell);
  if (shell.state === "loading") {
    return `<p class="loading" id="th-loading" role="status">${escapeHtml(words.title)}</p>`;
  }
  const again = words.again ? '<button type="button" id="th-retry" data-act="retry">Try again</button>' : "";
  return `<div class="note" id="th-note" data-state="${shell.state === "stopped" ? "stopped" : escapeHtml(String(shell.problem.kind))}" role="alert"><h1>${escapeHtml(words.title)}</h1><p>${escapeHtml(words.text)}</p>${again}</div>`;
}
var STOPPED_BAR = "Threadhawk's extension is not answering. What you see may be old; it comes back by itself.";
var NEWER_BAR = "A new version of this page is ready";
function renderBar(kind) {
  if (kind === "stopped") {
    return `<div class="bar" id="th-bar-stopped" role="status">${escapeHtml(STOPPED_BAR)}</div>`;
  }
  if (kind === "newer") {
    return `<div class="bar" id="th-bar-newer" role="status"><span>${escapeHtml(NEWER_BAR)}</span><button type="button" id="th-reload" data-act="reload">Reload</button></div>`;
  }
  return "";
}
function barsHtml(bars, mounted) {
  return [
    mounted && bars.stopped ? renderBar("stopped") : "",
    mounted && bars.newer ? renderBar("newer") : ""
  ].join("");
}

class Painter {
  last = null;
  paint(html, write) {
    if (html === this.last)
      return false;
    this.last = html;
    write(html);
    return true;
  }
}

// panel/src/main.ts
var $ = (id) => {
  const el = document.getElementById(id);
  if (el === null)
    throw new Error(`index.html has no #${id}`);
  return el;
};
function followLook() {
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent)
      return;
    const data = event.data;
    if (data?.type !== "prifly-look" || typeof data.dark !== "boolean")
      return;
    document.documentElement.classList.toggle("dark", data.dark);
  });
}
var painter = new Painter;
function drawBars(bars, mounted) {
  painter.paint(barsHtml(bars, mounted), (html) => {
    $("bars").innerHTML = html;
  });
}

class ShellApp {
  mounted = false;
  loading = false;
  version = "";
  pendingNewer = false;
  retry = null;
  bars = { stopped: false, newer: false };
  tracker = newTracker();
  channel = new Channel((input, init) => fetch(input, init), (up) => this.health(up));
  sync = new UnsavedSync(this.channel);
  host = makeHost(this.channel, this.sync, {
    post: (message) => window.parent.postMessage(message, "*"),
    seen: (screen) => this.seen(screen)
  });
  poller = new Poller(this.channel, (order) => this.host.deliver(order), {
    set: (fn, ms) => window.setTimeout(fn, ms),
    clear: (h) => window.clearTimeout(h),
    visible: () => document.visibilityState === "visible"
  }, () => this.restarted());
  restarted() {
    this.host.resend();
    this.host.deliver({ kind: "writing", matchId: null });
    this.host.deliver({ kind: "changed" });
  }
  health(up) {
    this.bars.stopped = !up;
    drawBars(this.bars, this.mounted);
  }
  seen(screen) {
    observe(this.tracker, screen);
    if (this.pendingNewer && mayReloadByItself(this.tracker))
      location.reload();
  }
  show(shell) {
    this.mounted = false;
    this.poller.stop();
    $("page").hidden = true;
    const note = $("shell");
    note.hidden = false;
    note.innerHTML = renderNote(shell);
    drawBars(this.bars, false);
    if (this.retry !== null)
      window.clearTimeout(this.retry);
    const ms = wordsFor(shell).retryMs;
    if (ms > 0)
      this.retry = window.setTimeout(() => void this.load(), ms);
  }
  async load() {
    if (this.loading || this.mounted)
      return;
    this.loading = true;
    try {
      await this.loadOnce();
    } finally {
      this.loading = false;
    }
  }
  async loadOnce() {
    const reply = await this.channel.get("bundle");
    if (!reply.ok)
      return this.show({ state: "stopped" });
    const a = reply.data;
    if (a["state"] === "problem") {
      return this.show({ state: "problem", problem: a["problem"] });
    }
    if (a["state"] !== "bundle")
      return this.show({ state: "stopped" });
    this.mount(String(a["version"]), String(a["js"]), String(a["css"]));
  }
  mount(version, js, css) {
    if (this.retry !== null)
      window.clearTimeout(this.retry);
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    const script = document.createElement("script");
    script.textContent = js;
    document.head.append(script);
    const page = window.ThreadhawkPage;
    if (page === undefined) {
      this.show({
        state: "problem",
        problem: { kind: "server", message: "Threadhawk's page did not start" }
      });
      return;
    }
    $("shell").hidden = true;
    $("page").hidden = false;
    this.version = version;
    this.mounted = true;
    page.mount($("page"), this.host);
    this.poller.start();
    window.setInterval(() => void this.checkVersion(), 60000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible")
        this.poller.once();
    });
  }
  async checkVersion() {
    if (!this.mounted)
      return;
    const reply = await this.channel.get(`bundle?have=${encodeURIComponent(this.version)}`);
    if (!reply.ok)
      return;
    if (reply.data.state !== "newer")
      return;
    this.pendingNewer = true;
    if (mayReloadByItself(this.tracker))
      location.reload();
    this.bars.newer = true;
    drawBars(this.bars, this.mounted);
  }
  listen() {
    document.addEventListener("click", (event) => {
      const act = event.target.closest("[data-act]")?.getAttribute("data-act");
      if (act === "retry") {
        this.show({ state: "loading" });
        this.load();
      } else if (act === "reload")
        location.reload();
    });
  }
}
followLook();
var shell = new ShellApp;
shell.listen();
$("shell").innerHTML = renderNote({ state: "loading" });
shell.load();
