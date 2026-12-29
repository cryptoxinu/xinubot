import assert from 'node:assert/strict';
import type {
  AutomationPutAnswer,
  AutomationRef,
  AutomationView,
  AutomationsAnswer,
  Json,
  JsonObject,
  ReminderAnswer,
  UpcomingAnswer,
} from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Automation } from '../../src/scheduler/automation.ts';
import type { ScriptedDevice } from './scripted-client.ts';

/** Each signature is an operation of its own, as in the app, also after a new start. A repeat sends the same body again. */
let signed = 0;

/** What an app does with work that begins by itself: every one of its routes, over HTTP, with the fields of the contract. */
export function automationApp(phone: ScriptedDevice, bot = 'primary') {
  const path = (a: { bot?: string; slug: string }, act = ''): string =>
    `/automations/${a.bot ?? bot}/${a.slug}${act}`;
  const app = {
    list: async () => (await phone.call('GET', '/automations')) as unknown as AutomationsAnswer,
    all: async () => (await app.list()).automations,
    one: async (slug: string): Promise<AutomationView> =>
      (await app.all()).find((a) => a.slug === slug) ?? assert.fail(`there is no ${slug}`),
    put: async (a: Automation) => {
      const body = { automation: a as unknown as Json };
      return (await phone.change('PUT', path(a), body)) as unknown as AutomationPutAnswer;
    },
    /**
     * Saves one and turns it on, which saving alone never does, and fails when it is not on afterwards: a test that nothing
     * came of it would say nothing. One for a single time may be over by then, and has run.
     */
    on: async (a: Automation) => {
      await app.put(a);
      const { waiting, again } = await app.one(a.slug);
      await app.enable((waiting ?? again)?.ref ?? assert.fail(`${a.slug} cannot be turned on`));
      const { enabled, last } = await app.one(a.slug);
      assert.ok(enabled || last !== undefined, `${a.slug} is not on`);
    },
    signed: (items: AutomationRef[], purpose: 'enable' | 'restore' = 'enable'): JsonObject => ({
      clientOpId: `${purpose}-${sha256Hex(JSON.stringify([++signed, items])).slice(0, 32)}`,
      authority: phone.own({
        kind: 'automation',
        items: items as unknown as Json,
        purpose,
      }) as unknown as Json,
    }),
    enable: (...items: AutomationRef[]) => phone.call('POST', '/automations/enable', app.signed(items)),
    /** One signature over everything that rests since a restore. */
    restore: (...items: AutomationRef[]) =>
      phone.call('POST', '/automations/enable', app.signed(items, 'restore')),
    state: (slug: string, state: 'pause' | 'disable' | 'ask_first') =>
      phone.change('POST', path({ slug }, '/state'), { state }),
    run: (slug: string) => phone.change('POST', path({ slug }, '/run')),
    remind: async (body: JsonObject) =>
      (await phone.change('POST', '/reminders', { bot, ...body })) as unknown as ReminderAnswer,
    reminder: async (slug: string, body: JsonObject) =>
      (await phone.change('POST', `/reminders/${bot}/${slug}/state`, body)) as unknown as ReminderAnswer,
    upcoming: async () =>
      ((await phone.call('GET', '/reminders/upcoming?limit=20&days=30')) as unknown as UpcomingAnswer)
        .firings,
  };
  return app;
}
