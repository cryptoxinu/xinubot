import type {
  Json,
  JsonObject,
  Labels,
  Origin,
  OwnerSigned,
  ProposalCard,
  ProposalKind,
  ProposalRecord,
  ProposedRule,
  ProposedTask,
} from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { noticeThread } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { requireTheirs } from '../gateway/held.ts';
import { proposalRecord } from '../gateway/records.ts';
import type { idMaker } from '../ids.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { hasSpokenSince } from '../policy/owners-run.ts';
import { openCardsOf, settleCards } from '../policy/proposal-cards.ts';
import type { OwnerAuthority } from '../policy/types.ts';
import type { CallContext, Clock, Redactor } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { BlobStore, Row, Tx } from '../store/index.ts';
import { saysWithheld } from '../store/talks.ts';
import { requireNoValueIn } from '../vault/file-text.ts';
import { shownDiff } from './long-diff.ts';
import { needsKey } from './needs-proposal.ts';
import { releasePicture } from './picture-refs.ts';

/** Something that holds only when the owner says so. Code made all of it; `source` says where the words are from. */
export interface ProposalDraft {
  kind: ProposalKind;
  target: string;
  /** What the owner reads. It holds everything that accepting puts in force. */
  diff: string;
  /** Shown in its place when it is long, with the name of the file that then holds it. */
  short?: string;
  /** Only chats of these spaces may show it; null or absent: any chat. In none it waits in the list alone. */
  spaces?: readonly string[] | null;
  origin: Origin;
  /** Sent to the owner's devices beside the diff. With `threadId`, only to those that may see that thread. */
  source: JsonObject & { threadId?: string; runId?: string; bot?: string };
  /** What the applier needs. */
  change: Json;
  /** What makes two proposals the same, when `change` holds more than that. */
  same?: Json;
  tainted: boolean;
  labels?: Labels;
  /** The id of a fact in force that this contradicts. */
  contradicts?: string;
  oneLine?: string;
  /** The one row of a tracker that it is about, so that the card can open its history. */
  recordId?: string;
  /** A figure is decided with this revision on the owner records route. */
  metricRev?: number;
  /** The lines that the owner may leave out, by the names that come back in `drop`. */
  items?: { id: string; text: string }[];
  /** Of a way of doing something: what it means, for the card. */
  task?: ProposedTask;
  /** Of a rule for the home: its sentence, and what it would have done. */
  rule?: ProposedRule;
  /** An open one that this renews: it lapses, and its card shows this one from now on. */
  instead?: string;
}
export interface Proposal extends ProposalRecord {
  change: Json;
}
export interface Accepted {
  deviceId: string;
  /** The text of the owner in the place of the proposed one. */
  editedText?: string;
  scope?: string;
  confirmReplace?: boolean;
  drop?: string[];
  /** Checked, and always there for a kind that needs it. */
  authority?: OwnerSigned;
}
/** Puts one kind in force, in the transaction in which the owner accepts. What it throws leaves the proposal open. */
export interface ProposalApplier {
  kind: ProposalKind;
  /** Before a yes: undefined if it still holds, a new question if it changed, null if it fell away. */
  refresh?(t: Tx, p: Proposal): ProposalDraft | null | undefined;
  apply(t: Tx, p: Proposal, o: Accepted): Taken;
  /** In the transaction of the owner's no. */
  refused?(t: Tx, p: Proposal): void;
  /** Whether full access takes the place of the signature that this one would need. */
  isCovered?(r: Reader, p: Proposal): boolean;
  /** Parts one that is about several rows into what is about these and what is left. Null: it is about no others. */
  part?(t: Tx, p: Proposal, records: readonly string[]): Parted | null;
}
export interface Parted {
  answered: ProposalDraft;
  rest: ProposalDraft;
}
/** `pendingId`: what gives a bot more was split off, and does not hold before the owner signs that change too. */
export interface Taken {
  commit?: string;
  pendingId?: string;
}
export type Resolve = Omit<Accepted, 'deviceId'> & {
  decision: 'accept' | 'reject';
  /** The answer is for these rows alone, and the others go on waiting. */
  records?: string[];
};

export interface Proposals {
  /** In `wire`, through `Host.extend`. */
  addApplier(a: ProposalApplier): void;
  /**
   * The same open proposal is there once. `conflict` for one that the owner has rejected before, unless they have said
   * something since in the work that asks now: an earlier no never stands in the way of a later order.
   */
  queue(t: Tx, d: ProposalDraft): string;
  find(r: Reader, id: string): Proposal | null;
  /** Those that wait, of one kind. */
  open(r: Reader, kind: ProposalKind): Proposal[];
  /** Nobody wants it any more. */
  lapse(t: Tx, id: string): void;
  /** What it asked for is in force: the owner signed it with others, on a sheet. */
  accepted(t: Tx, id: string, deviceId: string): void;
  rejected(t: Tx, id: string, deviceId: string): void;
  /**
   * The same wish against another fact, under an id of its own: the old one lapses, and its cards with it. `change`: with
   * the place that the owner chose for it since.
   */
  renew(t: Tx, id: string, contradicts: string, change: JsonObject): string;
  /** One that lapsed is asked once more as it was, on a card in the same chat: what had settled it was taken back. */
  reopen(t: Tx, id: string): void;
}
declare module '../host.ts' {
  interface PortMap {
    proposals: Proposals;
  }
}

const appliers = new Registry<ProposalKind, ProposalApplier>('proposal applier');

const PAGE = 50;
/** A page ends with the proposal that goes beyond. */
const PAGE_CHARS = 2_000_000;
const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

export interface QueueParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  policy: () => Pick<PolicyChanges, 'decline'>;
  authority: () => OwnerAuthority;
  blobs: () => Pick<BlobStore, 'putIn' | 'addRef' | 'dropRef'>;
  redactor: () => Pick<Redactor, 'isKept'>;
  /** What a file of `home/` holds now. */
  inForce: (r: Reader, path: string) => string | null;
}

/** What waits for the owner's yes. One applier for each kind does what was accepted. */
export class ProposalQueue implements Proposals {
  readonly #o: QueueParts;

  constructor(o: QueueParts) {
    this.#o = o;
  }

  addApplier(a: ProposalApplier): void {
    appliers.add(a.kind, a);
  }

  queue(t: Tx, d: ProposalDraft): string {
    const { target, source, change } = d;
    const thread = source.threadId ?? null;
    const holds = [target, JSON.stringify(source), JSON.stringify(change)].some(
      (x) => t.clean(x, null) !== x,
    );
    if (holds || t.clean(d.diff, thread) !== d.diff || saysWithheld(t, change, thread))
      throw new XinuError('invalid_argument', 'a proposal holds no secret', { reason: 'secret' });
    requireNoValueIn(this.#o.redactor(), change, target, (path) => this.#o.inForce(t, path));
    const now = this.#o.clock.now();
    const same = sameBefore(t, digestOf(d), source.threadId);
    if (same?.['state'] === 'rejected') {
      // A value that was read somewhere is no order, and reading it again does not bring it back.
      if (d.kind === 'tracker_field' || !hasSpokenSince(t, source.runId, String(same['id'])))
        throw new XinuError('conflict', 'the owner did not want this before', { reason: 'rejected_before' });
    } else if (same !== undefined) {
      const id = String(same['id']);
      if (d.instead !== undefined && d.instead !== id) this.lapse(t, d.instead);
      t.prepare('UPDATE proposals SET wanted_count = wanted_count + 1, last_wanted_at = ? WHERE id = ?').run([
        now,
        id,
      ]);
      return id;
    }
    return this.#insert(t, d, now);
  }
  #insert(t: Tx, d: ProposalDraft, now: number): string {
    const { kind, target, source, change } = d;
    const id = this.#o.newId('prp');
    const labels = labelsOf(d);
    const { diff, file } = shownDiff(d.diff, d.short ?? `A change of ${target}\n`);
    const diffBlob = file === null ? null : this.#o.blobs().putIn(t, file, { ...DIFF, labels }).sha256;
    if (diffBlob !== null) this.#o.blobs().addRef(t, diffBlob);
    t.prepare(
      `INSERT INTO proposals (id, kind, target, diff, diff_blob, origin, source, tainted, contradicts, wanted_count,
         state, change, digest, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?)`,
    ).run([
      ...[id, kind, target, diff, diffBlob, d.origin, JSON.stringify(source), d.tainted ? 1 : 0],
      ...[d.contradicts ?? null, JSON.stringify(change), digestOf(d), now],
    ]);
    tell(t, 'proposal.created', id);
    const body = bodyOf(id, d, { diff, diffBlob });
    if (d.instead !== undefined && this.#takeCard(t, d.instead, { body, labels })) return id;
    const threadId = threadFor(t, d);
    if (threadId !== null)
      t.putCard({
        ...{ kind: 'proposal', threadId, createdBy: 'engine', labels },
        ...(source.runId === undefined ? {} : { runId: source.runId }),
        body,
      });
    return id;
  }
  /** The card of an open proposal shows another one, under its id: a tap on what stood there before means nothing now. */
  #takeCard(t: Tx, old: string, now: { body: ProposalCard; labels: Labels }): boolean {
    const [card] = openCardsOf(t, old);
    if (card !== undefined) t.updateCard(card, now);
    this.lapse(t, old);
    return card !== undefined;
  }

  /**
   * The owner answers some rows of it. It goes on as a proposal of these alone, on its cards too, and what is left waits
   * under an id of its own from the same day: so no tap on the old card can mean rows that were not answered.
   */
  #part(t: Tx, p: Proposal, records: readonly string[]): { p: Proposal; rest: ProposalDraft | null } {
    const applier = appliers.get(p.kind);
    if (applier?.part === undefined)
      throw new XinuError('invalid_argument', 'this proposal is answered as a whole', { field: 'records' });
    const parted = applier.part(t, p, records);
    if (parted === null) return { p, rest: null };
    const { answered, rest } = parted;
    t.prepare(
      'UPDATE proposals SET diff = ?, source = ?, tainted = ?, change = ?, digest = ? WHERE id = ?',
    ).run([
      ...[answered.diff, JSON.stringify(answered.source), answered.tainted ? 1 : 0],
      ...[JSON.stringify(answered.change), digestOf(answered), p.id],
    ]);
    const body = bodyOf(p.id, answered, { diff: answered.diff, diffBlob: null });
    for (const card of openCardsOf(t, p.id)) t.updateCard(card, { body });
    return { p: this.find(t, p.id) ?? p, rest };
  }
  /** What nobody has answered yet. It may wait already, when a bot has asked for just that since. */
  #goOn(t: Tx, rest: ProposalDraft | null, was: Proposal): void {
    if (rest === null || sameBefore(t, digestOf(rest), rest.source.threadId)?.['state'] === 'open') return;
    this.#insert(t, rest, was.createdAt);
  }

  find(r: Reader, id: string): Proposal | null {
    const row = r.prepare('SELECT * FROM proposals WHERE id = ?').get([id]);
    return row === undefined ? null : proposalOf(row);
  }
  /** Those that wait, of one kind. */
  open(r: Reader, kind: ProposalKind): Proposal[] {
    return r
      .prepare("SELECT * FROM proposals WHERE state = 'open' AND kind = ? ORDER BY id")
      .all([kind])
      .map(proposalOf);
  }

  /** Those that wait and change one of these files. */
  openOn(r: Reader, paths: readonly string[]): Proposal[] {
    return r
      .prepare(
        `SELECT * FROM proposals WHERE state = 'open' AND kind <> 'rule' AND EXISTS (
           SELECT 1 FROM json_each(change, '$.files') WHERE json_extract(value, '$.path') IN (
             SELECT value FROM json_each(?))) ORDER BY id`,
      )
      .all([JSON.stringify(paths)])
      .map(proposalOf);
  }

  /** Page by id. The app orders the complete list once it has the last page. */
  page(
    r: Reader,
    q: { state?: string; kind?: ProposalKind; after?: string },
    sees: (p: ProposalRecord) => boolean,
    seesAllThreads: boolean,
  ): { proposals: ProposalRecord[]; next?: string } {
    const read = r.prepare(
      `SELECT * FROM proposals WHERE id > ?1 AND (?2 IS NULL OR state = ?2) AND (?3 IS NULL OR kind = ?3)
       ORDER BY id LIMIT 1`,
    );
    const proposals: ProposalRecord[] = [];
    let after = q.after ?? '';
    let chars = 0;
    for (;;) {
      const row = read.get([after, q.state ?? null, q.kind ?? null]);
      if (row === undefined) return { proposals };
      const p = proposalRecord(row);
      if (sees(p)) {
        if (proposals.length === PAGE || (chars > 0 && chars + p.diff.length > PAGE_CHARS))
          return { proposals, next: after };
        // Repeat requests can come from other chats. The total cannot be split by device.
        const count = seesAllThreads ? row['wanted_count'] : undefined;
        proposals.push(forList(p, count));
        chars += p.diff.length;
      }
      after = p.id;
    }
  }

  /** The answer of the owner, from the queue or from the card. */
  resolve(t: Tx, id: string, q: Resolve, c: CallContext): { proposal: ProposalRecord } & Taken {
    const whole = this.find(t, id);
    if (q.records === undefined || whole?.state !== 'open') return this.#resolve(t, id, q, c);
    const { p, rest } = this.#part(t, whole, q.records);
    const done = this.#resolve(t, id, q, c);
    this.#goOn(t, rest, p);
    return done;
  }
  #resolve(t: Tx, id: string, q: Resolve, c: CallContext): { proposal: ProposalRecord } & Taken {
    const p = this.find(t, id);
    if (p === null) throw new XinuError('not_found', 'no such proposal');
    if (p.state !== 'open')
      throw new XinuError('conflict', 'the proposal has its answer', {
        state: p.state,
        ...(p.decidedBy === undefined ? {} : { resolvedBy: p.decidedBy }),
      });
    if (
      p.kind === 'tracker_field' &&
      typeof p.source === 'object' &&
      p.source !== null &&
      'metric' in p.source
    )
      throw new XinuError('invalid_argument', 'decide a company figure with the revision on its card', {
        route: 'POST /trackers/{space}/{slug}/records',
      });
    if (p.kind === 'rule') {
      if (q.decision === 'accept')
        throw new XinuError('needs_approval', 'a change of the rules is confirmed as one', { pendingId: id });
      this.#o.policy().decline(t, id, undefined, c.deviceId);
      return { proposal: this.#record(t, id) };
    }
    if (q.decision === 'reject') {
      this.#settle(t, id, 'rejected', c.deviceId);
      appliers.get(p.kind)?.refused?.(t, p);
      for (const below of this.broughtWith(t, p)) this.#settle(t, below, 'rejected', c.deviceId);
      return { proposal: this.#record(t, id) };
    }
    requireTheirs(t, { id: c.deviceId, kind: c.kind });
    const applier = appliers.get(p.kind);
    if (applier === undefined) throw new XinuError('unsupported', 'no part of this version takes this yet');
    const { decision, records, authority, ...rest } = q;
    void decision;
    void records;
    const isCovered = authority === undefined && applier.isCovered?.(t, p) === true;
    if (needsKey(p.kind, p.change) && !isCovered) {
      const { automations = [] } = this.#o.authority().require(c, 'proposal', {
        ...{ proposalId: id, diffDigest: sha256Hex(p.diff), confirmReplace: q.confirmReplace ?? false },
      });
      if (automations.length > 0)
        throw new XinuError('approval_mismatch', 'this proposal changes no automation that stands already');
      if (q.editedText !== undefined)
        throw new XinuError('invalid_argument', 'what is signed is taken as it is', { field: 'editedText' });
    }
    const next = applier.refresh?.(t, p);
    if (next !== undefined) {
      this.lapse(t, id);
      if (next !== null) this.queue(t, next);
      return { proposal: this.#record(t, id) };
    }
    const done = applier.apply(t, p, {
      ...{ ...rest, deviceId: c.deviceId },
      ...(authority === undefined ? {} : { authority }),
    });
    // One that its applier has settled itself, before it wrote, has its answer.
    this.accepted(t, id, c.deviceId);
    return { ...done, proposal: this.#record(t, id) };
  }

  /** A pending bot reserves its slug. Later imports can add work that waits on that same bot. */
  broughtWith(r: Reader, p: ProposalRecord): string[] {
    if (p.kind !== 'bot' || p.origin !== 'imported' || p.state !== 'open') return [];
    if (this.#o.inForce(r, `${p.target}/BOT.yaml`) !== null) return [];
    return r
      .prepare(
        `SELECT id FROM proposals WHERE state = 'open' AND origin = 'imported' AND kind IN ('skill', 'automation')
         AND target >= ?1 || '/' AND target < ?1 || '0'
         AND source ->> '$.space' = (SELECT source ->> '$.space' FROM proposals WHERE id = ?2)
         ORDER BY id`,
      )
      .all([p.target, p.id])
      .map((x) => String(x['id']));
  }

  lapse(t: Tx, id: string): void {
    if (this.find(t, id)?.state === 'open') this.#settle(t, id, 'lapsed', null);
  }
  accepted(t: Tx, id: string, deviceId: string): void {
    if (this.find(t, id)?.state === 'open') this.#settle(t, id, 'accepted', deviceId);
  }
  rejected(t: Tx, id: string, deviceId: string): void {
    if (this.find(t, id)?.state === 'open') this.#settle(t, id, 'rejected', deviceId);
  }
  /**
   * A yes is for the pair that the owner was shown. When another fact holds now, the wish goes on as a new proposal, so
   * that no tap on the old card can mean the new pair. It keeps its day, its digest and how often it was wanted.
   */
  renew(t: Tx, id: string, contradicts: string, change: JsonObject): string {
    this.lapse(t, id);
    return this.#again(t, id, { contradicts, change: JSON.stringify(change) });
  }
  reopen(t: Tx, id: string): void {
    const row = t
      .prepare(
        `SELECT contradicts, change FROM proposals p WHERE id = ? AND state = 'lapsed'
           AND NOT EXISTS (SELECT 1 FROM proposals WHERE digest = p.digest AND state = 'open')`,
      )
      .get([id]);
    if (row === undefined) return;
    const next = this.#again(t, id, row);
    const card = t
      .prepare(
        `SELECT thread_id, run_id, labels, body FROM cards WHERE kind = 'proposal' AND body ->> '$.proposalId' = ?
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get([id]);
    if (card === undefined) return;
    t.putCard({
      ...{ kind: 'proposal', threadId: String(card['thread_id']), createdBy: 'engine' },
      labels: JSON.parse(String(card['labels'])) as Labels,
      ...(card['run_id'] === null ? {} : { runId: String(card['run_id']) }),
      body: { ...(JSON.parse(String(card['body'])) as ProposalCard), proposalId: next },
    });
  }
  /** The same under an id of its own. */
  #again(t: Tx, id: string, o: Row): string {
    const next = this.#o.newId('prp');
    t.prepare(
      `INSERT INTO proposals (id, kind, target, diff, diff_blob, origin, source, tainted, contradicts, wanted_count,
         last_wanted_at, state, change, digest, created_at)
       SELECT ?, kind, target, diff, diff_blob, origin, source, tainted, ?, wanted_count, last_wanted_at, 'open',
         ?, digest, created_at FROM proposals WHERE id = ?`,
    ).run([next, o['contradicts'] ?? null, o['change'] ?? null, id]);
    const { diffBlob } = this.#record(t, next);
    if (diffBlob !== undefined) this.#o.blobs().addRef(t, diffBlob);
    tell(t, 'proposal.created', next);
    return next;
  }
  /** What was proposed to a bot, or by it, when it is gone. */
  lapseBot(t: Tx, bot: string): void {
    const open = t
      .prepare(
        `SELECT id FROM proposals WHERE state = 'open' AND kind <> 'rule'
           AND (target LIKE 'bots/' || ?1 || '/%' OR json_extract(source, '$.bot') = ?1
             OR json_extract(source, '$.by') = ?1)`,
      )
      .all([bot]);
    for (const { id } of open) this.#settle(t, String(id), 'lapsed', null);
  }

  #record(r: Reader, id: string): ProposalRecord {
    return proposalRecord(r.prepare('SELECT * FROM proposals WHERE id = ?').get([id]) ?? {});
  }
  #settle(t: Tx, id: string, state: 'accepted' | 'rejected' | 'lapsed', by: string | null): void {
    releasePicture(t, this.#o.blobs(), id);
    t.prepare('UPDATE proposals SET state = ?, decided_by = ? WHERE id = ?').run([state, by, id]);
    tell(t, 'proposal.resolved', id);
    settleCards(t, id, state, by);
  }
}

/**
 * The same wish, open or rejected, as far as the chat that asks now may know of it: what was asked in the other space, or
 * in a chat that is private to a device, is news to every other one. Of several that were rejected the last one counts.
 */
function sameBefore(t: Tx, digest: string, threadId: string | undefined): Row | undefined {
  const chat = t.prepare('SELECT space, private_to FROM threads WHERE id = ?');
  const asks = threadId === undefined ? undefined : chat.get([threadId]);
  return t
    .prepare(
      `SELECT id, state, json_extract(source, '$.threadId') AS chat FROM proposals
       WHERE digest = ? AND state IN ('open', 'rejected') ORDER BY state, CASE state WHEN 'open' THEN id END, id DESC`,
    )
    .all([digest])
    .find(({ chat: id }) => {
      if (id === null || id === threadId) return true;
      const there = chat.get([String(id)]);
      const isPrivate = typeof there?.['private_to'] === 'string';
      if (there === undefined || (isPrivate && there['private_to'] !== asks?.['private_to'])) return false;
      return asks === undefined || asks['space'] === there['space'];
    });
}

/** Only the list carries demand. Never take it from the original source or write it back there. */
function forList(p: ProposalRecord, count: unknown): ProposalRecord {
  if (typeof p.source !== 'object' || p.source === null || Array.isArray(p.source)) return p;
  const source = { ...p.source };
  delete source['wantedCount'];
  if (p.state === 'open' && typeof count === 'number' && Number.isSafeInteger(count) && count > 0)
    source['wantedCount'] = count;
  return { ...p, source };
}

const DIFF = { mediaType: 'text/plain', origin: 'system' } as const;

const digestOf = ({ kind, target, same, change }: ProposalDraft): string =>
  sha256Hex(canonicalJson({ kind, target, change: same ?? change }));

/** What its card shows. */
const bodyOf = (
  id: string,
  d: ProposalDraft,
  { diff, diffBlob }: { diff: string; diffBlob: string | null },
): ProposalCard => ({
  ...{ proposalId: id, diff },
  ...(diffBlob === null ? {} : { diffBlob }),
  ...(d.contradicts === undefined ? {} : { contradicts: d.contradicts }),
  ...(d.oneLine === undefined ? {} : { oneLine: d.oneLine }),
  ...(d.recordId === undefined ? {} : { recordId: d.recordId }),
  ...(d.metricRev === undefined ? {} : { metricRev: d.metricRev }),
  ...(d.items === undefined ? {} : { items: d.items }),
  ...(d.task === undefined ? {} : { task: d.task }),
  ...(d.rule === undefined ? {} : { rule: d.rule }),
});

/** Text of one space keeps that label wherever its card is read. */
function labelsOf({ labels = NO_LABELS, spaces }: ProposalDraft): Labels {
  const [space, ...others] = spaces ?? [];
  return space === undefined || others.length > 0
    ? labels
    : { ...labels, spaces: [...new Set([...labels.spaces, space])] };
}

/**
 * The chat for the card: the one that asked, when it may show the text, else the one for what no run caused. What a
 * chat asked that is private to one device goes into no other.
 */
function threadFor(t: Tx, { source: { threadId }, spaces }: ProposalDraft): string | null {
  const row =
    threadId === undefined
      ? undefined
      : t.prepare('SELECT space, private_to FROM threads WHERE id = ?').get([threadId]);
  if (threadId !== undefined && (spaces?.includes(String(row?.['space'])) ?? true)) return threadId;
  return typeof row?.['private_to'] === 'string' ? null : noticeThread(t, spaces ?? undefined);
}

const proposalOf = (row: Row): Proposal => ({
  ...proposalRecord(row),
  change: JSON.parse(String(row['change'] ?? 'null')) as Json,
});
const tell = (t: Tx, type: 'proposal.created' | 'proposal.resolved', id: string): void => {
  const row = t.prepare('SELECT * FROM proposals WHERE id = ?').get([id]);
  if (row !== undefined) t.append({ type, payload: { proposal: proposalRecord(row) } });
};
