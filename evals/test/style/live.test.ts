import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { textTokens } from '../../../daemon/src/prompt/estimate.ts';
import { systemClock } from '../../../daemon/src/clock.ts';
import { yamlFile } from '../../../daemon/test/support/yaml-file.ts';
import {
  ScriptedProvider,
  type Seen,
  type Turn,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { liveLab } from '../../live/models/lab.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { ASKS, passed, table, writeAll } from '../../live/style/drafts.ts';
import { join } from 'node:path';

const GOOD = new Map(
  Object.values(
    yamlFile<Record<string, { brief: string; text: string }[]>>(
      join(import.meta.dirname, '../../../daemon/test/fixtures/voices/recorded.yaml'),
    ),
  )
    .flat()
    .map(({ brief, text }) => [brief, text]),
);
const textIn = (s: Seen): string => s.blocks.map((b) => b.text ?? '').join('\n');
const goodFor = (s: Seen): string => GOOD.get(/^BRIEF (.*)$/m.exec(textIn(s))?.[1] ?? '') ?? '';
const says = (text: string, s: Seen): Turn => {
  const isNew = JSON.stringify(s.schema).includes('"subject"');
  return {
    events: [
      { text: JSON.stringify({ ...(isNew ? { subject: 'a short note' } : {}), text, missing: [] }) },
      { stop: 'end' },
    ],
  };
};

async function write(t: TestContext, answer: (s: Seen) => Turn, o: { cap?: number; most?: number } = {}) {
  const limits = { contextTokens: 200_000, maxOutputTokens: 16_000 };
  const model = { provider: 'fake', model: 'strong', ...limits, capabilities: [], bindsHistory: false };
  const script = new ScriptedProvider({ models: [model], turns: [], answer }, systemClock);
  const server = await wireServer(t, { script, clock: systemClock, provider: { anthropic: 'fake' } });
  const ledger = new Ledger({ capMicro: o.cap ?? 5_000_000, warnMicro: 5_000_000, warn: () => {} });
  const spec = {
    ...{ slug: 'fake', wire: 'anthropic' as const, baseUrl: server.baseUrl('anthropic') },
    ...{ prices: { strong: [4, 20] as [number, number] }, roles: { writing: 'strong' } },
    models: [{ id: 'strong', ...limits, capabilities: [], efforts: [] }],
  };
  const lab = await liveLab(t, { spec, key: 'a-key-of-the-test', ledger });
  assert.ok(lab.roles.writing !== undefined);
  return { r: await writeAll(lab, lab.roles.writing, ASKS.slice(0, o.most)), script };
}

test('style.live: a model that writes as the owner would passes, through the prompt and the lint that ship', async (t) => {
  const { r, script } = await write(t, (s) => says(goodFor(s), s));
  assert.equal(passed(r), true, table([r]));
  assert.deepEqual([r.asked, r.corrected], [ASKS.length, 8]);
  const tokens = script.seen.reduce(
    (n, s) => n + textTokens([...s.head.map((h) => h.body), textIn(s)].join('')),
    0,
  );
  // Every third text revised, and 300 tokens out for each, at the prices of the class `strong`.
  const dollars = ((tokens * 4 + script.seen.length * 300 * 20) * 1.35) / 1_000_000;
  t.diagnostic(
    `${script.seen.length} requests, ${tokens} tokens in: about ${dollars.toFixed(2)} dollars for each provider`,
  );
  assert.ok(dollars < 0.6, String(dollars));
});

test('style.live: a machine that writes like one fails, and so does one that invents or gives no answer', async (t) => {
  const most = 4;
  const slop = await write(
    t,
    (s) =>
      says(`I hope this message finds you well! ${goodFor(s)} Let me know if you have any questions!`, s),
    { most },
  );
  // What code can mend is mended, so the card may be fine. The model that needed it is not.
  assert.deepEqual([slop.r.first, passed(slop.r)], [0, false], table([slop.r]));
  const invents = await write(t, (s) => says(`${goodFor(s)} It costs 9,317 dollars.`, s), { most });
  assert.equal(invents.r.invented, most, table([invents.r]));
  const broke = await write(t, (s) => says(goodFor(s), s), { cap: 20_000 });
  assert.ok(broke.r.trouble !== undefined && broke.r.asked < ASKS.length);
  assert.equal(passed(broke.r), false);
});
