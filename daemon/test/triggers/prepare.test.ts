import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { type Trigger, automationText } from '../../src/scheduler/automation.ts';
import type { TriggerSource } from '../../src/scheduler/triggers/port.ts';
import { prepared } from '../../src/scheduler/triggers/prepare.ts';
import { automation } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { Feed, byMail, triggersLab } from '../support/triggers-lab.ts';

type ByEvent = Extract<Trigger, { kind: 'event_source' }>;
const from = (name: string, params: JsonObject = {}): ByEvent => ({
  ...{ kind: 'event_source', source: { type: 'registered', name, params } },
  ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
});
const about = (trigger: Trigger) => automation({ trigger, prompt: 'Say what is new.' });

/** A source that has to look something up before the owner signs. */
class Asking extends Feed {
  asked: [JsonObject, string][] = [];
  signals: AbortSignal[] = [];
  holdsStill = true;
  wait: Promise<unknown> | null = null;
  readonly prepare: NonNullable<TriggerSource['prepare']> = async (t, space, signal) => {
    const { source } = t as ByEvent;
    const params = source.type === 'registered' ? source.params : {};
    this.asked.push([params, space]);
    this.signals.push(signal);
    await this.wait;
    return {
      params: { ...params, found: this.asked.length },
      recheck: () => {
        if (!this.holdsStill) throw new XinuError('superseded', 'it is another account now');
      },
    };
  };
}

test('trigger.prepare: what a source looks up stands in the version, and the others are left as they are', async (t) => {
  const asking = new Asking();
  const lab = await triggersLab(t, { 'registered:asks': asking, 'registered:quiet': new Feed() });
  const { b } = lab;
  const plain = about(byMail);
  assert.equal((await prepared(b.clock, plain)).a, plain);
  const one = await prepared(b.clock, about(from('asks', { place: 'here' })));
  assert.deepEqual(one.a.trigger, from('asks', { place: 'here', found: 1 }));
  const group: Trigger = { kind: 'group', any: [from('quiet'), from('asks'), byMail] };
  const { a, recheck } = await prepared(b.clock, about(group));
  assert.deepEqual(a.trigger, { kind: 'group', any: [from('quiet'), from('asks', { found: 2 }), byMail] });
  assert.deepEqual(asking.asked, [
    [{ place: 'here' }, 'personal'],
    [{}, 'personal'],
  ]);
  b.read(recheck);
  asking.holdsStill = false;
  assert.throws(() => b.read(recheck), { code: 'superseded' });
});

test('trigger.prepare: a source that does not answer is given up after half a minute, and its reads end', async (t) => {
  const asking = new Asking();
  asking.wait = new Promise(() => undefined);
  const { b } = await triggersLab(t, { 'registered:asks': asking });
  const late = assert.rejects(prepared(b.clock, about(from('asks'))), { code: 'timeout' });
  await rest();
  assert.equal(asking.signals[0]?.aborted, false);
  await b.clock.advance(30_000);
  await late;
  assert.equal(asking.signals[0]?.aborted, true);
});

test('trigger.prepare: the app saves what was looked up, and nothing when it changed in between', async (t) => {
  const asking = new Asking();
  const lab = await triggersLab(t, { 'registered:asks': asking });
  const { b } = lab;
  const a = about(from('asks'));
  const put = () =>
    b.route('PUT /automations/{bot}/{slug}', {
      params: { bot: 'primary', slug: a.slug },
      body: { automation: a as never, clientOpId: `op-${asking.asked.length}` },
    });
  asking.holdsStill = false;
  await assert.rejects(put(), { code: 'superseded' });
  const saved = () =>
    b.read((r) => r.prepare('SELECT count(*) AS n FROM automations WHERE slug = ?').get([a.slug]))?.['n'];
  assert.equal(saved(), 0);
  asking.holdsStill = true;
  await put();
  assert.equal(saved(), 1);
  assert.match(automationText((await prepared(b.clock, a)).a), /found/);
});
