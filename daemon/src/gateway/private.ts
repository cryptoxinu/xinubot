import type { CardRecord, Json, JsonObject, MessageBlock, MessageRecord } from '@xinu/proto';
import {
  audienceOfRun,
  mayHear,
  showsAutomationLimit,
  showsFileOf,
  showsSystem,
} from '../engine/automation-visibility.ts';
import { XinuError } from '../errors.ts';
import { CALLED_BY, IS_GUEST } from '../store/guests.ts';
import { type EventRow, type SqlDriver, type Store, THREAD_OF_PROPOSAL } from '../store/index.ts';
import { chip, visibleBlocks } from '../vault/chip.ts';
import { isReminder } from '../vault/restore.ts';
import {
  removedTalks,
  showsNoted,
  showsStandIn,
  showsVault,
  showsVaultEvent,
  vaultTalk,
} from '../vault/visibility.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const idIn = (o: Json | undefined, name: string): string | null => {
  const v = isObject(o) ? o[name] : undefined;
  return typeof v === 'string' ? v : null;
};

const THREAD_OF = {
  runId: 'SELECT thread_id AS id FROM runs WHERE id = ?',
  actionId: 'SELECT r.thread_id AS id FROM actions a JOIN runs r ON r.id = a.run_id WHERE a.id = ?',
  cardId: 'SELECT thread_id AS id FROM cards WHERE id = ?',
  draftId: 'SELECT thread_id AS id FROM drafts WHERE id = ?',
  messageId: 'SELECT thread_id AS id FROM messages WHERE id = ?',
  proposalId: `SELECT ${THREAD_OF_PROPOSAL} AS id FROM proposals WHERE id = ?`,
} as const;
type Ref = keyof typeof THREAD_OF;
const REFS = Object.keys(THREAD_OF) as Ref[];
/** Under these names a payload carries a whole row, which names its thread or its run itself. */
const ROWS = ['thread', 'message', 'card', 'task', 'proposal', 'lease'] as const;

/**
 * The one place that decides what a device may see of a thread that is private to another one (rule 34). Built for one
 * read or one commit: which threads are private never changes after they were made. It asks about each thread when it
 * is named and holds no list of them.
 */
export class Visibility {
  readonly #r: Reader;
  readonly #deviceId: string;
  #all: boolean | null = null;
  /** Where a version came from. A replay of many saves asks it of the same few again and again. */
  readonly #talks = new Map<string, string | null>();
  #removed: ReadonlyMap<string, string> | null = null;

  constructor(r: Reader, deviceId: string) {
    this.#r = r;
    this.#deviceId = deviceId;
  }

  /** True when nothing is private to another device, which is nearly always. */
  get all(): boolean {
    this.#all ??=
      this.#r
        .prepare('SELECT 1 FROM threads WHERE private_to IS NOT NULL AND private_to <> ? LIMIT 1')
        .get([this.#deviceId]) === undefined;
    return this.#all;
  }

  thread(id: string): boolean {
    if (this.all) return true;
    const row = this.#r
      .prepare('SELECT 1 FROM threads WHERE id = ? AND private_to IS NOT NULL AND private_to <> ?')
      .get([id, this.#deviceId]);
    return row === undefined;
  }

  card(c: CardRecord): boolean {
    return this.thread(c.threadId) && !this.#isKept(c as unknown as Json);
  }

  /** Project the stored copy for this reader only. Undo still needs the original ranges on disk. */
  cardForDevice(card: CardRecord): CardRecord {
    if (card.kind === 'notice' && isReminder(card.body.code) && card.body.chips !== undefined) {
      // Reminder events name items, not versions. A shared version today cannot vouch for an old label.
      const chips = card.body.chips.flatMap(({ item }) => {
        if (!this.vault(item)) return [];
        return chip(this.#r, item) ?? [];
      });
      return { ...card, body: { ...card.body, chips } };
    }
    if (card.kind === 'secret_form' && card.body.saved !== undefined) {
      if (this.standIn(card.body.saved.item, card.id)) return card;
      const body = { ...card.body };
      delete body.saved;
      return { ...card, body };
    }
    if (card.kind !== 'question') return card;
    const { answer, answerRanges } = card.body;
    if (answer === undefined || answerRanges === undefined) return card;
    const [block] = visibleBlocks([{ type: 'text', text: answer, ranges: answerRanges }], (item) =>
      this.standIn(item, card.id),
    );
    if (block?.type !== 'text' || block.ranges === undefined) return card;
    return { ...card, body: { ...card.body, answer: block.text, answerRanges: block.ranges } };
  }

  /** A notice about a device that was let in is for those that were there before it, and for no other (R-333). */
  #isKept(card: Json | undefined): boolean {
    const body = isObject(card) ? card['body'] : undefined;
    const about = isObject(body) ? body['device'] : undefined;
    const shownTo = isObject(about) ? about['shownTo'] : undefined;
    return Array.isArray(shownTo) && !shownTo.includes(this.#deviceId);
  }

  /** Whether a card that is open now is kept from this device. */
  get missesCards(): boolean {
    return (
      this.#r
        .prepare(
          `SELECT 1 FROM cards WHERE state = 'open' AND json_type(body, '$.device.shownTo') IS NOT NULL
             AND ? NOT IN (SELECT value FROM json_each(body, '$.device.shownTo')) LIMIT 1`,
        )
        .get([this.#deviceId]) !== undefined
    );
  }

  threadOf(ref: Ref, id: string): string | null {
    const row = this.#r.prepare(THREAD_OF[ref]).get([id]);
    return typeof row?.['id'] === 'string' ? row['id'] : null;
  }

  /** Whether a run, action, card, draft or message may be named by this device. */
  shows(ref: Ref, id: string): boolean {
    if (this.all) return true;
    const thread = this.threadOf(ref, id);
    return thread === null || this.thread(thread);
  }

  /** A record of what a message asked for belongs to its talk and to the work that read it. */
  messageWork(id: string): boolean {
    const msg = this.#r.prepare('SELECT thread_id, run_id FROM messages WHERE id = ?').get([id]);
    return (
      msg !== undefined &&
      this.thread(String(msg['thread_id'])) &&
      (typeof msg['run_id'] !== 'string' ||
        mayHear({ device: this.#deviceId }, audienceOfRun(this.#r, msg['run_id'])))
    );
  }

  /** The question is stored first. Only its committed run, visible to this device, may be stopped from it. */
  besideRun(messageId: string, threadId: string): string | null {
    const run = this.#r
      .prepare(
        `SELECT g.id, g.thread_id FROM messages m JOIN runs g ON g.id = m.run_id
         WHERE m.id = ? AND m.thread_id = ? AND g.thread_id <> m.thread_id
           AND ${IS_GUEST} AND ${CALLED_BY} = m.id`,
      )
      .get([messageId, threadId]);
    return run !== undefined && this.thread(String(run['thread_id'])) ? String(run['id']) : null;
  }

  /** A mandate that a private talk asked for is told of on its device alone. */
  mandate(id: string): boolean {
    const row = this.#r
      .prepare('SELECT 1 FROM mandates WHERE id = ? AND private_to IS NOT NULL AND private_to <> ?')
      .get([id, this.#deviceId]);
    return row === undefined;
  }

  /** The version in force for a snapshot, or the version named by a save. */
  vault(item: string, version?: number): boolean {
    const key = `${item} ${version ?? ''}`;
    let talk = this.#talks.get(key);
    if (talk === undefined) {
      talk = vaultTalk(this.#r, item, version);
      this.#talks.set(key, talk);
    }
    return showsVault(talk, (id) => this.thread(id));
  }

  standIn(item: string, source: string): boolean {
    return this.vault(item) && showsStandIn(this.#r, source, item, (id) => this.thread(id));
  }

  /** By all that a run is for: also one in a shared talk that a private one had asked for. */
  run(id: string): boolean {
    const its = audienceOfRun(this.#r, id);
    return typeof its === 'object' ? its.device === this.#deviceId : this.shows('runId', id);
  }

  /** One term of a mandate, or what was allowed for one task. */
  grant(id: string): boolean {
    const row = this.#r.prepare('SELECT mandate_id, run_id FROM grants WHERE id = ?').get([id]);
    const [mandate, run] = [row?.['mandate_id'], row?.['run_id']];
    return (
      (typeof mandate !== 'string' || this.mandate(mandate)) && (typeof run !== 'string' || this.run(run))
    );
  }

  /** A file of `home/`. That of private work is for its own device; `before`: with all that it has been. */
  file(path: string, o: { before?: boolean } = {}): boolean {
    return this.all || showsFileOf(this.#r, path, this.#deviceId, o);
  }

  /** What a system keeps beside its rows: the states of its steps, its books on paper and the labels of both. */
  system(s: { bot: string; slug: string }): boolean {
    return this.all || showsSystem(this.#r, s, this.#deviceId);
  }

  /** The limit of an automation or of a mandate, by the scope in which it is told: that names it, and in no talk. */
  #limit(scope: string): boolean {
    const [, bot, slug] = /^automation:([^/:]+)\/([^/:]+):/.exec(scope) ?? [];
    if (bot !== undefined && slug !== undefined)
      return showsAutomationLimit(this.#r, bot, slug, this.#deviceId);
    const mandate = /(?:^|:)(mnd_[^:]+)/.exec(scope)?.[1];
    return mandate === undefined || this.mandate(mandate);
  }

  /**
   * A row of the audit log. One about something in the vault is for the devices that see it, and once it is removed for
   * those that saw it last. The others learn how many such things there are, and no more (R-691).
   */
  audit({ kind, body }: { kind: string; body: Json }): boolean {
    if (!this.object(body)) return false;
    if (!isObject(body) || (kind !== 'vault' && kind !== 'purge')) return true;
    const items = Array.isArray(body['items']) ? body['items'] : [body['item']];
    return items.every((x) => typeof x !== 'string' || this.vault(x) || this.#sawLast(x));
  }
  #sawLast(item: string): boolean {
    if (chip(this.#r, item) !== null) return false;
    this.#removed ??= removedTalks(this.#r);
    const talk = this.#removed.get(item);
    return talk !== undefined && showsNoted(this.#r, talk, (id) => this.thread(id));
  }

  /** Whether a JSON object, an event's payload or the body of an audit row, is about a thread that is shown. */
  object(o: Json): boolean {
    if (this.all || !isObject(o)) return true;
    const thread = idIn(o, 'threadId');
    if (thread !== null && !this.thread(thread)) return false;
    const mandate = idIn(o, 'mandateId');
    if (mandate !== null && !this.mandate(mandate)) return false;
    const grant = idIn(o, 'grantId');
    if (grant !== null && !this.grant(grant)) return false;
    if (REFS.some((ref) => idIn(o, ref) !== null && !this.shows(ref, idIn(o, ref) ?? ''))) return false;
    return ROWS.every((name) => {
      const row = o[name];
      if (row === undefined) return true;
      if (name === 'thread' && !this.thread(idIn(row, 'id') ?? '')) return false;
      if (name === 'proposal' && !this.shows('proposalId', idIn(row, 'id') ?? '')) return false;
      return this.object(row);
    });
  }

  event(e: EventRow): boolean {
    // For every device but the one it is about, which would ask its own owner whether that was them.
    if (
      e.type === 'device.enrolled' &&
      isObject(e.payload) &&
      idIn(e.payload['device'], 'id') === this.#deviceId
    )
      return false;
    if (isObject(e.payload) && this.#isKept(e.payload['card'])) return false;
    // The source, the saved version and the chip in force must all be visible to this device.
    if (e.type === 'vault.changed' || e.type === 'vault.saved') {
      if (!isObject(e.payload)) return false;
      const item = idIn(e.payload['chip'], 'item');
      const version = e.payload['version'];
      if (item === null || typeof version !== 'number' || !this.vault(item, version)) return false;
      if (!showsVaultEvent(this.#r, e.seq, (id) => this.thread(id))) return false;
    }
    if (e.type === 'home.changed' && !this.file(idIn(e.payload, 'path') ?? '')) return false;
    if (this.all) return true;
    if (e.type.startsWith('budget.') && !this.#limit(idIn(e.payload, 'scope') ?? '')) return false;
    return (e.threadId === undefined || this.thread(e.threadId)) && this.object(e.payload);
  }

  /** The keys of owner state that name a thread: `read:` and `unsent:`. */
  stateKey(key: string): boolean {
    const [, thread] = key.split(':');
    return thread === undefined || this.thread(thread);
  }
}

export const hidden = (what: string): never => {
  throw new XinuError('not_found', `no such ${what}`);
};

/** An event as this device gets it: whole, or `withheld` under the same `seq`. */
export function frameFor(e: EventRow, v: Visibility, store: Store, deviceId: string): Json {
  if (!v.event(e)) return { seq: e.seq, type: 'withheld', payload: {}, at: e.at };
  if (
    (e.type === 'card.created' || e.type === 'card.updated' || e.type === 'card.seen') &&
    isObject(e.payload)
  ) {
    const stored = e.payload['card'];
    if (isObject(stored) && isObject(stored['body'])) {
      const card = v.cardForDevice(stored as unknown as CardRecord);
      return { ...e, payload: { ...e.payload, card: card as unknown as Json } };
    }
  }
  // On disk an owner event with a run id means Stop. Add the side run id only on the way to the apps,
  // for both live delivery and replay. Its original blocks stay in order with later edits.
  if (e.type === 'message.created' && e.threadId !== undefined && isObject(e.payload)) {
    const stored = e.payload['message'];
    if (isObject(stored) && Array.isArray(stored['blocks'])) {
      const message = stored as unknown as MessageRecord;
      const runId =
        message.beside === true && message.runId === undefined ? v.besideRun(message.id, e.threadId) : null;
      const { chips, blocks, ...rest } = message;
      const shows = (item: string, source = message.id) => v.standIn(item, source);
      const shown = chips?.filter((chip) => shows(chip.item)) ?? [];
      const record = {
        ...rest,
        blocks: visibleBlocks(blocks, shows),
        ...(shown.length === 0 ? {} : { chips: shown }),
        ...(runId === null ? {} : { runId }),
      };
      return { ...e, payload: { ...e.payload, message: record as unknown as Json } };
    }
  }
  if (e.type === 'message.block' && isObject(e.payload) && isObject(e.payload['block'])) {
    const block = e.payload['block'] as unknown as MessageBlock;
    const id = idIn(e.payload, 'messageId') ?? '';
    const [shown] = visibleBlocks([block], (item, source = id) => v.standIn(item, source));
    return { ...e, payload: { ...e.payload, block: shown as unknown as Json } };
  }
  // The stored counts are those of all threads. The present ones of this device stand in for them.
  if (e.type === 'inbox.changed' && (!v.all || v.missesCards))
    return { ...e, payload: { ...store.inbox(deviceId) } };
  return { ...e };
}
