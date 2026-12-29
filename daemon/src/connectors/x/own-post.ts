import { flat } from '../../browser/page/requests.ts';

const HOSTS = /(?:^|\.)(?:x|twitter)\.com\.?$/;
const STATUS = /^\/([A-Za-z0-9_]{1,30})\/status\/(\d{1,20})(?:\/|$)/;
export const isOnX = (host: string): boolean => HOSTS.test(host);
/** The post of this address, and whose it is by that address. */
export function statusIn(url: string): { handle: string; id: string } | null {
  const at = URL.parse(url);
  const [, handle, id] =
    at?.protocol === 'https:' && isOnX(at.hostname) ? (STATUS.exec(at.pathname) ?? []) : [];
  return handle === undefined || id === undefined ? null : { handle: handle.toLowerCase(), id };
}

/** X counts the milliseconds of an id from here on. */
const X_BEGAN = 1_288_834_974_657;
/** The clocks of X and of this Mac need not agree. */
export const APART_MS = 60_000;
export const bornAt = (id: string): number => Number(BigInt(id) >> 22n) + X_BEGAN;
/** Of a long text the page shows the beginning, and of an address in it something shorter. */
const beginning = (text: string): string =>
  flat(text.split(/https?:\/\//, 1)[0] ?? '')
    .slice(0, 80)
    .trim();

interface Line {
  depth: number;
  says: string;
}
const linesOf = (outline: string): Line[] =>
  outline
    .split('\n')
    .map((l) => ({ depth: l.search(/\S/), says: flat(l.replaceAll('\\"', '"')) }))
    .filter((l) => l.depth >= 0);

/** X says of a post that goes out later when that is, in a message beside the page. Its time is still to come, so it has no id. */
export function isScheduled(outline: string): boolean {
  const lines = linesOf(outline);
  return lines.some((box, from) => {
    if (!/^(?:alert|status)\b/.test(box.says)) return false;
    const next = lines.findIndex((l, n) => n > from && l.depth <= box.depth);
    const said = lines.slice(from, next === -1 ? undefined : next).map((l) => l.says);
    return /\bpost will be sent on\b/i.test(said.join(' '));
  });
}

/**
 * The owner's own new post, as the page shows it after a press: it went on to it, says beside a link that it was sent, or
 * has it in its list with this very text. Null: nothing here proves that it stands. A post of anybody else, and an older
 * one of the owner, proves nothing.
 */
export function newOwnPost(q: {
  url: string;
  /** Where it was pressed. */
  was: string;
  outline: string;
  /** What the owner is called on X, without the "@". */
  handles: readonly string[];
  /** When it was pressed. */
  since: number;
  text: string;
  /** Only the first post can be named by the redirect or the alert. */
  first?: boolean;
  named?: ReadonlySet<string>;
}): string | null {
  const lines = linesOf(q.outline);
  // The menu of the site names who is signed in there.
  const signedIn = lines.flatMap(
    (l) => /^link "Profile".*<https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})>/.exec(l.says)?.[1] ?? [],
  );
  const mine = new Set([...q.handles, ...signedIn].map((h) => h.toLowerCase()));
  const before = statusIn(q.was)?.id;
  const newIn = (url: string): string | null => {
    const at = statusIn(url);
    return at !== null &&
      at.id !== before &&
      !q.named?.has(at.id) &&
      mine.has(at.handle) &&
      bornAt(at.id) >= q.since - APART_MS
      ? at.id
      : null;
  };
  const there = newIn(q.url);
  if (q.first !== false && there !== null) return there;
  const text = beginning(q.text);
  for (const [i, l] of lines.entries()) {
    const id = newIn(/<(https:[^>]+)>/.exec(l.says)?.[1] ?? '');
    const from = lines.findLastIndex(
      (x, n) => n < i && x.depth < l.depth && /^(?:article|alert|status)\b/.test(x.says),
    );
    const box = lines[from];
    if (id === null || box === undefined) continue;
    const next = lines.findIndex((x, n) => n > from && x.depth <= box.depth);
    // That one has ended before this link.
    if (next !== -1 && next <= i) continue;
    if (!box.says.startsWith('article')) {
      if (q.first !== false) return id;
      continue;
    }
    const all = lines.slice(from, next === -1 ? undefined : next).map((x) => x.says);
    if (text !== '' && all.join(' ').includes(text)) return id;
  }
  return null;
}
