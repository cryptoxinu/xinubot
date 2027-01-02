/**
 * Whether every address with a host in what a change adds stood, letter for letter, in what the owner typed or a tool
 * has read (S1). One that a model has put together can carry the words of the owner to whoever is asked for it. `isTable`:
 * the cells of a table are apart from each other. In doubt an address was not given.
 */
export function addsOnlyGiven(
  was: string,
  is: string,
  { given, isTable }: { given: ReadonlySet<string>; isTable: boolean },
): boolean {
  const cells = isTable ? (s: string): string => (s.match(CELL) ?? []).join('\n') : (s: string): string => s;
  // What was given is read in the same ways, so that a part of it that is written as a code finds itself.
  const known = new Set(given);
  for (const text of [cells(was), [...given].join('\n')])
    for (const reading of readings(text)) for (const a of addresses(reading)) known.add(a);
  const isKnown = (a: string): boolean =>
    [a, plainEnd(a)].some((x) => known.has(x) || known.has(entities(x)) || known.has(`https://${x}`));
  return readings(cells(is)).every((reading) => [...addresses(reading)].every(isKnown));
}

/** A cell with quotes keeps the signs that end any other. */
const CELL = /"[^"]*"|[^,;\t\r\n]+/g;

/** The text as it stands, and as somebody sees it who reads the signs that are written as codes. */
function readings(text: string): string[] {
  const plain = entities(text);
  return [...new Set([text, plain, styles(plain), percents(styles(plain))])];
}
/** A blank or control character is dropped, as browsers do inside an address. */
const sign = (n: number): string => (n > 0x20 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const NAMED: Readonly<Record<string, string>> = {
  ...{
    colon: ':',
    sol: '/',
    bsol: '\\',
    period: '.',
    amp: '&',
    quest: '?',
    equals: '=',
    num: '#',
    percnt: '%',
  },
  ...{ tab: '', newline: '', lowbar: '_', commat: '@' },
};
const entities = (text: string): string =>
  text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));?/gi,
    (all, figures?: string, hex?: string, name?: string) =>
      name === undefined
        ? sign(figures === undefined ? parseInt(hex ?? '', 16) : Number(figures))
        : (NAMED[name.toLowerCase()] ?? all),
  );
const fromHex = (_: string, hex: string): string => sign(parseInt(hex, 16));
const styles = (text: string): string => text.replace(/\\([\da-f]{1,6})\s?/gi, fromHex);
const percents = (text: string): string => text.replace(/%([\da-f]{2})/gi, fromHex);

/** Where an address with a host begins: browsers need no two slashes after `https:`, and take the other ones, too. */
const BEGINS = String.raw`(?:\b(?:https?|wss?|ftp):[\\/]*|(?:\b[a-z][a-z\d+.-]{0,30}:)?[\\/]{2,}|\bwww\.)`;
const HOSTED = new RegExp(BEGINS + String.raw`[^\s<>]`, 'i');
/** In a link it goes to the bracket that closes the link, elsewhere to the next blank. */
const ADDRESS = new RegExp(
  String.raw`(?<=\]\()(?:[^\s<>()]|\([^\s<>()]*\))+(?=[\s)])|${BEGINS}(?:(?!\]\()[^\s<>])+`,
  'gi',
);
/** Between these signs an address may hold blanks, and a viewer sends them along. */
const BETWEEN = /\]\(\s*<([^<>\n]*)>|\]:\s*<([^<>\n]*)>|=\s*"([^"]*)"|=\s*'([^']*)'/g;

function* addresses(text: string): Generator<string> {
  for (const m of text.matchAll(BETWEEN)) {
    const inner = (m.slice(1).find((x) => x !== undefined) ?? '').replace(/[\t\r\n]/g, '').trim();
    if (HOSTED.test(inner)) yield inner;
  }
  for (const [a] of text.matchAll(ADDRESS)) if (HOSTED.test(a)) yield a;
}

const ENDS = new Set('"\'`*_~.,;:!?|)]}');
/** Without the signs of the sentence around it. By hand, from the back: a pattern would begin anew at each sign. */
function plainEnd(a: string): string {
  let end = a.length;
  while (end > 0 && ENDS.has(a[end - 1] ?? '')) end -= 1;
  return a.slice(0, end);
}
