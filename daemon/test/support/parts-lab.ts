import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HealthComponent } from '@xinu/proto';
import { ANTIGRAVITY } from '../../src/runtime/antigravity-plan/open.ts';
import { OUT, PARTS } from '../../src/parts.ts';
import { samePhone } from './same-phone.ts';
import { HostMemory } from './host-memory.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

const bot = () => says('Here I am.');
/** Without these no model is asked: the owner's words are kept, and the run says that nobody can answer it now. */
const ANSWERS: ReadonlySet<string> = new Set(['models']);
/**
 * How a part can be away: it fails while it is wired, it fails after that, when the others have all that it gives them, it
 * fails when it begins, or it is not there at all.
 */
export const WAYS = ['unwired', 'torn', 'broken', 'missing'] as const;
type Way = (typeof WAYS)[number];

/** The parts of this file of the table: the n-th of `of`, so that each file ends soon. */
export const share = (n: number, of: number): string[] => Object.keys(PARTS).filter((_, i) => i % of === n);

const rowOf = async (d: WholeDaemon, part: string): Promise<HealthComponent | undefined> => {
  const { components } = (await d.phone.call('GET', '/health')) as unknown as {
    components: HealthComponent[];
  };
  return components.find((c) => c.component === part);
};

/** The same data and the same phone in the next start. */
export async function next(
  t: TestContext,
  old: WholeDaemon,
  o: Parameters<typeof wholeDaemon>[2] = {},
  turns: Parameters<typeof wholeDaemon>[1] = bot,
): Promise<WholeDaemon> {
  await old.phone.sync();
  await old.stop();
  old.phone.cursor = Number(old.rows('SELECT max(seq) AS n FROM events')[0]?.['n']);
  const memory = HostMemory.from(old.mac.memory.kept());
  const d = await wholeDaemon(t, turns, {
    again: {
      ...{ root: old.root, secrets: Object.fromEntries(old.mac.secrets) },
      mac: { memory, vault: old.mac.vault },
    },
    ...o,
  });
  samePhone(old.phone, d.phone);
  return d;
}

/** What the owner said and what they were told, by its order. */
const messages = (d: WholeDaemon): string[] =>
  d.rows('SELECT id FROM messages ORDER BY n').map((m) => String(m['id']));
const ofPart = (d: WholeDaemon, part: string): string | undefined =>
  d.host.health().find((h) => h.module === part)?.state;

/** The start goes on without the part, a message is answered, and Health has one line about it. */
async function isAway(d: WholeDaemon, o: { part: string; way: Way; thread: string }): Promise<void> {
  const { part, way, thread } = o;
  const why = (): string => `${way} ${part}: ${d.lines.slice(-6).join('')}`;
  assert.equal(await d.host.need(part), 'off', why());
  assert.equal(ofPart(d, part), 'degraded', why());
  if (ANSWERS.has(part)) {
    const { runId } = (await d.phone.send(thread, 'Are you there?')) as { runId: string };
    assert.equal(d.rows('SELECT id FROM runs WHERE id = ?', runId).length, 1, why());
  } else assert.equal(await d.ask(thread, 'Are you there?'), 'succeeded', why());
  const row = await rowOf(d, part);
  assert.deepEqual([row?.state, row?.title], ['degraded', PARTS[part]], why());
  if (way === 'broken') assert.match(row?.detail ?? '', /is off: it failed with Error/);
  else assert.equal(row?.detail, OUT);
  assert.ok((row?.detail ?? '') !== '' && row?.detail?.includes('\n') === false, 'one line');
}

/** One test for each part, which is away in each of the ways, one start after the other, and then is there again. */
export function table(parts: readonly string[]): void {
  for (const part of parts) {
    // It is switched off until somebody asks for it.
    const has = part === 'importer' ? { importer: true as const } : {};
    test(`parts.away: without ${part} the daemon starts, answers and says so, and all is back at the next good start`, async (t) => {
      // Check a broken, enabled module here. The off case has its own whole-daemon test.
      if (part === 'antigravity-plan') {
        const was = ANTIGRAVITY.open;
        t.after(() => {
          ANTIGRAVITY.open = was;
        });
        ANTIGRAVITY.open = true;
      }
      let d = await wholeDaemon(t, bot, has);
      const thread = await d.thread();
      assert.equal(await d.ask(thread, 'Are you there?'), 'succeeded');
      for (const way of WAYS) {
        d = await next(t, d, { ...has, [way]: part });
        await isAway(d, { part, way, thread });
      }
      const kept = messages(d);
      d = await next(t, d, has);
      // Asked for, it begins at once. A clock that jumps would end its ten seconds before it has read a file.
      assert.equal(await d.host.need(part), 'ready', d.lines.slice(-6).join(''));
      assert.deepEqual(d.host.without(), []);
      const row = await rowOf(d, part);
      assert.notEqual(row?.state, 'degraded');
      const all = messages(d);
      assert.deepEqual(
        kept.filter((id) => !all.includes(id)),
        [],
        'nothing is lost',
      );
      assert.equal(
        await d.ask(await d.thread(), 'Are you all there?'),
        'succeeded',
        d.lines.slice(-6).join(''),
      );
    });
  }
}
