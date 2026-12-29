import type { TestContext } from 'node:test';
import {
  type Findings,
  credentials,
  fillBoth,
  flood,
  keysApart,
  latePush,
  places,
  wrongDaemon,
} from './support/cases.ts';
import { type Pair, says, twoInstallations } from './support/installation.ts';
import { findsAll, has } from './support/planted.ts';

const routes = async (_: TestContext, pair: Pair): Promise<Findings> => {
  await fillBoth(pair);
  return (await credentials(pair)).findings;
};

findsAll(
  'who gets in',
  [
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
      plant: 'stranger_is_owner',
      what: 'a daemon that takes what a phone of another one sends',
      run: (_, pair, plant) => wrongDaemon(pair, { plant }),
      finds: [/^B takes what is meant for A at the address of B/, /^B opens its stream to the phone of A/],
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
      plant: 'one_identity',
      what: 'two daemons with one key',
      run: (_, pair) => Promise.resolve(keysApart(pair)),
      finds: [/^the public key that the phone has pinned is the same/],
    },
    {
      plant: 'one_limit',
      what: 'one limit of greetings for the whole Mac',
      run: async (t, pair) => (await flood(t, pair, 1)).findings,
      finds: [/^greeting \d of A was refused with 429/],
    },
  ],
  [
    [
      'a daemon that asks the model of the other',
      async (t) => {
        const pair = await twoInstallations(t, { wrongModel: true });
        const { a, b } = pair;
        a.model.script.add(says('Yes.'));
        const { runId } = await b.phone.send(await b.thread(), `about ${b.mark.text}`);
        await b.settled(runId as string);
        has((await places(pair)).findings, [/^model requests: [1-9]\d* marks \(written by A\)/]);
      },
    ],
  ],
);
