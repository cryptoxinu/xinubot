import type { TestContext } from 'node:test';
import type { HouseCard, HouseView, ProposedRule } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import type { DaemonModule, Host } from '../../../src/host.ts';
import type { UpRecord } from '../../../src/host/up.ts';
import { approvalsOf } from '../../../src/house/approvals.ts';
import { Authorities } from '../../../src/house/local/authority.ts';
import { HouseProgram } from '../../../src/house/local/program.ts';
import type { Ability, Value } from '../../../src/house/model.ts';
import { houseModule } from '../../../src/house/module.ts';
import { houseRulesModule } from '../../../src/house/rules/module.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { whyNotHandler } from '../../../src/house/rules/why-not.ts';
import { whyHandler } from '../../../src/house/rules/why.ts';
import type { Automation } from '../../../src/scheduler/automation.ts';
import type { FakeClock } from '../../support/fake-clock.ts';
import { rest } from '../../support/engine-start.ts';
import { MINUTE } from '../../support/scheduler-lab.ts';
import { enrol, newSigner } from '../../support/signer.ts';
import type { Reader } from '../../../src/engine/rows.ts';
import { NO_LABELS } from '../../support/temp-store.ts';
import { triggersLab } from '../../support/triggers-lab.ts';
import { FakeDriver, FakeHost, LAKE, oneMac, prt, putLake } from './fake-house.ts';
import { ownerOf } from './owner.ts';
import { lines } from './program.ts';

/** Berlin, rounded to a tenth of a degree. */
export const BERLIN = { label: 'Berlin', lat: 525, lon: 134, tz: 'Europe/Berlin' };

/** The real store, engine, policy, bots, scheduler and house, over things that a test moves. No model is there. */
export async function rulesLab(
  t: TestContext,
  has: (d: FakeDriver) => void,
  /** What the record of being up says. Without it nobody knows how long the server was away. */
  up?: Pick<UpRecord, 'known'>,
  /** What a test registers beside. */
  wire?: (h: Host) => void,
  there?: (d: FakeDriver) => void,
) {
  let lake: FakeDriver | null = null;
  let driver = null as FakeDriver | null;
  let host = null as FakeHost | null;
  /** The things and where the server is outlive the daemon. */
  let mark = 'home' as string | null;
  const log = lines();
  let authorities = null as Authorities | null;
  const signs = { open: () => () => undefined, ask: () => Promise.resolve(), hear: () => () => undefined };
  const house = (dir: Parameters<typeof houseModule>[0]['dir']): DaemonModule => {
    let own: DaemonModule | null = null;
    return {
      ...{ name: 'house', core: false, requires: ['toolRegistry', 'labels', 'connections'] },
      wire(h) {
        const clock = h.clock as FakeClock;
        if (driver === null) has((driver = new FakeDriver(clock)));
        const [drivers, keys] = [[driver], (authorities ??= new Authorities(clock))];
        host = new FakeHost(
          mark,
          clock,
          ({ stream }) => new HouseProgram({ stream, signs, drivers, clock, log, authorities: keys }),
        );
        own = houseModule({ dir, host });
        own.wire(h);
      },
      work: (h, attempt) => own?.work?.(h, attempt) ?? Promise.resolve(),
      stop: (ms) => own?.stop?.(ms) ?? Promise.resolve(),
    };
  };
  const lab = await triggersLab(
    t,
    {},
    {
      modules: (dir) => [house(dir), houseRulesModule()],
      // Nothing here has an account of a maker.
      wire(h) {
        h.provide('connections', { inSpace: () => [] } as never);
        if (up !== undefined) h.provide('upRecord', up);
        if (there !== undefined) {
          const clock = h.clock as FakeClock;
          const far = (lake ??= new FakeDriver(clock));
          if (far.parts.size === 0) there(far);
          const remote = new FakeHost(
            'lake',
            clock,
            ({ stream }) =>
              new HouseProgram({
                stream,
                signs,
                drivers: [far],
                clock,
                log,
                authorities: new Authorities(clock),
              }),
          );
          h.provide('nodes', oneMac(remote));
        }
        wire?.(h);
      },
    },
  );
  const { b } = lab;
  const the = <T>(x: T | null): T => {
    if (x === null) throw new Error('the house has not begun');
    return x;
  };
  const ready = async (): Promise<void> => {
    // A daemon begins its modules over a minute, and until this one has begun nobody looks at the clock for a rule.
    for (const name of ['house', 'houseRules', 'triggers'])
      if ((await b.f.host?.need(name)) !== 'ready') throw new Error(b.f.lines.join(''));
    await b.clock.advance(1_000);
    await rest();
  };
  await ready();
  b.tx((x) => b.port('house').confirm(x, 'home'));
  the(host).moves(mark);
  await ready();
  if (there !== undefined) {
    b.tx(putLake);
    b.port('house').homes.changed(LAKE);
    await b.port('house').homes.of(LAKE).keeper.settle();
    await b.port('house').find(LAKE);
  }
  await b.port('house').find();
  await b.clock.advance(31_000);
  b.tx((x) => x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]));
  const enrolled = (name: string): string => {
    const phone = newSigner(b.newId('dev'));
    b.tx((x) => {
      enrol(x, phone, { at: b.clock.now() });
      x.prepare("UPDATE devices SET kind = 'phone', name = ? WHERE id = ?").run([name, phone.deviceId]);
    });
    return phone.deviceId;
  };
  let owner = null as ReturnType<typeof ownerOf> | null;
  const thread = b.thread('personal');
  const view = (): HouseView => b.read((r) => b.port('house').view(r));
  const cards = <T>(kind: string): (T & { id: string; state: string })[] =>
    b.cards(kind).map((c) => ({ ...(c.body as unknown as T), id: c.id, state: c.state }));
  const houseCards = () => cards<HouseCard>('house');
  return {
    ...{ lab, b, thread, view, enrolled, houseCards },
    /** The owner sets a thing to Always, or widens its limits, with their signature. */
    chooses(n: number, name: string, choice: Parameters<ReturnType<typeof ownerOf>['signsChoice']>[2]): void {
      owner ??= ownerOf({
        ...{
          store: { tx: (f) => b.tx(f), readTx: (f) => b.read(f) },
          clock: b.clock,
          authorities: the(authorities),
        },
      });
      const by = owner.signsChoice(n, name, choice);
      b.tx((x) => b.port('house').edits.choose(x, parseSignedBody(by.body, ['house_choice']), by));
    },
    /** Xinu Host says to the program at home which keys of the owner are in force. */
    tellsKeys: (): void => the(authorities).hear({ approvals: b.read(approvalsOf) }),
    /** A talk that this device alone sees. */
    privateTalk(device: string): string {
      const id = b.thread('personal');
      b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([device, id]));
      return id;
    },
    /** The owner asks why something is as it is, or is not. Null: it is no such question. */
    asks(words: string, threadId = thread): HouseCard | null {
      const parts = { house: b.port('house'), talk: () => b.port('houseTalk'), now: () => b.clock.now() };
      const why = whyHandler({
        ...parts,
        ranBy: (r, id, there) => b.port('houseRules').ranBy(r, id, there),
      });
      const whyNot = whyNotHandler({ ...parts, automations: () => b.port('automations') });
      const runId = b.say(threadId, words);
      const message = { ...{ id: 'msg', words, threadId, runId }, ...{ bot: 'primary', space: 'personal' } };
      const context = {
        signal: new AbortController().signal,
        read: <T>(fn: (r: Reader) => T): T => b.read(fn),
      };
      const first = why(message, context);
      const answer = first === 'pass' ? whyNot(message, context) : first;
      if (answer === 'pass' || !('handled' in answer)) return null;
      b.tx((x) => answer.handled(x));
      return houseCards().at(-1) ?? null;
    },
    /** Of the other house. A lab without one has none. */
    lake: () => the(lake),
    get driver() {
      return the(driver);
    },
    get host() {
      return the(host);
    },
    /** What the things were asked, but for what they are asked when somebody looks. */
    acts: () => the(driver).asked.filter((a) => a.startsWith('act ')),
    is: (n: number, ability: Ability) =>
      view()
        .parts.find((p) => p.id === prt(n))
        ?.state.find((s) => s.ability === ability)?.value,
    log: () => b.read((r) => r.prepare('SELECT * FROM house_log ORDER BY id').all([])),
    lives: (): void => b.tx((x) => b.port('houseRules').place(x, BERLIN)),
    /** A bot has typed it. Nothing is on. */
    wishes(name: string, rule: HouseRule, trigger?: Automation['trigger'], threadId = thread) {
      const made = b.tx((x) =>
        b.port('houseRules').make(
          x,
          { name, rule, ...(trigger === undefined ? {} : { trigger }) },
          {
            ...{ bot: 'primary', space: 'personal', threadId, labels: NO_LABELS, provenance: 'bot' },
          },
        ),
      );
      if ('faults' in made) throw new Error(JSON.stringify(made.faults));
      const card = b.proposals('automation').at(-1);
      const shown = b.cards('proposal').at(-1)?.body['rule'] as unknown as ProposedRule;
      if (card === undefined) throw new Error('nothing waits for the owner');
      return { ...made, id: card.id, shown };
    },
    /** And the owner taps "Turn it on", without a signature. */
    async on(
      name: string,
      rule: HouseRule,
      trigger?: Automation['trigger'],
      threadId = thread,
    ): Promise<string> {
      const { id, slug } = this.wishes(name, rule, trigger, threadId);
      await b.accept(id, { plain: true });
      await rest();
      return slug;
    },
    /** A thing says it by itself, and what comes of it is done. */
    async tells(n: number, ability: Ability, value: Value, by?: 'switch' | 'maker'): Promise<void> {
      the(driver).tells(n, ability, value, by);
      await b.clock.advance(100);
      await rest();
      await b.clock.advance(100);
      await rest();
    },
    async passes(ms: number, step = ms): Promise<void> {
      await lab.pass(ms, step);
      await b.clock.advance(100);
      await rest();
    },
    async moves(to: string | null): Promise<void> {
      mark = to;
      the(host).moves(to);
      await b.clock.advance(1_000);
      await rest();
    },
    async dies(meanwhile = 0): Promise<void> {
      await b.crashWith(async () => b.clock.jump(meanwhile));
      await ready();
    },
    notices: () => cards<{ code: string; text: string }>('notice'),
    holds: (slug: string) => lab.stored(slug).holds.map((h) => h.cause),
  };
}
export type RulesLab = Awaited<ReturnType<typeof rulesLab>>;

/** The same with a record of being up. `away`: nobody knows it before a test says it. */
export async function awayLab(t: TestContext, has: (d: FakeDriver) => void) {
  const up: { known: NonNullable<UpRecord['known']> } = { known: { since: 0, away: null } };
  const l = await rulesLab(t, has, up);
  return {
    ...{ l, up },
    /** Somebody does it while nobody listens. */
    turns: (n: number, ability: Ability, value: Value): void => {
      const part = l.driver.parts.get(prt(n));
      if (part !== undefined) part.told[ability] = value;
    },
    isDown: async (ms: number): Promise<void> => {
      const from = l.b.clock.now();
      up.known = { since: 0, away: { from, until: from + ms } };
      await l.dies(ms);
      await l.passes(MINUTE / 2, 1_000);
    },
    left: (slug: string) => l.lab.all(slug).map((o) => [o.state, o.reason]),
  };
}
