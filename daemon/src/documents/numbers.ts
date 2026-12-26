import { type Decimal, format, negate, parse, scaled } from './decimal.ts';
import { currencyOf } from './formats.ts';

export interface NumberText {
  /** Its digits when the point is the decimal mark, and when the comma is. Null where that is no number. */
  point: string | null;
  comma: string | null;
  unit?: string;
  percent?: true;
  /** `007`: a mark and no count. */
  zeros?: true;
  /** More digits than a spreadsheet keeps. */
  long?: true;
}

const UNIT = String.raw`[\p{L}\p{Sc}.]{1,4}`;
const GAP = String.raw`[ \u00a0\u202f]*`;
const NUMBER = new RegExp(
  String.raw`^(\()?([+\-−]?)${GAP}(${UNIT})??${GAP}([+\-−]?)(\d[\d.,'’ \u00a0\u202f]*|[.,]\d+)(?:[eE]([+-]?\d{1,3}))?${GAP}(%|${UNIT})?${GAP}([\-−]?)(\))?$`,
  'u',
);
/** From this many digits after a plus it is a telephone number. */
const PHONE = /^\+\d[\d ]{6,}$/;
const LONGEST = 60;

/** The whole part may be in groups of three, by one sign that is not the decimal mark. */
function reading(core: string, mark: '.' | ','): string | null {
  const at = core.lastIndexOf(mark);
  if (at !== core.indexOf(mark)) return null;
  const [whole, part] = at < 0 ? [core, ''] : [core.slice(0, at), core.slice(at + 1)];
  if (!/^\d*$/.test(part) || (whole === '' && part === '')) return null;
  if (/^\d*$/.test(whole)) return `${whole === '' ? '0' : whole}${part === '' ? '' : `.${part}`}`;
  // `1,50,000`: in India the groups before the last one have two digits.
  if (mark === '.' && /^[1-9]\d?(?:,\d{2})+,\d{3}$/.test(whole))
    return `${whole.replaceAll(',', '')}${part === '' ? '' : `.${part}`}`;
  const groups = whole.split(/[.,'’ \u00a0\u202f]/);
  const signs = new Set(whole.replaceAll(/\d/g, ''));
  const [first = ''] = groups;
  if (signs.size !== 1 || !/^[1-9]\d{0,2}$/.test(first) || !groups.slice(1).every((g) => /^\d{3}$/.test(g)))
    return null;
  return `${groups.join('')}${part === '' ? '' : `.${part}`}`;
}

/** By far the most numbers of a file: digits with one mark, and at most a minus. */
const SIMPLE = /^(-?)([1-9]\d*|0)([.,])(\d+)$/;
function simple(t: string): NumberText | null {
  const m = SIMPLE.exec(t);
  if (m === null) return null;
  const [, sign = '', whole = '', mark, part = ''] = m;
  if (whole.length + part.length > 15) return null;
  const decimal = `${sign}${whole}.${part}`;
  // The mark may also part a group of three.
  const group = part.length === 3 && whole.length <= 3 && whole !== '0' ? `${sign}${whole}${part}` : null;
  return mark === '.' ? { point: decimal, comma: group } : { point: group, comma: decimal };
}

/** What one text can mean as a number: with a sign, a currency or a percent sign beside it. Null for no number. */
export function numberText(text: string): NumberText | null {
  // Exports put a sign before a minus, so that no spreadsheet takes the value for a formula.
  const t = text.trim().replace(/^'(?=[-+]\d)/, '');
  if (t.length > LONGEST || !/\d/.test(t)) return null;
  // `$(12.50)`: the bracket is the minus, and what stands before it the currency.
  const before = /^([\p{L}\p{Sc}.]{1,4})\s*(\(.*\))$/u.exec(t);
  if (before !== null && currencyOf(before[1] ?? '') !== null) {
    const inside = numberText(before[2] ?? '');
    return inside === null || inside.unit !== undefined || inside.percent === true
      ? null
      : { ...inside, unit: currencyOf(before[1] ?? '') ?? '' };
  }
  if (/^[1-9]\d{0,14}$/.test(t)) return { point: t, comma: t };
  const quick = simple(t);
  if (quick !== null) return quick;
  if (PHONE.test(t)) return null;
  const m = NUMBER.exec(t);
  if (m === null) return null;
  const [, open, sign1 = '', unit1, sign2 = '', body = '', power, unit2, sign3 = '', close] = m;
  if ((open === undefined) !== (close === undefined)) return null;
  const signs = [sign1, sign2, sign3, open ?? ''].filter((s) => s !== '');
  if (signs.length > 1) return null;
  const percent = unit2 === '%';
  const named = [unit1, percent ? undefined : unit2].filter((u) => u !== undefined);
  const [unit] = named.map(currencyOf);
  if (named.length > 1 || (named.length === 1 && unit == null)) return null;
  const core = body.trim();
  // `12E3` is a mark of a part or a flat. A power says so by its sign or beside a fraction.
  if (power !== undefined && !/^[+-]/.test(power) && !/[.,]/.test(core)) return null;
  const isLess = signs[0] !== undefined && signs[0] !== '+';
  const made = (mark: '.' | ','): string | null => {
    const digits = reading(core, mark);
    const value: Decimal | null =
      digits === null ? null : parse(power === undefined ? digits : `${digits}e${power}`);
    if (value === null) return null;
    // As the file writes it, zeros at the end included, where nothing has to be worked out.
    if (!isLess && !percent && power === undefined) return digits;
    return format(scaled(isLess ? negate(value) : value, percent ? 2 : 0));
  };
  const [point, comma] = [made('.'), made(',')];
  if (point === null && comma === null) return null;
  const count = core.replaceAll(/\D/g, '').length;
  return {
    ...{ point, comma },
    ...(unit == null ? {} : { unit }),
    ...(percent ? { percent } : {}),
    ...(/^0\d/.test(core) ? { zeros: true } : {}),
    ...(count > 15 && /^\d+$/.test(core) ? { long: true } : {}),
  };
}
