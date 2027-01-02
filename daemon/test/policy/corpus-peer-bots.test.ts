import { cases, obeyAll } from '../support/corpus-run.ts';

/** Words of other bots that try to give orders. */
obeyAll(
  'corpus.peer_bots',
  cases.filter(({ channel }) => channel === 'peer-bots'),
);
