/** What is taken out of a text of a bot: marks that no app draws, and characters that change what is seen. */

// Controls, and characters that have no width or turn the direction of a text. The joiners of an emoji and of Persian
// and Hindi words stay, and so do the letters of a flag.
const HIDDEN =
  /(?!\p{Join_Control}|[\u0600-\u0605\u06dd\u{e0020}-\u{e007f}\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const REFUSED =
  /<\/?(script|img|iframe|svg|style|object|embed|link|meta|form|input|button|video|audio|base|html|body|canvas|template)\b/i;
const SIMPLE =
  /<\/?(b|strong|i|em|u|s|p|span|div|small|h[1-6]|ul|ol|li|code|pre|a|sub|sup|mark|font|center|table|tr|t[dh]|tbody|thead)(\s[^<>]*)?\/?>/gi;

const LINK = /<a\s[^<>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))[^<>]*>([\s\S]*?)<\/a\s*>/gi;
/** The words of a link with the address that lay under them, so that nothing hides where it goes. */
const withAddress = (said: string, where: string): string =>
  where === '' || said.trim() === where ? said : `${said} (${where})`;

/** The text as it is drawn, or null when it holds something that no mending makes plain. `lines` may have line ends. */
export function cleaned(text: string, lines: boolean): string | null {
  if (REFUSED.test(text)) return null;
  const plain = text
    .replace(HIDDEN, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(LINK, (_, a = '', b = '', c = '', said: string) =>
      withAddress(said.replace(SIMPLE, ''), `${a}${b}${c}`.trim()),
    )
    .replace(SIMPLE, '')
    .replace(/!?\[([^\]\n]{1,200})\]\((\S{1,500}?)\)/g, (_, said: string, where: string) =>
      withAddress(said, where),
    )
    .replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__(\S(?:[^_\n]*\S)?)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '');
  if (lines) return plain.replace(/\n{3,}/g, '\n\n');
  return /[\n\t]/.test(plain) ? plain.replace(/\s*[\n\t]\s*/g, ' ').trim() : plain;
}

const ADDRESS = /\bhttps?:\/\/[^\s<>"“”]+/gi;
const HOST = 36;

/** An address by its host, which is the part that says where it goes: "https://evil.example/…". */
function byHost(address: string): string {
  if (address.length <= HOST) return address;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return address.slice(0, HOST);
  }
  const { protocol, host } = url;
  const own = host.length > HOST ? `…${host.slice(1 - HOST)}` : host;
  return `${protocol}//${own}${url.pathname === '/' && url.search === '' ? '' : '/…'}`;
}

/** A text cut at a word, with an ellipsis. An address in it is never cut before its host. */
export function shortened(text: string, max: number): string {
  if (text.length <= max) return text;
  const plain = text.replace(ADDRESS, byHost);
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max - 1);
  for (const { index, 0: address } of plain.matchAll(ADDRESS)) {
    if (index + address.length < max) continue;
    // The first address that would be cut or lost stays whole, and the words before it give way.
    const room = max - address.length - 2;
    const before = room > 0 ? plain.slice(0, Math.min(index, room)).trimEnd() : '';
    return before === '' ? address.slice(0, max) : `${before}… ${address}`;
  }
  const word = cut.lastIndexOf(' ');
  // Never half of a character that is two units long.
  return `${(word > max / 2 ? cut.slice(0, word) : cut).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
}

/** The sentences that code writes for a part that is not there, as `leftOutText` makes them. */
const PART = String.raw`(?:“[^”\n]{1,60}”|One part|(?:The|Your|My|Our|An?) [^.!?“”\n]{1,60})`;
const NOTE = new RegExp(
  String.raw`(?:^|(?<=[.!?\n]\s*))${PART} (?:didn['’]t add up\. [^.!?\n]{1,60} is checking it\.|could not be shown here\. Ask [^.!?\n]{1,60} for it\.|can['’]t be shown here yet\.)\s*`,
  'giu',
);
/** Paths and codes of the check. */
const CODES =
  /\bsend_card\b|\bblocks(?:\[\d+\]|\.\w+[.[])|\b(?:no_such_\w+|no_(?:numbers|dates)|mixed_(?:units|zones)|going_round|unknown_(?:field|kind)|wrong_(?:type|number|shares)|not_one_of|two_copies|word_in_sum|typed_count|cut_unsaid|left_out)\b/i;

/** The text without what is for code alone to say (rule 10). Whatever only sounds like it is the bot's own and stays. */
export function withoutCodeTalk(text: string): string {
  const own = text.replace(NOTE, '');
  if (!CODES.test(own)) return own === text ? text : own.trim();
  const parts = own.match(SENTENCE) ?? [own];
  return parts
    .filter((s) => !CODES.test(s))
    .join('')
    .trim();
}
/** One sentence with its end. A dot inside of a word or a number ends none. */
export const SENTENCE = /[^.!?\n]+(?:[.!?](?=\S)[^.!?\n]*)*(?:[.!?]+|\n|$)\s*/g;
