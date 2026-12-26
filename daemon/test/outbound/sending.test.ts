import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { onSent } from '../../src/outbound/senders.ts';
import { MIRA, NORA, UNDO_MS, codeOf, outboundStart } from '../support/outbound-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { rest } from '../support/engine-start.ts';
import { DEVICE } from '../support/temp-store.ts';

test('outbound.once: what is on the card goes out, once, with its signature block, and only after the undo time', async (t) => {
  const told: string[] = [];
  const x = await outboundStart(t, {
    modules: [
      fakeModule('listener', {
        wire() {
          onSent((_, d, how) => void told.push(`${d.id} ${how}`));
          onSent(() => {
            throw new Error('a listener that fails');
          });
        },
      }),
    ],
  });
  const d = await x.mail();
  assert.deepEqual(x.states(d), ['open', null, 'open']);
  assert.equal(x.known(d, MIRA), false);
  const words = 'The plan comes tomorrow.\n\nCheers,\nSam';
  const p = await x.prepare(d, { text: words });
  const { body } = x.card(d);
  assert.deepEqual([body.text, body.rev, body.state, body.actionId], [words, 2, 'prepared', p.actionId]);
  const whole = `${words}\n\n${String(x.channel.block)}`;
  assert.equal(p.content.payloadSha256, sha256Hex(whole), 'the owner signs the text with its block');
  assert.deepEqual(p.content.target, body.target);
  assert.ok(p.choices.includes('once'));
  assert.equal(p.expiresAt, x.clock.now() + 60 * 60_000);
  assert.deepEqual(x.service.texts(), []);

  x.sign(p);
  assert.equal(x.card(d).body.undoUntil, x.clock.now() + UNDO_MS);
  await x.wait(UNDO_MS - 100);
  assert.deepEqual([x.service.texts(), x.states(d)], [[], ['prepared', 'approved', 'open']]);
  await x.wait(200);
  assert.deepEqual(x.service.done, [{ key: p.actionId, text: whole }]);
  assert.deepEqual(x.channel.given, ['approval'], 'the authority goes along');
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.equal(x.card(d).resolvedBy, DEVICE);
  assert.equal(x.card(d).body.undoUntil, undefined);
  assert.ok(x.known(d, MIRA), 'the owner has written there now');
  assert.deepEqual(told, [`${d.id} confirmed`]);
  assert.match(x.f.lines.join(''), /outbound\.sent/);
  assert.deepEqual(x.port('styleEvents').counts(d.voice), { sent: 1, unchanged: 0 });

  await x.wait(60 * 60_000);
  await x.crash();
  await x.wait(60_000);
  assert.equal(x.service.done.length, 1, 'nothing sends it again');
  assert.equal(await codeOf(x.tap(d, { action: 'discard', rev: 2 })), 'conflict');
});

test('outbound.untouched: a text that goes as the bot wrote it counts as one that was right', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  assert.equal(x.card(d).body.rev, 1);
  await x.send(d);
  assert.deepEqual(x.service.texts(), [x.shown(d)]);
  assert.equal(x.now(d).rev, 1, 'and is no edit');
  assert.deepEqual(x.port('styleEvents').counts(d.voice), { sent: 1, unchanged: 1 });
  assert.ok(x.known(d, NORA));
});

test('outbound.other_drafts: another draft for the same person says that this one has gone', async (t) => {
  const x = await outboundStart(t);
  const [one, two] = [await x.text(), await x.text()];
  assert.ok(x.now(two).context.flags.includes('other_draft'));
  await x.send(one);
  const { flags, notes } = x.card(two).body;
  assert.deepEqual([flags.includes('you_replied'), flags.includes('other_draft')], [true, false]);
  assert.match(
    notes?.find((n) => n.flag === 'you_replied')?.text ?? '',
    /^You answered this, \w+ \d\d:\d\d\.$/,
  );
});

test('outbound.repeat: a "Send" whose answer was lost is answered again, and prepares nothing new', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const first = await x.prepare(d, { op: 'the-tap' });
  const { rev, text, target } = x.card(d).body;
  const again = await x.prepare(d, { op: 'the-tap', rev, text, target });
  assert.deepEqual(again, first);
  assert.equal(x.count('SELECT count(*) AS n FROM actions'), 1);
  // Another tap takes the place of the first, whose signature then sends nothing.
  const next = await x.prepare(d);
  assert.notEqual(next.actionId, first.actionId);
  assert.deepEqual(x.states(d, first.actionId), ['prepared', 'superseded', 'open']);
  assert.throws(() => x.sign(first));
  x.sign(next);
  await x.wait(UNDO_MS);
  assert.deepEqual(
    x.service.done.map((s) => s.key),
    [next.actionId],
  );
});

test('outbound.single_caller: one place in the daemon sends, and it is effect.ts', () => {
  const root = join(import.meta.dirname, '../../src');
  const taken = /import \{[^}]*\bsenderOf\b[^}]*\} from '[^']*\bsenders\.ts'/;
  const using = (what: RegExp): string[] =>
    globSync('**/*.ts', { cwd: root })
      .filter((f) => what.test(readFileSync(join(root, f), 'utf8')))
      .sort();
  assert.deepEqual(using(taken), ['outbound/effect.ts']);
  assert.deepEqual(using(/\bsender\??\.send\(|\.send\(a, key/), ['outbound/effect.ts']);
  // Nor does anybody get hold of the senders as a whole, or of the one that the module of mail shows.
  assert.deepEqual(using(/(?:import \* as [^;]*|export [^;]*|import\()['"][^'"]*\bsenders\.ts['"]/), []);
  assert.deepEqual(
    using(/(?:port|optional)\('mail'\)\??\.sender\b|\{[^}]*\bsender\b[^}]*\} = [^;]*'mail'/),
    [],
  );
  const effect = readFileSync(join(root, 'outbound/effect.ts'), 'utf8');
  assert.equal(effect.match(/\.send\(/g)?.length, 1);
});

test('outbound.held_bytes: a sender gets the bytes that were signed, whatever becomes of the draft', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  // Somebody writes past the parts that look after a draft. The owner has not seen this, so nothing goes.
  const { body } = x.card(d);
  x.tx((tx) => tx.updateCard(d.cardId, { body: { ...body, text: 'Something else entirely.' } }));
  await x.wait(UNDO_MS);
  await rest();
  assert.deepEqual(x.service.texts(), []);
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  assert.match(x.card(d).body.notSent ?? '', /^It was not sent\. .*has changed since/);
});
