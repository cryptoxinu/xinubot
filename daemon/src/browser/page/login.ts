import type { CDPSession, Request } from 'playwright-core';
import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import {
  CODE_WORDS,
  type LoginAfter,
  type LoginAsk,
  type LoginField,
  type LoginRead,
  type LoginWhy,
  clearLogin,
  loginAfter,
  loginStep,
} from './login-in-page.ts';
import { type Tab, isOneSite, siteOf } from './tab.ts';

export type { LoginField } from './login-in-page.ts';
/** What a page asks for, and the document that says so. `page_changed`: another one came while it was looked at. */
export interface LoginSeen extends Omit<LoginRead, 'why'> {
  why: LoginWhy | 'page_changed' | null;
  document: string;
}

/** Longer than the function in the page waits for a button. */
const TELL_MS = 5000;
/** So long the site has to answer the form (rule 21). */
const ANSWER_MS = 15_000;
const LOOK_AGAIN_MS = 150;
/** So long a page has to bring the next step, after the one before went. */
const NEXT_MS = 10_000;
/** A page often allows its button only a moment after the last character: so often it is looked at again, and so long apart. */
const MOST_LOOKS = 20;
const BUTTON_MS = 50;
const WORLD = 'xinu-login';

/** The library of the browser writes every message to the browser down when this is set (rule 34). */
export const isTraced = (): boolean => /pw:|\*/.test(process.env['DEBUG'] ?? '');

const gone = (): XinuError => new XinuError('tool_failed', 'the page does not answer');
const NOWHERE: LoginSeen = {
  ...{ path: '', step: null, names: [], fields: [], why: 'wrong_page', sent: false, document: '' },
};
const code = CODE_WORDS.source;

/** Whether a script of the page may have sent the code with this: it changes something at the site, or the code is in it. */
function maySend(q: Request, value: string): boolean {
  if (q.isNavigationRequest()) return false;
  const [url, body] = [q.url(), q.postData() ?? ''];
  if (value !== '' && (url.includes(value) || body.includes(value))) return true;
  const onlyAsks = ['GET', 'HEAD', 'OPTIONS'].includes(q.method());
  return !onlyAsks && isOneSite(siteOf(url), siteOf(q.frame().url()));
}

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
  async #top(): Promise<{ origin: string; path: string; document: string }> {
    const { session, frame } = this.#tab.guard;
    if (session === null) throw gone();
    const { frameTree } = await withDeadline(this.#clock, TELL_MS, session.send('Page.getFrameTree'), gone);
    // Chrome makes this origin from the address. Whether the page is shut away from its site is seen in the page itself.
    const { securityOrigin, url, loaderId: document } = frameTree.frame;
    if (frameTree.frame.id !== frame || !URL.canParse(url)) return { origin: '', path: '', document };
    const { origin, pathname } = new URL(url);
    return { origin: securityOrigin === origin ? origin : '', path: pathname, document };
  }
  /** The name that Chrome gives to the document that is there. One that is loaded anew has another. */
  async document(): Promise<string> {
    return (await this.#top()).document;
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

  /** What a function of ours finds in the document that is there now. The page cannot change what it finds it with. */
  async read<A, T>(fn: (a: A) => T | Promise<T>, a: A): Promise<T> {
    this.#world = null;
    const before = await this.document();
    const found = await this.#call(fn, a);
    if ((await this.document()) !== before) throw gone();
    return found;
  }

  /**
   * What the page asks for. A new look, so whatever stood there before is forgotten. `isFirst`: nothing says yet that
   * somebody signs in here but the page. What it says is of the document that it names, from the first question to the last.
   */
  async look(origin: string, path: string | null, isFirst: boolean): Promise<LoginSeen> {
    this.#world = null;
    const { document, ...at } = await this.#top();
    if (!origin.startsWith('https://') || at.origin !== origin) return { ...NOWHERE, document };
    if (path !== null && at.path !== path) return { ...NOWHERE, path: at.path, document };
    const seen = await this.#call(loginStep, { origin, path, code, isFirst, type: null });
    const now = await this.document();
    return now === document
      ? { ...seen, document }
      : { ...NOWHERE, why: 'page_changed' as const, document: now };
  }
  /** The next step. Many a page brings it a while after it was loaded. */
  async next(origin: string): Promise<LoginSeen> {
    const end = this.#clock.elapsed() + NEXT_MS;
    for (;;) {
      const now = await this.look(origin, null, false).catch(() => null);
      // A field that nobody can see is often one that is still on its way.
      const isComing =
        now === null ||
        (now.step === null && ['no_form', 'unsafe_page', 'page_changed'].includes(now.why ?? ''));
      if (!isComing || this.#clock.elapsed() >= end) return now ?? NOWHERE;
      await this.#tab.pause(LOOK_AGAIN_MS);
    }
  }

  /**
   * After the password: a field for a code that comes late, or the form once more. Else what stands there when the time is
   * over. A new page takes nothing from that time: many a site loads one and brings the field after it (rule k).
   */
  async later(origin: string): Promise<LoginSeen> {
    const end = this.#clock.elapsed() + NEXT_MS;
    for (;;) {
      const now = await this.look(origin, null, false).catch(() => null);
      if (now?.step === 'code' || now?.step === 'password' || now?.why === 'new_account') return now;
      if (this.#clock.elapsed() >= end) return now ?? NOWHERE;
      await this.#tab.pause(LOOK_AGAIN_MS);
    }
  }

  /**
   * Types and sends in one call, after the same function has looked at all of it once more. An answer that does not come
   * says nothing: the page can be gone because the form was sent, so it counts as sent. `may` is asked last of all: no wait
   * lies between its answer and the call.
   *
   * A code is good once, and many a page sends it by itself with the last character. So it is typed first, and the form is sent
   * only when no request has left the page since that may have had it. Where one has, the site has the word.
   */
  async type(
    origin: string,
    seen: LoginSeen,
    values: Partial<Record<LoginField, string>>,
    { isFirst, may }: { isFirst: boolean; may: () => boolean },
  ): Promise<LoginSeen> {
    const { step, document } = seen;
    if (step === null || this.#world === null) return { ...seen, why: 'unsafe_page' };
    const at = await this.#top();
    if (at.origin !== origin || at.document !== document) return { ...seen, why: 'unsafe_page' };
    // Another document came: nothing was typed into it.
    if ((await this.#after(true).catch(() => null)) === null) return { ...seen, why: 'unsafe_page' };
    const type = { step, names: seen.names, values };
    const ask = (part: 'type' | 'send' | null): LoginAsk => ({
      ...{ origin, path: seen.path, code, isFirst, type: { ...type, part } },
    });
    const sent = { ...seen, sent: true };
    const go = (part: 'type' | 'send' | null): Promise<LoginSeen> =>
      this.#call(loginStep, ask(part)).then(
        (done) => ({ ...done, document }),
        () => sent,
      );
    if (step !== 'code') return may() ? go(null) : { ...seen, why: 'unsafe_page' };

    let isOut = false;
    const watch = (q: Request): void => void (isOut ||= maySend(q, values.code ?? ''));
    const { page } = this.#tab;
    page.on('request', watch);
    try {
      if (!may()) return { ...seen, why: 'unsafe_page' };
      let done = await go('type');
      for (let n = 0; done.isTyped === true && !isOut && n < MOST_LOOKS; n++) {
        if (n > 0) await this.#tab.pause(BUTTON_MS);
        if (!isOut) done = await go('send');
      }
      return done.isTyped === true ? sent : done;
    } finally {
      page.off('request', watch);
    }
  }

  #after(isBefore = false): Promise<LoginAfter> {
    return this.#call(loginAfter, { isBefore });
  }
  /** Until the site has answered: another page, another step, or a word that the login is wrong. */
  async answered(before: LoginSeen & { origin: string }): Promise<'next' | 'refused' | 'silent'> {
    const end = this.#clock.elapsed() + ANSWER_MS;
    while (this.#clock.elapsed() < end) {
      await this.#tab.pause(LOOK_AGAIN_MS);
      const now = await this.#after().catch(() => null);
      if (now?.isRefused === true) return 'refused';
      if (now?.isThere === true && (await this.#top()).path === before.path) {
        // The name often stays, and the field for the password comes under it.
        const ask: LoginAsk = { origin: before.origin, path: null, code, isFirst: false, type: null };
        const step = before.step === 'username' ? await this.#call(loginStep, ask).catch(() => null) : null;
        if (step?.step === 'password') return 'next';
        continue;
      }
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
  /**
   * All that stands in the page and in every frame of it, as Chrome holds it: texts, addresses, what is in its fields and
   * in the closed parts, scripts too. The page is not asked, and what is looked for is not told to it. For code alone.
   */
  async everything(): Promise<string[]> {
    const { page, guard } = this.#tab;
    if (guard.session === null) throw gone();
    const all = [await this.#held(guard.session)];
    for (const frame of page.frames().slice(1)) {
      // A frame that runs in the process of the page is a part of what was read already, and has no session of its own.
      const own = await page
        .context()
        .newCDPSession(frame)
        .catch((e: unknown) => {
          if (e instanceof Error && e.message.includes('part of the parent frame')) return null;
          throw gone();
        });
      if (own === null) continue;
      all.push(await this.#held(own).finally(() => void own.detach().catch(() => undefined)));
    }
    return all.flat();
  }
  async #held(session: CDPSession): Promise<string[]> {
    const asked = session.send('DOMSnapshot.captureSnapshot', { computedStyles: [] });
    const { strings, documents } = await withDeadline(this.#clock, TELL_MS, asked, gone);
    // A value can be spread over several parts of one line.
    const lines = documents.map((d) =>
      (d.nodes.nodeValue ?? []).map((n) => (n < 0 ? '' : (strings[n] ?? '').trim())).join(''),
    );
    return [...strings, ...lines];
  }

  /**
   * Nobody comes back from here to a page on which something was typed, not by the page's own script either. It throws
   * when Chrome does not do it, and then the tab has to go.
   */
  async forgetWay(): Promise<void> {
    const { session } = this.#tab.guard;
    if (session === null) throw gone();
    await withDeadline(this.#clock, TELL_MS, session.send('Page.resetNavigationHistory'), gone);
  }
  /** Whoever was taking pictures of this page gets no more of them. */
  async stopPictures(): Promise<void> {
    await this.#tab.guard.session?.send('Page.stopScreencast').catch(() => undefined);
  }
}
