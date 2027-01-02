import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { BotRecipe, JsonObject, NewBotAnswer, UpdateStatus } from '@xinu/proto';
import { readBot } from '../../src/bots/bot-file.ts';
import { rightsOf } from '../../src/bots/rights.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { schedulerModule } from '../../src/scheduler/module.ts';
import { shippedModule } from '../../src/shipped/module.ts';
import { openOf } from '../../src/store/index.ts';
import type { Updates } from '../../src/update/service.ts';
import { putState } from '../../src/update/state.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { FakeScripts } from '../support/scheduler-lab.ts';
import { codeIs } from '../support/temp-store.ts';

const OWN = 'Trains before planes.';
const bulletOf = (soul: string): string => soul.split('\n').find((l) => l.startsWith('- ')) ?? '';
const NEW_BULLET = '- You say what you did not find.';

/** The same starter in a later release: other words, more of everything, and a wish for one more tool and more money. */
function newer(r: BotRecipe): BotRecipe {
  const [first, ...others] = r.automations;
  assert.ok(first !== undefined);
  const says = { ...first.automation, prompt: `${first.automation['prompt'] as string} Be brief.` };
  const { soul, role = '' } = r.profile;
  return {
    ...r,
    profile: { ...r.profile, role: `${role}, and more`, soul: soul.replace(bulletOf(soul), NEW_BULLET) },
    automations: [
      { ...first, automation: { ...says, budget: { perRunMicro: 9_000_000, perDayMicro: 9_000_000 } } },
      ...others,
      { ...first, slug: 'a-new-idea' },
    ],
    skills: [
      {
        name: 'packing',
        files: [
          { path: 'SKILL.md', text: '---\nname: packing\ndescription: Packs a bag.\n---\nShoes first.\n' },
        ],
      },
    ],
    tools: [...(r.tools ?? []), 'fixture_more'],
  };
}

interface Later extends BotsTest {
  /** What `giveAll` finds from now on. */
  replace(version: string, change?: (r: BotRecipe) => BotRecipe | null): void;
  /** Another build of the program is there, and the module does its work. */
  build(version: string, change?: (r: BotRecipe) => BotRecipe | null): void;
  bot(starter: string, name?: string): Promise<string>;
  rights(): JsonObject;
  update(): Promise<Required<Pick<UpdateStatus, 'bots'>>['bots']>;
}
async function later(t: TestContext): Promise<Later> {
  let version = '1.0.0';
  let change: (r: BotRecipe) => BotRecipe | null = (r) => r;
  const b = await botsStart(
    t,
    undefined,
    undefined,
    (dir) => [
      schedulerModule({ dir, scripts: new FakeScripts() }),
      fakeModule('update', {
        wire: (h) => h.provide('updates', { onAgain: () => undefined } as unknown as Updates),
      }),
      shippedModule(),
    ],
    undefined,
    { version: () => version, starterOf: (slug) => change(starter(slug)) },
  );
  return Object.assign(b, {
    replace(to: string, by: typeof change = newer) {
      [version, change] = [to, by];
    },
    build(to: string, by: typeof change = newer) {
      [version, change] = [to, by];
      b.port('botUpdates').giveAll();
    },
    async bot(slug: string, name = `My ${slug}`) {
      const { look, voices = [] } = starter(slug).profile;
      const spaces = [voices[0]?.space ?? 'work'];
      const body = { name, starter: slug, spaces, job: OWN, look, clientOpId: `wish-${name}` };
      const made = await b.route<NewBotAnswer>('POST /bots', { body });
      await b.accept(made.proposal.id);
      return made.slug;
    },
    rights: () =>
      b.read((r) => ({
        bots: b
          .port('roster')
          .all(r)
          .map((x) => ({ slug: x.slug, ...rightsOf(r, x.slug) })),
        items: r.prepare('SELECT * FROM policy_items ORDER BY id').all([]) as unknown as JsonObject[],
        on: r.prepare('SELECT bot, slug FROM automations WHERE enabled = 1').all([]) as JsonObject[],
      })),
    update: () => Promise.resolve(b.read((r) => b.port('botUpdates').said(r).bots)),
  });
}
const job = (b: BotsTest, bot: string, slug: string): JsonObject =>
  JSON.parse(b.text(`bots/${bot}/automations/${slug}/automation.json`) ?? '{}') as JsonObject;

test('shipped.no_rights: all starters go to a new version, with nothing lost and no right more', async (t) => {
  const b = await later(t);
  const bots = new Map([['chief-of-staff', 'primary']]);
  for (const slug of starters().filter((s) => s !== 'chief-of-staff')) bots.set(slug, await b.bot(slug));
  for (const [i, bot] of [...bots.values()].entries()) {
    const soul = b.text(`bots/${bot}/SOUL.md`) ?? '';
    // Every second owner has changed the very line that is new.
    await b.edit(
      `bots/${bot}/SOUL.md`,
      i % 2 === 0 ? `Call me Sam.\n${soul}` : soul.replace(bulletOf(soul), '- You sing.'),
    );
  }
  const [before, commits, cards] = [b.rights(), b.commits(), b.cards('proposal').length];
  b.build('1.1.0');
  assert.deepEqual(b.rights(), before, 'an update has given a right');
  assert.equal(b.commits(), commits + bots.size, 'one commit for each bot');

  for (const [i, [slug, bot]] of [...bots].entries()) {
    const soul = b.text(`bots/${bot}/SOUL.md`) ?? '';
    if (bot !== 'primary') assert.ok(soul.includes(OWN), bot);
    assert.ok(soul.includes(i % 2 === 0 ? 'Call me Sam.' : '- You sing.'), bot);
    assert.equal(soul.includes(NEW_BULLET), i % 2 === 0, bot);
    assert.match(b.text(`bots/${bot}/BOT.yaml`) ?? '', /role: .*, and more/);
    assert.match(b.text(`bots/${bot}/skills/packing/SKILL.md`) ?? '', /xinu-enabled: ["']?false/);
    const [first] = starter(slug).automations;
    assert.match(job(b, bot, first?.slug ?? '')['prompt'] as string, / Be brief\.$/);
    assert.equal(job(b, bot, 'a-new-idea')['slug'], 'a-new-idea');
    const offers = b.proposals('home_edit').filter((p) => (p.source as JsonObject)['bot'] === bot);
    const wants = offers.map((p) => p.diff).join('');
    assert.equal(wants.includes(`+${NEW_BULLET}`), i % 2 !== 0, 'what both changed is an offer');
    // The first bot may use any tool already.
    assert.equal(wants.includes('fixture_more'), bot !== 'primary');
  }
  assert.deepEqual(
    (await b.update()).map((x) => [x.version, x.state]),
    [...bots].map(() => ['1.1.0', 'given']),
  );
  assert.equal(b.cards('proposal').length, cards, 'it waits in the list, and no chat is disturbed');

  const [after, open] = [b.commits(), b.proposals().length];
  b.build('1.1.0');
  b.build('1.0.0', (r) => r);
  b.build('1.1.0');
  assert.deepEqual(
    [b.commits(), b.proposals().length],
    [after, open],
    'it comes once, also after a way back',
  );
});

test('shipped.no_rights: a tool that is taken waits for a signature of its own', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  b.build('1.1.0');
  const [offer] = b.proposals('home_edit');
  assert.ok(offer !== undefined);
  const { pendingId } = await b.accept(offer.id, { plain: true });
  const allow = () => b.read((r) => rightsOf(r, bot).allow ?? []);
  assert.ok(!allow().includes('fixture_more'));
  await b.sign(pendingId as string);
  assert.ok(allow().includes('fixture_more'));
});

test('shipped.signed: what the owner has signed goes on as it is, and the new wording is an offer', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  b.tx((x) =>
    x
      .prepare(
        `INSERT INTO automations (bot, slug, file_sha, version, approved_version, approved_digest, enabled, priority,
           provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
         VALUES (?, 'booking-mail', 'x', 1, 1, 'x', 1, 'normal', 'imported', 0, 0, 0, '[]', 'personal', 0, 0, 0)`,
      )
      .run([bot]),
  );
  const path = `bots/${bot}/automations/booking-mail/automation.json`;
  const was = b.text(path);
  b.build('1.1.0');
  assert.equal(b.text(path), was);
  const offer = b.proposals('home_edit').find((p) => p.target === path);
  assert.match(offer?.diff ?? '', /\+.*Be brief\./);
  await assert.rejects(b.accept(offer?.id ?? '', { plain: true }), codeIs('needs_approval'));
  // A version that has none of its automations takes away what nobody has signed, and nothing else.
  b.build('1.2.0', (r) => ({ ...newer(r), automations: [] }));
  assert.equal(b.text(path), was);
  assert.equal(b.text(`bots/${bot}/automations/car-reminders/automation.json`), null);
});

test('shipped.offers: "Keep mine" holds for the version, and the next offer has the last one in it', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  const path = `bots/${bot}/SOUL.md`;
  const soul = b.text(path) ?? '';
  await b.edit(path, soul.replace(bulletOf(soul), '- You sing.'));
  const words = (r: BotRecipe, more = ''): BotRecipe => ({
    ...r,
    profile: { ...r.profile, soul: newer(r).profile.soul.replace('# Travel', `# Travel${more}`) },
  });
  b.build('1.1.0', (r) => words(r));
  const [first] = b.proposals('home_edit');
  // The new heading comes in at once, and the line that they were asked about still waits.
  b.build('1.2.0', (r) => words(r, ' and trips'));
  assert.match(b.text(path) ?? '', /^# Travel and trips\n[^]*\n- You sing\.\n/);
  const [second, ...none] = b.proposals('home_edit');
  assert.deepEqual(none, []);
  assert.notEqual(second?.id, first?.id);
  assert.match(second?.diff ?? '', /-- You sing\.\n\+- You say what you did not find\./);
  await b.reject(second?.id ?? '');
  b.build('1.3.0', (r) => words(r, ' and trips'));
  assert.deepEqual(b.proposals('home_edit'), []);
  assert.match(b.text(path) ?? '', /- You sing\./);
});

test('shipped.trial: nothing is given while a new build is on trial, and all of it once it is good', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  const isThere = (): boolean => b.text(`bots/${bot}/SOUL.md`)?.includes(NEW_BULLET) === true;
  const says = (state: 'trial' | 'good'): void =>
    b.tx((x) => putState(x, { state, version: '1.1.0', at: b.clock.now() }));
  says('trial');
  b.replace('1.1.0');
  await b.crash();
  assert.equal(await b.f.host?.need('shipped'), 'ready');
  assert.equal(isThere(), false);
  says('good');
  assert.equal(isThere(), true);
});

test('shipped.trial: a build that is there already gives at its start what it did not get to', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  b.replace('1.1.0');
  await b.crash();
  assert.equal(await b.f.host?.need('shipped'), 'ready');
  assert.ok(b.text(`bots/${bot}/SOUL.md`)?.includes(NEW_BULLET));
});

test('shipped.undo: what came with a version goes, what was changed since stays, and it does not come back', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  const path = `bots/${bot}/SOUL.md`;
  const was = b.text(path) ?? '';
  b.build('1.1.0');
  await b.edit(path, `Call me Sam.\n${b.text(path) ?? ''}`);
  const undo = (version: string) =>
    b.route<{ commit?: string }>('POST /bots/{slug}/shipped/{version}/undo', {
      params: { slug: bot, version },
      body: { clientOpId: `undo-${version}` },
    });
  await assert.rejects(undo('1.0.5'), codeIs('not_found'));
  const { commit } = await undo('1.1.0');
  assert.ok(commit !== undefined);
  assert.equal(b.text(path), `Call me Sam.\n${was}`);
  assert.equal(b.text(`bots/${bot}/skills/packing/SKILL.md`), null);
  assert.equal(b.text(`bots/${bot}/automations/a-new-idea/automation.json`), null);
  assert.doesNotMatch(b.text(`bots/${bot}/BOT.yaml`) ?? '', /and more/);
  assert.deepEqual(b.proposals('home_edit'), [], 'an offer of that version waits no longer');
  const of = async () => (await b.update()).filter((x) => x.bot === bot).map((x) => [x.version, x.state]);
  assert.deepEqual(await of(), [['1.1.0', 'taken_back']]);
  b.build('1.2.0');
  assert.equal(b.text(path), `Call me Sam.\n${was}`);
  assert.deepEqual(await of(), [['1.1.0', 'taken_back']]);
});

test('shipped.undo: where the owner has changed the new line too, they are asked', async (t) => {
  const b = await later(t);
  const bot = await b.bot('travel');
  const path = `bots/${bot}/SOUL.md`;
  const line = bulletOf(b.text(path) ?? '');
  b.build('1.1.0');
  await b.edit(path, (b.text(path) ?? '').replace(NEW_BULLET, '- You sing.'));
  await b.route('POST /bots/{slug}/shipped/{version}/undo', {
    ...{ params: { slug: bot, version: '1.1.0' }, body: { clientOpId: 'undo' } },
  });
  assert.match(b.text(path) ?? '', /- You sing\./);
  const [offer] = b.proposals('home_edit');
  assert.ok(offer?.diff.includes(`+${line}`));
});

test('shipped.skipped: a broken starter or bot is left as it is and named, and the others get what is new', async (t) => {
  const b = await later(t);
  const [travel, research] = [await b.bot('travel'), await b.bot('research')];
  const soul = b.text(`bots/${travel}/SOUL.md`);
  const broken = (r: BotRecipe): BotRecipe =>
    r.profile.name === 'Travel'
      ? { ...newer(r), skills: [{ name: 'packing', files: [{ path: 'notes.md', text: 'No SKILL.md.' }] }] }
      : newer(r);
  const of = async (bot: string) => (await b.update()).find((x) => x.bot === bot)?.state;
  b.build('1.1.0', broken);
  assert.equal(b.text(`bots/${travel}/SOUL.md`), soul);
  assert.deepEqual([await of(travel), await of(research)], ['skipped', 'given']);
  // The next start tries it again.
  b.build('1.1.0');
  assert.equal(await of(travel), 'given');
  assert.ok(b.text(`bots/${travel}/SOUL.md`)?.includes(NEW_BULLET));
});

test('shipped.skipped: what cannot be written down for one bot keeps nothing from the others', async (t) => {
  const b = await later(t);
  const [travel, research] = [await b.bot('travel'), await b.bot('research')];
  const [first, second] = [travel, research].sort();
  // As on a full disk: neither what is new for it nor that it was left out.
  b.tx((x) =>
    openOf(x).db.exec(
      `CREATE TRIGGER full BEFORE INSERT ON shipped_updates WHEN NEW.bot = '${first}'
       BEGIN SELECT RAISE(ABORT, 'full'); END`,
    ),
  );
  b.build('1.1.0');
  assert.ok(!b.text(`bots/${first}/SOUL.md`)?.includes(NEW_BULLET));
  assert.ok(b.text(`bots/${second}/SOUL.md`)?.includes(NEW_BULLET));
  b.tx((x) => openOf(x).db.exec('DROP TRIGGER full'));
  b.build('1.1.0');
  assert.ok(b.text(`bots/${first}/SOUL.md`)?.includes(NEW_BULLET));
});

test('shipped.gone: a removed bot stays removed, one put away is brought up to date, and a starter can end', async (t) => {
  const b = await later(t);
  const [travel, research] = [await b.bot('travel'), await b.bot('research')];
  await b.route('DELETE /bots/{slug}', {
    ...{ params: { slug: travel }, body: { keepKnowledge: false, clientOpId: 'gone' } },
  });
  await b.route('POST /bots/{slug}/archive', {
    ...{ params: { slug: research }, body: { archived: true, clientOpId: 'away' } },
  });
  b.build('1.1.0', (r) => (r.profile.name === 'Chief of staff' ? null : newer(r)));
  assert.equal(b.text(`bots/${travel}/SOUL.md`), null);
  assert.ok(b.text(`bots/${research}/SOUL.md`)?.includes(NEW_BULLET));
  assert.equal(readBot(b.text(`bots/${research}/BOT.yaml`) ?? '').file.archived, true);
  assert.ok(!b.text('bots/primary/SOUL.md')?.includes(NEW_BULLET));
  assert.deepEqual(
    (await b.update()).map((x) => x.bot),
    [research],
  );
});
