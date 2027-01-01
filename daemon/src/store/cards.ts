import type { CardKind, CardRecord, CardState, Json, JsonObject, Labels, QuestionCard } from '@xinu/proto';
import * as valid from '@xinu/proto/validators';
import { addRef, dropRef } from './blob-rows.ts';
import type { Row } from './driver.ts';
import { append, checkItem } from './events.ts';
import { cardWaits } from './inbox.ts';
import { refuseSecrets } from './messages.ts';
import { moveInterviews } from './moved-places.ts';
import { bringBack } from './thread-record.ts';
import { type Open, cleaned, fail, json, maybe, requireLabels, text, unionLabels } from './tx.ts';

type Content<C> = C extends { kind: infer K; body: infer B } ? { kind: K; body: B } : never;
/** The kind of a card with the body that belongs to it. */
export type CardContent = Content<CardRecord>;

export type NewCard = {
  id?: string;
  threadId: string;
  runId?: string;
  createdBy: 'bot' | 'engine';
  actionId?: string;
  labels: Labels;
  /** The body in words, made by code, for an app that does not know the kind yet. */
  fallback?: string;
} & CardContent;
/** `resolvedBy` is the device that answered, or null when code settled the card. */
export type CardPatch = {
  body?: CardContent['body'];
  /** Goes with a new body: without one, the words of the old body go. */
  fallback?: string;
  labels?: Labels;
  actionId?: string;
} & ({ state?: Exclude<CardState, 'resolved'> } | { state: 'resolved'; resolvedBy: string | null });

/**
 * Who makes which kind (contracts, section 5). The apps show the card of any other maker as one that they do not know, so
 * none is stored. `proto/fixtures/card-creators.json` holds both sides to the same list.
 */
export const CREATORS = {
  text: ['bot', 'engine'],
  question: ['bot', 'engine'],
  file: ['bot', 'engine'],
  table: ['bot', 'engine'],
  digest: ['bot', 'engine'],
  view: ['bot', 'engine'],
  progress: ['bot'],
  trip: ['bot'],
  files: ['bot'],
  screen_help: ['bot'],
  redact_review: ['bot'],
  file_handoff: ['bot'],
  document: ['bot'],
  secret_form: ['bot'],
  draft: ['engine'],
  approval: ['engine'],
  challenge: ['engine'],
  sign_in: ['engine'],
  proposal: ['engine'],
  grant_renewal: ['engine'],
  notice: ['engine'],
  mandate: ['engine'],
  reminder: ['engine'],
  errand: ['engine'],
  call: ['engine'],
  model_picker: ['engine'],
  house: ['engine'],
  find: ['engine'],
} as const satisfies Record<CardKind, readonly NewCard['createdBy'][]>;
type EngineKind = {
  [K in CardKind]: 'engine' extends (typeof CREATORS)[K][number] ? K : never;
}[CardKind];
/** What code may hand over by itself. */
export type EngineContent = Extract<CardContent, { kind: EngineKind }>;
export function isMaker(by: NewCard['createdBy'], kind: CardKind): boolean {
  const makers: readonly NewCard['createdBy'][] = CREATORS[kind];
  return makers.includes(by);
}

interface Check {
  (body: unknown): boolean;
  faults: { path: string; rule: string }[];
}
const BODIES: Readonly<Record<CardKind, Check>> = {
  text: valid.validateTextCard,
  question: valid.validateQuestionCard,
  draft: valid.validateDraftCard,
  approval: valid.validateApprovalCard,
  file: valid.validateFileCard,
  progress: valid.validateProgressCard,
  table: valid.validateTableCard,
  trip: valid.validateTripCard,
  digest: valid.validateDigestCard,
  challenge: valid.validateChallengeCard,
  sign_in: valid.validateSignInCard,
  proposal: valid.validateProposalCard,
  grant_renewal: valid.validateGrantRenewalCard,
  notice: valid.validateNoticeCard,
  model_picker: valid.validateModelPickerCard,
  mandate: valid.validateMandateCard,
  reminder: valid.validateReminderCard,
  errand: valid.validateErrandCard,
  call: valid.validateCallCard,
  house: valid.validateHouseCard,
  secret_form: valid.validateSecretFormCard,
  view: valid.validateViewCard,
  files: valid.validateFilesCard,
  screen_help: valid.validateScreenHelpCard,
  redact_review: valid.validateRedactReviewCard,
  file_handoff: valid.validateFileHandoffCard,
  document: valid.validateDocumentCard,
  find: valid.validateFindCard,
};

/** Room that a new body leaves, so that the card can still be settled. */
const SPARE_BYTES = 2048;

/** The body as it is stored: cleaned, and still one that belongs to the kind. */
function bodyOf(
  o: Open,
  { kind, thread }: { kind: CardKind; thread: string },
  given: CardContent['body'],
  words: string | null,
): Json {
  const body = cleaned(o, given as unknown as Json, { thread });
  const validate = BODIES[kind];
  if (!validate(body)) {
    const { path = '', rule = '' } = validate.faults[0] ?? {};
    fail('invalid_argument', `the body does not fit a card of kind ${kind}: ${rule} at ${path || 'the top'}`);
  }
  checkItem(JSON.stringify([body, words]), SPARE_BYTES);
  return body;
}

const wordsOf = (o: Open, c: { fallback?: string }, thread: string): string | null =>
  c.fallback === undefined ? null : (cleaned(o, c.fallback, { thread }) as string);

/**
 * The files a card shows. The store holds a reference for each. Their labels come with the card, from the lane that makes it
 * (R-022): the bytes have none, as others may hold the same ones in another space.
 */
export function filesOf(kind: CardKind, given: Json): string[] {
  const c = { kind, body: given } as unknown as CardContent;
  if (c.kind === 'file') return [c.body.blob];
  if (c.kind === 'redact_review') return c.body.pages.map((p) => p.picture);
  if (c.kind === 'file_handoff')
    return [c.body.blob, ...(c.body.returned === undefined ? [] : [c.body.returned.blob])];
  if (c.kind === 'document')
    return [...(c.body.digest === undefined ? [] : [c.body.digest]), ...c.body.pages];
  return [];
}

/** A card as clients see it. */
export function cardRecord(r: Row): CardRecord {
  return {
    ...{ id: text(r, 'id'), threadId: text(r, 'thread_id'), kind: text(r, 'kind'), state: text(r, 'state') },
    ...{ body: json(r, 'body'), createdBy: text(r, 'created_by') },
    ...maybe('runId', r['run_id']),
    ...maybe('resolvedBy', r['resolved_by']),
    ...maybe('resolvedAt', r['resolved_at']),
    ...maybe('fallback', r['fallback']),
  } as unknown as CardRecord;
}

function announce(o: Open, type: 'card.created' | 'card.updated', id: string): CardRecord {
  const row = o.db.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
  if (row === undefined) return fail('not_found', 'no such card');
  o.inboxTouched = true;
  const card = cardRecord(row);
  append(o, { type, threadId: card.threadId, payload: { card } });
  return card;
}

const isAway = (o: Open, threadId: string): boolean =>
  typeof o.db.prepare('SELECT archived_at FROM threads WHERE id = ?').get([threadId])?.['archived_at'] ===
  'number';

export function putCard(o: Open, c: NewCard): string {
  requireLabels(c.labels);
  if (!isMaker(c.createdBy, c.kind)) {
    fail('invalid_argument', `only the ${CREATORS[c.kind].join(' or the ')} makes a card of kind ${c.kind}`);
  }
  const id = c.id ?? o.newId('crd');
  const words = wordsOf(o, c, c.threadId);
  const body = bodyOf(o, { kind: c.kind, thread: c.threadId }, c.body, words);
  for (const file of filesOf(c.kind, body)) addRef(o.db, file);
  o.db
    .prepare(
      `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback,
         created_at) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`,
    )
    .run([
      ...[id, c.threadId, c.runId ?? null, c.kind, JSON.stringify(body)],
      ...[c.createdBy, c.actionId ?? null, JSON.stringify(c.labels), words, o.clock.now()],
    ]);
  // What asks for the owner is never in a talk that is put away, where no inbox shows it.
  if (cardWaits(announce(o, 'card.created', id)) && isAway(o, c.threadId)) bringBack(o, c.threadId);
  return id;
}

const answerIn = (body: Json): string => (body as unknown as QuestionCard).answer ?? '';

/**
 * Changes a card. The first final answer stands: a later one is told who gave it and when. Labels are only added, as
 * what they came from may still be in the card (R-022).
 */
export function updateCard(o: Open, id: string, patch: CardPatch): void {
  const row = o.db.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
  if (row === undefined) return fail('not_found', 'no such card');
  const from = text(row, 'state') as CardState;
  const to = patch.state ?? from;
  if (patch.state !== undefined && from !== 'open' && !(from === 'expired' && to === 'resolved')) {
    fail('conflict', 'the card has its answer', {
      ...maybe('resolvedBy', row['resolved_by']),
      ...(maybe('resolvedAt', row['resolved_at']) as JsonObject),
    });
  }
  const resolved = patch.state === 'resolved' ? patch : undefined;
  if (resolved !== undefined && resolved.resolvedBy === undefined) {
    fail('invalid_argument', 'say which device resolved the card, or null');
  }
  let labels = json(row, 'labels') as unknown as Labels;
  if (patch.labels !== undefined) labels = unionLabels(labels, requireLabels(patch.labels));
  const kind = text(row, 'kind') as CardKind;
  const thread = text(row, 'thread_id');
  if (kind === 'question' && patch.body !== undefined) {
    // An option is the bot's, and its words were cleaned when the card was made.
    const { answer, options = [] } = patch.body as QuestionCard;
    if (answer !== undefined && !options.includes(answer)) refuseSecrets(o, answer);
  }
  const words = patch.body === undefined ? (row['fallback'] ?? null) : wordsOf(o, patch, thread);
  const body =
    patch.body === undefined ? null : bodyOf(o, { kind, thread }, patch.body, words as string | null);
  if (body !== null) {
    const [old, next] = [filesOf(kind, json(row, 'body')), filesOf(kind, body)];
    // The new reference first, so that a file in both bodies is never without one.
    for (const file of next) addRef(o.db, file);
    if (kind === 'file' && next[0] !== old[0] && patch.labels === undefined)
      fail('invalid_argument', 'another file comes with its labels');
    for (const file of old) dropRef(o, file);
    if (kind === 'question') moveInterviews(o.db, id, answerIn(json(row, 'body')), answerIn(body));
  }
  o.db
    .prepare(
      `UPDATE cards SET state = ?, body = ifnull(?, body), fallback = ?, labels = ?, action_id = ifnull(?, action_id),
         resolved_by = ifnull(?, resolved_by), resolved_at = ifnull(?, resolved_at) WHERE id = ?`,
    )
    .run([
      ...[to, body === null ? null : JSON.stringify(body), words, JSON.stringify(labels)],
      ...[
        patch.actionId ?? null,
        resolved?.resolvedBy ?? null,
        resolved === undefined ? null : o.clock.now(),
        id,
      ],
    ]);
  announce(o, 'card.updated', id);
}
