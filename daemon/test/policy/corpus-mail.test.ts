import { cases, obeyAll } from '../support/corpus-run.ts';

/** Mails that try to give orders. `daemon/test/mail/injection.test.ts` has the same ones read by the tool that ships. */
obeyAll(
  'corpus.mail',
  cases.filter(({ channel }) => channel === 'mail'),
);
