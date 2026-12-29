import type { BotLook } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';

/** The names of `docs/design/DESIGN.md`, section 7. An app draws them; here they are words. */
export const SHAPES = [
  ...['egg', 'pebble', 'block', 'hex', 'spark', 'puff', 'drop', 'tent'],
  ...['bean', 'bloom', 'dome', 'gem', 'clover', 'capsule', 'petal', 'burst'],
];
const VALUES: Readonly<Record<string, string>> = {
  ...{ tomato: '#F23A3A', tangerine: '#FF6A13', honey: '#F5A30A', lime: '#8CC21F', leaf: '#17B95B' },
  ...{ teal: '#0FB5A6', sky: '#1A8CFF', pink: '#F0379A', berry: '#C2255C', cocoa: '#9A6A3C' },
  ...{ slate: '#6E7480', ink: '#1C1C1C' },
};
export const COLOURS = Object.keys(VALUES);

/** What a file says of it. A part that is missing, or is no name, is not there. */
export interface SaidLook {
  shape?: string;
  colour?: string;
  /** The digest of a picture that the owner chose. It is shown round. */
  picture?: string;
}

const NUMBER = /^#[0-9a-f]{6}$/i;
interface Tone {
  hue: number;
  strength: number;
  light: number;
}
function toneOf(value: string): Tone {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16) / 255);
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const range = most - least;
  const turn =
    range === 0 ? 0 : most === r ? (g - b) / range : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return {
    hue: (turn * 60 + 360) % 360,
    strength: most === 0 ? 0 : range / most,
    light: most,
  };
}
/** Under this a colour has no hue that anybody would name. */
const GREY = 0.2;
/** By hue first. How strong and how light it is decides between neighbours, and among the greys alone. */
function nearest(value: string): string {
  const tone = toneOf(value);
  const isGrey = tone.strength < GREY;
  const far = ({ hue, strength, light }: Tone): number => {
    const turn = Math.abs(hue - tone.hue);
    const byTone = Math.abs(strength - tone.strength) + Math.abs(light - tone.light);
    return byTone * 20 + (isGrey ? 0 : Math.min(turn, 360 - turn));
  };
  const all = Object.entries(VALUES)
    .map(([name, v]) => ({ name, tone: toneOf(v) }))
    .filter(({ tone: t }) => t.strength < GREY === isGrey);
  return all.reduce((a, b) => (far(b.tone) < far(a.tone) ? b : a)).name;
}

export const shapeIn = (v: string): string | undefined => (SHAPES.includes(v) ? v : undefined);
/** A colour that came as a number becomes the nearest of the twelve. */
export const colourIn = (v: string): string | undefined =>
  COLOURS.includes(v) ? v : NUMBER.test(v) ? nearest(v) : undefined;

/** How a bot looks: as its file says, and for the rest what its short name gives, always the same. */
export function lookOf(slug: string, said: SaidLook = {}, small: string | null = null): BotLook {
  const n = Number.parseInt(sha256Hex(slug).slice(0, 8), 16);
  const { shape, colour, picture } = said;
  return {
    shape: shape ?? SHAPES[n % SHAPES.length] ?? '',
    colour: colour ?? COLOURS[Math.floor(n / SHAPES.length) % COLOURS.length] ?? '',
    ...(picture === undefined ? {} : { picture }),
    ...(picture === undefined || small === null ? {} : { small }),
  };
}
