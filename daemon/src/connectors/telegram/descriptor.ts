import { ConnectionError } from '../../connections/oauth.ts';
import { changeRow, findRow, stateOf } from '../../connections/rows.ts';
import type {
  Account,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Identity,
  OwnStep,
  Proved,
} from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import type { PolicyChanges } from '../../policy/changes.ts';
import { dropSettings } from '../../policy/setting-rows.ts';
import { SETUP_VERSION, setupKey } from '../../policy/telegram-items.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { TELEGRAM, botOf, hasTooManyRights, isSigned, newConfig, tokenOf } from './account.ts';
import type { BotClient } from './bot/client.ts';
import { setPlace } from './bot/gaps.ts';
import type { Linker } from './bot/link.ts';
import type { Poller } from './bot/poller.ts';
import { chatsKept, dropAccount, withholdAll } from './bot/store.ts';
import { CONNECT_STEP, LINK_STEP, PASTE_STEP, SIGN_STEP, TELEGRAM_BOT, TOKEN_STEP } from './guide.ts';
import {
  FROM_NOW_ON,
  IN_USE,
  NOT_STARTED,
  NO_GROUPS,
  REMOVE_BY,
  SECRETARY_MODE,
  SHEET,
  SIGN_FIRST,
  TAKEN,
  TOO_MANY_RIGHTS,
  UNKNOWN_TOKEN,
  thatWas,
  wasAnother,
} from './words.ts';

export interface DescriptorParts {
  clock: Clock;
  store: () => Store;
  client: BotClient;
  linker: Linker;
  poller: Poller;
  changes: () => Pick<PolicyChanges, 'offer' | 'offered'>;
}
const aboutOf = (account: string): string => `telegram:${account}`;
/** Only another token helps. */
const another = (missing: string): OwnStep => ({ missing, at: PASTE_STEP });
const NO_SIGNAL = new AbortController().signal;

export function telegramDescriptor(p: DescriptorParts): ConnectionDescriptor {
  const { client, linker, poller, store, clock } = p;
  const signalOf = (c: Credentials): AbortSignal => c.signal ?? NO_SIGNAL;
  /** What the owner signs before anything is fetched. It is there once, however often it is asked for. */
  const offer = (a: Account): void =>
    void store().tx((t) => {
      const item = { kind: 'thing_setting' as const, key: setupKey(a.id), value: SETUP_VERSION };
      return isSigned(t, a.id) ? null : p.changes().offer(t, aboutOf(a.id), [item], a.id);
    });

  /** Each setting that is missing has a sentence of its own (rule 14). */
  async function checked(a: Account, c: Credentials): Promise<OwnStep> {
    const [token, signal] = [tokenOf(c), signalOf(c)];
    try {
      const me = await client.me(token, signal);
      if (!me.mayBeConnected) return { missing: SECRETARY_MODE };
      if (me.mayJoinGroups) return { missing: NO_GROUPS };
      if (await client.hasWebhook(token, signal)) return another(IN_USE);
      return store().readTx((r) => servesAnother(r, a.id, me.id)) ? another(TAKEN) : {};
    } catch (e) {
      if (e instanceof ConnectionError && e.reason === 'key_rejected') return another(UNKNOWN_TOKEN);
      throw e;
    }
  }

  /** The step of the link, by what has come from Telegram since it was opened. */
  function linkedSoFar(a: Account): OwnStep {
    const now = linker.standing(a.id);
    // Of a connection that works, what it has is looked at in the next step.
    if (now === null) return stateOf(a).inForce > 0 ? {} : { missing: NOT_STARTED, at: LINK_STEP };
    switch (now.is) {
      case 'trouble':
        return another(now.why);
      case 'unopened':
        return { missing: NOT_STARTED, at: LINK_STEP };
      case 'another':
        return { missing: wasAnother(now.name, botOf(a)?.displayName ?? ''), at: LINK_STEP };
      case 'opened':
        return { found: thatWas(now.name) };
      case 'too_many_rights':
        return { missing: TOO_MANY_RIGHTS };
      case 'ready':
        return {};
    }
  }

  async function healthOf(a: Account, c: Credentials): Promise<ConnectionReason | null> {
    const [token, signal, bot] = [tokenOf(c), signalOf(c), botOf(a)];
    if (bot === null) return 'setup_incomplete';
    const me = await client.me(token, signal);
    if (me.id !== bot.botId) return 'key_rejected';
    if (!store().readTx((r) => isSigned(r, a.id))) {
      offer(a);
      return 'setup_incomplete';
    }
    const now = bot.connectionId === '' ? null : await client.connection(token, bot.connectionId, signal);
    if (now === null || !now.isEnabled || now.user.id !== bot.userId) return 'revoked';
    return hasTooManyRights(now.rights) ? 'setup_incomplete' : null;
  }

  return {
    ...{ id: TELEGRAM, name: 'Telegram', group: 'chat', accountKind: TELEGRAM, route: 'built_in' },
    ...{ signIn: 'key', registration: TELEGRAM_BOT, note: SHEET, removeBy: REMOVE_BY, isUntried: true },
    can: { reads: ['the Telegram chats you choose'], asks: ['sends a message there'] },
    entries: [{ name: 'token', label: "The bot's token", secret: true }],
    config: newConfig,

    async ownStep(a, c, step): Promise<OwnStep> {
      const isAllowed = store().readTx((r) => isSigned(r, a.id));
      if (step === TOKEN_STEP) {
        const said = await checked(a, c);
        if (said.missing === undefined) offer(a);
        return said;
      }
      if (step < SIGN_STEP || step > CONNECT_STEP) return {};
      if (!isAllowed) {
        offer(a);
        return { missing: SIGN_FIRST, at: SIGN_STEP };
      }
      if (step === LINK_STEP) {
        const token = tokenOf(c);
        return { url: linker.open(a.id, token, await client.me(token, signalOf(c))) };
      }
      return step === CONNECT_STEP ? linkedSoFar(a) : {};
    },

    async identity(a, c): Promise<Identity> {
      const me = await client.me(tokenOf(c), signalOf(c));
      const bot = botOf(a);
      if (bot?.botId === me.id) return { service: TELEGRAM, principal: bot.userId, shown: bot.displayName };
      const linked = linker.linked(a.id, me.id);
      if (linked === null) {
        // Another bot, or one whose user nobody has fixed: the guide goes on right before the link, which it then shows
        // for the token that was pasted (rule 14).
        store().tx((t) => {
          if (findRow(t, a.id) !== null)
            changeRow(t, clock, a.id, { connection: { guide: TELEGRAM_BOT, setupStep: SIGN_STEP } });
        });
        throw new ConnectionError('setup_incomplete');
      }
      return { service: TELEGRAM, principal: linked.user.id, shown: linked.user.name || me.username };
    },

    async proof(a, c): Promise<Proved> {
      const me = await client.me(tokenOf(c), signalOf(c));
      const bot = botOf(a);
      if (bot?.botId === me.id) {
        // A new token of the same bot goes on where it was.
        if ((await healthOf(a, c)) !== null) throw new ConnectionError('setup_incomplete');
        return { account: bot.displayName, item: FROM_NOW_ON };
      }
      const linked = linker.linked(a.id, me.id);
      if (linked === null) throw new ConnectionError('setup_incomplete');
      linker.end(a.id);
      const { user, connection } = linked;
      const displayName = user.name || me.username;
      return {
        ...{ account: displayName, item: FROM_NOW_ON },
        keep(t): void {
          if (bot !== null) withholdAll(t, a.id);
          changeRow(t, clock, a.id, {
            config: {
              ...{ botId: me.id, botUsername: me.username, userId: user.id },
              displayName: t.clean(displayName, null),
              ...{ connectionId: connection.id, rights: connection.rights },
            },
          });
          setPlace(t, a.id, linked.next, clock.now());
        },
      };
    },

    /** The rows of the sheet, each with what forgets it. */
    choices: (a) =>
      Promise.try(() =>
        store()
          .readTx(chatsKept)
          .filter((c) => c.account === a.id)
          .map((c) => ({ id: c.ref, title: c.title, kind: 'chat' })),
      ),
    async health(a, c): Promise<ConnectionReason | null> {
      const reason = await healthOf(a, c);
      // Polling goes on while the owner has something to put right in Telegram, so that it is heard of here (rule 16).
      if (reason !== 'key_rejected') poller.begin(a.id, tokenOf(c));
      return reason;
    },
    catchUp: (a, signal) => poller.start(a, signal),
    waits: (r: Reader, a: Account): string | null =>
      isSigned(r, a.id) ? null : p.changes().offered(r, aboutOf(a.id)),
    async stop(a): Promise<void> {
      linker.end(a.id);
      await poller.end(a.id);
    },
    forget(a): Promise<void> {
      store().tx((t) => forgetAccount(t, p, a.id));
      return Promise.resolve();
    },
  };
}

/** Everything of one account that goes with it: what was kept, what the owner signed and what waits for a signature. */
export function forgetAccount(t: Tx, p: Pick<DescriptorParts, 'changes'>, account: string): void {
  dropAccount(t, account);
  dropSettings(t, [setupKey(account)]);
  p.changes().offer(t, aboutOf(account), []);
}

function servesAnother(r: Reader, account: string, bot: string): boolean {
  const row = r
    .prepare(
      `SELECT 1 AS n FROM accounts WHERE kind = ? AND id <> ? AND state <> 'removing'
         AND json_extract(config, '$.botId') = ?`,
    )
    .get([TELEGRAM, account, bot]);
  return row !== undefined;
}
