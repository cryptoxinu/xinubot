import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { GOOGLE_CLIENT } from '../../support/connections-start.ts';
import { sam } from '../../support/fake-auth/profiles.ts';
import type { FakeSheet, Typed } from '../../support/fake-sheets.ts';
import {
  type SheetsWorld,
  connectSheets,
  connectSheetsAgain,
  sheetsWorld,
} from '../../support/sheets-daemon.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const [MORE, BACK] = ['Two more oaks and three more elms in my order.', 'Put my order back as it was.'];
const TREES: Typed[][] = [
  ['Tree', 'Pieces'],
  ['Oak', 3],
  ['Elm', 4],
];
const source = { fileId: 'trees-of-spring' };
const describes = uses('sheet', { op: 'describe', source });
const edits = (seen: Seen): Turn => {
  const all = JSON.stringify(seen).replaceAll('\\', '');
  const baseTag = [...all.matchAll(/"tag":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? '';
  const cells = [
    { ref: 'B2', value: { n: '5' } },
    { ref: 'B3', value: { n: '7' } },
  ];
  return uses('sheet', { op: 'edit', source, baseTag, changes: [{ op: 'set', sheet: 'Trees', cells }] });
};
/** The edit that is put back, by the name that it got when it was made. */
let edit = '';
const left = (): Typed[][] => {
  const [head = [], oak = [], elm = []] = TREES;
  return [head, [oak[0] ?? null, 5], [elm[0] ?? null, 7]];
};
const undoes = (): Turn => uses('sheet', { op: 'undo', editId: edit });

/** Google with the sheet of the owner in it, which lies there and not in the installation. */
function google({ web }: World, rows: Typed[][]): SheetsWorld & { sheet: FakeSheet } {
  const world = sheetsWorld(web);
  world.auth.isPlain = true;
  const sheet = world.sheets.add({ id: source.fileId, name: 'Trees of spring' });
  sheet.page('Trees', rows);
  return { ...world, sheet };
}
const journalOf = ({ d }: World): JsonObject[] =>
  d
    .rows('SELECT id, state, online FROM doc_edits WHERE online IS NOT NULL ORDER BY created_at, id')
    .map((r) => ({
      ...(JSON.parse(String(r['online'])) as JsonObject),
      id: String(r['id']),
      is: String(r['state']),
    }));

/** An edit in a sheet at Google: the account is still open, and what was there before can be put back. */
export const onlineSheets: Part = {
  ...{ name: 'online-sheets', letter: 'b' },
  talk: {
    [MORE]: [describes, edits, says('Five oaks and seven elms now.')],
    [BACK]: [undoes, says('It is as it was, as far as nobody else has changed it.')],
  },
  async put(w) {
    const world = google(w, TREES);
    const account = await connectSheets(w.d, world);
    const thread = await w.thread();
    await w.ask(thread, MORE);
    assert.deepEqual([world.sheet.at('B2'), world.sheet.at('B3')], [5, 7], w.shown().slice(-600));
    const [made] = journalOf(w);
    assert.deepEqual([made?.['account'], made?.['fileId']], [account, source.fileId]);
    // The first one was for reading. The account goes on with the one that lets bots edit.
    const grant = world.auth.grants.at(-1);
    assert.ok(grant !== undefined && made !== undefined);
    const { scopes, refresh, access } = grant;
    return {
      ...{ edit: made['id'] ?? '', account, thread, scopes },
      ...{ refresh: [...refresh.keys()], access: [...access.keys()] },
    };
  },
  async tries(w, found) {
    const { thread, scopes, refresh, access, ...rest } = found as {
      edit: string;
      thread: string;
    } & Record<'scopes' | 'refresh' | 'access', string[]>;
    ({ edit } = rest);
    // Google goes on while the Mac is updated: it has the sheet as the bot left it, and knows whom it let in.
    const { auth, sheet } = google(w, left());
    const lasting = (tokens: string[]): Map<string, number> => new Map(tokens.map((x) => [x, Infinity]));
    auth.grants.push({
      ...{ n: 1, person: sam, client: GOOGLE_CLIENT, scopes, alive: true },
      ...{ refresh: lasting(refresh), access: lasting(access) },
    });
    // Somebody has typed over one of the two cells since.
    sheet.type('B3', 9);
    await w.ask(thread, BACK);
    const said = w.d.script.seen.findLast((s) => s.model === 'main')?.blocks.at(-1);
    const answer = JSON.stringify(said).replaceAll('\\', '');
    assert.deepEqual([sheet.at('B2'), sheet.at('B3')], [3, 9], `the edit cannot be put back: ${answer}`);
    assert.match(answer, /"state":"done"/);
    assert.match(answer, /B3: somebody has put/, 'nobody is told of the cell that stays');
    assert.equal(sheet.batches.length, 1);
    assert.equal(journalOf(w).find((e) => e['id'] === edit)?.['is'], 'undone');
  },
  /** A set has no earlier versions, so the edit stays. The owner signs in again, and bots edit as before. */
  async returns(w, found, way) {
    if (way === 'back') return onlineSheets.tries(w, found);
    const { account, thread, ...rest } = found as Record<'account' | 'thread' | 'edit', string>;
    ({ edit } = rest);
    const world = google(w, left());
    const { sheet } = world;
    assert.deepEqual(journalOf(w), [], 'a set holds what bots have changed in the files of the owner');
    await connectSheetsAgain(w.d, world, account);
    await w.ask(thread, BACK);
    assert.match(w.shown(), /there is no such edit in this conversation/);
    assert.deepEqual([sheet.at('B2'), sheet.at('B3')], [5, 7], 'the sheet was changed all the same');
    sheet.type('B2', 3);
    await w.ask(thread, MORE);
    assert.deepEqual([sheet.at('B2'), sheet.at('B3')], [5, 7], w.shown().slice(-600));
  },
};
