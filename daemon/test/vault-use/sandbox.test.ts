import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { MADE_UP, gives, placesOf, says, useLab } from '../support/vault-use-lab.ts';

/** With how each ends in the sandbox: whether the value came is seen by the end of `grep` alone. */
const COMMANDS = [
  ['grep -q zebra', 0],
  ['grep -q otter', 1],
  ['tee copy.txt', 1],
  ['cut -c1-14', 0],
] as const;

test(
  'sink.command_sandbox: in the real sandbox a command reads the value from its standard input, and writes nothing beside it',
  ON_MAC,
  async (t) => {
    const at = { item: '', n: 0 };
    const turns = () => {
      const [command] = COMMANDS[at.n >> 1] ?? [''];
      return at.n++ % 2 === 0 ? gives({ item: at.item, command: { command } }) : says('It has read it.');
    };
    const x = await useLab(t, turns, { sandbox: true });
    const tail = (): string => x.d.lines.slice(-6).join('');
    assert.equal(await x.d.host.need('core-shell'), 'ready', tail());
    at.item = await x.keepKey();
    for (const [command, ends] of COMMANDS) {
      const run = (await x.d.phone.send(await x.d.thread(), 'Give the key to it.'))['runId'] as string;
      assert.equal(await x.d.settled(run), 'needs_owner', tail());
      await x.allow();
      assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', tail());
      assert.match(x.heard(), new RegExp(`"exitCode\\W+${ends}\\b`), command);
      for (const part of ['canary-robin', 'zebra-heron', MADE_UP])
        assert.deepEqual(finds(part, placesOf(x)), [], command);
    }
    assert.doesNotMatch([...filesIn(x.d.root).keys()].join('\n'), /copy\.txt/);
  },
);
