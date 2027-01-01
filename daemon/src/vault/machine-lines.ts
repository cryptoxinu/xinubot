/** What the lines for a machine on a passport or an identity card say (ICAO 9303). */
export interface MachineLines {
  number: string;
  /** `2031-04-15`. Null: it cannot be read. */
  expiry: string | null;
  isPassport: boolean;
  /** Both figures passed the check digit that stands beside them. */
  isChecked: boolean;
}

/** The figures that a reader takes for letters, where only figures can stand. */
const FIGURES: Readonly<Record<string, string>> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  B: '8',
  G: '6',
};
const inFigures = (s: string): string => [...s].map((c) => FIGURES[c] ?? c).join('');

const WEIGHTS = [7, 3, 1] as const;
const valueOf = (c: string): number => (c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
const digitOf = (s: string): number =>
  [...s].reduce((sum, c, i) => sum + valueOf(c) * (WEIGHTS[i % 3] ?? 1), 0) % 10;
const fits = (s: string, digit: string): boolean => digitOf(s) === Number(inFigures(digit));

/** Where the number and the end of a paper stand, in each of the three forms. */
const FORMS = [
  { lines: 2, length: 44, number: [1, 0], expiry: [1, 21] },
  { lines: 2, length: 36, number: [1, 0], expiry: [1, 21] },
  { lines: 3, length: 30, number: [0, 5], expiry: [1, 8] },
] as const;

/** Null: there are none in this text. */
export function machineLines(text: string): MachineLines | null {
  const lines = text
    .toUpperCase()
    .split('\n')
    .map((line) => line.replace(/\s/g, '').replace(/[«≪]/g, '<<').replace(/[‹〈]/g, '<'));
  for (const { lines: count, length, number, expiry } of FORMS)
    for (let i = 0; i + count <= lines.length; i++) {
      const its = lines.slice(i, i + count).map((line) => fitted(line, length));
      if (its.some((line) => line === null) || !/^[PIACV]/.test(its[0] ?? '')) continue;
      const at = ([line, from]: readonly [number, number], long: number): string =>
        its[line]?.slice(from, from + long) ?? '';
      const [value, digit] = [at(number, 9), at([number[0], number[1] + 9], 1)];
      const end = inFigures(at(expiry, 6));
      const isEnd = fits(end, at([expiry[0], expiry[1] + 6], 1));
      const its9 = value.replace(/<+$/, '');
      if (its9 === '' || its9.includes('<')) continue;
      const day = dayOf(end);
      const isNumber = fits(value, digit);
      // Without one proof this is any line of capitals.
      if (!isNumber && !(isEnd && day !== null)) continue;
      return {
        ...{ number: its9, expiry: day, isPassport: its[0]?.startsWith('P') === true },
        isChecked: isNumber && isEnd && day !== null,
      };
    }
  return null;
}

/** The signs at the end of a line are all the same, and a reader miscounts them. */
function fitted(line: string, length: number): string | null {
  if (!/^[A-Z0-9<]+$/.test(line) || Math.abs(line.length - length) > 4 || !line.includes('<')) return null;
  return line.slice(0, length).padEnd(length, '<');
}

/** The two figures of the year mean one of this century: no paper that is in use has ended in the last. */
function dayOf(figures: string): string | null {
  const [, year, month, day] = /^(\d{2})(\d{2})(\d{2})$/.exec(figures) ?? [];
  if (year === undefined || month === undefined || day === undefined) return null;
  const date = new Date(`20${year}-${month}-${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.getUTCDate() !== Number(day)
    ? null
    : date.toISOString().slice(0, 10);
}
