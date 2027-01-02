/**
 * Facts about one real host, one real home or one real owner in the documents. A document says what the product needs
 * and does; what somebody measured on their own machine, counted in their own home or said on a certain day stays with
 * them. These rules know a few usual phrases and no more: whoever writes the document still has to think.
 */
const COUNT = '(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
const DAY = `(?:20\\d\\d-\\d\\d-\\d\\d|\\d{1,2} ${MONTH}|${MONTH} \\d)`;

const FACT_RULES: readonly { id: string; pattern: RegExp }[] = [
  {
    // Its memory or cores. "24 GB or more" is what a host needs, not what one has.
    id: 'host-reading',
    pattern:
      /\b(?:the|this|our|the owner's) (?:real )?(?:host|server|Mac(?: mini| Studio)?)\b(?: \w+){0,6} \d+ ?(?:GB|cores)\b(?! or more)/gi,
  },
  { id: 'host-reading', pattern: /\b\d+ ?GB(?: of memory)?, macOS \d+/gi },
  {
    id: 'host-reading',
    pattern:
      /\bload(?: average)?(?: of| was| is| over)? \d+(?:\.\d+)?(?: to \d+)?(?: on \d+ cores\b|(?= *[|,;.)]))/gi,
  },
  {
    // How long it stands locked.
    id: 'host-reading',
    pattern: new RegExp(
      `\\b(?:locked|lid closed)\\b[^.|]{0,30} for (?:days|weeks|(?:more than|over|about) (?:${COUNT}|a) (?:days?|weeks?))\\b`,
      'gi',
    ),
  },
  {
    id: 'home-count',
    pattern: new RegExp(
      `\\b${COUNT} (?:\\w+ )?(?:hosts?|devices?|speakers?|lamps?|hubs?|bridges?|printers?|televisions?) (?:were |was |had )?(?:announced|announce themselves|answered|found|showed up)\\b`,
      'gi',
    ),
  },
  {
    id: 'owner-words',
    pattern: new RegExp(
      `\\bowner(?:'s)?(?: own)? (?:words?|asks?|answers?|messages?|requests?|orders?|wish(?:es)?)\\b[^.|]{0,20}\\b(?:of|on|from) ${DAY}`,
      'gi',
    ),
  },
  {
    id: 'owner-words',
    pattern: new RegExp(
      `\\bowner (?:said|asked|wrote|answered)\\b(?:[^.|]{0,60}\\b${DAY}| (?:that day|today|yesterday)\\b)`,
      'gi',
    ),
  },
];

/** The facts in a line of a document: each rule with the words that hit it. */
export function factMatches(line: string): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const { id, pattern } of FACT_RULES) {
    const words = [...line.matchAll(pattern)].map((m) => m[0]);
    if (words.length > 0) hits.set(id, [...(hits.get(id) ?? []), ...words]);
  }
  return hits;
}

export const isDocument = (path: string): boolean => /^docs\/.*\.md$/.test(path);
