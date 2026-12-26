import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import {
  type LoginAfter,
  type LoginAsk,
  type LoginField,
  type LoginRead,
  clearLogin,
  loginAfter,
  loginStep,
  showsAny,
} from './login-in-page.ts';
import type { Tab } from './tab.ts';

export type { LoginField, LoginRead, LoginWhy } from './login-in-page.ts';

/** Longer than the function in the page waits for a button. */
const TELL_MS = 5000;
/** So long the site has to answer the form (rule 21). */
const ANSWER_MS = 15_000;
const LOOK_AGAIN_MS = 150;
const WORLD = 'xinu-login';

const gone = (): XinuError => new XinuError('tool_failed', 'the page does not answer');
const NOWHERE: LoginRead = { path: '', step: null, names: [], why: 'wrong_page', sent: false };

/**
 * The page to sign in at, for code alone. It works in one document: when another one is loaded, nothing that was looked
 * at before is typed into, for the world in which that was done is gone with it.
 */
export class LoginPage {
  readonly #tab: Pick<Tab, 'page' | 'guard' | 'pause'>;
  readonly #clock: Clock;
  #world: number | null = null;

  constructor(tab: Pick<Tab, 'page' | 'guard' | 'pause'>, clock: Clock) {
    [this.#tab, this.#clock] = [tab, clock];
  }

  /** The document as the browser knows it, whatever a script in it says of itself. */
  async #top(): Promise<{ origin: string; path: string }> {
    const { session, frame } = this.#tab.guard;
    if (session === null) throw gone();
    const { frameTree } = await withDeadline(this.#clock, TELL_MS, session.send('Page.getFrameTree'), gone);
    // Chrome makes this origin from the address. Whether the page is shut away from its site is seen in the page itself.
    const { securityOrigin, url } = frameTree.frame;
    if (frameTree.frame.id !== frame || !URL.canParse(url)) return { origin: '', path: '' };
    const { origin, pathname } = new URL(url);
    return { origin: securityOrigin === origin ? origin : '', path: pathname };
  }
  async #call<A, T>(fn: (a: A) => T | Promise<T>, a: A): Promise<T> {
    const { session, frame } = this.#tab.guard;
    if (session === null) throw gone();
    if (this.#world === null) {
      const made = await withDeadline(
        this.#clock,
        TELL_MS,
        session.send('Page.createIsolatedWorld', { frameId: frame, worldName: WORLD }),
        gone,
      );
      this.#world = made.executionContextId;
    }
    const { result, exceptionDetails } = await withDeadline(
      this.#clock,
      TELL_MS,
      session.send('Runtime.callFunctionOn', {
        ...{ executionContextId: this.#world, functionDeclaration: String(fn) },
        ...{ arguments: [{ value: a }], returnByValue: true, awaitPromise: true },
      }),
      gone,
    );
    // What went wrong in there could name what was given to it.
    if (exceptionDetails !== undefined) throw gone();
    return result.value as T;
  }

  /** What the page asks for. A new look, so whatever stood there before is forgotten. */
  async look(origin: string, path: string | null): Promise<LoginRead> {
    this.#world = null;
    const at = await this.#top();
    if (!origin.startsWith('https://') || at.origin !== origin) return NOWHERE;
    if (path !== null && at.path !== path) return { ...NOWHERE, path: at.path };
    return this.#call(loginStep, { origin, path, type: null });
  }

  /**
   * Types and sends in one call, after the same function has looked at all of it once more. An answer that does not come
   * says nothing: the page can be gone because the form was sent, so it counts as sent.
   */
  async type(
    origin: string,
    seen: LoginRead,
    values: Partial<Record<LoginField, string>>,
  ): Promise<LoginRead> {
    const { step } = seen;
    if (step === null || this.#world === null || (await this.#top()).origin !== origin)
      return { ...seen, why: 'unsafe_page' };
    // Another document came: nothing was typed into it.
    if ((await this.#after(true).catch(() => null)) === null) return { ...seen, why: 'unsafe_page' };
    const ask: LoginAsk = { origin, path: seen.path, type: { step, names: seen.names, values } };
    return this.#call(loginStep, ask).catch(() => ({ ...seen, sent: true }));
  }

  #after(isBefore = false): Promise<LoginAfter> {
    return this.#call(loginAfter, { isBefore });
  }
  /** Until the site has answered: another page, another step, or a word that the login is wrong. */
  async answered(before: LoginRead): Promise<'next' | 'refused' | 'silent'> {
    const end = this.#clock.elapsed() + ANSWER_MS;
    while (this.#clock.elapsed() < end) {
      await this.#tab.pause(LOOK_AGAIN_MS);
      const now = await this.#after().catch(() => null);
      if (now?.isRefused === true) return 'refused';
      if (now?.isThere === true && (await this.#top()).path === before.path) continue;
      // A page that only hides its form is often still waiting for the site.
      await this.#settle();
      return 'next';
    }
    return 'silent';
  }
  async #settle(): Promise<void> {
    this.#world = null;
    const { page } = this.#tab;
    await page.waitForLoadState('load', { timeout: TELL_MS }).catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => undefined);
  }
  /** After a new page: whether the site says there that the login is wrong. */
  async isRefused(): Promise<boolean> {
    const now = await this.#after().catch(() => null);
    return now?.isRefused === true;
  }

  /** Empties the fields and reads them back. False: something may still stand there, so the page has to go. */
  clear(): Promise<boolean> {
    return this.#call<null, boolean>(clearLogin, null).catch(() => false);
  }
  /** One of these stands on the page. A page that does not answer counts as one that shows them. */
  shows(secrets: readonly string[]): Promise<boolean> {
    this.#world = null;
    return this.#call(showsAny, secrets).catch(() => true);
  }

  /** Nobody comes back from here to a page on which something was typed, not by the page's own script either. */
  async forgetWay(): Promise<void> {
    await this.#tab.guard.session?.send('Page.resetNavigationHistory').catch(() => undefined);
  }
  /** Whoever was taking pictures of this page gets no more of them. */
  async stopPictures(): Promise<void> {
    await this.#tab.guard.session?.send('Page.stopScreencast').catch(() => undefined);
  }
}
