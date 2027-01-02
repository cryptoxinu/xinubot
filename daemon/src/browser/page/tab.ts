import { randomUUID } from 'node:crypto';
import type {
  CDPSession,
  Dialog,
  ElementHandle,
  Frame,
  JSHandle,
  Locator,
  Page,
  Request,
  Response,
  WebSocket as OpenLine,
} from 'playwright-core';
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
  type MoneyLines,
  type PaymentFacts,
  type SiteRule,
  chargesOn,
  classify,
  isAdjustingKey,
  moneyLines,
  paymentFacts,
} from '../classify.ts';
import { hasSharedWorker, pagesBeside } from '../chrome/no-workers.ts';
import type { FormAsks, PageFacts } from '../lookup.ts';
import { commitsIn, isPlaceToLook, kindOf, sumsIn } from '../lookup-words.ts';
import { bindsIn, placeOf, stakesIn } from '../dialog-words.ts';
import type { ActResult, ChallengeSeen, FormFacts, FormField, Sent } from '../types.ts';
import { NOT_USABLE, actFailure, blocked, notGiven, openFailure, unreadable } from './faults.ts';
import { sessionOf } from './frame-ids.ts';
import { WALL_STATUS, isChallengeFrame } from './challenge-signs.ts';
import { type RefusalSeen, refusalIn } from './refusals.ts';
import { type Going, Guard, type GuardRules, isElsewhere, policyFor } from './guard.ts';
import { LeftAlone } from './left-alone.ts';
import { type PlaceOf, alongOf, besideFields, chosenOf } from './forms.ts';
import {
  Finder,
  type Held,
  LED_ON,
  ONLY_ASKS,
  type PressRequest,
  type Sending,
  addressIn,
  answerTo,
  answersOf,
  contentOf,
  flat,
  goesToCase,
  isRepeated,
  isRequest,
  namesOther,
  saysWhole,
  tells,
  withoutHeld,
} from './requests.ts';
import {
  type RawAsk,
  type RawControl,
  type RawField,
  type RawMoney,
  type RawPlace,
  controlAt,
  cover,
  coverWhole,
  formAround,
  isMet,
  isSeenByAnyone,
  keepIn,
  maybeClosed,
  readAround,
  readControl,
  readField,
  readForms,
  readMoney,
  readFocus,
  readSignIn,
  stopLines,
  stopSending,
  uncover,
  watchPlaces,
} from './in-page.ts';
import { CODE_WORDS } from './login-in-page.ts';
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
/** So long after its press a message of a chat is on its way: longer than anybody waits to see it there. */
const SAYING_MS = 15_000;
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
const MOST_STRAYS = 10;
const SENDS_ITSELF =
  'the page sends its form when this field is filled in, and it was not let: the owner fills it in by hand';
const NOT_KEPT =
  'this page could not be kept to its own site, so no code was typed there: the owner types it by hand';
const SENDS_WRITTEN =
  'the page sends what is written there before anybody has pressed its button, and it was not let: the owner writes there by hand';
const HAS_LINE =
  'the page talks through a line that stays open, and nobody can hold back what goes through it: the owner writes there by hand';
/** What is shorter stands in every other address by chance, so nobody looks for it in one (`Finder`). */
const LEAST_FOUND = 4;
const IN_THE_WAY =
  'something lies over this button, as a notice about cookies does: only the owner can put it away in the page';
/** How often it is looked whether the site has answered what a press sent. */
const ANSWER_MS = 100;
/** What sends by itself what it was given. */
const SENDS: ReadonlySet<BrowserAct['kind']> = new Set(['click', 'key', 'upload']);

/** An address, a mark of the last answer to it, and what it began with. */
interface Answer {
  status: number;
  headers: Record<string, string>;
}
/** Where what stands in the form was to go, and was not let. */
interface Strayed {
  host: string;
  origins: string[];
}
/** For a page of a form: whom it may reach, and whether this act is to send it. */
export interface Holding {
  to?: readonly string[];
  sends?: true;
  /** Only checkout can recognize a bank's form after the authorized press. */
  bankCheck?: (body: string) => boolean;
  signal?: AbortSignal;
  /** A new password may be typed. */
  makesAccount?: true;
  /**
   * It is the window of a chat: not a word leaves it before the very press that sends it, and then only to the case with one
   * of these numbers.
   */
  talks?: readonly string[];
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
  /** How many checks for a person somebody could see. */
  checks: number;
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
  /** Of an order or signature: what the page says of money at this moment. */
  money?: MoneyLines;
}

const noPicture = (): XinuError =>
  new XinuError('tool_failed', 'a part of the page does not answer, so there is no picture of it');
const stale = (): XinuError =>
  new XinuError('stale_reference', 'the page has changed since then: take a new snapshot');
const originOf = (url: string): string => URL.parse(url)?.origin ?? 'null';
/** It is a check for a person, or stands inside one. */
function isInCheck(frame: Frame): boolean {
  for (let at: Frame | null = frame; at !== null; at = at.parentFrame())
    if (isChallengeFrame(at.url())) return true;
  return false;
}
export const siteOf = (url: string): string => (URL.parse(url)?.hostname ?? '').replace(/^www\./, '');
/** One host, or one below the other, as `api.example.com` is below `www.example.com`. */
export const isOneSite = (a: string, b: string): boolean =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
/** How strict a class is, for the comparison of what was judged with what is there now. */
const RANK: Readonly<Record<ControlClass, number>> = {
  ...{ read: 0, lookup: 1, write: 2, unclassified: 3, password_change: 4, sign: 4, order: 4 },
};
export const isStricter = (now: ControlClass, then: ControlClass): boolean => RANK[now] > RANK[then];

type Outcome = ActResult['outcome'];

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
  #finder = new Finder([]);
  /** The same with what is too short to be looked for, as it would stand behind an address. */
  #short: ReadonlySet<string> = new Set();
  /** What is written in a chat now, until its button is pressed. */
  #written = { finder: new Finder([]), short: new Set<string>() };
  /** Where the page wanted to send it, and was not let. */
  #strayed: Strayed | null = null;
  /** Something of the last press has left the page that can have been the form. */
  #isOut = false;
  /** What of the form has left the page at the last press, and what was held back because it had left already. */
  readonly #gone = new Set<string>();
  #held: Held[] = [];
  /** In a chat: the one request of the last press that was let go with the message. */
  #message: Pick<Going, 'url' | 'method' | 'body'> | null = null;
  /** Another one was to take it to another address, and was held back. */
  #isElsewhere = false;
  /** The numbers of the case that the owner has signed for. A message goes to no other. */
  #cases: readonly string[] = [];
  /** The page wanted to send the message in another way than to that case. From there on it sends none by this press. */
  #isAstray = false;
  /** When the message of a chat was sent, by the clock that nobody sets. */
  #saidAt: number | null = null;
  /** The page wanted to send its form while a field was filled in, and was not let. */
  #sentItself = false;
  /** Whom the form may reach. */
  #to: readonly string[] = [];
  /** In each document: what lets no form be sent while its fields are filled in. */
  readonly #stops = new Map<Frame, JSHandle<ReturnType<typeof stopSending>>>();
  #keptTo: string | null = null;
  /** The same for the lines that a page could open to whoever it likes, while somebody writes in a chat. */
  readonly #lineStops = new Map<Frame, JSHandle<ReturnType<typeof stopLines>>>();
  /** What tells the pieces of each document apart, and the number of that document. */
  readonly #places = new Map<Frame, { by: JSHandle<ReturnType<typeof watchPlaces>>; no: number }>();
  #watched = 0;
  /** The lines that stand open. What goes through them no guard ever sees, and nobody can hold it back. */
  readonly #lines = new Set<OpenLine>();
  #dialog: { type: string; message: string } | null = null;

  private constructor(page: Page, p: TabParts, guard: Guard) {
    [this.page, this.#p, this.#guard] = [page, p, guard];
    page.on('dialog', (d) => void this.#dismiss(d));
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) this.#documents += 1;
      // What stood in a frame that has gone on is not what was judged either. In a check for a person that was seen already
      // nothing is ever judged or touched, and those load themselves anew as they like.
      if (this.#look?.challenge == null || !isInCheck(f)) this.#look = null;
    });
    page.on('request', (q) => this.#noteSent(q));
    page.on('response', (r) => this.#note(r));
    page.on('requestfailed', (q) => {
      const sent = this.#sentAs(q);
      if (sent !== undefined) sent.isOver = true;
    });
    // What goes through a line that stays open is held back by nobody, and has no answer that could be told.
    page.on('websocket', (line) => {
      this.#lines.add(line);
      line.on('close', () => this.#lines.delete(line));
      // A page that is kept to one origin and still gets a line to another one is given up.
      if (this.#guard.bound !== null && this.#hasLineOut(this.#guard.bound))
        void page.close().catch(() => undefined);
      line.on('framesent', ({ payload }) => {
        this.#isOut = true;
        const url = URL.parse(line.url());
        if (this.#guard.isHeld && url !== null && !this.#to.includes(url.origin.replace(/^ws/, 'http')))
          if (this.#finder.isIn('', String(payload))) this.#stray(url);
      });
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
    if (!this.#isPressing) return;
    if (q.redirectedFrom() !== null) return void this.#sentAs(q)?.hops.push({ request: q, status: null });
    const hops = [{ request: q, status: null }];
    const add = (kind: PressRequest['kind'], isOwn: boolean): void => {
      this.#sent.push({ request: q, hops, kind, isOwn, status: null, isOver: false });
      // Where everything is looked at that leaves, it is known better (`#mayGo`).
      if (kind !== 'other' && !this.#guard.isHeld) this.#isOut = true;
    };
    const onlyAsks = ONLY_ASKS.has(q.method());
    if (q.isNavigationRequest()) {
      if (q.frame().parentFrame() === null || !onlyAsks) add('page', true);
      return;
    }
    // Once a page is on its way, what is asked for beside it is its own business.
    if (!['xhr', 'fetch'].includes(q.resourceType()) || this.#sent.some((s) => s.kind === 'page')) return;
    if (this.#p.isOfAds(URL.parse(q.url())?.hostname ?? '')) return;
    const isSigned = this.#to.includes(originOf(q.url()));
    add(onlyAsks ? 'other' : 'form', isSigned || isOneSite(siteOf(q.url()), siteOf(q.frame().url())));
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
      const hop = sent.hops.find((h) => h.request === q);
      if (hop !== undefined) hop.status = r.status();
      sent.status = r.status();
      sent.isOver = !LED_ON.has(sent.status);
    }
    if (!q.isNavigationRequest() || q.frame() !== this.page.mainFrame()) return;
    this.#answer = { status: r.status(), headers: r.headers() };
  }

  get url(): string {
    return this.page.url();
  }
  /** The addresses of what it shows in frames. */
  get frameUrls(): string[] {
    const own = this.page.mainFrame();
    return this.page.frames().flatMap((f) => (f === own ? [] : [f.url()]));
  }
  get origin(): string {
    return originOf(this.page.url());
  }
  /** What Chrome calls this page. */
  get name(): string {
    return this.#guard.frame;
  }
  /** The same of every other page that shares cookies and storage with it, whether it is in a tab or not. */
  async others(): Promise<string[]> {
    const late = (): Error => new XinuError('policy_blocked', NOT_KEPT);
    const asked = withDeadline(this.#p.clock, ACT_MS, pagesBeside(this.page, this.name), late);
    const names = await asked.catch(() => null);
    // Who cannot be asked has not said that there is none.
    if (names === null) throw late();
    return names;
  }
  /**
   * The answer to the very request that carried the form of the last press. A request carries it when most of what stood in
   * the form is in it, or when it is the one that Chrome makes of that form. Whatever else the page asks for beside it
   * proves nothing, and one that fails beside it leaves it open.
   */
  get #answerToForm(): Pick<FormFacts, 'pressed' | 'lastRequest' | 'strayed' | 'wanted' | 'isRepeated'> {
    const strayed = this.#strayed && { strayed: this.#strayed.host, wanted: this.#strayed.origins };
    // A question that is still open can be the first half of it.
    const sent = withoutHeld(this.#sent, this.#held);
    const isOpen = sent.some((s) => !s.isOver);
    if (!this.#isOut && !isOpen)
      return strayed === null ? { pressed: 'nothing' } : { pressed: 'held', ...strayed };
    // Whatever the site says beside it: a part of it was to go to somebody else.
    if (strayed !== null) return { pressed: 'unsure', ...strayed };
    const answer = this.#form === null ? null : answerTo(this.#form, sent);
    if (answer !== null) return { pressed: 'seen', lastRequest: answer };
    const isTwice = this.#form !== null && isRepeated(this.#form, sent);
    return { pressed: 'unsure', ...(isTwice ? { isRepeated: true as const } : {}) };
  }
  get #answers(): Sent {
    return answersOf(withoutHeld(this.#sent, this.#held), this.#form);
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
        this.#answer = null;
        this.#begins();
        await this.letGo();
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
  /** Empties the page and hears from then on of all that can sign somebody else in. Null: nobody could say it. */
  watched(): Promise<LeftAlone | null> {
    return LeftAlone.begin(this.page, this.#p);
  }
  /** What the last press has done counts no more. */
  #begins(): void {
    [this.#sent, this.#form, this.#strayed] = [[], null, null];
    [this.#isOut, this.#sentItself, this.#held] = [false, false, []];
    [this.#message, this.#isElsewhere, this.#saidAt, this.#isAstray] = [null, false, null, false];
    this.#gone.clear();
  }
  /** Nobody fills in a form here any more, so nothing that leaves the page is held back. */
  async letGo(): Promise<void> {
    [this.#keeps, this.#finder, this.#short, this.#to] = [[], new Finder([]), new Set(), []];
    await Promise.all([this.#freeForms(), this.#end(this.#lineStops)]);
    await this.#guard.letGo();
  }
  /**
   * Before a code of the owner is typed here: whatever the page is, it reaches this very origin and no other from now on, for
   * as long as it is there. Throws when that is not so for a part of it, and then nothing may be typed.
   */
  async keepTo(origin: string): Promise<void> {
    await this.#shutTo(origin, () => this.#guard.keepTo(origin));
    this.#keptTo = origin;
  }
  /**
   * The same while code goes a learned way: whatever a script of the page sends meanwhile, and however, reaches this origin
   * or nobody. The document that stands there keeps its own word for that; the next one after `letOut` is as always.
   */
  keepWithin(origin: string): Promise<void> {
    return this.#shutTo(origin, () => this.#guard.keepWithin(origin));
  }
  letOut(): Promise<void> {
    return this.#guard.letOut();
  }
  async #shutTo(origin: string, begin: () => Promise<void>): Promise<void> {
    try {
      await begin();
      if (this.#hasLineOut(origin)) throw new XinuError('policy_blocked', NOT_KEPT);
      const late = (): Error => new XinuError('policy_blocked', NOT_KEPT);
      await withDeadline(this.#p.clock, ACT_MS, this.#shutIn(origin), late);
    } catch (e) {
      throw e instanceof XinuError ? e : new XinuError('policy_blocked', NOT_KEPT);
    }
  }
  /** The one origin that every part of it is kept to for good. Null: it is not, or not all of it could be. */
  get keptTo(): string | null {
    return this.#keptTo;
  }
  #hasLineOut(origin: string): boolean {
    const own = origin.replace(/^http/, 'ws');
    return [...this.#lines].some((line) => isElsewhere(line.url(), own));
  }
  /** A part of another site asks for its things in a process of its own, where the guard of this page does not stand. */
  async #shutIn(origin: string): Promise<void> {
    const policy = policyFor(origin);
    for (const frame of this.page.frames()) {
      if (frame.isDetached()) continue;
      try {
        const its = await frame.evaluate(keepIn, policy);
        if (frame === this.page.mainFrame() || its === origin) continue;
        await (
          await frame.frameElement()
        ).evaluate((el: unknown) => {
          (el as { remove(): void }).remove();
        });
      } catch (e) {
        // It went with the part around it.
        if (!frame.isDetached()) throw e;
      }
    }
    await Promise.all(
      this.page.workers().map(async (worker) => {
        // It can be gone before it has answered.
        await worker.evaluate('close()').catch(() => undefined);
        if (this.page.workers().includes(worker)) await worker.waitForEvent('close', { timeout: TELL_MS });
      }),
    );
    // After all of it has its policy, by which it begins no new one.
    if (await hasSharedWorker(this.page, this.#guard.frame)) throw new XinuError('policy_blocked', NOT_KEPT);
  }
  /** It wanted to open another window, which nobody can watch. */
  refuseWindow(): boolean {
    if (!this.#guard.isHeld && this.#guard.bound === null) return false;
    this.#strayed ??= { host: siteOf(this.url), origins: [] };
    return true;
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
      throw unreadable(e);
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
    const checks = await this.#checksSeen();
    return {
      ...{ id: randomUUID(), known, rows, money, page: about, guarded, hasUnread, challenge, checks },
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
    return now.class === 'order' || now.class === 'sign'
      ? { ...now, money: moneyLines(documents.said.map((d) => d.text)) }
      : now;
  }

  /**
   * Does it. Whoever calls has judged it, and has what is asked for in hand. `again` looks once more when the pointer is
   * there and before anything is pressed. An error with `applied: false` proves that the page was given nothing; after
   * any other one it may have taken it. `to`: the origins that what stands in the form may go to, and no other. Without
   * `sends` nothing that this act touches may send the form. `talks`: also with it nothing of what is written leaves before
   * the press itself, and nothing is written where that cannot be held; and the press sends it to that case alone.
   */
  async act(
    snapshotId: string,
    a: BrowserAct,
    files: readonly string[] = [],
    again: () => Promise<unknown> = () => Promise.resolve(),
    { to, sends, signal, bankCheck, makesAccount, talks }: Holding = {},
  ): Promise<{
    outcome: Outcome;
    dialog?: { type: string; message: string; answered: 'dismissed' };
    sent?: Sent;
  }> {
    // Here the page was given nothing yet, and the error says so.
    if (this.#look?.id !== snapshotId) throw notGiven(stale(), false);
    const look = this.#look;
    try {
      if ('ref' in a && a.ref !== undefined) this.#at(snapshotId, a.ref);
    } catch (e) {
      throw notGiven(e, false);
    }
    const target = 'ref' in a && a.ref !== undefined ? this.page.getByRef(a.ref) : null;
    const [documents, before] = [this.#documents, this.#before];
    this.#dialog = null;
    this.#guard.take();
    const isFilling = to !== undefined && sends !== true;
    const isTalk = talks !== undefined && to !== undefined;
    this.#cases = talks ?? [];
    // In a chat the page may have tried it since the message was written.
    const hasTried = isTalk && !isFilling && (await this.#hasSentItself());
    if (SENDS.has(a.kind)) this.#begins();
    this.#sentItself = hasTried;
    let isPressed = false;
    const end = this.#p.clock.elapsed() + ACT_MS;
    // Zero would be no limit at all for the library.
    const left = (): number => Math.max(1, end - this.#p.clock.elapsed());
    try {
      if (isTalk) this.#keepIn(a);
      if (!isTalk) await this.#reach(a, target, look, left, makesAccount === true);
      if (to !== undefined) {
        this.#to = to;
        // A bank asks at a checkout alone. In a chat nothing of the kind is let through.
        const bank = sends === true && a.kind === 'click' && !isTalk ? bankCheck : undefined;
        await this.#guard.hold(
          (r) =>
            isTalk && !isPressed
              ? this.#staysHere(r)
              : this.#mayGo(r, isFilling, isTalk, signal?.aborted ? undefined : bank),
          bank !== undefined,
        );
        if (isTalk) await this.#holdLines();
        if (isFilling) await this.#holdForms();
        else if (signal === undefined) await this.#freeForms();
      }
      // The pointer alone can make a page send what stands in it, so in a chat all of it is held before.
      if (isTalk) await this.#reach(a, target, look, left, makesAccount === true);
    } catch (e) {
      throw notGiven(e, this.page.isClosed());
    }
    const isSigned = a.kind === 'click' && sends === true;
    const go = async (): Promise<void> => {
      try {
        // Whoever allows it is asked last, so nothing is waited for between that and the press.
        if (isSigned && target !== null) await this.#placeOf(target);
        if (CHANGES.has(a.kind)) await again();
        if (isTalk) await this.#requireHeld();
        if (isFilling && target !== null && 'ref' in a) await this.#requireQuiet(a.ref ?? '');
        if (left() < LEAST_MS) throw new XinuError('tool_failed', NOT_USABLE);
      } catch (e) {
        throw e instanceof Covered ? e : notGiven(e, this.page.isClosed());
      }
      const form = 'ref' in a && a.ref !== undefined ? this.#sendingOf(look, a.ref) : null;
      if (SENDS.has(a.kind)) this.#form = form;
      if (to !== undefined) {
        const typed = a.kind === 'type' ? [flat(a.text)] : a.kind === 'select' ? a.values.map(flat) : [];
        this.#keeps = unique([...this.#keeps, ...(form?.values ?? []), ...typed]);
        this.#finder = new Finder(this.#keeps);
        this.#short = new Set([...this.#short, ...(form?.all ?? []), ...typed]);
      }
      if (isTalk && !isFilling) this.#saidAt = this.#p.clock.elapsed();
      if (!isSigned || target === null) {
        this.#isPressing = SENDS.has(a.kind);
        isPressed = !isFilling;
        return this.#do(a, target, look, files, left, isTalk);
      }
      const at = await this.#placeOf(target);
      // A checkout keeps the hold through the last check of the bill and the button.
      if (signal !== undefined && to !== undefined) {
        if (signal.aborted) throw new EffectNotApplied();
        await this.#freeForms();
      }
      if (signal?.aborted) throw new EffectNotApplied();
      this.#isPressing = true;
      isPressed = true;
      // What the press leads to is waited for below.
      const late = (): Error => new Error('Timeout: the page did not answer the press');
      await withDeadline(this.#p.clock, left(), this.page.mouse.click(at.x, at.y), late);
    };
    try {
      for (;;) {
        try {
          await go();
          break;
        } catch (e) {
          if (!(e instanceof Covered)) throw e;
          if (left() < LEAST_MS + AT_ONCE_MS) throw notGiven(new XinuError('tool_failed', IN_THE_WAY), false);
          await this.pause(ANSWER_MS);
        }
      }
    } catch (e) {
      this.#isPressing = false;
      if (e instanceof XinuError || e instanceof EffectNotApplied) throw e;
      if (this.page.isClosed()) throw new XinuError('tool_failed', 'the page is gone');
      throw actFailure(e);
    }
    const changed = await this.#answered(documents, before, left).finally(() => (this.#isPressing = false));
    const { refused } = this.#guard.take();
    if (refused !== null) throw blocked(refused);
    if (isTalk && isFilling && (await this.#hasLine()))
      throw new XinuError('tool_failed', HAS_LINE, { applied: 'unknown', because: HAS_LINE });
    if (isFilling && (await this.#hasSentItself()))
      throw new XinuError('policy_blocked', isTalk ? SENDS_WRITTEN : SENDS_ITSELF, { sendsItself: true });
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
    // A box says that it is on or off, which stands in any request.
    const said = form.fields.flatMap((f) =>
      f.value === null || !f.isFilled || (f.sends === undefined && /^(?:on|off)$/.test(f.value))
        ? []
        : [flat(f.sends ?? f.value)],
    );
    return {
      ...{ isReal: form.isReal, method: form.method, action: URL.parse(form.action, at)?.href ?? '' },
      ...{ values: unique(said.filter((v) => v.length >= 3)), all: said },
    };
  }

  // While a form is filled in and sent.

  /** Whether this may leave the page: what stands in the form goes to nobody who is not on the sheet. */
  #mayGo(
    r: Going,
    isFilling: boolean,
    isTalk: boolean,
    bankCheck?: Holding['bankCheck'],
  ): boolean | 'challenge' {
    const url = URL.parse(r.url);
    if (url === null || !/^https?:$/.test(url.protocol)) return true;
    const onlyAsks = ONLY_ASKS.has(r.method);
    const isSaying = isTalk && this.#isSaying;
    const takes = isTalk && this.#takesWritten(r);
    // The browser asks so before a message to another origin. Its address could take the message along, so none is let go.
    if (r.method === 'OPTIONS' && (isSaying || takes)) {
      this.#isAstray ||= this.#message === null;
      return false;
    }
    const holds = takes || this.#finder.isIn(r.url, r.body);
    if (this.#to.includes(url.origin)) {
      // A page that goes on by itself with what stands in it has sent its form.
      const isForm = r.isDocument && (!onlyAsks || r.hasBody || holds || tells(r.url, this.#short, this.url));
      if (isFilling && isForm) {
        this.#sentItself = true;
        return false;
      }
      if (isTalk && !this.#isOnly(r, takes)) return false;
      if (!onlyAsks && !isFilling && (r.isDocument || holds) && this.#isAgain(r)) return false;
      if (!onlyAsks || holds || r.isTop) this.#isOut = true;
      return true;
    }
    // The challenge may open once. The bank can then handle its own form in that
    // frame. Neither step may carry the shop's fields or an unread body.
    if (
      !isFilling &&
      !holds &&
      r.method === 'POST' &&
      r.isDocument &&
      r.body !== undefined &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      bankCheck !== undefined
    ) {
      if (r.inChallenge) return true;
      if (!url.search && bankCheck(r.body)) return 'challenge';
    }
    const isOfSite = this.#to.some((o) => isOneSite(siteOf(r.url), siteOf(o)));
    const isUnread = r.hasBody && r.body === undefined;
    // Whoever only counts visitors gets nothing either, and that says nothing of the form.
    const isForm = holds || isUnread || (r.isDocument && !onlyAsks);
    const mayPass =
      isTalk && r.isLedOn ? onlyAsks && this.#isLedRight(r, takes) : !isSaying && (onlyAsks || isOfSite);
    if (!isForm && mayPass) return true;
    if (isForm) this.#stray(url);
    return false;
  }
  /** Whether a request takes along what is written in the chat, as far as code can read it. */
  #takesWritten(r: Going): boolean {
    const { finder, short } = this.#written;
    return finder.isIn(r.url, r.body) || saysWhole(r.url, r.body, short);
  }
  /** A message is on its way. */
  get #isSaying(): boolean {
    return this.#saidAt !== null && this.#p.clock.elapsed() - this.#saidAt < SAYING_MS;
  }
  /**
   * One press sends one message, and the owner's signature counts it once: whatever else is to take it along stays here, also
   * under another number or to another address. While it is on its way nothing else leaves either, not even what only asks,
   * since nobody can say that it is not the same message in other signs; and what nobody can read is not sent at all. The one
   * that goes has to name the case that was signed for. A site that leads it on asks for it again itself, for that case alone.
   */
  #isOnly(r: Going, takes: boolean): boolean {
    if (r.isLedOn) return this.#isLedRight(r, takes);
    const { url, method, body } = r;
    const it = { url, method, ...(body === undefined ? {} : { body }) };
    if (!takes) {
      const isUnread = r.hasBody && body === undefined;
      if (!this.#isSaying && !isUnread) return true;
      this.#held = [...this.#held, { ...it, isNew: true }];
      return false;
    }
    const first = this.#message;
    const isIts = goesToCase(it, this.#cases);
    if (first === null) {
      this.#isAstray ||= !isIts;
      if (this.#isAstray) this.#held = [...this.#held, { ...it, isNew: true }];
      else this.#message = it;
      return !this.#isAstray;
    }
    const isNew = first.url !== url || first.method !== method || first.body !== body;
    this.#held = [...this.#held, { ...it, isNew }];
    this.#isElsewhere ||= !isIts || first.method !== method || addressIn(first.url) !== addressIn(url);
    return false;
  }
  /**
   * Whether the site leads a request on to where it may go. With the message in it, it has to name the signed case there as
   * well; without, it only names no other one. The site has had the message by then, so nobody can say what became of it.
   */
  #isLedRight({ url, method, body: said }: Going, takes: boolean): boolean {
    const onlyAsks = ONLY_ASKS.has(method);
    // It takes the same body along, also where Chrome does not tell it once more. One that only asks takes none.
    const body = said ?? (onlyAsks ? undefined : this.#message?.body);
    const isIts =
      takes || !onlyAsks
        ? goesToCase({ url, ...(body === undefined ? {} : { body }) }, this.#cases)
        : !namesOther({ url }, this.#cases);
    this.#isElsewhere ||= !isIts;
    return isIts;
  }
  /** Nobody has seen that the message left once and that the site has answered it. What the page shows proves nothing. */
  get #isUntold(): boolean {
    if (this.#saidAt === null) return false;
    const it = this.#message;
    if (it === null || this.#isElsewhere) return true;
    // Of a beacon or a picture that takes it along no answer comes, so it is not among these.
    const sent = this.#sent.find(({ request: q }) => isRequest(q, it));
    return sent?.isOver !== true || sent.status === null || sent.status >= 400;
  }
  /** What is to be written in a chat is known before the page is given any of it, so that no request can carry it off. */
  #keepIn(a: BrowserAct): void {
    if (a.kind !== 'type') return;
    const text = flat(a.text);
    this.#written = { finder: new Finder([text]), short: new Set(text.length < LEAST_FOUND ? [text] : []) };
  }
  /**
   * Of a chat, until the very press that sends a message: nothing is sent to anybody, and what takes the message along, or
   * does not say what it takes, was the page sending it by itself.
   */
  #staysHere(r: Going): boolean {
    const url = URL.parse(r.url);
    if (url === null || !/^https?:$/.test(url.protocol)) return true;
    const { finder, short } = this.#written;
    const onlyAsks = ONLY_ASKS.has(r.method);
    const isUnread = r.hasBody && r.body === undefined;
    const isIt = isUnread || finder.isIn(r.url, r.body) || tells(r.url, short, this.url);
    const leaves = r.isTop || (r.isDocument && !onlyAsks);
    if (isIt || leaves) this.#sentItself = true;
    return !isIt && !leaves && onlyAsks;
  }
  /** Where this cannot be held, or was tried already, nothing is written and nothing is pressed. */
  async #requireHeld(): Promise<void> {
    if (await this.#hasLine()) throw new XinuError('policy_blocked', HAS_LINE, { sendsItself: true });
    if (await this.#hasSentItself())
      throw new XinuError('policy_blocked', SENDS_WRITTEN, { sendsItself: true });
  }
  /** Whoever stands at the other end of a line that is open, or that a worker of the page could have, which nobody sees. */
  async #linesNow(): Promise<string[]> {
    const tried = await Promise.all(
      [...this.#lineStops].map(async ([f, h]) =>
        ((await this.#soon(h.evaluate((x) => x.tried()))) ?? 0) > 0 ? [originOf(f.url())] : [],
      ),
    );
    const open = [...this.#lines].filter((l) => !l.isClosed());
    const all = [...open, ...this.page.workers()].map((x) => originOf(x.url()).replace(/^ws/, 'http'));
    return unique([...all, ...tried.flat()]).toSorted();
  }
  async #hasLine(): Promise<boolean> {
    return (await this.#linesNow()).length > 0;
  }
  /** From now on no document of the page opens a line, until the page is let go. */
  async #holdLines(): Promise<void> {
    await Promise.all(
      this.page.frames().map(async (f) => {
        if (isInCheck(f)) return;
        const there = this.#lineStops.get(f);
        // It went with its document.
        if (there !== undefined && (await this.#soon(there.evaluate((x) => x.tried()))) !== null) return;
        const stop = await this.#soon(f.evaluateHandle(stopLines));
        if (stop !== null) this.#lineStops.set(f, stop);
        else if (!f.isDetached()) throw new XinuError('tool_failed', NOT_USABLE);
      }),
    );
  }
  /**
   * The page sends its form once more with the same in it, as one does that has two listeners for its button: the owner has
   * signed for one press, so this one stays here. A site that leads the form on asks for it again itself.
   */
  #isAgain(r: Going): boolean {
    if (r.isLedOn) return false;
    const content = contentOf(r);
    if (this.#gone.has(content)) {
      this.#held = [...this.#held, { url: r.url, method: r.method }];
      return true;
    }
    this.#gone.add(content);
    return false;
  }
  #stray(url: URL): void {
    const origins = this.#strayed?.origins ?? [];
    this.#strayed = {
      host: this.#strayed?.host ?? url.host.slice(0, 200),
      origins: unique([...origins, url.origin]).slice(0, MOST_STRAYS),
    };
  }
  /** From now on no document of the page sends a form, whatever is touched in it. */
  async #holdForms(): Promise<void> {
    await Promise.all(
      this.page.frames().map(async (f) => {
        if (isChallengeFrame(f.url())) return;
        const there = this.#stops.get(f);
        // It went with its document.
        const tried = there === undefined ? null : await this.#soon(there.evaluate((x) => x.tried()));
        if (tried !== null) return void (this.#sentItself ||= tried > 0);
        const stop = await this.#soon(f.evaluateHandle(stopSending));
        if (stop !== null) this.#stops.set(f, stop);
        else if (!f.isDetached()) throw new XinuError('tool_failed', NOT_USABLE);
      }),
    );
  }
  #freeForms(): Promise<void> {
    return this.#end(this.#stops);
  }
  async #end(stops: Map<Frame, JSHandle<{ end: () => void }>>): Promise<void> {
    const all = [...stops.values()];
    stops.clear();
    await Promise.all(
      all.map(async (h) => {
        await this.#soon(
          h.evaluate((x) => {
            x.end();
          }),
        );
        await h.dispose().catch(() => undefined);
      }),
    );
  }
  async #hasSentItself(): Promise<boolean> {
    const all = await Promise.all(
      [...this.#stops.values()].map((h) => this.#soon(h.evaluate((x) => x.tried()))),
    );
    return this.#sentItself || all.some((n) => (n ?? 0) > 0);
  }
  /** A click on it fills something in and does nothing else. Its role is only the word of the page. */
  async #requireQuiet(ref: string): Promise<void> {
    const raw = await this.#rawOf(ref);
    if (raw === null) throw stale();
    if (raw.fires) throw new XinuError('policy_blocked', SENDS_ITSELF);
  }
  /** Where a click meets this control now, and nothing that lies over it. It waits for nothing. */
  async #placeOf(target: Locator): Promise<{ x: number; y: number }> {
    const find = async (): Promise<{ x: number; y: number } | null> => {
      const el = await target.elementHandle({ timeout: AT_ONCE_MS });
      const box = await el?.boundingBox();
      if (el === null || box == null) return null;
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      // Also the frame that it stands in can lie under something.
      let inside: ElementHandle | null = el;
      while (inside !== null) {
        const edge = await inside.boundingBox();
        if (edge === null || !(await inside.evaluate(isMet, { x: at.x - edge.x, y: at.y - edge.y })))
          return null;
        const frame: Frame | null = await inside.ownerFrame();
        inside = frame?.parentFrame() == null ? null : ((await frame?.frameElement()) ?? null);
      }
      return at;
    };
    const at = await withDeadline(this.#p.clock, AT_ONCE_MS, find(), stale).catch(() => null);
    if (at === null) throw new Covered();
    return at;
  }

  #checks(): Frame[] {
    return this.page.frames().filter((f) => isChallengeFrame(f.url()));
  }
  /** Those that somebody sees. A service keeps another one ready beside them, which counts once it is shown. */
  async #checksSeen(): Promise<number> {
    const all = await Promise.all(
      this.#checks().map((f) => this.#soon(f.frameElement().then((el) => el.evaluate(isSeenByAnyone)))),
    );
    return all.filter((isSeen) => isSeen !== false).length;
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
  async #reach(
    a: BrowserAct,
    target: Locator | null,
    look: Look,
    left: () => number,
    makesAccount: boolean,
  ): Promise<void> {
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
      if (raw?.isSecret === true && !(makesAccount && raw.inputType === 'password'))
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
    isTalk = false,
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
        // At once, so that no first half of it is ever there for a page to send.
        if (isTalk) return target.fill(a.text, { timeout: left() });
        await this.#type(a.text, a.replace === true, target, raw, left);
        // Nobody can read it later, so it is looked at here whether the page took it as it is.
        if (raw?.isSecret === true && (await target.inputValue({ timeout: left() })) !== a.text)
          throw new XinuError('tool_failed', 'the page does not take this password as it is');
        return;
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
      const wasOpen = this.#answers.is === 'waiting';
      const outcome = await this.#afterwards(documents, before);
      // An answer that came right at the end of that has still to change the page.
      if (this.#answers.is !== 'waiting' && !(wasOpen && outcome === 'no_change')) return outcome;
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

  /** What a list of choices says of the chosen one. Its text is what `text` gives, the sign that the site has for it. */
  entry(at: { snapshotId: string; ref: string }): string | null {
    const look = this.#look;
    return (look?.id === at.snapshotId ? look.known.get(at.ref)?.raw?.chosen : undefined) || null;
  }

  /** Both as they are at this very moment: since the last look the page can have put something else there. */
  async textNow(at: { snapshotId: string; ref: string }): Promise<{ text: string; entry: string | null }> {
    const look = this.#look;
    const known = look?.id === at.snapshotId ? look.known.get(at.ref) : undefined;
    const then = known?.raw ?? null;
    const raw = then === null ? null : await this.#rawOf(at.ref);
    if (look === null || known === undefined || then === null || raw === null) throw stale();
    if (identityOf(raw) !== identityOf(then)) throw stale();
    look.known.set(at.ref, { ...known, raw });
    return { text: await this.text(at), entry: this.entry(at) };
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
    const seen = await Promise.all(
      this.page.frames().map((f) => this.#soon(f.evaluate(readSignIn, CODE_WORDS.source))),
    );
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
    // One that was passed can have run out since, and another one can have come up.
    const guarded = new Set([...frames].flatMap(([r, f]) => (isChallengeFrame(f?.url() ?? '') ? [r] : [])));
    const found = this.#challengeIn(frames, guarded, documents.said);
    const hasMore = (await this.#checksSeen()) > look.checks;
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
    look.guarded = new Set([...look.guarded, ...guarded]);
    look.challenge = hasMore ? { kind: 'embedded', ...found, solved: false } : found;
    return this.#formOf(look, documents);
  }
  #moneyOf({ said, unread }: { said: RawMoney[]; unread: number }): PaymentFacts {
    return paymentFacts({
      ...{ texts: said.map((d) => d.text), fields: sum(said.map((d) => d.fields)), unreadable: unread },
      frames: this.page.frames().filter((f) => isPaymentFrame(f.url())).length,
    });
  }
  /** One field with the form that it belongs to. Null: it is none. */
  async #fieldOf(
    look: Look,
    ref: string,
    { raw, facts, line }: Known,
  ): Promise<{ field: FormField; place: string } | 'unread' | null> {
    // A choice belongs to its list, which says all of them.
    if (look.guarded.has(line.frame ?? '') || line.role === 'option') return null;
    const isField = FIELDS.has(line.role) || TICKED.has(line.role);
    if (raw === null || facts === null) return isField ? 'unread' : null;
    if (!['input', 'select', 'textarea'].includes(raw.tag) && !isField) return null;
    // What says that it is a box and is a button is a field all the same: it is told, and nobody clicks it.
    if (!isField && ['submit', 'button', 'image', 'reset', 'hidden'].includes(raw.inputType)) return null;
    const fn = readField as unknown as (e: unknown, keeps: boolean) => RawField;
    const f = await this.#soon(this.page.getByRef(ref).evaluate(fn, !raw.isSecret, { timeout: TELL_MS }));
    return f === null ? 'unread' : { field: fieldOf(ref, facts.origin, f, raw), place: f.formPlace };
  }
  /**
   * How many parts of its documents are closed to every reader and hold something, but for those of a check for a person,
   * which is one by its frame. One when Chrome does not say it in time.
   */
  async #closedBeside(): Promise<number> {
    const { session } = this.#guard;
    if (session === null) return 1;
    const read = session.send('DOM.getDocument', { depth: -1, pierce: true });
    const said = await this.#soon(read.then(({ root }) => closedIn(root)));
    return said === null ? 1 : said.filter((n) => holdsSomething(n) && !isOfCheckIn(n)).length;
  }
  async #formOf(look: Look, read?: { said: RawMoney[] }): Promise<FormFacts> {
    const { said } = read ?? (await this.#documentsOf());
    const isOfCheck = (f: Frame): boolean => isChallengeFrame(f.url());
    const [questions, around, wholes, closed] = await Promise.all([
      Promise.all([...look.known].map(([ref, k]) => this.#fieldOf(look, ref, k))),
      Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(readAround)).then((x) => ({ f, x })))),
      Promise.all(this.page.frames().map((f) => this.#soon(f.evaluate(readForms)).then((x) => ({ f, x })))),
      this.#closedBeside(),
    ]);
    const own = siteOf(this.url);
    const framed = await Promise.all(
      wholes.map(async ({ f, x }) => {
        const all = isOfCheck(f) ? [] : (x ?? []);
        const asks = all.some((w) => w.place !== '' && w.shown + w.unread > 0);
        return { f, all, within: asks ? await this.#formsAround(f) : [] };
      }),
    );
    const asking = framed.filter(({ all }) => all.some((w) => w.shown > 0));
    const visit = await this.#visitOf(asking.length > 0 ? asking : framed);
    const lines = await this.#linesNow();
    const chosen = chosenOf(
      framed.flatMap(({ f, all, within }) => {
        const origin = originOf(f.url());
        const isForeign = origin === 'null' || !isOneSite(siteOf(f.url()), own);
        return all.map((w) => ({ ...w, origin, isForeign, within: within ?? [] }));
      }),
    );
    const fields = questions.flatMap((r) =>
      r === null || r === 'unread' || !chosen.has(r.field.frameOrigin, r.place) ? [] : [r.field],
    );
    const unread =
      questions.filter((r) => r === 'unread').length +
      wholes.filter(({ f, x }) => x === null && !f.isDetached() && !isOfCheck(f)).length +
      framed.filter(({ f, within }) => within === null && !f.isDetached()).length +
      sum(chosen.parts.map((w) => w.unread)) +
      closed;
    const known = [...look.known].filter(
      ([, k]) =>
        !look.guarded.has(k.line.frame ?? '') &&
        k.raw !== null &&
        chosen.has(k.facts?.origin ?? '', k.raw.formPlace),
    );
    const buttons = known.flatMap(([, k]) => (k.raw?.submits === true ? [k.raw] : []));
    const doubt = chosen.doubt ?? (buttons.some((r) => r.leavesTo !== '') ? 'window' : undefined);
    const beside = besideFields(
      chosen.parts,
      fields.filter((f) => f.visible),
    );
    const documents = unique(chosen.parts.map((w) => w.origin));
    const step = around.map(({ x }) => x?.step ?? '').find((s) => s !== '');
    const steps = unique(around.flatMap(({ x }) => x?.steps ?? [])).filter(
      (u) => originOf(u) === this.origin,
    );
    const signIn = await this.asksToSignIn();
    const isOne = fields.filter((f) => f.visible && f.isOff !== true && f.inputType !== 'file').length === 1;
    const places = isOne ? await this.#placesIn(documents.length === 0 ? [this.origin] : documents) : null;
    const forms = known.flatMap(([, k]) => k.facts?.form ?? []);
    const texts = said.map((d) => d.text);
    return {
      ...{ snapshotId: look.id, url: this.url, origin: this.origin, fields },
      sendsTo: unique(forms.map((f) => f.actionOrigin)).toSorted(),
      sendsAt: unique(known.flatMap(([, k]) => this.#sendsAt(k) ?? [])),
      ...{ along: beside.along, loose: beside.loose, unread },
      ...(doubt === undefined ? {} : { doubt }),
      ...(step === undefined ? {} : { stepText: step }),
      ...(steps.length === 0 ? {} : { steps: steps.slice(0, MOST_STEPS) }),
      ...(look.challenge === null ? {} : { challenge: look.challenge }),
      ...(signIn === null ? {} : { signIn }),
      ...(visit === null ? {} : { visit }),
      ...(places === null ? {} : { places }),
      ...(lines.length === 0 ? {} : { lines }),
      ...(this.#isUntold ? { isUntold: true as const } : {}),
      ...(this.#isAstray ? { isAstray: true as const } : {}),
      count: sum(chosen.parts.map((w) => w.carries.filter((c) => !c.isKept).length)),
      text: said
        .map((d) => d.text)
        .join('\n')
        .slice(0, MOST_TEXT),
      documents,
      scripts: unique(
        around.flatMap(({ f, x }) => (documents.includes(originOf(f.url())) ? (x?.scripts ?? []) : [])),
      ),
      controls: known.flatMap(([ref, k]) =>
        k.facts === null || FIELDS.has(k.line.role) || k.line.role === 'link'
          ? []
          : [this.#controlOf(ref, k)],
      ),
      payment: { ...look.money, chargeWords: chargesOn(texts) },
      money: moneyLines(texts),
      ...{ said: this.#saidBy(said), ...this.#answerToForm },
    };
  }
  /** Which documents these are: when each of them was begun, which no other one has. Null: one of them does not say it. */
  async #visitOf(all: readonly { f: Frame }[]): Promise<string | null> {
    const begun = await Promise.all(
      all.map(({ f }) => this.#soon(f.evaluate<number>('performance.timeOrigin'))),
    );
    return begun.length === 0 || begun.includes(null) ? null : begun.map(String).toSorted().join(' ');
  }
  /** The pieces that these documents are made of. Null: one of them does not say it, or has too many. */
  async #placesIn(origins: readonly string[]): Promise<RawPlace[] | null> {
    for (const f of this.#places.keys()) if (f.isDetached()) this.#places.delete(f);
    const frames = this.page.frames().filter((f) => origins.includes(originOf(f.url())));
    const all = await Promise.all(
      frames.map(async (f) => {
        const there = this.#places.get(f);
        const known = there === undefined ? null : await this.#soon(there.by.evaluate((x) => x.now()));
        if (there !== undefined && known !== null) return { no: there.no, known };
        // It went with its document, and in the next one everything is counted anew.
        const by = await this.#soon(f.evaluateHandle(watchPlaces));
        if (by === null) return null;
        this.#watched += 1;
        const no = this.#watched;
        this.#places.set(f, { by, no });
        const now = await this.#soon(by.evaluate((x) => x.now()));
        return now === null ? null : { no, known: now };
      }),
    );
    const said = all.filter((x) => x !== null).filter((x) => x.known.length > 0);
    if (said.length < all.length) return null;
    return said.flatMap(({ no, known }) =>
      known.map((x) => (x.n.startsWith('@') ? x : { ...x, n: `${no}.${x.n}` })),
    );
  }
  /** The forms in which this frame stands, in the document around it and in those around that. Null: nobody can say it. */
  async #formsAround(frame: Frame): Promise<PlaceOf[] | null> {
    const found: PlaceOf[] = [];
    for (let at = frame; ;) {
      const parent = at.parentFrame();
      if (parent === null) return found;
      const place = await this.#soon(at.frameElement().then((el) => el.evaluate(formAround)));
      if (place === null) return null;
      if (place !== '') found.push({ origin: originOf(parent.url()), place });
      at = parent;
    }
  }
  /** What each document says, by whose it is. Without the frames there is only one. */
  #saidBy(said: readonly RawMoney[]): { origin: string; text: string }[] {
    return said.map((d) => ({ origin: d.origin, text: d.text.slice(0, MOST_TEXT) }));
  }
  /** How and to which address this button sends its form. */
  #sendsAt(k: Known): string | null {
    const form = k.raw?.form;
    if (form?.isReal !== true || k.facts?.submits !== true) return null;
    return `${form.method.toUpperCase()} ${URL.parse(form.action, this.#frameAt(k)?.url())?.href ?? ''}`;
  }
  #controlOf(ref: string, k: Known): FormFacts['controls'][number] {
    const [to, { raw }] = [this.#sendsAt(k), k];
    const submits = k.facts?.submits === true;
    const adds = submits && raw !== null && raw.name !== '' && raw.inputType !== 'image';
    return {
      ...{ ref, name: k.line.name, class: this.#classOf(ref, k), submits },
      ...(to === null ? {} : { to }),
      ...(adds ? { sends: alongOf(raw.name, raw.value) } : {}),
    };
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

/** Something lies over the control that is to be pressed, or it is not there at this moment. */
class Covered extends Error {}
function fieldOf(ref: string, frameOrigin: string, f: RawField, raw: RawControl): FormField {
  const value = raw.isSecret
    ? ''
    : ['checkbox', 'radio'].includes(f.inputType)
      ? String(raw.isChecked)
      : f.value;
  return {
    ...{ ref, key: `${frameOrigin}/${f.key}`, frameOrigin, label: f.label, tag: f.tag },
    ...{ required: f.required, visible: f.visible, value },
    ...(raw.isSecret && raw.isFilled ? { isFilled: true as const } : {}),
    ...(f.help === '' ? {} : { help: f.help }),
    ...(f.inputType === '' ? {} : { inputType: f.inputType }),
    ...(f.token === '' ? {} : { token: f.token }),
    ...(f.options === null ? {} : { options: f.options }),
    ...(f.maxLength < 0 ? {} : { maxLength: f.maxLength }),
    ...(f.pattern === '' ? {} : { pattern: f.pattern }),
    ...(f.accept === '' ? {} : { accept: f.accept.split(',').map((a) => a.trim()) }),
    ...(f.maxSize === '' ? {} : { maxSize: f.maxSize }),
    ...(f.group === '' ? {} : { group: `${frameOrigin}/${f.group}`, legend: f.legend }),
    ...(f.choice === '' ? {} : { choice: f.choice }),
    ...(f.isCut ? { isCut: true as const } : {}),
    ...(f.takesSeveral ? { takesSeveral: true as const } : {}),
    ...(f.invalid === '' ? {} : { invalid: f.invalid }),
    ...(f.error === '' ? {} : { error: f.error }),
    ...(f.link === '' ? {} : { link: f.link }),
    ...(f.isOff ? { isOff: true as const } : {}),
    ...(raw.fires ? { fires: true as const } : {}),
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
  nodeValue?: string;
  /** Its names and values by turns. */
  attributes?: string[];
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
const isLeftOut = (n: DomNode): boolean => /^(?:STYLE|SCRIPT|LINK|TEMPLATE)$/i.test(n.nodeName);
/** Words, a picture or anything to press. */
const holdsSomething = (n: DomNode): boolean =>
  !isLeftOut(n) &&
  ((n.nodeName === '#text' && (n.nodeValue ?? '').trim() !== '') ||
    /^(?:INPUT|TEXTAREA|SELECT|BUTTON|IFRAME|IMG|CANVAS)$/i.test(n.nodeName) ||
    below(n).some(holdsSomething));
/** The frame of a check, and nothing beside it that somebody could fill in. */
const isOfCheckIn = (n: DomNode): boolean => {
  const all = (x: DomNode): DomNode[] => [x, ...below(x).flatMap(all)];
  const inside = all(n);
  const address = ({ attributes = [] }: DomNode): string => attributes[attributes.indexOf('src') + 1] ?? '';
  return (
    inside.some((x) => /^IFRAME$/i.test(x.nodeName) && isChallengeFrame(address(x))) &&
    !inside.some(
      (x) => /^(?:INPUT|TEXTAREA|SELECT)$/i.test(x.nodeName) && !(x.attributes ?? []).includes('hidden'),
    )
  );
};
const hasField = (n: DomNode): boolean =>
  ['INPUT', 'TEXTAREA', 'SELECT'].includes(n.nodeName.toUpperCase()) || below(n).some(hasField);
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

const noField = (): XinuError =>
  new XinuError('invalid_argument', 'this is no field for text: click it, or name the field');
const onChoice = (): XinuError =>
  new XinuError(
    'invalid_argument',
    'this key would change the choice that has the focus: name its ref, or scroll',
  );
