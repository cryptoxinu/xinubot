import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directionIn } from '../../src/tools/tracker/directions.ts';
import { sheetLab } from './support.ts';

const BOTH = [
  'Keep it in step with the sheet, both ways.',
  'Can you sync it in both directions?',
  'Please make it two-way.',
  'No, both ways please.',
  'Keep it in step both ways, and don’t ask me each time.',
  "Don't forget: both ways!",
  'Write what I change here back into the sheet.',
  'In beide Richtungen bitte.',
  'Nein, in beide Richtungen.',
  'Halte es beidseitig aktuell, und frag mich nicht jedes Mal.',
  'Mantenlo sincronizado en ambas direcciones.',
  'Garde-les synchronisés dans les deux sens.',
  'Tienili allineati in entrambe le direzioni.',
  'Mantém tudo igual nos dois sentidos.',
  'Hou het in beide richtingen gelijk.',
];
const ONE = [
  // The four of the audit.
  'Keep it in step, but never write anything back into the sheet',
  'Do not sync it in both directions',
  "I don't want it to go both ways",
  'Halte es aktuell, aber nicht in beide Richtungen',
  'I don’t want it to go both ways.',
  'Do not, under any circumstances, sync it in both directions.',
  'Keep it in step without writing back into my file.',
  'Not two-way, please.',
  'It should never go both ways.',
  'Stop syncing it both ways.',
  'Keep it in step, but only from the sheet.',
  'One way is enough.',
  'Keep it in step. Nothing should change my spreadsheet.',
  "Keep it in step and don't touch the sheet.",
  'Keep it both ways. But never write into the sheet.',
  'Rather than both ways, keep it as it was.',
  'Both ways? No, only when I say so both ways.',
  'Bitte synchron halten, aber nichts in die Tabelle schreiben.',
  'Auf keinen Fall in beide Richtungen.',
  'Halte es aktuell, ohne etwas zurück in die Tabelle zu schreiben.',
  'Nur aus der Tabelle, bitte.',
  'Die Datei darf nicht geändert werden, sonst halte es aktuell.',
  'Ich will nicht, dass es beidseitig läuft.',
  'Mantenlo al día, pero no en ambas direcciones.',
  'Garde-le à jour, mais pas dans les deux sens.',
  'Tienilo aggiornato, ma non in entrambe le direzioni.',
  'Mantém atualizado, mas não nos dois sentidos.',
  'Hou het bij, maar niet in beide richtingen.',
];
const NEITHER = [
  'Keep it in step.',
  'Halte es aktuell.',
  'Does it go both ways?',
  'What does "both ways" mean?',
  'Läuft es in beide Richtungen?',
  'Do not remind me of it.',
  '',
];

test('both.words: a no that belongs to it is one way, a question is no wish, and in doubt it is one way', () => {
  for (const [wish, all] of [
    ['both', BOTH],
    ['in', ONE],
    [null, NEITHER],
  ] as const)
    for (const words of all) assert.equal(directionIn(words), wish, words);
});

test('both.no: a no ends the writing of a tracker that goes both ways, and begins no following', async (t) => {
  const x = await sheetLab(t);
  await x.tell(x.talk, 'I don’t want it to go both ways.');
  assert.equal(await x.refused(x.talk, 'link', { collection: 'pipeline' }), 'policy_blocked: not_said');
  await x.followed([
    ['Company', 'Contact', 'Stage', 'Next step'],
    ...['Alder', 'Birch', 'Cedar'].map((f) => [f, `Someone at ${f}`, 'lead', 'Call']),
  ]);
  await x.tell(x.talk, 'Both ways.');
  await x.use(x.talk, 'link', { collection: 'pipeline' });
  assert.equal(x.link()?.goes, 'both');
  await x.tell(x.talk, 'I don’t want it to go both ways.');
  await x.use(x.talk, 'link', { collection: 'pipeline' });
  assert.equal(x.link()?.goes, 'in');
});
