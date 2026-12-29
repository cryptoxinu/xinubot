import type { ApprovalCard, CardRecord, EarlierCopy, GrantBody, Subject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { sentByEngine } from '../engine/registry.ts';
import { type Reader, epochOf, findRun, isActive, readAction, readRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { askedBy, placeOf, wordsFor } from './card-words.ts';
import { findAccount, omit, sameJson, sendTargetOf } from './case.ts';
import { type Copy, type SendId, earlierCopies, olderCopy, pressCopies } from './duplicates.ts';
import { floodOf, holdBehind, noteLimit } from './flood.ts';
import { DISCLOSE, accountOf, bindingOf, longestGrant, toldServer, toolDigestOf } from './grants.ts';
import { MAX_SHOWN_BYTES, shownText } from './judge.ts';
import { labelsAround } from './labels.ts';
import { asksOf } from './asks.ts';
import { dropSheet } from './mandates/drafts.ts';
import { openFor } from './mandates/from-now-on.ts';
import type { StoredMandates } from './mandates/index.ts';
import { mint } from './minting.ts';
import { readPayload } from './payload.ts';
import { STANDING, offersStanding } from './same-yes.ts';
import { seriesOf } from './series.ts';
import type { ApprovalOffer, ApprovalOutcome, LabelStore } from './types.ts';
import type { VaultUsePort } from '../vault/use/port.ts';

/** What `actions.offer` keeps: enough to work the offer out again, and no content. */
interface KeptOffer {
  choices: ApprovalOffer['choices'];
  covers: ApprovalOffer['covers'];
  earlier: string[];
  /** The one of them that stands for many (`EarlierCopy.count`). No row has it. */
  many?: EarlierCopy;
  grantId?: string;
  /** The sheet that "From now on" or "Change the number" signs, or the full one that can only be edited. */
  pendingId?: string;
  notAfter?: number;
  /** When the owner was first asked, and by which rule. An action that the policy allowed asks nobody (R-123). */
  asked?: { at: number; rule: string };
  /** A card that was drawn says so in words (`STANDING`). That is done once for a kind of act. */
  standing?: true;
}

export interface ApprovalParts {
  store: () => Store;
  clock: Clock;
  audit: AuditSink;
  labels: () => LabelStore;
  newId: ReturnType<typeof idMaker>;
  /** The name of a bot, when somebody knows the bots. */
  botName?: (t: Tx, bot: string) => string | null;
  /** The folder of the stored files. */
  blobs: string;
  mandates: () => Pick<StoredMandates, 'fromNowOn'>;
  /** What a card says of a use of the vault, and what has to be there before one is drawn. */
  vaultUse: () => VaultUsePort | null;
}

export const sendIdOf = (a: Action): SendId | null =>
  a.targetKey === undefined || a.textDigest === undefined
    ? null
    : {
        ...{ targetKey: a.targetKey, textDigest: a.textDigest, intentId: a.intentId ?? '', actionId: a.id },
        ...{ bare: a.facts.bare ?? null, send: sendTargetOf(a.target) },
        ...(a.facts.writtenAt === undefined ? {} : { writtenAt: a.facts.writtenAt }),
      };

export function copiesOfAction(t: Reader, a: Action, now: number): Copy[] {
  const send = sendIdOf(a);
  if (send !== null) return earlierCopies(t, send, now);
  return a.facts.xPosts === undefined ? [] : pressCopies(t, a.intentId, a.id);
}

/** The only maker of `approval` cards (rule 12), and of what any surface may offer for an action. */
export class Approvals {
  readonly #o: ApprovalParts;

  constructor(o: ApprovalParts) {
    this.#o = o;
  }

  async request(actionId: string | undefined): Promise<ApprovalOutcome> {
    if (actionId === undefined)
      throw new XinuError('invalid_argument', 'only an action that was proposed can be asked for');
    await this.#o.vaultUse()?.beforeCard(actionId);
    return this.#o.store().tx((t) => this.requestIn(t, actionId));
  }

  requestIn(t: Tx, actionId: string): ApprovalOutcome {
    const a = readAction(t, actionId);
    if (a.state !== 'proposed')
      throw new XinuError('conflict', `an action that is ${a.state} is not asked for`, { state: a.state });
    if (a.decision.answer !== 'ask' || sentByEngine(a))
      throw new XinuError('invalid_argument', 'this action needs no card of its own');
    const there = t
      .prepare("SELECT id FROM cards WHERE action_id = ? AND kind = 'approval' AND state = 'open'")
      .get([a.id]);
    if (there !== undefined) return { actionId: a.id, cardId: String(there['id']), expiresAt: a.expiresAt };
    if (a.decision.rules.some((r) => r.ruleId === 'grant.limit')) noteLimit(t, a.runId, null);
    const flood = floodOf(t, a.runId, this.#o.clock.now());
    if (flood !== null) return { held: 'flood', noticeCard: holdBehind(t, flood, a) };

    const cardId = this.#draw(t, a);
    this.#o.audit.append(t, {
      kind: 'decision',
      body: {
        ...{ actionId: a.id, runId: a.runId, tool: a.tool, operation: a.operation, digest: a.digest },
        ...{ answer: 'ask', floor: a.decision.floor, rules: a.decision.rules.map((r) => r.ruleId), cardId },
      },
    });
    return { actionId: a.id, cardId, expiresAt: a.expiresAt };
  }

  /** Works out what the owner may answer now, and keeps it: a decision is checked against the last offer. */
  offer(t: Tx, actionId: string): ApprovalOffer {
    const a = readAction(t, actionId);
    if (a.state !== 'proposed')
      throw new XinuError('conflict', `an action that is ${a.state} is not offered`, { state: a.state });
    return this.#offer(t, a, false);
  }

  #offer(t: Tx, a: Action, onlyDeny: boolean): ApprovalOffer {
    const { decision } = a;
    const now = this.#o.clock.now();
    if (decision.answer === 'block') throw new XinuError('policy_blocked', 'the policy refuses this');
    const copies = this.#copies(t, a);
    const earlier = [...new Set(copies.map((c) => c.id))].sort();
    // The owner may send by hand what the policy would have allowed.
    let choices = decision.answer === 'allow' ? (['once', 'deny'] as const).slice() : [...decision.choices];
    const size = t.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([a.payloadBlob])?.['size'];
    const vaultUse = this.#o.vaultUse();
    const isUse = vaultUse?.isUse(a) === true;
    // What the owner keeps leaves the vault for one act, and without the offer of Xinu Host not at all.
    if (isUse) choices = choices.filter((c) => c === 'once' || c === 'deny');
    const hasNoOffer = isUse && vaultUse?.shown(t, a) === null;
    if (onlyDeny || hasNoOffer || typeof size !== 'number' || size > MAX_SHOWN_BYTES) choices = ['deny'];
    // A copy that turned up since is a condition of the floor.
    // One of a series is allowed with all the others or not at all.
    if (earlier.length > 0 || seriesOf(t, a.id).length > 0)
      choices = choices.filter((c) => c === 'once' || c === 'deny');
    // A grant for a task that is over would never end.
    const run = findRun(t, a.runId);
    if (run === null || !isActive(run.state)) choices = choices.filter((c) => c !== 'task');
    const sheet = choices.includes('always')
      ? this.#o.mandates().fromNowOn(t, a, {
          conditions: asksOf(decision.rules).flatMap((x) => (x.list === 'term' ? [x.condition] : [])),
          covers: decision.covers,
          ...(decision.limitedBy === undefined ? {} : { limitedBy: decision.limitedBy }),
        })
      : null;
    if (sheet === null || sheet.isFull) choices = choices.filter((c) => c !== 'always');
    if (sheet === null) dropSheet(t, a.id);
    const isTask = a.facts.subject !== null && choices.includes('task');
    const granting = isTask || sheet !== null;

    const last = keptOffer(t, a.id);
    const [rule] = askedBy(
      decision.rules,
      copies.map((c) => c.rule),
    );
    const asked =
      last?.asked ?? (decision.answer === 'ask' && rule !== undefined ? { at: now, rule } : undefined);
    // One for telling a server covers that by itself, and nothing else.
    const covers = granting && toldServer(a) === null ? decision.covers : [];
    const offered = { choices, covers, earlier };
    const many = copies.find((c) => c.count !== undefined);
    const kept: KeptOffer = {
      ...offered,
      ...(many === undefined ? {} : { many: omit(many, 'rule') }),
      ...(isTask ? this.#grantOf(t, a, last, offered, now) : {}),
      ...(sheet === null ? {} : { pendingId: sheet.offer.pendingId }),
      ...(asked === undefined ? {} : { asked }),
      ...(sheet !== null && last?.standing === true ? { standing: true } : {}),
    };
    t.prepare('UPDATE actions SET offer = ? WHERE id = ?').run([JSON.stringify(kept), a.id]);
    return offerOf(t, a) ?? { choices: ['deny'], covers: [], earlier: [] };
  }

  /** The same offer keeps its grant, so that what another device has open can still be signed. */
  #grantOf(...[t, a, last, fresh, now]: [Tx, Action, KeptOffer | null, Omit<KeptOffer, 'asked'>, number]): {
    grantId: string;
    notAfter: number;
  } {
    const isSame =
      last?.grantId !== undefined &&
      last.notAfter !== undefined &&
      last.notAfter > now &&
      sameJson(
        { choices: last.choices, covers: last.covers, earlier: last.earlier },
        { choices: fresh.choices, covers: fresh.covers, earlier: fresh.earlier },
      );
    if (isSame) return { grantId: last.grantId ?? '', notAfter: last.notAfter ?? 0 };
    return { grantId: this.#o.newId('grt'), notAfter: now + longestGrant(this.#where(t, a)) };
  }

  /** Those of now, not of the judgement: a copy that did not go leaves the list, and dispatch looks the same way. */
  #copies(t: Tx, a: Action): Copy[] {
    return copiesOfAction(t, a, this.#o.clock.now());
  }

  #where(t: Tx, a: Action): { tool: string; operation: string; kind: string | null } {
    const account = a.account === undefined ? null : findAccount(t, a.account);
    return { tool: a.tool, operation: a.operation, kind: account?.kind ?? null };
  }

  /** Draws the card. When the redactor would change a word of it, the owner sees that and can only refuse. */
  #draw(t: Tx, a: Action): string {
    const id = this.#o.newId('crd');
    const put = (onlyDeny: boolean): string => {
      const body = this.#body(t, a, this.#offer(t, a, onlyDeny));
      t.putCard({
        ...{ id, threadId: readRun(t, a.runId).threadId, runId: a.runId, actionId: a.id },
        ...{ kind: 'approval', createdBy: 'engine', labels: a.labels, body },
      });
      if (!onlyDeny && !isAsWritten(t, id, body)) throw new Redacted();
      noteStanding(t, a.id, body);
      return id;
    };
    try {
      t.savepoint(() => put(false));
    } catch (e) {
      if (!(e instanceof Redacted)) throw e;
      put(true);
    }
    this.#tell(t, a.id, id);
    return id;
  }

  #tell(t: Tx, actionId: string, cardId: string): void {
    const row = t.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]);
    if (row === undefined) return;
    const threadId = String(row['thread_id']);
    const card: CardRecord = {
      ...{ id: cardId, threadId, runId: String(row['run_id']), kind: 'approval', state: 'open' },
      ...{ body: JSON.parse(String(row['body'])) as ApprovalCard, createdBy: 'engine' },
    };
    t.append({ type: 'approval.requested', threadId, payload: { actionId, card } });
  }

  /** Draws the card again, while there is one that waits: the sheet on it has changed. */
  redrawOpen(t: Tx, actionId: string): void {
    const card = t
      .prepare(
        `SELECT c.id FROM cards c JOIN actions a ON a.id = c.action_id
         WHERE a.id = ? AND a.state = 'proposed' AND c.kind = 'approval' AND c.state = 'open'`,
      )
      .get([actionId]);
    if (card !== undefined) this.redraw(t, actionId, String(card['id']));
  }

  /** Draws the open card of an action again, after a look at its earlier copies (rule 32). */
  redraw(t: Tx, actionId: string, cardId: string): void {
    const a = readAction(t, actionId);
    const body = this.#body(t, a, this.offer(t, actionId));
    t.updateCard(cardId, { body });
    if (isAsWritten(t, cardId, body)) {
      noteStanding(t, a.id, body);
      return;
    }
    t.updateCard(cardId, { body: this.#body(t, a, this.#offer(t, a, true)) });
  }

  #body(t: Tx, a: Action, offer: ApprovalOffer): ApprovalCard {
    const { rules, floor } = a.decision;
    const text = shownText(readPayload(this.#o.blobs, a.payloadBlob));
    const asked = askedBy(
      rules,
      this.#copies(t, a).map((c) => c.rule),
    );
    const { sources } = labelsAround(t, this.#o.labels(), a.runId);
    const vault = this.#o.vaultUse()?.shown(t, a) ?? null;
    const words = wordsFor(t, a, { text, asked, sources, botName: this.#o.botName?.(t, a.bot) ?? a.bot });
    const isAgain =
      offer.choices.includes('always') &&
      (keptOffer(t, a.id)?.standing === true || offersStanding(t, a, this.#o.clock.now()));
    return {
      ...{ actionId: a.id, target: a.target, machine: a.machine, payload: text ?? '' },
      ...(a.account === undefined ? {} : { account: a.account }),
      ...{ digestInput: canonicalJson({ ...actionContent(a) }), expiresAt: a.expiresAt },
      ...{ epoch: a.epoch, policyVersion: a.policyVersion, floor: floor || offer.earlier.length > 0 },
      ...words,
      ...(isAgain ? { rule: `${words.rule} ${STANDING}` } : {}),
      ...offer,
      // A copy that turned up since, and one that can only be refused, is for the owner to look at.
      ...(vault === null &&
      a.decision.isOrdered === true &&
      offer.earlier.length === 0 &&
      offer.choices.includes('once')
        ? { ordered: true }
        : {}),
      ...(vault === null ? {} : { vault }),
    };
  }
}

class Redacted extends Error {}

function isAsWritten(t: Tx, cardId: string, body: ApprovalCard): boolean {
  const kept = t.prepare('SELECT body FROM cards WHERE id = ?').get([cardId])?.['body'];
  return kept === JSON.stringify(body);
}

/** Only a card that was really drawn with the sentence counts as one that has offered it. */
function noteStanding(t: Tx, actionId: string, body: ApprovalCard): void {
  if (!body.rule.endsWith(STANDING)) return;
  t.prepare("UPDATE actions SET offer = json_set(offer, '$.standing', json('true')) WHERE id = ?").run([
    actionId,
  ]);
}

function keptOffer(t: Reader, actionId: string): KeptOffer | null {
  const text = t.prepare('SELECT offer FROM actions WHERE id = ?').get([actionId])?.['offer'];
  return typeof text === 'string' ? (JSON.parse(text) as KeptOffer) : null;
}

/** The offer that stands, with the grant in full; null when nothing was offered. */
export function offerOf(t: Reader, a: Action): ApprovalOffer | null {
  const kept = keptOffer(t, a.id);
  if (kept === null) return null;
  const { choices, covers, earlier, many, grantId, notAfter, pendingId } = kept;
  const { subject } = a.facts;
  const sheet = pendingId === undefined ? null : openFor(t, a.id);
  return {
    ...{ choices, covers, earlier: earlier.map((id) => (id === many?.id ? many : copyOf(t, id))) },
    ...(grantId === undefined || notAfter === undefined || subject === null
      ? {}
      : { grant: grantFor(t, a, subject, { grantId, notAfter }) }),
    ...(sheet === null || sheet.id !== pendingId ? {} : { selection: sheet.offer }),
  };
}

function grantFor(
  t: Reader,
  a: Action,
  subject: Subject,
  o: { grantId: string; notAfter: number },
): GrantBody {
  const server = toldServer(a);
  const what =
    server === null ? { tool: a.tool, operation: a.operation } : { tool: server, operation: DISCLOSE };
  return mint({
    ...{ ...o, ...what, subject, bot: a.bot, space: a.space },
    ...{ binding: accountOf(subject) === null ? 0 : bindingOf(t, subject), epoch: epochOf(t) },
    toolDigest: toolDigestOf(t, what),
  });
}

/** An action, a hand-off or a draft, as a card names it: where it went, unless its content was deleted since. */
export function copyOf(t: Reader, id: string): EarlierCopy {
  // One that older data have brought back, as it was then.
  const older = olderCopy(t, id);
  if (older !== null) return older;
  const row =
    t
      .prepare(
        `SELECT state, target, facts, ifnull(confirmed_at, ifnull(dispatched_at, created_at)) AS at
         FROM actions WHERE id = ?`,
      )
      .get([id]) ??
    t
      .prepare(
        `SELECT h.state, d.target, NULL AS facts, ifnull(h.ended_at, h.at) AS at
         FROM handoffs h LEFT JOIN drafts d ON d.id = h.draft_id WHERE h.id = ?`,
      )
      .get([id]);
  const [target, facts] = [row?.['target'], row?.['facts']];
  const to = typeof target === 'string' ? placeOf(target, typeof facts === 'string' ? facts : null) : null;
  return {
    ...{ id, state: String(row?.['state'] ?? 'unknown'), at: Number(row?.['at'] ?? 0) },
    ...(to === undefined || to === null ? {} : { to }),
  };
}
