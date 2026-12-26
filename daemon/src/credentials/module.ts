import type {
  FillAnswer,
  Json,
  Operation,
  SignedOperation,
  StageAnswer,
  StageFieldRequest,
  StageRequest,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { mountTransient } from '../gateway/mount.ts';
import { type RouteInput, mount } from '../routes.ts';
import { Fill } from './fill.ts';
import { SignIns } from './sign-ins.ts';

/** The hands that type a login of the owner's into the page it belongs to (L18a). It has no store and makes no choice. */
export function credentialsModule(): DaemonModule {
  let signIns: SignIns | null = null;
  let unhook: (() => void) | null = null;
  return {
    name: 'credentials',
    core: false,
    requires: ['signInBrowser', 'audit'],
    wire(h) {
      const browser = () => h.port('signInBrowser');
      const all = (): SignIns => {
        signIns ??= new SignIns({
          ...{ clock: h.clock, log: h.log, store: () => h.store, helper: () => h.optional('helper') },
          audit: () => h.port('audit'),
          fill: new Fill({ browser: browser(), clock: h.clock }),
          tabOf(card) {
            const id = browser().challenges.ofCard(card);
            return browser().tabs.all.find((o) => o.id === id) ?? null;
          },
          siteOf: (tab) => browser().siteOf(tab),
          lighten: (tab, { back }) => {
            browser().lighten(tab, back);
          },
        });
        return signIns;
      };
      const ok = <T>(response: unknown): { status: number; response: T } => ({
        ...{ status: 200, response: response as T },
      });

      mount<RouteInput<StageRequest>, StageAnswer>('POST /accounts/{id}/stage', {
        prepare: ({ params, body }, c) => all().begin(params['id'] ?? '', body.card, body.from, c.deviceId),
        handle: (_t, _q, _c, made) => ok(made),
      });
      // The token that the owner signs goes to their device and is kept nowhere, so no repeat can be told it again.
      mountTransient<RouteInput<StageFieldRequest>>('POST /secrets/stage/{stageId}/{field}', {
        async run({ params, body }, c) {
          const { deviceId } = c;
          return ok<Json>(
            await all().put(params['stageId'] ?? '', params['field'] ?? '', body.value, deviceId),
          );
        },
        present: () => {
          throw new XinuError('conflict', 'this field was taken already', { reason: 'told_once' });
        },
      });
      mount<RouteInput<Operation>, object>('DELETE /secrets/stage/{stageId}', {
        prepare: ({ params }, c) => all().cancel(params['stageId'] ?? '', c.deviceId),
        handle: () => ok({}),
      });
      mount<RouteInput<SignedOperation>, FillAnswer>('POST /accounts/{id}/fill', {
        prepare({ params, body }, c) {
          const { signed } = c;
          if (signed?.kind !== 'site_fill')
            throw new XinuError('approval_mismatch', 'the signature is for another kind of act');
          return all().fill(params['id'] ?? '', signed, body.authority, c.deviceId);
        },
        handle: (_t, _q, _c, made) => ok(made),
      });
    },
    work(h) {
      unhook ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.paused')) void signIns?.endAll();
      });
      return Promise.resolve();
    },
    async stop() {
      unhook?.();
      unhook = null;
      await signIns?.endAll();
    },
  };
}
