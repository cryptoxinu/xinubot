import { onActionState, onRunEnd } from '../engine/registry.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts, registerFloor, registerSubjectRule } from '../policy/index.ts';
import { term } from '../policy/asks.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { errandTool } from '../tools/errand/errand-tool.ts';
import { answered } from './card-answers.ts';
import { onRelease, onRunEnd as runEnded, onSigned, onStop, redraw, takesOut } from './flow.ts';
import { FormsKey } from './key.ts';
import { onChatAnswers } from './chat-cards.ts';
import { chatReader } from './chat-reader.ts';
import { pageReader } from './page-reader.ts';
import { type ErrandParts, TOOL } from './parts.ts';
import { FORMS } from './open.ts';
import { errandsWhere } from './store.ts';
import { mountErrands } from './routes.ts';
import { Errands } from './service.ts';
import { registerTakesOut } from './withdraw.ts';

/** What the owner signs for one form names the digest of its record and nothing else (R-616). */
const SHA = /^[0-9a-f]{64}$/;

/** Web forms that a bot fills in and sends for the owner, by one sheet that they sign (L46a). `isOpen`: for a test. */
export function errandsModule({ isOpen = FORMS.open }: { isOpen?: boolean } = {}): DaemonModule {
  let begin = (): Promise<void> => Promise.resolve();
  let end = (): void => undefined;
  return {
    name: 'errands',
    core: false,
    requires: [
      ...(['toolRegistry', 'mandates', 'grants', 'signals', 'blobs'] as const),
      ...(['secretSource', 'secretCarrier', 'newLogins', 'ownerOrder'] as const),
    ],
    wants: ['browser', 'trackers', 'answers', 'addressRecord'],
    wire(h) {
      const { clock } = h;
      const p: ErrandParts = {
        ...{ clock, newId: idMaker(clock), log: () => h.log, store: () => h.store },
        ...{ blobs: () => h.port('blobs'), browser: () => h.port('browser') },
        ...{ mandates: () => h.port('mandates'), grants: () => h.port('grants') },
        ...{ answers: () => h.port('answers'), trackers: () => h.port('trackers') },
        signals: () => h.port('signals'),
        logins: () => h.optional('newLogins'),
        reads: pageReader(callParts(h, 'background')),
        chats: chatReader(callParts(h, 'background')),
        key: new FormsKey({
          ...{ clock, store: () => h.store },
          secrets: () => ({
            get: (name) => h.port('secretSource').get(name),
            put: (name, value) => h.port('secretCarrier').put(name, value),
          }),
        }),
        hasTab: (id) => errands.tabs.has({ id }),
        forget: (id) => {
          errands.tabs.forget(id);
        },
      };
      const errands: Errands = new Errands(p);
      if (isOpen)
        h.extend('toolRegistry', (r) =>
          r.register(
            errandTool({
              parts: p,
              errands,
              addresses: () => h.port('addressRecord'),
              ownerOrder: () => h.port('ownerOrder'),
            }),
          ),
        );
      registerFacts(TOOL, 'open', ['address']);
      registerFacts(TOOL, '*', []);
      for (const op of ['fill', 'operate', 'step', 'submit', 'say'])
        registerSubjectRule(TOOL, op, null, ({ digest }) =>
          typeof digest === 'string' && SHA.test(digest) ? [{ kind: 'errand', digest }] : [],
        );
      // The last press is asked for in every mode, unless the box was ticked on the sheet for this very record (rule 13).
      registerFloor(TOOL, 'submit', null, () => [term('errand')]);
      for (const op of ['fill', 'operate', 'step', 'submit', 'say']) onActionState(TOOL, op, onRelease(p));
      onRunEnd((t, runId) => runEnded(p, t, runId));
      registerTakesOut(takesOut(p));
      onChatAnswers(p);
      onCardAnswer('errand', (t, card, answer, c) => answered(p, t, card, answer, c, isOpen));
      h.extend('mandates', (m) => {
        if (isOpen) m.onSigned((t) => onSigned(p, t));
        m.onStop((t, mandateId) => {
          onStop(p, t, mandateId);
          return undefined;
        });
      });
      mountErrands(() => clock.now());
      begin = async () => {
        // A sheet that waits is drawn and changed by it. Every other form asks for it when it begins.
        if (h.store.readTx((r) => errandsWhere(r, "state = 'waiting_owner'")).length > 0)
          await p.key.load().catch((e: unknown) => {
            h.log.error('errands.key', e);
          });
        end = h.store.onCommit((events) => {
          // A purge tells nobody which rows it took.
          errands.tabs.sweep();
          if (!p.key.isThere || !events.some((e) => e.type === 'mandate.changed')) return;
          try {
            h.store.tx((t) => redraw(p, t));
          } catch (e) {
            h.log.error('errands.redraw', e);
          }
        });
      };
    },
    work() {
      return begin();
    },
    stop() {
      end();
      return Promise.resolve();
    },
  };
}
