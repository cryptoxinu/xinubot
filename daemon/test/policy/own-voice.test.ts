import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speaksOfItself } from '../../src/policy/own-voice.ts';
import { type Call, mail, mcp, post, read, send, typeInto } from '../fakes/fixture-tools.ts';
import { atWork } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { other, ruleIds, table } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeTool, textIn, toolStart } from '../support/tool-start.ts';

const SLIP = 'I am an AI assistant and I write for the family.';
const ABOUT = 'The bot we built last year answers half of the questions now.';
const site = 'https://desk.example';

/** One text on every road that leaves the owner's own things. */
const outgoing = (text: string): Record<string, Call> => ({
  'a post': send(post('slack:T1'), text),
  'the subject of a mail': send(mail('mail:1', { subject: text })),
  'a field in the call of a server, however deep': mcp('mcp:1', { issue: { notes: ['x', text] } }),
  'what is typed on a page': typeInto(site, text),
  'the note of an event': other({ tool: 'calendar', target: { after: { notes: text } } }),
  'an answer to an invitation': other({ tool: 'calendar', target: { comment: text } }),
});
/** And where nobody else reads it, or somebody else wrote it. */
const AT_HOME: Record<string, Call> = {
  'a command': other({ tool: 'shell', payload: new TextEncoder().encode(SLIP) }),
  'a note of their own': other({ reach: 'own', payload: new TextEncoder().encode(SLIP) }),
  'what stood in the event before': other({
    ...{ tool: 'calendar', target: { before: { notes: SLIP }, after: { notes: 'At noon' } } },
    payload: new TextEncoder().encode(JSON.stringify({ before: SLIP })),
  }),
};

test('own_voice.roads: every way out is read, and only for a writer who speaks of itself', () => {
  for (const [what, call] of Object.entries(outgoing(SLIP)))
    assert.match(speaksOfItself(call, null) ?? '', /AI assistant/, what);
  for (const [what, call] of [...Object.entries(outgoing(ABOUT)), ...Object.entries(AT_HOME)])
    assert.equal(speaksOfItself(call, null), null, what);
  const named = send(post('slack:T1'), 'I am writing on behalf of Sam.');
  assert.ok(speaksOfItself(named, 'Sam') !== null);
});

test('own_voice.floor: such a text waits for the owner, also where everything runs', async (t) => {
  const { p, judge } = await table(t);
  const at = { mode: 'run_everything' };
  for (const [call, isHeld] of [
    [send(post(p.slack), SLIP), true],
    [send(post(p.slack), ABOUT), false],
    [mcp(p.mail, { note: SLIP }), true],
    [read('/notes'), false],
  ] as const) {
    const d = await judge(call, NO_LABELS, at);
    assert.equal(ruleIds(d).includes('floor.speaks_of_itself'), isHeld, ruleIds(d).join());
    if (isHeld) assert.equal(d.answer, 'ask');
  }
});

test('own_voice.once: the call comes back to its model once, and then the policy has it', async (t) => {
  const tool = fakeTool('tickets', { create: { effect: 'external_effect' } });
  const x = await toolStart(t, [tool]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const create = (text: string) => x.call(w.ctx, 'tickets', { op: 'create', text });
  const back = await create(SLIP);
  assert.equal(back.code, 'invalid_argument');
  assert.match(textIn(back), /nothing was done.*speaks of a bot or an assistant.*as the owner/s);
  assert.equal(tool.ran.length, 0);
  assert.equal((await create('The lamp is broken.')).code, undefined);
  assert.equal(tool.ran.length, 1);
  // No second refusal in this run: the floor above asks the owner instead.
  await create(SLIP);
  assert.equal(tool.ran.length, 2);
  await w.end();
});
