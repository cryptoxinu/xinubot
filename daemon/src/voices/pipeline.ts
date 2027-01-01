import { isDeepStrictEqual } from 'node:util';
import type { Json, JsonObject, Labels, SendTarget, SignedAttachment } from '@xinu/proto';
import type { Roster } from '../bots/roster.ts';
import type { SpaceContext } from '../bots/space-context.ts';
import { SPACE_NAMES } from '../bots/names.ts';
import { sourceRef } from '../connections/registry.ts';
import { isLooked } from '../connectors/x/looked.ts';
import { intentIn } from '../engine/intent.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { ModelChoice } from '../model-control/module.ts';
import { heldFor } from '../outbound/words.ts';
import { toldTo } from '../policy/disclosure.ts';
import { repliedToRule } from '../policy/registries.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { requireDeskDraft, saveDeskDraft } from '../trackers/desk-drafts.ts';
import { isAmong, namesHandle } from './addresses.ts';
import { answeringOf, saidForAnswers, stillAnswering } from './answering.ts';
import { accountOf } from './editing.ts';
import { filesHere } from './chat-files.ts';
import { byHandOf } from './card.ts';
import { claimsOf, givenBy } from './claims.ts';
import { type Composed, type ComposeParts, NotWritten, compose } from './compose.ts';
import { type StoredDrafts, claimed, flagged, replyIntent } from './drafts.ts';
import { ownOf } from './exemplars.ts';
import { askForFigure } from './figures.ts';
import { samplesIn } from './from-samples.ts';
import { lintVersion } from './lint.ts';
import { allWritten } from './ours.ts';
import { type Chosen, type Placed, type Placing, areSame, chosenFor, roomOf, withPeople } from './placing.ts';
import {
  type TargetBuilder,
  type ThreadSource,
  type Waiting,
  isBuilt,
  targetBuilder,
  threadSource,
} from './ports.ts';
import { isOwners, lastEvent, mayBeReplaced } from './owner-acts.ts';
import { ownerWords, peopleOf, toldToWrite } from './relations.ts';
import { aboutStyle } from './remarks.ts';
import { isSeenFirst, repliesTo } from './reply-to.ts';
import { readAgain } from './thread-flags.ts';
import type { Account, Attachment, Draft, DraftContext, Excerpt, Recipient, ThreadRef } from './types.ts';
import { Ambiguous, type Named, withChosen } from './who.ts';
import {
  type WhoAsks,
  askNoMore,
  askOwner,
  askedSince,
  asksWhoIn,
  isTakenOver,
  talkWith,
  isTypedThere,
  readWithAnswer,
} from './who-asks.ts';
import { without } from './without.ts';

const THREAD_TOKENS = 1_500;
const MOST_OWN_LAST = 2;

export interface DraftArgs {
  channel: string;
  account?: string;
  recipients: { entity?: string; handle?: string; kind?: Named['kind'] }[];
  brief: string;
  points?: string[];
  verbatim?: string[];
  subject?: string;
  thread?: ThreadRef;
  attachments?: (Attachment & { description?: string })[];
  replaces?: { draftId: string; rev: number };
  intent?: 'review' | 'send_if_allowed';
  desk?: string;
}
/** The run that asks. */
export interface Asker {
  runId: string;
  stepId: string;
  threadId: string;
  bot: string;
  space: string;
  signal: AbortSignal;
  /** Addresses that the owner has chosen on a card of this run. No argument of a bot can say it. */
  tapped?: readonly string[];
}
export interface Made {
  draft: Draft;
  text: string;
  labels: Labels;
}
/** Nobody has built the way there, or no account of it is connected. */
export class NoWay extends Error {
  readonly row: 'channel' | 'account' | 'thread';
  constructor(row: 'channel' | 'account' | 'thread') {
    super(row);
    this.row = row;
  }
}

export interface PipelineParts extends ComposeParts {
  drafts: StoredDrafts;
  placing: Placing;
  roster: () => Roster;
  contextOf: (runId: string) => SpaceContext;
  labels: (threadId: string) => Labels;
  choice: () => ModelChoice | null;
  pointsToAddress: (by: Asker) => Promise<boolean>;
  /** Where the messages that were read in this chat want their answers, when that is not who wrote them. */
  answersSeen: (threadId: string) => Promise<ReadonlySet<string>>;
}

/** Makes a draft of what a bot wants said (rules 1 to 12). Nothing here can send it. */
export class Pipeline {
  readonly #p: PipelineParts;
  constructor(p: PipelineParts) {
    this.#p = p;
  }

  /** Of a person with several addresses it takes the one with which there is a talk, where that is one. */
  async draft(given: DraftArgs, by: Asker): Promise<Made> {
    for (let args = given; ;) {
      try {
        return await this.#draft(args, by);
      } catch (e) {
        if (!(e instanceof Ambiguous) || !e.isOnePerson) throw e;
        const account = await this.#account(args, by);
        const handles = e.options.map((x) => x.handle);
        const [one, ...more] = (await targetBuilder(account.kind)?.known?.(account, handles)) ?? [];
        if (one === undefined || more.length > 0) throw e;
        args = { ...args, recipients: withChosen(args.recipients, e.of, one) };
      }
    }
  }
  async #draft(given: DraftArgs, by: Asker): Promise<Made> {
    const { store, drafts, placing } = this.#p;
    const done = store().readTx((r) => {
      const d = drafts.ofStep(r, by.stepId);
      if (d === null && given.desk !== undefined) requireDeskDraft(r, by, given, this.#p.clock.now());
      return d === null ? null : this.#made(r, d);
    });
    if (done !== null) return done;

    const home = store().readTx((r) => answeringOf(r, by.runId));
    // The people and the text must come from the very same reading, even if another mail arrives meanwhile.
    const answering = home === null ? null : (await this.#readThere(home, by.runId, true, by)).excerpt;
    const { a, reply } =
      answering === null
        ? await this.#whereItBelongs(given, by)
        : { a: this.#anAnswer(given, answering), reply: undefined };
    const account = await this.#account(a, by);
    const builder = targetBuilder(account.kind);
    if (builder === null) throw new NoWay('channel');
    const { thread } = a;
    const source = threadSource(account.kind);
    if (thread !== undefined && source === null) throw new NoWay('thread');
    const excerpt =
      answering ??
      (thread === undefined ? null : ((await source?.excerpt(thread, THREAD_TOKENS, by)) ?? null));
    const conversation = excerpt?.conversation ?? null;
    const place = store().readTx((r) => {
      const old = a.replaces === undefined ? null : this.#replaced(r, a.replaces, by);
      const at = {
        ...{ space: by.space, bot: by.bot, channel: builder.channel, account },
        ...{ thread: excerpt?.people, tapped: by.tapped ?? [] },
      };
      const to = a.recipients.map((x): Named => ({ ...x, kind: x.kind ?? 'to' }));
      const chosen = (old === null ? null : chosenFor(old)) ?? chosenBefore(r, account.id, conversation);
      // They said something since they saw it, and this is the answer.
      const words = old === null ? '' : ownerWords(r, by.runId, old.editedAt).trim();
      return {
        ...{ old, files: this.#filesHere(r, a, by) },
        isAskedAgain: words !== '',
        remark: aboutStyle(words),
        ...placing.find(r, at, to, by.runId, chosen),
      };
    });
    // R-601, R-709: show the other address on the draft. Only the owner's Send can use it, even in a new mail.
    const elsewhere = reply ?? (thread === undefined ? [] : ((await builder.answersTo?.(thread)) ?? []));
    const seen = await this.#p.answersSeen(by.threadId);
    const answersTo = [...elsewhere];
    for (const { handle, entity } of place.recipients)
      if (entity === undefined && isAmong(seen, handle) && !isAmong(answersTo, handle))
        answersTo.push(handle);
    // A Slack name or user id can mean a channel or a DM. Resolve it once, before reading prior messages.
    const post =
      builder.channel === 'slack'
        ? await builder.build(account, place.recipients, undefined, thread, place.files)
        : null;
    const handles = readersOf(post, place.recipients);
    const ownLast =
      excerpt?.unprovedSender === true ? [] : ((await source?.ownLast(account, handles, thread)) ?? []);
    const waiting = await this.#waiting(source, account, handles, thread);
    const recipients = await withNames(builder, account, place.recipients);
    const isNamedThere = recipients.some((p, n) => p.name !== place.recipients[n]?.name);
    const labels = around(
      unionLabels(this.#p.labels(by.threadId), { ...NONE, spaces: [by.space] }),
      excerpt,
      ownLabels(source, account, handles, ownLast, isNamedThere),
    );

    const ask = {
      ...{ brief: a.brief, points: a.points ?? [], verbatim: a.verbatim ?? [] },
      ...(a.subject === undefined ? {} : { subject: a.subject }),
    };
    let exact: string | undefined;
    if (
      builder.resolved !== undefined &&
      a.intent === 'send_if_allowed' &&
      place.old === null &&
      place.same === null &&
      place.files.length === 0 &&
      !store().readTx(
        (r) =>
          isSeenFirst(r, by.threadId) || isTakenOver(r, account.id, place.recipients, this.#p.clock.now()),
      )
    ) {
      const early = await builder.build(account, place.recipients, a.subject, thread, place.files);
      exact = await builder.resolved(early, by, ask.brief, ask.verbatim);
      if (exact !== undefined) ask.verbatim = [exact];
    }
    const written = await this.#written(
      compose(
        this.#p,
        {
          ...{ ...by, key: by.stepId, channel: builder.channel, ask, excerpt, labels },
          ...(exact === undefined ? {} : { exact }),
          ...(answering === null ? {} : { ownerTerms: store().readTx((r) => saidForAnswers(r, by.runId)) }),
          ...{
            recipients,
            resolved: place.resolved,
            ownLast: ownLast.slice(0, MOST_OWN_LAST),
            ...{ isAskedAgain: place.isAskedAgain, remark: place.remark },
          },
        },
        by.signal,
      ),
      by,
    );
    const subject = excerpt === null ? (a.subject ?? written.subject) : excerpt.subject;
    const target = post ?? (await builder.build(account, place.recipients, subject, thread, place.files));
    if (home !== null) {
      const current = await this.#readThere(home, by.runId, true, by);
      if (target.channel === 'slack' && target.audienceDigest !== current.excerpt.audienceDigest)
        throw new XinuError('conflict', 'The readers changed. Leave this to the next run.');
    }
    const block = (await builder.signature?.(account)) ?? null;
    const wrote = excerpt === null ? [] : ((await repliedToRule(account.kind)?.(target)) ?? []);
    return store().tx((t) =>
      this.#store(t, {
        ...{
          a,
          by,
          account,
          excerpt,
          place: { ...place, recipients },
          written,
          target,
          ask,
          wrote,
          answersTo,
          asked: asksWhoIn(excerpt, waiting, thread),
        },
        ...{ channel: builder.channel, subject, block },
      }),
    );
  }

  /**
   * In a chat that was opened to answer one conversation, a draft to somebody in it is an answer there, also when the bot
   * names no thread. One to anybody else, or to another place, is a draft as any other, and there each waits for the owner
   * (rule 38). An address that only a mail there gives stands on the draft where the owner has pointed to it.
   */
  async #whereItBelongs(a: DraftArgs, by: Asker): Promise<{ a: DraftArgs; reply?: string[] }> {
    const home = this.#p.store().readTx((r) => repliesTo(r, by.threadId));
    if (home === null) return { a };
    const { thread } = a;
    const isPlain = thread === undefined && a.account === undefined && a.channel === home.channel;
    const account = await this.#account(isPlain ? { ...a, account: home.account } : a, by);
    const source = threadSource(account.kind);
    const isNear = a.channel === home.channel && account.id === home.account && source !== null;
    const there = isNear ? await source.excerpt(home, THREAD_TOKENS) : null;
    const isSame =
      there !== null &&
      (thread === undefined ||
        isDeepStrictEqual({ ...thread }, { ...home }) ||
        (await source?.excerpt(thread, THREAD_TOKENS))?.conversation === there.conversation);
    const inside = isSame ? (there.people ?? []) : [];
    // The reply address of this conversation may be put on its card. It is not a participant.
    const reply = isSame ? [...((await targetBuilder(account.kind)?.answersTo?.(thread ?? home)) ?? [])] : [];
    const { recipients, others } = this.#p.store().readTx((r) => {
      const old = a.replaces === undefined ? null : this.#replaced(r, a.replaces, by);
      const at = { space: by.space, bot: by.bot, channel: a.channel, account, tapped: by.tapped ?? [] };
      const to = a.recipients.map((x): Named => ({ ...x, kind: x.kind ?? 'to' }));
      const { recipients } = this.#p.placing.find(r, { ...at, thread: inside }, to, by.runId, null);
      // Whoever stands on the card by now was in the conversation, or the owner has named or put them there. That says
      // nothing of them in another place.
      const stays =
        old?.accountId === account.id &&
        (thread === undefined || isDeepStrictEqual({ ...thread }, { ...old.context.thread }));
      const before = stays ? old.context.recipients.map((p) => p.handle) : [];
      if (isSame && stays)
        for (const handle of old.context.answersTo ?? [])
          if (isAmong(before, handle) && !isAmong(reply, handle)) reply.push(handle);
      const known = [...inside, ...reply, ...before, ...at.tapped];
      const said = ownerWords(r, by.runId);
      const people = peopleOf(r, by.space);
      const isNamed = (p: Recipient): boolean =>
        namesHandle(said, p.handle) ||
        toldToWrite(
          said,
          people.filter((x) => x.id === p.entity),
          p.handle,
        ).length > 0;
      return { recipients, others: recipients.filter((p) => !isAmong(known, p.handle) && !isNamed(p)) };
    });
    // A body address is never a participant. Only a single proposed reply in this conversation can
    // use it, and only on the draft the owner reviews. A direction from the mail itself changes nothing.
    const [other] = others;
    if (isSame && a.channel === 'mail' && recipients.length === 1 && other?.kind === 'to') {
      const incoming = there.incoming ?? there.unanswered;
      const named = incoming.find((m) => m.id === home['messageId']) ?? incoming.at(-1);
      const sender = named?.from?.[0];
      if (
        sender !== undefined &&
        isAmong(inside, sender) &&
        incoming.some((m) => namesHandle(m.text, other.handle))
      ) {
        const pointed = await this.#p.pointsToAddress(by);
        const answer = { ...a, thread: thread ?? home };
        if (pointed) return { a: answer, reply: [...reply, other.handle] };
        return { a: { ...answer, recipients: [{ handle: sender }] }, reply };
      }
    }
    const isAnswer = isSame && recipients.some((p) => isAmong(inside, p.handle) || isAmong(reply, p.handle));
    if (!isAnswer) return { a };
    return { a: thread === undefined ? { ...a, thread: home } : a, reply };
  }

  /**
   * Work that answers one conversation on the owner's standing word answers there and nowhere else (R-731): the newest
   * message of somebody else, to exactly the people in it. Whatever the call says of where and to whom counts for nothing,
   * so no text from outside turns an answer into a message to others.
   */
  #anAnswer(a: DraftArgs, { answer, newest }: Excerpt): DraftArgs {
    if (answer === undefined || answer.people.length === 0 || newest.own)
      throw new XinuError(
        'conflict',
        'the newest message there is already one of the owner, so there is nothing to answer. End this work without a word',
        { reason: 'nothing_to_answer' },
      );
    const { brief, points, verbatim, replaces } = a;
    return {
      ...{ channel: answer.ref.channel, thread: answer.ref, recipients: answer.people, brief },
      ...(points === undefined ? {} : { points }),
      ...(verbatim === undefined ? {} : { verbatim }),
      ...(replaces === undefined ? {} : { replaces }),
      intent: 'send_if_allowed',
    };
  }

  /** The conversation that this chat was opened for. No other can be named, so a ref from outside reads nothing. */
  async conversation(by: Pick<Asker, 'runId' | 'threadId'>): Promise<{ ref: ThreadRef; excerpt: Excerpt }> {
    const home = this.#p.store().readTx((r) => answeringOf(r, by.runId));
    const ref = home ?? this.#p.store().readTx((r) => repliesTo(r, by.threadId));
    if (ref === null) throw new XinuError('not_found', 'this chat was not opened to answer a conversation');
    return this.#readThere(ref, by.runId, home !== null);
  }
  async #readThere(
    ref: ThreadRef,
    runId: string,
    forAnswer: boolean,
    by?: Pick<Asker, 'runId' | 'stepId'>,
  ): Promise<{ ref: ThreadRef; excerpt: Excerpt }> {
    const account = this.#p
      .contextOf(runId)
      .accounts()
      .find((x) => x.id === ref.account);
    if (account === undefined) throw new NoWay('account');
    const source = threadSource(account.kind);
    if (source === null) throw new NoWay('thread');
    const excerpt = await source.excerpt(ref, THREAD_TOKENS, by, forAnswer);
    if (forAnswer && !this.#p.store().readTx((r) => stillAnswering(r, runId, excerpt)))
      throw new XinuError(
        'conflict',
        'The conversation changed. End this run without writing. The next run will read it afresh.',
      );
    return { ref, excerpt };
  }

  /**
   * The one account of the channel, or the one that is named. A thread is answered from where it came in, and a draft that
   * is written again stays where it was. Of several the channel picks one, by whom the owner writes to from where.
   */
  async #account(a: DraftArgs, by: Asker): Promise<Account> {
    const { replaces } = a;
    const before =
      replaces === undefined
        ? undefined
        : this.#p.store().readTx((r) => this.#replaced(r, replaces, by).accountId);
    const wanted = a.thread?.account ?? a.account;
    if (a.thread !== undefined && a.account !== undefined && a.account !== a.thread.account)
      throw new XinuError('invalid_argument', 'a reply goes out from the account that got the message');
    const all = this.#p.contextOf(by.runId).accounts();
    const able = all.filter((x) => targetBuilder(x.kind)?.channel === a.channel);
    const plain = (s: string): string => s.trim().toLowerCase();
    const there = able.filter((x) => x.id === before);
    const free = there.length > 0 ? there : able;
    const named =
      wanted === undefined ? free : able.filter((x) => x.id === wanted || plain(x.label) === plain(wanted));
    const [one, ...more] = named;
    if (one === undefined) {
      if (wanted !== undefined && able.length > 0)
        throw new XinuError('not_found', 'there is no such account for this here', {
          accounts: able.map((x) => x.label),
        });
      throw new NoWay(isBuilt(a.channel) ? 'account' : 'channel');
    }
    const several = named.map(({ id, kind, label }): Account => ({ id, kind, label }));
    if (more.length === 0) return { id: one.id, kind: one.kind, label: one.label };
    // Two that the owner calls the same are for the bot to tell apart.
    const chosen = wanted === undefined ? await this.#choose(several, a, by) : undefined;
    if (chosen !== undefined) return chosen;
    throw new XinuError('ambiguous_target', 'more than one account can send this; name one', {
      accounts: several.map(({ id, label }) => ({ id, label })),
    });
  }
  async #choose(accounts: Account[], a: DraftArgs, by: Asker): Promise<Account | undefined> {
    const [first] = accounts;
    if (first === undefined || accounts.some((x) => x.kind !== first.kind)) return undefined;
    const builder = targetBuilder(first.kind);
    if (builder?.choose === undefined) return undefined;
    const { channel } = builder;
    const to = a.recipients.map((x): Named => ({ ...x, kind: x.kind ?? 'to' }));
    const { recipients } = this.#p
      .store()
      .readTx((r) =>
        this.#p.placing.find(
          r,
          { space: by.space, bot: by.bot, channel, account: first, tapped: by.tapped ?? [] },
          to,
          by.runId,
          null,
        ),
      );
    const id = await builder.choose(
      accounts,
      recipients.map((x) => x.handle),
    );
    return accounts.find((x) => x.id === id);
  }
  #replaced(r: Reader, q: { draftId: string; rev: number }, by: Asker): Draft {
    const d = this.#p.drafts.read(r, q.draftId);
    if (d.space !== by.space || d.threadId !== by.threadId)
      throw new XinuError('not_found', 'there is no such draft in this chat');
    this.#p.drafts.mustBeAt(r, d, q.rev);
    if (!mayBeReplaced(r, d, by.runId))
      throw new XinuError(
        'policy_blocked',
        'the owner has had a hand in this draft on its card, and has not asked for another text since. Leave it as it is',
        { reason: 'owners' },
      );
    return d;
  }
  /** The files of this chat that go along. Of a picture for X the owner's description and who made it are signed too. */
  #filesHere(r: Reader, a: DraftArgs, by: Asker): SignedAttachment[] {
    const asked = a.attachments ?? [];
    const files = filesHere(r, asked, by);
    if (a.channel !== 'x') return files;
    return files.map((file, n) => {
      const description = asked[n]?.description?.trim();
      if (!description || description.length > 1000)
        throw new XinuError('invalid_argument', 'give each X picture a short description');
      const kept = r.prepare('SELECT origin FROM blobs WHERE sha256 = ?').get([file.sha256]);
      return { ...file, xPicture: { description, madeWithAi: kept?.['origin'] === 'agent' } };
    });
  }

  /**
   * What the people of a draft have written that nobody has answered for the owner. Null: it could not be read, or this
   * channel cannot say it of a message that answers nothing.
   */
  async #waiting(
    source: ThreadSource | null,
    account: Account,
    to: string[],
    thread: ThreadRef | undefined,
  ): Promise<Waiting[] | null> {
    if (source?.waiting === undefined) return thread === undefined ? null : [];
    try {
      return await source.waiting(account, to, thread);
    } catch (e) {
      this.#p.log().error('voices.waiting', e, { account: account.id });
      return null;
    }
  }

  /** With no model that may write it, the owner is asked which may, and the bot is told (R-148). */
  async #written(work: Promise<Composed>, by: Asker): Promise<Composed> {
    try {
      return await work;
    } catch (e) {
      const choice = this.#p.choice();
      const isTheirs =
        e instanceof NotWritten && !['timeout', 'tool_failed', 'context_too_long'].includes(e.code);
      if (!isTheirs || choice === null || by.signal.aborted) throw e;
      const { runId, threadId, bot, space } = by;
      const cardId = this.#p.store().tx((t) => choice.askForWriting(t, { runId, threadId, bot, space }));
      throw new XinuError(e.code, `${e.message}. The owner sees a card about it`, { cardId });
    }
  }

  #store(
    t: Tx,
    q: {
      a: DraftArgs;
      by: Asker;
      account: Account;
      channel: string;
      excerpt: Excerpt | null;
      place: Placed & { old: Draft | null };
      written: Composed;
      target: SendTarget;
      ask: DraftContext['ask'];
      wrote: string[];
      answersTo: string[];
      asked: WhoAsks;
      subject: string | undefined;
      block: string | null;
    },
  ): Made {
    const { a, by, account, excerpt, place, written: w } = q;
    const { labels } = w;
    const { drafts, styles, book } = this.#p;
    const target = q.target as unknown as Json;
    // An answer that stays in the room where it was asked goes to nobody whom a text has named.
    const staysThere = excerpt !== null && roomOf(target) === excerpt.conversation;
    const outside = labels.untrusted && !staysThere ? this.#fromOutside(t, place, q.wrote, by) : [];
    const talk = {
      recipients: place.recipients,
      ...(excerpt?.shown === undefined ? {} : { shown: excerpt.shown }),
    };
    const isTaken = isTakenOver(t, account.id, talkWith(talk, a.thread), this.#p.clock.now());
    const isAfterOwn =
      excerpt?.newest.own === true && !(a.thread !== undefined && isTypedThere(t, a.thread, excerpt.newest));
    const isSeen =
      excerpt?.unprovedSender === true || isSeenFirst(t, by.threadId) || place.old?.context.seeFirst === true;
    const base: DraftContext = {
      ...{ recipients: place.recipients, accountName: account.label, flags: [], notes: [] },
      ...(excerpt?.unprovedSender === true
        ? {
            notSent:
              'I could not check who sent this message. Please check the sender before you send this reply.',
          }
        : {}),
      ...byHandOf(account.kind, q.channel),
      ...(a.thread === undefined ? {} : { thread: a.thread }),
      ...(excerpt === null ? {} : { conversation: excerpt.conversation }),
      ...(excerpt?.shown === undefined ? {} : { shown: excerpt.shown }),
      ...(q.subject === undefined ? {} : { subject: q.subject }),
      ...(place.same === null ? {} : { samePerson: place.same }),
      ...(q.block === null ? {} : { signature: q.block }),
      ...(q.answersTo.length === 0 ? {} : { answersTo: q.answersTo }),
      ...(outside.length === 0 ? {} : { outside }),
      ...{ wrote: q.wrote, missing: w.missing, accepted: ownOf(w.voice).length, modelText: w.text },
      ...{ untouched: true, ask: q.ask, writtenFor: place.recipients.map((r) => r.handle) },
      ...samplesIn(w, place.old),
      ...q.asked,
      ...(isTaken ? { takenOver: true as const } : {}),
      ...(a.intent === 'send_if_allowed' ? heldFor({ ...q.asked, takenOver: isTaken }) : {}),
      ...(isSeen
        ? { seeFirst: true as const }
        : a.intent === 'send_if_allowed'
          ? { toGo: { since: this.#p.clock.now() } }
          : {}),
      ...(isAfterOwn ? { afterOwn: true as const } : {}),
    };
    const seen = {
      ...base,
      ...(a.intent === 'send_if_allowed' ? {} : { shownAtEvent: lastEvent(t) }),
    };
    const people = withPeople(t, account.id, seen, target, place.resolved);
    const { claims, context, needs } = this.#marked(t, people, w, by);
    const made = (d: Draft): Made => {
      askOwner(t, this.#p, d);
      const [what] = needs;
      if (what === undefined || !context.flags.includes('claim_open')) return this.#made(t, d);
      return this.#made(t, askForFigure(t, this.#p, { d, labels, what }));
    };
    const said = {
      ...{ target, language: w.language, claims, lint: w.lint, voice: w.voice.slug },
      ...{ voiceVersion: w.voice.version, voiceReason: reasonOf(place.resolved.reasonText, w.learnt) },
      ...{ exemplarIds: w.exemplars, model: w.model, modelRevision: w.model },
      ...{ lintVersion: lintVersion(book.voices(t).antislop), threadAudience: place.threadAudience },
    };
    if (place.old === null) {
      if (excerpt !== null && answeringOf(t, by.runId) !== null)
        drafts.makeRoom(t, { ...by, accountId: account.id, conversation: excerpt.conversation });
      const d = drafts.add(t, {
        ...{ ...said, context, text: w.text, labels, stepId: by.stepId },
        ...{ threadId: by.threadId, runId: by.runId, bot: by.bot, space: by.space, channel: q.channel },
        intentId:
          excerpt === null || a.thread === undefined ? intentIn(t, by.runId) : replyIntent(a.thread, excerpt),
        ...{ accountId: account.id, withSignature: q.block !== null },
        newestMessageId: excerpt?.newest.id ?? null,
      });
      if (a.desk !== undefined) saveDeskDraft(t, by, a, this.#p.clock.now());
      return made(d);
    }
    // The owner may have changed it while the model wrote. Then their words stay and this text goes.
    const old = drafts.changes(
      t,
      this.#replaced(t, { draftId: place.old.id, rev: place.old.rev }, by),
      'edit',
    );
    // What they said before they saw this text is what they asked for, and says nothing about it. Nor do the words with
    // which they send it to somebody else: those are about the people.
    const words = areSame(old.context.recipients, place.recipients)
      ? ownerWords(t, by.runId, old.editedAt).trim()
      : '';
    styles.record(t, old, 'rewritten', undefined, words === '' ? undefined : words);
    const kept = flagged(
      context,
      'other_draft',
      old.context.flags.includes('other_draft'),
      noteOf(old, 'other_draft'),
    );
    const { d } = drafts.save(
      t,
      {
        ...{
          ...old,
          ...said,
          context: {
            ...{ ...kept, step: by.stepId, wroteBefore: allWritten(old) },
            ...(old.context.mayHaveGone === true ? { mayHaveGone: true as const } : {}),
            ...(old.context.was === undefined ? {} : { was: old.context.was }),
            ...(old.context.askedOn === undefined ? {} : { askedOn: old.context.askedOn }),
            ...(old.context.seeFirst === true ? { seeFirst: true as const } : {}),
            // What the owner did with it before holds for this text too, until they send one themself (rule 32).
            ...(isOwners(old) ? { touched: true as const } : {}),
            ...(kept.acted === undefined && old.context.acted !== undefined
              ? { acted: old.context.acted }
              : {}),
            ...(kept.shownAtEvent === undefined && old.context.shownAtEvent !== undefined
              ? { shownAtEvent: old.context.shownAtEvent }
              : {}),
          },
          rev: old.rev + 1,
        },
        ...{ editedAt: this.#p.clock.now(), accountId: account.id, channel: q.channel },
        withSignature: old.withSignature && q.block !== null,
        newestMessageId: excerpt?.newest.id ?? old.newestMessageId,
      },
      { text: w.text, labels },
    );
    return made(d);
  }

  /**
   * Those of the readers whom nobody but a text from outside has named: the owner knows nobody with that address and has
   * not written it, and nobody is proved to have written from it in the thread that this answers.
   */
  #fromOutside(
    r: Reader,
    { recipients, old }: Placed & { old: Draft | null },
    wrote: readonly string[],
    by: Asker,
  ): string[] {
    const said = ownerWords(r, by.runId);
    const before = (old?.context.recipients ?? []).map((p) => p.handle);
    const strange = old?.context.outside ?? [];
    return (
      recipients
        .filter((p) => p.entity === undefined && !isAmong(wrote, p.handle) && !namesHandle(said, p.handle))
        .map((p) => p.handle)
        // One that the owner has put on the card themself stays theirs.
        .filter((h) => !isAmong(before, h) || isAmong(strange, h))
    );
  }

  /** The flags that hang on the text and on what was in reach when it was written. */
  #marked(
    r: Reader,
    c: DraftContext,
    w: Composed,
    { runId, space }: { runId: string; space: string },
  ): { claims: Json[]; context: DraftContext; needs: string[] } {
    const { labels, text, figures, missing } = w;
    const { untrusted } = labels;
    const signed = w.offeredAmounts;
    const given = givenBy({
      space,
      ask: c.ask,
      owner: [ownerWords(r, runId, -1, 'talk')],
      untrusted,
      signed,
    });
    const state = claimsOf(this.#p.metricClaims(), {
      space,
      text,
      figures,
      missing,
      ...given,
    });
    const others = labels.spaces.filter((s) => s !== space).map((s) => SPACE_NAMES[s] ?? s);
    const context = (
      [
        ['tainted', untrusted],
        [
          'cross_space',
          others.length > 0,
          `Something from ${others.join(' and ')} was in reach when this was written`,
        ],
        ['other_language', !w.hasList],
      ] as const
    ).reduce((all, [flag, on, text]) => flagged(all, flag, on, text), claimed(c, state));
    return {
      claims: state.claims,
      context: signed === undefined ? context : { ...context, offeredAmounts: signed },
      needs: state.needs,
    };
  }
  /** After something else has changed it. */
  asItIs({ draft }: Made): Made {
    return this.#p.store().readTx((r) => this.#made(r, this.#p.drafts.read(r, draft.id)));
  }
  #made(r: Reader, d: Draft): Made {
    return { draft: d, text: this.#p.drafts.textOf(r, d), labels: this.#p.drafts.labelsOf(r, d) };
  }

  /**
   * After the owner has said who somebody is: the same message in the voice that this gives. Whatever they did to the
   * draft meanwhile counts, and this text goes.
   */
  async again(id: string, signal: AbortSignal): Promise<void> {
    const { store, drafts, placing } = this.#p;
    const isDue = (d: Draft): boolean =>
      d.state === 'open' && d.context.stale === true && d.context.untouched;
    const now = store().readTx((r) => {
      const d = drafts.read(r, id);
      if (!isDue(d) || refreshPaused(r, d)) return null;
      const account = accountOf(r, d.accountId);
      return {
        d,
        account,
        labels: drafts.labelsOf(r, d),
        resolved: placing.voiceFor(r, d, d.context.recipients),
      };
    });
    if (now === null) return;
    const { d, account, resolved, labels } = now;
    const { ask, thread, recipients } = d.context;
    const source = threadSource(account.kind);
    const forAnswer =
      d.context.offeredAmounts !== undefined || store().readTx((r) => answeringOf(r, d.runId) !== null);
    const excerpt =
      thread === undefined
        ? null
        : ((await source?.excerpt(thread, THREAD_TOKENS, forStep(d), forAnswer)) ?? null);
    if (
      forAnswer &&
      (excerpt === null ||
        !areSame(recipients, excerpt.answer?.people ?? []) ||
        !store().readTx((r) => stillAnswering(r, d.runId, excerpt)))
    )
      return;
    const handles = readersOf(d.target as unknown as SendTarget, recipients);
    const ownLast =
      excerpt?.unprovedSender === true ? [] : ((await source?.ownLast(account, handles, thread)) ?? []);
    const w = await compose(
      this.#p,
      {
        ...{
          bot: d.bot,
          space: d.space,
          threadId: d.threadId,
          runId: d.runId,
          channel: d.channel,
          quiet: true,
        },
        ...{ key: `${d.id}:${d.rev}:${resolved.voice}`, recipients, resolved, ask, excerpt },
        ...(forAnswer ? { ownerTerms: store().readTx((r) => saidForAnswers(r, d.runId)) } : {}),
        labels: around(labels, excerpt, ownLabels(source, account, handles, ownLast)),
        ownLast: ownLast.slice(0, MOST_OWN_LAST),
      },
      signal,
    );
    store().tx((t) => {
      const there = drafts.read(t, id);
      if (!isDue(there) || there.rev !== d.rev || there.voice !== d.voice) return;
      const rest = without(there.context, 'stale', 'freeOf', 'quoted');
      const written = {
        ...{ modelText: w.text, missing: w.missing, wroteBefore: allWritten(there) },
        ...{ writtenFor: recipients.map((x) => x.handle), ...samplesIn(w, there) },
      };
      const { claims, context } = this.#marked(t, { ...rest, ...written }, w, d);
      const subject = d.context.thread === undefined ? w.subject : undefined;
      drafts.save(
        t,
        {
          ...{
            ...there,
            claims,
            language: w.language,
            lint: w.lint,
            exemplarIds: w.exemplars,
            model: w.model,
          },
          ...{ modelRevision: w.model, voiceVersion: w.voice.version, rev: there.rev + 1 },
          ...{ voiceReason: reasonOf(resolved.reasonText, w.learnt), editedAt: this.#p.clock.now() },
          ...(subject === undefined
            ? { context }
            : { context: { ...context, subject }, target: { ...(there.target as JsonObject), subject } }),
        },
        { text: w.text, labels: w.labels },
      );
    });
  }

  /**
   * Reads the thread of a draft again, for the flags on its card (R-109). `also`: where it goes, for the owner's yes, or
   * what its people have written elsewhere, for a send that nobody is asked about.
   */
  async look(id: string, also?: 'place' | 'people'): Promise<void> {
    const { store, drafts } = this.#p;
    const now = store().readTx((r) => {
      const d = drafts.read(r, id);
      if (refreshPaused(r, d)) return null;
      return { d, account: accountOf(r, d.accountId) };
    });
    if (now === null) return;
    const { d, account } = now;
    const { thread, recipients, subject } = d.context;
    const replyOnX = d.channel === 'x' && thread !== undefined && thread['as'] !== 'correction';
    const failed =
      (what: string) =>
      (e: unknown): null => {
        if (replyOnX) throw e;
        this.#p.log().error(`voices.${what}`, e, { draftId: id });
        return null;
      };
    const forAnswer =
      d.context.offeredAmounts !== undefined || store().readTx((r) => answeringOf(r, d.runId) !== null);
    const excerpt =
      thread === undefined
        ? undefined
        : await Promise.resolve(
            threadSource(account.kind)?.excerpt(thread, THREAD_TOKENS, forStep(d), forAnswer) ?? null,
          ).catch(failed('thread'));
    const handles = recipients.map((x) => x.handle);
    const waiting =
      also === 'people'
        ? await this.#waiting(threadSource(account.kind), account, handles, thread)
        : undefined;
    const files = (d.target as { attachments?: Attachment[] }).attachments ?? [];
    const target =
      also === 'place' || replyOnX
        ? await Promise.resolve(
            targetBuilder(account.kind)?.build(account, recipients, subject, thread, files) ?? null,
          ).catch(failed('target'))
        : null;
    store().tx((t) => {
      const stored = drafts.read(t, id);
      if (!['open', 'prepared'].includes(drafts.stateOf(t, stored))) return;
      if (replyOnX && stored.rev !== d.rev) return;
      let there = excerpt === undefined ? stored : readWithAnswer(t, stored, excerpt);
      let read = excerpt === undefined ? there.context : readAgain(t, there, excerpt);
      if (forAnswer && excerpt && !excerpt.newest.own && !stillAnswering(t, d.runId, excerpt))
        read = flagged(
          read,
          'thread_moved',
          true,
          'The message or who can read the answer has changed. Please check this draft.',
        );
      const { asks, isRead } = askedSince(there.context, excerpt, waiting);
      const isTyped = thread !== undefined && excerpt != null && isTypedThere(t, thread, excerpt.newest);
      const rest = isTyped ? without(read, 'afterOwn') : read;
      const context = {
        ...without(rest, 'asksWho', 'askedIn', 'unread'),
        ...asks,
        ...(excerpt?.shown === undefined ? {} : { shown: excerpt.shown }),
      };
      // Who has said yes to it said it to this text for this place, so another place is another revision.
      const place = target === null ? there.target : (JSON.parse(JSON.stringify(target)) as Json);
      // While writing, a parallel lookup may have put a newer target beside an older question.
      const newQuestion = replyOnX && !isDeepStrictEqual(context.shown, there.context.shown);
      const isMoved = there.rev === d.rev && (newQuestion || !isDeepStrictEqual(place, there.target));
      if (isMoved) there = drafts.changes(t, there, 'edit');
      const next = {
        ...{ ...there, context },
        ...(isMoved ? { target: place, rev: there.rev + 1 } : {}),
      };
      if (JSON.stringify(next) !== JSON.stringify(stored)) drafts.save(t, next);
      // Only what was read just now: a question that was kept from before can have its answer since.
      if (isRead && asks.asksWho === undefined) askNoMore(t, there.context);
      else if (isRead) askOwner(t, this.#p, drafts.read(t, id));
    });
  }
}

/** Both the card refresh and a later rewrite can pay X to read the thread. */
const refreshPaused = (r: Reader, d: Draft): boolean =>
  d.channel === 'x' && d.context.thread !== undefined && !isLooked(r, d.accountId);

/** Under which a reading for a draft counts that its run has not asked for. */
const forStep = (d: Draft): { runId: string; stepId: string } => ({ runId: d.runId, stepId: d.id });
const reasonOf = (text: string, learnt: Composed['learnt']): string =>
  learnt === null
    ? text
    : `${text}; ${learnt === 'these' ? 'as you changed the last one to them' : 'with what you changed lately'}`;
const noteOf = (d: Draft, flag: DraftContext['flags'][number]): string | undefined =>
  d.context.notes.find((n) => n.flag === flag)?.text;

/** What the owner chose for this conversation alone holds for the next draft in it (rule 3). */
function chosenBefore(r: Reader, account: string, conversation: string | null): Chosen | null {
  if (conversation === null) return null;
  const row = r
    .prepare(
      `SELECT thread_audience, context FROM drafts WHERE account_id = ? AND context ->> 'conversation' = ?
         AND thread_audience IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get([account, conversation]);
  if (row === undefined) return null;
  const { recipients } = JSON.parse(String(row['context'])) as DraftContext;
  return { audience: String(row['thread_audience']), recipients };
}
const readersOf = (target: SendTarget | null, recipients: Recipient[]): string[] =>
  target?.channel === 'slack' ? [target.conversation] : recipients.map((r) => r.handle);

/** The labels of a chat, with those of the thread and of the owner's own messages that are read for a draft. */
const around = (chat: Labels, excerpt: Excerpt | null, own: Labels): Labels =>
  [excerpt?.labels ?? NONE, own].reduce(unionLabels, chat);
/** The exact readers of earlier messages do not replace the channel's own labels, including for a name alone. */
function ownLabels(
  source: ThreadSource | null,
  account: Account,
  to: string[],
  messages: readonly string[],
  named = false,
): Labels {
  if (messages.length === 0 && !named) return NONE;
  const channel = source?.ownLabels?.(account, to);
  if (messages.length === 0)
    return channel ?? { ...NONE, private: true, privateSources: [sourceRef(account.id)] };
  const told = { ...NONE, private: true, privateSources: [toldTo(account.id, to)] };
  return channel === undefined ? told : unionLabels(channel, told);
}
/** The people, and what the channel calls each of them that nobody here has a name for. */
const withNames = (
  builder: TargetBuilder,
  account: Account,
  to: readonly Recipient[],
): Promise<Recipient[]> =>
  Promise.all(
    to.map(async (p) => {
      const name = p.name === undefined ? await builder.nameOf?.(account, p.handle) : undefined;
      return name ? { ...p, name } : p;
    }),
  );
