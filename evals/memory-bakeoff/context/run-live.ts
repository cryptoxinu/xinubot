/**
 * The continuity test with a model that answers: `node context/run-live.ts <program> [questions] [planned|proposed]`. It
 * plays the half year with the design, gives the model exactly what would be in front of it at each question, and scores
 * the answer by code. With `E8_URL`, `E8_MODEL`, `E8_KEY` and `E8_CAP` (dollars) set it asks that model, else the
 * on-device one. A question costs about 1,500 to 3,000 tokens of input and 120 of output.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mean } from '../metrics.ts';
import { Rng } from '../rng.ts';
import { fixed, memories, play, type Outcome } from './engine.ts';
import { FACTS, WRITER, type ModelFacts } from './models.ts';
import { chosen } from './model.ts';
import { recallFrom, reserved } from './recall-store.ts';
import { limits } from './rule.ts';
import { judge, type Verdict } from './judge.ts';
import { buildStory } from './story.ts';

const [program = '', count = '40', which = 'proposed'] = process.argv.slice(2);
const HOW =
  'You are the assistant of one owner. Below are your notes and the chat so far. Answer the last message in at most three sentences. Use exact names and values from the notes; the newest one holds. If a decision, a promise or a preference bears on the message, say which. If the notes do not tell, say that you do not know.';
const planned = which === 'planned';
const story = buildStory({ weeks: 26, seed: 51 });
const model = chosen(program);
const tmp = mkdtempSync(join(tmpdir(), 'live-'));
const asked: { text: string; o: Outcome }[] = [];
const verdicts: Record<string, Verdict[]> = {};
try {
  const list = memories(story, 0.9, planned ? 'own' : 'words');
  const r = recallFrom(list, join(tmp, 'a.db'));
  const k = reserved(list, join(tmp, 'b.db'), 5)(r.recall);
  play(story, () => FACTS[1] as ModelFacts, WRITER, {
    name: which,
    writer: 0.9,
    caught: 0.9,
    register: false,
    limits: planned ? fixed : (m) => limits(m, WRITER, { ratio: 1.05 }),
    items: planned ? 6 : 10,
    recall: planned ? r.recall : k.recall,
    onProbe: (read, turn, o) => {
      const t = story[turn];
      if (t !== undefined)
        asked.push({
          text: `Notes and chat so far:\n${read.context
            .split('\n')
            .filter((x) => x !== '')
            .slice(-90)
            .join('\n')}\n\nStored notes for this message:\n${read.recalled}\n\nLast message: ${t.text}`,
          o,
        });
    },
  });
  r.close();
  k.close();
  for (const { text, o } of new Rng(61).shuffle(asked).slice(0, Number(count))) {
    const v = judge(await model.ask(HOW, text, 160), o.probe);
    for (const key of ['all', o.front ? 'value was in front' : 'value was not in front', o.probe.style])
      (verdicts[key] ??= []).push(v);
  }
} finally {
  model.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`${model.name}, ${which}, ${model.spent().toFixed(3)} dollars`);
for (const [k, v] of Object.entries(verdicts)) {
  const share = (x: Verdict): string => `${x} ${(100 * mean(v.map((y) => +(y === x)))).toFixed(0)}`;
  console.log(
    `${k.padEnd(24)} n ${v.length}: ${(['used', 'old value', 'asked again', 'invented or silent', 'said unknown'] as const).map(share).join(', ')} percent`,
  );
}
