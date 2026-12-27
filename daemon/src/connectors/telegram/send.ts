import type { CanSend, JsonObject, Receipt, SendTarget, Subject, TextTarget } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { type Action, EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { type Sender, bytesOf, refusalOf } from '../../outbound/senders.ts';
import type { SendFacts } from '../../outbound/facts.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { personWith } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { sendFacts, sendSubjects } from '../shared/send-guard.ts';
import { isSigned, mustWork, telegramRow } from './account.ts';
import { pause } from './bot/pause.ts';
import type { TelegramConnector } from './connector.ts';

/** The service takes no longer message, and a longer one is never split (rule 10). */
export const MOST_TEXT = 4096;
const DAY = 24 * 60 * 60_000;
/** Of one account (rule 12). */
export const SENDS_A_DAY = 20;
const BETWEEN_MS = 3000;

export interface SendParts {
  clock: Clock;
  store: () => Store;
  telegram: TelegramConnector;
  mask: MaskSecrets;
}
const isText = (t: SendTarget): t is TextTarget => t.channel === 'text';
const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** What a grant could name. The floor asks for each message all the same (rule 7). */
export const telegramSubjects = (target: JsonObject): Subject[] =>
  sendSubjects(target as unknown as SendTarget);
export const telegramFacts =
  (p: Pick<SendParts, 'store'>) =>
  (target: SendTarget): Promise<SendFacts> =>
    Promise.resolve(
      p.store().readTx((r) => {
        const { space } = telegramRow(r, target.account);
        const { recipients, repliedTo, destination, ownRecords } = sendFacts(target, null, (handle) =>
          personWith(r, space, handle),
        );
        return { recipients, repliedTo, destination, ownRecords };
      }),
    );

/** One approved text, handed over once under the connection for which it was approved (rules 7 to 12, 22 and 23). */
export class TelegramSender implements Sender {
  readonly #p: SendParts;
  readonly #stop = new AbortController();
  /** When the next one may go, for each account, by the clock that nobody can set. */
  readonly #next = new Map<string, number>();

  constructor(p: SendParts) {
    this.#p = p;
  }
  stop(): void {
    this.#stop.abort();
  }

  async canSend(target: SendTarget, text?: Uint8Array): Promise<CanSend> {
    if (!isText(target) || target.attachments.length > 0) return 'unsupported';
    const a = this.#p.telegram.row(target.account);
    if (!this.#p.store().readTx((r) => isSigned(r, a.id))) return 'switched_off';
    const can = await this.#p.telegram.of(a).canSend(a, target.chat);
    if (can !== 'ok' || text === undefined) return can;
    const said = textOf(text);
    if (said.length > MOST_TEXT) return 'too_large';
    // The service can read the chat, so a code or a sign-in link stays in the paired app (rule S1).
    return this.#p.mask(said).all > 0 ? 'copy_only' : 'ok';
  }
  /** The chat as it is now, under the connection that is in force now. */
  async liveTarget(target: SendTarget): Promise<SendTarget> {
    if (!isText(target)) return target;
    const { digest } = await this.#p.telegram.chat(this.#p.telegram.row(target.account), target.chat);
    return { ...target, membersDigest: digest };
  }
  mayLeave(r: Reader, { account = '' }: Pick<Action, 'account'>): void {
    this.#mustBeAllowed(r, account);
    const sent = r
      .prepare(
        `SELECT count(*) AS n FROM actions WHERE account = ? AND tool = 'draft_message' AND operation = 'send'
           AND state IN ('dispatched', 'confirmed', 'unconfirmed') AND ifnull(dispatched_at, created_at) > ?`,
      )
      .get([account, this.#p.clock.now() - DAY]);
    if (Number(sent?.['n'] ?? 0) >= SENDS_A_DAY)
      throw new XinuError('policy_blocked', `at most ${SENDS_A_DAY} messages a day leave this account`, {
        limit: 'sends_a_day',
      });
  }
  #mustBeAllowed(r: Reader, account: string): void {
    mustWork(telegramRow(r, account));
    if (!isSigned(r, account))
      throw new XinuError('policy_blocked', 'the owner has not allowed this Telegram account');
  }

  async send(a: Action, _key: string, _authority: unknown, given: AbortSignal): Promise<Receipt> {
    const signal = AbortSignal.any([given, this.#stop.signal]);
    const ready = await this.#ready(a, signal).catch((e: unknown) => {
      throw e instanceof EffectNotApplied
        ? e
        : Object.assign(new EffectNotApplied('the message could not be made ready'), { cause: e });
    });
    const { messageId } = await ready.go();
    return { level: 'submitted', ref: { chat: ready.chat, messageId }, at: this.#p.clock.now() };
  }
  /** Whatever fails in here is proof that nothing has left. */
  async #ready(
    a: Action,
    signal: AbortSignal,
  ): Promise<{ chat: string; go: () => Promise<{ messageId: string }> }> {
    const { telegram, store } = this.#p;
    const bytes = bytesOf(a);
    const target = a.target as unknown as SendTarget;
    if (!isText(target)) throw new XinuError('unsupported', 'this is no text');
    const row = telegram.row(a.account ?? '', a.space);
    if (row.binding !== a.binding) throw new XinuError('superseded', 'it is another account since');
    const backend = telegram.of(row);
    const connection = backend.connection(row);
    const isAsApproved = async (): Promise<void> => {
      const { digest } = await telegram.chat(telegram.row(row.id), target.chat);
      if (digest !== target.membersDigest)
        throw new XinuError('approval_mismatch', 'the chat or the connection has changed since');
      const refused = refusalOf(await this.canSend(target, bytes));
      if (refused !== null) throw refused;
    };
    await this.#turn(row.id, signal);
    await isAsApproved();
    return {
      chat: target.chat,
      go: () =>
        backend.send(
          row,
          { chat: target.chat, text: textOf(bytes), connection },
          {
            signal,
            mayGo: () => {
              if (signal.aborted) throw new EffectNotApplied('it was stopped');
              store().readTx((r) => {
                this.#mustBeAllowed(r, row.id);
              });
            },
          },
        ),
    };
  }
  /** Three seconds between two messages of one account. */
  async #turn(account: string, signal: AbortSignal): Promise<void> {
    const now = this.#p.clock.elapsed();
    const at = Math.max(now, this.#next.get(account) ?? 0);
    this.#next.set(account, at + BETWEEN_MS);
    if (at > now) await pause(this.#p.clock, at - now, signal);
    if (signal.aborted) throw new XinuError('tool_failed', 'it was stopped');
  }
}
