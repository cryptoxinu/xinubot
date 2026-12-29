import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forAnswer } from '../../src/tools/cards/for-answer.ts';
import { uses } from '../documents/support/talk.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { NOT_LEFT_OVER, upkept } from '../support/upkeep.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const DAY = 24 * 60 * 60_000;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const last = (seen: Seen | undefined): string =>
  JSON.stringify(seen?.blocks.at(-1) ?? null).replaceAll('\\', '');

test('daemon.question: a question of the owner stands on every day of the week, and is answered after nine', async (t) => {
  const answers = (seen: Seen): Turn =>
    last(seen).includes('Book the room')
      ? uses('ask_owner', { op: 'ask', prompt: 'Which day?', options: ['Friday', 'Monday'] })
      : says('Fine.');
  const monday = Date.parse('2026-12-21T09:00:00Z');
  const d = await wholeDaemon(t, answers, { clockOff: monday - Date.now() });
  assert.equal(await d.ask(await d.thread(), 'Good morning.'), 'succeeded');
  const { runId: id } = await d.phone.send(await d.thread(), 'Book the room');
  const runId = id as string;
  assert.equal(await d.settled(runId), 'needs_owner', d.lines.slice(-8).join(''));
  const now = (): { id: string; card: string; run: string } => {
    const [row, ...more] = d.rows(
      `SELECT c.id, c.state AS card, r.state AS run FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE c.kind = 'question' AND c.${NOT_LEFT_OVER} AND r.id = ?`,
      runId,
    );
    assert.deepEqual(more, []);
    return { id: String(row?.['id']), card: String(row?.['card']), run: String(row?.['run']) };
  };
  const lost: string[] = [];
  for (let day = 1; day <= 9; day++) {
    await upkept(d, DAY);
    const { card, run } = now();
    if (card !== 'open' || run !== 'needs_owner') lost.push(`after ${day} days: ${card}, ${run}`);
  }
  assert.deepEqual(lost, []);
  await d.phone.answer(now().id, { option: 'Monday' });
  assert.equal(await d.settled(runId, 'needs_owner'), 'succeeded');
  assert.match(last(d.script.seen.at(-1)), /"status":"answered","option":"Monday"/);
});

test('question.unattended: a run that nobody has asked for waits a day, so that the next one can ask', () => {
  const clock = { now: () => 1_000 } as Parameters<typeof forAnswer>[0]['clock'];
  assert.deepEqual(forAnswer({ clock, attended: false }, 'crd_1'), {
    needs: 'question',
    card: 'crd_1',
    expiresAt: 1_000 + DAY,
  });
  assert.ok(forAnswer({ clock, attended: true }, 'crd_1').expiresAt > 1_000 + 100 * 365 * DAY);
});
