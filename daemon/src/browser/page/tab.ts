import { randomUUID } from 'node:crypto';
import type {
  CDPSession,
  Dialog,
  ElementHandle,
  Frame,
  Locator,
  Page,
  Request,
  Response,
} from 'playwright-core';
import { sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../../clock.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { isChallenge } from '../../web/fetch/signals.ts';
import {
  type BrowserAct,
  type Classed,
  type ControlClass,
  type ControlFacts,
  type PaymentFacts,
  type SiteRule,
  classify,
  isAdjustingKey,
  moneyLines,
  paymentFacts,
} from '../classify.ts';
import type { FormAsks, PageFacts } from '../lookup.ts';
import { commitsIn, isPlaceToLook, kindOf, sumsIn } from '../lookup-words.ts';
import { bindsIn, placeOf, stakesIn } from '../dialog-words.ts';
import type { ActResult, ChallengeSeen, FormFacts, FormField, Sent } from '../types.ts';
import { WALL_STATUS, isChallengeFrame } from './challenge-signs.ts';
import { type RefusalSeen, refusalIn } from './refusals.ts';
import { type Going, Guard, type GuardRules } from './guard.ts';
import {
  type RawAsk,
  type RawCarried,
  type RawControl,
  type RawField,
  type RawMoney,
  controlAt,
  cover,
  coverWhole,
  maybeClosed,
  readAround,
  readCarried,
  readControl,
  readField,
  readMoney,
  readFocus,
  readSignIn,
  uncover,
} from './in-page.ts';
import { FIELDS, type Line, isControl, parseOutline, pieceOfOutline, pruned, shown } from './outline.ts';

/** 4,000 tokens, at three characters to one, which is less than a page of names and references needs. */
const MOST_OUTLINE = 12_000;
const LOOK_MS = 20_000;
/** How long one element or one document may take to tell of itself. */
const TELL_MS = 3000;
/** Of more controls on one page nothing is known, so an act on them asks. */
const MOST_CONTROLS = 600;
const OPEN_MS = 30_000;
const ACT_MS = 15_000;
/** With less than this left nothing is given to the page any more: it could not say what became of it. */
const LEAST_MS = 2000;
/** For so long a control may be out of reach after the last look at the page. Then the page is looked at once more. */
const AT_ONCE_MS = 500;
/** Until then what a page loads by itself after it has opened counts to it. */
const SETTLE_MS = 5000;
/** On the longest side of a picture. The window has fewer. */
const MOST_PIXELS = 1280;
const TYPED_LIKE_A_PERSON = 200;
/** Of the words of a page with a form, and of the pages that its steps lead to. */
const MOST_TEXT = 20_000;
const MOST_STEPS = 20;
/** How often it is looked whether the site has answered what a press sent. */
const ANSWER_MS = 100;
/** What sends by itself what it was given. */
const SENDS: ReadonlySet<BrowserAct['kind']> = new Set(['click', 'key', 'upload']);

/** The form that a press is to send. */
interface Sending {
  isReal: boolean;
  method: string;
  action: string;
  /** What stands in its fields, as one line each. No secret is among them. */
  values: string[];
}
/** An address, a mark of the last answer to it, and what it began with. */
interface Answer {
  status: number;
  headers: Record<string, string>;
}
/** One request of a press, however often it was led on. */
interface PressRequest {
  request: Request;
  /** `page`: a document. `form`: a page that sends its form by itself. `other`: something is only asked for. */
  kind: 'page' | 'form' | 'other';
  /** To the site of the page. Whatever counts its visitors goes elsewhere, and so do some forms. */
  isOwn: boolean;
  status: number | null;
  /** No other answer comes to it. */
  isOver: boolean;
}
interface Known {
  line: Line;
  raw: RawControl | null;
  facts: ControlFacts | null;
  /** The whole address of a link. */
  url: string | null;
}
interface Look {
  id: string;
  known: Map<string, Known>;
  rows: { line: Line; text: string }[];
  money: PaymentFacts;
  /** What it asks and says as a whole. */
  page: PageFacts;
  challenge: ChallengeSeen | null;
  refusal: RefusalSeen | null;
  /** Something stands there that the outline does not hold. */
  hasUnread: boolean;
  /** The references of frames of a challenge. */
  guarded: Set<string>;
  frames: Map<string, string>;
}
export interface TabParts {
  clock: Clock;
  rules: GuardRules;
  isPublic: boolean;
  /** Whether this text, typed at this origin, was planned before any page was read (R-378). */
  isPlanned(origin: string, text: string): boolean;
  siteRule(origin: string): SiteRule | null;
  /** A host of advertising or of counting: what goes there is nothing that the page was asked to do. */
  isOfAds(host: string): boolean;
  /** The part of Chrome that knows the way out has died. */
  reopenWay(): Promise<void>;
}
export interface Seen {
  snapshotId: string;
  url: string;
  title: string;
  outline: string;
  truncated: boolean;
  nextOffset?: number;
  frames?: { ref: string; origin: string }[];
  challenge?: ChallengeSeen;
  /** The site has sent the browser away. */
  refusal?: RefusalSeen;
  /** What the reader of the outline has to know of it. */
  note?: string;
}
/** One act as it was judged, with everything that must stand unchanged when it is done. */
export interface Judged extends Classed {
  origin: string;
  line: Line | null;
  facts: ControlFacts | null;
  raw: RawControl | null;
  url: string | null;
}

const noPicture = (): XinuError =>
  new XinuError('tool_failed', 'a part of the page does not answer, so there is no picture of it');
const stale = (): XinuError =>
  new XinuError('stale_reference', 'the page has changed since then: take a new snapshot');
const originOf = (url: string): string => URL.parse(url)?.origin ?? 'null';
const siteOf = (url: string): string => (URL.parse(url)?.hostname ?? '').replace(/^www\./, '');
/** One host, or one below the other, as `api.example.com` is below `www.example.com`. */
const isOneSite = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
/** How strict a class is, for the comparison of what was judged with what is there now. */
const RANK: Readonly<Record<ControlClass, number>> = {
  ...{ read: 0, lookup: 1, write: 2, unclassified: 3, password_change: 4, sign: 4, order: 4 },
};
export const isStricter = (now: ControlClass, then: ControlClass): boolean => RANK[now] > RANK[then];

type Outcome = ActResult['outcome'];
/** Statuses that lead on to another address. */
const LED_ON: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const isNo = (status: number | null): boolean => status !== null && status >= 400;

/** One page of Chrome, as a run sees it: what stands there, what a control is, and one act at a time. */
export class Tab {
  readonly page: Page;
  readonly #p: TabParts;
  readonly #guard: Guard;
  #look: Look | null = null;
  /** The outline as it was after the last act, to see whether an act has changed anything. */
  #before = '';
  /** Counts the documents that this tab has shown. */
  #documents = 0;
  #answer: Answer | null = null;
  /** What the last press has sent, in its order. */
  #sent: PressRequest[] = [];
  #isPressing = false;
  /** What stood in the form that the last press was to send, and where that goes. */
  #form: Sending | null = null;
  /** What was typed for the owner, or stands in the form of the last press: it goes to nobody else. */
  #keeps: string[] = [];
  /** Where the page wanted to send it, and was not let. */
  #strayed: string | null = null;
  #dialog: { type: string; message: string } | null = null;

  private constructor(page: Page, p: TabParts, guard: Guard) {
    [this.page, this.#p, this.#guard] = [page, p, guard];
    page.on('dialog', (d) => void this.#dismiss(d));
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) this.#documents += 1;
      // What stood in a frame that has gone on is not what was judged either.
      this.#look = null;
    });
    page.on('request', (q) => this.#noteSent(q));
    page.on('response', (r) => this.#note(r));
    page.on('requestfailed', (q) => {
      const sent = this.#sentAs(q);
      if (sent !== undefined) sent.isOver = true;
    });
  }

  static async on(page: Page, p: TabParts): Promise<Tab> {
    return new Tab(page, p, await Guard.on(page, p.rules));
  }

  async #dismiss(d: Dialog): Promise<void> {
    // Leaving a page is what was asked for, so that question is no message to anybody.
    if (d.type() === 'beforeunload') return void (await d.accept().catch(() => undefined));
    this.#dialog = { type: d.type(), message: d.message().slice(0, 500) };
    await d.dismiss().catch(() => undefined);
  }
  #noteSent(q: Request): void {
    if (!this.#isPressing || q.redirectedFrom() !== null) return;
    const add = (kind: PressRequest['kind'], isOwn: boolean): void =>
      void this.#sent.push({ request: q, kind, isOwn, status: null, isOver: false });
    const onlyAsks = ['GET', 'HEAD', 'OPTIONS'].includes(q.method());
    if (q.isNavigationRequest()) {
      if (q.frame().parentFrame() === null || !onlyAsks) add('page', true);
      return;
    }
    // Once a page is on its way, what is asked for beside it is its own business.
    if (!['xhr', 'fetch'].includes(q.resourceType()) || this.#sent.some((s) => s.kind === 'page')) return;
    if (this.#p.isOfAds(URL.parse(q.url())?.hostname ?? '')) return;
    add(onlyAsks ? 'other' : 'form', isOneSite(siteOf(q.url()), siteOf(q.frame().url())));
  }
  #sentAs(q: Request): PressRequest | undefined {
    let first = q;
    for (let from = q.redirectedFrom(); from !== null; from = from.redirectedFrom()) first = from;
    return this.#sent.find((s) => s.request === first);
  }
  #note(r: Response): void {
    const q = r.request();
    const sent = this.#sentAs(q);
    if (sent !== undefined) {
      sent.status = r.status();
      sent.isOver = !LED_ON.has(sent.status);
    }
    if (!q.isNavigationRequest() || q.frame() !== this.page.mainFrame()) return;
    this.#answer = { status: r.status(), headers: r.headers() };
  }

  get url(): string {
    return this.page.url();
  }
  get origin(): string {
    return originOf(this.page.url());
  }
  /**
   * The answer to the very request that carried the form of the last press. A request carries it when most of what stood in
   * the form is in it, or when it is the one that Chrome makes of that form. Whatever else the page asks for beside it
   * proves nothing, and one that fails beside it leaves it open.
   */
  get #answerToForm(): Pick<FormFacts, 'pressed' | 'lastRequest' | 'strayed'> {
    const unsure = {
      pressed: 'unsure' as const,
      ...(this.#strayed === null ? {} : { strayed: this.#strayed }),
    };
    if (this.#sent.length === 0) return this.#strayed === null ? { pressed: 'nothing' } : unsure;
    const form = this.#form;
    const mine = this.#sent.filter((s) => s.isOwn && form !== null && isOfForm(s.request, form));
    const last = mine.at(-1);
    if (last === undefined) return unsure;
    const beside = this.#sent.filter((s) => s.isOwn && s.kind === 'form' && !mine.includes(s));
    const isKnown = mine.every((s) => s.isOver && s.status !== null && !LED_ON.has(s.status));
    const answer = { status: last.status ?? 0, method: last.request.method() };
    const isOne = mine.every((s) => isNo(s.status) === isNo(last.status));
    // Taken, and then something that belongs to it failed: nobody can say what that was.
    const isDoubtful = !isNo(last.status) && beside.some((s) => s.status === null || isNo(s.status));
    return isKnown && isOne && !isDoubtful ? { pressed: 'seen', lastRequest: answer } : unsure;
  }
  /** What is known of the answers to the last press. A page that comes is the answer to all that went before it. */
  get #answers(): Sent {
    const page = this.#sent.findLast((s) => s.kind === 'page');
    const forms = this.#sent.filter((s) => s.kind === 'form');
    const own = forms.filter((s) => s.isOwn);
    const status = [...(page === undefined ? [] : [page]), ...own].find((s) => isNo(s.status))?.status;
    if (status != null) return { is: 'refused', status };
    const asked = page === undefined ? own : [page];
    if (asked.some((s) => !s.isOver)) return { is: 'waiting' };
    // A download that nobody asked for breaks off too, and so does a page that another one overtakes.
    const isLost = asked.some((s) => s.status === null || LED_ON.has(s.status));
    if (isLost) return { is: page?.request.method() === 'GET' ? 'unseen' : 'lost' };
    if (asked.length > 0) return { is: 'taken' };
    if (forms.length === 0) return { is: this.#sent.length === 0 ? 'nothing' : 'asked' };
    const no = forms.find((s) => isNo(s.status))?.status;
    return { is: 'unseen', ...(no == null ? {} : { status: no }) };
  }
  get snapshotId(): string | null {
    return this.#look?.id ?? null;
  }
  get challenge(): ChallengeSeen | null {
    return this.#look?.challenge ?? null;
  }
  forget(): void {
    this.#look = null;
  }
  /** A check of a known service stands somewhere in the page, as far as can be told without reading it. */
  get mayAsk(): boolean {
    return this.page.frames().some((f) => isChallengeFrame(f.url()));
  }
  /** Whether a check in the page still waits for its answer. No reference of the last snapshot goes stale. */
  async isUnsolved(): Promise<boolean> {
    if (!this.mayAsk) return false;
    const { said } = await this.#documentsOf();
    const answers = sum(said.map((d) => d.answers));
    return answers === 0 || sum(said.map((d) => d.solved)) < answers;
  }
  title(): Promise<string> {
    return withDeadline(this.#p.clock, TELL_MS, this.page.title(), stale).then(
      (t) => t.slice(0, 300),
      () => '',
    );
  }

  /** Opens an address and waits until there is something to read. */
  async open(url: string): Promise<void> {
    this.#look = null;
    this.#guard.take();
    for (let n = 1; ; n++) {
      try {
        [this.#answer, this.#sent, this.#form, this.#strayed] = [null, [], null, null];
        this.#keeps = [];
        await this.#guard.letGo();
        await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: OPEN_MS });
        break;
      } catch (e) {
        const why = e instanceof Error ? e.message : '';
        const { refused, askedToSignIn } = this.#guard.take();
        if (refused !== null) throw blocked(refused);
        if (askedToSignIn)
          throw new XinuError(
            'unsupported',
            'this site asks for a name and a password in a box of the browser',
            { notYet: 'password_box' },
          );
        // The proxy asked for the credential and nobody answered.
        const lostWay = /ERR_(?:PROXY_AUTH|INVALID_AUTH|UNEXPECTED_PROXY|TUNNEL_CONNECTION|PROXY_CONN)/;
        if (n === 1 && lostWay.test(why)) await this.#p.reopenWay();
        else throw openFailure(why);
      }
    }
    const { refused } = this.#guard.take();
    if (refused !== null) throw blocked(refused);
    if (this.#status() === 407) {
      await this.#p.reopenWay();
      await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: OPEN_MS });
    }
    await this.#settle();
  }
  #status(): number {
    return this.#answer?.status ?? 0;
  }

  /** Until the page has loaded, or for so long as somebody would wait for the rest of it. */
  async #settle(): Promise<void> {
    await this.page.waitForLoadState('load', { timeout: SETTLE_MS }).catch(() => undefined);
    await this.page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => undefined);
  }

  /** The outline of the page, with what code knows of each control in it. */
  async snapshot(o: { scope?: string; offset?: number } = {}): Promise<Seen> {
    const look = await this.#lookNow();
    let rows = look.rows;
    if (o.scope !== undefined) {
      const at = rows.findIndex((r) => r.line.ref === o.scope);
      const depth = rows[at]?.line.depth;
      if (depth === undefined) throw stale();
      const end = rows.findIndex((r, i) => i > at && r.line.depth <= depth);
      rows = rows.slice(at, end === -1 ? undefined : end);
    }
    const { text, nextOffset } = pieceOfOutline(
      rows.map((r) => r.text),
      Math.min(o.offset ?? 0, rows.length),
      MOST_OUTLINE,
    );
    const own = this.origin;
    const frames = [...look.frames].filter(([, origin]) => origin !== own);
    return {
      ...{ snapshotId: look.id, url: this.url, title: await this.title(), outline: text },
      truncated: nextOffset !== undefined || (o.offset ?? 0) > 0,
      ...(nextOffset === undefined ? {} : { nextOffset }),
      ...(frames.length === 0 ? {} : { frames: frames.map(([ref, origin]) => ({ ref, origin })) }),
      ...(look.challenge === null ? {} : { challenge: look.challenge }),
      ...(look.refusal === null ? {} : { refusal: look.refusal }),
      ...(look.hasUnread ? { note: this.#p.isPublic ? UNREAD : UNREAD_OWN } : {}),
    };
  }

  async #lookNow(): Promise<Look> {
    for (let n = 1; ; n++) {
      const documents = this.#documents;
      const look = await this.#readAll();
      // One that went on while it was read is read again. A page that never rests has no references that hold.
      if (documents === this.#documents) {
        this.#look = look;
        return look;
      }
      if (n === 3) throw new XinuError('tool_failed', 'the page goes on by itself and cannot be read');
      await this.#settle();
    }
  }

  async #readAll(): Promise<Look> {
    const { page } = this;
    const text = await page.ariaSnapshot({ mode: 'ai', timeout: LOOK_MS }).catch((e: unknown) => {
      throw new XinuError('tool_failed', `the page cannot be read: ${firstLine(e)}`);
    });
    this.#before = text;
    const lines = pruned(parseOutline(text));
    const [frames, documents, hasUnread] = await Promise.all([
      this.#framesOf(lines),
      this.#documentsOf(),
      this.#hasClosedPart(),
    ]);
    const money = this.#moneyOf(documents);
    const about = pageFacts(documents, hasUnread);
    const known = new Map<string, Known>();
    const controls = lines.filter(isControl);
    await Promise.all(
      controls.map(async (line, i) => {
        const frame = line.frame === null ? page.mainFrame() : (frames.get(line.frame) ?? null);
        const raw = i < MOST_CONTROLS ? await this.#rawOf(line.ref ?? '') : null;
        known.set(line.ref ?? '', this.#knownOf(line, raw, frame, { money, about }));
      }),
    );
    const guarded = new Set([...frames].filter(([, f]) => isChallengeFrame(f?.url() ?? '')).map(([r]) => r));
    const rows = lines
      .filter((l) => l.frame === null || !guarded.has(l.frame))
      .map((line) => ({ line, text: shown(clean(line, known.get(line.ref ?? ''))) }));
    const challenge = this.#challengeIn(frames, guarded, documents.said);
    return {
      ...{ id: randomUUID(), known, rows, money, page: about, guarded, hasUnread, challenge },
      refusal: challenge === null ? refusalIn(this.#status(), documents.said[0]?.text ?? '') : null,
      frames: new Map([...frames].flatMap(([ref, f]) => (f === null ? [] : [[ref, originOf(f.url())]]))),
    };
  }

  /**
   * Whether a part that somebody sees is closed to every reader of the page, by the page's own wish. Only Chrome itself
   * can say it, so it is asked of the few elements that show something and hold nothing.
   */
  async #hasClosedPart(): Promise<boolean> {
    const { session } = this.#guard;
    if (session === null) return false;
    const look = async (): Promise<boolean> => {
      const expression = `(${String(maybeClosed)})()`;
      const { result } = await session.send('Runtime.evaluate', { expression });
      const { objectId } = result;
      if (objectId === undefined) return false;
      const { result: all } = await session.send('Runtime.getProperties', { objectId, ownProperties: true });
      for (const { value } of all.filter((p) => /^\d+$/.test(p.name))) {
        if (value?.objectId === undefined) continue;
        const { node } = await session.send('DOM.describeNode', { objectId: value.objectId });
        if (node.shadowRoots?.some((r) => r.shadowRootType === 'closed') === true) return true;
      }
      return false;
    };
    return (await this.#soon(look())) === true;
  }

  /**
   * The parts that are closed to every reader and would tell in a picture what no outline does: on a site where the owner
   * is signed in all of them, and elsewhere those with a field for text (S-8). Null when Chrome does not say.
   */
  async #closedParts(): Promise<{ parts: ClosedPart[]; end: () => Promise<unknown> } | null> {
    const { session } = this.#guard;
    if (session === null) return { parts: [], end: () => Promise.resolve() };
    const isWanted = (n: DomNode): boolean => !this.#p.isPublic || hasField(n);
    const of = async (cdp: CDPSession): Promise<ClosedPart[]> => {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
      return closedIn(root)
        .filter(isWanted)
        .map((n) => ({ cdp, id: n.backendNodeId }));
    };
    // A frame of another site has a session of its own; every other one is part of the page's document.
    const frames = this.page.frames().filter((f) => f !== this.page.mainFrame());
    const opened = await Promise.all(frames.map((f) => this.#soon(sessionOf(f))));
    const others = opened.flatMap((s, i) => (s === null || s === 'within' ? [] : [{ s, frame: frames[i] }]));
    const end = (): Promise<unknown> => Promise.all(others.map(({ s }) => s.detach().catch(() => undefined)));
    const [own, ...rest] = await Promise.all(
      [session, ...others.map(({ s }) => s)].map((s) => this.#soon(of(s))),
    );
    // One that does not answer may hold what nobody shall see (T-4). One that has gone is in no picture.
    const isSilent =
      opened.some((s, i) => s === null && frames[i]?.isDetached() === false) ||
      rest.some((p, i) => p === null && others[i]?.frame?.isDetached() === false);
    if (own != null && !isSilent) return { parts: [...own, ...rest.flatMap((p) => p ?? [])], end };
    await end();
    return null;
  }

  /** Which frame stands behind each reference to one. The library says it, not the page. */
  async #framesOf(lines: readonly Line[]): Promise<Map<string, Frame | null>> {
    const refs = lines.flatMap((l) => (l.role === 'iframe' && l.ref !== null ? [l.ref] : []));
    const pairs = refs.map(async (ref): Promise<[string, Frame | null]> => {
      const find = async (): Promise<Frame | null> => {
        const e = await this.page.getByRef(ref).elementHandle({ timeout: TELL_MS });
        const frame = (await e?.contentFrame()) ?? null;
        await e?.dispose();
        return frame;
      };
      return [ref, await this.#soon(find())];
    });
    return new Map(await Promise.all(pairs));
  }
  async #documentsOf(): Promise<{ said: RawMoney[]; unread: number }> {
    const all = await Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(readMoney))));
    const said = all.filter((d) => d !== null);
    return { said, unread: all.length - said.length };
  }
  async #rawOf(ref: string): Promise<RawControl | null> {
    const fn = readControl as unknown as (e: unknown) => RawControl;
    return this.#soon(this.page.getByRef(ref).evaluate(fn, undefined, { timeout: TELL_MS }));
  }
  /** Null when it does not say in time. */
  #soon<T>(work: Promise<T>): Promise<T | null> {
    return withDeadline(this.#p.clock, TELL_MS, work, stale).catch(() => null);
  }

  #knownOf(
    line: Line,
    raw: RawControl | null,
    frame: Frame | null,
    { money, about }: { money: PaymentFacts; about: PageFacts },
  ): Known {
    if (raw === null || frame === null) return { line, raw: null, facts: null, url: null };
    const at = frame.url();
    const origin = originOf(at);
    const href = raw.href === '' ? null : URL.parse(raw.href, at);
    const f = raw.form;
    const facts: ControlFacts = {
      ...{ role: line.role, name: line.name, visibleText: raw.visibleText, tag: raw.tag, origin },
      ...(raw.inputType === '' ? {} : { inputType: raw.inputType }),
      ...(href === null ? {} : { hrefOrigin: href.origin, hrefScheme: href.protocol.slice(0, -1) }),
      ...(origin === this.origin ? {} : { frameOrigin: origin }),
      ...{ submits: raw.submits, opensMenu: raw.opensMenu, isPaging: raw.isPaging, isTab: raw.isTab },
      ...{ isCalendar: raw.isCalendar, opensFileChooser: raw.opensFileChooser, takesText: raw.takesText },
      // On a site where the owner is signed in, a dialog can ask for more than cookies.
      inNotice: raw.inConsent || (raw.inNotice && this.#p.isPublic),
      ...{ isAccount: !this.#p.isPublic, page: about },
      ...(raw.around.length === 0
        ? {}
        : { standsIn: placeOf(raw.around), dialogSays: raw.around.flatMap(bindsIn) }),
      ...(raw.filter === null ? {} : { isOfFilter: bindsIn(raw.filter).length === 0 }),
      ...(raw.askedBy === null ? {} : { isOfSearchField: isPlaceToLook(raw.askedBy) }),
      ...(raw.ask === null ? {} : { asksFor: raw.isSecret ? ('contact' as const) : kindOf(raw.ask) }),
      ...(f === null
        ? {}
        : {
            form: {
              method: f.method === 'get' && f.isReal ? 'get' : f.method === 'dialog' ? 'dialog' : 'post',
              actionOrigin: URL.parse(f.action, at)?.origin ?? 'null',
              ...{ isReal: f.isReal, isSearch: f.isSearch },
              ...{ hasTypedText: f.hasTypedText, submits: f.submits },
              allTypedPlanned:
                f.typed.length > 0 && !f.hasTypedSecret && f.typed.every((x) => this.#p.isPlanned(origin, x)),
              ...{ passwordFields: f.passwordFields, payment: money, asks: asksOf(f.asks) },
              actionPath: URL.parse(f.action, at)?.pathname ?? '',
            },
          }),
    };
    return { line, raw, facts, url: href?.href ?? null };
  }

  #challengeIn(
    frames: ReadonlyMap<string, Frame | null>,
    guarded: ReadonlySet<string>,
    said: readonly RawMoney[],
  ): ChallengeSeen | null {
    const { status, headers } = this.#answer ?? { status: 0, headers: {} };
    const [top] = said;
    const text = top?.text ?? '';
    const isWall = WALL_STATUS.has(status) && isChallenge(headers, `${text}\n${pageMarks(frames)}`, text);
    const [frameRef] = guarded;
    if (frameRef === undefined && !isWall) return null;
    const answers = sum(said.map((d) => d.answers));
    const solved = answers > 0 && sum(said.map((d) => d.solved)) >= answers;
    // A frame inside a page that has a form of its own does not stand in front of it (rule 29).
    const embedded = !isWall && (top?.textFields ?? 0) > 0;
    return {
      ...{ kind: embedded ? 'embedded' : 'wall', solved },
      ...(frameRef === undefined ? {} : { frameRef }),
    };
  }

  #at(snapshotId: string, ref: string): Known {
    const look = this.#look?.id === snapshotId ? this.#look : null;
    const known = look?.known.get(ref);
    // The frame of the check as a whole, and what is in it.
    if (look !== null && (look.guarded.has(ref) || look.guarded.has(known?.line.frame ?? '')))
      throw ofTheCheck();
    if (known === undefined) throw stale();
    return known;
  }
  /** As it was in the snapshot. The class of an act has to be known at once, before anything is asked of the page. */
  judged(snapshotId: string, a: BrowserAct): Judged {
    if (this.#look?.id !== snapshotId) throw stale();
    const k = 'ref' in a && a.ref !== undefined ? this.#at(snapshotId, a.ref) : null;
    return this.#judge(k, a);
  }
  #judge(k: Known | null, a: BrowserAct): Judged {
    const origin = k?.facts?.origin ?? this.origin;
    const { facts = null, line = null, raw = null, url = null } = k ?? {};
    if (a.kind === 'type' && raw !== null && !raw.takesText) throw noField();
    return { ...classify(a, facts, this.#p.siteRule(origin)), ...{ origin, facts, line, raw, url } };
  }

  /** As it is at this moment. One that became something else is no longer what was asked for. */
  async judgedNow(snapshotId: string, a: BrowserAct): Promise<Judged> {
    const then = this.judged(snapshotId, a);
    if (then.line === null || !('ref' in a) || a.ref === undefined) return then;
    const { ref } = a;
    const locator = this.page.getByRef(ref);
    if ((await this.#soon(locator.count())) !== 1) throw stale();
    const [raw, frames, documents] = await Promise.all([
      this.#rawOf(ref),
      this.#framesOf(
        then.line.frame === null ? [] : [{ ...then.line, role: 'iframe', ref: then.line.frame }],
      ),
      this.#documentsOf(),
    ]);
    if (raw === null || this.#look?.id !== snapshotId) throw stale();
    if (then.raw !== null && identityOf(raw) !== identityOf(then.raw)) throw stale();
    const frame = then.line.frame === null ? this.page.mainFrame() : (frames.get(then.line.frame) ?? null);
    const money = this.#moneyOf(documents);
    const about = pageFacts(documents, this.#look.hasUnread);
    const known = this.#knownOf(then.line, raw, frame, { money, about });
    this.#look.known.set(ref, known);
    const now = this.#judge(known, a);
    if (isStricter(now.class, then.class)) throw stale();
    return now;
  }

  /**
   * Does it. Whoever calls has judged it, and has what is asked for in hand. `again` looks once more when the pointer is
   * there and before anything is pressed. An error with `applied: false` proves that the page was given nothing; after
   * any other one it may have taken it. `to`: the origins that what stands in the form may go to, and no other.
   */
  async act(
    snapshotId: string,
    a: BrowserAct,
    files: readonly string[] = [],
    again: () => Promise<unknown> = () => Promise.resolve(),
    to?: readonly string[],
  ): Promise<{
    outcome: Outcome;
    dialog?: { type: string; message: string; answered: 'dismissed' };
    sent?: Sent;
  }> {
    if (this.#look?.id !== snapshotId) throw stale();
    const look = this.#look;
    if ('ref' in a && a.ref !== undefined) this.#at(snapshotId, a.ref);
    const target = 'ref' in a && a.ref !== undefined ? this.page.getByRef(a.ref) : null;
    const [documents, before] = [this.#documents, this.#before];
    this.#dialog = null;
    this.#guard.take();
    if (SENDS.has(a.kind)) [this.#sent, this.#form, this.#strayed] = [[], null, null];
    const end = this.#p.clock.elapsed() + ACT_MS;
    // Zero would be no limit at all for the library.
    const left = (): number => Math.max(1, end - this.#p.clock.elapsed());
    try {
      await this.#reach(a, target, look, left);
      if (to !== undefined) await this.#guard.hold((r) => this.#strays(r, to));
    } catch (e) {
      throw notGiven(e, this.page.isClosed());
    }
    const isSigned = a.kind === 'click' && to !== undefined;
    const go = async (): Promise<void> => {
      try {
        if (CHANGES.has(a.kind)) await again();
        if (left() < LEAST_MS) throw new XinuError('tool_failed', NOT_USABLE);
      } catch (e) {
        throw notGiven(e, this.page.isClosed());
      }
      if (SENDS.has(a.kind))
        this.#form = 'ref' in a && a.ref !== undefined ? this.#sendingOf(look, a.ref) : null;
      this.#isPressing = SENDS.has(a.kind);
      if (to !== undefined)
        this.#keeps = unique([
          ...this.#keeps,
          ...(this.#form?.values ?? []),
          ...(a.kind === 'type' ? [flat(a.text)] : []),
        ]);
      if (!isSigned || target === null) return this.#do(a, target, look, files, left);
      // A page that covers the control when it is about to be pressed must not have that long to become another one.
      // What the press leads to is waited for below.
      await target.click({ timeout: Math.min(left(), AT_ONCE_MS), noWaitAfter: true }).catch((e: unknown) => {
        if (!isPressed(e)) throw e;
      });
    };
    try {
      for (;;) {
        try {
          await go();
          break;
        } catch (e) {
          if (!isSigned || !isLate(e)) throw e;
          this.#isPressing = false;
          if (left() < LEAST_MS + AT_ONCE_MS) throw notGiven(e, this.page.isClosed());
        }
      }
    } catch (e) {
      this.#isPressing = false;
      if (e instanceof XinuError || e instanceof EffectNotApplied) throw e;
      if (this.page.isClosed()) throw new XinuError('tool_failed', 'the page is gone');
      throw actFailure(firstLine(e));
    }
    const changed = await this.#answered(documents, before, left).finally(() => (this.#isPressing = false));
    const { refused } = this.#guard.take();
    if (refused !== null) throw blocked(refused);
    if (a.kind !== 'scroll' && a.kind !== 'hover' && this.#look === look) await this.#again(look);
    // It is set by the page while the act runs, which the compiler does not see.
    const dialog = this.#dialog as { type: string; message: string } | null;
    // The cursor in a field, or a page that has moved, is all that was asked for.
    const moves =
      a.kind === 'scroll' ||
      a.kind === 'hover' ||
      (a.kind === 'click' && FIELDS.has(look.known.get(a.ref)?.line.role ?? ''));
    return {
      // A question that was answered with "no" for them has done nothing.
      outcome: changed === 'no_change' && (moves || dialog?.type === 'alert') ? 'done' : changed,
      ...(dialog === null ? {} : { dialog: { ...dialog, answered: 'dismissed' as const } }),
      ...(SENDS.has(a.kind) ? { sent: this.#answers } : {}),
    };
  }

  #sendingOf(look: Look, ref: string): Sending | null {
    const known = look.known.get(ref);
    const form = known?.raw?.form;
    if (form == null) return null;
    const at = (known === undefined ? null : this.#frameAt(known))?.url() ?? this.url;
    const said = form.fields.flatMap((f) =>
      f.value === null || f.isFilled === false ? [] : [flat(f.value)],
    );
    return {
      ...{ isReal: form.isReal, method: form.method, action: URL.parse(form.action, at)?.href ?? '' },
      values: unique(said.filter((v) => v.length >= 3)),
    };
  }
  /** Why this may not leave while a form is sent: its values go to nobody who is not on the sheet. */
  #strays(r: Going, to: readonly string[]): string | null {
    const url = URL.parse(r.url);
    if (url === null || !/^https?:$/.test(url.protocol) || to.includes(url.origin)) return null;
    const isAsking = ['GET', 'HEAD', 'OPTIONS'].includes(r.method);
    const isOfSite = to.some((o) => isOneSite(siteOf(r.url), siteOf(o)));
    if (!r.isDocument && isOfSite) return null;
    const holds = this.#keeps.some((v) => v.length >= 4 && isIn(v, r.url, r.body));
    const isUnread = r.hasBody && r.body === undefined;
    if (!holds && !isUnread && (isAsking || !r.isDocument)) return null;
    this.#strayed ??= url.host.slice(0, 200);
    return 'it is not on the sheet that was signed';
  }

  #checks(): Frame[] {
    return this.page.frames().filter((f) => isChallengeFrame(f.url()));
  }
  async #isInCheck(): Promise<boolean> {
    const all = await Promise.all(this.#checks().map((f) => this.#soon(f.evaluate('document.hasFocus()'))));
    return all.includes(true);
  }
  /** Whether an arrow would change a choice now. A part of the page that does not say so counts as one. */
  async #isOnChoice(): Promise<boolean> {
    const [top, ...inside] = await Promise.all(
      this.page.frames().map((f) => this.#soon(f.evaluate(readFocus))),
    );
    return top === 'frame' ? inside.some((s) => s === null || s === 'choice') : top !== 'other';
  }
  /**
   * Until the element can take what comes to it. Nothing is pressed or typed here, so what ends here was not given to
   * the page. The library's own trial press is not used: its events can be heard by a page that listens early enough.
   */
  async #reach(a: BrowserAct, target: Locator | null, look: Look, left: () => number): Promise<void> {
    if (a.kind === 'key' && target === null) {
      // Nobody can say where the next field is, and it could be the one of the check.
      if ((a.key === 'Tab' && this.#checks().length > 0) || (await this.#isInCheck())) throw ofTheCheck();
      if (!this.#p.isPublic && isAdjustingKey(a) && (await this.#isOnChoice())) throw onChoice();
      return;
    }
    if (a.kind === 'scroll' && target === null) return;
    if (target === null) throw stale();
    const raw = 'ref' in a && a.ref !== undefined ? (look.known.get(a.ref)?.raw ?? null) : null;
    if (a.kind === 'type' && raw?.takesText !== true) throw noField();
    const points = a.kind === 'click' || (a.kind === 'upload' && raw?.inputType !== 'file');
    if (points || a.kind === 'hover' || a.kind === 'scroll')
      await target.hover({ timeout: left(), trial: true });
    else await target.waitFor({ state: a.kind === 'upload' ? 'attached' : 'visible', timeout: left() });
    if (a.kind === 'hover' || a.kind === 'scroll') return;
    if (!(await target.isEnabled({ timeout: left() }))) throw new XinuError('tool_failed', NOT_USABLE);
    if (a.kind === 'select' && raw?.tag !== 'select')
      throw new XinuError('invalid_argument', 'this is no list of the page: click it, then click a choice');
    if (a.kind === 'type') {
      if (raw?.isSecret === true)
        throw new XinuError(
          'policy_blocked',
          'this field is for a secret, which the owner types: use sign_in for a login, and else ask them for it',
        );
      const isField = raw?.tag === 'input' || raw?.tag === 'textarea';
      if (isField && !(await target.isEditable({ timeout: left() })))
        throw new XinuError('tool_failed', NOT_USABLE);
    }
    // The pointer arrives for real, so that whatever the page makes of that is there before the last look.
    if (points) await target.hover({ timeout: left() });
  }

  async #do(
    a: BrowserAct,
    target: Locator | null,
    look: Look,
    files: readonly string[],
    left: () => number,
  ): Promise<void> {
    const { keyboard, mouse } = this.page;
    if (a.kind === 'scroll') {
      const down = a.direction === 'down' ? 1 : -1;
      // The mouse could be above the check, which would take the movement for that of a person.
      if (target === null && this.#checks().length > 0)
        return void (await this.page.evaluate(`scrollBy(0, innerHeight * ${0.85 * (a.pages ?? 1) * down})`));
      if (target !== null) await target.hover({ timeout: left() });
      else await mouse.move(400, 400);
      const height = Number(await this.page.evaluate('innerHeight'));
      const by = Math.round(height * 0.85) * (a.pages ?? 1);
      return mouse.wheel(0, by * down);
    }
    if (a.kind === 'key') {
      return target === null ? keyboard.press(a.key) : target.press(a.key, { timeout: left() });
    }
    if (target === null) throw stale();
    const raw = look.known.get(a.ref)?.raw ?? null;
    switch (a.kind) {
      case 'click':
        return target.click({ timeout: left() });
      case 'hover':
        return target.hover({ timeout: left() });
      case 'select':
        return void (await target.selectOption(a.values, { timeout: left() }));
      case 'type':
        return this.#type(a.text, a.replace === true, target, raw, left);
      case 'upload': {
        if (raw?.inputType === 'file') return target.setInputFiles([...files], { timeout: left() });
        const [chooser] = await Promise.all([
          this.page.waitForEvent('filechooser', { timeout: left() }),
          target.click({ timeout: left() }),
        ]);
        return chooser.setFiles([...files], { timeout: left() });
      }
    }
  }

  async #type(
    text: string,
    replaces: boolean,
    target: Locator,
    raw: RawControl | null,
    left: () => number,
  ): Promise<void> {
    const whole = ['date', 'time', 'month', 'week', 'datetime-local', 'color', 'range', 'number'];
    if (whole.includes(raw?.inputType ?? '')) return target.fill(text, { timeout: left() });
    if (replaces) await target.fill('', { timeout: left() });
    else await target.press('End', { timeout: left() });
    // Key by key, as a field with suggestions wants it. A new line typed so would be the Enter key, which sends.
    if (text.length <= TYPED_LIKE_A_PERSON && !/[\r\n]/.test(text))
      return target.pressSequentially(text, { timeout: left() });
    await target.focus({ timeout: left() });
    return this.page.keyboard.insertText(text);
  }

  /**
   * How the page stands when the site has answered what the press sent. A page often says "Sending…" at once, which is no
   * answer. What is still open when the time of the act is over ends `unverified`.
   */
  async #answered(documents: number, before: string, left: () => number): Promise<Outcome> {
    for (;;) {
      const outcome = await this.#afterwards(documents, before);
      if (this.#answers.is !== 'waiting') return outcome;
      while (this.#answers.is === 'waiting') {
        if (left() <= ANSWER_MS || this.page.isClosed()) return 'unverified';
        await this.pause(ANSWER_MS);
      }
    }
  }
  async #afterwards(documents: number, before: string): Promise<Outcome> {
    let isSilent = false;
    const changed = async (): Promise<boolean> => {
      const now = await this.#soon(this.page.ariaSnapshot({ mode: 'ai', timeout: TELL_MS }));
      isSilent = now === null;
      if (now === null || withoutFocus(now) === withoutFocus(before)) return false;
      this.#before = now;
      return true;
    };
    for (const wait of [120, 400, 800]) {
      await this.pause(wait);
      if (this.#documents !== documents) {
        await this.page.waitForLoadState('domcontentloaded', { timeout: OPEN_MS }).catch(() => undefined);
        await this.#settle();
        return 'navigated';
      }
      if (await changed()) {
        // A press can change the page first and leave it a moment later.
        await this.pause(200);
        if (this.#documents === documents) return 'done';
      }
    }
    if (this.#documents !== documents) return 'navigated';
    // A page that is busy with what it was given has not said that nothing came of it.
    return isSilent ? 'unverified' : 'no_change';
  }
  /** What the controls are after an act, for the next one that is judged by the same snapshot. */
  async #again(look: Look): Promise<void> {
    await Promise.all(
      [...look.known].map(async ([ref, k]) => {
        // On a very long page only the first ones were read, and the others are read when they are used.
        if (k.raw === null) return;
        const raw = await this.#rawOf(ref);
        const form = k.facts?.form;
        if (raw === null) return void look.known.delete(ref);
        // The frame of a line does not change within one snapshot, so its origin is taken over.
        const next = this.#knownOf(k.line, raw, this.#frameAt(k), {
          ...{ money: form?.payment ?? look.money, about: k.facts?.page ?? look.page },
        });
        look.known.set(ref, next);
      }),
    );
  }
  #frameAt(k: Known): Frame | null {
    const origin = k.facts?.origin;
    if (k.line.frame === null) return this.page.mainFrame();
    return this.page.frames().find((f) => originOf(f.url()) === origin) ?? null;
  }

  pause(ms: number): Promise<void> {
    return new Promise((resolve) => void this.#p.clock.setTimer(ms, resolve));
  }

  /** What a person would see, after two frames have been painted (H6). */
  async picture(at?: { snapshotId: string; ref: string }): Promise<Uint8Array> {
    const target = at === undefined ? null : this.page.getByRef(at.ref);
    if (at !== undefined) this.#at(at.snapshotId, at.ref);
    const o = { type: 'png' as const, scale: 'css' as const, timeout: ACT_MS };
    if (target === null) return this.#covered(() => this.page.screenshot(o));
    await target.scrollIntoViewIfNeeded({ timeout: ACT_MS }).catch(() => undefined);
    return this.#covered(async () => {
      const box = await target.boundingBox({ timeout: TELL_MS }).catch(() => null);
      if (box === null || box.width < 1 || box.height < 1) throw stale();
      const [width, height] = [Math.min(box.width, MOST_PIXELS), Math.min(box.height, MOST_PIXELS)];
      return this.page.screenshot({ ...o, fullPage: false, clip: { ...box, width, height } });
    });
  }
  /**
   * What every field for a secret holds is not to be seen while `take` makes a picture of the page: the same fields that
   * the outline keeps back. A part of the page that does not answer could hold one, and then there is no picture.
   */
  async #covered<T>(take: () => Promise<T>): Promise<T> {
    const frames = this.page.frames();
    const found = await Promise.all(frames.map((f) => this.#soon(secretsIn(f))));
    if (found.some((x, i) => x === null && frames[i]?.isDetached() === false)) throw noPicture();
    const closed = await this.#closedParts();
    if (closed === null) throw noPicture();
    const secrets = found.flatMap((x) => x ?? []);
    // Each one that is covered says at once how it is shown again, so that nothing stays covered when another one fails
    // (T-4). The owner looks at the same page.
    const again: (() => Promise<unknown>)[] = [];
    try {
      const covered = await Promise.allSettled([
        ...secrets.map(async (e) => {
          const before = await e.evaluate(cover);
          again.push(() => e.evaluate(uncover, before).catch(() => undefined));
        }),
        ...closed.parts.map(async (c) => {
          const show = await hidden(c);
          again.push(show);
        }),
      ]);
      if (covered.some((c) => c.status === 'rejected')) throw noPicture();
      await this.#soon(this.page.evaluate(TWO_FRAMES));
      return await take();
    } finally {
      await this.#soon(Promise.all(again.map((show) => show())));
      await this.#soon(Promise.all([closed.end(), ...secrets.map((e) => e.dispose())]));
    }
  }

  /** The elements of the last snapshot with this role and name, by code. */
  locate(by: { role: string; name: string; within?: string }): { snapshotId: string; ref: string }[] {
    const look = this.#look;
    if (look === null) throw stale();
    const plain = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    const from = by.within === undefined ? 0 : look.rows.findIndex((r) => r.line.ref === by.within);
    if (from === -1) throw stale();
    const depth = by.within === undefined ? -1 : (look.rows[from]?.line.depth ?? 0);
    const after = by.within === undefined ? look.rows : look.rows.slice(from + 1);
    const end = after.findIndex((r) => r.line.depth <= depth);
    return after
      .slice(0, end === -1 ? undefined : end)
      .filter(({ line: l }) => l.ref !== null && l.role === by.role && plain(l.name) === plain(by.name))
      .map(({ line }) => ({ snapshotId: look.id, ref: line.ref ?? '' }));
  }
  async text(at: { snapshotId: string; ref: string }): Promise<string> {
    const look = this.#look;
    const row = look?.id === at.snapshotId ? look.rows.find((r) => r.line.ref === at.ref) : undefined;
    if (look === null || row === undefined) throw stale();
    const known = look.known.get(at.ref);
    if (known?.raw?.isSecret === true) return known.raw.isFilled ? 'filled' : 'empty';
    if (known?.raw != null && FIELDS.has(row.line.role)) return known.raw.value.slice(0, 2000);
    const text = await this.#soon(this.page.getByRef(at.ref).innerText({ timeout: TELL_MS }));
    if (text === null) throw stale();
    return text.replace(/\s+/g, ' ').trim().slice(0, 2000);
  }

  /** The text of the one element that the owner has pointed at. Null: it is not there, or there are several. */
  async one(selector: string): Promise<string | null> {
    const at = this.page.locator(selector);
    if ((await this.#soon(at.count())) !== 1) return null;
    const text = await this.#soon(at.innerText({ timeout: TELL_MS }));
    return text === null ? null : text.replace(/\s+/g, ' ').trim().slice(0, 500);
  }
  /** A field for a password that somebody can see, in whatever frame: a page to sign in at. */
  async asksForPassword(): Promise<boolean> {
    const seen = await Promise.all(
      this.page.frames().map((f) => this.#soon(f.locator('input[type=password]:visible').count())),
    );
    return seen.some((n) => (n ?? 0) > 0);
  }

  /**
   * Whether the page wants somebody to sign in. `form`: a field for a password or a code, or a form with a name whose
   * button says so. `link`: it only leads there, as a page does that nobody is signed in at.
   */
  async asksToSignIn(): Promise<'form' | 'link' | null> {
    const seen = await Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(readSignIn))));
    return seen.includes('form') ? 'form' : seen.includes('link') ? 'link' : null;
  }

  /** A password stands in the page now, whoever put it there. */
  holdsPassword(): Promise<boolean> {
    return this.#anywhere(
      `[...document.querySelectorAll('input[type=password]')].some((e) => e.value !== '')`,
    );
  }
  /** Something stands in a field that the page did not put there. */
  hasTyped(): Promise<boolean> {
    return this.#anywhere(
      `[...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea')].some((e) => e.value !== '' && e.value !== e.defaultValue)`,
    );
  }
  async #anywhere(expression: string): Promise<boolean> {
    const all = await Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(expression))));
    return all.includes(true);
  }

  /**
   * Whether what a person does here falls into the check whether they are one: at this place of the window, or, for the
   * keyboard, where the focus is. A wall is a check as a whole.
   */
  async isOfCheck(at: { x: number; y: number } | null): Promise<boolean> {
    if (this.#checks().length === 0) return this.challenge?.kind === 'wall';
    if (at === null) return this.#isInCheck();
    const boxes = await Promise.all(this.#checks().map((f) => this.#soon(boxOf(f))));
    return boxes.some(
      (b) => b != null && at.x >= b.x && at.x < b.x + b.width && at.y >= b.y && at.y < b.y + b.height,
    );
  }
  /** The control at this place of the window, or the one that has the focus, by role and label and never by its value. */
  async targetAt(
    at: { x: number; y: number } | null,
  ): Promise<{ origin: string; path: string; role: string; label: string; secret: boolean } | null> {
    const [frame, inside] = await this.#frameUnder(at);
    const url = URL.parse(frame.url());
    const handle = await this.#soon(frame.evaluateHandle(controlAt, inside));
    const el = (handle?.asElement() ?? null) as ElementHandle | null;
    if (el === null || url === null) return null;
    // Whatever it is that is read here is an element, which the compiler cannot see without the types of a page.
    const [control, field] = [readControl, readField] as unknown as ((e: unknown) => unknown)[];
    const [raw, asked] = await Promise.all([control, field].map((fn) => this.#soon(el.evaluate(fn ?? noop))));
    await el.dispose().catch(() => undefined);
    if (raw == null || asked == null) return null;
    const { label } = asked as RawField;
    const { tag, inputType, ownLabel, visibleText, isSecret } = raw as RawControl;
    const isField = ['input', 'select', 'textarea'].includes(tag) && !BUTTONS.has(inputType);
    const name = isField ? label : ownLabel || visibleText;
    const role =
      ROLES[tag] ?? (BUTTONS.has(inputType) ? 'button' : isField ? (ROLES[inputType] ?? 'textbox') : '');
    return { origin: url.origin, path: url.pathname, role, label: name.slice(0, 200), secret: isSecret };
  }
  /** The innermost frame at this place, and the place inside it. */
  async #frameUnder(at: { x: number; y: number } | null): Promise<[Frame, { x: number; y: number } | null]> {
    const inner = this.page.frames().filter((f) => f.parentFrame() !== null);
    for (const f of inner.toReversed()) {
      if (at === null) {
        if ((await this.#soon(f.evaluate('document.hasFocus()'))) === true) return [f, null];
        continue;
      }
      const b = await this.#soon(boxOf(f));
      if (b != null && at.x >= b.x && at.x < b.x + b.width && at.y >= b.y && at.y < b.y + b.height)
        return [f, { x: at.x - b.x, y: at.y - b.y }];
    }
    return [this.page.mainFrame(), at];
  }

  /** Every field that a person can fill in on this page, and every control that could send it (L46). */
  async form(): Promise<FormFacts> {
    return this.#formOf(await this.#lookNow());
  }
  /** The same page read once more under the references of before, and every field of its documents beside them. */
  async formNow(snapshotId: string): Promise<FormFacts> {
    const look = this.#look;
    if (look?.id !== snapshotId) throw stale();
    const documents = await this.#documentsOf();
    const money = this.#moneyOf(documents);
    const about = pageFacts(documents, look.hasUnread);
    const frames = await this.#framesOf(
      [...look.frames.keys()].map((ref) => ({ role: 'iframe', ref }) as Line),
    );
    await Promise.all(
      [...look.known].map(async ([ref, k]) => {
        const { frame } = k.line;
        const at = frame === null ? this.page.mainFrame() : (frames.get(frame) ?? null);
        const now = this.#knownOf(k.line, await this.#rawOf(ref), at, { money, about });
        // Another thing under the same reference is another page.
        if (k.raw !== null && now.raw !== null && identityOf(k.raw) !== identityOf(now.raw)) throw stale();
        look.known.set(ref, now);
      }),
    );
    if (this.#look !== look) throw stale();
    look.money = money;
    return this.#formOf(look, documents);
  }
  #moneyOf({ said, unread }: { said: RawMoney[]; unread: number }): PaymentFacts {
    return paymentFacts({
      ...{ texts: said.map((d) => d.text), fields: sum(said.map((d) => d.fields)), unreadable: unread },
      frames: this.page.frames().filter((f) => isPaymentFrame(f.url())).length,
    });
  }
  async #formOf(look: Look, read?: { said: RawMoney[] }): Promise<FormFacts> {
    const { said } = read ?? (await this.#documentsOf());
    const fn = readField as unknown as (e: unknown, keeps: boolean) => RawField;
    let unread = look.hasUnread && look.challenge === null ? 1 : 0;
    const [fields, around, carried] = await Promise.all([
      Promise.all(
        [...look.known].map(async ([ref, k]): Promise<FormField[]> => {
          const { raw, facts, line } = k;
          if (look.guarded.has(line.frame ?? '')) return [];
          // A choice belongs to its list, which says all of them.
          if (line.role === 'option') return [];
          const isField = FIELDS.has(line.role) || TICKED.has(line.role);
          if (raw === null || facts === null) {
            if (isField) unread += 1;
            return [];
          }
          if (!['input', 'select', 'textarea'].includes(raw.tag) && !isField) return [];
          if (['submit', 'button', 'image', 'reset', 'hidden'].includes(raw.inputType)) return [];
          const f = await this.#soon(
            this.page.getByRef(ref).evaluate(fn, !raw.isSecret, { timeout: TELL_MS }),
          );
          if (f === null) unread += 1;
          return f === null ? [] : [fieldOf(ref, facts.origin, f, raw)];
        }),
      ),
      Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(readAround)).then((x) => ({ f, x })))),
      Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(readCarried)).then((x) => ({ f, x })))),
    ]);
    unread += carried.filter(
      ({ f, x }) => x === null && !f.isDetached() && !isChallengeFrame(f.url()),
    ).length;
    const beside = besideFields(
      carried.flatMap(({ f, x }) =>
        isChallengeFrame(f.url())
          ? []
          : (x ?? []).map((c) => ({ ...c, key: `${originOf(f.url())}/${c.key}` })),
      ),
      fields.flat().filter((f) => f.visible),
    );
    const with_ = around.filter(({ f, x }) => x?.hasFields === true && !isChallengeFrame(f.url()));
    const step = around.map(({ x }) => x?.step ?? '').find((s) => s !== '');
    const steps = unique(around.flatMap(({ x }) => x?.steps ?? [])).filter(
      (u) => originOf(u) === this.origin,
    );
    const signIn = await this.asksToSignIn();
    const known = [...look.known].filter(([, k]) => !look.guarded.has(k.line.frame ?? ''));
    const forms = known.flatMap(([, k]) => k.facts?.form ?? []);
    const texts = said.map((d) => d.text);
    return {
      ...{ snapshotId: look.id, url: this.url, origin: this.origin, fields: fields.flat() },
      sendsTo: unique(forms.map((f) => f.actionOrigin)).toSorted(),
      sendsAt: unique(
        known.flatMap(([, k]) => {
          const form = k.raw?.form;
          if (form?.isReal !== true || k.facts?.submits !== true) return [];
          return [
            `${form.method.toUpperCase()} ${URL.parse(form.action, this.#frameAt(k)?.url())?.href ?? ''}`,
          ];
        }),
      ),
      ...{ ...beside, unread },
      ...(step === undefined ? {} : { stepText: step }),
      ...(steps.length === 0 ? {} : { steps: steps.slice(0, MOST_STEPS) }),
      ...(look.challenge === null ? {} : { challenge: look.challenge }),
      ...(signIn === null ? {} : { signIn }),
      count: sum(with_.map(({ x }) => x?.count ?? 0)),
      text: said
        .map((d) => d.text)
        .join('\n')
        .slice(0, MOST_TEXT),
      documents: unique(with_.map(({ f }) => originOf(f.url()))),
      scripts: unique(with_.flatMap(({ x }) => x?.scripts ?? [])),
      controls: known.flatMap(([ref, k]) =>
        k.facts === null || FIELDS.has(k.line.role) || k.line.role === 'link'
          ? []
          : [{ ref, name: k.line.name, class: this.#classOf(ref, k), submits: k.facts.submits === true }],
      ),
      payment: look.money,
      money: moneyLines(texts),
      ...{ said: this.#saidBy(said), ...this.#answerToForm },
    };
  }
  /** What each document says, by whose it is. Without the frames there is only one. */
  #saidBy(said: readonly RawMoney[]): { origin: string; text: string }[] {
    return said.map((d) => ({ origin: d.origin, text: d.text.slice(0, MOST_TEXT) }));
  }
  #classOf(ref: string, k: Known): ControlClass {
    return this.#judge(k, { kind: 'click', ref }).class;
  }

  /** The whole page as it stands, for the owner's records. */
  async print(): Promise<{ bytes: Uint8Array; mediaType: string }> {
    return this.#covered(() => this.#print());
  }
  async #print(): Promise<{ bytes: Uint8Array; mediaType: string }> {
    const { session } = this.#guard;
    const pdf = await withDeadline(
      this.#p.clock,
      ACT_MS,
      session?.send('Page.printToPDF', { printBackground: true }) ?? Promise.reject(stale()),
      stale,
    ).catch(() => null);
    if (pdf !== null) return { bytes: Buffer.from(pdf.data, 'base64'), mediaType: 'application/pdf' };
    const bytes = await this.page.screenshot({ type: 'png', scale: 'css', fullPage: true, timeout: ACT_MS });
    return { bytes, mediaType: 'image/png' };
  }

  /** What code knows of every control of the last snapshot, for a caller that fills a form. */
  controls(): { ref: string; known: Known; class: ControlClass }[] {
    return [...(this.#look?.known ?? [])].map(([ref, known]) => ({
      ...{ ref, known },
      class: this.#classOf(ref, known),
    }));
  }
  get payment(): PaymentFacts | null {
    return this.#look?.money ?? null;
  }
  get blockedFrames(): ReadonlySet<string> {
    return this.#look?.guarded ?? new Set();
  }
  get guard(): Guard {
    return this.#guard;
  }
}

function asksOf(asks: readonly RawAsk[]): FormAsks {
  const found: FormAsks = { contact: 0, mail: 0, long: 0, file: 0, code: 0, plain: 0 };
  for (const a of asks) found[kindOf(a)] += 1;
  return found;
}
function pageFacts(
  { said, unread }: { said: readonly RawMoney[]; unread: number },
  isClosed: boolean,
): PageFacts {
  const asks = said
    .flatMap((d) => d.asks)
    .map((a) => ({ kind: kindOf(a), isTyped: a.isTyped, isFilled: a.isFilled }));
  const text = said.map((d) => d.text).join('\n');
  return {
    contact: asks.filter((a) => a.kind === 'contact').length,
    drafts: asks.filter((a) => a.kind === 'long' && a.isTyped).length,
    payment: sum(said.map((d) => d.fields + d.frames.filter(isPaymentFrame).length)),
    mail: asks.filter((a) => a.kind === 'mail' && a.isFilled).length,
    ...{ commits: commitsIn(text), sums: sumsIn(text), stakes: stakesIn(text) },
    hasUnread: isClosed || unread > 0 || said.some((d) => d.hasMoreAsks),
  };
}
const unique = (all: readonly string[]): string[] => [...new Set(all)];

/** What would go out beside the fields that somebody can look at and answer. */
function besideFields(
  carried: readonly RawCarried[],
  fields: readonly FormField[],
): Pick<FormFacts, 'along' | 'loose'> {
  const known = new Map<string, number>();
  for (const f of fields) known.set(f.key, (known.get(f.key) ?? 0) + 1);
  const rest = carried.filter((c) => {
    const left = known.get(c.key) ?? 0;
    known.set(c.key, left - 1);
    return left < 1;
  });
  return {
    along: rest.filter((c) => c.isKept).map((c) => ({ name: c.name, digest: sha256Hex(c.value) })),
    loose: unique(rest.filter((c) => !c.isKept && (c.isFilled || c.required)).map((c) => c.name)),
  };
}
const flat = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
/** All that is said in a body, whichever of the usual ways it is written in. */
function wordsIn(url: string, body: string | undefined): string {
  const said: string[] = [];
  const query = URL.parse(url)?.searchParams;
  if (query !== undefined) said.push(...query.values());
  if (body !== undefined) {
    said.push(body, ...new URLSearchParams(body).values());
    try {
      JSON.parse(body, (_, v: unknown) => {
        if (typeof v === 'string' || typeof v === 'number') said.push(String(v));
        return v;
      });
    } catch {
      // It is written in another way.
    }
  }
  return flat(said.join('\n'));
}
const isIn = (value: string, url: string, body: string | undefined): boolean =>
  wordsIn(url, body).includes(value);
/** Whether this request took the form along. */
function isOfForm(q: Request, form: Sending): boolean {
  const body = q.postData() ?? undefined;
  const said = wordsIn(q.url(), body);
  const there = form.values.filter((v) => said.includes(v)).length;
  if (form.values.length > 0 && there * 2 > form.values.length) return true;
  // A body with a file in it is not always told. That it goes to the address of the form as the form does is as good.
  return (
    form.isReal &&
    q.isNavigationRequest() &&
    q.method() === 'POST' &&
    form.method === 'post' &&
    q.url() === form.action
  );
}
const isLate = (e: unknown): boolean =>
  e instanceof Error && !(e instanceof XinuError) && e.message.includes('Timeout');
/** The time was over when the button of the mouse had gone down already. Before that the page was given nothing. */
const isPressed = (e: unknown): boolean =>
  isLate(e) && e instanceof Error && e.message.includes('performing click action');
function fieldOf(ref: string, frameOrigin: string, f: RawField, raw: RawControl): FormField {
  const value = raw.isSecret
    ? ''
    : ['checkbox', 'radio'].includes(f.inputType)
      ? String(raw.isChecked)
      : f.value;
  return {
    ...{ ref, key: `${frameOrigin}/${f.key}`, frameOrigin, label: f.label, tag: f.tag },
    ...{ required: f.required, visible: f.visible, value },
    ...(f.help === '' ? {} : { help: f.help }),
    ...(f.inputType === '' ? {} : { inputType: f.inputType }),
    ...(f.token === '' ? {} : { token: f.token }),
    ...(f.options === null ? {} : { options: f.options }),
    ...(f.maxLength < 0 ? {} : { maxLength: f.maxLength }),
    ...(f.pattern === '' ? {} : { pattern: f.pattern }),
    ...(f.accept === '' ? {} : { accept: f.accept.split(',').map((a) => a.trim()) }),
    ...(f.group === '' ? {} : { group: `${frameOrigin}/${f.group}`, legend: f.legend }),
    ...(f.choice === '' ? {} : { choice: f.choice }),
    ...(f.isCut ? { isCut: true as const } : {}),
    ...(f.takesSeveral ? { takesSeveral: true as const } : {}),
    ...(f.invalid === '' ? {} : { invalid: f.invalid }),
    ...(f.error === '' ? {} : { error: f.error }),
    ...(f.link === '' ? {} : { link: f.link }),
    ...(f.isOff ? { isOff: true as const } : {}),
  };
}

/** A person ticks these, whoever has drawn them. */
const TICKED: ReadonlySet<string> = new Set(['checkbox', 'radio', 'switch']);
const BUTTONS = new Set(['submit', 'button', 'image', 'reset']);
const ROLES: Partial<Record<string, string>> = {
  ...{ a: 'link', button: 'button', select: 'combobox', summary: 'button', textarea: 'textbox' },
  ...{ checkbox: 'checkbox', radio: 'radio', search: 'searchbox', number: 'spinbutton', range: 'slider' },
};
const noop = (): null => null;
/** These give something to the page, so they are looked at once more right before. */
const CHANGES: ReadonlySet<BrowserAct['kind']> = new Set<BrowserAct['kind']>([
  'click',
  'key',
  'select',
  'type',
  'upload',
]);
const UNREAD = 'a part of this page cannot be read; a screenshot shows it, unless it holds a field';
const UNREAD_OWN =
  'a part of this page cannot be read, and pictures leave it out: ask the owner to look at it in the live view';

interface ClosedPart {
  cdp: CDPSession;
  id: number;
}
/** What is read of `DOM.Node`. */
interface DomNode {
  nodeName: string;
  backendNodeId: number;
  shadowRootType?: string;
  shadowRoots?: DomNode[];
  children?: DomNode[];
  contentDocument?: DomNode;
}
const below = (n: DomNode): DomNode[] => [
  ...(n.shadowRoots ?? []),
  ...(n.children ?? []),
  ...(n.contentDocument === undefined ? [] : [n.contentDocument]),
];
/** The outermost elements whose inside is closed. */
const closedIn = (n: DomNode): DomNode[] =>
  n.shadowRoots?.some((r) => r.shadowRootType === 'closed') === true ? [n] : below(n).flatMap(closedIn);
const hasField = (n: DomNode): boolean =>
  ['INPUT', 'TEXTAREA', 'SELECT'].includes(n.nodeName.toUpperCase()) || below(n).some(hasField);
/** The session of a frame of another site. Any other one is `within` that of the page, and the library says so. */
const sessionOf = (f: Frame): Promise<CDPSession | 'within'> =>
  f
    .page()
    .context()
    .newCDPSession(f)
    .catch((e: unknown) => {
      if (e instanceof Error && e.message.includes('does not have a separate CDP session')) return 'within';
      throw e;
    });
/** Leaves it out, and gives what shows it again. */
async function hidden({ cdp, id }: ClosedPart): Promise<() => Promise<void>> {
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: id });
  const { objectId = '' } = object;
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    ...{ objectId, functionDeclaration: String(coverWhole), returnByValue: true },
  });
  return async () => {
    await cdp
      .send('Runtime.callFunctionOn', {
        ...{ objectId, functionDeclaration: 'function (css) { this.style.cssText = css; }' },
        arguments: [{ value: String(result.value) }],
      })
      .catch(() => undefined);
  };
}
/** Every field of a frame that counts as a secret, by the one rule that the outline goes by. */
async function secretsIn(f: Frame): Promise<ElementHandle[]> {
  const read = readControl as unknown as (e: unknown) => RawControl;
  const all = await f.locator('input:not([type=hidden]), textarea').elementHandles();
  const said = await Promise.all(all.map((e) => e.evaluate(read)));
  return all.filter((_, i) => said[i]?.isSecret !== false);
}
/** Where a frame stands in the window. */
const boxOf = async (f: Frame): Promise<{ x: number; y: number; width: number; height: number } | null> =>
  (await f.frameElement()).boundingBox();
const withoutFocus = (outline: string): string => outline.replaceAll(' [active]', '');
/** Two frames after another: the first may still hold what stood there before. */
const ofTheCheck = (): XinuError =>
  new XinuError(
    'challenge',
    'this belongs to the check for a person, which the owner passes: press the button of the form, and they are asked',
  );
const TWO_FRAMES = 'new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))))';
const PAYMENT_FRAMES =
  /^https:\/\/(?:[\w-]+\.)*(?:stripe\.com|stripe\.network|adyen\.com|braintreegateway\.com|paypal\.com|paypalobjects\.com|klarna\.com|checkout\.com|squareup\.com|worldpay\.com|mollie\.com|datatrans\.com|computop-paygate\.com|payments-amazon\.com|pay\.google\.com|authorize\.net|cybersource\.com|sixpayments\.com|payone\.com|recurly\.com|spreedly\.com)\//;
const isPaymentFrame = (url: string): boolean => PAYMENT_FRAMES.test(url);
const sum = (n: readonly number[]): number => n.reduce((a, b) => a + b, 0);
const pageMarks = (frames: ReadonlyMap<string, Frame | null>): string =>
  [...frames.values()].map((f) => f?.url() ?? '').join('\n');
const firstLine = (e: unknown): string =>
  (e instanceof Error ? e.message : '').split('\n')[0]?.slice(0, 200) ?? '';

/** What an act was judged by. When one of these changes, it is another control. */
const identityOf = (r: RawControl): string =>
  JSON.stringify([
    ...[r.tag, r.inputType, r.visibleText, r.ownLabel, r.href, r.submits, r.opensFileChooser, r.isSecret],
    ...[r.form?.isReal, r.form?.method, r.form?.action, r.form?.passwordFields],
    // What a button sends of its own.
    ...(r.submits ? [r.name, r.value] : []),
  ]);

/** A secret is never in the outline, and a field that nobody could look at counts as one (rule 17). */
function clean(given: Line, known: Known | undefined): Line {
  // The whole address, for the one that stands in the page can be the end of one.
  const line = known?.url == null ? given : { ...given, url: known.url };
  if (!FIELDS.has(line.role) || line.text === '') return line;
  const raw = known?.raw;
  if (raw != null && !raw.isSecret) return line;
  const state = raw == null || raw.isFilled ? 'filled' : 'empty';
  return { ...line, states: [...line.states.filter((s) => s !== 'active'), state], text: '' };
}

const blocked = (r: { url: string; why: string }): XinuError =>
  new XinuError('policy_blocked', `the page did not go to this address: ${r.why}`, {
    address: r.url.slice(0, 500),
  });

function openFailure(why: string): XinuError {
  if (/ERR_CERT|ERR_SSL/.test(why))
    return new XinuError(
      'tool_failed',
      'the certificate of this site is broken: look the same thing up at another source',
    );
  if (/Timeout|ERR_TIMED_OUT/.test(why)) return new XinuError('timeout', 'the page did not open in time');
  if (/Download is starting|ERR_ABORTED/.test(why))
    return new XinuError(
      'invalid_argument',
      'this address is a file and no page: read or download it instead',
    );
  if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_EMPTY/.test(why))
    return new XinuError(
      'tool_failed',
      'this site did not answer: try once more, then look the same thing up at another source',
    );
  if (/closed|crashed/i.test(why)) return new XinuError('tool_failed', 'the browser ended');
  return new XinuError('tool_failed', 'the page does not open');
}
const noField = (): XinuError =>
  new XinuError('invalid_argument', 'this is no field for text: click it, or name the field');
const onChoice = (): XinuError =>
  new XinuError(
    'invalid_argument',
    'this key would change the choice that has the focus: name its ref, or scroll',
  );
const NOT_USABLE = 'the element is hidden, covered or cannot be used now';
/** It ended before anything was given to the page, and says so. */
function notGiven(e: unknown, isGone: boolean): Error {
  if (e instanceof EffectNotApplied) return e;
  if (e instanceof XinuError) return new XinuError(e.code, e.message, { ...e.details, applied: false });
  const why = firstLine(e);
  const say = isGone
    ? 'the page is gone'
    : /Timeout/.test(why)
      ? NOT_USABLE
      : `the page did not take it: ${why.replace(/^\w+\.\w+: /, '')}`;
  return new XinuError('tool_failed', say, { applied: false });
}
/** It was given to the page. Without an answer nobody knows what became of it. */
function actFailure(why: string): XinuError {
  if (/Timeout/.test(why))
    return new XinuError(
      'timeout',
      'the page gave no answer in time, so it may have taken it: look at the page before you do it again',
    );
  return new XinuError('tool_failed', `the page did not take it: ${why.replace(/^\w+\.\w+: /, '')}`);
}
