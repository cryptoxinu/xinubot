import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanLong } from '../../src/mcp/clean-long.ts';
import { KNOWN_KEY, clean } from '../support/real-redactor.ts';
import { SECRETS } from '../support/secrets.ts';

const MOST = 1_100_000;
const DASHES = '-----';
const block = (inside: string, isEnded = true): string =>
  `${DASHES}BEGIN PRIVATE KEY${DASHES}\n${inside}\n${isEnded ? `${DASHES}END PRIVATE KEY${DASHES}` : ''}`;
/** Words with something of each kind to take out, so close that each cut has some beside it. */
function long(length: number, between: string): string {
  const secrets = SECRETS.map((c) => c.text);
  const parts: string[] = [];
  for (let size = 0, n = 0; size < length; n += 1) {
    const part = `${'word '.repeat(n % 23)}${secrets[n % secrets.length] ?? ''}`;
    parts.push(part);
    size += part.length + between.length;
  }
  return parts.join(between);
}

test('results.long: where a line has no end, nothing of a key that stands across the gap is left', async () => {
  // Each line has cookies, so that no place in it is a good one, and each ends inside of a block.
  const line = `${'Cookie: session=a1b2c3a1b2c3 '.repeat(40_000)}${block('MIIabc\nMIItail')} `;
  const got = await cleanLong(line.repeat(3), clean);
  assert.match(got, /The rest of this line is left out/);
  assert.doesNotMatch(got, /MII|a1b2|END PRIVATE/);
});

test('results.long: many blocks that end and begin in one line are no stairs to fall down', async () => {
  const odd = `${DASHES}END ${DASHES}BEGIN \n`.repeat(20_000);
  const got = await cleanLong(`${'Cookie: session=a1b2c3a1b2c3 '.repeat(41_000)}${odd}`, clean);
  assert.doesNotMatch(got, /a1b2/);
});

test('results.long: a long text is cleaned a slice at a time, others get their turn, and the outcome is the same', async () => {
  const text = long(2_000_000, '\n');
  const cases: [string, string][] = [
    ['lines', text],
    ['one line', long(1_500_000, ' ').replaceAll('Cookie', 'Biscuit')],
    ['one word', `${'x'.repeat(249_990)} ${KNOWN_KEY} ${'y'.repeat(700_000)}`],
    [
      'a key right at the cut',
      `${'x '.repeat(124_990)}password:\u00a0 hunter2hunter2 ${'y '.repeat(300_000)}`,
    ],
    ['a block over many slices', `${text}\n${block('MIIabc\n'.repeat(150_000))}\nafter it\n`],
    ['a block without an end', `${text}\n${block('MIIabc\n'.repeat(150_000), false)}`],
    ['two halves of a sign', '\u{1f600}'.repeat(400_000)],
  ];
  // The redactor takes out all from the first one to the end of the line.
  const cookies = `${long(3_000_000, ' ')}\nafter it`;
  cases.push(['one line of cookies', cookies]);
  for (const [what, given] of cases) {
    const sizes: number[] = [];
    let turns = 0;
    let isOver = false;
    const others = (): void => {
      turns += 1;
      if (!isOver) setImmediate(others);
    };
    setImmediate(others);
    const got = await cleanLong(given, (part) => {
      sizes.push(part.length);
      return clean(part);
    });
    isOver = true;
    const same = given === cookies ? got.replace('[The rest of this line is left out.]', '') : got;
    const whole = clean(given);
    let n = 0;
    while (n < whole.length && whole[n] === same[n]) n += 1;
    assert.ok(same === whole, `${what}: ${whole.slice(n - 60, n + 90)} | ${same.slice(n - 60, n + 90)}`);
    assert.ok(Math.max(...sizes) <= MOST, `${what}: ${String(Math.max(...sizes))}`);
    assert.ok(turns >= 2, `${what}: ${String(turns)}`);
  }
});
