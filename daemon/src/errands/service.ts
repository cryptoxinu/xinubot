import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { MoneyLines } from '../browser/classify.ts';
import { labelsOfTab } from '../browser/tabs.ts';
import type { BrowserAct, TabLease } from '../browser/types.ts';
import { XinuError, withMore } from '../errors.ts';
import { LOOKS } from '../engine/reconcile.ts';
import type { Action } from '../engine/types.ts';
import { isReserved } from '../tools/files/attachments.ts';
import type { ActionFacts, ToolContext } from '../tools/types.ts';
import { requireGoing } from '../tools/limits.ts';
import { nameOfFile } from './files.ts';
import { type Filled, fillPage } from './fill.ts';
import { linesFromRun } from './from-row.ts';
import { end, expire, idOf, isLapsed, layOut, letGo, requireSigned, set, sourcesIn } from './flow.ts';
import { type Said, outcomeOf } from './outcome.ts';
import { plainButton, untold } from './map.ts';
import { readChat, readPages, withButton, withNew } from './pages.ts';
import { type ErrandParts, keyOf } from './parts.ts';
import {
  type Stepped,
  type Submitted,
  controlFor,
  printOf,
  puzzleWords,
  keepOutcome,
  step,
  submit,
  unlessTakenBack,
} from './press.ts';
import { digestOfRecord, fieldsOf, tooMuch } from './sheet.ts';
import { answerWith, digestOfValue, draftLine, fileIn, shownOf, valueOf } from './sources.ts';
import { type Asked, type Instruction, type Who, begin } from './start.ts';
import { addToRelease, change, errandFor, findErrand, readErrand, releasesOf } from './store.ts';
import { ErrandTabs, type Look, click, refOf } from './tab.ts';
import { Chats, type Heard, type Told, theirsIn, wordsFor } from './chat.ts';
import { CHAT_PAGE, begun } from './talk.ts';
import type { SiteChoice } from '../browser/new-site.ts';
import { digestsOf, linesNow, signedLines } from './typed.ts';
import type { Control, Errand, KeptField, PageMap, Plan, PlanLine } from './types.ts';
import { lineFrom } from './meaning.ts';
import { keptOn, requireSamePlace, stateOf, undecided } from './verify.ts';
import { payloadOf } from './words-of.ts';
import { insideQuotes } from '../policy/outside-name.ts';

/** What a bot may say of one field. There is no way to give text that goes out unread: a draft waits for a signature. */
export interface LineArgs {
  field: string;
  answer?: string;
  file?: string;
  option?: string;
  blank?: true;
  draft?: string;
}
/** Of a chat: what the bot may tell there, by the name of it. */
export interface FactArgs {
  label: string;
  answer?: string;
  draft?: string;
}
export interface SayArgs {
  errandId: string;
  text?: string;
  /** The words that the owner has given or allowed on a card. */
  typed?: true;
}
export interface PlanArgs {
  errandId: string;
  facts?: FactArgs[];
  lines?: LineArgs[];
  /** Files that a page nobody has seen yet may ask for (rule 14). */
  files?: string[];
  /** Of a page with several buttons that go on or send: the one that is pressed, for the owner to read and sign. */
  buttons?: string[];
}
export interface OperateArgs {
  errandId: string;
  field: string;
  snapshotId: string;
  gesture: 'click' | 'key' | 'scroll' | 'type_line';
  ref?: string;
  key?: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Escape' | 'Tab' | 'Home' | 'End';
  direction?: 'up' | 'down';
}
export interface PressArgs {
  errandId: string;
  snapshotId: string;
  ref: string;
}
export type Release = 'fill' | 'operate' | 'step' | 'submit' | 'say';

/** What a look at the form came to. `account`: it is behind a sign-in of the owner there, and nobody is signed in now. */
export type Read =
  | { e: Errand; look: Look; why: string | null }
  | { e: Errand; signIn: { account: string } | { which: { account: string; label: string }[] } }
  /** Nothing that a bot does leads into it. */
  | { e: Errand; theirs: string };
type PagesRead = Awaited<ReturnType<typeof readPages>> & { lease: TabLease };

/** So often one form may want the owner to sign in before it is theirs. */
const MOST_SIGN_INS = 2;
/** So often an answer may bring questions that bring further ones. */
const MOST_ROUNDS = 4;
const isWaiting = (e: Errand): boolean => e.state === 'waiting_owner' || e.state === 'proposed';
const factOf = (label: string): string => `c${sha256Hex(label.trim().toLowerCase()).slice(0, 20)}`;
/** What may be told in a chat stands on its page of the sheet, each fact by its name. */
function withFacts(plan: Plan, facts: readonly FactArgs[]): Plan {
  if (plan.chat === undefined) throw new XinuError('invalid_argument', 'only a chat has facts to tell');
  const put = (k: Plan['pages'][number]): Plan['pages'][number] => {
    if (k.page !== CHAT_PAGE) return k;
    const all = new Map(k.fields.map((f) => [f.id, f]));
    for (const { label } of facts) {
      const id = factOf(label);
      all.set(id, {
        id,
        label: label.trim(),
        required: false,
        kind: 'long_text',
        origin: k.origin,
        value: '',
      });
    }
    return { ...k, fields: [...all.values()] };
  };
  return { ...plan, pages: plan.pages.map(put) };
}
/** What on this page is for the owner's own hands, whatever its buttons are. */
function theirs(map: PageMap, keepsLogins: boolean): string | null {
  if (map.wants === 'account' && !keepsLogins) return 'nothing here could keep the password of a new account';
  if (map.wants === 'card') return 'the page asks for the number of a card, which only the owner types in';
  if (map.wants === 'password') return 'the site wants a password changed, and only the owner does that';
  if (map.wants !== undefined && map.wants !== 'account') return 'the site wants the owner to sign in first';
  return untold(map);
}

/** The work on the forms, for the tool. Every rule of what may go out is in the parts that it calls. */
export class Errands {
  readonly #p: ErrandParts;
  readonly tabs: ErrandTabs;
  readonly #chats: Chats;
  /** Of each press in doubt, how often its page was looked at since. */
  readonly #looks = new Map<string, number>();

  constructor(p: ErrandParts) {
    this.#p = p;
    this.tabs = new ErrandTabs(p);
    this.#chats = new Chats(p, this.tabs);
  }
  mine(id: string, who: Who): Errand {
    return this.#p.store().readTx((r) => errandFor(r, id, who));
  }

  // -- Before the signature

  begin(a: Asked, who: Who, instruction: Instruction): Errand {
    return this.#p.store().tx((t) => begin(this.#p, t, a, who, instruction));
  }
  /**
   * Reads the form, once the owner has named its address. Nothing is typed (rules 4 and 5). A page that first wants the
   * owner to sign in is opened anew in their own account there, which code finds or makes and never signs in to (rule 30).
   */
  async read(id: string, ctx: ToolContext, account?: string): Promise<Read> {
    const p = this.#p;
    let e = this.mine(id, ctx);
    if (e.by === null || e.state !== 'planning')
      throw new XinuError('conflict', 'this form waits for something else', { state: e.state });
    if (account !== undefined && account !== e.plan.as?.account) e = this.#openAs(e, this.#named(e, account));
    try {
      const seen = await this.#readOnce(e, ctx);
      if (seen.look.map.wants !== 'sign_in' || e.plan.as !== undefined) return this.#took(id, seen);
      const choice = this.#choose(e, seen.look.map.origin);
      if (choice === null) return this.#took(id, seen);
      // The page of nobody in particular is of no use any more, and a run has only so many tabs.
      await this.tabs.close(e);
      if ('which' in choice) return { e, signIn: choice };
      e = this.#openAs(e, choice.account);
      return this.#took(id, await this.#readOnce(e, ctx));
    } catch (error) {
      if (!(error instanceof XinuError) || error.code !== 'needs_sign_in' || e.plan.as === undefined)
        throw error;
      const { as } = e.plan;
      const asked = as.asked + 1;
      e = p.store().tx((t) => change(t, id, p.clock.now(), { plan: { ...e.plan, as: { ...as, asked } } }));
      if (asked <= MOST_SIGN_INS) return { e, signIn: { account: as.account } };
      return {
        e,
        theirs: 'the site wants a sign-in again and again, so this form is the owner’s to fill in',
      };
    }
  }
  /**
   * In whose account a site is opened. Null: no bot can do anything about its sign-in, also where this build has no sites
   * to sign in to, and then the form is the owner's as it stands. So it is where a form leads on to the sign-in of a site
   * that they have no login at and did not write themselves.
   */
  #choose(e: Errand, origin: string): SiteChoice {
    try {
      return this.#p.browser().chooseSite(e.space, origin, { runId: e.runId, written: true });
    } catch (error) {
      if (error instanceof XinuError && error.code === 'unsupported') return null;
      throw error;
    }
  }
  /** The bot may name one of the accounts that the owner has at this very site, and no other one. */
  #named(e: Errand, account: string): string {
    const choice = this.#choose(e, e.origin);
    const all =
      choice === null ? [] : 'which' in choice ? choice.which.map((x) => x.account) : [choice.account];
    if (!all.includes(account)) throw new XinuError('not_found', 'there is no such account at this site');
    return account;
  }
  /** From here on what the form shows is the owner's own, wherever it is told. */
  #openAs(e: Errand, account: string): Errand {
    const p = this.#p;
    const labels = labelsOfTab({ as: { account }, space: e.space });
    return p
      .store()
      .tx((t) => change(t, e.id, p.clock.now(), { labels, plan: { ...e.plan, as: { account, asked: 0 } } }));
  }
  async #readOnce(e: Errand, ctx: ToolContext): Promise<PagesRead> {
    const lease = await this.tabs.open(e, ctx.signal);
    if (e.plan.chat === undefined) return { lease, ...(await readPages(this.#p, this.tabs, e, ctx.signal)) };
    try {
      return { lease, ...(await readChat(this.#p, this.tabs, e, ctx.signal)) };
    } catch (error) {
      // A run has only so many tabs, and this one leads nowhere.
      await this.tabs.close(e);
      throw error;
    }
  }
  #took(id: string, { lease, look, pages, isWhole, maps }: PagesRead): Read {
    const p = this.#p;
    const next = p.store().tx((t) => {
      const now = readErrand(t, id);
      if (now.state !== 'planning') throw new XinuError('conflict', 'the owner has closed it');
      const { fromRun } = now.plan;
      const given = new Set(now.plan.lines.map((l) => l.field));
      const more = fromRun === undefined ? [] : linesFromRun(sourcesIn(p, t, now), fromRun, pages, given);
      const { chat } = now.plan;
      const { talk } = look;
      const at = p.clock.now();
      const plan = {
        ...{ ...now.plan, pages, isWhole, at: look.map.page, lines: [...now.plan.lines, ...more] },
        ...(chat === undefined || talk === undefined
          ? {}
          : {
              chat: begun(chat, { talk, visit: look.facts.visit }, at, (s) => t.clean(s, now.threadId)),
            }),
      };
      return change(t, id, at, { plan, leaseId: lease.id });
    });
    const why =
      this.ownersPart(look) ?? maps.map((m) => this.#theirs(m)).find((x) => x !== null) ?? tooMuch(next.plan);
    return { e: next, look, why };
  }
  #theirs(map: PageMap): string | null {
    return theirs(map, this.#p.logins() !== null);
  }
  /** What nobody but the owner can do on this page, in words; null: the bot can go on. */
  ownersPart(look: Look, plan?: Errand['plan']): string | null {
    const { puzzle, controls } = look.map;
    const why = this.#theirs(look.map) ?? (plan === undefined ? null : tooMuch(plan));
    if (why !== null) return why;
    if (look.talk !== undefined) return theirsIn(look);
    // One that stands beside the fields comes last: everything else is filled in before it (rule 27).
    if (puzzle === 'wall') return 'the site shows a check that only the owner can pass';
    const goesOn = controls.some((c) => c.class !== 'order' || c.orders !== undefined);
    if (!goesOn && controls.length > 0) return 'the last press here changes a password, so it is the owner’s';
    return null;
  }
  /**
   * What is left on a page that is filled in and has a puzzle on it: the owner does the check and presses the button
   * themselves (K37). Nothing of ours touches the check, and nothing is pressed after it. Null: there is none.
   */
  puzzlePart({ map }: Look): string | null {
    return map.puzzle === 'embedded' ? puzzleWords(map) : null;
  }
  handOver(id: string, why: string, step: 'handed_over' | 'puzzle' = 'handed_over'): Errand {
    const p = this.#p;
    this.tabs.dropMade(id);
    return p.store().tx((t) =>
      end(p, t, readErrand(t, id), {
        ...{ state: 'handed_over', step, more: { outcome: { said: why } } },
      }),
    );
  }

  plan(
    { errandId, lines: given = [], facts = [], files, buttons = [] }: PlanArgs,
    who: Who,
  ): { e: Errand; problems: JsonObject[] } {
    const p = this.#p;
    return p.store().tx((t) => {
      let e = errandFor(t, errandId, who);
      if (!['planning', 'waiting_owner', 'running', 'refused_by_site'].includes(e.state))
        throw new XinuError('conflict', 'nothing can be planned for this form now', { state: e.state });
      const told = facts.map(({ label, ...a }) => ({ field: factOf(label), ...a }));
      if (told.length > 0) e = { ...e, plan: withFacts(e.plan, facts) };
      const lines = [...given, ...told];
      // What came with words for another model is not here for this run, and it is told nothing of it (R-736).
      const at = { runId: e.runId, threadId: e.threadId };
      const isHidden = (sha256: string): boolean => isReserved(t, sha256, at);
      const parts = { ...sourcesIn(p, t, e), isHidden };
      const fields = new Map(fieldsOf(e.plan).map((x) => [x.field.id, x.field]));
      const mine = new Map(e.plan.lines.map((l) => [l.field, l]));
      const problems: JsonObject[] = [];
      for (const a of lines) {
        const f = fields.get(a.field);
        const line = f === undefined ? null : this.#lineOf(t, e, f, a);
        const got = f === undefined || line === null ? null : valueOf(parts, f, line);
        const why =
          f === undefined
            ? 'there is no such field on this form'
            : got === null
              ? 'say with exactly one of `answer`, `file`, `option`, `blank` and `draft` what goes there'
              : 'why' in got
                ? got.why
                : this.#isOwners(mine.get(a.field))
                  ? 'the owner has filled this in themselves'
                  : null;
        if (why !== null) problems.push({ field: a.field, why });
        else if (line !== null) mine.set(a.field, line);
      }
      const named = files?.map((sha256) => {
        if (isHidden(sha256) || fileIn(t, e.space, sha256) === null)
          throw new XinuError('not_found', 'there is no such file here');
        return { name: nameOfFile(t, e.threadId, sha256), sha256 };
      });
      let chosen = e.plan;
      for (const id of buttons) {
        const page = [...chosen.pages, ...chosen.more].find((k) => k.buttons.some((b) => b.id === id));
        const b = page?.buttons.find((x) => x.id === id);
        if (page === undefined || b === undefined || b.class === 'unknown')
          problems.push({
            button: id,
            why:
              b === undefined
                ? 'there is no such button on this form'
                : 'only the owner can say what it does: use `ask` with `control`',
          });
        else chosen = withButton(chosen, page.page, b, { isPressed: true });
      }
      const plan = {
        ...{ ...chosen, lines: [...mine.values()] },
        ...(named === undefined ? {} : { files: named.slice(0, 20) }),
      };
      return { e: change(t, e.id, p.clock.now(), { plan }), problems };
    });
  }
  #isOwners(l: PlanLine | undefined): boolean {
    return l?.source.kind === 'owner' || (l?.source.kind === 'option' && l.source.bot !== true);
  }
  #lineOf(r: Parameters<typeof fileIn>[0], e: Errand, f: KeptField, a: LineArgs): PlanLine | null {
    const given = [a.answer, a.file, a.option, a.blank, a.draft].filter((x) => x !== undefined).length;
    if (given !== 1) return null;
    if (a.blank !== undefined) return { field: f.id, source: { kind: 'blank', field: f.id } };
    if (a.option !== undefined)
      return { field: f.id, source: { kind: 'option', field: f.id, value: a.option, bot: true } };
    if (a.draft !== undefined) return draftLine(this.#p.key.now(), f.id, a.draft);
    if (a.file !== undefined)
      return {
        field: f.id,
        source: {
          ...{ kind: 'file', name: nameOfFile(r, e.threadId, a.file), sha256: a.file },
          bytes: fileIn(r, e.space, a.file)?.bytes ?? 0,
        },
      };
    const known = answerWith(sourcesIn(this.#p, r, e), a.answer ?? '');
    if (known === null) throw new XinuError('not_found', 'the owner has approved no such answer');
    return lineFrom(f, known);
  }

  /** Puts the sheet before the owner, or one question about a control that nobody can place (rules 6, 11 and 13). */
  ask(id: string, who: Who, control?: string): Errand {
    const p = this.#p;
    return p.store().tx((t) => {
      const e = errandFor(t, id, who);
      if (control !== undefined) {
        const unclear = this.#unclear(e, control);
        if (e.state !== 'running' && e.state !== 'planning')
          throw new XinuError('conflict', 'nothing can be asked now', { state: e.state });
        return set(p, t, e, 'waiting_owner', 'class', { plan: { ...e.plan, unclear } });
      }
      if (
        !['planning', 'waiting_owner', 'running', 'refused_by_site'].includes(e.state) ||
        e.step === 'class'
      )
        throw new XinuError('conflict', 'there is nothing to sign now', { state: e.state });
      if (isLapsed(p, e)) throw new XinuError('conflict', 'the time for this form is over: open it anew');
      // A sheet says which button is pressed, so that is settled before it is laid out (rule 6).
      const [open] = undecided(e.plan);
      if (open !== undefined)
        throw new XinuError(
          'invalid_argument',
          open.buttons.some((b) => b.class !== 'unknown')
            ? `page ${open.page} has several buttons that go on or send: say with \`plan\` and \`buttons\` which one is pressed`
            : `nobody knows which button sends page ${open.page}: use \`ask\` with \`control\`, and the owner says what it does`,
        );
      return layOut(p, t, e);
    });
  }
  /** The control that the bot means: by its reference on the page that is open, or by its id on any page that was read. */
  #unclear(e: Errand, control: string): NonNullable<Errand['plan']['unclear']> {
    const map = this.tabs.last(e)?.map;
    const c = map?.controls.find((x) => x.ref === control || x.id === control);
    if (map !== undefined && c !== undefined) {
      if (c.class !== 'unknown') throw new XinuError('invalid_argument', `it is known: ${c.why}`);
      const { ref, label, why } = c;
      return {
        ...{ ref, label, why, page: map.page },
        fields: map.fields.map((f) => f.id),
        button: plainButton(c),
      };
    }
    const page = [...e.plan.pages, ...e.plan.more].findLast((k) => k.buttons.some((b) => b.id === control));
    const button = page?.buttons.find((b) => b.id === control);
    if (page === undefined || button?.class !== 'unknown')
      throw new XinuError('stale_reference', 'there is no such control on this page');
    const why = 'its word does not say what it does';
    const { id: ref, label } = button;
    return { ...{ ref, label, why, page: page.page }, fields: page.fields.map((f) => f.id), button };
  }

  /** The time of its sheet is over and nobody has signed. Null: it is not over. */
  lapse(id: string): Errand | null {
    const p = this.#p;
    return p.store().tx((t) => {
      const e = readErrand(t, id);
      return isWaiting(e) && isLapsed(p, e) ? expire(p, t, e) : null;
    });
  }

  // -- Releases

  /** What the policy judges of a release, from what was signed (rule 18). */
  facts(op: Release, args: unknown, ctx: ToolContext): ActionFacts {
    const p = this.#p;
    const { errandId } = args as { errandId: string };
    const e = this.mine(errandId, ctx);
    const { record } = e;
    const words = op === 'say' ? wordsFor(e, args as SayArgs) : '';
    if (record === undefined)
      throw new XinuError('approval_mismatch', 'the owner has signed nothing yet: use `ask`');
    const digest = digestOfRecord(record);
    const at = {
      kind: 'site',
      origin: e.origin,
      formDigest: e.formDigest,
      errandId: e.id,
      rev: e.rev,
      digest,
    };
    const { lines, n } = p.store().readTx((r) => {
      const now = requireSigned(p, r, errandId, at);
      const page = linesNow(p, r, now).filter((l) => l.page === now.plan.at);
      return { lines: page, n: (releasesOf(r, errandId).at(-1)?.n ?? 0) + 1 };
    });
    if (op === 'say') {
      const { ready } = e.plan.chat ?? {};
      // The owner has typed it, or has read it on a card and said that it goes.
      const isAllowed = (args as SayArgs).typed === true && ready !== undefined;
      const target = { ...at, page: CHAT_PAGE, fields: { message: digestOfValue('text', words) } };
      const said = [{ label: 'Message', value: words, source: { kind: 'draft' } }];
      return {
        ...{ subject: { kind: 'errand', digest }, risks: [], machine: 'host', account: null, target },
        payload: payloadOf(e, { does: 'Write in the support chat', lines: said }),
        // The owner may say of themselves what they like, and nobody holds their own words against a rule for bots. What
        // the bot words by itself no sheet has shown them, so something private in it asks as everywhere else.
        typed: isAllowed
          ? { origin: e.origin, text: ready.by === 'owner' ? '' : words, planned: true }
          : { origin: e.origin, text: words, worded: true },
        intentId: `errand:${e.id}:${n}`,
      };
    }
    let does = 'Fill in the form';
    let ordered: { orders: NonNullable<Control['orders']>; money: MoneyLines } | null = null;
    if (op === 'step' || op === 'submit') {
      const { snapshotId, ref } = args as PressArgs;
      const look = this.tabs.at(e, snapshotId);
      const { label, orders } = controlFor(look, ref, op === 'step' ? 'step' : 'final');
      does =
        op === 'step' ? `Go on with “${insideQuotes(label)}”` : `Send the form with “${insideQuotes(label)}”`;
      if (orders !== undefined) ordered = { orders, money: look.map.money };
    }
    const target = {
      ...{ ...at, page: e.plan.at, fields: digestsOf(lines) },
      ...(ordered === null ? {} : { orders: ordered.orders, money: ordered.money.digest }),
    };
    const text = lines.map((l) => (l.source.kind === 'file' ? '' : l.value)).join('\n');
    return {
      ...{ subject: { kind: 'errand', digest }, machine: 'host', account: null, target },
      // It is asked for as in the browser itself, whatever was ticked on the sheet (R-711).
      risks: ordered === null ? [] : [ordered.orders],
      payload: payloadOf(e, {
        ...{ does, lines: lines.filter((l) => l.value !== '') },
        ...(ordered === null ? {} : { costs: ordered.money }),
      }),
      // The owner has signed these very lines for this very site.
      typed: { origin: e.origin, text, planned: true },
      intentId: op === 'submit' ? `errand:${e.id}:final` : `errand:${e.id}:${n}`,
    };
  }

  /** The page of the form as it stands. One that was lost is opened anew only while nothing has gone out (rule 31). */
  async #page(e: Errand, ctx: ToolContext): Promise<Errand> {
    const p = this.#p;
    try {
      await this.tabs.look(e);
      return e;
    } catch (error) {
      if (!(error instanceof XinuError) || error.code !== 'not_found') throw error;
    }
    const isOut = p.store().readTx((r) => releasesOf(r, e.id).some((x) => x.kind !== 'fill'));
    if (isOut) {
      p.store().tx((t) => end(p, t, readErrand(t, e.id), { state: 'interrupted', step: 'interrupted' }));
      throw new XinuError(
        'not_found',
        'the page of this form was closed, and part of it had gone out: only the owner starts it again',
        { applied: false },
      );
    }
    const lease = await this.tabs.open(e, ctx.signal);
    return p.store().tx((t) => {
      const plan = { ...readErrand(t, e.id).plan, at: e.plan.pages[0]?.page ?? 1 };
      return change(t, e.id, p.clock.now(), { leaseId: lease.id, plan });
    });
  }

  /**
   * Types the lines of this page. An answer can bring further questions: those that are covered by what was signed are
   * answered as well, and `asks` says that the owner has to see one first (rule 14).
   */
  async fill(id: string, ctx: ToolContext): Promise<{ e: Errand; done: Filled; asks: boolean }> {
    requireGoing(ctx);
    let isBegun = false;
    const started = (): void => void (isBegun = true);
    try {
      const e = await this.#page(this.mine(id, ctx), ctx);
      return await this.#fillAll(e, ctx, started);
    } catch (error) {
      if (isBegun || !(error instanceof XinuError)) throw error;
      // The page was only read, or could not even be read: somebody may hold it.
      throw withMore(error, { applied: false });
    }
  }
  async #fillAll(
    e: Errand,
    ctx: ToolContext,
    started: () => void,
  ): Promise<{ e: Errand; done: Filled; asks: boolean }> {
    const [p, { id }] = [this.#p, e];
    for (let round = 1; ; round++) {
      const lines = p.store().readTx((r) => linesNow(p, r, this.mine(id, ctx)));
      const done = await fillPage(p, this.tabs, { e, lines, ctx, started });
      const { refused } = done;
      if (refused !== undefined)
        p.store().tx((t) => {
          keepOutcome(p, t, readErrand(t, id), { state: 'refused_by_site', said: refused }, keyOf(ctx));
        });
      const more = p.store().tx((t) => {
        const now = readErrand(t, id);
        if (now.state !== 'running') return null;
        const found = withNew(
          sourcesIn(p, t, now),
          now,
          done.look.map,
          lines.map((l) => l.value),
        );
        if (found === null) return null;
        const next = change(t, id, p.clock.now(), { plan: found.plan });
        const added = linesNow(p, t, next).filter((l) => found.fields.includes(l.field));
        if (found.is === 'covered') addToRelease(t, id, keyOf(ctx), digestsOf(added));
        return found.is;
      });
      if (done.sendsItself === true || more !== 'covered' || round === MOST_ROUNDS)
        return { e: this.mine(id, ctx), done, asks: more === 'new' };
    }
  }

  /**
   * One gesture on a field that the page draws itself. It types the line or nothing (rule 15). A list that has come up is
   * worked by the look that showed it, so the page is not read anew before a choice in it is clicked.
   */
  async operate(a: OperateArgs, ctx: ToolContext): Promise<{ look: Look; outline: string; now: string }> {
    const p = this.#p;
    const e = this.mine(a.errandId, ctx);
    const lease = this.tabs.lease(e);
    const isInList = a.gesture === 'click' && a.ref !== undefined;
    const look = isInList ? this.tabs.at(e, a.snapshotId) : await this.tabs.look(e);
    const { map } = look;
    const snapshotId = isInList ? a.snapshotId : map.snapshotId;
    const f = map.fields.find((x) => x.id === a.field);
    const line = p
      .store()
      .readTx((r) => linesNow(p, r, e))
      .find((l) => l.field === a.field);
    if (f === undefined || line === undefined)
      throw new XinuError('invalid_argument', 'this field has no line on the sheet', { applied: false });
    if (f.isNew === true)
      throw new XinuError('policy_blocked', 'a new password is typed by `fill` alone', { applied: false });
    const { record } = e;
    if (record?.receives.includes(f.origin) !== true)
      throw new XinuError('policy_blocked', 'it is of a site that is not on the sheet', { applied: false });
    const own = refOf(map, f.id, line.value);
    const ref = isInList ? (a.ref ?? own) : own;
    if (ref !== own && ref !== f.ref)
      await this.#requireChoice(e, { ref, snapshotId }, shownOf(f, line.value));
    let act: BrowserAct;
    if (a.gesture === 'type_line') act = { kind: 'type', ref, text: line.value, replace: true };
    else if (a.gesture === 'scroll') act = { kind: 'scroll', ref, direction: a.direction ?? 'down' };
    else if (a.gesture === 'key') act = { kind: 'key', ref, key: a.key ?? 'ArrowDown' };
    else act = click(ref);
    await p.browser().press(lease, snapshotId, act, {
      check: async (now) => {
        requireGoing(ctx);
        p.store().readTx((r) => signedLines(p, r, e.id, ctx.approved?.target ?? {}));
        const is = await this.tabs.again(e, now);
        requireSamePlace(e, record, is);
        if (is.controls.some((c) => c.ref === ref) || now.class === 'sign')
          throw new XinuError('policy_blocked', 'this would send something');
      },
      to: record.receives,
      signal: ctx.signal,
    });
    const next = await this.tabs.look(e);
    const state = stateOf(
      { ...next.map, fields: next.map.fields.filter((x) => x.id === f.id) },
      [line],
      () => undefined,
    );
    // Taken last, since the references of the choices that have come up are those of this look.
    const { outline, snapshotId: seen } = await this.tabs.choices(e);
    return {
      look: { ...next, map: { ...next.map, snapshotId: seen } },
      outline,
      now: state[0]?.now ?? 'empty',
    };
  }
  /** Beside the field itself only the choice of an open list that says what the line says can be clicked. */
  async #requireChoice(e: Errand, at: { ref: string; snapshotId: string }, wanted: string): Promise<void> {
    const no = (why: string): never => {
      throw new XinuError('policy_blocked', why, { applied: false });
    };
    if (!this.tabs.isChoice(e, at.ref)) no('this is no choice of a list that is open');
    const said = await this.#p.browser().text(this.tabs.lease(e), at);
    const plain = (s: string): string => s.replace(/\s+/g, ' ').trim();
    if (plain(said.text) !== plain(wanted)) no('this is not the choice on the sheet');
  }

  step(a: PressArgs, ctx: ToolContext): Promise<Stepped> {
    const e = this.mine(a.errandId, ctx);
    return step(this.#p, this.tabs, { e, snapshotId: a.snapshotId, ref: a.ref, is: 'step', ctx });
  }
  submit(a: PressArgs, ctx: ToolContext): Promise<Submitted> {
    const e = this.mine(a.errandId, ctx);
    return submit(this.#p, this.tabs, { e, snapshotId: a.snapshotId, ref: a.ref, is: 'final', ctx });
  }
  listen(id: string, ctx: ToolContext): Promise<Heard> {
    const e = this.mine(id, ctx);
    if (e.state === 'running' && e.plan.at !== CHAT_PAGE)
      throw new XinuError(
        'conflict',
        'the chat is not open yet: fill in the form before it if there is one, and open it with `step`',
      );
    return this.#chats.listen(e.id, ctx);
  }
  async say(a: SayArgs, ctx: ToolContext): Promise<Told> {
    const e = this.mine(a.errandId, ctx);
    if (e.plan.at !== CHAT_PAGE)
      throw new XinuError('conflict', 'the chat is not open yet', { applied: false });
    return this.#chats.say(e.id, a, ctx);
  }
  /** What was to lead on has sent the form, and the site says so. */
  keep(id: string, said: Said, key: string): void {
    const p = this.#p;
    p.store().tx((t) => {
      const at = p.clock.now();
      keepOutcome(p, t, { ...change(t, id, at, { pressedAt: at }) }, said, key);
    });
  }
  /** Reads the tab as it stands, and never loads it again: a page that is asked for once more can send once more. */
  async lookup(op: string, a: Action): Promise<'applied' | 'not_applied' | 'unknown'> {
    const p = this.#p;
    const e = p.store().readTx((r) => findErrand(r, idOf(a)));
    if (e === null) return 'unknown';
    // The site had answered before the daemon ended.
    if (e.pressId === a.id && e.state === 'accepted') return 'applied';
    if (e.pressId === a.id && e.state === 'refused_by_site') return 'not_applied';
    if (op !== 'submit') return 'unknown';
    // The page went with an earlier process, whose hold on it is given back.
    if (!this.tabs.has(e)) {
      letGo(p, e);
      return 'unknown';
    }
    const looks = (this.#looks.get(a.id) ?? 0) + 1;
    this.#looks.set(a.id, looks);
    const found = await this.#lookLate(e);
    if (found === 'unknown' && looks < LOOKS) return found;
    this.#looks.delete(a.id);
    // Nobody looks there any more. An answer that was found lets it go with the end that it brings.
    if (found === 'unknown') letGo(p, e);
    return found;
  }
  async #lookLate(e: Errand): Promise<'applied' | 'unknown'> {
    const p = this.#p;
    try {
      const look = await this.tabs.look(e);
      const found = outcomeOf(look, {
        ...{
          sent: keptOn(e.plan, e.plan.at).flatMap((x) => x.fields.map((f) => f.id)),
          receives: e.record?.receives ?? [],
        },
        before: this.tabs.before(e),
      });
      const said = await unlessTakenBack(p, { e }, look, found);
      if (said.state !== 'accepted') return 'unknown';
      const { reference } = said;
      p.store().tx((t) =>
        change(t, e.id, p.clock.now(), {
          ...{ outcome: { said: said.said } },
          ...(reference === undefined ? {} : { reference }),
        }),
      );
      return 'applied';
    } catch {
      return 'unknown';
    }
  }

  async close(id: string, who: Who): Promise<Errand> {
    const p = this.#p;
    const was = this.mine(id, who);
    // What was agreed in a chat stands nowhere else once its window is gone.
    const isTalk = was.state === 'running' && was.plan.at === CHAT_PAGE;
    const after = isTalk ? await printOf(p, this.tabs, was) : undefined;
    const e = p.store().tx((t) => {
      const now = errandFor(t, id, who);
      if (now.state === 'pressed' || now.state === 'accepted' || now.state === 'unconfirmed')
        throw new XinuError('conflict', 'it has gone out already, so it stays on the list', {
          state: now.state,
        });
      const proof = after === undefined ? {} : { more: { proof: { ...now.proof, after } } };
      return now.state === 'closed' ? now : end(p, t, now, { state: 'closed', step: 'closed', ...proof });
    });
    await this.tabs.close(e);
    return e;
  }
}
