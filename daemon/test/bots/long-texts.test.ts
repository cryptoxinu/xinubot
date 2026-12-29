import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capOf } from '../../src/bots/home-paths.ts';
import { PREFIX_CAP } from '../../src/prompt/assemble.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** Russian lines of exactly so many characters in all, the last one marked. */
const russian = (characters: number, end: string): string => {
  const lines = 'Никогда не отправляй письма соседям без моего согласия.\n'.repeat(characters);
  return lines.slice(0, characters - end.length - 1) + end + '\n';
};

test('daemon.long_texts: a bot whose texts in Russian are as long as they may be starts a new conversation with all of them', async (t) => {
  const d = await wholeDaemon(t, [says('Готово.')]);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  const own = ['owner/PROFILE.md', 'owner/STANDING.md', 'bots/primary/SOUL.md'];
  const texts = [...own, 'bots/primary/memory/personal/MEMORY.md'].map((path, i) => ({
    ...{ path, text: russian(capOf(path) ?? assert.fail(path), `КОНЕЦ${i}`) },
  }));
  const rules = Array.from({ length: 4 }, (_, i) => russian(990, `ПРАВИЛО${i}`).replaceAll('\n', ' ').trim());
  const corrections = rules.map((r) => `- 09:30 [personal] ${r} {src: msg_1; origin: owner}\n`).join('');
  const files = [...texts, { path: 'bots/primary/corrections.md', text: corrections }];
  d.store.tx((tx) =>
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' }, files },
    }),
  );
  assert.equal(await d.ask(await d.thread(), 'Привет'), 'succeeded', d.lines.slice(-8).join(''));
  const fixed = (d.script.seen.at(-1)?.head ?? []).reduce((n, h) => n + textTokens(h.body), 0);
  assert.ok(fixed > PREFIX_CAP, `more than what ships may take: ${fixed}`);
  const asked = d.server.calls().at(-1)?.body ?? '';
  for (const end of ['КОНЕЦ0', 'КОНЕЦ1', 'КОНЕЦ2', 'КОНЕЦ3', ...rules.map((_, i) => `ПРАВИЛО${i}`)])
    assert.ok(asked.includes(end), `${end} is not in the request`);
});
