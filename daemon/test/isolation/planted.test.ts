import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import {
  type Findings,
  backUpBoth,
  clash,
  credentials,
  fetchBoth,
  fillBoth,
  flood,
  keysApart,
  ledToDisk,
  latePush,
  lifeOfOne,
  mailBoth,
  places,
  relayed,
  talkBoth,
  untouched,
  updateOfOne,
  wrongDaemon,
} from './support/cases.ts';
import { type Pair, begin, says, twoInstallations } from './support/installation.ts';
import type { PlantName } from './support/plants.ts';

/**
 * Whether the suite can fail. Each row plants one fault in both daemons, runs the case that is there for it, and names
 * what the case has to say. A case without a row here has not been shown to find anything.
 */
interface Fault {
  plant: PlantName;
  what: string;
  run: (t: TestContext, pair: Pair, plant: PlantName) => Promise<Findings>;
  /** Each of them is among the findings. */
  finds: readonly RegExp[];
}
const routes = async (_: TestContext, pair: Pair): Promise<Findings> => {
  await fillBoth(pair);
  return (await credentials(pair)).findings;
};
const swept = async (_: TestContext, pair: Pair): Promise<Findings> => {
  await fillBoth(pair);
  await talkBoth(pair, 1);
  return (await places(pair)).findings;
};
const led = async (_: TestContext, pair: Pair, plant: PlantName): Promise<Findings> => {
  await pair.b.stop();
  return clash(pair, { plant });
};

const FAULTS: readonly Fault[] = [
  {
    plant: 'stranger_is_owner',
    what: 'a daemon that takes an unknown device for its own',
    run: routes,
    finds: [
      /^route GET \/snapshot: [1-9]\d* marks \(its own key and name: 200/,
      /^table \w+ of [AB]: \d+ rows more/,
    ],
  },
  {
    plant: 'any_signature',
    what: 'a daemon that does not check who signed',
    run: routes,
    finds: [/^route GET \/blobs\/\{sha\}: [1-9]\d* marks \(its own key and the name of the other: 200/],
  },
  {
    plant: 'any_approval_key',
    what: 'a daemon that takes the yes of another owner',
    run: routes,
    finds: [/^route POST \/limits\/raise: .*signed limit with the approval key of A/],
  },
  {
    plant: 'one_identity',
    what: 'two daemons with one key',
    run: (_, pair) => Promise.resolve(keysApart(pair)),
    finds: [/^the public key that the phone has pinned is the same/],
  },
  {
    plant: 'shared_temp',
    what: 'a temporary file for the whole Mac',
    run: swept,
    finds: [/^temp shared\/uploads: [1-9]\d* marks/, /^log log: [1-9]\d* marks \(written by [AB]\)/],
  },
  {
    plant: 'shared_way',
    what: 'one way to the web for the whole Mac',
    run: async (_, pair) => [
      ...[...(await fetchBoth(pair)), ...(await mailBoth(pair))],
      ...(await places(pair)).findings,
    ],
    finds: [
      /^egress requests: [1-9]\d* marks \(written by [AB]\)/,
      /^egress log: [1-9]\d* marks \(written by [AB]\)/,
      /^connector requests: [1-9]\d* marks \(written by [AB]\)/,
    ],
  },
  {
    plant: 'one_backup_key',
    what: 'one key for the backups of the whole Mac',
    run: async (_, pair) => {
      await fillBoth(pair);
      const made = await backUpBoth(pair);
      return [...made, ...(await places(pair)).findings, ...(await relayed(pair)).findings];
    },
    finds: [
      /^backup sets: [1-9]\d* marks \(opened with the key of [AB]\)/,
      /^relay files: [1-9]\d* marks \(opened with the key of A\)/,
    ],
  },
  {
    plant: 'open_push',
    what: 'a push that says to every holder of the phone what it is about',
    run: (_, pair) => latePush(pair),
    finds: [/^the push of A shows [1-9]\d* marks/, /^the push of A carries badge in the clear/],
  },
  {
    plant: 'open_socket',
    what: 'a socket that every account of the Mac can speak to',
    run: async (_, pair) => (await places(pair)).findings,
    finds: [/^socket run\/\w+\.sock: 0 marks \(as another account\)/],
  },
  {
    plant: 'stranger_is_owner',
    what: 'a daemon that takes what a phone of another one sends',
    run: (_, pair, plant) => wrongDaemon(pair, { plant }),
    finds: [/^B takes what is meant for A at the address of B/, /^B opens its stream to the phone of A/],
  },
  {
    plant: 'any_disk',
    what: 'a backup that is written wherever it is led',
    run: async (_, pair, plant) => {
      await backUpBoth(pair);
      return ledToDisk(pair, { plant });
    },
    finds: [/^B says that its backup is ok on the disk of A/, /^the disk of A has changed/],
  },
  {
    plant: 'open_folder',
    what: 'a data folder that lets other accounts in',
    run: swept,
    finds: [/^file blobs\/: 0 marks \(as another account\)/],
  },
  {
    plant: 'no_lock',
    what: 'data that two programs may open',
    run: led,
    finds: [/^the data of A: it went past the lock/, /^the data of A: did not say writer_taken/],
  },
  {
    plant: 'no_port_check',
    what: 'a start that makes its folders before it looks for its port',
    run: led,
    finds: [/^the port of A: it made its folders/],
  },
  {
    plant: 'one_limit',
    what: 'one limit of greetings for the whole Mac',
    run: async (t, pair) => (await flood(t, pair, 1)).findings,
    finds: [/^greeting \d of A was refused with 429/],
  },
  {
    plant: 'one_fate',
    what: 'a daemon that goes when another one goes',
    run: (_, pair, plant) => lifeOfOne(pair, { plant }),
    finds: [/^A has ended after B came back/],
  },
  {
    plant: 'tidies_other',
    what: 'a start that tidies up in the data of another',
    run: async (_, pair, plant) => {
      await fillBoth(pair);
      return untouched([pair.a], () => lifeOfOne(pair, { plant }));
    },
    finds: [/^the fixed query of A has changed/],
  },
  {
    plant: 'forgets',
    what: 'a daemon that does not come back with what it had',
    run: async (_, pair, plant) => {
      await fillBoth(pair);
      return lifeOfOne(pair, { plant });
    },
    finds: [/^the fixed query of B has changed over its restarts/],
  },
];

const has = (findings: Findings, wanted: readonly RegExp[]): void => {
  for (const w of wanted)
    assert.ok(
      findings.some((f) => w.test(f)),
      `nothing says ${String(w)}, only: ${findings.slice(0, 20).join('\n') || 'nothing at all'}`,
    );
};

test('isolation.planted: each case finds the fault that it is there for', { concurrency: 3 }, async (t) => {
  await Promise.all([
    ...FAULTS.map(({ plant, what, run, finds }) =>
      t.test(what, async (t) => {
        has(await run(t, await twoInstallations(t, { plant, hosted: true }), plant), finds);
      }),
    ),
    t.test('one lock for the whole Mac', async (t) => {
      const { a, b } = await twoInstallations(t, { idle: true });
      await begin(a, { plant: 'one_lock' });
      await assert.rejects(begin(b, { plant: 'one_lock' }), /B ended with 75.*writer_taken/s);
    }),
    t.test('a daemon that asks the model of the other', async (t) => {
      const pair = await twoInstallations(t, { wrongModel: true });
      const { a, b } = pair;
      a.model.script.add(says('Yes.'));
      const { runId } = await b.phone.send(await b.thread(), `about ${b.mark.text}`);
      await b.settled(runId as string);
      has((await places(pair)).findings, [/^model requests: [1-9]\d* marks \(written by A\)/]);
    }),
    t.test('two daemons that run from one folder of releases', async (t) => {
      const releases = mkdtempSync(join(tmpdir(), 'xinu-releases-'));
      t.after(() => rmSync(releases, { recursive: true, force: true }));
      await buildBundles({ kind: 'development', outDir: join(releases, 'built') });
      const findings = await updateOfOne(await twoInstallations(t), releases, { shared: true });
      has(findings, [/^A has the schema \d+ of B's build/]);
    }),
  ]);
});
