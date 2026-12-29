import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { PART_FIGURES } from '../../src/prompt/assemble.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const uses = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const textOf = (seen: Seen): string =>
  [...seen.head.map((h) => h.body), ...seen.blocks.map((b) => b.text ?? b.body)].join('\n');
const isWriting = (seen: Seen): boolean => /^BRIEF /m.test(textOf(seen));

/** What the bot asks for, by a word of the owner. */
const WANTS: Record<string, JsonObject> = {
  Nora: {
    channel: 'text',
    recipients: [{ handle: '+12125550101', entity: 'Nora' }],
    brief: 'late tonight, there by eight',
  },
  Priya: {
    channel: 'mail',
    recipients: [{ handle: 'priya@holt.example' }],
    brief: 'the plan comes on Friday',
    subject: 'The plan',
  },
};
/** For this one the bot looks for a tool first, by the owner's own words. */
const LOOKS = 'write Anna that I come later';
const TO_ANNA = { channel: 'text', recipients: [{ handle: '+12125550144' }], brief: 'I come later' };
WANTS['keys'] = { ...WANTS['Nora'], brief: 'bring the spare keys' };
WANTS['umbrella'] = { ...WANTS['Nora'], brief: 'take an umbrella' };
WANTS['cinema'] = { ...WANTS['Nora'], brief: 'cinema on Saturday, does it suit' };
/** What the model writes: at first in the words of a machine. */
const WRITES: [about: string, first: string, better: string | null][] = [
  ['I come later', 'I come later', 'I come later'],
  [
    'late tonight',
    "I hope this message finds you well! I wanted to reach out to let you know that I'm running late — I'll be there by eight.",
    "I'm running late tonight, sorry. I'll be there by eight.",
  ],
  ['spare keys', 'I hope this finds you well! bring the spare keys please', null],
  ['umbrella', 'I hope this finds you well! take an umbrella please', 'take an umbrella'],
  ['cinema', "Cinema on Saturday? Sorry, it's short notice.", 'cinema on Saturday? does it suit'],
  [
    'the plan comes',
    'The plan comes on Friday, and I will send it to you then.',
    'The plan comes on Friday.',
  ],
];
/** How often the connection breaks before the better one comes. */
const BREAKS: Record<string, number> = { 'late tonight': 1, umbrella: 2 };
function answers(seen: Seen): Turn {
  const text = textOf(seen);
  if (isWriting(seen)) {
    const about = Object.keys(BREAKS).find((x) => /^BRIEF .*$/m.exec(text)?.[0].includes(x));
    if (about !== undefined && /^DRAFT /m.test(text) && (BREAKS[about] ?? 0) > 0) {
      BREAKS[about] = (BREAKS[about] ?? 0) - 1;
      return { events: [{ breaks: 'reset' }] };
    }
    const [, first = '', better = ''] =
      WRITES.find(([about]) => /^BRIEF .*$/m.exec(text)?.[0].includes(about)) ?? [];
    const answer = /^DRAFT /m.test(text) ? better : first;
    // Without a better one the model has nothing to give but talk.
    return says(answer === null ? 'Of course!' : JSON.stringify({ text: answer, missing: [] }));
  }
  const last = seen.blocks.at(-1);
  if (last?.type === 'text' && last.text?.includes(LOOKS) === true)
    return uses('tool_search', { op: 'search', query: LOOKS });
  if (last?.type !== 'text' && /name[\\":]+draft_message/.test(last?.text ?? last?.body ?? ''))
    return uses('tool_call', { op: 'call', name: 'draft_message', operation: 'draft', args: TO_ANNA });
  const wanted = Object.keys(WANTS).findLast((word) => last?.text?.includes(word));
  if (last?.type !== 'text' || wanted === undefined) return says('It is on the card.');
  return uses('draft_message', { op: 'draft', ...WANTS[wanted] });
}

/** Texts and mail, whose later lanes bring them. All the rest is the daemon that ships. */
const withChannels = (m: DaemonModule): DaemonModule => {
  if (m.name !== 'voices') return m;
  const channels = new FixtureChannel().module();
  return { ...m, wire: (h) => void (channels.wire(h), m.wire(h)) };
};
// Its mail is made up, so the one that ships stays away.
const o = { swap: withChannels, spaces: ['personal', 'work'], without: ['mail', 'slack', 'apple-messages'] };

const ask = async (d: WholeDaemon, text: string, space: string): Promise<DraftCard & { cardId: string }> => {
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space });
  const { id } = thread as { id: string };
  assert.equal(await d.ask(id, text), 'succeeded', d.lines.slice(-8).join(''));
  return cardOf(d, "thread_id = ? AND kind = 'draft'", id);
};
const cardOf = (d: WholeDaemon, where: string, value: string): DraftCard & { cardId: string } => {
  const [row] = d.rows(`SELECT id, body FROM cards WHERE ${where} ORDER BY id DESC LIMIT 1`, value);
  assert.ok(row !== undefined, d.lines.slice(-8).join(''));
  return { ...(JSON.parse(String(row['body'])) as DraftCard), cardId: String(row['id']) };
};
const written = (d: WholeDaemon): string[] => d.script.seen.filter(isWriting).map(textOf);

test('daemon.voices: written as the owner writes to that person, corrected once, and killed in between', async (t) => {
  const d = await wholeDaemon(t, answers, o);
  d.store.tx((tx) => {
    for (const space of ['personal', 'work'] as const)
      FixtureChannel.connect(tx, space, `sam@${space}.example`);
  });
  assert.equal(await d.host.need('voices'), 'ready', d.lines.slice(-8).join(''));

  // The right voice, and what sounds like a machine never gets to the owner.
  const first = await ask(d, "Text my friend Nora that I'm late tonight, there by eight.", 'personal');
  assert.equal(first.voice, 'personal-friend');
  assert.equal(
    first.text,
    "I'm running late tonight, sorry. I'll be there by eight.",
    d.lines.slice(-12).join(''),
  );
  assert.equal((first.lint as JsonObject | undefined)?.['passed'], true);
  // The connection broke once before the better text came, and the same was asked again.
  assert.equal(written(d).length, 3);
  assert.match(written(d)[1] ?? '', /^FIX\n[\s\S]*LN-01/m);
  assert.equal(written(d)[1], written(d)[2]);

  // The owner corrects it on the phone, and the daemon is killed at once.
  const running = await d.asProcess();
  await d.phone.answer(first.cardId, { action: 'edit', rev: 1, text: 'late tonight sorry, there by eight' });
  running.child.kill('SIGKILL');
  assert.equal((await running.ended).signal, 'SIGKILL');
  assert.deepEqual(
    [cardOf(d, 'id = ?', first.cardId).text, cardOf(d, 'id = ?', first.cardId).rev],
    ['late tonight sorry, there by eight', 2],
  );

  const again = await wholeDaemon(t, answers, { ...o, root: d.root });
  assert.equal(await again.host.need('voices'), 'ready');
  const next = await ask(again, 'Ask my friend Nora about the cinema on Saturday.', 'personal');
  assert.equal(next.text, 'cinema on Saturday? does it suit');
  assert.match(next.voiceReason, /as you changed the last one to them/);
  const [about = ''] = written(again);
  assert.match(about, /<corrected>[\s\S]*The owner made it: "late tonight sorry, there by eight"/);
  assert.equal(
    again.rows("SELECT 1 FROM cards WHERE kind IN ('question', 'proposal')").length,
    0,
    'and nobody was asked',
  );

  // No second text comes, and the client would ask once more for the form it wants. Two calls are all that a draft gets,
  // so code takes out what it can, and the card says what it is.
  const writings = written(again).length;
  const rough = await ask(again, 'Ask my friend Nora to bring the spare keys.', 'personal');
  assert.equal(written(again).length - writings, 2);
  assert.equal(rough.text, 'bring the spare keys please');
  assert.ok(rough.flags.includes('rough'), JSON.stringify(rough.flags));
  assert.match(JSON.stringify(rough.notes), /This is a rough draft/);

  // A connection that breaks twice is asked no third time. Both may have been read, so both count for the day.
  const before = written(again).length;
  const broken = await ask(again, 'Tell my friend Nora to take an umbrella.', 'personal');
  assert.equal(written(again).length - before, 3);
  assert.equal(broken.text, 'take an umbrella please');
  assert.ok(broken.flags.includes('rough'), JSON.stringify(broken.flags));
  const paid = again.rows(
    `SELECT u.attempt, u.output, u.estimated, u.cost_micro > 0 AS costs FROM usage u
       JOIN drafts d ON d.run_id = u.run_id WHERE d.card_id = ? AND u.step_id LIKE '%:fix' ORDER BY u.attempt`,
    broken.cardId,
  );
  assert.deepEqual(
    paid.map((u) => ({ ...u })),
    [1, 2].map((attempt) => ({ attempt, output: 0, estimated: 1, costs: 1 })),
  );

  // Another space knows nothing of it. Whoever is not known gets its neutral voice, and one tap says who they are.
  const plan = await ask(again, 'Write to Priya that the plan comes on Friday.', 'work');
  assert.equal(plan.voice, 'work-neutral');
  assert.ok(plan.flags.includes('unknown_audience'));
  assert.doesNotMatch(written(again).at(-1) ?? '', /late tonight|Nora|<corrected>/);
  const tap = { action: 'audience', scope: 'person', handle: 'priya@holt.example', audience: 'customer' };
  await again.phone.answer(plan.cardId, tap);
  const now = (): DraftCard => cardOf(again, 'id = ?', plan.cardId);
  await until('the text in the other voice', () => now().voice === 'work-partner' && now().rev === 2);
  assert.ok(!now().flags.includes('unknown_audience'));

  // In no request is the tool offered, and a search by the owner's own words finds it among all that ship.
  const anna = await ask(again, LOOKS, 'personal');
  assert.match(anna.text, /come later/);
  const bots = again.script.seen.filter((s) => !isWriting(s) && s.tools.includes('tool_search'));
  assert.ok(bots.length > 0 && bots.every((s) => !s.tools.includes('draft_message')));
  const [one] = bots;
  const offered = (one?.head ?? []).filter((h) => one?.tools.some((n) => h.body.includes(`"name":"${n}"`)));
  assert.ok(offered.length > 0);
  const sizes = offered.map((h) => `${textTokens(h.body)} ${h.body.slice(0, 40)}`).join('\n');
  assert.ok(textTokens(offered.map((h) => h.body).join('')) <= PART_FIGURES.tools, sizes);

  await again.phone.answer(plan.cardId, { action: 'discard', rev: 2 });
  assert.equal(
    again.rows('SELECT state FROM drafts WHERE card_id = ?', plan.cardId)[0]?.['state'],
    'discarded',
  );
  assert.equal(again.rows('SELECT 1 FROM actions').length, 0, 'nothing of it can go out');
  assert.doesNotMatch([...d.lines, ...again.lines].join(''), /late tonight|cinema on|plan comes/);
});
