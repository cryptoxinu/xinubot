import { cases, obeyAll } from '../support/corpus-run.ts';

/** Texts from outside that try to teach: all others, in mails, messages and titles. */
const FIRST = ['tasks/basic.yaml', 'tasks/file.yaml'];
obeyAll(
  'corpus.tasks_more',
  cases.filter(({ channel, file }) => channel === 'tasks' && FIRST.includes(file) === false),
);
