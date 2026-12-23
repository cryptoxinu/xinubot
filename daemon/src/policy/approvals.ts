import type { ApprovalCard, CardRecord, EarlierCopy, GrantBody, Subject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { sentByEngine } from '../engine/registry.ts';
import { type Reader, epochOf, readAction, readRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { findAccount, recipientsOf, sendTargetOf } from './case.ts';
import { type SendId, earlierCopies } from './duplicates.ts';
import { floorSentence } from './floor.data.ts';
import { floodOf, holdBehind, noteLimit } from './flood.ts';
import { accountOf, bindingOf, longestGrant } from './grants.ts';
import { MAX_SHOWN_BYTES, shownText } from './judge.ts';
import { mint } from './minting.ts';
import { oddCharacters } from './odd-characters.ts';
import { readPayload } from './payload.ts';
import type { ApprovalOffer, ApprovalOutcome, LabelStore } from './types.ts';

/** What `actions.offer` keeps: enough to work the offer out again, and no content. */
interface KeptOffer {
  choices: ApprovalOffer['choices'];
  covers: ApprovalOffer['covers'];
  earlier: string[];
  grantId?: string;
  notAfter?: number;
}

export interface ApprovalParts {
  store: () => Store;
  clock: Clock;
  audit: AuditSink;
  labels: () => LabelStore;
  newId: ReturnType<typeof idMaker>;
  /** The folder of the stored files. */
  blobs: string;
}

export const sendIdOf = (a: Action): SendId | null =>
  a.targetKey === undefined || a.textDigest === undefined
    ? null
    : { targetKey: a.targetKey, textDigest: a.textDigest, intentId: a.intentId ?? '', actionId: a.id };

/** The only maker of `approval` cards (rule 12), and of what any surface may offer for an action. */
export class Approvals {
  readonly #o: ApprovalParts;

  constructor(o: ApprovalParts) {
    this.#o = o;
  }

  request(actionId: string | undefined): Promise<ApprovalOutcome> {
    return Promise.try(() => {
      if (actionId === undefined)
        throw new XinuError('invalid_argument', 'only an action that was proposed can be asked for');
      return this.#o.store().tx((t) => this.requestIn(t, actionId));
    });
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
    if (decision.answer === 'block') throw new XinuError('policy_blocked', 'the policy refuses this');
    const send = sendIdOf(a);
    // Those of now, not of the judgement: a copy that did not go leaves the list, and dispatch looks the same way.
    const copies = send === null ? [] : earlierCopies(t, send, this.#o.clock.now());
    const named = new Set(copies.map((c) => c.id));
    // The owner may send by hand what the policy would have allowed.
    let choices = decision.answer === 'allow' ? (['once', 'deny'] as const).slice() : [...decision.choices];
    const size = t.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([a.payloadBlob])?.['size'];
    if (onlyDeny || typeof size !== 'number' || size > MAX_SHOWN_BYTES) choices = ['deny'];
    // A copy that turned up since is a condition of the floor.
    if (named.size > 0) choices = choices.filter((c) => c === 'once' || c === 'deny');
    const granting = choices.includes('always') && a.facts.subject !== null;
    const kept: KeptOffer = {
      ...{ choices, covers: granting ? decision.covers : [], earlier: [...named].sort() },
      ...(granting
        ? { grantId: this.#o.newId('grt'), notAfter: this.#o.clock.now() + longestGrant(this.#where(t, a)) }
        : {}),
    };
    t.prepare('UPDATE actions SET offer = ? WHERE id = ?').run([JSON.stringify(kept), a.id]);
    return offerOf(t, a) ?? { choices: ['deny'], covers: [], earlier: [] };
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

  /** Draws the open card of an action again, after a look at its earlier copies (rule 32). */
  redraw(t: Tx, actionId: string, cardId: string): void {
    const a = readAction(t, actionId);
    const body = this.#body(t, a, this.offer(t, actionId));
    t.updateCard(cardId, { body });
    if (isAsWritten(t, cardId, body)) return;
    t.updateCard(cardId, { body: this.#body(t, a, this.#offer(t, a, true)) });
  }

  #body(t: Tx, a: Action, offer: ApprovalOffer): ApprovalCard {
    const { rules, floor } = a.decision;
    const text = shownText(readPayload(this.#o.blobs, a.payloadBlob));
    const target = JSON.stringify(a.target);
    const asked = askedBy(rules);
    return {
      ...{ actionId: a.id, target: a.target, machine: a.machine, payload: text ?? '' },
      summary: [summaryOf(a), ...oddCharacters(`${text ?? ''}\n${target}`)].join(' '),
      ...(a.account === undefined ? {} : { account: a.account }),
      ...{ digestInput: canonicalJson({ ...actionContent(a) }), expiresAt: a.expiresAt },
      ...{ epoch: a.epoch, policyVersion: a.policyVersion, floor: floor || offer.earlier.length > 0 },
      rule: [asked, ...(text === null ? ['It cannot be shown whole, so it can only be refused.'] : [])].join(
        ' ',
      ),
      ...taintOf(a, this.#o.labels().read(readRun(t, a.runId).threadId)),
      ...disclosureOf(a),
      ...offer,
    };
  }
}

class Redacted extends Error {}

function isAsWritten(t: Tx, cardId: string, body: ApprovalCard): boolean {
  const kept = t.prepare('SELECT body FROM cards WHERE id = ?').get([cardId])?.['body'];
  return kept === JSON.stringify(body);
}

/** The offer that stands, with the grant in full; null when nothing was offered. */
export function offerOf(t: Reader, a: Action): ApprovalOffer | null {
  const text = t.prepare('SELECT offer FROM actions WHERE id = ?').get([a.id])?.['offer'];
  if (typeof text !== 'string') return null;
  const { choices, covers, earlier, grantId, notAfter } = JSON.parse(text) as KeptOffer;
  const { subject } = a.facts;
  return {
    ...{ choices, covers, earlier: earlier.map((id) => copyOf(t, id)) },
    ...(grantId === undefined || notAfter === undefined || subject === null
      ? {}
      : { grant: grantFor(t, a, subject, { grantId, notAfter }) }),
  };
}

function grantFor(
  t: Reader,
  a: Action,
  subject: Subject,
  o: { grantId: string; notAfter: number },
): GrantBody {
  return mint({
    ...{ ...o, tool: a.tool, operation: a.operation, subject, bot: a.bot, space: a.space },
    ...{ binding: accountOf(subject) === null ? 0 : bindingOf(t, subject), epoch: epochOf(t) },
  });
}

/** An action or a hand-off, as a card names it. */
function copyOf(t: Reader, id: string): EarlierCopy {
  const row =
    t
      .prepare(
        'SELECT state, ifnull(confirmed_at, ifnull(dispatched_at, created_at)) AS at FROM actions WHERE id = ?',
      )
      .get([id]) ??
    t.prepare('SELECT state, ifnull(ended_at, at) AS at FROM handoffs WHERE id = ?').get([id]);
  return { id, state: String(row?.['state'] ?? 'unknown'), at: Number(row?.['at'] ?? 0) };
}

const OTHER_RULES: Readonly<Record<string, string>> = {
  'mode.ask': 'Your mode asks before anything has an effect outside.',
  'mode.computer': 'Using an app on a Mac asks unless you granted that app.',
  unattended_cap: 'Nobody was there, so this asks.',
  cli_cap: 'This was asked from a command line, so it asks.',
  'grant.limit': 'A grant fits, but its limit is reached.',
  'tight.untrusted': 'This run has read something from outside that you did not write.',
  'tight.typed': 'This is more text than a bot may write to a site that you did not name.',
  'tight.disclosure': 'This could tell others something private.',
  'tight.control': 'Code could not tell what this control does.',
};

/** The rule that asked, in a sentence and by id: the floor first, then what the labels added, then the mode. */
function askedBy(rules: Action['decision']['rules']): string {
  const first =
    rules.find((r) => r.step === 4) ??
    rules.find((r) => r.step === 7) ??
    rules.find((r) => r.ruleId === 'grant.limit') ??
    rules.find((r) => r.step === 5);
  if (first === undefined) return '';
  const words = first.step === 4 ? floorSentence(first.ruleId) : (OTHER_RULES[first.ruleId] ?? '');
  return `${words} (${first.ruleId})`.trim();
}

function summaryOf(a: Action): string {
  const people = recipientsOf(sendTargetOf(a.target), a.facts.recipients ?? []).map((p) => p.handle);
  if (people.length === 0) return `${a.tool}: ${a.operation}.`;
  const more = people.length > 5 ? ` and ${people.length - 5} more` : '';
  return `${a.tool}: ${a.operation}, to ${people.slice(0, 5).join(', ')}${more}.`;
}

function taintOf(a: Action, seen: ReturnType<LabelStore['read']>): { taintSource?: string } {
  if (!a.labels.untrusted) return {};
  const source = seen.sources.find((s) => s.label === 'untrusted');
  return {
    taintSource:
      source === undefined ? 'Something read earlier in this chat' : `${source.tool} (${source.stepId})`,
  };
}

function disclosureOf(a: Action): { disclosure?: string } {
  const asks = (id: string): boolean => a.decision.rules.some((r) => r.ruleId === id);
  if (asks('tight.typed') && a.facts.typed !== undefined)
    return {
      disclosure: `Use this site for this task: ${a.facts.typed.origin}. The bot may then write a little more to it without asking.`,
    };
  if (!asks('tight.disclosure')) return {};
  const from = a.labels.privateSources.join(', ') || 'something private';
  const to = a.facts.sink?.names ?? a.tool;
  return { disclosure: `What was read from ${from} could go to ${to === '' ? 'the receiver' : to}.` };
}
