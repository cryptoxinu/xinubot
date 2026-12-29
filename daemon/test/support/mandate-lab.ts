import type { TestContext } from 'node:test';
import type {
  GrantBody,
  JsonObject,
  MandateBody,
  MandateChangeAnswer,
  MandateDraft,
  MandateOffer,
  MandateSelection,
  MandateView,
  MandatesAnswer,
  TermDraft,
} from '@xinu/proto';
import type { ModuleEntry } from '../../src/host.ts';
import { epochOf } from '../../src/engine/rows.ts';
import type { NewUsage, RunContext } from '../../src/engine/types.ts';
import type { DaemonModule, Host, PortMap } from '../../src/host.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { type Call, mail as mailTo, reply, send } from '../fakes/fixture-tools.ts';
import type { AtWork } from './engine-start.ts';
import { FakeDevices } from './devices.ts';
import { signSheet } from './mandates.ts';
import { type PolicyTest, policyStart } from './policy-start.ts';
import { type Signer, putItem, signLimit } from './signer.ts';

export const DAY = 24 * 60 * 60_000;
export const SAM = 'sam@known.example';
export const LEE = 'lee@known.example';
export const NEW = 'new@unknown.example';
const BALANCE = { modelDayMicro: 5_000_000, modelMonthMicro: 50_000_000 };

type Less = { baseRevision?: number } & JsonObject;
export interface MandateLab {
  p: PolicyTest;
  devices: FakeDevices;
  readonly m: PortMap['mandates'];
  /** A term for replies to these people in one thread of the mailbox. */
  thread(name: string, o?: Partial<TermDraft> & { to?: string[] }): TermDraft;
  /** A term for new mail to one person. */
  contact(handle: string, o?: Partial<TermDraft>): TermDraft;
  /** The calls that such terms are for. */
  replyIn(name: string, text?: string, to?: string[]): Call;
  mailTo(handle: string, text?: string): Call;
  stage(draft?: Partial<MandateDraft>): Promise<MandateOffer>;
  sign(
    offer: MandateOffer,
    o?: { by?: Signer; term?: Partial<GrantBody>; sheet?: Partial<MandateBody> },
  ): MandateSelection;
  confirm(...s: MandateSelection[]): Promise<MandateChangeAnswer[]>;
  /** Staged and signed. Answers its id. */
  made(draft?: Partial<MandateDraft>): Promise<string>;
  all(): Promise<MandatesAnswer>;
  view(id: string): MandateView;
  shrink(id: string, less: Less): Promise<MandateChangeAnswer>;
  stop(id: string): Promise<MandateChangeAnswer>;
  /** A run at work that is bound to this mandate, and that nobody attends unless it says so. */
  bound(id: string, o?: Parameters<PolicyTest['atWork']>[0]): Promise<AtWork>;
  answer(w: AtWork, call: Call): Promise<string>;
  limit(key: string, dollars: number): void;
}

/** A bot with accounts, limits of the system and a phone that signs: everything a mandate needs but its sheet. */
export async function mandateLab(
  t: TestContext,
  o: { wire?: (h: Host) => void; more?: (DaemonModule | ModuleEntry)[]; readOwner?: ReadOwner } = {},
): Promise<MandateLab> {
  const devices = new FakeDevices();
  const p = devices.of(
    await policyStart(t, {
      wire(h) {
        devices.wire(h);
        o.wire?.(h);
      },
      ...(o.more === undefined ? {} : { more: o.more }),
      ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }),
    }),
  );
  let ops = 0;
  const op = (): string => `lab-${String(++ops).padStart(12, '0')}`;
  const base = { tool: 'fixture_send', operation: 'send' };
  const lab: MandateLab = {
    ...{ p, devices },
    get m() {
      return p.port('mandates');
    },
    thread: (name, { to = [SAM], ...more } = {}) => ({
      ...base,
      subject: { kind: 'conversation', account: p.mail, conversation: name, recipients: [...to].sort() },
      ...more,
    }),
    contact: (handle, more = {}) => ({
      ...base,
      subject: { kind: 'contact', account: p.mail, handle },
      ...more,
    }),
    replyIn: (name, text, to) => send(reply(p.mail, name, to), text),
    mailTo: (handle, text) => send(mailTo(p.mail, { to: [handle] }), text),
    stage: (draft = {}) => {
      const isNew = draft.mandateId === undefined && draft.pendingId === undefined && draft.everyday !== true;
      const whole: MandateDraft = {
        ...{ bot: 'primary', space: 'work' },
        ...(isNew
          ? { purpose: 'Answers Sam about lunch.', balance: BALANCE, add: [lab.thread('th-1')] }
          : {}),
        ...draft,
      };
      return p.route<MandateOffer>('POST /mandates/pending', { body: { clientOpId: op(), draft: whole } });
    },
    sign: (offer, { by = p.phone, ...more } = {}) => signSheet(by, offer, { now: p.clock.now(), ...more }),
    async confirm(...selections) {
      const body = { clientOpId: op(), selections };
      const { mandates } = await p.route<{ mandates: MandateChangeAnswer[] }>('POST /mandates/confirm', {
        body,
      });
      return mandates;
    },
    async made(draft) {
      const [done] = await lab.confirm(lab.sign(await lab.stage(draft)));
      if (done === undefined) throw new Error('nothing was signed');
      return done.mandateId;
    },
    all: () => p.route<MandatesAnswer>('GET /mandates'),
    view(id) {
      const found = p.read((r) => lab.m.view(r)).find((x) => x.mandateId === id);
      if (found === undefined) throw new Error('there is no such mandate');
      return found;
    },
    shrink: (id, { baseRevision = lab.view(id).revision, ...less }) =>
      p.route('POST /mandates/{id}/shrink', {
        params: { id },
        body: { clientOpId: op(), baseRevision, ...less },
      }),
    stop: (id) => p.route('POST /mandates/{id}/stop', { params: { id }, body: { clientOpId: op() } }),
    bound: (id, more = {}) => p.atWork({ mandate: id, attended: 0, source: 'automation', ...more }),
    answer: async (w, call) => (await p.judge(w.ctx, call)).answer,
    limit(key, dollars) {
      const [ceilingMicro, at, epoch] = [Math.round(dollars * 1_000_000), p.clock.now(), p.read(epochOf)];
      p.tx((t) =>
        putItem(t, {
          ...{ kind: 'limit', key, value: { ceilingMicro }, at, by: p.phone.deviceId },
          signature: signLimit(p.phone, { key, ceilingMicro, epoch, at }),
        }),
      );
    },
  };
  p.thread(); // in which the cards of the engine stand
  p.known(p.mail, SAM, LEE);
  for (const key of ['day', 'run']) lab.limit(key, 100);
  lab.limit('month', 1000);
  lab.limit('unattended_day', 100);
  return lab;
}

type Asks = Pick<RunContext, 'run' | 'budget'>;
export const usage = (costMicro: number): NewUsage => ({
  ...{ provider: 'p', model: 'm', input: 10, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
  ...{ requestBytes: 40, costMicro, estimated: false },
});
export const reserve = (c: Asks, amountMicro: number): ReturnType<Asks['budget']['reserve']> =>
  c.budget.reserve({ runId: c.run.id, stepId: 'stp_1', attempt: 1, amountMicro, priceVersion: 1 });
/** Holds an amount, or fails. */
export function hold(c: Asks, amountMicro: number): string {
  const got = reserve(c, amountMicro);
  if (!got.ok) throw new Error(`refused: ${got.limit}`);
  return got.id;
}
export const spend = (c: Asks, costMicro: number): void =>
  c.budget.settle(hold(c, costMicro), usage(costMicro));

/** Whether the owner has still to say that this device, which another one let in, is theirs. */
export const inQuestion = (p: PolicyTest, deviceId: string, is = true): void =>
  p.tx((t) => {
    t.prepare('UPDATE devices SET let_in_by = ?, vouched_at = ? WHERE id = ?').run([
      ...['dev_00000000000000000000000000', is ? null : p.clock.now(), deviceId],
    ]);
  });
