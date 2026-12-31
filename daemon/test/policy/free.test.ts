import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { FREE_OPERATIONS } from '../../src/policy/free-list.ts';
import { listFacts, storeAccessRule } from '../../src/policy/registries.ts';
import {
  registerFacts,
  registerStoreAccess,
  registerSubjectRule,
  setUnattendedGate,
} from '../../src/policy/index.ts';
import type { ProposedAction, StoreAccess } from '../../src/policy/types.ts';
import { folderSubjects } from '../../src/tools/files/files-write.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import type { Called } from '../../src/tools/types.ts';
import { mcp } from '../fakes/fixture-tools.ts';
import { OwnStores } from '../fakes/own-stores.ts';
import { type CoreTools, coreTools, words } from '../support/core-tools.ts';
import { type AtWork, until } from '../support/engine-start.ts';
import { other, ruleIds, table } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';

/** Each item of R-155 that goes to a store, with its rule. The change of a file is in `kept.test.ts`. */
const ITEMS: readonly [tool: string, op: string, rule: string][] = [
  ['mail', 'label', 'free.label'],
  ['mail', 'archive', 'free.archive'],
  ['mail', 'save_draft', 'free.draft'],
  ['things', 'add', 'free.todo'],
  ['bear', 'add', 'free.note'],
  ['bear', 'change', 'free.note'],
  ['calendar', 'create', 'free.event'],
  ['reminders', 'create', 'free.reminder'],
];
const PRIVATE: Partial<Labels> = { private: true, privateSources: ['mail:box'] };

interface Stores extends CoreTools {
  s: OwnStores;
  /** What the gate of a silent owner answers. */
  silent: { mayAct: boolean };
}
async function stores(t: TestContext, o: { reader?: false } = {}): Promise<Stores> {
  const silent = { mayAct: true };
  let account = '';
  const s = new OwnStores(() => account);
  const x = await coreTools(t, {
    more: (folder) => [documentsModule({ folder })],
    wire(h) {
      s.wire(h, o);
      setUnattendedGate(() => silent.mayAct);
    },
  });
  account = x.p.mail;
  return Object.assign(x, { s, silent });
}
let calls = 0;
/** The same call again and again ends a run, so each has a title of its own. */
const act = (x: Stores, w: AtWork, tool: string, op: string, more: JsonObject = {}): Promise<Called> =>
  x.call(w, tool, { op, store: 'my list', title: `Water the plants ${++calls}`, ...more });
const rulesOf = (x: Stores, c: Called): string[] => ruleIds(x.actionOf(c).decision);
const cards = (x: Stores): number => x.p.cards('approval').length;

test('free.items', async (t) => {
  for (const [name, taint] of [
    ['clean labels', false],
    ['private and untrusted', true],
  ] as const)
    await t.test(name, async (t) => {
      const x = await stores(t);
      const w = await x.p.atWork({ mode: 'ask' });
      if (taint) x.taint(w, PRIVATE);
      for (const [tool, op, rule] of ITEMS) {
        const c = await act(x, w, tool, op);
        assert.deepEqual([c.isError, c.wait], [false, undefined], words(c));
        const a = x.actionOf(c);
        // It went the way of every effect outside: a row, a second judgement, a receipt.
        assert.deepEqual([a.state, a.authorisedBy, a.receiptLevel], ['confirmed', 'policy', 'read_back']);
        assert.deepEqual([a.decision.answer, ruleIds(a.decision)], ['allow', [rule]]);
        assert.deepEqual(a.facts.store, { ref: 'my list', access: 'only_owner', version: '1' });
        assert.equal('store' in a.decision, false, 'the name of a place is content, a decision is not');
      }
      assert.deepEqual(
        x.s.writes.map((y) => y.op),
        ITEMS.map(([tool, op]) => `${tool}.${op}`),
      );
      assert.equal(x.s.reads, 2 * ITEMS.length, 'once when it is judged and once before it is written');
      for (let i = 0; i < 21; i++) assert.equal((await act(x, w, 'mail', 'label')).wait, undefined);
      assert.equal(cards(x), 0);
    });

  await t.test('an event that names somebody else is not one of them', async (t) => {
    const x = await stores(t);
    const w = await x.p.atWork();
    const c = await act(x, w, 'calendar', 'create', { attendees: ['sam@known.example'] });
    assert.equal(c.wait?.needs, 'approval');
    assert.deepEqual([rulesOf(x, c), x.s.writes], [['mode.ask'], []]);
  });

  await t.test('every operation on the list has a reader, or asks', async (t) => {
    await stores(t);
    const stated = new Set(listFacts().map((f) => f.tool));
    for (const tool of new Set(FREE_OPERATIONS.map((o) => o.split('.')[0] ?? ''))) {
      assert.ok(stated.has(tool), tool);
      assert.notEqual(storeAccessRule(tool), undefined, tool);
    }
    const y = await stores(t, { reader: false });
    const w = await y.p.atWork();
    const c = await act(y, w, 'reminders', 'create');
    assert.equal(c.wait?.needs, 'approval');
    assert.deepEqual(rulesOf(y, c), ['store.unknown']);
  });
});

test('free.ask_me', async (t) => {
  /** Each in a run of its own: one that waits for the owner starts nothing more, and refusals end it. */
  const forEach = async (
    x: Stores,
    expected: 'ask' | 'block',
    rule: RegExp,
    { taint, ...run }: { taint?: Partial<Labels> } & Record<string, string | number | object> = {},
    items = ITEMS,
  ): Promise<void> => {
    for (const [tool, op] of items) {
      const w = await x.p.atWork(run as Record<string, string | number>);
      if (taint !== undefined) x.taint(w, taint);
      const c = await act(x, w, tool, op);
      const name = `${tool}.${op}: ${words(c)}`;
      if (expected === 'ask') {
        assert.equal(c.wait?.needs, 'approval', name);
        assert.match(rulesOf(x, c).join(), rule, name);
      } else {
        assert.equal(c.isError, true, name);
        assert.match(words(c), rule, name);
      }
      await w.end();
    }
    assert.deepEqual(x.s.writes, []);
  };

  await t.test('"Ask me", in every mode and in any context', async (t) => {
    const x = await stores(t);
    for (const [tool, op] of ITEMS) x.p.item('thing_setting', `*/*/${tool}.${op}`, 'always_ask');
    await forEach(x, 'ask', /floor\.always_ask/);
    await forEach(x, 'ask', /floor\.always_ask/, { mode: 'run_everything' });
    await forEach(x, 'ask', /floor\.always_ask/, { taint: PRIVATE });
    for (const { body } of x.p.cards('approval')) assert.deepEqual(body['choices'], ['once', 'deny']);
  });
  await t.test('"Ask me" that was set after it was allowed', async (t) => {
    const x = await stores(t);
    const w = await x.p.atWork();
    x.s.answers = () => {
      // Between the first judgement and the dispatch.
      if (x.s.reads === 2) x.p.item('thing_setting', '*/*/reminders.create', 'always_ask');
      return Promise.resolve({ ref: 'my list', access: 'only_owner', version: '1' });
    };
    const c = await act(x, w, 'reminders', 'create');
    assert.equal(c.wait?.needs, 'approval');
    assert.deepEqual([x.s.writes, cards(x)], [[], 1]);
  });
  await t.test('a block', async (t) => {
    const x = await stores(t);
    for (const [tool, op] of ITEMS) x.p.item('thing_setting', `*/*/${tool}.${op}`, 'block');
    await forEach(x, 'block', /setting\.block/);
  });
  await t.test('a refusal that is remembered', async (t) => {
    const x = await stores(t);
    const w = await x.p.atWork();
    x.p.item('thing_setting', '*/*/reminders.create', 'always_ask');
    const c = await act(x, w, 'reminders', 'create');
    const { target } = x.actionOf(c);
    x.p.item('thing_setting', '*/*/reminders.create', null);
    const { exactTarget } = await import('../../src/policy/steps.ts');
    x.p.tx((t) =>
      t
        .prepare(
          `INSERT INTO denials (id, tool, operation, subject, created_at) VALUES ('d', 'reminders', 'create', ?, 0)`,
        )
        .run([JSON.stringify(exactTarget(target))]),
    );
    await w.end();
    const title = textAt(target, 'title');
    const again = await x.p.atWork();
    const refused = await act(x, again, 'reminders', 'create', { title });
    assert.match(words(refused), /denial\./);
    assert.deepEqual(x.s.writes, []);
  });
  await t.test('a bot that may only read, and one whose list does not name the tool', async (t) => {
    const x = await stores(t);
    await forEach(x, 'block', /mode\.read_only/, { mode: 'read_only' });
    x.p.item('bot_permission', 'primary.tools.allow', ['files', 'fixture_send']);
    await forEach(x, 'block', /bot_permission/);
  });
  await t.test('an account of the other space', async (t) => {
    const x = await stores(t);
    x.p.tx((t) => t.prepare("UPDATE accounts SET space = 'personal' WHERE id = ?").run([x.p.mail]));
    await forEach(x, 'ask', /floor\.crosses_spaces/);
  });
  await t.test('something of the other space in the context', async (t) => {
    const x = await stores(t);
    await forEach(x, 'ask', /floor\.crosses_spaces/, { taint: { spaces: ['personal'] } });
  });
  await t.test('a command line that had a word', async (t) => {
    const x = await stores(t);
    x.p.tx((t) => t.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([x.p.phone.deviceId]));
    await forEach(x, 'ask', /cli_cap/, { mode: 'run_everything' });
  });
  await t.test('nobody is there: for a day it goes on, after the silence it stops', async (t) => {
    const x = await stores(t);
    const w = await x.p.atWork({ attended: 0, source: 'automation' });
    assert.equal((await act(x, w, 'mail', 'label')).wait, undefined);
    assert.equal(x.s.writes.length, 1);
    x.s.writes.length = 0;
    // A calendar is not filled while nobody looks (R-608).
    const event = await act(x, w, 'calendar', 'create');
    assert.deepEqual([event.wait?.needs, rulesOf(x, event)], ['approval', ['mode.ask']]);
    await w.end();
    x.silent.mayAct = false;
    await forEach(x, 'block', /silence_limit/, { attended: 0, source: 'automation' });
  });
});

test('free.claims', async (t) => {
  const own: Partial<ProposedAction> = {
    ...{ reach: 'own', keepsEarlier: true, store: { ref: 'mine', access: 'only_owner', version: '1' } },
  };
  await t.test('a server and a tool that is not on the list say so of themselves', async (t) => {
    const { p, judge } = await table(t);
    for (const call of [mcp(p.server, { note: 'x' }, own), other(own)]) {
      const clean = await judge(call);
      assert.deepEqual([clean.answer, ruleIds(clean)], ['ask', ['mode.ask']], call.tool);
      const read = { ...NO_LABELS, ...PRIVATE, untrusted: true };
      const tainted = ruleIds(await judge(call, read, { mode: 'run_everything' }));
      assert.ok(tainted.includes('tight.untrusted') && tainted.includes('tight.disclosure'), tainted.join());
    }
  });
  await t.test('a server that takes the name of a tool on the list', async (t) => {
    const { p, judge } = await table(t);
    for (const tool of ['mcp:notes:create', 'mcp:notes', 'mcp:x:notes'])
      assert.deepEqual(ruleIds(await judge({ ...mcp(p.server, {}, own), tool, operation: 'create' })), [
        'mode.ask',
      ]);
  });
  await t.test('an operation of a listed tool that is not on the list', async (t) => {
    const x = await stores(t);
    const c = await act(x, await x.p.atWork(), 'calendar', 'respond');
    assert.equal(c.wait?.needs, 'approval');
    assert.deepEqual([rulesOf(x, c), x.s.reads], [['mode.ask'], 0]);
    assert.equal(x.actionOf(c).facts.store, undefined);
  });
  await t.test('who has access is what the reader says, never the tool', async (t) => {
    const x = await stores(t);
    x.s.shared.add('my list');
    const c = await act(x, await x.p.atWork(), 'reminders', 'create');
    assert.equal(c.wait?.needs, 'approval');
    assert.equal(x.actionOf(c).facts.store?.access, 'shared');
  });
  await t.test(
    'a change of a file that is not kept, is no plain document, is in no folder or carries a risk',
    async (t) => {
      const { judge } = await table(t, {
        wire() {
          registerFacts('files_write', '*', []);
          registerSubjectRule('files_write', '*', null, folderSubjects);
          registerStoreAccess('files_write', () =>
            Promise.resolve({ ref: 'mine', access: 'only_owner', version: '1' }),
          );
        },
      });
      const folderId = 'fld_01JZ0000000000000000000000';
      const file: Partial<ProposedAction> = {
        ...{ ...own, plain: true, tool: 'files_write', effect: 'external_effect' },
        ...{ target: { folderId }, subject: { kind: 'folder', folderId } },
      };
      const nowhere = { ...file, target: {}, subject: null };
      for (const operation of ['write', 'edit']) {
        assert.deepEqual(ruleIds(await judge(other({ ...file, operation }))), ['free.file']);
        for (const more of [{ ...file, keepsEarlier: false }, { ...file, plain: false }, nowhere]) {
          const d = await judge(other({ ...more, operation }));
          assert.deepEqual([d.answer, ruleIds(d).includes('free.file')], ['ask', false]);
        }
        const risky = await judge(other({ ...file, operation, risks: ['bulk_trash'] }));
        assert.deepEqual([risky.answer, ruleIds(risky).includes('free.file')], ['ask', false]);
      }
    },
  );
  await t.test('one that says it is about money needs a yes even when no reader is available', async (t) => {
    const { judge } = await table(t);
    const d = await judge(other({ reach: 'money' }));
    assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, ['once', 'deny']]);
    assert.ok(ruleIds(d).includes('hard.purchase'));
  });
});

test('free.effects_path', async (t) => {
  const sentence = (x: Stores): string => textAt(x.p.cards('approval').at(-1)?.body ?? {}, 'rule');

  await t.test('its own calendar, one shared before the write, and one of which nobody knows', async (t) => {
    const x = await stores(t);
    const w = await x.p.atWork();
    const plain = await act(x, w, 'calendar', 'create', { store: 'Home' });
    assert.equal(plain.wait, undefined, words(plain));
    assert.deepEqual([x.s.writes, cards(x)], [[{ op: 'calendar.create', store: 'Home' }], 0]);
    x.s.writes.length = 0;

    // Between the first judgement and the dispatch.
    x.s.reads = 0;
    x.s.answers = (target) => {
      const { answers } = x.s;
      if (x.s.reads === 2) x.s.shared.add('Team');
      x.s.answers = null;
      x.s.reads -= 1;
      const found = x.s.access(target);
      x.s.answers = answers;
      return found;
    };
    const late = await act(x, w, 'calendar', 'create', { store: 'Team' });
    assert.equal(late.wait?.needs, 'approval');
    x.s.answers = null;
    const rows = x.p.read((r) =>
      r.prepare('SELECT id FROM actions WHERE step_id = ? ORDER BY rowid').all([late.stepId]),
    );
    const [first, next] = rows.map((r) => x.p.action(String(r['id'])));
    assert.deepEqual([first?.state, first?.stateReason], ['superseded', 'stricter']);
    assert.deepEqual([first?.facts.store?.access, next?.facts.store?.access], ['only_owner', 'shared']);
    assert.deepEqual([next?.state, next?.digest], ['proposed', first?.digest]);
    assert.match(sentence(x), /Others can read "Team"/);

    x.s.answers = () => Promise.resolve({ ref: 'Club', access: 'unknown', version: '' });
    const w2 = await x.p.atWork();
    const unknown = await act(x, w2, 'calendar', 'create', { store: 'Club' });
    assert.equal(unknown.wait?.needs, 'approval');
    assert.match(sentence(x), /who else can read "Club"/);
    assert.deepEqual([x.s.writes, cards(x)], [[], 2]);

    // What the owner then signs, knowing who reads it, is written once.
    x.s.answers = null;
    await x.answer(w, late);
    assert.deepEqual(x.s.writes, [{ op: 'calendar.create', store: 'Team' }]);
  });

  await t.test('the card names the place also when the context asks already', async (t) => {
    const x = await stores(t);
    x.s.shared.add('my list');
    const w = await x.p.atWork();
    x.taint(w, PRIVATE);
    await act(x, w, 'reminders', 'create');
    assert.match(sentence(x), /tight\.untrusted.*Others can read "my list"/);
  });
});

test('free.reader_fails', async (t) => {
  const TOO_LONG = 5_001;
  const failures: Record<string, () => Promise<StoreAccess>> = {
    'throws at once': () => {
      throw new Error('no such list');
    },
    'answers with an error': () => Promise.reject(new Error('the service is away')),
    'never answers': () => new Promise(() => undefined),
    'answers something else': () => Promise.resolve({ access: 'mine' } as unknown as StoreAccess),
  };
  for (const [name, fails] of Object.entries(failures))
    for (const at of ['proposal', 'dispatch'] as const)
      await t.test(`it ${name}, at ${at}`, async (t) => {
        const x = await stores(t);
        const w = await x.p.atWork();
        const bad = at === 'proposal' ? 1 : 2;
        x.s.answers = () =>
          x.s.reads === bad
            ? fails()
            : Promise.resolve({ ref: 'my list', access: 'only_owner', version: '1' });
        const call = act(x, w, 'reminders', 'create');
        if (name === 'never answers') {
          await until('it is asked', () => x.s.reads === bad);
          await x.p.clock.advance(TOO_LONG);
        }
        const c = await call;
        assert.equal(c.wait?.needs, 'approval', words(c));
        assert.deepEqual([rulesOf(x, c), x.s.writes, cards(x)], [['store.unknown'], [], 1]);
      });
});

test('free.approved_then_shared', async (t) => {
  /** The owner has a card for something of their own, and signs it. */
  const signed = async (t: TestContext): Promise<{ x: Stores; w: AtWork; c: Called }> => {
    const x = await stores(t);
    x.p.item('thing_setting', '*/*/reminders.create', 'always_ask');
    const w = await x.p.atWork();
    const c = await act(x, w, 'reminders', 'create');
    assert.equal(c.wait?.needs, 'approval');
    return { x, w, c };
  };

  await t.test('nothing is written, and a new card says that others can read it', async (t) => {
    const { x, w, c } = await signed(t);
    const first = x.actionOf(c);
    x.s.shared.add('my list');
    const again = await x.answer(w, c);
    const next = x.actionOf(c);
    assert.deepEqual([x.s.writes, x.p.action(first.id).state], [[], 'superseded'], words(again));
    assert.notEqual(next.id, first.id);
    assert.deepEqual([next.state, next.facts.store?.access], ['proposed', 'shared']);
    assert.match(String(x.p.card(next.id).body.rule), /Others can read "my list"/);
    // That card says how it is, so its answer counts.
    await x.answer(w, c);
    assert.equal(x.s.writes.length, 1);
  });
  await t.test('others than those the owner saw', async (t) => {
    const { x, w, c } = await signed(t);
    x.s.shared.add('my list');
    await x.answer(w, c);
    x.s.version = 2;
    await x.answer(w, c);
    assert.deepEqual([x.s.writes, x.actionOf(c).state], [[], 'proposed']);
  });
  await t.test('also where the rules of now would let it go', async (t) => {
    const { x, w, c } = await signed(t);
    x.p.item('thing_setting', '*/*/reminders.create', null);
    x.p.tx((t) => t.prepare("UPDATE runs SET mode = 'run_everything'").run([]));
    x.p.item('bot_permission', 'primary.mode', 'run_everything');
    x.s.shared.add('my list');
    await x.answer(w, c);
    assert.deepEqual([x.s.writes, x.actionOf(c).state], [[], 'proposed']);
  });
  await t.test("a place that was shared and is the owner's alone now", async (t) => {
    const x = await stores(t);
    x.s.shared.add('my list');
    const w = await x.p.atWork();
    const c = await act(x, w, 'reminders', 'create');
    x.s.shared.clear();
    await x.answer(w, c);
    assert.equal(x.s.writes.length, 1);
  });
});
