/**
 * The owner of an installation is anybody, so a comment calls them "they". Applied to documents and to the comments of
 * programs. What stands in quotation marks is somebody's sentence, and stays.
 */
const S_VERBS: Readonly<Record<string, string>> = {
  is: 'are',
  was: 'were',
  has: 'have',
  does: 'do',
  goes: 'go',
};
const NO_VERBS = new Set(['always', 'perhaps', 'sometimes', 'this', 'his', 'us', 'as']);
const ADVERBS = 'already|never|once|still|now|only|just|also|really|himself|always|often|then|last|both';

function plural(verb: string): string {
  const known = S_VERBS[verb];
  if (known !== undefined) return known;
  if (NO_VERBS.has(verb) || !/[^s]s$/.test(verb)) return verb;
  if (/[^aeiou]ies$/.test(verb)) return verb.replace(/ies$/, 'y');
  return verb.replace(/(?<=ss|sh|ch|x|zz)es$|s$/, '');
}

const like = (from: string, to: string): string =>
  /^[A-Z]/.test(from) ? to.charAt(0).toUpperCase() + to.slice(1) : to;

export function theyFor(text: string): string {
  return text
    .replace(/\b([Hh]e)['’]s\b/g, (_, he: string) => `${like(he, 'they')}'re`)
    .replace(
      new RegExp(`\\b([Hh]e)( (?:(?:${ADVERBS}) )*)([a-z]+)\\b`, 'g'),
      (_, he: string, middle: string, verb: string) => like(he, 'they') + middle + plural(verb),
    )
    .replace(/\b(is|was|has|does) he\b/g, (_, verb: string) => `${plural(verb)} they`)
    .replace(
      /\b(Is|Was|Has|Does) he\b/g,
      (_, verb: string) => `${like(verb, plural(verb.toLowerCase()))} they`,
    )
    .replace(/\b([Hh])e\b/g, (_, h: string) => like(h, 'they'))
    .replace(/\b([Hh])imself\b/g, (_, h: string) => like(h, 'themselves'))
    .replace(/\b([Hh])im\b/g, (_, h: string) => like(h, 'them'))
    .replace(/\bof his\b(?= (?:has|is|and|with|without|names|that)\b)/g, 'of theirs')
    .replace(/\b([Hh])is\b(?= +[\w`"“]| *\n)/g, (_, h: string) => like(h, 'their'))
    .replace(/\b([Hh])is\b/g, (_, h: string) => like(h, 'theirs'));
}

const unquoted = (text: string): string =>
  text
    .split(/("[^"]*")/)
    .map((piece, i) => (i % 2 === 0 ? theyFor(piece) : piece))
    .join('');

/** Only what stands in the comments of a program, and in the names of its tests. */
export function theyInComments(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*(?:\/\/|\/?\*|#|--)/.test(line) || /^\s*test\(['"`]/.test(line)) return unquoted(line);
      const at = line.search(/\s(?:\/\/|\/\*\*?) /);
      return at < 0 ? line : line.slice(0, at) + unquoted(line.slice(at));
    })
    .join('\n');
}
