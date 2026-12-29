import type { Json, Labels } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { beganAll } from '../../engine/links.ts';
import { automationWork } from '../../engine/registry.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { facts } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { ToolContext, ToolResult, ToolWait } from '../types.ts';

export const NO_END = Number.MAX_SAFE_INTEGER;
/**
 * The wait of a run for the answer to its question. It lasts until the owner answers, writes something else or stops it: no
 * time takes a question from them, however long they were away, and whoever began the work (R-707).
 */
export const forAnswer = (card: string): ToolWait & { needs: 'question' } => ({
  needs: 'question',
  card,
  expiresAt: NO_END,
});

interface Asked {
  kind: 'question' | 'secret_form' | 'screen_help';
  /** What the card would say. */
  words: string;
  /** The choices or form are part of the question. */
  body?: Json;
  /** The run has read what is open, and this is about something else. */
  another?: boolean | undefined;
}
const WORDS = { question: 'prompt', secret_form: 'why', screen_help: 'question' } as const;
/** What earlier times of the same routine have asked in this way and is still open, whoever of its helpers has asked it. */
function openAsks(
  r: Reader,
  runId: string,
  kind: Asked['kind'],
): { words: string; body: Json; labels: Labels }[] {
  const began = beganAll(r, readRun(r, runId));
  if (began.automation === undefined || automationWork(r, began)?.isEvent === true) return [];
  return r
    .prepare(
      `SELECT c.run_id AS id, c.body ->> ? AS words, c.body, c.labels FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE c.state = 'open' AND c.kind = ? AND r.state = 'needs_owner' AND r.needs = 'question' ORDER BY c.rowid`,
    )
    .all([`$.${WORDS[kind]}`, kind])
    .filter(({ id }) => {
      const other = beganAll(r, readRun(r, String(id)));
      return other.id !== began.id && other.bot === began.bot && other.automation === began.automation;
    })
    .map((c) => ({
      words: String(c['words']),
      body: JSON.parse(String(c['body'])) as Json,
      labels: JSON.parse(String(c['labels'])) as Labels,
    }));
}
const REST = 'Do now all that needs no answer, and say in your result what is left.';
const SAME = `An earlier run of this automation has asked exactly this, and the owner has not answered yet. It is not asked twice. ${REST}`;
const OPEN = `Earlier runs of this automation still wait for the owner’s answer to what is in \`open\`. If yours is about the same, do not ask again: ${REST} If it is about something else, ask once more with \`another: true\`.`;
/** So many of them are read again. */
const MOST_SHOWN = 10;
/**
 * So that the days of a routine do not ask one thing again and again: the run hears first what is still open, and asks only
 * what is another question, which then stands beside it. Null: it may ask.
 */
export const notAsked = (store: Store, ctx: Pick<ToolContext, 'runId'>, q: Asked): ToolResult | null =>
  store.readTx((r) => {
    const open = openAsks(r, ctx.runId, q.kind);
    const same = open.find(
      (x) => x.words === q.words && (q.body === undefined || canonicalJson(x.body) === canonicalJson(q.body)),
    );
    if (same === undefined && (open.length === 0 || q.another === true)) return null;
    if (same !== undefined) return { origin: 'system', content: facts({ status: 'not_asked', note: SAME }) };
    const shown = open.slice(-MOST_SHOWN);
    const labels = shown.map((x) => x.labels).reduce(unionLabels, NONE);
    return {
      // A question may repeat what its run had read.
      origin: labels.untrusted ? 'untrusted' : 'system',
      labels,
      content: facts({ status: 'not_asked', open: shown.map((x) => x.words), note: OPEN }),
    };
  });
