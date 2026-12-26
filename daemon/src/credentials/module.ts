import type {
  Json,
  JsonObject,
  Operation,
  SignedOperation,
  StageFieldRequest,
  StageRequest,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { mountTransient } from '../gateway/mount.ts';
import { type RouteInput, mount } from '../routes.ts';
import { Fill } from './fill.ts';
import { SignIns } from './sign-ins.ts';

/** So long the answer waits for the site. After that the same request asks again how it went. */
const LONGEST_MS = 90_000;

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
          signedIn: (tab) => {
            browser().challenges.signedIn(tab.id);
          },
        });
        const made = signIns;
        browser().challenges.onEnd((tab, end) => {
          made.cardEnded(tab, end);
        });
        return signIns;
      };
      const ok = <T>(response: unknown): { status: number; response: T } => ({
        ...{ status: 200, response: response as T },
      });

      // The names of a stage and its address are kept nowhere. Whoever did not get the answer begins once more, and the
      // new stage takes the place of that one.
      mountTransient<RouteInput<StageRequest>>('POST /accounts/{id}/stage', {
        run: async ({ params, body }, c) =>
          ok<Json>(await all().begin(params['id'] ?? '', body.card, body.from, c.deviceId)),
        present: () => {
          throw new XinuError('conflict', 'this sign-in was begun already', { reason: 'told_once' });
        },
      });
      // The token that the owner signs goes to their device and is kept nowhere, so no repeat can be told it again. How a
      // code went can be told: it stands in the row of the sign-in.
      mountTransient<RouteInput<StageFieldRequest>>('POST /secrets/stage/{stageId}/{field}', {
        async run({ params, body }, c) {
          const { deviceId } = c;
          const op = {
            deviceId,
            clientOpId: body.clientOpId,
            route: 'POST /secrets/stage/{stageId}/{field}' as const,
          };
          const named = (accountId: string): void => {
            h.store.setOp(op, { status: 'code', accountId });
          };
          const [stage, field] = [params['stageId'] ?? '', params['field'] ?? ''];
          return ok<Json>(await all().put(stage, field, body.value, deviceId, named));
        },
        present({ accountId }, c) {
          const result = accountId === undefined ? null : all().answerFor(accountId, c.deviceId);
          if (result !== null) return ok<Json>({ result });
          const reason = accountId === undefined ? 'told_once' : 'under_way';
          throw new XinuError('conflict', 'this field was taken already', { reason });
        },
      });
      mount<RouteInput<Operation>, object>('DELETE /secrets/stage/{stageId}', {
        prepare: ({ params }, c) => all().cancel(params['stageId'] ?? '', c.deviceId),
        handle: () => ok({}),
      });
      // The signature is spent and the sign-in written down in this transaction, and only then it begins.
      mount<RouteInput<SignedOperation>, { attempt: string }>('POST /accounts/{id}/fill', {
        handle(t, { params, body }, c) {
          const { signed } = c;
          if (signed?.kind !== 'site_fill')
            throw new XinuError('approval_mismatch', 'the signature is for another kind of act');
          return ok({ attempt: all().accept(t, params['id'] ?? '', signed, body.authority, c.deviceId) });
        },
        after: ({ attempt }) => all().run(attempt),
        afterMs: LONGEST_MS,
        present: (_t, { attempt }) => all().answer(attempt) as unknown as Json,
      });
    },
    work(h) {
      SignIns.sweep(h.store, h.clock);
      unhook ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'system.paused')) void signIns?.endAll();
        for (const e of events) {
          if (e.type !== 'device.changed') continue;
          const { change, device } = e.payload as { change: string; device: JsonObject };
          if (change === 'revoked') signIns?.deviceEnded(String(device['id']));
        }
      });
      return Promise.resolve();
    },
    async stop() {
      unhook?.();
      unhook = null;
      await signIns?.stop();
    },
  };
}
