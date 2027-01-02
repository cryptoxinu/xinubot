import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type OwnerAct, type TakeRecorder, registerRecorder } from '../../src/computers/index.ts';
import { atWork, rest } from '../support/engine-start.ts';
import { type ComputerLab, type Eye, computerLab, press, typed } from '../support/computer-lab.ts';
import { SCREEN, tabId } from '../support/scripted-source.ts';

const CANARY = 'canary-of-a-secret-5b1e';
class Notes implements TakeRecorder {
  readonly begun: Parameters<TakeRecorder['begin']>[0][] = [];
  readonly acts: OwnerAct[] = [];
  readonly ended: string[] = [];
  fails = false;
  begin(t: Parameters<TakeRecorder['begin']>[0]): void {
    this.begun.push(t);
  }
  act(a: OwnerAct): void {
    this.acts.push(a);
    if (this.fails) throw new Error(`cannot keep ${JSON.stringify(a)}`);
  }
  end(_: string, why: string): void {
    this.ended.push(why);
  }
}
async function begin(t: TestContext): Promise<{ lab: ComputerLab; phone: Eye; notes: Notes }> {
  const notes = new Notes();
  const lab = await computerLab(t, { wire: () => registerRecorder(notes) });
  const { run } = await atWork(lab.x);
  lab.source.works(run.id);
  const phone = lab.device();
  await phone.look();
  lab.source.paint('p');
  await rest();
  return { lab, phone, notes };
}
const box = (x: number) => ({ x, y: 0, width: 100, height: 100 });

test('record.handed: each act once, in order, and nothing of a secret, a foreign frame or another tab', async (t) => {
  const { lab, phone, notes } = await begin(t);
  const { source } = lab;
  await phone.take({ record: true });
  source.paint('p');
  await rest();
  assert.equal(phone.last('control').recording, true);
  assert.deepEqual(notes.begun, [{ takeId: phone.takeId, computer: SCREEN, space: 'work', at: tabId(1) }]);
  const page = source.at();
  page.path = '/form';
  page.fields = [{ ...box(0), role: 'textbox', label: 'City' }];
  await phone.input(...press(5, 5));
  await phone.input(typed('Lis'), typed('bon'));
  await phone.input({ kind: 'scroll', x: 5, y: 5, dx: 0, dy: 40 });
  await phone.input({ kind: 'key', code: 'Enter', down: true }, { kind: 'key', code: 'Enter', down: false });
  const field = { origin: 'https://site-1.example', path: '/form', role: 'textbox', label: 'City' };
  const { takeId } = phone;
  assert.deepEqual(notes.acts, [
    { takeId, n: 1, ...field, kind: 'press' },
    { takeId, n: 2, ...field, kind: 'type', text: 'Lisbon' },
    { takeId, n: 3, ...field, kind: 'key', text: 'Enter' },
  ]);
  notes.acts.length = 0;
  for (const label of ['Password', 'Code', 'Card number']) {
    page.fields = [{ ...box(0), role: 'textbox', label: `${label} ${CANARY}`, secret: true }];
    await phone.input(typed(CANARY), { kind: 'key', code: 'KeyA', down: true });
  }
  page.fields = [{ ...box(0), origin: 'https://frame.example', role: 'textbox', label: CANARY }];
  await phone.input(typed(CANARY));
  page.fields = [];
  source.tab(2, { path: `/${CANARY}` });
  source.front = tabId(2);
  await phone.input(typed(CANARY));
  assert.equal(notes.acts.length, 8);
  assert.ok(!JSON.stringify(notes.acts).includes(CANARY));
  assert.ok(notes.acts.every((a) => a.path === '' && a.label === '' && !('text' in a)));
  // "Stop" ends the recording and not the take.
  await phone.ask({ kind: 'record_stop' });
  assert.deepEqual(
    [notes.ended, phone.holder, phone.last('control').recording],
    [['stop'], 'owner', undefined],
  );
  await phone.input(typed('more'));
  assert.equal(notes.acts.length, 8);
  // The act of a recorder that fails is in no log, and ends nothing.
  await phone.back();
  assert.deepEqual(notes.ended, ['stop']);
  await phone.take({ record: true });
  notes.fails = true;
  source.front = tabId(1);
  page.fields = [{ ...box(0), role: 'textbox', label: 'City' }];
  await phone.input(...press(5, 5));
  await phone.input(typed('Porto-of-a-canary'));
  assert.equal(await phone.back(), null);
  assert.deepEqual(notes.ended, ['stop', 'hand_back']);
  await rest();
  // record.nothing_kept
  for (const text of [CANARY, 'Porto-of-a-canary', 'Lisbon']) assert.deepEqual(lab.finds(text), [], text);
});

test('record.asked: only what the owner signed for is recorded, and only where somebody can', async (t) => {
  const { phone, notes } = await begin(t);
  await phone.take();
  await phone.input(typed('x'), ...press(1, 1));
  await phone.back();
  assert.deepEqual([notes.begun, notes.acts, notes.ended], [[], [], []]);

  const lab = await computerLab(t);
  const eye = lab.device();
  const { gen } = lab;
  await eye.take({ record: true });
  assert.equal(eye.refusal(), 'unsupported');
  assert.deepEqual([lab.gen, eye.holder], [gen, 'none']);
});

test('record.lost: a take that ends by itself ends its recording', async (t) => {
  const { phone, notes } = await begin(t);
  await phone.take({ record: true });
  await phone.ask({ kind: 'background' });
  assert.deepEqual(notes.ended, ['lost']);
});
