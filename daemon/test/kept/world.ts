import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ApprovalBody, ApprovalCard, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { callsModule } from '../../src/calls/module.ts';
import type { Connections } from '../../src/connections/service.ts';
import { registerSubjectRule } from '../../src/policy/registries.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import { documentsModule } from '../../src/documents/module.ts';
import { fileJobsModule } from '../../src/file-jobs/module.ts';
import { systemsModule } from '../../src/systems/module.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { startLine } from '../calls/support/fake-line.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { playedComputer } from '../support/computer-line.ts';
import { registerFakes } from '../support/fake-connectors.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { playedForms } from '../support/played-forms.ts';
import { oneDisk } from '../support/mac-disk.ts';
import { askedOnceRead } from '../support/mail-daemon.ts';
import { trashIn } from '../support/open-folder.ts';
import { untilTold } from '../support/model-lab.ts';
import { plainRunner } from '../support/plain-runner.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { answersOf } from '../support/teach-day.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import type { Talk, World } from './part.ts';
import { openShops } from './parts/calls.ts';
import { withTexts, writes } from './parts/drafts.ts';
import { desk } from './parts/file-jobs.ts';
import { BOARD, LETTER } from './parts/files.ts';
import { PARTS } from './parts/index.ts';
import { eyes } from './parts/pictures.ts';
import { SITE } from './parts/rules.ts';
import { CUT, NEWS_PAGE } from './parts/sends.ts';
import { TRIP } from './parts/tasks.ts';
import { listens } from './said.ts';
import { plays, remembers } from './talk.ts';

/** `web`: the internet of a test that has laid something out there. */
export type WorldOptions = NonNullable<Parameters<typeof wholeDaemon>[2]> & { web?: FixtureWeb };

const nothing = (): Promise<void> => Promise.resolve();

/**
 * Starts the daemon as it ships under a Xinu Host of this version, with every part's words for the model and a board on
 * which its tool can write.
 */
export async function world(t: TestContext, version: string, o: WorldOptions): Promise<World> {
  const web = o.web ?? (await startFixtureWeb(t));
  openShops(web);
  const line = await startLine(t);
  const sent: string[] = [];
  const over = Promise.withResolvers<void>();
  const does = async (args: JsonObject) => {
    const text = args['text'] as string;
    sent.push(text);
    if (text === CUT) await over.promise;
    return words('It is on the board.');
  };
  const operation = { effect: 'external_effect' as const, does };
  const post = fakeTool(
    'post',
    {
      ...{ send: operation, note: operation, shout: operation, pin: operation, tell: operation },
      board: { effect: 'read', does: () => Promise.resolve(words(BOARD)) },
      letter: {
        ...{ effect: 'read', labels: { readsPrivate: false, returnsUntrusted: true } },
        does: () => Promise.resolve(words(LETTER)),
      },
      look: { effect: 'read', does: () => Promise.resolve(words('No news.')) },
    },
    {
      facts: (op, args) =>
        Promise.resolve(
          factsOf({
            target: { to: 'the board' },
            payload: new TextEncoder().encode((args as { text: string }).text),
            subject: op === 'pin' ? { kind: 'site', origin: SITE } : null,
            ...(op === 'look' ? { address: NEWS_PAGE } : {}),
          }),
        ),
    },
  );
  const made: { port?: Connections } = {};
  const port = (): Connections => made.port ?? assert.fail('the daemon is not wired yet');
  const talk = Object.assign({}, ...PARTS.map((p) => p.talk ?? {})) as Talk;
  const answers = answersOf({ writes: () => TRIP, chat: plays(talk) });
  const d = await wholeDaemon(t, (seen) => writes(seen) ?? remembers(seen) ?? answers(seen), {
    ...{ background: true, spaces: ['personal', 'work'], tools: [post], appVersion: version },
    ...{
      fixtures: { ...eyes.fixtures, ...desk.fixtures },
      sees: true,
      forms: true,
      importer: true,
      without: ['apple-messages'],
      phone: line.phone,
      ...o,
      web,
    },
    rules() {
      registerSubjectRule('post', 'pin', null, () => [{ kind: 'site', origin: SITE }]);
      registerFakes((q) => port().ask(q), {
        ...{ told: [], mail: 'ships', files: 'ships', calendar: 'ships', slack: 'ships' },
        waits: { stop: nothing, catchUp: nothing, proof: nothing },
      });
      registerConnectGuard('test', () => null);
    },
    swap(m, folder) {
      switch (m.name) {
        case 'calls':
          // Answering is off in the build that ships, and a kept installation has what it writes all the same.
          return callsModule({ phone: line.phone, answering: true });
        case 'computers':
          return playedComputer().swap(m);
        case 'voices':
          return withTexts(m);
        case 'documents':
          return documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) });
        case 'file-jobs':
          desk.root = folder;
          // Its routes are for the macOS of the host, and this also runs where there is none.
          return fileJobsModule({ folder, version: '27.3.0' });
        case 'systems':
          return systemsModule({ dir: { root: folder }, ...(ON_MAC.skip ? { sandbox: plainRunner } : {}) });
        case 'core-tools':
          return coreToolsModule({
            ...{ folder, volumes: oneDisk(), toTrash: trashIn(folder) },
            // Only a Mac can tell what was downloaded, and without an answer every file would count as brought from outside.
            quarantined: () => Promise.resolve(false),
          });
        default:
          return m;
      }
    },
  });
  made.port = d.host.port('connections');
  // The sites of the forms are played, for no Chrome runs here.
  Object.assign(d.host.port('browser'), playedForms().browser);
  eyes.folder = dataDir(d.root).blobs;
  return {
    t,
    d,
    version,
    web,
    line,
    heard: listens(d.phone),
    sent,
    letGo: () => over.resolve(),
    ...hands(d),
  };
}

/**
 * The modules begin one after another within the first minute. A test does not wait for that, and starts those it needs,
 * and each that writes a row when it begins: on a slow machine it would else do so between the copy of an update and the
 * end of the older build. The house looks where the server is then, and notes that its things are out of reach.
 */
export async function ready(d: WholeDaemon): Promise<void> {
  for (const name of [
    'bots',
    'computers',
    'core-tools',
    'documents',
    'file-jobs',
    'compose',
    'trackers',
    'find',
    'pictures',
    'memory',
    'connections',
    'mail',
    'cloud-files',
    'voices',
    'delegation',
    'web',
    'views',
    'sheet-links',
    'backup',
    'push',
    'scheduler',
    'systems',
    'shipped',
    'attention',
    'browser',
    'errands',
    'calls',
    'house',
  ])
    assert.equal(await d.host.need(name), 'ready', `${name}: ${latest(d)}`);
  if (ON_MAC.skip) return;
  // Here the code of a system and the reading of a sheet have the real sandbox. The parts put the clock forward, and a try
  // of the sandbox that is under way then would run out of its time. One that a busy Mac did not end is made again.
  assert.equal(await d.host.need('core-shell'), 'ready', latest(d));
  const ofShell = (): string => d.lines.filter((l) => l.includes('"event":"shell.')).join('');
  await untilTold('the sandbox', () => d.host.port('sandbox').available(), 180_000).catch((e: unknown) => {
    throw new Error(`the sandbox does not hold: ${ofShell()}`, { cause: e });
  });
}

/** A signature counts for one epoch, so after a restore and after a way back the owner signs what they had set up once more. */
export async function signsAgain(d: WholeDaemon): Promise<void> {
  d.signIn();
  // The upkeep does this every ten minutes: all that the bots had is one change, which is signed once.
  d.store.tx((t) => {
    d.host.port('policyChanges').offerAgain(t);
  });
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: Asked[] };
  const rights = pending.find((p) => p.items?.every((i) => i.kind === 'bot_permission'));
  await confirms(d, rights ?? assert.fail('nobody asks for the rights of the bots'));
  await d.host.port('hostRules').ask();
}
interface Asked {
  pendingId: string;
  diffDigest: string;
  policyVersion: number;
  items?: { kind: string }[];
}
async function confirms(d: WholeDaemon, { pendingId, diffDigest, policyVersion }: Asked): Promise<void> {
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: authority as unknown as JsonObject });
}

const latest = (d: WholeDaemon): string => d.lines.slice(-8).join('');

/** What the owner does with the phone. */
function hands(
  d: WholeDaemon,
): Omit<World, 't' | 'd' | 'version' | 'web' | 'line' | 'heard' | 'sent' | 'letGo'> {
  return {
    async thread(bot = 'primary', space = 'personal') {
      const { thread } = await d.phone.change('POST', '/threads', { bot, space });
      return (thread as { id: string }).id;
    },
    async ask(thread, text, ends = 'succeeded') {
      assert.equal(await d.ask(thread, text), ends, `"${text}": ${latest(d)}`);
    },
    shown: () => JSON.stringify(d.script.seen.findLast((s) => s.model === 'main')).replaceAll('\\', ''),
    async decide(thread, decision, ends = 'succeeded') {
      const [row] = d.rows(
        `SELECT c.run_id, c.body, a.digest FROM cards c JOIN actions a ON a.id = c.action_id
         WHERE c.kind = 'approval' AND c.state = 'open' AND c.thread_id = ?`,
        thread,
      );
      assert.ok(row !== undefined, `nothing waits for the owner: ${latest(d)}`);
      const { actionId, epoch, expiresAt, policyVersion } = JSON.parse(String(row['body'])) as ApprovalCard;
      const said: ApprovalBody = {
        ...{ v: 1, kind: 'approval', actionId, digest: String(row['digest']), decision, expiresAt, epoch },
        ...{ policyVersion, deviceId: d.phone.id, nonce: d.phone.nonce() },
      };
      const key = d.phone.approve ?? assert.fail('this phone cannot approve');
      const body = canonicalJson(said as unknown as JsonObject);
      const authority = { kind: 'approval', body, keyId: key.keyId, signature: key.sign(body) };
      await d.phone.change('POST', `/actions/${actionId}/decision`, { decision, authority });
      assert.equal(await d.settled(String(row['run_id']), 'needs_owner'), ends, latest(d));
    },
    async sign(item) {
      const asked = await askedOnceRead(d.phone, [item]);
      await confirms(d, asked as unknown as Asked);
    },
  };
}
