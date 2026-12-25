import type {
  CardRecord,
  Json,
  Labels,
  MessageBlock,
  ModelPickerCard,
  PickerOption,
  QuestionCard,
} from '@xinu/proto';
import { DECLINED } from '../engine/again.ts';
import { putNotice } from '../engine/health.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import type { EngineSignals, Run, TakenUp } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { CardAnswer, NoticeAct } from '../gateway/ports.ts';
import type { ContextPolicy, ModelControl, ModelRef } from '../models/types.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import type { Clock } from '../ports.ts';
import { declinedBefore } from '../runtime/declined.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import { type Tx, cardRecord } from '../store/index.ts';
import { type Changes, cardChange } from './changes.ts';
import { threadAt } from './check.ts';
import { ROLE_WORDS, nameOf, sameModel, sameRef, signInNames } from './labels.ts';
import { type Option, forCard, optionsFor } from './options.ts';
import type { Places } from './places.ts';
import { type Resolver, behind } from './resolver.ts';
import { type Resolved, type Role, type Scope, type Selection, type Where, meant } from './types.ts';
import { type Said, isAboutModels, matches, names, read, readWish } from './words.ts';

export const CHANGED = 'model_changed';
const TURNED_DOWN = 'turned this down.';
const INFO = 'model_info';

export interface TalkParts {
  clock: Clock;
  control: () => ModelControl | null;
  changes: Changes;
  places: Places;
  resolver: Resolver;
  policy: () => Pick<PolicyChanges, 'stageFor'>;
  signals: () => Pick<EngineSignals, 'takeUp'>;
}
interface Here {
  threadId: string;
  bot: string;
  space: string;
  /** Missing when it is a card that was answered, and no message. */
  runId?: string;
}
type Wide = 'thread' | 'bot' | 'space' | 'everyone';
/** Why the order was not sent again with the model that the owner tapped. */
const NOT_SENT: Readonly<Record<Extract<TakenUp, { not: string }>['not'], string>> = {
  gone_on: ' Your order was not sent again, because the talk has gone on since.',
  unknown: ' Your order was not sent again, because it is not clear whether a step of it took effect.',
  routine: ' The order was not sent again, because it came from a routine and not from you.',
  not_owners: ' The order was not sent again, because it did not come from you.',
};
/** What a card offers. `wish`: the one that is marked, as the owner has named it. */
interface Offer {
  role: Role;
  scope: Wide;
  options: readonly Option[];
  /** After an order was turned down: a tap does it with that model, so there is one button. */
  tries?: true;
  title?: string;
  wish?: Option;
}
const WHO: Readonly<Record<Wide, string>> = {
  thread: 'This talk',
  bot: 'This bot',
  space: 'This space',
  everyone: 'Everyone',
};
const only = (ref: ModelRef): Selection => ({ refs: [ref], mode: 'fixed' });
const inUse = ({ outcome, why }: Resolved): string => (outcome === 'ok' ? `This talk uses ${why}` : why);

/** The model of a talk, changed in the talk itself: in plain words, on a card, and taken back the same way. */
export class ModelTalk {
  readonly #o: TalkParts;

  constructor(o: TalkParts) {
    this.#o = o;
  }

  /** Answers the owner without a model, when what they said is about the model and nothing else. */
  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const said = read(m.words);
    const control = this.#o.control();
    if (said === null || control === null) return 'pass';
    const { threadId, bot, space, runId } = m;
    const here: Here = { threadId, bot, space, runId };
    const write = (fn: (t: Tx, deviceId: string) => void): HandlerAnswer => ({
      handled: (t) => {
        fn(t, String(t.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id])?.['device_id']));
        return undefined;
      },
    });
    return ctx.read((r): HandlerAnswer => {
      if (said.kind === 'which')
        return write((t) => this.#say(t, here, INFO, inUse(this.#resolve(t, 'talk', here))));
      if (said.kind !== 'change') return this.#aboutTheLast(r, said, here, write);
      const { role, scope, target } = said;
      if (!said.isCommand && this.#mayBeAnswer(r, threadId, said.by === 'word')) return 'pass';
      const { fit, isOne } = this.#fitting(r, control, said, here);
      if (typeof target === 'object' && fit.length === 0) return 'pass';
      const [first] = fit;
      if (first === undefined)
        return write((t) =>
          this.#say(
            t,
            here,
            INFO,
            `There is no other model that this space may use for ${ROLE_WORDS[role]}.`,
          ),
        );
      if (!isOne) return write((t) => void this.pick(t, here, { role, scope, options: fit }));
      // Several sign-ins of the same model: the first that may be used.
      const { provider, model } = first.ref;
      return write((t, deviceId) =>
        this.#choose(t, here, { role, scope, ref: { provider, model } }, deviceId),
      );
    });
  };

  /** The models that are meant, of those that this space may use, and whether it is one alone. */
  #fitting(
    r: Reader,
    control: ModelControl,
    { role, target, by }: Extract<Said, { kind: 'change' }>,
    here: Here,
  ): { options: Option[]; fit: Option[]; isOne: boolean } {
    const options = optionsFor(r, { ...this.#o, control }, role, this.#policy(r, here));
    const now = this.#resolve(r, role, here).chosen[0];
    const found = options.filter(({ ref }) => {
      if (target === 'any') return true;
      if (target === 'other') return now === undefined || !sameModel(ref, now);
      return names({ name: target.name, by }, ref.model);
    });
    const whole =
      typeof target === 'object' ? found.filter((o) => matches(target.name, o.ref.model) === 'whole') : [];
    const fit = whole.length > 0 ? whole : found;
    const [first] = fit;
    const isOne = target !== 'any' && first !== undefined && fit.every((o) => sameModel(o.ref, first.ref));
    return { options, fit, isOne };
  }

  /**
   * Whether this may be the answer to what the bot has asked. A sentence that says the word model is one only when the
   * question speaks of models too: "Anything else?" takes nothing away from the owner.
   */
  #mayBeAnswer(r: Reader, threadId: string, saysModel: boolean): boolean {
    const asked = openQuestions(r, threadId);
    if (!saysModel || asked.length === 0) return asked.length > 0;
    const control = this.#o.control();
    const models =
      control?.profiles().flatMap((p) => control.models(p.profile).map(({ model }) => model)) ?? [];
    return asked.some((text) => isAboutModels(text, models));
  }

  /** A yes, a no or a way back means the last thing that stands in the talk, and only when that is about the model. */
  #aboutTheLast(
    r: Reader,
    said: { kind: 'yes' | 'no' } | { kind: 'undo'; named: boolean },
    here: Here,
    write: (fn: (t: Tx, deviceId: string) => void) => HandlerAnswer,
  ): HandlerAnswer {
    const row = r
      .prepare(
        `SELECT * FROM cards c WHERE thread_id = ?1 AND id = (SELECT max(id) FROM cards WHERE thread_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = ?1 AND m.role = 'bot'
             AND m.created_at > c.created_at)`,
      )
      .get([here.threadId]);
    const card = row === undefined ? null : cardRecord(row);
    if (said.kind === 'undo') {
      const isLast = card?.kind === 'notice' && card.body.code === CHANGED;
      const id = isLast ? this.#o.changes.ofCard(r, card.id) : null;
      const changeId =
        id ??
        (said.named && !this.#mayBeAnswer(r, here.threadId, true) ? this.#lastOf(r, here.threadId) : null);
      if (changeId === null) return 'pass';
      return write((t, deviceId) => {
        if (isLast && card.state === 'open')
          t.updateCard(card.id, { state: 'resolved', resolvedBy: deviceId });
        this.#undo(t, here, changeId, deviceId);
      });
    }
    if (card?.kind !== 'model_picker' || card.state !== 'open' || card.body.change === undefined)
      return 'pass';
    const { change } = card.body;
    return write((t, deviceId) => {
      t.updateCard(card.id, { state: 'resolved', resolvedBy: deviceId });
      if (said.kind === 'yes') this.#confirm(t, here, change, deviceId);
      else this.#say(t, here, INFO, 'Nothing was changed.');
    });
  }
  #lastOf(r: Reader, threadId: string): string | null {
    const row = r
      .prepare(
        "SELECT id FROM model_changes WHERE thread_id = ? AND state = 'applied' ORDER BY id DESC LIMIT 1",
      )
      .get([threadId]);
    return row === undefined ? null : String(row['id']);
  }

  #choose(
    t: Tx,
    here: Here,
    q: { role: Role; scope: Wide; ref: ModelRef; more?: string },
    deviceId: string,
  ): void {
    const { changes } = this.#o;
    const { role, scope, ref, more } = q;
    if (scope === 'everyone') return this.#propose(t, here, role, only(ref));
    if (scope === 'space') return this.#toSign(t, here, role, only(ref));
    const id = scope === 'thread' ? here.threadId : here.bot;
    const { changeId } = changes.set(t, { scope, id, role }, only(ref), {
      deviceId,
      threadId: here.threadId,
    });
    this.#told(t, here, { role, who: WHO[scope], changeId, more });
  }

  /** What a change for everyone would do, on a card that waits for a yes. */
  #propose(t: Tx, here: Here, role: Role, choice: Selection, title?: string): void {
    const { body, id } = this.#asked(t, here, role, choice, title);
    this.#o.changes.shownOn(t, id, this.#put(t, here, body));
  }
  #asked(
    t: Tx,
    here: Here,
    role: Role,
    choice: Selection,
    title?: string,
  ): { body: ModelPickerCard; id: string } {
    // In a talk "for everyone" means each of them, this talk too.
    const preview = this.#o.changes.preview(t, { role, choice, keepPerBot: false }, here.threadId);
    const what = role === 'talk' ? '' : ` for ${ROLE_WORDS[role]}`;
    const body: ModelPickerCard = {
      ...{ role, scope: 'everyone', options: [], actions: ['change_for_everyone'] },
      title: title ?? `Use ${choice.refs[0]?.model ?? ''} for everyone${what}?`,
      ...{ current: this.#resolve(t, role, here).why, change: cardChange(preview) },
    };
    return { body, id: preview.id };
  }

  #confirm(t: Tx, here: Here, { id, digest }: { id: string; digest: string }, deviceId: string): void {
    const { changes } = this.#o;
    const { role, choice } = changes.askedWith(t, id);
    try {
      const { changeId } = changes.apply(t, id, digest, deviceId);
      this.#told(t, here, { role, who: WHO.everyone, changeId });
    } catch (e) {
      // A card is only made for a model, never for none.
      if (!(e instanceof XinuError) || e.code !== 'conflict' || choice === null) throw e;
      this.#propose(t, here, role, choice, 'Something has changed since. This is how it would be now:');
    }
  }

  /** What a space uses is signed, so it waits as a proposal with a card of its own. */
  #toSign(t: Tx, here: Here, role: Role, choice: Selection): void {
    const items = this.#o.places.ofSpaceItems(t, here.space, role, choice);
    if (items.length === 0 || here.runId === undefined)
      return void this.#say(t, here, INFO, `This space uses ${choice.refs[0]?.model ?? ''} already.`);
    const { threadId, runId, bot, space } = here;
    const reason = `You asked for ${choice.refs[0]?.model ?? ''} in ${space}`;
    const pending = this.#o
      .policy()
      .stageFor(t, items, { threadId, runId, bot, by: bot, reason }, labelsOf(t, here));
    // The same wish waits already, on a card of an earlier message.
    const mine = t
      .prepare("SELECT 1 AS n FROM cards WHERE run_id = ? AND kind = 'proposal' LIMIT 1")
      .get([runId]);
    if (mine === undefined) this.#say(t, here, INFO, `This waits for your signature already (${pending}).`);
  }

  #undo(t: Tx, here: Here, changeId: string, deviceId: string): void {
    let left: string[];
    try {
      ({ left } = this.#o.changes.undo(t, changeId, deviceId));
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
      return void this.#say(t, here, INFO, `This cannot be taken back: ${e.message}.`);
    }
    const kept = left.length === 0 ? '' : ` ${left.join(' and ')} keeps what was chosen since.`;
    this.#say(t, here, INFO, `Taken back. ${inUse(this.#resolve(t, 'talk', here))}${kept}`);
  }

  /** What holds from now on, with the way back. */
  #told(
    t: Tx,
    here: Here,
    o: { role: Role; who: string; changeId: string | undefined; more?: string | undefined },
  ): void {
    const { more = '' } = o;
    const found = this.#resolve(t, o.role, here);
    const { chosen, now, why } = found;
    const what = o.role === 'talk' ? '' : ` for ${ROLE_WORDS[o.role]}`;
    const name = chosen[0]?.model ?? 'nothing';
    // It can be chosen while it is out. Then the owner reads at once who answers until it is back.
    const isOut = now !== undefined && !meant(found).some((c) => sameRef(c, now));
    const until = isOut ? ` For now it is ${why}` : '';
    if (o.changeId === undefined)
      return void this.#say(t, here, INFO, `${o.who} uses ${name}${what} already.${until}${more}`);
    const text = `${o.who} uses ${name}${what} from now on.${until}${more}`;
    const cardId = this.#say(t, here, CHANGED, text, true);
    this.#o.changes.shownOn(t, o.changeId, cardId);
  }
  #say(t: Tx, here: Here, code: string, text: string, isUndoable = false): string {
    const { threadId, runId } = here;
    const id = putNotice(t, {
      ...{ code, text, threadId, actions: isUndoable ? ['undo'] : ['ack'] },
      ...(runId === undefined ? {} : { runId }),
    });
    if (id === null) throw new XinuError('not_found', 'the talk is gone');
    return id;
  }
  #put(t: Tx, { threadId, runId }: Here, body: ModelPickerCard): string {
    return t.putCard({
      ...{ kind: 'model_picker', threadId, createdBy: 'engine', labels: NO_LABELS, body },
      ...(runId === undefined ? {} : { runId }),
    });
  }

  /** A card with the models to choose from. */
  pick(t: Tx, here: Here, q: Offer): string {
    return this.#put(t, here, this.#offered(t, here, q));
  }
  #offered(r: Reader, here: Here, q: Offer): ModelPickerCard {
    const { role, scope, options, wish } = q;
    const what = role === 'talk' ? '' : ` for ${ROLE_WORDS[role]}`;
    const title =
      q.title ??
      `Which model should ${scope === 'everyone' ? 'everyone' : WHO[scope].toLowerCase()} use${what}?`;
    const actions: ModelPickerCard['actions'] =
      scope === 'everyone'
        ? ['change_for_everyone']
        : q.tries === true
          ? TRIES
          : ['set', 'change_for_everyone'];
    const current = this.#resolve(r, role, here).why;
    return {
      ...{ role, scope, title, current, options: forCard(options), actions },
      ...(wish === undefined ? {} : { wish: wish.ref }),
    };
  }

  /**
   * The card for a wish that has reached the bot, which can change no model: what is meant is marked on it, and nothing
   * holds before the owner has tapped. `marked`: none when the wish fits several models or none.
   */
  wished(r: Reader, here: Here, wish: string): { body: ModelPickerCard; marked?: string; isKnown: boolean } {
    const control = this.#o.control();
    if (control === null) throw new XinuError('unsupported', 'the models are switched off');
    const said = readWish(wish);
    if (said === null)
      throw new XinuError('invalid_argument', 'say the wish as `use <model> for everyone`', {
        field: 'wish',
      });
    const { role, scope, target } = said;
    const { options, fit, isOne } = this.#fitting(r, control, said, here);
    if (options.length === 0 || (target === 'other' && fit.length === 0))
      throw new XinuError(
        'not_found',
        `there is no other model that this space may use for ${ROLE_WORDS[role]}`,
      );
    const meantOne = isOne ? (fit.find((o) => o.not === undefined) ?? fit[0]) : undefined;
    const shown = isOne || fit.length === 0 ? options : fit;
    const offer = { role, scope, options: shown, ...(meantOne === undefined ? {} : { wish: meantOne }) };
    return {
      ...{ body: this.#offered(r, here, offer), isKnown: fit.length > 0 },
      ...(meantOne === undefined ? {} : { marked: meantOne.label }),
    };
  }

  /**
   * For writing to other people no weaker model takes over by itself. When the one that was chosen cannot be used, this
   * asks the owner, and what they choose holds for this talk (R-148). With nobody to choose it says so. It returns the
   * card of either.
   */
  askForWriting(t: Tx, here: Here): string {
    const control = this.#o.control();
    if (control === null) throw new XinuError('conflict', 'the models are switched off');
    const { why, chain } = this.#resolve(t, 'write_out', here);
    const policy = this.#policy(t, here);
    const options = optionsFor(t, { ...this.#o, control }, 'write_out', policy);
    const all = [...chain, ...options.map((o) => o.ref)];
    // Another key of the limit that is reached would go around it, also when the owner picks it.
    const usable = options.filter(
      (o) => o.not === undefined && behind(control, all, o.ref, policy) === undefined,
    );
    if (usable.length === 0) return this.#say(t, here, INFO, `${why} No other model may write it now.`);
    const title = `${why} Which model may write this instead?`;
    return this.pick(t, here, { role: 'write_out', scope: 'thread', options: usable, title });
  }

  /** One line that names who turned the order down, with the others that may be asked now (R-547). A helper's goes up. */
  turnedDown(t: Tx, run: Run, by: readonly ModelRef[]): void {
    const control = this.#o.control();
    if (run.parentId !== undefined || control === null) return;
    const here: Here = { threadId: run.threadId, bot: run.bot, space: run.space, runId: run.id };
    const policy = this.#policy(t, here);
    const all = [...declinedBefore(t, run), ...by];
    const options = optionsFor(t, { ...this.#o, control }, 'talk', policy).filter(
      (o) => o.not === undefined && !all.some((d) => sameModel(d, o.ref)),
    );
    const names = signInNames(t);
    const said = `${by.map((r) => nameOf(r, names)).join(' and ')} ${TURNED_DOWN}`;
    // A crash between this line and the end of the run comes here once more.
    const isSaid = t
      .prepare(
        "SELECT 1 AS n FROM cards WHERE run_id = ? AND instr(ifnull(body ->> '$.title', body ->> '$.text'), ?) > 0 LIMIT 1",
      )
      .get([run.id, TURNED_DOWN]);
    if (isSaid !== undefined) return;
    if (options.length === 0) this.#say(t, here, INFO, `${said} No other model may be used here now.`);
    else
      this.pick(t, here, {
        ...{ role: 'talk', scope: 'thread', options, title: `${said} Try with:` },
        tries: true,
      });
  }

  /** `{ action: 'set', ref }`, or `{ action: 'change_for_everyone', ref? }`: the yes when the card shows the change. */
  onCard: CardAnswer = (t, card, answer, c) => {
    if (card.kind !== 'model_picker')
      throw new XinuError('invalid_argument', 'the answer does not fit the card');
    const { action, ref } = answerIn(card.body, answer);
    const { role, scope, change } = card.body;
    const here = hereOf(t, card);
    if (action === 'change_for_everyone') {
      if (change !== undefined && ref === undefined) {
        this.#confirm(t, here, change, c.deviceId);
        return 'final';
      }
      if (ref === undefined) throw new XinuError('invalid_argument', 'say which model', { field: 'ref' });
      const { body, id } = this.#asked(t, here, role, only(ref));
      t.updateCard(card.id, { body });
      this.#o.changes.shownOn(t, id, card.id);
      return 'stays';
    }
    if (ref === undefined || !isWide(scope))
      throw new XinuError('invalid_argument', 'say which model', { field: 'ref' });
    const order = isTry(t, card) ? this.#o.signals().takeUp(t, card.runId) : null;
    const more = order !== null && 'not' in order ? NOT_SENT[order.not] : '';
    this.#choose(t, here, { role, scope, ref, more }, c.deviceId);
    return 'final';
  };
  /** The button of the notice that told of a change. */
  onUndo: NoticeAct = (t, card, _, c) => {
    const id = this.#o.changes.ofCard(t, card.id);
    if (id === null) throw new XinuError('conflict', 'this change is too old to be taken back');
    this.#undo(t, hereOf(t, card), id, c.deviceId);
  };

  #resolve(r: Reader, role: Role, { threadId, bot, space }: Here) {
    const where: Where = { threadId, bot, space };
    return this.#o.resolver.resolve(r, role, where, { policy: this.#policy(r, { threadId, bot, space }) });
  }
  /** What is in this talk decides which models may see it. */
  #policy(r: Reader, here: Here): ContextPolicy {
    return contextPolicy(labelsOf(r, here), here.space);
  }
}

/** Followed by nothing but marks or a space, so that the address of a page is no question. */
const ASKS = /[?？؟](?=[\s"'”’»)\]*_~`]|$)/;
/** What the bot has asked here that is not answered yet: on a card, or in the last thing that it said. */
function openQuestions(r: Reader, threadId: string): string[] {
  const onCards = r
    .prepare("SELECT body FROM cards WHERE thread_id = ? AND kind = 'question' AND state = 'open'")
    .all([threadId])
    .map(({ body }) => {
      const { prompt, options = [] } = JSON.parse(String(body)) as QuestionCard;
      return [prompt, ...options].join('\n');
    });
  const last = r
    .prepare("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY id DESC LIMIT 1")
    .get([threadId]);
  const blocks = last === undefined ? [] : (JSON.parse(String(last['blocks'])) as MessageBlock[]);
  const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
  return texts.some((x) => ASKS.test(x)) ? [...onCards, texts.join('\n')] : onCards;
}

const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
/** The labels that a talk has by now. */
export function labelsOf(r: Reader, { threadId }: Pick<Here, 'threadId'>): Labels {
  const row = r.prepare('SELECT labels FROM threads WHERE id = ?').get([threadId]);
  return row === undefined ? NO_LABELS : (JSON.parse(String(row['labels'])) as Labels);
}
function hereOf(t: Tx, card: CardRecord): Here {
  const thread = threadAt(t, card.threadId);
  if (thread === null) throw new XinuError('not_found', 'the talk is gone');
  return { threadId: card.threadId, ...thread, ...(card.runId === undefined ? {} : { runId: card.runId }) };
}
const TRIES: ModelPickerCard['actions'] = ['set'];
/** The card under an order that was turned down. No other has this one button alone. */
const isTry = (r: Reader, card: CardRecord): card is CardRecord & { runId: string } =>
  card.kind === 'model_picker' &&
  card.body.actions.length === TRIES.length &&
  card.runId !== undefined &&
  findRun(r, card.runId)?.stateReason === DECLINED;
const isWide = (scope: Scope | 'automation'): scope is Wide => scope !== 'message' && scope !== 'automation';

/** One of the actions of the card, with one of its models. */
function answerIn(
  body: ModelPickerCard,
  answer: Json,
): { action: ModelPickerCard['actions'][number]; ref?: ModelRef } {
  const said = (typeof answer === 'object' && !Array.isArray(answer) ? answer : null) ?? {};
  const action = body.actions.find((a) => a === said['action']);
  const ref = said['ref'] as PickerOption['ref'] | undefined;
  const option = body.options.find((o) => ref !== undefined && ref !== null && sameRef(o.ref, ref));
  if (action === undefined || (ref !== undefined && option === undefined))
    throw new XinuError('invalid_argument', 'the answer does not fit the card');
  return { action, ...(option === undefined ? {} : { ref: option.ref }) };
}
