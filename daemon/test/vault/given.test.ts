import assert from 'node:assert/strict';
import { test } from 'node:test';
import { given } from '../../src/vault/given.ts';
import { recognise } from '../../src/vault/recognise.ts';
import { tokens } from '../../src/vault/text.ts';
import { finds } from '../support/spellings.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, requests, says } from './catch-lab.ts';

/*
 * A value that is given for a device or an account, without a word for a secret (L80b, rule 26b). What makes it one is
 * how it is made and what stands beside it, so each value here is tried in several sentences. All of it is made up.
 */

const secretsIn = (text: string): string[] =>
  recognise(text)
    .filter((f) => f.field === 'password')
    .map((f) => text.slice(f.start, f.end));

const VALUES = ['otter-lagoon-58', 'Lagoon58', 'lagoon5871', 'otter_lagoon_kettle', 'otter!lagoon'];
const SENTENCES: readonly ((value: string) => string)[] = [
  (v) => `use ${v} for the router`,
  (v) => `Can you check the printer? Just try ${v} on the laptop, then send me the file.`,
  (v) => `log in to netflix with ${v} and tell me what is new`,
  (v) => `for the camera type in ${v} please`,
  (v) => `${v} is for the router`,
  (v) => `the modem takes ${v}`,
  (v) => `nimm ${v} für den Router`,
  (v) => `usa ${v} para el router`,
  (v) => `utilise ${v} pour le routeur`,
];

test('vault.given: a made-up value that is handed over for a device or an account is taken', () => {
  const missed = SENTENCES.flatMap((say) =>
    VALUES.flatMap((v) => {
      const is = secretsIn(say(v));
      return is.length === 1 && is[0] === v ? [] : [{ text: say(v), is }];
    }),
  );
  assert.deepEqual(missed, []);
});

test('vault.given: names, settings, models and addresses beside the same things are none of this rule', () => {
  const taken = [
    'use WPA3-Personal for the router',
    'use the RT-AX88U for the router',
    'try channel-36 on the router',
    'use AX3000 mode for the router',
    'log in to the router with Chrome',
    'use 203.0.113.7 for the router',
    'use https://router.example.com/login-2 for the router',
    'log in to netflix with pat@example.org',
    'use kestrel77 as my user name for netflix',
    'use Kestrel77 for the wifi name',
    'use WELCOME10 for ebay',
    'use postgres16 for the server',
    'use feature/login-2 for the app',
    'use the follow-up for the account',
    'use a point-and-click tool for the site',
    'take the iPhone16 to the laptop shop',
    'the new laptop came with Windows11',
    'write otter-lagoon-58 into the file',
    'rename the branch to otter-lagoon-58 before lunch',
  ].flatMap((text) => {
    const is = given(text, tokens(text)).map((f) => text.slice(f.start, f.end));
    return is.length === 0 ? [] : [{ text, is }];
  });
  assert.deepEqual(taken, []);
});

test('vault.given: such a value reaches no model, no log and no table, and one tap gives it back', async (t) => {
  const d = await wholeDaemon(t, [says('Fine.'), says('Done.')]);
  const thread = await d.thread();
  const { messageId, runId } = (await d.phone.send(thread, 'use otter-lagoon-58 for the router')) as {
    messageId: string;
    runId: string;
  };
  await d.settled(runId);
  const said = (): string =>
    String(d.rows('SELECT blocks FROM messages WHERE id = ?', messageId)[0]?.['blocks']);
  assert.match(said(), /use \[vault: [^\]]+\] for the router/);
  assert.doesNotMatch(requests(d, 0), /otter-lagoon/);
  assert.deepEqual(finds('otter-lagoon-58', await everywhere(d)), []);
  const [item] = d.rows('SELECT id FROM vault_items');
  await d.phone.change('POST', `/vault/items/${String(item?.['id'])}/put-back`, { messageId });
  assert.match(said(), /use otter-lagoon-58 for the router/);
});
