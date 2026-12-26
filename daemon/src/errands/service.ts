import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Action } from '../engine/types.ts';
import type { ActionFacts, ToolContext } from '../tools/types.ts';
import { requireGoing } from '../tools/limits.ts';
import { nameOfFile } from './files.ts';
import { type Filled, fillPage } from './fill.ts';
import { end, layOut, requireSigned, set, sourcesIn } from './flow.ts';
import { type Said, outcomeOf } from './outcome.ts';
import { readPages } from './pages.ts';
import type { ErrandParts } from './parts.ts';
import { type Stepped, type Submitted, controlFor, keepOutcome, step, submit } from './press.ts';
import { digestOfRecord, fieldsOf } from './sheet.ts';
import { answerWith, fileIn, ownLine, valueOf } from './sources.ts';
import { type Asked, type Who, begin } from './start.ts';
import { change, errandFor, findErrand, readErrand, releasesOf } from './store.ts';
import { ErrandTabs, type Look, click, refOf } from './tab.ts';
import { digestsOf, linesNow } from './typed.ts';
import type { Errand, KeptField, PlanLine } from './types.ts';
import { lineFrom } from './meaning.ts';
import { stateOf } from './verify.ts';
import { payloadOf } from './words-of.ts';

/** What a bot may say of one field. There is no way to give text that goes out unread: a draft waits for a signature. */
export interface LineArgs {
  field: string;
  answer?: string;
  file?: string;
  option?: string;
  blank?: true;
  draft?: string;
}
export interface PlanArgs {
  errandId: string;
  lines?: LineArgs[];
  /** Files that a page nobody has seen yet may ask for (rule 14). */
  files?: string[];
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
export type Release = 'fill' | 'operate' | 'step' | 'submit';

/** The work on the forms, for the tool. Every rule of what may go out is in the parts that it calls. */
export class Errands {
  readonly #p: ErrandParts;
  readonly tabs: ErrandTabs;

  constructor(p: ErrandParts) {
    this.#p = p;
    this.tabs = new ErrandTabs(p);
  }
  mine(id: string, who: Who): Errand {
    return this.#p.store().readTx((r) => errandFor(r, id, who));
  }

  // -- Before the signature

  begin(a: Asked, who: Who, from?: string): Errand {
    return this.#p.store().tx((t) => begin(this.#p, t, a, who, from));
  }
  /** Reads the form, once the owner has named its address. Nothing is typed (rules 4 and 5). */
  async read(id: string, ctx: ToolContext): Promise<{ e: Errand; look: Look }> {
    const p = this.#p;
    const e = this.mine(id, ctx);
    if (e.by === null || e.state !== 'planning')
      throw new XinuError('conflict', 'this form waits for something else', { state: e.state });
    const lease = await this.tabs.open(e, ctx.signal);
    const { look, pages, isWhole } = await readPages(p, this.tabs, e, ctx.signal);
    const next = p.store().tx((t) => {
      const now = readErrand(t, id);
      if (now.state !== 'planning') throw new XinuError('conflict', 'the owner has closed it');
      const plan = { ...now.plan, pages, isWhole, at: look.map.page };
      return change(t, id, p.clock.now(), { plan, leaseId: lease.id });
    });
    return { e: next, look };
  }
  /** What nobody but the owner can do on this page, in words; null: the bot can go on. */
  ownersPart(look: Look): string | null {
    const { wants, puzzle, controls } = look.map;
    if (wants === 'account') return 'the site wants a new account, and only the owner makes one';
    if (wants !== undefined) return 'the site wants the owner to sign in first';
    if (puzzle !== 'none') return 'the page has a check that only the owner can do';
    const goesOn = controls.some((c) => c.class !== 'order');
    if (!goesOn && controls.length > 0) return 'the last press here orders or pays, so it is the owner’s';
    return null;
  }
  handOver(id: string, why: string): Errand {
    const p = this.#p;
    return p.store().tx((t) =>
      end(p, t, readErrand(t, id), {
        ...{ state: 'handed_over', step: 'handed_over', more: { outcome: { said: why } } },
      }),
    );
  }

  plan({ errandId, lines = [], files }: PlanArgs, who: Who): { e: Errand; problems: JsonObject[] } {
    const p = this.#p;
    return p.store().tx((t) => {
      const e = errandFor(t, errandId, who);
      if (!['planning', 'waiting_owner', 'running', 'refused_by_site'].includes(e.state))
        throw new XinuError('conflict', 'nothing can be planned for this form now', { state: e.state });
      const parts = sourcesIn(p, t, e);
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
        if (fileIn(t, e.space, sha256) === null)
          throw new XinuError('not_found', 'there is no such file here');
        return { name: nameOfFile(t, e.threadId, sha256), sha256 };
      });
      const plan = {
        ...{ ...e.plan, lines: [...mine.values()] },
        ...(named === undefined ? {} : { files: named.slice(0, 20) }),
      };
      return { e: change(t, e.id, p.clock.now(), { plan }), problems };
    });
  }
  #isOwners(l: PlanLine | undefined): boolean {
    return l?.source.kind === 'owner' && l.draft !== true;
  }
  #lineOf(r: Parameters<typeof fileIn>[0], e: Errand, f: KeptField, a: LineArgs): PlanLine | null {
    const given = [a.answer, a.file, a.option, a.blank, a.draft].filter((x) => x !== undefined).length;
    if (given !== 1) return null;
    if (a.blank !== undefined) return { field: f.id, source: { kind: 'blank', field: f.id } };
    if (a.option !== undefined)
      return { field: f.id, source: { kind: 'option', field: f.id, value: a.option } };
    if (a.draft !== undefined) return { ...ownLine(f.id, a.draft), draft: true };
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
        const c = this.tabs.last(e)?.map.controls.find((x) => x.ref === control);
        if (c === undefined) throw new XinuError('stale_reference', 'there is no such control on this page');
        if (c.class !== 'unknown') throw new XinuError('invalid_argument', `it is known: ${c.why}`);
        if (e.state !== 'running' && e.state !== 'planning')
          throw new XinuError('conflict', 'nothing can be asked now', { state: e.state });
        const unclear = { ref: c.ref, label: c.label, why: c.why };
        return set(p, t, e, 'waiting_owner', 'class', { plan: { ...e.plan, unclear } });
      }
      if (
        !['planning', 'waiting_owner', 'running', 'refused_by_site'].includes(e.state) ||
        e.step === 'class'
      )
        throw new XinuError('conflict', 'there is nothing to sign now', { state: e.state });
      if (e.plan.limit.until <= p.clock.now())
        throw new XinuError('conflict', 'the time for this form is over: open it anew');
      return layOut(p, t, e);
    });
  }

  // -- Releases

  /** What the policy judges of a release, from what was signed (rule 18). */
  async facts(op: Release, args: unknown, ctx: ToolContext): Promise<ActionFacts> {
    const p = this.#p;
    const { errandId } = args as { errandId: string };
    const e = this.mine(errandId, ctx);
    const { record } = e;
    if (record === undefined)
      throw new XinuError('approval_mismatch', 'the owner has signed nothing yet: use `ask`');
    const digest = digestOfRecord(record);
    const at = { kind: 'site', origin: e.origin, formKey: e.formKey, errandId: e.id, rev: e.rev, digest };
    const { lines, n } = p.store().readTx((r) => {
      const now = requireSigned(p, r, errandId, at);
      const page = linesNow(p, r, now).filter((l) => l.page === now.plan.at);
      return { lines: page, n: (releasesOf(r, errandId).at(-1)?.n ?? 0) + 1 };
    });
    let does = 'Fill in the form';
    if (op === 'step' || op === 'submit') {
      const { snapshotId, ref } = args as PressArgs;
      const { label } = controlFor(this.tabs.at(e, snapshotId), ref, op === 'step' ? 'step' : 'final');
      does = op === 'step' ? `Go on with “${label}”` : `Send the form with “${label}”`;
    }
    const target = { ...at, page: e.plan.at, fields: digestsOf(lines) };
    const text = lines.map((l) => (l.source.kind === 'file' ? '' : l.value)).join('\n');
    return {
      ...{ subject: { kind: 'errand', digest }, risks: [], machine: 'host', account: null, target },
      payload: payloadOf(e, { does, lines: lines.filter((l) => l.value !== '') }),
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

  async fill(id: string, ctx: ToolContext): Promise<{ e: Errand; done: Filled }> {
    const p = this.#p;
    requireGoing(ctx);
    const e = await this.#page(this.mine(id, ctx), ctx);
    const lines = p.store().readTx((r) => linesNow(p, r, e));
    const done = await fillPage(p, this.tabs, { e, lines, ctx, started: () => undefined });
    return { e: this.mine(id, ctx), done };
  }

  /** One gesture on a field that the page draws itself. It types the line or nothing (rule 15). */
  async operate(a: OperateArgs, ctx: ToolContext): Promise<{ look: Look; outline: string; now: string }> {
    const p = this.#p;
    const e = this.mine(a.errandId, ctx);
    const lease = this.tabs.lease(e);
    const { map } = await this.tabs.look(e);
    const f = map.fields.find((x) => x.id === a.field);
    const line = p
      .store()
      .readTx((r) => linesNow(p, r, e))
      .find((l) => l.field === a.field);
    if (f === undefined || line === undefined)
      throw new XinuError('invalid_argument', 'this field has no line on the sheet', { applied: false });
    if (e.record?.receives.includes(f.origin) !== true)
      throw new XinuError('policy_blocked', 'it is of a site that is not on the sheet', { applied: false });
    const ref = refOf(map, f.id, line.value);
    let act: Parameters<ReturnType<ErrandParts['browser']>['press']>[2];
    let { snapshotId } = map;
    if (a.gesture === 'type_line') act = { kind: 'type', ref, text: line.value, replace: true };
    else if (a.gesture === 'scroll') act = { kind: 'scroll', ref, direction: a.direction ?? 'down' };
    else if (a.gesture === 'key') act = { kind: 'key', ref, key: a.key ?? 'ArrowDown' };
    else if (a.ref === undefined || a.ref === f.ref) act = click(f.ref);
    else {
      // Beside the field itself only the choice that says what the line says can be clicked.
      snapshotId = a.snapshotId;
      const said = await p.browser().text(lease, { snapshotId, ref: a.ref });
      if (said.text.replace(/\s+/g, ' ').trim() !== line.value.replace(/\s+/g, ' ').trim())
        throw new XinuError('policy_blocked', 'this is not the choice on the sheet', { applied: false });
      act = click(a.ref);
    }
    await p.browser().press(lease, snapshotId, act, {
      check(now) {
        requireGoing(ctx);
        if (map.controls.some((c) => c.ref === ref) || now.class === 'sign')
          throw new XinuError('policy_blocked', 'this would send something');
        return Promise.resolve();
      },
      signal: ctx.signal,
    });
    const look = await this.tabs.look(e);
    const state = stateOf({ ...look.map, fields: look.map.fields.filter((x) => x.id === f.id) }, [line]);
    // Taken last, since the references of the choices that have come up are those of this look.
    const { outline, snapshotId: seen } = await p.browser().snapshot(lease);
    return {
      look: { ...look, map: { ...look.map, snapshotId: seen } },
      outline,
      now: state[0]?.now ?? 'empty',
    };
  }

  step(a: PressArgs, ctx: ToolContext): Promise<Stepped> {
    const e = this.mine(a.errandId, ctx);
    return step(this.#p, this.tabs, { e, snapshotId: a.snapshotId, ref: a.ref, is: 'step', ctx });
  }
  submit(a: PressArgs, ctx: ToolContext): Promise<Submitted> {
    const e = this.mine(a.errandId, ctx);
    return submit(this.#p, this.tabs, { e, snapshotId: a.snapshotId, ref: a.ref, is: 'final', ctx });
  }
  /** What was to lead on has sent the form, and the site says so. */
  keep(id: string, said: Said): void {
    const p = this.#p;
    p.store().tx((t) => {
      const at = p.clock.now();
      keepOutcome(p, t, { ...change(t, id, at, { pressedAt: at }) }, said);
    });
  }
  /** Reads the tab as it stands, and never loads it again: a page that is asked for once more can send once more. */
  async lookup(op: string, a: Action): Promise<'applied' | 'not_applied' | 'unknown'> {
    if (op !== 'submit') return 'unknown';
    const p = this.#p;
    const e = p.store().readTx((r) => findErrand(r, String(a.target['errandId'])));
    if (e === null || !this.tabs.has(e)) return 'unknown';
    try {
      const look = await this.tabs.look(e);
      const page = e.plan.pages.concat(e.plan.more).find((x) => x.page === e.plan.at);
      const said = outcomeOf(look, {
        ...{ sent: page?.fields.map((f) => f.id) ?? [], receives: e.record?.receives ?? [] },
      });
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
    const e = p.store().tx((t) => {
      const now = errandFor(t, id, who);
      if (now.state === 'pressed' || now.state === 'accepted' || now.state === 'unconfirmed')
        throw new XinuError('conflict', 'it has gone out already, so it stays on the list', {
          state: now.state,
        });
      return now.state === 'closed' ? now : end(p, t, now, { state: 'closed', step: 'closed' });
    });
    await this.tabs.close(e);
    return e;
  }
}
