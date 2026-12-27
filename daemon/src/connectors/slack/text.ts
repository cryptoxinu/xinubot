// Slack's own way to write a message, and how people read it. A name in it stands beside its id, so that whoever reads the
// words of a bot sees which of two people of the same name is meant.

export interface Names {
  user(id: string): string | undefined;
  channel(id: string): string | undefined;
}
export interface Readable {
  text: string;
  /** Everybody whose id stands in it, in order. */
  mentions: string[];
  /** Everybody or a group is called. */
  callsMany: boolean;
}

const CONTROL = /<([^<>\n]{1,4000})>/g;
const plain = (s: string): string =>
  s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const half = (s: string): [string, string] => {
  const at = s.indexOf('|');
  return at < 0 ? [s, ''] : [s.slice(0, at), s.slice(at + 1)];
};

/** The ids of the people that a message names, before their names are known. */
export const idsIn = (raw: string): string[] => [
  ...new Set([...raw.matchAll(/<@([UW][A-Z0-9]{1,30})(?:\|[^<>]*)?>/g)].map(([, id = '']) => id)),
];
export const callsMany = (raw: string): boolean =>
  /<!(?:here|channel|everyone)(?:\|[^<>]*)?>|<!subteam\^[A-Z0-9]+(?:\|[^<>]*)?>/.test(raw);

/** What a message of Slack says, with names for ids and with the real destination of each link. */
export function readable(raw: string, names: Names): Readable {
  const text = raw.replaceAll(CONTROL, (_, inside: string) => {
    const [what, label] = half(inside);
    const id = what.slice(1);
    if (what.startsWith('@')) return named('@', names.user(id) ?? plain(label), id);
    if (what.startsWith('#')) return named('#', plain(label) || (names.channel(id) ?? ''), id);
    if (what.startsWith('!')) return special(id, plain(label));
    const url = plain(what);
    const shown = plain(label);
    const address = url.replace(/^mailto:/, '');
    // Words over a link can name another place than the one where it leads.
    return shown === '' || shown === url || shown === address ? address : `${shown} (${url})`;
  });
  return { text: plain(text), mentions: idsIn(raw), callsMany: callsMany(raw) };
}
const named = (sign: string, name: string, id: string): string =>
  name === '' ? `${sign}${id}` : `${sign}${name} (${id})`;
function special(what: string, label: string): string {
  const [kind = '', id = ''] = what.split('^');
  if (['here', 'channel', 'everyone'].includes(kind)) return `@${kind}`;
  if (kind === 'subteam')
    return label === '' ? `@${id}` : `${label.startsWith('@') ? '' : '@'}${label} (${id})`;
  return label;
}

const escaped = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const BROADCAST = /(^|[^\p{L}\p{N}_@./-])@(here|channel|everyone)(?![\p{L}\p{N}_@-]|\.\p{L})/giu;
const MENTION = /@([^@()\n]{1,80}) \(([UW][A-Z0-9]{1,30})\)/g;

/** The words with which everybody in a conversation is called. */
export const broadcastsIn = (text: string): string[] => [
  ...new Set([...text.matchAll(BROADCAST)].map(([, , who = '']) => `@${who.toLowerCase()}`)),
];
/** Who is named in a text that was written here: `@Dana Reyes (U0DANA)`. */
export const mentionedIn = (text: string): { id: string; name: string }[] => [
  ...new Map([...text.matchAll(MENTION)].map(([, name = '', id = '']) => [id, { id, name }])).values(),
];

/**
 * A text of ours as Slack is given it. All of its signs are words, whatever they look like; only somebody whose name and id
 * belong together in this conversation is called, and everybody only where the text says so in plain letters.
 */
export function outgoing(text: string, nameOf: (id: string) => string | undefined): string {
  return escaped(text)
    .replaceAll(MENTION, (whole: string, name: string, id: string) =>
      nameOf(id) === undefined || escaped(nameOf(id) ?? '') !== name ? whole : `<@${id}>`,
    )
    .replaceAll(BROADCAST, (_, before: string, who: string) => `${before}<!${who.toLowerCase()}>`);
}
