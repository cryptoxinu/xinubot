import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../src/connections/oauth.ts';
import type { ServiceSaid } from '../../src/connections/types.ts';
import { classOf, hasChoice } from '../../src/house/classes.ts';
import {
  type CodeRunner,
  type CodedOwn,
  type Hands,
  doneBy,
  isCodedOwn,
  thingsBy,
} from '../../src/house/describe/code.ts';
import { fileOf, ownDescription, ownFrom, textOfOwn } from '../../src/house/describe/own.ts';
import { Describing } from '../../src/house/describing.ts';
import type { Question, Wish } from '../../src/house/makers/coded.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { StepFailed } from '../../src/systems/failed.ts';
import { tempStore } from '../support/temp-store.ts';
import { CODE, HALDEN_BY_CODE, NEXT, codeBut, runs } from './support/coded.ts';
import { KEY } from './support/own.ts';

const own = (given: JsonObject = HALDEN_BY_CODE): CodedOwn => {
  const d = ownDescription(given);
  assert.ok(isCodedOwn(d));
  return d;
};
/** Of a home. */
const PLACE = ['192', '168', '1', '9'].join('.');
const WISH: Wish = { ref: 'l1', ability: 'power', value: 'on', quiet: false, most: 60 };
/** One exchange: what was asked, and with which word it ended. */
function lab(program: (input: JsonObject) => unknown, answer: (q: Question) => ServiceSaid) {
  const asked: string[] = [];
  const hands: Hands = {
    runner: runs(program),
    ask: (q, what) => {
      asked.push(`${what} ${q.method} ${q.path}`);
      return Promise.resolve(answer(q));
    },
    ...{ key: KEY, signal: new AbortController().signal },
  };
  return { asked, hands };
}
const well = (body: Json = {}): ServiceSaid => ({ status: 200, headers: {}, body }) as unknown as ServiceSaid;
const said = (input: JsonObject): JsonObject[] => input['said'] as JsonObject[];
const ask = (method: string, path: string, json?: Json): JsonObject => ({
  v: 1,
  ask: { method, path, ...(json === undefined ? {} : { json }) },
});

test('house.describe.code: a program stands in the place of the tables, and each fault of it is named', () => {
  const wrong: [JsonObject, RegExp][] = [
    [codeBut({ files: { 'tests/a.test.mjs': '' } }), /has no src\/drive\.mjs/],
    [codeBut({ files: { 'src/drive.mjs': '' } }), /has no test/],
    [codeBut({ files: { ...(CODE['files'] as JsonObject), '../x.mjs': '' } }), /is no path as src/],
    [codeBut({ files: { ...(CODE['files'] as JsonObject), 'src/x.sh': '' } }), /is no path as src/],
    [codeBut({ reads: [] }), /reads is empty/],
    [codeBut({ reads: ['https://other.example/x'] }), /reads is no list of paths/],
    [codeBut({ reads: ['//other.example/x'] }), /reads is no list of paths/],
    [codeBut({ reads: ['/v1/../admin'] }), /reads is no list of paths/],
    [codeBut({ asks: [{ method: 'DELETE', path: '/v1/x' }] }), /asks\.0\.method is no method/],
    [codeBut({ asks: [] }), /asks and code\.sets are both there, or neither/],
    [codeBut({ sets: ['lock'] }), /sets is no list/],
    [codeBut({ sets: ['camera'] }), /sets is no list/],
    [codeBut({ sets: ['sensor'] }), /sets has what nobody can set/],
    [codeBut({ start: 'src/x.mjs' }), /code\.start is not known/],
    [{ ...HALDEN_BY_CODE, things: { kind: 'lock' } }, /kind that a description can have/],
    [{ ...HALDEN_BY_CODE, things: { kind: 'light', each: '/things' } }, /things\.each is not known beside/],
    [{ ...HALDEN_BY_CODE, abilities: {} }, /abilities is not known beside code/],
  ];
  for (const [given, what] of wrong)
    assert.throws(() => ownDescription(given), { message: what }, what.source);
  assert.throws(() => ownDescription({ ...HALDEN_BY_CODE, slug: 'halden' }), /slug does not begin/);
});

test('house.describe.code: the owner signs each request and every line of the program, and only that text is kept', () => {
  const d = own();
  const text = textOfOwn(d);
  assert.match(text, /^A new connector for the house: Halden \(api\.example\.com\)\n/);
  assert.match(text, /with 3 requests:\n/);
  assert.match(text, /- Reads your things and how they are: GET \/v1\/now\?thing=\{thing\}\n/);
  assert.match(text, /- Sets something: PUT \/v1\/things\/\{thing\}\n/);
  assert.match(text, /It is a program that the bot wrote\. .*never has your key/);
  assert.match(text, /Nothing that needs your signature goes through it\./);
  for (const line of NEXT.trim().split('\n')) assert.ok(text.includes(JSON.stringify(line)), line);
  assert.deepEqual(ownFrom(text), d);
  assert.equal(fileOf(ownDescription(JSON.parse(fileOf(d)))), fileOf(d));
  assert.throws(
    () => ownFrom(text.replace('Math.max(1,', 'Math.max(2,').replace('GET /v1/now', 'GET /v2/now')),
    {
      code: 'approval_mismatch',
    },
  );
});

test('house.describe.code: it is asked again with every answer, and only what the owner signed for goes out', async () => {
  const d = own();
  const list = lab(
    (input) =>
      said(input).length === 0
        ? ask('GET', '/v1/things')
        : said(input).length === 1
          ? ask('GET', '/v1/now?thing=l1')
          : {
              v: 1,
              things: [
                {
                  ref: 'l1',
                  name: 'Hall',
                  abilities: ['power', 'lock'],
                  states: { power: 'on', lock: 'locked' },
                },
                { ref: '../x', name: 'Outside', abilities: ['power'], states: {} },
                { ref: 'l2', name: 'Off', abilities: ['power'], states: { power: 'on' }, answers: false },
              ],
            },
    () => well(),
  );
  assert.deepEqual(await thingsBy(d, list.hands), [
    {
      ref: 'l1',
      name: 'Hall',
      answers: true,
      abilities: ['power'],
      states: [{ ability: 'power', value: 'on' }],
    },
    { ref: 'l2', name: 'Off', answers: false, abilities: ['power'], states: [] },
  ]);
  assert.deepEqual(list.asked, ['question GET /v1/things', 'question GET /v1/now?thing=l1']);

  const refused = [
    ask('GET', '/v1/users'),
    ask('PUT', '/v1/things/l1', { on: true }),
    ask('GET', '/v1/now?thing=l1&all=1'),
    ask('GET', '/v1/now?thing=../x'),
    ask('GET', '/v1/now?thing=%2e%2e'),
    ask('GET', 'https://other.example/v1/things'),
    ask('GET', '/v1/things', { a: 1 }),
    { v: 1, ask: { method: 'GET', path: '/v1/things', host: 'other.example' } },
    { v: 1, ask: null },
    { v: 1, things: 'none' },
    { things: [] },
  ];
  for (const word of refused) {
    const { hands, asked } = lab(
      () => word,
      () => well(),
    );
    await assert.rejects(thingsBy(d, hands), ConnectionError, JSON.stringify(word));
    assert.deepEqual(asked, [], JSON.stringify(word));
  }
  // One that never comes to an end is stopped.
  const endless = lab(
    () => ask('GET', '/v1/things'),
    () => well(),
  );
  await assert.rejects(thingsBy(d, endless.hands), ConnectionError);
  assert.equal(endless.asked.length, 8);
});

test('house.describe.code: its word that something is done counts only after a request that set something went well', async () => {
  const d = own();
  const PUT = ask('PUT', '/v1/things/l1', { on: true });
  const result = async (
    program: (input: JsonObject) => unknown,
    status = 200,
    wish: Wish = WISH,
  ): Promise<[string, string[]]> => {
    const { hands, asked } = lab(program, () => ({ ...well(), status }));
    return [(await doneBy(d, hands, wish, new Set(['heater']))).result, asked];
  };
  const then =
    (word: unknown) =>
    (input: JsonObject): unknown =>
      said(input).length === 0 ? PUT : word;
  const sent = ['act PUT /v1/things/l1'];
  assert.deepEqual(await result(then({ v: 1, result: 'confirmed' })), ['confirmed', sent]);
  assert.deepEqual(await result(then({ v: 1, result: 'no_answer' })), ['no_answer', sent]);
  assert.deepEqual(await result(then({ v: 1, result: 'fine' })), ['sent', sent]);
  // It has gone out, and the program failed after that: what came of it the thing itself says.
  assert.deepEqual(await result(then('nothing')), ['sent', sent]);
  // It says so of what nobody sent, or of what its maker refused.
  assert.deepEqual(await result(() => ({ v: 1, result: 'confirmed' })), ['refused', []]);
  assert.deepEqual(await result(then({ v: 1, result: 'confirmed' }), 404), ['refused', sent]);
  assert.deepEqual(await result(() => ask('PUT', '/v1/scenes/x')), ['refused', []]);
  // Asked for a lamp it moves nothing else, neither by its address nor in what it sends.
  for (const other of [
    ask('PUT', '/v1/things/heater', { on: true }),
    ask('PUT', '/v1/things/l1', { on: true, also: ['heater'] }),
    ask('PUT', '/v1/things/l1', { heater: { on: true } }),
  ])
    assert.deepEqual(await result(() => other), ['refused', []], JSON.stringify(other));
  // What the owner did not sign for is not even asked of the program.
  const never = (): never => assert.fail('it was run');
  assert.deepEqual(await result(never, 200, { ...WISH, ability: 'cover', value: 0 }), ['refused', []]);
  assert.deepEqual(await result(never, 200, { ...WISH, ref: '../x' }), ['refused', []]);
  // A key that its maker takes no more is a matter of the account.
  await assert.rejects(result(then({}), 401), { reason: 'expired' });
});

test('house.describe.code: an answer with the key in it reaches no program and no tile', async () => {
  const d = own();
  const seen: string[] = [];
  const { hands } = lab(
    (input) => {
      seen.push(JSON.stringify(input));
      return ask('GET', '/v1/things');
    },
    () => well({ things: [], token: KEY }),
  );
  await assert.rejects(thingsBy(d, hands), ConnectionError);
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen.join(''), new RegExp(KEY));
});

test('house.describe.code: a thing at home is never told another place', async () => {
  const near = { ...codeBut({ reads: ['/json/{word}'], asks: [{ method: 'POST', path: '/json/state' }] }) };
  const d = own({ ...near, origin: 'near:wled:aabbccddeeff' });
  const of = (path: string, json?: Json) =>
    lab(
      () => ask(json === undefined ? 'GET' : 'POST', path, json),
      () => well(),
    );
  const [away, told] = [of(`/json/${PLACE}`), of('/json/state', { udpn: { ip: PLACE } })];
  await assert.rejects(thingsBy(d, away.hands), ConnectionError);
  assert.equal((await doneBy(d, told.hands, WISH, new Set())).result, 'refused');
  assert.deepEqual([...away.asked, ...told.asked], []);
});

test('house.describe.code: nobody is asked to sign for a program whose tests fail, that has none, or that asks for something else', async (t) => {
  const { store } = tempStore(t);
  const facts = (code: CodeRunner | null) =>
    new Describing({
      ...{ store: () => store, redactor: () => new PatternRedactor(), copy: () => undefined },
      ...{ thingAtHome: () => Promise.resolve({ shown: '' }), code: () => code },
    }).facts({ description: HALDEN_BY_CODE }, { space: 'personal', signal: new AbortController().signal });
  const good = runs(() => ask('GET', '/v1/things'));
  const fails = (): Promise<never> => Promise.reject(new StepFailed('1 of 2 failed', 'exit'));
  await assert.rejects(facts(null), { code: 'unsupported' });
  await assert.rejects(facts({ ...good, tests: fails }), { message: /the code: 1 of 2 failed/ });
  await assert.rejects(facts({ ...good, tests: () => Promise.resolve(0) }), { message: /no test passed/ });
  await assert.rejects(facts(runs(() => ask('GET', '/v1/users'))), { message: /not among its reads/ });
  assert.equal((await facts(good)).target['slug'], 'own_halden');
});

test('house.describe.code: what needs a signature has no choice when a program reaches it (R-537)', () => {
  assert.equal(classOf('plug', 'power', 'on', { heats: true }), 'guarded');
  assert.equal(hasChoice({ kind: 'plug', class: 'guarded' }), true);
  assert.equal(hasChoice({ kind: 'plug', class: 'guarded', built: true }), false);
});
