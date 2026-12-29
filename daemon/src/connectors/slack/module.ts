import type { JsonObject, SlackTarget, Subject } from '@xinu/proto';
import { registerConnection, registerGuide } from '../../connections/registry.ts';
import { slackGuide } from '../../connections/guides/slack.ts';
import { findRow } from '../../connections/rows.ts';
import { byOwner, onActionState } from '../../engine/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerSendFacts } from '../../outbound/facts.ts';
import { registerSender } from '../../outbound/senders.ts';
import {
  registerFacts,
  registerFloor,
  registerNames,
  registerRepliedTo,
  registerSubjectRule,
  signature,
  term,
} from '../../policy/index.ts';
import { protectionPorts } from '../../protection/open.ts';
import { registerGate } from '../../scheduler/registries.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { registerDigestCheck, registerDigestGaps, registerDigestThread } from '../../tools/cards/digest.ts';
import { SLACK_TOOL, slackTool } from '../../tools/slack/index.ts';
import { registerSampleSource, registerTargetBuilder, registerThreadSource } from '../../voices/ports.ts';
import { registerStated } from '../../voices/stated.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import { sourceRef } from '../shared/handles.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { registerSentReader } from '../shared/sent.ts';
import { accessOf, registerSlackSettings, setAccess } from './access.ts';
import { namesSeen } from './audience-record.ts';
import { SlackApi } from './api.ts';
import { READ_SCOPES, WRITE_SCOPES, slackDescriptor } from './descriptor.ts';
import { SlackUnread, UNREAD_GATE, threadOfRef } from './digest.ts';
import { SlackConnector, slackRow } from './index.ts';
import { linksIn } from './links.ts';
import { readingHealth } from './oldest.ts';
import { SlackSender } from './send.ts';
import { slackSent } from './sent.ts';
import { SlackSource } from './source.ts';
import { slackStated } from './stated.ts';
import { broadcastsIn } from './text.ts';
import { slackSamples, slackTargets, slackThreads } from './voices.ts';

/** What this part gives to others. */
export interface SlackPort {
  connector: SlackConnector;
  /** For the one way out of the daemon, and for nobody else: it asks nobody. */
  sender: SlackSender;
  unread: SlackUnread;
  /** For the writer of drafts. */
  threads: ReturnType<typeof slackThreads>;
  targets: ReturnType<typeof slackTargets>;
  samples: ReturnType<typeof slackSamples>;
}
declare module '../../host.ts' {
  interface PortMap {
    slack: SlackPort;
  }
}

const SEND = ['draft_message', 'send', 'slack'] as const;
const textOf = (payload: Uint8Array): string => new TextDecoder().decode(payload);
/** Keep the channel first for ordinary grants. A reply can also be bound to its exact thread. */
export function slackSubjects(target: JsonObject, payload: Uint8Array): Subject[] {
  if (broadcastsIn(textOf(payload)).length > 0) return [];
  const { account, conversation, threadTs } = target as unknown as SlackTarget;
  const room = { kind: 'conversation' as const, account, conversation };
  return threadTs === undefined ? [room] : [room, { ...room, conversation: `${conversation}/${threadTs}` }];
}

/** The owner's Slack: read, searched, gathered into a digest, and posted to after a yes. Nothing of it is there before a sign-in. */
export function slackModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}): DaemonModule {
  let sender: SlackSender | null = null;
  return {
    name: 'slack',
    core: false,
    requires: ['policy', 'toolRegistry', 'redactor', 'grants'],
    wants: ['connections', 'guardedDialer', 'refusedSearches', ...protectionPorts()],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const connections = () => h.port('connections');
      const slack = new SlackConnector({
        clock,
        store,
        connections,
        mask,
        api: new SlackApi({ http, clock }),
      });
      const waited = (): void => h.optional('sourceChanged')?.('message:slack');

      const unread = new SlackUnread({ clock, store, slack, log: () => h.log });
      registerGuide(slackGuide([...READ_SCOPES, ...WRITE_SCOPES]));
      registerConnection(
        slackDescriptor({ clock, slack, mask, waited, forget: unread.forget, ask: () => connections().ask }),
      );
      registerSlackSettings({ clock, waited });

      registerGate(UNREAD_GATE, unread.gate, { isTold: unread.isTold });
      registerDigestCheck('slack', unread.checked);
      registerDigestThread('slack', threadOfRef);
      registerDigestGaps(unread.gaps);
      registerTriggerSource(
        'message:slack',
        new SlackSource({
          ...{ clock, store, slack },
          protection: () => h.optional('protection'),
        }),
      );
      h.extend('healthParts', (parts) =>
        parts.also(() => store().readTx((r) => readingHealth(r, clock.now())), ['reading']),
      );

      const tool = slackTool({
        ...{ store, slack, unread, refused: () => h.port('refusedSearches') },
        protection: () => h.optional('protection'),
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(SLACK_TOOL, '*', []);
      // An address in a message is one that somebody else chose, so no page is opened by itself to show it.
      registerLinks(SLACK_TOOL, linksIn, { opens: false });
      registerAccountTool('slack', SLACK_TOOL);
      registerSentReader('slack', slackSent({ store, slack }));

      const record = { clock, store, grants: () => h.port('grants') };
      sender = new SlackSender({ ...record, slack, connections });
      registerSender('slack', sender);
      registerStated('slack', slackStated);
      registerSendFacts('slack', (target, text) => {
        if (target.channel !== 'slack') return Promise.resolve({});
        const { account, conversation } = target;
        const place = target as unknown as JsonObject;
        return Promise.resolve({
          recipients: [{ account, handle: conversation }],
          // Whoever is in a conversation can have joined to be written to, so nobody counts as having asked first.
          ...{ repliedTo: [], destination: sourceRef(account, conversation), ownRecords: [] },
          shown: store().readTx((r) => slackStated(r, place, text).facts),
        });
      });
      registerRepliedTo('slack', () => Promise.resolve([]));
      registerNames('slack', namesSeen);
      registerSubjectRule(...SEND, slackSubjects);
      registerFloor(...SEND, ({ target, payload }) => {
        const { account, conversation } = target as unknown as SlackTarget;
        const isFirst = store().readTx((r) => accessOf(r, slackRow(r, account), conversation) !== 'write');
        return [
          // The first signature there lets bots draft and post there from then on (rule 18).
          ...(isFirst ? [signature('more_authority')] : []),
          ...(broadcastsIn(textOf(payload)).length > 0 ? [term('several_people')] : []),
        ];
      });
      // The yes itself opens the conversation, in its own transaction, whatever becomes of the post (rule 18, R-123).
      onActionState('draft_message', 'send', (t, a, from) => {
        if (from !== 'proposed' || a.state !== 'approved' || !byOwner(a)) return;
        const { channel, account, conversation } = a.target as unknown as SlackTarget;
        const row = channel === 'slack' ? findRow(t, account) : null;
        // Whoever has closed it before has the last word.
        if (row !== null && accessOf(t, row, conversation) === 'read')
          setAccess(t, clock, account, conversation, 'write');
      });

      const parts = { ...record, slack };
      const [threads, targets, samples] = [slackThreads(parts), slackTargets(parts), slackSamples(parts)];
      registerThreadSource('slack', threads);
      registerTargetBuilder('slack', targets);
      registerSampleSource('slack', samples);
      h.provide('slack', { connector: slack, sender, unread, threads, targets, samples });
    },
    async stop() {
      await sender?.stop();
    },
  };
}
