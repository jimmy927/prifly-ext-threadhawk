/**
 * The MCP tools every session sees as `mcp__prifly__threadhawk_*`. Three read
 * the queue (`threadhawk_products`, `_queue`, `_thread`), `threadhawk_open` and
 * `_product` show it and read a product's approved facts, and four write
 * through Threadhawk's `/act`: `_save_draft`, `_approve`, `_skip`, `_posted`.
 * Nothing posts to a forum: the person posts by hand and pastes the address.
 */

import type { ExtensionTool, ExtensionToolContext } from "@prifly/extension-api";
import { z } from "zod";
import { getProducts, getQueue } from "./client";
import { readTarget } from "./credentials";
import type { Env } from "./env";
import { formatProducts, formatQueue } from "./format";
import type { Hawk } from "./hawk";
import { MATCH_STATUSES, QUEUE_SORTS, REPLY_LIMIT } from "./schemas";
import { OpenArgs, ProductArgs, runOpen, runProduct, runThread, ThreadArgs } from "./tools-view";
import { PostedArgs, ReviewArgs, runPosted, runReview, runSave, SaveArgs } from "./tools-write";

type Spec<A> = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  args: z.ZodType<A>;
  run: (env: Env, args: A) => Promise<string>;
};

const QueueArgs = z.object({
  product: z.string().trim().min(1),
  status: z.enum(MATCH_STATUSES).default("review"),
  sort: z.enum(QUEUE_SORTS).default("priority"),
  venue: z.string().trim().min(1).optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const productsSpec: Spec<object> = {
  name: "threadhawk_products",
  description:
    "List the products Threadhawk finds threads for (id, name, status, url). Use an id as `product` in threadhawk_queue. Read-only.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  args: z.object({}),
  run: async (env) => formatProducts(await getProducts(env.target)),
};

const queueSpec: Spec<z.infer<typeof QueueArgs>> = {
  name: "threadhawk_queue",
  description:
    "Read one tab of a product's review queue, the cards the dashboard's Review tab shows: thread title, match and thread ids, venue, dates, reply window, promo policy, priority, what the poster asks, the fit, the suggested angle and the draft reply. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      product: {
        type: "string",
        description: "Product id, from threadhawk_products (e.g. liveconquest).",
      },
      status: {
        type: "string",
        enum: [...MATCH_STATUSES],
        description: "Which tab; review (the default) is 'To review'.",
      },
      sort: {
        type: "string",
        enum: [...QUEUE_SORTS],
        description: "priority (the default) = most worth answering first.",
      },
      venue: { type: "string", description: "One venue's id only (the queue lists them)." },
      offset: { type: "number", description: "Skip this many cards (default 0)." },
      limit: { type: "number", description: "At most this many cards, 1–100 (default 20)." },
    },
    required: ["product"],
    additionalProperties: false,
  },
  args: QueueArgs,
  run: async (env, a) => {
    const q = await getQueue(env.target, {
      product: a.product,
      status: a.status,
      sort: a.sort,
      venue: a.venue ?? null,
    });
    return formatQueue(q, { offset: a.offset, limit: a.limit });
  },
};

const threadSpec: Spec<z.infer<typeof ThreadArgs>> = {
  name: "threadhawk_thread",
  description:
    "Read a thread's whole stored body as Markdown (the post and its replies). Without threadId it is the thread on screen in this session; then the answer also names the match id, title, venue, promo policy, whether it has a reply and whether the person has typed text in the page that is not saved. Set forReply when you read it in order to write its reply: the page then shows that you are writing it. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      threadId: {
        type: "number",
        description: "The card's thread id; left out, the thread on screen.",
      },
      forReply: {
        type: "boolean",
        description: "Set it when you read the thread in order to write its reply.",
      },
    },
    additionalProperties: false,
  },
  args: ThreadArgs,
  run: runThread,
};

const openSpec: Spec<z.infer<typeof OpenArgs>> = {
  name: "threadhawk_open",
  description:
    'Show Threadhawk\'s queue beside the chat, on a product, tab, venue and card. Say the product by name or id (left out: the one on screen, or the only active one). The page also tells the session which thread is on screen, so "write the reply to this" needs no id. If the person has typed text on the open reply that is not saved, the page does not move and the answer says so.',
  inputSchema: {
    type: "object",
    properties: {
      product: {
        type: "string",
        description: "Product name or id, any case (e.g. Live Conquest).",
      },
      tab: {
        type: "string",
        enum: [...MATCH_STATUSES],
        description: "Which tab; review is 'To review'.",
      },
      venue: { type: "string", description: "One venue, by name or id." },
      match: { type: "number", description: "A match id: open that card." },
    },
    additionalProperties: false,
  },
  args: OpenArgs,
  run: runOpen,
};

const productSpec: Spec<z.infer<typeof ProductArgs>> = {
  name: "threadhawk_product",
  description:
    "A product's approved facts as Markdown: what it is, what it does, what it does not do, how its author must disclose it, and its audiences. The only claims a reply may make about it. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      product: { type: "string", description: "Product name or id; left out, the one on screen." },
    },
    additionalProperties: false,
  },
  args: ProductArgs,
  run: runProduct,
};

const saveSpec: Spec<z.infer<typeof SaveArgs>> = {
  name: "threadhawk_save_draft",
  description: `Save a reply for a thread, as an edited draft the person sees in the page (no confirm card; every earlier version is kept). match is the card's match id, left out the card on screen in this session. text is at most ${REPLY_LIMIT} characters. The answer says what Threadhawk's check found. If the person has unsaved text on that card, it is kept and the page asks them which to keep. Writes through Threadhawk; nothing is posted.`,
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "The whole reply." },
      match: { type: "number", description: "The match id; left out, the card on screen." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  args: SaveArgs,
  run: runSave,
};

const reviewProps = {
  matches: {
    type: "array",
    items: { type: "number" },
    description: "Match ids, 1 to 50; left out, the card on screen.",
  },
  reason: {
    type: "string",
    description: "One line for the confirm card, e.g. what the threads have in common.",
  },
};

const approveSpec: Spec<z.infer<typeof ReviewArgs>> = {
  name: "threadhawk_approve",
  description:
    "Approve one or several threads (the person confirms on one card naming each). Approving a thread without a reply makes Threadhawk's server write one with Gemini 3.8 Flash. You still do not post anything: the person posts by hand.",
  inputSchema: { type: "object", properties: reviewProps, additionalProperties: false },
  args: ReviewArgs,
  run: (env, a) => runReview(env, "approve", a),
};

const skipSpec: Spec<z.infer<typeof ReviewArgs>> = {
  name: "threadhawk_skip",
  description:
    "Skip one or several threads (the person confirms on one card naming each). Back to review in the page brings one back.",
  inputSchema: { type: "object", properties: reviewProps, additionalProperties: false },
  args: ReviewArgs,
  run: (env, a) => runReview(env, "skip", a),
};

const postedSpec: Spec<z.infer<typeof PostedArgs>> = {
  name: "threadhawk_posted",
  description:
    "Record that the person posted the reply, at the address they give. Always asks them on a card showing the thread and the address. Threadhawk checks the address after 1 and 7 days. Set elsewhere when it was posted somewhere other than the thread's own site.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "The address of the posted reply (http or https)." },
      match: { type: "number", description: "The match id; left out, the card on screen." },
      elsewhere: { type: "boolean", description: "Posted somewhere else than the thread's site." },
    },
    required: ["url"],
    additionalProperties: false,
  },
  args: PostedArgs,
  run: runPosted,
};

const ALL = [
  productsSpec,
  queueSpec,
  threadSpec,
  openSpec,
  productSpec,
  saveSpec,
  approveSpec,
  skipSpec,
  postedSpec,
] as unknown as Spec<unknown>[];
function makeTool<A>(hawk: Hawk, spec: Spec<A>): ExtensionTool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    async call(args, ctx: ExtensionToolContext) {
      const api = hawk.api;
      if (api === null) return "The Threadhawk extension is not ready yet; try again shortly.";
      const parsed = spec.args.safeParse(args);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue === undefined ? "" : `${issue.path.join(".")}: ${issue.message}`;
        throw new Error(`${spec.name}: bad arguments (${where}).`);
      }
      const found = await readTarget(api);
      if ("refusal" in found) return found.refusal;
      return await spec.run({ api, hawk, target: found.target, session: ctx.session }, parsed.data);
    },
  };
}

export function threadhawkTools(hawk: Hawk): ExtensionTool[] {
  return ALL.map((spec) => makeTool(hawk, spec));
}
