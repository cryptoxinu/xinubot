import type { ErrandCard, ErrandStep, MandateOffer } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { sameJson } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import type { ErrandParts } from './parts.ts';
import { sheetOf } from './sheet.ts';
import { earlierOf } from './earlier.ts';
import { change, releasesOf, shownRelease } from './store.ts';
import { CHAT_PAGE } from './talk.ts';
import type { Errand } from './types.ts';

const MOST_SHOWN = 100;
/** The steps at which the card has a sheet to sign. */
const SHEETS: ReadonlySet<ErrandStep> = new Set(['sheet', 'more']);
/** The errand is over at these, and nothing on its card is left to answer. */
const ENDS: ReadonlySet<ErrandStep> = new Set(['accepted', 'closed']);

const WORDS: Readonly<Record<ErrandStep, string>> = {
  ...{ proposed: 'Shall this form be opened?', sheet: 'Read this sheet and sign it' },
  ...{ working: 'Filling in the form', more: 'The form asks for more' },
  ...{ class: 'What does this button do?', preview: 'Ready to send' },
  ...{ puzzle: 'The form ends with a check that only you can do', sign_in: 'The site wants you to sign in' },
  ...{ view: 'This part is yours', accepted: 'Sent', unconfirmed: 'Nobody knows whether it was sent' },
  ...{ refused: 'The site did not take it', interrupted: 'Stopped before the end' },
  ...{ handed_over: 'The rest is yours', closed: 'Closed. Nothing more is sent' },
};

const offerOf = (p: ErrandParts, r: Reader, id: string | undefined): MandateOffer | undefined =>
  id === undefined
    ? undefined
    : p
        .mandates()
        .waiting(r)
        .find((d) => d.id === id)?.offer;
/** The last press while it waits for the owner, or whichever act it is of which nobody knows what came of it. */
function pressOf(r: Reader, e: Errand): string | undefined {
  const row = r
    .prepare(
      `SELECT id FROM actions WHERE (intent_id = ? AND state IN ('proposed', 'approved', 'unconfirmed'))
         OR (id = ? AND state = 'unconfirmed')
       ORDER BY id DESC LIMIT 1`,
    )
    .get([`errand:${e.id}:final`, e.pressId ?? '']);
  return row === undefined ? undefined : String(row['id']);
}

/** What became of each release. The ledger keeps what nobody knew once; here stands what is known of it now. */
function releasesOn(r: Reader, e: Errand): ErrandCard['releases'] {
  const isThere = e.state === 'accepted' || e.resolved === 'arrived';
  return releasesOf(r, e.id)
    .filter((x) => x.state !== 'unknown' || e.resolved !== 'not_arrived')
    .map((x) => (x.state === 'unknown' && isThere ? { ...x, state: 'done' as const } : x))
    .slice(-MOST_SHOWN)
    .map(shownRelease);
}

export function bodyOf(p: ErrandParts, r: Reader, e: Errand): ErrandCard {
  const isSheet = SHEETS.has(e.step) && e.by !== null;
  const { gaps, editors } = isSheet
    ? sheetOf(
        {
          ...{ r, space: e.space, answers: p.answers(), key: () => p.key.now() },
          ...(e.plan.insists === undefined ? {} : { insists: e.plan.insists }),
        },
        e,
        e.rev,
      )
    : { gaps: [], editors: [] };
  const offer = isSheet ? offerOf(p, r, e.pendingId) : undefined;
  const press = pressOf(r, e);
  const { unclear } = e.plan;
  return {
    ...{ errandId: e.id, step: e.step, site: e.origin.slice(0, 300), address: e.address, purpose: e.purpose },
    ...(e.proposedBy === undefined ? {} : { proposedBy: e.proposedBy }),
    ...(e.record === undefined ? {} : { record: e.record }),
    ...(offer === undefined ? {} : { offer }),
    ...{ sending: 'ask_me', gaps, releases: releasesOn(r, e) },
    ...(editors.length === 0 ? {} : { editors }),
    ...(unclear === undefined
      ? {}
      : { unclear: { ref: unclear.ref, label: unclear.label, why: unclear.why } }),
    ...(press === undefined ? {} : { actionId: press }),
    ...(e.outcome === undefined ? {} : { said: e.outcome.said.slice(0, 1000) }),
    ...(e.reference === undefined ? {} : { reference: e.reference.slice(0, 100) }),
    ...(Object.keys(e.proof).length === 0 ? {} : { proof: e.proof }),
    earlier: earlierOf(r, e, p.clock.now()),
  };
}
const inWords = (e: Errand): string => {
  const isTalk = e.step === 'working' && e.plan.at === CHAT_PAGE;
  return `${isTalk ? 'Writing in the chat' : WORDS[e.step]}: ${e.purpose} (${e.origin})`;
};

/** Makes the one card of an errand, or brings it in line with the rows. A card is never drawn from anything else. */
export function drawCard(p: ErrandParts, t: Tx, e: Errand, by: string | null = null): Errand {
  const body = bodyOf(p, t, e);
  if (e.cardId === undefined) {
    const cardId = t.putCard({
      ...{ id: p.newId('crd'), kind: 'errand', threadId: e.threadId, runId: e.runId, createdBy: 'engine' },
      ...{ labels: e.labels, body, fallback: inWords(e) },
    });
    return change(t, e.id, p.clock.now(), { cardId });
  }
  const row = t.prepare('SELECT state, body FROM cards WHERE id = ?').get([e.cardId]);
  // It has its answer, and what the engine has learned since still belongs on it.
  if (row?.['state'] === 'resolved' && !sameJson(body, JSON.parse(String(row['body']))))
    t.updateCard(e.cardId, { body, fallback: inWords(e) });
  if (row?.['state'] !== 'open') return e;
  const isOver = ENDS.has(e.step) || (e.step === 'unconfirmed' && e.resolved !== undefined);
  if (!isOver && sameJson(body, JSON.parse(String(row['body'])))) return e;
  const drawn = { body, fallback: inWords(e) };
  t.updateCard(e.cardId, isOver ? { ...drawn, state: 'resolved', resolvedBy: by } : drawn);
  return e;
}
