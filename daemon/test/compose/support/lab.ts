import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { HomeRepo } from '../../../src/bots/home-repo.ts';
import type { ProposalDraft, Proposals } from '../../../src/bots/proposals.ts';
import type { Roster } from '../../../src/bots/roster.ts';
import { composeModule } from '../../../src/compose/module.ts';
import { documentsModule } from '../../../src/documents/module.ts';
import type { Called } from '../../../src/tools/types.ts';
import { PlainRunner } from '../../documents/support/runner.ts';
import { type CoreTools, coreTools, said } from '../../support/core-tools.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { fakeModule } from '../../support/fake-start.ts';
import { NO_LABELS } from '../../support/temp-store.ts';

/** A contract of two pages. Its clauses are fixed, and the place to sign stays empty. */
export const CONTRACT = `
kind: contract
fields:
  client: text
  start_date: date
  end_date: date
  fee: money
blocks:
  - { id: title, t: heading, level: 1, text: Service agreement }
  - { id: parties, t: para, text: ['This agreement is made with ', { field: client }, '.'] }
  - { id: term, t: para, text: ['It begins on ', { field: start_date }, ' and ends on ', { field: end_date }, '.'] }
  - { id: liability, t: para, fixed: true, text: 'Neither side is liable for loss of profit. This limit is 10% of the fee, and it does not cover intent.' }
  - { id: turn, t: page_break }
  - { id: pay_head, t: heading, level: 2, text: Payment }
  - { id: pay, t: table, head: [What, Amount], rows: [[Fee, [{ field: fee }]]] }
  - { id: law, t: para, fixed: true, text: ['The law of the place of the client applies.'] }
  - { id: sign, t: sign_here, who: For the client }
`;
/** The head of a JPEG of 400 by 300, which is all that a PDF looks at. */
export const JPEG = Buffer.from('ffd8ffc0001108012c019003012200021101031101ffd9', 'hex');
export const TRACKER = 'clients';
export const RECORD = 'rec_01JZZZZZZZZZZZZZZZZZZZZZZ1';
const SCHEMA = {
  fields: [
    { name: 'firm', type: 'text' },
    { name: 'start', type: 'date' },
    { name: 'end', type: 'date' },
    { name: 'fee', type: 'money' },
  ],
  ...{ key: ['firm'], protected: [], views: [], writers: ['primary'], owner_only: [], private: false },
  booking_domains: [],
};
export const ROW: JsonObject = {
  ...{ firm: 'Heron Works', start: '2027-02-01', end: '2027-12-31' },
  fee: { minor: 480_000, currency: 'EUR' },
};

export interface DocLab extends CoreTools {
  /** The files that were drawn as a picture. */
  drawn: string[];
  /** The files of `home/`. */
  home: Map<string, string>;
  /** What was put before the owner. */
  proposed: ProposalDraft[];
  doc(w: AtWork, op: string, args: JsonObject): Promise<Called>;
  /** The row of the tracker that the fields are read from. */
  row(space: string, data?: JsonObject, rev?: number): void;
  /** The contract with every value from the tracker. Gives its id. */
  contract(w: AtWork): Promise<string>;
  rows(sql: string): Record<string, unknown>[];
  /** The next run of the same conversation, as a run ends in which too much was refused in a row. */
  goesOn(w: AtWork): Promise<AtWork>;
}

/** The tool as the daemon runs it: real store, engine, policy and documents, with a plain child in place of the sandbox. */
export async function docLab(t: TestContext): Promise<DocLab> {
  const home = new Map<string, string>();
  const proposed: ProposalDraft[] = [];
  const drawn: string[] = [];
  const view = { commit: '', read: (path: string) => home.get(path) ?? null };
  const x: CoreTools = await coreTools(t, {
    canary: () => Promise.resolve([]),
    more: (folder) => [
      documentsModule({ folder, sandbox: new PlainRunner() }),
      fakeModule('home', {
        wire: (h) => {
          const repo = { view: () => view, lastChange: () => null, check: () => undefined };
          h.provide('homeRepo', repo as unknown as HomeRepo);
          h.provide('roster', { find: () => null } as unknown as Roster);
          const queue = (_: unknown, draft: ProposalDraft): string => `prp_${proposed.push(draft)}`;
          h.provide('proposals', { queue } as unknown as Proposals);
        },
      }),
      composeModule({
        folder,
        async draw(blob) {
          drawn.push(blob);
          // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
          const stream = (async function* () {
            yield JPEG;
          })();
          const about = { origin: 'owner', labels: NO_LABELS, mediaType: 'image/jpeg' } as const;
          return x.p.port('blobs').put(stream, { ...about, maxBytes: JPEG.length });
        },
      }),
    ],
  });
  const lab: Omit<DocLab, keyof CoreTools> = {
    ...{ home, proposed, drawn },
    doc: (w, op, args) => x.call(w, 'document', { op, ...args }),
    row(space, data = ROW, rev = 1) {
      x.p.tx((tx) => {
        tx.prepare(
          "INSERT OR IGNORE INTO collections (space, slug, schema, views, created_at) VALUES (?, ?, ?, '[]', 1)",
        ).run([space, TRACKER, JSON.stringify(SCHEMA)]);
        tx.prepare('DELETE FROM records WHERE id = ?').run([RECORD]);
        tx.prepare(
          `INSERT INTO records (id, space, collection, data, rev, origin, labels, created_at)
           VALUES (?, ?, ?, ?, ?, 'owner', ?, 1)`,
        ).run([RECORD, space, TRACKER, JSON.stringify(data), rev, JSON.stringify(NO_LABELS)]);
      });
    },
    async contract(w) {
      home.set(`spaces/${w.run.space}/templates/service/template.yaml`, CONTRACT);
      lab.row(w.run.space);
      const begun = said(
        await lab.doc(w, 'start', { kind: 'contract', title: 'Agreement', template: 'service' }),
      );
      const docId = begun['docId'] as string;
      said(await lab.doc(w, 'write', { docId, base: 0, tree: begun['tree'] as Json, fields: FIELDS }));
      return docId;
    },
    async goesOn(w) {
      await w.end();
      return x.p.atWork({ thread: w.run.threadId, words: 'Go on' });
    },
    rows: (sql) => x.p.read((r) => r.prepare(sql).all()).map((row) => ({ ...row })),
  };
  return Object.assign(x, lab);
}

export const cell = (field: string, rev = 1): JsonObject => ({
  tracker: { collection: TRACKER, record: RECORD, field, rev },
});
export const FIELDS: Json = [
  { name: 'client', source: cell('firm') },
  { name: 'start_date', source: cell('start') },
  { name: 'end_date', source: cell('end') },
  { name: 'fee', source: cell('fee') },
];
/** What the checks have found, by their names. */
export const found = (c: Called): string[] =>
  (said(c)['findings'] as { check: string }[]).map((f) => f.check);
