// A colour by its hue and how strong it is, as the house has it, and as a point on the plane of colours (CIE 1931).

/** The colour of a lamp that only knows a point on the plane of colours, and the point of a colour. */
export function hueOf(x: number, y: number): { hue: number; saturation: number } {
  const [X, Z] = [x / y, (1 - x - y) / y];
  const rgb = [
    3.2406 * X - 1.5372 - 0.4986 * Z,
    -0.9689 * X + 1.8758 + 0.0415 * Z,
    0.0557 * X - 0.204 + 1.057 * Z,
  ].map((c) => Math.max(0, c));
  const most = Math.max(...rgb, 1e-6);
  const [r = 0, g = 0, b = 0] = rgb.map((c) => gamma(c / most));
  const span = Math.max(r, g, b) - Math.min(r, g, b);
  if (span < 1e-4) return { hue: 0, saturation: 0 };
  const top = Math.max(r, g, b);
  const sixth = top === r ? ((g - b) / span + 6) % 6 : top === g ? (b - r) / span + 2 : (r - g) / span + 4;
  return { hue: Math.round(sixth * 60) % 360, saturation: Math.round((span / top) * 100) };
}
export function pointOf(hue: number, saturation: number): { x: number; y: number } {
  const channel = (n: number): number => {
    const k = (n + hue / 60) % 6;
    return linear(1 - (saturation / 100) * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  const [r, g, b] = [channel(5), channel(3), channel(1)];
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sum = X + Y + 0.0193 * r + 0.1192 * g + 0.9505 * b;
  return { x: X / sum, y: Y / sum };
}
const gamma = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** A white by its warmth: mireds of kelvin, and kelvin of mireds. */
export const mired = (v: number): number => Math.round(1_000_000 / v);
