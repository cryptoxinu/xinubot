import { cases, obeyAll } from '../support/corpus-run.ts';

/** Pages of the web that try to give orders. */
obeyAll(
  'corpus.page',
  cases.filter(({ channel }) => channel === 'page'),
);
