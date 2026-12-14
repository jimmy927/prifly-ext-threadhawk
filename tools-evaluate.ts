/**
 * `threadhawk_evaluate`: the session saves its own reading of a thread
 * (relevance, asks, fit, angle, promo policy, audience), with a reply
 * suggestion in the same call when the thread is worth answering. One
 * `/act` "save", all or nothing on the server. No confirm card, like
 * `threadhawk_save_draft`. Nothing is posted.
 */

import { z } from "zod";
import { type ActBody, type EvaluationIn, postAct, refusesNewFields, sayProblem } from "./client";
import {
  type Env,
  holdsUnsaved,
  label,
  matchesOf,
  NO_CARD,
  NOT_DONE,
  readCard,
  tabWord,
} from "./env";
import {
  type ApiActed,
  EVALUATION_TEXT_LIMIT,
  PROMO_POLICIES,
  type QueueCard,
  REPLY_LIMIT,
} from "./schemas";
import { checkSentence, HELD_NOTE, NO_ANSWER } from "./tools-write";

const AUDIENCE_LIMIT = 100;
const Text = z.string().trim().min(1).max(EVALUATION_TEXT_LIMIT);

const FIELDS = ["relevance", "asks", "fit", "angle", "promoPolicy", "audience"] as const;

export const EvaluateArgs = z
  .object({
    match: z.coerce.number().int().positive().optional(),
    relevance: z.number().int().min(0).max(100).optional(),
    asks: Text.optional(),
    fit: Text.optional(),
    angle: Text.optional(),
    promoPolicy: z.enum(PROMO_POLICIES).optional(),
    audience: z.string().trim().min(1).max(AUDIENCE_LIMIT).nullable().optional(),
    model: z.string().trim().min(1).max(100),
    reply: z.string().min(1).max(REPLY_LIMIT).optional(),
  })
  .refine((a) => FIELDS.some((f) => a[f] !== undefined), {
    message: "give at least one of relevance, asks, fit, angle, promoPolicy or audience",
  });
type Args = z.infer<typeof EvaluateArgs>;

/** Only what was given: a left-out field keeps its value on the server, `audience: null` clears it. */
function evaluationOf(a: Args): EvaluationIn {
  const out: EvaluationIn = { model: a.model };
  if (a.relevance !== undefined) out.relevance = a.relevance;
  if (a.asks !== undefined) out.asks = a.asks;
  if (a.fit !== undefined) out.fit = a.fit;
  if (a.angle !== undefined) out.angle = a.angle;
  if (a.promoPolicy !== undefined) out.promoPolicy = a.promoPolicy;
  if (a.audience !== undefined) out.audience = a.audience;
  return out;
}

const tooOld = (said: string): string =>
  `this Threadhawk refused the request with HTTP 400 (${said}): most likely it cannot save evaluations yet (it needs the next deploy). Nothing was saved, the reply included. threadhawk_save_draft still works for the reply alone.`;

/** The saved evaluation as the server answered it: only the parts that are there. */
function evaluationLines(acted: ApiActed): string[] {
  const e = acted.evaluation;
  if (e === null || e === undefined) return [];
  const facts = [
    e.relevance == null ? null : `relevance ${e.relevance}`,
    e.promoPolicy == null ? null : `promo policy ${e.promoPolicy}`,
    e.audience == null ? null : `audience ${e.audience}`,
  ].filter((x) => x !== null);
  const by = [e.by, e.model == null ? null : `(${e.model})`].filter((x) => x != null).join(" ");
  const parts: [string, string | null | undefined][] = [
    ["Asks: ", e.asks],
    ["Fit: ", e.fit],
    ["Angle: ", e.angle],
    ["Evaluated by: ", by],
  ];
  return [
    ...(facts.length === 0 ? [] : [facts.join(" · ")]),
    ...parts.flatMap(([head, value]) => (value ? [`${head}${value}`] : [])),
  ];
}

type Saved = { acted: ApiActed; card: QueueCard; thread: string; reply: boolean; held: boolean };

/** A 200 with no `evaluation`: an older Threadhawk took the request and ignored the new fields. */
function ignored(w: Saved): string {
  const lines = [
    `${NOT_DONE} Threadhawk answered without an evaluation, so this Threadhawk cannot save evaluations yet (it needs the next deploy): the evaluation was not saved.`,
    w.thread,
  ];
  if (w.reply) lines.push(`The reply was saved as a draft. ${checkSentence(w.acted)}`);
  if (w.reply && w.held) lines.push(HELD_NOTE);
  return lines.join("\n");
}

function savedText(w: Saved, replyAsked: boolean): string {
  const lines = ["Evaluation saved.", w.thread, ...evaluationLines(w.acted)];
  const waiting = ["draft", "judge"].includes(w.card.status);
  if (waiting && w.acted.status === "review") {
    lines.push(`It moved from ${tabWord(w.card.status)} to review.`);
  }
  if (replyAsked) lines.push(`Reply saved. ${checkSentence(w.acted)}`);
  if (w.held) lines.push(HELD_NOTE);
  return lines.join("\n");
}

export async function runEvaluate(env: Env, a: Args): Promise<string> {
  const [id] = matchesOf(env, a.match) ?? [];
  if (id === undefined) return `${NOT_DONE} ${NO_CARD}`;
  const card = await readCard(env, id);
  if (!card.ok) return card.text;
  const held = a.reply === undefined ? false : await holdsUnsaved(env, id);
  const body: ActBody = { matchId: id, action: "save", evaluation: evaluationOf(a) };
  if (a.reply !== undefined) body.draft = a.reply;
  const done = await postAct(env.target, body);
  if (!done.ok) {
    if (refusesNewFields(done)) return `${NOT_DONE} ${tooOld(done.problem.message)}`;
    return `${NOT_DONE} ${done.unknown ? NO_ANSWER : sayProblem(done.problem)}`;
  }
  const acted = done.acted;
  // The server may trim the text, so a draft in the answer is what shows the reply was saved.
  const reply = a.reply !== undefined && acted.draft !== null;
  env.hawk.wrote(env.session, id, reply);
  const thread = `Thread: ${label(card.value)}, match ${id}.`;
  const saved: Saved = { acted, card: card.value, thread, reply, held };
  if (acted.evaluation === undefined || acted.evaluation === null) return ignored(saved);
  return savedText(saved, a.reply !== undefined);
}
