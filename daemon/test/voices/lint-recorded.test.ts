import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { type LintInput } from '../../src/voices/lint.ts';
import { wordsOf } from '../../src/voices/normalise.ts';
import { REGISTERS, type Voice } from '../../src/voices/types.ts';
import { SHIPPED, check, exemplar, rulesOf, voice } from '../support/voices-lab.ts';

type Around = NonNullable<Parameters<typeof check>[1]>;
interface Planted {
  text: string;
  around?: Around;
}
interface Fault {
  what: string;
  rule: string;
  /** Null where this voice allows it. */
  plant: (text: string, v: Voice) => Planted | string | null;
}
const RECORDED = parse(
  readFileSync(join(import.meta.dirname, '../fixtures/voices/recorded.yaml'), 'utf8'),
) as Record<string, { brief: string; text: string }[]>;

const isClose = (v: Voice): boolean => v.register === 'casual' || v.register === 'close';
const OLD =
  'The boiler man told Rosalind that the old pump in the cellar of the mill had been replaced for 7,310 euros.';
const FAULTS: readonly Fault[] = [
  { what: 'a filler opener', rule: 'LN-01', plant: (t) => `I hope this finds you well. ${t}` },
  { what: 'one with other marks', rule: 'LN-01', plant: (t) => `I’M REACHING\u00a0OUT about this. ${t}` },
  { what: 'an eager closer', rule: 'LN-01', plant: (t) => `${t} Let me know if you have any questions.` },
  { what: 'a stock word', rule: 'LN-01', plant: (t) => `${t} That keeps it seamless for all of us.` },
  {
    ...{ what: 'the words of another register', rule: 'LN-01' },
    plant: (t, v) => `${t} ${isClose(v) ? 'Please advise on this one.' : 'No worries about the rest of it.'}`,
  },
  { what: 'not this but that', rule: 'LN-02', plant: (t) => `${t} It's not a delay, it's a better plan.` },
  {
    what: 'two triads',
    rule: 'LN-02',
    plant: (t) => `${t} It is calm, warm and dry. We ate, drank and slept.`,
  },
  {
    ...{ what: 'a sentence without an end', rule: 'LN-03' },
    plant: (t) =>
      `${t} ${'and then we went on with it because nobody had said that we should stop doing that '.repeat(3).trim()}.`.replace(
        '. and',
        '. And',
      ),
  },
  {
    ...{ what: 'full forms', rule: 'LN-04' },
    plant: (t, v) =>
      v.features.contractions === 'always'
        ? `${t} I am sure that it is fine. We will see how it goes.`
        : null,
  },
  { what: 'marks', rule: 'LN-05', plant: (t) => t.replace(/[.?]$/, '!!') },
  { what: 'a semicolon', rule: 'LN-05', plant: (t) => t.replace(/[.?] /, '; ') },
  { what: 'a long dash', rule: 'LN-05', plant: (t) => t.replace(/[.?] /, ' \u2014 ') },
  { what: 'dots', rule: 'LN-05', plant: (t) => `${t.slice(0, -1)}...` },
  { what: 'a small letter', rule: 'LN-05', plant: (t) => `${t} so that is that.` },
  {
    ...{ what: 'a greeting where the owner has none', rule: 'LN-06' },
    plant: (t) => ({
      text: `Hi there,\n\n${t}`,
      around: { mirror: { opens: [''], closes: [''], words: [30] } },
    }),
  },
  {
    ...{ what: 'an end where the owner has none', rule: 'LN-06' },
    plant: (t) => ({
      text: `${t}\n\nBest,\nSam`,
      around: { mirror: { opens: [''], closes: [''], words: [30] } },
    }),
  },
  { what: 'emoji', rule: 'LN-07', plant: (t) => `${t} 🙂🎉` },
  {
    ...{ what: 'far more than asked for', rule: 'LN-08' },
    plant: (t) => ({
      text: t,
      around: {
        length: Math.floor(wordsOf(t).length / 3),
        mirror: { opens: [''], closes: [''], words: [9] },
      },
    }),
  },
  { what: 'markup', rule: 'LN-09', plant: (t) => `${t} **This matters.**` },
  { what: 'something to fill in', rule: 'LN-09', plant: (t) => `${t} It goes to [Name of the contact].` },
  { what: 'a subject in the text', rule: 'LN-09', plant: (t) => `Subject: an update\n${t}` },
  {
    ...{ what: 'a passage of an exemplar', rule: 'LN-10' },
    plant: (t) => ({
      text: `${t} The old pump in the cellar of the mill had been replaced.`,
      around: { exemplars: [exemplar(OLD)] },
    }),
  },
  { what: 'an invented day', rule: 'LN-11', plant: (t) => `${t} We agreed that on 14 February.` },
  { what: 'an invented sum', rule: 'LN-11', plant: (t) => `${t} It costs $93.` },
  {
    ...{ what: 'a name from an exemplar', rule: 'LN-12' },
    plant: (t) => ({ text: `${t} Rosalind knows more.`, around: { exemplars: [exemplar(OLD)] } }),
  },
  {
    ...{ what: 'a figure from an exemplar', rule: 'LN-12' },
    plant: (t) => ({ text: `${t} It was 7,310 euros.`, around: { exemplars: [exemplar(OLD)] } }),
  },
  {
    ...{ what: 'a lost line', rule: 'LN-13' },
    plant: (t) => ({ text: t, around: { sources: { verbatim: ['the green door on the left'] } } }),
  },
  {
    ...{ what: 'their words said again', rule: 'LN-14' },
    plant: (t) => ({
      text: `So you want to know when the new stairs arrive. ${t}`,
      around: { sources: { answers: 'We want to know when the new stairs arrive, and who pays.' } },
    }),
  },
];

test('lint.recorded: each fault planted in the recorded messages of every voice is found, and none in a clean one', () => {
  let planted = 0;
  const wrong: string[] = [];
  assert.deepEqual(
    Object.keys(RECORDED).sort(),
    [...SHIPPED.voices.keys()].filter((v) => v !== 'owner-chat').sort(),
  );
  for (const [slug, all] of Object.entries(RECORDED)) {
    const v = voice(slug);
    for (const { brief, text } of all) {
      const look = (t: string, { sources, ...around }: Around = {}) => {
        const base: Around = { voice: v, length: wordsOf(text).length };
        return check(t, {
          ...base,
          ...around,
          sources: { brief, names: ['Priya'], ...sources },
        } satisfies Around);
      };
      const clean = look(text);
      if (!clean.passed) wrong.push(`${slug}: clean, yet ${JSON.stringify(clean.failures)}: ${text}`);
      for (const f of FAULTS) {
        const p = f.plant(text, v);
        if (p === null) continue;
        planted++;
        const report = typeof p === 'string' ? look(p) : look(p.text, p.around);
        if (report.passed || !report.failures.some((x) => x.rule === f.rule))
          wrong.push(`${slug}: ${f.what} not found, only ${rulesOf(report.failures).join()}: ${text}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(planted >= 200, `${planted} faults`);
});

test('lint.recorded: each phrase of the lists is caught in its registers and passes outside them', () => {
  const { antislop } = SHIPPED;
  const by = (register: Voice['register']): Voice => ({ ...voice('work-team'), register });
  const found = (text: string, v: Voice): LintInput['text'][] =>
    check(text, { voice: v }).failures.flatMap((f) => (f.rule === 'LN-01' ? [f.found.toLowerCase()] : []));
  for (const list of antislop.lists)
    for (const phrase of list.phrases)
      for (const register of REGISTERS) {
        const hits = found(`As it is, ${phrase} and so on.`, by(register));
        const counts = antislop.lists.some(
          (l) => (l.registers?.includes(register) ?? true) && l.phrases.some((p) => phrase.includes(p)),
        );
        assert.equal(hits.length > 0, counts, `"${phrase}" as ${register}: ${hits.join()}`);
      }
});
