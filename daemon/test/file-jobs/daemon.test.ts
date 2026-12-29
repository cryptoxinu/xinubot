import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { openPdf } from '../../src/documents/pdf/read.ts';
import type { JobParts } from '../../src/file-jobs/job.ts';
import { pages } from '../../src/file-jobs/kinds/pages.ts';
import { fileJobsModule } from '../../src/file-jobs/module.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { calls, seen, then, watch } from '../documents/support/talk.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { typed } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { Desk } from './support/desk.ts';
import { textPdf } from './support/pdfs.ts';
import { onPlain } from '../support/plain-runner.ts';

const ASKED = 'Take pages 3 to 9 of both, in one file.';
const both = async (): Promise<[Buffer, Buffer]> => {
  const words = (name: string): string[] =>
    Array.from({ length: 10 }, (_, i) => `${name}, sheet ${i + 1} of the heron survey`);
  return [await textPdf(words('North')), await textPdf(words('South'))];
};
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** As a model asks for it: with the paths that the message names. */
const takes = then((all) => {
  const paths = ['north', 'south'].map(
    (name) => new RegExp(`in/[\\w.-]*${name}[\\w.-]*\\.pdf`).exec(all)?.[0] ?? assert.fail(all.slice(-500)),
  );
  return calls('file_job', {
    op: 'start',
    inputs: paths.map((path) => ({ path })),
    options: {
      kind: 'pdf.pages',
      take: [
        { input: 1, pages: '3-9' },
        { input: 2, pages: '3-9' },
      ],
    },
  });
});

/** The daemon as `modules.ts` starts it, with a stand-in of Xinu Host at the other end of the channel. */
async function started(
  t: TestContext,
  turns: Turn[],
  o: { kinds?: JobParts['kinds']; without?: string[]; root?: string } = {},
): Promise<WholeDaemon> {
  const desk = new Desk();
  const session = { loggedIn: true, onConsole: true, locked: false, displayOn: true };
  const d = await wholeDaemon(t, turns, {
    ...(o.root === undefined ? {} : { root: o.root }),
    ...(o.without === undefined ? {} : { without: o.without }),
    fixtures: { ...desk.fixtures, 'system.session_state': session },
    swap: (m, folder) => {
      desk.root = folder;
      if (m.name === 'documents' && ON_MAC.skip)
        return onPlain((sandbox) => documentsModule({ folder, sandbox }), new PlainRunner());
      // The routes are for the macOS of the host, and this test also runs where there is none.
      if (m.name === 'file-jobs')
        return fileJobsModule({
          folder,
          version: '27.3.0',
          ...(o.kinds === undefined ? {} : { kinds: o.kinds }),
        });
      return m;
    },
  });
  watch(d.script);
  return d;
}
/** The owner sends both files with one message from the phone. Gives its run when that has ended. */
async function sends(d: WholeDaemon, files: readonly Buffer[]): Promise<string> {
  const blocks: JsonObject[] = [];
  for (const [i, bytes] of files.entries()) {
    const kept = await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), {
      headers: { 'content-type': 'application/octet-stream' },
    });
    blocks.push({
      ...{ type: 'attachment', blob: (kept.body as { sha256: string }).sha256, size: bytes.length },
      ...{ name: ['north.pdf', 'south.pdf'][i] ?? '', mediaType: 'application/pdf', inputKind: 'attached' },
    });
  }
  const { runId } = await d.phone.change('POST', `/threads/${await d.thread()}/messages`, {
    blocks: [...typed(ASKED), ...blocks] as unknown as Json,
  });
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  return runId as string;
}
const cards = (d: WholeDaemon): { blob: string; name: string }[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'file'")
    .map((c) => JSON.parse(String(c['body'])) as { blob: string; name: string });

test('daemon.file_jobs: pages of two attached files come back as one file, with one request to do it and one to say it', async (t) => {
  const files = await both();
  const d = await started(t, [takes, says('Here are both, in one file.')]);
  const runId = await sends(d, files);
  // Every turn was asked for, and none beyond them.
  d.script.check();
  assert.equal(d.script.seen.length, 2);
  const [card, ...more] = cards(d);
  assert.deepEqual(more, []);
  const bytes = Buffer.concat(await Array.fromAsync(d.host.port('blobs').open(card?.blob ?? '')));
  const made = await openPdf(bytes);
  const texts: string[] = [];
  for (let i = 0; i < made.count; i++) texts.push((await made.unit(i)).text.trim());
  const wanted = ['North', 'South'].flatMap((name) =>
    Array.from({ length: 7 }, (_, i) => `${name}, sheet ${i + 3} of the heron survey`),
  );
  assert.deepEqual(texts, wanted);
  assert.match(seen(), /"state":"done"/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), [], 'nobody was asked');
  // Neither the names nor the words of the files are in the log.
  assert.doesNotMatch(d.lines.join(''), /heron|north\.pdf/);

  // What the job says of the files goes with the conversation, also while the module is off.
  const [message] = d.rows("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'", runId);
  await d.stop();
  const off = await started(t, [], { root: d.root, without: ['file-jobs'] });
  const jobs = (): number => off.rows('SELECT id FROM file_jobs').length;
  assert.equal(jobs(), 1);
  const purger = off.host.port('purger');
  const all = await purger.gather([String(message?.['id'])]);
  off.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  assert.equal(jobs(), 0);
});

test('daemon.file_jobs: a file that lacks a page is not given out, and the bot hears which check failed', async (t) => {
  const drops: JobParts['kinds'] = {
    'pdf.pages': (job) =>
      pages({
        ...job,
        write: async (change) => {
          assert.ok(change.op === 'take');
          const [first, second] = change.take;
          assert.ok(first !== undefined && second !== undefined);
          return {
            ...(await job.write({ ...change, take: [first, { ...second, pages: '3-8' }] })),
            problem: null,
          };
        },
      }),
  };
  const d = await started(t, [takes, says('A check failed, so there is no new file.')], { kinds: drops });
  await sends(d, await both());
  d.script.check();
  assert.match(seen(), /"state":"declined"/);
  assert.match(seen(), /\{"name":"page count","ok":false/);
  assert.deepEqual(cards(d), []);
  const [row] = d.rows('SELECT state, outputs FROM file_jobs');
  assert.equal(row?.['state'], 'declined');
  assert.deepEqual((JSON.parse(String(row['outputs'])) as { files: unknown[] }).files, []);
  const reply = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 1");
  assert.doesNotMatch(String(reply[0]?.['blocks']), /attachment/);
});

test('daemon.file_jobs: with the module off the bot hears that there is no such tool, and the rest goes on', async (t) => {
  const d = await started(t, [takes, says('I cannot do that here.')], { without: ['file-jobs'] });
  await sends(d, await both());
  d.script.check();
  assert.match(seen(), /(?:tool_failed|unsupported|not_found|no tool)/);
  assert.deepEqual(cards(d), []);
});
