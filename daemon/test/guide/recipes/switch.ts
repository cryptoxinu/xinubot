import { OWN, type Recipe } from '../recipe.ts';

const LIST = 'daemon/src/features/list.ts';
const ENTRY = `
  chats: {
    home: 'daemon/src/tools/session-search',
    name: 'Looking through earlier chats',
    line: 'Bots look through your earlier chats before they answer.',
    since: '2027-01-01',
    until: '2027-06-01',
    start: 'on',
  },`;

export const onTrial: Recipe = {
  name: 'switch',
  own: {
    path: 'daemon/test/chats/switch.test.ts',
    text: `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { says, uses } from '../kept/talk.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('chats.off: a bot is told that the part is off, and does without it', async (t) => {
  const looks = uses('session_search', { op: 'search', query: 'Lisbon' });
  const d = await wholeDaemon(t, [looks, says('I cannot look.')]);
  await d.phone.change('POST', '/features/chats', { on: false });
  assert.equal(await d.ask(await d.thread(), 'What did we say of Lisbon?'), 'succeeded');
  assert.match(JSON.stringify(d.script.seen.at(-1)), /is on trial and switched off/);
});
`,
  },
  steps: [
    {
      says: LIST,
      does: (tree) => tree.behind(LIST, 'export const FEATURES = {', ENTRY),
      ...{ check: OWN, red: /not ok \d+ - chats\.off/ },
    },
    {
      says: 'daemon/src/tools/<name>/index.ts',
      does: (tree) =>
        tree.behind(
          'daemon/src/tools/session-search/index.ts',
          "    name: 'session_search',\n",
          "    feature: 'chats',\n",
        ),
      ...{ check: OWN, red: /not ok \d+ - chats\.off/ },
    },
  ],
};
