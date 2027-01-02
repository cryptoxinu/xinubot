import type { CDPSession, Page } from 'playwright-core';
import { XinuError } from '../../errors.ts';
import { hasNoWorkers } from '../chrome/no-workers.ts';

export interface GuardRules {
  /** Why this address may not be the address of the tab; null when it may. */
  why(url: URL): string | null;
}
/** Something that is about to leave a page. */
export interface Going {
  url: string;
  method: string;
  /** The page itself or one inside it goes there. Else a script sends something. */
  isDocument: boolean;
  hasBody: boolean;
  /** It is the page itself, and nothing inside it. */
  isTop: boolean;
  /** This frame has committed the approved challenge and is posting back to its own origin. */
  inChallenge?: true;
  /** Missing when Chrome does not tell it. */
  body?: string;
  /** The site itself has led a request on to here. */
  isLedOn: boolean;
}
/** The address of a form that would carry a password. Nothing of it is kept, not even for the message of the refusal. */
export const HOLDS_SECRET = 'it would carry what was typed to sign in';
/** Of a tab in which a code of the owner was typed. Its addresses can hold that code, so none of them is kept either. */
export const STAYS_THERE =
  'a code of the owner stands in this tab, so it stays at the site of that code: open the address in another tab';
/** Of any other tab that shares cookies and storage with that one. */
export const BESIDE_CODE =
  'a code of the owner stands in another tab at this site, so a page of it opens here only by its address';
/** Of a tab whose site may keep something at work beside its pages, as it does where somebody is signed in. */
const HAS_WORKERS = 'this tab cannot be kept to one site, so nothing is filled in here by code';
const UNSAID: ReadonlySet<string> = new Set([HOLDS_SECRET, STAYS_THERE, BESIDE_CODE]);
/** What a document may do that reaches one origin alone. What it has inside itself goes on as before. */
export const policyFor = (origin: string): string =>
  [
    `default-src ${origin} data: blob: 'unsafe-inline' 'unsafe-eval'`,
    `connect-src ${origin} ${origin.replace(/^http/, 'ws')}`,
    `frame-src ${origin}`,
    `form-action ${origin}`,
    "worker-src 'none'",
    "object-src 'none'",
  ].join('; ');
/** These ask nobody for anything. */
const NOWHERE: ReadonlySet<string> = new Set(['data:', 'about:']);
/** Whether something at this address is at another origin. */
export const isElsewhere = (address: string, origin: string): boolean => {
  const url = URL.parse(address);
  return url === null || (!NOWHERE.has(url.protocol) && url.origin !== origin);
};
/** Whether a control stands in a document of another origin, or its form or its link leads to one. */
export function leadsOutOf(
  origin: string,
  now: { origin: string; url: string | null; facts: { form?: { actionOrigin: string } } | null },
): boolean {
  const to = now.facts?.form?.actionOrigin ?? origin;
  const leads = now.url !== null && /^https?:/i.test(now.url) ? now.url : origin;
  return now.origin !== origin || to !== origin || isElsewhere(leads, origin);
}
export interface Refusal {
  url: string;
  why: string;
}
interface Header {
  name: string;
  value: string;
}
interface Answered {
  requestId: string;
  responseStatusCode?: number;
  responseHeaders?: Header[];
}
/** With these Chrome stays at the document that it has. */
const SHOWS_NOTHING: ReadonlySet<number> = new Set([204, 205]);
const LEADS_ON: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** As Chrome has it: any other answer of this kind, such as one that names no address, is shown like a page. */
const isLedOn = (status: number, headers: readonly Header[]): boolean =>
  LEADS_ON.has(status) && headers.some((h) => h.name.toLowerCase() === 'location' && h.value.trim() !== '');
/** What Chrome has done with the answer already: its cookies are kept, and its body is whole and unpacked. */
const IS_DONE: ReadonlySet<string> = new Set([
  ...['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'],
]);
/**
 * All documents that are on their way into one page hold no more than this in the memory of the daemon, together and
 * unpacked. Whoever serves them says how long they are, and can go on for ever.
 */
const MOST_HELD = 16 * 1024 ** 2;
/** So much of a document is asked for at once. */
const PIECE = 128 * 1024;
const TOKEN = /^[!#$%&'*+.^_`|~\da-z-]+$/i;
/**
 * Whether Chrome would save the answer and not show it: it does so for any word here but `inline`, also for one that it does
 * not know. Nobody takes a file from a page that is kept to one origin, so such an answer goes nowhere, and one that only
 * says that it is a file wins nothing by it. What is not taken for one here gets its policy like any document.
 */
const isFile = (headers: readonly Header[]): boolean => {
  const said = headers.filter((h) => h.name.toLowerCase() === 'content-disposition').map((h) => h.value);
  const how = said.join(', ').split(';', 1).join('').trim();
  return TOKEN.test(how) && how.toLowerCase() !== 'inline';
};
const tooLarge = (): XinuError => new XinuError('too_large', 'this page is too large to be shown here');

/**
 * The whole body of an answer that Chrome holds back, in base64. `hold` counts what it takes, before it is asked for, and
 * throws when that is too much. Chrome wants the stream closed before it is told what becomes of the answer.
 */
async function bodyOf(cdp: CDPSession, requestId: string, hold: (bytes: number) => void): Promise<string> {
  const { stream: handle } = await cdp.send('Fetch.takeResponseBodyAsStream', { requestId });
  const parts: Buffer[] = [];
  try {
    for (;;) {
      hold(PIECE);
      const { data, base64Encoded, eof } = await cdp.send('IO.read', { handle, size: PIECE });
      // A piece that ends within a letter comes in base64, so each is made into bytes by itself.
      const part = Buffer.from(data, base64Encoded === true ? 'base64' : 'utf8');
      hold(part.length - PIECE);
      parts.push(part);
      if (eof) return Buffer.concat(parts).toString('base64');
    }
  } finally {
    await cdp.send('IO.close', { handle }).catch(() => undefined);
  }
}

/**
 * Stands before every document that a tab would load, whoever asks for it: an address that was typed, a link, a script or
 * a redirect (rules 24 to 26). Nothing else is stopped here, so the cache of Chrome works as it does for a person. Only
 * while a form is filled in and sent it also stands before everything else that leaves the page, and for good once a code
 * of the owner was typed there (`keepTo`), or until code has gone a learned way (`keepWithin`).
 */
export class Guard {
  readonly #page: Page;
  readonly #rules: GuardRules;
  #cdp: CDPSession | null = null;
  #frame = '';
  /** The last address that was refused since `take` was called. */
  #refused: Refusal | null = null;
  #askedToSignIn = false;
  /** While a form is filled in or sent: whether something may go where it is going. */
  #mayGo: ((r: Going) => boolean | 'challenge') | null = null;
  /** The frame that may go through the check of a bank once, and whether it stands there. */
  #challenge: { frame: string; origin: string; arrived: boolean } | null = null;
  #watchingFrames = false;
  /** The one origin that anything of this page may still reach. */
  #only: string | null = null;
  /** The same for a while, until `letOut`. */
  #within: string | null = null;
  /** How many bytes of documents are held here now. */
  #held = 0;

  private constructor(page: Page, rules: GuardRules) {
    [this.#page, this.#rules] = [page, rules];
  }

  static async on(page: Page, rules: GuardRules): Promise<Guard> {
    const g = new Guard(page, rules);
    await g.#begin();
    return g;
  }

  async #begin(): Promise<void> {
    const cdp = await this.#page.context().newCDPSession(this.#page);
    this.#cdp = cdp;
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const top = frameTree.frame.id;
    this.#frame = top;
    cdp.on('Fetch.requestPaused', (paused) => {
      if (paused.responseStatusCode !== undefined || paused.responseErrorReason !== undefined) {
        void this.#answered(cdp, paused);
        return;
      }
      const { requestId, frameId, request, resourceType, redirectedRequestId } = paused;
      const isDocument = resourceType === 'Document';
      const { url, method, postData: body, hasPostData } = request;
      const isTop = isDocument && frameId === top;
      const isRefused = isTop && this.#judge(url) !== null;
      // Whatever it carries, and in whatever spelling: another origin is not asked at all.
      const isAway = this.bound !== null && isElsewhere(url, this.bound);
      const bank = this.#challenge;
      const inChallenge =
        bank?.arrived === true &&
        bank.frame === frameId &&
        isDocument &&
        method === 'POST' &&
        URL.parse(url)?.origin === bank.origin &&
        (request.headers['Origin'] ?? request.headers['origin']) === bank.origin;
      const mayGo =
        isRefused ||
        (!isAway &&
          (this.#mayGo === null ||
            this.#mayGo({
              ...{ url, method, isDocument, isTop, hasBody: hasPostData === true },
              isLedOn: redirectedRequestId !== undefined,
              ...(body === undefined ? {} : { body }),
              ...(inChallenge ? { inChallenge: true as const } : {}),
            })));
      if (mayGo === 'challenge')
        this.#challenge = { frame: frameId, origin: new URL(url).origin, arrived: false };
      const go = isRefused
        ? cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        : mayGo
          ? cdp.send('Fetch.continueRequest', { requestId })
          : isDocument
            ? // The page stays as it is, with all that stands in it.
              cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 204 })
            : cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      void go.catch(() => undefined);
    });
    cdp.on('Fetch.authRequired', ({ requestId, authChallenge }) => {
      // Chrome knows the credential of the proxy by itself; when it has forgotten it, `Chrome.reopenWay` tells it again.
      if (authChallenge.source !== 'Proxy') this.#askedToSignIn = true;
      const authChallengeResponse = { response: 'CancelAuth' as const };
      void cdp.send('Fetch.continueWithAuth', { requestId, authChallengeResponse }).catch(() => undefined);
    });
    // A change of the address without a new document, by script.
    this.#page.on('framenavigated', (f) => {
      if (f !== this.#page.mainFrame() || !/^[a-z]+:\/\//i.test(f.url())) return;
      if (f.url().startsWith('chrome-error:')) return;
      if (this.#judge(f.url()) !== null) void this.#page.goto('about:blank').catch(() => undefined);
    });
    await this.#watch();
  }
  /** Asks Chrome for what has to be looked at now. */
  async #watch(): Promise<void> {
    const [all, documents] = [{ urlPattern: '*' }, { urlPattern: '*', resourceType: 'Document' as const }];
    const patterns =
      this.bound !== null
        ? [all, { ...documents, requestStage: 'Response' as const }]
        : [this.#mayGo === null ? documents : all];
    await this.#cdp?.send('Fetch.enable', { handleAuthRequests: true, patterns });
  }
  /**
   * A document has come for a page that is kept to one origin. It is told so before any script of it runs, since a line that
   * stays open is no request that could be stopped here, and a worker asks for its things where nobody stands. Chrome takes
   * the policy of a document from what it read when the answer came, and not from headers that are changed after that
   * (`Fetch.continueResponse`, or an answer without its body). So it gets the whole answer anew.
   */
  async #answered(cdp: CDPSession, a: Answered): Promise<void> {
    const { requestId, responseStatusCode, responseHeaders = [] } = a;
    const only = this.bound;
    const status = responseStatusCode ?? 0;
    let own = 0;
    const hold = (bytes: number): void => {
      own += bytes;
      this.#held += bytes;
      if (this.#held > MOST_HELD) throw tooLarge();
    };
    try {
      if (only === null || status === 0 || SHOWS_NOTHING.has(status) || isLedOn(status, responseHeaders)) {
        await cdp.send('Fetch.continueRequest', { requestId });
        return;
      }
      if (isFile(responseHeaders)) {
        // The page stays as it is, and not a byte of the file is read.
        await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 204 });
        return;
      }
      // Chrome is not even asked for what says itself that it is too long. What says nothing, or less, is counted.
      const length = responseHeaders.find((h) => h.name.toLowerCase() === 'content-length')?.value;
      if (Number(length) > MOST_HELD) throw tooLarge();
      const body = await bodyOf(cdp, requestId, hold);
      await cdp.send('Fetch.fulfillRequest', {
        ...{ requestId, responseCode: status },
        responseHeaders: [
          ...responseHeaders.filter((h) => !IS_DONE.has(h.name.toLowerCase())),
          { name: 'Content-Security-Policy', value: policyFor(only) },
        ],
        body,
      });
    } catch {
      // Without that word it is not shown. Where the page is gone there is nobody to tell.
      await cdp
        .send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        .catch(() => undefined);
    } finally {
      this.#held -= own;
    }
  }
  /** All of it or nothing: what sends from beside the page would not be asked here where it goes. */
  #requireKeepable(origin: string): void {
    if (this.#only !== null && this.#only !== origin) throw new XinuError('policy_blocked', STAYS_THERE);
    if (!hasNoWorkers(this.#page.context())) throw new XinuError('policy_blocked', HAS_WORKERS);
  }
  async #shut(): Promise<void> {
    // None can begin in this context. Were one there all the same, no request of the page would go through it.
    await this.#cdp?.send('Network.enable');
    await this.#cdp?.send('Network.setBypassServiceWorker', { bypass: true });
    await this.#watch();
  }
  /**
   * From now on, and for as long as the page is there, nothing leaves it but to this very origin: no document, no picture,
   * no script, no redirect. Neither `hold` nor `letGo` changes that.
   */
  async keepTo(origin: string): Promise<void> {
    this.#requireKeepable(origin);
    this.#only = origin;
    await this.#shut();
  }
  /** The same until `letOut`, for a page that code fills in by itself. */
  async keepWithin(origin: string): Promise<void> {
    this.#requireKeepable(origin);
    this.#within = origin;
    await this.#shut();
  }
  /** Where a code was typed the page stays kept to its origin all the same. */
  async letOut(): Promise<void> {
    if (this.#within === null) return;
    this.#within = null;
    await this.#watch();
  }
  /** The one origin that anything of this page may reach now. Null: it is not kept to one. */
  get bound(): string | null {
    return this.#only ?? this.#within;
  }
  /** From now on `mayGo` is asked of everything that leaves, also of a redirect, until `letGo`. */
  async hold(mayGo: (r: Going) => boolean | 'challenge', watchChallenge = false): Promise<void> {
    this.#challenge = null;
    if (watchChallenge && !this.#watchingFrames && this.#cdp !== null) {
      const cdp = this.#cdp;
      await cdp.send('Page.enable');
      this.#watchingFrames = true;
      // Starting a navigation does not give the preceding document any new destination.
      cdp.on('Page.frameNavigated', ({ frame }) => {
        const bank = this.#challenge;
        if (bank === null) return;
        if (frame.id === bank.frame && URL.parse(frame.url)?.origin === bank.origin) bank.arrived = true;
        else if (frame.id === bank.frame || frame.id === this.#frame) this.#challenge = null;
      });
      cdp.on('Page.frameDetached', ({ frameId }) => {
        if (this.#challenge?.frame === frameId) this.#challenge = null;
      });
    }
    const isNew = this.#mayGo === null;
    this.#mayGo = mayGo;
    if (isNew) await this.#watch();
  }
  async letGo(): Promise<void> {
    if (this.#mayGo === null) return;
    this.#mayGo = null;
    this.#challenge = null;
    await this.#watch();
  }
  /** A form is filled in or sent here. */
  get isHeld(): boolean {
    return this.#mayGo !== null;
  }

  #judge(address: string): string | null {
    const url = URL.parse(address);
    const why = url === null ? 'it is no address' : this.#rules.why(url);
    if (why !== null) this.#refused = { url: UNSAID.has(why) ? '' : address, why };
    return why;
  }

  /** The same question for whoever holds a request of this tab before it comes here. */
  refuses(address: string): boolean {
    return this.#judge(address) !== null;
  }

  /** What was refused since the last call. */
  take(): { refused: Refusal | null; askedToSignIn: boolean } {
    const said = { refused: this.#refused, askedToSignIn: this.#askedToSignIn };
    [this.#refused, this.#askedToSignIn] = [null, false];
    return said;
  }

  /** The name that Chrome has for the page. */
  get frame(): string {
    return this.#frame;
  }
  get session(): CDPSession | null {
    return this.#cdp;
  }
}
