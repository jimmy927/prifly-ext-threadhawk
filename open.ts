/**
 * Threadhawk lives in a session. A left click on the status bar's chip runs
 * `clickRoute` (where prifly offers "status-click", "open-session" and
 * "start-session-plain"): it goes back to the newest session this extension
 * started that is not archived, or starts one, and shows the page in it. The
 * module's `choices`, `launch` and `launched` do the same from the New session
 * form. A prifly without those calls is told to update.
 */

import { homedir } from "node:os";
import type { ExtensionApi, ExtensionSession, Launch, LaunchChoice } from "@prifly/extension-api";
import { CLICK_ACTION, STATUS_KEY } from "./chip";
import type { Hawk } from "./hawk";
import { showView, viewApi } from "./view";

export const LAUNCHER_ID = "threadhawk";
export const LAUNCH_KEY = "session";
export const SESSION_TITLE = "Threadhawk";

type Memory = { sessions: { id: string; at: number }[] };
const DOC = "threadhawk-sessions";
const KEEP = 20;
const EMPTY: Memory = { sessions: [] };

export function choices(): LaunchChoice[] {
  return [
    {
      key: LAUNCH_KEY,
      title: "Threadhawk",
      detail: "A session with the review queue beside the chat",
    },
  ];
}

export function briefText(canShow: boolean): string {
  const lines = [
    "The reader just opened Threadhawk: its review queue of forum and Reddit threads. You help them go through it with the threadhawk_* tools.",
    canShow
      ? "The queue is on screen beside this chat. Greet them in one line and ask what they want to do with it."
      : "This prifly cannot show the queue beside the chat, so threadhawk_open will say so: tell the reader once, in your first reply, to update prifly to see it. The tools still work.",
  ];
  return lines.join("\n");
}

/** `sessions()` as the host knows it, by id. */
function sessionOf(api: ExtensionApi, id: string): ExtensionSession | null {
  return api.sessions().find((each) => each.id === id) ?? api.session?.(id) ?? null;
}

async function remember(hawk: Hawk, session: string): Promise<void> {
  const state = hawk.api?.state;
  if (state === undefined) throw new Error("This prifly keeps no state. Update prifly.");
  await state.update<Memory>(DOC, (current) => ({
    sessions: [
      { id: session, at: Date.now() },
      ...(current ?? EMPTY).sessions.filter((each) => each.id !== session),
    ].slice(0, KEEP),
  }));
}

/** The Threadhawk session to go back to: the newest one prifly still knows and the reader has not archived. */
export async function findSession(api: ExtensionApi): Promise<ExtensionSession | null> {
  const record = (await api.state?.get<Memory>(DOC)) ?? EMPTY;
  for (const each of record.sessions) {
    const known = sessionOf(api, each.id);
    if (known !== null && known.archived !== true) return known;
  }
  return null;
}

/** Folders a session may start in: the home folder, then those of the most recent sessions. */
export function startFolders(api: ExtensionApi): string[] {
  const recent = api
    .sessions()
    .map((each) => each.cwd)
    .filter((each) => each !== "");
  return [...new Set([homedir(), ...recent])].slice(0, 6);
}

export function canClickThrough(api: ExtensionApi): boolean {
  const features = api.features ?? [];
  return ["status-click", "open-session", "start-session-plain"].every((each) =>
    features.includes(each),
  );
}

async function startedIn(api: ExtensionApi): Promise<string> {
  const start = api.startSession;
  if (start === undefined)
    throw new Error("This prifly cannot start a session from a click. Update prifly.");
  const prompt = briefText(viewApi(api) !== null);
  let last = "no folder to start in";
  // prifly refuses a folder the reader never used in prifly: try the next.
  for (const cwd of startFolders(api)) {
    try {
      return (await start.call(api, { prompt, cwd, title: SESSION_TITLE })).sessionId;
    } catch (caught) {
      last = caught instanceof Error ? caught.message : String(caught);
    }
  }
  throw new Error(last);
}

/** The reader's click on the status chip: their session forward, or a new one, with the page shown in it. */
export async function clickRoute(hawk: Hawk): Promise<string> {
  const api = hawk.api;
  if (api === null) throw new Error("Could not open Threadhawk: the extension is not running.");
  try {
    if (!canClickThrough(api) || api.openSession === undefined) {
      throw new Error("This prifly cannot open a session from a click. Update prifly.");
    }
    if (api.state === undefined) throw new Error("This prifly keeps no state. Update prifly.");
    const found = await findSession(api);
    if (found !== null) {
      showIfAbsent(hawk, api, found.id);
      api.openSession(found.id);
      return "";
    }
    const id = await startedIn(api);
    await remember(hawk, id);
    showView(api, id);
    return "";
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    api.log("threadhawk-click-failed", { error: message });
    throw new Error(`Could not open Threadhawk: ${message}`);
  }
}

/** Shows the page unless one is alive there (showing remakes the frame and loses what was typed). */
function showIfAbsent(hawk: Hawk, api: ExtensionApi, session: string): void {
  if (!hawk.orders.alive(session)) showView(api, session);
}

/** The module's `action`: the chip's click and its menu entry. */
export function action(hawk: Hawk, key: string, actionId: string): Promise<string> {
  if (key !== STATUS_KEY || actionId !== CLICK_ACTION) {
    return Promise.reject(new Error(`Threadhawk has no action ${actionId} on ${key}`));
  }
  return clickRoute(hawk);
}

/** The module's `launch`: the brief, in a folder prifly can start in. */
export function launch(hawk: Hawk): Launch {
  const api = hawk.api;
  const canShow = api !== null && viewApi(api) !== null;
  return {
    prompt: briefText(canShow),
    cwd: api === null ? homedir() : (startFolders(api)[0] ?? homedir()),
    name: SESSION_TITLE,
  };
}

/** The module's `launched`: remembers the session and shows the page in it. */
export async function launched(hawk: Hawk, session: string): Promise<void> {
  const api = hawk.api;
  if (api === null) return;
  await remember(hawk, session);
  showView(api, session);
}
