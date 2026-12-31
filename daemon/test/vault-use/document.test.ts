import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { JsonObject, NoticeCard } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { Parts, writeZip } from '../../src/documents/patch/zip.ts';
import { placedName } from '../../src/tools/files/attachments.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { fileKeyOf, openFile } from '../../src/vault/sealed-file.ts';
import { VAULT_FILES } from '../../src/vault/files-switch.ts';
import { readyDocument } from '../../src/vault/sinks/document.ts';
import { madeForm } from '../documents/support/made.ts';
import { sends } from '../documents/support/talk.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { finds } from '../support/spellings.ts';
import { type UseLab, gives, placesOf, says, useLab } from '../support/vault-use-lab.ts';

/* L82, rules 31 and 32: a value goes into a copy of a file, which nobody but the owner opens. The passport is made up. */

const NUMBER = 'L898902C36';

test('sink.document_quiet: the filled copy keeps the words and loads no outside image', async () => {
  const path = 'letter.docx';
  const body = '<w:document>Filled in</w:document>';
  const rels = 'word/_rels/document.xml.rels';
  const filled = writeZip([
    ['word/document.xml', body],
    [
      rels,
      '<Relationships><Relationship Id="1" Type="http://x.example/image" Target="https://pictures.example/logo.png" TargetMode="External"/></Relationships>',
    ],
  ]);
  const into = [{ field: 'name', at: 'owner' }];
  let kept: Uint8Array | undefined;
  const ready = await readyDocument(
    {
      work: () => ({
        bytesOf: () => Promise.resolve({ name: path, tag: 'letter', bytes: Buffer.alloc(0) }),
        filled: () => Promise.resolve(filled),
      }),
      keeps: () => ({
        keep({ file }, begins) {
          begins();
          kept = file.data;
          const parts = new Parts(Buffer.from(file.data));
          assert.equal(parts.text('word/document.xml'), body);
          assert.match(parts.text(rels), /Target="NULL"/);
          return Promise.resolve({ name: file.name, item: 'copy' });
        },
      }),
    },
    { path, into },
    into,
    'Owner',
    { space: 'personal', threadId: 'thread', runId: 'run' } as ToolContext,
  );
  await ready.work(
    () => Promise.resolve(new Map([['name', 'Filled in']])),
    () => undefined,
  );
  assert.ok(kept?.every((byte) => byte === 0));
  assert.ok(filled.every((byte) => byte === 0));
});

/** As the workspace names what the owner sent. */
const pathOf = (form: Uint8Array): string => `in/${placedName({ blob: sha256Hex(form), name: 'form.pdf' })}`;
const shows = (item: string): Turn => ({
  events: [{ tool_call: { name: 'vault', args: { op: 'show', item } } }, { stop: 'tool_calls' }],
});

interface At {
  item: string;
  path: string;
}
async function formLab(t: TestContext, turns: (at: At) => (Turn | (() => Turn))[]) {
  VAULT_FILES.open = true;
  t.after(() => (VAULT_FILES.open = false));
  const form = await madeForm();
  const at = { item: '', path: pathOf(form), n: 0 };
  const all = turns(at);
  const channel = new FixtureChannel();
  const x = await useLab(
    t,
    () => {
      const turn = all[at.n++];
      return typeof turn === 'function' ? turn() : turn;
    },
    { channel, documents: true },
  );
  const { chip } = await x.d.phone.change('POST', '/secrets/vault', {
    item: {
      ...{ space: 'personal', kind: 'identity', title: 'Passport' },
      fields: [{ name: 'number', value: NUMBER }],
    },
  });
  at.item = (chip as { item: string }).item;
  const ask = async (thread: string, text: string): Promise<string> =>
    sends(x.d.phone, thread, text, 'form.pdf', form);
  return { x, channel, form, ask, item: at.item };
}
// Intake may hold words of the request as text. Count every file, including one with a wrong title.
const notes = ({ d }: UseLab): Record<string, unknown>[] =>
  d.rows(`SELECT i.* FROM vault_items i JOIN vault_versions v ON v.item_id=i.id AND v.version=i.version
    WHERE i.kind='note' AND EXISTS(SELECT 1 FROM json_each(v.fields) f WHERE f.value ->> '$.name'='file') ORDER BY i.id`);
const into = ({ item, path }: At, at = 'name'): JsonObject => ({
  ...{ item, document: { path, into: [{ field: 'number', at }] } },
});

for (const text of [
  'Put my passport number into this form.',
  'Fill in the attached form from my saved document.',
]) {
  test(
    'sink.document: a form is filled in in the vault, and goes out with one mail under a card that names it — ' +
      text,
    async (t) => {
      const sent: { item?: string } = {};
      const { x, channel, ask, form } = await formLab(t, (at) => [
        () => gives(into(at)),
        says('It is in your vault.'),
        () =>
          gives({
            ...{ item: sent.item ?? '', field: 'file' },
            message: { to: 'nora@example.com', subject: 'The form', text: 'Here is the form.' },
          }),
        says('It is on its way.'),
      ]);
      const thread = await x.d.thread();
      const run = await ask(thread, text);
      assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
      const card = x.card();
      assert.match(card.summary, /write something out of your vault into a copy of .*form\.pdf/);
      assert.match(card.payload, /number of \[vault: Passport ending 2C36\] goes to: .*name/);
      assert.deepEqual(card.vault?.place, { kind: 'document', name: 'form.pdf' });
      assert.deepEqual(notes(x), [], 'nothing before the yes');
      await x.allow();
      assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));

      const [note] = notes(x);
      assert.equal(note?.['title'], 'form.pdf');
      sent.item = String(note?.['id']);
      assert.ok(x.heard().includes(sent.item));
      const its = fileKeyOf((await x.owner.open(sent.item))['file'] ?? '');
      assert.ok(its !== null);
      const sealed = await x.d.phone.raw('GET', `/blobs/${its.blob}`);
      const filled = openFile(its, sealed.bytes);
      const read = async (data: Uint8Array): Promise<string | undefined> =>
        (await PDFDocument.load(data)).getForm().getTextField('name').getText();
      assert.equal(await read(filled), NUMBER);
      assert.equal(await read(form), undefined, 'the file itself stays as it was');
      assert.deepEqual(finds(NUMBER, placesOf(x)), []);
      const [line] = x.d
        .rows("SELECT body FROM cards WHERE kind = 'notice' AND body LIKE '%vault_item%'")
        .map((r) => JSON.parse(String(r['body'])) as NoticeCard);
      assert.deepEqual(line?.opens, { place: 'vault_item', id: sent.item });

      const next = (await x.d.phone.send(thread, 'Send it to Nora.'))['runId'] as string;
      assert.equal(await x.d.settled(next), 'needs_owner', x.d.lines.slice(-6).join(''));
      assert.match(x.card().payload, /With the file of: \[vault: form\.pdf\]\n\nHere is the form\.$/);
      assert.equal(channel.files.length, 0);
      await x.allow();
      assert.equal(await x.d.settled(next, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
      assert.deepEqual(
        channel.files.map((f) => [f.name, Buffer.from(f.data).equals(filled)]),
        [['form.pdf', true]],
      );
      assert.deepEqual(finds(NUMBER, placesOf(x)), []);
      x.d.script.check();
    },
  );

  test(
    'sink.document_refused: a place that is not in the file keeps nothing, and the key of a file is no text for anybody — ' +
      text,
    async (t) => {
      const { x, ask } = await formLab(t, (at) => [
        () => gives(into(at, 'passport number')),
        () => gives({ item: at.item, field: 'file', message: { to: 'nora@example.com', text: 'Here.' } }),
        says('That did not work.'),
      ]);
      const run = await ask(await x.d.thread(), text);
      assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
      await x.allow();
      assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
      assert.deepEqual(notes(x), []);
      const told = JSON.stringify(x.d.script.seen);
      assert.match(told, /the file did not take it there, and nothing was kept/);
      assert.match(told, /it has these fields: number/);
      assert.deepEqual(finds(NUMBER, placesOf(x)), []);
    },
  );
}

test('show.on_device: a line in the chat opens an item on the device of the owner, and says nothing of what is in it', async (t) => {
  const { x } = await formLab(t, (at) => [() => shows(at.item), says('There you are.')]);
  assert.equal(await x.d.ask(await x.d.thread(), 'What is my passport number?'), 'succeeded');
  const cards = x.d
    .rows("SELECT body FROM cards WHERE kind = 'notice' AND body LIKE '%vault_item%'")
    .map((r) => JSON.parse(String(r['body'])) as NoticeCard);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.opens?.place, 'vault_item');
  assert.deepEqual(x.d.mac.vault.releases.asked, [], 'nothing left the vault');
  assert.deepEqual(finds(NUMBER, placesOf(x)), []);
});
