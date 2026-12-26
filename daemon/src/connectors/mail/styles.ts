import { hides } from '../../web/fetch/hides.ts';

// What a reader of a mail sees of a text, as far as its styles say it. A mail is written by whoever sends it, and a text
// that only a program reads is written for that program (rule 14).

/** How a text stands at one place of a mail. */
export interface Look {
  /** Taken out of sight with everything in it. */
  gone: boolean;
  /** In pixels. */
  size: number;
  ink: Colour | null;
  /** What it stands on. Null: a picture, or a colour that nobody here can read. */
  paper: Colour | null;
}
type Colour = readonly [number, number, number, number];
export const AS_USUAL: Look = { gone: false, size: 16, ink: [0, 0, 0, 1], paper: [255, 255, 255, 1] };

const LEAST_SIZE = 3;
/** So little apart nobody sees the letters. */
const APART = 10;
const NAMES: Readonly<Record<string, string>> = {
  ...{ white: '#ffffff', black: '#000000', snow: '#fffafa', ivory: '#fffff0', whitesmoke: '#f5f5f5' },
  ...{
    silver: '#c0c0c0',
    gray: '#808080',
    grey: '#808080',
    red: '#ff0000',
    green: '#008000',
    blue: '#0000ff',
  },
  ...{ ghostwhite: '#f8f8ff', floralwhite: '#fffaf0', azure: '#f0ffff', navy: '#000080', yellow: '#ffff00' },
};

/** Whether a text with this look is there for a reader. */
export function isSeen({ gone, size, ink, paper }: Look): boolean {
  if (gone || size < LEAST_SIZE || ink?.[3] === 0) return false;
  return (
    ink === null ||
    paper === null ||
    [0, 1, 2].some((i) => Math.abs((ink[i] ?? 0) - (paper[i] ?? 0)) >= APART)
  );
}

function colourIn(value: string): Colour | null {
  const v = value.trim();
  const hex = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i.exec(NAMES[v] ?? v)?.[1];
  if (hex !== undefined) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
    const at = (i: number): number => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16);
    return [at(0), at(1), at(2), full.length === 8 ? at(3) / 255 : 1];
  }
  const parts = /rgba?\(([^)]*)\)/i
    .exec(v)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean);
  if (parts !== undefined && parts.length >= 3) {
    const [r = 0, g = 0, b = 0, a = 1] = parts.map((p) =>
      p.endsWith('%') ? (Number.parseFloat(p) / 100) * 255 : Number.parseFloat(p),
    );
    if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, parts[3]?.endsWith('%') === true ? a / 255 : a];
  }
  if (/^transparent$/i.test(v)) return [0, 0, 0, 0];
  const word = v.split(/\s+/).find((w) => NAMES[w.toLowerCase()] !== undefined);
  return word === undefined || word === v ? null : colourIn(NAMES[word.toLowerCase()] ?? '');
}
function sizeIn(value: string, above: number): number | null {
  const m = /(?<![\w.])(\d{0,6}(?:\.\d{1,6})?)(px|pt|em|rem|%|vw|vh)?(?![\w.])/i.exec(value);
  const n = Number(m?.[1]);
  if (m === null || m[1] === '' || Number.isNaN(n)) return null;
  switch (m[2]?.toLowerCase()) {
    case 'pt':
      return (n * 4) / 3;
    case 'em':
      return n * above;
    case 'rem':
      return n * AS_USUAL.size;
    case '%':
      return (n / 100) * above;
    case 'vw':
    case 'vh':
      return n * 6;
    case 'px':
      return n;
    case undefined:
    default:
      // A number alone is no size, but for zero.
      return n === 0 ? 0 : null;
  }
}

/** Declarations by name; of two the later one counts, unless the first is marked as important. */
function declared(css: string): Map<string, string> {
  const out = new Map<string, { value: string; strong: boolean }>();
  for (const part of css.replaceAll(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const at = part.indexOf(':');
    if (at < 1) continue;
    const [name, given] = [
      part.slice(0, at).trim().toLowerCase(),
      part
        .slice(at + 1)
        .trim()
        .toLowerCase(),
    ];
    const strong = /!\s*important$/.test(given);
    if (out.get(name)?.strong === true && !strong) continue;
    out.set(name, { value: given.replace(/\s*!\s*important$/, ''), strong });
  }
  return new Map([...out].map(([k, { value }]) => [k, value]));
}

/** What an element makes of the look around it. `bgcolor` and `color` are the attributes of old. */
export function lookOf(above: Look, css: string, o: { bgcolor?: string; color?: string } = {}): Look {
  const d = declared(css);
  const paper = d.get('background-color') ?? d.get('background') ?? o.bgcolor?.toLowerCase();
  const ink = d.get('color') ?? o.color?.toLowerCase();
  const size = d.get('font-size') ?? d.get('font');
  // These three are looked at where a text stands, for what lies within may set them again.
  const rest = [...d].filter(([k]) => !/^(?:color|background(?:-color)?|font(?:-size)?)$/.test(k));
  const own =
    paper === undefined || /^(?:none|inherit|initial|unset)$/.test(paper) ? undefined : colourIn(paper);
  return {
    gone: above.gone || hides(rest.map(([k, v]) => `${k}:${v}`).join(';')),
    size: (size === undefined ? null : sizeIn(size, above.size)) ?? above.size,
    ink:
      ink === undefined || /^(?:inherit|initial|unset|currentcolor)$/.test(ink) ? above.ink : colourIn(ink),
    paper:
      paper !== undefined && /url\(|gradient/.test(paper)
        ? null
        : own === undefined || own?.[3] === 0
          ? above.paper
          : own,
  };
}

const MOST_CSS = 300_000;
const MOST_RULES = 1000;
interface Rule {
  tag: string | null;
  names: string[];
  css: string;
}

/**
 * The rules of the mail's own style sheets, by the last part of what they name. Where that part stands is not looked at, so
 * a text that a rule might hide counts as hidden. Rules for one kind of screen are left out.
 */
export class Sheets {
  readonly #byName = new Map<string, Rule[]>();
  /** Most elements of a mail look like one that was met before. */
  readonly #known = new Map<string, string>();

  constructor(html: string) {
    let n = 0;
    for (const css of sheetsIn(html)) {
      for (const block of withoutMedia(css).split('}')) {
        const open = block.indexOf('{');
        if (open < 0) continue;
        const [selectors, body] = [block.slice(0, open), block.slice(open + 1)];
        for (const s of selectors.split(',')) {
          if (++n > MOST_RULES) return;
          const last =
            s
              .trim()
              .split(/[\s>+~]+/)
              .at(-1) ?? '';
          const m = /^([a-z][\w-]*|\*)?((?:[.#][\w-]+)*)$/i.exec(last);
          if (m === null || last === '') continue;
          const names = (m[2] ?? '').match(/[.#][\w-]+/g) ?? [];
          const tag = m[1]?.toLowerCase() ?? null;
          const key = names[0] ?? tag ?? '';
          const there = this.#byName.get(key) ?? [];
          there.push({ tag, names, css: body });
          this.#byName.set(key, there);
        }
      }
    }
  }

  /** The declarations that hold for this element. */
  of(tag: string, id: string | undefined, classes: string | undefined): string {
    if (this.#byName.size === 0) return '';
    const key = `${tag} ${id ?? ''} ${classes ?? ''}`;
    const known = this.#known.get(key);
    if (known !== undefined) return known;
    const names = new Set([
      ...(classes ?? '')
        .split(/\s+/, 50)
        .filter(Boolean)
        .map((c) => `.${c}`),
      ...(id === undefined ? [] : [`#${id}`]),
    ]);
    const css = ['*', tag, ...names]
      .flatMap((k) => this.#byName.get(k) ?? [])
      .filter((r) => (r.tag === null || r.tag === '*' || r.tag === tag) && r.names.every((x) => names.has(x)))
      .map((r) => r.css)
      .join(';');
    this.#known.set(key, css);
    return css;
  }
}
/** What stands in the `style` elements, in one pass. */
function sheetsIn(html: string): string[] {
  const out: string[] = [];
  const small = html.toLowerCase();
  let size = 0;
  for (let at = small.indexOf('<style'); at >= 0 && size < MOST_CSS; at = small.indexOf('<style', at)) {
    const from = small.indexOf('>', at);
    const to = from < 0 ? -1 : small.indexOf('</style', from);
    if (to < 0) break;
    const css = html.slice(from + 1, Math.min(to, from + 1 + MOST_CSS - size));
    size += css.length;
    out.push(css.replaceAll(/<!--|-->/g, ''));
    at = to;
  }
  return out;
}
/** Without what stands in the brackets of an `@` rule, whatever is nested there. */
function withoutMedia(css: string): string {
  const plain = css.replaceAll(/\/\*[\s\S]*?\*\//g, '');
  let [out, at] = ['', 0];
  while (at < plain.length) {
    const next = plain.indexOf('@', at);
    if (next < 0) return out + plain.slice(at);
    out += plain.slice(at, next);
    const [open, end] = [plain.indexOf('{', next), plain.indexOf(';', next)];
    if (end >= 0 && (open < 0 || end < open)) {
      at = end + 1;
      continue;
    }
    if (open < 0) return out;
    let depth = 0;
    for (at = open; at < plain.length; at += 1) {
      if (plain[at] === '{') depth += 1;
      else if (plain[at] === '}' && --depth === 0) break;
    }
    at += 1;
  }
  return out;
}
