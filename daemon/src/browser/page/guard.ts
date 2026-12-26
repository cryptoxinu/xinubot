import type { CDPSession, Page } from 'playwright-core';

export interface GuardRules {
  /** Why this address may not be the address of the tab; null when it may. */
  why(url: URL): string | null;
}
/** The address of a form that would carry a password. Nothing of it is kept, not even for the message of the refusal. */
export const HOLDS_SECRET = 'it would carry what was typed to sign in';
export interface Refusal {
  url: string;
  why: string;
}

/**
 * Stands before every document that a tab would load, whoever asks for it: an address that was typed, a link, a script or
 * a redirect (rules 24 to 26). Nothing else is stopped here, so the cache of Chrome works as it does for a person.
 */
export class Guard {
  readonly #page: Page;
  readonly #rules: GuardRules;
  #cdp: CDPSession | null = null;
  #frame = '';
  /** The last address that was refused since `take` was called. */
  #refused: Refusal | null = null;
  #askedToSignIn = false;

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
    cdp.on('Fetch.requestPaused', ({ requestId, frameId, request }) => {
      const why = frameId === top ? this.#judge(request.url) : null;
      const go =
        why === null
          ? cdp.send('Fetch.continueRequest', { requestId })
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
    await cdp.send('Fetch.enable', {
      handleAuthRequests: true,
      patterns: [{ urlPattern: '*', resourceType: 'Document' }],
    });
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
