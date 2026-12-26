import type { Clock } from '../ports.ts';
import { DAY_MS, GONE_MS } from './cache.ts';
import type { PageFetcher } from './fetch/pipeline.ts';

/** `none`: the site has no such file. `unreachable`: nobody could read it, so nobody knows what it says. */
export type RobotsAnswer = 'allowed' | 'disallowed' | 'none' | 'unreachable';
export type Robots = (origin: string, path: string) => Promise<RobotsAnswer>;

interface Rule {
  allows: boolean;
  pattern: string;
}
type Known = { rules: Rule[] | 'none' | 'unreachable'; until: number };

const MOST_BYTES = 500_000;
const MOST_ORIGINS = 1000;

/** What the site asks of every program (`*`). Null: no line of it is a rule for anybody. */
export function rulesOf(text: string): Rule[] | null {
  const rules: Rule[] = [];
  let [isMine, inNames, any] = [false, false, false];
  for (const line of text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    const [, key = '', value = ''] = /^\s*([\w-]+)\s*:\s*([^#]*)/.exec(line) ?? [];
    const name = key.toLowerCase();
    if (name === 'user-agent') {
      // Names in a row stand for one group.
      isMine = (inNames && isMine) || value.trim() === '*';
      [inNames, any] = [true, true];
    } else if (name === 'allow' || name === 'disallow') {
      inNames = false;
      const pattern = plain(value.trim());
      if (isMine && pattern !== '') rules.push({ allows: name === 'allow', pattern });
    }
  }
  return any ? rules : null;
}

/** One spelling for a path, whatever of it is written with `%`. */
function plain(path: string): string {
  return path.replaceAll(/%[0-9a-f]{2}|[^\x21-\x7e]/giu, (c) => {
    if (!c.startsWith('%')) return encodeURIComponent(c);
    const letter = String.fromCharCode(Number.parseInt(c.slice(1), 16));
    return /[\w.~-]/.test(letter) ? letter : c.toUpperCase();
  });
}

/** `*` stands for anything, and `$` for the end. */
function fits(pattern: string, path: string): boolean {
  const isWhole = pattern.endsWith('$');
  const [first = '', ...rest] = (isWhole ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(first)) return false;
  let at = first.length;
  const last = isWhole ? rest.pop() : undefined;
  for (const part of rest) {
    const next = path.indexOf(part, at);
    if (next < 0) return false;
    at = next + part.length;
  }
  if (!isWhole) return true;
  return last === undefined ? at === path.length : path.length - last.length >= at && path.endsWith(last);
}

/** The longest rule that fits wins, and of two alike the one that allows. */
export function isAllowed(rules: readonly Rule[], path: string): boolean {
  const asked = plain(path);
  if (asked === '/robots.txt') return true;
  const [best] = rules
    .filter((r) => fits(r.pattern, asked))
    .sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allows) - Number(a.allows));
  return best?.allows ?? true;
}

const siteOf = (host: string): string => host.replace(/^www\./, '');

/** Reads `robots.txt` in code alone, once a day for a site. No model reads it. */
export function robotsReader(pages: Pick<PageFetcher, 'follow'>, clock: Clock): Robots {
  const known = new Map<string, Known>();
  const reading = new Map<string, Promise<Known>>();

  const read = async (origin: string): Promise<Known> => {
    const { hostname } = new URL(origin);
    const kept = (rules: Known['rules'], ms = DAY_MS): Known => ({ rules, until: clock.now() + ms });
    try {
      const { got } = await pages.follow(new URL('/robots.txt', origin), {
        ...{ signal: new AbortController().signal, accept: 'text/plain, */*;q=0.1', maxBytes: MOST_BYTES },
        within: (next) => siteOf(next.hostname) === siteOf(hostname),
      });
      if (got.status === 404 || got.status === 410) return kept('none');
      if (got.status !== 200) return kept('unreachable');
      return kept(rulesOf(got.body.toString('utf8')) ?? 'none');
    } catch (e) {
      // Without an answer it may only be the line, so it is asked again soon.
      const isLine = ['timeout', 'tool_failed', 'paused'].includes((e as { code?: string }).code ?? '');
      return kept('unreachable', isLine ? GONE_MS : DAY_MS);
    }
  };

  return async (given, path) => {
    const u = URL.parse(given);
    if (u?.protocol !== 'https:') return 'unreachable';
    const { origin } = u;
    let now = known.get(origin);
    if (now === undefined || now.until <= clock.now()) {
      const mine = reading.get(origin) ?? read(origin).finally(() => reading.delete(origin));
      reading.set(origin, mine);
      now = await mine;
      if (known.size >= MOST_ORIGINS) known.delete([...known.keys()][0] ?? '');
      known.set(origin, now);
    }
    if (typeof now.rules === 'string') return now.rules;
    return isAllowed(now.rules, path) ? 'allowed' : 'disallowed';
  };
}
