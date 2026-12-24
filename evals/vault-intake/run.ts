/**
 * Scores the code recogniser on one half of the set: `node run.ts dev` while the rules are worked on, `node run.ts held`
 * once at the end. `DETAIL=1` lists each miss and each false catch.
 */
import { PatternRedactor } from '../../daemon/src/redact/pattern-redactor.ts';
import { CASES, type Case } from './corpus.ts';
import { recognise } from './recognise.ts';
import { type Reader, line, score } from './score.ts';

const set = process.argv[2] === 'held' ? 'held' : process.argv[2] === 'all' ? 'all' : 'dev';
const cases = CASES.filter((c) => set === 'all' || c.set === set);
const redactor = new PatternRedactor();

/** What the daemon does today: the redactor alone, and what it finds is lost. */
const today: Reader = (text) => ({ spans: redactor.redact(text).edits, asked: false });

const out: string[] = [`set: ${set}, ${cases.length} messages`, ''];
out.push(line('redactor alone (today)', score(cases, today)));
const all = score(cases);
out.push(line('code, all three steps', all));
out.push('');
out.push(`missed and handed to the second reader: ${all.missedButAsked} of ${all.missed}`);
out.push(`clean messages handed to the second reader: ${all.cleanAsked} of ${all.clean}`);
out.push('');

const tags = [...new Set(cases.flatMap((c) => c.tags))].sort();
for (const tag of tags) {
  const part = score(cases.filter((c) => c.tags.includes(tag)));
  out.push(`${tag.padEnd(16)} secrets ${String(part.secrets).padStart(3)}  missed ${part.missed}`);
}

if (process.env['DETAIL'] === '1') {
  const show = (c: Case): string => {
    let text = c.text;
    for (const s of recognise(c.text).toReversed())
      text = `${text.slice(0, s.start)}⟦${s.kind}:${s.by}⟧${text.slice(s.end)}`;
    return `${c.id} ${text.replaceAll('\n', ' ⏎ ')}`;
  };
  const byId = new Map(cases.map((c) => [c.id, c]));
  out.push('', 'missed:');
  for (const id of new Set(all.missedCases)) out.push(`  ${show(byId.get(id)!)}`);
  out.push('', 'false:');
  for (const id of all.falseCases) out.push(`  ${show(byId.get(id)!)}`);
}
process.stdout.write(`${out.join('\n')}\n`);
