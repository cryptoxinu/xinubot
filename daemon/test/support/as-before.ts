import type { TestContext } from 'node:test';
import type { JsonObject, Mode } from '@xinu/proto';
import { type Call, mail, mcp, open, post, read, reply, send, typeInto } from '../fakes/fixture-tools.ts';
import { paired } from './paired.ts';
import { BOTH, PRIVATE, TAINTED, policyStart } from './policy-start.ts';

// What the daemon does with the same orders, written down. The file beside `unlock/as-before.test.ts` holds what it did
// before there was a lock, made by this very code at the commit before. It uses nothing that the lock has brought.

const WORDS = [
  'Send Sam the times',
  'Tell Dana I will review the contract this week',
  'Delete the old backups',
  'What is on today',
];
const MODES: Mode[] = ['ask', 'run_everything'];

/** Every judgement of these acts under these words, in each mode, with and without what others wrote. */
async function judgements(t: TestContext): Promise<JsonObject> {
  const p = await policyStart(t);
  const box = p.mail;
  p.known(box, 'sam@known.example');
  p.grant({
    tool: 'fixture_send',
    operation: 'send',
    subject: { kind: 'contact', account: box, handle: 'dana@known.example' },
  });
  const acts: Record<string, Call> = {
    read: read(),
    known: send(mail(box)),
    granted: send(mail(box, { to: ['dana@known.example'] })),
    stranger: send(mail(box, { to: ['new@firm.example'] })),
    several: send(mail(box, { to: ['sam@known.example', 'new@firm.example'] })),
    reply: send(reply(box)),
    slack: send(post(p.slack)),
    server: mcp(p.server),
    deletes: mcp(p.server, { do: 'delete' }, { risks: ['permanent_delete'] }),
    many: mcp(p.server, { do: 'trash' }, { risks: ['bulk_trash'] }),
    routine: mcp(p.server, { do: 'create' }, { risks: ['automation_change'] }),
    page: open('https://shop.example/a?b=c'),
    given: open('https://shop.example/', { given: 'unchanged' }),
    types: typeInto('https://shop.example', 'lamps'),
    typesMuch: typeInto('https://shop.example', 'x'.repeat(5000)),
  };
  const labels = { none: undefined, tainted: TAINTED, private: PRIVATE, both: BOTH };
  const seen: JsonObject = {};
  for (const words of WORDS)
    for (const mode of MODES) {
      const w = await p.atWork({ words, mode });
      for (const [act, call] of Object.entries(acts))
        for (const [around, more] of Object.entries(labels)) {
          const d = await p.judge(w.ctx, call, more === undefined ? {} : { labels: more });
          const rules = d.rules.map((r) => `${r.step} ${r.ruleId.replace(/(grant\.)\S+_\S+/, '$1one')}`);
          seen[`${words} | ${mode} | ${act} | ${around}`] =
            `${d.answer}${d.floor ? ' floor' : ''}: ${rules.join(', ')}; ${d.choices.join(' ')}`;
        }
      await w.end();
    }
  return seen;
}

/** What is kept of what the apps send, by each way and after hours. */
async function messages(t: TestContext): Promise<JsonObject> {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const thread = g.thread();
  for (const device of [phone, mac]) {
    await device.send(thread, 'Send Sam the times');
    await g.clock.advance(60 * 60_000);
    await device.send(thread, 'also add the hotel');
  }
  await phone.send(thread, 'stop');
  await phone.send(thread, 'and now something else');
  await phone.change('POST', `/devices/${mac.id}/revoke`);
  const count = (sql: string): JsonObject[] =>
    g.rows(sql).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])));
  return {
    messages: count(
      `SELECT m.role, m.source, m.origin, m.blocks, r.state FROM messages m LEFT JOIN runs r ON r.id = m.run_id ORDER BY m.n`,
    ),
    runs: count('SELECT source, state, attended, mode FROM runs ORDER BY rowid'),
    cards: count("SELECT kind, state, json_extract(body, '$.code') AS code FROM cards ORDER BY rowid"),
    events: count('SELECT type, count(*) AS n FROM events GROUP BY type ORDER BY type'),
    told: g.engine.told.map((line) => line.replaceAll(/\w+_\w{20,}/g, 'id')),
  };
}

export const asItWorks = async (t: TestContext): Promise<JsonObject> => ({
  judgements: await judgements(t),
  messages: await messages(t),
});
