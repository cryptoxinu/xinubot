import type { CallFacts } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { siteKey } from '../policy/named-sites.ts';
import type { Clock } from '../ports.ts';
import { LineClosed, type LineService, type NumberFacts, type Phone } from './line.ts';
import { type Rates, ratesOf } from './money.ts';
import { spentInMonth } from './month.ts';
import { namesBusiness } from './names.ts';
import { standsIn } from './numbers.ts';
import { type CallParts, NotCallable } from './parts.ts';
import { lineIsClosed, lineOn } from './sheets.ts';
import type { Looked, Wish } from './types.ts';

const LOOK_MS = 45_000;
/** So old the look-ups before a sheet may be when it is signed. */
export const PROOF_MS = 24 * 60 * 60_000;
/** So old those right before dialling may be when the number is dialled. */
export const FRESH_MS = 2 * 60_000;

/** Pages about businesses that are nobody's own. The number there is what somebody has entered. */
const NOT_OWN = new Set(
  (
    'yelp google bing facebook instagram tiktok twitter linkedin reddit wikipedia tripadvisor opentable resy yellowpages ' +
    'whitepages superpages manta mapquest foursquare nextdoor groupon grubhub doordash ubereats seamless toasttab ' +
    'angi thumbtack healthgrades zocdoc vitals bbb booksy vagaro apple duckduckgo pinterest youtube craigslist'
  ).split(' '),
);
const isDirectory = (host: string): boolean =>
  host.split('.').some((label) => NOT_OWN.has(label)) || /(?:^|\.)x\.com$/.test(host);

const plain = (text: string): string => text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

/** Runs one question to somebody outside, and ends it after a while. */
export async function asked<T>(
  clock: Clock,
  work: (signal: AbortSignal) => Promise<T>,
  { signal, ms = LOOK_MS }: { signal?: AbortSignal; ms?: number } = {},
): Promise<T> {
  const own = new AbortController();
  const both = signal === undefined ? own.signal : AbortSignal.any([own.signal, signal]);
  return new Promise<T>((resolve, reject) => {
    const cut = (): void => reject(new XinuError('timeout', 'it did not answer in time'));
    const timer = clock.setTimer(ms, () => own.abort());
    both.addEventListener('abort', cut, { once: true });
    if (both.aborted) cut();
    Promise.try(() => work(both))
      .then(resolve, reject)
      .finally(() => {
        timer.cancel();
        both.removeEventListener('abort', cut);
      });
  });
}

const looked = (kind: Looked['kind'], source: string, at: number, facts: object): Looked => ({
  ...{ kind, source, at },
  digest: sha256Hex(canonicalJson({ ...facts })),
});

/**
 * The first proof: the number and the hours stand on the business's own page, read now. What else the page says is
 * nobody's business here.
 */
export async function lookAtPage(
  p: CallParts,
  o: { space: string; wish: Pick<Wish, 'business' | 'number' | 'page' | 'hours'> },
  signal?: AbortSignal,
): Promise<Looked> {
  const { business, number, page, hours } = o.wish;
  const url = URL.parse(page);
  if (url?.protocol !== 'https:')
    throw new NotCallable('the page of the business has to be one with https://');
  if (isDirectory(url.hostname))
    throw new NotCallable('this is a page about many businesses, and not the one of this business');
  const fetch = p.fetchPage();
  if (fetch === null) throw new NotCallable('no page can be read now');
  const at = p.clock.now();
  const x = await asked(p.clock, (s) => fetch(o.space, page, 'owner', s, 0, { whole: true }), {
    ...(signal === undefined ? {} : { signal }),
  }).catch((e: unknown) => {
    p.log().info('calls.page', { why: e instanceof XinuError ? e.code : 'failed' });
    return null;
  });
  if (x?.status !== 'ok') throw new NotCallable('the page of the business could not be read');
  // A reading service in between could say anything, and what was kept is not what stands there now.
  if (x.via !== 'local' || x.cached)
    throw new NotCallable('the page of the business could not be read directly');
  const last = URL.parse(x.finalUrl);
  if (last === null || siteKey(last.origin) !== siteKey(url.origin))
    throw new NotCallable('the page of the business leads to another site now');
  if (
    !namesBusiness(`${x.title} ${last.hostname.replaceAll(/[.-]/g, ' ')}`, business) &&
    !hostNames(last, business)
  )
    throw new NotCallable('the page does not say that it belongs to this business');
  if (!standsIn(x.text, number))
    throw new NotCallable('the number does not stand on the page of the business');
  if (!plain(x.text).includes(plain(hours.said)))
    throw new NotCallable('the page of the business does not say these opening hours');
  return looked('page', page, at, { number, said: plain(hours.said) });
}
/** `joesplumbing.example` is the site of Joe's Plumbing. */
const hostNames = (url: URL, business: string): boolean => {
  const name = plain(business)
    .normalize('NFKD')
    .replace(/[^a-z0-9]/g, '');
  return name.length >= 5 && url.hostname.replaceAll(/[^a-z0-9]/g, '').includes(name);
};

/** Why a number of this kind is not called; null: it is a landline here for which the called side pays nothing. */
function kindForbids(f: NumberFacts): string | null {
  if (f.country !== 'US')
    return f.country === null
      ? 'nobody can say in which country this number is'
      : 'this number is not in the United States';
  if (f.line === 'toll_free' || f.calledSidePays !== false)
    return 'the called side pays for calls to this number';
  if (f.holder === 'person') return 'this is the number of a private person';
  if (f.line === 'landline') return null;
  const KIND = { mobile: 'a mobile number', internet: 'an internet number', premium: 'a premium number' };
  return f.line === 'unknown' ? 'nobody can say what kind of number this is' : `this is ${KIND[f.line]}`;
}

/** The second proof, by the look-up of the phone service. Whoever calls this has paid for it. */
export async function lookUpLine(
  p: CallParts,
  phone: Phone,
  number: string,
  signal?: AbortSignal,
): Promise<Looked> {
  const at = p.clock.now();
  const facts = await asked(p.clock, (s) => phone.line.lookUp(number, s), {
    ...(signal === undefined ? {} : { signal }),
  }).catch(() => null);
  if (facts === null) throw new NotCallable('the phone service could not look the number up');
  const why = kindForbids(facts);
  if (why !== null) throw new NotCallable(why, { owners: true });
  const { line, country, calledSidePays } = facts;
  return looked('line', 'phone service', at, { number, line, country, calledSidePays });
}
/** The one form in which the facts are signed. Any other fact has ended in an error above. */
export const factsOf = (page: string): CallFacts => ({
  ...{ page, line: 'landline', country: 'US', calledSidePays: false },
});

export interface Connected {
  phone: Phone;
  service: LineService;
  rates: Rates;
}
/** The service and the voice as they are at this moment, or why nothing is called through them. */
export async function connected(p: CallParts, signal?: AbortSignal): Promise<Connected> {
  const { phone } = p;
  if (phone === null) throw new NotCallable('no phone service is connected');
  const sheet = p.store().readTx(lineOn);
  if (sheet === null) throw new NotCallable('no phone service is signed for: connect one under Calls');
  const { service, voice } = await serviceOf(p, phone, { accountId: sheet.service.accountId }, signal);
  if (service.generation !== sheet.service.generation)
    throw new NotCallable('the phone service was connected anew: sign its sheet once more under Calls');
  if (service.numbers?.includes(sheet.number) === false) {
    closed(p, new LineClosed(`The phone service no longer has the number ${sheet.number} for you.`));
    throw new NotCallable('the number that the bot calls from is gone: give another one under Calls');
  }
  return { phone, service, rates: ratesOf(p.prices(), service, voice, (s) => phone.voice.most(s)) };
}

/** The same for an account that is not signed for yet. */
export async function serviceOf(
  p: CallParts,
  phone: Phone,
  { accountId }: { accountId: string },
  signal?: AbortSignal,
): Promise<{ service: LineService; voice: Awaited<ReturnType<Phone['voice']['service']>> }> {
  const [service, voice] = await asked(
    p.clock,
    (s) => Promise.all([phone.line.service(s, accountId), phone.voice.service(s)]),
    { ...(signal === undefined ? {} : { signal }) },
  ).catch((e: unknown) => {
    if (e instanceof LineClosed) {
      closed(p, e);
      throw new NotCallable('the phone service takes no more calls of this account');
    }
    throw new NotCallable('the phone service does not answer');
  });
  if (service.accountId !== accountId) throw new NotCallable('the phone service is another one now');
  if (!service.keepsTime || !service.keepsPrice)
    throw new NotCallable('the phone service cannot end a call by itself, so nothing is called through it');
  if (!service.handsOver)
    throw new NotCallable('through this phone service you could not take a call over, so nothing is called');
  if (service.recording !== 'off')
    throw new NotCallable('the phone service does not say that recording is off');
  if (voice.recording !== 'off') throw new NotCallable('the voice does not say that recording is off');
  return { service, voice };
}

/** Whoever hears it first writes it down, and no call is tried after that. */
export function closed(p: CallParts, e: LineClosed): void {
  p.store().tx((t) => lineIsClosed(t, t.clean(e.message, null)));
}

/** Throws where so much more would go beyond what the owner has signed for this month. */
export function requireMonth(r: Reader, micro: number, now: number): void {
  const sheet = lineOn(r);
  if (sheet !== null && spentInMonth(r, now).all + micro > sheet.monthMicro)
    throw new NotCallable('it would go over what you have signed for all calls of one month');
}
