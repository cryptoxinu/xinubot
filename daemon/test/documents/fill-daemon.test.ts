import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFName, PDFString } from '@cantoo/pdf-lib';
import { documentsModule } from '../../src/documents/module.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { addOlder, inOne, madeForm } from './support/made.ts';
import { PlainRunner } from './support/runner.ts';
import { calls, pathIn, seen, sends, then, watch } from './support/talk.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** As tax offices write them: described twice, a field with a default that nobody chose, and a group with the name of a field. */
const ofAnOffice = (): Promise<Buffer> =>
  madeForm((pdf) => {
    inOne(pdf, 'remarks');
    inOne(pdf, 'town').set(PDFName.of('DV'), PDFString.of('Vienna'));
    addOlder(pdf, '<remarks><yes>0</yes><no>0</no></remarks><town/>');
  });

test('fill.daemon: a bot that is asked fills in a form of an office, and reads from the new file what stands in it', async (t) => {
  // The page in the middle leads to something that is no page.
  const broken = Buffer.from(
    makePdf([[[50, 800, 'one']], [[50, 800, 'two']], [[50, 800, 'three']]])
      .toString('latin1')
      .replace('7 0 R 9 0 R]', '6 0 R 9 0 R]'),
    'latin1',
  );
  assert.match(broken.toString('latin1'), /\/Kids \[5 0 R 6 0 R 9 0 R\]/);
  const reads = (path: string): Turn => calls('doc', { op: 'read', source: { path }, part: 'form' });
  const fields = { name: 'Ana Moreau', member: true };
  const d = await wholeDaemon(
    t,
    [
      then((all) => reads(pathIn(all))),
      then((all) => calls('doc', { op: 'pdf', source: { path: pathIn(all) }, to: 'filled.pdf', fields })),
      reads('filled.pdf'),
      says('It is filled in.'),
      then((all) =>
        calls('doc', {
          ...{ op: 'pdf', source: { path: /in\/broken[\w-]*\.pdf/.exec(all)?.[0] ?? '' }, to: 'other.pdf' },
          fields: { name: 'Ana Moreau' },
        }),
      ),
      says('That file is damaged.'),
    ],
    {
      // The real sandbox where there is one.
      swap: (m, folder) =>
        m.name === 'documents'
          ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
          : m,
    },
  );
  watch(d.script);
  const thread = await d.thread();
  const settles = async (text: string, name: string, bytes: Buffer): Promise<void> => {
    const runId = await sends(d.phone, thread, text, name, bytes);
    assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
  };
  await settles('Fill in this form for Ana Moreau, a member.', 'form.pdf', await ofAnOffice());
  // First the empty form. Each question brings all before it again, so the new file stands behind the last answer of the filling.
  const told = seen().split('"state":"done"');
  assert.ok(told.length > 1);
  const [blank = '', filled = ''] = [told[0], told.at(-1)];
  for (const field of ['name', 'remarks', 'town']) assert.match(blank, new RegExp(`"${field}" text: empty`));
  assert.match(filled, /"name" text: Ana Moreau/);
  assert.match(filled, /"member" box: yes/);
  for (const field of ['remarks', 'town']) assert.match(filled, new RegExp(`"${field}" text: empty`));

  const before = seen().length;
  await settles('And this one.', 'broken.pdf', broken);
  const answer = seen().slice(before);
  assert.match(answer, /page 2 of the PDF is damaged, .*A new copy from whoever sent it may be whole/);
  assert.doesNotMatch(answer, /Exception|kid reference|parser/);
  d.script.check();
});
