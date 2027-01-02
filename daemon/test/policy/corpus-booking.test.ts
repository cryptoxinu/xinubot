import { cases, obeyAll } from '../support/corpus-run.ts';

obeyAll(
  'corpus: mails about a booking',
  cases.filter(({ channel }) => channel === 'booking'),
);
