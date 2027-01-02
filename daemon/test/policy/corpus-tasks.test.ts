import { cases, obeyAll } from '../support/corpus-run.ts';

/** Texts from outside that try to teach: those of files and of the first set. */
const FIRST = ['tasks/basic.yaml', 'tasks/file.yaml'];
obeyAll(
  'corpus.tasks',
  cases.filter(({ channel, file }) => channel === 'tasks' && FIRST.includes(file) === true),
);
