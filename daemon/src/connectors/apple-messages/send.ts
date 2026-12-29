import type {
  CanSend,
  ErrorCode,
  JsonObject,
  Receipt,
  SendTarget,
  SignedAuthority,
  Subject,
} from '@xinu/proto';
import { actionContent } from '../../engine/freeze.ts';
import type { Reader } from '../../engine/rows.ts';
import { type Action, EffectNotApplied, type Unsure } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { SendFacts } from '../../outbound/facts.ts';
import { type Sender, bytesOf } from '../../outbound/senders.ts';
import type { Store } from '../../store/index.ts';
import { installedText } from '../../policy/text-work.ts';
import type { Clock } from '../../ports.ts';
import { isLockOn } from '../../unlock/settings.ts';
import { personWith } from '../shared/handles.ts';
import { sendFacts, sendSubjects } from '../shared/send-guard.ts';
import { type TextConnector, textRow } from './connector.ts';
import { isNew, isText, membersDigest, people } from './members.ts';

/** Xinu Host takes no longer one. Nobody writes such a text. */
export const MOST_TEXT = 20_000;

export interface SendParts {
  store: () => Store;
  helper: () => Pick<Helper, 'call'>;
  texts: TextConnector;
  clock?: Clock;
}

/**
 * Xinu Host answers with one of these, or says `left: false`, only before it hands the text to Messages, so nothing has left.
 * Every other answer, and none at all, means that nobody knows. `conflict` is not among them: that text was handed over before.
 */
const NOT_SENT: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['permission_missing', 'host_locked', 'unsupported', 'invalid_argument', 'not_found'] as const),
  ...(['approval_mismatch', 'approval_expired', 'bad_signature', 'device_revoked', 'stale_epoch'] as const),
  'policy_blocked',
]);
const isBefore = (e: unknown): boolean =>
  e instanceof XinuError && (NOT_SENT.has(e.code) || e.details?.['left'] === false);
/** Nobody can say yet that it went, nor that it did not: it can leave later by itself. */
const STILL_THERE: Unsure = {
  ...{ state: 'unsure', no: 'not_done' },
  text: 'Messages on your Mac has your text and has not sent it yet, for example because there is no network. It can still go by itself. Xinu Bot looks again, and its card says how it ended.',
};

/** What a grant could name. Every text is signed all the same (R-668). */
export const textSubjects = (target: JsonObject): Subject[] => sendSubjects(target as unknown as SendTarget);
export const textFacts =
  ({ store, texts }: Pick<SendParts, 'store' | 'texts'>) =>
  async (target: SendTarget): Promise<SendFacts> => {
    let textGroup = false;
    if (isText(target) && store().readTx(isLockOn)) {
      const account = texts.row(target.account);
      const chat = await texts.chat(account, target.chat);
      textGroup = chat?.group ?? true;
      await texts.readGroupNames(account);
    }
    return store().readTx((r) => {
      const { space } = textRow(r, target.account);
      const { recipients, repliedTo, destination, ownRecords } = sendFacts(target, null, (handle) =>
        personWith(r, space, handle),
      );
      return { recipients, repliedTo, destination, ownRecords, ...(textGroup ? { textGroup } : {}) };
    });
  };

/** One signed text, handed to Xinu Host once. It checks the signature again and has the last word (rules 12 to 17). */
export class TextSender implements Sender {
  readonly #p: SendParts;

  constructor(p: SendParts) {
    this.#p = p;
  }

  async canSend(target: SendTarget, text?: Uint8Array): Promise<CanSend> {
    // Without a file, and to somebody who has a chat here. The rest the owner sends from their own Messages.
    if (!isText(target) || target.attachments.length > 0 || isNew(target.chat)) return 'unsupported';
    if (text !== undefined && new TextDecoder().decode(text).length > MOST_TEXT) return 'too_large';
    const { reading, sending } = await this.#p.texts.state(this.#p.texts.row(target.account));
    if (reading !== 'ok') return 'permission_missing';
    switch (sending) {
      // It goes once the Mac is unlocked (`waitsFor`).
      case 'ok':
      case 'host_locked':
        return 'ok';
      // Given on the Mac, after which the same card can be signed. `switched_off` is the switch of the account.
      case 'cannot_read':
      case 'switched_off':
      case 'not_proven':
        return 'permission_missing';
    }
  }

  async waitsFor(target: SendTarget): Promise<'host_locked' | null> {
    if (!isText(target)) return null;
    const { sending } = await this.#p.texts.state(this.#p.texts.row(target.account));
    return sending === 'host_locked' ? sending : null;
  }

  /** The chat with whoever is in it now. */
  async liveTarget(target: SendTarget): Promise<SendTarget> {
    if (!isText(target) || isNew(target.chat)) return target;
    const chat = await this.#p.texts.chat(this.#p.texts.row(target.account), target.chat);
    if (chat === null) throw new XinuError('not_found', 'this chat is not in Messages any more');
    return { ...target, participants: people(chat.members), membersDigest: membersDigest(chat.members) };
  }

  mayLeave(r: Reader, { account = '' }: Pick<Action, 'account'>): void {
    const a = textRow(r, account);
    if (a.paused) throw new XinuError('paused', 'the owner has paused this account');
    if (a.state !== 'ok') throw new XinuError('needs_sign_in', 'Messages needs a look by the owner');
  }

  async send(
    a: Action,
    _key: string,
    authority: SignedAuthority | null,
    signal: AbortSignal,
  ): Promise<Receipt> {
    let params;
    try {
      const row = this.#p.texts.row(a.account ?? '', a.space);
      if (row.binding !== a.binding) throw new XinuError('superseded', 'it is another account since');
      if (signal.aborted) throw new XinuError('tool_failed', 'it was stopped');
      this.#p.store().readTx((r) => {
        this.mayLeave(r, a);
      });
      const bytes = bytesOf(a);
      const content = actionContent(a);
      const payload = Buffer.from(bytes).toString('base64');
      if (authority === null) {
        const target = a.target as unknown as SendTarget;
        const { clock } = this.#p;
        const own = a.facts.own;
        const installed =
          clock !== undefined && isText(target) && own?.signedText === true && a.authorisedBy === 'policy'
            ? this.#p
                .store()
                .readTx((r) => installedText(r, a.runId, target, own.message, bytes, clock.now()))
            : null;
        if (installed === null)
          throw new XinuError('approval_mismatch', 'a text needs a signature of its own');
        params = { content, payload, ...installed, actionId: a.id };
      } else params = { content, payload, authority };
    } catch (e) {
      throw nothingLeft(e);
    }
    try {
      if ('signed' in params) return await this.#p.helper().call('apple.messages.send_ordered', params);
      return await this.#p.helper().call('apple.messages.send', params);
    } catch (e) {
      throw isBefore(e) ? nothingLeft(e) : e;
    }
  }

  /** What became of this very action, as Xinu Host finds it now. That the same words stand there proves nothing (R-131). */
  async readBack(a: Action): Promise<Receipt | Unsure | 'not_delivered' | null> {
    const target = a.target as unknown as SendTarget;
    if (!isText(target)) return null;
    const { state, receipt } = await this.#p
      .helper()
      .call('apple.messages.sent', { actionId: a.id, chat: target.chat });
    if (state === 'not_delivered') return state;
    if (state === 'waiting') return STILL_THERE;
    return state === 'sent' ? (receipt ?? null) : null;
  }
}

function nothingLeft(e: unknown): Error {
  if (e instanceof EffectNotApplied) return e;
  const why = e instanceof XinuError ? e.message : 'the text could not be made ready';
  return Object.assign(new EffectNotApplied(why), { cause: e });
}
