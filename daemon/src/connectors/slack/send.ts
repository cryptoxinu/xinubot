import type { CanSend, DraftFact, JsonObject, Receipt, SendTarget, SlackTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { findRow, mustBeSignIn, rootOf, signInOf, stateOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { type Action, EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { type Sender, bytesOf } from '../../outbound/senders.ts';
import { isStillSo } from '../../voices/stated.ts';
import { objectIn, textIn } from '../shared/api-reader.ts';
import { accessOf } from './access.ts';
import { SlackRefused, isRefusal } from './api.ts';
import { type RecordParts, noteAudience } from './audience-record.ts';
import { type SlackConnector, configOf, reasonIn, slackRow } from './index.ts';
import { digestOf, readersOf } from './members.ts';
import { slackStated } from './stated.ts';
import { outgoing } from './text.ts';
import { isTs, tsAt } from './types.ts';

// What becomes of a post that the owner has approved (rules 20 to 24): for exactly the people who read the conversation at
// that moment, asked for once, and found again by its own mark alone.

export interface SendParts extends RecordParts {
  slack: SlackConnector;
  connections: () => Pick<Connections, 'use' | 'reportFailure'>;
}
/** The clocks of Slack and of this Mac differ by less. */
const CLOCKS_MS = 5 * 60_000;
/** Slack cuts off what is longer. */
const MOST_CHARS = 4000;
const MOST_LOOKED = 1000;
/** An app in the workspace can read it beside the post, so it names nobody and no program (R-547). */
const EVENT = 'message_ref';
/** What it was called before. A post of then may still be looked for. */
const EVENTS: ReadonlySet<string | undefined> = new Set([EVENT, 'xinu_post']);
/** Slack may take a mark from the token of a program and not from that of a person. */
const NO_MARK: ReadonlySet<string> = new Set([
  ...['metadata_must_be_sent_from_app', 'invalid_metadata_format', 'invalid_metadata_schema'],
]);
const markOf = (key: string): string => sha256Hex(new TextEncoder().encode(key)).slice(0, 32);

/** Whoever asks for a yes has asked for the right to write at Slack as well (rule 1). */
export const mayWrite = (a: Account): boolean => stateOf(a).use === 'read_write';

async function before<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof EffectNotApplied) throw e;
    const why = e instanceof XinuError ? e.message : 'the message could not be made ready';
    throw Object.assign(new EffectNotApplied(why), { cause: e });
  }
}

export class SlackSender implements Sender {
  readonly #p: SendParts;
  readonly #stop = new AbortController();

  constructor(p: SendParts) {
    this.#p = p;
  }

  async send(a: Action, key: string, _: unknown, signal: AbortSignal): Promise<Receipt> {
    const text = await before(() => new TextDecoder().decode(bytesOf(a)));
    const target = a.target as unknown as SlackTarget;
    const { row, slot, signIn } = await before(() => this.#rowOf(a));
    let ts = '';
    let isHanded = false;
    try {
      await this.#p.connections().use(
        ...([row.id, row.space] as const),
        async (c) => {
          const body = await before(() => this.#bodyOf(c, row, target, text));
          isHanded = true;
          ts = await this.#post(c, row, body, markOf(key), () =>
            this.#mayGo(row.id, target, signIn, { text, shown: a.facts.shown }),
          );
        },
        ...([signal, signIn] as const),
      );
    } catch (e) {
      // It stands there, and only the account was paused with the last byte.
      if (ts === '') {
        const reason = reasonIn(e) ?? (e instanceof Error ? reasonIn(e.cause) : null);
        if (reason !== null) this.#p.connections().reportFailure(row.id, reason, undefined, slot);
        if (e instanceof EffectNotApplied || (isHanded && !isRefusal(e))) throw e;
        const why = e instanceof XinuError ? e.message : 'the account cannot be used now';
        throw Object.assign(new EffectNotApplied(why), { cause: e });
      }
    }
    return { level: 'submitted', ref: this.#refOf(row, target, ts), at: this.#p.clock.now() };
  }
  /** Who reads it is asked once more here, as the last thing before it goes. */
  async #bodyOf(c: Credentials, row: Account, target: SlackTarget, text: string): Promise<JsonObject> {
    const now = await readersOf(this.#p.slack, c, row, target.conversation);
    if (digestOf(now.audience) !== target.audienceDigest) {
      noteAudience(this.#p, row, now, target);
      throw new XinuError('approval_mismatch', 'who can read this conversation has changed since');
    }
    const { members } = now.audience;
    const wire = outgoing(text, (id) => (members.includes(id) ? now.people.get(id)?.name : undefined));
    if (wire.length > MOST_CHARS)
      throw new XinuError('too_large', 'the escaped message exceeds 4,000 characters');
    return {
      channel: target.conversation,
      text: wire,
      ...(target.threadTs === undefined ? {} : { thread_ts: target.threadTs }),
      ...{ unfurl_links: false, unfurl_media: false, link_names: false, mrkdwn: false, parse: 'none' },
    };
  }
  /** One post. Only a refusal that says that nothing was posted leads to a second one, without the mark. */
  async #post(
    c: Credentials,
    row: Account,
    body: JsonObject,
    mark: string,
    mayGo: () => void,
  ): Promise<string> {
    const post = async (more: JsonObject): Promise<string> => {
      const said = await this.#p.slack.api.post(c, row.id, 'chat.postMessage', { ...body, ...more }, mayGo);
      const warnings = objectIn(said, 'response_metadata')?.['warnings'];
      const split = said['split_message_timestamps'];
      if (
        said['warning'] === 'message_truncated' ||
        (Array.isArray(warnings) && warnings.includes('message_truncated')) ||
        (Array.isArray(split) && split.length > 0)
      ) {
        // A mark on one fragment cannot later confirm the approved message.
        this.#p
          .store()
          .tx((t) =>
            t
              .prepare(
                "INSERT OR IGNORE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, '1', ?)",
              )
              .run([row.id, `slack.partial.${mark}`, this.#p.clock.now()]),
          );
        throw new XinuError('provider_error', 'Slack split or shortened the message. Check it in Slack.');
      }
      const ts = textIn(said, 'ts');
      // It said yes, and nobody can say to which message.
      if (!isTs(ts)) throw new XinuError('provider_error', 'Slack did not say which message it made');
      return ts;
    };
    try {
      return await post({ metadata: { event_type: EVENT, event_payload: { key: mark } } });
    } catch (e) {
      if (!(e instanceof SlackRefused && NO_MARK.has(e.error))) throw e;
      return post({});
    }
  }
  #refOf(row: Account, { conversation, threadTs }: SlackTarget, ts: string): JsonObject {
    return { ts, permalink: this.#p.slack.linkOf(row, conversation, ts, threadTs ?? null) };
  }

  /** The message in this conversation with the mark of this very send. Null is no proof that it did not go. */
  async readBack(a: Action): Promise<Receipt | null> {
    if (a.idempotencyKey === undefined) return null;
    const { row, binding } = this.#rowOf(a);
    if (this.#p.store().readTx((r) => isStopped(r, row.id))) return null;
    const target = a.target as unknown as SlackTarget;
    const mark = markOf(a.idempotencyKey);
    if (
      this.#p
        .store()
        .readTx(
          (r) =>
            r
              .prepare('SELECT 1 FROM cursors WHERE account_id = ? AND stream = ?')
              .get([row.id, `slack.partial.${mark}`]) !== undefined,
        )
    )
      return null;
    const owner = configOf(row).ownerUserId ?? '';
    const found = await this.#p.connections().use(
      ...([row.id, row.space] as const),
      async (c) => {
        const since = { channel: target.conversation, oldest: tsAt(a.createdAt - CLOCKS_MS) };
        const { items } = await this.#p.slack.api.all(
          ...([c, row.id] as const),
          target.threadTs === undefined ? 'conversations.history' : 'conversations.replies',
          'messages',
          {
            ...{ ...since, include_all_metadata: 'true' },
            ...(target.threadTs === undefined ? {} : { ts: target.threadTs }),
          },
          { most: MOST_LOOKED },
        );
        return items.find((m) => {
          const metadata = objectIn(m, 'metadata');
          const key = textIn(objectIn(metadata, 'event_payload'), 'key');
          const isOurs = EVENTS.has(textIn(metadata, 'event_type')) && key === mark;
          return isOurs && owner !== '' && textIn(m, 'user') === owner && isTs(textIn(m, 'ts'));
        });
      },
      ...([this.#stop.signal, binding] as const),
    );
    if (found === undefined) return null;
    const ref = this.#refOf(row, target, textIn(found, 'ts'));
    return { level: 'read_back', ref, at: this.#p.clock.now() };
  }

  async canSend(target: SendTarget, text?: Uint8Array): Promise<CanSend> {
    if (target.channel !== 'slack') return 'unsupported';
    const { row, access } = this.#p.store().readTx((r) => {
      const a = slackRow(r, target.account);
      return { row: a, access: accessOf(r, a, target.conversation) };
    });
    if (target.attachments.length > 0) return 'unsupported';
    if (access === 'none') return 'no_right';
    if (!mayWrite(row)) return 'out_of_scope';
    if (text !== undefined && outgoing(new TextDecoder().decode(text), () => undefined).length > MOST_CHARS)
      return 'too_large';
    try {
      const of = await this.#p.slack.at(row, (c) => this.#p.slack.conversation(c, row, target.conversation));
      // Nothing is looked at after this refusal, so the owner is told here that it was archived since the draft.
      if (of.isArchived) await this.liveTarget(target);
      return of.isMember && !of.isArchived ? 'ok' : 'no_right';
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return 'no_right';
      throw e;
    }
  }
  /** Bound to whoever reads the conversation now. When that was somebody else at the draft, the owner is told who. */
  async liveTarget(target: SendTarget): Promise<SendTarget> {
    if (target.channel !== 'slack') return target;
    const row = this.#p.store().readTx((r) => slackRow(r, target.account));
    const now = await this.#p.slack.at(row, (c) => readersOf(this.#p.slack, c, row, target.conversation), {
      signal: this.#stop.signal,
    });
    return { ...target, audienceDigest: noteAudience(this.#p, row, now, target) };
  }

  #rowOf(a: Action): { row: Account; slot: number; binding: number; signIn: string } {
    return this.#p.store().readTx((r) => {
      const row = slackRow(r, a.account ?? '', a.space);
      if (row.binding !== a.binding)
        throw new XinuError('superseded', 'somebody else may have signed in since');
      const root = rootOf(r, row);
      return { row, slot: stateOf(root).inForce, binding: root.binding, signIn: signInOf(r, row) };
    });
  }
  #mayGo(
    account: string,
    target: SlackTarget,
    signIn: string,
    { text, shown = [] }: { text: string; shown: DraftFact[] | undefined },
  ): void {
    const { conversation } = target;
    this.#p.store().readTx((r) => {
      const row = slackRow(r, account);
      mustBeSignIn(r, row, signIn);
      if (isStopped(r, account)) throw new XinuError('paused', 'the owner has paused this account');
      if (accessOf(r, row, conversation) === 'none')
        throw new XinuError('policy_blocked', 'the owner has closed this conversation to bots');
      if (!isStillSo(slackStated(r, target as unknown as JsonObject, text).facts, shown))
        throw new XinuError('approval_mismatch', 'what the owner was told of this post is not so any more');
    });
  }
  stop(): Promise<void> {
    this.#stop.abort();
    return Promise.resolve();
  }
}
function isStopped(r: Reader, id: string): boolean {
  const a = findRow(r, id);
  if (a === null) return true;
  return [a, rootOf(r, a)].some((x) => x.paused || x.state === 'removing');
}
