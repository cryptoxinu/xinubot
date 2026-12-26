import type { Labels, MessageBlock } from '@xinu/proto';
import { SPACE_NAMES } from '../bots/names.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { type Nameable, isNamedIn } from './names.ts';
import { allRows, isRoot, stateOf } from './rows.ts';

// The card "Google can be connected to Work." (rules 58 to 60). It is made for words of the owner and for nothing else,
// and it does nothing by itself: its one button opens the sheet of the service, and there the owner connects it or not.

export const CONNECT_OFFER = 'connect_offer';
/** An offer that nobody took goes after this time. */
const LASTS_MS = 24 * 60 * 60_000;
/** So many messages back, "yes, please" still belongs to the service that the owner has named. */
const MESSAGES_BACK = 3;

interface Offer {
  id: string;
  threadId: string;
  service: string;
  space: string;
  at: number;
}
const openOffers = (r: Reader): Offer[] =>
  r
    .prepare(
      `SELECT id, thread_id, created_at, body ->> '$.opens.values.service' AS service,
         body ->> '$.opens.values.space' AS space
       FROM cards WHERE state = 'open' AND kind = 'notice' AND body ->> '$.code' = ? ORDER BY id`,
    )
    .all([CONNECT_OFFER])
    .map((c) => ({
      ...{ id: String(c['id']), threadId: String(c['thread_id']), at: Number(c['created_at']) },
      ...{ service: String(c['service']), space: String(c['space']) },
    }));
const isOver = (o: Offer, clock: Clock): boolean => clock.now() - o.at >= LASTS_MS;

/** Whether an offer stands that is too old, so that nothing is written in a minute in which none is. */
export const anyOver = (r: Reader, clock: Clock): boolean => openOffers(r).some((o) => isOver(o, clock));

/** Ends the offers of what is connected by now, whichever way that happened, and those that nobody took. */
export function settleOffers(t: Tx, clock: Clock): void {
  const open = openOffers(t);
  if (open.length === 0) return;
  const works = new Set(
    allRows(t).flatMap((a) =>
      // A row that another part of the daemon keeps is no connection, here as in the answer of the tool.
      a.connection !== null && isRoot(a) && a.state === 'ok' ? [`${a.space} ${stateOf(a).service}`] : [],
    ),
  );
  for (const o of open)
    if (works.has(`${o.space} ${o.service}`)) t.updateCard(o.id, { state: 'resolved', resolvedBy: null });
    else if (isOver(o, clock)) t.updateCard(o.id, { state: 'expired' });
}

/**
 * The one open offer of this service in this space. In the talk that has it nothing is made anew. Asked for in another
 * talk it moves there, where the owner is.
 */
export function offerCard(
  t: Tx,
  clock: Clock,
  o: { run: Run; service: Nameable; labels: Labels; source: string | null },
): 'made' | 'stands' {
  const { run, service, labels, source } = o;
  settleOffers(t, clock);
  const there = openOffers(t).filter((x) => x.service === service.id && x.space === run.space);
  if (there.some((x) => x.threadId === run.threadId)) return 'stands';
  for (const x of there) t.updateCard(x.id, { state: 'superseded' });
  const text = `${service.name} can be connected to ${SPACE_NAMES[run.space] ?? run.space}.`;
  putNotice(t, {
    ...{ code: CONNECT_OFFER, threadId: run.threadId, runId: run.id, labels, actions: ['open'] },
    text: source === null ? text : `${text} Asked while reading ${source}.`,
    opens: { place: 'connection_sheet', values: { service: service.id, space: run.space } },
  });
  return 'made';
}

/** Whether the owner himself has asked for this run, and is there (rule 60). */
export const isOfOwner = (run: Run): boolean =>
  run.source === 'owner' &&
  run.attended &&
  run.automation === undefined &&
  run.parentId === undefined &&
  run.link === undefined;

export type Named =
  | 'yes'
  /** Only on a command line, where any program of that account could have written it (R-264). */
  | 'on_a_command_line'
  | 'no';

/**
 * Whether the owner has named the service in words of his own (R-575). What a page, a mail, a tool or the bot itself said
 * counts for nothing here, nor what he pasted, quoted or forwarded, nor a device that is not his.
 *
 * `strict`: something from outside is in this talk. Then only the words count that began this run, and a kind of service
 * ("my mail") names one only when there is no other of that kind: else whoever wrote the page would choose.
 */
export function namedByOwner(
  r: Reader,
  run: Run,
  o: { service: Nameable; all: readonly Nameable[]; strict: boolean },
): Named {
  const { service, all, strict } = o;
  const others = all.some(
    (n) => n.id !== service.id && n.available && n.kinds.some((k) => service.kinds.includes(k)),
  );
  const said = saidBy(r, run, strict);
  const names = (texts: readonly string[]): boolean =>
    texts.some((x) => isNamedIn(x, service, !strict || !others));
  if (names(said.onScreen)) return 'yes';
  return names(said.onCommandLine) ? 'on_a_command_line' : 'no';
}

/**
 * The own words of the owner, by where he said them: messages, and answers to questions of the bot. What he picks there
 * was written by the bot, so in a strict talk it says nothing.
 */
function saidBy(r: Reader, run: Run, strict: boolean): { onScreen: string[]; onCommandLine: string[] } {
  const messages = r
    .prepare(
      `SELECT m.blocks, d.kind FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND m.source = 'owner' AND d.is_owners = 1
         AND (m.run_id = ?1 OR (?2 = 0 AND m.thread_id = ?3))
       ORDER BY m.id DESC LIMIT ?4`,
    )
    .all([run.id, strict ? 1 : 0, run.threadId, MESSAGES_BACK])
    .map((m) => ({
      ...{ kind: String(m['kind']), text: ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]) },
    }));
  const answers = r
    .prepare(
      `SELECT c.body ->> '$.answer' AS text, d.kind FROM cards c JOIN devices d ON d.id = c.resolved_by
       WHERE c.run_id = ? AND ? = 0 AND c.kind = 'question' AND c.state = 'resolved' AND d.is_owners = 1`,
    )
    .all([run.id, strict ? 1 : 0])
    .map((c) => ({ kind: String(c['kind']), text: String(c['text'] ?? '') }));
  const all = [...messages, ...answers];
  const of = (isCli: boolean): string[] => all.flatMap((x) => ((x.kind === 'cli') === isCli ? [x.text] : []));
  return { onScreen: of(false), onCommandLine: of(true) };
}
