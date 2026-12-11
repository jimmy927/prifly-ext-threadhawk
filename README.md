# prifly-ext-threadhawk

A prifly extension: Threadhawk's review queue from any session. You ask in
plain words ("what's in Live Conquest's review queue?") and the session reads
it through three read-only tools over Threadhawk's `/api/v1` API:

- `threadhawk_products`: the products and their ids.
- `threadhawk_queue` (`product`, `status` = review, `sort` = priority,
  `venue`, `offset` = 0, `limit` = 20, at most 100): the cards as Markdown —
  title, match and thread ids, venue, dates, reply window, promo policy,
  priority, Asks / Fit / Angle and the draft.
- `threadhawk_thread` (`threadId`): a thread's whole stored text.

Nothing approves, skips, edits or posts; that stays in the dashboard. The
session instructions are `prompt.md`.

## Set up

1. In Settings → Extensions, enable **Threadhawk**.
2. Enter the **API token** (`THREADHAWK_API_TOKEN`) in its masked key box.
   When the box is empty, prifly's vault entry `threadhawk-api` (an api-token
   entry at level 1) is read once and copied into it.
3. **Dashboard URL** defaults to https://threadhawk.artemisrec.com; set it to
   `http://127.0.0.1:8768` for a local dashboard, which runs with auth off and
   needs no token.

Every answer is parsed with Zod (`schemas.ts`, a tolerant copy of threadhawk's
`packages/wire` shapes); a refusal or an answer that does not parse comes back
as a tool error with one sentence.

## Checks

`bun test`, `bun run typecheck`, `bun run check`.
