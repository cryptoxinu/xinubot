import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { oldBreakCard } from '../support/asked.ts';
import type { Automation } from '../../src/scheduler/automation.ts';
import { registerTriggerSource } from '../../src/scheduler/triggers/port.ts';
import type { Versions } from '../../src/scheduler/versions.ts';
import { forAnswer } from '../../src/tools/cards/answer-time.ts';
import { askOwnerTool } from '../../src/tools/cards/ask-owner.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { Feed } from '../support/triggers-lab.ts';
import { type Alone, HOUR, alone } from './lab.ts';

// What a routine asks while the app is closed (R-707): nothing of it is lost because there is more of it, many make one sound,
// and a question ends with the work that it was asked for.

const ID = { bot: 'primary', slug: 'shop' };
const shop = (o: Partial<Automation> = {}): Automation =>
  automation({ prompt: 'Look at the shop.', why: WHY, trigger: every('0 9 * * *'), ...o });
const asks = (prompt: string, more: Record<string, Json> = {}): Turn =>
  calls({ name: 'ask_owner', args: { op: 'ask', prompt, ...more } });
const result = (seen: Seen): string => seen.blocks.findLast((b) => b.type === 'tool_result')?.body ?? '';
const show = (markdown: string): Turn => calls({ name: 'send_card', args: { op: 'text', markdown } });
// An unattended run delivers its answer on a card, even when the owner has just answered its question.
const shown = (x: Alone, id: string) =>
  x.d
    .rows("SELECT body ->> 'markdown' AS text FROM cards WHERE run_id = ? AND kind = 'text'", id)
    .map((c) => c['text']);

function desk(x: Alone) {
  const { d } = x;
  const runs = () => d.rows("SELECT id, state, needs FROM runs WHERE source = 'automation' ORDER BY rowid");
  const open = (kind: string) =>
    d.rows('SELECT id, run_id, body FROM cards WHERE kind = ? AND state = ? ORDER BY rowid', kind, 'open');
  /** The run that this begins rests in this state. */
  const rests = async (state: string, begin: (before: number) => unknown): Promise<string> => {
    const { length } = runs();
    await begin(length);
    await until(
      `it is ${state}`,
      () => {
        const now = runs()[length]?.['state'];
        return (
          now === state || (typeof now === 'string' && !['queued', 'running', 'needs_owner'].includes(now))
        );
      },
      60_000,
    ).catch(() => assert.fail(x.why()));
    assert.equal(runs()[length]?.['state'], state, x.why());
    return String(runs()[length]?.['id']);
  };
  return {
    ...{ runs, open },
    /** Something starts it. */
    fires: (key: string, state: string): Promise<string> =>
      rests(state, () => {
        d.store.tx((tx) => d.host.port('fire')(tx, ID, { key, labels: NO_LABELS }));
      }),
    /** Its next time comes. */
    comes: (state: string): Promise<string> =>
      rests(state, async (before) => {
        await x.due('shop');
        // A jump past the wake timer can leave this firing in the scheduler's catch-up period.
        await x.reaches('the scheduled run starts', () => runs().length > before);
      }),
    lines: (code: string): string[] =>
      d
        .rows(
          "SELECT body ->> '$.text' AS text FROM cards WHERE kind = 'notice' AND body ->> '$.code' = ?",
          code,
        )
        .map((c) => String(c['text'])),
    pushed: async (kind: string, like = ''): Promise<string[]> =>
      (await x.heard()).filter((p) => p.kind === kind && p.body.includes(like)).map((p) => p.body),
    versions: (): Versions => d.host.port('automations') as Versions,
  };
}

test('alone.side_by_side: another question stands beside the first, only the same one is replaced, and the first answer still counts', async (t) => {
  let day = 0;
  const box = fakeTool(
    'box',
    {
      find: {
        effect: 'internal_write',
        does: (_, ctx) => {
          const body = {
            ...{
              findId: 'fpk_01JZ0000000000000000000001',
              request: 'the plan',
              for: 'work',
              candidates: [],
              more: 0,
              looked: [],
            },
            waits: true,
          };
          const cardId = ctx.cards.create('files', body);
          return words('Which one is it?', { wait: forAnswer(cardId) });
        },
      },
    },
    { resume: () => Promise.resolve(words('It was put away.')) },
  );
  const x = await alone(
    t,
    (seen) => {
      const last = result(seen);
      if (/status\W+answered/.test(last))
        return show(last.includes('The market') ? 'From the market.' : 'Hm.');
      if (last) return says('Done.');
      return ++day === 1
        ? asks('Which shop?', { options: ['The market', 'The mill'] })
        : calls({ name: 'box', args: { op: 'find' } });
    },
    { tools: [box] },
  );
  await automationApp(x.d.phone).on(shop({ tools: ['box'] }));
  x.d.phone.close();
  const { comes, open, runs } = desk(x);
  const first = await comes('needs_owner');
  const second = await comes('needs_owner');
  assert.deepEqual([open('question').length, open('files').length], [1, 1], x.why());
  await comes('needs_owner');
  await until('the same one is replaced', () => open('files').length === 1);
  assert.deepEqual(
    runs().map((r) => r['state']),
    ['needs_owner', 'cancelled', 'needs_owner'],
  );
  assert.equal(x.run(second).reason, 'newer');
  const [asked] = open('question');
  assert.equal(asked?.['run_id'], first);
  await x.d.phone.answer(String(asked?.['id']), { option: 'The market' });
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded', x.why());
  assert.deepEqual(shown(x, first), ['From the market.']);
});

test('alone.many_questions: of two dozen mails each keeps its question, also over a restart, and the phone hears two sounds', async (t) => {
  const MANY = 24;
  let n = 0;
  const x = await alone(
    t,
    (seen) => {
      const last = result(seen);
      if (!last) {
        const options = ++n % 2 === 0 ? ['Savings', 'Everyday'] : ['Home', 'Work'];
        return asks('Which account?', { options, another: true });
      }
      if (/status\W+answered/.test(last)) return show(/For \d+/.exec(last)?.[0] ?? 'Hm.');
      return says('Done.');
    },
    { rules: () => registerTriggerSource('registered:places', new Feed()) },
  );
  const { d } = x;
  const a = shop({
    trigger: {
      ...{ kind: 'event_source', source: { type: 'registered', name: 'places', params: {} } },
      ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
    },
  });
  const at = desk(x);
  d.store.tx((tx) => {
    const { ref } = at
      .versions()
      .propose(tx, a, { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] });
    at.versions().enable(tx, [ref], 'enable', { deviceId: d.phone.id });
  });
  d.phone.close();
  const ids: string[] = [];
  for (let k = 1; k <= MANY; k += 1) ids.push(await at.fires(`mail-${k}`, 'needs_owner'));
  const waits = (): number => at.runs().filter((r) => r['state'] === 'needs_owner').length;
  assert.deepEqual([at.open('question').length, waits()], [MANY, MANY]);
  const whole = `has ${MANY} questions for you`;
  await until('one line counts them', () => at.lines('automation_questions').join().includes(whole));
  await x.sent();
  assert.deepEqual(await at.pushed('question'), ['Which account?']);
  assert.equal((await at.pushed('notice', 'for you')).length, 1);
  assert.equal(at.lines('automation_questions').length, 1);

  await x.restarts(1000);
  await x.d.phone.pair(x.d.host.port('pairing').begin().qr);
  await x.d.phone.resume();
  const later = desk(x);
  assert.equal(later.open('question').length, MANY, 'each is kept');
  for (const k of [1, MANY]) {
    const id = ids[k - 1] ?? '';
    const card = later.open('question').find((c) => c['run_id'] === id);
    await x.d.phone.answer(String(card?.['id']), { text: `For ${k}` });
    assert.equal(await x.d.settled(id, 'needs_owner'), 'succeeded', x.why());
    assert.deepEqual(shown(x, id), [`For ${k}`]);
  }
  await until('it says how many are left', () =>
    later
      .lines('automation_questions')
      .join()
      .includes(`has ${MANY - 2} questions`),
  );
  await x.sent();
  assert.equal((await later.pushed('notice', 'for you')).length, 1, 'and that makes no sound');
});

test('alone.choices: identical words can ask the owner to choose from different accounts', async (t) => {
  let next = 0;
  const x = await alone(t, (seen) => {
    if (result(seen)) return says('Done.');
    const options = next++ === 0 ? ['Home', 'Work'] : ['Savings', 'Everyday'];
    return asks('Which account?', { options, another: true });
  });
  await automationApp(x.d.phone).on(shop());
  const at = desk(x);
  await at.comes('needs_owner');
  await x.due('shop');
  await x.reaches(
    'both runs rest',
    () => at.runs().filter((r) => !['queued', 'running'].includes(String(r['state']))).length === 2,
  );
  assert.deepEqual(
    at.open('question').map((c) => (JSON.parse(String(c['body'])) as { options: string[] }).options),
    [
      ['Home', 'Work'],
      ['Savings', 'Everyday'],
    ],
  );
});

test('alone.computers: the same request for help on two computers keeps both cards', async (t) => {
  let computer = 'cmp_scripted_work';
  const help = askOwnerTool({
    store: () => x.d.store,
    computers: () => ({ placeOf: () => ({ computer }) }),
  });
  const box = fakeTool(
    'box',
    {
      help: {
        effect: 'internal_write',
        does: (_, ctx) => help.run('screen_help', { question: 'Which file?', another: true }, ctx),
      },
    },
    { resume: () => Promise.resolve(words('Thank you.')) },
  );
  const x: Alone = await alone(
    t,
    (seen) => (result(seen) ? says('Done.') : calls({ name: 'box', args: { op: 'help' } })),
    { tools: [box] },
  );
  await automationApp(x.d.phone).on(shop({ tools: ['box'] }));
  x.d.phone.close();
  const at = desk(x);
  const first = await at.comes('needs_owner');
  computer = 'cmp_scripted_home';
  const second = await at.comes('needs_owner');
  assert.deepEqual(
    at.open('screen_help').map((c) => c['run_id']),
    [first, second],
  );
});

test('alone.forms: the same reason for a different secret still needs its own answer', async (t) => {
  let next = 0;
  const x = await alone(t, (seen) => {
    if (result(seen)) return says('Done.');
    const fields = next++ === 0 ? ['password'] : ['user', 'password'];
    const args = { kind: 'login', fields, why: 'Which account?', another: true };
    return calls({ name: 'tool_call', args: { op: 'call', name: 'ask_secret', operation: 'ask', args } });
  });
  await automationApp(x.d.phone).on(shop());
  const at = desk(x);
  await at.comes('needs_owner');
  await at.comes('needs_owner');
  assert.equal(at.open('secret_form').length, 2);
});

test('alone.tapped: the version on an old tap identifies the work at upgrade', async (t) => {
  const x = await alone(t, (seen) => (result(seen) ? says('Done.') : asks('Which account?')));
  const app = automationApp(x.d.phone);
  await app.on(shop());
  await app.run('shop');
  await until('the question waits', () => desk(x).runs()[0]?.['state'] === 'needs_owner');
  const work = () =>
    x.d.rows("SELECT begun_as FROM occurrences WHERE automation = 'shop' AND tapped IS NOT NULL")[0]?.[
      'begun_as'
    ];
  const first = work();
  assert.equal(typeof first, 'string');
  x.d.store.tx((tx) =>
    tx.prepare("UPDATE occurrences SET begun_as = NULL WHERE automation = 'shop'").run([]),
  );
  await x.restarts(1000);
  assert.equal(work(), first);
});

test('alone.upgrade_work: a question recovered without a tap ends when the work changes', async (t) => {
  const x = await alone(t, (seen) => (result(seen) ? says('Done.') : asks('Which account?')));
  await automationApp(x.d.phone).on(shop());
  const id = await desk(x).comes('needs_owner');
  const work = () => x.d.rows('SELECT begun_as FROM occurrences WHERE run_id = ?', id)[0]?.['begun_as'];
  const original = work();
  x.d.store.tx((tx) => tx.prepare('UPDATE occurrences SET begun_as = NULL WHERE run_id = ?').run([id]));
  await x.restarts(1000);
  assert.equal(x.run(id).state, 'needs_owner');
  assert.equal(work(), original, 'the work of a scheduled firing, not only the identity of its routine');
  await x.d.phone.pair(x.d.host.port('pairing').begin().qr);
  await x.d.phone.resume();
  await automationApp(x.d.phone).on(shop({ prompt: 'Look at the garden.' }));
  await until('the old question ends', () => x.run(id).state === 'cancelled');
  assert.equal(desk(x).open('question').length, 0);
});

test('alone.cancel_card: a stop closes even a question whose rule needs the final run state', async (t) => {
  const x = await alone(t, () => asks('Which account?'));
  const { d } = x;
  await automationApp(d.phone).on(shop());
  const runId = await desk(x).comes('needs_owner');
  const threadId = String(d.rows('SELECT thread_id FROM runs WHERE id = ?', runId)[0]?.['thread_id']);
  // A card left by a previous version. Its rule reads ended_at.
  d.store.tx((tx) => oldBreakCard(tx, { id: runId, threadId }));
  assert.equal(desk(x).open('question').length, 2);
  d.host.port('engine').cancel(runId, 'owner');
  assert.equal(x.run(runId).state, 'cancelled');
  assert.equal(desk(x).open('question').length, 0, 'no upkeep or clock advance');
});

test('alone.upgrade: a question with only the identity of the routine survives a restart but ends on removal', async (t) => {
  const x = await alone(t, (seen) => (result(seen) ? says('Done.') : asks('Which account?')));
  await automationApp(x.d.phone).on(shop());
  const first = await desk(x).comes('needs_owner');
  const work = () => x.d.rows('SELECT begun_as FROM occurrences WHERE run_id = ?', first)[0]?.['begun_as'];
  const saved = work();
  x.d.store.tx((tx) =>
    tx
      .prepare(
        "UPDATE occurrences SET begun_as = 'routine:' || (SELECT own_id FROM automations WHERE slug = 'shop') WHERE run_id = ?",
      )
      .run([first]),
  );
  await x.restarts(1000);
  const { d } = x;
  await d.phone.pair(d.host.port('pairing').begin().qr);
  await d.phone.resume();
  const at = desk(x);
  assert.equal(x.run(first).state, 'needs_owner');
  assert.equal(work(), saved, 'the identity saved by a previous recovery is upgraded too');
  d.store.tx((tx) =>
    at.versions().remove(tx, ID, { bot: 'primary', by: 'owner', deviceId: d.phone.id, labels: NO_LABELS }),
  );
  await until('the old question ends', () => x.run(first).state === 'cancelled').catch(() =>
    assert.fail(x.why()),
  );
  assert.equal(at.open('question').length, 0);
  await automationApp(d.phone).on(shop());
  const fresh = await at.comes('needs_owner');
  assert.equal(at.open('question')[0]?.['run_id'], fresh);
});

test('alone.outdated: a question ends with the work it was asked for, one line says so, and another time of it changes nothing', async (t) => {
  let n = 0;
  const x = await alone(t, (seen) => {
    const last = result(seen);
    if (!last) return asks(`Which shop, ${++n}?`);
    if (last.includes('not_asked')) return show('The shop is still open.');
    return says('Done.');
  });
  const { d } = x;
  const app = automationApp(d.phone);
  const at = desk(x);
  await app.on(shop());
  const first = await at.comes('needs_owner');
  // Change it after ten so that the next ten is tomorrow, a full day after the first run.
  await d.waited(2 * HOUR);
  const atTen = { trigger: every('0 10 * * *') };
  await app.on(shop({ ...atTen, budget: { perRunMicro: 90_000, perDayMicro: 90_000 } }));
  const second = await at.comes('succeeded');
  assert.equal(x.run(first).state, 'needs_owner', 'the same work at another time');
  assert.notEqual(second, first);

  await app.on(shop({ ...atTen, prompt: 'Look at the garden.' }));
  await until('it is closed', () => x.run(first).state === 'cancelled').catch(() =>
    assert.fail(`the question outlived its work: ${x.why()}`),
  );
  assert.deepEqual([x.run(first).reason, at.open('question').length], ['outdated', 0]);
  assert.equal(at.lines('automation_outdated').length, 1);
  assert.match(
    at.lines('automation_outdated')[0] ?? '',
    /has changed, so what it asked you before is closed/,
  );

  const third = await at.comes('needs_owner');
  d.store.tx((tx) =>
    at.versions().remove(tx, ID, { bot: 'primary', by: 'owner', deviceId: d.phone.id, labels: NO_LABELS }),
  );
  await until('it went with it', () => x.run(third).state === 'cancelled').catch(() => assert.fail(x.why()));
  assert.match(
    at.lines('automation_outdated')[1] ?? '',
    /was removed, so what it asked you before is closed/,
  );

  // One of the same name is another one, and asks for itself.
  await app.on(shop({ ...atTen, prompt: 'Look at the garden.' }));
  const fourth = await at.comes('needs_owner');
  assert.equal(at.open('question')[0]?.['run_id'], fourth);
  assert.equal(at.lines('automation_outdated').length, 2);
});
