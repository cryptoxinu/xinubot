import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { folderOf } from '../../src/bots/recipe.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { signed } from '../support/engine-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('starters.tools: a bot that ships has every tool that its own automations name', async (t) => {
  const d = await wholeDaemon(t, [], { spaces: ['personal', 'work'] });
  for (const name of ['bots', 'scheduler', 'trackers'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const refused: string[] = [];
  for (const slug of starters()) {
    const recipe = starter(slug);
    const spaces = ['personal', 'work'];
    d.store.tx((tx) => {
      const home = d.host.port('homeRepo');
      // The commit looks at each file.
      const { bot } = folderOf(recipe, { slug, spaces, check: () => undefined });
      home.commitIn(tx, {
        ...{ verb: 'create', files: bot.files, origin: 'owner', actor: { kind: 'system', job: 'test' } },
      });
      const at = d.host.clock.now();
      signed(tx, { kind: 'bot_permission', key: `${slug}.spaces`, value: spaces, at });
      // What the owner signs when they make it.
      signed(tx, {
        kind: 'bot_permission',
        key: `${slug}.tools.allow`,
        value: [...(recipe.tools ?? [])],
        at,
      });
    });
    for (const { slug: name, automation } of recipe.automations) {
      const mine = { ...automation, provenance: 'user' } as JsonObject;
      try {
        await d.phone.change('PUT', `/automations/${slug}/${name}`, { automation: mine });
      } catch (e) {
        // Some have to be told first which account they look at.
        if (/this bot does not have/.test(String(e))) refused.push(`${slug}/${name}: ${String(e)}`);
      }
    }
  }
  assert.deepEqual(refused, []);
});
