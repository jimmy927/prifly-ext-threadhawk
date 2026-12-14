/**
 * Threadhawk's read-only API answers (its web-server api-routes.ts, GET
 * /api/v1/…), copied from the threadhawk repo's `packages/wire`
 * (protocol-api.ts, protocol-shapes.ts, priority.ts) so this extension does
 * not depend on it. Tolerant on read: unknown fields are ignored and an
 * unknown status or policy word still parses, so a newer Threadhawk never
 * blanks a tool; only the fields the cards show are checked.
 */

import { z } from "zod";

export const MATCH_STATUSES = [
  "judge",
  "rejected",
  "draft",
  "parked",
  "review",
  "approved",
  "posted",
  "skipped",
] as const;
export const QUEUE_SORTS = ["priority", "relevance", "recent"] as const;

export const PROMO_POLICIES = ["allowed", "disclosed", "forbidden", "unknown"] as const;
export type PromoPolicy = (typeof PROMO_POLICIES)[number];

/** A policy word, any word this build does not know read as "unknown". */
const PromoPolicyRead = z
  .string()
  .transform(
    (v): PromoPolicy =>
      (PROMO_POLICIES as readonly string[]).includes(v) ? (v as PromoPolicy) : "unknown",
  );

const Instant = z.number().nonnegative();
const OpenValue = z.string().min(1);

export const ProductRow = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string(),
  status: OpenValue,
  /** Only with `?counts=1` on a server that has it: the matches per status. */
  counts: z.array(z.object({ status: z.string(), n: z.number() })).optional(),
});

export const ApiProducts = z.object({ products: z.array(ProductRow) });
export type ApiProducts = z.infer<typeof ApiProducts>;

export const QueueCard = z.object({
  matchId: z.number().int().positive(),
  source: z.string(),
  threadId: z.number().int().positive(),
  status: OpenValue,
  relevance: z.number().nullable(),
  audience: z.string().nullable(),
  asks: z.string().nullable(),
  fit: z.string().nullable(),
  angle: z.string().nullable(),
  promoPolicy: PromoPolicyRead.nullable(),
  venuePolicy: PromoPolicyRead,
  url: z.string(),
  linkUrl: z.string().nullable(),
  title: z.string(),
  venue: z.string(),
  threadPostedAt: Instant.nullable(),
  lastActivityAt: Instant.nullable(),
  replyCount: z.number().nullable(),
  replyableUntil: Instant.nullable(),
  closedReason: OpenValue.nullable(),
  skipReason: z.string().nullable(),
  /** Who saved the evaluation and with which model; null or absent is Threadhawk's own reading (an older server leaves them out). */
  evaluatedBy: z.string().nullable().optional(),
  evaluatedModel: z.string().nullable().optional(),
  postedUrl: z.string().nullable(),
  draft: z.string().nullable(),
  draftOrigin: OpenValue.nullable(),
  draftStaleAt: Instant.nullable(),
  draftFlag: z.string().nullable(),
  priority: z.object({ score: z.number() }),
});
export type QueueCard = z.infer<typeof QueueCard>;

export const ApiQueue = z.object({
  product: z.string().min(1),
  status: OpenValue,
  sort: OpenValue,
  venue: z.string().min(1).nullable(),
  cards: z.array(QueueCard),
  venues: z.array(
    z.object({ id: z.string().min(1), name: z.string(), source: z.string(), n: z.number() }),
  ),
  truncated: z.boolean(),
});
export type ApiQueue = z.infer<typeof ApiQueue>;

export const ApiThread = z.object({
  threadId: z.number().int().positive(),
  fetchStatus: OpenValue.nullable(),
  fetchReason: z.string().nullable(),
  bodyMd: z.string().nullable(),
});
export type ApiThread = z.infer<typeof ApiThread>;

/** Any refusal: 4xx/5xx with a sentence. */
export const ApiProblem = z.object({ ok: z.literal(false), message: z.string() });

/** GET /match/<id>: one card, whichever tab it is in. */
export const ApiMatch = z.object({ card: QueueCard });
export type ApiMatch = z.infer<typeof ApiMatch>;

const Fact = z.object({ id: z.number(), title: z.string(), body: z.string() });

/** GET /product/<id>: the approved facts a reply may claim. */
export const ApiProductFacts = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string(),
  description: z.string(),
  does: z.array(Fact),
  doesNot: z.array(Fact),
  disclosure: z.string(),
  audiences: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      description: z.string(),
      status: z.string().optional(),
    }),
  ),
});
export type ApiProductFacts = z.infer<typeof ApiProductFacts>;

/** The evaluation a write answers with; every part is optional (an older server has none). */
export const ApiEvaluation = z.object({
  relevance: z.number().nullish(),
  asks: z.string().nullish(),
  fit: z.string().nullish(),
  angle: z.string().nullish(),
  promoPolicy: PromoPolicyRead.nullish(),
  audience: z.string().nullish(),
  by: z.string().nullish(),
  model: z.string().nullish(),
  at: z.number().nullish(),
});
export type ApiEvaluation = z.infer<typeof ApiEvaluation>;

/** POST /act: the newest reply after the action, with the reply check's result. */
export const ApiActed = z.object({
  matchId: z.number().int().positive(),
  status: OpenValue,
  draft: z
    .object({ body: z.string(), flag: z.string().nullable(), origin: z.string(), at: z.number() })
    .nullable(),
  /** Only a Threadhawk that stores evaluations answers with it. */
  evaluation: ApiEvaluation.nullish(),
});
export type ApiActed = z.infer<typeof ApiActed>;

/** GET /page: the built page, as JSON. */
export const ApiPage = z.object({
  version: z.string().min(1),
  js: z.string().min(1),
  css: z.string(),
});
export type ApiPage = z.infer<typeof ApiPage>;

export const REVIEW_ACTIONS = ["save", "approve", "skip", "posted", "reopen"] as const;
export const REPLY_LIMIT = 40_000;
export const EVALUATION_TEXT_LIMIT = 2_000;
export const SKIP_REASON_LIMIT = 300;

/** The write fields a page may send through the bridge, checked with the limits the server has. */
export const SkipReasonIn = z.string().min(1).max(SKIP_REASON_LIMIT);
export const EvaluationIn = z.strictObject({
  relevance: z.number().int().min(0).max(100).optional(),
  asks: z.string().min(1).max(EVALUATION_TEXT_LIMIT).optional(),
  fit: z.string().min(1).max(EVALUATION_TEXT_LIMIT).optional(),
  angle: z.string().min(1).max(EVALUATION_TEXT_LIMIT).optional(),
  promoPolicy: z.enum(PROMO_POLICIES).optional(),
  audience: z.string().min(1).max(100).nullable().optional(),
  model: z.string().min(1).max(100),
});
