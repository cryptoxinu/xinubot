import type { Reader } from '../engine/rows.ts';
import { signedItem } from '../policy/signed-items.ts';
import { untyped } from './bundle.ts';
import { ConnectionError } from './oauth.ts';
import type { Parts } from './parts.ts';
import { beginning, descriptorOf, guideOf } from './registry.ts';
import { type Access, draftOf } from './renewal.ts';
import { changeRow, findRow, rowOf, stateOf } from './rows.ts';
import type { Account, GuideAnswer, OwnStep, SetupGuide, SetupStep } from './types.ts';

/** Both entries that the client file of Google holds. The app reads the file and shows neither. */
const FROM_FILE = ['client_id', 'client_secret'] as const;
/** Why the guide does not go on, and the step where it stands because of that. */
type NotYet = Pick<OwnStep, 'missing' | 'found'> & { at: number };

/** The guide that is open on this row, or null. */
export function openGuide(a: Account): { guide: SetupGuide; at: number } | null {
  const c = stateOf(a);
  const guide = guideOf(c.guide);
  return guide === undefined ? null : { guide, at: Math.min(c.setupStep ?? 0, guide.steps.length - 1) };
}
const entriesOf = (s: Extract<SetupStep, { kind: 'enter' }>): readonly string[] =>
  s.fromFile === undefined ? [s.entry] : FROM_FILE;

/** The set-up that is done once for a service (rules 13 and 14). Where it stands is in the row, for every device. */
export class Guides {
  readonly #p: Parts;
  readonly #access: Access;

  constructor(p: Parts, access: Access) {
    this.#p = p;
    this.#access = access;
  }

  /** Opens it where it was left. */
  begin(rootId: string, id: string): void {
    this.#p.store().tx((t) => {
      const a = findRow(t, rootId);
      if (a === null || a.state === 'removing' || stateOf(a).guide === id) return;
      changeRow(t, this.#p.clock, rootId, { connection: { guide: id, setupStep: 0 } });
    });
  }
  /**
   * Whether the service turns away the sign-in with this registration, for a guide that has it tried first. Then the guide
   * stands where the owner reads what to change. One that does not answer now is left to the sign-in itself.
   */
  async isTurnedAway(
    rootId: string,
    id: string | undefined,
    registration: Readonly<Record<string, string>>,
  ): Promise<boolean> {
    const guide = guideOf(id);
    if (guide?.triesFirst !== true) return false;
    try {
      if (((await guide.check?.(registration, this.#p.tokens)) ?? null) === null) return false;
    } catch (e) {
      if (!(e instanceof ConnectionError)) throw e;
      this.#p.log().error('connections.tried_first', e, { account: rootId });
      return false;
    }
    this.#p.store().tx((t) => {
      const a = findRow(t, rootId);
      if (a === null || a.state === 'removing') return;
      const setupStep = Math.max(
        0,
        guide.steps.findIndex((s) => s.kind === 'enter'),
      );
      // A connection that works keeps working, and says nothing of it.
      const reason = a.state === 'ok' ? {} : { reason: 'client_not_accepted' as const };
      changeRow(t, this.#p.clock, rootId, { connection: { guide: guide.id, setupStep, ...reason } });
    });
    return true;
  }

  /** Another account of the same service was set up meanwhile. A guide that repairs something stays. */
  drop(rootId: string): void {
    this.#p.store().tx((t) => {
      const a = findRow(t, rootId);
      if (a === null || openGuide(a) === null || stateOf(a).reason !== undefined) return;
      changeRow(t, this.#p.clock, rootId, { connection: { guide: undefined, setupStep: undefined } });
    });
  }

  /**
   * The owner says that the step before them is done. Steps that need nobody run by themselves then, and the answer is
   * where the guide stands.
   */
  async advance(rootId: string): Promise<GuideAnswer> {
    const p = this.#p;
    const row = (): Account => p.store().readTx((r) => rowOf(r, rootId));
    const open = openGuide(row());
    if (open === null) return { status: 'ready' };
    const { guide } = open;
    let { at } = open;
    let said: Pick<OwnStep, 'missing' | 'found'> = {};
    // The owner has been at the page of the first step; what follows it is looked at.
    for (let isFirst = true; at < guide.steps.length; isFirst = false) {
      const step = guide.steps[at];
      if (step === undefined) break;
      const met = await this.#look(row(), guide, step, { at, isFirst });
      if (met === 'waits') break;
      if (met !== 'done') {
        ({ at, ...said } = met);
        break;
      }
      at += 1;
    }
    const isDone = at >= guide.steps.length;
    p.store().tx((t) => {
      const now = findRow(t, rootId);
      if (now === null || stateOf(now).guide !== guide.id) return;
      const next = isDone ? { guide: undefined, setupStep: undefined, reason: undefined } : { setupStep: at };
      if (isDone || stateOf(now).setupStep !== at) changeRow(t, p.clock, rootId, { connection: next });
    });
    if (isDone) return { status: 'ready' };
    const own = await this.#ownPage(row(), guide.steps[at], at);
    return {
      ...{ status: 'step', step: { guide: guide.id, n: at + 1, of: guide.steps.length } },
      ...said,
      ...(own === undefined ? {} : { url: own }),
    };
  }

  async #look(
    a: Account,
    guide: SetupGuide,
    step: SetupStep,
    { at, isFirst }: { at: number; isFirst: boolean },
  ): Promise<'done' | 'waits' | NotYet> {
    switch (step.kind) {
      case 'open':
      case 'copy':
      case 'admin':
        return isFirst ? 'done' : 'waits';
      case 'sign':
        if (step.run === 'own') return (await this.#ownCheck(a, step, at)) === 'done' ? 'done' : 'waits';
        return this.#p.store().readTx((r: Reader) => signedItem(r, 'thing_setting', step.key)) === undefined
          ? 'waits'
          : 'done';
      case 'enter': {
        const { entered = {} } = await this.#p.bundles.read(a.id);
        if (entriesOf(step).every((x) => (entered[x] ?? '') !== '')) return 'done';
        return isFirst ? { missing: 'Nothing was pasted yet.', at } : 'waits';
      }
      case 'check':
        return step.run === 'registration'
          ? this.#tryRegistration(a, guide, at)
          : this.#ownCheck(a, step, at);
    }
  }

  /** What was entered becomes the registration of this account once the service knows it. Else it is asked for again. */
  async #tryRegistration(
    a: Account,
    guide: SetupGuide,
    at: number,
  ): Promise<'done' | { missing: string; at: number }> {
    const { entered = {} } = await this.#p.bundles.read(a.id);
    const wrong = (await guide.check?.(entered, this.#p.tokens)) ?? null;
    if (wrong === null) {
      await this.#p.bundles.change(a.id, ({ entered: typed = {}, ...b }) => ({ ...b, registration: typed }));
      return 'done';
    }
    await this.#p.bundles.change(a.id, untyped);
    const first = guide.steps.findIndex((s) => s.kind === 'enter');
    return { missing: wrong, at: first < 0 ? at : first };
  }

  async #ownCheck(
    a: Account,
    step: Extract<SetupStep, { kind: 'check' | 'sign' }>,
    at: number,
  ): Promise<'done' | NotYet> {
    const d = await descriptorOf(a);
    if (d === null) return { missing: 'This part of Xinu Bot is not there any more.', at };
    const asks = beginning(d, a);
    const { entered = {} } = await this.#p.bundles.read(a.id);
    const c =
      stateOf(a).inForce > 0 ? await this.#access.credentials(a.id, true) : draftOf({ entries: entered });
    if (step.run === 'own') {
      const { missing, found, at: back = at } = (await d.ownStep?.(a, c, at)) ?? {};
      if (missing === undefined && found === undefined) return 'done';
      return {
        ...{ at: back },
        ...(missing === undefined ? {} : { missing }),
        ...(found === undefined ? {} : { found }),
      };
    }
    return (await asks.health(a, c)) === null ? 'done' : { missing: `${d.name} did not answer.`, at };
  }

  /** A page that the service makes for this one set-up. */
  async #ownPage(a: Account, step: SetupStep | undefined, at: number): Promise<string | undefined> {
    if (step?.kind !== 'open' || step.run !== 'own') return undefined;
    const d = await descriptorOf(a);
    const { entered = {} } = await this.#p.bundles.read(a.id);
    return (await d?.ownStep?.(a, draftOf({ entries: entered }), at))?.url;
  }
}
