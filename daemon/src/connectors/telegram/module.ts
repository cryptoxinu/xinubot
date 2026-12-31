import { registerConnection, registerGuide } from '../../connections/registry.ts';
import { registerSystemJob } from '../../engine/registry.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import type { DaemonModule } from '../../host.ts';
import { registerSendFacts } from '../../outbound/facts.ts';
import { registerSender } from '../../outbound/senders.ts';
import { registerFacts, registerFloor, registerSubjectRule, signature } from '../../policy/index.ts';
import { itemsInForce } from '../../policy/signed-items.ts';
import { TELEGRAM_KEYS, setupIn } from '../../policy/telegram-items.ts';
import { protectionPorts } from '../../protection/open.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { registerDigestGaps } from '../../tools/cards/digest.ts';
import { registerTargetBuilder, registerThreadSource } from '../../voices/ports.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import { changeRow, findRow } from '../../connections/rows.ts';
import { AccountWork } from '../shared/account-work.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { TELEGRAM, botOf } from './account.ts';
import { AppOnly } from './app-only.ts';
import { BotBackend } from './bot/backend.ts';
import { BotClient } from './bot/client.ts';
import { telegramGaps } from './bot/gaps.ts';
import { leaving } from './bot/leave.ts';
import { Linker } from './bot/link.ts';
import { Poller } from './bot/poller.ts';
import { telegramPlace } from './bot/purge.ts';
import { dropOlder, shrink } from './bot/store.ts';
import { TelegramConnector } from './connector.ts';
import { forgetAccount, telegramDescriptor } from './descriptor.ts';
import { telegramGuide } from './guide.ts';
import { SET_ASIDE, keepOlder } from './notices.ts';
import { TelegramSender, telegramFacts, telegramSubjects } from './send.ts';
import { registerTelegramSigning } from './signing.ts';
import { TelegramSource } from './source.ts';
import { TELEGRAM_TOOL, linksIn, telegramTool } from './tool.ts';
import { telegramTargets, telegramThreads } from './voices.ts';

const DAY = 24 * 60 * 60_000;
declare module '../../host.ts' {
  interface PortMap {
    telegram: { connector: TelegramConnector };
  }
}

/**
 * The owner's private Telegram chats, through a bot of their own that they connect to their account. Without a connected
 * account and what the owner signs for it nothing here asks the service anything.
 */
export function telegramModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}): DaemonModule {
  let poller: Poller | null = null;
  let linker: Linker | null = null;
  let sender: TelegramSender | null = null;
  let unsubscribe: (() => void) | undefined;
  return {
    name: 'telegram',
    core: false,
    requires: [
      'policy',
      'policyChanges',
      'toolRegistry',
      'redactor',
      'quotas',
      'audit',
      'purger',
      'revocationLedger',
      'signals',
    ],
    wants: ['connections', 'guardedDialer', ...protectionPorts()],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const log = () => h.log;
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const connections = () => h.port('connections');
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const client = new BotClient(http, clock);
      const leave = leaving({ clock, store, client, mask, audit: () => h.port('audit') });
      const links = new Linker({
        ...{ clock, store, client, leave, log },
        // The list tells the sheet, which looks how far it is.
        moved: (account) =>
          void store().tx((t) => (findRow(t, account) === null ? null : changeRow(t, clock, account, {}))),
      });
      const polls = new Poller({
        ...{ clock, store, client, connections, leave, mask, log },
        ledger: () => h.port('revocationLedger'),
        bindingChanged: (t, account) => h.port('signals').bindingChanged(t, account),
        changed: () => h.optional('sourceChanged')?.('message:telegram'),
      });
      [linker, poller] = [links, polls];
      const changes = () => h.port('policyChanges');

      registerGuide(telegramGuide);
      registerConnection(telegramDescriptor({ clock, store, client, linker: links, poller: polls, changes }));
      registerTelegramSigning((account) => {
        // After the transaction of the signature. A row that worked before is looked at, and goes on from there.
        void Promise.resolve()
          .then(() => {
            const a = store().readTx((r) => findRow(r, account));
            if (a !== null && botOf(a) !== null) connections().reportFailure(account, 'key_rejected');
          })
          .catch((e: unknown) => h.log.error('telegram.signed', e, { account }));
      });
      onNoticeAction(SET_ASIDE, keepOlder);

      const work = new AccountWork({ clock, store, connections });
      const telegram = new TelegramConnector({
        store,
        backends: { bot: new BotBackend({ clock, store, client, work, log }) },
      });
      h.provide('telegram', { connector: telegram });
      const tool = telegramTool({
        ...{ store, telegram, mask },
        room: () => h.port('quotas').assertRoom('files'),
        protection: () => h.optional('protection'),
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(TELEGRAM_TOOL, '*', []);
      registerLinks(TELEGRAM_TOOL, linksIn, { opens: false });
      registerAccountTool(TELEGRAM, TELEGRAM_TOOL);
      registerTriggerSource(
        'message:telegram',
        new TelegramSource({
          ...{ store, telegram, mask },
          protection: () => h.optional('protection'),
        }),
      );
      registerDigestGaps(telegramGaps(store));

      const appOnly = new AppOnly();
      const out = new TelegramSender({ clock, store, telegram, mask, appOnly });
      sender = out;
      registerSender(TELEGRAM, out);
      registerSendFacts(TELEGRAM, telegramFacts({ store, appOnly }));
      registerSubjectRule('draft_message', 'send', TELEGRAM, telegramSubjects);
      // Each message is the owner's own word, whatever the mode is and whatever was allowed before (rule 7).
      registerFloor('draft_message', 'send', TELEGRAM, ({ tells }) => [
        signature('telegram'),
        ...(tells === undefined ? [] : [signature('health_or_money')]),
      ]);
      registerThreadSource(TELEGRAM, telegramThreads({ telegram, mask }));
      registerTargetBuilder(TELEGRAM, telegramTargets({ telegram, mask }));

      h.extend('purger', (p) => p.place(telegramPlace(store)));
      registerSystemJob('telegram.expire', 'every@1m', () =>
        Promise.resolve(
          store().tx((t) => {
            const ids = t.prepare('SELECT id FROM accounts WHERE kind = ?').all([TELEGRAM]);
            for (const { id } of ids) {
              const a = findRow(t, String(id));
              const bot = a === null ? null : botOf(a);
              if (a !== null && bot !== null) dropOlder(t, a.id, clock.now() - bot.keepDays * DAY);
            }
          }),
        ),
      );
      registerSystemJob('telegram.tidy', 'daily@04:35', () =>
        Promise.resolve(
          store().tx((t) => {
            shrink(t, clock.now());
            // One that never worked is taken away without a word to anybody. What only Xinu Host still knows of has no time:
            // it was cleared here before, and is not told again each day.
            const left = itemsInForce(t, 'thing_setting')
              .filter((i) => i.since > 0 && i.key.startsWith(TELEGRAM_KEYS))
              .flatMap((i) => setupIn(i.key) ?? []);
            for (const id of left) if (findRow(t, id) === null) forgetAccount(t, { changes }, id);
          }),
        ),
      );
    },
    work: ({ store }) => {
      poller?.resume();
      unsubscribe = store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.resumed')) poller?.resume();
      });
      return Promise.resolve();
    },
    async stop() {
      unsubscribe?.();
      sender?.stop();
      await Promise.all([poller?.stop(), linker?.stop()]);
    },
  };
}
