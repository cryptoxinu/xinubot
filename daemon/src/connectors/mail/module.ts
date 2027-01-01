import { onBotRemoved } from '../../bots/ends.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerConnection } from '../../connections/registry.ts';
import { bringSuites } from '../../connections/suites/bring.ts';
import type { DaemonModule } from '../../host.ts';
import { onActionState, registerDesktopTarget } from '../../engine/registry.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import { registerSendFacts } from '../../outbound/facts.ts';
import { registerSender } from '../../outbound/senders.ts';
import {
  registerFacts,
  registerFloor,
  registerRepliedTo,
  registerStoreAccess,
  registerSubjectRule,
  signature,
} from '../../policy/index.ts';
import { nameOfBot } from '../../policy/registries.ts';
import { protectionPorts } from '../../protection/open.ts';
import { registerGate } from '../../scheduler/registries.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import {
  registerPeopleSource,
  registerSampleSource,
  registerTargetBuilder,
  registerThreadSource,
} from '../../voices/ports.ts';
import { registerDigestCheck, registerDigestGaps, registerDigestThread } from '../../tools/cards/digest.ts';
import { MAIL_TOOL, mailTool } from '../../tools/mail/index.ts';
import { LEAVE } from '../../tools/mail/leave.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { registerSentReader } from '../shared/sent.ts';
import { mailSent } from './sent.ts';
import { MORE } from '../more/open.ts';
import { localDraft } from '../more/mac.ts';
import { checkDigest } from '../shared/message-source.ts';
import { grantLimit, sendFacts } from '../shared/send-guard.ts';
import { endMailboxes, offerPost } from './bots-own.ts';
import { MailChanges, imapChanger } from './change/index.ts';
import { ArchiveNotices, MAIL_ARCHIVED, MAIL_TRASHED } from './change/notice.ts';
import { GmailChanger, GraphChanger } from './change/web.ts';
import { MailClient } from './client.ts';
import { MailCodes } from './codes.ts';
import { mailDescriptors } from './descriptors.ts';
import { GMAIL, Gmail } from './gmail.ts';
import { GRAPH, Graph } from './graph.ts';
import { Imap } from './imap/index.ts';
import { MailConnector, mailRow } from './index.ts';
import { answersIn, linksIn } from './links.ts';
import { mailGaps, resumeNotices } from './gaps.ts';
import { SmtpPoster } from './post/smtp.ts';
import { GmailPoster, GraphPoster } from './post/web.ts';
import { mailFacts, mailFromDesktop, mailRepliedTo, mailSubjects } from './send-facts.ts';
import { MailSender } from './send.ts';
import { MailSource } from './source.ts';
import { registerMailSwitches, resumeSwitches } from './switches.ts';
import { mailSamples, mailTargets, mailThreads, peopleWrittenTo } from './voices.ts';
import { WAITING_GATE, WaitingMail, threadOfRef } from './waiting.ts';
import { readAddress } from './whose.ts';

/** What this part gives to others. */
export interface MailPort {
  connector: MailConnector;
  /** For the one way out of the daemon (L13b), and for nobody else: it asks nobody. */
  sender: MailSender;
  factsOf: ReturnType<typeof mailFacts>;
  /** For the module that fills in a sign-in (L18b), and for nobody else. */
  codes: MailCodes;
  /** For the writer of drafts (L13a): reading a thread, making the target of a mail, and whom the owner writes to. */
  threads: ReturnType<typeof mailThreads>;
  targets: ReturnType<typeof mailTargets>;
  people: ReturnType<typeof peopleWrittenTo>;
  /** The owner's own mails, for the voices, when the owner asks for it. */
  samples: ReturnType<typeof mailSamples>;
  sendFacts: typeof sendFacts;
  grantLimit: typeof grantLimit;
  checkDigest: typeof checkDigest;
}
declare module '../../host.ts' {
  interface PortMap {
    mail: MailPort;
  }
}

/** The owner's mail at Google, at Microsoft 365 and at any server of IMAP: read, searched and drafted from, and sent. */
export function mailModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}): DaemonModule {
  let sender: MailSender | null = null;
  let notices: ArchiveNotices | null = null;
  let unsubscribe: (() => void) | undefined;
  let post: () => void = () => undefined;
  return {
    name: 'mail',
    core: false,
    requires: ['policy', 'toolRegistry', 'redactor', 'quotas', 'actionStates'],
    wants: ['connections', 'guardedDialer', 'refusedSearches', 'drafts', ...protectionPorts()],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const line = {
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      };
      const imap = new Imap(line);
      const backends = {
        gmail: new Gmail(new MailClient({ http, clock, provider: GMAIL })),
        graph: new Graph(new MailClient({ http, clock, provider: GRAPH }), clock),
        imap,
      };
      const connector = new MailConnector({
        ...{ clock, store, backends, mask },
        connections: () => h.port('connections'),
      });

      bringSuites(() => h.port('connections').ask);
      for (const d of mailDescriptors({ clock, store, mail: connector, backends, mask }))
        registerConnection(d);

      const changes = new MailChanges({
        ...{ mail: connector, connections: () => h.port('connections') },
        changers: {
          gmail: new GmailChanger(http, backends.gmail),
          graph: new GraphChanger(http),
          imap: imapChanger(imap),
        },
      });
      notices = new ArchiveNotices({ clock, store, changes, log: () => h.log });
      onActionState(MAIL_TOOL, 'archive', notices.noted);
      onActionState(MAIL_TOOL, 'trash', notices.noted);
      for (const code of [MAIL_ARCHIVED, MAIL_TRASHED])
        onNoticeAction(code, notices.act, { alsoSettled: true });
      // The mailbox that the owner has signed in to is theirs. That a firm shares one behind it, no service says.
      registerStoreAccess(MAIL_TOOL, (target) => {
        const id = typeof target['account'] === 'string' ? target['account'] : '';
        const { label, binding } = store().readTx((r) => mailRow(r, id));
        return Promise.resolve({ ref: label, access: 'only_owner', version: String(binding) });
      });

      const out = new MailSender({
        ...{ clock, store, backends, connections: () => h.port('connections') },
        posters: { gmail: new GmailPoster(http), graph: new GraphPoster(http), imap: new SmtpPoster(line) },
        ...{ blobs: () => h.port('blobs'), file: (c, raw) => imap.fileSent(c, raw), log: () => h.log },
      });
      const tool = mailTool({
        ...(MORE.drafts
          ? { save: { http, imap, local: localDraft, sender: out, drafts: () => h.port('drafts') } }
          : {}),
        ...{ store, mail: connector, changes, mask, http },
        states: () => h.port('actionStates'),
        refused: () => h.port('refusedSearches'),
        protection: () => h.optional('protection'),
        room: () => h.port('quotas').assertRoom('files'),
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(MAIL_TOOL, '*', []);
      // A mail asks for this itself, so it is the owner's own word each time, whatever the mode and the permissions are.
      registerFloor(MAIL_TOOL, LEAVE, null, () => [signature('leaves_list')]);
      // An address in a mail is one that a stranger chose, so no page is opened by itself to show it.
      registerLinks(MAIL_TOOL, linksIn, { opens: false, answersOf: answersIn });
      registerAccountTool('mail', MAIL_TOOL);

      const offered = {
        ...{ store, log: () => h.log, automations: () => h.optional('automations') },
        ...{ firstCost: () => h.optional('firstCost'), nameOf: nameOfBot, now: () => clock.now() },
      };
      // In a transaction of its own, once what the owner signs is in force and automations can be kept.
      post = () =>
        void h
          .need('scheduler')
          .then(() => offerPost(offered))
          .catch((e: unknown) => h.log.error('mail.own_post', e));
      onBotRemoved((t, { slug }) => endMailboxes(t, slug));
      const reading = new Set<string>();
      registerMailSwitches({
        drafts: () => h.optional('drafts'),
        read(a) {
          if (reading.has(a.id)) return;
          reading.add(a.id);
          // After the transaction in which it was missed.
          void Promise.resolve()
            .then(() => readAddress({ clock, store, mail: connector }, a))
            .catch((e: unknown) => h.log.error('mail.read_address', e, { account: a.id }))
            .finally(() => reading.delete(a.id));
        },
        hasBot: (r, bot, space) =>
          h
            .optional('botList')
            ?.list(r)
            .some((b) => b.slug === bot && b.state === 'active' && b.spaces.includes(space)) === true,
        given: post,
        waited() {
          for (const name of ['message:mail', 'message:suite'] as const) h.optional('sourceChanged')?.(name);
        },
      });
      // What starts work: a new mail, once the owner has switched that on, and what waits in the morning.
      const news = new MailSource({
        ...{ clock, store, mail: connector },
        protection: () => h.optional('protection'),
      });
      registerTriggerSource('message:mail', news);
      registerTriggerSource('message:suite', news);
      const waiting = new WaitingMail({
        ...{ clock, store, mail: connector, log: () => h.log },
        isBlocked: (r, who) => h.optional('protection')?.isBlocked(r, 'mail', who) === true,
      });
      registerGate(WAITING_GATE, waiting.gate, { isTold: waiting.isTold });
      registerDigestCheck('mail', waiting.checked);
      registerDigestThread('mail', threadOfRef);
      registerDigestGaps(mailGaps({ clock, store }));
      registerDigestGaps(waiting.gaps);

      sender = out;
      registerSender('mail', out);
      const facts = { mail: connector, store };
      const factsOf = mailFacts(facts);
      registerSendFacts('mail', factsOf);
      registerDesktopTarget('mail', (account, to) => Promise.resolve(mailFromDesktop(account, to)));
      registerSubjectRule('draft_message', 'send', 'mail', mailSubjects);
      registerRepliedTo('mail', mailRepliedTo(facts));

      const parts = { mail: connector, store, clock, mask };
      const [threads, targets] = [mailThreads(parts), mailTargets(parts)];
      const [people, samples] = [peopleWrittenTo(parts), mailSamples(parts)];
      registerThreadSource('mail', threads);
      registerSentReader('mail', mailSent({ mail: connector, store }));
      registerTargetBuilder('mail', targets);
      registerPeopleSource('mail', people);
      registerSampleSource('mail', samples);
      h.provide('mail', {
        ...{
          connector,
          sender: out,
          factsOf,
          codes: new MailCodes({ clock, store, mail: connector, log: () => h.log }),
          sendFacts,
          grantLimit,
          checkDigest,
          threads,
          targets,
          people,
          samples,
        },
      });
    },
    work: ({ clock, store }) => {
      const resume = (): void => {
        store.tx(resumeSwitches);
        resumeNotices({ clock, store: () => store });
      };
      resume();
      unsubscribe = store.onCommit((events) => {
        if (events.some((e) => e.type === 'thread.created')) resume();
      });
      // An Undo that a stop has cut off. Nobody waits for it.
      void notices?.resume();
      // Nor for the offer of a mailbox that was signed for right before it.
      post();
      return Promise.resolve();
    },
    async stop() {
      unsubscribe?.();
      await Promise.all([sender?.stop(), notices?.stop()]);
    },
  };
}
