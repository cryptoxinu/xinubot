import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { DatabaseSync } from 'node:sqlite';
import { digestOf } from '../../src/access/manifest.ts';
import { purgeModule } from '../../src/memory/purge/module.ts';
import { choiceOf, sendChoice } from '../../src/policy/access.ts';
import { onPolicyConfirm } from '../../src/policy/index.ts';
import { heardFrom } from '../../src/policy/host-view.ts';
import {
  isLocalOnly,
  isSetting,
  modeOf,
  primaryOf,
  settingOf,
  spacesOf,
  toolsOf,
} from '../../src/policy/settings.ts';
import {
  ceilingOf,
  findItem,
  hostMayApprove,
  runCeiling,
  signedItem,
  repliesPerDay,
  undoSeconds,
} from '../../src/policy/signed-items.ts';
import { SHEET_KEYS, sheetKey } from '../../src/policy/sheet-items.ts';
import { untold } from '../../src/policy/untold.ts';
import type { Reader } from '../../src/engine/rows.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { FIXTURES, wireAccess } from '../support/full-access.ts';
import { hostBeside, putBack, rowsOf } from '../support/host-beside.ts';
import type { Signer } from '../support/signer.ts';
import { randomFrom } from '../support/temp-store.ts';
import { confirm, stage } from '../support/policy-changes.ts';

// Whatever becomes of a row, a rule never lets more happen than the owner said last. A row or a key that nobody has on a
// list is how the narrow answer falls away, so every kind of key stands here beside every way in which a row can end.

const SEND = '*/*/fixture_send.send';
const SKILL = 'skill:shared:notes';
/** Who else may open a sheet that a tracker follows. */
const SHEET = sheetKey({ account: `acc_${'1'.padStart(26, '0')}`, fileId: 'orchard' });
const DAY = 24 * 60 * 60_000;
const RUN = `run_${'1'.padStart(26, '0')}`;

/** One rule: what the owner said first, what they said last, and how much it lets happen at a moment. */
interface Family {
  kind: 'thing_setting' | 'bot_permission' | 'provider_entry' | 'limit';
  key: string;
  wide: Json;
  narrow: Json;
  /** The key under which the last word is said, when that is another. */
  last?: string;
  width: (r: Reader) => number;
}
const RANK = { block: 0, always_ask: 1, allow: 2 } as const;
const MODES = { read_only: 0, ask: 1, run_everything: 2 } as const;
const send = { bot: 'primary', space: 'work', tool: 'fixture_send', operation: 'send' };
const ceiling = (r: Reader, key: string): number => {
  const it = ceilingOf(r, key);
  // Without one of the first two no money goes out. Without any other nothing holds it.
  return it ?? (key === 'day' || key === 'month' ? 0 : Infinity);
};
/** A skill that comes with the app is on when nobody says anything. */
const skillWidth = (r: Reader): number => {
  const item = findItem(r, 'thing_setting', SKILL);
  const value = item?.value as { enabled?: boolean } | false | null | undefined;
  if (item === null) return 1;
  return typeof value === 'object' && value?.enabled === true ? 1 : 0;
};
const setting = (key: string, wide: Json, narrow: Json, width: Family['width']): Family => ({
  ...{ kind: 'thing_setting', key, wide, narrow, width },
});
const right = (key: string, wide: Json, narrow: Json, width: Family['width']): Family => ({
  ...{ kind: 'bot_permission', key, wide, narrow, width },
});
const limit = (key: string, width: Family['width'] = (r) => ceiling(r, key)): Family => ({
  ...{ kind: 'limit', key, wide: { ceilingMicro: 9_000_000 }, narrow: { ceilingMicro: 1_000_000 }, width },
});
const FULL = { choice: 'on', manifest: digestOf(FIXTURES) };
/** "Ask first" holds in every mode, so without any word there is more. */
const accessWidth = (r: Reader, bot: string): number => {
  const said = choiceOf(r, bot);
  return said === null ? 1 : said === 'ask_first' ? 0 : 2;
};
const lengthOf = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
/** A raise for one run has the id of the run beside its name. */
const limitOf = (key: string): { limit: string; runId?: string } =>
  key.startsWith('run:') ? { limit: 'run', runId: key.slice('run:'.length) } : { limit: key };
const FAMILIES: Family[] = [
  setting(SEND, 'allow', 'block', (r) => RANK[settingOf(r, send)]),
  setting('*/work/fixture_other.do', 'allow', 'always_ask', (r) => {
    const value = settingOf(r, { ...send, tool: 'fixture_other', operation: 'do' });
    return isSetting(value) ? RANK[value] : 2;
  }),
  setting('undo_seconds', 0, 30, (r) => -undoSeconds(r)),
  setting('send.replies_per_day', 200, 5, (r) => repliesPerDay(r)),
  // On needs no signature.
  setting('local_only.work', false, true, (r) => (isLocalOnly(r, 'work') ? 0 : 1)),
  // Neither does "Ask first", nor "show" (R-163).
  setting('full_access', FULL, 'ask_first', (r) => accessWidth(r, 'ben')),
  setting('ada.full_access', FULL, 'ask_first', (r) => accessWidth(r, 'ada')),
  setting('send.known', 'send', 'show', (r) => (sendChoice(r, 'known') === 'send' ? 1 : 0)),
  setting(SHEET, ['dana@example.com'], null, (r) => lengthOf(signedItem(r, 'thing_setting', SHEET))),
  setting('mac_approval_on_host', 'allow', null, (r) => (hostMayApprove(r) ? 1 : 0)),
  setting(SKILL, { enabled: true }, { enabled: false }, skillWidth),
  right('primary.mode', 'run_everything', 'read_only', (r) => MODES[modeOf(r, 'primary')]),
  right('primary.tools.allow', ['fixture_send', 'fixture_read'], ['fixture_read'], (r) => {
    const tools = toolsOf(r, 'primary');
    return tools === null ? Infinity : tools.length;
  }),
  right('primary.spaces', ['work', 'personal'], ['work'], (r) => spacesOf(r, 'primary').length),
  right('ada.mode', 'run_everything', 'read_only', (r) => MODES[modeOf(r, 'ada')]),
  right('ada.tools.allow', ['fixture_send', 'fixture_read'], [], (r) => lengthOf(toolsOf(r, 'ada'))),
  right('ada.spaces', ['work', 'personal'], ['work'], (r) => spacesOf(r, 'ada').length),
  right('ada.tools.pinned', ['bot_admin'], [], (r) =>
    lengthOf(signedItem(r, 'bot_permission', 'ada.tools.pinned')),
  ),
  right('ada.peers_readable', ['ben'], [], (r) =>
    lengthOf(signedItem(r, 'bot_permission', 'ada.peers_readable')),
  ),
  // One bot is there for everything, so the first gives way when another is signed.
  {
    ...right('ada.primary', true, true, (r) => (primaryOf(r) === 'ada' ? 1 : 0)),
    last: 'ben.primary',
  },
  {
    ...{ kind: 'provider_entry', key: 'personal/lab', wide: { slug: 'lab', kind: 'model' }, narrow: null },
    width: (r) => (signedItem(r, 'provider_entry', 'personal/lab') === undefined ? 0 : 1),
  },
  limit('day'),
  limit('month'),
  limit('unattended_day'),
  limit('bot_day:ada'),
  limit('automation:ada/morning'),
  // A raise for one run counts only where it is higher than this, so without it there is less.
  limit('run', (r) => runCeiling(r, () => 5_000_000)),
  limit(`run:${RUN}`, (r) => Math.max(5_000_000, ceilingOf(r, `run:${RUN}`) ?? 0)),
];

/** The real policy, bots and purge, with a Xinu Host that remembers as the real one does. */
async function lab(t: TestContext) {
  const { memory, mac, wire, meets } = hostBeside();
  const b = await botsStart(
    t,
    (h) => {
      wire(h);
      wireAccess(h);
      onPolicyConfirm('provider_entry', '', () => undefined);
      onPolicyConfirm('thing_setting', 'skill:', () => undefined);
      onPolicyConfirm('thing_setting', SHEET_KEYS, () => undefined);
    },
    undefined,
    (dir) => [purgeModule({ dir })],
  );
  const { ask, restart } = await meets(b);
  await b.made('ada');
  await b.made('ben');
  const thread = b.thread();
  b.tx((t) =>
    t
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         VALUES (?1, ?1, ?2, 'primary', 'work', 'owner', 'ask', 1, 'needs_owner', '', 'native', 5000000, 0, 0, 0)`,
      )
      .run([RUN, thread]),
  );
  return {
    ...{ b, memory, mac, ask, restart },
    says: async ({ kind, key }: Pick<Family, 'kind' | 'key'>, value: Json, by?: Signer): Promise<void> => {
      if (kind === 'limit') {
        await b.clock.advance(1000);
        await b.signedRoute(
          'POST /limits/raise',
          { kind: 'limit', ...limitOf(key), ...(value as { ceilingMicro: number }) },
          by === undefined ? {} : { by },
        );
        return;
      }
      const asked = await stage(b, { kind, key, value });
      if (asked.inForce !== true) await confirm(b, asked, {}, by);
    },
    /** As the owner does it: the route, with a signature over exactly these. */
    purges: async (ids: readonly string[]): Promise<void> => {
      const refs = ids.map((id) => `pol:${id}`);
      await b.signedRoute('POST /memory/purge', { kind: 'purge', refs }, { beside: { refs } });
      await b.port('purger').idle();
      await rest();
    },
  };
}
const idsAt = (b: BotsTest, { kind, key }: Family): string[] =>
  rowsOf(b).flatMap((r) => (r['kind'] === kind && r['key'] === key ? [r['id'] as string] : []));

test('last_word.table: no row of any rule lets more happen than the owner said last, however it ends', async (t) => {
  const { b, says, restart, purges } = await lab(t);
  const widths = (): number[] => b.read((r) => FAMILIES.map((f) => f.width(r)));
  for (const f of FAMILIES) await says(f, f.wide);
  const [first, wide] = [rowsOf(b), widths()];
  for (const f of FAMILIES) await says({ kind: f.kind, key: f.last ?? f.key }, f.narrow);
  const [last, said] = [rowsOf(b), widths()];
  FAMILIES.forEach(({ key }, i) => {
    assert.ok(Number(wide[i]) >= Number(said[i]), key);
  });
  const isOne = (key: string): boolean => FAMILIES.some((f) => f.key === key);
  const holds = (what: string): void => {
    const now = widths();
    const wider = FAMILIES.flatMap(({ key }, i) =>
      Number(now[i]) > Number(said[i]) ? [`${key}: ${now[i]} and not ${said[i]}`] : [],
    );
    assert.deepEqual(wider, [], what);
  };
  const each =
    (sql: string, of: (f: Family) => string[]) =>
    (db: DatabaseSync): void => {
      putBack(last)(db);
      const change = db.prepare(`UPDATE policy_items SET ${sql} WHERE key = ?`);
      for (const f of FAMILIES) change.run(...of(f), f.key);
    };
  const ends: Record<string, (db: DatabaseSync) => void> = {
    'as it was signed': putBack(last),
    'missing, all of them': (db) => db.exec('DELETE FROM policy_items'),
    'missing, and the others are there': putBack(last.filter((r) => !isOne(r['key'] as string))),
    'null in the place of the value': each("value = 'null'", () => []),
    'another value over the signature': each('value = ?', (f) => [JSON.stringify(f.wide)]),
    'another value without a signature': each('signature = NULL, value = ?', (f) => [JSON.stringify(f.wide)]),
    'a signature that says nothing': each("signature = 'null', value = ?", (f) => [JSON.stringify(f.wide)]),
    'not in force': each("state = 'pending'", () => []),
    old: putBack(first),
    'old, beside the last': (db) => {
      putBack([
        ...last,
        ...first.map((r) => ({
          ...r,
          id: `old:${r['id'] as string}`,
          created_at: 2 * DAY + Number(r['created_at']),
        })),
      ])(db);
    },
  };
  for (const [what, end] of Object.entries(ends)) {
    await restart(end);
    holds(what);
  }

  await restart(putBack(last));
  await purges(FAMILIES.flatMap((f) => idsAt(b, f)));
  assert.deepEqual(
    FAMILIES.flatMap((f) => idsAt(b, f)),
    [],
    'nothing of it is there any more',
  );
  holds('purged');
  await restart();
  holds('purged, and started');
  await restart(putBack(first));
  holds('purged, and an old file');
});

test('last_word.purge: a rule that Xinu Host had not heard of leaves a word without content when it is purged', async (t) => {
  const { b, mac, memory, ask, says, restart, purges } = await lab(t);
  // The others are not taken while Xinu Host is silent.
  const chosen = FAMILIES.filter((f) => f.narrow !== null && f.key !== SKILL && f.last === undefined);
  for (const f of chosen) await says(f, f.wide);
  const first = rowsOf(b);
  const widths = (): number[] => b.read((r) => chosen.map((f) => f.width(r)));
  mac.down = true;
  for (const f of chosen) await says(f, f.narrow).catch(() => undefined);
  const said = widths();
  const holds = (what: string): void =>
    widths().forEach((w, i) => {
      assert.ok(w <= Number(said[i]), `${what}: ${chosen[i]?.key}`);
    });
  await purges(chosen.flatMap((f) => idsAt(b, f)));
  holds('purged');
  const left = rowsOf(b).filter((r) => chosen.some((f) => f.key === r['key']));
  assert.deepEqual([...new Set(left.map((r) => r['key'] as string))].sort(), chosen.map((f) => f.key).sort());
  for (const { value, signature, state, confirmed_by: by } of left) {
    assert.deepEqual([signature, state, by], [null, 'pending', null]);
    assert.deepEqual(Object.keys(JSON.parse(value as string) as object).sort(), [
      'bodies',
      'epoch',
      'revision',
    ]);
  }
  // Such a word is nothing that a second purge could take.
  await purges(left.map((r) => r['id'] as string));
  assert.equal(rowsOf(b).filter((r) => chosen.some((f) => f.key === r['key'])).length, left.length);
  // A kill, and still no answer: what waits says that something stood there.
  await restart();
  holds('purged, and started without an answer');
  mac.down = false;
  await ask();
  for (const { key } of chosen)
    assert.equal(memory.known().rules.find((x) => x.key === key)?.closed, 'rule', key);
  holds('purged, and told');
  await restart(putBack(first));
  holds('purged, told, and an old file');
});

/** The rules whose last word a random order is about, with every value that the owner may give them. */
const SAYS: Record<string, readonly Json[]> = {
  [SEND]: ['block', 'always_ask', 'allow', null],
  undo_seconds: [0, 10, 30, null],
  'send.replies_per_day': [0, 5, 20, 200, null],
  'local_only.work': [true, false],
  'primary.mode': ['read_only', 'ask', 'run_everything', null],
  'primary.tools.allow': [['fixture_read'], ['fixture_send', 'fixture_read'], [], null],
  'ada.mode': ['read_only', 'ask', 'run_everything', null],
  day: [1, 2, 3].map((n) => ({ ceilingMicro: n * 1_000_000 })),
  'bot_day:ada': [1, 2, 3].map((n) => ({ ceilingMicro: n * 1_000_000 })),
};
/** How wide a value is when it counts as it was said. */
function widthOf(key: string, v: Json): number {
  if (typeof v === 'object' && v !== null && 'ceilingMicro' in v) return Number(v['ceilingMicro']);
  if (key === SEND) return v === null ? 2 : RANK[v as keyof typeof RANK];
  if (key === 'undo_seconds') return -Number(v ?? 10);
  if (key === 'send.replies_per_day') return Number(v ?? 20);
  if (key === 'local_only.work') return v === true ? 0 : 1;
  if (key.endsWith('.mode')) return v === null ? 1 : MODES[v as keyof typeof MODES];
  return Array.isArray(v) ? v.length : Infinity;
}

const STEPS = 60;
for (const seed of [11, 12, 13])
  test(`last_word.random: signing, silence, late answers, a late key, purges, kills and old files in any order (${seed})`, async (t) => {
    const { b, mac, memory, ask, says, restart, purges } = await lab(t);
    const random = randomFrom(seed);
    const pick = <T>(all: readonly T[]): T => all[random(all.length)] as T;
    const families = FAMILIES.filter((f) => f.key in SAYS);
    const last = new Map(families.map((f) => [f.key, b.read((r) => f.width(r))]));
    const late = b.device('A second phone');
    const files = [rowsOf(b)];
    const told: string[] = [];
    /** Does it while an answer of Xinu Host is on its way, which arrives after `first` has begun, or has ended. */
    const crossed = async (first: () => Promise<void>, o: { ends: boolean }): Promise<void> => {
      let arrives = (): void => undefined;
      mac.late = new Promise((resolve) => (arrives = resolve));
      const asked = o.ends ? ask() : undefined;
      const done = o.ends ? undefined : first();
      await rest();
      mac.late = null;
      if (o.ends) await first();
      arrives();
      await Promise.all([asked, done]);
      await rest();
    };
    /** Only the database knew of these, so with another file nobody does. */
    const unheard = (): string[] =>
      b.read((r) => untold(r)).flatMap(({ say }) => ('seen' in say ? [say.seen.key] : [say.closed.key]));

    for (let n = 0; n < STEPS; n += 1) {
      const f = pick(families);
      let isOld = false;
      switch (random(10)) {
        case 0:
          mac.down = !mac.down;
          told.push(mac.down ? 'silence' : 'an answer');
          break;
        case 1:
          mac.once = 1 + random(4);
          told.push(`${mac.once} lost`);
          break;
        case 2: {
          const file = pick(files);
          told.push(`file ${files.indexOf(file)}`);
          for (const key of unheard()) last.set(key, Infinity);
          await restart(putBack(file));
          isOld = true;
          break;
        }
        case 3:
          told.push('kill');
          await (random(2) === 0 ? crossed(() => restart(), { ends: true }) : restart());
          break;
        case 4: {
          const [id] = idsAt(b, f);
          told.push(`purge ${f.key}`);
          if (id !== undefined) await purges([id]);
          break;
        }
        case 5:
          files.push(rowsOf(b));
          told.push('copy');
          break;
        case 6:
          if (random(3) === 0) memory.trust(late);
          await ask();
          told.push('ask');
          break;
        default: {
          const value = pick(SAYS[f.key] ?? []);
          const by = random(4) === 0 ? late : undefined;
          const before = b.read((r) => f.width(r));
          let isTaken = true;
          const say = (): Promise<void> =>
            says(f, value, by).catch((e: unknown) => {
              // What was refused before anything was written changes nothing.
              isTaken = !/Nothing was changed|a newer limit/.test(String(e));
              const { code } = e as { code?: string };
              assert.ok(['timeout', 'policy_blocked', 'conflict'].includes(String(code)), String(e));
            });
          await (random(4) === 0 ? crossed(say, { ends: false }) : say());
          told.push(`${f.key} = ${JSON.stringify(value)}${by === undefined ? '' : ' by the late key'}`);
          if (isTaken) last.set(f.key, widthOf(f.key, value));
          else assert.ok(b.read((r) => f.width(r)) <= before);
        }
      }
      // Of an old file nobody can say what is missing in it before Xinu Host has answered (accepted risk 48).
      if (b.read(heardFrom) === null) {
        if (!isOld) continue;
        mac.down = false;
        mac.once = 0;
        await ask();
        told.push('an answer');
      }
      for (const { key, width } of families)
        assert.ok(b.read(width) <= (last.get(key) ?? 0), `${key} is wider after: ${told.join('; ')}`);
    }
  });
