# prifly-ext-threadhawk

A prifly extension (0.2.0): Threadhawk's review queue beside the chat, and
tools to work it from any session. Click **Threadhawk 55** in the status bar,
or say "open Live Conquest's queue" in a session, and Threadhawk's page opens
in the session's App tab. Say "write the reply to this" and the session knows
which thread is on screen. **Nothing is ever posted to a forum by software:**
you post by hand and give the address.

## Tools

Read (they work against any Threadhawk with `/api/v1`):

- `threadhawk_products`: the products and their ids.
- `threadhawk_queue` (`product`, `status` = review, `sort` = priority, `venue`,
  `offset` = 0, `limit` = 20, at most 100): the cards as Markdown.
- `threadhawk_thread` (`threadId` optional = the thread on screen, `forReply`):
  a thread's whole stored text; for the thread on screen the answer also names
  match id, title, venue, promo policy, whether it has a reply and whether the
  person has typed text in the page that is not saved.
- `threadhawk_product` (`product` optional): the product's approved facts.
- `threadhawk_open` (`product` by name or id, case-insensitive, `tab`, `venue`,
  `match`): shows the page. Needs prifly's session views; on an older prifly
  it says to update and the other tools still work.

Write (they need a Threadhawk that has `POST /api/v1/act`; an older one is
told as "This Threadhawk cannot save yet"):

- `threadhawk_save_draft` (`text`, `match` optional = card on screen): no
  card; the person sees the reply in the page. The answer is "Draft saved. The
  check found nothing." or "…The check says: it <flag>."
- `threadhawk_approve` / `threadhawk_skip` (`matches`, 1 to 50, `reason`):
  one confirm card naming every thread, with "Always allow" for the session
  where prifly has `confirm-allow`. The approve card says which threads have
  no reply (Threadhawk's server then writes one with Gemini 3.8 Flash) and
  which replies carry a check flag. They run one at a time; a partly failed
  run names what was done and what was not, and why.
- `threadhawk_posted` (`url`, `match`, `elsewhere`): always a card with the
  thread and the address; a refused address comes back in the server's words.

A cancelled card answers "Not done: you cancelled" and sends nothing; a
prifly without `confirm` sends nothing either. Every write sends the
session's page a `changed` order. Without `match`, a tool uses the card on
screen **in the same session**, never another session's.

`forReply`: set on `threadhawk_thread` when the thread is read in order to
write its reply. If it is the card on screen and has no reply, the page shows
that the session is writing it, until the reply is saved, another card comes
on screen, or 4 minutes pass.

The session instructions are `prompt.md` (the manifest's `prompt`): the
session writes the reply itself, from the product's facts and the whole
thread, saves it, and says which claims it could not find there.

## How the page works

`prifly-extension.json` declares one session view, `queue`, served from
`panel/` (`index.html`, `app.js`, `style.css`). `panel/app.js` is built from
`panel/src` by `bun run build:panel` and committed (prifly installs with
`--ignore-scripts`); a test fails when it is stale.

- **The shell** asks the extension (`api/bundle`) for Threadhawk's page
  (`GET /api/v1/page`: JS and CSS), runs it and mounts it with a host. It
  draws loading, server unreachable, not set up (it opens by itself once the
  token is saved), wrong token, API off, page not built, server too old and
  extension stopped itself, and keeps the page under a thin bar if the
  extension stops later. A new version of the page is picked up by reloading,
  by itself only when no card holds text nobody saved; otherwise a bar says
  "A new version of this page is ready" with a Reload button.
- **The host** (`get`, `act`, `quote`, `onScreen`, `onOrder`, `loadUnsaved`,
  `saveUnsaved`) goes through the extension, which adds the token. Reads are
  limited to `products`, `product/<id>`, `queue?…`, `match/<n>`, `thread/<n>`
  and `page`, and the one write is `POST act`; anything else, and redirects, are
  refused. The token never reaches the page, a log or an answer.
- **Orders** (`open`, `changed`, `writing`) go from the session to the page:
  per session a queue in the extension's memory, polled about once a second,
  each open page with its own cursor, so a reload or a second window gets an
  order exactly once. The poll never calls Threadhawk. If a page is alive, the
  open reaches it as an order; otherwise the view is shown (showing remakes
  the frame and would lose typed text).
- **On screen** (product, tab, venue, card, which cards have unsaved text) is
  kept per session, also after the frame is gone.
- **Unsaved text** the person typed in the page is kept per session and card in
  `api.state` (up to 40 000 characters a card, refused above, never cut; 40
  sessions), so it survives the frame, an extension reload and a prifly
  restart. Saving a reply from a session does not delete it: the page asks the
  person which to keep.
- **The chip** `Threadhawk <n>` (review count over active products) is
  refreshed on start, when settings change, every 5 minutes and after a write.
  A left click opens (or starts) the Threadhawk session.

## Set up

1. In Settings → Extensions, enable **Threadhawk**.
2. Enter the **API token** (`THREADHAWK_API_TOKEN`) in its masked key box.
   When the box is empty, prifly's vault entry `threadhawk-api` (an api-token
   entry at level 1) is read once and copied into it.
3. **Dashboard URL** defaults to https://threadhawk.artemisrec.com; set it to
   `http://127.0.0.1:8768` for a local dashboard, which runs with auth off and
   needs no token.

## Dev host

`bun scripts/dev-host.ts <baseUrl>` (token in `THREADHAWK_API_TOKEN`, never
printed; `PORT` default 5391) serves `panel/` and `api/*` through the real
module and a fake prifly, inside an outer page that acts as the window: the
frame, the message box for quotes, a dark switch, buttons to call any tool,
confirm cards, the shown views, the chip, "stop the extension", "restart the
extension" (same state), "switch away and back" (the frame is destroyed and
remade), and a way to point at a wrong token or a dead port.
`bun scripts/e2e-server.ts <threadhawk checkout> <port> <token file>` starts a
throwaway seeded Threadhawk (its own test ledger, a token made up for the run),
and `THREADHAWK_API_TOKEN=… bun scripts/e2e.ts <baseUrl>` runs the tools and
page routes over it. It writes (drafts, approve, skip, posted): throwaway
ledgers only, and a fresh server for each run.

## Checks

`bun test`, `bun run typecheck`, `bun run check`.
