/** Declarations that take a text out of sight, however they are spelled. */
export function hides(declarations: string): boolean {
  const d = new Map<string, string>();
  for (const part of declarations
    .toLowerCase()
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
    .split(';')) {
    const at = part.indexOf(':');
    if (at > 0)
      d.set(
        part.slice(0, at).trim(),
        part
          .slice(at + 1)
          .replace('!important', '')
          .trim(),
      );
  }
  /** What is not said hides nothing: an empty value would pass for a size of nothing. */
  const is = (name: string, value: RegExp): boolean => {
    const given = d.get(name) ?? '';
    return given !== '' && value.test(given);
  };
  const none = /^[+-]?0*(?:\.0*)?0(?:\.0*)?(?:px|em|rem|pt|%|vw|vh)?$/;
  const away = /^-\d{3,}(?:\.\d+)?(?:px|em|rem|pt|%|vw|vh)$/;
  const paper = d.get('background-color') ?? d.get('background');
  return (
    is('display', /^none$/) ||
    is('visibility', /^(?:hidden|collapse)$/) ||
    is('content-visibility', /^hidden$/) ||
    is('opacity', /^(?:0*\.?0+|0?\.0\d*|0%)$/) ||
    (is('font-size', /^(?:0*(?:\.\d+)?|0*1(?:\.\d+)?)(?:px|pt|em|rem|%)?$/) &&
      !is('font-size', /^0*1(?:\.\d+)?(?:em|rem)?$/)) ||
    ['left', 'right', 'top', 'text-indent', 'margin-left', 'margin-top'].some((k) => is(k, away)) ||
    (is('overflow', /hidden|clip/) &&
      ['height', 'width', 'max-height', 'max-width'].some((k) => is(k, none))) ||
    is('clip-path', /^inset\((?:50|100)%\)$/) ||
    is('clip', /^rect\((?:0(?:px)?|1px)[,\s].*\)$/) ||
    is('transform', /scale\(0(?:\.0+)?\)/) ||
    is('color', /^(?:transparent|rgba\([^)]*,\s*0(?:\.0+)?\))$/) ||
    (paper !== undefined && d.get('color') === paper)
  );
}
