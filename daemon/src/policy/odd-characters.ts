/** Letters of different alphabets in one part of a domain look like a name they are not. */
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Armenian', 'Cherokee', 'Hebrew', 'Arabic', 'Georgian'].map(
  (name) => new RegExp(`\\p{Script=${name}}`, 'u'),
);
/** What is drawn as nothing, or turns the order of what follows. */
const HIDDEN = /[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]/gu;
const PLAIN = new Set(['\n', '\r', '\t']);
const DOMAIN = /[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

const isMixed = (label: string): boolean => SCRIPTS.filter((s) => s.test(label)).length > 1;

/** One line for each kind of character that a reader would not see for what it is (SEC-038). */
export function oddCharacters(text: string): string[] {
  const hidden = new Map<string, number>();
  for (const [c] of text.matchAll(HIDDEN)) {
    if (PLAIN.has(c)) continue;
    const code = `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
    hidden.set(code, (hidden.get(code) ?? 0) + 1);
  }
  const mixed = new Set(
    [...text.matchAll(DOMAIN)]
      .map(([d]) => d)
      .filter((d) => d.split('.').some((label) => isMixed(label) || label.toLowerCase().startsWith('xn--'))),
  );
  return [
    ...(hidden.size === 0
      ? []
      : [`It holds hidden characters: ${[...hidden].map(([c, n]) => `${c} (${n})`).join(', ')}.`]),
    ...[...mixed].slice(0, 5).map((d) => `The name ${d} mixes alphabets or is written in code.`),
  ];
}
