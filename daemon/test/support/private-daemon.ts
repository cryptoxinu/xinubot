import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { automationApp } from './automation-app.ts';
import { page, startFixtureWeb } from './fixture-web.ts';
import { calls } from './loop-lab.ts';
import { LONG } from './pages.ts';
import type { Turn } from './scripted-provider/script.ts';
import { wholeDaemon } from './whole-daemon.ts';

/** A call of a tool that is found by its name. */
export const tool = (name: string, operation: string, args: JsonObject = {}): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name, operation, args } });
export const schedule = (operation: string, args: JsonObject = {}): Turn => tool('schedule', operation, args);
export const QUIET: JsonObject = { language: 'sh', source: 'echo \'{"result":"nothing"}\'' };

/** The whole daemon with the phone that has a private talk, and another phone that does not see it. */
export async function privateDaemon(
  t: TestContext,
  turns: Parameters<typeof wholeDaemon>[1],
  o: Parameters<typeof wholeDaemon>[2] = {},
) {
  const web = await startFixtureWeb(t);
  for (const name of ['shop', 'second']) web.set(`example.org/${name}`, { body: page(`The ${name}`, LONG) });
  const d = await wholeDaemon(t, turns, { ...o, web });
  for (const part of o.missing === 'scheduler' ? ['bots'] : ['scheduler', 'triggers'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const [open, own] = [await d.thread(), await d.thread()];
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  const slugs = async (app: ReturnType<typeof automationApp>): Promise<string[]> =>
    (await app.all()).map((a) => a.slug);
  return {
    ...{ d, web, other, open, own },
    says: async (thread: string, text: string): Promise<string> => d.ask(thread, text),
    row: (slug: string) => d.rows('SELECT * FROM automations WHERE slug = ?', slug)[0],
    /** Which of the two phones has it on its list. */
    listed: async (slug: string): Promise<boolean[]> =>
      Promise.all([d.phone, other].map(async (x) => (await slugs(automationApp(x))).includes(slug))),
    /** What the last call gave back to the model. */
    back: (): string => d.script.seen.at(-1)?.blocks.at(-1)?.body ?? '',
    log: (): string => d.lines.slice(-8).join(''),
  };
}
