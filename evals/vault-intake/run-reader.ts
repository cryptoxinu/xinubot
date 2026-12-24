/**
 * Code first, then a second reader for the messages code hands over: those in which it found something, and those in
 * which it found nothing and `suspect` says to look. The reader may add a part to take out; it removes none.
 *
 * `node run-reader.ts <program> dev|held|check [all]`. `<program>` is `apple/read.swift`, built with
 * `swiftc -O -o read read.swift`: macOS's own on-device model. With `all` the reader gets every message, which shows
 * what handing over only some of them costs. `DETAIL=1` lists each miss and each false catch.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { CHECK_CASES } from './corpus-check.ts';
import { CASES } from './corpus.ts';
import { recognise, suspect } from './recognise.ts';
import { type Reading, line, score } from './score.ts';

const HOW = [
  'You read one message that a person wrote to their own assistant. Find every secret value in it.',
  'A secret value opens or proves something: a password or passphrase, a PIN, a code for a door, gate, alarm, lock or',
  'safe, a card number with its expiry date and security code, a bank account, routing or IBAN number, a passport,',
  'licence, tax or social security number, a licence key, an API key or token, a recovery code, a Wi-Fi password, the',
  'answer to a security question. A value may be spoken: "four four seven one", "hunter two two".',
  'Not secret: names, user names, e-mail addresses, phone numbers, street addresses, dates, times, prices, sizes, and',
  'numbers of orders, bookings, flights, invoices, tickets, rooms and models. A message that only talks about a',
  'password or a code, and gives none, has no secret.',
  'Answer with each secret value on its own line, copied exactly as it stands in the message, and nothing else.',
  'If there is none, answer NONE.',
].join(' ');

const [program, which = 'dev', scope = 'some'] = process.argv.slice(2);
if (program === undefined) throw new Error('usage: node run-reader.ts <program> dev|held [all]');
const cases = which === 'check' ? CHECK_CASES : CASES.filter((c) => c.set === which);

const child = spawn(program, [], { stdio: ['pipe', 'pipe', 'inherit'] });
const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function ask(text: string): Promise<{ text: string; ms: number; failed: boolean }> {
  child.stdin.write(`${JSON.stringify({ how: HOW, text })}\n`);
  const { value } = await answers.next();
  return JSON.parse(String(value)) as { text: string; ms: number; failed: boolean };
}

const readings = new Map<string, Reading>();
const times: number[] = [];
let failed = 0;
for (const c of cases) {
  const spans = recognise(c.text).map(({ start, end }) => ({ start, end }));
  const handed = scope === 'all' || spans.length > 0 || suspect(c.text);
  if (handed) {
    const answer = await ask(c.text);
    times.push(answer.ms);
    if (answer.failed) failed++;
    for (const raw of answer.text.split('\n')) {
      const value = raw
        .replace(/^[-*•\d.)\s]+(?=\S)/, (lead) => (c.text.includes(raw.trim()) ? '' : lead))
        .trim();
      if (value === '' || /^none\.?$/i.test(value)) continue;
      const at = c.text.indexOf(value);
      if (at >= 0) spans.push({ start: at, end: at + value.length });
    }
  }
  readings.set(c.text, { spans, asked: handed });
}
child.stdin.end();

const result = score(cases, (text) => readings.get(text) ?? { spans: [], asked: false });
const sorted = times.toSorted((a, b) => a - b);
const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
const out = [
  `set: ${which}, ${cases.length} messages, reader gets ${scope === 'all' ? 'every message' : 'what code hands over'}`,
  '',
  line('code alone', score(cases)),
  line('code, then the reader', result),
  '',
  `messages the reader got: ${times.length} of ${cases.length}; no answer: ${failed}`,
  `time for one message: median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms`,
];
if (process.env['DETAIL'] === '1') {
  const byId = new Map(cases.map((c) => [c.id, c]));
  out.push(
    '',
    'missed:',
    ...[...new Set(result.missedCases)].map((id) => `  ${id} ${byId.get(id)?.tags.join(' ')}`),
  );
  out.push('', 'false:', ...result.falseCases.map((id) => `  ${id} ${byId.get(id)?.text}`));
}
process.stdout.write(`${out.join('\n')}\n`);
