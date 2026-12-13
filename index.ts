/**
 * The Threadhawk extension: what prifly imports. `activate` registers the
 * `threadhawk_*` tools and keeps the status chip; `panel` answers the page in a
 * session's App tab (panel-router.ts); `action` is the chip's click, and
 * `choices`, `launch` and `launched` start a Threadhawk session from the New
 * session form. The session instructions are `prompt.md`. Types come from
 * `@prifly/extension-api` with `import type`, so nothing of it is loaded at run
 * time.
 */

import type { ExtensionApi, Launch, LaunchChoice, PanelRequest } from "@prifly/extension-api";
import { Hawk, startup } from "./hawk";
import {
  action as clickAction,
  choices as launchChoices,
  launch as launchSession,
  launched as sessionLaunched,
} from "./open";
import { route } from "./panel-router";
import { threadhawkTools } from "./tools";

let hawk = new Hawk();

export function activate(given: ExtensionApi): () => void {
  const mine = new Hawk();
  hawk = mine;
  mine.api = given;
  given.tools?.register(threadhawkTools(mine));
  given.onSettings?.(() => void mine.chip.refresh());
  mine.chip.start(startup.ms);
  given.log("activated", {});
  return () => {
    mine.stop();
  };
}

/** The page's `api/<path>` calls, from a session's App tab. */
export function panel(_panelId: string, request: PanelRequest): Promise<unknown> {
  return route(hawk, request);
}

export function choices(): LaunchChoice[] {
  return launchChoices();
}

export function launch(): Launch {
  return launchSession(hawk);
}

export function launched(_launchId: string, _key: string, session: string): Promise<void> {
  return sessionLaunched(hawk, session);
}

/** The reader's click on the status chip: their Threadhawk session forward, or a new one. */
export function action(key: string, actionId: string): Promise<string> {
  return clickAction(hawk, key, actionId);
}

/** Redraws the status chip now (the dev host and the tests; prifly never calls it). */
export function refreshChip(): Promise<void> {
  return hawk.chip.refresh();
}
