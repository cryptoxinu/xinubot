import type { SendTarget } from '@xinu/proto';
import { registerConnection } from '../../connections/registry.ts';
import { registerDesktopTarget, registerSystemJob } from '../../engine/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerSendFacts } from '../../outbound/facts.ts';
import { registerSender } from '../../outbound/senders.ts';
import {
  registerFacts,
  registerFloor,
  registerHelperGated,
  registerNames,
  registerSubjectRule,
  signature,
} from '../../policy/index.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { registerSampleSource, registerTargetBuilder, registerThreadSource } from '../../voices/ports.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerLinks } from '../../web/address-record.ts';
import { AccountWork } from '../shared/account-work.ts';
import type { CodeReader } from '../shared/codes.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { TextCodes } from './codes.ts';
import { TextConnector } from './connector.ts';
import { textDescriptor } from './descriptor.ts';
import { APPLE_MESSAGES, isText, membersDigest, people } from './members.ts';
import { TEXT_WORK, scheduledText } from '../../policy/text-work.ts';
import { mountOrders, orderJobs } from './order-routes.ts';
import { resolved } from './orders.ts';
import { lookForHandoffs } from './seen.ts';
import { TextSender, textFacts, textSubjects } from './send.ts';
import { TextSource } from './source.ts';
import { TEXTS_TOOL, linksIn, textsTool } from './tool.ts';
import { textSamples, textTargets, textThreads } from './voices.ts';

declare module '../../host.ts' {
  interface PortMap {
    /** The sign-in codes in the owner's texts, for the module that fills them in (L18b). No tool has it. */
    textCodes: CodeReader;
    /** What reads the texts, for the wiki (L38c). */
    texts: { connector: TextConnector };
  }
}

/** The app signs this revision even when the owner's order answers the question (R-708). */
export function registerTextSignature(): void {
  registerHelperGated('draft_message', 'send', APPLE_MESSAGES);
  registerFloor('draft_message', 'send', APPLE_MESSAGES, () => [signature('text_signature')]);
}

/**
 * The owner's texts in Messages on this Mac (L23). Xinu Host reads and sends them; without its rights every other part goes
 * on, and a text opens in the owner's own Messages instead. Each text is signed by itself.
 */
export function appleMessagesModule(sessions: 'ownerSessions' | null): DaemonModule {
  let start: (() => () => void) | undefined;
  let stop: (() => void) | undefined;
  return {
    name: 'apple-messages',
    core: false,
    requires: ['policy', 'ownerOrder', 'toolRegistry', 'redactor', 'helper'],
    wants: ['connections', 'refusedSearches', 'people', 'handoffs', ...(sessions === null ? [] : [sessions])],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const log = () => h.log;
      const helper = () => h.port('helper');
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const work = new AccountWork({ clock, store, connections: () => h.port('connections') });
      const texts = new TextConnector({ store, helper, work });
      registerConnection(textDescriptor(texts));
      h.provide('texts', { connector: texts });

      const tool = textsTool({
        ...{ store, texts, mask, people: () => h.optional('people') },
        refused: () => h.port('refusedSearches'),
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(TEXTS_TOOL, '*', []);
      registerLinks(TEXTS_TOOL, linksIn, { opens: false });
      registerAccountTool(APPLE_MESSAGES, TEXTS_TOOL);
      registerTriggerSource('message:apple_messages', new TextSource({ clock, store, texts, mask }));

      registerSender(APPLE_MESSAGES, new TextSender({ store, helper, texts, clock }));
      registerNames(APPLE_MESSAGES, (_, account) => texts.groupNames(account));
      registerSendFacts(
        APPLE_MESSAGES,
        textFacts({ store, texts }, (r) => sessions !== null && h.optional(sessions)?.isOn(r) === true),
      );
      registerSubjectRule('draft_message', 'send', APPLE_MESSAGES, textSubjects);
      registerTextSignature();
      const voices = { clock, store, texts, mask };
      registerThreadSource(APPLE_MESSAGES, textThreads(voices));
      const targets = textTargets(voices);
      mountOrders(h);
      const jobs = orderJobs(h, texts);
      start = jobs.start;
      registerSystemJob('texts.orders', 'every@1m', jobs.update);
      if (TEXT_WORK.open) {
        targets.resolved = async (target, by, brief, verbatim) => {
          const scheduled = isText(target)
            ? h.store.readTx((r) => scheduledText(r, by.runId, target, clock.now()))
            : null;
          if (scheduled) return scheduled.exactText;
          try {
            await resolved(h, texts, target, by, brief, verbatim);
          } catch (e) {
            h.log.error('texts.offer', e, { run: by.runId });
          }
          return undefined;
        };
      }
      registerTargetBuilder(APPLE_MESSAGES, targets);
      registerSampleSource(APPLE_MESSAGES, textSamples(voices));
      registerDesktopTarget(APPLE_MESSAGES, async ({ id }, to): Promise<SendTarget | null> => {
        const [chat, ...more] = await texts.with(texts.row(id), to);
        if (chat === undefined || more.length > 0) return null;
        return {
          ...{ channel: 'text', account: id, chat: chat.chat, participants: people(chat.members) },
          ...{ membersDigest: membersDigest(chat.members), attachments: [] },
        };
      });

      h.provide('textCodes', new TextCodes({ clock, store, texts, log }));
      h.extend('healthParts', (health) =>
        health.also(() =>
          h.optional('handoffs') === null
            ? [
                {
                  component: 'texts.handoffs',
                  state: 'degraded',
                  detail: 'Sending drafts is off. I cannot check whether you sent a draft in Messages.',
                },
              ]
            : [],
        ),
      );
      registerSystemJob('texts.handoffs', 'every@1m', async () => {
        const handoffs = h.optional('handoffs');
        if (handoffs !== null) await lookForHandoffs({ store, texts, handoffs: () => handoffs, log });
      });
    },
    work() {
      stop ??= start?.();
      return Promise.resolve();
    },
    stop() {
      stop?.();
      stop = undefined;
      return Promise.resolve();
    },
  };
}
