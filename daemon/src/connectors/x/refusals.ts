import type { ErrorCode, Json } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import { XinuError } from '../../errors.ts';
import { type Got, retryAfter } from '../../web/http.ts';
import { isObject, jsonOf, listIn, textIn } from '../shared/api-reader.ts';

/**
 * Why X said no. `credits`: what was bought is used up. `ceiling`: the owner's own limit at X. `not_called`: X lets no program
 * answer that post, and says so clearly. `same_text`: it says that this text stands there already.
 */
export type XNo = 'credits' | 'monthly' | 'ceiling' | 'wait' | 'not_called' | 'same_text' | 'refused';
const CODE: Readonly<Record<XNo, ErrorCode>> = {
  monthly: 'provider_quota',
  ...{ credits: 'provider_quota', ceiling: 'provider_quota', wait: 'provider_capacity' },
  ...{ not_called: 'unsupported', same_text: 'conflict', refused: 'provider_error' },
};
const WORDS: Readonly<Record<Exclude<XNo, 'wait' | 'refused'>, string>> = {
  credits: 'Your credit at X is used up. You can buy more at console.x.com',
  monthly: 'X’s monthly usage cap is reached. Check when it resets at console.x.com',
  ceiling: 'The spending limit that you set at X is reached. You can change it at console.x.com',
  not_called: 'X lets no program answer this post, because its author has not named or quoted you',
  same_text: 'X refused it, because the same text stands there already',
};

/** X has clearly refused this one request, so nothing came of it. None of X's own sentences is in it. */
export class XRefused extends XinuError {
  readonly why: XNo;
  constructor(why: XNo, status: number, seconds?: number) {
    const words =
      why === 'wait'
        ? `X takes no more requests of this kind for ${seconds ?? 60} seconds`
        : why === 'refused'
          ? `X refused this with ${status}`
          : WORDS[why];
    super(CODE[why], words, { status, ...(seconds === undefined ? {} : { seconds }) });
    this.why = why;
  }
}
/** A request that may change something left, and nobody knows what X made of it. It is never sent again to find out. */
export class XUnsure extends XinuError {
  constructor() {
    super('outcome_unknown', 'X did not say whether it took this');
  }
}

/** X's own words, only to tell its refusals apart. */
function wordsIn(body: Json): string {
  if (!isObject(body)) return '';
  const one = (o: Parameters<typeof textIn>[0]): string =>
    ['title', 'type', 'detail', 'message', 'reason'].map((k) => textIn(o, k)).join(' ');
  return [one(body), ...listIn(body, 'errors').map(one)].join(' ').toLowerCase();
}
/** Until when X takes nothing more, in whole seconds. */
function secondsIn({ headers }: Got, now: number): number {
  const named = retryAfter(headers, now);
  const reset = headers['x-rate-limit-reset'];
  const until =
    typeof reset === 'string' && /^\d{1,12}$/.test(reset) ? Number(reset) * 1000 - now : undefined;
  return Math.max(1, Math.ceil((named ?? until ?? 60_000) / 1000));
}

/** What a clear no of X means. Only the words that X uses for just that case make it one of the special ones. */
export function refusalOf(got: Got, now: number, isAnswer: boolean): Error {
  const words = wordsIn(jsonOf(got.body));
  if (got.status === 401) return new ConnectionError('expired');
  if (/usage-capped|usagecapexceeded/.test(words)) return new XRefused('monthly', got.status);
  if (/spend(ing)?[- ]?(cap|limit)/.test(words)) return new XRefused('ceiling', got.status);
  if (got.status === 402 || /problems\/credits|creditsdepleted/.test(words))
    return new XRefused('credits', got.status);
  if (got.status === 429) return new XRefused('wait', got.status, secondsIn(got, now));
  if (got.status === 404) return new XinuError('not_found', 'this post is not available on X');
  if (got.status !== 403) return new XRefused('refused', got.status);
  if (/duplicate content/.test(words)) return new XRefused('same_text', got.status);
  if (isAnswer && /reply to this conversation is not allowed|not been mentioned/.test(words))
    return new XRefused('not_called', got.status);
  // The sign-in does not reach that far, which X names by the scope or by the kind of access.
  if (/oauth2?[- ]scope|missing.{0,20}scope|unsupported-authentication/.test(words))
    return new ConnectionError('more_access_needed');
  return new XRefused('refused', got.status);
}
