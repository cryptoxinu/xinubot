import type { CDPSession, Page } from 'playwright-core';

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
export interface Refusal {
  url: string;
  why: string;
}

/**
 * Stands before every document that a tab would load, whoever asks for it: an address that was typed, a link, a script or
 * a redirect (rules 24 to 26). Nothing else is stopped here, so the cache of Chrome works as it does for a person. Only
 * while a form is filled in and sent it also stands before everything else that leaves the page.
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
  #challenge: { frame: string; origin: string; arrived: boolean } | null = null;
  #watchingFrames = false;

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
    cdp.on('Fetch.requestPaused', ({ requestId, frameId, request, resourceType, redirectedRequestId }) => {
      const isDocument = resourceType === 'Document';
      const { url, method, postData: body, hasPostData } = request;
      const isTop = isDocument && frameId === top;
      const isRefused = isTop && this.#judge(url) !== null;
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
        this.#mayGo === null ||
        this.#mayGo({
          ...{ url, method, isDocument, isTop, hasBody: hasPostData === true },
          isLedOn: redirectedRequestId !== undefined,
          ...(body === undefined ? {} : { body }),
          ...(inChallenge ? { inChallenge: true as const } : {}),
        });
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
    await this.#watch({ urlPattern: '*', resourceType: 'Document' });
  }
  async #watch(pattern: { urlPattern: string; resourceType?: 'Document' }): Promise<void> {
    await this.#cdp?.send('Fetch.enable', { handleAuthRequests: true, patterns: [pattern] });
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
    if (isNew) await this.#watch({ urlPattern: '*' });
  }
  async letGo(): Promise<void> {
    if (this.#mayGo === null) return;
    this.#mayGo = null;
    this.#challenge = null;
    await this.#watch({ urlPattern: '*', resourceType: 'Document' });
  }
  /** A form is filled in or sent here. */
  get isHeld(): boolean {
    return this.#mayGo !== null;
  }

  #judge(address: string): string | null {
    const url = URL.parse(address);
    const why = url === null ? 'it is no address' : this.#rules.why(url);
    if (why !== null) this.#refused = { url: why === HOLDS_SECRET ? '' : address, why };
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
