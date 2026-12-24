/**
 * How much of what matters a model keeps when it writes a session down, once and again and again:
 * `node context/run-writer.ts <program> [threads] [passes] [together|apart]`. Planted statements are looked for by code. 'together' is the
 * plan: one digest that is rewritten each time from itself and the new session. 'apart' asks only for new lines, which
 * are appended as rows, so nothing is ever rewritten.
 */
import { mean } from '../metrics.ts';
import { chosen } from './model.ts';
import { buildStory, type Planted, type Turn } from './story.ts';

const [program = '', threads = '6', passes = '4', way = 'together'] = process.argv.slice(2);
const HOW: Record<string, string> = {
  together:
    'You keep the notes of a long chat between an owner and an assistant bot. Rewrite the notes from the old notes and the new part of the chat, in at most 40 short lines, under these headings: owner preferences, decisions with reasons, open promises (owner or bot), facts, exact names and reference numbers. Copy every name and number exactly. Newer values replace older ones. Leave out questions and small talk.',
  apart:
    'You keep the notes of a chat between an owner and an assistant bot. List what is new in this part of the chat, one short line each: owner preferences, decisions with reasons, promises (owner or bot), facts, exact names and reference numbers. Copy every name and number exactly. Leave out questions and small talk. Write only the lines.',
};
const how = HOW[way];
if (how === undefined) throw new Error('together or apart');
const story = buildStory({ weeks: 26, seed: 31 });
const model = chosen(program);
const planted = (t: Turn): Planted[] => [
  ...t.planted,
  ...(t.said === undefined ? [] : [t.said]),
  ...t.steps.flatMap((s) => (s.planted === undefined ? [] : [s.planted])),
];
const spoken = (t: Turn): string =>
  [
    `Owner: ${t.text}`,
    ...t.steps.flatMap((s) => (s.planted === undefined ? [] : [`Tool result: ${s.planted.text}`])),
    `Bot: ${t.said?.text ?? 'Done, here is the short version. Two points are still open and I marked them in the draft.'}`,
  ].join('\n');

/** Kept after 1, 2, ... passes, for the statements of the first part and for all so far. */
const kept: Record<string, number[]> = {};
const add = (k: string, v: boolean): void => void (kept[k] ??= []).push(+v);
const started = performance.now();
let calls = 0;
try {
  for (let n = 0; n < Number(threads); n++) {
    const turns = story.filter((t) => t.thread === n);
    let notes = '';
    const so: { p: Planted; pass: number }[] = [];
    let from = 0;
    for (let pass = 0; pass < Number(passes); pass++) {
      // A part ends once it holds six statements or 24 turns.
      let to = from;
      let count = 0;
      while (to < turns.length && to - from < 24 && count < 6) count += planted(turns[to++] as Turn).length;
      const part = turns.slice(from, to);
      from = to;
      for (const p of part.flatMap(planted)) {
        for (let k = so.length - 1; k >= 0; k--) if (so[k]?.p.key === p.key) so.splice(k, 1);
        so.push({ p, pass });
      }
      const chat = part.map(spoken).join('\n');
      const answer = await model.ask(
        how,
        way === 'together'
          ? `Old notes:\n${notes === '' ? '(none)' : notes}\n\nNew part of the chat:\n${chat}`
          : chat,
        900,
      );
      calls++;
      if (answer === '') add('empty answers', true);
      notes = way === 'together' ? (answer === '' ? notes : answer) : `${notes}\n${answer}`;
      for (const x of so) {
        const ok = notes.includes(x.p.value);
        add(`written ${pass - x.pass + 1} times`, ok);
        if (x.pass === pass) add(`new: ${x.p.key.split(':')[0]}`, ok);
        if (x.pass === pass && x.p.reason !== undefined)
          add('new: reason of a decision', notes.includes(x.p.reason));
      }
    }
  }
} finally {
  model.close();
}
console.log(
  `${model.name}, ${way}: ${calls} calls, ${((performance.now() - started) / calls / 1000).toFixed(1)} s each, ${model.spent().toFixed(3)} dollars`,
);
for (const k of Object.keys(kept).sort())
  console.log(`${k.padEnd(28)} ${(100 * mean(kept[k] ?? [])).toFixed(0)} percent of ${kept[k]?.length}`);
