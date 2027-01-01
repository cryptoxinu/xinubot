import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Routing } from '../../src/bots/bot-file.ts';
import type { Roster } from '../../src/bots/roster.ts';
import type { Places } from '../../src/model-control/places.ts';
import { Resolver } from '../../src/model-control/resolver.ts';
import {
  AUTOMATIC,
  type Resolved,
  type Role,
  type Selection,
  type Where,
} from '../../src/model-control/types.ts';
import type { KnownKind, ModelFacts } from '../../src/models/facts.ts';
import { type PlanDoor, registerPlanDoor } from '../../src/models/plan-door.ts';
import type { ContextPolicy, ModelControl, ModelRef, PlanRuntime, Skipped } from '../../src/models/types.ts';
import type { Strength } from '../../src/models/vendor-list.ts';
import { registeringAs } from '../../src/registry.ts';
import { enrol, newSigner } from '../support/signer.ts';
import { DEVICE, NO_LABELS, tempStore, typed } from '../support/temp-store.ts';

// What a bot that is to be sparing takes for small and for hard work (R-736), with the real store and the real rule. The
// companies are made up; what they offer and what stands against it is said by each test.

const PLANS: Readonly<Record<string, PlanRuntime>> = { plan: 'claude', blind: 'antigravity' };
const door = (runtime: PlanRuntime, more: Partial<PlanDoor> = {}): PlanDoor =>
  ({
    ...{ runtime, program: () => ({ step: 'ready' }), signIn: () => ({ step: 'signed_in' }) },
    ...{ room: () => null, ...more },
  }) as unknown as PlanDoor;
registeringAs('doors of the test', () => {
  registerPlanDoor(door('claude'));
  // Its program never gets a value of the vault (R-728).
  registerPlanDoor(door('antigravity', { isWithoutVault: true }));
});

const PRICE: Readonly<Record<Strength, number>> = { small: 5, middle: 15, strong: 25, top: 100 };
/** One model of a sign-in: that of a plan costs nothing more. */
const kind = (profile: string, strength: Strength, more: Partial<KnownKind['info']> = {}): KnownKind => {
  const model = `${profile}-${strength}`;
  const isPlan = profile in PLANS;
  const dollars = PRICE[strength] * 1_000_000;
  return {
    ...{
      ref: { provider: profile, model, profile },
      name: model,
      family: null,
      goodFor: null,
      strength,
      isPlan,
    },
    vendor: { id: profile, name: profile, hasFamilies: false },
    price: isPlan ? null : { input: dollars / 5, cached: dollars / 50, output: dollars },
    info: { model, contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['images'], ...more },
  } as unknown as KnownKind;
};
const allOf = (profile: string): KnownKind[] =>
  (['small', 'middle', 'strong'] as const).map((s) => kind(profile, s));
const refOf = ({ ref }: KnownKind): ModelRef => ref;
const names = (found: Resolved): string[] => found.chain.map((r) => r.model);

const SUMMARY = 'Summarize this text for me in three lines, as it came in this morning.';
const BUG = 'Fix the bug in this function, which sometimes gives back nothing.';

interface Set {
  known: KnownKind[];
  routing?: Routing;
  /** What was chosen for the bot to talk with. Without it the choice is left to the task. */
  chosen?: KnownKind;
  /** What was chosen for the bot to look at pictures with. */
  eyes?: KnownKind;
  /** What stands against a model, whatever a talk holds or for what this one does. */
  out?: Skipped[] | ((policy: ContextPolicy) => Skipped[]);
  hasLeave?: boolean;
  isVaultRead?: boolean;
  said?: string;
}
function bench(t: TestContext, set: Set) {
  const s = tempStore(t);
  const { known, chosen, out = [] } = set;
  const routing = set.routing ?? { efficient: true };
  const phone = newSigner(DEVICE);
  const threadId = s.thread();
  const { runId } = s.store.tx((tx) => {
    enrol(tx, phone, { at: s.clock.now(), kind: 'phone' });
    return tx.acceptOwnerMessage({
      ...{ deviceId: DEVICE, clientOpId: 'one', threadId, proof: 'session:ses_of_the_phone' },
      blocks: typed(set.said ?? SUMMARY),
    });
  });
  const profiles = [...new Set(known.map((k) => k.ref.provider))];
  const control = {
    profiles: () =>
      profiles.map((p) => ({
        ...{ provider: p, profile: p, state: 'ok', usable: true },
        ...(p in PLANS ? { kind: 'plan_login', runtime: PLANS[p] } : { kind: 'endpoint' }),
      })),
    models: (p: string) => known.filter((k) => k.ref.profile === p).map((k) => k.info),
    runtimeOf: (ref: ModelRef) => PLANS[ref.provider] ?? null,
    choices: (chain: readonly ModelRef[], policy: ContextPolicy) =>
      chain.map((ref) => {
        const against = typeof out === 'function' ? out(policy) : out;
        const skipped = against.find((x) => x.ref.model === ref.model);
        return { ref, ...(skipped === undefined ? {} : { skipped }) };
      }),
  } as unknown as ModelControl;
  const facts = {
    all: () => known,
    vendors: () => [],
    vendorOf: (p: string) => known.find((k) => k.ref.profile === p)?.vendor ?? null,
    standing: () => ({ yes: 'named', forAutomatic: false }),
  } as unknown as ModelFacts;
  const choice: Selection = chosen === undefined ? AUTOMATIC : { refs: [refOf(chosen)], mode: 'fixed' };
  const eyes: Selection | null = set.eyes === undefined ? null : { refs: [refOf(set.eyes)], mode: 'fixed' };
  /** Of which single messages it was asked whether the owner has chosen a model for them. */
  const asked: string[] = [];
  const places = {
    read: (_: unknown, p: { scope: string; role: Role }) =>
      p.scope !== 'bot' ? null : p.role === 'talk' ? choice : p.role === 'vision' ? eyes : null,
    ofMessages: (_: unknown, ids: readonly string[]) => {
      if (ids.length === 1) asked.push(...ids);
      return null;
    },
  } as unknown as Places;
  const model = { ...routing, fallback: [] };
  const roster = { find: () => ({ file: { model } }) } as unknown as Roster;
  const resolver = new Resolver({
    ...{ clock: s.clock, places, roster: () => roster, control: () => control, facts: () => facts },
    leaveCovers: () => set.hasLeave === true,
    isVaultRead: () => set.isVaultRead === true,
    pool: { lined: (_, refs) => [...refs], held: () => null, instead: () => null },
  });
  const where: Where = { space: 'work', bot: 'main', threadId, runId };
  return {
    s,
    threadId,
    asked,
    /** What the work of the run itself is asked of. */
    own: (role: Role = 'talk'): Resolved =>
      s.store.readTx((r) => resolver.resolve(r, role, { ...where, itself: true })),
    /** What looks after the run is asked of: a judge, a second look. */
    beside: (role: Role): Resolved => s.store.readTx((r) => resolver.resolve(r, role, where)),
    change: (sql: string, ...more: string[]): void =>
      void s.store.tx((tx) => tx.prepare(sql).run([...more, runId])),
    /** So many tokens stood in the last answer of this talk. */
    holds: (tokens: number): void =>
      s.store.tx((tx) => {
        const by = { provider: 'plan', model: 'plan-strong', profile: 'plan' };
        tx.putMessage({
          ...{ threadId, runId, role: 'bot', source: 'bot', origin: 'agent' },
          blocks: [{ type: 'text', text: 'All of it stands here.' }],
          answeredBy: { ...by, name: 'plan-strong', work: 'strong' },
        });
        const step = s.newId('stp');
        tx.prepare(
          `INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, created_at, session_id)
           VALUES (?, ?, 1, 'model', '{}', 'done', 0, 0, 'of the test')`,
        ).run([step, runId]);
        tx.prepare(
          `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, provider, model, profile,
             input, cached_read, cache_write, output, units, request_bytes, cost_micro, estimated, created_at)
           VALUES ('use_1', ?, ?, 1, 'res_1', 'main', 'work', 'owner', 'plan', 'plan-strong', 'plan',
             ?, 0, 0, 0, '{}', 0, 0, 0, 0)`,
        ).run([runId, step, tokens]);
      }),
  };
}
/** The owner sends a picture while the run has not begun, so it is a part of what the run is asked. */
async function sendsPicture({ s, threadId }: ReturnType<typeof bench>): Promise<void> {
  const pixels = async function* (): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new TextEncoder().encode('the pixels'));
  };
  const about = { mediaType: 'image/jpeg', origin: 'owner', labels: NO_LABELS, maxBytes: 100 } as const;
  const { sha256: blob } = await s.blobs.put(pixels(), about);
  s.store.tx((tx) =>
    tx.acceptOwnerMessage({
      ...{ deviceId: DEVICE, clientOpId: 'two', threadId, proof: 'session:ses_of_the_phone' },
      blocks: [
        {
          ...{ type: 'attachment', blob, name: 'boat.jpg', mediaType: 'image/jpeg', size: 10 },
          inputKind: 'attached',
        },
      ],
    }),
  );
}

test('efficient.once: however much waits in a talk, one answer asks about each message once', (t) => {
  // Automatic looks at all of it, and asks besides whether a model for pictures could see.
  const x = bench(t, { known: allOf('plan'), eyes: kind('plan', 'strong') });
  x.s.store.tx((tx) => {
    for (let n = 0; n < 30; n += 1)
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `more_${n}`, threadId: x.threadId },
        ...{ proof: 'session:ses_of_the_phone', blocks: typed(SUMMARY) },
      });
  });
  assert.equal(x.own().outcome, 'ok');
  assert.equal(new Set(x.asked).size, 31);
  assert.equal(x.asked.length, 31, 'none of them twice');
});

test('efficient.small: simple work goes to a small model of the same plan, and the flagship stands behind it', (t) => {
  const known = allOf('plan');
  const found = bench(t, { known, chosen: kind('plan', 'strong') }).own();
  assert.deepEqual(names(found).slice(0, 2), ['plan-small', 'plan-strong']);
  assert.deepEqual(found.automatic, { work: 'small', because: 'because this is a simple task' });
  // What the owner reads says who it is and why.
  assert.equal(found.why, 'plan-small, because this is a simple task.');
});

test('efficient.hard: code, a review and what much hangs on stay with the one that was chosen', (t) => {
  for (const [said, because] of [
    [BUG, 'because this is work on code'],
    ['Do a security review of the sign-in, please.', 'because this is a review'],
    ['Is it wise to sign this lease for five years?', 'because much hangs on the answer'],
  ] as const) {
    const found = bench(t, { known: allOf('plan'), chosen: kind('plan', 'strong'), said }).own();
    assert.equal(names(found)[0], 'plan-strong', said);
    assert.equal(found.automatic?.because, because);
  }
});

test('efficient.off: without that wish a chosen model does all of the work, as before', (t) => {
  const x = bench(t, { known: allOf('plan'), chosen: kind('plan', 'strong'), routing: {} });
  assert.deepEqual(names(x.own()), ['plan-strong']);
  assert.equal(x.own().automatic, undefined);
});

test('efficient.paid: one that is paid by the request never does the work of a plan', (t) => {
  const plan = kind('plan', 'strong');
  const found = bench(t, { known: [plan, ...allOf('key')], chosen: plan }).own();
  assert.deepEqual(names(found), ['plan-strong'], 'its plan has nothing smaller');
});

test('efficient.judges: what looks after a run keeps the models that it had, for small work too', (t) => {
  const set = { known: allOf('plan'), chosen: kind('plan', 'strong'), hasLeave: true };
  const [sparing, before] = [bench(t, set), bench(t, { ...set, routing: {} })];
  for (const role of ['talk', 'background', 'write_out'] as const)
    assert.deepEqual(names(sparing.beside(role)), names(before.beside(role)), role);
  assert.equal(names(sparing.beside('talk'))[0], 'plan-strong');
  assert.equal(names(sparing.own())[0], 'plan-small', 'while the work itself is done by the small one');
  // Nobody writes to other people with less than the owner chose.
  assert.equal(names(sparing.own('write_out'))[0], 'plan-strong');
});

test('efficient.specialty: hard work goes to the agent that has a model for it, and small work to the nearest', (t) => {
  const known = [kind('blind', 'small'), ...allOf('plan')];
  assert.equal(names(bench(t, { known, said: BUG }).own())[0], 'plan-strong');
  assert.equal(names(bench(t, { known }).own())[0], 'blind-small');
});

test('efficient.vault: a talk that holds a value of the vault goes to nobody that never gets one', (t) => {
  const known = [kind('blind', 'small'), ...allOf('plan')];
  const found = bench(t, { known, isVaultRead: true }).own();
  assert.equal(names(found)[0], 'plan-small');
  assert.ok(!names(found).some((m) => m.startsWith('blind')), names(found).join());
});

test('efficient.pictures: with a picture only one that sees takes it', async (t) => {
  const known = [kind('plan', 'small', { capabilities: [] }), kind('plan', 'strong')];
  const x = bench(t, { known, chosen: kind('plan', 'strong') });
  assert.equal(names(x.own())[0], 'plan-small');
  await sendsPicture(x);
  assert.equal(names(x.own())[0], 'plan-strong');
});

/** The same models, of which none sees a picture. */
const blindOnes = (profile: string): KnownKind[] =>
  (['small', 'middle', 'strong'] as const).map((s) => kind(profile, s, { capabilities: [] }));

test('efficient.nobody: a picture that none of them can see goes to none of them, and the owner reads why', async (t) => {
  const x = bench(t, { known: blindOnes('plan') });
  assert.ok(x.own().chain.length > 0, 'without a picture they do the work');
  await sendsPicture(x);
  const found = x.own();
  assert.deepEqual([found.outcome, found.chain, found.now], ['not_allowed', [], undefined]);
  assert.match(found.why, /no model here that can see the picture\. Nobody else was asked/);
  // One that sees is enough, also one that is stronger than the work needs.
  const able = bench(t, { known: [...blindOnes('plan').slice(0, 2), kind('plan', 'strong')] });
  await sendsPicture(able);
  assert.deepEqual(names(able.own()), ['plan-strong']);
  // What the owner chose themselves is theirs, and no smaller one takes its place.
  const chosen = bench(t, { known: blindOnes('plan'), chosen: kind('plan', 'strong') });
  await sendsPicture(chosen);
  assert.deepEqual(names(chosen.own()), ['plan-strong']);
});

test('efficient.eyes: a model that was chosen for pictures looks for one that sees none only while it can be asked', async (t) => {
  const eyes = kind('key', 'middle');
  const blind = blindOnes('plan');
  const withPicture = async (set: Partial<Set>): Promise<Resolved> => {
    const x = bench(t, { known: [...blind, eyes], eyes, ...set });
    await sendsPicture(x);
    return x.own();
  };
  // It can be asked: a small one answers, and has the words of the other one for the picture.
  assert.equal(names(await withPicture({}))[0], 'plan-small');

  for (const why of ['paused', 'policy'] as const) {
    const out: Skipped[] = [{ ref: eyes.ref, why, detail: why }];
    const found = await withPicture({ out });
    assert.deepEqual([found.outcome, found.chain, found.now], ['not_allowed', [], undefined], why);
    assert.match(found.why, /no model here that can see the picture\. Nobody else was asked/);
    // Another one that sees is there for the talk, and answers itself.
    const able = await withPicture({ out, known: [...blind.slice(0, 2), kind('plan', 'strong'), eyes] });
    assert.deepEqual(names(able), ['plan-strong'], why);
  }
  // At its limit it is waited for, and no blind one goes on without it.
  const busy = await withPicture({ out: [{ ref: eyes.ref, why: 'cooling', detail: 'busy' }] });
  assert.ok(!names(busy).some((m) => m.startsWith('plan')), names(busy).join());
  assert.equal(busy.now, undefined);
});

test('efficient.eyes: one that sees nothing itself, or that only its own program uses, looks for nobody', async (t) => {
  // Of the same plan, so that the small one would be taken if the other one counted as its eyes.
  const own = kind('plan', 'strong');
  const plan = bench(t, { known: [...blindOnes('plan').slice(0, 2), own], eyes: own });
  assert.equal(names(plan.own())[0], 'plan-small');
  await sendsPicture(plan);
  assert.deepEqual(names(plan.own()), ['plan-strong'], 'it answers itself');

  const none = kind('key', 'middle', { capabilities: [] });
  const x = bench(t, { known: [...blindOnes('plan'), none], eyes: none });
  await sendsPicture(x);
  assert.deepEqual(x.own().chain, []);
});

test('efficient.eyes: what the talk holds counts for the one that would look too', async (t) => {
  const eyes = kind('key', 'middle');
  const out = ({ spaces }: ContextPolicy): Skipped[] =>
    spaces.includes('personal') ? [{ ref: eyes.ref, why: 'policy', detail: 'not for that space' }] : [];
  const x = bench(t, { known: [...blindOnes('plan'), eyes], eyes, out });
  await sendsPicture(x);
  assert.equal(names(x.own())[0], 'plan-small');
  x.change(
    'UPDATE threads SET labels = ? WHERE id = (SELECT thread_id FROM runs WHERE id = ?)',
    JSON.stringify({ ...NO_LABELS, spaces: ['personal'] }),
  );
  const found = x.own();
  assert.deepEqual([found.outcome, found.chain], ['not_allowed', []]);
  assert.match(found.why, /can see the picture/);
});

test('efficient.nobody: a value of the vault goes to none that never gets one, also when there is no other', (t) => {
  const known = allOf('blind');
  assert.ok(bench(t, { known }).own().chain.length > 0);
  const found = bench(t, { known, isVaultRead: true }).own();
  assert.deepEqual([found.outcome, found.chain], ['not_allowed', []]);
  assert.match(found.why, /no model here that is given what the vault holds/);
});

test('efficient.nobody: a talk that is longer than any of them can read goes to none of them', (t) => {
  const long = bench(t, { known: allOf('plan') });
  long.holds(250_000);
  const found = long.own();
  assert.deepEqual([found.outcome, found.chain], ['not_allowed', []]);
  assert.match(found.why, /no model here that can hold a talk as long as this one/);
  // One that can hold it is taken alone, and one that it just fits into shortens it first.
  const wide = kind('plan', 'strong', { contextTokens: 1_000_000 });
  const able = bench(t, { known: [...allOf('plan').slice(0, 2), wide] });
  able.holds(150_000);
  assert.deepEqual(names(able.own()), ['plan-strong']);
  const tight = bench(t, { known: allOf('plan') });
  tight.holds(150_000);
  assert.ok(tight.own().chain.length > 0);
});

test('efficient.judges: under Automatic too neither a judge nor what is written to others is made smaller', (t) => {
  const set = { known: allOf('plan'), hasLeave: true };
  const [sparing, before] = [bench(t, set), bench(t, { ...set, routing: {} })];
  // The work itself is made smaller, so the wish is in force.
  assert.deepEqual([names(sparing.own())[0], names(before.own())[0]], ['plan-small', 'plan-middle']);
  for (const role of ['talk', 'background', 'write_out'] as const)
    assert.deepEqual(names(sparing.beside(role)), names(before.beside(role)), role);
  assert.equal(names(sparing.beside('talk'))[0], 'plan-middle');
  assert.deepEqual(names(sparing.own('write_out')), names(before.own('write_out')));
  assert.notEqual(names(sparing.own('write_out'))[0], 'plan-small');
});

test('efficient.outside: with text of a stranger in the talk nothing moves to another company', (t) => {
  const known = [kind('plan', 'strong'), kind('blind', 'small')];
  const x = bench(t, { known, chosen: kind('plan', 'strong') });
  assert.equal(names(x.own())[0], 'blind-small');
  x.change(
    'UPDATE threads SET labels = ? WHERE id = (SELECT thread_id FROM runs WHERE id = ?)',
    JSON.stringify({ ...NO_LABELS, untrusted: true }),
  );
  assert.equal(names(x.own())[0], 'plan-strong');
});

test('efficient.kept: a bot that is kept to an agent spares only inside it, and one model alone does everything', (t) => {
  const known = [kind('blind', 'small'), ...allOf('plan')];
  const only = { profile: 'plan' };
  for (const said of [SUMMARY, BUG]) {
    const found = bench(t, { known, said, routing: { efficient: true, only } }).own();
    assert.ok(
      found.chain.every((r) => r.profile === 'plan'),
      names(found).join(),
    );
    assert.equal(names(found)[0], said === BUG ? 'plan-strong' : 'plan-small');
  }
  const one = { profile: 'plan', provider: 'plan', model: 'plan-strong' };
  assert.deepEqual(names(bench(t, { known, routing: { efficient: true, only: one } }).own()), [
    'plan-strong',
  ]);
});

test('efficient.leave: work that nobody waits for asks the plan only under a leave, and then says so', (t) => {
  const set = { known: [...allOf('plan'), ...allOf('key')], routing: { only: { profile: 'plan' } } };
  const alone = 'UPDATE runs SET attended = 0 WHERE id = ?';
  const without = bench(t, set);
  without.change(alone);
  const found = without.own();
  assert.deepEqual([found.outcome, found.chain], ['not_allowed', []], 'the paid one is not asked for it');
  assert.match(found.why, /nothing that you have signed lets this work use it without you/);
  const covered = bench(t, { ...set, hasLeave: true });
  covered.change(alone);
  assert.ok(covered.own().chain.length > 0);
  assert.ok(covered.own().chain.every((r) => r.profile === 'plan'));
});

test('efficient.out: a small one that is at its limit is passed over, and the chosen one answers', (t) => {
  const small = kind('plan', 'small');
  const out: Skipped[] = [{ ref: small.ref, why: 'cooling', detail: 'busy' }];
  const found = bench(t, {
    known: [small, kind('plan', 'strong')],
    chosen: kind('plan', 'strong'),
    out,
  }).own();
  assert.equal(found.now?.model, 'plan-strong');
});
