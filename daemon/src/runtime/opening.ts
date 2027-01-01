import type { Labels } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import { textTokens } from '../prompt/estimate.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { holdsHealth } from '../tools/labels.ts';
import type { LabelStore } from '../tools/types.ts';
import {
  type Entry,
  type Part,
  type PartKind,
  bare,
  callsOf,
  fromOwner,
  has,
  isOwners,
  labelsOf,
  noted,
  userEntry,
} from './history.ts';
import { MOST_OWNER_WORDS } from './limits.ts';
import { parseNotes, shortened, showNotes, withAdded } from './log.ts';
import { keptRows } from './log-writer.ts';
import { ownWords, plainNotes, shorter } from './notes.ts';
import { type NoteOf, asText } from './pictures.ts';
import type { Opening, Sessions } from './session.ts';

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

/**
 * The newest runs that the owner has written to or tapped, oldest first: what the owner sent, and the whole of the bot's last
 * answer, however many parts it has. No call, result or thought goes with them.
 */
export function lastExchanges(entries: readonly Entry[]): Entry[] {
  const runs = new Map<string, Entry[]>();
  for (const e of entries) {
    const run = e.run ?? '';
    const there = runs.get(run);
    if (there === undefined) runs.set(run, [e]);
    else there.push(e);
  }
  const texts = (e: Entry): Part[] =>
    e.parts.filter((p) => p.kind === 'bot' && p.block.type === 'text' && p.block.text.trim() !== '');
  return [...runs.values()]
    .filter((of) => of.some((e) => fromOwner(e) || has(e, 'tapped')))
    .slice(-EXCHANGES)
    .flatMap((of): Entry[] => {
      const asked = of.flatMap((e) => e.parts.filter((p) => isOwners(p) || BESIDE.has(p.kind)));
      const said = of.filter((e) => e.role === 'assistant');
      const last = said.slice(said.findLastIndex((e) => callsOf(e).length > 0) + 1).flatMap(texts);
      const answer = last.length > 0 ? last : said.map(texts).findLast((t) => t.length > 0);
      const about = bare(of[0] ?? userEntry());
      const { at = about.at } = of.at(-1) ?? {};
      const named = of.find((e) => e.named !== undefined)?.named;
      return [
        { ...about, role: 'user', parts: asked, ...(named === undefined ? {} : { named }) },
        ...(answer === undefined
          ? []
          : [{ ...about, ...(at === undefined ? {} : { at }), role: 'assistant' as const, parts: answer }]),
      ];
    });
}

/** The newest event of a run that has ended: a digest that reaches it leaves nothing out. */
const lastEnd = (r: Reader, threadId: string, but: string): number =>
  Number(
    r
      .prepare(
        `SELECT tseq FROM events WHERE thread_id = ? AND type = 'run.state' AND json_extract(payload, '$.runId') <> ?
         ORDER BY tseq DESC LIMIT 1`,
      )
      .get([threadId, but])?.['tseq'] ?? -1,
  );

/** What code told in the place of the owner's words, or about them. */
const BESIDE: ReadonlySet<PartKind> = new Set(['tapped', 'stopped', 'answered']);

/**
 * What a session starts with after a quiet time or a purge (rule 35): a digest, and the last two exchanges word for
 * word. `entries`: the conversation before it. `earlier`: with what that one had begun; null when a purge has taken a
 * part of it. `about`: what the digest has for labels beside those of its sources.
 */
export async function openingAfter(
  p: OpeningParts,
  o: {
    threadId: string;
    runId: string;
    entries: readonly Entry[];
    earlier: Opening | null;
    about: Labels;
  },
): Promise<Opening> {
  const { clock, store } = p;
  const { threadId } = o;
  const entries = o.entries
    .filter((e) => !has(e, 'notes'))
    .map((e) => asText(e, (blob) => p.noteOf(blob, threadId)));
  const { end, zone } = store().readTx((r) => ({ end: lastEnd(r, threadId, o.runId), zone: ownerZone(r) }));
  const kept = await keptRows(p, threadId, DIGEST_TOKENS);
  const room = DIGEST_TOKENS - textTokens(kept.text);
  const found = await digestOf(p, threadId);
  // One that was made with a number from Apple Health is none for a talk that goes on without those (R-642).
  const isLeft = found !== null && holdsHealth(found.labels) && !holdsHealth(labelsOf(o.entries));
  const exchanges = lastExchanges(entries);
  const gone = entries.filter((e) => !exchanges.some((x) => x.run === e.run));
  // What is for one model alone stands word for word below, where its mark is, and in no note (R-736).
  const told = entries.filter((e) => e.named === undefined || gone.includes(e));
  const given = isLeft ? null : found;
  const reaches = given !== null && given.text !== '' && given.throughTseq >= end;
  const notes = reaches
    ? shorter(given.text, room)
    : showNotes(
        shortened(
          withAdded(parseNotes(o.earlier?.notes ?? ''), plainNotes(told, { now: clock.now(), zone })),
          room,
        ),
      );
  // What code writes may quote anything that was said, so it has the labels of all of it.
  const source = reaches ? given.labels : labelsOf(o.entries);
  const labels = [source, kept.labels].reduce(unionLabels, o.about);
  const digest = [kept.text, notes].filter((s) => s !== '').join('\n\n');
  const text = `, not the owner's words. What was said here before, in short:\n${digest}`;
  return {
    ...{ v: 2, notes },
    words: ownWords(gone, { earlier: o.earlier?.words ?? [], tokens: MOST_OWNER_WORDS, zone }),
    entries: [...(digest === '' ? [] : [userEntry(noted('notes', text, labels))]), ...exchanges],
  };
}

/** The digest of the module that writes them; null when it has none. */
async function digestOf(
  p: OpeningParts,
  threadId: string,
): Promise<Awaited<ReturnType<PromptSources['opening']>> | null> {
  try {
    const late = (): Error => new XinuError('timeout', 'the digest took too long');
    const got = await withDeadline(p.clock, DIGEST_MS, p.sources().opening(threadId), late);
    return { ...got, text: p.redactor().redact(got.text, 'store', { thread: threadId }).text };
  } catch (e) {
    p.log().error('runtime.opening', e, { thread: threadId });
    return null;
  }
}
