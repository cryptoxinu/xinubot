import assert from 'node:assert/strict';
import { test } from 'node:test';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { type Made, calculation, filled, notesOf, withFields } from './support/calculated.ts';
import { madeForm } from './support/made.ts';
import { typedInViewer } from './support/viewer.ts';

/** Others by hand: `XINU_FORMS=41-300`. */
const [FIRST = 1, LAST = 40] = (process.env['XINU_FORMS'] ?? '1-40').split('-').map(Number);
/** Whole numbers of millionths, so that the truth is worked out without any code of ours. */
const ONE = 1_000_000n;

/** Always the same numbers for the same form (mulberry32). */
function dice(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}
const LOOKS = [
  { style: 0, group: ',', mark: '.' },
  { style: 2, group: '.', mark: ',' },
  { style: 4, group: "'", mark: '.' },
] as const;
type Look = (typeof LOOKS)[number];

const isLess = (v: bigint): bigint => (v < 0n ? -v : v);
/** Half away from zero. */
const divided = (a: bigint, b: bigint): bigint => ((isLess(a) * 2n + b) / (2n * b)) * (a < 0n ? -1n : 1n);
/** With a point and without zeros at the end, as a program for forms holds it. */
function held(v: bigint): string {
  const digits = isLess(v).toString().padStart(7, '0');
  return `${v < 0n ? '-' : ''}${digits.slice(0, -6)}.${digits.slice(-6)}`.replace(/\.?0+$/, '');
}
function written(v: bigint, places: number, look: Look, o: { groups: boolean; brackets: boolean }): string {
  const cut = divided(v, 10n ** BigInt(6 - places));
  const digits = isLess(cut)
    .toString()
    .padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const text = `${o.groups ? whole.replace(/\B(?=(\d{3})+$)/g, look.group) : whole}${places === 0 ? '' : look.mark + digits.slice(-places)}`;
  return cut >= 0n ? text : o.brackets ? `(${text})` : `-${text}`;
}

test('pdf.random: in forms of all kinds no total is wrong without being named', async () => {
  let [worked, named, wrong, viewed] = [0, 0, 0, 0];
  const says: string[] = [];
  const one = async (seed: number): Promise<void> => {
    const roll = dice(seed);
    const look = LOOKS[roll(3)] ?? LOOKS[0];
    /** The form was filled and saved in a viewer, which keeps bare numbers. Else somebody's program has set texts. */
    const isKept = roll(2) === 0;
    const fields: Record<string, Made> = {};
    const shapes: Record<string, { places: number; brackets: boolean; isSeen: boolean }> = {};
    const add = (name: string, value: bigint, c?: string): void => {
      const [places, brackets, isSeen] = [roll(4), roll(2) === 0, roll(6) > 0 || isKept];
      shapes[name] = { places, brackets, isSeen };
      const f = `AFNumber_Format(${places}, ${look.style}, ${brackets ? 2 : 0}, 0, "", true);`;
      const text = c === undefined && !isKept ? typed(name, value) : held(value);
      const shown = isSeen ? written(value, places, look, { groups: true, brackets }) : text;
      const isBare = c !== undefined || isKept;
      fields[name] = {
        ...{ value: text, ...(isBare ? { shown } : {}) },
        ...{ ...(isSeen ? { f } : {}), ...(c === undefined ? {} : { c }) },
      };
    };
    /** As somebody types it, with as many places as it has. */
    const typed = (name: string, value: bigint): string => {
      let places = 3;
      while (places > 0 && value % 10n ** BigInt(7 - places) === 0n) places -= 1;
      const brackets = shapes[name]?.brackets === true;
      const text = written(value, places, look, { groups: roll(2) === 0, brackets });
      // Bare digits that can be read both ways are refused, which has a test of its own.
      if (look.mark === ',' && /^-?\d{1,3}\.\d{3}$/.test(text))
        return written(value, places, look, { groups: false, brackets });
      // `15,375` is fifteen thousand, also in a German form: who means fifteen and a part writes one place more.
      return look.mark === ',' && /^\D*\d{1,3},\d{3}\D*$/.test(text)
        ? written(value, 4, look, { groups: false, brackets })
        : text;
    };
    // Hours in tenths by a price in hundredths have three places, which a German look may take for thousands.
    const amount = (): bigint =>
      BigInt(1 + roll([9, 99, 9999, 2_999_999][roll(4)] ?? 9)) *
      10n ** BigInt([4, 4, 4, 3, 5, 6][roll(6)] ?? 4);
    const count = (): bigint =>
      roll(3) === 0 ? BigInt(1 + roll(40_000)) * 1000n : BigInt(1 + roll(400)) * 100_000n;

    const values = new Map<string, bigint>();
    const lines = Array.from({ length: 2 + roll(5) }, (_, i) => i);
    const groups = lines.length > 3 ? [lines.slice(0, 2), lines.slice(2)] : [lines];
    for (const i of lines) {
      values.set(`n${i}`, count());
      values.set(`p${i}`, amount());
    }
    values.set('off', -amount());
    values.set('rate', BigInt([70, 77, 81, 190, 200, 210][roll(6)] ?? 190) * 1000n);
    const calls: [string, string, string[]][] = [
      ...lines.map((i): [string, string, string[]] => [`l${i}`, 'PRD', [`n${i}`, `p${i}`]]),
      ...groups.map((g, k): [string, string, string[]] => [`s${k}`, 'SUM', g.map((i) => `l${i}`)]),
      ['net', 'SUM', [...groups.map((_, k) => `s${k}`), 'off']],
      ['tax', 'PRD', ['net', 'rate']],
      ['total', 'SUM', ['net', 'tax']],
      ['most', 'MAX', lines.map((i) => `l${i}`)],
    ];
    /** The truth, in the order in which one hangs on the other. Null: nobody can say it. */
    const truth = (
      broken: ReadonlySet<string>,
      reached?: ReadonlySet<string>,
    ): Map<string, bigint | null> => {
      const all = new Map<string, bigint | null>(values);
      for (const name of broken) all.set(name, null);
      for (const [name, way, from] of calls) {
        if (reached?.has(name) === false) {
          all.set(name, before.get(name) ?? 0n);
          continue;
        }
        const parts = from.map((n) => all.get(n) ?? null);
        if (parts.includes(null) || broken.has(name)) all.set(name, null);
        else {
          const known = parts as bigint[];
          if (way === 'PRD') all.set(name, divided((known[0] ?? 0n) * (known[1] ?? 0n), ONE));
          else if (way === 'SUM')
            all.set(
              name,
              known.reduce((a, b) => a + b, 0n),
            );
          else
            all.set(
              name,
              known.reduce((a, b) => (b > a ? b : a)),
            );
        }
      }
      return all;
    };
    const before: Map<string, bigint | null> = truth(new Set());
    for (const [name, value] of values) add(name, value);
    for (const [name, way, from] of calls) add(name, before.get(name) ?? 0n, calculation(way, from));
    // A share is held as a part of one, and shown in hundredths.
    const rate = values.get('rate') ?? 0n;
    const shares = `${written(rate * 100n, 1, look, { groups: true, brackets: false })}%`;
    fields['rate'] = {
      ...{ value: held(rate), ...(isKept ? { shown: shares } : {}) },
      f: `AFPercent_Format(1, ${look.style});`,
    };

    const given: Record<string, string> = {};
    const broken = new Set<string>();
    let order = calls.map(([name]) => name);
    for (const name of [`n${roll(lines.length)}`, `p${roll(lines.length)}`]) {
      const value = name.startsWith('n') ? count() : amount() * (roll(5) === 0 ? -1n : 1n);
      values.set(name, value);
      given[name] = typed(name, value);
    }
    const trouble = roll(12);
    const line = lines[roll(lines.length)] ?? 0;
    if (trouble === 0) {
      fields[`p${line}`] = { ...fields[`p${line}`], value: 'n/a', shown: 'n/a' };
      if (given[`p${line}`] === undefined) broken.add(`p${line}`);
    } else if (trouble === 1) {
      fields['tax'] = { ...fields['tax'], c: 'event.value = this.getField("net").value * 0.19;' };
      broken.add('tax');
    } else if (trouble === 2) order = order.sort(() => roll(3) - 1);
    else if (trouble === 3) {
      // Without a look it keeps the text, and with it the currency.
      fields['off'] = { value: typed('off', values.get('off') ?? 0n) };
      given['off'] = `${typed('off', 5n * ONE)} $`;
      fields['total'] = { ...fields['total'], f: `AFNumber_Format(2, ${look.style}, 0, 0, "EUR ", true);` };
      broken.add('total');
      values.set('off', 5n * ONE);
    }

    /** What the change reaches. All else stays as it was and is not spoken of. */
    const reached = new Set(Object.keys(given));
    for (const [name, , from] of calls) if (from.some((n) => reached.has(n))) reached.add(name);

    const { next, answer } = await filled(await madeForm(withFields(fields, order)), given);
    const now = await valuesIn(next);
    const notes = notesOf(answer);
    const isNamed = (name: string): boolean =>
      notes
        .split('\n')
        .some((s) => s.startsWith('Not worked') && s.split('. ')[0]?.includes(`"${name}"`) === true);
    const after = new Map(
      (answer['fields'] as { name: string; after: string }[]).map((x) => [x.name, x.after]),
    );
    for (const [name, value] of truth(broken, reached)) {
      if (!calls.some(([c]) => c === name)) continue;
      if (!reached.has(name)) {
        assert.deepEqual(
          [now.get(name), isNamed(name)],
          [held(before.get(name) ?? 0n), false],
          `form ${seed}, ${name}`,
        );
        continue;
      }
      if (isNamed(name)) {
        named += 1;
        continue;
      }
      const shape = shapes[name];
      const seen =
        value === null || shape === undefined
          ? null
          : shape.isSeen && fields[name]?.f !== undefined
            ? written(value, name === 'total' && trouble === 3 ? 2 : shape.places, look, {
                ...{ groups: true, brackets: shape.brackets },
              })
            : held(value);
      const isRight =
        value !== null && now.get(name) === held(value) && [undefined, seen].includes(after.get(name));
      if (isRight) worked += 1;
      else {
        wrong += 1;
        says.push(
          `form ${seed}, ${name}: ${now.get(name) ?? ''} shown as ${after.get(name) ?? '-'}, right is ${value === null ? 'nothing' : held(value)}`,
        );
      }
    }
    // Then the owner goes on in a viewer, and it comes to the truth from what stands in the file now.
    if (!isKept || trouble < 4) return;
    values.set('off', 25n * (ONE / 10n));
    const seen = await typedInViewer(next, { off: '2.5' });
    for (const [name, value] of truth(new Set())) {
      if (!calls.some(([c]) => c === name) || value === null) continue;
      const theirs = Number(seen.get(name)?.held);
      if (Math.abs(theirs - Number(held(value))) > 2e-6 * Math.max(1, Math.abs(theirs))) {
        wrong += 1;
        says.push(`form ${seed}, ${name}: the viewer comes to ${theirs}, right is ${held(value)}`);
      }
    }
    viewed += 1;
  };
  for (let seed = FIRST; seed <= LAST; seed++) await one(seed);
  assert.deepEqual([wrong, says.slice(0, 10)], [0, []]);
  assert.ok(viewed * 5 > LAST - FIRST, `${viewed} forms went on in a viewer`);
  assert.ok(worked > named * 2, `${worked} worked out and ${named} named`);
});
