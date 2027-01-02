import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Clock } from '../ports.ts';
import type { Http } from '../web/http.ts';

/**
 * HaGeZi's "Multi LIGHT" (GPL-3.0), names without their subdomains. Every installation fetches it by itself. It is in no
 * release, repository or backup of ours.
 */
export const AD_LIST_URL = new URL(
  'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/light-onlydomains.txt',
);
const MAX_BYTES = 10 * 1024 * 1024;
const NAMES = { min: 20_000, max: 500_000 };
const FETCH_MS = 60_000;
const WEEK_MS = 7 * 24 * 60 * 60_000;
/** After a try that brought no good list. */
const AGAIN_MS = 6 * 60 * 60_000;
/** A list without these is none of advertising. */
const SURE = ['doubleclick.net', 'googlesyndication.com', 'adnxs.com'];
/** A list that names one of these, or what stands above it, would break what the bot needs. */
const NEEDED = [
  ...['google.com', 'gstatic.com', 'googleapis.com', 'duckduckgo.com', 'bing.com', 'x.com', 'twitter.com'],
  ...['github.com', 'githubusercontent.com', 'wikipedia.org', 'cloudflare.com', 'challenges.cloudflare.com'],
  ...['hcaptcha.com', 'recaptcha.net', 'apple.com', 'microsoft.com', 'amazon.com', 'cloudfront.net'],
];
const HOST = /^(?=.{4,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;

export type Checked = { names: ReadonlySet<string> } | { fault: string };

/** Takes a list only when all of it is what it should be: a page of an error or half a file is no list. */
export function checkList(text: string): Checked {
  if (Buffer.byteLength(text) > MAX_BYTES) return { fault: 'too large' };
  const names = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (!HOST.test(line)) return { fault: 'a line that is no host' };
    names.add(line);
  }
  if (names.size < NAMES.min) return { fault: 'too few names' };
  if (names.size > NAMES.max) return { fault: 'too many names' };
  if (!SURE.every((h) => holds(names, h))) return { fault: 'known advertising is missing' };
  if (NEEDED.some((h) => holds(names, h))) return { fault: 'it names a host that is needed' };
  return { names };
}
/** A name covers all below it. */
export function holds(names: ReadonlySet<string>, host: string): boolean {
  for (let at = 0; at >= 0; at = host.indexOf('.', at) + 1 || -1) if (names.has(host.slice(at))) return true;
  return false;
}

/** The list as this installation has it: the last good one, whose date health shows. It can only refuse. */
export class AdList {
  readonly #file: string;
  readonly #clock: Clock;
  readonly #http: () => Pick<Http, 'ask'>;
  readonly #room: () => void;
  #names: ReadonlySet<string> | null = null;
  #at = 0;
  #triedAt = -Infinity;
  #fault: string | null = null;
  #asking: Promise<void> | null = null;

  constructor(o: { file: string; clock: Clock; http: () => Pick<Http, 'ask'>; room?: () => void }) {
    this.#file = o.file;
    this.#clock = o.clock;
    this.#http = o.http;
    this.#room = o.room ?? (() => undefined);
  }

  /** Reads what the last fetch left. A file that somebody changed is checked like a new one. */
  load(): void {
    try {
      const found = checkList(readFileSync(this.#file, 'utf8'));
      if ('fault' in found) this.#fault = found.fault;
      else [this.#names, this.#at] = [found.names, statSync(this.#file).mtimeMs];
    } catch {
      this.#fault = 'not fetched yet';
    }
  }

  get state(): { good: boolean; at: number | null; fault: string | null } {
    return { good: this.#names !== null, at: this.#names === null ? null : this.#at, fault: this.#fault };
  }
  has(host: string): boolean {
    return this.#names !== null && holds(this.#names, host);
  }

  /** Fetches it when it is a week old. Nobody waits for it: without a good list there is one tab in place of three. */
  refresh(signal: AbortSignal): Promise<void> {
    const now = this.#clock.now();
    if (this.#names !== null && this.#fault === null && now - this.#at < WEEK_MS) return Promise.resolve();
    if (this.#asking !== null) return this.#asking;
    if (now - this.#triedAt < AGAIN_MS) return Promise.resolve();
    this.#triedAt = now;
    this.#asking = this.#fetch(signal)
      .then(
        (fault) => void (this.#fault = fault),
        () => void (this.#fault = 'it could not be fetched'),
      )
      .finally(() => (this.#asking = null));
    return this.#asking;
  }

  async #fetch(signal: AbortSignal): Promise<string | null> {
    const got = await this.#http().ask({
      ...{
        url: AD_LIST_URL,
        signal,
        asker: { credentialId: 'ad_list' },
        totalMs: FETCH_MS,
        maxBytes: MAX_BYTES,
      },
      wants: (status) => status === 200,
    });
    if (got.status !== 200) return 'it could not be fetched';
    const text = got.body.toString('utf8');
    const checked = checkList(text);
    if ('fault' in checked) return checked.fault;
    this.#room();
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.#file}.new`, text, { mode: 0o600 });
    renameSync(`${this.#file}.new`, this.#file);
    [this.#names, this.#at] = [checked.names, this.#clock.now()];
    return null;
  }
}
