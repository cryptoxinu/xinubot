import type { Labels, MessageBlock } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import { textTokens } from '../prompt/estimate.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { LabelStore } from '../tools/types.ts';
import { messageText } from './input.ts';
import { parseNotes, shortened, showNotes, withAdded } from './log.ts';
import { coveredTo, earlierNotes, keptRows } from './log-writer.ts';
import { clipped, plainNotes } from './notes.ts';
import type { NoteOf } from './pictures.ts';
import type { Opening, Session, Sessions } from './session.ts';

const DIGEST_TOKENS = 1_500;
/** A digest is read from the store; no turn waits for a model that writes one. */
const DIGEST_MS = 2_000;
const EXCHANGES = 2;

type Reader = Pick<Tx, 'prepare'>;
export interface OpeningParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  redactor: () => Redactor;
  sources: () => PromptSources;
  labels: LabelStore;
  sessions: Sessions;
  noteOf: NoteOf;
}

/** The owner's words and the bot's last answer of the newest runs, oldest first, with the labels of those runs. */
function lastExchanges(
  r: Reader,
  { threadId, from, but, noteOf }: { threadId: string; from: number; but: string; noteOf: NoteOf },
): { messages: CanonicalMessage[]; labels: Labels[] } {
  const runs = r
    .prepare(
      `SELECT run_id AS id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NOT NULL
         AND run_id <> ? AND created_at >= ? GROUP BY run_id ORDER BY max(id) DESC LIMIT ${EXCHANGES}`,
    )
    .all([threadId, but, from])
    .map((x) => String(x['id']))
    .reverse();
  const words = (row: Record<string, unknown>): string =>
    messageText(JSON.parse(String(row['blocks'])) as MessageBlock[], noteOf);
  const messages: CanonicalMessage[] = [];
  const labels: Labels[] = [];
  for (const id of runs) {
    const said = r
      .prepare("SELECT role, blocks FROM messages WHERE run_id = ? AND role IN ('owner', 'bot') ORDER BY id")
      .all([id]);
    const owner = said.flatMap((m): ContentBlock[] => {
      const text = m['role'] === 'owner' ? words(m) : '';
      return text === '' ? [] : [{ type: 'text', text }];
    });
    const last = said.findLast((m) => m['role'] === 'bot');
    const answer = last === undefined ? '' : words(last);
    if (owner.length > 0) messages.push({ role: 'user', content: owner });
    if (answer !== '') messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }] });
    // A model step has the labels of its whole context, and a tool step those of its result.
    const steps = r.prepare('SELECT labels FROM steps WHERE run_id = ?').all([id]);
    labels.push(...steps.map((s) => JSON.parse(String(s['labels'])) as Labels));
  }
  return { messages, labels };
}

/** The newest event of a run that has ended: a digest that reaches it leaves nothing out. */
const lastEnd = (r: Reader, threadId: string, but: string): number =>
  Number(
    r
      .prepare(
        `SELECT ifnull(max(tseq), -1) AS n FROM events
         WHERE thread_id = ? AND type = 'run.state' AND json_extract(payload, '$.runId') <> ?`,
      )
      .get([threadId, but])?.['n'],
  );

/**
 * What a session starts with after a quiet time or a purge (rule 35): a digest, the last two exchanges word for word,
 * and the labels of both. `before` is null when a purge has taken a part of the old one. When the run has `begun`, what
 * it was asked is one of the exchanges.
 */
export async function openingAfter(
  p: OpeningParts,
  o: { threadId: string; runId: string; before: Session | null; begun?: boolean },
): Promise<{ opening: Opening; labels: Labels }> {
  const { clock, store } = p;
  const from = p.sessions.since(o.threadId);
  const { exchanges, end } = store().readTx((r) => ({
    exchanges: lastExchanges(r, {
      ...{ threadId: o.threadId, from, but: o.begun === true ? '' : o.runId, noteOf: p.noteOf },
    }),
    end: lastEnd(r, o.threadId, o.runId),
  }));
  let given: Awaited<ReturnType<PromptSources['opening']>> | null = null;
  try {
    const late = (): Error => new XinuError('timeout', 'the digest took too long');
    const got = await withDeadline(clock, DIGEST_MS, p.sources().opening(o.threadId), late);
    given = { ...got, text: p.redactor().redact(got.text, 'store').text };
  } catch (e) {
    p.log().error('runtime.opening', e, { thread: o.threadId });
  }
  let digest = given === null ? '' : clipped(given.text, DIGEST_TOKENS);
  let notes = digest;
  let digestLabels = given?.labels;
  let throughTseq = given?.throughTseq ?? -1;
  if (digest === '' || throughTseq < end) {
    const kept = await keptRows(p, o.threadId, DIGEST_TOKENS);
    const fresh = store().readTx((r) =>
      plainNotes(r, {
        ...{ threadId: o.threadId, since: from, from: coveredTo(o.before), until: null },
        ...{ now: clock.now(), zone: ownerZone(r), visible: [], noteOf: p.noteOf },
      }),
    );
    const room = DIGEST_TOKENS - textTokens(kept.text);
    notes = showNotes(shortened(withAdded(parseNotes(earlierNotes(o.before)), fresh), room));
    digest = [kept.text, notes].filter((s) => s !== '').join('\n\n');
    // It may quote anything that was said, so it has the labels of all of it.
    digestLabels = unionLabels(p.labels.read(o.threadId).labels, kept.labels);
    throughTseq = end;
  }
  const labels = exchanges.labels.reduce(unionLabels, digestLabels ?? p.labels.read(o.threadId).labels);
  const until = { run: o.runId, step: '' };
  return { opening: { v: 1, notes, until, digest, exchanges: exchanges.messages, throughTseq }, labels };
}
