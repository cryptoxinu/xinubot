import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Sealing } from '../../src/bots/import/sealing.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { CHAT_KEY } from '../support/old-assistant.ts';
import { fitting, partsOf } from '../../src/bots/import/convert/memory.ts';
import { audienceIn, peopleIn } from '../../src/bots/import/convert/people.ts';
import { automationOf, jobsIn, triggerOf } from '../../src/bots/import/convert/schedule.ts';

const texts = (text: string, o?: { eachLine?: boolean }): string[] => partsOf(text, o).map((p) => p.text);

test('memory.split: items, paragraphs and blocks of code, cut at each kind of separator', () => {
  for (const line of ['§', '---', '***', '___', '===', ''])
    assert.deepEqual(texts(`One thing\n${line}\nAnother thing`), ['One thing', 'Another thing'], `"${line}"`);
  assert.deepEqual(texts('A thing that goes\nover two lines'), ['A thing that goes over two lines']);
  for (const sign of ['-', '*', '+', '•', '1.', '2)', '- [x]'])
    assert.deepEqual(texts(`${sign} One\n${sign} Two`), ['One', 'Two'], sign);
  assert.deepEqual(texts('- One\n  goes on\n- Two'), ['One goes on', 'Two']);
  assert.deepEqual(texts('```\na = 1\n\nb = 2\n```\nAfter it'), ['```\na = 1\n\nb = 2\n```', 'After it']);
});

test('memory.split: a line still says what it is about when it stands alone', () => {
  assert.deepEqual(texts('## The boat\n- It is green\n- It leaks'), [
    'The boat: It is green',
    'The boat: It leaks',
  ]);
  assert.deepEqual(texts('# Memory\n## Facts about the user\n- Rows on Sundays'), ['Rows on Sundays']);
  assert.deepEqual(texts('- Sizes:\n  - Shoes 43\n  - Coat 50\n- Rows'), [
    'Sizes: Shoes 43',
    'Sizes: Coat 50',
    'Rows',
  ]);
  assert.deepEqual(texts('What they eat:\n- Fish\n- Rice'), ['What they eat: Fish', 'What they eat: Rice']);
});

test('memory.split: the day in front of a line, the first lines of a file, and signs without words', () => {
  const [first, second] = partsOf('---\ntitle: x\n---\n- 2026-03-01: Chose the oak\n- [2026-03-02] Cut it');
  assert.deepEqual([first?.day, first?.text], ['2026-03-01', 'Chose the oak']);
  assert.deepEqual([second?.day, second?.text], ['2026-03-02', 'Cut it']);
  assert.deepEqual(texts('- **Likes** _tea_\n- ...\n- '), ['Likes tea']);
});

test('memory.split: each pasted line is a thing of its own, and each part knows its place', () => {
  const text = 'You like tea.\nYou row on Sundays.\n\n- You are tall.';
  assert.deepEqual(texts(text, { eachLine: true }), [
    'You like tea.',
    'You row on Sundays.',
    'You are tall.',
  ]);
  for (const p of partsOf(text, { eachLine: true })) assert.ok(text.slice(p.start, p.end).includes(p.text));
});

test('memory.split: whole paragraphs stay together when a text is too long', () => {
  assert.deepEqual(fitting('one\n\ntwo\n\nthree', 8), { fits: 'one\n\ntwo', rest: 'three' });
  assert.deepEqual(fitting('a long one', 4), { fits: '', rest: 'a long one' });
});

const NOW = Date.parse('2026-06-01T10:00:00Z');
const ZONES = { zone: 'owner', ownerZone: 'Europe/Berlin', now: NOW };
const at = (when: Parameters<typeof triggerOf>[0]['when'], zone?: string) =>
  triggerOf({ when, ...(zone === undefined ? {} : { zone }) }, ZONES);
/** The expression, the moment, or the reason why there is none. */
const short = (when: Parameters<typeof triggerOf>[0]['when'], zone?: string): string | number => {
  const x = at(when, zone);
  if ('reason' in x) return x.reason;
  return x.trigger.kind === 'cron' ? `${x.trigger.expr} ${x.trigger.tz}` : x.trigger.at;
};

test('schedule.convert: each way in which an old schedule says when', () => {
  const rows: [Parameters<typeof triggerOf>[0]['when'], string | number][] = [
    ['0 8 * * 1-5', '0 8 * * 1-5 owner'],
    [{ kind: 'cron', expr: ' 30  7 * * * ' }, '30 7 * * * owner'],
    [{ kind: 'cron', expr: '0 0 8 * * *' }, 'unsupported_schedule'],
    [{ kind: 'cron', expr: '61 8 * * *' }, 'unsupported_schedule'],
    ['every 15 minutes', '*/15 * * * * owner'],
    ['30m', '*/30 * * * * owner'],
    ['every hour', '0 * * * * owner'],
    ['6h', '0 */6 * * * owner'],
    ['every day', '0 0 * * * owner'],
    ['every 7 hours', 'unsupported_schedule'],
    ['every 45 minutes', 'unsupported_schedule'],
    ['every 2 days', 'unsupported_schedule'],
    [{ kind: 'every', everyMs: 900_000 }, '*/15 * * * * owner'],
    [{ kind: 'every', everyMs: 1_500 }, 'unsupported_schedule'],
    [{ kind: 'interval', minutes: 60 }, '0 * * * * owner'],
    [{ kind: 'at', at: '2026-07-01T09:00:00Z' }, Date.parse('2026-07-01T09:00:00Z')],
    [{ kind: 'at', at: '2026-05-01T09:00:00Z' }, 'invalid'],
    [{ kind: 'once', run_at: 1_800_000_000 }, 1_800_000_000_000],
    ['when the moon is full', 'unsupported_schedule'],
    [null, 'unsupported_schedule'],
  ];
  for (const [when, expected] of rows) assert.equal(short(when), expected, JSON.stringify(when));
});

test('schedule.convert: a time without a zone is on the clock of the owner, also where that clock changes', () => {
  assert.equal(short('2026-07-01T09:00:00'), Date.parse('2026-07-01T07:00:00Z'), 'in summer');
  assert.equal(short('2026-12-01T09:00:00'), Date.parse('2026-12-01T08:00:00Z'), 'in winter');
  assert.equal(
    short('2027-03-28T02:30:00'),
    Date.parse('2027-03-28T01:30:00Z'),
    'in the hour that is left out',
  );
  assert.equal(
    short('2026-10-25T02:30:00'),
    Date.parse('2026-10-25T00:30:00Z'),
    'in the hour that comes twice',
  );
  assert.equal(short('2026-07-01T09:00:00', 'Asia/Tokyo'), Date.parse('2026-07-01T00:00:00Z'));
  assert.equal(short('0 8 * * *', 'Asia/Tokyo'), '0 8 * * * Asia/Tokyo');
  assert.equal(short('0 8 * * *', 'Mars/Base'), 'unsupported_schedule');
  const notes = (x: ReturnType<typeof at>): string => ('notes' in x ? x.notes.join('; ') : '');
  assert.match(notes(at('0 8 * * *')), /zone assumed/);
  assert.equal(notes(at('0 8 * * *', 'Asia/Tokyo')), '');
});

test('schedule.convert: a job comes over switched off, with no tool, and never one that starts a program', () => {
  const made = (text: string, within = 'cron/jobs.json') =>
    jobsIn(within, text).map((j) => automationOf(j, { ...ZONES, space: 'work', taken: new Set(['tea']) }));
  const [job] = made(
    JSON.stringify([
      { name: 'Tea', prompt: 'Say that it is tea time.', schedule: '0 16 * * *', enabled: true },
    ]),
  );
  assert.ok(job !== undefined && 'text' in job);
  const file = JSON.parse(job.text) as Record<string, unknown>;
  assert.equal(job.slug, 'tea-2');
  assert.deepEqual([file['enabled'] ?? false, file['tools'], file['provenance']], [false, [], 'imported']);
  assert.equal('approvedDigest' in file, false);
  const reason = (text: string, within?: string): string[] =>
    made(text, within).map((x) => ('reason' in x ? x.reason : 'made'));
  assert.deepEqual(reason('# daily\n0 5 * * * /bin/clean-up', 'crontab'), ['not_converted']);
  assert.deepEqual(reason('[{"name":"x","command":"rm","schedule":"0 5 * * *"}]'), ['not_converted']);
  assert.deepEqual(reason('[{"name":"x","schedule":"0 5 * * *"}, 7]'), ['invalid', 'invalid']);
  assert.deepEqual(
    reason('jobs:\n  tea:\n    prompt: Say it.\n    schedule: every hour\n', 'schedules.yaml'),
    ['made'],
  );
});

test('import.people: a table, a file for each and a list are read, and two audiences at once are none', () => {
  const of = (within: string, text: string): string[] =>
    peopleIn(within, text).map((p) => p.handles.join(' '));
  assert.deepEqual(of('contacts.csv', 'name,mail\nNora,nora@acorn.example\n'), ['nora@acorn.example']);
  assert.deepEqual(of('people/nora.md', '# Nora\n\n## Mail\nnora@acorn.example'), ['nora@acorn.example']);
  assert.deepEqual(of('contacts.json', '[{"mail":["a@acorn.example","b@acorn.example"]}]'), [
    'a@acorn.example b@acorn.example',
  ]);
  assert.deepEqual(of('people.md', '- Nora <nora@acorn.example>\n- Idris'), ['nora@acorn.example', '']);
  const audiences = ['colleague', 'customer', 'cold_outreach'];
  assert.equal(audienceIn('A colleague of the yard', audiences), 'colleague');
  assert.equal(audienceIn('one of our customers', audiences), 'customer');
  assert.equal(audienceIn('cold outreach', audiences), 'cold_outreach');
  assert.equal(audienceIn('a colleague and a customer', audiences), null);
  assert.equal(audienceIn('customer@acorn.example', audiences), null, 'an address says nothing of who it is');
});

test('import.sealing: resumed messages keep their positions and secret-only lines across batches', async () => {
  const redactor = new PatternRedactor();
  const sealing = new Sealing({ redactor: () => redactor, words: () => null, isDry: true });
  const messages = Array.from({ length: 70 }, (_, n) => ({ text: `The blue boat, line ${n}.` }));
  const path = 'spaces/work/notes/old-conversation.md';
  messages[35] = { text: CHAT_KEY };
  const expected = messages.slice(3).map((m) => m.text);
  const result = await Array.fromAsync(sealing.messages(path, messages, 3));
  assert.deepEqual(
    result.map((m) => (m.onlySecret ? '' : m.text)),
    expected.map((s) => (s === CHAT_KEY ? '' : s)),
  );
  assert.equal(result[32]?.onlySecret, true);
  assert.ok(!JSON.stringify(result).includes(CHAT_KEY));
});
